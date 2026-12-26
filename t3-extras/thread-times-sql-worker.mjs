/**
 * Incremental read-only SQLite worker for per-thread timestamps (`at`, `ageAt`, `settledAt`,
 * `snoozedUntil`). Opens T3's statev2.sqlite strictly read-only (`?mode=ro` + `PRAGMA query_only = ON`),
 * scans active thread shells via `active_shell_idx` + `active_group_idx`, and queries
 * `orchestration_v2_projection_messages` ONLY for threads whose `updated_at` changed (or not yet
 * cached). Closes immediately before replying. Never returns titles, prompts, bodies, or paths.
 */
import fs from "node:fs";
import { parentPort } from "node:worker_threads";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

const SAFE_ID_RE = /^[A-Za-z0-9:_-]{1,200}$/;
const DEFAULT_CAP = 5000;
const MAX_CACHED_DBS = 8;

// In-worker incremental cache keyed by statev2 path -> { dev, ino, entries: Map<tid, row> }
const dbCaches = new Map();

export function resetThreadTimesCache() {
  dbCaches.clear();
}

function isoMs(s) {
  if (typeof s !== "string" || !s) return null;
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? ms : null;
}

function getCacheSlot(statev2, externalCache) {
  if (externalCache instanceof Map) {
    return { entries: externalCache, external: true };
  }
  let dev = null;
  let ino = null;
  try {
    const st = fs.statSync(statev2);
    dev = st.dev;
    ino = st.ino;
  } catch {}
  let slot = dbCaches.get(statev2);
  if (!slot || slot.dev !== dev || slot.ino !== ino) {
    if (!slot && dbCaches.size >= MAX_CACHED_DBS) {
      const oldest = dbCaches.keys().next().value;
      if (oldest !== undefined) dbCaches.delete(oldest);
    }
    slot = { dev, ino, entries: new Map(), external: false };
    dbCaches.set(statev2, slot);
  }
  return slot;
}

