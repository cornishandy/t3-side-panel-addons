import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { DatabaseSync } from "node:sqlite";
import { scanThreadTimes, resetThreadTimesCache } from "../thread-times-sql-worker.mjs";
import { createThreadTimes } from "../thread-times.mjs";

const src = fs.readFileSync(new URL("../public/extras.js", import.meta.url), "utf8");
const sandbox = { window: { __T3X_TEST__: {} } };
vm.runInNewContext(src, sandbox);
const C = sandbox.window.__T3X_TEST__.core;

function makeDb(dir) {
  const file = path.join(dir, "statev2.sqlite");
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE orchestration_v2_projection_threads (
      thread_id TEXT PRIMARY KEY,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      archived_at TEXT,
      deleted_at TEXT,
      payload_json TEXT NOT NULL
    );
    CREATE TABLE orchestration_v2_projection_messages (
      message_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      role TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      payload_json TEXT NOT NULL
    );
    CREATE INDEX orchestration_v2_projection_messages_thread_created_idx
      ON orchestration_v2_projection_messages(thread_id, created_at, message_id);
  `);
  return { file, db };
}

test("scanThreadTimes returns last real message timestamp, skips housekeeping, includes grouped threads, excludes archived/deleted/ungrouped subagents", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t3x-tt-"));
  try {
    const { file, db } = makeDb(dir);
    const insT = db.prepare(`INSERT INTO orchestration_v2_projection_threads VALUES (?, ?, ?, ?, ?, ?)`);
    const insM = db.prepare(`INSERT INTO orchestration_v2_projection_messages VALUES (?, ?, ?, ?, ?, ?)`);

    // 1. Active thread whose latest message is idleCompaction housekeeping -> should use prior assistant message
    insT.run("t-active", "2026-12-01T10:00:00.000Z", "2026-12-13T05:00:00.000Z", null, null, JSON.stringify({ title: "SECRET TITLE" }));
    insM.run("m1", "t-active", "user", "2026-12-12T10:00:00.000Z", "2026-12-12T10:00:00.000Z", JSON.stringify({ text: "hello" }));
    insM.run("m2", "t-active", "assistant", "2026-12-12T10:01:00.000Z", "2026-12-12T10:04:00.000Z", JSON.stringify({ text: "SECRET REPLY" }));
    insM.run("m3", "t-active", "user", "2026-12-13T04:55:00.000Z", "2026-12-13T04:55:00.000Z", JSON.stringify({ idleCompaction: true }));

    // 2. Settled + snoozed thread: last message 6 days ago, settled 5 min ago, snoozed until tomorrow
    insT.run("t-settled", "2026-12-01T10:00:00.000Z", "2026-12-13T05:15:00.000Z", null, null, JSON.stringify({
      settledAt: "2026-12-13T05:15:00.000Z",
      snoozedUntil: "2026-12-14T05:15:00.000Z",
    }));
    insM.run("m4", "t-settled", "assistant", "2026-12-07T12:00:00.000Z", "2026-12-07T12:02:00.000Z", JSON.stringify({ text: "done" }));

    // 3. Empty thread (no messages) -> falls back to created_at
    insT.run("t-empty", "2026-12-13T03:00:00.000Z", "2026-12-13T03:00:00.000Z", null, null, JSON.stringify({}));

    // 4. Grouped thread with subagent lineage -> still included because group.id is set
    insT.run("t-grouped", "2026-12-10T01:00:00.000Z", "2026-12-13T02:00:00.000Z", null, null, JSON.stringify({ group: { id: "g1" }, lineage: { relationshipToParent: "subagent" } }));
    insM.run("m5", "t-grouped", "user", "2026-12-13T02:00:00.000Z", "2026-12-13T02:00:00.000Z", JSON.stringify({ text: "hi" }));

    // 5. Ungrouped subagent, archived, deleted, unsafe id -> all excluded
    insT.run("t-sub", "2026-12-13T01:00:00.000Z", "2026-12-13T01:00:00.000Z", null, null, JSON.stringify({ lineage: { relationshipToParent: "subagent" } }));
    insT.run("t-arch", "2026-12-13T01:00:00.000Z", "2026-12-13T01:00:00.000Z", "2026-12-13T02:00:00.000Z", null, JSON.stringify({}));
    insT.run("t-del", "2026-12-13T01:00:00.000Z", "2026-12-13T01:00:00.000Z", null, "2026-12-13T02:00:00.000Z", JSON.stringify({}));
    insT.run("bad/id space", "2026-12-13T01:00:00.000Z", "2026-12-13T01:00:00.000Z", null, null, JSON.stringify({}));
    db.close();

    const res = scanThreadTimes({ statev2: file, nowMs: Date.parse("2026-12-13T05:20:00.000Z") });
    assert.equal(res.ok, true);
    assert.deepEqual(Object.keys(res.threads).sort(), ["t-active", "t-empty", "t-grouped", "t-settled"]);
    assert.equal(res.threads["t-active"].at, Date.parse("2026-12-12T10:04:00.000Z"));
    // ageAt matches T3 sidebar age: latest user message updated_at (m3) if present, else thread updated_at
    assert.equal(res.threads["t-active"].ageAt, Date.parse("2026-12-13T04:55:00.000Z"));
    assert.equal("settledAt" in res.threads["t-active"], false);
    assert.equal("snoozedUntil" in res.threads["t-active"], false);
    assert.equal(res.threads["t-settled"].at, Date.parse("2026-12-07T12:02:00.000Z"));
    assert.equal(res.threads["t-settled"].ageAt, Date.parse("2026-12-13T05:15:00.000Z"));
    assert.equal(res.threads["t-settled"].settledAt, Date.parse("2026-12-13T05:15:00.000Z"));
    assert.equal(res.threads["t-settled"].snoozedUntil, Date.parse("2026-12-14T05:15:00.000Z"));
    assert.equal(res.threads["t-empty"].at, Date.parse("2026-12-13T03:00:00.000Z"));
    assert.equal(res.threads["t-empty"].ageAt, Date.parse("2026-12-13T03:00:00.000Z"));
    assert.equal(res.threads["t-grouped"].at, Date.parse("2026-12-13T02:00:00.000Z"));
    assert.equal(res.threads["t-grouped"].ageAt, Date.parse("2026-12-13T02:00:00.000Z"));
    // Privacy: zero titles or message bodies in serialized output
    const raw = JSON.stringify(res);
    assert.equal(raw.includes("SECRET"), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("scanThreadTimes incremental cache only queries threads whose updated_at changed and evicts archived/replaced DBs", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t3x-tt-inc-"));
  resetThreadTimesCache();
  try {
    const { file, db } = makeDb(dir);
    db.prepare(`INSERT INTO orchestration_v2_projection_threads VALUES (?, ?, ?, ?, ?, ?)`).run(
      "t-1", "2026-12-13T01:00:00.000Z", "2026-12-13T02:00:00.000Z", null, null, "{}",
    );
    db.prepare(`INSERT INTO orchestration_v2_projection_threads VALUES (?, ?, ?, ?, ?, ?)`).run(
      "t-2", "2026-12-13T01:00:00.000Z", "2026-12-13T03:00:00.000Z", null, null, "{}",
    );
    db.prepare(`INSERT INTO orchestration_v2_projection_messages VALUES (?, ?, ?, ?, ?, ?)`).run(
      "m-1", "t-1", "user", "2026-12-13T02:00:00.000Z", "2026-12-13T02:00:00.000Z", "{}",
    );
    db.prepare(`INSERT INTO orchestration_v2_projection_messages VALUES (?, ?, ?, ?, ?, ?)`).run(
      "m-2", "t-2", "assistant", "2026-12-13T03:00:00.000Z", "2026-12-13T03:00:00.000Z", "{}",
    );
    db.close();

    // Tick 1 (cold): queries both threads
    const r1 = scanThreadTimes({ statev2: file, useCache: true });
    assert.equal(r1.ok, true);
    assert.equal(r1.stats.queried, 2);
    assert.equal(r1.stats.cached, 0);

    // Tick 2 (unchanged): 0 message queries, 2 cache hits
    const r2 = scanThreadTimes({ statev2: file, useCache: true });
    assert.equal(r2.ok, true);
    assert.equal(r2.stats.queried, 0);
    assert.equal(r2.stats.cached, 2);

    // Tick 3: update t-1 updated_at + message, archive t-2 -> queries ONLY t-1, evicts t-2
    const db2 = new DatabaseSync(file);
    db2.prepare(`UPDATE orchestration_v2_projection_threads SET updated_at = ? WHERE thread_id = ?`).run(
      "2026-12-13T04:00:00.000Z", "t-1",
    );
    db2.prepare(`INSERT INTO orchestration_v2_projection_messages VALUES (?, ?, ?, ?, ?, ?)`).run(
      "m-3", "t-1", "assistant", "2026-12-13T04:00:00.000Z", "2026-12-13T04:00:00.000Z", "{}",
    );
    db2.prepare(`UPDATE orchestration_v2_projection_threads SET archived_at = ? WHERE thread_id = ?`).run(
      "2026-12-13T04:01:00.000Z", "t-2",
    );
    db2.close();

    const r3 = scanThreadTimes({ statev2: file, useCache: true });
    assert.equal(r3.ok, true);
    assert.deepEqual(Object.keys(r3.threads), ["t-1"]);
    assert.equal(r3.threads["t-1"].at, Date.parse("2026-12-13T04:00:00.000Z"));
    assert.equal(r3.threads["t-1"].ageAt, Date.parse("2026-12-13T02:00:00.000Z"));
    assert.equal(r3.stats.queried, 1);
    assert.equal(r3.stats.cached, 0);

    // Replacing the DB file at the same path (new inode) automatically resets the cache
    const alt = path.join(dir, "fresh.sqlite");
    const db3 = new DatabaseSync(alt);
    db3.exec(`
      CREATE TABLE orchestration_v2_projection_threads (
        thread_id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        archived_at TEXT, deleted_at TEXT, payload_json TEXT NOT NULL
      );
      CREATE TABLE orchestration_v2_projection_messages (
        message_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, role TEXT NOT NULL,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL, payload_json TEXT NOT NULL
      );
    `);
    db3.prepare(`INSERT INTO orchestration_v2_projection_threads VALUES (?, ?, ?, ?, ?, ?)`).run(
      "t-1", "2026-12-13T01:00:00.000Z", "2026-12-13T04:00:00.000Z", null, null, "{}",
    );
    db3.prepare(`INSERT INTO orchestration_v2_projection_messages VALUES (?, ?, ?, ?, ?, ?)`).run(
      "m-new", "t-1", "user", "2026-12-13T03:30:00.000Z", "2026-12-13T03:30:00.000Z", "{}",
    );
    db3.close();
    fs.renameSync(alt, file);

    const r4 = scanThreadTimes({ statev2: file, useCache: true });
    assert.equal(r4.ok, true);
    assert.equal(r4.stats.queried, 1);
    assert.equal(r4.threads["t-1"].at, Date.parse("2026-12-13T03:30:00.000Z"));
  } finally {
    resetThreadTimesCache();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("createThreadTimes worker service ticks and returns snapshot", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t3x-tts-"));
  let svc = null;
  try {
    const { file, db } = makeDb(dir);
    db.prepare(`INSERT INTO orchestration_v2_projection_threads VALUES (?, ?, ?, ?, ?, ?)`).run(
      "t-1", "2026-12-13T04:00:00.000Z", "2026-12-13T05:00:00.000Z", null, null, "{}",
    );
    db.prepare(`INSERT INTO orchestration_v2_projection_messages VALUES (?, ?, ?, ?, ?, ?)`).run(
      "m-1", "t-1", "assistant", "2026-12-13T05:00:00.000Z", "2026-12-13T05:01:00.000Z", "{}",
    );
    db.close();

    svc = createThreadTimes({
      statev2: file,
      getLocalEnvironmentId: () => "env-local",
      now: () => Date.parse("2026-12-13T05:15:00.000Z"),
    });
    const snap = await svc.tick();
    assert.equal(snap.ok, true);
    assert.equal(snap.localEnvironmentId, "env-local");
    assert.equal(snap.threads["t-1"].at, Date.parse("2026-12-13T05:01:00.000Z"));
    assert.equal(snap.threads["t-1"].ageAt, Date.parse("2026-12-13T05:00:00.000Z"));
    assert.equal(svc.snapshot(), snap, "unchanged snapshot reuses object reference");
    const snap2 = await svc.tick();
    assert.equal(snap2.ok, true);
    assert.equal(svc.workerStats().lastStats.queried, 0);
    assert.equal(svc.workerStats().lastStats.cached, 1);
  } finally {
    svc?.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("client pure helpers: fmtShortAge, fmtLastMsgTooltip, classifyLastMsgSlot (Option A)", () => {
  const now = Date.parse("2026-12-13T10:00:00.000Z");
  assert.equal(C.fmtShortAge(now + 10_000, now), "now");
  assert.equal(C.fmtShortAge(now - 59_000, now), "now");
  assert.equal(C.fmtShortAge(now - 60_000, now), "1m");
  assert.equal(C.fmtShortAge(now - 14 * 60_000, now), "14m");
  assert.equal(C.fmtShortAge(now - 2 * 3600_000, now), "2h");
  assert.equal(C.fmtShortAge(now - 6 * 86400_000, now), "6d");

  const tipActive = C.fmtLastMsgTooltip(now - 14 * 60_000, null, false, now);
  assert.ok(tipActive.startsWith("Last message: "));
  assert.equal(tipActive.includes("Settled:"), false);
  const tipSettled = C.fmtLastMsgTooltip(now - 6 * 86400_000, now - 4 * 60_000, true, now);
  assert.match(C.fmtLastMsgTooltip(now, now, true, now), /Last message: .+ · Settled: .+/);
  assert.doesNotMatch(C.fmtLastMsgTooltip(now, null, true, now), /Settled:/);
  assert.ok(tipSettled.includes("Last message: ") && tipSettled.includes("Settled: "));

  // Option A slot classification across every native state
  assert.deepEqual(JSON.parse(JSON.stringify(C.classifyLastMsgSlot({ restText: "", restHasSvg: false }))), { mode: "replace", dot: false });
  assert.deepEqual(JSON.parse(JSON.stringify(C.classifyLastMsgSlot({ restText: "Done", restHasSvg: true, restIsDoneSuccess: true }))), { mode: "replace", dot: false });
  assert.deepEqual(JSON.parse(JSON.stringify(C.classifyLastMsgSlot({ restText: "", restHasSvg: true, restIsDoneSuccess: true }))), { mode: "replace", dot: false });
  assert.deepEqual(JSON.parse(JSON.stringify(C.classifyLastMsgSlot({ restText: "2h", restHasSvg: false }))), { mode: "replace", dot: false });
  assert.deepEqual(JSON.parse(JSON.stringify(C.classifyLastMsgSlot({ restText: "4m", restHasSvg: false, isSettled: true }))), { mode: "replace", dot: false });
  assert.deepEqual(JSON.parse(JSON.stringify(C.classifyLastMsgSlot({ restText: "Working 2m", restHasSvg: true }))), { mode: "after", dot: true });
  assert.deepEqual(JSON.parse(JSON.stringify(C.classifyLastMsgSlot({ restText: "Waiting 5m", restHasSvg: true }))), { mode: "after", dot: true });
  assert.deepEqual(JSON.parse(JSON.stringify(C.classifyLastMsgSlot({ restText: "", restHasSvg: true, restIsDoneSuccess: false }))), { mode: "after", dot: false });
  assert.deepEqual(JSON.parse(JSON.stringify(C.classifyLastMsgSlot({ restText: "In 2h", restHasSvg: true, isSnoozed: true }))), { mode: "before", dot: true });
});
