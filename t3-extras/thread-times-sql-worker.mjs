/**
 * Read-only SQLite worker for per-thread last-message timestamps.
 * Opens T3's statev2.sqlite strictly read-only (`?mode=ro` + `PRAGMA query_only = ON`),
 * reads only thread IDs, last non-housekeeping message timestamp, and settledAt (~35 ms
 * for ~1,700 threads via orchestration_v2_projection_messages_thread_created_idx), and
 * closes immediately before replying. Never returns titles, prompts, bodies, or paths.
 */
import { parentPort } from "node:worker_threads";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

const SAFE_ID_RE = /^[A-Za-z0-9:_-]{1,200}$/;
const DEFAULT_CAP = 5000;

function isoMs(s) {
  if (typeof s !== "string" || !s) return null;
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? ms : null;
}

export function scanThreadTimes({ statev2, nowMs = Date.now(), cap = DEFAULT_CAP }) {
  if (typeof statev2 !== "string" || !statev2 || statev2.includes("\0")) {
    return { ok: false, error: "read", asOf: nowMs, threads: Object.create(null) };
  }
  const limit = Math.max(1, Math.min(10000, Number(cap) || DEFAULT_CAP));
  const url = pathToFileURL(statev2);
  url.search = "?mode=ro";
  let db = null;
  try {
    db = new DatabaseSync(url, { readOnly: true, timeout: 1500 });
    db.exec("PRAGMA query_only = ON");
    const tables = new Set(
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name),
    );
    if (
      !tables.has("orchestration_v2_projection_threads")
      || !tables.has("orchestration_v2_projection_messages")
    ) {
      return { ok: false, error: "schema", asOf: nowMs, threads: Object.create(null) };
    }
    const threadCols = new Set(
      db.prepare("PRAGMA table_info(orchestration_v2_projection_threads)").all().map((c) => c.name),
    );
    const msgCols = new Set(
      db.prepare("PRAGMA table_info(orchestration_v2_projection_messages)").all().map((c) => c.name),
    );
    if (
      !threadCols.has("thread_id")
      || !threadCols.has("created_at")
      || !msgCols.has("thread_id")
      || !msgCols.has("created_at")
      || !msgCols.has("message_id")
    ) {
      return { ok: false, error: "schema", asOf: nowMs, threads: Object.create(null) };
    }

    const orderCol = threadCols.has("updated_at") ? "t.updated_at" : "t.created_at";
    const msgTimeExpr = msgCols.has("updated_at")
      ? "COALESCE(m.updated_at, m.created_at)"
      : "m.created_at";
    const hasMsgPayload = msgCols.has("payload_json") && msgCols.has("role");
    const housekeepingFilter = hasMsgPayload
      ? `AND NOT (
           m.role = 'user'
           AND json_valid(m.payload_json)
           AND (
             json_extract(m.payload_json, '$.idleCompaction') IS NOT NULL
             OR json_extract(m.payload_json, '$.notification') IS NOT NULL
             OR json_extract(m.payload_json, '$.delegatedCompletion') IS NOT NULL
           )
         )`
      : "";
    const hasThreadPayload = threadCols.has("payload_json");
    const settledSel = hasThreadPayload
      ? "CASE WHEN json_valid(t.payload_json) THEN json_extract(t.payload_json, '$.settledAt') END"
      : "NULL";
    const lineageFilter = hasThreadPayload
      ? `AND (
           NOT json_valid(t.payload_json)
           OR json_extract(t.payload_json, '$.group.id') IS NOT NULL
           OR IFNULL(json_extract(t.payload_json, '$.lineage.relationshipToParent'), '') != 'subagent'
         )`
      : "";
    const archivedFilter = threadCols.has("archived_at") ? "AND t.archived_at IS NULL" : "";
    const deletedFilter = threadCols.has("deleted_at") ? "AND t.deleted_at IS NULL" : "";

    const rows = db.prepare(`
      SELECT
        t.thread_id AS id,
        t.created_at AS createdAt,
        ${settledSel} AS settledAt,
        (
          SELECT ${msgTimeExpr}
          FROM orchestration_v2_projection_messages m
          WHERE m.thread_id = t.thread_id
            ${housekeepingFilter}
          ORDER BY m.created_at DESC, m.message_id DESC
          LIMIT 1
        ) AS lastMessageAt
      FROM orchestration_v2_projection_threads t
      WHERE 1 = 1
        ${archivedFilter}
        ${deletedFilter}
        ${lineageFilter}
      ORDER BY ${orderCol} DESC
      LIMIT ?
    `).all(limit);

    const threads = Object.create(null);
    for (const row of rows) {
      if (typeof row.id !== "string" || !SAFE_ID_RE.test(row.id)) continue;
      const at = isoMs(row.lastMessageAt) ?? isoMs(row.createdAt);
      if (at === null) continue;
      const settledAt = isoMs(row.settledAt);
      threads[row.id] = settledAt !== null ? { at, settledAt } : { at };
    }
    return { ok: true, asOf: nowMs, threads };
  } catch {
    return { ok: false, error: "read", asOf: nowMs, threads: Object.create(null) };
  } finally {
    try { db?.close(); } catch {}
  }
}

if (parentPort) {
  parentPort.on("message", (msg) => {
    const { id, statev2, nowMs, cap } = msg || {};
    try {
      const res = scanThreadTimes({ statev2, nowMs, cap });
      parentPort.postMessage({ id, ...res });
    } catch {
      parentPort.postMessage({ id, ok: false, error: "worker", asOf: Date.now(), threads: Object.create(null) });
    }
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const file = process.argv[2];
  if (file) console.log(JSON.stringify(scanThreadTimes({ statev2: file }), null, 2));
}
