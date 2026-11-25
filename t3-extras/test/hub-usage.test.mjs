import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const src = readFileSync(new URL("../public/extras.js", import.meta.url), "utf8");
const sandbox = { window: { __T3X_TEST__: {} } };
vm.runInNewContext(src, sandbox);
const C = sandbox.window.__T3X_TEST__.core;
const MIN = 60_000, HOUR = 60 * MIN;
const at = (day, h, m = 0, s = 0) => new Date(2026, 10, day, h, m, s).getTime();
const NOW = at(25, 14, 2, 44), THU = at(26, 7), SUN = at(29, 15, 59, 59);
const strings = (items) => Array.from(items, (item) => item.text);
const clone = (v) => JSON.parse(JSON.stringify(v));

// Fixtures on the renderer side of /state. No service, saved settings or account data.
function windowReading(role, usedPct, resetsAt, projection, stamp = NOW) {
  const week = role === "long";
  return { id: week ? "cwk" : "c5h", role, kind: week ? "weekly" : "session",
    name: week ? "week" : "5-hour", label: week ? "Week" : "5-hour", usedPct, leftPct: 100 - usedPct,
    resetsAt, lengthSec: week ? 7 * 86400 : 18000, fetchedAt: stamp, live: true,
    projection, projectionUsed: projection == null ? null : usedPct, projectionAt: projection == null ? null : stamp };
}
function account(direct, fields = {}) {
  return { id: direct ? "ultra" : "ultra-2", label: direct ? "Ultra" : "Ultra 2", direct,
    disabled: false, status: "active", unavailable: false, cooling: false, cooldownUntil: null,
    fableCooling: false, fableCooldownUntil: null, source: "usage-api", ageMin: 0, dataAt: NOW,
    usageAgeMin: 0, usageDataAt: NOW, hasRoomField: true, room: true, hasFableRoomField: true, fableRoom: true,
    fableResetsAt: THU, scoped: [{ model: "Fable", usedPct: 5, resetsAt: THU }],
    windows: [windowReading("long", direct ? 100 : 7, THU, 7), ...direct ? [] : [windowReading("short", 34, at(25, 18), 162.579)]],
    ...fields };
}
function lab(a, h) {
  const id = a ? "claude-" + a.id : "claude-hub";
  const name = a ? "Claude " + a.label : "Claude hub";
  const base = { id, name, shortName: a?.label ?? "Hub", colour: "#d97757", source: "lab-usage", hubAccount: true, carrierAt: h.checkedAt };
  if (h.offline) return { ...base, live: false, hubOffline: true, hubColdStart: !a, hasMeter: false,
    showUnknown: true, noMeter: a ? "hub offline" : "offline", fetchedAt: null, usageFetchedAt: null, windows: [],
    hub: a ? { id: a.id, label: a.label, direct: false, offline: true } : { coldStart: true, offline: true }, verdict: null };
  return { ...base, live: true, hasMeter: a.windows.some((w) => w.role === "long" && Number.isFinite(w.usedPct)),
    fetchedAt: a.dataAt, usageFetchedAt: a.usageDataAt, windows: a.windows, hub: { ...a, offline: false },
    verdict: { scoped: a.scoped, fableStop: null } };
}
function scene({ direct = account(true), peer = account(false), checkedAt = NOW, now = NOW, roster = [],
  offline = false, t3 = {}, more = [], instances = null, fails = {} } = {}) {
  const accounts = [direct, peer].filter(Boolean);
  const claudeHub = { checkedAt, accounts, roster, offline, ageMin: 0, room: null, fableRoom: null };
  const list = accounts.length ? accounts : roster;
  const peers = list.filter((a) => !a.direct).map((a) => lab(a, claudeHub));
  if (offline && !list.length) peers.push(lab(null, claudeHub));
  const opts = { now, claudeHub, claudeInstances: instances, fails };
  const vs = C.views(C.mergeLabs(t3, [...more, ...peers], opts), now, fails);
  return { vs, opts, ultra: vs.find((v) => v.id === "claude"), second: vs.find((v) => v.hubAccount),
    summary: C.hubSummaryLine(vs, now, opts), chip: C.composerSummary(vs, now, opts),
    directChip: C.composerSummary(vs, now, { ...opts, route: "direct" }) };
}
function ordinary(id, used, stamp, extra = {}) {
  return { id, name: id === "codex" ? "Codex" : "Claude", source: "lab-usage", live: true, fetchedAt: stamp,
    windows: [windowReading("long", used, SUN, null, stamp)], ...extra };
}
const fc = (v, t = NOW) => strings(C.forecastBlocks(v, t).lines);
const fable = (usedPct, resetsAt = THU) => [{ model: "Fable", usedPct, resetsAt }];

