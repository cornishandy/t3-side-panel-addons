// The pure part of public/extras.js, run in a VM (no browser needed).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const src = fs.readFileSync(new URL("../public/extras.js", import.meta.url), "utf8");
const sandbox = { window: { __T3X_TEST__: {} } };
vm.runInNewContext(src, sandbox);
const C = sandbox.window.__T3X_TEST__.core;
const plain = (v) => JSON.parse(JSON.stringify(v)); // values from the VM have its own prototypes
const fonts = JSON.parse(fs.readFileSync(new URL("../fonts.json", import.meta.url), "utf8")).families;

const NOW = Date.parse("2026-10-20T02:00:00Z");
const MIN = 60e3;
const H = 3600e3;
const DAY = 86400e3;

test("the file stops before touching the DOM when loaded for tests", () => {
  assert.equal(typeof C.labView, "function");
});

test("routes: only #/<environment>/<thread> is a thread; drafts and pages are not", () => {
  const env = "11111111-2222-4333-8444-555555555555";
  const th = "c0ffee00-0000-4000-8000-0000000000aa";
  assert.deepEqual(plain(C.parseRoute(`#/${env}/${th}`)), { kind: "thread", environmentId: env, threadId: th });
  assert.equal(C.parseRoute(`#/${env}/${encodeURIComponent("mcp:" + th)}`).threadId, "mcp:" + th);
  assert.equal(C.parseRoute(`#/${env}/${th}?x=1#frag`).threadId, th);
  const nested = "thread:command%3Amcp%3Asample";
  assert.equal(C.parseRoute("#/" + env + "/" + encodeURIComponent(nested)).threadId, nested);
  assert.notEqual(C.parseRoute("#/" + env + "/thread:bad%252Fpath").kind, "thread");
  assert.equal(C.parseRoute("#/draft/abc123456").kind, "draft");
  for (const h of ["#/settings/general", "#/projects/abcdef12", "#/pull-requests", "#/", "", "#/usage/abcdefgh", "#/a/b/c"]) {
    assert.notEqual(C.parseRoute(h).kind, "thread", h);
  }
  assert.equal(C.parseRoute("#/%E0%A4%A/x").kind, "unknown");
});

// ---------------------------------------------------------------- settings and fonts

test("settings: defaults, bad values ignored, unknown keys dropped", () => {
  const d = C.readSettings(null);
  assert.deepEqual(plain(d.fontHead), { family: "off", size: null });
  assert.equal(d.printOnly, true);
  assert.equal(d.showPartly, false);
  assert.equal(d.marker, "bar");
  assert.equal(d.fontTargets.headings, true);
  const s = C.readSettings(JSON.stringify({ usageHeader: false, marker: "neon", fontHead: { family: "Neucha", size: 125 }, fontBody: { family: "<script>", size: 133 }, fontTargets: { composer: false, bogus: 1 }, extra: 1 }));
  assert.equal(s.usageHeader, false);
  assert.equal(s.marker, "bar");
  assert.deepEqual(plain(s.fontHead), { family: "Neucha", size: 125 });
  assert.deepEqual(plain(s.fontBody), { family: "off", size: null }, "bad family and an off-step size are dropped");
  assert.equal(s.fontTargets.composer, false);
  assert.equal("extra" in s, false);
  assert.equal(C.readSettings("{not json").fontHead.family, "off");
  for (const bad of [79, 75, 205, 101, "120"]) assert.equal(C.readSettings(JSON.stringify({ fontHead: { family: "Neucha", size: bad } })).fontHead.size, null);
  for (const ok of [80, 155, 200]) assert.equal(C.readSettings(JSON.stringify({ fontHead: { family: "Neucha", size: ok } })).fontHead.size, ok, "sizes run 80–200% in 5% steps");
});

test("round 1's 3A-3D presets migrate to heading + body families, targets kept", () => {
  const m = (font) => {
    const s = C.readSettings(JSON.stringify({ font, fontTargets: { quotes: false } }));
    return [s.fontHead.family, s.fontBody.family, s.fontTargets.quotes];
  };
  assert.deepEqual(m("3A"), ["Caveat", "Kalam", false]);
  assert.deepEqual(m("3B"), ["Noteworthy", "Bradley Hand", false]);
  assert.deepEqual(m("3C"), ["Architects Daughter", "Patrick Hand", false]);
  assert.deepEqual(m("3D"), ["SignPainter", "Chalkboard SE", false]);
  assert.deepEqual(m("off"), ["off", "off", false]);
  // Once the new keys exist, the old one is ignored.
  assert.equal(C.readSettings(JSON.stringify({ font: "3A", fontHead: { family: "Neucha" } })).fontBody.family, "off");
  for (const [h, b] of Object.values(plain(C.LEGACY_PRESETS))) {
    assert.ok(fonts.some((f) => f.name === h) && fonts.some((f) => f.name === b), `${h}/${b} are in fonts.json`);
  }
});

const names = (groups) => groups.flatMap((g) => g.options.map((o) => o.name));
test("interface fonts: every area opts in independently; old settings never enable them", () => {
  const areas = plain(C.INTERFACE_TARGETS).map(([key]) => key);
  assert.equal(areas.length, 16);
  assert.equal(new Set(areas).size, areas.length);
  for (const raw of [null, '{"font":"3A"}', '{"fontMain":{"family":"Kalam"}}']) {
    const s = C.readSettings(raw);
    assert.equal(s.interfaceFontsOpen, false);
    for (const key of areas) {
      assert.equal(s.fontTargets[key], false, key);
      assert.equal(C.rootAttrs(s)[`data-t3x-ft-${key}`], null, key);
    }
  }
  for (const key of areas) {
    const s = C.readSettings(JSON.stringify({ interfaceFontsOpen: true, fontTargets: { [key]: true } }));
    assert.equal(s.interfaceFontsOpen, true);
    assert.equal(s.fontMain.family, "off", "selections can be saved while the font is off");
    for (const other of areas) assert.equal(s.fontTargets[other], key === other);
    const again = C.readSettings(JSON.stringify(s));
    assert.equal(again.fontTargets[key], true);
    assert.equal(C.rootAttrs(again)[`data-t3x-ft-${key}`], "");
  }
  const bad = C.readSettings('{"interfaceFontsOpen":"yes","fontTargets":{"settinglabels":"true","bogus":true}}');
  assert.equal(bad.interfaceFontsOpen, false);
  assert.equal(bad.fontTargets.settinglabels, false);
  assert.equal("bogus" in bad.fontTargets, false);
});
test("main text font: its own pick, off by default, two targets on by default, kept through presets", () => {
  const d = C.readSettings(null);
  assert.deepEqual(plain(d.fontMain), { family: "off", size: null });
  assert.equal(d.fontTargets.replies, true);
  assert.equal(d.fontTargets.mine, true);
  const s = C.readSettings(JSON.stringify({ fontMain: { family: "Neucha", size: 115 }, fontTargets: { mine: false } }));
  assert.deepEqual(plain(s.fontMain), { family: "Neucha", size: 115 });
  assert.deepEqual(plain(s.fontHead), { family: "off", size: null }, "picking the main text font alone leaves the others off");
  assert.equal(s.fontTargets.mine, false);
  assert.equal(s.fontTargets.replies, true);
  assert.equal(C.readSettings(JSON.stringify({ fontMain: { family: "<b>", size: 115 } })).fontMain.family, "off");
  assert.equal(C.readSettings(JSON.stringify({ font: "3A", fontMain: { family: "Kalam" } })).fontHead.family, "Caveat", "an old preset still migrates beside a main text pick");
  assert.equal(C.readSettings(JSON.stringify({ font: "3A" })).fontMain.family, "off", "old presets never set the main text font");
  const a = C.rootAttrs(s);
  assert.equal(a["data-t3x-ft-replies"], "");
  assert.equal(a["data-t3x-ft-mine"], null);
});

test("Print only (default) hides partly joined and joined; the chips reveal them as specified", () => {
  const base = C.readSettings(null);
  const printOnly = names(C.fontOptions(fonts, base, "off"));
  assert.equal(printOnly.length, 83 - 13 - 2);
  assert.ok(!printOnly.includes("Caveat") && !printOnly.includes("SignPainter"));
  const partly = names(C.fontOptions(fonts, { ...base, showPartly: true }, "off"));
  assert.equal(partly.length, 83 - 2);
  assert.ok(partly.includes("Caveat") && !partly.includes("Over the Rainbow"));
  const all = names(C.fontOptions(fonts, { ...base, printOnly: false, showPartly: false }, "off"));
  assert.equal(all.length, 83, "joined fonts appear when both chips are off");
  // A migrated joined choice stays listed, labelled, never silently replaced.
  const kept = C.fontOptions(fonts, base, "SignPainter").flatMap((g) => g.options).find((o) => o.name === "SignPainter");
  assert.ok(kept.hidden);
  assert.match(kept.label, /\bcursive\b/);
  assert.doesNotMatch(kept.label, /joined/);
  assert.match(kept.label, /hidden by the filter/);
});

test("pickers: four groups (Small capitals first, Rounded print after Handwritten), narrowest first, tags from the measurements", () => {
  const groups = plain(C.fontOptions(fonts, C.readSettings(null), "off", () => true));
  assert.deepEqual(groups.map((g) => g.label), ["Small capitals", "Handwritten", "Rounded print", "Condensed print"]);
  assert.equal(groups[0].options.length, 7, "Small capitals: Patrick Hand SC, Amatic SC and five new list-5 faces");
  assert.ok(groups[0].options.every((o) => fonts.find((f) => f.name === o.name).group === "sc"));
  assert.deepEqual(groups[2].options.map((o) => o.name).sort(), ["Chiron GoRound TC", "Darumadrop One", "Dosis Semibold", "Gowun Dodum", "Kiwi Maru", "Mochiy Pop One", "Stick", "Tsukimi Rounded", "Zen Maru Gothic"]);
  const hand = groups[1].options;
  assert.equal(hand[0].name, "Just Another Hand", "the narrowest hand first");
  const widths = hand.map((o) => fonts.find((f) => f.name === o.name).width);
  for (let i = 1; i < widths.length; i++) assert.ok(Math.round(widths[i] / 10) >= Math.round(widths[i - 1] / 10), "sorted by width");
  assert.match(hand[0].label, /★ · narrow, tall/);
  assert.ok(groups[3].options.every((o) => fonts.find((f) => f.name === o.name).group === "cond"));
  const mac = C.fontOptions(fonts, C.readSettings(null), "off", () => false).flatMap((g) => g.options).find((o) => o.name === "Noteworthy");
  assert.match(mac.label, /not on this Mac/);
});

// ---------------------------------------------------------------- T3's pace maths

const win = (o) => ({ id: "w", kind: "weekly", usedPct: 40, resetsAt: NOW + 4 * DAY, lengthSec: 7 * 86400, fetchedAt: NOW - MIN, ...o });

test("pace: T3's exact maths (remaining rounded, even pace, ±5 points; exactly 5 is on pace)", () => {
  // 3 of 7 days gone: elapsed 3/7 = 42.857%.
  const p = C.paceOf(win({ usedPct: 37.6 }), NOW);
  assert.equal(p.left, 62);
  assert.equal(p.timeLeft, 57);
  assert.ok(Math.abs(p.elapsed - 3 / 7) < 1e-12);
  assert.equal(p.pace, "under");
  const at = (used) => C.paceOf(win({ usedPct: used }), NOW).pace;
  const e = (3 / 7) * 100;
  assert.equal(at(e + 5), "on", "exactly +5 is on pace");
  assert.equal(at(e + 5.0001), "ahead");
  assert.equal(at(e - 5), "on");
  assert.equal(at(e - 5.0001), "under");
  // No reset or no length: no pace line, as in T3.
  assert.equal(C.paceOf(win({ resetsAt: null }), NOW).timeLeft, null);
  assert.equal(C.paceOf(win({ lengthSec: null, kind: "other" }), NOW).pace, null);
  assert.equal(C.paceOf(win({ usedPct: 104 }), NOW).left, 0);
  assert.equal(C.paceOf(win({ usedPct: null }), NOW), null);
});

test("window bounds: no valid length means no pace, except Grok's disclosed 7-day / calendar-month guess", () => {
  const grok = C.windowBounds({ kind: "weekly", resetsAt: NOW + DAY, lengthSec: null, assumeLength: true });
  assert.equal(grok.end - grok.start, 7 * DAY);
  assert.equal(grok.assumed, "week");
  for (const lengthSec of [null, undefined, 0, -60]) {
    assert.equal(C.windowBounds({ kind: "weekly", resetsAt: NOW + DAY, lengthSec }), null, `no guess without Grok's flag (${lengthSec})`);
  }
  for (const lengthSec of [0, -60]) assert.equal(C.windowBounds({ kind: "weekly", resetsAt: NOW + DAY, lengthSec, assumeLength: true }), null, "an invalid length is never replaced");
  const mar31 = Date.parse("2027-03-31T12:00:00Z");
  const m = C.windowBounds({ kind: "monthly", resetsAt: mar31, assumeLength: true });
  assert.equal(new Date(m.start).toISOString(), "2027-02-28T12:00:00.000Z", "Feb has no 31st");
  assert.equal(m.assumed, "month");
  const nov15 = C.windowBounds({ kind: "monthly", resetsAt: Date.parse("2026-11-15T00:00:00Z"), assumeLength: true });
  assert.equal(new Date(nov15.start).toISOString(), "2026-10-15T00:00:00.000Z");
  assert.notEqual(nov15.end - nov15.start, 30 * DAY, "never an assumed 30 days");
  assert.equal(C.windowBounds({ kind: "other", resetsAt: NOW }), null);
});

// ---------------------------------------------------------------- T3's cache, fail closed

const ENV = "0f0e0d0c-0b0a-4908-8706-050403020100";
const iso = (t) => new Date(t).toISOString();
const checked = iso(NOW - 2 * MIN);
function t3Record(over = {}) {
  return JSON.stringify({
    schemaVersion: 1,
    environmentId: ENV,
    config: {
      secretSetting: "should never be read",
      providers: [
        { instanceId: "codex", driver: "codex", enabled: true, status: "ready", credentialFingerprint: "fp-SECRET", auth: { email: "andy@example.com" },
          usageLimits: { checkedAt: checked, credentialFingerprint: "fp-SECRET2", windows: [{ id: "primary", kind: "weekly", label: "Weekly", usedPercent: 51, resetsAt: iso(NOW + 4 * DAY), windowDurationMins: 10080 }], resetCredits: { availableCount: 3, nextExpiresAt: iso(NOW + 2 * DAY), nextCreditId: "cred-SECRET" } } },
        { instanceId: "codex_openai_api", driver: "codex", enabled: true, usageLimits: { checkedAt: checked, unavailable: { reason: "unsupported" }, windows: [] } },
        { instanceId: "claudeAgent", driver: "claudeAgent", enabled: true, usageLimits: { checkedAt: checked, windows: [
          { id: "five_hour", kind: "session", label: "Session", usedPercent: 32, resetsAt: iso(NOW + 4 * H), windowDurationMins: 300 },
          { id: "seven_day", kind: "weekly", label: "Weekly", usedPercent: 37, resetsAt: iso(NOW + 5.8 * DAY), windowDurationMins: 10080 },
          { id: "seven_day_fable", kind: "weekly", label: "Weekly · Fable", usedPercent: 15, resetsAt: iso(NOW + 5.8 * DAY), windowDurationMins: 10080 },
        ] } },
        { instanceId: "grok", driver: "grok", enabled: true, usageLimits: { checkedAt: checked, windows: [{ id: "subscription", kind: "weekly", label: "Weekly", usedPercent: 73, resetsAt: iso(NOW + 4.9 * DAY) }] } },
        { instanceId: "antigravity", driver: "antigravity", enabled: true, usageLimits: { checkedAt: checked, windows: [
          { id: "3p-5h", kind: "session", label: "Claude & GPT (shared) · 5-hour", usedPercent: 0, resetsAt: iso(NOW + 5 * H), windowDurationMins: 300 },
          { id: "gemini-5h", kind: "session", label: "Gemini · 5-hour", usedPercent: 14.29409, resetsAt: iso(NOW + 0.6 * H), windowDurationMins: 300 },
          { id: "3p-weekly", kind: "weekly", label: "Claude & GPT (shared) · Weekly", usedPercent: 0, resetsAt: iso(NOW + 7 * DAY), windowDurationMins: 10080 },
          { id: "gemini-weekly", kind: "weekly", label: "Gemini · Weekly", usedPercent: 53.561273, resetsAt: iso(NOW + 4.9 * DAY), windowDurationMins: 10080 },
        ] } },
        { instanceId: "opencode", driver: "opencode", enabled: true, usageLimits: { checkedAt: checked, unavailable: { reason: "unsupported" }, windows: [] } },
        { instanceId: "cursor", driver: "cursor", enabled: false, usageLimits: null },
      ],
    },
    ...over,
  });
}

test("T3's record: only numbers, labels, times and status survive; nothing else is kept", () => {
  const p = C.projectT3Config(t3Record(), ENV);
  assert.equal(p.state, "ok");
  const text = JSON.stringify(p);
  for (const secret of ["SECRET", "andy@example.com", "secretSetting", "credentialFingerprint", "nextCreditId"]) assert.ok(!text.includes(secret), secret);
  assert.deepEqual(Object.keys(p.providers[0]).sort(), ["canonical", "enabled", "lab", "limits", "retired"]);
  assert.equal(p.providers[0].retired, false);
});

test("T3's record keeps no provider or window ids of its own: known buckets get our fixed names, the rest are dropped", () => {
  const sentinel = "acct-private@example.test";
  const p = C.projectT3Config({ schemaVersion: 1, environmentId: ENV, config: { providers: [
    { instanceId: sentinel, driver: "codex", usageLimits: { checkedAt: checked, windows: [{ id: sentinel, label: sentinel, kind: "weekly", usedPercent: 20 }, { id: "primary", label: sentinel, kind: "weekly", usedPercent: 30, resetsAt: iso(NOW + DAY), windowDurationMins: 10080 }] } },
    { instanceId: "x", driver: sentinel, usageLimits: { checkedAt: checked, windows: [] } },
  ] } }, ENV);
  assert.ok(!JSON.stringify(p).includes(sentinel));
  assert.equal(p.providers.length, 1, "unknown drivers dropped");
  assert.equal(p.providers[0].canonical, false);
  assert.deepEqual(plain(p.providers[0].limits.windows.map((w) => [w.id, w.label])), [["primary", "Weekly"]]);
});

test("T3's record fails closed: another schema, another environment, bad JSON, wrong shape", () => {
  assert.equal(C.projectT3Config(t3Record({ schemaVersion: 2 }), ENV).state, "schema");
  assert.equal(C.projectT3Config(t3Record(), "another-env").state, "schema");
  assert.equal(C.projectT3Config("{nope", ENV).state, "schema");
  assert.equal(C.projectT3Config(JSON.stringify({ schemaVersion: 1, environmentId: ENV, config: {} }), ENV).state, "schema");
  assert.equal(C.projectT3Config(undefined, ENV).state, "missing");
  assert.equal(C.projectT3Config(JSON.parse(t3Record()), ENV).state, "ok", "a stored object works too");
  assert.equal(C.projectT3Config(t3Record(), null).state, "schema");
});

const t3labs = () => C.labsFromT3(C.projectT3Config(t3Record(), ENV), NOW);

