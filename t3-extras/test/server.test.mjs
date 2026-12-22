// Run: node --test test/   (starts the service on a spare loopback port with a fake lab-usage)
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import {
  guard, usageView, labsFromView, chainView, normId, diagEntry, sanitizeHubRoster, claudeInstancesFromSettings,
} from "../lib.mjs";
import { TOKEN, withToken, writeToken } from "./helpers/token.mjs";

const SRC = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "t3x-test-"));
const install = path.join(tmp, "install");
const fake = path.join(tmp, "lab-usage");
const ENV = "11111111-2222-4333-8444-555555555555";
const SECRET_PATH = "/tmp/secret/private.json";
const SECRET_EMAIL = "user@example.com";
process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true }));

// ---------- pure helpers ----------

const ask = (headers, ...keys) => guard({ host: "127.0.0.1:8793", ...headers }, ...(keys.length ? keys : [TOKEN, TOKEN]));

test("host guard accepts loopback names on the service port only", () => {
  assert.equal(ask({}).hostOk, true);
  assert.equal(ask({ host: "localhost:8793" }).hostOk, true);
  for (const host of ["evil.example:8793", "127.0.0.1", "127.0.0.1:80", "my-mac.your-tailnet.ts.net:8793", "", undefined]) {
    assert.equal(ask({ host }).hostOk, false, String(host));
  }
});

test("the token is required, and no other page's Origin is accepted even with it", () => {
  assert.equal(ask({}).allowOrigin, "t3code://app", "T3's desktop app strips its own Origin");
  assert.equal(ask({ origin: "t3code://app" }).allowOrigin, "t3code://app");
  assert.equal(ask({ origin: "t3code-dev://app" }).allowOrigin, "t3code-dev://app");
  for (const origin of ["", "null", "http://127.0.0.1:3773", "https://evil.example", "t3code://app.evil", "t3code://APP"]) {
    assert.equal(ask({ origin }).allowOrigin, null, origin);
  }
  for (const key of [null, undefined, "", TOKEN.slice(1), TOKEN.toUpperCase(), `${TOKEN}0`, `${TOKEN.slice(0, 31)}g`, `${TOKEN.slice(0, 31)}é`]) {
    assert.equal(ask({ origin: "t3code://app" }, key, TOKEN).allowOrigin, null, String(key));
  }
  // A service without a token answers nobody, whatever they send.
  for (const token of [null, undefined, "", "null", "short"]) for (const key of [null, "", "null", "undefined", "short"]) assert.equal(ask({}, key, token).allowOrigin, null);
});

test("thread ids match with or without the mcp: prefix (read side only)", () => {
  assert.equal(normId("mcp:c0ffee00-d00d"), "c0ffee00-d00d");
  assert.equal(normId("c0ffee00-d00d"), "c0ffee00-d00d");
  assert.equal(normId(undefined), "");
});

const STATE = {
  version: 1,
  mode: "ask",
  chains: {
    "dcd3273e-870d-4000-8000-000000000001": {
      title: "Wrap side-panel thread titles", file: "/x/HANDOFF-dcd3273e.md", owner: "mcp:c0ffee00-0000-4000-8000-000000000002", pending: null,
      history: [{ at: "2026-10-19T17:43:00Z", from: "dcd3273e-870d-4000-8000-000000000001", to: "mcp:c0ffee00-0000-4000-8000-000000000002" }],
    },
    "mcp:deadbeef-0000-4000-8000-000000000003": { title: "Solo", file: "/x/HANDOFF-deadbeef.md", owner: "mcp:deadbeef-0000-4000-8000-000000000003", pending: null },
  },
  threads: {
    "dcd3273e-870d-4000-8000-000000000001": { chain: "dcd3273e-870d-4000-8000-000000000001", predecessor: null },
    "mcp:c0ffee00-0000-4000-8000-000000000002": { chain: "dcd3273e-870d-4000-8000-000000000001", predecessor: "dcd3273e-870d-4000-8000-000000000001" },
    "mcp:deadbeef-0000-4000-8000-000000000003": { chain: "mcp:deadbeef-0000-4000-8000-000000000003", predecessor: null },
  },
};

test("chain position comes from the history; bare and mcp: ids are the same thread", () => {
  const second = chainView(STATE, "c0ffee00-0000-4000-8000-000000000002");
  assert.equal(second.position, 2);
  assert.equal(second.length, 2);
  assert.equal(second.short, "dcd3273e");
  assert.equal(second.current, true);
  assert.deepEqual(second.history, [{ at: "2026-10-19T17:43:00Z", from: "dcd3273e", to: "c0ffee00" }]);
  assert.deepEqual(chainView(STATE, "mcp:c0ffee00-0000-4000-8000-000000000002"), second);
  const first = chainView(STATE, "mcp:dcd3273e-870d-4000-8000-000000000001");
  assert.equal(first.position, 1);
  assert.equal(first.current, false);
  const solo = chainView(STATE, "deadbeef-0000-4000-8000-000000000003");
  assert.equal(solo.position, 1);
  assert.equal(solo.length, 1);
  assert.equal(chainView(STATE, "ffffffff-0000-4000-8000-000000000009"), null);
  assert.equal(chainView({}, "x"), null);
  assert.equal(chainView(null, "x"), null);
});

const RAW = {
  now: 1792447000,
  claude: {
    age_min: 4,
    windows: [{ name: "5-hour", used: 21, resets_at: 1792457999, projection: 50.2 }, { name: "week", used: 18, resets_at: 1792961999, projection: 120.5 }],
    scoped: [{ model: "fable", used: 12 }],
    conserve: { tier: 0, tier_name: "T0 normal", today: { share: 9.8, spent: 9.0, used_up: false }, stops: [] },
  },
  codex: {
    windows: [{ name: "weekly", used: 36, resets_at: 1792886837, projection: 131.6 }],
    resets: [{ expires_at: 1793000000 }], available: 3, at_risk: [], allowed: true, reached: null, plan: "pro",
    challenge: { level: "L1", day: 15 }, gate: { action: "GO", reason: "64% left" },
  },
  codex_error: null,
};

test("usage view: REMAINING per named window, unknown stays null, never 0", () => {
  const v = usageView(RAW, 1792447000000);
  assert.deepEqual(v.claude.windows.map((w) => [w.id, w.name, w.leftPct]), [["c5h", "Claude 5-hour", 79], ["cwk", "Claude week", 82]]);
  assert.equal(v.claude.tier, "T0");
  assert.equal(v.claude.dataAt, 1792447000000 - 4 * 60000);
  assert.deepEqual(v.codex.windows.map((w) => [w.id, w.name, w.leftPct]), [["xwk", "Codex week", 64]]);
  assert.deepEqual(v.codex.gate, { action: "GO", reason: "64% left" });
  assert.equal(v.codex.resetsAvailable, 3);
  const unknown = usageView({ now: 1, claude: { windows: [{ name: "5-hour", used: null }] }, codex: null, codex_error: "boom" }, 1000);
  assert.equal(unknown.claude.windows[0].leftPct, null);
  assert.equal(unknown.claude.windows[0].usedPct, null);
  assert.equal(unknown.codex.ok, false);
});