test("34(a,b) and 37 use each window's own crossing or exhausted refill, with weekday", () => {
  const s = scene();
  assert.deepEqual(fc(s.second), ["5-hour: estimated to run out Wed 4:04 PM at this pace", "Week: estimated to last until reset at this pace."]);
  const limit = scene({ peer: account(false, { windows: [windowReading("long", 7, THU, 7), windowReading("short", 100, at(25, 18), 667)] }) });
  assert.equal(fc(limit.second)[0], "5-hour: limit reached; refills Wed 6:00 PM");
});

test("34(c,d) sort competing run-outs and remove the short forecast only when the week is exhausted", () => {
  const stamp = at(25, 13, 45);
  const peer = account(false, { dataAt: stamp, usageDataAt: stamp,
    windows: [windowReading("long", 99, THU, 110, stamp), windowReading("short", 24, at(25, 18), 160, stamp)] });
  assert.deepEqual(fc(scene({ peer, now: stamp, checkedAt: stamp }).second, stamp), ["Week: estimated to run out Wed 3:19 PM at this pace", "5-hour: estimated to run out Wed 4:07 PM at this pace"]);
  peer.dataAt = NOW;
  peer.windows = [windowReading("long", 100, at(26, 6, 59), 110), windowReading("short", 50, at(25, 18), 150)];
  const blocked = scene({ peer }).second;
  assert.equal(blocked.blocked, true);
  assert.deepEqual(fc(blocked), ["Week: limit reached; refills Thu 6:59 AM"]);
  assert.equal(C.forecastBlocks(blocked, NOW).lines[0].kind, "limit");
  const stale = scene({ peer: account(false, { ...peer, dataAt: NOW - 45 * MIN }) }).second;
  assert.deepEqual(fc(stale), fc(blocked));
  assert.equal(C.forecastBlocks(stale, NOW).lines[0].kind, "stale");
});

test("35 sums the carrier age before flooring and includes the oldest supporting Fable figure", () => {
  for (const [delay, expected] of [[0.4, 4], [0.95, 5]]) {
    const peer = account(false, { dataAt: NOW - 0.1 * MIN, usageDataAt: NOW - 4.1 * MIN });
    assert.equal(scene({ peer, now: NOW + delay * MIN }).summary.text, "Claude hub · room on Ultra 2 · Fable room on Ultra 2 · read " + expected + " min ago");
  }
  const peer = account(false, { scoped: fable(100), usageDataAt: NOW - 14 * MIN, fableRoom: false });
  assert.match(scene({ peer }).summary.text, /no Fable room · read 14 min ago$/);
});

test("an exhausted Fable forecast uses the age of Fable's reading for its warning style", () => {
  for (const [weekAge, fableAge] of [[1, 45], [45, 45], [1, 1]]) {
    const weekAt = NOW - weekAge * MIN;
    const peer = account(false, { source: "headers", dataAt: weekAt, usageDataAt: NOW - fableAge * MIN,
      windows: [windowReading("long", weekAge === 45 ? 100 : 7, THU, 105, weekAt), windowReading("short", 34, NOW + HOUR, 80, weekAt)],
      scoped: fable(100), fableRoom: false });
    const v = scene({ peer }).second;
    assert.equal(v.stale, weekAge === 45);
    assert.equal(v.fable.stale, fableAge === 45);
    const lines = C.forecastBlocks(v, NOW).lines;
    const limit = lines.find((line) => line.text === "Fable: limit reached; refills Thu 7:00 AM");
    assert.equal(limit?.kind, fableAge === 45 ? "stale" : "out");
    if (weekAge === 45) assert.equal(lines[0].kind, "stale");
  }
});

