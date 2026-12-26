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
  resolveCardAuthorship,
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

// Bounded in-worker resumable scan state (R6 B1, S2, R9 B1-B3 & R10 B4-B5: keeps large streams, assistant histories & card audits strictly within deadlineMs)
const streamResumeCache = new Map(); // `${file}\0${tid}` -> { fp, dbMinSeq, cursorSeq, rows, winLim, streamDone }
const asstResumeCache = new Map(); // `${file}\0${tid}` -> { fp, cursorCreated, cursorMid, lim, rows, done }
const cmdReqScanCache = new Map(); // file -> { doneCmd, doneNull, dbMinSeq, trackedSeq, cursorCid, cursorSeq, nullSeq, chunkLim, byReqId, byStreamId, byCmdId, seenSeqs }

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
  // R11 B1 fix: PK lookup when message.updated omits `role` so assistant finalWrites & user actionSeqs still persist.
  const stmtMsgRole = db.prepare(`
    SELECT role, thread_id
    FROM orchestration_v2_projection_messages
    WHERE message_id = ?
  `);
  const msgRoleCache = new Map();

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
  let incLim = 16;
  let incomplete = false;
  // R10 B3 fix: when stopAt > 0, let the time deadline bound incremental catch-up naturally rather than
  // capping at 4,000 tiny rows while >90% of the poll budget remains unused.
  const rowCap = stopAt > 0 ? Infinity : maxRows;

  for (;;) {
    const lim = Number.isFinite(rowCap) ? Math.min(incLim, rowCap - totalRows) : incLim;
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
        let role = (p.role === "user" || p.role === "assistant") ? p.role : null;
        if (!role) {
          if (msgRoleCache.has(mid)) {
            const cached = msgRoleCache.get(mid);
            role = cached && cached.thread_id === ev.stream_id ? cached.role : null;
          } else {
            const mr = stmtMsgRole.get(mid) || null;
            msgRoleCache.set(mid, mr);
            role = mr && mr.thread_id === ev.stream_id ? mr.role : null;
          }
        }
        if (role === "user") {
          actionObs.push({ tid: ev.stream_id, id: mid, seq: ev.sequence, ms });
        } else if (role === "assistant" && typeof p.text === "string") {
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
    if (dt <= 1.5 && incLim < 128) incLim = Math.min(128, incLim * 2);
    else if (dt > 12 && incLim > 4) incLim = Math.max(4, Math.floor(incLim / 2));
    if (totalRows >= rowCap || (stopAt > 0 && Date.now() >= stopAt)) {
      incomplete = nextSeq < dbMaxSeq;
      break;
    }
  }
  return { nextSeq, dbMinSeq, dbMaxSeq, hadGap, incomplete, svGaps, threadSvUpdates, liveCardLinks, quarantinedCards, msgObs, actionObs, allReqEvents, foreignReqEvents, touchedThreads: [...touched] };
}