test("labs from T3: Claude, Claude AG (Antigravity's shared windows), Codex (not its paid API instance), Gemini, Grok", () => {
  const L = t3labs();
  const roles = (id) => L[id].windows.map((w) => [w.id, w.role]);
  assert.deepEqual(plain(roles("claude")), [["five_hour", "short"], ["seven_day", "long"], ["seven_day_fable", "extra"]]);
  assert.deepEqual(plain(roles("codex")), [["primary", "long"]], "no made-up 5-hour row");
  assert.equal(L.codex.canonical, true, "the codex instance, not codex_openai_api");
  assert.equal(L.codex.resetCredits.availableCount, 3);
  assert.deepEqual(plain(roles("gemini")), [["gemini-5h", "short"], ["gemini-weekly", "long"]], "Gemini keeps only its own windows");
  assert.deepEqual(plain(roles("agclaude")), [["3p-5h", "short"], ["3p-weekly", "long"]]);
  assert.equal(L.agclaude.name, "Claude AG");
  assert.equal(L.agclaude.hasMeter, true);
  assert.equal(L.agclaude.resetCredits, null);
  assert.deepEqual(plain(roles("grok")), [["subscription", "long"]]);
  assert.equal(L.opencode.hasMeter, false);
  assert.equal(L.cursor.enabled, false);
  assert.equal(L.claude.live, true);
  const old = C.labsFromT3(C.projectT3Config(t3Record(), ENV), NOW + 20 * MIN);
  assert.equal(old.claude.live, false, "older than 15 min by checkedAt = stale");
});

const serverLabs = [
  { id: "claude", name: "Claude", colour: "#d97757", source: "lab-usage", live: true, fetchedAt: NOW - 3 * MIN, verdict: { tier: "T0", tierName: "T0 normal" }, windows: [
    { id: "c5h", role: "short", kind: "session", usedPct: 30, resetsAt: NOW + 4 * H, lengthSec: 18000, fetchedAt: NOW - 3 * MIN, live: true, projection: 80, projectionAt: NOW - MIN, projectionUsed: 30 },
    { id: "cwk", role: "long", kind: "weekly", usedPct: 36, resetsAt: NOW + 5.8 * DAY, lengthSec: 604800, fetchedAt: NOW - 3 * MIN, live: true, projection: 210, projectionAt: NOW - MIN, projectionUsed: 36 },
  ] },
  { id: "codex", name: "Codex", colour: "#2fa37a", source: "lab-usage", live: true, fetchedAt: NOW - MIN, verdict: { gate: { action: "GO", reason: "x" } }, windows: [
    { id: "xwk", role: "long", kind: "weekly", usedPct: 50, resetsAt: NOW + 4 * DAY, lengthSec: 604800, fetchedAt: NOW - MIN, live: true, projection: 116.7, projectionAt: NOW - MIN, projectionUsed: 50 },
  ] },
];

test("merge: T3's numbers in the bars, lab-usage's projection and verdict beside them; every lab listed once", () => {
  const m = C.mergeLabs(t3labs(), serverLabs);
  assert.deepEqual(plain(m.map((l) => l.id)), ["claude", "agclaude", "codex", "gemini", "grok", "opencode", "cursor", "pi", "muse"]);
  const lab = (labs, id) => labs.find((l) => l.id === id);
  const claude = m[0];
  assert.equal(claude.source, "t3");
  assert.equal(claude.windows.find((w) => w.role === "long").usedPct, 37, "T3's number, not lab-usage's 36");
  assert.equal(claude.windows.find((w) => w.role === "long").projection, 210);
  assert.equal(claude.verdict.tier, "T0");
  assert.equal(lab(m, "opencode").hasMeter, false);
  assert.equal(lab(m, "opencode").noMeter, "T3 has no meter for it");
  assert.equal(lab(m, "cursor").noMeter, "turned off in T3");
  assert.equal(lab(m, "pi").noMeter, "no meter yet");
  assert.equal(lab(m, "agclaude").source, "t3", "Claude AG comes from T3's Antigravity reading only");
  assert.equal(lab(m, "agclaude").verdict, null, "no lab-usage tier or gate for it");
  // T3's cache unavailable: Claude and Codex fall back to lab-usage; the rest have no meter.
  const fb = C.mergeLabs(null, serverLabs);
  assert.equal(fb[0].source, "lab-usage");
  assert.equal(fb[0].windows.find((w) => w.role === "long").usedPct, 36);
  assert.equal(lab(fb, "gemini").hasMeter, false);
  assert.equal(lab(fb, "agclaude").hasMeter, false, "lab-usage never stands in for Claude AG");
});

const view = (id, now = NOW, labs = C.mergeLabs(t3labs(), serverLabs)) => C.labView(labs.find((l) => l.id === id), now, {});

function grokReading(limits = { checkedAt: checked, windows: [] }, enabled = true, now = NOW) {
  const record = JSON.parse(t3Record());
  const p = record.config.providers.find((p) => p.driver === "grok");
  p.usageLimits = limits;
  p.enabled = enabled;
  return C.views(C.mergeLabs(C.labsFromT3(C.projectT3Config(record, ENV), now), serverLabs), now, {});
}

test("Grok with no percentage stays visible, unknown and separate from measured zero", () => {
  const vs = grokReading();
  const g = vs.find((v) => v.id === "grok");
  assert.deepEqual(plain(C.visibleLabs(vs).map((v) => v.id)), ["claude", "agclaude", "codex", "gemini", "grok"]);
  assert.equal(g.hasData, false);
  assert.equal(g.minLeft, null);
  assert.equal(g.windows.length, 0);
  assert.equal(g.stale, false);
  assert.equal(C.compactLabel(g, NOW), "— · unavailable");
  assert.match(C.bTooltip(g, NOW), /Grok did not report a usage percentage/);
  assert.match(C.bTooltip(g, NOW), /Last checked 2 min ago/);
  assert.equal(C.forecast(g, NOW).state, "unavailable");
  assert.notEqual(C.mostConstrained(vs).id, "grok", "missing usage never looks like a tightest limit");
  const summary = C.composerSummary(vs, NOW);
  assert.match(summary.main, / · Grok —$/);
  assert.equal(summary.view.id, C.mostConstrained(vs).id, "the real tightest limit stays primary");
  assert.equal(summary.unknown[0].id, "grok");

  const measured = grokReading({ checkedAt: checked, windows: [{ id: "subscription", kind: "weekly", usedPercent: 0 }] }).find((v) => v.id === "grok");
  assert.equal(measured.hasData, true);
  assert.equal(measured.lp.left, 100);
  assert.equal(C.compactLabel(measured, NOW), "100% left", "an explicit zero is a real reading");
});

