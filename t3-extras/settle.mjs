/**
 * Unified sidebar settle status service:
 *  - Runs one read-only SQLite worker (`settle-sql-worker.mjs`) with single-flight polling.
 *  - Persists explicit user reading overrides ("Keep to read" / "Done reading") in bounded
 *    0600 atomic `read-holds.json` (IDs, modes, timestamps ONLY — never titles or message bodies).
 *  - Publishes compact 0600 atomic `settle-status.json` (IDs, states, autoSettleAllowed ONLY)
 *    so the auto-settler and sidebar share the exact same source of truth.
 */
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import os from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { applyGroupSettleGate, classifyThreadState, sanitizeReadHoldInput } from "./settle-core.mjs";

const MAX_HOLDS = 1000;

function writeAtomicPrivate(filePath, data) {
  if (!filePath) return;
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    const fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify(data, null, 2));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, filePath);
  } finally {
    try { fs.unlinkSync(tmp); } catch {}
  }
}

function readJsonPrivate(filePath) {
  if (!filePath) return null;
  try {
    const st = fs.lstatSync(filePath);
    if (st.isSymbolicLink() || !st.isFile() || st.size > 4 * 1024 * 1024) return null;
    const fd = fs.openSync(filePath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      const parsed = JSON.parse(fs.readFileSync(fd, "utf8"));
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
}

export function createSettle(opts = {}) {
  const home = opts.home ?? os.homedir();
  const statev2 = opts.statev2 ?? path.join(home, ".t3/userdata/statev2.sqlite");
  const holdsFile = opts.holdsFile ?? null;
  const statusFile = opts.statusFile ?? null;
  const getNeedsThreads = typeof opts.getNeedsThreads === "function" ? opts.getNeedsThreads : () => null;
  const log = opts.log ?? (() => {});
  const now = opts.now ?? (() => Date.now());
  const timeoutMs = Number(opts.timeoutMs) || 4500;
  const workerUrl = opts.workerUrl ?? new URL("./settle-sql-worker.mjs", import.meta.url);

  let worker = null;
  let reqId = 0;
  const waiting = new Map();
  let inflight = null;

  let rawFacts = {}; // threadId -> facts from worker
  let threads = {}; // threadId -> classified state
  let holds = Object.create(null); // threadId -> { mode: "keep"|"done", replyId, at }
  let viewAt = 0;
  let viewValid = false;
  const views = new Map();
  const pendingDone = new Map();
  // A visit time alone does not distinguish a skim. Keep the exact reply seen
  // on a confirmed departure so neither the timer nor a group can bypass it.
  const departed = new Map();
  const previous = readJsonPrivate(statusFile);
  if (previous?.version === 2 && previous.valid && previous.threads) {
    for (const [tid,row] of Object.entries(previous.threads)) {
      if (row?.leftReplyId && row.leftReplyId === row.replyId) departed.set(tid,row.leftReplyId);
    }
  }
  let lastOkAt = 0;
  function updateView(params) {
    const active = params.get("active") || null;
    const tab = params.get("tab");
    const drafts = params.getAll("draft");
    const valid = id => Boolean(sanitizeReadHoldInput({threadId: id, action: "clear"}));
    if (!tab || !valid(tab) || (active && !valid(active)) || drafts.length > 50 || drafts.some(id => !valid(id))) return false;
    const ts = now();
    for (const [id,v] of views) if (ts - v.at > 180_000) views.delete(id);
    if (params.has("closed")) {
      views.delete(tab);
      viewValid = views.size > 0 && [...views.values()].every(v => v.valid);
      recomputeAll();
      return false;
    }
    const prev = views.get(tab);
    const left = prev?.active && prev.active !== active
      ? { id: prev.active, at: ts, since: prev.since, seen: prev.seen, seenAt: prev.seenAt } : prev?.left;
    const since = prev?.active === active ? prev.since : ts;
    views.set(tab, { active, drafts, at: ts, valid: !params.has("unknown"), left, since,
      seen: active && prev?.active === active ? prev.seen : null, seenAt: prev?.seenAt });
    if (active) departed.delete(active);
    viewAt = ts;
    viewValid = [...views.values()].every(v => v.valid);
    recomputeAll(lastOkAt);
    return viewValid;
  }

  let lastError = null;
  let durable = true;
  let holdsValid = true;

  function loadHolds() {
    const raw = readJsonPrivate(holdsFile);
    const src = raw?.holds;
    if (holdsFile && fs.existsSync(holdsFile) && (!src || typeof src !== "object" || Array.isArray(src))) {
      holdsValid = false;
      return;
    }
    const clean = Object.create(null);
    for (const [tid, entry] of Object.entries(src || {})) {
      if (!entry || typeof entry !== "object") continue;
      const check = sanitizeReadHoldInput({ threadId: tid, action: entry.mode, replyId: entry.replyId ?? null });
      if (!check || check.action === "clear") {
        if (entry.mode === "keep") holdsValid = false;
        continue;
      }
      clean[check.threadId] = {
        mode: check.action,
        replyId: check.replyId,
        at: Number.isFinite(entry.at) ? entry.at : now(),
      };
    }
    holds = clean;
  }
  loadHolds();

  function saveHolds() {
    const entries = Object.entries(holds).sort((a, b) => (b[1].at || 0) - (a[1].at || 0)).slice(0, MAX_HOLDS);
    const trimmed = Object.create(null);
    for (const [k, v] of entries) trimmed[k] = v;
    holds = trimmed;
    writeAtomicPrivate(holdsFile, { version: 1, updatedAt: new Date(now()).toISOString(), holds });
  }

  function recomputeAll(asOf = lastOkAt) {
    const open = [...views.values()].map(v => v.active).filter(Boolean);
    const drafts = new Set([...views.values()].flatMap(v => v.drafts));
    for (const v of views.values()) {
      const reply = v.active && rawFacts[v.active]?.lastReplyId;
      if (reply && v.seen !== reply) { v.seen = reply; v.seenAt = now(); }
    }
    if (asOf) for (const [id,reply] of departed) {
      if (rawFacts[id]?.lastReplyId !== reply) departed.delete(id);
    }
    const factsById = {};
    const needsMap = getNeedsThreads() || {};
    const prelim = {};
    for (const [tid, facts] of Object.entries(rawFacts)) {
      const hold = holds[tid] || null;
      const pending = pendingDone.get(tid);
      const explicit = Boolean(pending && hold?.mode === "done" && pending.at === hold.at &&
        pending.replyId === facts.lastReplyId && views.has(pending.tab));
      const needsOverride = needsMap[tid] || null;
      const detail = factsById[tid] = {
        ...facts, needsOverride, activeView: open.includes(tid), leftReplyId: departed.get(tid),
        activeElsewhere: explicit && [...views].some(([id,v]) => id !== pending.tab && v.active === tid),
        hasDraft: drafts.has(tid), explicitDone: explicit,
      };
      prelim[tid] = classifyThreadState(detail, hold);
      // A provisional Done is only eligible for its own manual check.
      if (pending) prelim[tid].autoSettleAllowed = false;
      prelim[tid].holdAt = hold?.replyId === facts.lastReplyId ? hold?.at || 0 : 0;
    }
    const next = applyGroupSettleGate(prelim, factsById);
    const diskThreads = {};
    for (const [tid, cls] of Object.entries(next)) {
      // Non-sensitive status receipt for auto-settlers (no titles, topics, or message text)
      diskThreads[tid] = {
        state: cls.state,
        workingKind: cls.workingKind || null,
        holdKind: cls.holdKind || null,
        autoSettleAllowed: cls.autoSettleAllowed,
        manualDoneReady: cls.manualDoneReady,
        unread: cls.unread,
        holdMode: cls.holdMode,
        replyId: cls.replyId,
        replyAt: cls.replyAt,
        leftReplyId: departed.get(tid) || null,
        lastHumanVisitAt: cls.lastHumanVisitAt,
        pinned: cls.pinned,
        groupId: cls.groupId || null,
      };
    }
    threads = next;
    try {
      durable = true;
      writeAtomicPrivate(statusFile, {
        version: 2,
        activeThreadId: open[0] || null,
        activeThreadIds: [...new Set(open)],
        activeAt: viewAt,
        draftThreadIds: [...drafts],
        valid: viewValid && holdsValid && !lastError && drafts.size <= 50,
        asOf,
        asOfIso: new Date(asOf).toISOString(),
        threads: diskThreads,
      });
    } catch (err) {
      durable = false;
      log(`settle status write failed: ${err.message}`);
    }
  }

  function ensureWorker() {
    if (worker) return worker;
    const w = new Worker(workerUrl);
    w.unref();
    w.on("message", (msg) => {
      const cb = waiting.get(msg?.id);
      if (cb) {
        waiting.delete(msg.id);
        cb(msg);
      }
    });
    const failAll = (code) => {
      // A timed-out worker may exit after the next scan has started.
      if (worker !== w) return;
      worker = null;
      for (const cb of waiting.values()) cb({ ok: false, error: code });
      waiting.clear();
    };
    w.on("error", () => failAll("worker"));
    w.on("exit", () => failAll("exit"));
    worker = w;
    return w;
  }

  function runWorker(nowMs) {
    return new Promise((resolve) => {
      let w;
      try { w = ensureWorker(); } catch { return resolve({ ok: false, error: "worker" }); }
      const id = ++reqId;
      const timer = setTimeout(() => {
        waiting.delete(id);
        try { w.terminate(); } catch {}
        if (worker === w) worker = null;
        resolve({ ok: false, error: "timeout" });
      }, timeoutMs);
      waiting.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg || { ok: false, error: "read" });
      });
      w.postMessage({ id, statev2, nowMs });
    });
  }

  function tick() {
    if (inflight) return inflight;
    inflight = (async () => {
      const ts = now();
      if (!fs.existsSync(statev2)) {
        lastError = "missing";
        return snapshot();
      }
      const res = await runWorker(ts);
      if (res && res.ok && res.facts && typeof res.facts === "object") {
        rawFacts = res.facts;
        lastOkAt = ts;
        lastError = null;
        recomputeAll(ts);
      } else {
        lastError = res?.error || "read";
      }
      return snapshot();
    })().finally(() => {
      inflight = null;
    });
    return inflight;
  }

  function applyHold(input, tab) {
    const clean = sanitizeReadHoldInput(input);
    if (!clean || !holdsValid || lastError || !durable || !viewValid) return { ok: false, error: "invalid" };
    const {threadId: tid, replyId, action} = clean;
    const f = rawFacts[tid];
    if (!f || f.lastMsgRole !== "assistant" || !replyId || f.lastReplyId !== replyId
        || !["keep", "done"].includes(action)) return { ok: false, error: "changed" };
    const row = threads[tid];
    if (row?.state !== "read" || row.isSubagent) return {ok:false,error:"deferred"};
    if (action === "done" && pendingDone.has(tid)) return {ok:false,error:"busy"};
    // A lost response or missed native click can leave this exact Done on
    // disk. Retrying it must still run every guard. Never override a new Keep.
    if (action === "done" && row.holdAt !== (input.expectedAt ?? 0) && row.holdMode !== "done")
      return {ok:false,error:"superseded"};
    if (action === "done" && [...views].some(([id,v]) => v.drafts.includes(tid) || (id !== tab && v.active === tid)))
      return {ok: false, error:"draft"};
    const prior = holds[tid];
    const at = Math.max(now(), (prior?.at || 0) + 1);
    if (!replaceHold(tid, {mode:action, replyId, at})) return {ok:false,error:"busy"};
    if (action === "keep") {
      pendingDone.delete(tid);
      departed.delete(tid);
    } else {
      pendingDone.set(tid,{tab,at,replyId,prior});
    }
    recomputeAll();
    if (!durable && action === "done") finishDone(tid,at,false);
    return {ok:durable && holds[tid]?.at === at,threadId:tid,thread:threads[tid]};
  }

  function replaceHold(tid, entry) {
    // The Python dispatcher holds this same private transaction from recheck to T3's reply.
    // No writes to T3's own database, and no orphaned lock after a process exit.
    let lock;
    const previous = holds;
    try {
      if (holdsFile) {
        lock = new DatabaseSync(holdsFile + ".guard", {timeout: 250});
        lock.exec("BEGIN IMMEDIATE");
      }
      holds = Object.assign(Object.create(null), holds);
      if (entry) holds[tid] = entry;
      else delete holds[tid];
      saveHolds();
      return true;
    } catch {
      holds = previous;
      return false;
    } finally { lock?.close(); }
  }

  function finishDone(tid, at, accepted) {
    const pending = pendingDone.get(tid);
    // A newer Keep or a different gesture always wins.
    if (!pending || pending.at !== at || holds[tid]?.mode !== "done" || holds[tid].at !== at) return;
    if (!accepted && !replaceHold(tid, pending.prior)) {
      holdsValid = false;
      log("Could not restore reading protection. Automatic settlement paused.");
    }
    pendingDone.delete(tid);
    recomputeAll();
  }

  async function fresh() {
    if (inflight) await inflight;
    return tick();
  }

  function confirmDone(tab, tid, holdAt, replies) {
    if (!viewValid || !snapshot().ok || pendingDone.get(tid)?.tab !== tab ||
        holds[tid]?.mode !== "done" || holds[tid].at !== holdAt) return false;
    recomputeAll();
    const t = threads[tid];
    if (!durable || !t?.manualDoneReady || t.groupBlocked) return false;
    const members = Object.entries(threads).filter(([id,r]) =>
      id === tid || (t.groupId && r.groupId === t.groupId && !r.isSubagent));
    return members.length === Object.keys(replies).length && members.every(([id,r]) =>
      replies[id] === r.replyId && (id === tid || r.autoSettleAllowed));
  }

  function justLeft(tab, tid) {
    const v = views.get(tab);
    return v?.valid && v.active !== tid && v.left?.id === tid && now() - v.left.at < 5000 &&
      v.left.at - v.left.since >= 1400;
  }

  function confirmLeave(tab, tid, replyId) {
    const left = views.get(tab)?.left;
    const row = threads[tid];
    if (!justLeft(tab,tid) || !viewValid || !row?.onLeave || row.replyId !== replyId ||
        left.seen !== replyId || [...views.values()].some(v => v.active === tid || v.drafts.includes(tid)) ||
        (row.unread && !(left.at - left.seenAt >= 2000))) return false;
    departed.set(tid,replyId);
    recomputeAll();
    return durable;
  }

  function snapshot() {
    return {
      ok: lastOkAt > 0 && lastError === null && durable && holdsValid,
      asOf: lastOkAt || null,
      error: lastError,
      threads,
    };
  }

  function dispose() {
    if (worker) {
      try { worker.terminate(); } catch {}
      worker = null;
    }
  }

  return { tick, fresh, updateView, justLeft, confirmLeave, confirmDone, finishDone, snapshot, applyHold, dispose };
}