export function scanDatabase({ file, cap = 2000, fingerprints = {}, persisted = {}, sinceSeq = null, deadlineMs = 1700, nowMs = null }) {
  const started = Date.now();
  // One evaluation clock for the SQL shelf order, snooze-active fingerprints and Rule 7 (deterministic in tests)
  const evalNowMs = Number.isFinite(nowMs) ? nowMs : started;
  const nowIso = new Date(evalNowMs).toISOString();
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

    // Open & actively snoozed threads come first (same precedence as Rule 7: active snooze > settled > open) so they
    // always evaluate immediately on cold start; julianday() compares Z and ±HH:MM offsets correctly
    const eligible = db.prepare(`
      SELECT thread_id, project_id, updated_at,
             json_extract(payload_json, '$.settledAt') AS settled_at,
             json_extract(payload_json, '$.settledOverride') AS settled_override,
             json_extract(payload_json, '$.snoozedAt') AS snoozed_at,
             json_extract(payload_json, '$.snoozedUntil') AS snoozed_until
      FROM orchestration_v2_projection_threads
      WHERE ${ELIGIBLE}
      ORDER BY
        CASE
          WHEN julianday(json_extract(payload_json, '$.snoozedUntil')) > julianday(?) THEN 0
          WHEN json_extract(payload_json, '$.settledOverride') IN ('settled', 1)
            OR (json_extract(payload_json, '$.settledOverride') IS NULL
                AND COALESCE(json_extract(payload_json, '$.settledAt'), '') <> '') THEN 1
          ELSE 0
        END ASC,
        updated_at DESC, thread_id ASC
      LIMIT ?
    `).all(nowIso, limit);

    // Build lightweight shelf metadata (settled/snoozed fields) so needs.mjs can recompute snooze expiry live even on partial polls (R10 B3).
    const shelfMeta = {};
    for (const r of eligible) {
      if (r.settled_at || r.settled_override != null || r.snoozed_at || r.snoozed_until) {
        shelfMeta[r.thread_id] = {
          settledAt: r.settled_at,
          settledOverride: r.settled_override === 1 ? true : r.settled_override,
          snoozedAt: r.snoozed_at,
          snoozedUntil: r.snoozed_until,
        };
      }
    }

    const indexReqEv = (c, e) => {
      if (c.seenSeqs.has(e.sequence)) return;
      c.seenSeqs.add(e.sequence);
      if (typeof e.stream_id === "string" && e.stream_id) {
        let arr = c.byStreamId.get(e.stream_id);
        if (!arr) { arr = []; c.byStreamId.set(e.stream_id, arr); }
        arr.push(e);
      }
      if (typeof e.command_id === "string" && e.command_id) {
        let arr = c.byCmdId.get(e.command_id);
        if (!arr) { arr = []; c.byCmdId.set(e.command_id, arr); }
        arr.push(e);
      }
      const ep = safeJson(e.payload_json);
      const rid = extractReqId(ep);
      if (typeof rid === "string" && rid) {
        let arr = c.byReqId.get(rid);
        if (!arr) { arr = []; c.byReqId.set(rid, arr); }
        arr.push(e);
      }
    };

    // Always advance any cached cmdReqScanCache across this poll's incremental slice BEFORE thread evaluation
    // so an intervening poll that yields in stream/assistant paging never breaks contiguous trackedSeq.
    {
      const cached = cmdReqScanCache.get(file);
      if (cached) {
        const sameMin = cached.dbMinSeq === inc.dbMinSeq;
        const contiguous = sameMin
          && inc.dbMaxSeq >= cached.trackedSeq
          && Number.isInteger(sinceSeq)
          && sinceSeq <= cached.trackedSeq
          && inc.nextSeq >= cached.trackedSeq;
        if (contiguous) {
          if (inc.nextSeq > cached.trackedSeq) {
            for (const e of inc.allReqEvents) {
              if (e.sequence > cached.trackedSeq) indexReqEv(cached, e);
            }
            cached.trackedSeq = inc.nextSeq;
          }
        } else if (!(sameMin && inc.dbMaxSeq === cached.trackedSeq)) {
          cmdReqScanCache.delete(file);
        }
      }
    }

    // R8 B3, R9 B2 & R10 B3 fix: when incremental catch-up yielded to stay within deadlineMs, return cleanly before thread evaluation.
    if (inc.incomplete) {
      const eligibleIdsEarly = [];
      const keepFps = {};
      const deferEarly = [];
      for (const r of eligible) {
        const tid = r.thread_id;
        eligibleIdsEarly.push(tid);
        if (touchedSet.has(tid)) {
          deferEarly.push(tid);
        } else if (Object.hasOwn(fingerprints, tid)) {
          const suMs = typeof r.snoozed_until === "string" && r.snoozed_until ? Date.parse(r.snoozed_until) : NaN;
          const sAct = Number.isFinite(suMs) && suMs > evalNowMs ? 1 : 0;
          const rowPrefix = `${r.updated_at || ""}|${r.project_id || ""}|${r.settled_at || ""}|${r.settled_override ?? ""}|${r.snoozed_at || ""}|${r.snoozed_until || ""}|`;
          if (typeof fingerprints[tid] === "string" && fingerprints[tid].startsWith(`${rowPrefix}${sAct}|`)) {
            keepFps[tid] = fingerprints[tid];
          } else if (typeof fingerprints[tid] === "string" && !fingerprints[tid].startsWith(rowPrefix)) {
            // Projection row changed beyond the incremental scan cutoff (e.g., un-settle + reply past cursor):
            // fail-safely defer so an unverified raw mark never exposes a stale pill during catch-up (R3 B3).
            deferEarly.push(tid);
          }
        }
      }
      return {
        ok: true,
        partial: true,
        eligibleIds: eligibleIdsEarly,
        shelfMeta,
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

    // Single-query partial/covering-index lookups (~2 ms total) for active runs, pending requests & any requests
    const liveRunSet = new Set(
      db.prepare(`SELECT DISTINCT thread_id FROM orchestration_v2_projection_runs WHERE status IN ('queued','preparing','starting','running','waiting')`).all().map((r) => r.thread_id)
    );
    const pendingReqSet = new Set(
      db.prepare(`SELECT DISTINCT thread_id FROM orchestration_v2_projection_runtime_requests WHERE status = 'pending'`).all().map((r) => r.thread_id)
    );
    const anyReqSet = new Set(
      db.prepare(`SELECT DISTINCT thread_id FROM orchestration_v2_projection_runtime_requests`).all().map((r) => r.thread_id)
    );
    const stmtHasRespReceipt = db.prepare(`
      SELECT 1 FROM orchestration_command_receipts
      WHERE aggregate_kind = 'thread' AND aggregate_id = ? AND status = 'accepted'
        AND command_type = 'runtime-request.respond'
      LIMIT 1
    `);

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
    // Blocker 2 & R10 B5 fix: page ALL assistant messages in adaptive indexed chunks using a lossless SQL
    // footer pre-filter (a request also counts when its status is unrecognized) so huge
    // non-footer reply histories never copy megabytes into V8 and always stay strictly within tight poll deadlines.
    const stmtAsstMsgsChunk = db.prepare(`
      SELECT m.message_id, m.thread_id, m.run_id, m.node_id, m.role, m.created_at, m.updated_at,
             CASE WHEN (m.payload_json LIKE '%|%' OR m.payload_json LIKE '%\\u007c%' OR m.payload_json LIKE '%status%')
                       AND (m.payload_json LIKE '%settle%' OR m.payload_json LIKE '%read first%'
                            OR m.payload_json LIKE '%done%' OR m.payload_json LIKE '%wrapped%'
                            OR m.payload_json LIKE '%needs%you%' OR m.payload_json LIKE '%\\u%')
                  THEN json_extract(m.payload_json, '$.text')
                  ELSE NULL END AS text
      FROM (
        SELECT message_id
        FROM orchestration_v2_projection_messages
        WHERE thread_id = ? AND role = 'assistant' AND run_id IS NOT NULL
          AND (created_at, message_id) > (?, ?)
        ORDER BY created_at ASC, message_id ASC
        LIMIT ?
      ) sub
      JOIN orchestration_v2_projection_messages m ON m.message_id = sub.message_id
      ORDER BY m.created_at ASC, m.message_id ASC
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
                         AND json_valid(payload_json)
                         AND json_extract(payload_json, '$.type') = 'assistant_message'
                       )
                  THEN payload_json ELSE NULL END AS payload_json
      FROM orchestration_events
      WHERE aggregate_kind = 'thread' AND stream_id = ? AND sequence > ?
      ORDER BY sequence ASC
      LIMIT ?
    `);
    // R4 B1, R5 B1, R6 B1, R7 B1, R8 B2 & R9 B1-B3 fix: single unified resumable indexed scan over
    // ALL non-null AND null command_id events (projecting compact {id, status} with empty-id alias fallback).
    // Indexes byReqId, byStreamId, and byCmdId — covering every aggregate_kind, stream_id, and command_id
    // in bounded adaptive chunks that resume seamlessly across unrelated appends without ever restarting.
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
      WHERE command_id IS NOT NULL AND (command_id, sequence) > (?, ?)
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
    const advanceCmdReqCache = (stopAt) => {
      const largeBudget = deadlineMs >= 500;
      const initLim = largeBudget ? 128 : 16;
      const rampMs = largeBudget ? 20 : 4;
      const slowMs = largeBudget ? 50 : 15;
      const maxReqLim = largeBudget ? 256 : 160;
      const maxOtherLim = largeBudget ? 1024 : 512;
      let c = cmdReqScanCache.get(file);
      if (c) {
        if (c.doneCmd && c.doneNull) return c;
      } else {
        c = {
          doneCmd: false,
          doneNull: false,
          dbMinSeq: inc.dbMinSeq,
          trackedSeq: inc.nextSeq,
          cursorCid: "",
          cursorSeq: -1,
          nullSeq: -1,
          chunkLim: initLim,
          byReqId: new Map(),
          byStreamId: new Map(),
          byCmdId: new Map(),
          seenSeqs: new Set(),
        };
        setBounded(cmdReqScanCache, file, c, 4);
      }
      while (!c.doneCmd) {
        if (Date.now() >= stopAt) return null;
        const lim = c.chunkLim || initLim;
        const t0 = performance.now();
        const chunk = stmtCmdReqEventsChunk.all(c.cursorCid, c.cursorSeq, lim);
        const dt = performance.now() - t0;
        let sawReq = false;
        for (const e of chunk) {
          if (e.payload_json !== null) { sawReq = true; indexReqEv(c, e); }
        }
        const maxLim = sawReq ? maxReqLim : maxOtherLim;
        if (dt <= rampMs && lim < maxLim) c.chunkLim = Math.min(maxLim, lim * 2);
        else if (dt > slowMs && lim > 4) c.chunkLim = Math.max(4, Math.floor(lim / 2));
        else if (sawReq && c.chunkLim > maxLim) c.chunkLim = maxLim;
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
        const lim = c.chunkLim || initLim;
        const t0 = performance.now();
        const chunk = stmtNullCmdReqEventsChunk.all(null, c.nullSeq, lim);
        const dt = performance.now() - t0;
        let sawReq = false;
        for (const e of chunk) {
          if (e.payload_json !== null) { sawReq = true; indexReqEv(c, e); }
        }
        const maxLim = sawReq ? maxReqLim : maxOtherLim;
        if (dt <= rampMs && lim < maxLim) c.chunkLim = Math.min(maxLim, lim * 2);
        else if (dt > slowMs && lim > 4) c.chunkLim = Math.max(4, Math.floor(lim / 2));
        else if (sawReq && c.chunkLim > maxLim) c.chunkLim = maxLim;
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

    // R10 B1 fix: audit runtime-request/receipt conflicts even on clear-footer / zero-completed-run threads so cold
    // replay always persists the exact same card quarantines as warm incremental replay.
    const auditThreadCards = (tid) => {
      if (!anyReqSet.has(tid) && !stmtHasRespReceipt.get(tid)) return true;
      const cmdReqCache = advanceCmdReqCache(pollStopAt);
      if (!cmdReqCache) return false;
      const requests = stmtReqs.all(tid);
      const receipts = stmtReceipts.all(tid);
      const reqCmdIds = receipts.filter((rc) => rc.command_type === "runtime-request.respond" && rc.command_id).map((rc) => rc.command_id);
      const evBySeq = new Map();
      const byS = cmdReqCache.byStreamId.get(tid);
      if (byS) for (const e of byS) evBySeq.set(e.sequence, e);
      for (const cid of reqCmdIds) {
        const byC = cmdReqCache.byCmdId.get(cid);
        if (byC) for (const e of byC) if (!evBySeq.has(e.sequence)) evBySeq.set(e.sequence, e);
      }
      for (const rq of requests) {
        if (!rq.runtime_request_id) continue;
        const byR = cmdReqCache.byReqId.get(rq.runtime_request_id);
        if (byR) for (const e of byR) if (!evBySeq.has(e.sequence)) evBySeq.set(e.sequence, e);
      }
      const reqEvs = [];
      for (const e of [...evBySeq.values()].sort((a, b) => a.sequence - b.sequence)) {
        const ep = safeJson(e.payload_json) || {};
        const rrid = extractReqId(ep);
        const st = typeof ep.status === "string" ? ep.status : null;
        if (st === "resolved" && e.command_id) {
          discoveredCardLinks.push([rrid || "", e.command_id, e.stream_id, e.aggregate_kind]);
        }
        reqEvs.push({
          event_type: e.event_type,
          aggregate_kind: e.aggregate_kind === undefined ? "thread" : e.aggregate_kind,
          sequence: Number.isInteger(e.sequence) ? e.sequence : null,
          stream_id: typeof e.stream_id === "string" && e.stream_id ? e.stream_id : null,
          command_id: e.command_id || null,
          requestId: rrid,
          status: st,
        });
      }
      let threadLiveMap = null;
      if (workingPersisted.liveCardMap && typeof workingPersisted.liveCardMap === "object") {
        const reqIdsForLive = new Set(requests.map((r) => r.runtime_request_id));
        const recIdsForLive = new Set(receipts.map((rc) => rc.command_id));
        threadLiveMap = {};
        for (const [rrid, entry] of Object.entries(workingPersisted.liveCardMap)) {
          if (typeof entry === "string") {
            if (reqIdsForLive.has(rrid) || recIdsForLive.has(entry)) threadLiveMap[rrid] = entry;
          } else if (entry && typeof entry === "object") {
            if (entry.conflict) {
              const touchesRec = Array.isArray(entry.cids) && entry.cids.some((c) => recIdsForLive.has(c));
              if (entry.tid === tid || reqIdsForLive.has(rrid) || touchesRec) threadLiveMap[rrid] = entry;
            } else if (typeof entry.cid === "string") {
              if (entry.tid === tid || reqIdsForLive.has(rrid) || recIdsForLive.has(entry.cid)) {
                threadLiveMap[rrid] = entry;
              }
            }
          }
        }
      }
      const ca = resolveCardAuthorship({ requests, receipts, keptEvents: reqEvs, liveMap: threadLiveMap });
      cardConflicts += ca.conflicts.length;
      if (ca.conflictedPairs?.length) {
        const batchQ = ca.conflictedPairs.map(([qKey, qCids]) => [qKey, tid, qCids]);
        quarantinedCards.push(...batchQ);
        foldObservationsInto(workingPersisted, { quarantinedCards: batchQ });
      }
      return true;
    };

    for (const thread of eligible) {
      const tid = thread.thread_id;
      const isSettled = thread.settled_override === "settled" || thread.settled_override === 1 || (thread.settled_override == null && Boolean(thread.settled_at));
      const snoozedUntilMs = typeof thread.snoozed_until === "string" && thread.snoozed_until ? Date.parse(thread.snoozed_until) : NaN;
      const snoozedActive = Number.isFinite(snoozedUntilMs) && snoozedUntilMs > evalNowMs ? 1 : 0;
      const liveFlag = liveRunSet.has(tid) ? 1 : 0;
      const pendFlag = pendingReqSet.has(tid) ? 1 : 0;
      let fp = `${thread.updated_at || ""}|${thread.project_id || ""}|${thread.settled_at || ""}|${thread.settled_override ?? ""}|${thread.snoozed_at || ""}|${thread.snoozed_until || ""}|${snoozedActive}|${liveFlag}|${pendFlag}`;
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

      const resumeKey = `${file}\0${tid}`;
      const compRuns = stmtCompletedDesc.all(tid);
      if (!compRuns.length) {
        if (!auditThreadCards(tid)) {
          delete nextFingerprints[tid];
          partial = true;
          if (touchedSet.has(tid) || Object.hasOwn(fingerprints, tid)) deferredTouched.push(tid);
          continue;
        }
        skippedClear++;
        updates[tid] = null;
        continue;
      }

      // Blocker 2, 3 & R10 B5 fix: page ALL assistant messages in adaptive chunks across every completed run,
      // dropping non-footer message bodies immediately so 1,400+ huge replies stay <= 160 ms per poll (and resuming
      // cleanly across non-message appends like tool_call bursts while completed runs are unchanged).
      const compRunIds = new Set(compRuns.map((cr) => cr.run_id));
      const compSig = `${compRuns.length}|${compRuns[0]?.run_id || ""}|${compRuns[0]?.completed_at || ""}`;
      const prevAsst = asstResumeCache.get(resumeKey);
      let asstCreated = "";
      let asstMid = "";
      let asstLim = 8;
      let asstMsgs = [];
      let asstDone = false;
      let asstHasNonCompleted = false;
      if (prevAsst && prevAsst.dbMinSeq === inc.dbMinSeq && prevAsst.fp === fp) {
        asstCreated = prevAsst.cursorCreated;
        asstMid = prevAsst.cursorMid;
        asstLim = prevAsst.lim || 8;
        asstMsgs = prevAsst.rows;
        asstDone = Boolean(prevAsst.done);
        asstHasNonCompleted = Boolean(prevAsst.hasNonCompleted);
      } else if (prevAsst && prevAsst.dbMinSeq === inc.dbMinSeq && prevAsst.compSig === compSig && !prevAsst.hasNonCompleted) {
        asstCreated = prevAsst.cursorCreated;
        asstMid = prevAsst.cursorMid;
        asstLim = prevAsst.lim || 8;
        asstMsgs = prevAsst.rows;
        asstDone = false;
        asstHasNonCompleted = false;
      } else if (prevAsst) {
        asstResumeCache.delete(resumeKey);
      }
      const saveAsstCache = (doneFlag) => {
        setBounded(asstResumeCache, resumeKey, {
          fp,
          dbMinSeq: inc.dbMinSeq,
          compSig,
          hasNonCompleted: asstHasNonCompleted,
          cursorCreated: asstCreated,
          cursorMid: asstMid,
          lim: asstLim,
          rows: asstMsgs,
          done: doneFlag,
        }, 8);
      };
      let asstYielded = false;
      if (!asstDone) {
        for (;;) {
          if (Date.now() >= pollStopAt) {
            saveAsstCache(false);
            delete nextFingerprints[tid];
            partial = true;
            if (touchedSet.has(tid) || Object.hasOwn(fingerprints, tid)) deferredTouched.push(tid);
            asstYielded = true;
            break;
          }
          const t0 = performance.now();
          const chunk = stmtAsstMsgsChunk.all(tid, asstCreated, asstMid, asstLim);
          let processed = 0;
          for (const m of chunk) {
            if (processed > 0 && Date.now() >= pollStopAt) break;
            if (!compRunIds.has(m.run_id)) asstHasNonCompleted = true;
            if (m.text) {
              const p = parseNeedsFooter(m.text);
              m._parsedKind = p.kind;
              if (p.kind === "none") m.text = null;
            } else {
              m._parsedKind = "none";
            }
            asstMsgs.push(m);
            asstCreated = m.created_at || "";
            asstMid = m.message_id || "";
            processed++;
          }
          const dt = performance.now() - t0;
          if (processed < chunk.length) {
            if (asstLim > 2) asstLim = Math.max(2, Math.floor(asstLim / 2));
            continue;
          }
          if (chunk.length < asstLim) {
            asstDone = true;
            break;
          }
          if (dt <= 1.5 && asstLim < 64) asstLim = Math.min(64, asstLim * 2);
          else if (dt > 8 && asstLim > 2) asstLim = Math.max(2, Math.floor(asstLim / 2));
        }
      }
      if (asstYielded) continue;

      if (!asstMsgs.length) {
        asstResumeCache.delete(resumeKey);
        if (!auditThreadCards(tid)) {
          delete nextFingerprints[tid];
          partial = true;
          if (touchedSet.has(tid) || Object.hasOwn(fingerprints, tid)) deferredTouched.push(tid);
          continue;
        }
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
        if (lastMsg && lastMsg._parsedKind === "items") {
          hasItemsReply = true;
          break;
        }
      }
      if (!hasItemsReply) {
        if (!auditThreadCards(tid)) {
          saveAsstCache(true);
          delete nextFingerprints[tid];
          partial = true;
          if (touchedSet.has(tid) || Object.hasOwn(fingerprints, tid)) deferredTouched.push(tid);
          continue;
        }
        asstResumeCache.delete(resumeKey);
        skippedClear++;
        updates[tid] = null;
        continue;
      }

      // Full exact Rule 8 evaluation on the candidate thread, bounded by poll & per-thread budgets (B2, R6 S2 & R7 B3 fix)
      const remaining = pollStopAt - Date.now();
      if (deadlineMs < 120 || remaining < Math.min(80, Math.max(10, Math.floor(deadlineMs * 0.2)))) {
        // Not enough budget left in this tick to give a candidate thread a fair evaluation: defer cleanly
        saveAsstCache(true);
        delete nextFingerprints[tid];
        partial = true;
        if (touchedSet.has(tid) || Object.hasOwn(fingerprints, tid)) deferredTouched.push(tid);
        continue;
      }
      const receipts = stmtReceipts.all(tid);
      const requests = stmtReqs.all(tid);
      const reqCmdIds = receipts.filter((rc) => rc.command_type === "runtime-request.respond" && rc.command_id).map((rc) => rc.command_id);
      const hasAnyReq = requests.length > 0;

      // R6 S2, R7 B3 & R10 B4 fix: adaptive indexed chunked event-window read that keeps immutable prefix
      // `sequence <= cursorSeq` even while new events append to the same thread stream (`touchedSet.has(tid)`).
      const prevResume = streamResumeCache.get(resumeKey);
      let cursorSeq = 0;
      let winEvents = [];
      let winLim = 16;
      let streamDone = false;
      if (prevResume && prevResume.dbMinSeq === inc.dbMinSeq && prevResume.cursorSeq <= inc.dbMaxSeq) {
        cursorSeq = prevResume.cursorSeq;
        winEvents = prevResume.rows;
        winLim = prevResume.winLim || 16;
        streamDone = Boolean(prevResume.streamDone && !touchedSet.has(tid) && prevResume.fp === fp);
      } else if (prevResume) {
        streamResumeCache.delete(resumeKey);
      }
      let streamYielded = false;
      if (!streamDone) {
        for (;;) {
          if (Date.now() >= pollStopAt) {
            saveAsstCache(true);
            setBounded(streamResumeCache, resumeKey, { fp, dbMinSeq: inc.dbMinSeq, cursorSeq, rows: winEvents, winLim, streamDone: false }, 16);
            delete nextFingerprints[tid];
            partial = true;
            if (touchedSet.has(tid) || Object.hasOwn(fingerprints, tid)) deferredTouched.push(tid);
            streamYielded = true;
            break;
          }
          const t0 = performance.now();
          const chunk = stmtEventsWindowChunk.all(tid, cursorSeq, winLim);
          const dt = performance.now() - t0;
          for (const e of chunk) {
            if (e.payload_json !== null) winEvents.push(e);
          }
          if (chunk.length > 0) cursorSeq = chunk[chunk.length - 1].sequence;
          if (chunk.length < winLim) {
            streamDone = true;
            break;
          }
          if (dt <= 1.5 && winLim < 128) winLim = Math.min(128, winLim * 2);
          else if (dt > 12 && winLim > 4) winLim = Math.max(4, Math.floor(winLim / 2));
          if (Date.now() >= pollStopAt) {
            saveAsstCache(true);
            setBounded(streamResumeCache, resumeKey, { fp, dbMinSeq: inc.dbMinSeq, cursorSeq, rows: winEvents, winLim, streamDone: false }, 16);
            delete nextFingerprints[tid];
            partial = true;
            if (touchedSet.has(tid) || Object.hasOwn(fingerprints, tid)) deferredTouched.push(tid);
            streamYielded = true;
            break;
          }
        }
      }
      if (streamYielded) continue;
      if (pollStopAt - Date.now() < Math.min(60, Math.max(20, Math.floor(deadlineMs * 0.15)))) {
        saveAsstCache(true);
        setBounded(streamResumeCache, resumeKey, { fp, dbMinSeq: inc.dbMinSeq, cursorSeq, rows: winEvents, winLim, streamDone: true }, 16);
        delete nextFingerprints[tid];
        partial = true;
        if (touchedSet.has(tid) || Object.hasOwn(fingerprints, tid)) deferredTouched.push(tid);
        continue;
      }

      const evBySeq = new Map();
      for (const e of winEvents) evBySeq.set(e.sequence, e);
      if (hasAnyReq || reqCmdIds.length) {
        const cmdReqCache = advanceCmdReqCache(pollStopAt);
        if (!cmdReqCache) {
          saveAsstCache(true);
          setBounded(streamResumeCache, resumeKey, { fp, dbMinSeq: inc.dbMinSeq, cursorSeq, rows: winEvents, winLim, streamDone: true }, 16);
          delete nextFingerprints[tid];
          partial = true;
          if (touchedSet.has(tid) || Object.hasOwn(fingerprints, tid)) deferredTouched.push(tid);
          continue;
        }
        const byS = cmdReqCache.byStreamId.get(tid);
        if (byS) for (const e of byS) if (!evBySeq.has(e.sequence)) evBySeq.set(e.sequence, e);
        for (const cid of reqCmdIds) {
          const byC = cmdReqCache.byCmdId.get(cid);
          if (byC) for (const e of byC) if (!evBySeq.has(e.sequence)) evBySeq.set(e.sequence, e);
        }
        for (const rq of requests) {
          if (!rq.runtime_request_id) continue;
          const byR = cmdReqCache.byReqId.get(rq.runtime_request_id);
          if (byR) for (const e of byR) if (!evBySeq.has(e.sequence)) evBySeq.set(e.sequence, e);
        }
      }
      const keptEvents = [...evBySeq.values()].sort((a, b) => a.sequence - b.sequence);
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
      const evalRemaining = pollStopAt - Date.now();
      if (evalRemaining < Math.min(200, Math.max(20, Math.floor(deadlineMs * 0.25)))) {
        saveAsstCache(true);
        setBounded(streamResumeCache, resumeKey, { fp, dbMinSeq: inc.dbMinSeq, cursorSeq, rows: winEvents, winLim, streamDone: true }, 16);
        delete nextFingerprints[tid];
        partial = true;
        if (touchedSet.has(tid) || Object.hasOwn(fingerprints, tid)) deferredTouched.push(tid);
        continue;
      }
      const threadDeadlineAt = Date.now() + Math.min(900, Math.max(1, evalRemaining));
      let res;
      try {
        res = evaluateThread({
          thread: threadRec,
          runs,
          attempts,
          messages: allMsgs,
          turnItems,
          requests,
          receipts,
          keptEvents,
          persisted: workingPersisted,
          svContiguous,
          deadlineAt: threadDeadlineAt,
          nowMs: evalNowMs,
        });
      } catch (err) {
        asstResumeCache.delete(resumeKey);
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
      asstResumeCache.delete(resumeKey);
      if (winEvents.length <= 16000) {
        setBounded(streamResumeCache, resumeKey, { fp, dbMinSeq: inc.dbMinSeq, cursorSeq, rows: winEvents, winLim, streamDone: true }, 16);
      } else {
        streamResumeCache.delete(resumeKey);
      }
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
      shelfMeta,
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
    const { id, file, cap, fingerprints, persisted, sinceSeq, deadlineMs, nowMs } = msg ?? {};
    if (typeof file !== "string" || !file || file.includes("\0")) {
      parentPort.postMessage({ id, ok: false, error: "read" });
      return;
    }
    const res = scanDatabase({ file, cap, fingerprints, persisted, sinceSeq, deadlineMs, nowMs });
    parentPort.postMessage({ id, ...res });
  });
}
