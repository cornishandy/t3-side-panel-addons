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
const burnJoinedSql = (driver, instance) => `SELECT pt.thread_id AS t, ${driver} AS p, ${instance} AS i,
  json_extract(pt.payload_json, '$.nativeThreadRef.nativeId') AS n
  FROM orchestration_v2_projection_threads t
  JOIN orchestration_v2_projection_provider_threads pt ON pt.thread_id = t.thread_id
  WHERE t.deleted_at IS NULL AND t.archived_at IS NULL
    AND t.updated_at >= ? AND pt.updated_at >= ?
  ORDER BY pt.updated_at DESC LIMIT ?`;

const burnFallbackSql = (driver, instance) => `SELECT thread_id AS t, ${driver} AS p, ${instance} AS i,
  json_extract(payload_json, '$.nativeThreadRef.nativeId') AS n
  FROM orchestration_v2_projection_provider_threads
  WHERE updated_at >= ? ORDER BY updated_at DESC LIMIT ?`;

function hasActiveThreadJoin(db) {
  const row = db.prepare(
    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'orchestration_v2_projection_threads'",
  ).get();
  if (!row) return false;
  const cols = new Set(
    db.prepare("PRAGMA table_info(orchestration_v2_projection_threads)").all().map((c) => c.name),
  );
  return cols.has("thread_id") && cols.has("updated_at") && cols.has("deleted_at") && cols.has("archived_at");
}

parentPort.on("message", ({ id, file, cutoff, limit }) => {
  let db = null;
  try {
    const url = pathToFileURL(file);
    url.search = "?mode=ro";
    db = new DatabaseSync(url, { readOnly: true, timeout: 500 });
    db.exec("PRAGMA query_only = ON");
    const columns = new Set(db.prepare("PRAGMA table_info(orchestration_v2_projection_provider_threads)").all().map((c) => c.name));
    const useJoin = hasActiveThreadJoin(db);
    const col = (name) => (useJoin ? `pt.${name}` : name);
    const driver = columns.has("driver") ? `COALESCE(NULLIF(${col("driver")}, ''), ${col("provider")})` : col("provider");
    const instance = columns.has("provider_instance_id")
      ? `COALESCE(NULLIF(${col("provider_instance_id")}, ''), ${col("provider")})`
      : col("provider");
    const sql = useJoin ? burnJoinedSql(driver, instance) : burnFallbackSql(driver, instance);
    const rows = useJoin
      ? db.prepare(sql).all(String(cutoff), String(cutoff), Number(limit))
      : db.prepare(sql).all(String(cutoff), Number(limit));
    parentPort.postMessage({ id, rows });
  } catch (error) {
    parentPort.postMessage({ id, error: typeof error?.code === "string" ? error.code : "sqlite" });
  } finally {
    try {
      db?.close();
    } catch {}
  }
});