test("generic labs from lab-usage: long/short roles, lengths, projection kept with its time and reading", () => {
  const raw = { ...RAW, claude: { ...RAW.claude, windows: RAW.claude.windows.map((w, i) => ({ ...w, mins: i ? 10080 : 300 })) },
    codex: { ...RAW.codex, windows: [{ ...RAW.codex.windows[0], mins: 10080 }] } };
  const labs = labsFromView(usageView(raw, 1792447000000));
  assert.deepEqual(labs.map((l) => l.id), ["claude", "codex"]);
  const [c, x] = labs;
  assert.deepEqual(c.windows.map((w) => [w.role, w.kind, w.lengthSec]), [["short", "session", 18000], ["long", "weekly", 604800]]);
  assert.equal(c.windows[1].projection, 120.5);
  assert.equal(c.windows[1].projectionAt, 1792447000000, "lab-usage's own clock");
  assert.equal(c.windows[1].projectionUsed, 18);
  assert.equal(c.verdict.tier, "T0");
  assert.equal(x.verdict.gate.action, "GO");
  assert.equal(x.windows[0].role, "long");
  assert.equal(c.colour, "#d97757");
  // Past the limit: the overage is kept for the text; remaining never goes below 0.
  const over = usageView({ ...RAW, claude: { ...RAW.claude, windows: [{ name: "week", used: 104, resets_at: 1792961999 }] } }, 1792447000000);
  assert.equal(over.claude.windows[0].usedPct, 104);
  assert.equal(over.claude.windows[0].leftPct, 0);
  // A stale Codex read is a lab that isn't live; an unreadable one is left out.
  assert.equal(labsFromView(usageView({ ...RAW, codex: { ...RAW.codex, stale_since: "2026-10-19T10:00:00Z" } }, 1792447000000))[1].live, false);
  assert.deepEqual(labsFromView(usageView({ now: 1, codex_error: "x" }, 1000)), []);
});

test("a stale Codex read never shows a gate verdict or reset counts", () => {
  const v = usageView({ ...RAW, codex: { ...RAW.codex, stale_since: "2026-10-19T10:00:00Z" } }, 1792447000000);
  assert.equal(v.codex.live, false);
  assert.equal(v.codex.gate, null);
  assert.equal(v.codex.resetsAvailable, null);
  assert.equal(v.codex.dataAt, Date.parse("2026-10-19T10:00:00Z"));
});

test("Claude instance settings classify string and array launch args and track enabled drivers", () => {
  assert.equal(claudeInstancesFromSettings([]).known, false);
  const baseline = claudeInstancesFromSettings({});
  assert.deepEqual(baseline.byId.claudeAgent, { driver: "claudeAgent", enabled: true, usesHub: false, customHome: false });
  assert.equal(baseline.allHub, false);
  const settings = JSON.parse(`{"providerInstances":{"__proto__":{"driver":"claudeAgent","enabled":false},"codex":{"driver":"codex"}}}`);
  Object.assign(settings.providerInstances, {
    claudeAgent: { driver: "claudeAgent", enabled: false },
    claude_hub: { driver: "claudeAgent", launchArgs: ["--settings", "~/.config/claude-hub/settings.json", { toString: null }], homePath: SECRET_PATH },
    claude_hub_two: { driver: "claudeAgent", launchArgs: "--settings ~/.config/claude-hub/settings.json" },
  });
  const { known, anyEnabled, hasDirectEnabled, allHub, byId } = claudeInstancesFromSettings(settings);
  assert.deepEqual({ known, anyEnabled, hasDirectEnabled, allHub }, { known: true, anyEnabled: true, hasDirectEnabled: false, allHub: true });
  assert.deepEqual(byId.claude_hub, { driver: "claudeAgent", enabled: true, usesHub: true, customHome: true });
  assert.deepEqual(byId.claude_hub_two, { driver: "claudeAgent", enabled: true, usesHub: true, customHome: false });
  assert.equal(byId.__proto__.enabled, false);
  assert.equal(byId.codex, undefined);
  assert.equal(byId.constructor, undefined);
  assert.ok(!JSON.stringify(byId).includes(SECRET_PATH));
  delete settings.providerInstances.claude_hub;
  delete settings.providerInstances.claude_hub_two;
  assert.equal(claudeInstancesFromSettings(settings).anyEnabled, false);
});

test("Claude instance settings read nested T3 config and fall back to flat fields", () => {
  const hubArgs = "--settings ~/.config/claude-hub/settings.json";
  const { known, anyEnabled, hasDirectEnabled, allHub, byId } = claudeInstancesFromSettings({
    providerInstances: {
      claudeAgent: { driver: "claudeAgent", enabled: false, config: { launchArgs: "--debug", homePath: "" } },
      claude_hub: {
        driver: "claudeAgent", enabled: true, config: { launchArgs: hubArgs, homePath: "" },
        launchArgs: "--debug", homePath: SECRET_PATH,
      },
      claude_hub_fallback: {
        driver: "claudeAgent", enabled: false, config: { launchArgs: null },
        launchArgs: hubArgs, homePath: SECRET_PATH,
      },
    },
  });
  assert.deepEqual({ known, anyEnabled, hasDirectEnabled, allHub }, { known: true, anyEnabled: true, hasDirectEnabled: false, allHub: true });
  assert.equal(byId.claudeAgent.usesHub, false);
  assert.deepEqual(byId.claude_hub, { driver: "claudeAgent", enabled: true, usesHub: true, customHome: false });
  assert.deepEqual(byId.claude_hub_fallback, { driver: "claudeAgent", enabled: false, usesHub: true, customHome: true });
});

