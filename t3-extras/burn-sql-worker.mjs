/**
 * The burn tells' one SQLite reader, in a worker so the service can time it out (a busy timeout
 * alone doesn't bound a query). Each request opens T3's statev2.sqlite read-only (file:…?mode=ro),
 * reads the required projection, and closes it: no transaction is ever held between ticks. Never writes.
 */
import { parentPort } from "node:worker_threads";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

// updated_at is ISO text ("2026-10-20T04:10:46.071Z"), so the cutoff is bound as ISO text too
// (datetime('now', …) gives "2026-10-20 03:31:00", which every same-day row sorts after).
const burnSql = (driver, instance) => `SELECT thread_id AS t, ${driver} AS p, ${instance} AS i,
  json_extract(payload_json, '$.nativeThreadRef.nativeId') AS n
  FROM orchestration_v2_projection_provider_threads
  WHERE updated_at >= ? ORDER BY updated_at DESC LIMIT ?`;

function threadProvider(db, threadId, exactId) {
  const columns = new Set(db.prepare("PRAGMA table_info(orchestration_v2_projection_threads)").all().map((c) => c.name));
  if (!columns.has("thread_id")) return null;
  const instance = columns.has("provider_instance_id") ? "NULLIF(provider_instance_id, '')" : "NULL";
  const provider = columns.has("default_provider") ? "NULLIF(default_provider, '')" : "NULL";
  const payload = columns.has("payload_json")
    ? "CASE WHEN json_valid(payload_json) THEN NULLIF(json_extract(payload_json, '$.providerInstanceId'), '') END"
    : "NULL";
  const ids = [threadId, `mcp:${threadId}`];
  const current = db.prepare(`SELECT COALESCE(${instance}, ${payload}, ${provider}) AS instanceId,
    ${provider} AS defaultProvider
    FROM orchestration_v2_projection_threads
    WHERE thread_id IN (?, ?) ORDER BY (thread_id = ?) DESC LIMIT 1`).get(...ids, exactId);
  if (typeof current?.instanceId !== "string") return null;
  const sessionColumns = new Set(db.prepare("PRAGMA table_info(orchestration_v2_projection_provider_threads)").all().map((c) => c.name));
  let session;
  if (sessionColumns.has("provider_instance_id")) {
    const driver = sessionColumns.has("driver") ? "COALESCE(NULLIF(driver, ''), provider)" : "provider";
    session = db.prepare(`SELECT ${driver} AS driver
      FROM orchestration_v2_projection_provider_threads
      WHERE thread_id IN (?, ?) AND COALESCE(NULLIF(provider_instance_id, ''), provider) = ?
      ORDER BY updated_at DESC LIMIT 1`).get(...ids, current.instanceId);
  }
  const driver = session?.driver ?? current.defaultProvider;
  return typeof driver === "string" ? { driver, instanceId: current.instanceId } : null;
}

parentPort.on("message", ({ id, file, op, cutoff, limit, threadId, exactId }) => {
  let db = null;
  try {
    const url = pathToFileURL(file);
    url.search = "?mode=ro";
    db = new DatabaseSync(url, { readOnly: true, timeout: 500 });
    if (op === "threadProvider") {
      parentPort.postMessage({ id, provider: threadProvider(db, threadId, exactId) });
    } else {
      const columns = new Set(db.prepare("PRAGMA table_info(orchestration_v2_projection_provider_threads)").all().map((c) => c.name));
      const driver = columns.has("driver") ? "COALESCE(NULLIF(driver, ''), provider)" : "provider";
      const instance = columns.has("provider_instance_id") ? "COALESCE(NULLIF(provider_instance_id, ''), provider)" : "provider";
      const rows = db.prepare(burnSql(driver, instance)).all(String(cutoff), Number(limit));
      parentPort.postMessage({ id, rows });
    }
  } catch (error) {
    parentPort.postMessage({ id, error: typeof error?.code === "string" ? error.code : "sqlite" });
  } finally {
    try {
      db?.close();
    } catch {}
  }
});
