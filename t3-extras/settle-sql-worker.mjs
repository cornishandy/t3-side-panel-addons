/**
 * Read-only SQLite worker for sidebar thread settle status.
 * Opens T3's statev2.sqlite strictly read-only (`file:...?mode=ro` + `PRAGMA query_only = ON`),
 * inspects only unsettled, non-archived, non-deleted top-level threads (~30-80 rows, ~150-250 ms),
 * and closes immediately before replying. Never writes to T3's database and never returns raw
 * message bodies or prompts outside the worker.
 */
import { parentPort } from "node:worker_threads";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { isAnswer, parseNeedsFooter } from "./needs-core.mjs";
import { KEEP_OPEN_RE, parseReplyFooter } from "./settle-core.mjs";

const ACTIVE_RUNS = new Set(["queued", "preparing", "starting", "running", "waiting"]);
const CHILD_WINDOW_MS = 6 * 60 * 60 * 1000;

function safeJson(raw) {
  if (typeof raw !== "string" || !raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

function isoMs(s) {
  if (typeof s !== "string" || !s) return null;
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? ms : null;
}

function isHousekeeping(p) {
  return Boolean(p && (p.idleCompaction || p.notification || p.delegatedCompletion));
}

export function scanSettleFacts({ statev2, nowMs = Date.now() }) {
  const url = pathToFileURL(statev2);
  url.search = "?mode=ro";
  const db = new DatabaseSync(url, { readOnly: true, timeout: 1500 });
  try {
    db.exec("PRAGMA query_only = ON; BEGIN");
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name));
    for (const req of [
      "orchestration_v2_projection_threads",
      "orchestration_v2_projection_messages",
      "orchestration_v2_projection_runs",
      "orchestration_v2_projection_runtime_requests",
      "orchestration_events",
    ]) {
      if (!tables.has(req)) return { ok: false, error: "schema", facts: {} };
    }

    const projectById = new Map();
    if (tables.has("projection_projects")) {
      for (const pr of db.prepare("SELECT project_id, title, workspace_root FROM projection_projects").all()) {
        projectById.set(pr.project_id, {
          title: typeof pr.title === "string" ? pr.title : "",
          workspaceRoot: typeof pr.workspace_root === "string" ? pr.workspace_root : "",
        });
      }
    }

    const threadCols = new Set(db.prepare("PRAGMA table_info(orchestration_v2_projection_threads)").all().map((c) => c.name));
    const projSel = threadCols.has("project_id") ? "project_id" : "NULL AS project_id";

    // Match T3's active-shell expression index. Invalid JSON still reaches
    // the fail-closed check below, including on builds without the index.
    const threadRows = db.prepare(`
      SELECT thread_id, ${projSel}, updated_at, created_at, payload_json
      FROM orchestration_v2_projection_threads
      WHERE deleted_at IS NULL
        AND archived_at IS NULL
        AND (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.settledAt') END) IS NULL
        AND (
          NOT json_valid(payload_json)
          OR json_extract(payload_json, '$.group.id') IS NOT NULL
          OR (
            json_extract(payload_json, '$.lineage.parentThreadId') IS NULL
            AND IFNULL(json_extract(payload_json, '$.lineage.relationshipToParent'), '') != 'subagent'
          )
        )
      ORDER BY updated_at DESC
      LIMIT 401
    `).all();

    if (threadRows.length > 400) return { ok: false, error: "incomplete", facts: {} };
    const stmtMsgs = db.prepare(`
      SELECT message_id, role, run_id, created_at, payload_json
      FROM orchestration_v2_projection_messages
      WHERE thread_id = ? AND streaming = 0
      ORDER BY created_at DESC, message_id DESC
      LIMIT 500
    `);
    const stmtUserKeep = db.prepare(`
      SELECT json_extract(payload_json, '$.text') AS text
      FROM orchestration_v2_projection_messages
      WHERE thread_id = ? AND role = 'user' AND streaming = 0
        AND json_valid(payload_json)
        AND COALESCE(json_extract(payload_json, '$.createdBy'), 'user') = 'user'
    `);
    const stmtRuns = db.prepare(`
      SELECT status, ordinal
      FROM orchestration_v2_projection_runs
      WHERE thread_id = ?
      ORDER BY ordinal DESC
      LIMIT 12
    `);
    const stmtPending = db.prepare(`
      SELECT COUNT(*) AS n
      FROM orchestration_v2_projection_runtime_requests
      WHERE thread_id = ? AND status = 'pending'
    `);
    const stmtChildActive = db.prepare(`
      SELECT COUNT(DISTINCT t.thread_id) AS n
      FROM orchestration_v2_projection_runs r
      JOIN orchestration_v2_projection_threads t ON t.thread_id = r.thread_id
      WHERE t.deleted_at IS NULL
        AND t.archived_at IS NULL
        AND json_valid(t.payload_json)
        AND (
          json_extract(t.payload_json, '$.lineage.rootThreadId') = ?
          OR json_extract(t.payload_json, '$.lineage.parentThreadId') = ?
        )
        AND t.thread_id != ?
        AND r.status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
        AND r.requested_at > ?
    `);
    // Looking for a visit across the entire history of each unopened thread
    // can exhaust the worker budget. Older evidence is optional. Unknown
    // stays unread and requires the full dwell time on a confirmed departure.
    const eventCols = new Set(db.prepare("PRAGMA table_info(orchestration_events)").all().map((c) => c.name));
    const visitOrderCol = eventCols.has("stream_version") ? "stream_version" : "sequence";
    const stmtLastVisit = db.prepare(`
      SELECT occurred_at, json_extract(payload_json, '$.opens.openedAt') AS opened_at
      FROM orchestration_events
      WHERE aggregate_kind = 'thread'
        AND stream_id = ?
        AND ${visitOrderCol} >= (
          SELECT MIN(${visitOrderCol}) FROM (
            SELECT ${visitOrderCol} FROM orchestration_events
            WHERE aggregate_kind = 'thread' AND stream_id = ?
            ORDER BY ${visitOrderCol} DESC LIMIT 32
          )
        )
        AND event_type = 'thread.visit-recorded'
      ORDER BY ${visitOrderCol} DESC
      LIMIT 1
    `);

    const childCutoffIso = new Date(nowMs - CHILD_WINDOW_MS).toISOString();
    const facts = {};

    for (const row of threadRows) {
      const tid = row.thread_id;
      const p = safeJson(row.payload_json);
      if (!p) return { ok: false, error: "invalid", facts: {} };
      const snoozedUntilMs = isoMs(p.snoozedUntil);
      const snoozed = snoozedUntilMs !== null && snoozedUntilMs > nowMs;
      const settled = Boolean(p.settledAt) || p.settledOverride === "settled";
      const pinned = isoMs(p.pinnedAt) !== null;
      const autoSettleDisabled = isoMs(p.autoSettleDisabledAt) !== null;
      const settledOverride = typeof p.settledOverride === "string" ? p.settledOverride : null;
      const groupId = typeof p.group?.id === "string" && p.group.id.trim() ? p.group.id.trim() : null;
      const isSubagent = Boolean(p.lineage?.parentThreadId) || p.lineage?.relationshipToParent === "subagent";

      // The latest non-housekeeping message, and the ask still open: reading back, the first footer or answer
      // decides. A reply without a footer leaves an earlier ask open. A helper's asks are for the agent that
      // started it, so there any message is an answer. Rows are read one at a time, a few in all.
      let lastMsgRole = null;
      let lastReplyId = null;
      let lastReplyAtMs = null;
      let lastReplyText = "";
      let footer = { format: "none", verdict: null, reason: null, needsItems: [], needsCount: 0 };
      let asking = null;
      for (const m of stmtMsgs.iterate(tid)) {
        const mp = safeJson(m.payload_json);
        if (m.role === "user" && isHousekeeping(mp)) continue;
        const text = typeof mp?.text === "string" ? mp.text : "";
        if (!lastMsgRole) {
          lastMsgRole = m.role;
          lastReplyId = m.message_id || null;
          lastReplyAtMs = isoMs(m.created_at);
          if (m.role === "assistant") {
            lastReplyText = text;
            footer = parseReplyFooter(text);
          }
        }
        if (m.role === "assistant") {
          const { kind, n, topics } = parseNeedsFooter(text);
          if (n > 0) asking = { replyId: m.message_id, replyAt: isoMs(m.created_at), n, topics };
          if (kind !== "none") break;
        } else if (isSubagent || isAnswer({ id: m.message_id, createdBy: mp?.createdBy ?? "user", text, run: m.run_id })) break;
      }

      const proj = projectById.get(row.project_id) || null;
      const projMeta = `${proj?.title || ""} ${proj?.workspaceRoot || ""}`;
      const isMovieCompanionProject = /(?:^|[\/_-])movie[- ]?companions?(?:$|[\/_-])/i.test(projMeta);
      const threadTitle = typeof p.title === "string" ? p.title : "";
      const hasCompanionSignal = (isMovieCompanionProject && /\b(?:companion|podcast)\b/i.test(threadTitle))
        || /(?:movie-companion-library|movie-companions-podcast|-(?:companion|movie)\.[a-z0-9-]+\.chatgpt\.site)/i.test(lastReplyText);
      const movieCompanionFinish = Boolean(
        hasCompanionSignal || (isMovieCompanionProject && footer.verdict === "green"),
      );

      // Runs & pending cards
      const runs = stmtRuns.all(tid);
      const activeRun = runs.some((r) => ACTIVE_RUNS.has(r.status));
      const latestRunStatus = runs[0]?.status ?? null;
      const pendingRequestCount = Number(stmtPending.get(tid)?.n) || 0;
      const activeChildCount = Number(stmtChildActive.get(tid, tid, tid, childCutoffIso)?.n) || 0;
      const activeChildRun = activeChildCount > 0;

      // Real human visit timestamp (from thread.visit-recorded, NEVER polluted by thread.settled!)
      const vis = stmtLastVisit.get(tid, tid);
      const openedAtMs = typeof vis?.opened_at === "number" && Number.isFinite(vis.opened_at) ? vis.opened_at : null;
      const occurredAtMs = isoMs(vis?.occurred_at);
      const lastHumanVisitAtMs = openedAtMs ?? occurredAtMs ?? null;

      // Did Andy explicitly ask to keep this thread open?
      let keepOpenAsked = false;
      for (const u of stmtUserKeep.all(tid)) {
        if (typeof u.text === "string" && KEEP_OPEN_RE.test(u.text)) {
          keepOpenAsked = true;
          break;
        }
      }

      facts[tid] = {
        threadId: tid,
        projectId: row.project_id || null,
        groupId,
        isSubagent,
        pinned,
        snoozed,
        settled,
        settledOverride,
        autoSettleDisabled,
        activeRun,
        activeChildRun,
        activeChildCount,
        pendingRequestCount,
        latestRunStatus,
        lastMsgRole,
        lastReplyId,
        lastReplyAtMs,
        asking,
        lastHumanVisitAtMs,
        keepOpenAsked,
        movieCompanionFinish,
        protectedWork: Boolean(p.guestShare?.messages?.some(m => m?.status === "pending")
          || p.pullRequests?.some(pr => pr?.watch != null)
          || (latestRunStatus && latestRunStatus !== "completed" && !activeRun)),
        footer,
        updatedAtMs: isoMs(p.updatedAt || row.updated_at),
      };
    }

    return { ok: true, asOf: nowMs, facts };
  } catch {
    return { ok: false, error: "read", facts: {} };
  } finally {
    try { db.close(); } catch {}
  }
}

if (parentPort) {
  parentPort.on("message", (msg) => {
    const { id, statev2, nowMs } = msg || {};
    try {
      const res = scanSettleFacts({ statev2, nowMs });
      parentPort.postMessage({ id, ...res });
    } catch {
      parentPort.postMessage({ id, ok: false, error: "worker", facts: {} });
    }
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const file = process.argv[2];
  if (file) console.log(JSON.stringify(scanSettleFacts({ statev2: file }), null, 2));
}