test("38 and 43 reproduce the 2:13 baseline, suppress it on a blocked account, and use the actual crossing", () => {
  const stamp = at(25, 14, 13);
  const direct = account(true, { cooldownUntil: SUN + MIN, cooling: true, fableCooling: true, fableCooldownUntil: SUN + MIN,
    dataAt: stamp, usageDataAt: stamp, scoped: fable(71, SUN), windows: [windowReading("long", 100, SUN, null, stamp)] });
  const v = scene({ direct, now: stamp, checkedAt: stamp }).ultra;
  const baseline = C.fableForecast(v.fable, stamp);
  assert.equal(C.fmtWhen(baseline.crossing), "Thu 6:53 PM");
  assert.equal(Math.round(baseline.endUsed), 170);
  assert.deepEqual(fc(v, stamp), ["Limit reached (100% used)"]);
  assert.equal(C.scopedRowText(v.fable, v, stamp).rest, "71% used · refills Sun 3:59 PM");
  assert.equal(C.hubAccountEval(v, stamp).fableCoolingLabel, null);
  const running = scene({ peer: account(false, { windows: [windowReading("long", 99, THU, 110), windowReading("short", 15, at(25, 18), 50)] }) }).second;
  const strip = C.dGeometry(running, [], NOW, 300, 80, []);
  assert.ok(strip.cross);
  assert.ok(fc(running)[0].includes(C.fmtWhen(strip.fc.crossing)));
});

test("39(a,b) recheck expired causes and retain a still-exhausted week after the 5-hour reset", () => {
  const peer = account(false, { cooling: true, unavailable: true, cooldownUntil: NOW + MIN, room: false, fableRoom: false });
  const other = ordinary("codex", 88, NOW);
  let s = scene({ peer, now: NOW + 2 * MIN, more: [other] });
  assert.match(s.summary.text, /room — · Fable room —/);
  assert.equal(s.chip.main, "Codex 12% · Claude hub —");
  assert.ok(!C.hubAccountTags(s.second, {}, NOW + 2 * MIN).includes("unavailable"));
  const t = at(25, 18, 1);
  const out = account(false, { room: false, fableRoom: false, dataAt: t - 2 * MIN, windows: [
    windowReading("long", 100, THU, 110), windowReading("short", 100, at(25, 18), 150)] });
  s = scene({ peer: out, now: t, checkedAt: t - 2 * MIN, direct: account(true, { disabled: true }) });
  assert.match(s.summary.text, /no room · no Fable room/);
  assert.equal(s.chip.main, "Claude Ultra 2 0%");
  assert.equal(s.chip.refill, "Thu 7:00 AM");
});

test("39(c,d) and 40 keep the window forecasts during Fable cooling and drop elapsed labels on both accounts", () => {
  const peer = account(false, { windows: [windowReading("long", 45, THU, 55), windowReading("short", 20, at(25, 18), 160)],
    scoped: fable(60), fableCooling: true, fableCooldownUntil: NOW + MIN, fableRoom: false });
  const s = scene({ peer });
  assert.match(s.summary.text, /room on Ultra 2 · no Fable room/);
  assert.match(C.hubAccountEval(s.second, NOW).fableCoolingLabel, /^Fable cooling until /);
  assert.deepEqual(fc(s.second).map((line) => line.split(":")[0]), ["5-hour", "Week"]);
  assert.deepEqual(clone(C.scopedRowText(s.second.fable, s.second, NOW)), { lead: "40% left", rest: "60% used · refills Thu 7:00 AM", second: null, warn: false });
  for (const direct of [false, true]) {
    const a = account(direct, { ...peer, direct, label: direct ? "Ultra" : "Ultra 2" });
    const x = scene(direct ? { direct: a, peer: null, now: NOW + 2 * MIN } : { peer: a, now: NOW + 2 * MIN });
    assert.match(x.summary.text, /Fable room —/);
    assert.equal(C.hubAccountEval(direct ? x.ultra : x.second, NOW + 2 * MIN).fableCoolingLabel, null);
  }
  const end = at(26, 7, 1);
  const reset = scene({ now: end, checkedAt: end, peer: account(false, { windows: [windowReading("long", 50, SUN, null)],
    dataAt: end, usageDataAt: end, scoped: fable(100), fableRoom: false }) });
  assert.match(reset.summary.text, /room on Ultra 2 · Fable room —/);
});

