// Unit tests for pure thread-group sorting & LDS/LAS backbone interleaving helpers in public/extras.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const src = fs.readFileSync(new URL("../public/extras.js", import.meta.url), "utf8");
const sandbox = { window: { __T3X_TEST__: {} } };
vm.runInNewContext(src, sandbox);
const C = sandbox.window.__T3X_TEST__.core;

const NOW = Date.parse("2026-12-26T18:00:00Z");
const MIN = 60e3;
const H = 3600e3;
const DAY = 86400e3;

const ids = (arr) => Array.from(arr, (e) => e.id);

test("sortGroupsWithThreads setting defaults on, writes data-t3x-sort-groups, and rejects non-booleans", () => {
  const def = C.readSettings("{}");
  assert.equal(def.sortGroupsWithThreads, true);
  assert.equal(C.rootAttrs(def)["data-t3x-sort-groups"], "");

  const off = C.readSettings(JSON.stringify({ sortGroupsWithThreads: false }));
  assert.equal(off.sortGroupsWithThreads, false);
  assert.equal(C.rootAttrs(off)["data-t3x-sort-groups"], null);

  const bad = C.readSettings(JSON.stringify({ sortGroupsWithThreads: "yes" }));
  assert.equal(bad.sortGroupsWithThreads, true);
});

test("threadActivityTs chooses section-appropriate clocks (Active last-msg vs Mnn, Working send, Snoozed wake)", () => {
  const thread = {
    createdAt: new Date(NOW - 5 * H).toISOString(),
    unsettledAt: new Date(NOW - 3 * H).toISOString(),
    latestUserAuthoredMessageAt: new Date(NOW - 2 * H).toISOString(),
    latestUserMessageAt: new Date(NOW - 2 * H).toISOString(),
    latestRun: {
      requestedAt: new Date(NOW - 90 * MIN).toISOString(),
      completedAt: new Date(NOW - 30 * MIN).toISOString(),
    },
    snoozedUntil: new Date(NOW + 4 * H).toISOString(),
  };
  const rec = {
    at: NOW - 10 * MIN,
    ageAt: NOW - 2 * H,
    snoozedUntil: NOW + 6 * H,
  };

  // Active with showLastMessageTime ON prefers local last-message `at`
  assert.equal(C.threadActivityTs(thread, rec, "active", true), NOW - 10 * MIN);
  // Active with showLastMessageTime OFF uses T3's Mnn activity inputs (max = completedAt)
  assert.equal(C.threadActivityTs(thread, rec, "active", false), NOW - 30 * MIN);
  // Remote active thread (no rec) falls back seamlessly to fiber Mnn inputs
  assert.equal(C.threadActivityTs(thread, null, "active", true), NOW - 30 * MIN);
  // Working always uses T3's send clock (max(createdAt, latestUserAuthoredMessageAt)) so streaming doesn't churn
  assert.equal(C.threadActivityTs(thread, rec, "working", true), NOW - 2 * H);
  // Working without latestUserAuthoredMessageAt uses latestRun.requestedAt
  const tLegacy = { createdAt: thread.createdAt, latestRun: thread.latestRun };
  assert.equal(C.threadActivityTs(tLegacy, null, "working", true), NOW - 90 * MIN);
  // Working without fiber falls back to rec.ageAt
  assert.equal(C.threadActivityTs(null, rec, "working", true), NOW - 2 * H);
  // Snoozed uses fiber snoozedUntil first, then rec.snoozedUntil
  assert.equal(C.threadActivityTs(thread, rec, "snoozed", true), NOW + 4 * H);
  assert.equal(C.threadActivityTs(null, rec, "snoozed", true), NOW + 6 * H);
  assert.equal(C.threadActivityTs(null, null, "active", true), null);
});

