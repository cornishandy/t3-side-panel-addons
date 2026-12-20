/**
 * Lightweight per-thread last-message timestamp service.
 * Runs one read-only SQLite worker (`thread-times-sql-worker.mjs`) with single-flight polling
 * and bounded timeout. Returns only thread IDs and epoch-ms timestamps (never titles or text).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";

export function createThreadTimes(opts = {}) {
  const home = opts.home ?? os.homedir();
  const statev2 = opts.statev2 ?? path.join(home, ".t3/userdata/statev2.sqlite");
  const getLocalEnvironmentId = typeof opts.getLocalEnvironmentId === "function"
    ? opts.getLocalEnvironmentId
    : () => null;
  const now = opts.now ?? (() => Date.now());
  const timeoutMs = Number(opts.timeoutMs) || 3500;
  const cap = Number(opts.cap) || 5000;
  const workerUrl = opts.workerUrl ?? new URL("./thread-times-sql-worker.mjs", import.meta.url);

  let worker = null;
  let reqId = 0;
  const waiting = new Map();
  let inflight = null;

  let threads = Object.create(null);
  let lastOkAt = 0;
  let lastError = null;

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
      w.postMessage({ id, statev2, nowMs, cap });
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
      if (res && res.ok && res.threads && typeof res.threads === "object") {
        threads = res.threads;
        lastOkAt = ts;
        lastError = null;
      } else {
        lastError = res?.error || "read";
      }
      return snapshot();
    })().finally(() => {
      inflight = null;
    });
    return inflight;
  }

  function snapshot() {
    return {
      ok: lastOkAt > 0 && lastError === null,
      asOf: lastOkAt || null,
      localEnvironmentId: getLocalEnvironmentId() || null,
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

  return { tick, snapshot, dispose };
}