test("41 distinguishes future and null account cooldowns and allows direct Ultra's Fable forecast", () => {
  const info = { windows: [windowReading("long", 45, THU, 55), windowReading("short", 20, at(25, 18), 160)],
    scoped: fable(71, at(29, 16)), cooling: true, cooldownUntil: at(26, 20), room: false, fableRoom: false };
  const cooled = scene({ peer: account(false, info) }).second;
  assert.ok(!fc(cooled).some((line) => line.startsWith("Fable:")));
  assert.equal(C.scopedRowText(cooled.fable, cooled, NOW).rest, "71% used · refills Sun 4:00 PM");
  assert.equal(fc(cooled).length, 2);
  const noTime = scene({ peer: account(false, { ...info, cooldownUntil: null }) });
  assert.match(noTime.summary.text, /room — · Fable room —/);
  assert.ok(fc(noTime.second).some((line) => line.startsWith("Fable: estimated to run out")));
  const direct = scene({ direct: account(true, info) }).ultra;
  assert.ok(fc(direct).some((line) => line.startsWith("Fable: estimated to run out")));
  assert.match(C.scopedRowText(direct.fable, direct, NOW).rest, /used at reset/);
  const f = scene({ peer: account(false, { fableCooling: true, fableCooldownUntil: null, fableRoom: false }) });
  assert.equal(C.hubAccountEval(f.second, NOW).fableCoolingLabel, "Fable cooling");
  assert.match(f.summary.text, /Fable room —/);
});

test("42 preserves null Fable and exhausted window resets independently", () => {
  for (const direct of [false, true]) {
    const a = account(direct, { windows: [windowReading("long", 5, THU, 8)], scoped: fable(100, null), fableRoom: false, fableResetsAt: null });
    const s = scene(direct ? { direct: a, peer: null } : { peer: a });
    const v = direct ? s.ultra : s.second;
    assert.equal(v.fable.resetsAt, null);
    assert.match(s.summary.text, /no Fable room/);
    assert.ok(fc(v).includes("Fable: limit reached; refills unknown"));
  }
  for (const role of ["long", "short"]) {
    const windows = [windowReading("long", role === "long" ? 100 : 5, role === "long" ? null : THU, 110), windowReading("short", role === "short" ? 100 : 5, null, 105)];
    const s = scene({ direct: account(true, { disabled: true }), peer: account(false, { windows, room: false, fableRoom: false }) });
    assert.match(s.summary.text, /no room · no Fable room/);
    assert.equal(s.chip.main, "Claude hub —", "an unknown recovery cannot supply a clock");
  }
});

test("Ultra week and scoped provenance survive three-way freshness, ties and a missing candidate", () => {
  const t3 = { _claudeHubMeta: { canonical: { ...ordinary("claude", 10, NOW), source: "t3", canonical: true }, anyEnabled: true, hasClaudeProvider: true } };
  const lu = ordinary("claude", 20, NOW, { verdict: { tier: "T0", tierName: "T0 normal", fableStop: 90, scoped: [] } });
  const direct = account(true, { dataAt: NOW - MIN, usageDataAt: null, scoped: fable(92, null), windows: [windowReading("long", 80, THU, null)] });
  assert.equal(scene({ t3, direct, more: [lu] }).ultra.lp.left, 90);
  const fromLU = scene({ direct, more: [lu] }).ultra;
  assert.equal(fromLU.lp.left, 80);
  assert.equal(fromLU.hasMeter, true);
  assert.equal(fromLU.fable.resetsAt, null);
  assert.equal(fromLU.fable.fetchedAt, null);
  assert.equal(fromLU.fable.stale, true);
  assert.equal(fromLU.stopLeft, 10);
  const tied = scene({ direct: { ...direct, dataAt: NOW }, more: [lu] }).ultra;
  assert.equal(tied.lp.left, 80);
  assert.equal(scene({ direct: { ...direct, dataAt: NOW + 1 }, t3, more: [lu] }).ultra.lp.left, 20);
  assert.equal(scene({ direct, t3, more: [lu], fails: { t3: true } }).ultra.lp.left, 80);
  const legacyFable = { ...lu, verdict: { ...lu.verdict, scoped: fable(40, THU) } };
  const supplemented = scene({ direct: { ...direct, usageDataAt: NOW + MIN }, t3, more: [legacyFable] }).ultra;
  assert.equal(supplemented.fable.left, 8);
  assert.equal(supplemented.fable.fetchedAt, NOW + MIN);
  assert.equal(supplemented.fable.resetsAt, null);
});

