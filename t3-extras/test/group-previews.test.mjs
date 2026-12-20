import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const window = { __T3X_TEST__: {} };
vm.runInNewContext(readFileSync(new URL("../public/extras.js", import.meta.url), "utf8"), { window });
const { readSettings, groupMemberStatus: status, groupPreviewPlan: plan } = window.__T3X_TEST__.core;
const group = { id: "mix" };
const row = (id, fields = {}) => ({ group, environmentId: "local", id, title: id, runtime: null, ...fields });
const outline = (members, section = "active") => ({ id: "group:" + section + ":mix", group, section, collapsed: true, members });
const preview = (members, opts) => plan(outline(members), "group:active:mix", opts);
const approval = { hasPendingApprovals: true };
const failed = { latestRun: { status: "failed", completedAt: "2026-01-01" }, lastVisitedAt: "2026-01-02" };
const running = { runtime: { status: "running" } };
const ids = rows => Array.from(rows, item => item.key);

test("closed group previews default on and respect the switch", () => {
  assert.equal(readSettings(null).groupPreviews, true);
  assert.equal(readSettings('{"groupPreviews":false}').groupPreviews, false);
});

test("native statuses stay distinct and reading a failure does not resolve it", () => {
  const done = { latestRun: { status: "completed", completedAt: "2026-01-02" }, lastVisitedAt: "2026-01-01" };
  for (const [expected, fields] of [
    ["approval", { ...running, ...approval }], ["input", { pendingSubagentRequest: "user_input" }],
    ["action", { hasPendingUserInput: true, pendingBackgroundTasks: [{ needsUserAction: true }] }],
    ["request", { pendingGuestMessageCount: 1 }], ["limited", { runtime: { status: "failed", lastErrorClass: "usage_limit" } }],
    ["failed", failed], ["working", { ...failed, ...running }], ["working", { runtime: { status: "preparing" } }],
    ["waiting", { ...running, blockedOnThreadWait: true }], ["offline", { ...running, connectionPhase: "offline" }],
    ["unknown", { ...running, connectionPhase: "reconnecting" }], ["unread", done],
    ["read", { ...done, source: { latestRunQuiet: true } }], ["read", { ...done, lastVisitedAt: "2026-01-03" }],
  ]) assert.equal(status(row("a", fields)), expected);
  const idle = { ...done, runtime: { status: "idle" } };
  assert.equal(status(idle), "unread");
  assert.equal(status({ ...idle, lastVisitedAt: "invalid" }), "read");
  assert.equal(status(idle, { n: 1, countsOnHidden: true, shelf: "main", completedAt: "2026-01-02" }), "action");
  const waiting = { ...idle, pendingBackgroundTasks: [{ awaited: true }] };
  assert.equal(status(waiting), "waiting");
  assert.equal(status({ ...waiting, connectionPhase: "offline" }), "offline");
  assert.equal(status({ ...done, lastVisitedAt: undefined }, null, "2026-01-01"), "unread");
  assert.equal(status({ ...done, lastVisitedAt: null }, null, "2026-01-01"), "read");
});

test("one of each kind, exact hidden breakdown and no duplicates across environments", () => {
  const members = [row("a", approval), row("b", approval), row("c", failed), row("d", failed),
    row("e", { hasPendingUserInput: true }), row("a", { environmentId: "remote" }), row("f", running)];
  const p = preview(members);
  assert.deepEqual(ids(p.show), ["local:a", "local:c"]);
  assert.deepEqual(ids(p.extra), ["local:b", "local:d", "local:e"]);
  assert.equal(p.detail, "2 requests · 1 failed");
  assert.equal(p.total, 7);
  assert.deepEqual(Object.fromEntries(p.summary), { working: 1, read: 1 });
  const held = preview(members, { previous: ["local:a", "local:b"], held: "local:b", current: "local:a" });
  assert.deepEqual(ids(held.show), ["local:c", "local:b"]);
  assert.equal(preview([row("a")]).summary.length, 0);
});

test("native membership wins, and stale or remote local hints cannot create a request", () => {
  const opts = { localEnv: "local", needs: { a: { n: 1, countsOnHidden: true, shelf: "main", completedAt: "2026-01-01" } } };
  const a = row("a"), remote = { ...a, environmentId: "remote" };
  assert.deepEqual(ids(preview([remote, a], opts).show), ["local:a"]);
  assert.equal(preview([row("a", { latestRun: { status: "completed", completedAt: "2026-01-02" } })], opts).show.length, 0);
  assert.equal(preview([row("a", running)], opts).show.length, 0);
  for (const shelf of ["snoozed", "settled", "working"]) {
    const o = outline([a], shelf);
    assert.equal(plan(o, o.id, opts), null);
  }
  const pin = outline([remote], "pinned");
  assert.equal(plan(pin, pin.id, opts).total, 1);
  assert.equal(plan(pin, "group:active:mix"), null);
  for (const change of [{ partial: true }, { collapsed: false }, { members: [a, a] }, { members: [null] },
    { members: [{ ...a, group: null }] }, { members: [row("b", { archivedAt: "2026-01-02" })] }]) {
    assert.equal(plan({ ...pin, ...change }, pin.id), null);
  }
});

test("a live update keeps every thread accounted for and protects either visible target", () => {
  const cases = [approval, failed, running, { hasPendingUserInput: true }, {}, { runtime: { status: "idle" } }];
  for (const a of cases) for (const b of cases) for (const c of cases) for (const d of cases) {
    const members = [row("a", a), row("b", b), row("c", c), row("d", d)];
    for (const held of ["local:a", "local:b"]) {
      const p = preview(members, { held, previous: ["local:a", "local:b"] });
      assert.ok(p.show.length <= 2);
      if (p.show.length || p.summary.length) {
        assert.equal(p.show.length + p.extra.length + p.summary.reduce((n, x) => n + x[1], 0), p.total);
      }
      assert.ok(!ids(p.extra).includes(held));
      const all = [...p.show, ...p.extra];
      if (all.some(r => r.state === "failed") && all.some(r => r.state !== "failed")) {
        assert.equal(p.show.filter(r => r.state === "failed").length, 1);
      }
    }
  }
});
