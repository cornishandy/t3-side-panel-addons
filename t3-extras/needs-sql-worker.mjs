/**
 * Read-only SQLite worker for "Needs you" sidebar pills.
 * Opens T3's statev2.sqlite strictly read-only (`file:...?mode=ro` + `PRAGMA query_only = ON`),
 * runs only indexed per-thread / incremental-sequence SELECTs with compact projections (no giant
 * turn-item or prompt JSON blobs), and closes before replying.
 * Never writes to T3's database and never returns raw message bodies, prompts, or secrets.
 */
import { parentPort } from "node:worker_threads";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import {
  ThreadBudgetError,
  evaluateThread,
  foldObservationsInto,
  parseNeedsFooter,
  pickLastAssistantMessage,
  sha16,
} from "./needs-core.mjs";

const REQUIRED = {
  orchestration_v2_projection_threads: ["thread_id", "project_id", "updated_at", "archived_at", "deleted_at", "payload_json"],
  orchestration_v2_projection_runs: ["run_id", "thread_id", "ordinal", "status", "requested_at", "completed_at", "payload_json"],
  orchestration_v2_projection_run_attempts: ["run_id", "thread_id", "attempt_ordinal", "payload_json"],
  orchestration_v2_projection_messages: ["message_id", "thread_id", "run_id", "node_id", "role", "created_at", "updated_at", "payload_json"],
  orchestration_v2_projection_turn_items: ["thread_id", "run_id", "node_id", "ordinal", "type", "payload_json"],
  orchestration_v2_projection_runtime_requests: ["runtime_request_id", "thread_id", "kind", "status", "created_at", "resolved_at", "payload_json"],
  orchestration_events: ["sequence", "aggregate_kind", "stream_id", "stream_version", "event_type", "occurred_at", "command_id", "payload_json"],
  orchestration_command_receipts: ["command_id", "aggregate_kind", "aggregate_id", "accepted_at", "result_sequence", "status", "command_type"],
};

const ELIGIBLE = `archived_at IS NULL AND deleted_at IS NULL
  AND IFNULL(CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.lineage.relationshipToParent') END, '') != 'subagent'`;

// Bounded in-worker resumable scan state (R6 B1, S2 & R8 B4: keeps large streams & cold cross-thread/foreign card audits strictly within deadlineMs)
const streamResumeCache = new Map(); // `${file}\0${tid}` -> { fp, dbMinSeq, cursorSeq, rows, winLim, streamDone }
const foreignReqScanCache = new Map(); // file -> { done, dbMinSeq, dbMaxSeq, tasks, taskIdx, chunkLim, byReqId, byStreamId }
const cmdReqScanCache = new Map(); // file -> { doneCmd, doneNull, dbMinSeq, dbMaxSeq, cursorCid, cursorSeq, nullSeq, chunkLim, byReqId, byStreamId }

function extractReqId(p) {
  return (typeof p?.id === "string" && p.id) ? p.id : ((typeof p?.requestId === "string" && p.requestId) ? p.requestId : null);
}

function setBounded(map, key, val, maxEntries) {
  if (map.has(key)) map.delete(key);
  map.set(key, val);
  while (map.size > maxEntries) {
    const oldest = map.keys().next().value;
    map.delete(oldest);
  }
}

function schemaOk(db) {
  const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name));
  for (const [table, cols] of Object.entries(REQUIRED)) {
    if (!tables.has(table)) return false;
    const have = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((r) => r.name));
    for (const c of cols) if (!have.has(c)) return false;
  }
  return true;
}