test("fresh hub headers can win the week while lab-usage keeps its fresher Fable reading", () => {
  const luAt = NOW - 5 * MIN;
  const lu = ordinary("claude", 50, luAt, { verdict: { scoped: fable(71, SUN) } });
  const weekAt = NOW - MIN;
  for (const usageAt of [NOW - 20 * MIN, NOW - 6 * MIN, null]) {
    const direct = account(true, { source: "headers", dataAt: weekAt, usageDataAt: usageAt,
      windows: [windowReading("long", 55, THU, null, weekAt)], scoped: fable(60) });
    const v = scene({ direct, more: [lu] }).ultra;
    assert.equal(v.lp.left, 45);
    assert.equal(v.fetchedAt, weekAt);
    assert.equal(v.fable.used, 71);
    assert.equal(v.fable.fetchedAt, luAt);
    assert.equal(v.fable.resetsAt, SUN);
    assert.equal(v.fable.stale, false);
  }
});

test("change 8 preserves legacy ranking, canonical disabled readings and authoritative settings", () => {
  function provider(canonical, enabled, usedPercent) {
    return { lab: "claude", canonical, enabled, limits: { checkedAt: NOW, windows: [{ id: "seven_day", kind: "weekly", usedPercent,
      resetsAt: THU, durationMins: 10080 }] } };
  }
  const t3 = C.labsFromT3({ state: "ok", providers: [provider(true, false, 17), provider(false, true, 90)] }, NOW);
  assert.equal(C.mergeLabs(t3, [])[0].windows[0].usedPct, 90);
  assert.equal(scene({ t3 }).ultra.lp.left, 83);
  const cacheOff = C.labsFromT3({ state: "ok", providers: [provider(true, false, 17)] }, NOW);
  assert.equal(scene({ t3: cacheOff, instances: { known: true, anyEnabled: true } }).ultra.lp.left, 83);
  assert.equal(scene({ t3: cacheOff, instances: { known: false } }).ultra.showUnknown, false);
  const hidden = scene({ t3, instances: { known: true, anyEnabled: false } });
  assert.equal(hidden.ultra.hasData, false);
  assert.equal(hidden.second.noMeter, "turned off in T3");
  assert.equal(hidden.chip, null);
});

test("chip tiers 1–4, cross-lab comparison, sub-percent room, bound recovery, and the direct route", () => {
  const codex = ordinary("codex", 88, NOW);
  assert.equal(scene().chip.main, "Claude Ultra 2 5h 66%");
  assert.equal(scene({ more: [codex] }).chip.main, "Codex 12%");
  const stale = scene({ peer: account(false, { dataAt: NOW - 45 * MIN }) });
  assert.equal(stale.chip.view.stale, true);
  assert.equal(stale.chip.main, "Claude Ultra 2 5h 66%");
  assert.match(stale.summary.text, /Ultra 2 read 45 min ago/);
  const small = scene({ peer: account(false, { windows: [windowReading("long", 99.8, THU, null)] }) });
  assert.equal(small.chip.main, "Claude Ultra 2 <1%");
  const unavailable = account(false, { unavailable: true, room: false, fableRoom: false });
  const cooling = account(true, { cooling: true, unavailable: true, cooldownUntil: at(25, 17), windows: [windowReading("long", 100, at(25, 16), null)] });
  assert.equal(scene({ direct: cooling, peer: unavailable }).chip.main, "Claude Ultra cooling · until 5:00 PM");
  const later = scene({ direct: { ...cooling, cooldownUntil: at(25, 15) }, peer: unavailable });
  assert.equal(later.chip.main, "Claude Ultra 0%");
  assert.equal(later.chip.refill, "4:00 PM");
  const unknown = scene({ peer: account(false, { room: null }), more: [codex] });
  assert.equal(unknown.chip.main, "Codex 12% · Claude hub —");
  const direct = scene({ direct: { ...cooling, disabled: true }, more: [codex] });
  assert.equal(direct.directChip.main, "Claude Ultra 0%");
  const passed = scene({ more: [codex], peer: account(false, { windows: [windowReading("long", 20, THU, null), windowReading("short", 100, NOW - MIN, null)] }) });
  assert.equal(passed.chip.main, "Codex 12% · Claude hub —");
});