test("hub projection and legacy window lookup reject prototype names and non-string values", () => {
  const invalid = ["constructor", "__proto__", { toString: null }, ["Fable"], ["week"]];
  const checked = RAW.now + 20;
  const view = usageView({
    ...RAW,
    claude: { ...RAW.claude, windows: invalid.map((name) => ({ name, used: 4 })) },
    claude_hub: {
      checked_at: checked,
      age_min: 4,
      room: false,
      fable_room: true,
      accounts: [{
        id: "ultra-2", label: "Ultra 2", fable_resets_at: checked + 90, age_min: 2, usage_age_min: 3,
        source: "headers", cooling: true, cooldown_until: checked + 60, fable_cooling: true,
        fable_cooldown_until: checked + 45, room: false, fable_room: null,
        windows: [...invalid.map((name) => ({ name, used: 99 })), { name: "week", used: 10, mins: 60, projection: 20 }, { name: "5-hour", used: null }],
        scoped: [...invalid.map((model) => ({ model, used: 99 })), { model: " fAble ", used: 40 }, { model: "Opus", used: 22 }, { model: "sonnet", used: 19, resets_at: null }],
      }, { id: "direct", label: "Direct", direct: true, status: "active", disabled: true, unavailable: true, source: "usage-api" },
      ...invalid.map((status, idx) => ({ id: `other-${idx}`, label: `Other ${idx}`, status }))],
    },
  }, RAW.now * 1000);
  assert.deepEqual(view.claude.windows.map((w) => w.id), ["Claude-constructor", "Claude-__proto__", "Claude-window", "Claude-window", "Claude-window"]);
  assert.equal(view.claudeHub.checkedAt, checked * 1000);
  assert.equal(view.claudeHub.ageMin, 4);
  assert.equal(view.claudeHub.room, false);
  assert.equal(view.claudeHub.fableRoom, true);
  const [direct, hub, ...others] = view.claudeHub.accounts;
  assert.deepEqual([direct.id, direct.status, direct.disabled, direct.unavailable, direct.source], ["direct", "active", true, true, "usage-api"]);
  assert.deepEqual([hub.id, hub.ageMin, hub.usageAgeMin, hub.source], ["ultra-2", 2, 3, "headers"]);
  assert.deepEqual([hub.hasRoomField, hub.room, hub.hasFableRoomField, hub.fableRoom], [true, false, true, null]);
  assert.deepEqual([direct.hasRoomField, direct.room, direct.hasFableRoomField, direct.fableRoom], [false, null, false, null]);
  assert.deepEqual([hub.cooling, hub.cooldownUntil, hub.fableCooling, hub.fableCooldownUntil], [true, (checked + 60) * 1000, true, (checked + 45) * 1000]);
  assert.ok(others.every((a) => a.status === null));
  assert.deepEqual(hub.scoped, [
    { model: "Fable", usedPct: 40, resetsAt: (checked + 90) * 1000 },
    { model: "Opus", usedPct: 22, resetsAt: null },
    { model: "Sonnet", usedPct: 19, resetsAt: null },
  ]);
  const [legacyClaude, legacyCodex, lab] = labsFromView(view);
  assert.deepEqual([legacyClaude.hasMeter, legacyCodex.hasMeter, lab.hasMeter], [false, true, true]);
  assert.equal(lab.id, "claude-ultra-2");
  assert.equal(lab.hub.direct, false);
  assert.equal(lab.hub.offline, false);
  assert.equal(lab.carrierAt, checked * 1000);
  assert.equal(lab.fetchedAt, checked * 1000 - 2 * 60_000);
  assert.equal(lab.usageFetchedAt, checked * 1000 - 3 * 60_000);
  assert.deepEqual(lab.windows.map((w) => [w.id, w.role, w.kind, w.leftPct]), [["cwk", "long", "weekly", 90], ["c5h", "short", "session", null]]);
  assert.deepEqual(lab.windows[0], {
    id: "cwk", role: "long", kind: "weekly", name: "Claude week", label: "Claude week",
    usedPct: 10, leftPct: 90, resetsAt: null, lengthSec: 3600, fetchedAt: lab.fetchedAt, live: true,
    projection: 20, projectionAt: checked * 1000, projectionUsed: 10,
  });
  assert.deepEqual(lab.verdict, { scoped: hub.scoped, fableStop: null });
  assert.ok(!labsFromView(view).some((entry) => entry.id === "claude-direct"));
});

test("hub roster is sanitized, deduplicated and bounded, with offline accounts taking precedence", () => {
  const roster = sanitizeHubRoster({
    accounts: [{ id: "ultra-2", label: "Ultra 2" }, { id: "ultra-2", label: "Dupe" },
      { id: SECRET_EMAIL, label: SECRET_PATH, direct: true },
      ...Array.from({ length: 20 }, (_, i) => ({ id: `pool-${i}`, label: `Pool ${i}` }))],
  });
  assert.equal(roster.length, 16);
  assert.deepEqual(roster.slice(0, 2), [
    { id: "ultra-2", label: "Ultra 2", direct: false },
    { id: "account-3", label: "Account 3", direct: true },
  ]);
  assert.equal(usageView({ claude_hub: [] }, 123).claudeHub, null);
  const live = usageView({ claude_hub: { accounts: [
    ...roster.map((a) => ({ ...a, direct: false })), { direct: true },
  ] } }, 123);
  assert.equal(live.claudeHub.accounts.length, 16);
  assert.deepEqual(live.claudeHub.accounts.slice(0, 3).map((a) => a.id), ["account-17", "ultra-2", "account-3"]);
  const offline = (accounts, opts) => usageView({ claude_hub: { error: true, accounts } }, 123, opts);
  const view = offline([{ id: "listed", label: "Listed" }], { roster });
  assert.deepEqual(view.claudeHub.roster, []);
  assert.deepEqual(labsFromView(view), [{
    id: "claude-listed", name: "Claude Listed", shortName: "Listed", colour: "#d97757", source: "lab-usage",
    live: false, hubAccount: true, hubOffline: true, hasMeter: false, showUnknown: true, noMeter: "hub offline",
    carrierAt: 123, fetchedAt: null, usageFetchedAt: null, windows: [], hub: { id: "listed", label: "Listed", direct: false, offline: true }, verdict: null,
  }]);
  const cold = labsFromView(offline([]));
  assert.deepEqual(cold, [{
    id: "claude-hub", name: "Claude hub", shortName: "Hub", colour: "#d97757", source: "lab-usage",
    live: false, hubAccount: true, hubOffline: true, hubColdStart: true, hasMeter: false, showUnknown: true, noMeter: "offline",
    carrierAt: 123, fetchedAt: null, usageFetchedAt: null, windows: [], hub: { offline: true, coldStart: true }, verdict: null,
  }]);
  assert.equal(labsFromView(offline([], { roster }))[0].id, "claude-ultra-2");
  assert.deepEqual(labsFromView(offline([{ id: "direct", direct: true }], { roster })), []);
});

test("diag keeps only allowlisted keys with valid values: counts, flags, fixed words", () => {
  const out = diagEntry(new URLSearchParams({
    cards: "4", route: "thread", local: "true", "f.header": "on", cardH: "89|68", marker: "bar", usageAgeS: "none",
    title: "PrivateTitle", path: "/fixture/private.md", count: "2", "f.other": "on", errors: "-1", chain: "yes", v: "diag2", curW: "600px",
  }));
  assert.deepEqual(out, { cards: "4", route: "thread", local: "true", "f.header": "on", cardH: "89|68", marker: "bar", usageAgeS: "none" });
  assert.deepEqual(diagEntry(new URLSearchParams("cards=1&cards=2")), { cards: "1" });
  assert.deepEqual(diagEntry(new URLSearchParams("fh=false&fb=true&fm=true&fm=yes")), { fh: "false", fb: "true", fm: "true" });
});

// ---------- the running service ----------

