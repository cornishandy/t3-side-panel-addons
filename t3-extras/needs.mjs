/**
 * "Needs you" sidebar pills: service I/O, bounded persistence, and read-only SQLite worker coordination.
 *  - Runs one read-only worker (`needs-sql-worker.mjs`) with a hard timeout (2.5 s) and single-flight polling.
 *  - Persists ONLY non-sensitive metadata across restarts in `needs-state.json` (0600 atomic write):
 *      * `lastSeq` (last observed orchestration_events sequence),
 *      * `liveCardMap` (request_id -> command_id, bounded to 2,000 newest entries),
 *      * `finalWrites` (message_id -> { seq, ms, hash, draftSeq, draftMs, unchangedThroughSeq }, bounded to 2,000 entries).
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

export function createNeeds(opts = {}) {
  const home = opts.home ?? os.homedir();
  const statev2 = opts.statev2 ?? path.join(home, ".t3/userdata/statev2.sqlite");
  const persistFile = opts.persistFile ?? null;
  const log = opts.log ?? (() => {});
  const now = opts.now ?? (() => Date.now());
  const timeoutMs = Number(opts.timeoutMs) || 2500;
  const deadlineMs = Number(opts.deadlineMs) || 1800;
  const cap = Math.max(1, Math.min(3000, Number(opts.cap) || 2000));
  const workerUrl = opts.workerUrl ?? new URL("./needs-sql-worker.mjs", import.meta.url);

  let worker = null;
  let reqId = 0;
  const waiting = new Map();
  let inflight = null;

  // In-memory snapshot & incremental cache
  let threads = {}; // threadId -> { n, topics, more, replyId, completedAt, shelf, countsOnHidden, projectId }
  let fingerprints = {};
  let lastOkAt = 0;
  let lastError = null;
  let lastStats = null;

  // Persisted live observations & off-thread fingerprints (hashes & IDs only, never user text)
  let persisted = { lastSeq: null, liveCardMap: {}, finalWrites: {}, actionSeqs: {}, cleanFps: {} };
  let persistedDirty = false;
  let lastSaveAt = 0;

  function loadPersisted() {
    if (!persistFile) return;
    try {
      const st = fs.lstatSync(persistFile);
      if (!st.isFile() || st.size > 4 * 1024 * 1024) return;
      const raw = JSON.parse(fs.readFileSync(persistFile, "utf8"));
      if (raw && typeof raw === "object") {
        persisted = {
          lastSeq: Number.isInteger(raw.lastSeq) ? raw.lastSeq : null,
          liveCardMap: raw.liveCardMap && typeof raw.liveCardMap === "object" ? trimMapObj(raw.liveCardMap, 4000) : {},
          finalWrites: raw.finalWrites && typeof raw.finalWrites === "object" ? trimMapObj(raw.finalWrites, 8000) : {},
          actionSeqs: raw.actionSeqs && typeof raw.actionSeqs === "object" ? trimMapObj(raw.actionSeqs, 8000) : {},
          cleanFps: raw.cleanFps && typeof raw.cleanFps === "object" ? trimMapObj(raw.cleanFps, 3000) : {},
        };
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

  function savePersisted(force = false) {
    if (!persistFile || !persistedDirty) return;
    const t = now();
    if (!force && t - lastSaveAt < 15_000) return;
    persistedDirty = false;
    lastSaveAt = t;
    const tmp = `${persistFile}.${process.pid}.tmp`;
    try {
      const fd = fs.openSync(tmp, "wx", 0o600);
      try {
        fs.writeFileSync(fd, JSON.stringify(persisted));
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(tmp, persistFile);
    } catch {
      try { fs.unlinkSync(tmp); } catch {}
    }
  }

  function foldObservations(liveCardLinks, msgObs, actionObs, nextSeq, eligibleSet) {
    const changed = foldObservationsInto(persisted, {
      liveCardLinks,
      msgObs,
      actionObs,
      nextSeq,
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
        lastStats = res.stats || null;
        const eligibleSet = new Set(res.eligibleIds || []);
        foldObservations(res.liveCardLinks, res.msgObs, res.actionObs, res.nextSeq, eligibleSet);

        const nextThreads = {};
        for (const [tid, val] of Object.entries(threads)) {
          if (eligibleSet.has(tid)) nextThreads[tid] = val;
        }
        for (const [tid, val] of Object.entries(res.updates || {})) {
          if (val) nextThreads[tid] = val;
          else delete nextThreads[tid];
        }
        threads = nextThreads;

        // Keep fingerprints only for eligible threads; drop deferred touched threads so next poll re-evaluates them (S5 fix)
        const deferredSet = new Set(res.deferredTouched || []);
        const nextFps = {};
        const nextClean = {};
        for (const tid of eligibleSet) {
          if (deferredSet.has(tid)) continue;
          const fp = Object.hasOwn(res.fingerprints || {}, tid)
            ? res.fingerprints[tid]
            : (Object.hasOwn(fingerprints, tid) ? fingerprints[tid] : null);
          if (fp !== null) {
            nextFps[tid] = fp;
            if (!Object.hasOwn(threads, tid)) nextClean[tid] = fp;
          }
        }
        fingerprints = nextFps;
        if (Object.keys(nextClean).length !== Object.keys(persisted.cleanFps).length) persistedDirty = true;
        persisted.cleanFps = nextClean;

        if (res.stats?.brokenCount > 0) {
          log(`needs: ${res.stats.brokenCount} thread(s) had contradictory event facts (kept off)`);
        }
        if (res.stats?.budgetSkipped > 0) {
          log(`needs: ${res.stats.budgetSkipped} thread(s) exceeded per-thread budget (kept off)`);
        }
        savePersisted(false);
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