export function scanThreadTimes({ statev2, nowMs = Date.now(), cap = DEFAULT_CAP, useCache = false, cache = null }) {
  const startedAt = Date.now();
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

    const hasUpdatedAt = threadCols.has("updated_at");
    const hasArchivedAt = threadCols.has("archived_at");
    const hasDeletedAt = threadCols.has("deleted_at");
    const hasThreadPayload = threadCols.has("payload_json");
    const hasMsgRole = msgCols.has("role");
    const hasMsgPayload = msgCols.has("payload_json") && hasMsgRole;

    const msgTimeExpr = msgCols.has("updated_at")
      ? "COALESCE(m.updated_at, m.created_at)"
      : "m.created_at";
    const userTimeExpr = msgCols.has("updated_at") ? "m.updated_at" : "m.created_at";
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

    let shellRows;
    if (hasUpdatedAt && hasArchivedAt && hasDeletedAt && hasThreadPayload) {
      // Fast indexed path: active_shell_idx covers non-subagent active threads;
      // active_group_idx covers grouped threads (including grouped subagents).
      const topRows = db.prepare(`
        SELECT
          thread_id AS id,
          updated_at AS updatedAt,
          CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.settledAt') END AS settledAt,
          CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.snoozedUntil') END AS snoozedUntil
        FROM orchestration_v2_projection_threads
        WHERE deleted_at IS NULL AND archived_at IS NULL
          AND IFNULL(CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.lineage.relationshipToParent') END, '') != 'subagent'
        ORDER BY updated_at DESC
        LIMIT ?
      `).all(limit);

      const groupRows = db.prepare(`
        SELECT
          thread_id AS id,
          updated_at AS updatedAt
        FROM orchestration_v2_projection_threads
        WHERE deleted_at IS NULL AND archived_at IS NULL
          AND CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.group.id') END IS NOT NULL
        LIMIT 10000
      `).all();

      const byId = new Map();
      for (const r of topRows) byId.set(r.id, { ...r, needsMeta: false });
      let addedGroup = false;
      for (const r of groupRows) {
        if (!byId.has(r.id)) {
          byId.set(r.id, { id: r.id, updatedAt: r.updatedAt, settledAt: null, snoozedUntil: null, needsMeta: true });
          addedGroup = true;
        }
      }
      shellRows = [...byId.values()];
      if (addedGroup && shellRows.length > limit) {
        shellRows.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
        shellRows = shellRows.slice(0, limit);
      }
    } else {
      const orderCol = hasUpdatedAt ? "t.updated_at" : "t.created_at";
      const updatedSel = hasUpdatedAt ? "t.updated_at" : "NULL";
      const settledSel = hasThreadPayload
        ? "CASE WHEN json_valid(t.payload_json) THEN json_extract(t.payload_json, '$.settledAt') END"
        : "NULL";
      const snoozedSel = hasThreadPayload
        ? "CASE WHEN json_valid(t.payload_json) THEN json_extract(t.payload_json, '$.snoozedUntil') END"
        : "NULL";
      const lineageFilter = hasThreadPayload
        ? `AND (
             NOT json_valid(t.payload_json)
             OR json_extract(t.payload_json, '$.group.id') IS NOT NULL
             OR IFNULL(json_extract(t.payload_json, '$.lineage.relationshipToParent'), '') != 'subagent'
           )`
        : "";
      const archivedFilter = hasArchivedAt ? "AND t.archived_at IS NULL" : "";
      const deletedFilter = hasDeletedAt ? "AND t.deleted_at IS NULL" : "";
      shellRows = db.prepare(`
        SELECT
          t.thread_id AS id,
          t.created_at AS createdAt,
          ${updatedSel} AS updatedAt,
          ${settledSel} AS settledAt,
          ${snoozedSel} AS snoozedUntil
        FROM orchestration_v2_projection_threads t
        WHERE 1 = 1
          ${archivedFilter}
          ${deletedFilter}
          ${lineageFilter}
        ORDER BY ${orderCol} DESC
        LIMIT ?
      `).all(limit).map((r) => ({ ...r, needsMeta: false }));
    }

    const stmtLastMsg = db.prepare(`
      SELECT ${msgTimeExpr} AS lastMessageAt
      FROM orchestration_v2_projection_messages m
      WHERE m.thread_id = ?
        ${housekeepingFilter}
      ORDER BY m.created_at DESC, m.message_id DESC
      LIMIT 1
    `);
    const stmtLatestUser = hasMsgRole
      ? db.prepare(`
          SELECT ${userTimeExpr} AS latestUserAt
          FROM orchestration_v2_projection_messages m
          WHERE m.thread_id = ? AND m.role = 'user'
          ORDER BY ${userTimeExpr} DESC, m.message_id DESC
          LIMIT 1
        `)
      : null;
    const stmtThreadMeta = db.prepare(`
      SELECT
        created_at AS createdAt,
        ${hasThreadPayload ? "CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.settledAt') END" : "NULL"} AS settledAt,
        ${hasThreadPayload ? "CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.snoozedUntil') END" : "NULL"} AS snoozedUntil
      FROM orchestration_v2_projection_threads
      WHERE thread_id = ?
    `);

    const cacheEnabled = (useCache || cache instanceof Map) && hasUpdatedAt;
    const slot = cacheEnabled ? getCacheSlot(statev2, cache) : null;
    const prevEntries = slot ? slot.entries : null;
    const nextEntries = slot ? new Map() : null;

    const threads = Object.create(null);
    let queried = 0;
    let cached = 0;

    for (const row of shellRows) {
      if (typeof row.id !== "string" || !SAFE_ID_RE.test(row.id)) continue;
      const updatedKey = typeof row.updatedAt === "string" ? row.updatedAt : null;
      const hit = prevEntries && updatedKey !== null ? prevEntries.get(row.id) : null;

      let at;
      let ageAt;
      let settledAt;
      let snoozedUntil;

      if (hit && hit.updatedAt === updatedKey) {
        at = hit.at;
        ageAt = hit.ageAt;
        if (row.needsMeta) {
          settledAt = hit.settledAt;
          snoozedUntil = hit.snoozedUntil;
        } else {
          settledAt = isoMs(row.settledAt);
          snoozedUntil = isoMs(row.snoozedUntil);
        }
        cached++;
      } else {
        const msgRow = stmtLastMsg.get(row.id);
        const userRow = stmtLatestUser ? stmtLatestUser.get(row.id) : null;
        at = isoMs(msgRow?.lastMessageAt);
        let settledRaw = row.settledAt;
        let snoozedRaw = row.snoozedUntil;
        let createdRaw = row.createdAt;
        if (row.needsMeta || (at === null && createdRaw === undefined)) {
          const meta = stmtThreadMeta.get(row.id);
          if (meta) {
            if (createdRaw === undefined) createdRaw = meta.createdAt;
            if (row.needsMeta) {
              settledRaw = meta.settledAt;
              snoozedRaw = meta.snoozedUntil;
            }
          }
        }
        if (at === null) at = isoMs(createdRaw);
        ageAt = isoMs(userRow?.latestUserAt) ?? isoMs(row.updatedAt);
        settledAt = isoMs(settledRaw);
        snoozedUntil = isoMs(snoozedRaw);
        queried++;
      }

      if (at === null) continue;
      const entry = { at };
      if (ageAt !== null) entry.ageAt = ageAt;
      if (settledAt !== null) entry.settledAt = settledAt;
      if (snoozedUntil !== null) entry.snoozedUntil = snoozedUntil;
      threads[row.id] = entry;
      if (nextEntries) {
        nextEntries.set(row.id, { updatedAt: updatedKey, at, ageAt, settledAt, snoozedUntil });
      }
    }

    if (slot) {
      if (slot.external) {
        slot.entries.clear();
        for (const [k, v] of nextEntries) slot.entries.set(k, v);
      } else {
        slot.entries = nextEntries;
      }
    }

    return {
      ok: true,
      asOf: nowMs,
      threads,
      stats: { total: Object.keys(threads).length, queried, cached, ms: Math.max(0, Date.now() - startedAt) },
    };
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
      const res = scanThreadTimes({ statev2, nowMs, cap, useCache: true });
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