let child;
let port;
let listenAddress;
let nextPort = 18000 + Math.floor(Math.random() * 2000);
before(async () => {
  const dir = install;
  fs.mkdirSync(dir, { recursive: true });
  writeToken(dir);
  fs.mkdirSync(path.join(dir, "public"), { recursive: true });
  fs.mkdirSync(path.join(dir, "fonts"));
  for (const f of ["server.mjs", "lib.mjs", "history.mjs", "burn.mjs", "burn-core.mjs", "burn-sql-worker.mjs", "fonts.json", "payload.mjs", "private-file.mjs"]) fs.copyFileSync(path.join(SRC, f), path.join(dir, f));
  const workerFile = path.join(dir, "burn-sql-worker.mjs");
  const workerSource = fs.readFileSync(workerFile, "utf8");
  fs.writeFileSync(workerFile, `
import { appendFileSync } from "node:fs";
parentPort.on("message", ({ op }) => {
  if (op === "threadProvider" && process.env.T3X_TEST_PROVIDER_QUERIES) {
    appendFileSync(process.env.T3X_TEST_PROVIDER_QUERIES, "lookup\\n");
  }
});
${workerSource}`);
  // "About this font" records, with a build-side field slipped in that must never be served.
  const about = JSON.parse(fs.readFileSync(path.join(SRC, "font-about.json"), "utf8"));
  about.records["Klee One"] = { ...about.records["Klee One"], sources: [{ claim: "x", source: "tech-mac.json:copyright" }] };
  fs.writeFileSync(path.join(dir, "font-about.json"), JSON.stringify(about));
  fs.mkdirSync(path.join(tmp, "home"));
  fs.writeFileSync(path.join(dir, "public/extras.js"), "void 0;");
  fs.writeFileSync(path.join(dir, "public/extras.css"), "html{}");
  fs.writeFileSync(path.join(dir, "fonts", "kalam-latin-400.woff2"), "FAKEFONT");
  fs.writeFileSync(path.join(dir, "fonts", "secret.txt"), "nope");
  const counter = path.join(tmp, "lab-usage-runs");
  fs.writeFileSync(fake, `#!/bin/sh\n[ "$1 $2" = "--json --read-only" ] || exit 9\necho run >> ${JSON.stringify(counter)}\ncat "$T3X_TEST_USAGE_RAW"\n`, { mode: 0o755 });
  // Dated now, so the service treats it as a fresh reading and logs it to the history.
  fs.writeFileSync(path.join(tmp, "raw.json"), JSON.stringify({ ...RAW, now: Date.now() / 1000 }));
  fs.writeFileSync(path.join(tmp, "handover.json"), JSON.stringify(STATE));
  fs.writeFileSync(path.join(tmp, "env-id"), ENV + "\n");
  ({ child, port, listenAddress } = await startServer());
});
after(() => child?.kill());

async function startServer(env = {}) {
  const port = nextPort++;
  const child = spawn(process.execPath, [path.join(install, "server.mjs")], {
    env: {
      ...process.env,
      T3X_PORT: String(port), T3X_LAB_USAGE: fake, T3X_HANDOVER_BIN: fake,
      T3X_HANDOVER_STATE: path.join(tmp, "handover.json"), T3X_ENV_ID_FILE: path.join(tmp, "env-id"),
      T3X_HOME: path.join(tmp, "home"), T3X_STATEV2: path.join(tmp, "home", "no-statev2.sqlite"),
      T3X_SETTINGS: path.join(tmp, "settings.json"), T3X_TEST_USAGE_RAW: path.join(tmp, "raw.json"),
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const listenAddress = await new Promise((resolve, reject) => {
    let output = "";
    child.stdout.on("data", (d) => {
      output += String(d);
      const match = /t3-extras listening on ([^\s]+)\r?\n/.exec(output);
      if (match) resolve(match[1]);
    });
    child.on("exit", (code) => reject(new Error(`server exited ${code}`)));
  });
  return { child, port, listenAddress };
}

const get = (p, ...rest) => bare(withToken(p), ...rest);
function bare(p, headers = {}, method = "GET", requestPort = port) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port: requestPort, path: p, method, headers: { Host: `127.0.0.1:${requestPort}`, ...headers } }, (res) => {
      let body = "";
      res.on("data", (d) => (body += d));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on("error", reject);
    req.end();
  });
}

test("the service listens on 127.0.0.1 only", async () => {
  assert.equal(listenAddress, `127.0.0.1:${port}`);
  assert.equal((await get("/version", { Origin: "t3code://app" })).status, 200);
});

