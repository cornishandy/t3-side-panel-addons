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
  E, R, resolve, step, mark, order,
  parseNeedsFooter, resolveCardAuthorship, hasRealCardAnswer, evaluateThread,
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