function safeJson(raw) {
  if (typeof raw !== "string" || !raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

/**
 * Scan newly arrived orchestration_events (sequence > sinceSeq, bounded per tick) via the
 * INTEGER PRIMARY KEY (`sequence > ? AND +aggregate_kind = 'thread'`, <1ms).
 * Uses adaptive small chunks with SQL payload projection & budget cooperation (R8 B3) so huge
 * bursts stay strictly within tight poll deadlines, while preserving stream_version continuity
 * (Blocker 1 fix) and immediate card-conflict quarantine.
 * Hashes ONLY assistant messages (never user text); records user-message and resolved-card
 * sequences without storing any message body.
 */
function scanIncrementalEvents(db, sinceSeq, prevThreadSv = null, prevLiveCardMap = null, stopAt = 0, maxRows = 4000) {
  // R4 Should 1 fix: two O(log N) endpoint lookups (~0.4 ms) instead of full covering-index MIN/MAX scan (~290 ms)
  const bounds = db.prepare(`
    SELECT
      COALESCE((SELECT sequence FROM orchestration_events ORDER BY sequence ASC LIMIT 1), 0) AS mn,
      COALESCE((SELECT sequence FROM orchestration_events ORDER BY sequence DESC LIMIT 1), 0) AS mx
  `).get();
  const dbMinSeq = Number(bounds?.mn) || 0;
  const dbMaxSeq = Number(bounds?.mx) || 0;
  const hadGap = Number.isInteger(sinceSeq) && sinceSeq > 0 && dbMinSeq > sinceSeq + 1;
  const startSeq = Number.isInteger(sinceSeq) && sinceSeq >= 0 ? sinceSeq : Math.max(0, dbMaxSeq - 1000);
  if (dbMaxSeq <= startSeq) {
    return {
      nextSeq: dbMaxSeq,
      dbMinSeq,
      dbMaxSeq,
      hadGap,
      incomplete: false,
      svGaps: [],
      threadSvUpdates: {},
      liveCardLinks: [],
      quarantinedCards: [],
      msgObs: [],
      actionObs: [],
      allReqEvents: [],
      foreignReqEvents: [],
      touchedThreads: [],
    };
  }
  const stmtIncEventsChunk = db.prepare(`
    SELECT sequence, aggregate_kind, stream_id, stream_version, event_type, occurred_at, command_id,
           CASE WHEN event_type = 'runtime-request.updated'
                THEN CASE WHEN json_valid(payload_json)
                          THEN json_object(
                            'id', COALESCE(NULLIF(CASE WHEN json_type(payload_json, '$.id') = 'text' THEN json_extract(payload_json, '$.id') END, ''), NULLIF(CASE WHEN json_type(payload_json, '$.requestId') = 'text' THEN json_extract(payload_json, '$.requestId') END, '')),
                            'status', CASE WHEN json_type(payload_json, '$.status') = 'text' THEN json_extract(payload_json, '$.status') END
                          )
                          ELSE '{}' END
                WHEN event_type = 'message.updated'
                THEN CASE WHEN json_valid(payload_json) AND json_extract(payload_json, '$.role') = 'user'
                          THEN json_object(
                            'id', COALESCE(NULLIF(CASE WHEN json_type(payload_json, '$.id') = 'text' THEN json_extract(payload_json, '$.id') END, ''), NULLIF(CASE WHEN json_type(payload_json, '$.messageId') = 'text' THEN json_extract(payload_json, '$.messageId') END, '')),
                            'role', 'user'
                          )
                          ELSE payload_json END
                WHEN event_type = 'turn-item.updated'
                     AND (instr(payload_json, 'assistant_message') > 0 OR instr(payload_json, '\\u') > 0)
                     AND json_valid(payload_json)
                     AND json_extract(payload_json, '$.type') = 'assistant_message'
                THEN payload_json
                ELSE NULL END AS payload_json
    FROM orchestration_events
    WHERE sequence > ?
      AND (+aggregate_kind = 'thread' OR event_type = 'runtime-request.updated')
    ORDER BY sequence ASC
    LIMIT ?
  `);

  // R2 B3 & R4 B2 fix: PK lookups so a conflicting runtime-request.updated on another/missing stream
  // OR a sequence-incompatible resolve (ev.sequence > receipt.result_sequence) invalidates the owner
  // AND quarantines immediately on the observing poll even if thread evaluation is deferred.
  const stmtReceiptOwner = db.prepare(`
    SELECT aggregate_kind, aggregate_id, status, command_type, result_sequence
    FROM orchestration_command_receipts
    WHERE command_id = ?
  `);
  const stmtReqOwner = db.prepare(`
    SELECT thread_id, status
    FROM orchestration_v2_projection_runtime_requests
    WHERE runtime_request_id = ?
  `);

  const lastSv = { ...(prevThreadSv && typeof prevThreadSv === "object" ? prevThreadSv : {}) };
  const seenCidByReq = new Map();
  const seenReqByCid = new Map();
  if (prevLiveCardMap && typeof prevLiveCardMap === "object") {
    for (const [k, v] of Object.entries(prevLiveCardMap)) {
      const cid = typeof v === "string" ? v : (v && typeof v === "object" && !v.conflict ? v.cid : null);
      if (typeof cid === "string" && cid) {
        seenCidByReq.set(k, cid);
        if (!seenReqByCid.has(cid)) seenReqByCid.set(cid, k);
      }
    }
  }
  const svGaps = [];
  const threadSvUpdates = {};
  const liveCardLinks = [];
  const quarantinedCards = [];
  const msgObs = [];
  const actionObs = [];
  const allReqEvents = [];
  const foreignReqEvents = [];
  const touched = new Set();
  let nextSeq = startSeq;
  let totalRows = 0;
  let incLim = 32;
  let incomplete = false;

  for (;;) {
    const lim = Math.min(incLim, maxRows - totalRows);
    if (lim <= 0) {
      incomplete = nextSeq < dbMaxSeq;
      break;
    }
    const t0 = performance.now();
    const rows = stmtIncEventsChunk.all(nextSeq, lim);
    const dt = performance.now() - t0;
    totalRows += rows.length;
    for (const ev of rows) {
      nextSeq = ev.sequence;
      const isThreadStream = ev.aggregate_kind === "thread" && typeof ev.stream_id === "string" && ev.stream_id.length > 0;
      if (isThreadStream) {
        touched.add(ev.stream_id);
        if (Number.isInteger(ev.stream_version)) {
          const prev = lastSv[ev.stream_id];
          if ((prev !== undefined && ev.stream_version !== prev + 1) || (prev === undefined && ev.stream_version > 0)) {
            svGaps.push({ tid: ev.stream_id, seq: ev.sequence });
          }
          lastSv[ev.stream_id] = ev.stream_version;
          threadSvUpdates[ev.stream_id] = ev.stream_version;
        } else {
          svGaps.push({ tid: ev.stream_id, seq: ev.sequence });
          delete lastSv[ev.stream_id];
        }
      }
      const msRaw = Date.parse(ev.occurred_at);
      const ms = Number.isFinite(msRaw) ? msRaw : null;
      if (ev.event_type === "runtime-request.updated") {
        allReqEvents.push(ev);
        if (!isThreadStream) foreignReqEvents.push(ev);
        const owner = typeof ev.command_id === "string" && ev.command_id ? stmtReceiptOwner.get(ev.command_id) : null;
        if (owner?.aggregate_id) touched.add(owner.aggregate_id);
        const p = safeJson(ev.payload_json);
        const rrid = extractReqId(p);
        const reqOwner = typeof rrid === "string" && rrid ? stmtReqOwner.get(rrid) : null;
        if (reqOwner?.thread_id) touched.add(reqOwner.thread_id);
        if (p?.status === "resolved") {
          if (ev.command_id) {
            liveCardLinks.push([rrid || "", ev.command_id, ev.stream_id, ev.aggregate_kind]);
            const badAgg = ev.aggregate_kind !== "thread";
            const badStream = typeof ev.stream_id !== "string" || !ev.stream_id;
            const badRrid = typeof rrid !== "string" || !rrid;
            const badOwner = !owner || owner.status !== "accepted" || owner.command_type !== "runtime-request.respond"
              || owner.aggregate_kind !== "thread" || owner.aggregate_id !== ev.stream_id;
            const badReq = !reqOwner || reqOwner.status !== "resolved" || reqOwner.thread_id !== ev.stream_id;
            const badSeq = owner && Number.isInteger(owner.result_sequence) && Number.isInteger(ev.sequence) && ev.sequence > owner.result_sequence;
            const prevCidForReq = !badRrid ? seenCidByReq.get(rrid) : null;
            const prevReqForCid = seenReqByCid.get(ev.command_id);
            const conflictMultiCid = Boolean(prevCidForReq && prevCidForReq !== ev.command_id);
            const conflictReuseCid = Boolean(prevReqForCid && !badRrid && prevReqForCid !== rrid);
            if (badAgg || badStream || badRrid || badOwner || badReq || badSeq || conflictMultiCid || conflictReuseCid) {
              const qKey = badRrid ? `__quarantined_cid:${ev.command_id}` : rrid;
              const qTid = reqOwner?.thread_id || owner?.aggregate_id || (badStream ? null : ev.stream_id);
              const qCids = conflictMultiCid ? [prevCidForReq, ev.command_id] : [ev.command_id];
              quarantinedCards.push([qKey, qTid, qCids]);
              if (conflictReuseCid) {
                quarantinedCards.push([prevReqForCid, qTid, [ev.command_id]]);
              }
            } else {
              seenCidByReq.set(rrid, ev.command_id);
              seenReqByCid.set(ev.command_id, rrid);
            }
          } else if (typeof rrid === "string" && rrid) {
            // Resolved event with missing command_id fails Pass 2 (`kept_resolve_missing_id`): quarantine immediately
            const qTid = reqOwner?.thread_id || (typeof ev.stream_id === "string" && ev.stream_id ? ev.stream_id : null);
            quarantinedCards.push([rrid, qTid, []]);
          }
          if (rrid && isThreadStream) actionObs.push({ tid: ev.stream_id, id: rrid, seq: ev.sequence, ms });
        } else if (isThreadStream && typeof rrid === "string" && rrid && Number.isInteger(ev.sequence)) {
          // R5 B2 fix: check own-stream openings against BOTH prior polls and earlier same-batch resolves; ignore foreign openings
          const prevCid = seenCidByReq.get(rrid);
          if (typeof prevCid === "string" && prevCid) {
            const prevRc = stmtReceiptOwner.get(prevCid);
            const ownThread = prevRc && prevRc.aggregate_kind === "thread" && prevRc.aggregate_id === ev.stream_id
              && (!reqOwner || reqOwner.thread_id === ev.stream_id);
            if (ownThread && Number.isInteger(prevRc.result_sequence) && ev.sequence >= prevRc.result_sequence) {
              quarantinedCards.push([rrid, ev.stream_id, [prevCid]]);
            }
          }
        }
      } else if (isThreadStream && ev.event_type === "message.updated" && ev.payload_json !== null) {
        const p = safeJson(ev.payload_json);
        if (!p) continue;
        const mid = p.id || p.messageId || null;
        if (!mid) continue;
        if (p.role === "user") {
          actionObs.push({ tid: ev.stream_id, id: mid, seq: ev.sequence, ms });
        } else if (p.role === "assistant" && typeof p.text === "string") {
          msgObs.push({ tid: ev.stream_id, mid, seq: ev.sequence, sv: ev.stream_version, ms, hash: sha16(p.text) });
        }
      } else if (isThreadStream && ev.event_type === "turn-item.updated" && ev.payload_json !== null) {
        const p = safeJson(ev.payload_json);
        if (!p || p.type !== "assistant_message" || typeof p.text !== "string") continue;
        const mid = p.messageId || (typeof p.nodeId === "string" && p.nodeId.startsWith("node:") ? `message:${p.nodeId.slice(5)}` : null);
        if (!mid) continue;
        msgObs.push({ tid: ev.stream_id, mid, seq: ev.sequence, sv: ev.stream_version, ms, hash: sha16(p.text) });
      }
    }
    if (rows.length < lim) {
      if (dbMaxSeq > nextSeq) nextSeq = dbMaxSeq;
      incomplete = false;
      break;
    }
    if (dt <= 4 && incLim < 128) incLim = Math.min(128, incLim * 2);
    else if (dt > 15 && incLim > 16) incLim = Math.max(16, Math.floor(incLim / 2));
    if (totalRows >= maxRows || (stopAt > 0 && Date.now() >= stopAt)) {
      incomplete = nextSeq < dbMaxSeq;
      break;
    }
  }
  return { nextSeq, dbMinSeq, dbMaxSeq, hadGap, incomplete, svGaps, threadSvUpdates, liveCardLinks, quarantinedCards, msgObs, actionObs, allReqEvents, foreignReqEvents, touchedThreads: [...touched] };
}

export function scanDatabase({ file, cap = 2000, fingerprints = {}, persisted = {}, sinceSeq = null, deadlineMs = 1700 }) {
  const started = Date.now();
  const limit = Math.max(1, Math.min(3000, Number(cap) || 2000));
  const url = pathToFileURL(file);
  url.search = "?mode=ro";
  let db = null;
  try {
    db = new DatabaseSync(url, { readOnly: true, timeout: 500 });
    db.exec("PRAGMA query_only = ON");
    if (!schemaOk(db)) return { ok: false, error: "schema" };

    const reserveMs = deadlineMs > 0 ? Math.min(140, Math.max(30, Math.floor(deadlineMs * 0.3))) : 0;
    const pollStopAt = started + deadlineMs - reserveMs;
    const incStopAt = deadlineMs > 0 ? started + Math.max(25, Math.floor((pollStopAt - started) * 0.65)) : 0;

    const inc = scanIncrementalEvents(db, sinceSeq, persisted?.threadSv, persisted?.liveCardMap, incStopAt);
    const touchedSet = new Set(inc.touchedThreads);

    // Fold this poll's observations into a working copy BEFORE evaluating any thread (B1 fix)
    const workingPersisted = {
      lastSeq: persisted?.lastSeq ?? null,
      liveCardMap: {},
      finalWrites: {},
      actionSeqs: { ...(persisted?.actionSeqs || {}) },
      threadSv: { ...(persisted?.threadSv || {}) },
    };
    for (const [k, v] of Object.entries(persisted?.liveCardMap || {})) {
      if (v && typeof v === "object") {
        workingPersisted.liveCardMap[k] = v.conflict ? { ...v, cids: [...(v.cids || [])] } : { ...v };
      } else if (typeof v === "string") {
        workingPersisted.liveCardMap[k] = v;
      }
    }
    for (const [k, v] of Object.entries(persisted?.finalWrites || {})) {
      if (v && typeof v === "object") workingPersisted.finalWrites[k] = { ...v };
    }
    foldObservationsInto(workingPersisted, inc);

    // Open & snoozed threads come first so they always evaluate immediately on cold start
    const eligible = db.prepare(`
      SELECT thread_id, project_id, updated_at,
             json_extract(payload_json, '$.settledAt') AS settled_at,
             json_extract(payload_json, '$.settledOverride') AS settled_override,
             json_extract(payload_json, '$.snoozedAt') AS snoozed_at,
             json_extract(payload_json, '$.snoozedUntil') AS snoozed_until
      FROM orchestration_v2_projection_threads
      WHERE ${ELIGIBLE}
      ORDER BY
        CASE WHEN COALESCE(json_extract(payload_json, '$.settledAt'), '') = ''
              AND COALESCE(json_extract(payload_json, '$.settledOverride'), '') <> 'settled' THEN 0 ELSE 1 END ASC,
        updated_at DESC, thread_id ASC
      LIMIT ?
    `).all(limit);

    // R8 B3 fix: when incremental catch-up yielded to stay within deadlineMs, return cleanly so the
    // next poll resumes from inc.nextSeq before thread evaluation runs on incomplete observations.
    if (inc.incomplete) {
      const eligibleIdsEarly = eligible.map((r) => r.thread_id);
      const keepFps = {};
      const deferEarly = [];
      for (const tid of eligibleIdsEarly) {
        if (touchedSet.has(tid)) deferEarly.push(tid);
        else if (Object.hasOwn(fingerprints, tid)) keepFps[tid] = fingerprints[tid];
      }
      return {
        ok: true,
        partial: true,
        eligibleIds: eligibleIdsEarly,
        updates: {},
        fingerprints: keepFps,
        deferredTouched: deferEarly,
        budgetSkippedIds: [],
        brokenIds: [],
        nextSeq: inc.nextSeq,
        hadGap: inc.hadGap,
        svGaps: inc.svGaps,
        threadSvUpdates: inc.threadSvUpdates,
        liveCardLinks: inc.liveCardLinks,
        quarantinedCards: inc.quarantinedCards,
        msgObs: inc.msgObs,
        actionObs: inc.actionObs,
        stats: {
          ms: Date.now() - started,
          eligible: eligible.length,
          evaluated: 0,
          skippedCached: 0,
          skippedClear: 0,
          brokenCount: 0,
          budgetSkipped: 0,
          cardConflicts: 0,
        },
      };
    }

    // Single-query partial-index lookups (<1 ms total) for active runs and pending requests
    const liveRunSet = new Set(
      db.prepare(`SELECT DISTINCT thread_id FROM orchestration_v2_projection_runs WHERE status IN ('queued','preparing','starting','running','waiting')`).all().map((r) => r.thread_id)
    );
    const pendingReqSet = new Set(
      db.prepare(`SELECT DISTINCT thread_id FROM orchestration_v2_projection_runtime_requests WHERE status = 'pending'`).all().map((r) => r.thread_id)
    );

    const eligibleIds = new Set(eligible.map((r) => r.thread_id));
    const stmtMaxOrd = db.prepare(`
      SELECT ordinal FROM orchestration_v2_projection_runs
      WHERE thread_id = ? ORDER BY ordinal DESC LIMIT 1
    `);
    const stmtReqStamp = db.prepare(`
      SELECT COUNT(*) AS n, COALESCE(MAX(resolved_at), '') AS mr
      FROM orchestration_v2_projection_runtime_requests WHERE thread_id = ?
    `);
    const stmtLatestUserMsg = db.prepare(`
      SELECT updated_at, message_id, COALESCE(run_id, '') AS run_id
      FROM orchestration_v2_projection_messages
      WHERE thread_id = ? AND role = 'user'
      ORDER BY updated_at DESC, message_id DESC
      LIMIT 1
    `);
    const stmtCompletedDesc = db.prepare(`
      SELECT run_id, ordinal, completed_at FROM orchestration_v2_projection_runs
      WHERE thread_id = ? AND status = 'completed' ORDER BY ordinal DESC
    `);
    const stmtRuns = db.prepare(`
      SELECT run_id, thread_id, ordinal, status, requested_at, completed_at, payload_json
      FROM orchestration_v2_projection_runs WHERE thread_id = ? ORDER BY ordinal ASC
    `);
    const stmtAttempts = db.prepare(`
      SELECT run_id, thread_id, attempt_ordinal, payload_json
      FROM orchestration_v2_projection_run_attempts WHERE thread_id = ? AND attempt_ordinal = 1
    `);
    const stmtUserMsgs = db.prepare(`
      SELECT message_id, thread_id, run_id, node_id, role, created_at, updated_at,
             json_extract(payload_json, '$.createdBy') AS created_by,
             json_extract(payload_json, '$.creationSource') AS creation_source,
             substr(COALESCE(json_extract(payload_json, '$.text'), ''), 1, 48) AS text
      FROM orchestration_v2_projection_messages
      WHERE thread_id = ? AND role = 'user'
      ORDER BY created_at ASC, message_id ASC
    `);
    // Blocker 2 fix: load ALL assistant messages & turn items for the thread (never cap to N tail runs).
    const stmtAsstMsgs = db.prepare(`
      SELECT message_id, thread_id, run_id, node_id, role, created_at, updated_at,
             json_extract(payload_json, '$.text') AS text
      FROM orchestration_v2_projection_messages
      WHERE thread_id = ? AND role = 'assistant' AND run_id IS NOT NULL
      ORDER BY created_at ASC, message_id ASC
    `);
    const stmtTurnItems = db.prepare(`
      SELECT thread_id, run_id, node_id, ordinal, type,
             json_extract(payload_json, '$.messageId') AS message_id
      FROM orchestration_v2_projection_turn_items
      WHERE thread_id = ? AND type = 'assistant_message' AND run_id IS NOT NULL
    `);
    const stmtReqs = db.prepare(`
      SELECT runtime_request_id, thread_id, kind, status, created_at, resolved_at, payload_json
      FROM orchestration_v2_projection_runtime_requests WHERE thread_id = ?
    `);
    const stmtReceipts = db.prepare(`
      SELECT command_id, aggregate_kind, aggregate_id, accepted_at, result_sequence, status, command_type
      FROM orchestration_command_receipts
      WHERE aggregate_kind = 'thread' AND aggregate_id = ? AND status = 'accepted'
        AND command_type IN ('runtime-request.respond', 'checkpoint.capture')
    `);
    // R2 B1, R6 S2, R7 B3 & R8 Nit fix: never cap thread events to 2,000 rows, AND page in adaptive indexed chunks
    // (48 rows initially, throttling down to 16 on huge 256 KB blobs and ramping up to 128 on small rows)
    // so even massive payloads yield strictly within tight poll deadlines (<= 160 ms).
    const stmtEventsWindowChunk = db.prepare(`
      SELECT sequence, aggregate_kind, stream_id, stream_version, event_type, occurred_at, command_id,
             CASE WHEN event_type = 'runtime-request.updated'
                  THEN CASE WHEN json_valid(payload_json)
                            THEN json_object(
                              'id', COALESCE(NULLIF(CASE WHEN json_type(payload_json, '$.id') = 'text' THEN json_extract(payload_json, '$.id') END, ''), NULLIF(CASE WHEN json_type(payload_json, '$.requestId') = 'text' THEN json_extract(payload_json, '$.requestId') END, '')),
                              'status', CASE WHEN json_type(payload_json, '$.status') = 'text' THEN json_extract(payload_json, '$.status') END
                            )
                            ELSE '{}' END
                  WHEN event_type IN ('run.updated', 'message.updated')
                       OR (
                         event_type = 'turn-item.updated'
                         AND (instr(payload_json, 'assistant_message') > 0 OR instr(payload_json, '\\u') > 0)
                         AND json_valid(payload_json)
                         AND json_extract(payload_json, '$.type') = 'assistant_message'
                       )
                  THEN payload_json ELSE NULL END AS payload_json
      FROM orchestration_events
      WHERE aggregate_kind = 'thread' AND stream_id = ? AND sequence > ?
      ORDER BY sequence ASC
      LIMIT ?
    `);
    // R2 B2 & R3 B1 fix: select aggregate_kind and do NOT filter by stream_id or aggregate_kind when fetching
    // resolve events by command_id, so foreign-aggregate, foreign-stream, null, or empty conflicts are quarantined.
    const stmtEventsByCmd = db.prepare(`
      SELECT sequence, aggregate_kind, stream_id, stream_version, event_type, occurred_at, command_id,
             CASE WHEN json_valid(payload_json)
                  THEN json_object(
                    'id', COALESCE(NULLIF(CASE WHEN json_type(payload_json, '$.id') = 'text' THEN json_extract(payload_json, '$.id') END, ''), NULLIF(CASE WHEN json_type(payload_json, '$.requestId') = 'text' THEN json_extract(payload_json, '$.requestId') END, '')),
                    'status', CASE WHEN json_type(payload_json, '$.status') = 'text' THEN json_extract(payload_json, '$.status') END
                  )
                  ELSE '{}' END AS payload_json
      FROM orchestration_events
      WHERE command_id IN (SELECT value FROM json_each(?))
        AND event_type = 'runtime-request.updated'
      ORDER BY sequence ASC
    `);
    // R4 B1, R5 B1, R6 B1, R7 B1, R7 B3, R8 B2 & R8 B4 fix: resumable indexed lookups (skip-scan distinct
    // non-'thread' aggregate_kind + empty/null thread stream + non-null AND null command_id scans projecting
    // compact {id, status} with empty-string id fallback) so cold matches warm strictly within tight deadlines.
    const stmtForeignAggReqsChunk = db.prepare(`
      SELECT sequence, aggregate_kind, stream_id, stream_version, event_type, occurred_at, command_id,
             CASE WHEN event_type = 'runtime-request.updated'
                  THEN CASE WHEN json_valid(payload_json)
                            THEN json_object(
                              'id', COALESCE(NULLIF(CASE WHEN json_type(payload_json, '$.id') = 'text' THEN json_extract(payload_json, '$.id') END, ''), NULLIF(CASE WHEN json_type(payload_json, '$.requestId') = 'text' THEN json_extract(payload_json, '$.requestId') END, '')),
                              'status', CASE WHEN json_type(payload_json, '$.status') = 'text' THEN json_extract(payload_json, '$.status') END
                            )
                            ELSE '{}' END
                  ELSE NULL END AS payload_json
      FROM orchestration_events
      WHERE aggregate_kind IS ? AND (stream_id, sequence) > (?, ?)
      ORDER BY stream_id ASC, sequence ASC
      LIMIT ?
    `);
    const stmtAggStreamReqsChunk = db.prepare(`
      SELECT sequence, aggregate_kind, stream_id, stream_version, event_type, occurred_at, command_id,
             CASE WHEN event_type = 'runtime-request.updated'
                  THEN CASE WHEN json_valid(payload_json)
                            THEN json_object(
                              'id', COALESCE(NULLIF(CASE WHEN json_type(payload_json, '$.id') = 'text' THEN json_extract(payload_json, '$.id') END, ''), NULLIF(CASE WHEN json_type(payload_json, '$.requestId') = 'text' THEN json_extract(payload_json, '$.requestId') END, '')),
                              'status', CASE WHEN json_type(payload_json, '$.status') = 'text' THEN json_extract(payload_json, '$.status') END
                            )
                            ELSE '{}' END
                  ELSE NULL END AS payload_json
      FROM orchestration_events
      WHERE aggregate_kind IS ? AND stream_id IS ? AND sequence > ?
      ORDER BY sequence ASC
      LIMIT ?
    `);
    const stmtCmdReqEventsChunk = db.prepare(`
      SELECT sequence, aggregate_kind, stream_id, stream_version, event_type, occurred_at, command_id,
             CASE WHEN event_type = 'runtime-request.updated'
                  THEN CASE WHEN json_valid(payload_json)
                            THEN json_object(
                              'id', COALESCE(NULLIF(CASE WHEN json_type(payload_json, '$.id') = 'text' THEN json_extract(payload_json, '$.id') END, ''), NULLIF(CASE WHEN json_type(payload_json, '$.requestId') = 'text' THEN json_extract(payload_json, '$.requestId') END, '')),
                              'status', CASE WHEN json_type(payload_json, '$.status') = 'text' THEN json_extract(payload_json, '$.status') END
                            )
                            ELSE '{}' END
                  ELSE NULL END AS payload_json
      FROM orchestration_events
      WHERE (command_id, sequence) > (?, ?)
      ORDER BY command_id ASC, sequence ASC
      LIMIT ?
    `);
    const stmtNullCmdReqEventsChunk = db.prepare(`
      SELECT sequence, aggregate_kind, stream_id, stream_version, event_type, occurred_at, command_id,
             CASE WHEN event_type = 'runtime-request.updated'
                  THEN CASE WHEN json_valid(payload_json)
                            THEN json_object(
                              'id', COALESCE(NULLIF(CASE WHEN json_type(payload_json, '$.id') = 'text' THEN json_extract(payload_json, '$.id') END, ''), NULLIF(CASE WHEN json_type(payload_json, '$.requestId') = 'text' THEN json_extract(payload_json, '$.requestId') END, '')),
                              'status', CASE WHEN json_type(payload_json, '$.status') = 'text' THEN json_extract(payload_json, '$.status') END
                            )
                            ELSE '{}' END
                  ELSE NULL END AS payload_json
      FROM orchestration_events
      WHERE command_id IS ? AND sequence > ?
      ORDER BY sequence ASC
      LIMIT ?
    `);
    const indexReqEv = (byReqId, byStreamId, e) => {
      if (typeof e.stream_id === "string" && e.stream_id) {
        let arr = byStreamId.get(e.stream_id);
        if (!arr) { arr = []; byStreamId.set(e.stream_id, arr); }
        arr.push(e);
      }
      const ep = safeJson(e.payload_json);
      const rid = extractReqId(ep);
      if (typeof rid === "string" && rid) {
        let arr = byReqId.get(rid);
        if (!arr) { arr = []; byReqId.set(rid, arr); }
        arr.push(e);
      }
    };
    const advanceForeignReqCache = (stopAt) => {
      let c = foreignReqScanCache.get(file);
      if (c && c.done && c.dbMinSeq === inc.dbMinSeq && c.dbMaxSeq === inc.dbMaxSeq) {
        return c;
      }
      if (
        c && c.done
        && c.dbMinSeq === inc.dbMinSeq
        && Number.isInteger(sinceSeq)
        && sinceSeq <= c.dbMaxSeq
        && inc.nextSeq >= c.dbMaxSeq
      ) {
        for (const e of inc.foreignReqEvents) {
          if (e.sequence > c.dbMaxSeq) indexReqEv(c.byReqId, c.byStreamId, e);
        }
        c.dbMaxSeq = inc.nextSeq;
        return c;
      }
      const canResume = Boolean(c && !c.done && c.dbMinSeq === inc.dbMinSeq && c.dbMaxSeq === inc.dbMaxSeq);
      if (!canResume) {
        const kinds = [];
        const firstRow = db.prepare("SELECT aggregate_kind FROM orchestration_events ORDER BY aggregate_kind ASC LIMIT 1").get();
        if (firstRow && firstRow.aggregate_kind === null) kinds.push(null);
        const nonNull = db.prepare(`
          WITH RECURSIVE kinds(k) AS (
            SELECT (SELECT aggregate_kind FROM orchestration_events WHERE aggregate_kind IS NOT NULL ORDER BY aggregate_kind ASC LIMIT 1)
            UNION ALL
            SELECT (SELECT aggregate_kind FROM orchestration_events WHERE aggregate_kind > k ORDER BY aggregate_kind ASC LIMIT 1)
            FROM kinds WHERE k IS NOT NULL
          )
          SELECT k FROM kinds WHERE k IS NOT NULL AND k != 'thread'
        `).all();
        for (const r of nonNull) kinds.push(r.k);
        const tasks = [];
        for (const ak of kinds) {
          tasks.push({ mode: "stream", ak, stream: null, seq: -1 });
          tasks.push({ mode: "range", ak, stream: "", seq: -1 });
        }
        tasks.push({ mode: "stream", ak: "thread", stream: "", seq: -1 });
        tasks.push({ mode: "stream", ak: "thread", stream: null, seq: -1 });
        c = {
          done: false,
          dbMinSeq: inc.dbMinSeq,
          dbMaxSeq: inc.dbMaxSeq,
          tasks,
          taskIdx: 0,
          chunkLim: 48,
          byReqId: new Map(),
          byStreamId: new Map(),
        };
        setBounded(foreignReqScanCache, file, c, 4);
      }
      while (c.taskIdx < c.tasks.length) {
        if (Date.now() >= stopAt) return null;
        const task = c.tasks[c.taskIdx];
        const lim = c.chunkLim || 48;
        const t0 = performance.now();
        const chunk = task.mode === "range"
          ? stmtForeignAggReqsChunk.all(task.ak, task.stream, task.seq, lim)
          : stmtAggStreamReqsChunk.all(task.ak, task.stream, task.seq, lim);
        const dt = performance.now() - t0;
        if (dt <= 4 && lim < 160) c.chunkLim = Math.min(160, lim * 2);
        else if (dt > 15 && lim > 16) c.chunkLim = Math.max(16, Math.floor(lim / 2));
        for (const e of chunk) {
          if (e.payload_json !== null) indexReqEv(c.byReqId, c.byStreamId, e);
        }
        if (chunk.length < lim) {
          c.taskIdx++;
          continue;
        }
        const last = chunk[chunk.length - 1];
        if (task.mode === "range") task.stream = last.stream_id;
        task.seq = last.sequence;
      }
      c.done = true;
      return c;
    };
    const advanceCmdReqCache = (stopAt) => {
      let c = cmdReqScanCache.get(file);
      if (c && c.doneCmd && c.doneNull && c.dbMinSeq === inc.dbMinSeq && c.dbMaxSeq === inc.dbMaxSeq) {
        return c;
      }
      if (
        c && c.doneCmd && c.doneNull
        && c.dbMinSeq === inc.dbMinSeq
        && Number.isInteger(sinceSeq)
        && sinceSeq <= c.dbMaxSeq
        && inc.nextSeq >= c.dbMaxSeq
      ) {
        for (const e of inc.allReqEvents) {
          if (e.sequence > c.dbMaxSeq) indexReqEv(c.byReqId, c.byStreamId, e);
        }
        c.dbMaxSeq = inc.nextSeq;
        return c;
      }
      const canResume = Boolean(c && (!c.doneCmd || !c.doneNull) && c.dbMinSeq === inc.dbMinSeq && c.dbMaxSeq === inc.dbMaxSeq);
      if (!canResume) {
        c = {
          doneCmd: false,
          doneNull: false,
          dbMinSeq: inc.dbMinSeq,
          dbMaxSeq: inc.dbMaxSeq,
          cursorCid: "",
          cursorSeq: -1,
          nullSeq: -1,
          chunkLim: 64,
          byReqId: new Map(),
          byStreamId: new Map(),
        };
        setBounded(cmdReqScanCache, file, c, 4);
      }
      while (!c.doneCmd) {
        if (Date.now() >= stopAt) return null;
        const lim = c.chunkLim || 64;
        const t0 = performance.now();
        const chunk = stmtCmdReqEventsChunk.all(c.cursorCid, c.cursorSeq, lim);
        const dt = performance.now() - t0;
        if (dt <= 4 && lim < 256) c.chunkLim = Math.min(256, lim * 2);
        else if (dt > 18 && lim > 32) c.chunkLim = Math.max(32, Math.floor(lim / 2));
        for (const e of chunk) {
          if (e.payload_json !== null) indexReqEv(c.byReqId, c.byStreamId, e);
        }
        if (chunk.length < lim) {
          c.doneCmd = true;
          break;
        }
        const last = chunk[chunk.length - 1];
        c.cursorCid = last.command_id;
        c.cursorSeq = last.sequence;
      }
      while (!c.doneNull) {
        if (Date.now() >= stopAt) return null;
        const lim = c.chunkLim || 64;
        const t0 = performance.now();
        const chunk = stmtNullCmdReqEventsChunk.all(null, c.nullSeq, lim);
        const dt = performance.now() - t0;
        if (dt <= 4 && lim < 256) c.chunkLim = Math.min(256, lim * 2);
        else if (dt > 18 && lim > 32) c.chunkLim = Math.max(32, Math.floor(lim / 2));
        for (const e of chunk) {
          if (e.payload_json !== null) indexReqEv(c.byReqId, c.byStreamId, e);
        }
        if (chunk.length < lim) {
          c.doneNull = true;
          break;
        }
        c.nullSeq = chunk[chunk.length - 1].sequence;
      }
      return c;
    };
    // Blocker 1 fix: covering index scan on UNIQUE idx_orch_events_stream_version(aggregate_kind, stream_id, stream_version)
    const stmtSvCount = db.prepare(`
      SELECT COUNT(DISTINCT stream_version) AS cnt
      FROM orchestration_events
      WHERE aggregate_kind = 'thread' AND stream_id = ? AND stream_version BETWEEN ? AND ?
    `);

    const updates = {};
    const nextFingerprints = {};
    const deferredTouched = [];
    const budgetSkippedIds = [];
    const brokenIds = [];
    const discoveredCardLinks = [];
    const quarantinedCards = [];
    let evaluated = 0;
    let skippedCached = 0;
    let skippedClear = 0;
    let partial = false;
    let brokenCount = 0;
    let budgetSkipped = 0;
    let cardConflicts = 0;

    for (const thread of eligible) {
      const tid = thread.thread_id;
      const isSettled = thread.settled_override === "settled" || thread.settled_override === 1 || (thread.settled_override == null && Boolean(thread.settled_at));
      const liveFlag = liveRunSet.has(tid) ? 1 : 0;
      const pendFlag = pendingReqSet.has(tid) ? 1 : 0;
      let fp = `${thread.updated_at || ""}|${thread.project_id || ""}|${thread.settled_at || ""}|${thread.settled_override ?? ""}|${thread.snoozed_at || ""}|${thread.snoozed_until || ""}|${liveFlag}|${pendFlag}`;
      // For open/snoozed threads (~50 total), also stamp latest user message, max run ordinal & resolved card time (<3 ms total)
      if (!isSettled || liveFlag || pendFlag || touchedSet.has(tid)) {
        const mo = stmtMaxOrd.get(tid);
        const rqs = stmtReqStamp.get(tid);
        const lum = stmtLatestUserMsg.get(tid);
        fp += `|${mo?.ordinal ?? 0}|${rqs.n}|${rqs.mr}|${lum?.updated_at || ""}|${lum?.message_id || ""}|${lum?.run_id || ""}`;
      }

      if (!touchedSet.has(tid) && fingerprints[tid] === fp) {
        nextFingerprints[tid] = fp;
        skippedCached++;
        continue;
      }
      if (Date.now() >= pollStopAt) {
        partial = true;
        if (touchedSet.has(tid) || Object.hasOwn(fingerprints, tid)) deferredTouched.push(tid);
        continue;
      }
      nextFingerprints[tid] = fp;

      const compRuns = stmtCompletedDesc.all(tid);
      if (!compRuns.length) {
        skippedClear++;
        updates[tid] = null;
        continue;
      }

      // Blocker 2 & 3 fix: load ALL assistant messages & turn items across every completed run and skip
      // ONLY when zero completed runs have a Needs you `items` footer (100% exact; never drops a competing
      // clear run and never skips an overlapping items reply written after a clear reply).
      const asstMsgs = stmtAsstMsgs.all(tid);
      if (!asstMsgs.length) {
        skippedClear++;
        updates[tid] = null;
        continue;
      }
      const asstByRun = new Map();
      let needTurnItems = false;
      for (const m of asstMsgs) {
        let arr = asstByRun.get(m.run_id);
        if (!arr) { arr = []; asstByRun.set(m.run_id, arr); }
        arr.push(m);
        if (arr.length > 1) needTurnItems = true;
      }
      const turnItems = needTurnItems ? stmtTurnItems.all(tid) : [];
      const tiByRun = new Map();
      for (const ti of turnItems) {
        let arr = tiByRun.get(ti.run_id);
        if (!arr) { arr = []; tiByRun.set(ti.run_id, arr); }
        arr.push(ti);
      }
      let hasItemsReply = false;
      for (const cr of compRuns) {
        const msgs = asstByRun.get(cr.run_id);
        if (!msgs || !msgs.length) continue;
        const lastMsg = msgs.length === 1 ? msgs[0] : pickLastAssistantMessage(msgs, tiByRun.get(cr.run_id) || []);
        if (lastMsg && lastMsg.text && parseNeedsFooter(lastMsg.text).kind === "items") {
          hasItemsReply = true;
          break;
        }
      }
      if (!hasItemsReply) {
        skippedClear++;
        updates[tid] = null;
        continue;
      }

      // Full exact Rule 8 evaluation on the candidate thread, bounded by poll & per-thread budgets (B2, R6 S2 & R7 B3 fix)
      const remaining = pollStopAt - Date.now();
      if (deadlineMs < 120 || remaining < Math.min(80, Math.max(10, Math.floor(deadlineMs * 0.2)))) {
        // Not enough budget left in this tick to give a candidate thread a fair evaluation: defer cleanly
        delete nextFingerprints[tid];
        partial = true;
        if (touchedSet.has(tid) || Object.hasOwn(fingerprints, tid)) deferredTouched.push(tid);
        continue;
      }
      const receipts = stmtReceipts.all(tid);
      const requests = stmtReqs.all(tid);
      const reqCmdIds = receipts.filter((rc) => rc.command_type === "runtime-request.respond" && rc.command_id).map((rc) => rc.command_id);
      const hasResolvedReq = requests.some((rq) => rq.status === "resolved");

      // R6 S2 & R7 B3 fix: adaptive indexed chunked event-window read (starts 48 rows, shrinks to 32 on 256 KB blobs,
      // ramps to 400 on tiny rows) so both huge payloads and deep streams stay strictly within deadlineMs.
      const resumeKey = `${file}\0${tid}`;
      const prevResume = streamResumeCache.get(resumeKey);
      let cursorSeq = 0;
      let winEvents = [];
      let winLim = 48;
      let streamDone = false;
      if (prevResume && prevResume.fp === fp && prevResume.dbMinSeq === inc.dbMinSeq) {
        cursorSeq = prevResume.cursorSeq;
        winEvents = prevResume.rows;
        winLim = prevResume.winLim || 48;
        streamDone = Boolean(prevResume.streamDone);
      } else if (prevResume) {
        streamResumeCache.delete(resumeKey);
      }
      const sliceEnd = Math.min(pollStopAt, Date.now() + Math.min(250, Math.max(15, pollStopAt - Date.now())));
      let streamYielded = false;
      if (!streamDone) {
        for (;;) {
          const t0 = performance.now();
          const chunk = stmtEventsWindowChunk.all(tid, cursorSeq, winLim);
          const dt = performance.now() - t0;
          for (const e of chunk) {
            if (e.payload_json !== null) winEvents.push(e);
          }
          if (chunk.length < winLim) {
            streamDone = true;
            break;
          }
          if (dt <= 5 && winLim < 128) winLim = Math.min(128, winLim * 2);
          else if (dt > 20 && winLim > 16) winLim = Math.max(16, Math.floor(winLim / 2));
          cursorSeq = chunk[chunk.length - 1].sequence;
          if (Date.now() >= sliceEnd) {
            setBounded(streamResumeCache, resumeKey, { fp, dbMinSeq: inc.dbMinSeq, cursorSeq, rows: winEvents, winLim, streamDone: false }, 8);
            delete nextFingerprints[tid];
            partial = true;
            if (touchedSet.has(tid) || Object.hasOwn(fingerprints, tid)) deferredTouched.push(tid);
            streamYielded = true;
            break;
          }
        }
      }
      if (streamYielded) continue;
      if (pollStopAt - Date.now() < 20) {
        setBounded(streamResumeCache, resumeKey, { fp, dbMinSeq: inc.dbMinSeq, cursorSeq, rows: winEvents, winLim, streamDone: true }, 8);
        delete nextFingerprints[tid];
        partial = true;
        if (touchedSet.has(tid) || Object.hasOwn(fingerprints, tid)) deferredTouched.push(tid);
        continue;
      }

      const cmdEvents = reqCmdIds.length ? stmtEventsByCmd.all(JSON.stringify(reqCmdIds)) : [];
      const evBySeq = new Map();
      for (const e of winEvents) evBySeq.set(e.sequence, e);
      for (const e of cmdEvents) if (!evBySeq.has(e.sequence)) evBySeq.set(e.sequence, e);
      const mergeReqCache = (cache) => {
        let added = 0;
        const byS = cache.byStreamId.get(tid);
        if (byS) for (const e of byS) if (!evBySeq.has(e.sequence)) { evBySeq.set(e.sequence, e); added++; }
        for (const rq of requests) {
          if (rq.status !== "resolved" || !rq.runtime_request_id) continue;
          const byR = cache.byReqId.get(rq.runtime_request_id);
          if (byR) for (const e of byR) if (!evBySeq.has(e.sequence)) { evBySeq.set(e.sequence, e); added++; }
        }
        return added;
      };
      if (hasResolvedReq) {
        const foreignStopAt = Math.min(pollStopAt, Date.now() + Math.min(250, Math.max(15, pollStopAt - Date.now())));
        const foreignCache = advanceForeignReqCache(foreignStopAt);
        if (!foreignCache) {
          setBounded(streamResumeCache, resumeKey, { fp, dbMinSeq: inc.dbMinSeq, cursorSeq, rows: winEvents, winLim, streamDone: true }, 8);
          delete nextFingerprints[tid];
          partial = true;
          if (touchedSet.has(tid) || Object.hasOwn(fingerprints, tid)) deferredTouched.push(tid);
          continue;
        }
        mergeReqCache(foreignCache);
      }
      let keptEvents = [...evBySeq.values()].sort((a, b) => a.sequence - b.sequence);
      const userMsgs = stmtUserMsgs.all(tid);
      const runs = stmtRuns.all(tid);
      const attempts = stmtAttempts.all(tid);
      const allMsgs = [...userMsgs, ...asstMsgs];
      const svContiguous = (a, b) => Number(stmtSvCount.get(tid, a, b)?.cnt) === (b - a + 1);
      const threadRec = {
        thread_id: tid,
        project_id: thread.project_id,
        updated_at: thread.updated_at,
        payload_json: JSON.stringify({
          settledAt: thread.settled_at,
          settledOverride: thread.settled_override === 1 ? true : thread.settled_override,
          snoozedAt: thread.snoozed_at,
          snoozedUntil: thread.snoozed_until,
        }),
      };
      const evalRemaining = Math.max(1, pollStopAt - Date.now());
      const threadDeadlineAt = Date.now() + Math.min(900, evalRemaining);
      const runEval = (rcList, evList) => evaluateThread({
        thread: threadRec,
        runs,
        attempts,
        messages: allMsgs,
        turnItems,
        requests,
        receipts: rcList,
        keptEvents: evList,
        persisted: workingPersisted,
        svContiguous,
        deadlineAt: threadDeadlineAt,
      });
      let res;
      try {
        res = runEval(receipts, keptEvents);
        // R7 B1 & R8 B1 fix: check whether this thread's mark depends on any accepted card receipt
        // (including Pass-3 tie-breaking ambiguity where quarantining a competing request could uniquely
        // bind an mcp: or receipt-ub receipt). Only when sensitive does it run the cross-thread audit.
        const mcpCids = hasResolvedReq ? reqCmdIds.filter((c) => c.startsWith("mcp:")) : [];
        if (hasResolvedReq && reqCmdIds.length) {
          const sameVerdict = (a, b) => a.on === b.on && a.n === b.n && a.replyId === b.replyId && a.broken === b.broken;
          let sensitive = Boolean(res.hasAmbiguousMcpPass3 || res.hasAmbiguousUbPass3);
          if (!sensitive && mcpCids.length) {
            const mcpSet = new Set(mcpCids);
            sensitive = !sameVerdict(res, runEval(receipts.filter((rc) => !(rc.command_type === "runtime-request.respond" && mcpSet.has(rc.command_id))), keptEvents));
            if (!sensitive && mcpCids.length > 1) {
              for (const cid of mcpCids) {
                if (!sameVerdict(res, runEval(receipts.filter((rc) => rc.command_id !== cid), keptEvents))) {
                  sensitive = true;
                  break;
                }
              }
            }
          }
          if (!sensitive && res.hasUsedReceiptUb) {
            sensitive = !sameVerdict(res, runEval(receipts.filter((rc) => rc.command_type !== "runtime-request.respond"), keptEvents));
          }
          if (sensitive) {
            const cmdStopAt = Math.min(pollStopAt, Date.now() + Math.min(250, Math.max(15, pollStopAt - Date.now())));
            const cmdReqCache = advanceCmdReqCache(cmdStopAt);
            if (!cmdReqCache) {
              setBounded(streamResumeCache, resumeKey, { fp, dbMinSeq: inc.dbMinSeq, cursorSeq, rows: winEvents, winLim, streamDone: true }, 8);
              delete nextFingerprints[tid];
              partial = true;
              if (touchedSet.has(tid) || Object.hasOwn(fingerprints, tid)) deferredTouched.push(tid);
              continue;
            }
            if (mergeReqCache(cmdReqCache) > 0) {
              keptEvents = [...evBySeq.values()].sort((a, b) => a.sequence - b.sequence);
              res = runEval(receipts, keptEvents);
            }
          }
        }
      } catch (err) {
        streamResumeCache.delete(resumeKey);
        if (err instanceof ThreadBudgetError) {
          // S-A fix: never cache a budget skip into cleanFps; report tid + fp so service can retry cleanly
          delete nextFingerprints[tid];
          budgetSkipped++;
          budgetSkippedIds.push([tid, fp]);
          updates[tid] = null;
          continue;
        }
        throw err;
      }
      streamResumeCache.delete(resumeKey);
      evaluated++;
      // Persist any resolved card links (including foreign-aggregate conflicts) discovered on cold scans
      for (const e of keptEvents) {
        if (e.event_type === "runtime-request.updated" && e.command_id) {
          const ep = safeJson(e.payload_json);
          if (ep?.status === "resolved") {
            discoveredCardLinks.push([extractReqId(ep) || "", e.command_id, e.stream_id, e.aggregate_kind]);
          }
        }
      }
      if (res.broken) {
        brokenCount++;
        brokenIds.push(tid);
      }
      cardConflicts += res.cardConflicts || 0;
      // R3 B4 & R5 B3 fix: persist each confirmed conflict with ONLY its own conflicted receipt IDs (never O(N^2) broadcast)
      if (res.quarantinedCardPairs?.length) {
        const batchQ = res.quarantinedCardPairs.map(([qKey, qCids]) => [qKey, tid, qCids]);
        quarantinedCards.push(...batchQ);
        foldObservationsInto(workingPersisted, { quarantinedCards: batchQ });
      }
      updates[tid] = res.on
        ? {
            n: res.n,
            topics: res.topics,
            more: res.more,
            replyId: res.replyId,
            completedAt: res.completedAt,
            shelf: res.shelf,
            countsOnHidden: res.countsOnHidden,
            projectId: res.projectId,
          }
        : null;
    }

    return {
      ok: true,
      partial,
      eligibleIds: [...eligibleIds],
      updates,
      fingerprints: nextFingerprints,
      deferredTouched,
      budgetSkippedIds,
      brokenIds,
      nextSeq: inc.nextSeq,
      hadGap: inc.hadGap,
      svGaps: inc.svGaps,
      threadSvUpdates: inc.threadSvUpdates,
      liveCardLinks: discoveredCardLinks.length ? [...inc.liveCardLinks, ...discoveredCardLinks] : inc.liveCardLinks,
      quarantinedCards: inc.quarantinedCards.length ? [...inc.quarantinedCards, ...quarantinedCards] : quarantinedCards,
      msgObs: inc.msgObs,
      actionObs: inc.actionObs,
      stats: {
        ms: Date.now() - started,
        eligible: eligible.length,
        evaluated,
        skippedCached,
        skippedClear,
        brokenCount,
        budgetSkipped,
        cardConflicts,
      },
    };
  } catch (error) {
    return { ok: false, error: typeof error?.code === "string" ? error.code : "read" };
  } finally {
    try { db?.close(); } catch {}
  }
}

if (parentPort) {
  parentPort.on("message", (msg) => {
    const { id, file, cap, fingerprints, persisted, sinceSeq, deadlineMs } = msg ?? {};
    if (typeof file !== "string" || !file || file.includes("\0")) {
      parentPort.postMessage({ id, ok: false, error: "read" });
      return;
    }
    const res = scanDatabase({ file, cap, fingerprints, persisted, sinceSeq, deadlineMs });
    parentPort.postMessage({ id, ...res });
  });
}