test("every endpoint refuses a request without the token, with or without T3's Origin", async () => {
  for (const p of ["/state?thread=c0ffee00-0000-4000-8000-000000000002", "/extras.js", "/extras.css", "/extras.sig", "/version", "/fonts/kalam-latin-400.woff2", "/diag?cards=1", "/font-catalog", "/font-about", "/read-hold?action=done"]) {
    for (const headers of [{}, { Origin: "t3code://app" }, { "Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "navigate" }]) {
      const r = await bare(p, headers);
      assert.equal(r.status, 403, p);
      assert.equal(r.headers["access-control-allow-origin"], undefined);
      assert.doesNotMatch(r.body, /Wrap side-panel|HANDOFF/, p);
    }
  }
  assert.equal((await bare(`/version?k=${"f".repeat(32)}`)).status, 403);
});

test("T3's desktop app sends no Origin: the token alone is enough, and the answer names T3's page", async () => {
  const r = await get("/version");
  assert.equal(r.status, 200);
  assert.equal(r.headers["access-control-allow-origin"], "t3code://app");
});

test("wrong Host is refused (DNS rebinding), and so is a foreign Origin with the right token", async () => {
  // The test server runs on a spare port, so the allowed Host is that port; the real one is 8793.
  assert.equal((await get("/version", { Host: `evil.example:${port}` })).status, 421);
  assert.equal((await get("/extras.js", { Origin: "https://evil.example" })).status, 403);
  assert.equal((await get("//[bad")).status, 400, "an address that can't be read stops before any route");
});

test("T3's origin gets CORS + private-network headers; OPTIONS answers; writes are refused", async () => {
  const r = await get("/extras.css", { Origin: "t3code://app" });
  assert.equal(r.status, 200);
  assert.equal(r.headers["access-control-allow-origin"], "t3code://app");
  assert.equal(r.headers["access-control-allow-private-network"], "true");
  assert.match(r.headers.vary, /Origin/);
  const pre = await get("/state", { Origin: "t3code://app", "Access-Control-Request-Private-Network": "true" }, "OPTIONS");
  assert.equal(pre.status, 204);
  assert.equal(pre.headers["access-control-allow-methods"], "GET");
  assert.equal((await get("/state", { Origin: "t3code://app" }, "POST")).status, 405);
  assert.equal((await get("/state", { Origin: "t3code://app" }, "PUT")).status, 405);
});

test("fonts are served from the allowlist only", async () => {
  const t3 = { Origin: "t3code://app" };
  assert.equal((await get("/fonts/kalam-latin-400.woff2", t3)).body, "FAKEFONT");
  assert.equal((await get("/fonts/secret.txt", t3)).status, 404);
  assert.equal((await get("/fonts/..%2fserver.mjs", t3)).status, 404);
  assert.equal((await get("/fonts/../server.mjs", t3)).status, 404);
});

test("/state: one shared usage snapshot, chain by bare or mcp: id, local environment id", async () => {
  const a = JSON.parse((await get("/state?thread=c0ffee00-0000-4000-8000-000000000002", { Origin: "t3code://app" })).body);
  assert.equal(a.usage.claude.tier, "T0");
  assert.equal(a.usage.codex.gate.action, "GO");
  assert.equal(a.handover.mode, "ask");
  assert.equal(a.handover.chain.position, 2);
  assert.equal(a.localEnvironmentId, "11111111-2222-4333-8444-555555555555");
  const b = JSON.parse((await get("/state?thread=" + encodeURIComponent("mcp:c0ffee00-0000-4000-8000-000000000002"), { Origin: "t3code://app" })).body);
  assert.deepEqual(b.handover.chain, a.handover.chain);
  assert.equal(b.usage.fetchedAt, a.usage.fetchedAt, "usage should come from one cached snapshot");
});

test("lab-usage runs single-flight with a 30 s floor, and only with --json --read-only", async () => {
  const runs = () => fs.readFileSync(path.join(tmp, "lab-usage-runs"), "utf8").trim().split("\n").length;
  const before = runs();
  await Promise.all([1, 2, 3, 4].map(() => get("/state?fresh=1", { Origin: "t3code://app" })));
  assert.equal(runs(), before, "a fresh read within 30 s must reuse the snapshot");
  // A request without T3's origin is refused before it can ask for a fresh read.
  assert.equal((await bare("/state?fresh=1", { Origin: "t3code://app" })).status, 403);
  assert.equal(runs(), before);
});

test("/state logs fresh readings to the history; /history is bounded and only for T3", async () => {
  assert.equal((await bare("/history", { Origin: "t3code://app" })).status, 403);
  assert.equal((await get("/history", { Origin: "https://evil.example" })).status, 403);
  const h = JSON.parse((await get("/history", { Origin: "t3code://app" })).body);
  assert.ok(Array.isArray(h.samples));
  assert.deepEqual(h.samples.map((x) => x.s).sort(), ["claude:long", "claude:scoped:fable", "claude:short", "codex:long"], "Fable's own reading from lab-usage is logged as its own series");
  assert.equal(h.samples.find((x) => x.s === "claude:scoped:fable").used, 12);
  assert.ok(h.samples.every((x) => Date.now() - x.ts < 15 * 60_000));
  const file = fs.readFileSync(path.join(tmp, "install", "usage-history.jsonl"), "utf8").trim().split("\n");
  assert.equal(file.length, 4, "one line per lab/window and per-model reading; repeated /state reads add nothing within 10 min");
  assert.equal((await get("/usage-history.jsonl", { Origin: "t3code://app" })).status, 404, "the file itself is never served");
});

test("/burn is only for T3's page, and answers with tiers and thresholds only", async () => {
  assert.equal((await bare("/burn", { Origin: "t3code://app" })).status, 403);
  assert.equal((await get("/burn", { Origin: "https://evil.example" })).status, 403);
  assert.equal((await get("/burn", { Origin: "t3code://app" }, "POST")).status, 405);
  const r = await get("/burn", { Origin: "t3code://app" });
  assert.equal(r.status, 200);
  assert.equal(r.headers["access-control-allow-origin"], "t3code://app");
  const j = JSON.parse(r.body);
  assert.deepEqual(Object.keys(j).sort(), ["generatedAt", "ok", "threads", "thresholds"]);
  assert.equal(j.ok, false, "no statev2 in the fixture home: unknown, nothing shown");
  assert.deepEqual(j.threads, {});
  assert.doesNotMatch(r.body, /\/(Users|home|tmp)\//, "no paths");
});

async function fixtureServer(t, raw, configure = () => {}) {
  const dir = fs.mkdtempSync(path.join(tmp, "fixture-"));
  const files = Object.fromEntries(["raw", "history", "roster", "settings", "environment", "queries", "db"].map((key) => [key, path.join(dir, key)]));
  fs.writeFileSync(files.raw, JSON.stringify({ now: Date.now() / 1000, ...raw }));
  fs.writeFileSync(files.environment, ENV);
  configure(files);
  const server = await startServer({
    T3X_TEST_USAGE_RAW: files.raw, T3X_HISTORY: files.history, T3X_HUB_ROSTER: files.roster,
    T3X_SETTINGS: files.settings, T3X_ENV_ID_FILE: files.environment, T3X_TEST_PROVIDER_QUERIES: files.queries,
    T3X_STATEV2: files.db,
  });
  t.after(() => server.child.kill());
  async function read(url) {
    const result = await get(url, { Origin: "t3code://app" }, "GET", server.port);
    assert.equal(result.status, 200);
    return JSON.parse(result.body);
  }
  return { files, read };
}

test("/state and the persisted roster only expose allowlisted hub fields", async (t) => {
  const checked = Date.now() / 1000;
  const accounts = [SECRET_PATH, SECRET_EMAIL].map((secret) => ({
    id: secret, label: secret, status: secret, error: secret, source: secret, room: secret,
    fable_room: secret, windows: [{ name: secret, used: 99 }], scoped: [{ model: secret, used: 99 }],
  }));
  accounts.unshift({ id: "ultra-2", label: "Ultra 2", windows: [{ name: "week", used: 14 }] });
  const raw = {
    claude: { windows: [], conserve: {
      hub_pool: 1, hub_week_used: 45, hub_fable_share: 12,
      hub: { with_room: ["Ultra 2", SECRET_PATH, SECRET_EMAIL, ["Ultra 2"]] },
    } },
    claude_hub: { accounts, checked_at: checked, age_min: SECRET_PATH, room: SECRET_EMAIL },
  };
  const live = await fixtureServer(t, raw);
  const state = await live.read("/state");
  for (const secret of [SECRET_PATH, SECRET_EMAIL]) assert.ok(!JSON.stringify(state).includes(secret));
  const { claude, claudeHub, labs } = state.usage;
  assert.deepEqual(claude.hubWithRoom, ["Ultra 2"]);
  assert.equal(claude.hubWithRoomUnmatched, true);
  assert.equal(claude.hubPool, true);
  assert.equal(claude.hubWeekUsed, 45);
  assert.equal(claude.hubFableShare, 12);
  assert.equal(claudeHub.ageMin, null);
  assert.equal(claudeHub.room, null);
  assert.deepEqual(claudeHub.roster, []);
  assert.deepEqual(labs[0].verdict.hubWithRoom, ["Ultra 2"]);
  assert.equal(labs[0].verdict.hubWithRoomUnmatched, true);
  for (const a of claudeHub.accounts.slice(1)) {
    assert.deepEqual([a.status, a.source, a.room, a.fableRoom, a.windows, a.scoped], [null, null, null, null, [], []]);
    assert.equal(Object.hasOwn(a, "error"), false);
  }
  const saved = fs.readFileSync(live.files.roster, "utf8");
  assert.deepEqual(JSON.parse(saved), { accounts: [
    { id: "ultra-2", label: "Ultra 2", direct: false },
    { id: "account-2", label: "Account 2", direct: false },
    { id: "account-3", label: "Account 3", direct: false },
  ] });
  for (const secret of [SECRET_PATH, SECRET_EMAIL]) assert.ok(!saved.includes(secret));
  for (const error of [SECRET_PATH, SECRET_EMAIL]) {
    const view = usageView({ ...raw, claude_hub: { ...raw.claude_hub, error } }, checked * 1000);
    assert.equal(view.claudeHub.offline, true);
    assert.equal(view.claudeHub.accounts[0].windows[0].live, false);
    assert.ok(!JSON.stringify(view).includes(error));
  }
  const ghost = usageView({ ...raw, claude: { windows: [], conserve: { hub: { with_room: ["Ultra 2", "GhostPlan"] } } } }, checked * 1000);
  assert.deepEqual(ghost.claude.hubWithRoom, ["Ultra 2"]);
  assert.equal(ghost.claude.hubWithRoomUnmatched, true);
  assert.ok(!JSON.stringify(ghost).includes("GhostPlan"));
});

test("roster reads are bounded and symlinks are neither read through nor replaced", async (t) => {
  const body = JSON.stringify({ accounts: [{ id: "prior", label: "Prior", direct: false }] });
  const offline = { claude_hub: { error: SECRET_PATH } };
  for (const size of [8192, 8193]) {
    const server = await fixtureServer(t, offline, ({ roster }) => fs.writeFileSync(roster, body.padEnd(size, " ")));
    const { usage } = await server.read("/state");
    assert.equal(usage.claudeHub.offline, true);
    assert.equal(usage.labs[0].id, size === 8192 ? "claude-prior" : "claude-hub");
    assert.equal(fs.statSync(server.files.roster).size, size, "offline never rewrites the roster");
  }
  const symlink = ({ roster }) => {
    fs.writeFileSync(`${roster}-target`, body);
    fs.symlinkSync(`${roster}-target`, roster);
  };
  const offlineLink = await fixtureServer(t, offline, symlink);
  assert.equal((await offlineLink.read("/state")).usage.labs[0].id, "claude-hub");
  const live = await fixtureServer(t, { claude_hub: { accounts: [{ id: "new", label: "New" }] } }, symlink);
  assert.equal((await live.read("/state")).usage.labs[0].id, "claude-new");
  assert.equal(fs.lstatSync(live.files.roster).isSymbolicLink(), true);
  assert.equal(fs.readFileSync(`${live.files.roster}-target`, "utf8"), body);
});

test("a live roster replaces the old file atomically only when the sanitized roster changes", async (t) => {
  const prior = JSON.stringify({ accounts: [{ id: "prior", label: "Prior", direct: false }] });
  const next = { accounts: [{ id: "ultra-2", label: "Ultra 2", direct: false }] };
  const raw = { claude_hub: { accounts: [{ ...next.accounts[0], status: "active", windows: [{ name: "week", used: 20 }] }] } };
  const changed = await fixtureServer(t, raw, ({ roster }) => fs.writeFileSync(roster, prior));
  const fd = fs.openSync(changed.files.roster, "r");
  try {
    const previous = fs.fstatSync(fd);
    await changed.read("/state");
    const st = fs.statSync(changed.files.roster);
    assert.notEqual(st.ino, previous.ino, "the file was replaced by rename");
    assert.equal(st.mode & 0o777, 0o600);
    assert.equal(fs.readFileSync(fd, "utf8"), prior, "an open reader still sees the complete old roster");
    assert.deepEqual(JSON.parse(fs.readFileSync(changed.files.roster, "utf8")), next);
    assert.ok(fs.readdirSync(path.dirname(changed.files.roster)).every((name) => !name.endsWith(".tmp")));
  } finally {
    fs.closeSync(fd);
  }
  const unchanged = await fixtureServer(t, raw, ({ roster }) => fs.writeFileSync(roster, JSON.stringify(next)));
  const ino = fs.statSync(unchanged.files.roster).ino;
  await unchanged.read("/state");
  assert.equal(fs.statSync(unchanged.files.roster).ino, ino);
});

test("/state looks up only local thread routes and prioritizes the current provider instance", async (t) => {
  const hubArgs = ["--settings", "/fixture/claude-hub/settings.json"];
  const server = await fixtureServer(t, {}, ({ settings, db: file }) => {
    fs.writeFileSync(settings, JSON.stringify({
      providerInstances: { claude_hub: { driver: "claudeAgent", launchArgs: hubArgs, homePath: SECRET_PATH } },
    }));
    const db = new DatabaseSync(file);
    try {
      db.exec(`CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT PRIMARY KEY, provider_instance_id TEXT, default_provider TEXT, payload_json TEXT);
        CREATE TABLE orchestration_v2_projection_provider_threads (thread_id TEXT, provider TEXT, provider_instance_id TEXT, updated_at TEXT, driver TEXT);
        INSERT INTO orchestration_v2_projection_threads VALUES
          ('switched', 'claude_hub', 'claudeAgent', '{"providerInstanceId":"claudeAgent"}'),
          ('mcp:directly', NULL, 'codex', '{"providerInstanceId":"claudeAgent"}'),
          ('default-only', NULL, 'claudeAgent', 'invalid JSON'),
          ('other-driver', 'claudeAgent', NULL, '{}');
        INSERT INTO orchestration_v2_projection_provider_threads VALUES
          ('switched', 'claudeAgent', 'claudeAgent', '2026-10-20', 'claudeAgent'),
          ('switched', 'claude_hub', 'claude_hub', '2026-10-19', 'claudeAgent'),
          ('mcp:directly', 'claudeAgent', 'claudeAgent', '2026-10-20', NULL),
          ('other-driver', 'codex', 'claudeAgent', '2026-10-20', 'codex');`);
    } finally {
      db.close();
    }
  });
  const state = (thread, env) => server.read(`/state?${new URLSearchParams({ thread, env })}`);
  const route = (s) => [s.claudeRoute, s.claudeRouteFor, s.claudeRouteEnv];
  assert.deepEqual(route(await state("directly", "remote-env")), ["hub", null, null]);
  assert.deepEqual(route(await state("directly", "")), ["hub", null, null]);
  assert.deepEqual(route(await state("mcp:", ENV)), ["hub", null, ENV]);
  assert.deepEqual(route(await state("a".repeat(301), ENV)), ["hub", null, ENV]);
  fs.writeFileSync(server.files.environment, "mcp:");
  assert.deepEqual(route(await state("directly", "mcp:")), ["hub", null, null]);
  assert.equal(fs.existsSync(server.files.queries), false, "remote, missing, overlong and empty normalized input never contacts SQLite");
  fs.writeFileSync(server.files.environment, `mcp:${ENV}`);

  const direct = await state("directly", ENV);
  assert.deepEqual(route(direct), ["direct", "directly", `mcp:${ENV}`]);
  assert.deepEqual(direct.claudeInstances, { known: true, anyEnabled: true, hasDirectEnabled: true, allHub: false });
  for (const secret of [SECRET_PATH, hubArgs[1], "claude_hub"]) assert.ok(!JSON.stringify(direct).includes(secret));
  assert.deepEqual(route(await state("switched", ENV)), ["hub", "switched", `mcp:${ENV}`]);
  assert.deepEqual(route(await state("default-only", ENV)), ["direct", "default-only", `mcp:${ENV}`]);
  assert.deepEqual(route(await state("other-driver", ENV)), ["hub", "other-driver", `mcp:${ENV}`]);
  assert.deepEqual(route(await state("unknown", ENV)), ["hub", "unknown", `mcp:${ENV}`]);
  assert.equal(fs.readFileSync(server.files.queries, "utf8"), "lookup\n".repeat(5));

  fs.writeFileSync(server.files.settings, JSON.stringify({
    providerInstances: { claudeAgent: { driver: "claudeAgent", launchArgs: hubArgs } },
  }));
  const later = new Date(Date.now() + 1_000);
  fs.utimesSync(server.files.settings, later, later);
  const reconfigured = await state("mcp:directly", ENV);
  assert.deepEqual(route(reconfigured), ["hub", "mcp:directly", `mcp:${ENV}`]);
  assert.deepEqual(reconfigured.claudeInstances, { known: true, anyEnabled: true, hasDirectEnabled: false, allHub: true });
});

test("/state keeps a hub route when settings become unreadable and uses the built-in direct route with valid settings", async (t) => {
  const server = await fixtureServer(t, {}, ({ settings, db: file }) => {
    fs.writeFileSync(settings, JSON.stringify({
      providerInstances: {
        claudeAgent: { driver: "claudeAgent", config: { launchArgs: "--settings /fixture/claude-hub/settings.json" } },
      },
    }));
    const db = new DatabaseSync(file);
    try {
      db.exec(`CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT, default_provider TEXT);
        INSERT INTO orchestration_v2_projection_threads VALUES ('hub-thread', 'claudeAgent');`);
    } finally {
      db.close();
    }
  });
  const state = () => server.read(`/state?thread=hub-thread&env=${ENV}`);
  const hub = await state();
  assert.equal(hub.claudeInstances.known, true);
  assert.equal(hub.claudeRoute, "hub");

  fs.writeFileSync(server.files.settings, "{");
  const later = new Date(Date.now() + 1_000);
  fs.utimesSync(server.files.settings, later, later);
  const corrupt = await state();
  assert.equal(corrupt.claudeInstances.known, false);
  assert.equal(corrupt.claudeRoute, "hub");

  fs.writeFileSync(server.files.settings, "{}");
  const valid = await state();
  assert.equal(valid.claudeInstances.known, true);
  assert.equal(valid.claudeRoute, "direct");
});

test("/state falls back to hub when settings lose read permission with unchanged mtime", {
  skip: !process.getuid || process.getuid() === 0 ? "requires an unprivileged POSIX user" : false,
}, async (t) => {
  const server = await fixtureServer(t, {}, ({ settings, db: file }) => {
    fs.writeFileSync(settings, "{}", { mode: 0o600 });
    const db = new DatabaseSync(file);
    try {
      db.exec(`CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT, default_provider TEXT);
        INSERT INTO orchestration_v2_projection_threads VALUES ('local-thread', 'claudeAgent');`);
    } finally {
      db.close();
    }
  });
  const state = async () => {
    const { claudeInstances, claudeRoute } = await server.read(`/state?thread=local-thread&env=${ENV}`);
    return [claudeInstances.known, claudeRoute];
  };
  assert.deepEqual(await state(), [true, "direct"]);

  const file = server.files.settings;
  const { mtimeMs } = fs.statSync(file);
  try {
    fs.chmodSync(file, 0o000);
    assert.equal(fs.statSync(file).mtimeMs, mtimeMs);
    assert.throws(() => fs.readFileSync(file), { code: "EACCES" });
    assert.deepEqual(await state(), [false, "hub"]);
  } finally {
    fs.chmodSync(file, 0o600);
  }
  assert.deepEqual(await state(), [true, "direct"]);
});

test("history logs direct-only hub windows and fresh per-account models with their own reset", async (t) => {
  const reset = Math.floor(Date.now() / 1000) + 60_000;
  const windows = [{ name: "week", used: 10, resets_at: reset }, { name: "5-hour", used: 12 }];
  const scoped = [{ model: "Fable", used: 40, resets_at: null }];
  const server = await fixtureServer(t, { claude_hub: { accounts: [
    { id: "ultra", label: "Ultra", direct: true, age_min: 3, usage_age_min: 4, windows, scoped },
    { id: "ultra-2", label: "Ultra 2", age_min: 2, usage_age_min: 1, windows, scoped },
    { id: "null-age", label: "Null age", age_min: 2, usage_age_min: null, windows, scoped },
    { id: "stale", label: "Stale", age_min: 16, usage_age_min: 16, windows, scoped },
  ] } });
  const { usage } = await server.read("/state");
  assert.equal(usage.claude.ok, false);
  const { samples } = await server.read("/history");
  assert.deepEqual(samples.map((s) => s.s).sort(), [
    "claude-null-age:long", "claude-null-age:short",
    "claude-ultra-2:long", "claude-ultra-2:scoped:fable", "claude-ultra-2:short",
    "claude:long", "claude:scoped:fable", "claude:short",
  ]);
  const sample = (s) => samples.find((entry) => entry.s === s);
  assert.equal(sample("claude:long").resetsAt, reset * 1000);
  assert.equal(sample("claude:scoped:fable").resetsAt, null);
  assert.equal(sample("claude-ultra-2:scoped:fable").resetsAt, null);
  assert.equal(sample("claude:scoped:fable").ts, Math.round(usage.claudeHub.accounts[0].usageDataAt));

  const unknown = await fixtureServer(t, { claude_hub: { accounts: [
    { id: "ultra", direct: true, age_min: 0, usage_age_min: null, windows, scoped },
  ] } });
  await unknown.read("/state");
  assert.deepEqual((await unknown.read("/history")).samples.map((s) => s.s).sort(), ["claude:long", "claude:short"]);
});

test("hub scoped history supplements missing direct models and preserves legacy fallback", async (t) => {
  const reset = Math.floor(Date.now() / 1000) + 60_000;
  const windows = [{ name: "week", used: 20, resets_at: reset, mins: 10080 }];
  const server = await fixtureServer(t, {
    claude: { age_min: 14, windows, scoped: [{ model: "Opus", used: 22 }] },
    claude_hub: { accounts: [{
      id: "ultra", direct: true, age_min: 1, usage_age_min: 1, windows,
      scoped: [{ model: "opus", used: 99 }, { model: "Fable", used: 40 }, { model: "fable", used: 90 }],
    }] },
  });
  await server.read("/state");
  const { samples } = await server.read("/history");
  assert.deepEqual(samples.map((s) => s.s).sort(), ["claude:long", "claude:scoped:fable", "claude:scoped:opus"]);
  const [opus, fable] = ["opus", "fable"].map((model) => samples.find((s) => s.s === `claude:scoped:${model}`));
  assert.deepEqual([opus.used, opus.resetsAt, opus.lengthSec], [22, reset * 1000, 604800]);
  assert.deepEqual([fable.used, fable.resetsAt], [40, null]);
  assert.equal(fable.ts - opus.ts, 13 * 60_000, "both readings retain their measurement timestamps");
});

test("/state names the build T3 runs from the keeper's record, and nothing else from it", async (t) => {
  const file = path.join(tmp, "keeper-state.json");
  const build = async (text) => {
    fs.writeFileSync(file, text);
    const server = await startServer({ T3X_KEEPER_STATE: file });
    t.after(() => server.child.kill());
    const body = (await get("/state", { Origin: "t3code://app" }, "GET", server.port)).body;
    assert.doesNotMatch(body, /PRIVATE/);
    return JSON.parse(body).t3Build;
  };
  const full = "0.1.18-nightly.20261222.6627";
  assert.deepEqual(await build(JSON.stringify({ build: full, status: "PRIVATE" })), { full, label: "6627" });
  assert.deepEqual(await Promise.all(["{broken", JSON.stringify({ build: "../PRIVATE" })].map(build)), [null, null]);
});

test("/font-catalog lists the families without URLs or hashes", async () => {
  const r = await get("/font-catalog", { Origin: "t3code://app" });
  const cat = JSON.parse(r.body);
  assert.equal(cat.families.length, 83);
  assert.doesNotMatch(r.body, /gstatic|sha256|githubusercontent/);
  assert.ok(cat.families.find((f) => f.name === "Noteworthy").local.length);
});

test("/font-about sends the records' public fields at the list's version, never sources", async () => {
  const r = await get("/font-about", { Origin: "t3code://app" });
  const about = JSON.parse(r.body);
  assert.equal(about.listVersion, 5);
  assert.equal(Object.keys(about.records).length, 83, "every list-5 family, the twelve thread-title faces included");
  assert.doesNotMatch(r.body, /"sources"|tech-mac\.json|\/Users\//);
  assert.equal(typeof about.records["Klee One"].desc, "string");
  const cat = JSON.parse((await get("/font-catalog", { Origin: "t3code://app" })).body);
  assert.equal(cat.listVersion, about.listVersion, "the records match the catalog's list");
});

test("diag is refused unless it comes from T3, and stores no free text", async () => {
  assert.equal((await get("/diag?cards=2&title=" + encodeURIComponent("SecretThreadTitle"), { Origin: "t3code://app" })).status, 204);
  const log = fs.readFileSync(path.join(tmp, "install", "diag.log"), "utf8");
  assert.match(log, /"cards":"2"/);
  assert.doesNotMatch(log, /Secret/);
  assert.ok(!log.includes(TOKEN), "the token is never written down");
});

test("a failed refresh is unavailable, only a different reply is changed", async () => {
  // Deliberately missing database on the first request. A fixture server can
  // never contact the installed event dispatcher, even when the reply matches.
  const data = path.join(tmp,"reading.sqlite");
  const fixture = path.join(tmp,"reading");
  fs.mkdirSync(fixture);
  fs.cpSync(path.join(install,"public"), path.join(fixture,"public"), {recursive:true});
  for (const f of ["settle.mjs","settle-core.mjs","settle-sql-worker.mjs","needs-core.mjs","fonts.json","font-about.json"])
    fs.copyFileSync(path.join(SRC,f), path.join(fixture,f));
  writeToken(fixture);
  fs.writeFileSync(path.join(fixture,"needs.mjs"),"export const createNeeds = () => ({tick:async()=>({ok:false,error:'timeout'})});"); // Done never waits for it
  const local = await startServer({T3X_DIR:fixture,T3X_STATEV2:data});
  const request=async (reply,extra="") => {
    const r=await get("/read-hold?tab=checking&thread=ready&action=done&reply="+reply+extra,
      {Origin:"t3code://app"},"GET",local.port);
    return [r.status, JSON.parse(r.body).error];
  };
  try {
    assert.deepEqual(await request("last"),[503,"unavailable"]);
    const db=new DatabaseSync(data);
    try {
      db.exec(`
        CREATE TABLE orchestration_v2_projection_threads(thread_id, updated_at, created_at, payload_json, archived_at, deleted_at);
        CREATE TABLE orchestration_v2_projection_messages(thread_id, message_id, role, run_id, created_at, payload_json, streaming);
        CREATE TABLE orchestration_v2_projection_runs(thread_id, ordinal, status, requested_at);
        CREATE TABLE orchestration_v2_projection_runtime_requests(thread_id, status);
        CREATE TABLE orchestration_events(sequence INTEGER PRIMARY KEY, aggregate_kind, stream_id, event_type, occurred_at, payload_json);
        INSERT INTO orchestration_v2_projection_threads VALUES ('ready',1,1,'{}',null,null);
        INSERT INTO orchestration_v2_projection_messages VALUES ('ready','last','assistant','run','2026-01-01','{}',0);
        INSERT INTO orchestration_v2_projection_runs VALUES ('ready',1,'completed','2026-01-01');
      `);
    } finally {db.close();}
    assert.deepEqual(await request("previous"),[409,"changed"]);
    assert.deepEqual(await request("last","&draft=ready"),[400,"draft"]);
    assert.deepEqual(await request("last"),[409,"deferred"]);
    const holds=JSON.parse(fs.readFileSync(path.join(fixture,"read-holds.json"),"utf8"));
    assert.deepEqual(holds.holds,{},"a failed dispatch rolls back its provisional Done");
    const fresh=async () => JSON.parse((await get("/settle?fresh=1",
      {Origin:"t3code://app"},"GET",local.port)).body);
    assert.equal((await fresh()).threads.ready.replyId,"last");
    const changed = new DatabaseSync(data);
    try { changed.exec("DELETE FROM orchestration_v2_projection_threads"); }
    finally { changed.close(); }
    assert.equal((await fresh()).threads.ready,undefined,"post-click check cannot reuse pre-click state");
    assert.deepEqual(await request("last"),[409,"missing"]);
  } finally {local.child.kill();}
});