test("missing Grok readings keep failure and staleness visible; disabled providers stay hidden", () => {
  const stale = grokReading(undefined, true, NOW + 16 * MIN).find((v) => v.id === "grok");
  assert.equal(stale.stale, true);
  assert.match(C.bTooltip(stale, NOW + 16 * MIN), /\(stale\)/);
  const failed = grokReading({ checkedAt: checked, windows: [], unavailable: { reason: "probeFailed" } }).find((v) => v.id === "grok");
  assert.equal(failed.noMeter, "T3 couldn't read it");
  assert.match(C.bTooltip(failed, NOW), /T3 couldn't read it/);
  assert.ok(!C.visibleLabs(grokReading(undefined, false)).some((v) => v.id === "grok"));
  assert.ok(!C.visibleLabs(C.views(C.mergeLabs({}, []), NOW, {})).length, "unconfigured providers aren't invented");
  assert.equal(C.composerSummary([], NOW), null);
});

test("the composer can show Grok unavailable even when no numeric meters exist", () => {
  const only = grokReading().filter((v) => v.id === "grok");
  const summary = C.composerSummary(only, NOW);
  assert.equal(summary.main, "Grok —");
  assert.equal(summary.refill, null);
  assert.equal(summary.view.hasData, false);
  assert.equal(summary.unknown.length, 1);
});

test("lab views: stale by source, the composer's lab counts short windows too", () => {
  const vs = C.views(C.mergeLabs(t3labs(), serverLabs), NOW, {});
  assert.deepEqual(plain(vs.filter((v) => v.hasData).map((v) => v.id)), ["claude", "agclaude", "codex", "gemini", "grok"]);
  const g = vs.find((v) => v.id === "grok");
  assert.equal(C.mostConstrained(vs).id, "grok", "Grok has 27% left, the least");
  // Make Gemini's 5-hour window the tightest limit of all.
  const tight = C.mergeLabs(t3labs(), serverLabs).map((l) => (l.id === "gemini" ? { ...l, windows: l.windows.map((w) => (w.id === "gemini-5h" ? { ...w, usedPct: 95 } : w)) } : l));
  assert.equal(C.mostConstrained(C.views(tight, NOW, {})).id, "gemini");
  assert.equal(g.stale, false);
  assert.equal(C.labView(C.mergeLabs(t3labs(), serverLabs)[0], NOW + 16 * MIN, {}).stale, true);
  // U3: the fixture's healthy Fable reading joins the fullest line. It gives way to today's wording next.
  assert.match(C.compactLabel(view("claude"), NOW), /^63% left · Fable 85% · 5h 68% · refills /, "12 points ahead of its clock: amber, so its refill shows");
  assert.equal(C.compactLabel(view("codex"), NOW), "49% left");
});

test("T3's blocking rule: Claude's week used up blocks its 5-hour window (empty tank, no pace)", () => {
  const labs = C.mergeLabs(t3labs(), serverLabs).map((l) => (l.id === "claude" ? { ...l, windows: l.windows.map((w) => (w.role === "long" ? { ...w, usedPct: 100 } : w)) } : l));
  const v = C.labView(labs[0], NOW, {});
  assert.equal(v.blocked, true);
  assert.equal(v.sp.left, 0);
  assert.equal(v.sp.pace, null);
  // U3: healthy Fable stays in the fullest line. The next candidate is today's blocked line.
  assert.equal(C.compactLabel(v, NOW), `0% left · Fable 85% · 5h blocked · week refills ${C.fmtClock(v.long.resetsAt, NOW)}`);
  assert.match(C.bTooltip(v, NOW), /5-hour: blocked by the weekly limit until /);
  const g = C.bGeometry(v, 200, 17);
  assert.equal(g.tank.level, 0);
  assert.equal(g.tank.amber, false);
});

// ---------------------------------------------------------------- B geometry and words

test("B: fill = long window left, needle at its even pace, tank level = 5-hour left on its own scale", () => {
  const v = view("claude");
  const g = C.bGeometry(v, 200, 17);
  assert.ok(Math.abs(g.fillW - 200 * 0.63) < 1e-9);
  assert.ok(Math.abs(g.tank.cx - 200 * v.lp.timeLeftExact / 100) < 1e-9);
  assert.ok(Math.abs(g.tank.level - 0.68) < 1e-9);
  assert.equal(g.needle, null);
  // Codex reports no 5-hour window: the plain line, never an empty tank.
  const x = C.bGeometry(view("codex"), 200, 17);
  assert.equal(x.tank, null);
  assert.ok(x.needle);
  // Missing short-window reading (null %): also the plain line.
  const labs = C.mergeLabs(t3labs(), serverLabs).map((l) => (l.id === "claude" ? { ...l, windows: l.windows.filter((w) => w.role !== "short") } : l));
  assert.equal(C.bGeometry(C.labView(labs[0], NOW, {}), 200, 17).tank, null);
});

test("B: amber comes from unrounded values (5-hour window more than 5 points ahead of its clock)", () => {
  // Gemini's 5-hour: 0.6 h left of 5 h = 88% elapsed. Used 93.0001 is 5.0001 points ahead.
  const at = (used) => {
    const labs = C.mergeLabs(t3labs(), serverLabs).map((l) => (l.id === "gemini" ? { ...l, windows: l.windows.map((w) => (w.id === "gemini-5h" ? { ...w, usedPct: used } : w)) } : l));
    return C.bGeometry(C.labView(labs.find((l) => l.id === "gemini"), NOW, {}), 200, 17).tank.amber;
  };
  assert.equal(at(93.0001), true);
  assert.equal(at(93), false, "exactly 5 points is on pace");
});

test("B: the tooltip says both scales in Astra's words", () => {
  const t = C.bTooltip(C.labView(withWin("claude", "short", { usedPct: 20 }), NOW, {}), NOW); // on pace: no refill lead
  // U10 adds the Fable reading, with "left" and its own reset, before the updated time.
  assert.match(t, /^Claude · This Mac\. Week: 63% left; even pace 83% left; resets \S+ .+\. 5-hour: 80% left; even pace \d+% left; resets .+\. Amber tank means spending more than 5 percentage points ahead of the 5-hour clock\. Fable: 85% left; resets .+\. Updated 2 min ago\.$/);
  const grok = C.bTooltip(view("grok"), NOW);
  assert.match(grok, /Pace assumed: Grok doesn't report its window length\./);
  assert.doesNotMatch(grok, /5-hour/);
  const vs = C.views(C.mergeLabs(t3labs(), serverLabs), NOW, {});
  assert.equal(C.bLegend(vs), "Bar: week remaining. Needle position: even weekly pace. Tank level: 5-hour remaining, a separate limit.");
  const monthly = vs.map((v) => (v.hasData ? { ...v, longWord: "Month", longAdj: "monthly" } : v));
  assert.equal(C.bLegend(monthly), "Bar: month remaining. Needle position: even monthly pace. Tank level: 5-hour remaining, a separate limit.");
});

// ---------------------------------------------------------------- D: forecast, history, geometry

test("forecast uses lab-usage's projection (% used AT reset): one rate for the line, crossing and words", () => {
  const v = view("codex");
  const f = C.forecast(v, NOW);
  const end = v.long.resetsAt;
  const rate = (116.7 - 50) / (end - (NOW - MIN));
  assert.equal(f.source, "lab-usage");
  assert.ok(Math.abs(f.rate - rate) < 1e-15);
  assert.equal(f.state, "out");
  assert.ok(Math.abs(f.crossing - ((NOW - MIN) + 50 / rate)) < 1);
  assert.match(f.text, /^Estimated to run out \S+ .+ at this pace$/);
  const g = C.dGeometry(v, [], NOW, 300, 64);
  assert.ok(Math.abs(g.cross.x - 300 * (f.crossing - (end - 7 * DAY)) / (7 * DAY)) < 1e-6, "the ✕ sits where the words say");
  assert.equal(g.proj[1][0], g.cross.x);
});

test("a Codex manual reset counts: 70% used, 1 day before the reset, runs out (not 'lasts')", () => {
  // Six days into the week, 70% used: the plain average since the window start (70 × 7/6 = 82%)
  // would promise enough. A manual reset 12 hours ago restarted the count, so lab-usage projects
  // 70 × 36/12 = 210% at the reset.
  const t = NOW - MIN;
  const lu = [{ ...serverLabs[1], windows: [{ ...serverLabs[1].windows[0], usedPct: 70, resetsAt: NOW + DAY, projection: 70 * ((NOW + DAY - (t - 12 * H)) / (12 * H)), projectionAt: t, projectionUsed: 70 }] }];
  const labs = C.mergeLabs(t3labs(), lu).map((l) => (l.id === "codex" ? { ...l, windows: l.windows.map((w) => ({ ...w, usedPct: 70, resetsAt: NOW + DAY })) } : l));
  const v = C.labView(labs.find((l) => l.id === "codex"), NOW, {});
  assert.ok(70 * 7 / 6 < 100, "the plain average would say it lasts");
  const f = C.forecast(v, NOW);
  assert.equal(f.state, "out");
  assert.ok(Math.abs(v.epochStart - (t - 12 * H)) < 1000, "the usage epoch comes from the projection");
  assert.ok(f.crossing < NOW + DAY);
});

test("lab-usage's projection is used only for the reading it was made from (Sol's cases)", () => {
  const w = (o) => ({ id: "primary", role: "long", kind: "weekly", usedPct: 20, resetsAt: NOW + 3 * DAY, lengthSec: 7 * 86400, fetchedAt: NOW, live: true, ...o });
  const t3lab = (o) => ({ id: "codex", name: "Codex", colour: "#000", source: "t3", live: true, hasMeter: true, fetchedAt: NOW, windows: [w(o)] });
  const lu = (o, lab = {}) => ({ id: "codex", source: "lab-usage", live: true, fetchedAt: NOW, ...lab, windows: [w({ usedPct: 20, projectionUsed: 20, projectionAt: NOW, projection: 40, ...o })] });
  const fc = (t, s, fails = {}) => C.forecast(C.labView(C.mergeLabs({ codex: t }, [s]).find((x) => x.id === "codex"), NOW, fails), NOW);
  assert.equal(fc(t3lab({}), lu({})).source, "lab-usage", "fresh, same reset, same usage: used");
  // Another reset (and 70% vs 20%): dropped; Codex's epoch is then unknown.
  assert.equal(fc(t3lab({ usedPct: 70, resetsAt: NOW + DAY }), lu({ resetsAt: NOW + 3 * DAY })).state, "unavailable");
  assert.equal(fc(t3lab({}), lu({ resetsAt: NOW + 3 * DAY + 121e3 })).state, "unavailable", "more than 120 s apart");
  assert.equal(fc(t3lab({}), lu({ resetsAt: NOW + 3 * DAY + 119e3 })).source, "lab-usage");
  // Stale or failed lab-usage: dropped.
  assert.equal(fc(t3lab({ usedPct: 85 }), lu({ usedPct: 10, live: false, fetchedAt: NOW - 2 * H, projectionUsed: 10, projectionAt: NOW - 2 * H, projection: 20 }, { live: false, fetchedAt: NOW - 2 * H }), { labUsage: NOW - MIN }).state, "unavailable");
  assert.equal(fc(t3lab({}), lu({}, { fetchedAt: NOW - 11 * MIN })).state, "unavailable", "older than 10 min");
  assert.equal(fc(t3lab({}), lu({}), { labUsage: NOW - MIN }).state, "unavailable", "a failed refresh");
  // More than 3 points apart, or a drop since it was worked out (a manual reset).
  assert.equal(fc(t3lab({ usedPct: 24 }), lu({})).state, "unavailable");
  assert.equal(fc(t3lab({ usedPct: 1 }), lu({ usedPct: 80, projectionUsed: 80, projectionAt: NOW - MIN, projection: 150 })).state, "unavailable");
  assert.equal(fc(t3lab({ usedPct: 19, fetchedAt: NOW }), lu({ projectionAt: NOW - MIN })).state, "unavailable", "dropped 1 point since");
  // Claude keeps a known epoch, so it falls back to the average since the window start.
  const claude = { ...t3lab({ id: "seven_day" }), id: "claude", name: "Claude" };
  assert.equal(C.forecast(C.labView(C.mergeLabs({ claude }, [{ ...lu({ resetsAt: NOW + DAY }), id: "claude" }])[0], NOW, {}), NOW).source, "average");
});

test("no valid length, no pace: Claude and Codex never get a made-up week (Sol's cases)", () => {
  for (const len of [null, 0, -60]) {
    const lab = { id: "claude", name: "Claude", colour: "#000", source: "t3", live: true, hasMeter: true, fetchedAt: NOW, windows: [{ id: "seven_day", role: "long", kind: "weekly", usedPct: 20, resetsAt: NOW + 3 * DAY, lengthSec: len, fetchedAt: NOW, live: true }] };
    assert.equal(C.labView(lab, NOW, {}).lp.pace, null, String(len));
    assert.equal(C.bGeometry(C.labView(lab, NOW, {}), 200, 17).needle, null, "no pace line");
  }
  const rec = (mins) => ({ schemaVersion: 1, environmentId: ENV, config: { providers: [
    { instanceId: "codex", driver: "codex", usageLimits: { checkedAt: checked, windows: [{ id: "primary", kind: "weekly", usedPercent: 20, resetsAt: iso(NOW + 3 * DAY), windowDurationMins: mins }] } },
    { instanceId: "grok", driver: "grok", usageLimits: { checkedAt: checked, windows: [{ id: "subscription", kind: "weekly", usedPercent: 20, resetsAt: iso(NOW + 3 * DAY), windowDurationMins: mins }] } },
  ] } });
  for (const mins of [-1, 0]) {
    const L = C.labsFromT3(C.projectT3Config(rec(mins), ENV), NOW);
    assert.equal(C.labView(L.codex, NOW, {}).lp.pace, null);
    assert.equal(C.labView(L.grok, NOW, {}).lp.pace, null, "Grok too: an invalid length is not missing");
  }
  const L = C.labsFromT3(C.projectT3Config(rec(undefined), ENV), NOW);
  assert.equal(C.labView(L.codex, NOW, {}).lp.pace, null);
  assert.equal(C.labView(L.grok, NOW, {}).lp.bounds.assumed, "week", "only Grok, only when it reports no length");
});

test("footer team list: four choices, start-open by default, always on <html>", () => {
  assert.deepEqual(plain(C.FOOTER_TEAM.map(([v]) => v)), ["always-show", "start-open", "start-folded", "always-hide"]);
  const d = C.readSettings(null);
  assert.equal(d.footerTeam, "start-open");
  assert.equal(C.rootAttrs(d)["data-t3x-footer-team"], "start-open", "the default is set too");
  assert.equal(C.readSettings(JSON.stringify({ footerTeam: "always-hide" })).footerTeam, "always-hide");
  assert.equal(C.readSettings(JSON.stringify({ footerTeam: "sideways" })).footerTeam, "start-open");
  assert.equal(C.rootAttrs(C.readSettings(JSON.stringify({ footerTeam: "start-folded" })))["data-t3x-footer-team"], "start-folded");
  assert.equal(C.rootAttrs({ ...d, tighter: false })["data-t3x-tight"], null);
  assert.equal(C.rootAttrs(d)["data-t3x-working"], "", "the stronger Working divider is on by default");
  assert.equal(C.rootAttrs(C.readSettings(JSON.stringify({ workingHeader: false })))["data-t3x-working"], null);
  assert.equal(C.readSettings(JSON.stringify({ workingHeader: "no" })).workingHeader, true, "a non-boolean is ignored");
  assert.equal(d.snoozedHat, true, "snoozed nightcaps are on by default");
  assert.equal(d.settledDone, true, "settled checkmarks are on by default");
  assert.equal(C.rootAttrs(d)["data-t3x-snoozed-hat"], "");
  assert.equal(C.rootAttrs(d)["data-t3x-settled-done"], "");
  const onlyHatOff = C.readSettings(JSON.stringify({ snoozedHat: false }));
  assert.equal(C.rootAttrs(onlyHatOff)["data-t3x-snoozed-hat"], null);
  assert.equal(C.rootAttrs(onlyHatOff)["data-t3x-settled-done"], "", "settledDone stays independent of snoozedHat");
  const onlySettledOff = C.readSettings(JSON.stringify({ settledDone: false }));
  assert.equal(C.rootAttrs(onlySettledOff)["data-t3x-settled-done"], null);
  assert.equal(C.rootAttrs(onlySettledOff)["data-t3x-snoozed-hat"], "", "snoozedHat stays independent of settledDone");
  assert.equal(C.readSettings(JSON.stringify({ snoozedHat: "yes", settledDone: 0 })).snoozedHat, true, "non-boolean snoozedHat is ignored");
  assert.equal(C.readSettings(JSON.stringify({ snoozedHat: "yes", settledDone: 0 })).settledDone, true, "non-boolean settledDone is ignored");
});

test("title lines: 2, 3 or no limit when one-row titles is off; 2 by default; set on <html> only then", () => {
  assert.deepEqual(plain(C.TITLE_LINES), [2, 3, "unlimited"]);
  const d = C.readSettings(null);
  assert.equal(d.titleLines, 2);
  assert.equal(C.rootAttrs(d)["data-t3x-title-lines"], null, "one-row titles is on by default, so no limit attribute");
  const off = C.readSettings(JSON.stringify({ oneRowTitles: false }));
  assert.equal(C.rootAttrs(off)["data-t3x-title-lines"], "2", "an older saved 'off' keeps its two lines");
  const three = C.readSettings(JSON.stringify({ oneRowTitles: false, titleLines: 3 }));
  assert.equal(C.rootAttrs(three)["data-t3x-title-lines"], "3");
  assert.equal(C.rootAttrs(three)["data-t3x-onerow"], null);
  assert.equal(C.rootAttrs({ ...three, oneRowTitles: true })["data-t3x-title-lines"], null, "the pick is kept but unused while one-row is on");
  const unlimited = C.readSettings(JSON.stringify({ oneRowTitles: false, titleLines: "unlimited" }));
  assert.equal(unlimited.titleLines, "unlimited");
  assert.equal(C.rootAttrs(unlimited)["data-t3x-title-lines"], "unlimited");
  assert.equal(C.rootAttrs({ ...unlimited, oneRowTitles: true })["data-t3x-title-lines"], null);
  for (const bad of [1, 4, "3", null]) assert.equal(C.readSettings(JSON.stringify({ titleLines: bad })).titleLines, 2, String(bad));
});

test("footer team list: start-folded clicks each footer list once (WeakSet), never again; always-show opens on switch", () => {
  // A fake T3 collapsible: clicking its summary flips React's open state, like Base UI.
  const details = (open) => {
    const el = { attrs: { "data-markdown-details-open": String(open) }, clicks: 0, getAttribute: (k) => el.attrs[k] };
    el.btn = { addEventListener() {}, click() { el.clicks++; el.attrs["data-markdown-details-open"] = String(el.attrs["data-markdown-details-open"] !== "true"); } };
    el.querySelector = (sel) => (sel === ":scope > [data-markdown-details-summary]" ? el.btn : null);
    return el;
  };
  const a = details(true);
  const b = details(false);
  let list = [a, b];
  const root = { querySelectorAll: (sel) => (sel === C.FOOTER_DETAILS ? list : []) };
  const seen = new WeakSet();
  assert.equal(C.footerPass(root, "start-folded", seen), 1);
  assert.equal(a.attrs["data-markdown-details-open"], "false");
  assert.equal(b.clicks, 0, "a folded one is left alone");
  a.btn.click(); // Andy opens it again
  assert.equal(C.footerPass(root, "start-folded", seen), 0, "never re-folded");
  assert.equal(a.attrs["data-markdown-details-open"], "true");
  const c = details(true);
  list = [a, b, c];
  assert.equal(C.footerPass(root, "start-folded", seen), 1, "a new footer is folded once");
  assert.equal(c.clicks, 1);
  for (const mode of ["start-open", "always-hide"]) assert.equal(C.footerPass(root, mode, new WeakSet()), 0, mode);
  assert.equal(C.footerPass(root, "always-show", seen), 2, "switching to always-show opens the folded ones");
  assert.ok([a, b, c].every((x) => x.attrs["data-markdown-details-open"] === "true"));
  const madeWrap = C.FOOTER_CARD + ' + div:has(> [data-markdown-details] > [data-markdown-details-summary] [itemprop~="made"])';
  assert.equal(C.FOOTER_MADE, madeWrap + " > [data-markdown-details]");
  assert.equal(C.FOOTER_DETAILS, ":is(" + C.FOOTER_CARD + ", " + madeWrap + ') + div:has(> [data-markdown-details]):not(:has(> [data-markdown-details] > [data-markdown-details-summary] [itemprop~="made"])) > [data-markdown-details]');
});

test("footer team list: saved always-show opens closed lists and new replies on routine passes", () => {
  const mode = C.readSettings(JSON.stringify({ footerTeam: "always-show" })).footerTeam;
  const details = (open) => {
    const el = { open, clicks: 0, getAttribute: () => String(el.open) };
    el.querySelector = () => ({ addEventListener() {}, click() { el.open = !el.open; el.clicks++; } });
    return el;
  };
  const saved = details(false);
  const alreadyOpen = details(true);
  const list = [saved, alreadyOpen];
  const root = { querySelectorAll: (sel) => sel === C.FOOTER_DETAILS ? list : [] };
  const seen = new WeakSet();
  assert.equal(C.footerPass(root, mode, seen), 1, "saved always-show opens a closed list without a settings transition");
  assert.equal(saved.open, true);
  assert.equal(C.footerPass(root, mode, seen), 0, "open lists are left alone on repeated passes");
  const reply = details(false);
  list.push(reply);
  assert.equal(C.footerPass(root, mode, seen), 1, "a newly rendered closed footer opens too");
  assert.equal(reply.open, true);
  assert.equal(alreadyOpen.clicks, 0);
  saved.open = false; // A late host state update can close it without summary activation.
  assert.equal(saved.open, false);
  assert.equal(C.footerPass(root, mode, seen), 1, "the next routine pass repairs a late closed state");
  assert.equal(saved.open, true);
  assert.equal(C.footerPass(root, mode, seen), 0, "repair does not toggle an open list again");
  saved.querySelector().click();
  assert.equal(C.footerPass(root, "start-open", seen), 0, "start-open preserves the user's closed state");
  assert.equal(saved.open, false);
});

test("footer team list: installs capture guards once, releases other modes, allows closed restoration", () => {
  const handlers = new Map();
  let registrations = 0;
  const el = { open: false, getAttribute: () => String(el.open) };
  const btn = {
    addEventListener(type, guard, capture) { assert.equal(capture, true); registrations++; handlers.set(type, guard); },
    click() { const e = event("click"); handlers.get("click")?.(e); if (!e.prevented) el.open = !el.open; },
  };
  el.querySelector = () => btn;
  const root = { querySelectorAll: () => [el] }, seen = new WeakSet();
  const event = (type, key) => ({ type, key, prevented: false, stopped: false,
    preventDefault() { this.prevented = true; }, stopImmediatePropagation() { this.stopped = true; } });
  assert.equal(C.footerPass(root, "always-show", seen), 1);
  C.footerPass(root, "always-show", seen);
  assert.equal(registrations, 3, "repeated passes do not duplicate listeners");
  for (const type of ["keydown", "keyup", "click"]) for (const key of ["Enter", " "]) {
    const e = event(type, key); handlers.get(type)(e); assert.equal(e.prevented, true); assert.equal(e.stopped, true);
  }
  const tab = event("keydown", "Tab"); handlers.get("keydown")(tab); assert.equal(tab.prevented, false);
  for (const mode of ["start-open", "start-folded", "always-hide"]) {
    C.footerPass(root, mode, seen);
    for (const type of ["click", "keydown", "keyup"]) {
      const e = event(type, "Enter"); handlers.get(type)(e); assert.equal(e.prevented, false, mode);
    }
  }
  assert.equal(registrations, 3);
  el.open = false;
  assert.equal(C.footerPass(root, "always-show", seen), 1, "closed restoration click passes its installed guard");
  btn.click(); assert.equal(el.open, true, "open summary click prevented again");
});

function madeState(over = {}) {
  return Object.assign({
    choices: new Map(), auto: new Set(), held: new Set(), settling: new Set(), settleNode: new Map(),
    pendingEl: new WeakMap(), gesture: new WeakMap(),
    threadId: "thread-a", newestId: "msg-1", laneWide: () => true,
  }, over);
}
function madeRoot(made = [], team = []) {
  return { querySelectorAll: (sel) => (sel === C.FOOTER_MADE ? made : sel === C.FOOTER_DETAILS ? team : []) };
}
function madeFold({ id = "msg-1", open = false, summary = "Made so far · 3: 1 page", sync = true } = {}) {
  const el = { nodeType: 1, clicks: 0, sync, messageId: id, attrs: { "data-markdown-details-open": open ? "true" : "false" }, listeners: { click: [] } };
  el.getAttribute = (k) => (Object.hasOwn(el.attrs, k) ? el.attrs[k] : null);
  const btn = {
    textContent: summary, listeners: {},
    addEventListener(type, fn, capture) { assert.equal(capture, true); (btn.listeners[type] ||= []).push(fn); },
    click() { el.clicks++; if (el.sync !== false) el.attrs["data-markdown-details-open"] = el.attrs["data-markdown-details-open"] === "true" ? "false" : "true"; },
    contains() { return false; },
  };
  el.btn = btn;
  el.querySelector = (sel) => { if (sel === ":scope > [data-markdown-details-summary]") return btn; throw new Error("looked past the summary: " + sel); };
  el.closest = (sel) => sel === '[data-message-role="assistant"]' ? { getAttribute: (k) => (k === "data-message-role" ? "assistant" : k === "data-message-id" ? el.messageId : null) } : null;
  el.addEventListener = (type, fn, capture) => { assert.equal(capture, true); el.listeners[type].push(fn); };
  el.contains = (node) => Boolean(node && node.inside === el);
  return el;
}
function fireSummary(btn, type, key, extra = {}) {
  const event = Object.assign({ type, key, isTrusted: true, target: null, prevented: false, stopped: false, preventDefault() { this.prevented = true; }, stopImmediatePropagation() { this.stopped = true; } }, extra);
  for (const fn of btn.listeners[type] || []) fn(event);
  return event;
}
const madeKeyOf = (thread = "thread-a", id = "msg-1") => thread + "\0" + id;

test("footer made list: four choices, open-short by default, always on <html>, mac flag is not a setting", () => {
  assert.deepEqual(plain(C.FOOTER_MADE_MODES), [["start-folded", "Start folded"], ["open-short", "Open short lists"], ["always-open", "Always open"], ["hide", "Hide"]]);
  const d = C.readSettings(null);
  assert.equal(d.footerMade, "open-short");
  assert.equal(C.rootAttrs(d)["data-t3x-footer-made"], "open-short");
  assert.equal(Object.hasOwn(C.rootAttrs(d), "data-t3x-mac-app"), false);
  assert.equal(C.readSettings(JSON.stringify({ footerMade: "hide" })).footerMade, "hide");
  assert.equal(C.readSettings(JSON.stringify({ footerMade: "always-open" })).footerMade, "always-open");
  assert.equal(C.readSettings(JSON.stringify({ footerMade: "sideways" })).footerMade, "open-short");
  assert.equal(C.rootAttrs(C.readSettings(JSON.stringify({ footerMade: "start-folded" })))["data-t3x-footer-made"], "start-folded");
  assert.equal(src.includes('text: "Footer Made so far list"'), true);
  assert.equal(src.includes('"aria-label": "Footer Made so far list"'), true);
});

test("footer made list: count parses only a finished Made so far · N:", () => {
  assert.equal(C.madeCount(madeFold({ summary: "Made so far · 5: 2 pages" })), 5);
  assert.equal(C.madeCount(madeFold({ summary: "Made so far · 0:" })), 0);
  assert.equal(C.madeCount(madeFold({ summary: "Made so far · 14: 3 pages, 3 audio, 8 visuals" })), 14);
  for (const summary of ["Made so far · 5", "Made so far ·", "Made so far", ""]) assert.equal(C.madeCount(madeFold({ summary })), null, summary);
});

test("footer made list: open-short opens five or fewer on the newest wide reply only", () => {
  const five = madeFold({ summary: "Made so far · 5: pages" });
  const st = madeState();
  assert.equal(C.madePass(madeRoot([five]), "open-short", st), 1);
  assert.equal(five.attrs["data-markdown-details-open"], "true");
  assert.ok(st.auto.has(madeKeyOf()));
  const six = madeFold({ summary: "Made so far · 6: pages" });
  assert.equal(C.madePass(madeRoot([six]), "open-short", madeState()), 0);
  assert.equal(six.clicks, 0);
  const older = madeFold({ id: "older", summary: "Made so far · 1:" });
  assert.equal(C.madePass(madeRoot([older]), "open-short", madeState({ newestId: "msg-1" })), 0);
  const narrow = madeFold({ summary: "Made so far · 1:" });
  assert.equal(C.madePass(madeRoot([narrow]), "open-short", madeState({ laneWide: () => false })), 0);
  assert.equal(C.madePass(madeRoot([madeFold()]), "open-short", madeState({ laneWide: null })), 0);
  assert.equal(C.madePass(madeRoot([madeFold()]), "open-short", madeState({ newestId: null })), 0, "no timeline opens nothing");
  const none = madeFold();
  none.closest = () => null;
  assert.equal(C.madePass(madeRoot([none]), "open-short", madeState()), 0, "no message id opens nothing");
  assert.equal(C.madePass(madeRoot([madeFold()]), "open-short", madeState({ threadId: null, threadIdOf: () => null })), 0, "not a thread opens nothing");
  const half = madeFold({ summary: "Made so far · 2", open: false });
  assert.equal(C.madePass(madeRoot([half]), "open-short", madeState()), 0);
  assert.equal(C.madePass(madeRoot([half]), "always-open", madeState()), 0, "always-open also waits for · N:");
});

test("footer made list: a stored choice stays, including across remount, and is per thread", () => {
  const el = madeFold({ open: true, summary: "Made so far · 2:" });
  const st = madeState();
  assert.equal(C.madePass(madeRoot([el]), "open-short", st), 0);
  fireSummary(el.btn, "click");
  assert.equal(st.choices.get(madeKeyOf()), "closed");
  assert.equal(C.madePass(madeRoot([el]), "open-short", st), 0, "waiting on the click");
  assert.equal(C.madePass(madeRoot([el]), "open-short", st), 0, "still waiting");
  el.attrs["data-markdown-details-open"] = "false";
  assert.equal(C.madePass(madeRoot([el]), "open-short", st), 0);
  assert.equal(el.clicks, 0);
  const again = madeFold({ open: false, id: "msg-1" });
  assert.equal(C.madePass(madeRoot([again]), "open-short", st), 0, "stored closed is not reopened");
  st.choices.set(madeKeyOf(), "open");
  const folded = madeFold({ open: false });
  assert.equal(C.madePass(madeRoot([folded]), "start-folded", st), 1, "start-folded still restores a stored open");
  assert.equal(folded.attrs["data-markdown-details-open"], "true");
  st.threadId = "thread-b";
  const other = madeFold({ open: false });
  assert.equal(C.madePass(madeRoot([other]), "start-folded", st), 0, "thread B does not inherit thread A's choice");
  st.threadId = "thread-a";
  const back = madeFold({ open: false });
  assert.equal(C.madePass(madeRoot([back]), "start-folded", st), 1, "switching back restores");
});

test("footer made list: a delayed open is restored once on a new element", () => {
  const el = madeFold({ open: false, sync: false, summary: "Made so far · 2:" });
  const st = madeState();
  assert.equal(C.madePass(madeRoot([el]), "start-folded", st), 0);
  fireSummary(el.btn, "keydown", "Enter");
  assert.equal(st.choices.get(madeKeyOf()), "open");
  fireSummary(el.btn, "click");
  assert.equal(st.choices.get(madeKeyOf()), "open", "the same gesture's click is not stored twice");
  assert.equal(C.madePass(madeRoot([el]), "open-short", st), 0);
  assert.equal(C.madePass(madeRoot([el]), "open-short", st), 0);
  assert.equal(el.clicks, 0);
  el.attrs["data-markdown-details-open"] = "true";
  assert.equal(C.madePass(madeRoot([el]), "open-short", st), 0);
  const remount = madeFold({ open: false, id: "msg-1" });
  assert.equal(C.madePass(madeRoot([remount]), "start-folded", st), 1);
  assert.equal(remount.clicks, 1);
});

test("footer made list: an add-on opening is folded back once when it stops qualifying, then can open again", () => {
  const el = madeFold({ summary: "Made so far · 2:" });
  const st = madeState();
  assert.equal(C.madePass(madeRoot([el]), "open-short", st), 1);
  st.newestId = "msg-2";
  assert.equal(C.madePass(madeRoot([el]), "open-short", st), 1, "newer reply folds it");
  assert.equal(el.attrs["data-markdown-details-open"], "false");
  assert.equal(C.madePass(madeRoot([el]), "open-short", st), 0, "folded back only once");
  st.newestId = "msg-1";
  assert.equal(C.madePass(madeRoot([el]), "open-short", st), 1, "it opens again when it is newest");
  el.btn.textContent = "Made so far · 8: pages";
  assert.equal(C.madePass(madeRoot([el]), "open-short", st), 1, "a count past five folds it");
  assert.equal(C.madePass(madeRoot([el]), "open-short", st), 0);
  el.btn.textContent = "Made so far · 4:";
  assert.equal(C.madePass(madeRoot([el]), "open-short", st), 1, "a short count opens it again");
  st.laneWide = () => false;
  assert.equal(C.madePass(madeRoot([el]), "open-short", st), 1, "a narrow lane folds it");
  assert.equal(el.attrs["data-markdown-details-open"], "false");
  const slow = madeFold({ summary: "Made so far · 1:", sync: false });
  const slowState = madeState();
  assert.equal(C.madePass(madeRoot([slow]), "open-short", slowState), 1);
  assert.equal(C.madePass(madeRoot([slow]), "open-short", slowState), 0, "the open click is not repeated");
  assert.ok(slowState.auto.has(madeKeyOf()));
  slow.attrs["data-markdown-details-open"] = "true";
  slow.sync = true;
  slowState.laneWide = () => false;
  assert.equal(C.madePass(madeRoot([slow]), "open-short", slowState), 1, "fold-back still happens after the late open");
  const streaming = madeFold({ open: true, summary: "Made so far · 2:" });
  const streamState = madeState();
  streamState.auto.add(madeKeyOf());
  streaming.btn.textContent = "Made so far ·";
  assert.equal(C.madePass(madeRoot([streaming]), "open-short", streamState), 0, "a half summary is not clicked");
  assert.equal(streaming.clicks, 0);
  assert.ok(streamState.auto.has(madeKeyOf()));
});

test("footer made list: always-open, hide, and start-folded", () => {
  const el = madeFold({ open: false, summary: "Made so far · 9:" });
  const st = madeState();
  assert.equal(C.madePass(madeRoot([el]), "always-open", st), 1);
  assert.equal(el.attrs["data-markdown-details-open"], "true");
  for (const [type, key] of [["keydown", "Enter"], ["keyup", " "], ["keydown", " "], ["keyup", "Spacebar"], ["click", undefined]]) {
    const event = fireSummary(el.btn, type, key);
    assert.equal(event.prevented, true, type + " " + key);
    assert.equal(event.stopped, true, type);
  }
  assert.equal(st.choices.size, 0, "a blocked gesture is not stored");
  el.attrs["data-markdown-details-open"] = "false";
  const restore = fireSummary(el.btn, "click");
  assert.equal(restore.prevented, false, "a closed fold can still be clicked");
  assert.equal(C.madePass(madeRoot([el]), "hide", st), 0);
  assert.equal(el.clicks, 1, "hide clicks nothing");
  const released = fireSummary(el.btn, "keydown", "Enter");
  assert.equal(released.prevented, false, "hide releases the always-open guard");
  const fresh = madeFold({ open: true, summary: "Made so far · 1:" });
  assert.equal(C.madePass(madeRoot([fresh]), "start-folded", madeState()), 0);
  assert.equal(C.madePass(madeRoot([madeFold({ open: false })]), "start-folded", madeState()), 0);
});

test("footer made list: team and Made passes never click each other's fold", () => {
  const made = madeFold({ open: false, summary: "Made so far · 1:" });
  const team = { clicks: 0, open: false, getAttribute: () => String(team.open), querySelector: () => ({ addEventListener() {}, click() { team.open = !team.open; team.clicks++; } }) };
  const both = madeRoot([made], [team]);
  assert.equal(C.footerPass(both, "always-show", new WeakSet()), 1);
  assert.equal(team.clicks, 1);
  assert.equal(made.clicks, 0);
  assert.equal(C.madePass(both, "always-open", madeState()), 1);
  assert.equal(made.clicks, 1);
  assert.equal(team.clicks, 1);
  assert.equal(C.footerPass(both, "always-hide", new WeakSet()), 0);
  assert.equal(made.clicks, 1, "always-hide leaves Made");
  const only = madeFold({ summary: "Made so far · 2:" });
  const solo = madeRoot([only]);
  assert.equal(C.footerPass(solo, "always-show", new WeakSet()), 0, "a footer with no team list");
  assert.equal(C.madePass(solo, "open-short", madeState()), 1);
  for (const open of [false, true]) {
    const panel = madeFold({ open, summary: "Made so far · 1:" });
    assert.equal(C.madePass(madeRoot([panel]), open ? "start-folded" : "open-short", madeState()), open ? 0 : 1);
    assert.equal(panel.clicks, open ? 0 : 1);
  }
});

const madeLinkClick = (el, extra = {}) => {
  const link = { inside: el, closest: (sel) => (sel === "a" ? link : null) };
  el.listeners.click[0](Object.assign({ type: "click", isTrusted: true, target: link }, extra));
};

test("footer made list: a link click in a list the add-on opened holds it open while that reply is newest", () => {
  const el = madeFold({ summary: "Made so far · 4:" });
  const st = madeState();
  assert.equal(C.madePass(madeRoot([el]), "open-short", st), 1, "the add-on opens it");
  madeLinkClick(el);
  assert.equal(st.held.has(madeKeyOf()), true);
  assert.equal(st.choices.size, 0, "a hold is not his choice");
  st.laneWide = () => false;
  assert.equal(C.madePass(madeRoot([el]), "open-short", st), 0, "a narrower pane does not fold it");
  assert.equal(el.attrs["data-markdown-details-open"], "true");
  const redrawn = madeFold({ summary: "Made so far · 4:" });
  assert.equal(C.madePass(madeRoot([redrawn]), "open-short", st), 1, "a redraw in the narrow pane opens it again");
  assert.equal(redrawn.attrs["data-markdown-details-open"], "true");
  redrawn.btn.textContent = "Made so far · 8: pages";
  assert.equal(C.madePass(madeRoot([redrawn]), "open-short", st), 1, "the hold waives only the width test: a count past five still folds");
  redrawn.btn.textContent = "Made so far · 4:";
  assert.equal(C.madePass(madeRoot([redrawn]), "open-short", st), 1);
  st.newestId = "msg-2";
  assert.equal(C.madePass(madeRoot([redrawn]), "open-short", st), 1, "a newer reply folds it like any older reply");
  assert.equal(redrawn.attrs["data-markdown-details-open"], "false");
  assert.equal(C.madePass(madeRoot([redrawn]), "open-short", st), 0, "folded once");
  assert.equal(st.held.has(madeKeyOf()), true, "the hold is kept per message for the session");
  assert.equal(st.choices.size, 0);
});

test("footer made list: a held list redrawn closed on the same node, before any pass saw it open, opens again", () => {
  const el = madeFold({ summary: "Made so far · 3:" });
  const st = madeState();
  assert.equal(C.madePass(madeRoot([el]), "open-short", st), 1, "the add-on opens it");
  madeLinkClick(el);
  el.attrs["data-markdown-details-open"] = "false";
  assert.equal(C.madePass(madeRoot([el]), "open-short", st), 1, "the redraw is undone in the next pass");
  assert.equal(el.attrs["data-markdown-details-open"], "true");
  assert.equal(C.madePass(madeRoot([el]), "open-short", st), 0);
  assert.equal(st.choices.size, 0);
});

test("footer made list: a link click while a fold-back is still landing does not queue a second toggle", () => {
  const el = madeFold({ summary: "Made so far · 3:" });
  const st = madeState();
  assert.equal(C.madePass(madeRoot([el]), "open-short", st), 1, "the add-on opens it");
  assert.equal(C.madePass(madeRoot([el]), "open-short", st), 0);
  el.sync = false;
  st.newestId = "msg-2";
  assert.equal(C.madePass(madeRoot([el]), "open-short", st), 1, "a newer reply: one fold-back click, not landed yet");
  madeLinkClick(el);
  assert.equal(C.madePass(madeRoot([el]), "open-short", st), 0, "no second toggle while the first is in flight");
  assert.equal(el.clicks, 2, "one open and one fold-back in all");
  el.attrs["data-markdown-details-open"] = "false";
  assert.equal(C.madePass(madeRoot([el]), "open-short", st), 0, "once it lands the older reply's list stays folded");
  assert.equal(el.attrs["data-markdown-details-open"], "false");
});

test("footer made list: a fold-back still landing is never forgotten, so a newer reply cannot queue a second toggle", () => {
  for (const withLink of [false, true]) {
    const el = madeFold({ summary: "Made so far · 3:" });
    const st = madeState();
    assert.equal(C.madePass(madeRoot([el]), "open-short", st), 1, "the add-on opens it");
    assert.equal(C.madePass(madeRoot([el]), "open-short", st), 0);
    el.sync = false;
    st.laneWide = () => false;
    assert.equal(C.madePass(madeRoot([el]), "open-short", st), 1, "the pane narrows: one fold-back click, not landed yet");
    if (withLink) madeLinkClick(el); else st.laneWide = () => true;
    assert.equal(C.madePass(madeRoot([el]), "open-short", st), 0, "it qualifies again; the fold-back is still in flight");
    st.newestId = "msg-2";
    assert.equal(C.madePass(madeRoot([el]), "open-short", st), 0, "a newer reply queues no second toggle");
    assert.equal(el.clicks, 2, "one open and one fold-back in all");
    el.attrs["data-markdown-details-open"] = "false";
    assert.equal(C.madePass(madeRoot([el]), "open-short", st), 0, "the fold-back lands and the older reply's list stays folded");
    assert.equal(el.attrs["data-markdown-details-open"], "false");
  }
});

test("footer made list: a fold-back that lands on a list that qualifies again is undone in the next pass", () => {
  const el = madeFold({ summary: "Made so far · 3:" });
  const st = madeState();
  assert.equal(C.madePass(madeRoot([el]), "open-short", st), 1);
  assert.equal(C.madePass(madeRoot([el]), "open-short", st), 0);
  el.sync = false;
  st.laneWide = () => false;
  assert.equal(C.madePass(madeRoot([el]), "open-short", st), 1, "fold-back queued");
  madeLinkClick(el);
  assert.equal(C.madePass(madeRoot([el]), "open-short", st), 0);
  el.attrs["data-markdown-details-open"] = "false";
  el.sync = true;
  assert.equal(C.madePass(madeRoot([el]), "open-short", st), 1, "held and still newest: it opens again");
  assert.equal(el.attrs["data-markdown-details-open"], "true");
  assert.equal(C.madePass(madeRoot([el]), "open-short", st), 0);
});

test("footer made list: a link click changes nothing in a list he opened or closed himself, and his toggle ends a hold", () => {
  const mine = madeFold({ open: false, summary: "Made so far · 4:" });
  const st = madeState();
  assert.equal(C.madePass(madeRoot([mine]), "start-folded", st), 0);
  madeLinkClick(mine);
  assert.equal(st.choices.size, 0, "no choice is invented for a list the add-on did not open");
  assert.equal(st.held.size, 0);
  assert.equal(C.madePass(madeRoot([mine]), "start-folded", st), 0);
  fireSummary(mine.btn, "click");
  mine.btn.click();
  assert.equal(st.choices.get(madeKeyOf()), "open");
  madeLinkClick(mine);
  assert.equal(st.choices.get(madeKeyOf()), "open", "his own open stays his");
  assert.equal(st.held.size, 0);

  const auto = madeFold({ summary: "Made so far · 2:" });
  const st2 = madeState();
  assert.equal(C.madePass(madeRoot([auto]), "open-short", st2), 1);
  madeLinkClick(auto, { isTrusted: false });
  assert.equal(st2.held.size, 0, "an untrusted click holds nothing");
  madeLinkClick(auto);
  assert.equal(st2.held.has(madeKeyOf()), true);
  fireSummary(auto.btn, "click");
  auto.btn.click();
  assert.equal(st2.choices.get(madeKeyOf()), "closed", "closing it himself is his choice");
  assert.equal(st2.held.has(madeKeyOf()), false, "and ends the hold");
  st2.laneWide = () => true;
  assert.equal(C.madePass(madeRoot([auto]), "open-short", st2), 0, "it stays closed");
  assert.equal(auto.attrs["data-markdown-details-open"], "false");
});

test("footer made list: a link in the summary is the toggle; the add-on's own click is not his", () => {
  const summaryLink = madeFold({ open: true });
  const quiet = madeState();
  C.madePass(madeRoot([summaryLink]), "open-short", quiet);
  summaryLink.btn.contains = () => true;
  const inside = { inside: summaryLink, closest: (sel) => (sel === "a" ? inside : null) };
  summaryLink.listeners.click[0]({ type: "click", isTrusted: true, target: inside });
  assert.equal(quiet.choices.size, 0, "a link in the summary is the toggle, not a use of the list");
  summaryLink.btn.listeners.click[0]({ type: "click", isTrusted: false, preventDefault() {}, stopImmediatePropagation() {} });
  assert.equal(quiet.choices.size, 0, "an untrusted click is the add-on's");
});

test("footer made list: newest reply is the last assistant in the timeline, not DOM order or id order", () => {
  const data = [
    { id: "z", kind: "message", message: { id: "z-user", role: "user" } },
    { id: "m", kind: "message", message: { id: "early", role: "assistant" } },
    { id: "w", kind: "work" },
    { id: "a", kind: "message", message: { id: "late", role: "assistant" } },
  ];
  assert.equal(C.newestAssistantId(data), "late");
  assert.equal(C.newestAssistantId([]), null);
  assert.equal(C.newestAssistantId(null), null);
  assert.equal(C.newestAssistantId([{ id: "w", kind: "work" }]), null);
  const list = { memoizedProps: { data, keyExtractor: (row) => row.id }, return: null };
  const row = { memoizedProps: {}, return: list };
  assert.equal(C.timelineFromFiber(row, "early"), data);
  assert.equal(C.timelineFromFiber(row, "missing"), null);
  const bad = { memoizedProps: { data, keyExtractor: () => "nope" }, return: null };
  assert.equal(C.timelineFromFiber({ memoizedProps: {}, return: bad }, "late"), null);
  const host = { __reactFiber$abc: row, closest() { return host; }, getAttribute() { return "late"; } };
  assert.equal(C.hostNewestId({ querySelector: () => host }), "late");
  assert.equal(C.readHostTimeline({ querySelector: () => null }), null);
  assert.equal(C.hostNewestId({ querySelector: () => ({ closest() { return null; } }) }), null);
});

test("footer made list: lane width is the t3x-lane content box, and the Mac app is only darwin from the bridge", async () => {
  const up = (styles) => {
    const nodes = styles.map((style) => ({ nodeType: 1, style }));
    nodes.forEach((node, i) => { node.parentElement = nodes[i + 1] || null; });
    return nodes[0];
  };
  const read = (node) => node.style;
  assert.equal(C.laneIsWide(up([{ containerName: "" }, { containerName: "t3x-lane extra", contentWidth: 480, rem: 16 }]), read), true);
  assert.equal(C.laneIsWide(up([{ containerName: "t3x-lane", contentWidth: 479, rem: 16 }]), read), false);
  assert.equal(C.laneIsWide(up([{ containerName: "chat", contentWidth: 800, rem: 16 }]), read), null);
  assert.equal(C.laneIsWide(up([{ containerName: "t3x-lane", contentWidth: 480, rem: 16 }]), null), null);
  assert.equal(C.laneIsWide(up([{ containerName: "t3x-lane", contentWidth: 480, rem: 16 }]), () => { throw new Error("no style"); }), null);
  assert.equal(C.macAppOn("darwin"), true);
  assert.equal(C.macAppOn("Darwin"), false);
  assert.equal(C.macAppOn("MacIntel"), false);
  assert.equal(await C.readMacPlatform({ getClientPlatform() { return "darwin"; } }), "darwin");
  assert.equal(await C.readMacPlatform({ getClientPlatform() { return Promise.resolve("win32"); } }), "win32");
  assert.equal(await C.readMacPlatform({ getClientPlatform() { throw new Error("missing"); } }), null);
  assert.equal(await C.readMacPlatform({ getClientPlatform() { return Promise.reject(new Error("missing")); } }), null);
  assert.equal(await C.readMacPlatform(undefined), null);
  assert.equal(await C.readMacPlatform({}), null);
});

test("forecast boundary states: no usage, zero elapsed, limit reached, stale, expired, future start", () => {
  const base = view("claude");
  const with_ = (o, vo = {}) => C.forecast({ ...base, ...vo, long: { ...base.long, projection: null, ...o } }, NOW);
  assert.equal(with_({ usedPct: 0 }).text, "No usage measured yet");
  assert.equal(with_({ usedPct: 0 }).crossing, undefined);
  const limit = with_({ usedPct: 104 });
  assert.equal(limit.state, "limit");
  assert.equal(limit.text, "Limit reached (104% used)");
  const stale = C.forecast({ ...base, stale: true, age: 40 * MIN }, NOW);
  assert.equal(stale.state, "stale");
  assert.doesNotMatch(stale.text, /last/i, "stale never says it lasts");
  assert.equal(C.forecast({ ...base, lp: { ...base.lp, bounds: { start: NOW - DAY, end: NOW - 1 } } }, NOW).text, "Estimate unavailable");
  assert.equal(C.forecast({ ...base, lp: { ...base.lp, bounds: { start: NOW + 1, end: NOW + DAY } } }, NOW).state, "unavailable");
  // Zero elapsed: the reading was taken at the window start.
  assert.equal(with_({ fetchedAt: base.epochStart }).state, "unavailable");
  // Without a projection: the average since the window start.
  const avg = with_({});
  assert.equal(avg.source, "average");
  assert.ok(Math.abs(avg.rate - 37 / (NOW - 2 * MIN - base.epochStart)) < 1e-15);
  // Codex without lab-usage: its epoch can move (manual resets), so no estimate.
  const codexOnlyT3 = C.labView(C.mergeLabs(t3labs(), []).find((l) => l.id === "codex"), NOW, {});
  assert.equal(C.forecast(codexOnlyT3, NOW).state, "unavailable");
  // Lasting: the words never promise a crossing.
  const lasts = with_({ usedPct: 5 });
  assert.equal(lasts.state, "lasts");
  assert.equal(lasts.text, "Estimated to last until reset at this pace.");
  assert.match(C.forecast(view("grok"), NOW).text, /pace assumed: Grok doesn't report its window length/);
});

test("history runs break at gaps, at usage drops (resets) and never mix reset epochs", () => {
  const b = { start: NOW - 3 * DAY, end: NOW + 4 * DAY };
  const sm = (dtMin, used, resetsAt = b.end) => ({ ts: NOW - dtMin * MIN, used, resetsAt });
  const samples = [sm(200, 10), sm(190, 11), sm(180, 12), /* 60-min gap */ sm(120, 14), sm(110, 15), /* drop */ sm(100, 2), sm(90, 3), sm(80, 50, b.end - 7 * DAY) /* old epoch */];
  const segs = C.seriesSegments(samples, b, { t: NOW - 70 * MIN, u: 4 });
  assert.deepEqual(plain(segs).map((s) => s.map((p) => p.u)), [[10, 11, 12], [14, 15], [2, 3], [50], [4]], "the other epoch's sample stands alone");
  assert.equal(C.seriesSegments([sm(20, 1), { ts: NOW - 10 * MIN, used: 2 }], b, null).length, 1, "a sample with no reset time is left out");
});

test("history runs (Sol's cases): every drop breaks, even 0.4 → 0; reset epochs must match to the minute", () => {
  const b = { start: NOW - DAY, end: NOW + 6 * DAY };
  assert.equal(C.seriesSegments([{ ts: NOW - 20 * MIN, used: 0.4, resetsAt: b.end }, { ts: NOW - 10 * MIN, used: 0, resetsAt: b.end }], b, null).length, 2);
  assert.equal(C.seriesSegments([{ ts: NOW - 20 * MIN, used: 10, resetsAt: b.end - 5 * MIN }, { ts: NOW - 10 * MIN, used: 11, resetsAt: b.end }], b, null).length, 2);
  // The same reset reported as …59.882 and …00.337 (T3 and lab-usage) is one epoch.
  const end = Date.parse("2026-10-25T21:00:00.337Z");
  const b2 = { start: end - 7 * DAY, end };
  assert.equal(C.seriesSegments([{ ts: NOW - 20 * MIN, used: 10, resetsAt: Date.parse("2026-10-25T20:59:59.882Z") }, { ts: NOW - 10 * MIN, used: 11, resetsAt: end }], b2, null).length, 1);
});

test("D: the estimate before logging is marked and only drawn when its start is known and recent", () => {
  const v = view("claude");
  const none = C.dGeometry(v, [], NOW, 300, 64);
  assert.ok(none.estimate, "no history yet: a straight, marked guess from the window start");
  assert.equal(none.segs.length, 1, "just the current reading");
  const logged = C.dGeometry(v, [{ ts: v.epochStart + 5 * MIN, used: 0.5, resetsAt: v.long.resetsAt }, { ts: v.epochStart + 15 * MIN, used: 1, resetsAt: v.long.resetsAt }], NOW, 300, 64);
  assert.equal(logged.estimate, null, "logged from the start: nothing to estimate");
  // Monthly: the start is older than 15 days of history, so the past is left blank.
  const monthly = { ...v, epochStart: NOW - 20 * DAY, lp: { ...v.lp, bounds: { start: NOW - 20 * DAY, end: NOW + 10 * DAY } } };
  assert.equal(C.dGeometry(monthly, [], NOW, 300, 64).estimate, null);
  // Codex without lab-usage: unknown epoch, no estimate line.
  assert.equal(C.dGeometry(C.labView(C.mergeLabs(t3labs(), [])[1], NOW, {}), [], NOW, 300, 64).estimate, null);
});

test("D: the 5-hour lane sits at its true time; only the hit target is widened", () => {
  const v = view("claude");
  const g = C.dGeometry(v, [], NOW, 300, 64);
  const b = v.lp.bounds;
  const sb = C.windowBounds(v.short);
  assert.ok(Math.abs(g.lane.x - 300 * (sb.start - b.start) / (b.end - b.start)) < 1e-9);
  assert.ok(Math.abs(g.lane.w - 300 * (5 * H) / (7 * DAY)) < 1e-9, "5 hours of a week = 2.98% of the width");
  assert.ok(g.lane.hitW >= 8 && g.lane.w < 9);
  assert.ok(Math.abs(g.lane.fill - 0.32) < 1e-9, "filled to its own % used");
  assert.equal(C.dGeometry(view("codex"), [], NOW, 300, 64).lane, null);
  // Drawing clamps past 100%.
  const over = { ...v, long: { ...v.long, usedPct: 130 } };
  assert.equal(C.dGeometry(over, [], NOW, 300, 64).cur[1], 0);
});

test("one series per lab: T3 samples first, the service's only where T3 has none within 10 min", () => {
  const t3s = [{ ts: NOW - 60 * MIN, used: 10 }, { ts: NOW - 50 * MIN, used: 11 }];
  const srv = [{ ts: NOW - 58 * MIN, used: 9 }, { ts: NOW - 30 * MIN, used: 12 }, { ts: NOW - 20 * MIN, used: 13 }];
  assert.deepEqual(plain(C.mergeSeries(t3s, srv)).map((x) => x.used), [10, 11, 12, 13]);
  assert.equal(C.mergeSeries(Array.from({ length: 3000 }, (_, i) => ({ ts: i, used: 1 })), []).length, C.HIST.maxPerSeries);
});

// ---------------------------------------------------------------- unchanged from round 1

test("the three gate verdicts each read differently", () => {
  assert.equal(C.gateLabel("GO"), "GO");
  assert.equal(C.gateLabel("REDEEM"), "Reset needed");
  assert.equal(C.gateLabel("CLAUDE"), "Use Claude");
  assert.equal(C.gateLabel(undefined), "—");
});

test("lab-usage counts as failed after a failed refresh or an unreachable service", () => {
  assert.equal(C.labUsageFailedSince({ fetchedAt: NOW - MIN, failedAt: NOW - 1000 }, null), NOW - 1000);
  assert.equal(C.labUsageFailedSince({ fetchedAt: NOW, failedAt: NOW - 1000 }, null), null, "an older failure was healed");
  assert.equal(C.labUsageFailedSince({ fetchedAt: NOW }, NOW - 5), NOW - 5);
  const failed = C.labView(C.mergeLabs(null, serverLabs)[0], NOW, { labUsage: NOW - 1000 });
  assert.equal(failed.stale, true);
  assert.equal(C.forecast(failed, NOW).state, "stale");
});

test("times and ages read plainly", () => {
  assert.equal(C.fmtAge(30e3), "just now");
  assert.equal(C.fmtAge(14 * 60e3), "14 min ago");
  assert.equal(C.fmtAge(undefined), "age unknown");
  assert.match(C.fmtReset(NOW + 41 * 60e3, NOW), /^refills in 41 min \(\d{1,2}:\d{2}\s?[AP]M\)$/);
  assert.match(C.fmtReset(NOW + (2 * 60 + 5) * 60e3, NOW), /^refills in 2 h 5 min \(\d{1,2}:\d{2}\s?[AP]M\)$/);
  assert.equal(C.fmtReset(null, NOW), "refill time unknown");
  assert.equal(C.fmtPct(null), "—");
  assert.equal(C.fmtPct(0), "0%");
});

test("handover request is provider-neutral and never asks to send by itself", () => {
  assert.doesNotMatch(C.HANDOVER_REQUEST, /claude|codex|gemini|CLAUDE\.md/i);
  assert.match(C.HANDOVER_REQUEST, /handover finalize/);
  assert.equal(C.chainLabel({ position: 2 }), "Handover 2");
  assert.equal(C.chainLabel(null), null);
});

test("contrast picks readable marker colours", () => {
  assert.ok(C.contrast([0, 0, 0], [255, 255, 255]) > 20);
  assert.ok(C.contrast([250, 240, 250], [255, 255, 255]) < 1.2);
});

// ---------------------------------------------------------------- refill times (Andy, 20 Oct)

const withWin = (id, role, o) => C.mergeLabs(t3labs(), serverLabs).map((l) => (l.id === id ? { ...l, windows: l.windows.map((w) => (w.role === role ? { ...w, ...o } : w)) } : l)).find((l) => l.id === id);

test("refills: clock time beside the countdown; over a day, the weekday and time", () => {
  const at = NOW + (60 + 12) * 60e3;
  const clock = new Date(at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  assert.equal(C.fmtReset(at, NOW), `refills in 1 h 12 min (${clock})`);
  assert.match(C.fmtReset(NOW + 3 * DAY, NOW), /^refills \S+ \d{1,2}:\d{2}\s?[AP]M$/);
  assert.equal(C.fmtClock(at, NOW), clock);
  assert.match(C.fmtClock(NOW + 3 * DAY, NOW), /^\S+ \d{1,2}:\d{2}\s?[AP]M$/);
});

test("refills in the sidebar label: only when running low; one line; narrow drops the word 'refills'", () => {
  // U3: this Claude fixture already has a healthy Fable reading, so it joins the fullest line.
  assert.equal(C.compactLabel(C.labView(withWin("claude", "short", { usedPct: 20 }), NOW, {}), NOW), "63% left · Fable 85% · 5h 80%", "on pace, 80% left: not low");
  const low = C.labView(withWin("claude", "short", { usedPct: 88 }), NOW, {});
  const clock = C.fmtClock(low.short.resetsAt, NOW);
  assert.equal(C.compactLabel(low, NOW), `63% left · Fable 85% · 5h 12% · refills ${clock}`);
  // A boolean no longer fits a per-model row; the fullest line stays. Today's narrow line is the last candidate.
  assert.equal(C.compactLabel(low, NOW, true), `63% left · Fable 85% · 5h 12% · refills ${clock}`);
  assert.equal(C.sidebarCands(low, NOW).at(-1).map((p) => p.t).join(""), `63% left · 5h 12% · ${clock}`);
  assert.ok(!C.compactLabel(low, NOW).includes("\n"));
  // Ahead of its clock (amber) counts too, even with more than 25% left.
  const ahead = C.labView(withWin("claude", "short", { usedPct: 30 }), NOW, {}); // 20% of its 5 h gone, 30% used, 70% left
  assert.equal(ahead.sp.pace, "ahead");
  assert.match(C.compactLabel(ahead, NOW), / · refills /);
  // Blocked: it refills when the week does.
  const blocked = C.labView(withWin("claude", "long", { usedPct: 100 }), NOW, {});
  assert.equal(C.compactLabel(blocked, NOW), `0% left · Fable 85% · 5h blocked · week refills ${C.fmtClock(blocked.long.resetsAt, NOW)}`);
  assert.match(C.bTooltip(blocked, NOW), /^Week: 0% left \(5-hour blocked too\), refills /);
  // The long window at 15% or less: "week refills Sat 8:07 PM".
  const week = C.labView(withWin("codex", "long", { usedPct: 86 }), NOW, {});
  assert.match(C.compactLabel(week, NOW), /^14% left · week refills \S+ \d{1,2}:\d{2}\s?[AP]M$/);
  assert.equal(C.compactLabel(C.labView(withWin("codex", "long", { usedPct: 84 }), NOW, {}), NOW), "16% left");
});

test("refills in the header tooltip (it leads) and the composer chip", () => {
  const low = C.labView(withWin("claude", "short", { usedPct: 88 }), NOW, {});
  const clock = C.fmtClock(low.short.resetsAt, NOW);
  assert.ok(C.bTooltip(low, NOW).startsWith(`5-hour: 12% left, refills ${clock}. Claude · This Mac.`));
  assert.ok(C.bTooltip(C.labView(withWin("claude", "short", { usedPct: 20 }), NOW, {}), NOW).startsWith("Claude · This Mac."), "not low: as before");
  const c = C.composerLabel(low, NOW);
  assert.equal(c.main, "Claude 5h 12%");
  const sameDay = new Date(low.short.resetsAt).toDateString() === new Date(NOW).toDateString();
  assert.match(c.refill, sameDay ? /^\d{1,2}:\d{2}\s?[AP]M$/ : /^\S+ \d{1,2}:\d{2}\s?[AP]M$/, "AM/PM kept; another day keeps its day (Sol S3)");
  const multi = C.labView({ id: "codex", name: "Codex", hasMeter: true, fetchedAt: NOW, live: true, windows: [{ role: "long", kind: "weekly", usedPct: 90, lengthSec: 604800, resetsAt: NOW + 3 * DAY }] }, NOW, {});
  assert.equal(C.composerLabel(multi, NOW).refill, C.fmtClock(NOW + 3 * DAY, NOW));
  assert.match(C.fmtReset(NOW + 29_000, NOW), /^refills in under 1 min \(/, "never 'in 0 min' (Sol S2)");
  assert.equal(C.composerLabel(C.labView(withWin("claude", "short", { usedPct: 20 }), NOW, {}), NOW).refill, null);
  const week = C.labView(withWin("codex", "long", { usedPct: 90 }), NOW, {});
  assert.equal(C.composerLabel(week, NOW).main, "Codex 10%");
  assert.ok(C.composerLabel(week, NOW).refill);
});


// ---------------------------------------------------------------- burn tells: rows and words

/** A fixture row in T3's real shape (bundle main-*.js): <li data-thread-item="ENV:THREAD"> around
 *  a sidebar-row-card / -slim button; compact rows: <li data-thread-item="true"> + thread-row-ID. */
function row(item, testid) {
  return {
    getAttribute: (k) => (k === "data-thread-item" ? item : null),
    querySelector: (sel) => {
      if (sel === '[data-testid="sidebar-row-slim"]') return testid === "sidebar-row-slim" ? {} : null;
      if (sel === '[data-testid^="thread-row-"]') return testid?.startsWith("thread-row-") ? { getAttribute: () => testid } : null;
      return null;
    },
  };
}
const LOCAL = "0f0e0d0c-0b0a-4908-8706-050403020100";
test("burn rows: this Mac's card/slim rows by exact thread id; compact rows only with proof they're local", () => {
  const threads = { "c0ffee00-0000-4000-8000-000000000001": { tier: "warm" }, "thread:delegate-1:%2Fx.y": { tier: "burst" }, "mcp:deadbeef-0000": { tier: "hot" }, "remote-thread-1": { tier: "warm" }, "compact-only-1": { tier: "warm" } };
  const lis = [
    row(`${LOCAL}:c0ffee00-0000-4000-8000-000000000001`, "sidebar-row-card"),
    row(`${LOCAL}:thread:delegate-1:%2Fx.y`, "sidebar-row-slim"), // colons and % in the id: split at the first colon only
    row(`${LOCAL}:mcp:deadbeef-0000`, "sidebar-row-card"),
    row("99999999-0000-4000-8000-000000000000:remote-thread-1", "sidebar-row-card"), // another environment
    row(`${LOCAL}:not-hot-0001`, "sidebar-row-card"),
    row("true", "thread-row-c0ffee00-0000-4000-8000-000000000001"), // compact, proven by the card row above
    row("true", "thread-row-compact-only-1"), // compact, no proof
  ];
  const got = C.burnTargets(lis, threads, LOCAL, { kind: "home" }).map((t) => [t.threadId, t.kind]);
  assert.deepEqual(plain(got), [
    ["c0ffee00-0000-4000-8000-000000000001", "card"],
    ["thread:delegate-1:%2Fx.y", "slim"],
    ["mcp:deadbeef-0000", "card"],
    ["c0ffee00-0000-4000-8000-000000000001", "compact"],
  ]);
  // The open local thread's route is proof too.
  const open = C.burnTargets(lis, threads, LOCAL, { kind: "thread", environmentId: LOCAL, threadId: "compact-only-1" });
  assert.ok(open.some((t) => t.threadId === "compact-only-1"));
  assert.deepEqual(plain(C.burnTargets(lis, threads, null, null)), [], "no local environment known: nothing");
  assert.deepEqual(plain(C.parseThreadItem("env:a:b")), { env: "env", threadId: "a:b" });
  assert.equal(C.parseThreadItem("true"), null);
  assert.equal(C.parseThreadItem(":x"), null);
});

test("burn words: ember for bursts ('recorded' for Grok, 'Recent' once faded), building = ember + thin strip, chips for heat", () => {
  const b = C.burnView({ tier: "burst", burstUsd: 1.6, provider: "claude" });
  assert.deepEqual([b.ember, b.strip, b.chip], [true, null, null]);
  assert.equal(b.tooltip, "Short burst: about $1.60 in the last 2 minutes. Estimated API cost equivalent; not your subscription charge.");
  assert.match(C.burnView({ tier: "burst", burstUsd: 2, provider: "grok" }).tooltip, /^Short burst: about \$2\.00 recorded in the last 2 minutes\./);
  assert.match(C.burnView({ tier: "burst", recent: true, burstUsd: 2 }).tooltip, /^Recent burst:/);
  const bl = C.burnView({ tier: "building", rateUsdPerHour: 48.2, hotForMin: 9 });
  assert.deepEqual([bl.ember, bl.strip, bl.chip], [true, "thin", null]);
  assert.match(bl.tooltip, /^Running hot \(building\): about \$48 per hour for 9 minutes\./);
  const w = C.burnView({ tier: "warm", rateUsdPerHour: 31.4, hotForMin: 42, usualUsdPerHour: 5.16 });
  assert.equal(w.chip, "🔥 $31/h · 42 min");
  assert.equal(w.chipShort, "$31/h", "narrow sidebar: rate only; minutes in the tooltip");
  assert.equal(w.tooltip, "Burning about $31 per hour for 42 minutes. Estimated API cost equivalent; not your subscription charge. Your usual is about $5.16/h (your last 7 days, same model).");
  assert.match(C.burnView({ tier: "blazing", rateUsdPerHour: 90, hotForMin: 20 }).tooltip, /^Blazing: burning about \$90 per hour/);
  assert.equal(C.burnView({ tier: "nonsense" }), null);
  assert.equal(C.burnView(null), null);
  assert.equal(C.readSettings(null).burnTells, true, "on by default");
});

test("Gemini falls back to Google's per-model quota (T3's fallback) when there is no Gemini weekly row", () => {
  const rec = JSON.parse(t3Record());
  rec.config.providers.find((p) => p.driver === "antigravity").usageLimits.windows = [
    { id: "3p-weekly", kind: "weekly", label: "Claude & GPT (shared) · Weekly", usedPercent: 0, resetsAt: iso(NOW + 7 * DAY), windowDurationMins: 10080 },
    { id: "3p-5h", kind: "session", label: "Claude & GPT (shared) · 5-hour", usedPercent: 0, resetsAt: iso(NOW + 5 * H), windowDurationMins: 300 },
    { id: "gemini-quota", kind: "other", label: "Gemini · Reported quota", usedPercent: 5.911773, resetsAt: iso(NOW + 4 * H) },
  ];
  const L = C.labsFromT3(C.projectT3Config(rec, ENV), NOW);
  assert.deepEqual(plain(L.gemini.windows.map((w) => [w.id, w.role, w.label])), [["gemini-quota", "long", "Quota"]]);
  assert.deepEqual(plain(L.agclaude.windows.map((w) => [w.id, w.role])), [["3p-weekly", "long"], ["3p-5h", "short"]]);
  assert.equal(L.gemini.hasMeter, true);
  const v = C.labView(C.mergeLabs(L, []).find((l) => l.id === "gemini"), NOW);
  assert.equal(v.hasData, true);
  assert.equal(Math.round(v.lp.left), 94);
  assert.equal(v.lp.pace ?? null, null, "no window length, so no made-up pace");
});

// Claude AG: Antigravity's shared "Claude & GPT" windows (3p-*), its own item, apart from Gemini and the Claude plan.
function agReading(windows, { enabled = true, unavailable = null } = {}) {
  const rec = JSON.parse(t3Record());
  const p = rec.config.providers.find((x) => x.driver === "antigravity");
  p.enabled = enabled;
  p.usageLimits = { checkedAt: checked, windows, ...(unavailable ? { unavailable } : {}) };
  return C.views(C.mergeLabs(C.labsFromT3(C.projectT3Config(rec, ENV), NOW), serverLabs), NOW, {});
}
const AG5 = (o = {}) => ({ id: "3p-5h", kind: "session", label: "Claude & GPT (shared) · 5-hour", usedPercent: 0, windowDurationMins: 300, ...o });
const AGW = (o = {}) => ({ id: "3p-weekly", kind: "weekly", label: "Claude & GPT (shared) · Weekly", usedPercent: 56.978023, resetsAt: iso(NOW + 6.75 * DAY), windowDurationMins: 10080, ...o });
const GEMW = { id: "gemini-weekly", kind: "weekly", label: "Gemini · Weekly", usedPercent: 3.05459, resetsAt: iso(NOW + 6.5 * DAY), windowDurationMins: 10080 };

test("Claude AG: its week is the bar, its 5-hour window the tank; the tooltip says whose limits they are", () => {
  // Today's real shape: the 5-hour window unused, with no reset time yet.
  const vs = agReading([AG5(), GEMW, AGW()]);
  const ag = vs.find((v) => v.id === "agclaude");
  assert.equal(ag.hasData, true);
  assert.equal(ag.lp.left, 43);
  assert.equal(ag.sp.left, 100);
  assert.equal(ag.sp.pace, null, "no reset time, so no pace for the 5-hour window");
  assert.equal(ag.lp.pace, "ahead", "57% used a quarter into the week");
  assert.equal(C.compactLabel(ag, NOW), "43% left · 5h 100%");
  const tip = C.bTooltip(ag, NOW);
  assert.match(tip, /^Claude AG · This Mac\. Claude and GPT models in Antigravity \(Google AI Ultra\) share these limits; not your Claude plan\./);
  assert.match(tip, /Week: 43% left/);
  const gem = vs.find((v) => v.id === "gemini");
  assert.equal(Math.round(gem.lp.leftExact), 97, "Gemini's own week, untouched by the shared windows");
  assert.ok(!gem.windows.some((w) => w.id.startsWith("3p-")));
  assert.equal(C.forecast(ag, NOW).source, "average", "no lab-usage projection: the average since the week started");
});

test("Claude AG: the tightest limit takes the composer like any lab", () => {
  const vs = agReading([AG5({ usedPercent: 40, resetsAt: iso(NOW + 2 * H) }), GEMW, AGW({ usedPercent: 92 })]);
  assert.equal(C.mostConstrained(vs).id, "agclaude");
  assert.match(C.composerSummary(vs, NOW).main, /^Claude AG 8%/);
});

test("Claude AG: listed with no percentage shows a dash; not listed at all adds no item; off in T3 hides it", () => {
  const unknown = agReading([AG5({ usedPercent: undefined }), GEMW, AGW({ usedPercent: undefined })]);
  const ag = unknown.find((v) => v.id === "agclaude");
  assert.equal(ag.hasData, false);
  assert.equal(ag.showUnknown, true);
  assert.equal(C.compactLabel(ag, NOW), "— · unavailable");
  assert.match(C.bTooltip(ag, NOW), /Claude AG did not report a usage percentage/);
  assert.notEqual(C.mostConstrained(unknown).id, "agclaude", "missing usage never looks like a tightest limit");
  assert.match(C.composerSummary(unknown, NOW).main, / · Claude AG —/);
  assert.equal(unknown.find((v) => v.id === "gemini").hasData, true);
  // An account whose reading has Gemini windows but no shared ones: nothing to show, nothing invented.
  const none = agReading([GEMW]);
  assert.ok(!C.visibleLabs(none).some((v) => v.id === "agclaude"));
  assert.equal(none.find((v) => v.id === "gemini").hasData, true);
  // T3 couldn't read Antigravity at all: both are unknown, neither is zero.
  const failed = agReading([], { unavailable: { reason: "probeFailed" } });
  for (const id of ["gemini", "agclaude"]) {
    const v = failed.find((x) => x.id === id);
    assert.equal(v.hasData, false, id);
    assert.equal(v.showUnknown, true, id);
    assert.equal(v.noMeter, "T3 couldn't read it", id);
  }
  // Turned off in T3, with no reading: neither shows a dash (as for every lab).
  const off = agReading([], { enabled: false });
  assert.ok(!C.visibleLabs(off).some((v) => v.id === "agclaude" || v.id === "gemini"));
  // Turned off with an old reading still saved: never shown as a live number (Astra, pre-OK).
  const offSaved = agReading([AG5(), GEMW, AGW()], { enabled: false });
  assert.ok(!C.visibleLabs(offSaved).some((v) => v.id === "agclaude" || v.id === "gemini"));
  assert.equal(offSaved.find((v) => v.id === "agclaude").noMeter, "turned off in T3");
  assert.equal(C.mostConstrained(offSaved).id === "agclaude", false);
});

// How much room Claude AG gets outside the usage popup (Andy, 22 Dec 2026: "very low importance").
const glance = (vs, mode) => C.glanceLabs(vs, mode);
const ids = (vs) => plain(C.visibleLabs(vs).map((v) => v.id));

test("Claude AG setting: a thin line by default, three choices, anything else ignored", () => {
  assert.equal(C.readSettings(null).claudeAg, "line");
  assert.deepEqual(plain(C.CLAUDE_AG.map(([v]) => v)), ["line", "row", "off"]);
  for (const v of ["line", "row", "off"]) assert.equal(C.readSettings(JSON.stringify({ claudeAg: v })).claudeAg, v);
  for (const bad of ["Row", "", null, true, 1, ["off"]]) assert.equal(C.readSettings(JSON.stringify({ claudeAg: bad })).claudeAg, "line");
});

test("Claude AG placement: rides under Gemini, takes a row after it, or stays in the popup", () => {
  const vs = agReading([AG5({ usedPercent: 40, resetsAt: iso(NOW + 2 * H) }), GEMW, AGW({ usedPercent: 92 })]);
  const before = plain(vs);
  const line = glance(vs, "line");
  assert.deepEqual(ids(line), ["claude", "codex", "gemini", "grok"]);
  const gem = line.find((v) => v.id === "gemini");
  assert.equal(gem.under.id, "agclaude");
  assert.equal(gem.minLeft, vs.find((v) => v.id === "gemini").minLeft, "never one of Gemini's own limits");
  assert.deepEqual(plain(gem.scoped), []);
  assert.deepEqual(ids(glance(vs, "row")), ["claude", "codex", "gemini", "agclaude", "grok"]);
  assert.ok(glance(vs, "row").every((v) => !v.under));
  assert.deepEqual(ids(glance(vs, "off")), ["claude", "codex", "gemini", "grok"]);
  assert.ok(glance(vs, "off").every((v) => !v.under));
  assert.deepEqual(plain(vs), before, "the full list, which the popup and history read, is untouched");
  // No Claude AG at all: the same list. No Gemini at all: last, never first.
  const none = agReading([GEMW]).filter((v) => v.id !== "agclaude");
  assert.equal(glance(none, "line"), none);
  const noGemini = vs.filter((v) => v.id !== "gemini");
  assert.equal(glance(noGemini, "row").at(-1).id, "agclaude");
  assert.ok(!glance(noGemini, "line").some((v) => v.id === "agclaude" || v.under));
});

test("Claude AG reaches the composer only as a full row", () => {
  const low = agReading([AG5({ usedPercent: 40, resetsAt: iso(NOW + 2 * H) }), GEMW, AGW({ usedPercent: 92 })]);
  const unread = agReading([AG5({ usedPercent: undefined }), GEMW, AGW({ usedPercent: undefined })]);
  for (const mode of ["line", "off"]) {
    assert.notEqual(C.mostConstrained(glance(low, mode)).id, "agclaude", mode);
    assert.doesNotMatch(C.composerSummary(glance(low, mode), NOW).main, /Claude AG/, mode);
    assert.doesNotMatch(C.composerSummary(glance(unread, mode), NOW).main, /Claude AG/, mode);
  }
  assert.match(C.composerSummary(glance(low, "row"), NOW).main, /^Claude AG 8%/);
  assert.match(C.composerSummary(glance(unread, "row"), NOW).main, / · Claude AG —/);
});

test("Claude AG's line: the lower of its two limits, and only once some is used", () => {
  const under = (five, week) => glance(agReading([AG5({ usedPercent: five, resetsAt: iso(NOW + 2 * H) }), GEMW, AGW({ usedPercent: week })]), "line").find((v) => v.id === "gemini").under;
  assert.equal(C.underDrawn(under(0, 0)), false, "unused: no line");
  assert.equal(C.underDrawn(under(0, 0.4)), false, "still reads 100%");
  assert.equal(C.underDrawn(under(0, 0.6)), true);
  assert.equal(under(93, 20).minLeft, 7, "a nearly empty 5-hour limit is never hidden by a healthy week");
  assert.equal(under(10, 60).minLeft, 40);
  assert.equal(under(60, 100).minLeft, 0);
  assert.equal(C.underDrawn(under(60, 100)), true, "used up is an empty line, not a missing one");
  const unread = glance(agReading([AG5({ usedPercent: undefined }), GEMW, AGW({ usedPercent: undefined })]), "line").find((v) => v.id === "gemini").under;
  assert.equal(unread.hasData, false);
  assert.equal(C.underDrawn(unread), false);
  assert.equal(C.underDrawn(undefined), false);
});

test("Gemini's sidebar tooltip says what the line is, with both limits; the header's stays Gemini's own", () => {
  const gem = (windows, o) => glance(agReading(windows, o), "line").find((v) => v.id === "gemini");
  const tip = C.bTooltip(gem([AG5({ usedPercent: 93, resetsAt: iso(NOW + 2 * H) }), GEMW, AGW({ usedPercent: 20 })]), NOW, true);
  assert.match(tip, /^Gemini · This Mac\./);
  assert.match(tip, /Thin line: Claude AG's lower limit \(week 80% left, resets [^;]+; 5-hour 7% left, resets [^)]+\)\. Updated/);
  const unused = C.bTooltip(gem([AG5(), GEMW, AGW({ usedPercent: 0, resetsAt: undefined })]), NOW, true);
  assert.match(unused, /Claude AG: week 100% left; 5-hour 100% left\./);
  assert.doesNotMatch(unused, /Thin line/, "no line is drawn, so none is described");
  assert.match(C.bTooltip(gem([AG5({ usedPercent: undefined }), GEMW, AGW({ usedPercent: undefined })]), NOW, true), /Claude AG: no reading\./);
  assert.doesNotMatch(C.bTooltip(gem([AG5(), GEMW, AGW()]), NOW), /Claude AG/, "the header draws no line");
  // Gemini unread while Claude AG is read: its numbers are still said, but there is no bar to hang a line on.
  const noBar = C.bTooltip(gem([AG5(), AGW({ usedPercent: 20 })]), NOW, true);
  assert.match(noBar, /^Gemini · This Mac\. Usage unavailable: .* Claude AG: week 80% left, resets [^;]+; 5-hour 100% left\.$/);
  assert.doesNotMatch(noBar, /Thin line/);
});

test("a provider turned off in T3 shows no reading: neither its saved one nor lab-usage's (Astra, final OK)", () => {
  const rec = JSON.parse(t3Record());
  for (const p of rec.config.providers) if (p.driver === "claudeAgent" || p.driver === "codex") p.enabled = false;
  const vs = C.views(C.mergeLabs(C.labsFromT3(C.projectT3Config(rec, ENV), NOW), serverLabs), NOW, {});
  for (const id of ["claude", "codex"]) {
    const v = vs.find((x) => x.id === id);
    assert.equal(v.hasData, false, id);
    assert.equal(v.showUnknown, false, id);
    assert.equal(v.noMeter, "turned off in T3", id);
  }
  assert.ok(!C.visibleLabs(vs).some((v) => v.id === "claude" || v.id === "codex"));
  // With no T3 reading at all, lab-usage still stands in (unchanged).
  assert.equal(C.mergeLabs(null, serverLabs).find((l) => l.id === "claude").source, "lab-usage");
});

test("two Antigravity instances: the one whose weekly window has a reading wins, in either order (Astra, pre-OK)", () => {
  const rec = (first, second, otherFirst = false) => {
    const r = JSON.parse(t3Record());
    const ag = r.config.providers.find((x) => x.driver === "antigravity");
    const other = { ...ag, instanceId: "antigravity_work" };
    ag.usageLimits = { checkedAt: checked, windows: first };
    other.usageLimits = { checkedAt: checked, windows: second };
    r.config.providers.splice(otherFirst ? r.config.providers.indexOf(ag) : r.config.providers.length, 0, other);
    return C.views(C.mergeLabs(C.labsFromT3(C.projectT3Config(r, ENV), NOW), serverLabs), NOW, {});
  };
  // The canonical instance has only the 5-hour window; the other has the week.
  const shortOnly = [AG5({ usedPercent: 10, resetsAt: iso(NOW + H) })];
  for (const vs of [rec(shortOnly, [AGW(), AG5()]), rec(shortOnly, [AGW(), AG5()], true), rec([AGW(), AG5()], shortOnly), rec([AGW(), AG5()], shortOnly, true)]) {
    const ag = vs.find((v) => v.id === "agclaude");
    assert.equal(ag.hasData, true);
    assert.equal(ag.lp.left, 43);
  }
  // Both complete: the canonical instance (named like the driver) wins, whichever comes first.
  for (const otherFirst of [false, true]) {
    const both = rec([AGW({ usedPercent: 10 }), AG5()], [AGW({ usedPercent: 80 }), AG5()], otherFirst);
    assert.equal(both.find((v) => v.id === "agclaude").lp.left, 90, `other instance first: ${otherFirst}`);
  }
});

test("sidebar sections: T3's row ages read as hours; statuses read as null", () => {
  assert.deepEqual(["now", "24m", "13h", "2d", " 1h ", "Done", "Working", "Approval", "3w", "", null].map(C.rowAgeHours), [0, 0.4, 13, 48, 1, null, null, null, null, null, null]);
});

test("sidebar sections: older threads start after the newest run of activity", () => {
  // Andy's sidebar at 8 PM, 25 Oct 2026: eight under 3 h, then nine from 12 h to 1 d.
  assert.equal(C.olderCutoff([0, 0.4, 0.4, 0.8, 0.9, 1, 1, 2, 12, 13, 14, 17, 21, 24, 24, 24, 24]), 12);
  // A session that runs on past 3 h stays current while the gaps stay under 2 h.
  assert.equal(C.olderCutoff([0.1, 0.5, 1, 2, 3, 4, 12, 13]), 12);
  // Nothing recent: the newest 3 stay, then the gap decides (2 h, or half the previous age).
  assert.equal(C.olderCutoff([5, 6, 9, 20, 48, 72]), 20);
  assert.equal(C.olderCutoff([24, 24, 48, 120, 144]), 120);
  // "Recent" counts from the newest thread, not from now.
  assert.equal(C.olderCutoff([5, 5.5, 7.5, 8, 30, 31]), 30);
  // Folding one thread, or none, saves nothing.
  assert.equal(C.olderCutoff([1, 2, 3, 10]), null);
  assert.equal(C.olderCutoff([1, 2, 4]), null);
  assert.equal(C.olderCutoff([]), null);
  // Unsorted input and statuses (null) are handled.
  assert.equal(C.olderCutoff([24, null, 0.5, 13, 1, null, 0.2, 12]), 12);
});

test("sidebar sections: the Older section starts at the age picked in the panel (default 2 days)", () => {
  assert.equal(C.readSettings(null).olderAfter, "2d");
  for (const v of ["12h", "1d", "3d", "1w", "auto"]) assert.equal(C.readSettings(JSON.stringify({ olderAfter: v })).olderAfter, v);
  for (const bad of ["2 days", 48, "", null, "0h"]) assert.equal(C.readSettings(JSON.stringify({ olderAfter: bad })).olderAfter, "2d");
  // T3's ages are rounded down, so "1d" (24-47 h) stays and "2d" (48 h or more) is older than 2 days.
  const ages = ["now", "5h", "23h", "1d", "2d", "9d"].map(C.rowAgeHours);
  assert.deepEqual(C.olderRows(ages, "2d"), [false, false, false, false, true, true]);
  assert.deepEqual(C.olderRows(ages, "1d"), [false, false, false, true, true, true]);
  assert.deepEqual(C.olderRows(ages, "12h"), [false, false, true, true, true, true]);
  assert.deepEqual(C.olderRows(ages, "1w"), [false, false, false, false, false, true]);
  // One thread past the age still gets the section (unlike auto, which folds 2 or more).
  assert.deepEqual(C.olderRows([0, 1, 50], "2d"), [false, false, true]);
  // The open thread and rows showing a status (null) never fold.
  assert.deepEqual(C.olderRows([0, null, 72, null], "2d"), [false, false, true, false]);
  // Auto is the old by-gaps cut.
  assert.deepEqual(C.olderRows([0, 0.4, 1, 2, 12, 13, 14], "auto"), [false, false, false, false, true, true, true]);
  assert.deepEqual(C.olderRows([1, 2, 3, 10], "auto"), [false, false, false, false]);
  assert.deepEqual(C.olderRows(ages, "bogus"), C.olderRows(ages, "2d"));
  assert.deepEqual(["12h", "1d", "2d", "3d", "1w", "auto"].map(C.olderTitle), ["Older than 12 hours", "Older than 1 day", "Older than 2 days", "Older than 3 days", "Older than a week", "Older"]);
});

test("one-row titles: only a short trailing (N) or (Model) is kept", () => {
  assert.deepEqual(["Thread health watch (48)", "Sidebar sections and titles (2)", "Review: plan (Astra)", "Good Boy (2026) film podcast", "(2)", "x (a very long parenthetical that is not a chain number)", "Ends with (nested (x))"].map(C.titleSuffix),
    ["(48)", "(2)", "(Astra)", "", "", "", ""]);
});

test("gaps by time: a gap only where both times are known and 25+ min apart", () => {
  const M = 60e3, T = 1e12;
  assert.deepEqual([...C.gapsBefore([T, T - 5 * M, T - 30 * M, T - 54 * M, T - 80 * M])], [false, false, true, false, true]);
  assert.deepEqual([...C.gapsBefore([T, null, T - 90 * M, T - 200 * M])], [false, false, false, true]); // unknown: no gap either side
  assert.deepEqual([...C.gapsBefore([T, T - 25 * M + 1])], [false, false]);
  assert.deepEqual([...C.gapsBefore([T - 60 * M, T])], [false, false]); // out of order: no gap
  assert.deepEqual([...C.gapsBefore([])], []);
});

test("stale estimates explain freshness even when a failed refresh kept a recent reading", () => {
  const recent = C.labView(C.mergeLabs(null, serverLabs)[0], NOW, { labUsage: NOW });
  assert.equal(recent.stale, true);
  assert.match(C.forecast(recent, NOW).text, /reading is stale/);
  assert.doesNotMatch(C.forecast(recent, NOW).text, /reading is .* old/);
});

test("sidebar shelf rules (A''): defaults, unit ranges, per-unit memory, legacy migration, and input parsing", () => {
  const d = C.readSettings(null);
  assert.deepEqual(plain(d.snoozedRule), { unit: "rows", value: 3, lastUnit: "rows", last: { rows: 3, min: 30, hours: 12, days: 1 }, autoCap: true });
  assert.deepEqual(plain(d.settledRule), { unit: "rows", value: 3, lastUnit: "rows", last: { rows: 3, min: 30, hours: 12, days: 1 }, autoCap: true });

  // Valid independent rules across rows, min, hours, days, and all with per-unit memory.
  const ok = C.readSettings(JSON.stringify({
    snoozedRule: { unit: "hours", value: 168, last: { rows: 9, min: 45, hours: 168, days: 7 } },
    settledRule: { unit: "days", value: 365, last: { rows: 10, min: 1440, hours: 24, days: 365 } },
  }));
  assert.equal(ok.snoozedRule.unit, "hours");
  assert.equal(ok.snoozedRule.value, 168);
  assert.equal(ok.snoozedRule.last.rows, 9);
  assert.equal(ok.snoozedRule.last.min, 45);
  assert.equal(ok.settledRule.unit, "days");
  assert.equal(ok.settledRule.value, 365);
  assert.equal(ok.settledRule.last.min, 1440);

  // No limit preserves lastUnit and last map.
  const all = C.readSettings(JSON.stringify({
    snoozedRule: { unit: "all", lastUnit: "hours", value: 6, last: { rows: 5, min: 30, hours: 6, days: 2 } },
  }));
  assert.equal(all.snoozedRule.unit, "all");
  assert.equal(all.snoozedRule.lastUnit, "hours");
  assert.equal(all.snoozedRule.last.hours, 6);

  // Legacy D'' keys migrate seamlessly when snoozedRule/settledRule are absent.
  const migNum = C.readSettings(JSON.stringify({ snoozedLimit: 8, settledLimit: 10 }));
  assert.equal(migNum.snoozedRule.unit, "rows");
  assert.equal(migNum.snoozedRule.value, 8);
  assert.equal(migNum.settledRule.value, 10);
  const migAll = C.readSettings(JSON.stringify({ snoozedLimit: "all", snoozedLimitLast: 7, settledLimit: "all", settledLimitLast: 5 }));
  assert.equal(migAll.snoozedRule.unit, "all");
  assert.equal(migAll.snoozedRule.lastUnit, "rows");
  assert.equal(migAll.snoozedRule.last.rows, 7);
  assert.equal(migAll.settledRule.last.rows, 5);

  // Invalid, 0, negative, float, or out-of-range values fall back to unit defaults.
  for (const bad of [0, -1, 26, 2.5, "3", null]) {
    assert.equal(C.readSettings(JSON.stringify({ snoozedRule: { unit: "rows", value: bad } })).snoozedRule.value, 3);
  }
  for (const bad of [0, -2, 11, 25, 3.1, "3", null]) {
    assert.equal(C.readSettings(JSON.stringify({ settledRule: { unit: "rows", value: bad } })).settledRule.value, 3);
  }
  assert.equal(C.readSettings(JSON.stringify({ snoozedRule: { unit: "min", value: 1441 } })).snoozedRule.value, 30);
  assert.equal(C.readSettings(JSON.stringify({ snoozedRule: { unit: "hours", value: 169 } })).snoozedRule.value, 12);
  assert.equal(C.readSettings(JSON.stringify({ snoozedRule: { unit: "days", value: 366 } })).snoozedRule.value, 1);
  assert.equal(C.readSettings(JSON.stringify({ snoozedRule: { unit: "weeks", value: 2 } })).snoozedRule.unit, "rows");

  // Typed input parsing clamps unsigned digits to [min, max] per unit; invalid/empty returns null.
  assert.equal(C.parseShelfInput("15", "snoozed", "rows"), 15);
  assert.equal(C.parseShelfInput("99", "snoozed", "rows"), 25);
  assert.equal(C.parseShelfInput("0", "snoozed", "rows"), 1);
  assert.equal(C.parseShelfInput("15", "settled", "rows"), 10);
  assert.equal(C.parseShelfInput("90", "settled", "min"), 90);
  assert.equal(C.parseShelfInput("2000", "settled", "min"), 1440);
  assert.equal(C.parseShelfInput("200", "snoozed", "hours"), 168);
  assert.equal(C.parseShelfInput("500", "settled", "days"), 365);
  for (const invalid of ["", "   ", "abc", "-3", "3.5", "1e2", null]) {
    assert.equal(C.parseShelfInput(invalid, "snoozed", "hours"), null, `invalid=${String(invalid)}`);
  }

  // Plain-English rule summaries.
  assert.equal(C.shelfRuleSummary("snoozed", { unit: "rows", value: 3 }), "First 3 rows");
  assert.equal(C.shelfRuleSummary("snoozed", { unit: "hours", value: 12 }, 3), "Waking in less than 12 hours · 3 now");
  assert.equal(C.shelfRuleSummary("snoozed", { unit: "hours", value: 1 }, null), "Waking in less than 1 hour");
  assert.equal(C.shelfRuleSummary("settled", { unit: "hours", value: 12 }, 6), "Settled less than 12 hours ago · 6 now");
  assert.equal(C.shelfRuleSummary("settled", { unit: "all", value: 3 }), "All rows");
});

test("sidebar shelf time evaluation: badge cross-check, clock skew, overdue wake, unrecognized badge, and shelf order check", () => {
  const T = NOW;
  // Badge interval parsing (including Opus's nit: unrecognized "2w" -> null).
  assert.deepEqual(plain(C.parseSettledBadgeInterval("now")), { lo: 0, hi: 60e3 });
  assert.deepEqual(plain(C.parseSettledBadgeInterval("45m")), { lo: 45 * MIN, hi: 46 * MIN });
  assert.deepEqual(plain(C.parseSettledBadgeInterval("1h")), { lo: 1 * H, hi: 2 * H });
  assert.deepEqual(plain(C.parseSettledBadgeInterval("9d")), { lo: 9 * DAY, hi: 10 * DAY });
  assert.equal(C.parseSettledBadgeInterval("2w"), null);
  assert.equal(C.parseSettledBadgeInterval("Working"), null);

  // Fresh local snapshot inside badge interval is authoritative (65m vs 110m at 90m cutoff, both with "1h" badge!).
  assert.equal(C.evaluateShelfRowTime("settled", { badgeText: "1h", settledAt: T - 65 * MIN }, 90 * MIN, T, true), "match");
  assert.equal(C.evaluateShelfRowTime("settled", { badgeText: "1h", settledAt: T - 110 * MIN }, 90 * MIN, T, true), "outside");

  // Stale snapshot (3d) contradicting live "now" badge falls back to badge -> match!
  assert.equal(C.evaluateShelfRowTime("settled", { badgeText: "now", settledAt: T - 3 * DAY }, 1 * H, T, true), "match");

  // Small future clock skew (<= 120s) clamps to 0ms (match); > 120s ignored -> falls back to badge / unknown.
  assert.equal(C.evaluateShelfRowTime("settled", { badgeText: "now", settledAt: T + 30e3 }, 1 * H, T, true), "match");
  assert.equal(C.evaluateShelfRowTime("settled", { badgeText: "", settledAt: T + 30e3 }, 1 * H, T, true), "match");
  assert.equal(C.evaluateShelfRowTime("settled", { badgeText: "", settledAt: T + 300e3 }, 1 * H, T, true), "unknown");

  // DOM fallback without fresh snapshot: folds ONLY when badge.lo >= limitMs; fails open across boundary.
  assert.equal(C.evaluateShelfRowTime("settled", { badgeText: "1h", settledAt: null }, 1 * H, T, false), "outside", "1h >= 1h folds");
  assert.equal(C.evaluateShelfRowTime("settled", { badgeText: "1h", settledAt: null }, 45 * MIN, T, false), "outside", "1h >= 45m folds");
  assert.equal(C.evaluateShelfRowTime("settled", { badgeText: "1h", settledAt: null }, 90 * MIN, T, false), "unknown", "1h spans 60-119m -> fail open at 90m");
  assert.equal(C.evaluateShelfRowTime("settled", { badgeText: "2h", settledAt: null }, 90 * MIN, T, false), "outside", "2h >= 90m folds");

  // Opus nit: unrecognized badge ("2w") behaves like no badge (fresh snapshot decides; without one fails open).
  assert.equal(C.evaluateShelfRowTime("settled", { badgeText: "2w", settledAt: T - 14 * DAY }, 1 * DAY, T, true), "outside");
  assert.equal(C.evaluateShelfRowTime("settled", { badgeText: "2w", settledAt: null }, 1 * DAY, T, false), "unknown");

  // Snoozed: uses snoozedUntil, strict < T, overdue <= 0 stays visible, missing/stale fails open.
  assert.equal(C.evaluateShelfRowTime("snoozed", { snoozedUntil: T - 5 * MIN }, 1 * H, T, true), "match", "overdue wake stays visible");
  assert.equal(C.evaluateShelfRowTime("snoozed", { snoozedUntil: T + 59 * MIN }, 1 * H, T, true), "match");
  assert.equal(C.evaluateShelfRowTime("snoozed", { snoozedUntil: T + 60 * MIN }, 1 * H, T, true), "outside", "strict < 1h");
  assert.equal(C.evaluateShelfRowTime("snoozed", { snoozedUntil: T + 5 * H }, 1 * H, T, false), "unknown", "stale snapshot fails open");

  // Shelf-level monotonic order check.
  assert.equal(C.shelfSnapshotOrderValid("settled", [{ settledAt: T - 1 * H }, { settledAt: T - 2 * H }, { settledAt: T - 5 * H }]), true);
  assert.equal(C.shelfSnapshotOrderValid("settled", [{ settledAt: T - 5 * H }, { settledAt: T - 1 * H }]), false);
  assert.equal(C.shelfSnapshotOrderValid("snoozed", [{ snoozedUntil: T + 1 * H }, { snoozedUntil: T + 12 * H }]), true);
  assert.equal(C.shelfSnapshotOrderValid("snoozed", [{ snoozedUntil: T + 12 * H }, { snoozedUntil: T + 1 * H }]), false);
});

test("sidebar shelf fold plan (A''): rows vs time mode, zero-match header anchor, unknown-time rows-mode rule, and scope resets", () => {
  const mk = (n, protectedIdx = []) => Array.from({ length: n }, (_, i) => ({ protected: protectedIdx.includes(i) }));

  // Astra/Sol R3 check: 10 ordinary rows with NO timestamps under "3 rows" MUST still cap to 3 + Show 7 more!
  const pRowsNoTs = plain(C.shelfFoldPlan(mk(10), { unit: "rows", value: 3 }, false, { shelf: "settled", now: NOW, snapshotFresh: false }));
  assert.deepEqual(pRowsNoTs.folded, [false, false, false, true, true, true, true, true, true, true]);
  assert.equal(pRowsNoTs.hiddenCount, 7);
  assert.equal(pRowsNoTs.toggleMode, "more");
  assert.equal(pRowsNoTs.toggleAfterIndex, 2);
  // Switching same 10 unknown rows to "hours" keeps all 10 visible (fail open in time mode only!).
  const pTimeNoTs = plain(C.shelfFoldPlan(mk(10), { unit: "hours", value: 3 }, false, { shelf: "settled", now: NOW, snapshotFresh: false }));
  assert.deepEqual(pTimeNoTs.folded, Array(10).fill(false));
  assert.equal(pTimeNoTs.showToggle, false);
  assert.equal(pTimeNoTs.liveCount, null);

  // Settled time mode: 3 rows < 3h, 7 rows older -> Show 7 older anchored after index 2, liveCount = 3.
  const settledItems = [0.5, 0.9, 1.1, 5.7, 8, 10, 22, 23, 23.5, 23.8].map((h) => ({ protected: false, settledAt: NOW - h * H, badgeText: `${Math.floor(h)}h` }));
  const pSt3h = plain(C.shelfFoldPlan(settledItems, { unit: "hours", value: 3 }, false, { shelf: "settled", now: NOW, snapshotFresh: true }));
  assert.equal(pSt3h.hiddenCount, 7);
  assert.equal(pSt3h.liveCount, 3);
  assert.equal(pSt3h.toggleMode, "older");
  assert.equal(pSt3h.toggleAfterIndex, 2);
  assert.equal(pSt3h.hideNativeMore, true);

  // Zero matches in time mode (< 10 min): all 10 fold, toggle anchors at -1 (header/placeholder), liveCount = 0!
  const pZero = plain(C.shelfFoldPlan(settledItems, { unit: "min", value: 10 }, false, { shelf: "settled", now: NOW, snapshotFresh: true }));
  assert.equal(pZero.hiddenCount, 10);
  assert.equal(pZero.liveCount, 0);
  assert.equal(pZero.showToggle, true);
  assert.equal(pZero.toggleAfterIndex, -1);
  assert.equal(pZero.toggleMode, "older");
  // Expanded zero-match keeps Show fewer anchored at -1.
  const pZeroExp = plain(C.shelfFoldPlan(settledItems, { unit: "min", value: 10 }, true, { shelf: "settled", now: NOW, snapshotFresh: true }));
  assert.equal(pZeroExp.hiddenCount, 0);
  assert.equal(pZeroExp.showToggle, true);
  assert.equal(pZeroExp.toggleAfterIndex, -1);
  assert.equal(pZeroExp.toggleMode, "fewer");

  // Snoozed time mode (< 12h on Andy's 7 live wake times): rows 0..2 match, 3..6 fold behind "Show 4 later".
  const snoozedItems = [1.3, 11.5, 11.5, 12.5, 26.5, 36.5, 132.5].map((h) => ({ protected: false, snoozedUntil: NOW + h * H }));
  const pSn12h = plain(C.shelfFoldPlan(snoozedItems, { unit: "hours", value: 12 }, false, { shelf: "snoozed", now: NOW, snapshotFresh: true }));
  assert.equal(pSn12h.hiddenCount, 4);
  assert.equal(pSn12h.liveCount, 3);
  assert.equal(pSn12h.toggleMode, "later");
  assert.equal(pSn12h.toggleAfterIndex, 2);

  // Unknown row after an outside row keeps toggle anchored directly after the contiguous visible run (firstOverflow - 1).
  const mixedItems = [
    { protected: false, settledAt: NOW - 0.5 * H, badgeText: "30m" },
    { protected: false, settledAt: NOW - 0.9 * H, badgeText: "54m" },
    { protected: false, settledAt: NOW - 5.0 * H, badgeText: "5h" },
    { protected: false, settledAt: null, badgeText: "" },
  ];
  const pMixed = plain(C.shelfFoldPlan(mixedItems, { unit: "hours", value: 3 }, false, { shelf: "settled", now: NOW, snapshotFresh: true }));
  assert.deepEqual(pMixed.folded, [false, false, true, false]);
  assert.equal(pMixed.toggleAfterIndex, 1, "unknown trailing row keeps toggle directly after contiguous visible run");

  // Scope change detection including disjoint singleton lists.
  const k = (prefix, n) => Array.from({ length: n }, (_, i) => `${prefix}${i + 1}`);
  assert.equal(C.shelfScopeChanged(k("s", 10), k("s", 35), "settled"), false, "pagination growth keeps expandedAll");
  assert.equal(C.shelfScopeChanged(k("s", 35), k("s", 34), "settled"), false, "unsettling 1 row keeps expandedAll");
  assert.equal(C.shelfScopeChanged(k("s", 11), k("s", 10), "settled"), false, "unsettling 1 row from 11 keeps expandedAll");
  assert.equal(C.shelfScopeChanged(k("s", 35), k("s", 10), "settled"), true, "paginated 35 -> 10 scope reset clears expandedAll");
  assert.equal(C.shelfScopeChanged(k("a", 10), k("b", 10), "settled"), true, "disjoint project switch clears expandedAll");
  assert.equal(C.shelfScopeChanged(["a1"], ["b1"], "settled"), true, "disjoint singleton list clears expandedAll");
});

test("claudeVerdictParts preserves hub pooled Fable warning with plan name and stale marker", () => {
  const parts = plain(C.claudeVerdictParts(
    { tierName: "Direct", fablePaceNote: "Fable pace (hub: Ultra 2): running high", fablePaceClause: " · running high" },
    true,
    null,
  ));
  const stale = plain(C.claudeVerdictParts({ tierName: "Direct", poolStale: true, stops: ["Fable 90%"] }, true, null));
  assert.deepEqual(parts, ["Direct", "Ultra 2: running high"]);
  assert.deepEqual(stale, ["Direct (stale)", "stops: Fable 90%"]);
});

test("sidebar dynamic auto-fit (Option A): settings, Working priority, natural fit, protected rows, stable expand anchor, and merged shelf counts", () => {
  // Default ON, boolean validated, rootAttr wired.
  const d = C.readSettings(null);
  assert.equal(d.fitSections, true, "fitSections is on by default");
  assert.equal(C.rootAttrs(d)["data-t3x-fit"], "");
  assert.equal(C.rootAttrs(C.readSettings(JSON.stringify({ fitSections: false })))["data-t3x-fit"], null);
  assert.equal(C.readSettings(JSON.stringify({ fitSections: "no" })).fitSections, true, "non-boolean ignored");

  const mkRows = (n, h = 36, prot = []) => Array.from({ length: n }, (_, i) => ({ height: h, protected: prot.includes(i) }));

  // 1. Natural fit: everything fits -> zero folding, zero toggles.
  const nat = plain(C.fitSectionsPlan([
    { id: "pinned", items: mkRows(1) },
    { id: "active", items: mkRows(3) },
    { id: "working", items: mkRows(2) },
    { id: "settled", items: mkRows(2, 30) },
  ], 400, { foldHeight: 28 }));
  assert.equal(nat.naturalFit, true);
  assert.equal(nat.sections.active.showToggle, false);
  assert.equal(nat.sections.working.showToggle, false);

  // 2. Overflow with many Active + 3 Working: Working gets prioritized up to all 3 rows, Active takes remaining space and folds tail.
  // Floor: pinned(1:36+28=64) + active(1:36+28=64) + working(1:36+28=64) + settled(1:30+28=58) = 250.
  // With availableHeight = 360: rem = 110 -> Working gets row 2 (36) + row 3 (36-28=8, reclaims fold!) = 44 -> rem = 66.
  // Phase 2 round-robin: Active +1 (36) -> rem 30; Pinned +1 (36-28=8, reclaims fold!) -> rem 22 -> Pinned 2/2, Working 3/3, Active 2/12!
  const busy = plain(C.fitSectionsPlan([
    { id: "pinned", items: mkRows(2, 36) },
    { id: "active", items: mkRows(12, 36) },
    { id: "working", items: mkRows(3, 36) },
    { id: "settled", items: mkRows(3, 30), extraHidden: 7, shelfToggleH: 28 },
  ], 360, { foldHeight: 28 }));
  assert.equal(busy.naturalFit, false);
  assert.deepEqual(busy.sections.working.folded, [false, false, false], "all 3 Working rows stay visible");
  assert.equal(busy.sections.working.showToggle, false);
  assert.deepEqual(busy.sections.pinned.folded, [false, false], "both Pinned rows fit after reclaiming fold height");
  assert.equal(busy.sections.active.hiddenCount, 10, "Active folds excess cleanly");
  assert.equal(busy.sections.active.toggleAfterIndex, 1);
  assert.equal(busy.sections.active.toggleMode, "more");
  // Settled hides 2 of its 3 rows and merges shelfLimits' 7 extraHidden -> displayHidden = 9, overridesShelfToggle = true!
  assert.equal(busy.sections.settled.hiddenCount, 2);
  assert.equal(busy.sections.settled.displayHidden, 9, "merges shelfLimits hidden count into one honest button");
  assert.equal(busy.sections.settled.overridesShelfToggle, true);
  assert.equal(busy.sections.settled.hideNativeMore, true);

  // 3. Expanding Active keeps toggle anchored at index 1 (P6) and flips to "fewer".
  const exp = plain(C.fitSectionsPlan([
    { id: "pinned", items: mkRows(2, 36) },
    { id: "active", items: mkRows(12, 36), expanded: true },
    { id: "working", items: mkRows(3, 36) },
    { id: "settled", items: mkRows(3, 30), extraHidden: 7, shelfToggleH: 28 },
  ], 360, { foldHeight: 28 }));
  assert.equal(exp.sections.active.hiddenCount, 0);
  assert.equal(exp.sections.active.showToggle, true);
  assert.equal(exp.sections.active.toggleAfterIndex, 1, "Show fewer stays at exact unexpanded anchor");
  assert.equal(exp.sections.active.toggleMode, "fewer");

  // 4. Protected open row below the cut (index 8) stays visible, and index 0 (section start) stays visible too.
  // Floor: Active row 0 (36) + protected row 8 (36) + fold (28) + Working row 0 (36) + fold (28) = 164.
  // At availableHeight = 180: rem = 16 -> Working finishes (cost 36-28=8, rem=8); Active keeps row 0 + protected row 8!
  const prot = plain(C.fitSectionsPlan([
    { id: "active", items: mkRows(12, 36, [8]) },
    { id: "working", items: mkRows(2, 36) },
  ], 180, { foldHeight: 28 }));
  assert.equal(prot.sections.active.folded[0], false, "first item in Active stays visible");
  assert.equal(prot.sections.active.folded[8], false, "protected open thread stays visible");
  assert.equal(prot.sections.active.folded[1], true);
  assert.equal(prot.sections.active.toggleAfterIndex, 0);

  // 5. Protected row IS index 0: even in ultra-cramped (<= 0 availableHeight), row 0 stays visible and toggle anchors at index 0.
  const cramped = plain(C.fitSectionsPlan([
    { id: "active", items: mkRows(8, 36, [0]) },
    { id: "working", items: mkRows(4, 36) },
  ], -20, { foldHeight: 28 }));
  assert.equal(cramped.naturalFit, false);
  assert.equal(cramped.sections.active.folded[0], false);
  assert.equal(cramped.sections.active.hiddenCount, 7);
  assert.equal(cramped.sections.active.toggleAfterIndex, 0);
  assert.equal(cramped.sections.working.folded[0], false);
  assert.equal(cramped.sections.working.hiddenCount, 3);

  // 6. User-expanded shelf via shelfLimits (userExpandedShelf) is never re-folded or given a duplicate Show fewer.
  const userShelf = plain(C.fitSectionsPlan([
    { id: "active", items: mkRows(10, 36) },
    { id: "settled", items: mkRows(10, 30), userExpandedShelf: true },
  ], 300, { foldHeight: 28 }));
  assert.equal(userShelf.sections.settled.hiddenCount, 0);
  assert.equal(userShelf.sections.settled.showToggle, false);
  assert.equal(userShelf.sections.settled.overridesShelfToggle, false);

  // 7. Click stability: protecting ANY already-visible row (including the last visible row right
  // above "N more", or two rows simultaneously on mousedown) NEVER moves toggles or steals rows!
  const mkStable = (aProt = [], wProt = [], sProt = [], sExp = false) => plain(C.fitSectionsPlan([
    { id: "pinned", items: mkRows(2, 38) },
    { id: "active", items: mkRows(14, 38, aProt) },
    { id: "working", items: mkRows(5, 38, wProt) },
    { id: "snoozed", items: mkRows(3, 32) },
    { id: "settled", items: mkRows(10, 32, sProt), expanded: sExp },
  ], 460, { foldHeight: 29 }));
  const basePlan = mkStable([0]);
  // Click last visible Active row (mousedown: [0, 1] both protected; post-click: [1] protected).
  const lastActIdx = basePlan.sections.active.toggleAfterIndex;
  assert.ok(lastActIdx >= 1, `expected >= 2 visible Active rows (got ${lastActIdx + 1})`);
  assert.deepEqual(mkStable([0, lastActIdx]), basePlan, "mousedown on last visible Active row keeps exact layout & toggle anchor");
  assert.deepEqual(mkStable([lastActIdx]), basePlan, "post-click on last visible Active row never jumps toggle above it");
  // Click last visible Working row (mousedown + post-click).
  const lastWorkIdx = basePlan.sections.working.toggleAfterIndex;
  assert.ok(lastWorkIdx >= 2, `expected >= 3 visible Working rows (got ${lastWorkIdx + 1})`);
  assert.deepEqual(mkStable([0], [lastWorkIdx]), basePlan, "mousedown on last visible Working row never shifts Active or Working toggle");
  assert.deepEqual(mkStable([], [lastWorkIdx]), basePlan, "post-click on last visible Working row never shifts Active or Working toggle");
  // Expanded Settled: clicking ANY expanded row never steals rows from Active/Working above it!
  const expSettledBase = mkStable([0], [], [], true);
  assert.deepEqual(mkStable([0], [], [5], true), expSettledBase, "mousedown on expanded Settled row steals zero rows from sections above");
  assert.deepEqual(mkStable([], [], [5], true), expSettledBase, "post-click on expanded Settled row steals zero rows from sections above");

  // 8. Native settled:more height is budgeted inside Settled (no fold/unfold chromeH oscillation).
  const withNativeMore = plain(C.fitSectionsPlan([
    { id: "active", items: mkRows(4, 36) },
    { id: "settled", items: mkRows(4, 30), nativeMoreH: 28 },
  ], 280, { foldHeight: 28 }));
  // Natural total = 144 + 120 + 28 = 292 > 280 -> folds Settled cleanly and hides native settled:more.
  assert.equal(withNativeMore.naturalFit, false);
  assert.equal(withNativeMore.sections.settled.hideNativeMore, true);
});

test("sidebar result status groups & section order: defaults, normalization, move/reorder, classification, and Auto-Fit primaryOrder", () => {
  const d = C.readSettings(null);
  assert.equal(d.resultGroups, true, "resultGroups defaults to on");
  assert.equal(C.rootAttrs(d)["data-t3x-result-groups"], "");
  assert.equal(C.rootAttrs(C.readSettings(JSON.stringify({ resultGroups: false })))["data-t3x-result-groups"], null);
  assert.deepEqual(plain(d.sectionOrder), ["needs-input", "dont-settle", "working", "read-first", "other", "snoozed", "settled"]);
  assert.equal(C.sectionOrderIsDefault(d.sectionOrder), true);
  assert.deepEqual(plain(d.resultGroupOpen), { "needs-input": true, "dont-settle": true, "read-first": true, other: true });

  // Corrupted/partial sectionOrder & resultGroupOpen normalize safely without dropping sections or accepting unknown keys.
  const norm = plain(C.readSettings(JSON.stringify({
    sectionOrder: ["working", "safe-to-settle", "bogus", "working", "settled", "needs-input"],
    resultGroupOpen: { "needs-input": false, "read-first": "no", bogus: false },
  })));
  assert.deepEqual(norm.sectionOrder, ["working", "settled", "needs-input", "dont-settle", "read-first", "other", "snoozed"]);
  assert.equal(C.sectionOrderIsDefault(norm.sectionOrder), false);
  assert.deepEqual(norm.resultGroupOpen, { "needs-input": false, "dont-settle": true, "read-first": true, other: true });

  // moveSectionOrder & reorderSectionOrder clamp cleanly and stay pure.
  const movedUp = plain(C.moveSectionOrder(d.sectionOrder, "working", -1));
  assert.deepEqual(movedUp.slice(0, 3), ["needs-input", "working", "dont-settle"]);
  assert.deepEqual(plain(C.moveSectionOrder(d.sectionOrder, "needs-input", -1)), plain(d.sectionOrder));
  assert.deepEqual(plain(C.moveSectionOrder(d.sectionOrder, "settled", 1)), plain(d.sectionOrder));
  const dragged = plain(C.reorderSectionOrder(d.sectionOrder, "other", "needs-input"));
  assert.equal(dragged[0], "other");
  assert.equal(dragged[1], "needs-input");

  // classifyRowResultGroup maps /settle + /needs + DOM fallback deterministically.
  assert.equal(C.classifyRowResultGroup({ state: "none" }, { n: 1 }), "needs-input", "/needs fills in where /settle has no reading");
  assert.equal(C.classifyRowResultGroup(null, { n: 1 }), "needs-input");
  assert.equal(C.classifyRowResultGroup({ state: "working" }, { n: 1 }), "working", "an answered ask no longer holds the row");
  assert.equal(C.classifyRowResultGroup({ state: "read" }, { n: 1 }), "read-first");
  assert.equal(C.classifyRowResultGroup({ state: "hold" }, { n: 1 }), "dont-settle");
  // currentAsks applies the same rule to the red counts and closed headers.
  const asks = { answered: { n: 1, replyId: "a" }, replaced: { n: 1, replyId: "b1" }, open: { n: 2, replyId: "c" }, snoozed: { n: 1, replyId: "d" }, settled: { n: 1, replyId: "e" }, finished: { n: 1, replyId: "f" } };
  const readings = { answered: { state: "working", replyId: "a", n: 0 }, replaced: { state: "needs", replyId: "b2", n: 1 }, open: { state: "needs", replyId: "c", n: 2 }, snoozed: { state: "none", replyId: "d", n: null }, finished: { state: "none", replyId: "f", n: 0 } };
  assert.deepEqual(Object.keys(C.currentAsks(asks, readings)), ["open", "snoozed", "settled"]);
  assert.deepEqual(Object.keys(C.currentAsks(asks, null)), Object.keys(asks), "without /settle, /needs stands");
  assert.deepEqual(Object.keys(C.currentAsks(null, readings)), []);
  assert.equal(C.classifyRowResultGroup({ state: "needs" }, null), "needs-input");
  assert.equal(C.classifyRowResultGroup({ state: "hold" }, null), "dont-settle");
  assert.equal(C.classifyRowResultGroup({ state: "read" }, null), "read-first");
  assert.equal(C.classifyRowResultGroup({ state: "settle" }, null), "other");
  assert.equal(C.classifyRowResultGroup(null, null, "Approval"), "needs-input");
  assert.equal(C.classifyRowResultGroup(null, null, "Failed"), "dont-settle");
  assert.equal(C.classifyRowResultGroup({ state: "none" }, null, "5m"), "other");

  // fitSectionsPlan respects primaryOrder when budgeting Result Status Groups.
  const mkRows = (n, h = 36) => Array.from({ length: n }, () => ({ height: h, protected: false }));
  const rgFit = plain(C.fitSectionsPlan([
    { id: "needs-input", items: mkRows(6) },
    { id: "dont-settle", items: mkRows(2) },
    { id: "working", items: mkRows(2) },
    { id: "read-first", items: mkRows(5) },
    { id: "other", items: mkRows(6) },
  ], 340, { foldHeight: 28, primaryOrder: ["needs-input", "dont-settle", "working", "read-first", "other"] }));
  assert.equal(rgFit.naturalFit, false);
  assert.equal(rgFit.sections["needs-input"].folded[0], false);
  assert.equal(rgFit.sections["read-first"].folded[0], false);
  assert.equal(rgFit.sections["other"].folded[0], false);
  assert.equal(rgFit.sections["needs-input"].showToggle, true);

  // Working group placement precedence: Needs input > Working > Don't settle > Read first > Other.
  assert.equal(C.classifyRowResultGroup({ state: "working", workingKind: "running" }, null), "working");
  assert.equal(C.classifyRowResultGroup({ state: "working", workingKind: "waiting" }, null), "working");
  assert.equal(C.classifyRowResultGroup(null, null, "Working"), "working");
  assert.equal(C.classifyRowResultGroup(null, null, "Waiting"), "working");
  assert.ok(C.RESULT_GROUP_RANK["needs-input"] < C.RESULT_GROUP_RANK.working);
  assert.ok(C.RESULT_GROUP_RANK.working < C.RESULT_GROUP_RANK["dont-settle"]);
  assert.ok(C.RESULT_GROUP_RANK["dont-settle"] < C.RESULT_GROUP_RANK["read-first"]);
  assert.ok(C.RESULT_GROUP_RANK["read-first"] < C.RESULT_GROUP_RANK["other"]);

  // Structured failure-hold detection (never confuses red-footer or keep-open with failed/interrupted).
  assert.equal(C.isFailureHold({ state: "hold", holdKind: "failed", reason: "Last run failed" }), true);
  assert.equal(C.isFailureHold({ state: "hold", holdKind: "interrupted", reason: "Last run interrupted" }), true);
  assert.equal(C.isFailureHold({ state: "hold", holdKind: "red-footer", reason: "CI still running" }), false);
  assert.equal(C.isFailureHold({ state: "hold", holdKind: "keep-open", reason: "You asked to keep this open" }), false);
  assert.equal(C.isFailureHold({ state: "hold", reason: "Last run failed" }), true, "legacy cached hold without holdKind");
  assert.equal(C.isFailureHold(null, "Failed"), true);
  assert.equal(C.workFailHeaderPillText(1), "1 failed");
  assert.equal(C.workFailHeaderAriaSuffix(2), ", 2 failed threads");

  // Leave-Working hysteresis holds briefly during subagent handoffs, NEVER delays Needs input, and never fires on first seen.
  const holdMap = new Map();
  assert.deepEqual(plain(C.resolveWorkingHysteresis("g1", "read-first", 1000, holdMap, 4000)), { bucket: "read-first", wakeAt: null });
  assert.deepEqual(plain(C.resolveWorkingHysteresis("g1", "working", 1000, holdMap, 4000)), { bucket: "working", wakeAt: null });
  assert.deepEqual(plain(C.resolveWorkingHysteresis("g1", "read-first", 2500, holdMap, 4000)), { bucket: "working", wakeAt: 5000 });
  assert.deepEqual(plain(C.resolveWorkingHysteresis("g1", "read-first", 5000, holdMap, 4000)), { bucket: "read-first", wakeAt: null });
  C.resolveWorkingHysteresis("g2", "working", 1000, holdMap, 4000);
  assert.deepEqual(plain(C.resolveWorkingHysteresis("g2", "needs-input", 1500, holdMap, 4000)), { bucket: "needs-input", wakeAt: null }, "Needs input bypasses grace immediately");
});

test("each section has independent row/time limits, with legacy shelves and optional timestamp labels", () => {
  const st = C.readSettings(JSON.stringify({
    showLastMessageTime: false, snoozedLimit: 7, settledRule: { unit: "days", value: 3 },
    workingRule: { unit: "rows", value: 2 }, "read-firstRule": { unit: "hours", value: 6, last: { rows: 8 } },
    otherRule: { unit: "weeks" }, "needs-inputRule": { unit: "all" },
  }));
  assert.deepEqual(Object.keys(C.SECTION_LIMITS).sort(), [...C.FIT_SECTIONS].sort());
  assert.equal(st.snoozedRule.value, 7);
  assert.equal(st.settledRule.value, 3);
  assert.equal(st.otherRule.unit, "auto");
  assert.equal(st.workingRule.value, 2);
  assert.equal(st["read-firstRule"].last.rows, 8);
  assert.equal(st["read-firstRule"].value, 6);
  assert.equal(st["needs-inputRule"].unit, "all");
  assert.equal(C.needsMessageTimes(st), true);
  st["read-firstRule"].unit = "auto";
  assert.equal(C.needsMessageTimes(st), false);
  st.settledRule.clock = "message";
  assert.equal(C.needsMessageTimes(st), true);
  assert.equal(C.readSettings(JSON.stringify(st)).settledRule.clock, "message");
  for (const id of C.FIT_SECTIONS) {
    assert.equal(C.parseShelfInput("0", id, "rows"), 1);
    assert.equal(C.parseShelfInput("60", id, "min"), 60);
    assert.equal(C.parseShelfInput("3.14", id, "hours"), null);
  }
});

test("manual section limits reserve space, honor protection and show a reveal even with zero matches", () => {
  const opts = { now: NOW, foldHeight: 25 };
  const items = [3, 1, 4, 0, 5].map((n) => ({ height: 40, messageAt: NOW - n * H }));
  const input = [
    { id: "working", rule: { unit: "rows", value: 2 }, items },
    { id: "read-first", rule: { unit: "hours", value: 1 }, items },
    { id: "active", rule: { unit: "auto" }, items },
    { id: "snoozed", rule: { unit: "all" }, items },
  ];
  const plan = (h) => plain(C.sectionDisplayPlan(input, h, opts).sections);
  let p = plan(200);
  assert.deepEqual(p.working.folded, [false, false, true, true, true]);
  assert.deepEqual(p["read-first"].folded, [true, true, true, false, true]);
  assert.equal(p.active.hiddenCount, 4);
  assert.equal(p.snoozed.hiddenCount, 0, "No limit wins over Auto-fit");
  p = plan(Infinity);
  assert.equal(p.active.hiddenCount, 0);
  assert.equal(p.working.hiddenCount, 3);
  assert.equal(p["read-first"].toggleAfterIndex, 3, "the first row is old but the fourth matches");
  input[1].expanded = true;
  assert.equal(plan(Infinity)["read-first"].toggleMode, "fewer");
  assert.equal(plan(Infinity)["read-first"].toggleAfterIndex, 3);
  input[1].expanded = false;
  items[3].messageAt = NOW - H;
  assert.equal(plan(Infinity)["read-first"].hiddenCount, 5);
  assert.equal(plan(Infinity)["read-first"].toggleAfterIndex, -1);
  items[1].messageAt = null;
  items[2].messageAt = NOW + 3 * MIN;
  items[4].protected = true;
  assert.deepEqual(plan(Infinity)["read-first"].folded, [true, false, false, true, false]);
  assert.deepEqual(plan(Infinity).working.folded, [false, false, true, true, false]);
  for (const shelf of ["snoozed", "settled"]) {
    const rule = { unit: "hours", value: 1, clock: "message" };
    assert.deepEqual(plain(C.shelfFoldPlan(items, rule, false, { shelf, now: NOW }).folded), [true, false, false, true, false]);
  }
});

test("saved shelf rules have priority on the first run, even in a short viewport", () => {
  const items = Array.from({ length: 5 }, () => ({ height: 36 }));
  const rows = (rule) => C.sectionDisplayPlan([
    { id: "active", items },
    { id: "settled", items, rule },
  ], 150, { foldHeight: 29 }).sections.settled.hiddenCount;
  for (const saved of [
    { settledRule: { unit: "rows", value: 5 } },
    { settledRule: { unit: "hours", value: 3 } },
    { settledRule: { unit: "all" } },
    { settledLimit: 5 },
  ]) {
    const first = C.readSettings(JSON.stringify(saved));
    const restored = C.readSettings(JSON.stringify(first));
    assert.equal(rows(first.settledRule), 0);
    assert.equal(rows(restored.settledRule), 0);
  }
  const fresh = C.readSettings(null);
  assert.equal(rows(fresh.settledRule), 4);
  assert.equal(rows(C.readSettings(JSON.stringify(fresh)).settledRule), 4);
});

test("old three-row defaults stay flexible, explicit three stays exact on reload", () => {
  const items = Array.from({ length: 3 }, () => ({ height: 36 }));
  for (const id of ["snoozed", "settled"]) {
    const key = id + "Rule";
    const read = raw => C.readSettings(JSON.stringify(raw))[key];
    const hidden = rule => C.sectionDisplayPlan([
      { id: "active", items }, { id, items, rule },
    ], 150, { foldHeight: 29 }).sections[id].hiddenCount;
    for (const raw of [{ [id + "Limit"]: 3 }, { [key]: { unit: "rows", value: 3 } }]) {
      const old = read(raw);
      assert.equal(hidden(old), 2);
      assert.equal(hidden(read({ [key]: old })), 2);
      const explicit = read({ [key]: { ...old, autoCap: false } });
      assert.equal(C.shelfRuleEqual(old, explicit), false);
      assert.equal(hidden(explicit), 0);
      assert.equal(hidden(read({ [key]: explicit })), 0);
    }
  }
});

test("leave never treats text, attached files, quoted replies or unreadable drafts as empty", () => {
  const saved = value => JSON.stringify({ state: { draftsByThreadKey: { "env:thread": value, "else:thread": { prompt: "other" } } } });
  assert.equal(C.hasDraft(saved({ prompt: " ", files: [], runtimeMode: "auto" }), "env", "thread"), false);
  for (const draft of [{prompt:"later"}, {files:[{}]}, {persistedAttachments:[{}]}, {replyTo:{}}]) {
    assert.equal(C.hasDraft(saved(draft), "env", "thread"), true);
  }
  assert.equal(C.hasDraft("{broken", "env", "thread"), true);
  assert.equal(C.hasDraft("{}", "env", "thread"), true);
});