test("an active Fable cooldown excludes Fable on both routes while account cooldown alone permits direct Fable", () => {
  const direct = account(true, { windows: [windowReading("long", 50, THU, 60)], scoped: fable(88), fableRoom: false });
  const more = [ordinary("codex", 60, NOW)];
  for (const until of [NOW + MIN, null]) {
    const s = scene({ direct: { ...direct, fableCooling: true, fableCooldownUntil: until }, peer: null, more });
    assert.equal(s.directChip.main, "Codex 40%");
    assert.equal(s.chip.main, "Codex 40%");
  }
  const accountCooling = { ...direct, cooling: true, cooldownUntil: NOW + MIN, room: false };
  assert.equal(scene({ direct: accountCooling, peer: null, more }).directChip.main, "Claude Ultra Fable 12%");
  const elapsed = { ...accountCooling, fableCooling: true, fableCooldownUntil: NOW };
  assert.equal(scene({ direct: elapsed, peer: null, more }).directChip.main, "Claude Ultra Fable 12%");
});

test("stale or offline hub cooling leaves fresh direct T3 Fable warnings, forecasts and chip readings alone", () => {
  const t3At = NOW - MIN;
  const t3 = C.labsFromT3({ state: "ok", providers: [{ lab: "claude", canonical: true, enabled: true,
    limits: { checkedAt: t3At, windows: [["seven_day", 50], ["seven_day_fable", 88]].map(([id, usedPercent]) =>
      ({ id, usedPercent, kind: "weekly", durationMins: 7 * 1440, resetsAt: SUN })) } }] }, NOW);
  for (const offline of [false, true]) {
    for (const until of [NOW + HOUR, null]) {
      const direct = account(true, { fableCooling: true, fableCooldownUntil: until });
      const s = scene({ direct, peer: null, t3, offline, checkedAt: offline ? NOW : NOW - 15 * MIN,
        more: [ordinary("codex", 60, NOW)] });
      assert.equal(s.ultra.fable.source, "t3");
      assert.equal(s.ultra.fable.stale, false);
      assert.equal(C.hubAccountEval(s.ultra, NOW).fableCoolingLabel, null);
      assert.equal(C.fableForecastSuppressed(s.ultra, NOW), false);
      assert.ok(fc(s.ultra).some((line) => line.startsWith("Fable: estimated to run out")));
      assert.equal(s.directChip.main, "Claude Ultra Fable 12%");
    }
  }
  const peer = account(false, { cooling: true, cooldownUntil: NOW + HOUR });
  const s = scene({ peer, checkedAt: NOW - 15 * MIN });
  assert.equal(C.fableForecastSuppressed(s.second, NOW), false);
});

test("a stale Fable ceiling greys only its winning chip, while exhausted and cooling Fable leave the comparison", () => {
  const peer = account(false, { source: "headers", dataAt: NOW - MIN, scoped: fable(96), usageDataAt: NOW - 31 * MIN });
  const s = scene({ peer, more: [ordinary("codex", 88, NOW)] });
  assert.match(s.summary.text, /room on Ultra 2 · Fable room — · Ultra 2 Fable read 31 min ago$/);
  assert.equal(s.chip.main, "Claude Ultra 2 Fable 4%");
  assert.equal(s.chip.view.stale, true);
  assert.equal(s.second.stale, false);
  assert.equal(C.hubSourceText(s.second), "hub headers · read 1 min ago · Fable read 31 min ago");
  for (const f of [{ fableCooling: true }, { scoped: fable(100) }, { scoped: fable(96, NOW - 1) }]) {
    assert.equal(scene({ peer: { ...peer, ...f }, more: [ordinary("codex", 88, NOW)] }).chip.main, "Codex 12%");
  }
});