test("groupRankTs uses max for active/working, min for snoozed, and fails closed on missing/unknown members", () => {
  assert.equal(C.groupRankTs([NOW - 3 * DAY, NOW - 5 * MIN], "active", 2), NOW - 5 * MIN);
  assert.equal(C.groupRankTs([NOW - 3 * DAY, NOW - 5 * MIN], "working", 2), NOW - 5 * MIN);
  assert.equal(C.groupRankTs([NOW + 6 * H, NOW + 30 * MIN], "snoozed", 2), NOW + 30 * MIN);
  // Fail closed when any member timestamp is missing or fewer members than expected
  assert.equal(C.groupRankTs([NOW - 5 * MIN, null], "active", 2), null);
  assert.equal(C.groupRankTs([NOW - 5 * MIN], "active", 2), null);
  assert.equal(C.groupRankTs([], "active", 0), null);
});

test("fmtShortWake matches T3 ceiling rounding cleanly", () => {
  assert.equal(C.fmtShortWake(NOW - 5000, NOW), "now");
  assert.equal(C.fmtShortWake(NOW + 20_000, NOW), "1m");
  assert.equal(C.fmtShortWake(NOW + 45 * MIN, NOW), "45m");
  assert.equal(C.fmtShortWake(NOW + 80 * MIN, NOW), "2h");
  assert.equal(C.fmtShortWake(NOW + 3 * H, NOW), "3h");
  assert.equal(C.fmtShortWake(NOW + 25 * H, NOW), "2d");
  assert.equal(C.fmtShortWake(NOW + 2 * DAY, NOW), "2d");
  assert.equal(C.fmtShortWake(null, NOW), "");
});

test("hasActiveManualOrder mirrors T3 Nnn activeOrderKey expiration", () => {
  const dragAt = new Date(NOW - 10 * MIN).toISOString();
  assert.equal(C.hasActiveManualOrder({
    activeOrderKey: "0000000001n",
    activeOrderAt: dragAt,
    createdAt: new Date(NOW - 20 * H).toISOString(),
  }), true);
  // Newer run after activeOrderAt expires the manual drag
  assert.equal(C.hasActiveManualOrder({
    activeOrderKey: "0000000001n",
    activeOrderAt: dragAt,
    createdAt: new Date(NOW - 20 * H).toISOString(),
    latestRun: { completedAt: new Date(NOW - 2 * MIN).toISOString() },
  }), false);
  // Missing activeOrderAt still honors explicit activeOrderKey
  assert.equal(C.hasActiveManualOrder({ activeOrderKey: "0000000001n" }), true);
  assert.equal(C.hasActiveManualOrder({ createdAt: dragAt }), false);
});

test("interleaveGroupsWithRows inserts Active groups into descending loose order without moving loose rows", () => {
  const entries = [
    { id: "g-old", kind: "native-group", ts: NOW - 4 * H },
    { id: "g-mid", kind: "native-group", ts: NOW - 45 * MIN },
    { id: "g-new", kind: "native-group", ts: NOW - 2 * MIN },
    { id: "r-1", kind: "row", ts: NOW - 10 * MIN },
    { id: "r-2", kind: "row", ts: NOW - 1 * H },
    { id: "r-3", kind: "row", ts: NOW - 2 * H },
  ];
  const res = C.interleaveGroupsWithRows(entries, "desc");
  assert.equal(res.moved, true);
  assert.deepEqual(ids(res.entries), ["g-new", "r-1", "g-mid", "r-2", "r-3", "g-old"]);
});

test("interleaveGroupsWithRows preserves BOTH upward and downward manual drags via LDS backbone", () => {
  // Upward-dragged 3d row at top + downward-dragged 5m row between 2h and 1d
  const entries = [
    { id: "g-30m", kind: "native-group", ts: NOW - 30 * MIN },
    { id: "g-2m", kind: "native-group", ts: NOW - 2 * MIN },
    { id: "r-drag-up", kind: "row", ts: NOW - 3 * DAY },
    { id: "r-15m", kind: "row", ts: NOW - 15 * MIN },
    { id: "r-1h", kind: "row", ts: NOW - 1 * H },
    { id: "r-2h", kind: "row", ts: NOW - 2 * H },
    { id: "r-drag-down", kind: "row", ts: NOW - 5 * MIN },
    { id: "r-1d", kind: "row", ts: NOW - 1 * DAY },
  ];
  const res = C.interleaveGroupsWithRows(entries, "desc");
  assert.equal(res.moved, true);
  // Backbone is [r-15m, r-1h, r-2h, r-1d].
  // r-drag-up stays at slot 0; g-2m lands before r-15m; g-30m lands between r-15m and r-1h (NOT pushed below r-2h by r-drag-down!)
  assert.deepEqual(ids(res.entries), [
    "r-drag-up", "g-2m", "r-15m", "g-30m", "r-1h", "r-2h", "r-drag-down", "r-1d",
  ]);
});

