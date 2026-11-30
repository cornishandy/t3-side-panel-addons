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
  E, R, resolve, step, fold, mark, order, trimExactPrefix, ThreadBudgetError,
  parseNeedsFooter, resolveCardAuthorship, hasRealCardAnswer, evaluateThread,
  sha16, pickLastAssistantMessage,
} from "../needs-core.mjs";
import { scanDatabase } from "../needs-sql-worker.mjs";
import { createNeeds } from "../needs.mjs";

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

    // T3: settled BEFORE Needs you finished (countsOnHidden=true); T4: settled AFTER (countsOnHidden=false)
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
    assert.equal(s1.threads.t4?.n, 1);
    assert.equal(s1.threads.t4?.countsOnHidden, false, "settled AFTER finish does not count on header");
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
    svc2.dispose();
    svc2 = null;

    // Also test GET /needs via server.mjs (refuses without Origin, answers cleanly with T3 Origin)
    const dir = path.join(tmp, "srv");
    fs.mkdirSync(path.join(dir, "public"), { recursive: true });
    for (const f of ["server.mjs", "lib.mjs", "history.mjs", "burn.mjs", "burn-core.mjs", "burn-sql-worker.mjs", "needs.mjs", "needs-core.mjs", "needs-sql-worker.mjs", "fonts.json", "payload.mjs", "private-file.mjs"]) {
      fs.copyFileSync(path.join(SRC, f), path.join(dir, f));
    }
    fs.writeFileSync(path.join(dir, "public/extras.js"), "void 0;");
    fs.writeFileSync(path.join(dir, "public/extras.css"), "html{}");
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
      const req = (hdrs = {}) => new Promise((resolve, reject) => {
        const r = http.request({ host: "127.0.0.1", port, path: "/needs", headers: { Host: `127.0.0.1:${port}`, ...hdrs } }, (res) => {
          let body = "";
          res.on("data", (d) => (body += d));
          res.on("end", () => resolve({ status: res.statusCode, body }));
        });
        r.on("error", reject);
        r.end();
      });
      const noOrigin = await req({});
      assert.equal(noOrigin.status, 403);
      const okRes = await req({ Origin: "t3code://app" });
      assert.equal(okRes.status, 200);
      const j = JSON.parse(okRes.body);
      assert.equal(j.ok, true);
      assert.equal(j.threads.t1?.n, 2);
      assert.equal(j.threads.t2, undefined);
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

    // Verify user text was NOT hashed into finalWrites, while actionSeqs kept tb1:u1 seq 12
    const saved = JSON.parse(fs.readFileSync(persistFile, "utf8"));
    assert.equal(saved.finalWrites["tb1:u1"], undefined, "user messages must never be hashed into finalWrites");
    assert.equal(saved.actionSeqs["tb1:u1"]?.seq, 12, "user action seq persisted without text");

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
    svc = createNeeds({ statev2: dbPath, timeoutMs: 2500, deadlineMs: 1800 });
    const snap = await svc.tick();
    const dt = Date.now() - t0;
    assert.equal(snap.ok, true, `must succeed without timeout (took ${dt} ms)`);
    assert.ok(dt < 1200, `300-action thread + neighbor should finish well under 1.2 s (took ${dt} ms)`);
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