test("a Fable reading over an hour old with unknown room still caps the chip until reset", () => {
  const peer = account(false, { source: "headers", scoped: fable(96), usageAgeMin: 65,
    usageDataAt: NOW - 65 * MIN, fableRoom: null });
  const more = [ordinary("codex", 88, NOW)];
  const s = scene({ peer, more });
  assert.match(s.summary.text, /room on Ultra 2 · Fable room —/);
  assert.equal(s.chip.main, "Claude Ultra 2 Fable 4%");
  assert.equal(s.chip.view.stale, true);
  assert.equal(s.second.stale, false);
  for (const fields of [{ fableRoom: false }, { fableCooling: true }, { scoped: fable(96, NOW) }]) {
    assert.equal(scene({ peer: { ...peer, ...fields }, more }).chip.main, "Codex 12%");
  }
});

test("direct account ignores non-direct verdict veto, and unavailable counts as out on both accounts", () => {
  const good = account(true, { room: false, fableRoom: false, windows: [windowReading("long", 10, THU, null)] });
  assert.equal(scene({ direct: good, peer: null }).summary.text, "Claude hub · room on Ultra · Fable room on Ultra · read just now");
  const out = scene({ direct: { ...good, unavailable: true }, peer: account(false, { cooling: true, cooldownUntil: THU }) });
  assert.match(out.summary.text, /no room · no Fable room/);
});

test("account tags, stop ownership, shared-reset legend, matched and unmatched pooled tiers", () => {
  const verdict = { tier: "T0", tierName: "T0 normal (Ultra 2 has room)", stops: ["hold"], fableStop: 90, scoped: [],
    hubPool: true, hubWithRoom: ["Ultra 2"], hubWithRoomUnmatched: false };
  const opts = { more: [ordinary("claude", 45, NOW, { verdict })] };
  const s = scene(opts);
  assert.equal(C.hubAccountTags(s.ultra, { hasDirectEnabled: true }, NOW)[0], "direct and hub");
  assert.equal(C.hubAccountTags(s.ultra, {}, NOW)[0], "hub");
  const off = scene({ direct: account(true, { disabled: true }) }).ultra;
  assert.equal(C.hubAccountTags(off, { hasDirectEnabled: true }, NOW)[0], "direct · off in hub");
  assert.equal(C.hubAccountTags(off, { hasDirectEnabled: false }, NOW)[0], "off in hub");
  const headers = scene({ peer: account(false, { source: "headers", scoped: [] }) }).second;
  assert.ok(C.hubAccountTags(headers, {}, NOW).includes("headers only"));
  assert.equal(headers.barScoped, null);
  assert.equal(C.bGeometry(s.ultra, 100, 22, "lg").stop.x, 10);
  assert.equal(C.bGeometry(s.second, 100, 22, "lg").stop, null);
  assert.equal(C.scopedRowText(s.second.fable, s.second, NOW).second, null);
  assert.ok(C.fableLegend([s.second, s.ultra]).some((l) => l.includes("Tick on Claude Ultra:") && !l.includes("same refill")));
  assert.match(C.bLegend(s.vs), /where shown/);
  assert.match(C.hubTierLine(s.ultra, s.summary, NOW).text, /^T0 normal.*stops: hold/);
  for (const fields of [{ hubWithRoomUnmatched: true }, { hubWithRoom: ["Other"] }]) {
    const v = { ...s.ultra, verdict: { ...verdict, ...fields } };
    assert.deepEqual(clone(C.hubTierLine(v, s.summary, NOW)), { text: "T0 (stale)", title: verdict.tierName });
  }
});

