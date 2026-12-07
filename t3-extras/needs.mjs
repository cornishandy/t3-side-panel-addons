/**
 * "Needs you" sidebar pills: service I/O, bounded persistence, and read-only SQLite worker coordination.
 *  - Runs one read-only worker (`needs-sql-worker.mjs`) with a hard timeout (4.5 s) and single-flight polling.
 *  - Persists ONLY non-sensitive metadata across restarts in `needs-state.json` (0600 atomic write):
 *      * `lastSeq` (last observed orchestration_events sequence),
 *      * `liveCardMap` (request_id -> { cid, tid } or quarantined conflict, bounded to 4,000 entries, never evicted on archive),
 *      * `finalWrites` (assistant message_id -> { tid, seq, ms, lastHash, ... }, bounded to 8,000 entries),
 *      * `actionSeqs` (user message / resolved card id -> { tid, seq, ms }, bounded to 8,000 entries),
 *      * `threadSv` (thread_id -> latest observed stream_version, bounded to 8,000 entries),
 *      * `cleanFps` (unchanged OFF-thread fingerprints, bounded to 3,000 entries; never budget-skipped rows).
 *    NEVER stores raw message bodies, titles, prompts, or secrets.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { foldObservationsInto } from "./needs-core.mjs";

function trimMapObj(obj, maxEntries) {
  const keys = Object.keys(obj);
  if (keys.length <= maxEntries) return obj;
  const out = {};
  for (const k of keys.slice(keys.length - maxEntries)) out[k] = obj[k];
  return out;
}

function trimLiveCardMap(obj, maxEntries) {
  const keys = Object.keys(obj);
  const normal = keys.filter((k) => !(obj[k] && typeof obj[k] === "object" && obj[k].conflict));
  if (normal.length <= maxEntries) return obj;
  const drop = new Set(normal.slice(0, normal.length - maxEntries));
  const out = {};
  for (const k of keys) if (!drop.has(k)) out[k] = obj[k];
  return out;
}

export function createNeeds(opts = {}) {
  const home = opts.home ?? os.homedir();
  const statev2 = opts.statev2 ?? path.join(home, ".t3/userdata/statev2.sqlite");
  const persistFile = opts.persistFile ?? null;
  const log = opts.log ?? (() => {});
  const now = opts.now ?? (() => Date.now());
  const timeoutMs = Number(opts.timeoutMs) || 4500;
  const deadlineMs = Number(opts.deadlineMs) || 1800;
  const cap = Math.max(1, Math.min(3000, Number(opts.cap) || 2000));
  const workerUrl = opts.workerUrl ?? new URL("./needs-sql-worker.mjs", import.meta.url);

  let worker = null;
  let reqId = 0;
  const waiting = new Map();
  let inflight = null;

  // In-memory snapshot & incremental cache
  let threads = {}; // threadId -> { n, topics, more, replyId, completedAt, shelf, countsOnHidden, projectId }
  const threadShelfMeta = new Map(); // tid -> { settledAt, settledOverride, snoozedAt, snoozedUntil }
  let fingerprints = {};
  const budgetAttempts = new Map(); // tid -> { fp, count } (allows 3 retries before in-memory cooldown; never persisted)
  const budgetCooled = new Map(); // tid -> fp (in-memory cooldown ONLY; never written to cleanFps)
  const seenBroken = new Set(); // running set of thread IDs with broken pools (Rule 10(d))
  let lastOkAt = 0;
  let lastError = null;
  let lastStats = null;

  // Persisted live observations & off-thread fingerprints (hashes & IDs only, never user text)
  const NEEDS_PARSER_VERSION = 3; // bump when parseNeedsFooter/SQL pre-filter recognizes new footer formats so stale cleanFps re-evaluate once
  let persisted = { parserVersion: NEEDS_PARSER_VERSION, lastSeq: null, liveCardMap: {}, finalWrites: {}, actionSeqs: {}, threadSv: {}, cleanFps: {} };
  let persistedDirty = false;
  let lastSaveAt = 0;

  function loadPersisted() {
    if (!persistFile) return;
    try {
      const st = fs.lstatSync(persistFile);
      if (!st.isFile() || st.size > 64 * 1024 * 1024) return;
      const raw = JSON.parse(fs.readFileSync(persistFile, "utf8"));
      if (raw && typeof raw === "object") {
        // R5 B3 fix: expand optional compact cidDict back into liveCardMap conflict entries
        const rawLive = raw.liveCardMap && typeof raw.liveCardMap === "object" ? raw.liveCardMap : {};
        const cidDict = Array.isArray(raw.cidDict) ? raw.cidDict : null;
        let expandedLive = rawLive;
        if (cidDict) {
          expandedLive = {};
          for (const [k, v] of Object.entries(rawLive)) {
            if (v && typeof v === "object" && v.conflict && Array.isArray(v.cidIdx)) {
              expandedLive[k] = {
                conflict: true,
                cids: v.cidIdx.map((i) => cidDict[i]).filter((c) => typeof c === "string"),
                tid: v.tid ?? null,
              };
            } else {
              expandedLive[k] = v;
            }
          }
        }
        const sameParser = raw.parserVersion === NEEDS_PARSER_VERSION;
        persisted = {
          parserVersion: NEEDS_PARSER_VERSION,
          lastSeq: Number.isInteger(raw.lastSeq) ? raw.lastSeq : null,
          liveCardMap: trimLiveCardMap(expandedLive, 4000),
          finalWrites: raw.finalWrites && typeof raw.finalWrites === "object" ? trimMapObj(raw.finalWrites, 8000) : {},
          actionSeqs: raw.actionSeqs && typeof raw.actionSeqs === "object" ? trimMapObj(raw.actionSeqs, 8000) : {},
          threadSv: raw.threadSv && typeof raw.threadSv === "object" ? trimMapObj(raw.threadSv, 8000) : {},
          cleanFps: sameParser && raw.cleanFps && typeof raw.cleanFps === "object" ? trimMapObj(raw.cleanFps, 3000) : {},
        };
        if (!sameParser) persistedDirty = true;
        // Seed in-memory fingerprints from known-OFF threads so cold restarts skip unchanged old threads
        for (const [tid, fp] of Object.entries(persisted.cleanFps)) {
          if (typeof fp === "string") fingerprints[tid] = fp;
        }
      }
    } catch {
      // Missing or corrupt cache: start fresh cleanly
    }
  }
  loadPersisted();

  function serializePersisted() {
    // R5 B3 fix: if shared cids repeat across many conflict entries, compact via cidDict so the state file stays small & reloadable
    const cidCounts = new Map();
    let totalCidRefs = 0;
    for (const v of Object.values(persisted.liveCardMap || {})) {
      if (v && typeof v === "object" && v.conflict && Array.isArray(v.cids)) {
        totalCidRefs += v.cids.length;
        for (const c of v.cids) cidCounts.set(c, (cidCounts.get(c) || 0) + 1);
      }
    }
    if (totalCidRefs <= 256 || cidCounts.size >= totalCidRefs) {
      return JSON.stringify(persisted);
    }
    const cidDict = [];
    const cidToIdx = new Map();
    const compactLive = {};
    for (const [k, v] of Object.entries(persisted.liveCardMap)) {
      if (v && typeof v === "object" && v.conflict && Array.isArray(v.cids)) {
        const cidIdx = [];
        for (const c of v.cids) {
          let idx = cidToIdx.get(c);
          if (idx === undefined) {
            idx = cidDict.length;
            cidDict.push(c);
            cidToIdx.set(c, idx);
          }
          cidIdx.push(idx);
        }
        compactLive[k] = { conflict: true, cidIdx, tid: v.tid ?? null };
      } else {
        compactLive[k] = v;
      }
    }
    return JSON.stringify({ ...persisted, liveCardMap: compactLive, cidDict });
  }

  function savePersisted(force = false) {
    if (!persistFile || !persistedDirty) return;
    const t = now();
    if (!force && t - lastSaveAt < 15_000) return;
    const tmp = `${persistFile}.${process.pid}.tmp`;
    try {
      const fd = fs.openSync(tmp, "wx", 0o600);
      try {
        fs.writeFileSync(fd, serializePersisted());
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(tmp, persistFile);
      // R5 S1 fix: only clear dirty flag and advance lastSaveAt after durable atomic rename succeeds
      persistedDirty = false;
      lastSaveAt = t;
    } catch {
      try { fs.unlinkSync(tmp); } catch {}
    }
  }

  function foldObservations(liveCardLinks, quarantinedCards, msgObs, actionObs, svGaps, threadSvUpdates, nextSeq, hadGap, eligibleSet) {
    const changed = foldObservationsInto(persisted, {
      liveCardLinks,
      quarantinedCards,
      msgObs,
      actionObs,
      svGaps,
      threadSvUpdates,
      nextSeq,
      hadGap,
      eligibleIds: eligibleSet,
    });
    if (changed) persistedDirty = true;
  }

  function getWorker() {
    if (worker) return worker;
    const child = new Worker(workerUrl, { execArgv: [] });
    child.unref();
    child.on("message", (m) => {
      const w = waiting.get(m?.id);
      if (w) {
        waiting.delete(m.id);
        w(m);
      }
    });
    child.on("error", () => {});
    child.on("exit", () => {
      if (worker !== child) return;
      worker = null;
      for (const w of waiting.values()) w({ ok: false, error: "exit" });
      waiting.clear();
    });
    worker = child;
    return child;
  }

  function queryWorker() {
    const id = ++reqId;
    return new Promise((resolve) => {
      let settled = false;
      const finish = (res) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        waiting.delete(id);
        resolve(res);
      };
      const timer = setTimeout(() => {
        const cur = worker;
        worker = null;
        cur?.terminate();
        finish({ ok: false, error: "timeout" });
      }, timeoutMs);
      waiting.set(id, finish);
      try {
        getWorker().postMessage({
          id,
          file: statev2,
          cap,
          fingerprints,
          persisted,
          sinceSeq: persisted.lastSeq,
          deadlineMs,
        });
      } catch {
        finish({ ok: false, error: "worker" });
      }
    });
  }

  function tick() {
    if (inflight) return inflight;
    inflight = queryWorker()
      .then((res) => {
        if (!res?.ok) {
          lastError = res?.error || "read";
          return snapshot();
        }
        lastError = null;
        lastOkAt = now();
        const eligibleSet = new Set(res.eligibleIds || []);
        foldObservations(
          res.liveCardLinks,
          res.quarantinedCards,
          res.msgObs,
          res.actionObs,
          res.svGaps,
          res.threadSvUpdates,
          res.nextSeq,
          Boolean(res.hadGap),
          eligibleSet,
        );

        if (res.shelfMeta && typeof res.shelfMeta === "object") {
          threadShelfMeta.clear();
          for (const [tid, meta] of Object.entries(res.shelfMeta)) {
            if (meta) threadShelfMeta.set(tid, meta);
          }
        }

        const deferredSet = new Set(res.deferredTouched || []);
        const nextThreads = {};
        for (const [tid, val] of Object.entries(threads)) {
          // R3 B3 fix: fail safe (clear stale mark immediately) for any touched/changed thread deferred past tick deadline
          if (eligibleSet.has(tid) && !deferredSet.has(tid)) nextThreads[tid] = val;
        }
        for (const [tid, val] of Object.entries(res.updates || {})) {
          if (val) nextThreads[tid] = val;
          else delete nextThreads[tid];
        }
        // R10 B3 fix: recompute snooze/settled shelf & countsOnHidden against live clock even on partial/incremental polls
        const curMs = now();
        for (const [tid, val] of Object.entries(nextThreads)) {
          const meta = threadShelfMeta.get(tid);
          const settledAtMs = typeof meta?.settledAt === "string" && meta.settledAt ? Date.parse(meta.settledAt) : NaN;
          const snoozedAtMs = typeof meta?.snoozedAt === "string" && meta.snoozedAt ? Date.parse(meta.snoozedAt) : NaN;
          const snoozedUntilMs = typeof meta?.snoozedUntil === "string" && meta.snoozedUntil ? Date.parse(meta.snoozedUntil) : NaN;
          const isSettled = meta ? (meta.settledOverride === "settled" || meta.settledOverride === true || meta.settledOverride === 1 || (meta.settledOverride == null && Boolean(meta.settledAt))) : false;
          const isSnoozed = Number.isFinite(snoozedUntilMs) && snoozedUntilMs > curMs;
          const shelf = isSnoozed ? "snoozed" : isSettled ? "settled" : "main";
          const compMs = typeof val.completedAt === "string" && val.completedAt ? Date.parse(val.completedAt) : NaN;
          let countsOnHidden = true;
          if (shelf === "settled") {
            countsOnHidden = !Number.isFinite(settledAtMs) || !Number.isFinite(compMs) ? true : settledAtMs < compMs;
          } else if (shelf === "snoozed") {
            countsOnHidden = !Number.isFinite(snoozedAtMs) || !Number.isFinite(compMs) ? true : snoozedAtMs < compMs;
          }
          if (val.shelf !== shelf || val.countsOnHidden !== countsOnHidden) {
            nextThreads[tid] = { ...val, shelf, countsOnHidden };
          }
        }
        threads = nextThreads;

        // S-A & Blocker 5 fix: allow up to 3 retries on budget skips before cooling down in memory;
        // NEVER clear cooldown on a cached cooldown skip and NEVER persist cooled threads into cleanFps.
        const budgetSet = new Set();
        for (const item of res.budgetSkippedIds || []) {
          const [tid, fp] = item;
          budgetSet.add(tid);
          const prev = budgetAttempts.get(tid);
          const count = prev && prev.fp === fp ? prev.count + 1 : 1;
          budgetAttempts.set(tid, { fp, count });
          if (count >= 3) budgetCooled.set(tid, fp);
          else budgetCooled.delete(tid);
        }
        for (const tid of Object.keys(res.updates || {})) {
          if (!budgetSet.has(tid)) {
            budgetAttempts.delete(tid);
            budgetCooled.delete(tid);
          }
        }
        for (const [tid, entry] of [...budgetAttempts.entries()]) {
          if (!eligibleSet.has(tid)) {
            budgetAttempts.delete(tid);
            budgetCooled.delete(tid);
          } else if (!budgetSet.has(tid) && Object.hasOwn(res.fingerprints || {}, tid) && res.fingerprints[tid] !== entry.fp) {
            budgetAttempts.delete(tid);
            budgetCooled.delete(tid);
          }
        }
        for (const [tid, coolFp] of [...budgetCooled.entries()]) {
          if (!eligibleSet.has(tid)) {
            budgetCooled.delete(tid);
          } else if (!budgetSet.has(tid) && Object.hasOwn(res.fingerprints || {}, tid) && res.fingerprints[tid] !== coolFp) {
            budgetCooled.delete(tid);
          }
        }

        // Keep fingerprints only for eligible threads; drop deferred touched threads so next poll re-evaluates them (S5 fix)
        const nextFps = {};
        const nextClean = {};
        for (const tid of eligibleSet) {
          if (deferredSet.has(tid)) continue;
          if (budgetSet.has(tid)) {
            const cool = budgetCooled.get(tid);
            if (cool) nextFps[tid] = cool; // in-memory cooldown only, never cleanFps
            continue;
          }
          const fp = Object.hasOwn(res.fingerprints || {}, tid)
            ? res.fingerprints[tid]
            : (Object.hasOwn(fingerprints, tid) ? fingerprints[tid] : null);
          if (fp !== null) {
            nextFps[tid] = fp;
            if (!Object.hasOwn(threads, tid) && !budgetCooled.has(tid)) nextClean[tid] = fp;
          }
        }
        fingerprints = nextFps;
        const prevCleanKeys = Object.keys(persisted.cleanFps);
        const nextCleanKeys = Object.keys(nextClean);
        let cleanChanged = prevCleanKeys.length !== nextCleanKeys.length;
        if (!cleanChanged) {
          for (const k of nextCleanKeys) {
            if (persisted.cleanFps[k] !== nextClean[k]) { cleanChanged = true; break; }
          }
        }
        if (cleanChanged) persistedDirty = true;
        persisted.cleanFps = nextClean;

        const brokenIds = Array.isArray(res.brokenIds) ? res.brokenIds : [];
        for (const tid of brokenIds) seenBroken.add(tid);
        lastStats = res.stats ? { ...res.stats, partial: Boolean(res.partial), brokenTotal: seenBroken.size } : null;

        if (brokenIds.length > 0) {
          log(`needs: broken pool(s) on [${brokenIds.join(", ")}] (kept off; running total ${seenBroken.size})`);
        } else if (res.stats?.brokenCount > 0) {
          log(`needs: ${res.stats.brokenCount} thread(s) had contradictory event facts (kept off; running total ${seenBroken.size})`);
        }
        if (res.stats?.budgetSkipped > 0) {
          log(`needs: ${res.stats.budgetSkipped} thread(s) exceeded per-thread budget (kept off)`);
        }
        savePersisted(Boolean(res.quarantinedCards?.length));
        return snapshot();
      })
      .finally(() => {
        inflight = null;
      });
    return inflight;
  }

  function snapshot() {
    return {
      ok: lastOkAt > 0 && !lastError,
      asOf: lastOkAt || null,
      error: lastError,
      threads,
      stats: lastStats,
    };
  }

  function dispose() {
    savePersisted(true);
    worker?.terminate();
    worker = null;
  }

  return { tick, snapshot, dispose, _persisted: () => persisted };
}
