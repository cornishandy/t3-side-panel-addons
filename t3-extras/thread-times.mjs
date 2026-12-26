/**
 * Lightweight per-thread timestamp service (`at`, `ageAt`, `settledAt`, `snoozedUntil`).
 * Runs one read-only SQLite worker (`thread-times-sql-worker.mjs`) with single-flight polling,
 * in-worker incremental caching, and bounded timeout. Never returns titles or message text.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createSqlWorkerHost } from "./sql-worker-host.mjs";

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

  const workerHost = createSqlWorkerHost(workerUrl);
  let inflight = null;

  let threads = Object.create(null);
  let lastOkAt = 0;
  let lastError = null;
  let lastDurationMs = null;
  let lastStats = null;
  let cachedSnap = null;
  let cachedEnvId = null;

  function runWorker(nowMs) {
    return workerHost.request({ statev2, nowMs, cap }, timeoutMs);
  }

  function tick() {
    if (inflight) return inflight;
    inflight = (async () => {
      const ts = now();
      if (!fs.existsSync(statev2)) {
        lastError = "missing";
        cachedSnap = null;
        return snapshot();
      }
      const started = Date.now();
      const res = await runWorker(ts);
      lastDurationMs = Math.max(0, Date.now() - started);
      if (res && res.ok && res.threads && typeof res.threads === "object") {
        threads = res.threads;
        lastOkAt = ts;
        lastError = null;
        lastStats = res.stats ?? null;
        cachedSnap = null;
      } else {
        lastError = res?.error || "read";
        cachedSnap = null;
      }
      return snapshot();
    })().finally(() => {
      inflight = null;
    });
    return inflight;
  }

  function snapshot() {
    const envId = getLocalEnvironmentId() || null;
    if (!cachedSnap || cachedEnvId !== envId) {
      cachedEnvId = envId;
      cachedSnap = {
        ok: lastOkAt > 0 && lastError === null,
        asOf: lastOkAt || null,
        localEnvironmentId: envId,
        error: lastError,
        threads,
      };
    }
    return cachedSnap;
  }

  function dispose() {
    workerHost.close();
  }

  return {
    tick,
    snapshot,
    dispose,
    workerStats: () => ({ ...workerHost.stats(), lastDurationMs, lastStats }),
  };
}