test("interleaveGroupsWithRows interleaves Snoozed groups ascending by soonest wake time", () => {
  const entries = [
    { id: "g-later", kind: "native-group", ts: NOW + 5 * H },
    { id: "g-soon", kind: "native-group", ts: NOW + 45 * MIN },
    { id: "r-1", kind: "row", ts: NOW + 15 * MIN },
    { id: "r-2", kind: "row", ts: NOW + 2 * H },
  ];
  const res = C.interleaveGroupsWithRows(entries, "asc");
  assert.equal(res.moved, true);
  assert.deepEqual(ids(res.entries), ["r-1", "g-soon", "r-2", "g-later"]);
});

test("interleaveGroupsWithRows keeps unknown-time and manually dragged groups at their exact native indices", () => {
  // Unknown-time group stays in its exact slot (never moves)
  const entries = [
    { id: "r-native-1", kind: "row", ts: NOW - 5 * MIN },
    { id: "r-native-2", kind: "row", ts: NOW - 20 * MIN },
    { id: "g-unknown", kind: "native-group", ts: null },
  ];
  const res = C.interleaveGroupsWithRows(entries, "desc");
  assert.equal(res.moved, false);
  assert.deepEqual(ids(res.entries), ["r-native-1", "r-native-2", "g-unknown"]);

  // Unknown-time group at index 1 stays at exact index 1 when an older group at index 0 moves past a fresh row
  const midUnk = [
    { id: "g-old", kind: "native-group", ts: NOW - 5 * H },
    { id: "g-unknown", kind: "native-group", ts: null },
    { id: "r-fresh", kind: "row", ts: NOW - 5 * MIN },
  ];
  const resMid = C.interleaveGroupsWithRows(midUnk, "desc");
  assert.equal(resMid.moved, true);
  assert.deepEqual(ids(resMid.entries), ["r-fresh", "g-unknown", "g-old"]);

  // Manually dragged group (activeOrderKey) stays pinned at its exact native index
  const dragged = [
    { id: "g-dragged", kind: "native-group", ts: NOW - 20 * H, manualPinned: true },
    { id: "r-fresh", kind: "row", ts: NOW - 5 * MIN },
    { id: "r-old", kind: "row", ts: NOW - 3 * H },
  ];
  const resDrag = C.interleaveGroupsWithRows(dragged, "desc");
  assert.equal(resDrag.moved, false);
  assert.deepEqual(ids(resDrag.entries), ["g-dragged", "r-fresh", "r-old"]);

  // Group-only bucket (0 loose rows) still sorts multiple timestamped groups by newest activity
  const grpOnly = [
    { id: "g-old", kind: "native-group", ts: NOW - 3 * H },
    { id: "g-unknown", kind: "native-group", ts: null },
    { id: "g-new", kind: "native-group", ts: NOW - 5 * MIN },
  ];
  const res2 = C.interleaveGroupsWithRows(grpOnly, "desc");
  assert.equal(res2.moved, true);
  assert.deepEqual(ids(res2.entries), ["g-new", "g-unknown", "g-old"]);

  // Already in exact order -> moved: false
  const sorted = [
    { id: "g-top", kind: "native-group", ts: NOW - 1 * MIN },
    { id: "r-1", kind: "row", ts: NOW - 10 * MIN },
  ];
  const res3 = C.interleaveGroupsWithRows(sorted, "desc");
  assert.equal(res3.moved, false);
});
