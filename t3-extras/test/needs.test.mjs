/**
 * Unit, Rule 8 core, footer parser, fail-safe card authorship, SQLite worker, persistence,
 * and /needs HTTP endpoint tests for "Needs you" sidebar pills.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import {
  E, R, resolve, relations, step, fold, mark, order, trimExactPrefix, ThreadBudgetError,
  parseNeedsFooter, resolveCardAuthorship, hasRealCardAnswer, evaluateThread,
  foldObservationsInto, sha16, pickLastAssistantMessage,
} from "../needs-core.mjs";
import { scanDatabase } from "../needs-sql-worker.mjs";
import { createNeeds } from "../needs.mjs";
import { build10hBuckets, audit10h, run49MutationControls } from "./needs-10h.mjs";
import { withToken, writeToken } from "./helpers/token.mjs";

const SRC = fileURLToPath(new URL("..", import.meta.url));

const BASE_SCHEMA = `
CREATE TABLE orchestration_v2_projection_threads (
  thread_id TEXT PRIMARY KEY, project_id TEXT, title TEXT, created_at TEXT, updated_at TEXT,
  archived_at TEXT, deleted_at TEXT, payload_json TEXT
);
CREATE TABLE orchestration_v2_projection_runs (
  run_id TEXT PRIMARY KEY, thread_id TEXT, ordinal INTEGER, status TEXT,
  requested_at TEXT, completed_at TEXT, payload_json TEXT
);
CREATE TABLE orchestration_v2_projection_run_attempts (
  attempt_id TEXT PRIMARY KEY, thread_id TEXT, run_id TEXT, attempt_ordinal INTEGER, payload_json TEXT
);
CREATE TABLE orchestration_v2_projection_messages (
  message_id TEXT PRIMARY KEY, thread_id TEXT, run_id TEXT, node_id TEXT, role TEXT,
  created_at TEXT, updated_at TEXT, payload_json TEXT
);
CREATE TABLE orchestration_v2_projection_turn_items (
  turn_item_id TEXT PRIMARY KEY, thread_id TEXT, run_id TEXT, node_id TEXT,
  ordinal INTEGER, type TEXT, status TEXT, payload_json TEXT
);
CREATE TABLE orchestration_v2_projection_runtime_requests (
  runtime_request_id TEXT PRIMARY KEY, thread_id TEXT, kind TEXT, status TEXT,
  created_at TEXT, resolved_at TEXT, payload_json TEXT
);
CREATE TABLE orchestration_events (
  sequence INTEGER PRIMARY KEY, aggregate_kind TEXT, stream_id TEXT, stream_version INTEGER,
  event_type TEXT, occurred_at TEXT, command_id TEXT, payload_json TEXT
);
CREATE TABLE orchestration_command_receipts (
  command_id TEXT PRIMARY KEY, aggregate_kind TEXT, aggregate_id TEXT, accepted_at TEXT,
  result_sequence INTEGER, status TEXT, command_type TEXT
);
`;

const FOOTER_ITEMS = (n = 2) => {
  const rows = [];
  for (let i = 1; i <= n; i++) {
    rows.push(`| ${i === 1 ? "Needs you" : " "} | **${i}. Topic ${i}** · <ins>Choose</ins> option for item ${i}. |   |`);
  }
  return `Done.\n\n---\n\n| <span itemprop="settle-no">🔴 Don't settle yet</span> | paused | 1 of 2 done |\n|---|---|--:|\n| Done | ~~Work~~ | Neon · 1 min |\n${rows.join("\n")}\n\n<sub>Skills --</sub>`;
};

const FOOTER_CLEAR = `All done.\n\n---\n\n| <span itemprop="settle-yes">🟢 Safe to settle</span> |   |   |\n|---|---|--:|\n| Done | ~~Finished~~ | Neon · 1 min |\n\n<sub>Needs you -- · Decided for you --</sub>`;

test("Rule 8 core: joint occupancy, distinct drafts, run clash, pending/unfinished, and exact mark", () => {
  // Joint occupancy (Astra r22 B1): two actions fill 11/12, reply after draft 10 must come after both
  const pOcc = step([
    E("A", "action", null, 5, 0, 10, null, 12),
    E("B", "action", null, 6, 0, 10, null, 12),
    E("W", "items", null, 10, 2, 10, null, 15, null, [], 0, 10),
  ]);
  assert.deepEqual(mark(pOcc), [2, 1, "W"]);
  assert.deepEqual(order(pOcc), ["A", "B", "W"]);

  // Pending & unfinished gates keep pill off
  assert.deepEqual(mark(pOcc, true, false), [0, 0, "W"]);
  assert.deepEqual(mark(pOcc, false, true), [0, 0, "W"]);

  // Distinct draft ownership contradiction (Astra r24 B1) -> broken, off
  const pDupDraft = step([
    E("W1", "clear", null, 10, 0, 5, null, 20, null, [], 0, 5),
    E("W2", "items", null, 20, 3, 5, null, 25, null, [], 0, 5),
  ]);
  assert.equal(pDupDraft.broken, true);
  assert.deepEqual(mark(pDupDraft), [0, 0, "W2"]);

  // Distinct explicit run IDs merged into one physical record (Astra r25 B3) -> broken, off
  const pRunClash = step([
    E("S1", "action", null, 10, 0, 1, null, 10, null, [], 2, null, "r1"),
    E("S2", "action", null, 10, 0, 1, null, 10, null, [], 2, null, "r2"),
    E("W", "items", 20, 20, 2, null, null, null, null, ["S1", "S2"]),
  ]);
  assert.equal(pRunClash.broken, true);
  assert.deepEqual(mark(pRunClash), [0, 0, "W"]);

  // Fixture 110 (strict-before run_completed 31 -> ub=30) stays off against action at seq 30
  const p110 = step([
    E("A", "action", 30, 9),
    E("W", "items", null, 10, 3, 1, null, 30),
  ]);
  assert.deepEqual(mark(p110), [0, 0, "W"]);
});

test("cached misses from the old verdict filter are invalidated once", t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "t3x-verdict-cache-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const persistFile = path.join(tmp, "needs-state.json");
  for (const parserVersion of [3, 4, 5, 6]) {
    fs.writeFileSync(persistFile, JSON.stringify({ parserVersion, lastSeq: 42, cleanFps: { old: "fingerprint" } }));
    const svc = createNeeds({ persistFile });
    try {
      assert.equal(svc._persisted().lastSeq, 42);
      assert.equal(svc._persisted().cleanFps.old, parserVersion < 6 ? undefined : "fingerprint");
    } finally {
      svc.dispose();
    }
  }
});

test("parseNeedsFooter: strict column-1 label, continuations, --: separator, ignores <sub> & non-Needs bold rows", () => {
  // Standard 2-item footer with --: alignment separator
  const r2 = parseNeedsFooter(FOOTER_ITEMS(2));
  assert.equal(r2.kind, "items");
  assert.equal(r2.n, 2);
  assert.deepEqual(r2.topics, ["1. Topic 1", "2. Topic 2"]);
  assert.equal(r2.more, 0);

  // 7 items caps topics at 5 with more=2
  const r7 = parseNeedsFooter(FOOTER_ITEMS(7));
  assert.equal(r7.kind, "items");
  assert.equal(r7.n, 7);
  assert.equal(r7.topics.length, 5);
  assert.equal(r7.more, 2);

  // Clear footer with `<sub>Needs you --</sub>` and bold non-Needs-you rows stays clear
  const trickyClear = `Body\n\n---\n\n| <span itemprop="settle-no">🔴 Don't settle yet</span> | running | 1 of 2 done |\n|---|---|--:|\n| Done | **Confidence** · 95% | Opus · 1 min |\n| **Running** | **4. Build step** | Sol · 5 min |\n\n<sub>Needs you -- · Decided for you --</sub>`;
  assert.equal(parseNeedsFooter(trickyClear).kind, "clear");

  // No footer table -> kind "none" (neither sets nor clears); HR inside code fence ignored
  const codeHr = "Here is YAML:\n```yaml\n---\n| Safe to settle | | |\n|---|---|--:|\n| Needs you | **1. Fake** | |\n```\nPlain prose.";
  assert.equal(parseNeedsFooter(codeHr).kind, "none");
  assert.equal(parseNeedsFooter("Just a normal reply without a footer.").kind, "none");

  // <details> list inside Needs you cell
  const detailsFooter = `Hi\n\n---\n\n| <span itemprop="settle-no">🔴 Don't settle yet</span> | 3 open |   |\n|---|---|---|\n| Needs you | <details><summary>3 items</summary><br>**1. Alpha** · pick<br>**2. Beta** · check<br>**3. Gamma** · confirm</details> |   |`;
  const rd = parseNeedsFooter(detailsFooter);
  assert.equal(rd.kind, "items");
  assert.equal(rd.n, 3);
  assert.deepEqual(rd.topics, ["1. Alpha", "2. Beta", "3. Gamma"]);
});

test("resolveCardAuthorship: fail-safe c32 quarantine, cross-thread, missing ID, conflicts, and opening-seq filter", () => {
  // 1. Live link reserves mcp: receipt so Pass 3 can't reuse it for another card (Astra r30)
  const r1 = resolveCardAuthorship({
    requests: [
      { runtime_request_id: "known-agent", thread_id: "t", status: "resolved", resolved_at: "2026-11-29T12:00:08.900Z" },
      { runtime_request_id: "andys-card", thread_id: "t", status: "resolved", resolved_at: "2026-11-29T12:00:09.000Z" },
    ],
    receipts: [
      { command_id: "mcp:r1", aggregate_kind: "thread", aggregate_id: "t", command_type: "runtime-request.respond", status: "accepted", accepted_at: "2026-11-29T12:00:08.950Z", result_sequence: 25 },
    ],
    keptEvents: [],
    liveMap: { "known-agent": "mcp:r1" },
  });
  assert.equal(r1.authorOf("known-agent"), "agent");
  assert.equal(r1.authorOf("andys-card"), "andy");
  assert.equal(r1.conflicts.length, 0);

  // 2. Opus r31 B1 Case 1 (live_kept_receipt_collision) & Case 2 (live_kept_mismatch) -> BOTH cards default to 'andy'
  const rColl = resolveCardAuthorship({
    requests: [
      { runtime_request_id: "rq1", thread_id: "t2", status: "resolved", resolved_at: "2026-11-29T12:00:20.000Z" },
      { runtime_request_id: "rq2", thread_id: "t2", status: "resolved", resolved_at: "2026-11-29T12:00:20.100Z" },
    ],
    receipts: [
      { command_id: "user:A", aggregate_kind: "thread", aggregate_id: "t2", command_type: "runtime-request.respond", status: "accepted", accepted_at: "2026-11-29T12:00:20.105Z", result_sequence: 41 },
      { command_id: "mcp:Z", aggregate_kind: "thread", aggregate_id: "t2", command_type: "runtime-request.respond", status: "accepted", accepted_at: "2026-11-29T12:00:20.200Z", result_sequence: 42 },
    ],
    keptEvents: [
      { event_type: "runtime-request.updated", sequence: 40, stream_id: "t2", command_id: "user:A", requestId: "rq2", status: "resolved" },
    ],
    liveMap: { rq1: "user:A" },
  });
  assert.ok(rColl.conflicts.length > 0);
  assert.equal(rColl.authorOf("rq1"), "andy");
  assert.equal(rColl.authorOf("rq2"), "andy");

  const rMis = resolveCardAuthorship({
    requests: [
      { runtime_request_id: "rq1", thread_id: "t2", status: "resolved", resolved_at: "2026-11-29T12:00:20.000Z" },
      { runtime_request_id: "rq2", thread_id: "t2", status: "resolved", resolved_at: "2026-11-29T12:00:20.100Z" },
    ],
    receipts: [
      { command_id: "user:A", aggregate_kind: "thread", aggregate_id: "t2", command_type: "runtime-request.respond", status: "accepted", accepted_at: "2026-11-29T12:00:20.020Z", result_sequence: 42 },
      { command_id: "mcp:Z", aggregate_kind: "thread", aggregate_id: "t2", command_type: "runtime-request.respond", status: "accepted", accepted_at: "2026-11-29T12:00:20.005Z", result_sequence: 41 },
    ],
    keptEvents: [
      { event_type: "runtime-request.updated", sequence: 40, stream_id: "t2", command_id: "mcp:Z", requestId: "rq1", status: "resolved" },
    ],
    liveMap: { rq1: "user:A" },
  });
  assert.ok(rMis.conflicts.length > 0);
  assert.equal(rMis.authorOf("rq1"), "andy");
  assert.equal(rMis.authorOf("rq2"), "andy");

  // 3. Sol r31 B1: cross-thread kept resolve + missing requestId quarantined from fallback
  const rCross = resolveCardAuthorship({
    requests: [
      { runtime_request_id: "req-x", thread_id: "other", status: "resolved", resolved_at: "2026-11-29T12:00:10.000Z" },
      { runtime_request_id: "B", thread_id: "t", status: "resolved", resolved_at: "2026-11-29T12:00:10.050Z" },
    ],
    receipts: [
      { command_id: "mcp:x", aggregate_kind: "thread", aggregate_id: "t", command_type: "runtime-request.respond", status: "accepted", accepted_at: "2026-11-29T12:00:10.000Z", result_sequence: 25 },
    ],
    keptEvents: [
      { event_type: "runtime-request.updated", sequence: 24, stream_id: "t", command_id: "mcp:x", requestId: "req-x", status: "resolved" },
    ],
  });
  assert.ok(rCross.conflicts.length > 0);
  assert.equal(rCross.authorOf("req-x"), "andy");
  assert.equal(rCross.authorOf("B"), "andy");

  // 4. Astra r31 pruned match: receipt seq 25 < kept opening seq 26 excluded from Pass 3 -> later-card stays 'andy'
  const rPruned = resolveCardAuthorship({
    requests: [
      { runtime_request_id: "req-mcp", thread_id: "t", status: "resolved", resolved_at: "2026-11-29T12:00:08.900Z" },
      { runtime_request_id: "later-card", thread_id: "t", status: "resolved", resolved_at: "2026-11-29T12:00:10.008Z" },
    ],
    receipts: [
      { command_id: "mcp:req-mcp", aggregate_kind: "thread", aggregate_id: "t", command_type: "runtime-request.respond", status: "accepted", accepted_at: "2026-11-29T12:00:10.000Z", result_sequence: 25 },
      { command_id: "client:actual-andy", aggregate_kind: "thread", aggregate_id: "t", command_type: "runtime-request.respond", status: "accepted", accepted_at: "2026-11-29T12:00:11.020Z", result_sequence: 30 },
    ],
    keptEvents: [
      { event_type: "runtime-request.updated", sequence: 26, stream_id: "t", command_id: "cmd-open", requestId: "later-card", status: "pending" },
    ],
  });
  assert.equal(rPruned.authorOf("later-card"), "andy");
});

test("hasRealCardAnswer: real answer counts, all-Not-now and cancel do not, command approvals count", () => {
  assert.equal(hasRealCardAnswer({ answers: { 0: "Yes, build it" } }, "user_input"), true);
  assert.equal(hasRealCardAnswer({ answers: { 0: "Not now", 1: "Option A" } }, "user_input"), true);
  assert.equal(hasRealCardAnswer({ answers: { 0: "Not now" } }, "user_input"), false);
  assert.equal(hasRealCardAnswer({ decision: "cancel" }, "user_input"), false);
  assert.equal(hasRealCardAnswer({ decision: "accept" }, "command"), true);
  assert.equal(hasRealCardAnswer({ decision: "decline" }, "command"), true);
  assert.equal(hasRealCardAnswer({ decision: "cancel" }, "command"), false);
});

test("End-to-end SQLite worker + createNeeds persistence survives event pruning without storing user text", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "t3x-needs-test-"));
  const dbPath = path.join(tmp, "statev2.sqlite");
  const persistFile = path.join(tmp, "needs-state.json");
  let svc1 = null;
  let svc2 = null;
  try {
    const db = new DatabaseSync(dbPath);
    db.exec(BASE_SCHEMA);

    // T1: open thread with Needs you · 2 + an agent mcp: card answer (should stay ON!)
    db.prepare("INSERT INTO orchestration_v2_projection_threads VALUES (?,?,?,?,?,?,?,?)")
      .run("t1", "proj1", "Open Needs You", "2026-11-30T10:00:00Z", "2026-11-30T10:05:00Z", null, null, JSON.stringify({}));
    db.prepare("INSERT INTO orchestration_v2_projection_runs VALUES (?,?,?,?,?,?,?)")
      .run("t1:r1", "t1", 1, "completed", "2026-11-30T10:00:00Z", "2026-11-30T10:01:00Z", JSON.stringify({ startedAt: "2026-11-30T10:00:01Z" }));
    db.prepare("INSERT INTO orchestration_v2_projection_run_attempts VALUES (?,?,?,?,?)")
      .run("t1:r1:attempt:1", "t1", "t1:r1", 1, JSON.stringify({ startedAt: "2026-11-30T10:00:01Z" }));
    db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?,?,?,?,?,?,?,?)")
      .run("t1:m1", "t1", "t1:r1", "n1", "assistant", "2026-11-30T10:00:10Z", "2026-11-30T10:00:50Z", JSON.stringify({ text: FOOTER_ITEMS(2) }));
    db.prepare("INSERT INTO orchestration_command_receipts VALUES (?,?,?,?,?,?,?)")
      .run("command:effect:checkpoint.capture:t1:r1", "thread", "t1", "2026-11-30T10:01:00Z", 20, "accepted", "checkpoint.capture");
    // Agent card answer after t1:r1 -> MUST NOT clear pill, even after event pruning!
    db.prepare("INSERT INTO orchestration_v2_projection_runtime_requests VALUES (?,?,?,?,?,?,?)")
      .run("req-agent-1", "t1", "user_input", "resolved", "2026-11-30T10:01:10Z", "2026-11-30T10:02:00Z", JSON.stringify({ answers: { 0: "Deferred" } }));
    db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)")
      .run(25, "thread", "t1", 1, "runtime-request.updated", "2026-11-30T10:02:00Z", "mcp:guardian-1", JSON.stringify({ id: "req-agent-1", status: "resolved" }));
    db.prepare("INSERT INTO orchestration_command_receipts VALUES (?,?,?,?,?,?,?)")
      .run("mcp:guardian-1", "thread", "t1", "2026-11-30T10:02:00.005Z", 26, "accepted", "runtime-request.respond");

    // T2: open thread with Needs you · 2, then Andy writes a message whose run is currently running -> Rule 8(c) OFF!
    db.prepare("INSERT INTO orchestration_v2_projection_threads VALUES (?,?,?,?,?,?,?,?)")
      .run("t2", "proj1", "Running After Reply", "2026-11-30T10:00:00Z", "2026-11-30T10:05:00Z", null, null, JSON.stringify({}));
    db.prepare("INSERT INTO orchestration_v2_projection_runs VALUES (?,?,?,?,?,?,?)")
      .run("t2:r1", "t2", 1, "completed", "2026-11-30T10:00:00Z", "2026-11-30T10:01:00Z", JSON.stringify({ startedAt: "2026-11-30T10:00:01Z" }));
    db.prepare("INSERT INTO orchestration_v2_projection_run_attempts VALUES (?,?,?,?,?)")
      .run("t2:r1:attempt:1", "t2", "t2:r1", 1, JSON.stringify({ startedAt: "2026-11-30T10:00:01Z" }));
    db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?,?,?,?,?,?,?,?)")
      .run("t2:m1", "t2", "t2:r1", "n1", "assistant", "2026-11-30T10:00:10Z", "2026-11-30T10:00:50Z", JSON.stringify({ text: FOOTER_ITEMS(2) }));
    db.prepare("INSERT INTO orchestration_v2_projection_runs VALUES (?,?,?,?,?,?,?)")
      .run("t2:r2", "t2", 2, "running", "2026-11-30T10:02:00Z", null, JSON.stringify({ startedAt: "2026-11-30T10:02:01Z", userMessageId: "t2:u2" }));
    db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?,?,?,?,?,?,?,?)")
      .run("t2:u2", "t2", "t2:r2", "n2", "user", "2026-11-30T10:02:00Z", "2026-11-30T10:02:00Z", JSON.stringify({ createdBy: "user", creationSource: "web", text: "1A" }));

    // T3: settled before Needs you finished; T4: settled after the reply finished.
    db.prepare("INSERT INTO orchestration_v2_projection_threads VALUES (?,?,?,?,?,?,?,?)")
      .run("t3", "proj1", "Settled Before", "2026-11-30T10:00:00Z", "2026-11-30T10:05:00Z", null, null, JSON.stringify({ settledOverride: "settled", settledAt: "2026-11-30T10:00:30Z" }));
    db.prepare("INSERT INTO orchestration_v2_projection_runs VALUES (?,?,?,?,?,?,?)")
      .run("t3:r1", "t3", 1, "completed", "2026-11-30T10:00:00Z", "2026-11-30T10:01:00Z", JSON.stringify({ startedAt: "2026-11-30T10:00:01Z" }));
    db.prepare("INSERT INTO orchestration_v2_projection_run_attempts VALUES (?,?,?,?,?)")
      .run("t3:r1:attempt:1", "t3", "t3:r1", 1, JSON.stringify({ startedAt: "2026-11-30T10:00:01Z" }));
    db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?,?,?,?,?,?,?,?)")
      .run("t3:m1", "t3", "t3:r1", "n1", "assistant", "2026-11-30T10:00:10Z", "2026-11-30T10:00:50Z", JSON.stringify({ text: FOOTER_ITEMS(1) }));

    db.prepare("INSERT INTO orchestration_v2_projection_threads VALUES (?,?,?,?,?,?,?,?)")
      .run("t4", "proj1", "Settled After", "2026-11-30T10:00:00Z", "2026-11-30T10:05:00Z", null, null, JSON.stringify({ settledOverride: "settled", settledAt: "2026-11-30T10:02:00Z" }));
    db.prepare("INSERT INTO orchestration_v2_projection_runs VALUES (?,?,?,?,?,?,?)")
      .run("t4:r1", "t4", 1, "completed", "2026-11-30T10:00:00Z", "2026-11-30T10:01:00Z", JSON.stringify({ startedAt: "2026-11-30T10:00:01Z" }));
    db.prepare("INSERT INTO orchestration_v2_projection_run_attempts VALUES (?,?,?,?,?)")
      .run("t4:r1:attempt:1", "t4", "t4:r1", 1, JSON.stringify({ startedAt: "2026-11-30T10:00:01Z" }));
    db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?,?,?,?,?,?,?,?)")
      .run("t4:m1", "t4", "t4:r1", "n1", "assistant", "2026-11-30T10:00:10Z", "2026-11-30T10:00:50Z", JSON.stringify({ text: FOOTER_ITEMS(1) }));

    // T5: Needs you followed by /compact and limit-resume:* (NOT Andy -> stays ON!)
    db.prepare("INSERT INTO orchestration_v2_projection_threads VALUES (?,?,?,?,?,?,?,?)")
      .run("t5", "proj1", "Compact & Limit Resume", "2026-11-30T10:00:00Z", "2026-11-30T10:05:00Z", null, null, JSON.stringify({}));
    db.prepare("INSERT INTO orchestration_v2_projection_runs VALUES (?,?,?,?,?,?,?)")
      .run("t5:r1", "t5", 1, "completed", "2026-11-30T10:00:00Z", "2026-11-30T10:01:00Z", JSON.stringify({ startedAt: "2026-11-30T10:00:01Z" }));
    db.prepare("INSERT INTO orchestration_v2_projection_run_attempts VALUES (?,?,?,?,?)")
      .run("t5:r1:attempt:1", "t5", "t5:r1", 1, JSON.stringify({ startedAt: "2026-11-30T10:00:01Z" }));
    db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?,?,?,?,?,?,?,?)")
      .run("t5:m1", "t5", "t5:r1", "n1", "assistant", "2026-11-30T10:00:10Z", "2026-11-30T10:00:50Z", JSON.stringify({ text: FOOTER_ITEMS(3) }));
    db.prepare("INSERT INTO orchestration_v2_projection_runs VALUES (?,?,?,?,?,?,?)")
      .run("t5:r2", "t5", 2, "completed", "2026-11-30T10:02:00Z", "2026-11-30T10:02:10Z", JSON.stringify({ startedAt: "2026-11-30T10:02:01Z", userMessageId: "t5:u2" }));
    db.prepare("INSERT INTO orchestration_v2_projection_run_attempts VALUES (?,?,?,?,?)")
      .run("t5:r2:attempt:1", "t5", "t5:r2", 1, JSON.stringify({ startedAt: "2026-11-30T10:02:01Z" }));
    db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?,?,?,?,?,?,?,?)")
      .run("t5:u2", "t5", "t5:r2", "n2", "user", "2026-11-30T10:02:00Z", "2026-11-30T10:02:00Z", JSON.stringify({ createdBy: "user", creationSource: "web", text: "/compact" }));
    db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?,?,?,?,?,?,?,?)")
      .run("limit-resume:t5:r3", "t5", "t5:r2", "n3", "user", "2026-11-30T10:03:00Z", "2026-11-30T10:03:00Z", JSON.stringify({ createdBy: "user", creationSource: "server", text: "resume" }));

    db.close();

    // First service run: observes live event 25 (req-agent-1 -> mcp:guardian-1) and persists it
    svc1 = createNeeds({ statev2: dbPath, persistFile });
    const s1 = await svc1.tick();
    assert.equal(s1.ok, true);
    assert.equal(s1.threads.t1?.n, 2);
    assert.deepEqual(s1.threads.t1?.topics, ["1. Topic 1", "2. Topic 2"]);
    assert.equal(s1.threads.t2, undefined, "running Andy run turns pill off");
    assert.equal(s1.threads.t3?.n, 1);
    assert.equal(s1.threads.t3?.countsOnHidden, true, "settled BEFORE finish counts on header");
    assert.equal(s1.threads.t4, undefined, "settled after reply is omitted");
    assert.equal(Object.hasOwn(svc1._persisted().cleanFps, "t4"), false, "the hidden mark stays out of the clean cache");
    assert.equal(s1.threads.t5?.n, 3, "/compact and limit-resume leave pill on");
    svc1.dispose();
    svc1 = null;

    // Verify persisted file has 0600 mode, liveCardMap preserved, and NO user text leaked
    const st = fs.statSync(persistFile);
    assert.equal(st.mode & 0o777, 0o600);
    const savedText = fs.readFileSync(persistFile, "utf8");
    assert.ok(savedText.includes("mcp:guardian-1"));
    assert.ok(!savedText.includes("Topic 1"), "persisted state must never store reply text or topics");

    // Prune orchestration_events completely AND add an unrelated nearby timestamp skew; restart service!
    const db2 = new DatabaseSync(dbPath);
    db2.exec("DELETE FROM orchestration_events");
    db2.prepare("UPDATE orchestration_command_receipts SET accepted_at = ? WHERE command_id = ?")
      .run("2026-11-30T10:02:05.000Z", "mcp:guardian-1"); // > 1 s away so ONLY persisted liveCardMap preserves authorship!
    db2.close();

    svc2 = createNeeds({ statev2: dbPath, persistFile });
    const s2 = await svc2.tick();
    assert.equal(s2.threads.t1?.n, 2, "persisted liveCardMap keeps t1 ON even after event pruning");
    assert.equal(s2.threads.t4, undefined, "settled-after-reply stays hidden after restart");
    svc2.dispose();
    svc2 = null;

    // Also test GET /needs via server.mjs (refuses without the token, answers cleanly with it)
    const dir = path.join(tmp, "srv");
    fs.mkdirSync(path.join(dir, "public"), { recursive: true });
    for (const f of ["server.mjs", "lib.mjs", "history.mjs", "sql-worker-host.mjs", "burn.mjs", "burn-core.mjs", "burn-sql-worker.mjs", "needs.mjs", "needs-core.mjs", "needs-sql-worker.mjs", "settle.mjs", "settle-core.mjs", "settle-sql-worker.mjs", "fonts.json", "payload.mjs", "private-file.mjs"]) {
      fs.copyFileSync(path.join(SRC, f), path.join(dir, f));
    }
    fs.writeFileSync(path.join(dir, "public/extras.js"), "void 0;");
    fs.writeFileSync(path.join(dir, "public/extras.css"), "html{}");
    writeToken(dir);
    const port = 19000 + Math.floor(Math.random() * 1500);
    const child = spawn(process.execPath, [path.join(dir, "server.mjs")], {
      env: { ...process.env, T3X_PORT: String(port), T3X_STATEV2: dbPath, T3X_NEEDS_STATE: persistFile, T3X_HOME: tmp },
      stdio: ["ignore", "pipe", "pipe"],
    });
    try {
      await new Promise((resolve, reject) => {
        child.stdout.on("data", (d) => String(d).includes("listening") && resolve());
        child.on("exit", (c) => reject(new Error(`server exited ${c}`)));
      });
      const req = (route) => new Promise((resolve, reject) => {
        const r = http.request({ host: "127.0.0.1", port, path: route, headers: { Host: `127.0.0.1:${port}`, Origin: "t3code://app" } }, (res) => {
          let body = "";
          res.on("data", (d) => (body += d));
          res.on("end", () => resolve({ status: res.statusCode, body }));
        });
        r.on("error", reject);
        r.end();
      });
      assert.equal((await req("/needs")).status, 403);
      const okRes = await req(withToken("/needs"));
      assert.equal(okRes.status, 200);
      const j = JSON.parse(okRes.body);
      assert.equal(j.ok, true);
      assert.equal(j.threads.t1?.n, 2);
      assert.equal(j.threads.t2, undefined);
      assert.equal(j.threads.t3?.n, 1, "a reply after settlement surfaces over HTTP");
      assert.equal(j.threads.t4, undefined, "a reply settled after finishing is omitted over HTTP");
    } finally {
      child.kill();
    }
  } finally {
    try { svc1?.dispose(); } catch {}
    try { svc2?.dispose(); } catch {}
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});


// ==================== Full 128-fixture + 17-step Rule 8 parity suite (Should 1) ====================

function decodeFixtureEv(d) {
  if (d.R) return R(d.id, d.cands, d.run ?? null);
  return E(
    d.id, d.kind, d.seq ?? null, d.t, d.n ?? 0,
    d.lb ?? null, d.rec ?? null, d.ub ?? null, d.own ?? null,
    d.after ?? [], d.comp ?? 0, d.ds ?? null, d.run ?? null,
  );
}

function detShuffle(arr, seed) {
  const out = [...arr];
  let s = seed >>> 0;
  for (let i = out.length - 1; i > 0; i--) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    const j = s % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

test("Rule 8 full parity: all 128 SCENARIOS-c31 fixtures and 17 lifecycle steps match across multiple scan orders", () => {
  const fixPath = path.join(SRC, "test/fixtures/needs-rule8-128.json");
  const data = JSON.parse(fs.readFileSync(fixPath, "utf8"));
  assert.equal(data.rows.length, 128);
  assert.equal(data.steps.length, 17);

  const checkCase = (label, evsIn, kw, want, scanSeed) => {
    const evs = scanSeed === 0 ? evsIn : scanSeed === 1 ? [...evsIn].reverse() : detShuffle(evsIn, scanSeed);
    const p = step(resolve(evs));
    const m = mark(p, Boolean(kw?.pending), Boolean(kw?.unfinished));
    const got = {
      order: fold(p).map((e) => e.own ?? e.id),
      mark: m,
      dropped: p.dropped.map(([u, v]) => [u.id, v.id]),
      contra: p.contra.map(([u, v]) => [u.id, v.id]),
      unkept: p.unkept.map(([u, v]) => [u.id, v.id]),
      ties: p.ties.map(([u, v]) => [u.id, v.id]),
      last: p.last.map((e) => e.id),
      broken: Boolean(p.broken),
    };
    assert.deepEqual(got, want, `mismatch on ${label} (scan=${scanSeed})`);
  };

  for (const row of data.rows) {
    const evs = row.evs.map(decodeFixtureEv);
    for (const seed of [0, 1, row.idx * 97 + 13, row.idx * 193 + 7]) {
      checkCase(`row #${row.idx} ${row.name}`, evs, row.kw, row.want, seed);
    }
  }
  for (const st of data.steps) {
    const evs = st.evs.map(decodeFixtureEv);
    checkCase(`step ${st.name}`, evs, st.kw, st.want, 0);
    checkCase(`step ${st.name}`, evs, st.kw, st.want, 1);
  }
});

test("B1 regression: reply streaming across two polls with mid-reply steer stays ON across polls and restart", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "t3x-needs-b1-"));
  const dbPath = path.join(tmp, "statev2.sqlite");
  const persistFile = path.join(tmp, "needs-state.json");
  let svc1 = null;
  let svc2 = null;
  try {
    const db = new DatabaseSync(dbPath);
    db.exec(BASE_SCHEMA);
    // Poll 1: run is still running and emits two drafts at seq 10 and 11
    db.prepare("INSERT INTO orchestration_v2_projection_threads VALUES (?,?,?,?,?,?,?,?)")
      .run("tb1", "p1", "Streaming reply", "2026-11-30T10:00:00Z", "2026-11-30T10:00:11Z", null, null, JSON.stringify({}));
    db.prepare("INSERT INTO orchestration_v2_projection_runs VALUES (?,?,?,?,?,?,?)")
      .run("tb1:r1", "tb1", 1, "running", "2026-11-30T10:00:00Z", null, JSON.stringify({}));
    db.prepare("INSERT INTO orchestration_v2_projection_run_attempts VALUES (?,?,?,?,?)")
      .run("tb1:r1:attempt:1", "tb1", "tb1:r1", 1, JSON.stringify({ startedAt: "2026-11-30T10:00:01Z" }));
    db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?,?,?,?,?,?,?,?)")
      .run("tb1:m1", "tb1", "tb1:r1", "n1", "assistant", "2026-11-30T10:00:10Z", "2026-11-30T10:00:11Z", JSON.stringify({ text: "Draft 2" }));
    db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)")
      .run(10, "thread", "tb1", 1, "message.updated", "2026-11-30T10:00:10Z", "cmd1", JSON.stringify({ id: "tb1:m1", role: "assistant", text: "Draft 1" }));
    db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)")
      .run(11, "thread", "tb1", 2, "message.updated", "2026-11-30T10:00:11Z", "cmd2", JSON.stringify({ id: "tb1:m1", role: "assistant", text: "Draft 2" }));
    db.close();

    svc1 = createNeeds({ statev2: dbPath, persistFile });
    const p1 = await svc1.tick();
    assert.equal(p1.ok, true);
    assert.equal(p1.threads.tb1, undefined, "poll 1 while running is OFF");

    // Between poll 1 and poll 2: Andy steers at seq 12, final Needs you · 2 written at seq 13, run completes at seq 15
    const finalText = FOOTER_ITEMS(2);
    const db2 = new DatabaseSync(dbPath);
    db2.prepare("UPDATE orchestration_v2_projection_threads SET updated_at = ? WHERE thread_id = ?")
      .run("2026-11-30T10:00:15Z", "tb1");
    db2.prepare("UPDATE orchestration_v2_projection_runs SET status = 'completed', completed_at = ? WHERE run_id = ?")
      .run("2026-11-30T10:00:15Z", "tb1:r1");
    db2.prepare("UPDATE orchestration_v2_projection_messages SET updated_at = ?, payload_json = ? WHERE message_id = ?")
      .run("2026-11-30T10:00:13Z", JSON.stringify({ text: finalText }), "tb1:m1");
    db2.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?,?,?,?,?,?,?,?)")
      .run("tb1:u1", "tb1", "tb1:r1", "n2", "user", "2026-11-30T10:00:12Z", "2026-11-30T10:00:12Z", JSON.stringify({ createdBy: "user", creationSource: "web", text: "steer" }));
    db2.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)")
      .run(12, "thread", "tb1", 3, "message.updated", "2026-11-30T10:00:12Z", "cmd3", JSON.stringify({ id: "tb1:u1", role: "user", text: "steer" }));
    db2.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)")
      .run(13, "thread", "tb1", 4, "message.updated", "2026-11-30T10:00:13Z", "cmd4", JSON.stringify({ id: "tb1:m1", role: "assistant", text: finalText }));
    db2.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)")
      .run(15, "thread", "tb1", 5, "run.updated", "2026-11-30T10:00:15Z", "cmd5", JSON.stringify({ id: "tb1:r1", status: "completed" }));
    db2.close();

    const p2 = await svc1.tick();
    assert.equal(p2.threads.tb1?.n, 2, "poll 2 MUST see final write at seq 13 > steer at seq 12 -> ON");
    const p3 = await svc1.tick();
    assert.equal(p3.threads.tb1?.n, 2, "poll 3 stays ON");
    svc1.dispose();
    svc1 = null;

    // Verify user text was NOT hashed into finalWrites, while scoped actionSeqs kept tb1:u1 seq 12
    const saved = JSON.parse(fs.readFileSync(persistFile, "utf8"));
    assert.equal(saved.finalWrites["tb1:u1"], undefined, "user messages must never be hashed into finalWrites");
    assert.equal(saved.actionSeqs["tb1\0tb1:u1"]?.seq, 12, "user action seq persisted scoped by thread_id without text");

    // Prune all events and restart -> persisted finalWrites (seq 13) + actionSeqs (seq 12) keep tb1 ON!
    const db3 = new DatabaseSync(dbPath);
    db3.exec("DELETE FROM orchestration_events");
    db3.close();
    svc2 = createNeeds({ statev2: dbPath, persistFile });
    const p4 = await svc2.tick();
    assert.equal(p4.threads.tb1?.n, 2, "restart after event pruning stays ON via durable finalWrites + actionSeqs");
    svc2.dispose();
    svc2 = null;
  } finally {
    try { svc1?.dispose(); } catch {}
    try { svc2?.dispose(); } catch {}
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("B2 regression: 300 archived Andy messages evaluate fast without starving other threads, and per-thread budget fails safe", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "t3x-needs-b2-"));
  const dbPath = path.join(tmp, "statev2.sqlite");
  let svc = null;
  try {
    const db = new DatabaseSync(dbPath);
    db.exec(BASE_SCHEMA);
    db.exec("BEGIN");
    // Long archived thread with 300 Andy messages (events pruned) + final Needs you · 2
    db.prepare("INSERT INTO orchestration_v2_projection_threads VALUES (?,?,?,?,?,?,?,?)")
      .run("tlong", "p1", "Long thread", "2026-11-20T00:00:00Z", "2026-11-30T10:10:00Z", null, null, JSON.stringify({}));
    for (let i = 1; i <= 300; i++) {
      const ts = new Date(Date.UTC(2026, 10, 20, 0, 0, i * 10)).toISOString();
      const tsStart = new Date(Date.UTC(2026, 10, 20, 0, 0, i * 10 + 1)).toISOString();
      const tsMsg = new Date(Date.UTC(2026, 10, 20, 0, 0, i * 10 + 2)).toISOString();
      const tsDone = new Date(Date.UTC(2026, 10, 20, 0, 0, i * 10 + 5)).toISOString();
      db.prepare("INSERT INTO orchestration_v2_projection_runs VALUES (?,?,?,?,?,?,?)")
        .run(`tlong:r${i}`, "tlong", i, "completed", ts, tsDone, JSON.stringify({ userMessageId: `tlong:u${i}` }));
      db.prepare("INSERT INTO orchestration_v2_projection_run_attempts VALUES (?,?,?,?,?)")
        .run(`tlong:r${i}:attempt:1`, "tlong", `tlong:r${i}`, 1, JSON.stringify({ startedAt: tsStart }));
      db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?,?,?,?,?,?,?,?)")
        .run(`tlong:u${i}`, "tlong", `tlong:r${i}`, `nu${i}`, "user", ts, ts, JSON.stringify({ createdBy: "user", creationSource: "web", text: `msg ${i}` }));
      db.prepare("INSERT INTO orchestration_command_receipts VALUES (?,?,?,?,?,?,?)")
        .run(`command:effect:checkpoint.capture:tlong:r${i}`, "thread", "tlong", tsDone, i * 10, "accepted", "checkpoint.capture");
      if (i === 300) {
        db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?,?,?,?,?,?,?,?)")
          .run("tlong:m300", "tlong", "tlong:r300", "nm300", "assistant", tsMsg, tsDone, JSON.stringify({ text: FOOTER_ITEMS(2) }));
      }
    }
    // Small thread beside it that must light Needs you · 1
    db.prepare("INSERT INTO orchestration_v2_projection_threads VALUES (?,?,?,?,?,?,?,?)")
      .run("tsmall", "p1", "Small thread", "2026-11-30T10:00:00Z", "2026-11-30T10:05:00Z", null, null, JSON.stringify({}));
    db.prepare("INSERT INTO orchestration_v2_projection_runs VALUES (?,?,?,?,?,?,?)")
      .run("tsmall:r1", "tsmall", 1, "completed", "2026-11-30T10:00:00Z", "2026-11-30T10:01:00Z", JSON.stringify({}));
    db.prepare("INSERT INTO orchestration_v2_projection_run_attempts VALUES (?,?,?,?,?)")
      .run("tsmall:r1:attempt:1", "tsmall", "tsmall:r1", 1, JSON.stringify({ startedAt: "2026-11-30T10:00:01Z" }));
    db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?,?,?,?,?,?,?,?)")
      .run("tsmall:m1", "tsmall", "tsmall:r1", "n1", "assistant", "2026-11-30T10:00:10Z", "2026-11-30T10:00:50Z", JSON.stringify({ text: FOOTER_ITEMS(1) }));
    db.exec("COMMIT");
    db.close();

    const t0 = Date.now();
    svc = createNeeds({ statev2: dbPath, timeoutMs: 4000, deadlineMs: 1800 });
    const snap = await svc.tick();
    const dt = Date.now() - t0;
    assert.equal(snap.ok, true, `must succeed without timeout (took ${dt} ms)`);
    assert.ok(dt < 2400, `300-action thread + neighbor should finish promptly without starving (took ${dt} ms)`);
    assert.equal(snap.threads.tlong?.n, 2);
    assert.equal(snap.threads.tsmall?.n, 1);
    svc.dispose();
    svc = null;

    // Direct ThreadBudgetError test: already-expired deadline throws ThreadBudgetError cleanly
    assert.throws(() => step([E("R", "items", 10, 10, 1)], { deadlineAt: 1 }), ThreadBudgetError);
  } finally {
    try { svc?.dispose(); } catch {}
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Should 2, 3, 5 & Nits 1, 2, 7, 8, 10: trimExactPrefix contradiction, non-monotonic checkpoints, deferredTouched, extraction & nits", async () => {
  // S2: trimExactPrefix must NEVER drop a contradictory prefix (broken=true must survive)
  const poolWithBadPrefix = [
    E("bad1", "action", 5, 5),
    E("bad2", "action", 5, 6), // duplicate exact seq 5 -> broken prefix!
  ];
  for (let i = 1; i <= 26; i++) {
    poolWithBadPrefix.push(E(`V${i}`, i === 26 ? "items" : "clear", 100 + i * 10, 100 + i * 10, i === 26 ? 3 : 0));
  }
  const trimmed = trimExactPrefix(poolWithBadPrefix);
  const pFull = step(poolWithBadPrefix);
  const pTrim = step(trimmed);
  assert.equal(pFull.broken, true);
  assert.equal(pTrim.broken, true, "contradictory prefix must not be trimmed away");
  assert.deepEqual(mark(pTrim), mark(pFull));

  // S3: non-monotonic checkpoints across runs must NOT inject a broken prevCk lower bound
  const nonMono = evaluateThread({
    thread: { thread_id: "tm", project_id: "p", payload_json: "{}" },
    runs: [
      { run_id: "r1", ordinal: 1, status: "completed", completed_at: "2026-11-30T10:01:00Z", payload_json: "{}" },
      { run_id: "r2", ordinal: 2, status: "completed", completed_at: "2026-11-30T10:02:00Z", payload_json: "{}" },
    ],
    attempts: [
      { run_id: "r1", attempt_ordinal: 1, payload_json: JSON.stringify({ startedAt: "2026-11-30T10:00:01Z" }) },
      { run_id: "r2", attempt_ordinal: 1, payload_json: JSON.stringify({ startedAt: "2026-11-30T10:01:01Z" }) },
    ],
    messages: [
      { message_id: "m1", run_id: "r1", role: "assistant", created_at: "2026-11-30T10:00:10Z", text: FOOTER_ITEMS(1) },
      { message_id: "m2", run_id: "r2", role: "assistant", created_at: "2026-11-30T10:01:10Z", text: FOOTER_ITEMS(2) },
    ],
    receipts: [
      { command_id: "command:effect:checkpoint.capture:r1", status: "accepted", result_sequence: 50, command_type: "checkpoint.capture" },
      { command_id: "command:effect:checkpoint.capture:r2", status: "accepted", result_sequence: 40, command_type: "checkpoint.capture" },
    ],
  });
  assert.equal(nonMono.broken, false, "non-monotonic checkpoints must not falsely break pool");

  // Extraction: promoted steer, later running heartbeat ub, turn_items.ordinal, legacy no-run message, N2 run-row startedAt ignored
  const ext = evaluateThread({
    thread: { thread_id: "te", project_id: "p", payload_json: "{}" },
    runs: [
      { run_id: "r1", ordinal: 1, status: "completed", completed_at: "2026-11-30T10:01:00Z", payload_json: JSON.stringify({ userMessageId: "u0" }) },
      { run_id: "r2", ordinal: 2, status: "cancelled", completed_at: "2026-11-30T10:01:30Z", payload_json: JSON.stringify({ startedAt: "2026-11-30T10:01:25Z", userMessageId: "u1" }) },
    ],
    attempts: [
      { run_id: "r1", attempt_ordinal: 1, payload_json: JSON.stringify({ startedAt: "2026-11-30T10:00:01Z" }) },
      // Notice r2 has NO attempt_ordinal=1 row despite startedAt on run row -> N2: MUST count as undelivered!
    ],
    messages: [
      { message_id: "u_legacy", run_id: null, role: "user", created_at: "2026-09-25T10:00:00Z", created_by: "user", text: "old" },
      { message_id: "u1", run_id: "r2", role: "user", created_at: "2026-11-30T10:01:20Z", created_by: "user", text: "cancelled before start" },
      // Two assistant messages in r1: m_late has later created_at, but turn_items ordinal puts m_real LAST!
      { message_id: "m_late", run_id: "r1", node_id: "n_think", role: "assistant", created_at: "2026-11-30T10:00:55Z", text: "thinking without footer" },
      { message_id: "m_real", run_id: "r1", node_id: "n_reply", role: "assistant", created_at: "2026-11-30T10:00:40Z", text: FOOTER_ITEMS(3) },
    ],
    turnItems: [
      { run_id: "r1", node_id: "n_think", ordinal: 1, type: "assistant_message", message_id: "m_late" },
      { run_id: "r1", node_id: "n_reply", ordinal: 2, type: "assistant_message", message_id: "m_real" },
    ],
    // N7: unrelated thread's liveCardMap entry must NOT count as a conflict on thread te
    persisted: { liveCardMap: { "other-req": { cid: "mcp:other", tid: "other-thread" } } },
  });
  assert.equal(ext.on, true, "turn_items.ordinal picks m_real and unstarted r2 does not clear");
  assert.equal(ext.n, 3);
  assert.equal(ext.cardConflicts, 0, "other thread's liveCardMap entry must not pollute cardConflicts");

  // N1: object answers in hasRealCardAnswer are reachable (not shadowed by dangling else)
  assert.equal(hasRealCardAnswer({ answers: { 0: { label: "Ship it" } } }, "user_input"), true);
  assert.equal(hasRealCardAnswer({ answers: { 0: { label: "Not now" } } }, "user_input"), false);

  // N8: empty candidate set and unknown label throw (Python parity)
  assert.throws(() => R("bad", []), /empty candidate set/);
  assert.throws(() => resolve([R("bad", [["unknown-label", 1, 1]])]), /unknown candidate label/);

  // N10: pickLastAssistantMessage prefers turn_items ordinal over created_at
  const picked = pickLastAssistantMessage(
    [
      { message_id: "a1", created_at: "2026-11-30T10:00:50Z" },
      { message_id: "a2", created_at: "2026-11-30T10:00:40Z" },
    ],
    [
      { message_id: "a1", ordinal: 1, type: "assistant_message" },
      { message_id: "a2", ordinal: 2, type: "assistant_message" },
    ],
  );
  assert.equal(picked.message_id, "a2");

  // S5: partial scan deferredTouched drops cached fingerprint so next poll re-evaluates
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "t3x-needs-s5-"));
  const dbPath = path.join(tmp, "statev2.sqlite");
  let svc = null;
  try {
    const db = new DatabaseSync(dbPath);
    db.exec(BASE_SCHEMA);
    db.prepare("INSERT INTO orchestration_v2_projection_threads VALUES (?,?,?,?,?,?,?,?)")
      .run("ts5", "p1", "Touched", "2026-11-30T10:00:00Z", "2026-11-30T10:01:00Z", null, null, JSON.stringify({}));
    db.prepare("INSERT INTO orchestration_v2_projection_runs VALUES (?,?,?,?,?,?,?)")
      .run("ts5:r1", "ts5", 1, "completed", "2026-11-30T10:00:00Z", "2026-11-30T10:01:00Z", JSON.stringify({}));
    db.prepare("INSERT INTO orchestration_v2_projection_run_attempts VALUES (?,?,?,?,?)")
      .run("ts5:r1:attempt:1", "ts5", "ts5:r1", 1, JSON.stringify({ startedAt: "2026-11-30T10:00:01Z" }));
    db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?,?,?,?,?,?,?,?)")
      .run("ts5:m1", "ts5", "ts5:r1", "n1", "assistant", "2026-11-30T10:00:10Z", "2026-11-30T10:00:50Z", JSON.stringify({ text: "no footer yet" }));
    db.close();

    svc = createNeeds({ statev2: dbPath, deadlineMs: 1800 });
    const s0 = await svc.tick();
    assert.equal(s0.threads.ts5, undefined);
    // Now update message & emit event WITHOUT changing updated_at, and force deadlineMs = -1 so poll 2 defers ts5!
    const db2 = new DatabaseSync(dbPath);
    db2.prepare("UPDATE orchestration_v2_projection_messages SET payload_json = ? WHERE message_id = ?")
      .run(JSON.stringify({ text: FOOTER_ITEMS(2) }), "ts5:m1");
    db2.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)")
      .run(50, "thread", "ts5", 2, "message.updated", "2026-11-30T10:02:00Z", "c50", JSON.stringify({ id: "ts5:m1", role: "assistant", text: FOOTER_ITEMS(2) }));
    db2.close();

    // Direct worker call with expired deadline returns ts5 in deferredTouched
    const partialRes = scanDatabase({ file: dbPath, fingerprints: { ts5: "old-fp" }, sinceSeq: 0, deadlineMs: -1 });
    assert.equal(partialRes.partial, true);
    assert.ok(partialRes.deferredTouched.includes("ts5"), "skipped touched thread must be flagged in deferredTouched");
    svc.dispose();
    svc = null;
  } finally {
    try { svc?.dispose(); } catch {}
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});


test("R2 Shoulds S-A, S-B, S-D: budget skips never persist in cleanFps, hard budget caps large pools, and pruning gap invalidates exact finalWrite", async () => {
  // S-B: hard deadline caps a 1,500-node pool promptly (never blowing past worker timeout)
  const huge = [];
  for (let i = 1; i <= 1500; i++) huge.push(E(`a${i}`, "action", i * 2, i * 2));
  huge.push(E("W", "items", null, 3001, 1, 2999, "m", 3005));
  const t0 = Date.now();
  assert.throws(() => step(huge, { deadlineAt: t0 + 120 }), ThreadBudgetError);
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 450, `hard budget must abort promptly (took ${elapsed} ms)`);

  // S-A: scanDatabase with tight deadline never caches a budget-skipped thread into fingerprints
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "t3x-needs-r2s-"));
  const dbPath = path.join(tmp, "statev2.sqlite");
  try {
    const db = new DatabaseSync(dbPath);
    db.exec(BASE_SCHEMA);
    db.exec("BEGIN");
    db.prepare("INSERT INTO orchestration_v2_projection_threads VALUES (?,?,?,?,?,?,?,?)")
      .run("tbig", "p1", "Big", "2026-11-20T00:00:00Z", "2026-11-30T10:10:00Z", null, null, "{}");
    for (let i = 1; i <= 150; i++) {
      const ts = new Date(Date.UTC(2026, 10, 20, 0, 0, i * 10)).toISOString();
      const tsStart = new Date(Date.UTC(2026, 10, 20, 0, 0, i * 10 + 1)).toISOString();
      const tsMsg = new Date(Date.UTC(2026, 10, 20, 0, 0, i * 10 + 2)).toISOString();
      const tsDone = new Date(Date.UTC(2026, 10, 20, 0, 0, i * 10 + 5)).toISOString();
      db.prepare("INSERT INTO orchestration_v2_projection_runs VALUES (?,?,?,?,?,?,?)")
        .run(`tbig:r${i}`, "tbig", i, "completed", ts, tsDone, JSON.stringify({ userMessageId: `tbig:u${i}` }));
      db.prepare("INSERT INTO orchestration_v2_projection_run_attempts VALUES (?,?,?,?,?)")
        .run(`tbig:r${i}:attempt:1`, "tbig", `tbig:r${i}`, 1, JSON.stringify({ startedAt: tsStart }));
      db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?,?,?,?,?,?,?,?)")
        .run(`tbig:u${i}`, "tbig", `tbig:r${i}`, `nu${i}`, "user", ts, ts, JSON.stringify({ createdBy: "user", creationSource: "web", text: "hi" }));
      if (i === 150) {
        db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?,?,?,?,?,?,?,?)")
          .run("tbig:m150", "tbig", "tbig:r150", "nm150", "assistant", tsMsg, tsDone, JSON.stringify({ text: FOOTER_ITEMS(2) }));
      }
    }
    db.exec("COMMIT");
    db.close();

    // Very short scan deadline (<120 ms remaining) defers tbig without caching its fingerprint
    const tight = scanDatabase({ file: dbPath, deadlineMs: 50 });
    assert.equal(tight.ok, true);
    assert.equal(tight.fingerprints.tbig, undefined, "deferred/budget-skipped thread must NOT have its fingerprint cached");
    // Next scan with normal deadline evaluates and lights tbig cleanly
    const full = scanDatabase({ file: dbPath, deadlineMs: 1800 });
    assert.equal(full.ok, true);
    assert.equal(full.updates.tbig?.n, 2);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  // S-D: pruning gap (minDbSeq > sinceSeq + 1) marks pre-gap finalWrites as gap=true so exact seq isn't trusted across outage
  const gapTmp = fs.mkdtempSync(path.join(os.tmpdir(), "t3x-needs-sd-"));
  const gapDb = path.join(gapTmp, "statev2.sqlite");
  try {
    const db = new DatabaseSync(gapDb);
    db.exec(BASE_SCHEMA);
    const ft = FOOTER_ITEMS(1);
    db.prepare("INSERT INTO orchestration_v2_projection_threads VALUES (?,?,?,?,?,?,?,?)")
      .run("tgap", "p1", "Gap", "2026-11-30T10:00:00Z", "2026-11-30T10:05:00Z", null, null, "{}");
    db.prepare("INSERT INTO orchestration_v2_projection_runs VALUES (?,?,?,?,?,?,?)")
      .run("tgap:r1", "tgap", 1, "completed", "2026-11-30T10:00:00Z", "2026-11-30T10:01:00Z", "{}");
    db.prepare("INSERT INTO orchestration_v2_projection_run_attempts VALUES (?,?,?,?,?)")
      .run("tgap:r1:attempt:1", "tgap", "tgap:r1", 1, JSON.stringify({ startedAt: "2026-11-30T10:00:01Z" }));
    db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?,?,?,?,?,?,?,?)")
      .run("tgap:m1", "tgap", "tgap:r1", "n1", "assistant", "2026-11-30T10:00:10Z", "2026-11-30T10:00:50Z", JSON.stringify({ text: ft }));
    // Only event sequence 500 exists (> sinceSeq=10 + 1 -> pruning gap!)
    db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)")
      .run(500, "thread", "tgap", 9, "run.updated", "2026-11-30T10:01:00Z", "c500", JSON.stringify({ id: "tgap:r1", status: "completed" }));
    db.close();

    const r = scanDatabase({
      file: gapDb,
      sinceSeq: 10,
      persisted: {
        lastSeq: 10,
        finalWrites: {
          "tgap:m1": { tid: "tgap", seq: 8, ms: Date.parse("2026-11-30T10:00:10Z"), lastHash: sha16(ft), lastSeq: 8, lastMs: Date.parse("2026-11-30T10:00:10Z"), unchangedThroughSeq: 8 },
        },
      },
    });
    assert.equal(r.ok, true);
    assert.equal(r.hadGap, true, "minDbSeq=500 > sinceSeq+1=11 must report hadGap=true");
  } finally {
    fs.rmSync(gapTmp, { recursive: true, force: true });
  }
});

test("Astra R1 gate regressions (B1-B5 + Should 1)", async () => {
  // ---- B1: Internal stream_version gap (Draft@10 sv1, final@15 sv2 PRUNED, Andy@20 sv3, closing@30 sv4, done@35 sv5) ----
  const b1Tmp = fs.mkdtempSync(path.join(os.tmpdir(), "t3x-needs-b1-"));
  try {
    const mkB1Db = (dbFile, prune15) => {
      const db = new DatabaseSync(dbFile);
      db.exec(BASE_SCHEMA);
      const ft = FOOTER_ITEMS(1);
      db.prepare("INSERT INTO orchestration_v2_projection_threads VALUES (?,?,?,?,?,?,?,?)")
        .run("tb1", "p1", "B1", "2026-11-30T10:00:00Z", "2026-11-30T10:05:00Z", null, null, "{}");
      db.prepare("INSERT INTO orchestration_v2_projection_runs VALUES (?,?,?,?,?,?,?)")
        .run("tb1:r1", "tb1", 1, "completed", "2026-11-30T10:00:00Z", "2026-11-30T10:00:35Z", "{}");
      db.prepare("INSERT INTO orchestration_v2_projection_run_attempts VALUES (?,?,?,?,?)")
        .run("tb1:r1:attempt:1", "tb1", "tb1:r1", 1, JSON.stringify({ startedAt: "2026-11-30T10:00:01Z" }));
      db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?,?,?,?,?,?,?,?)")
        .run("tb1:m1", "tb1", "tb1:r1", "n1", "assistant", "2026-11-30T10:00:10Z", "2026-11-30T10:00:30Z", JSON.stringify({ text: ft }));
      // Andy's steer answered at seq 20 (createdBy=user, delivered into r1 before r1 completed)
      db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?,?,?,?,?,?,?,?)")
        .run("tb1:u1", "tb1", "tb1:r1", "nu1", "user", "2026-11-30T10:00:20Z", "2026-11-30T10:00:20Z", JSON.stringify({ createdBy: "user", creationSource: "web", text: "1A" }));
      db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)")
        .run(1, "thread", "tb1", 0, "run.updated", "2026-11-30T10:00:01Z", "c1", JSON.stringify({ id: "tb1:r1", status: "running" }));
      db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)")
        .run(10, "thread", "tb1", 1, "message.updated", "2026-11-30T10:00:10Z", "c10", JSON.stringify({ id: "tb1:m1", role: "assistant", text: "draft" }));
      if (!prune15) {
        db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)")
          .run(15, "thread", "tb1", 2, "message.updated", "2026-11-30T10:00:15Z", "c15", JSON.stringify({ id: "tb1:m1", role: "assistant", text: ft }));
      }
      db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)")
        .run(20, "thread", "tb1", 3, "message.updated", "2026-11-30T10:00:20Z", "c20", JSON.stringify({ id: "tb1:u1", role: "user", text: "1A" }));
      db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)")
        .run(30, "thread", "tb1", 4, "message.updated", "2026-11-30T10:00:30Z", "c30", JSON.stringify({ id: "tb1:m1", role: "assistant", text: ft }));
      db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)")
        .run(35, "thread", "tb1", 5, "run.updated", "2026-11-30T10:00:35Z", "c35", JSON.stringify({ id: "tb1:r1", status: "completed" }));
      db.close();
    };
    const intactDb = path.join(b1Tmp, "intact.sqlite");
    const prunedDb = path.join(b1Tmp, "pruned.sqlite");
    mkB1Db(intactDb, false);
    mkB1Db(prunedDb, true);
    const resIntact = scanDatabase({ file: intactDb });
    const resPruned = scanDatabase({ file: prunedDb });
    assert.equal(resIntact.ok, true);
    assert.equal(resPruned.ok, true);
    assert.equal(resIntact.updates.tb1, null, "B1 intact replay must be OFF");
    assert.equal(resPruned.updates.tb1, null, "B1 pruned replay (missing only seq 15 / sv 2) must stay OFF (never flip OFF->ON)");
    assert.equal(resPruned.hadGap, false, "global min seq still 1 (internal stream_version gap only)");
    assert.ok(resPruned.svGaps.some((g) => g.tid === "tb1" && g.seq === 20), "internal sv gap detected at seq 20");
    // Also verify incremental scan starting right after seq 10 still stays OFF
    const pState = {
      lastSeq: 10,
      threadSv: { tb1: 1 },
      finalWrites: {
        "tb1:m1": { tid: "tb1", seq: null, ms: null, lastHash: sha16("draft"), lastSeq: 10, lastSv: 1, lastMs: Date.parse("2026-11-30T10:00:10Z"), draftSeq: null, draftMs: null, unchangedThroughSeq: 10, gap: false },
      },
      liveCardMap: {},
      actionSeqs: {},
    };
    const resInc = scanDatabase({ file: prunedDb, sinceSeq: 10, persisted: pState });
    assert.equal(resInc.ok, true);
    assert.equal(resInc.updates.tb1, null, "B1 incremental scan across missing sv=2 must stay OFF");

    // Control: contiguous sv (10 draft sv1, 12 Andy sv2, 15 final sv3, 20 completed sv4) lights ON
    const ctrlDb = path.join(b1Tmp, "ctrl.sqlite");
    const cdb = new DatabaseSync(ctrlDb);
    cdb.exec(BASE_SCHEMA);
    const ft = FOOTER_ITEMS(1);
    cdb.prepare("INSERT INTO orchestration_v2_projection_threads VALUES (?,?,?,?,?,?,?,?)")
      .run("tc1", "p1", "Ctrl", "2026-11-30T10:00:00Z", "2026-11-30T10:05:00Z", null, null, "{}");
    cdb.prepare("INSERT INTO orchestration_v2_projection_runs VALUES (?,?,?,?,?,?,?)")
      .run("tc1:r1", "tc1", 1, "completed", "2026-11-30T10:00:00Z", "2026-11-30T10:00:20Z", "{}");
    cdb.prepare("INSERT INTO orchestration_v2_projection_run_attempts VALUES (?,?,?,?,?)")
      .run("tc1:r1:attempt:1", "tc1", "tc1:r1", 1, JSON.stringify({ startedAt: "2026-11-30T10:00:01Z" }));
    cdb.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?,?,?,?,?,?,?,?)")
      .run("tc1:m1", "tc1", "tc1:r1", "n1", "assistant", "2026-11-30T10:00:10Z", "2026-11-30T10:00:15Z", JSON.stringify({ text: ft }));
    cdb.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?,?,?,?,?,?,?,?)")
      .run("tc1:u1", "tc1", "tc1:r1", "nu1", "user", "2026-11-30T10:00:12Z", "2026-11-30T10:00:12Z", JSON.stringify({ createdBy: "user", creationSource: "web", text: "steer" }));
    cdb.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)")
      .run(1, "thread", "tc1", 0, "run.updated", "2026-11-30T10:00:01Z", "c1", JSON.stringify({ id: "tc1:r1", status: "running" }));
    cdb.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)")
      .run(10, "thread", "tc1", 1, "message.updated", "2026-11-30T10:00:10Z", "c10", JSON.stringify({ id: "tc1:m1", role: "assistant", text: "draft" }));
    cdb.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)")
      .run(12, "thread", "tc1", 2, "message.updated", "2026-11-30T10:00:12Z", "c12", JSON.stringify({ id: "tc1:u1", role: "user", text: "steer" }));
    cdb.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)")
      .run(15, "thread", "tc1", 3, "message.updated", "2026-11-30T10:00:15Z", "c15", JSON.stringify({ id: "tc1:m1", role: "assistant", text: ft }));
    cdb.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)")
      .run(20, "thread", "tc1", 4, "run.updated", "2026-11-30T10:00:20Z", "c20", JSON.stringify({ id: "tc1:r1", status: "completed" }));
    cdb.close();
    const resCtrl = scanDatabase({ file: ctrlDb });
    assert.equal(resCtrl.updates.tc1?.n, 1, "contiguous sv intact reply after steer lights ON");
  } finally {
    fs.rmSync(b1Tmp, { recursive: true, force: true });
  }

  // ---- B2: 7 completed runs share timestamp; run 1 clears, runs 2-6 have no footer, run 7 lists 1 item -> OFF ----
  const b2Tmp = fs.mkdtempSync(path.join(os.tmpdir(), "t3x-needs-b2-"));
  try {
    const dbPath = path.join(b2Tmp, "statev2.sqlite");
    const db = new DatabaseSync(dbPath);
    db.exec(BASE_SCHEMA);
    const sameTs = "2026-11-30T10:01:00Z";
    db.prepare("INSERT INTO orchestration_v2_projection_threads VALUES (?,?,?,?,?,?,?,?)")
      .run("tb2", "p1", "B2", "2026-11-30T10:00:00Z", sameTs, null, null, "{}");
    for (let i = 1; i <= 7; i++) {
      db.prepare("INSERT INTO orchestration_v2_projection_runs VALUES (?,?,?,?,?,?,?)")
        .run(`tb2:r${i}`, "tb2", i, "completed", "2026-11-30T10:00:00Z", sameTs, "{}");
      db.prepare("INSERT INTO orchestration_v2_projection_run_attempts VALUES (?,?,?,?,?)")
        .run(`tb2:r${i}:a1`, "tb2", `tb2:r${i}`, 1, JSON.stringify({ startedAt: "2026-11-30T10:00:01Z" }));
      const txt = i === 1 ? FOOTER_CLEAR : (i === 7 ? FOOTER_ITEMS(1) : `plain reply ${i}`);
      db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?,?,?,?,?,?,?,?)")
        .run(`tb2:m${i}`, "tb2", `tb2:r${i}`, `n${i}`, "assistant", sameTs, sameTs, JSON.stringify({ text: txt }));
    }
    db.close();
    const res = scanDatabase({ file: dbPath });
    assert.equal(res.ok, true);
    assert.equal(res.updates.tb2, null, "B2: competing clear on run 1 (7 runs back) must keep pill OFF");
  } finally {
    fs.rmSync(b2Tmp, { recursive: true, force: true });
  }

  // ---- B3: Two runs with increasing completion times & checkpoints; run 1 writes items AFTER run 2 writes clear -> ON ----
  const b3Tmp = fs.mkdtempSync(path.join(os.tmpdir(), "t3x-needs-b3-"));
  try {
    const dbPath = path.join(b3Tmp, "statev2.sqlite");
    const db = new DatabaseSync(dbPath);
    db.exec(BASE_SCHEMA);
    const ftItems = FOOTER_ITEMS(1);
    db.prepare("INSERT INTO orchestration_v2_projection_threads VALUES (?,?,?,?,?,?,?,?)")
      .run("tb3", "p1", "B3", "2026-11-30T10:00:00Z", "2026-11-30T10:02:00Z", null, null, "{}");
    db.prepare("INSERT INTO orchestration_v2_projection_runs VALUES (?,?,?,?,?,?,?)")
      .run("tb3:r1", "tb3", 1, "completed", "2026-11-30T10:00:00Z", "2026-11-30T10:01:00Z", "{}");
    db.prepare("INSERT INTO orchestration_v2_projection_runs VALUES (?,?,?,?,?,?,?)")
      .run("tb3:r2", "tb3", 2, "completed", "2026-11-30T10:00:02Z", "2026-11-30T10:02:00Z", "{}");
    db.prepare("INSERT INTO orchestration_v2_projection_run_attempts VALUES (?,?,?,?,?)")
      .run("tb3:r1:a1", "tb3", "tb3:r1", 1, JSON.stringify({ startedAt: "2026-11-30T10:00:01Z" }));
    db.prepare("INSERT INTO orchestration_v2_projection_run_attempts VALUES (?,?,?,?,?)")
      .run("tb3:r2:a1", "tb3", "tb3:r2", 1, JSON.stringify({ startedAt: "2026-11-30T10:00:03Z" }));
    db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?,?,?,?,?,?,?,?)")
      .run("tb3:m1", "tb3", "tb3:r1", "n1", "assistant", "2026-11-30T10:00:10Z", "2026-11-30T10:00:25Z", JSON.stringify({ text: ftItems }));
    db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?,?,?,?,?,?,?,?)")
      .run("tb3:m2", "tb3", "tb3:r2", "n2", "assistant", "2026-11-30T10:00:12Z", "2026-11-30T10:00:20Z", JSON.stringify({ text: FOOTER_CLEAR }));
    db.prepare("INSERT INTO orchestration_command_receipts VALUES (?,?,?,?,?,?,?)")
      .run("command:effect:checkpoint.capture:tb3:r1", "thread", "tb3", "2026-11-30T10:01:00Z", 30, "accepted", "checkpoint.capture");
    db.prepare("INSERT INTO orchestration_command_receipts VALUES (?,?,?,?,?,?,?)")
      .run("command:effect:checkpoint.capture:tb3:r2", "thread", "tb3", "2026-11-30T10:02:00Z", 35, "accepted", "checkpoint.capture");
    // Contiguous stream_versions 0..7: r2 writes clear at seq 20 (sv 4), r1 writes items at seq 25 (sv 5)!
    db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)")
      .run(1, "thread", "tb3", 0, "run.updated", "2026-11-30T10:00:01Z", "c1", JSON.stringify({ id: "tb3:r1", status: "running" }));
    db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)")
      .run(2, "thread", "tb3", 1, "run.updated", "2026-11-30T10:00:03Z", "c2", JSON.stringify({ id: "tb3:r2", status: "running" }));
    db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)")
      .run(10, "thread", "tb3", 2, "message.updated", "2026-11-30T10:00:10Z", "c10", JSON.stringify({ id: "tb3:m1", role: "assistant", text: "draft1" }));
    db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)")
      .run(12, "thread", "tb3", 3, "message.updated", "2026-11-30T10:00:12Z", "c12", JSON.stringify({ id: "tb3:m2", role: "assistant", text: "draft2" }));
    db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)")
      .run(20, "thread", "tb3", 4, "message.updated", "2026-11-30T10:00:20Z", "c20", JSON.stringify({ id: "tb3:m2", role: "assistant", text: FOOTER_CLEAR }));
    db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)")
      .run(25, "thread", "tb3", 5, "message.updated", "2026-11-30T10:00:25Z", "c25", JSON.stringify({ id: "tb3:m1", role: "assistant", text: ftItems }));
    db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)")
      .run(30, "thread", "tb3", 6, "run.updated", "2026-11-30T10:01:00Z", "c30", JSON.stringify({ id: "tb3:r1", status: "completed" }));
    db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)")
      .run(35, "thread", "tb3", 7, "run.updated", "2026-11-30T10:02:00Z", "c35", JSON.stringify({ id: "tb3:r2", status: "completed" }));
    db.close();
    const res = scanDatabase({ file: dbPath });
    assert.equal(res.ok, true);
    assert.equal(res.updates.tb3?.n, 1, "B3: run 1 writing items at seq 25 after run 2 clear at seq 20 must light ON");
    assert.equal(res.updates.tb3?.replyId, "tb3:m1");
  } finally {
    fs.rmSync(b3Tmp, { recursive: true, force: true });
  }

  // ---- B4: Live card link conflict quarantine + null/empty thread IDs fail safe to 'andy' across all 3 passes ----
  const pCard = { liveCardMap: {}, finalWrites: {}, actionSeqs: {}, threadSv: {} };
  foldObservationsInto(pCard, { liveCardLinks: [["req1", "user:a", "t1"]] });
  foldObservationsInto(pCard, { liveCardLinks: [["req1", "mcp:a", "t1"]] });
  assert.equal(pCard.liveCardMap.req1?.conflict, true, "conflicting live card link must be quarantined, never overwritten");
  const authConflict = resolveCardAuthorship({
    requests: [{ runtime_request_id: "req1", thread_id: "t1", status: "resolved", resolved_at: "2026-11-30T10:00:00Z" }],
    receipts: [
      { command_id: "user:a", aggregate_kind: "thread", aggregate_id: "t1", status: "accepted", command_type: "runtime-request.respond", accepted_at: "2026-11-30T10:00:00Z", result_sequence: 10 },
      { command_id: "mcp:a", aggregate_kind: "thread", aggregate_id: "t1", status: "accepted", command_type: "runtime-request.respond", accepted_at: "2026-11-30T10:00:00Z", result_sequence: 11 },
    ],
    keptEvents: [],
    liveMap: pCard.liveCardMap,
  });
  assert.equal(authConflict.authorOf("req1"), "andy", "quarantined live conflict must fail safe to andy");
  assert.ok(authConflict.conflicts.length > 0, "quarantined live conflict must be recorded");

  // R2 Should 1: supply otherwise-valid receipts (aggregate_kind='thread') and vary each missing ID independently across all 3 passes
  const baseReq = { runtime_request_id: "reqNull", thread_id: "t1", status: "resolved", resolved_at: "2026-11-30T10:00:00Z" };
  const baseRec = { command_id: "mcp:null", aggregate_kind: "thread", aggregate_id: "t1", status: "accepted", command_type: "runtime-request.respond", accepted_at: "2026-11-30T10:00:00Z", result_sequence: 10 };
  const baseEv = { event_type: "runtime-request.updated", sequence: 10, stream_id: "t1", command_id: "mcp:null", requestId: "reqNull", status: "resolved" };
  // Control: when all IDs are valid, resolves to agent
  assert.equal(resolveCardAuthorship({ requests: [baseReq], receipts: [baseRec], keptEvents: [baseEv], liveMap: null }).authorOf("reqNull"), "agent");
  for (const badTid of [null, "", undefined]) {
    assert.equal(resolveCardAuthorship({ requests: [{ ...baseReq, thread_id: badTid }], receipts: [baseRec], keptEvents: [], liveMap: { reqNull: { cid: "mcp:null", tid: "t1" } } }).authorOf("reqNull"), "andy");
    assert.equal(resolveCardAuthorship({ requests: [baseReq], receipts: [{ ...baseRec, aggregate_id: badTid }], keptEvents: [], liveMap: { reqNull: { cid: "mcp:null", tid: "t1" } } }).authorOf("reqNull"), "andy");
    assert.equal(resolveCardAuthorship({ requests: [baseReq], receipts: [baseRec], keptEvents: [], liveMap: { reqNull: { cid: "mcp:null", tid: badTid } } }).authorOf("reqNull"), "andy");
    assert.equal(resolveCardAuthorship({ requests: [baseReq], receipts: [baseRec], keptEvents: [{ ...baseEv, stream_id: badTid }], liveMap: null }).authorOf("reqNull"), "andy");
    assert.equal(resolveCardAuthorship({ requests: [{ ...baseReq, thread_id: badTid }], receipts: [baseRec], keptEvents: [baseEv], liveMap: null }).authorOf("reqNull"), "andy");
    assert.equal(resolveCardAuthorship({ requests: [baseReq], receipts: [{ ...baseRec, aggregate_id: badTid }], keptEvents: [baseEv], liveMap: null }).authorOf("reqNull"), "andy");
    assert.equal(resolveCardAuthorship({ requests: [{ ...baseReq, thread_id: badTid }], receipts: [baseRec], keptEvents: [], liveMap: null }).authorOf("reqNull"), "andy");
    assert.equal(resolveCardAuthorship({ requests: [baseReq], receipts: [{ ...baseRec, aggregate_id: badTid }], keptEvents: [], liveMap: null }).authorOf("reqNull"), "andy");
  }
  assert.equal(resolveCardAuthorship({ requests: [baseReq], receipts: [baseRec], keptEvents: [{ ...baseEv, aggregate_kind: "project" }], liveMap: null }).authorOf("reqNull"), "andy");

  // ---- B5 & Should 1: 3 budget skips + cached 4th poll + restart never persists into cleanFps; brokenIds logged with running total ----
  const b5Tmp = fs.mkdtempSync(path.join(os.tmpdir(), "t3x-needs-b5-"));
  const persistFile = path.join(b5Tmp, "needs-state.json");
  const mockWorkerPath = path.join(b5Tmp, "mock-worker.mjs");
  fs.writeFileSync(mockWorkerPath, `
    import { parentPort } from "node:worker_threads";
    let poll = 0;
    parentPort.on("message", (m) => {
      poll++;
      if (m.fingerprints?.t_cool === "fp_cool") {
        // Cached cooldown skip on poll 4+: NOT in updates, only in fingerprints!
        parentPort.postMessage({
          id: m.id, ok: true, partial: false,
          eligibleIds: ["t_cool", "t_ok", "t_brk"],
          updates: {},
          fingerprints: { t_cool: "fp_cool", t_ok: "fp_ok" },
          deferredTouched: [], budgetSkippedIds: [], brokenIds: [],
          nextSeq: 10, hadGap: false, svGaps: [], threadSvUpdates: {},
          liveCardLinks: [], msgObs: [], actionObs: [],
          stats: { ms: 1, eligible: 3, evaluated: 0, skippedCached: 2, skippedClear: 0, brokenCount: 0, budgetSkipped: 0, cardConflicts: 0 },
        });
        return;
      }
      parentPort.postMessage({
        id: m.id, ok: true, partial: false,
        eligibleIds: ["t_cool", "t_ok", "t_brk"],
        updates: { t_ok: null, t_brk: null },
        fingerprints: { t_ok: "fp_ok", t_brk: "fp_brk" },
        deferredTouched: [],
        budgetSkippedIds: [["t_cool", "fp_cool"]],
        brokenIds: poll === 1 ? ["t_brk"] : [],
        nextSeq: 10, hadGap: false, svGaps: [], threadSvUpdates: {},
        liveCardLinks: [], msgObs: [], actionObs: [],
        stats: { ms: 5, eligible: 3, evaluated: 2, skippedCached: 0, skippedClear: 0, brokenCount: poll === 1 ? 1 : 0, budgetSkipped: 1, cardConflicts: 0 },
      });
    });
  `);
  const logs = [];
  let svc = null;
  try {
    svc = createNeeds({
      statev2: path.join(b5Tmp, "unused.sqlite"),
      persistFile,
      workerUrl: new URL(`file://${mockWorkerPath}`),
      log: (line) => logs.push(line),
    });
    const s1 = await svc.tick(); // budget skip #1 + broken t_brk
    const s2 = await svc.tick(); // budget skip #2
    const s3 = await svc.tick(); // budget skip #3 -> enters in-memory cooldown
    const s4 = await svc.tick(); // poll 4: cached cooldown skip -> MUST NOT enter cleanFps!
    assert.equal(s1.stats.brokenTotal, 1, "Should 1: running brokenTotal tracks unique broken threads");
    assert.equal(s4.stats.brokenTotal, 1, "Should 1: running brokenTotal persists across later polls");
    assert.ok(logs.some((l) => l.includes("t_brk") && l.includes("running total 1")), `Should 1 log must name thread ID & running total: ${logs.join(" | ")}`);
    assert.equal(svc._persisted().cleanFps.t_ok, "fp_ok", "clean thread persisted in cleanFps");
    assert.equal(svc._persisted().cleanFps.t_cool, undefined, "B5: budget-cooled thread must NEVER leak into cleanFps after poll 4");
    svc.dispose();
    svc = null;

    const saved = JSON.parse(fs.readFileSync(persistFile, "utf8"));
    assert.equal(saved.cleanFps.t_cool, undefined, "B5: saved needs-state.json must NOT contain budget-cooled thread in cleanFps");
    assert.equal(saved.cleanFps.t_ok, "fp_ok");
  } finally {
    try { svc?.dispose(); } catch {}
    fs.rmSync(b5Tmp, { recursive: true, force: true });
  }
});

test("Astra R2-R4 gate regressions (2001 tool_call events, cold/incremental foreign resolves, deferral quarantine, unlimited conflict retention)", async () => {
  const ts = (n) => new Date(Date.UTC(2026, 10, 30, 12, 0, n)).toISOString();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "t3x-needs-r2g-"));
  try {
    // ---- R2 B1: Retained writes survive 2,001 later tool_call events ----
    {
      const dbPath = path.join(tmp, "r2b1.sqlite");
      const db = new DatabaseSync(dbPath);
      db.exec(BASE_SCHEMA);
      db.exec("BEGIN");
      db.prepare("INSERT INTO orchestration_v2_projection_threads VALUES (?,?,?,?,?,?,?,?)").run("A", "p", "A", ts(0), ts(100), null, null, "{}");
      db.prepare("INSERT INTO orchestration_v2_projection_runs VALUES (?,?,?,?,?,?,?)").run("r1", "A", 1, "completed", ts(1), ts(30), "{}");
      db.prepare("INSERT INTO orchestration_v2_projection_runs VALUES (?,?,?,?,?,?,?)").run("r2", "A", 2, "completed", ts(2), ts(35), "{}");
      db.prepare("INSERT INTO orchestration_v2_projection_run_attempts VALUES (?,?,?,?,?)").run("r1:a1", "A", "r1", 1, JSON.stringify({ startedAt: ts(1) }));
      db.prepare("INSERT INTO orchestration_v2_projection_run_attempts VALUES (?,?,?,?,?)").run("r2:a1", "A", "r2", 1, JSON.stringify({ startedAt: ts(2) }));
      db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?,?,?,?,?,?,?,?)").run("m1", "A", "r1", "n1", "assistant", ts(10), ts(25), JSON.stringify({ text: FOOTER_CLEAR }));
      db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?,?,?,?,?,?,?,?)").run("m2", "A", "r2", "n2", "assistant", ts(12), ts(20), JSON.stringify({ text: FOOTER_ITEMS(1) }));
      db.prepare("INSERT INTO orchestration_command_receipts VALUES (?,?,?,?,?,?,?)").run("command:effect:checkpoint.capture:r1", "thread", "A", ts(30), 30, "accepted", "checkpoint.capture");
      db.prepare("INSERT INTO orchestration_command_receipts VALUES (?,?,?,?,?,?,?)").run("command:effect:checkpoint.capture:r2", "thread", "A", ts(35), 35, "accepted", "checkpoint.capture");
      const insEv = db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)");
      insEv.run(10, "thread", "A", 0, "message.updated", ts(10), "c10", JSON.stringify({ id: "m1", role: "assistant", text: "draft 1" }));
      insEv.run(12, "thread", "A", 1, "message.updated", ts(12), "c12", JSON.stringify({ id: "m2", role: "assistant", text: "draft 2" }));
      insEv.run(20, "thread", "A", 2, "message.updated", ts(20), "c20", JSON.stringify({ id: "m2", role: "assistant", text: FOOTER_ITEMS(1) }));
      insEv.run(25, "thread", "A", 3, "message.updated", ts(25), "c25", JSON.stringify({ id: "m1", role: "assistant", text: FOOTER_CLEAR }));
      insEv.run(30, "thread", "A", 4, "run.updated", ts(30), "c30", JSON.stringify({ id: "r1", status: "completed" }));
      insEv.run(35, "thread", "A", 5, "run.updated", ts(35), "c35", JSON.stringify({ id: "r2", status: "completed" }));
      for (let i = 0; i < 2001; i++) {
        insEv.run(40 + i, "thread", "A", 6 + i, "turn-item.updated", ts(40), `ct${i}`, JSON.stringify({ type: "tool_call" }));
      }
      db.exec("COMMIT");
      db.close();
      const res = scanDatabase({ file: dbPath });
      assert.equal(res.ok, true);
      assert.equal(res.updates.A, null, "R2 B1: 2,001 later tool_call events must not push retained clear write out of view");
    }

    // ---- R2 B2: Cold scans fetch foreign, null, and empty stream_id resolve events by command_id ----
    for (const [idx, badStream] of [null, "", "B"].entries()) {
      const dbPath = path.join(tmp, `r2b2-${idx}.sqlite`);
      const db = new DatabaseSync(dbPath);
      db.exec(BASE_SCHEMA);
      db.prepare("INSERT INTO orchestration_v2_projection_threads VALUES (?,?,?,?,?,?,?,?)").run("A", "p", "A", ts(0), ts(100), null, null, "{}");
      db.prepare("INSERT INTO orchestration_v2_projection_runs VALUES (?,?,?,?,?,?,?)").run("r", "A", 1, "completed", ts(1), ts(20), "{}");
      db.prepare("INSERT INTO orchestration_v2_projection_run_attempts VALUES (?,?,?,?,?)").run("r:a1", "A", "r", 1, JSON.stringify({ startedAt: ts(1) }));
      db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?,?,?,?,?,?,?,?)").run("m", "A", "r", "nm", "assistant", ts(10), ts(10), JSON.stringify({ text: FOOTER_ITEMS(1) }));
      db.prepare("INSERT INTO orchestration_v2_projection_runtime_requests VALUES (?,?,?,?,?,?,?)").run("req", "A", "user_input", "resolved", ts(15), ts(30), JSON.stringify({ answers: { q: "yes" } }));
      db.prepare("INSERT INTO orchestration_command_receipts VALUES (?,?,?,?,?,?,?)").run("mcp:other", "thread", "A", ts(30), 32, "accepted", "runtime-request.respond");
      db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)").run(31, "thread", badStream, 0, "runtime-request.updated", ts(30), "mcp:other", JSON.stringify({ id: "other-req", status: "resolved" }));
      db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)").run(2000, "thread", "B", 1, "turn-item.updated", ts(40), "c2000", JSON.stringify({ type: "tool_call" }));
      db.close();
      const res = scanDatabase({ file: dbPath });
      assert.equal(res.ok, true);
      assert.equal(res.updates.A, null, `R2 B2: cold scan must quarantine receipt conflicted by stream_id=${JSON.stringify(badStream)}`);
    }

    // ---- R2 B3: Incremental foreign resolve on B invalidates cached receipt owner A ----
    {
      const dbPath = path.join(tmp, "r2b3.sqlite");
      const db = new DatabaseSync(dbPath);
      db.exec(BASE_SCHEMA);
      db.prepare("INSERT INTO orchestration_v2_projection_threads VALUES (?,?,?,?,?,?,?,?)").run("A", "p", "A", ts(0), ts(100), null, null, "{}");
      db.prepare("INSERT INTO orchestration_v2_projection_threads VALUES (?,?,?,?,?,?,?,?)").run("B", "p", "B", ts(0), ts(100), null, null, "{}");
      db.prepare("INSERT INTO orchestration_v2_projection_runs VALUES (?,?,?,?,?,?,?)").run("r", "A", 1, "completed", ts(1), ts(20), "{}");
      db.prepare("INSERT INTO orchestration_v2_projection_run_attempts VALUES (?,?,?,?,?)").run("r:a1", "A", "r", 1, JSON.stringify({ startedAt: ts(1) }));
      db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?,?,?,?,?,?,?,?)").run("m", "A", "r", "nm", "assistant", ts(10), ts(10), JSON.stringify({ text: FOOTER_ITEMS(1) }));
      db.prepare("INSERT INTO orchestration_v2_projection_runtime_requests VALUES (?,?,?,?,?,?,?)").run("req", "A", "user_input", "resolved", ts(15), ts(30), JSON.stringify({ answers: { q: "yes" } }));
      db.prepare("INSERT INTO orchestration_command_receipts VALUES (?,?,?,?,?,?,?)").run("mcp:other", "thread", "A", ts(30), 32, "accepted", "runtime-request.respond");
      let svc = createNeeds({ statev2: dbPath, persistFile: path.join(tmp, "r2b3.json") });
      try {
        const s1 = await svc.tick();
        assert.equal(s1.threads.A?.n, 1);
        db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)").run(31, "thread", "B", 0, "runtime-request.updated", ts(30), "mcp:other", JSON.stringify({ id: "other-req", status: "resolved" }));
        const s2 = await svc.tick();
        assert.equal(s2.ok, true);
        assert.equal(s2.threads.A, undefined, "R2 B3: foreign resolve on B must immediately clear A on the same poll");
      } finally {
        svc.dispose();
        db.close();
      }
    }

    // ---- R2 B4: Confirmed conflict survives archive -> prune -> restart -> unarchive ----
    {
      const dbPath = path.join(tmp, "r2b4.sqlite");
      const pFile = path.join(tmp, "r2b4.json");
      const db = new DatabaseSync(dbPath);
      db.exec(BASE_SCHEMA);
      db.prepare("INSERT INTO orchestration_v2_projection_threads VALUES (?,?,?,?,?,?,?,?)").run("A", "p", "A", ts(0), ts(100), null, null, "{}");
      db.prepare("INSERT INTO orchestration_v2_projection_runs VALUES (?,?,?,?,?,?,?)").run("r", "A", 1, "completed", ts(1), ts(20), "{}");
      db.prepare("INSERT INTO orchestration_v2_projection_run_attempts VALUES (?,?,?,?,?)").run("r:a1", "A", "r", 1, JSON.stringify({ startedAt: ts(1) }));
      db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?,?,?,?,?,?,?,?)").run("m", "A", "r", "nm", "assistant", ts(10), ts(10), JSON.stringify({ text: FOOTER_ITEMS(1) }));
      db.prepare("INSERT INTO orchestration_v2_projection_runtime_requests VALUES (?,?,?,?,?,?,?)").run("req", "A", "user_input", "resolved", ts(15), ts(30), JSON.stringify({ answers: { q: "yes" } }));
      db.prepare("INSERT INTO orchestration_command_receipts VALUES (?,?,?,?,?,?,?)").run("client:first", "thread", "A", ts(26), 28, "accepted", "runtime-request.respond");
      db.prepare("INSERT INTO orchestration_command_receipts VALUES (?,?,?,?,?,?,?)").run("mcp:last", "thread", "A", ts(30), 30, "accepted", "runtime-request.respond");
      db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)").run(27, "thread", "A", 0, "runtime-request.updated", ts(26), "client:first", JSON.stringify({ id: "req", status: "resolved" }));
      db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)").run(29, "thread", "A", 1, "runtime-request.updated", ts(30), "mcp:last", JSON.stringify({ id: "req", status: "resolved" }));
      let svc = createNeeds({ statev2: dbPath, persistFile: pFile });
      try {
        const init = await svc.tick();
        assert.equal(init.threads.A, undefined);
        assert.equal(svc._persisted().liveCardMap.req?.conflict, true);
        db.exec("UPDATE orchestration_v2_projection_threads SET archived_at = '2026-12-01'");
        await svc.tick();
      } finally {
        svc.dispose();
      }
      db.exec("DELETE FROM orchestration_events; UPDATE orchestration_v2_projection_threads SET archived_at = NULL");
      svc = createNeeds({ statev2: dbPath, persistFile: pFile });
      try {
        const after = await svc.tick();
        assert.equal(after.ok, true);
        assert.equal(after.threads.A, undefined, "R2 B4: confirmed conflict must survive archive, prune, restart, and unarchive");
      } finally {
        svc.dispose();
        db.close();
      }
    }

    // ---- R3 B1: Foreign aggregate_kind ('project') with same stream_id='A' is quarantined (OFF) ----
    {
      const dbPath = path.join(tmp, "r3b1.sqlite");
      const db = new DatabaseSync(dbPath);
      db.exec(BASE_SCHEMA);
      db.prepare("INSERT INTO orchestration_v2_projection_threads VALUES (?,?,?,?,?,?,?,?)").run("A", "p", "A", ts(0), ts(100), null, null, "{}");
      db.prepare("INSERT INTO orchestration_v2_projection_runs VALUES (?,?,?,?,?,?,?)").run("r", "A", 1, "completed", ts(1), ts(20), "{}");
      db.prepare("INSERT INTO orchestration_v2_projection_run_attempts VALUES (?,?,?,?,?)").run("r:a1", "A", "r", 1, JSON.stringify({ startedAt: ts(1) }));
      db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?,?,?,?,?,?,?,?)").run("m", "A", "r", "nm", "assistant", ts(10), ts(12), JSON.stringify({ text: FOOTER_ITEMS(1) }));
      db.prepare("INSERT INTO orchestration_v2_projection_runtime_requests VALUES (?,?,?,?,?,?,?)").run("req", "A", "user_input", "resolved", ts(3), ts(30), JSON.stringify({ answers: { q: "yes" } }));
      db.prepare("INSERT INTO orchestration_command_receipts VALUES (?,?,?,?,?,?,?)").run("mcp:ans", "thread", "A", ts(40), 32, "accepted", "runtime-request.respond");
      db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)").run(10, "thread", "A", 0, "message.updated", ts(10), "c10", JSON.stringify({ id: "m", role: "assistant", text: "draft" }));
      db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)").run(12, "thread", "A", 1, "message.updated", ts(12), "c12", JSON.stringify({ id: "m", role: "assistant", text: FOOTER_ITEMS(1) }));
      db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)").run(20, "thread", "A", 2, "run.updated", ts(20), "c20", JSON.stringify({ id: "r", status: "completed" }));
      db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)").run(29, "project", "A", 3, "runtime-request.updated", ts(30), "mcp:ans", JSON.stringify({ id: "req", status: "resolved" }));
      db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)").run(5000, "thread", "Z", 0, "turn-item.updated", ts(50), "c5000", JSON.stringify({ type: "tool_call" }));
      db.close();
      const res = scanDatabase({ file: dbPath });
      assert.equal(res.ok, true);
      assert.equal(res.updates.A, null, "R3 B1: foreign aggregate_kind='project' resolve must quarantine receipt and stay OFF");
      assert.ok(res.stats.cardConflicts >= 1);
    }

    // ---- R3 B2: Foreign stream B's persisted actionSeq for 'req' at seq 5 is never consumed by thread A ----
    {
      const dbPath = path.join(tmp, "r3b2.sqlite");
      const db = new DatabaseSync(dbPath);
      db.exec(BASE_SCHEMA);
      db.prepare("INSERT INTO orchestration_v2_projection_threads VALUES (?,?,?,?,?,?,?,?)").run("A", "p", "A", ts(0), ts(100), null, null, "{}");
      db.prepare("INSERT INTO orchestration_v2_projection_runs VALUES (?,?,?,?,?,?,?)").run("r", "A", 1, "completed", ts(1), ts(20), "{}");
      db.prepare("INSERT INTO orchestration_v2_projection_run_attempts VALUES (?,?,?,?,?)").run("r:a1", "A", "r", 1, JSON.stringify({ startedAt: ts(1) }));
      db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?,?,?,?,?,?,?,?)").run("m", "A", "r", "nm", "assistant", ts(10), ts(12), JSON.stringify({ text: FOOTER_ITEMS(1) }));
      db.prepare("INSERT INTO orchestration_v2_projection_runtime_requests VALUES (?,?,?,?,?,?,?)").run("req", "A", "user_input", "resolved", ts(3), ts(30), JSON.stringify({ answers: { q: "yes" } }));
      db.prepare("INSERT INTO orchestration_command_receipts VALUES (?,?,?,?,?,?,?)").run("mcp:ans", "thread", "A", ts(30), 32, "accepted", "runtime-request.respond");
      db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)").run(5, "thread", "B", 0, "runtime-request.updated", ts(5), "mcp:ans", JSON.stringify({ id: "req", status: "resolved" }));
      db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)").run(10, "thread", "A", 0, "message.updated", ts(10), "c10", JSON.stringify({ id: "m", role: "assistant", text: "draft" }));
      db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)").run(12, "thread", "A", 1, "message.updated", ts(12), "c12", JSON.stringify({ id: "m", role: "assistant", text: FOOTER_ITEMS(1) }));
      db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)").run(20, "thread", "A", 2, "run.updated", ts(20), "c20", JSON.stringify({ id: "r", status: "completed" }));
      db.close();
      const res = scanDatabase({ file: dbPath });
      assert.equal(res.ok, true);
      assert.equal(res.updates.A, null, "R3 B2: thread A must never consume foreign stream B's actionSeq at seq 5");
    }

    // ---- R3 B3: Deferral clears stale cached mark immediately on the observing poll ----
    {
      const dbPath = path.join(tmp, "r3b3.sqlite");
      const db = new DatabaseSync(dbPath);
      db.exec(BASE_SCHEMA);
      db.prepare("INSERT INTO orchestration_v2_projection_threads VALUES (?,?,?,?,?,?,?,?)").run("A", "p", "A", ts(0), ts(100), null, null, "{}");
      db.prepare("INSERT INTO orchestration_v2_projection_runs VALUES (?,?,?,?,?,?,?)").run("r", "A", 1, "completed", ts(1), ts(20), "{}");
      db.prepare("INSERT INTO orchestration_v2_projection_run_attempts VALUES (?,?,?,?,?)").run("r:a1", "A", "r", 1, JSON.stringify({ startedAt: ts(1) }));
      db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?,?,?,?,?,?,?,?)").run("m", "A", "r", "nm", "assistant", ts(10), ts(12), JSON.stringify({ text: FOOTER_ITEMS(1) }));
      db.prepare("INSERT INTO orchestration_v2_projection_runtime_requests VALUES (?,?,?,?,?,?,?)").run("req", "A", "user_input", "resolved", ts(3), ts(30), JSON.stringify({ answers: { q: "yes" } }));
      db.prepare("INSERT INTO orchestration_command_receipts VALUES (?,?,?,?,?,?,?)").run("mcp:ans", "thread", "A", ts(30), 32, "accepted", "runtime-request.respond");
      db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)").run(10, "thread", "A", 0, "message.updated", ts(10), "c10", JSON.stringify({ id: "m", role: "assistant", text: "draft" }));
      db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)").run(12, "thread", "A", 1, "message.updated", ts(12), "c12", JSON.stringify({ id: "m", role: "assistant", text: FOOTER_ITEMS(1) }));
      db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)").run(20, "thread", "A", 2, "run.updated", ts(20), "c20", JSON.stringify({ id: "r", status: "completed" }));
      const wrapPath = path.join(tmp, "defer-worker.mjs");
      fs.writeFileSync(wrapPath, `
        import { parentPort, Worker } from "node:worker_threads";
        const inner = new Worker(new URL(${JSON.stringify(new URL("../needs-sql-worker.mjs", import.meta.url).href)}));
        let calls = 0;
        inner.on("message", (r) => parentPort.postMessage(r));
        parentPort.on("message", (m) => inner.postMessage({ ...m, deadlineMs: ++calls === 2 ? 100 : m.deadlineMs }));
      `);
      const svc = createNeeds({ statev2: dbPath, workerUrl: new URL(`file://${wrapPath}`) });
      try {
        const s1 = await svc.tick();
        assert.equal(s1.threads.A?.n, 1);
        db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)").run(31, "thread", "B", 0, "runtime-request.updated", ts(30), "mcp:ans", JSON.stringify({ id: "other-req", status: "resolved" }));
        const s2 = await svc.tick();
        const s3 = await svc.tick();
        assert.equal(s2.threads.A, undefined, "R3 B3: deferred touched thread must clear its stale mark on the observing poll");
        assert.equal(s3.threads.A, undefined);
      } finally {
        svc.dispose();
        db.close();
      }
    }

    // Reopening beyond the event cursor must not expose a stale pill.
    {
      const cDbPath = path.join(tmp, "catchup-reverse-tail.sqlite");
      const cDb = new DatabaseSync(cDbPath);
      let cSvc;
      try {
        cDb.exec(BASE_SCHEMA);
        const t0 = "2026-11-30T10:00:00Z";
        const t1 = "2026-11-30T10:01:00Z";
        const t2 = "2026-11-30T10:02:00Z";
        const t3 = "2026-11-30T10:03:00Z";
        const t4 = "2026-11-30T10:04:00Z";
        cDb.prepare("INSERT INTO orchestration_v2_projection_threads VALUES (?,?,?,?,?,?,?,?)")
          .run("a", "p", "ReverseTail", t0, t1, null, null, "{}");
        cDb.prepare("INSERT INTO orchestration_v2_projection_runs VALUES (?,?,?,?,?,?,?)")
          .run("r", "a", 1, "completed", t0, t1, JSON.stringify({ startedAt: t0 }));
        cDb.prepare("INSERT INTO orchestration_v2_projection_run_attempts VALUES (?,?,?,?,?)")
          .run("r:attempt:1", "a", "r", 1, JSON.stringify({ startedAt: t0 }));
        cDb.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?,?,?,?,?,?,?,?)")
          .run("m", "a", "r", "n", "assistant", t0, t1, JSON.stringify({ text: FOOTER_ITEMS(2) }));
        const ev = cDb.prepare("INSERT INTO orchestration_events VALUES (?, 'thread', ?, ?, ?, ?, NULL, ?)");
        ev.run(1, "a", 1, "thread.metadata-updated", t1, "{}");
        const shelfUpd = cDb.prepare("UPDATE orchestration_v2_projection_threads SET payload_json = ?, updated_at = ? WHERE thread_id = 'a'");

        cSvc = createNeeds({ statev2: cDbPath, persistFile: null, deadlineMs: 120 });
        assert.equal((await cSvc.tick()).threads.a?.n, 2);
        shelfUpd.run(JSON.stringify({ settledOverride: "settled", settledAt: t2 }), t2);
        ev.run(2, "a", 2, "thread.settled", t2, "{}");
        assert.equal((await cSvc.tick()).threads.a, undefined);

        // 200,000 unrelated events BEFORE both thread.unsettled AND user reply (both beyond first partial scan cutoff)
        cDb.exec("BEGIN");
        for (let i = 0; i < 200000; i++) ev.run(3 + i, "other", i + 1, "thread.metadata-updated", t3, "{}");
        shelfUpd.run("{}", t4);
        cDb.prepare("INSERT INTO orchestration_v2_projection_runs VALUES (?,?,?,?,?,?,?)")
          .run("next", "a", 2, "queued", t4, null, "{}");
        const uPayload = JSON.stringify({ id: "u", role: "user", createdBy: "user", text: "Answered." });
        cDb.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?,?,?,?,?,?,?,?)")
          .run("u", "a", "next", "u", "user", t4, t4, uPayload);
        ev.run(200003, "a", 3, "thread.unsettled", t3, "{}");
        ev.run(200004, "a", 4, "message.updated", t4, uPayload);
        cDb.exec("COMMIT");

        const first = await cSvc.tick();
        const cursor = cSvc._persisted().lastSeq;
        let last = first;
        for (let i = 0; i < 30 && last.stats?.partial; i++) last = await cSvc.tick();
        assert.equal(first.ok, true);
        assert.equal(first.stats.partial, true, "first poll is partial");
        assert.ok(cursor < 200003, "first poll stops before thread.unsettled and reply");
        assert.equal(first.threads.a, undefined, "must fail-safely defer when projection row changed past cutoff");
        assert.equal(last.stats.partial, false, "converges to complete poll");
        assert.equal(last.threads.a, undefined, "stays OFF after catch-up");
      } finally {
        cSvc?.dispose();
        cDb.close();
      }
    }

    // ---- R3 B4: Sequence conflict (resolve 35 > receipt 32) persists as quarantine across archive/prune/restart/unarchive ----
    {
      const dbPath = path.join(tmp, "r3b4.sqlite");
      const pFile = path.join(tmp, "r3b4.json");
      const db = new DatabaseSync(dbPath);
      db.exec(BASE_SCHEMA);
      db.prepare("INSERT INTO orchestration_v2_projection_threads VALUES (?,?,?,?,?,?,?,?)").run("A", "p", "A", ts(0), ts(100), null, null, "{}");
      db.prepare("INSERT INTO orchestration_v2_projection_runs VALUES (?,?,?,?,?,?,?)").run("r", "A", 1, "completed", ts(1), ts(20), "{}");
      db.prepare("INSERT INTO orchestration_v2_projection_run_attempts VALUES (?,?,?,?,?)").run("r:a1", "A", "r", 1, JSON.stringify({ startedAt: ts(1) }));
      db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?,?,?,?,?,?,?,?)").run("m", "A", "r", "nm", "assistant", ts(10), ts(12), JSON.stringify({ text: FOOTER_ITEMS(1) }));
      db.prepare("INSERT INTO orchestration_v2_projection_runtime_requests VALUES (?,?,?,?,?,?,?)").run("req", "A", "user_input", "resolved", ts(3), ts(30), JSON.stringify({ answers: { q: "yes" } }));
      db.prepare("INSERT INTO orchestration_command_receipts VALUES (?,?,?,?,?,?,?)").run("mcp:ans", "thread", "A", ts(30), 32, "accepted", "runtime-request.respond");
      db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)").run(10, "thread", "A", 0, "message.updated", ts(10), "c10", JSON.stringify({ id: "m", role: "assistant", text: "draft" }));
      db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)").run(12, "thread", "A", 1, "message.updated", ts(12), "c12", JSON.stringify({ id: "m", role: "assistant", text: FOOTER_ITEMS(1) }));
      db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)").run(20, "thread", "A", 2, "run.updated", ts(20), "c20", JSON.stringify({ id: "r", status: "completed" }));
      db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)").run(35, "thread", "A", 3, "runtime-request.updated", ts(35), "mcp:ans", JSON.stringify({ id: "req", status: "resolved" }));
      let svc = createNeeds({ statev2: dbPath, persistFile: pFile });
      try {
        const s1 = await svc.tick();
        assert.equal(s1.threads.A, undefined);
        assert.equal(svc._persisted().liveCardMap.req?.conflict, true, "R3 B4: sequence conflict must be quarantined immediately");
        db.exec("UPDATE orchestration_v2_projection_threads SET archived_at = '2026-12-01'");
        await svc.tick();
      } finally {
        svc.dispose();
      }
      db.exec("DELETE FROM orchestration_events WHERE event_type = 'runtime-request.updated'; UPDATE orchestration_v2_projection_threads SET archived_at = NULL");
      svc = createNeeds({ statev2: dbPath, persistFile: pFile });
      try {
        const s2 = await svc.tick();
        assert.equal(s2.threads.A, undefined, "R3 B4: quarantined sequence conflict must survive archive, prune, restart, and unarchive");
        assert.ok(s2.stats.cardConflicts >= 1);
      } finally {
        svc.dispose();
        db.close();
      }
    }

    // ---- R4 B1: Cold scan catches foreign-aggregate resolve linked by request ID alone (different command_id) ----
    {
      const dbPath = path.join(tmp, "r4b1.sqlite");
      const db = new DatabaseSync(dbPath);
      db.exec(BASE_SCHEMA);
      db.prepare("INSERT INTO orchestration_v2_projection_threads VALUES (?,?,?,?,?,?,?,?)").run("A", "p", "A", ts(0), ts(50), null, null, "{}");
      db.prepare("INSERT INTO orchestration_v2_projection_runs VALUES (?,?,?,?,?,?,?)").run("r", "A", 1, "completed", ts(1), ts(20), "{}");
      db.prepare("INSERT INTO orchestration_v2_projection_run_attempts VALUES (?,?,?,?,?)").run("r:a1", "A", "r", 1, JSON.stringify({ startedAt: ts(1) }));
      db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?,?,?,?,?,?,?,?)").run("m", "A", "r", "nm", "assistant", ts(10), ts(12), JSON.stringify({ text: FOOTER_ITEMS(1) }));
      db.prepare("INSERT INTO orchestration_v2_projection_runtime_requests VALUES (?,?,?,?,?,?,?)").run("req", "A", "user_input", "resolved", ts(3), ts(30), JSON.stringify({ answers: { q: "yes" } }));
      db.prepare("INSERT INTO orchestration_command_receipts VALUES (?,?,?,?,?,?,?)").run("mcp:ans", "thread", "A", ts(30), 32, "accepted", "runtime-request.respond");
      db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)").run(10, "thread", "A", 0, "message.updated", ts(10), "c10", JSON.stringify({ id: "m", role: "assistant", text: "draft" }));
      db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)").run(12, "thread", "A", 1, "message.updated", ts(12), "c12", JSON.stringify({ id: "m", role: "assistant", text: FOOTER_ITEMS(1) }));
      db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)").run(20, "thread", "A", 2, "run.updated", ts(20), "c20", JSON.stringify({ id: "r", status: "completed" }));
      db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)").run(31, "project", "A", 0, "runtime-request.updated", ts(31), "other-cmd", JSON.stringify({ id: "req", status: "resolved" }));
      db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)").run(2100, "thread", "Z", 0, "other", ts(50), "filler", "{}");
      db.close();
      const cold = scanDatabase({ file: dbPath });
      const warm = scanDatabase({ file: dbPath, sinceSeq: 0 });
      assert.equal(cold.ok && warm.ok, true);
      assert.equal(cold.updates.A, null, "R4 B1: cold scan must quarantine request-only foreign-aggregate resolve");
      assert.equal(warm.updates.A, null, "R4 B1: warm scan must quarantine request-only foreign-aggregate resolve");
      assert.ok(cold.stats.cardConflicts >= 1);
    }

    // ---- R4 B2: Deferred poll observing sequence conflict (resolve 35 > receipt 32) persists conflict:true immediately ----
    {
      const dbPath = path.join(tmp, "r4b2.sqlite");
      const pFile = path.join(tmp, "r4b2.json");
      const db = new DatabaseSync(dbPath);
      db.exec(BASE_SCHEMA);
      db.prepare("INSERT INTO orchestration_v2_projection_threads VALUES (?,?,?,?,?,?,?,?)").run("A", "p", "A", ts(0), ts(50), null, null, "{}");
      db.prepare("INSERT INTO orchestration_v2_projection_runs VALUES (?,?,?,?,?,?,?)").run("r", "A", 1, "completed", ts(1), ts(20), "{}");
      db.prepare("INSERT INTO orchestration_v2_projection_run_attempts VALUES (?,?,?,?,?)").run("r:a1", "A", "r", 1, JSON.stringify({ startedAt: ts(1) }));
      db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?,?,?,?,?,?,?,?)").run("m", "A", "r", "nm", "assistant", ts(10), ts(12), JSON.stringify({ text: FOOTER_ITEMS(1) }));
      db.prepare("INSERT INTO orchestration_v2_projection_runtime_requests VALUES (?,?,?,?,?,?,?)").run("req", "A", "user_input", "resolved", ts(3), ts(30), JSON.stringify({ answers: { q: "yes" } }));
      db.prepare("INSERT INTO orchestration_command_receipts VALUES (?,?,?,?,?,?,?)").run("mcp:ans", "thread", "A", ts(30), 32, "accepted", "runtime-request.respond");
      db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)").run(10, "thread", "A", 0, "message.updated", ts(10), "c10", JSON.stringify({ id: "m", role: "assistant", text: "draft" }));
      db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)").run(12, "thread", "A", 1, "message.updated", ts(12), "c12", JSON.stringify({ id: "m", role: "assistant", text: FOOTER_ITEMS(1) }));
      db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)").run(20, "thread", "A", 2, "run.updated", ts(20), "c20", JSON.stringify({ id: "r", status: "completed" }));
      const wrapPath = path.join(tmp, "r4b2-defer-worker.mjs");
      fs.writeFileSync(wrapPath, `
        import { parentPort, Worker } from "node:worker_threads";
        const inner = new Worker(new URL(${JSON.stringify(new URL("../needs-sql-worker.mjs", import.meta.url).href)}));
        let calls = 0;
        inner.on("message", (r) => parentPort.postMessage(r));
        parentPort.on("message", (m) => inner.postMessage({ ...m, deadlineMs: ++calls === 2 ? 100 : m.deadlineMs }));
      `);
      let svc = createNeeds({ statev2: dbPath, persistFile: pFile, workerUrl: new URL(`file://${wrapPath}`) });
      try {
        assert.equal((await svc.tick()).threads.A?.n, 1);
        db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)").run(35, "thread", "A", 3, "runtime-request.updated", ts(35), "mcp:ans", JSON.stringify({ id: "req", status: "resolved" }));
        const deferred = await svc.tick();
        assert.equal(deferred.ok, true);
        assert.equal(deferred.threads.A, undefined);
        assert.equal(svc._persisted().liveCardMap.req?.conflict, true, "R4 B2: deferred observing poll must immediately persist conflict:true");
        db.exec("UPDATE orchestration_v2_projection_threads SET archived_at = 'archived'");
        await svc.tick();
      } finally {
        svc.dispose();
      }
      db.exec("DELETE FROM orchestration_events WHERE sequence = 35; UPDATE orchestration_v2_projection_threads SET archived_at = NULL");
      svc = createNeeds({ statev2: dbPath, persistFile: pFile });
      try {
        const after = await svc.tick();
        assert.equal(after.ok, true);
        assert.equal(after.threads.A, undefined, "R4 B2: deferred sequence conflict must survive archive, prune, restart, and unarchive");
      } finally {
        svc.dispose();
        db.close();
      }
    }

    // ---- R4 B3: Capacity trimming never evicts confirmed conflicts (4,001+ conflicts survive trim & reload) ----
    {
      const p = {};
      foldObservationsInto(p, { quarantinedCards: [["first", "A", ["mcp:first"]]] });
      foldObservationsInto(p, {
        quarantinedCards: Array.from({ length: 4000 }, (_, i) => [`req_${i}`, "A", [`cmd_${i}`]]),
        liveCardLinks: Array.from({ length: 4010 }, (_, i) => [`norm_${i}`, `u:${i}`, "A", "thread"]),
      });
      assert.equal(p.liveCardMap.first?.conflict, true, "R4 B3: first confirmed conflict must survive 4,000+ additional conflicts");
      const normCount = Object.values(p.liveCardMap).filter((v) => !v?.conflict).length;
      assert.equal(normCount, 4000, "R4 B3: non-conflict links remain capped at 4,000");
      const pFile = path.join(tmp, "r4b3-state.json");
      fs.writeFileSync(pFile, JSON.stringify({ lastSeq: 1, liveCardMap: p.liveCardMap, finalWrites: {}, actionSeqs: {}, threadSv: {}, cleanFps: {} }));
      const svc = createNeeds({ statev2: path.join(tmp, "unused.sqlite"), persistFile: pFile });
      try {
        assert.equal(svc._persisted().liveCardMap.first?.conflict, true, "R4 B3: confirmed conflict survives reload from disk");
      } finally {
        svc.dispose();
      }
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Frozen acceptance check 10(h): three-bucket soundness/completeness across all 4 gates + all 49 mutation controls caught", () => {
  const fixturePath = path.join(SRC, "test/fixtures/needs-rule8-128.json");
  const { rows } = JSON.parse(fs.readFileSync(fixturePath, "utf8"));
  const frozen10hPath = path.join(SRC, "test/fixtures/needs-10h-520.json");
  const frozen10h = JSON.parse(fs.readFileSync(frozen10hPath, "utf8"));

  // 1. Three-bucket soundness, completeness, and 4-gate differential against independent placement oracle AND frozen Python-verified baseline
  const buckets = build10hBuckets(E, { feasibleTarget: 320, mixedTarget: 100, brokenTarget: 100, seed: 2225 });
  assert.equal(frozen10h.expected.length, 520, "frozen 10(h) fixture covers all 520 pools");
  const baseAudit = audit10h({ relations, step, mark }, buckets, frozen10h.expected);
  assert.equal(
    baseAudit.failures,
    0,
    `10(h) audit must have 0 failures across feasible(${buckets.feasible.length}), mixed(${buckets.mixed.length}), broken(${buckets.broken.length}): ${JSON.stringify(baseAudit.counts)}`,
  );
  assert.ok(baseAudit.counts.pairs > 3000, `checked ${baseAudit.counts.pairs} hard pairs`);
  assert.ok(baseAudit.counts.pastPairs > 150, `checked ${baseAudit.counts.pastPairs} past() pairs`);

  // 2. All 49 named mutation controls from CANDIDATE-c31.md §10(f)/§10(h) caught programmatically against frozen baseline
  const smallBuckets = {
    feasible: buckets.feasible.slice(0, 40),
    mixed: buckets.mixed.slice(0, 15),
    broken: buckets.broken.slice(0, 15),
  };
  const smallFrozen = [
    ...frozen10h.expected.slice(0, 40),
    ...frozen10h.expected.slice(320, 335),
    ...frozen10h.expected.slice(420, 435),
  ];
  const ctrlRes = run49MutationControls(rows, smallBuckets, smallFrozen);
  assert.equal(ctrlRes.total, 49, "must verify all 49 named mutation controls");
  assert.deepEqual(ctrlRes.uncaught, [], `all 49 controls must be caught (uncaught: ${ctrlRes.uncaught.join(", ")})`);
  assert.equal(ctrlRes.caught, 49);
  assert.ok(ctrlRes.details.filter((d) => d.hFail).length >= 30, "10(h) differential catches semantic mutants independently");
});

test("Astra R5 gate regressions (B1 cross-stream foreign resolve, B2 deferred status/same-batch/foreign-open, B3 640-conflict O(N) reload, B5 parser fences/indent/details, S1 save retry)", async () => {
  // ---- R5 B5: nested 4-backtick fence, 4-space indented code, non-Needs row in <details> ----
  {
    const hdr = "---\n\n| **Don't settle yet** | paused | 1/2 |\n|---|---|--:|";
    const needs = `${hdr}\n| Needs you | **1. Pick** | |`;
    assert.equal(parseNeedsFooter(["````markdown", "```text", needs, "```", "````"].join("\n")).kind, "none", "R5 B5: 4-backtick nested fence must not light pill");
    assert.equal(parseNeedsFooter(needs.split("\n").map((l) => `    ${l}`).join("\n")).kind, "none", "R5 B5: 4-space indented code must not light pill");
    assert.equal(
      parseNeedsFooter(`${hdr}\n| Done | Finished | |\n\n<details><summary>Needs you history</summary>\n\n| Running | **4. Build step** | |\n| | **5. Test build** | |\n</details>`).kind,
      "clear",
      "R5 B5 & R6 B2: non-Needs row and its blank continuation inside <details> must not count",
    );
    assert.equal(
      parseNeedsFooter(`${hdr}\n| Done | Finished | |\n\n<details><summary>Needs you history</summary>\n\n| Needs you | **1. Pick** | |\n| | **2. Sign** | |\n</details>`).n,
      2,
      "R6 B2: Needs you row and its blank continuation inside <details> must count",
    );
    assert.equal(
      parseNeedsFooter(`${hdr}\n| Done | Finished | |\n\n<details>\n<summary>Needs you</summary>\n\n| Needs you | **1. Choose** | |\n| | **2. Sign** | |\n</details>`).n,
      2,
      "R7 B4: multi-line <details>\\n<summary>Needs you</summary> must count identically",
    );
  }

  const ts = (n) => new Date(Date.UTC(2026, 10, 30, 12, 0, n)).toISOString();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "t3x-needs-r5g-"));
  try {
    const mkBase = (name) => {
      const dbPath = path.join(tmp, `${name}.sqlite`);
      const db = new DatabaseSync(dbPath);
      db.exec(BASE_SCHEMA);
      db.prepare("INSERT INTO orchestration_v2_projection_threads VALUES (?,?,?,?,?,?,?,?)").run("A", "p", "A", ts(0), ts(100), null, null, "{}");
      db.prepare("INSERT INTO orchestration_v2_projection_runs VALUES (?,?,?,?,?,?,?)").run("r", "A", 1, "completed", ts(1), ts(20), "{}");
      db.prepare("INSERT INTO orchestration_v2_projection_run_attempts VALUES (?,?,?,?,?)").run("r:a1", "A", "r", 1, JSON.stringify({ startedAt: ts(1) }));
      db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?,?,?,?,?,?,?,?)").run("m", "A", "r", "nm", "assistant", ts(10), ts(12), JSON.stringify({ text: FOOTER_ITEMS(1) }));
      db.prepare("INSERT INTO orchestration_v2_projection_runtime_requests VALUES (?,?,?,?,?,?,?)").run("Q", "A", "user_input", "resolved", ts(3), ts(30), JSON.stringify({ answers: { q: "yes" } }));
      db.prepare("INSERT INTO orchestration_command_receipts VALUES (?,?,?,?,?,?,?)").run("mcp:ans", "thread", "A", ts(30), 32, "accepted", "runtime-request.respond");
      db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)").run(10, "thread", "A", 0, "message.updated", ts(10), "c10", JSON.stringify({ id: "m", role: "assistant", text: "draft" }));
      db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)").run(12, "thread", "A", 1, "message.updated", ts(12), "c12", JSON.stringify({ id: "m", role: "assistant", text: FOOTER_ITEMS(1) }));
      db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)").run(20, "thread", "A", 2, "run.updated", ts(20), "c20", JSON.stringify({ id: "r", status: "completed" }));
      return { dbPath, db };
    };

    // The SQLite prefilter must pass plain and historical verdicts to the Needs you parser.
    for (const [i, title] of ["🟢 Done", "Safe to settle", "Safe to settle once approved", "Wrapped up", "Wrapped up — pushed", "Not wrapped up", "📖 Read first", "📖 Read first — notes", "🔴 Don’t settle yet — waiting", "Do not settle yet — waiting"].entries()) {
      const footers = [
        "Status: " + title + "\nNeeds you: 1. Pick a date",
        "- **Status:** " + title + "\n- **Needs you:**\n  🔴 1. Pick a date\n- **Meta:** reply",
        "| " + title + " | **Needs you:** 1. Pick a date | |\n|---|---|---|",
        "| " + title + " | | |\n|---|---|---|\n| Needs you | 1. Pick a date | |",
      ];
      if (i === 0) footers.push(
        "- **Status:** 🔴 Blocked on push\n- **Needs you:** 1. Pick a date",
        "Status: Waiting\n**Needs you**: 1. Pick a date",
      );
      for (const [j, footer] of footers.entries()) {
        const text = "Answer.\n\n---\n" + footer;
        const { dbPath, db } = mkBase(`verdict-${i}-${j}`);
        db.prepare("UPDATE orchestration_v2_projection_messages SET payload_json = ? WHERE message_id = 'm'").run(JSON.stringify({ text }));
        db.prepare("UPDATE orchestration_events SET payload_json = ? WHERE sequence = 12").run(JSON.stringify({ id: "m", role: "assistant", text }));
        db.close();
        assert.equal(scanDatabase({ file: dbPath }).updates.A?.n, 1, title);
      }
    }

    // ---- R5 B1, R6 B1, R6 S1 & R7 B1: cold scan catches cross-stream resolves (with unrelated OR null command_id) outside startup window ----
    for (const [label, ak, streamId, cid] of [
      ["project-B", "project", "B", "unrelated"],
      ["thread-B", "thread", "B", "unrelated"],
      ["thread-B-null-cid", "thread", "B", null],
      ["thread-null", "thread", null, "unrelated"],
      ["thread-empty", "thread", "", "unrelated"],
    ]) {
      const { dbPath, db } = mkBase(`r6b1-${label}`);
      db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)").run(31, ak, streamId, 0, "runtime-request.updated", ts(30), cid, JSON.stringify({ id: "Q", status: "resolved" }));
      // R6 S1: push global head to 4050 so seq 31 is strictly outside the 1,000-seq startup window
      db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)").run(4050, "thread", "filler", 0, "other", ts(40), null, "{}");
      db.close();
      const cold = scanDatabase({ file: dbPath });
      const warm = scanDatabase({ file: dbPath, sinceSeq: 0 });
      assert.equal(cold.updates.A, null, `R6/R7 B1 (${label}): cold scan must quarantine cross-stream resolve outside startup window`);
      assert.equal(warm.updates.A, null, `R6/R7 B1 (${label}): warm scan matches cold scan`);
    }

    // ---- R6 S2 & R7 B3: large-blob stream yields strictly within 160 ms budget and resumes to exact mark ----
    {
      const { dbPath, db } = mkBase("r7b3-bytes");
      db.exec("DELETE FROM orchestration_command_receipts; DELETE FROM orchestration_v2_projection_runtime_requests; BEGIN");
      const insEv = db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)");
      const bigBlob = JSON.stringify({ type: "tool_call", out: "x".repeat(256 * 1024) });
      for (let i = 0; i < 300; i++) {
        insEv.run(100 + i, "thread", "A", 3 + i, "turn-item.updated", ts(25), null, bigBlob);
      }
      db.exec("COMMIT");
      db.close();
      let fps = {};
      let finalRes = null;
      let ticks = 0;
      for (; ticks < 10; ticks++) {
        const r = scanDatabase({ file: dbPath, sinceSeq: 399, fingerprints: fps, deadlineMs: 160 });
        assert.equal(r.ok, true);
        assert.ok(r.stats.ms <= 160, `R7 B3: event-window poll must stay <= 160 ms (got ${r.stats.ms} ms)`);
        Object.assign(fps, r.fingerprints);
        if (r.updates.A) { finalRes = r.updates.A; break; }
      }
      assert.equal(finalRes?.n, 1, `R7 B3: large-blob stream must resume across ticks and produce exact mark (took ${ticks + 1} ticks)`);
    }

    // ---- R5 B2: deferred pending-request status, same-batch resolve+opening, and foreign-opening control ----
    const deferWrap = path.join(tmp, "defer-r5.mjs");
    fs.writeFileSync(deferWrap, `
      import { parentPort, Worker } from "node:worker_threads";
      const inner = new Worker(new URL(${JSON.stringify(new URL("../needs-sql-worker.mjs", import.meta.url).href)}));
      let n = 0;
      inner.on("message", (r) => parentPort.postMessage(r));
      parentPort.on("message", (m) => inner.postMessage({ ...m, deadlineMs: ++n === 2 ? -1 : m.deadlineMs }));
    `);
    for (const [label, setup, priorResolve, wantQuarantined] of [
      ["pending-req-status", (db) => { db.exec("UPDATE orchestration_v2_projection_runtime_requests SET status='pending'"); db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)").run(31, "thread", "A", 3, "runtime-request.updated", ts(31), "mcp:ans", JSON.stringify({ id: "Q", status: "resolved" })); }, false, true],
      ["same-batch-open", (db) => { db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)").run(30, "thread", "A", 3, "runtime-request.updated", ts(30), "mcp:ans", JSON.stringify({ id: "Q", status: "resolved" })); db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)").run(32, "thread", "A", 4, "runtime-request.updated", ts(32), "open", JSON.stringify({ id: "Q", status: "pending" })); }, false, true],
      ["foreign-opening-control", (db) => { db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)").run(32, "project", "B", 0, "runtime-request.updated", ts(32), "open", JSON.stringify({ id: "Q", status: "pending" })); }, true, false],
    ]) {
      const { dbPath, db } = mkBase(`r5b2-${label}`);
      const pFile = path.join(tmp, `r5b2-${label}.json`);
      if (priorResolve) {
        db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)").run(29, "thread", "A", 3, "runtime-request.updated", ts(29), "mcp:ans", JSON.stringify({ id: "Q", status: "resolved" }));
      }
      let svc = createNeeds({ statev2: dbPath, persistFile: pFile, workerUrl: new URL(`file://${deferWrap}`) });
      try {
        assert.equal((await svc.tick()).threads.A?.n, 1, label);
        setup(db);
        await svc.tick();
        assert.equal(Boolean(svc._persisted().liveCardMap.Q?.conflict), wantQuarantined, `R5 B2 (${label}): immediate quarantine flag`);
        db.exec("UPDATE orchestration_v2_projection_threads SET archived_at='2026-12-01'");
        await svc.tick();
      } finally {
        svc.dispose();
      }
      db.exec("DELETE FROM orchestration_events WHERE event_type='runtime-request.updated'; UPDATE orchestration_v2_projection_runtime_requests SET status='resolved'; UPDATE orchestration_v2_projection_threads SET archived_at=NULL");
      svc = createNeeds({ statev2: dbPath, persistFile: pFile });
      try {
        const after = await svc.tick();
        assert.equal(Boolean(after.threads.A), !wantQuarantined, `R5 B2 (${label}): post-unarchive pill state`);
      } finally {
        svc.dispose();
        db.close();
      }
    }

    // ---- R5 B3: 640 independent conflicts stay O(N) on disk (~50 KB, 1 cid each) and reload 640/640 ----
    {
      const { dbPath, db } = mkBase("r5b3");
      db.exec("DELETE FROM orchestration_command_receipts; DELETE FROM orchestration_v2_projection_runtime_requests; BEGIN");
      const insReq = db.prepare("INSERT INTO orchestration_v2_projection_runtime_requests VALUES (?,?,?,?,?,?,?)");
      const insRec = db.prepare("INSERT INTO orchestration_command_receipts VALUES (?,?,?,?,?,?,?)");
      const insEv = db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)");
      for (let i = 0; i < 640; i++) {
        const rid = `req-${i}`, cid = `mcp:${String(i).padStart(36, "0")}`;
        insReq.run(rid, "A", "user_input", "resolved", ts(3), ts(30), JSON.stringify({ answers: { q: "yes" } }));
        insRec.run(cid, "thread", "A", ts(30), 32, "accepted", "runtime-request.respond");
        insEv.run(1000 + i, "thread", "A", 3 + i, "runtime-request.updated", ts(30), cid, JSON.stringify({ id: rid, status: "resolved" }));
      }
      db.exec("COMMIT");
      db.close();
      const pFile = path.join(tmp, "r5b3.json");
      let svc = createNeeds({ statev2: dbPath, persistFile: pFile });
      try {
        assert.equal((await svc.tick()).ok, true);
        assert.equal(svc._persisted().liveCardMap["req-1"]?.cids?.length, 1, "R5 B3: each conflict carries only its own receipt ID");
      } finally {
        svc.dispose();
      }
      assert.ok(fs.statSync(pFile).size < 256 * 1024, "R5 B3: 640 conflicts stay well under 256 KB on disk");
      svc = createNeeds({ statev2: dbPath, persistFile: pFile });
      try {
        const reloaded = Object.values(svc._persisted().liveCardMap).filter((v) => v?.conflict).length;
        assert.equal(reloaded, 640, "R5 B3: all 640 conflicts survive restart");
      } finally {
        svc.dispose();
      }
    }

    // ---- R5 S1: failed save keeps persistedDirty=true and retries cleanly once storage returns ----
    {
      const { dbPath, db } = mkBase("r5s1");
      db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)").run(35, "thread", "A", 3, "runtime-request.updated", ts(35), "mcp:ans", JSON.stringify({ id: "Q", status: "resolved" }));
      db.close();
      const missingDir = path.join(tmp, "missing-dir");
      const pFile = path.join(missingDir, "state.json");
      let svc = createNeeds({ statev2: dbPath, persistFile: pFile });
      try {
        assert.equal((await svc.tick()).ok, true);
        assert.equal(svc._persisted().liveCardMap.Q?.conflict, true);
        fs.mkdirSync(missingDir);
        assert.equal((await svc.tick()).ok, true);
      } finally {
        svc.dispose();
      }
      svc = createNeeds({ statev2: dbPath, persistFile: pFile });
      try {
        assert.equal(svc._persisted().liveCardMap.Q?.conflict, true, "R5 S1: quarantine saved after storage recovers");
      } finally {
        svc.dispose();
      }
    }

    // ---- R8 B1: Pass-3 receipt ambiguity runs cross-thread audit on cold start (unrelated & null cid) ----
    for (const cid of ["unrelated", null]) {
      const { dbPath, db } = mkBase(`r8b1-${String(cid)}`);
      db.prepare("INSERT INTO orchestration_v2_projection_runtime_requests VALUES (?,?,?,?,?,?,?)").run(
        "Q2", "A", "user_input", "resolved", ts(4), ts(30), JSON.stringify({ decision: "cancel" }),
      );
      db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)").run(
        31, "thread", "B", 0, "runtime-request.updated", ts(30), cid, JSON.stringify({ id: "Q2", status: "resolved" }),
      );
      db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)").run(
        4050, "thread", "pad", 0, "other", ts(40), null, "{}",
      );
      db.close();
      const cold = scanDatabase({ file: dbPath });
      const warm = scanDatabase({ file: dbPath, sinceSeq: 0 });
      assert.equal(cold.ok, true);
      assert.equal(warm.ok, true);
      assert.equal(cold.updates.A?.n, 1, `R8 B1 cold (${String(cid)}): quarantining Q2 binds Q -> mcp:ans`);
      assert.equal(warm.updates.A?.n, 1, `R8 B1 warm (${String(cid)}): matches cold`);
    }

    // ---- R8 B2: Empty-string id falls back to requestId in SQL projections (unrelated & null cid) ----
    for (const cid of ["unrelated", null]) {
      const { dbPath, db } = mkBase(`r8b2-${String(cid)}`);
      db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)").run(
        31, "thread", "B", 0, "runtime-request.updated", ts(30), cid, JSON.stringify({ id: "", requestId: "Q", status: "resolved" }),
      );
      db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)").run(
        4050, "thread", "pad", 0, "other", ts(40), null, "{}",
      );
      db.close();
      const cold = scanDatabase({ file: dbPath });
      const warm = scanDatabase({ file: dbPath, sinceSeq: 0 });
      assert.equal(cold.ok, true);
      assert.equal(warm.ok, true);
      assert.equal(cold.updates.A, null, `R8 B2 cold (${String(cid)}): empty id falls back to requestId Q`);
      assert.equal(warm.updates.A, null, `R8 B2 warm (${String(cid)}): matches cold`);
    }

    // ---- R8 B3: Incremental startup burst of 1,200 x 256 KB rows stays within 160 ms per poll ----
    {
      const { dbPath, db } = mkBase("r8b3-startup");
      db.exec("CREATE INDEX idx_win ON orchestration_events(aggregate_kind, stream_id, sequence); DELETE FROM orchestration_command_receipts; DELETE FROM orchestration_v2_projection_runtime_requests; BEGIN");
      const ins = db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)");
      const blob = JSON.stringify({ type: "tool_call", out: "x".repeat(256 * 1024) });
      let seq = 100;
      for (let i = 0; i < 1200; i++, seq++) {
        ins.run(seq, "thread", "A", i + 3, "turn-item.updated", ts(30), null, blob);
      }
      ins.run(seq + 9999, "thread", "pad", 0, "noop", ts(30), null, "{}");
      db.exec("COMMIT");
      db.close();
      let since = 0, fps = {}, done = false, finalCount = null;
      for (let i = 0; i < 18; i++) {
        const t0 = performance.now();
        const r = scanDatabase({ file: dbPath, sinceSeq: since, fingerprints: fps, deadlineMs: 160 });
        const wall = performance.now() - t0;
        assert.equal(r.ok, true);
        assert.ok(r.stats.ms <= 160 && wall <= 220, `R8 B3 poll ${i + 1} exceeded budget: worker=${r.stats.ms}ms wall=${Math.round(wall)}ms`);
        since = r.nextSeq;
        fps = r.fingerprints;
        if (r.stats.evaluated > 0 && Object.hasOwn(r.updates, "A")) {
          done = true;
          finalCount = r.updates.A?.n ?? 0;
          break;
        }
      }
      assert.equal(done, true, "R8 B3: converged within 18 polls");
      assert.equal(finalCount, 1, "R8 B3: preserved Needs you count");
    }

    // ---- R8 B4: Foreign-aggregate 1,100 x 180 KB burst uses resumable cache & converges in <= 5 polls ----
    {
      const { dbPath, db } = mkBase("r8b4-foreign");
      db.exec("CREATE INDEX idx_win ON orchestration_events(aggregate_kind, stream_id, sequence); CREATE INDEX idx_cid ON orchestration_events(command_id, sequence); BEGIN");
      const ins = db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)");
      const blob = JSON.stringify({ id: "foreign", status: "pending", body: "x".repeat(180 * 1024) });
      let seq = 100;
      for (let i = 0; i < 1100; i++, seq++) {
        ins.run(seq, "project", "B", i + 3, "runtime-request.updated", ts(30), `x${String(i).padStart(5, "0")}`, blob);
      }
      ins.run(seq + 9999, "thread", "pad", 0, "noop", ts(30), null, "{}");
      db.exec("COMMIT");
      db.close();
      let since = seq + 9999, fps = {}, done = false, finalCount = null;
      for (let i = 0; i < 5; i++) {
        const t0 = performance.now();
        const r = scanDatabase({ file: dbPath, sinceSeq: since, fingerprints: fps, deadlineMs: 160 });
        const wall = performance.now() - t0;
        assert.equal(r.ok, true);
        assert.ok(r.stats.ms <= 160 && wall <= 220, `R8 B4 poll ${i + 1} exceeded budget: worker=${r.stats.ms}ms wall=${Math.round(wall)}ms`);
        since = r.nextSeq;
        fps = r.fingerprints;
        if (r.stats.evaluated > 0 && Object.hasOwn(r.updates, "A")) {
          done = true;
          finalCount = r.updates.A?.n ?? 0;
          break;
        }
      }
      assert.equal(done, true, "R8 B4: converged within 5 polls");
      assert.equal(finalCount, 1, "R8 B4: preserved Needs you count");
    }

    // ---- R9 B1 & B2: 2,600 x 180 KB matching-command rows & continuous unrelated appends stay <= 160 ms ----
    for (const variant of ["same", "moving"]) {
      const { dbPath, db } = mkBase(`r9-${variant}`);
      db.exec("CREATE INDEX idx_win ON orchestration_events(aggregate_kind, stream_id, sequence); CREATE INDEX idx_cid ON orchestration_events(command_id, sequence); BEGIN");
      if (variant === "same") db.exec("UPDATE orchestration_command_receipts SET result_sequence = 8000");
      const ins = db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)");
      const blob = JSON.stringify({ id: "neighbor", status: "pending", details: "x".repeat(180 * 1024) });
      for (let i = 0; i < 2600; i++) {
        ins.run(100 + i, "thread", "other", i, "runtime-request.updated", ts(30), variant === "same" ? "mcp:ans" : `x${i}`, blob);
      }
      ins.run(20000, "thread", "pad", 0, "noop", ts(35), null, "{}");
      db.exec("COMMIT");
      let since = 20000, worst = 0, count = null, evals = 0, polls = 0;
      for (let i = 0; i < 22; i++) {
        const r = scanDatabase({ file: dbPath, sinceSeq: since, deadlineMs: 160 });
        assert.equal(r.ok, true);
        polls++;
        worst = Math.max(worst, r.stats.ms);
        since = r.nextSeq;
        if (Object.hasOwn(r.updates, "A") && r.stats.evaluated) {
          count = r.updates.A?.n ?? 0;
          evals++;
          if (evals === 2) break;
        }
        if (variant === "moving" && i < 12) {
          ins.run(20001 + i, "thread", "pad", 1 + i, "noop", ts(35), null, "{}");
        }
      }
      db.close();
      assert.ok(worst <= 160, `R9 (${variant}): worst poll ${worst}ms exceeded 160ms`);
      assert.equal(count, 1, `R9 (${variant}): preserved 1-item mark`);
      assert.equal(evals, 2, `R9 (${variant}): converged twice`);
      if (variant === "moving") assert.ok(polls <= 12, `R9 (moving): converged in ${polls} polls while appends continued`);
    }

    // ---- R9 B3: Cold replay persists cross-thread null-cid alias quarantine even while pill is OFF ----
    for (const sinceSeq of [null, 0]) {
      const { dbPath, db } = mkBase(`r9b3-${String(sinceSeq)}`);
      db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?,?,?,?,?,?,?,?)").run(
        "new", "A", null, "nn", "user", ts(55), ts(55), JSON.stringify({ createdBy: "user", text: "ack" }),
      );
      db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)").run(
        31, "thread", "B", 0, "runtime-request.updated", ts(30), null, JSON.stringify({ id: "", requestId: "Q", status: "resolved" }),
      );
      db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)").run(
        4050, "thread", "pad", 0, "other", ts(60), null, "{}",
      );
      db.close();
      const r = scanDatabase({ file: dbPath, sinceSeq });
      const st = {};
      foldObservationsInto(st, { ...r, eligibleIds: new Set(r.eligibleIds) });
      assert.equal(r.ok, true);
      assert.equal(r.updates.A, null, `R9 B3 (${String(sinceSeq)}): newer user msg keeps pill OFF`);
      assert.equal(Boolean(st.liveCardMap.Q?.conflict), true, `R9 B3 (${String(sinceSeq)}): conflict persisted even while pill OFF`);
    }

    // ---- R9 B4: Snooze expiry invalidates fingerprint on the first post-expiry warm poll ----
    {
      const { dbPath, db } = mkBase("r9b4-snooze");
      const realNow = Date.now;
      const baseNow = realNow();
      db.prepare("UPDATE orchestration_v2_projection_threads SET payload_json = ?").run(
        JSON.stringify({ snoozedAt: ts(45), snoozedUntil: new Date(baseNow + 1000).toISOString() }),
      );
      try {
        const first = scanDatabase({ file: dbPath });
        assert.equal(first.updates.A?.shelf, "snoozed");
        assert.equal(first.updates.A?.countsOnHidden, false);
        Date.now = () => realNow() + 2000;
        const warm = scanDatabase({ file: dbPath, sinceSeq: first.nextSeq, fingerprints: first.fingerprints });
        const fresh = scanDatabase({ file: dbPath, sinceSeq: first.nextSeq });
        assert.equal(warm.updates.A?.shelf, "main", "R9 B4: warm poll transitions expired snooze to main");
        assert.equal(warm.updates.A?.countsOnHidden, true, "R9 B4: warm poll updates countsOnHidden");
        assert.equal(warm.updates.A?.shelf, fresh.updates.A?.shelf);
        assert.equal(warm.updates.A?.countsOnHidden, fresh.updates.A?.countsOnHidden);
      } finally {
        Date.now = realNow;
        db.close();
      }
    }

    // ---- R9 B5: CommonMark 1..3 spaces + tab indented code block is ignored by parseNeedsFooter ----
    for (const indent of ["    ", "\t", " \t", "  \t", "   \t"]) {
      const indented = FOOTER_ITEMS(1).split("\n").map((l, idx) => (idx > 1 ? indent + l : l)).join("\n");
      const parsed = parseNeedsFooter(indented);
      assert.equal(parsed.kind, "none", `R9 B5: indent ${JSON.stringify(indent)} must not light pill`);
    }

    // ---- R10 B1: Cold start audits resolved-request conflicts even on clear-footer threads ----
    for (const [kind, stream, cid] of [["thread", "B", null], ["project", "B", "bad"]]) {
      for (const since of [null, 0]) {
        const { dbPath, db } = mkBase(`r10b1-${kind}-${String(since)}`);
        db.prepare("UPDATE orchestration_v2_projection_messages SET payload_json = ? WHERE message_id = 'm'").run(JSON.stringify({ text: FOOTER_CLEAR }));
        db.prepare("UPDATE orchestration_events SET payload_json = ? WHERE sequence = 12").run(JSON.stringify({ id: "m", role: "assistant", text: FOOTER_CLEAR }));
        db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)").run(
          31, kind, stream, 0, "runtime-request.updated", ts(30), cid, JSON.stringify({ id: "", requestId: "Q", status: "resolved" }),
        );
        db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)").run(
          4050, "thread", "pad", 0, "other", ts(60), null, "{}",
        );
        db.close();
        const save = path.join(tmp, `r10b1-${kind}-${String(since)}.json`);
        if (since !== null) fs.writeFileSync(save, JSON.stringify({ lastSeq: since }));
        let svc = createNeeds({ statev2: dbPath, persistFile: save });
        try {
          const snap = await svc.tick();
          assert.equal(Boolean(snap.threads.A), false, `R10 B1 (${kind}/${String(since)}): clear footer stays OFF`);
        } finally {
          svc.dispose();
        }
        svc = createNeeds({ statev2: dbPath, persistFile: save });
        try {
          assert.equal(Boolean(svc._persisted().liveCardMap.Q?.conflict), true, `R10 B1 (${kind}/${String(since)}): quarantine survives reload`);
        } finally {
          svc.dispose();
        }
      }
    }

    // ---- R10 B2: Running hyphenated skill command (/model-review) clears pill just like /review ----
    for (const cmd of ["/review", "/model-review"]) {
      const { dbPath, db } = mkBase(`r10b2-${cmd.slice(1)}`);
      db.prepare("INSERT INTO orchestration_v2_projection_runs VALUES (?,?,?,?,?,?,?)").run("r2", "A", 2, "running", ts(48), null, JSON.stringify({ userMessageId: "u2" }));
      db.prepare("INSERT INTO orchestration_v2_projection_run_attempts VALUES (?,?,?,?,?)").run("r2:attempt:1", "A", "r2", 1, JSON.stringify({ startedAt: ts(50) }));
      db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?,?,?,?,?,?,?,?)").run("u2", "A", "r2", "node:u2", "user", ts(48), ts(48), JSON.stringify({ text: cmd, createdBy: "user", creationSource: "web" }));
      db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)").run(48, "thread", "A", 3, "message.updated", ts(48), "user", JSON.stringify({ id: "u2", role: "user", text: cmd }));
      db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)").run(50, "thread", "A", 4, "run.updated", ts(50), "start", JSON.stringify({ id: "r2", status: "running", activeAttemptId: "r2:attempt:1", startedAt: ts(50) }));
      db.close();
      const r = scanDatabase({ file: dbPath });
      assert.equal(r.ok, true);
      assert.equal(r.updates.A, null, `R10 B2 (${cmd}): running skill command clears pill`);
    }

    // ---- R10 B3: Snooze expiry updates shelf & countsOnHidden on first post-expiry poll even after 4,200 appends ----
    {
      const { dbPath, db } = mkBase("r10b3-snooze");
      const svc = createNeeds({ statev2: dbPath, deadlineMs: 160 });
      try {
        const until = Date.now() + 250;
        db.prepare("UPDATE orchestration_v2_projection_threads SET payload_json = ? WHERE thread_id = 'A'").run(
          JSON.stringify({ snoozedAt: ts(35), snoozedUntil: new Date(until).toISOString() }),
        );
        const before = await svc.tick();
        assert.equal(before.threads.A?.shelf, "snoozed");
        assert.equal(before.threads.A?.countsOnHidden, false);
        db.exec("BEGIN");
        const ins = db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)");
        for (let i = 0; i < 4200; i++) ins.run(100 + i, "thread", "other", i, "other", ts(51), null, "{}");
        db.exec("COMMIT");
        await new Promise((r) => setTimeout(r, Math.max(0, until - Date.now() + 25)));
        const after = (await svc.tick()).threads.A;
        assert.equal(after?.shelf, "main", "R10 B3: shelf flips to main on first post-expiry poll");
        assert.equal(after?.countsOnHidden, true, "R10 B3: countsOnHidden flips to true on first post-expiry poll");
      } finally {
        svc.dispose();
        db.close();
      }
    }

    // ---- R10 B4: Same-thread streaming tool_call appends converge while appends continue ----
    {
      const { dbPath, db } = mkBase("r10b4-moving");
      db.exec("CREATE INDEX idx_win ON orchestration_events(aggregate_kind, stream_id, sequence); DELETE FROM orchestration_v2_projection_runtime_requests; DELETE FROM orchestration_command_receipts; BEGIN");
      db.prepare("INSERT INTO orchestration_v2_projection_runs VALUES (?,?,?,?,?,?,?)").run("agent-run", "A", 2, "running", ts(21), null, "{}");
      db.prepare("INSERT INTO orchestration_v2_projection_run_attempts VALUES (?,?,?,?,?)").run("agent-run:attempt:1", "A", "agent-run", 1, JSON.stringify({ startedAt: ts(22) }));
      const ins = db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)");
      const blob = JSON.stringify({ type: "tool_call", out: "x".repeat(160 * 1024) });
      for (let i = 0; i < 2400; i++) ins.run(100 + i, "thread", "A", 3 + i, "turn-item.updated", ts(51), null, blob);
      db.exec("COMMIT");
      let since = 2499, fps = {}, p = {}, movingHits = 0, worst = 0;
      for (let i = 0; i < 18; i++) {
        ins.run(2500 + i, "thread", "A", 2403 + i, "turn-item.updated", ts(51), null, JSON.stringify({ type: "tool_call", out: "x" }));
        const r = scanDatabase({ file: dbPath, sinceSeq: since, persisted: p, fingerprints: fps, deadlineMs: 160 });
        assert.equal(r.ok, true);
        since = r.nextSeq; fps = r.fingerprints;
        foldObservationsInto(p, { ...r, eligibleIds: new Set(r.eligibleIds) });
        worst = Math.max(worst, r.stats.ms);
        if (r.updates.A?.n === 1) movingHits++;
      }
      db.close();
      assert.ok(movingHits >= 1, `R10 B4: must converge while same-thread appends continue (hits=${movingHits})`);
      assert.ok(worst <= 160, `R10 B4: worst poll ${worst}ms exceeded 160ms`);
    }

    // ---- R10 B5: 1,400 x 80 KB assistant replies stay <= 160 ms per poll and converge ----
    {
      const { dbPath, db } = mkBase("r10b5-history");
      db.exec("BEGIN");
      const insRun = db.prepare("INSERT INTO orchestration_v2_projection_runs VALUES (?,?,?,?,?,?,?)");
      const insMsg = db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?,?,?,?,?,?,?,?)");
      const body = JSON.stringify({ text: "word ".repeat(16384) });
      for (let i = 0; i < 1400; i++) {
        insRun.run(`old${i}`, "A", i + 2, "completed", ts(50 + i * 2), ts(51 + i * 2), "{}");
        insMsg.run(`reply${i}`, "A", `old${i}`, `n${i}`, "assistant", ts(50 + i * 2), ts(51 + i * 2), body);
      }
      db.exec("COMMIT");
      db.close();
      let worst = 0, marked = false;
      for (let i = 0; i < 12; i++) {
        const r = scanDatabase({ file: dbPath, sinceSeq: 20, deadlineMs: 160 });
        assert.equal(r.ok, true);
        worst = Math.max(worst, r.stats.ms);
        if (r.updates.A?.n === 1) { marked = true; break; }
      }
      assert.ok(worst <= 160, `R10 B5: worst poll ${worst}ms exceeded 160ms`);
      assert.equal(marked, true, "R10 B5: converged to 1-item mark");
    }

    // ---- R10 B6 & B7: Setext heading underline, HTML comment, nested <details> divider, inline `<details>`, & delimiter width ----
    {
      const foot = "---\n\n| Don't settle yet | Paused | 1/2 |\n|---|---|--:|\n| Needs you | **1. Choose** | |";
      assert.equal(parseNeedsFooter(`Release checklist\n${foot}`).kind, "none", "R10 B6: Setext H2 underline must not start footer");
      assert.equal(parseNeedsFooter(`Option A | Option B\n${foot}`).kind, "none", "R10 B6: Setext H2 underline after paragraph with pipe must not start footer");
      assert.equal(parseNeedsFooter(`<span>Title</span>\n${foot}`).kind, "none", "R10 B6: Setext H2 underline after inline HTML paragraph must not start footer");
      assert.equal(parseNeedsFooter(`<!--\n${foot}\n-->`).kind, "none", "R10 B6: HTML comment must not light pill");
      assert.equal(parseNeedsFooter(`${foot}\n\n<details><summary>Notes</summary>\n\n---\n\nNotes\n\n</details>`).kind, "items", "R10 B6: divider inside <details> must not hide genuine footer");
      assert.equal(parseNeedsFooter(`Fixed the \`<details>\` bug.\n\n${foot}`).kind, "items", "R10 B6: inline backtick <details> in body must not hide genuine footer");
      assert.equal(parseNeedsFooter(foot.replace("|---|---|--:|", "|---|---|")).kind, "none", "R10 B7: mismatched delimiter width must stay OFF");
      const madeThenNeeds = "---\n\n| Don't settle yet | Paused | 1/2 |\n|---|---|--:|\n| Done | ~~Build~~ | Opus |\n\n<details><summary><span itemprop=\"made\">Made so far</span> · 1 item</summary>\n\n| Page | [Doc](https://example.com) | 30 Nov |\n|---|---|--:|\n\n</details>\n\n<details><summary>Needs you · 1 item</summary>\n\n| Needs you | **1. Confirm** | |\n|---|---|--:|\n\n</details>";
      assert.equal(parseNeedsFooter(madeThenNeeds).n, 1, "Footer Needs you fold after Made so far fold must parse");

      // ---- R11 B2 & B3: list-contained example, <pre>, commented </details>, discussion verdict & one-line closed fold ----
      const clearFoot = "---\n\n| Don't settle yet | Status | Steps |\n|---|---|--:|\n| Done | done | |";
      const fold = "<details><summary>Needs you</summary>\n\n|Item|Action|\n|-|-|\n|1.|Choose A|\n\n</details>";
      assert.equal(parseNeedsFooter(`- Example footer\n\n${foot.split("\n").map((x) => (x ? `  ${x}` : x)).join("\n")}`).kind, "none", "R11 B2: list-contained example must stay none");
      assert.equal(parseNeedsFooter(`- Example\n\n${foot.split("\n").map((x) => (x ? `  ${x}` : x)).join("\n")}\n\n${clearFoot}`).kind, "clear", "R11 B2: real footer after list-contained example parses cleanly");
      assert.equal(parseNeedsFooter(`<pre>\n${foot}\n</pre>`).kind, "none", "R11 B2: <pre> block must stay none");
      assert.equal(parseNeedsFooter(`<details><summary>Notes</summary><!-- </details> -->\n\n${foot}\n\n</details>`).kind, "none", "R11 B2: commented </details> must not prematurely close disclosure");
      assert.equal(parseNeedsFooter(foot.replace("Don't settle yet", "Why does the app say Don’t settle yet?")).kind, "none", "R11 B2: discussion question containing verdict phrase must stay none");
      assert.equal(parseNeedsFooter(`${clearFoot}\n\n<details><summary>Notes</summary></details>\n\n${fold}`).n, 1, "R11 B3: one-line closed disclosure before Needs you fold must not hide it");
    }

    // ---- R11 B1: message.updated omitting `role` resolves projected assistant role & survives pruning ----
    {
      const dbPath = path.join(tmp, "r11b1-role.sqlite");
      const pFile = path.join(tmp, "r11b1-role.json");
      const db = new DatabaseSync(dbPath);
      db.exec(BASE_SCHEMA);
      db.prepare("INSERT INTO orchestration_v2_projection_threads VALUES (?,?,?,?,?,?,?,?)")
        .run("tb1", "p1", "Omitted role", ts(0), ts(11), null, null, "{}");
      db.prepare("INSERT INTO orchestration_v2_projection_runs VALUES (?,?,?,?,?,?,?)")
        .run("tb1:r1", "tb1", 1, "running", ts(0), null, "{}");
      db.prepare("INSERT INTO orchestration_v2_projection_run_attempts VALUES (?,?,?,?,?)")
        .run("tb1:r1:attempt:1", "tb1", "tb1:r1", 1, JSON.stringify({ startedAt: ts(1) }));
      db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?,?,?,?,?,?,?,?)")
        .run("tb1:m1", "tb1", "tb1:r1", "n1", "assistant", ts(10), ts(11), JSON.stringify({ text: "Draft 2" }));
      db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)")
        .run(10, "thread", "tb1", 1, "message.updated", ts(10), "cmd1", JSON.stringify({ messageId: "tb1:m1", text: "Draft 1" }));
      db.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)")
        .run(11, "thread", "tb1", 2, "message.updated", ts(11), "cmd2", JSON.stringify({ messageId: "tb1:m1", text: "Draft 2" }));
      db.close();
      let svc = createNeeds({ statev2: dbPath, persistFile: pFile });
      try {
        assert.equal((await svc.tick()).ok, true);
        const finalText = FOOTER_ITEMS(2);
        const db2 = new DatabaseSync(dbPath);
        db2.prepare("UPDATE orchestration_v2_projection_threads SET updated_at = ? WHERE thread_id = ?").run(ts(15), "tb1");
        db2.prepare("UPDATE orchestration_v2_projection_runs SET status = 'completed', completed_at = ? WHERE run_id = ?").run(ts(15), "tb1:r1");
        db2.prepare("UPDATE orchestration_v2_projection_messages SET updated_at = ?, payload_json = ? WHERE message_id = ?").run(ts(13), JSON.stringify({ text: finalText }), "tb1:m1");
        db2.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?,?,?,?,?,?,?,?)")
          .run("tb1:u1", "tb1", "tb1:r1", "n2", "user", ts(12), ts(12), JSON.stringify({ createdBy: "user", creationSource: "web", text: "steer" }));
        db2.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)")
          .run(12, "thread", "tb1", 3, "message.updated", ts(12), "cmd3", JSON.stringify({ id: "tb1:u1", text: "steer" }));
        db2.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)")
          .run(13, "thread", "tb1", 4, "message.updated", ts(13), "cmd4", JSON.stringify({ messageId: "tb1:m1", text: finalText }));
        db2.prepare("INSERT INTO orchestration_events VALUES (?,?,?,?,?,?,?,?)")
          .run(15, "thread", "tb1", 5, "run.updated", ts(15), "cmd5", JSON.stringify({ id: "tb1:r1", status: "completed" }));
        db2.close();
        const p2 = await svc.tick();
        assert.equal(p2.threads.tb1?.n, 2, "R11 B1: before pruning count is 2");
        assert.equal(svc._persisted().finalWrites["tb1:m1"]?.seq, 13, "R11 B1: persisted finalWrite seq 13 even without event role");
      } finally {
        svc.dispose();
      }
      const db3 = new DatabaseSync(dbPath);
      db3.exec("DELETE FROM orchestration_events");
      db3.close();
      svc = createNeeds({ statev2: dbPath, persistFile: pFile });
      try {
        const p3 = await svc.tick();
        assert.equal(p3.threads.tb1?.n, 2, "R11 B1: after pruning + restart count stays 2");
      } finally {
        svc.dispose();
      }
    }

    // ---- R11 B5: 1,400 x 80 KB replies containing verdict keywords + table lines stay <= 160 ms per poll ----
    {
      const { dbPath, db } = mkBase("r11b5-adv-history");
      db.exec("BEGIN");
      const insRun = db.prepare("INSERT INTO orchestration_v2_projection_runs VALUES (?,?,?,?,?,?,?)");
      const insMsg = db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?,?,?,?,?,?,?,?)");
      const body = JSON.stringify({ text: "Why does it say Don't settle yet?\n\n---\n\n" + "| Data | Item |\n".repeat(5200) });
      for (let i = 0; i < 1400; i++) {
        insRun.run(`adv${i}`, "A", i + 2, "completed", ts(50 + i * 2), ts(51 + i * 2), "{}");
        insMsg.run(`am${i}`, "A", `adv${i}`, `n${i}`, "assistant", ts(50 + i * 2), ts(51 + i * 2), body);
      }
      db.exec("COMMIT");
      db.close();
      let worst = 0, marked = false;
      for (let i = 0; i < 60; i++) {
        const r = scanDatabase({ file: dbPath, sinceSeq: 20, deadlineMs: 160 });
        assert.equal(r.ok, true);
        worst = Math.max(worst, r.stats.ms);
        if (r.updates.A?.n === 1) { marked = true; break; }
      }
      assert.ok(worst <= 160, `R11 B5: worst poll ${worst}ms exceeded 160ms`);
      assert.equal(marked, true, "R11 B5: converged to 1-item mark");
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