test("a pooled tier uses the hub check and the account with room when direct Ultra is benched", () => {
  const tierName = "T0 normal (the hub counts as one: Ultra 2 has room; the direct account alone is T3 Protect)";
  const verdict = { tier: "T0", tierName, hubPool: true, hubWithRoom: ["Ultra 2"] };
  const stamp = NOW - 16 * MIN;
  const opts = { direct: account(true, { windows: [windowReading("long", 100, SUN, null, stamp)], dataAt: stamp }),
    more: [ordinary("claude", 100, stamp, { verdict })] };
  const s = scene(opts);
  assert.equal(s.ultra.verdictAt, stamp);
  assert.equal(s.ultra.carrierAt, NOW);
  assert.deepEqual(Array.from(s.summary.roomOn), ["Ultra 2"]);
  assert.equal(C.hubTierLine(s.ultra, s.summary, NOW).text, tierName);
  const oldCarrier = { ...s.ultra, carrierAt: NOW - 11 * MIN };
  assert.equal(C.hubTierLine(oldCarrier, s.summary, NOW).text, "T0 (stale)");
  const oldPeer = scene({ ...opts, peer: account(false, { dataAt: NOW - 45 * MIN }) });
  assert.deepEqual(Array.from(oldPeer.summary.roomOn), []);
  assert.equal(C.hubTierLine(oldPeer.ultra, oldPeer.summary, NOW).text, "T0 (stale)");
});

test("absent hub, offline listed accounts, saved roster and first-run offline sentinel", () => {
  const lu = ordinary("claude", 20, NOW);
  assert.equal(C.mergeLabs({}, [lu])[0].name, "Claude");
  const roster = [account(true), account(false)].map(({ id, label, direct }) => ({ id, label, direct }));
  for (const options of [{}, { direct: null, peer: null, roster }]) {
    const s = scene({ offline: true, more: [lu], ...options });
    assert.deepEqual(Array.from(s.vs.slice(0, 3), (v) => v.id), ["claude", "claude-ultra-2", "agclaude"]);
    assert.equal(s.ultra.lp.left, 80);
    assert.equal(s.ultra.name, "Claude Ultra");
    assert.equal(C.shortBarText(s.second, NOW), "— · hub offline");
  }
  const cold = scene({ direct: null, peer: null, offline: true, more: [lu] });
  assert.equal(cold.ultra.name, "Claude");
  assert.equal(cold.second.name, "Claude hub");
  assert.equal(C.compactLabel(cold.second, NOW), "— · offline");
});

test("captured route rejects local A → remote A, changed thread, bare mcp environment and draft", () => {
  const local = { kind: "thread", threadId: "thread-A", environmentId: "mcp:env-local" };
  const reply = { claudeRoute: "direct", claudeRouteEnv: "env-local", claudeRouteFor: "thread-A" };
  assert.equal(C.effectiveClaudeRoute(reply, local, local), "direct");
  for (const live of [{ ...local, environmentId: "remote" }, { ...local, threadId: "thread-B" }, { kind: "draft" }]) {
    assert.equal(C.effectiveClaudeRoute(reply, local, live), "hub");
  }
  const empty = { ...local, environmentId: "mcp:" };
  assert.equal(C.effectiveClaudeRoute({ ...reply, claudeRouteEnv: "mcp:" }, empty, empty), "hub");
});

test("two window projections are checked independently and narrow unscoped Codex fits a compact clock", () => {
  const v = scene().second;
  const windows = v.windows.map((w) => ({ ...w, projectionFrom: { live: true, at: NOW }, projectionResetsAt: w.resetsAt + (w.role === "short" ? HOUR : 0) }));
  const result = C.labView({ ...v, windows }, NOW);
  assert.equal(result.short.projection, null);
  assert.equal(result.long.projection, 7);
  const codex = C.labView({ ...ordinary("codex", 90, NOW), hasMeter: true }, NOW);
  const short = "10% · Sun 3:59p";
  const measure = (s) => s.length * 7;
  assert.equal(C.shortBarText(codex, NOW, measure(short), measure), short);
  assert.match(C.bTooltip(codex, NOW), /Sun 3:59 PM/);
  assert.equal(C.fmtClockCompact(at(25, 16, 59), NOW), "4:59p");
});
