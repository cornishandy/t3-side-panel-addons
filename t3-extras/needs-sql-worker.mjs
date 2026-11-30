/**
 * Read-only SQLite worker for "Needs you" sidebar pills.
 * Opens T3's statev2.sqlite strictly read-only (`file:...?mode=ro` + `PRAGMA query_only = ON`),
 * runs only indexed per-thread / incremental-sequence SELECTs with compact projections (no giant
 * turn-item or prompt JSON blobs), and closes before replying.
 * Never writes to T3's database and never returns raw message bodies, prompts, or secrets.
 */
import crypto from "node:crypto";
import { parentPort } from "node:worker_threads";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { evaluateThread, parseNeedsFooter } from "./needs-core.mjs";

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
const CK_PREFIX = "command:effect:checkpoint.capture:";

function schemaOk(db) {
  const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name));
  for (const [table, cols] of Object.entries(REQUIRED)) {
    if (!tables.has(table)) return false;
    const have = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((r) => r.name));
    for (const c of cols) if (!have.has(c)) return false;
  }
  return true;
}

function sha16(text) {
  return crypto.createHash("sha256").update(text).digest("hex").slice(0, 16);
}

function safeJson(raw) {
  if (typeof raw !== "string" || !raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

/**
 * Scan newly arrived orchestration_events (sequence > sinceSeq, bounded per tick) via the
 * INTEGER PRIMARY KEY (`sequence > ? AND +aggregate_kind = 'thread'`, <1ms).
 */
function scanIncrementalEvents(db, sinceSeq, maxRows = 4000) {
  const maxRow = db.prepare("SELECT COALESCE(MAX(sequence), 0) AS mx FROM orchestration_events").get();
  const dbMaxSeq = Number(maxRow?.mx) || 0;
  const startSeq = Number.isInteger(sinceSeq) && sinceSeq >= 0 ? sinceSeq : Math.max(0, dbMaxSeq - 1000);
  if (dbMaxSeq <= startSeq) {
    return { nextSeq: dbMaxSeq, liveCardLinks: [], msgObs: [], touchedThreads: [] };
  }
  const rows = db.prepare(`
    SELECT sequence, stream_id, stream_version, event_type, occurred_at, command_id,
           CASE WHEN event_type IN ('runtime-request.updated', 'message.updated', 'turn-item.updated')
                THEN payload_json ELSE NULL END AS payload_json
    FROM orchestration_events
    WHERE sequence > ? AND +aggregate_kind = 'thread'
    ORDER BY sequence ASC
    LIMIT ?
  `).all(startSeq, maxRows);

  const liveCardLinks = [];
  const msgObs = [];
  const touched = new Set();
  let nextSeq = startSeq;
  for (const ev of rows) {
    nextSeq = ev.sequence;
    if (ev.stream_id) touched.add(ev.stream_id);
    if (ev.event_type === "runtime-request.updated") {
      const p = safeJson(ev.payload_json);
      if (p?.status === "resolved") {
        const rrid = p.id || p.requestId || null;
        if (rrid && ev.command_id) liveCardLinks.push([rrid, ev.command_id, ev.stream_id]);
      }
    } else if (ev.event_type === "message.updated" || ev.event_type === "turn-item.updated") {
      const p = safeJson(ev.payload_json);
      if (!p || typeof p.text !== "string") continue;
      if (ev.event_type === "turn-item.updated" && p.type !== "assistant_message") continue;
      const mid = ev.event_type === "message.updated"
        ? (p.id || p.messageId || null)
        : (p.messageId || (typeof p.nodeId === "string" && p.nodeId.startsWith("node:") ? `message:${p.nodeId.slice(5)}` : null));
      if (!mid) continue;
      const ms = Date.parse(ev.occurred_at);
      msgObs.push({
        tid: ev.stream_id,
        mid,
        seq: ev.sequence,
        sv: ev.stream_version,
        ms: Number.isFinite(ms) ? ms : null,
        hash: sha16(p.text),
      });
    }
  }
  return { nextSeq, liveCardLinks, msgObs, touchedThreads: [...touched] };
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

    const inc = scanIncrementalEvents(db, sinceSeq);
    const touchedSet = new Set(inc.touchedThreads);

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
    const stmtHasNeeds = db.prepare(`
      SELECT 1 FROM orchestration_v2_projection_messages
      WHERE thread_id = ? AND role = 'assistant' AND payload_json LIKE '%needs you%'
      LIMIT 1
    `);
    const stmtCompletedDesc = db.prepare(`
      SELECT run_id, ordinal, completed_at FROM orchestration_v2_projection_runs
      WHERE thread_id = ? AND status = 'completed' ORDER BY ordinal DESC
    `);
    const stmtRunAsstMeta = db.prepare(`
      SELECT message_id, node_id, created_at
      FROM orchestration_v2_projection_messages
      WHERE run_id = ? AND role = 'assistant'
      ORDER BY created_at ASC, message_id ASC
    `);
    const stmtMsgText = db.prepare(`
      SELECT json_extract(payload_json, '$.text') AS text
      FROM orchestration_v2_projection_messages
      WHERE message_id = ?
    `);
    const stmtRunTiOrd = db.prepare(`
      SELECT node_id, ordinal, json_extract(payload_json, '$.messageId') AS message_id
      FROM orchestration_v2_projection_turn_items
      WHERE run_id = ? AND type = 'assistant_message'
      ORDER BY ordinal DESC
    `);
    const lastAsstOfRun = (runId) => {
      const rows = stmtRunAsstMeta.all(runId);
      if (!rows.length) return null;
      let best = rows[rows.length - 1];
      if (rows.length > 1) {
        const tis = stmtRunTiOrd.all(runId);
        const ordByMsg = new Map();
        const ordByNode = new Map();
        for (const ti of tis) {
          if (ti.message_id && !ordByMsg.has(ti.message_id)) ordByMsg.set(ti.message_id, ti.ordinal);
          if (ti.node_id && !ordByNode.has(ti.node_id)) ordByNode.set(ti.node_id, ti.ordinal);
        }
        let bestOrd = ordByMsg.get(best.message_id) ?? ordByNode.get(best.node_id) ?? -1;
        for (const r of rows) {
          const o = ordByMsg.get(r.message_id) ?? ordByNode.get(r.node_id) ?? -1;
          if (o > bestOrd || (o === bestOrd && (r.created_at > best.created_at || (r.created_at === best.created_at && r.message_id > best.message_id)))) {
            best = r;
            bestOrd = o;
          }
        }
      }
      const txt = stmtMsgText.get(best.message_id);
      return { ...best, text: txt?.text ?? null };
    };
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
    const stmtAsstMsgs = db.prepare(`
      SELECT message_id, thread_id, run_id, node_id, role, created_at, updated_at,
             json_extract(payload_json, '$.text') AS text
      FROM orchestration_v2_projection_messages
      WHERE thread_id = ? AND role = 'assistant'
        AND run_id IN (SELECT value FROM json_each(?))
      ORDER BY created_at ASC, message_id ASC
    `);
    const stmtTurnItems = db.prepare(`
      SELECT thread_id, run_id, node_id, ordinal, type,
             json_extract(payload_json, '$.messageId') AS message_id
      FROM orchestration_v2_projection_turn_items
      WHERE thread_id = ? AND type = 'assistant_message'
        AND run_id IN (SELECT value FROM json_each(?))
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
    const stmtEventsWindow = db.prepare(`
      SELECT sequence, stream_id, stream_version, event_type, occurred_at, command_id, payload_json
      FROM orchestration_events
      WHERE aggregate_kind = 'thread' AND stream_id = ? AND sequence >= ?
        AND event_type IN ('run.updated', 'message.updated', 'turn-item.updated', 'runtime-request.updated')
      ORDER BY sequence ASC
    `);
    const stmtEventsByCmd = db.prepare(`
      SELECT sequence, stream_id, stream_version, event_type, occurred_at, command_id, payload_json
      FROM orchestration_events
      WHERE command_id IN (SELECT value FROM json_each(?))
        AND +aggregate_kind = 'thread' AND +stream_id = ?
        AND event_type = 'runtime-request.updated'
      ORDER BY sequence ASC
    `);

    const updates = {};
    const nextFingerprints = {};
    let evaluated = 0;
    let skippedCached = 0;
    let skippedClear = 0;
    let partial = false;
    let brokenCount = 0;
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
      if (Date.now() - started > deadlineMs) {
        partial = true;
        continue;
      }
      nextFingerprints[tid] = fp;

      const compRuns = stmtCompletedDesc.all(tid);
      if (!compRuns.length) {
        skippedClear++;
        updates[tid] = null;
        continue;
      }

      // Check newest completed runs first (95%+ of settled threads have a footer on compRuns[0]);
      // only run full-thread stmtHasNeeds scan if the newest 3 runs lack a plan table.
      let newestPlan = null;
      let newestPlanIdx = -1;
      for (let i = 0; i < compRuns.length; i++) {
        if (i === 3 && !stmtHasNeeds.get(tid)) break;
        const lastAsst = lastAsstOfRun(compRuns[i].run_id);
        if (!lastAsst || !lastAsst.text) continue;
        const parsed = parseNeedsFooter(lastAsst.text);
        if (parsed.kind !== "none") {
          newestPlan = parsed;
          newestPlanIdx = i;
          break;
        }
      }
      if (!newestPlan) {
        skippedClear++;
        updates[tid] = null;
        continue;
      }
      const receipts = stmtReceipts.all(tid);
      const ckByRun = new Map();
      for (const rc of receipts) {
        if (typeof rc.command_id === "string" && rc.command_id.startsWith(CK_PREFIX) && Number.isInteger(rc.result_sequence)) {
          const rid = rc.command_id.slice(CK_PREFIX.length);
          if (!ckByRun.has(rid) || rc.result_sequence < ckByRun.get(rid)) ckByRun.set(rid, rc.result_sequence);
        }
      }

      // If the newest plan-table reply is `clear` AND its checkpoint receipt & completion time strictly
      // follow every earlier completed run (so no earlier `items` reply can tie/pass it), the mark is provably OFF.
      if (newestPlan.kind === "clear") {
        const newestRun = compRuns[newestPlanIdx];
        const myCk = ckByRun.get(newestRun.run_id);
        const myDone = newestRun.completed_at || "";
        const allEarlierBoundedBelow = myCk !== undefined && myDone !== "" && compRuns.slice(newestPlanIdx + 1).every((r) => {
          const ck = ckByRun.get(r.run_id);
          return ck !== undefined && ck < myCk && (r.completed_at || "") !== "" && r.completed_at <= myDone;
        });
        if (allEarlierBoundedBelow || newestPlanIdx === compRuns.length - 1) {
          skippedClear++;
          updates[tid] = null;
          continue;
        }
      }

      // Full exact Rule 8 evaluation on the candidate thread!
      evaluated++;
      // Load assistant messages/turn_items for the newest window of completed runs (by both ordinal DESC and completed_at DESC)
      const byDoneDesc = [...compRuns].sort((a, b) => (b.completed_at || "").localeCompare(a.completed_at || "") || b.ordinal - a.ordinal);
      const tailSet = new Set([
        ...compRuns.slice(0, Math.min(compRuns.length, newestPlanIdx + 6)).map((r) => r.run_id),
        ...byDoneDesc.slice(0, Math.min(byDoneDesc.length, 6)).map((r) => r.run_id),
      ]);
      const tailJson = JSON.stringify([...tailSet]);
      const ckSeqs = [...ckByRun.values()].sort((a, b) => a - b);
      const minSeq = ckSeqs.length > 6 ? ckSeqs[ckSeqs.length - 6] : 0;
      const winEvents = stmtEventsWindow.all(tid, minSeq);
      const reqCmdIds = receipts.filter((rc) => rc.command_type === "runtime-request.respond" && rc.command_id).map((rc) => rc.command_id);
      const cmdEvents = reqCmdIds.length ? stmtEventsByCmd.all(JSON.stringify(reqCmdIds), tid) : [];
      const evBySeq = new Map();
      for (const e of winEvents) evBySeq.set(e.sequence, e);
      for (const e of cmdEvents) if (!evBySeq.has(e.sequence)) evBySeq.set(e.sequence, e);
      const keptEvents = [...evBySeq.values()].sort((a, b) => a.sequence - b.sequence);
      const userMsgs = stmtUserMsgs.all(tid);
      const asstMsgs = stmtAsstMsgs.all(tid, tailJson);
      const turnItems = stmtTurnItems.all(tid, tailJson);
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
      const res = evaluateThread({
        thread: threadRec,
        runs: stmtRuns.all(tid),
        attempts: stmtAttempts.all(tid),
        messages: [...userMsgs, ...asstMsgs],
        turnItems,
        requests: stmtReqs.all(tid),
        receipts,
        keptEvents,
        persisted,
      });
      if (res.broken) brokenCount++;
      cardConflicts += res.cardConflicts || 0;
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
      nextSeq: inc.nextSeq,
      liveCardLinks: inc.liveCardLinks,
      msgObs: inc.msgObs,
      stats: {
        ms: Date.now() - started,
        eligible: eligible.length,
        evaluated,
        skippedCached,
        skippedClear,
        brokenCount,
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
