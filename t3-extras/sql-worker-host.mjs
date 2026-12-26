/**
 * Shared single-flight SQLite Worker host.
 * Guarantees at most ONE Worker thread exists per subsystem at any time:
 * - Never calls Worker.terminate() on a normal query timeout (C++ sqlite3_step cannot be interrupted
 *   by terminate(), and discarding the worker throws away resumable scan cursors and spawns zombie
 *   scanners that pin T3's WAL checkpoints).
 * - While a timed-out query is still draining in the worker, subsequent calls immediately fail fast
 *   with `{ ok: false, error: "timeout" }` without spawning another Worker.
 * - Guards terminate() on close() so it is called at most once (preventing MaxListenersExceededWarning).
 */
import { Worker } from "node:worker_threads";

export function createSqlWorkerHost(workerUrl, opts = {}) {
  const execArgv = opts.execArgv;
  let worker = null;
  let closed = false;
  let terminating = false;
  let busy = false;
  let reqId = 0;
  let pendingId = 0;
  let pendingResolve = null;
  let pendingTimer = null;
  const stats = { requests: 0, timeouts: 0, busyRejects: 0, exits: 0, errors: 0 };

  function finishPending(res) {
    if (pendingTimer) {
      clearTimeout(pendingTimer);
      pendingTimer = null;
    }
    const resolve = pendingResolve;
    pendingResolve = null;
    pendingId = 0;
    if (resolve) resolve(res);
  }

  function ensureWorker() {
    if (worker) return worker;
    const child = execArgv ? new Worker(workerUrl, { execArgv }) : new Worker(workerUrl);
    child.unref();
    terminating = false;
    child.on("message", (msg) => {
      if (worker !== child) return;
      busy = false;
      if (pendingResolve && msg?.id === pendingId) {
        finishPending(msg);
      }
    });
    const onDown = (code) => {
      if (worker !== child) return;
      worker = null;
      busy = false;
      terminating = false;
      if (code === "exit") stats.exits++;
      else stats.errors++;
      finishPending({ ok: false, error: code });
    };
    child.on("error", () => onDown("worker"));
    child.on("exit", () => onDown("exit"));
    worker = child;
    return child;
  }

  function request(payload, timeoutMs) {
    if (closed) return Promise.resolve({ ok: false, error: "closed" });
    if (busy) {
      stats.busyRejects++;
      return Promise.resolve({ ok: false, error: "timeout" });
    }
    let child;
    try {
      child = ensureWorker();
    } catch (err) {
      return Promise.resolve({ ok: false, error: typeof err?.code === "string" ? err.code : "worker" });
    }
    const id = ++reqId;
    stats.requests++;
    busy = true;
    pendingId = id;
    return new Promise((resolve) => {
      pendingResolve = resolve;
      pendingTimer = setTimeout(() => {
        stats.timeouts++;
        // Keep `busy = true` and keep `worker` alive so no zombie worker can spawn and
        // any in-worker scan cursor survives once the C++ SQLite step completes.
        finishPending({ ok: false, error: "timeout" });
      }, timeoutMs);
      pendingTimer.unref();
      try {
        child.postMessage({ ...payload, id });
      } catch (err) {
        busy = false;
        finishPending({ ok: false, error: typeof err?.code === "string" ? err.code : "worker" });
      }
    });
  }

  function close() {
    closed = true;
    finishPending({ ok: false, error: "closed" });
    const cur = worker;
    if (cur && !terminating) {
      terminating = true;
      worker = null;
      busy = false;
      try { cur.terminate().catch?.(() => {}); } catch {}
    }
  }

  function getStats() {
    return { ...stats, busy, activeWorker: worker !== null };
  }

  return { request, close, stats: getStats };
}
