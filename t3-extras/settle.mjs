/**
 * Unified 4-state sidebar settle status service:
 *  - Runs one read-only SQLite worker (`settle-sql-worker.mjs`) with single-flight polling.
 *  - Persists explicit user reading overrides ("Keep to read" / "Done reading") in bounded
 *    0600 atomic `read-holds.json` (IDs, modes, timestamps ONLY — never titles or message bodies).
 *  - Publishes compact 0600 atomic `settle-status.json` (IDs, states, autoSettleAllowed ONLY)
 *    so the auto-settler and sidebar share the exact same source of truth.
 */
import fs from "node:fs";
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
  let lastOkAt = 0;
  let lastError = null;

  function loadHolds() {
    const raw = readJsonPrivate(holdsFile);
    const src = raw?.holds && typeof raw.holds === "object" ? raw.holds : {};
    const clean = Object.create(null);
    for (const [tid, entry] of Object.entries(src)) {
      if (!entry || typeof entry !== "object") continue;
      const check = sanitizeReadHoldInput({ threadId: tid, action: entry.mode, replyId: entry.replyId ?? null });
      if (!check || check.action === "clear") continue;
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
    try {
      writeAtomicPrivate(holdsFile, { version: 1, updatedAt: new Date(now()).toISOString(), holds });
    } catch (err) {
      log(`settle holds write failed: ${err.message}`);
    }
  }

  function recomputeAll(asOf = now()) {
    const needsMap = getNeedsThreads() || {};
    const prelim = {};
    for (const [tid, facts] of Object.entries(rawFacts)) {
      const hold = holds[tid] || null;
      const needsOverride = needsMap[tid] || null;
      prelim[tid] = classifyThreadState({ ...facts, needsOverride }, hold);
    }
    const next = applyGroupSettleGate(prelim, rawFacts);
    const diskThreads = {};
    for (const [tid, cls] of Object.entries(next)) {
      // Non-sensitive status receipt for auto-settlers (no titles, topics, or message text)
      diskThreads[tid] = {
        state: cls.state,
        workingKind: cls.workingKind || null,
        holdKind: cls.holdKind || null,
        autoSettleAllowed: cls.autoSettleAllowed,
        unread: cls.unread,
        holdMode: cls.holdMode,
        replyId: cls.replyId,
        replyAt: cls.replyAt,
        lastHumanVisitAt: cls.lastHumanVisitAt,
        pinned: cls.pinned,
        groupId: cls.groupId || null,
      };
    }
    threads = next;
    try {
      writeAtomicPrivate(statusFile, {
        version: 1,
        asOf,
        asOfIso: new Date(asOf).toISOString(),
        threads: diskThreads,
      });
    } catch (err) {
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
      if (worker === w) worker = null;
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

  function applyHold(input) {
    const clean = sanitizeReadHoldInput(input);
    if (!clean) return { ok: false, error: "invalid" };
    const ts = now();
    const knownReplyId = clean.replyId ?? rawFacts[clean.threadId]?.lastReplyId ?? null;
    if (clean.action === "clear") {
      delete holds[clean.threadId];
    } else {
      holds[clean.threadId] = { mode: clean.action, replyId: knownReplyId, at: ts };
    }
    saveHolds();
    recomputeAll(ts);
    return { ok: true, threadId: clean.threadId, thread: threads[clean.threadId] || null, hold: holds[clean.threadId] || null };
  }

  function snapshot() {
    return {
      ok: lastOkAt > 0 && lastError === null,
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

  return { tick, snapshot, applyHold, dispose };
}
