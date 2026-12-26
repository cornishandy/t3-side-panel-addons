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
  guard, usageView, labsFromView, indexHandoverState, chainView, normId, diagEntry,
} from "../lib.mjs";
import { writeAtomicPrivate } from "../private-file.mjs";
import { TOKEN, withToken, writeToken } from "./helpers/token.mjs";

const SRC = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "t3x-test-"));
const install = path.join(tmp, "install");
const fake = path.join(tmp, "lab-usage");
const ENV = "11111111-2222-4333-8444-555555555555";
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
  // Pre-indexed handover state matches raw chainView identically in O(1)
  const indexed = indexHandoverState(STATE);
  assert.deepEqual(chainView(indexed, "c0ffee00-0000-4000-8000-000000000002"), second);
  assert.deepEqual(chainView(indexed, "mcp:dcd3273e-870d-4000-8000-000000000001"), first);
  assert.deepEqual(chainView(indexed, "deadbeef-0000-4000-8000-000000000003"), solo);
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

test("window lookup rejects prototype names and non-string values", () => {
  const invalid = ["constructor", "__proto__", { toString: null }, ["Fable"], ["week"]];
  const view = usageView({
    ...RAW,
    claude: { ...RAW.claude, windows: invalid.map((name) => ({ name, used: 4 })) },
  }, RAW.now * 1000);
  assert.deepEqual(view.claude.windows.map((w) => w.id), ["Claude-constructor", "Claude-__proto__", "Claude-window", "Claude-window", "Claude-window"]);
});

test("diag keeps only allowlisted keys with valid values: counts, flags, fixed words", () => {
  const out = diagEntry(new URLSearchParams({
    cards: "4", route: "thread", local: "true", "f.header": "on", cardH: "89|68", marker: "bar", usageAgeS: "none",
    title: "PrivateTitle", path: "/fixture/private.md", count: "2", "f.other": "on", errors: "-1", chain: "yes", v: "diag2", curW: "600px",
  }));
  assert.deepEqual(out, { cards: "4", route: "thread", local: "true", "f.header": "on", cardH: "89|68", marker: "bar", usageAgeS: "none" });
  assert.deepEqual(diagEntry(new URLSearchParams("cards=1&cards=2")), { cards: "1" });
  assert.deepEqual(diagEntry(new URLSearchParams("fh=false&fb=true&fm=true&fm=yes")), { fh: "false", fb: "true", fm: "true" });
  // Silent selector-drift & worker-timing canaries accept numeric/fixed-word values and drop free text
  assert.deepEqual(diagEntry(new URLSearchParams({
    cUsage: "1", cMermaid: "ok", cQuestions: "missing", cOutline: "0", cHead: "off",
    wSettleMs: "22", wTimesMs: "14", wNeedsErr: "timeout",
  })), {
    cUsage: "1", cMermaid: "ok", cQuestions: "missing", cOutline: "0", cHead: "off",
    wSettleMs: "22", wTimesMs: "14", wNeedsErr: "timeout",
  });
  assert.deepEqual(diagEntry(new URLSearchParams({
    cUsage: "secret title", cMermaid: "/Users/me", wSettleMs: "-5", wTimesMs: "12ms", wNeedsErr: "free text",
  })), {});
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
  for (const f of ["server.mjs", "lib.mjs", "history.mjs", "sql-worker-host.mjs", "burn.mjs", "burn-core.mjs", "burn-sql-worker.mjs", "fonts.json", "payload.mjs", "private-file.mjs"]) fs.copyFileSync(path.join(SRC, f), path.join(dir, f));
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
  for (const f of ["sql-worker-host.mjs","private-file.mjs","settle.mjs","settle-core.mjs","settle-sql-worker.mjs","needs-core.mjs","fonts.json","font-about.json"])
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

test("usageView preserves an independent Fable reset timestamp from scoped or conserve.fable_reset", () => {
  const now = Date.parse("2026-12-25T15:00:00Z");
  const fromScoped = usageView({
    now: now / 1000,
    claude: { windows: [], scoped: [{ model: "Fable", used: 91, resets_at: 1798491600 }], conserve: {} },
  }, now);
  assert.deepEqual(fromScoped.claude.scoped, [{ model: "Fable", usedPct: 91, resetsAt: 1798491600 * 1000 }]);
  const fromConserve = usageView({
    now: now / 1000,
    claude: { windows: [], scoped: [{ model: "Fable", used: 91 }], conserve: { fable_reset: 1798491600 } },
  }, now);
  assert.deepEqual(fromConserve.claude.scoped, [{ model: "Fable", usedPct: 91, resetsAt: 1798491600 * 1000 }]);
});

test("/grouping shim, /thread-times, and snapshot endpoints serve weak ETags and 304 Not Modified", async (t) => {
  const dir = path.join(tmp, "etag-srv");
  fs.mkdirSync(path.join(dir, "public"), { recursive: true });
  fs.mkdirSync(path.join(dir, "fonts"), { recursive: true });
  for (const f of [
    "server.mjs", "lib.mjs", "history.mjs", "sql-worker-host.mjs", "burn.mjs", "burn-core.mjs", "burn-sql-worker.mjs",
    "thread-times.mjs", "thread-times-sql-worker.mjs", "settle.mjs", "settle-core.mjs", "settle-sql-worker.mjs",
    "needs.mjs", "needs-core.mjs", "needs-sql-worker.mjs", "fonts.json", "font-about.json", "payload.mjs", "private-file.mjs",
  ]) {
    fs.copyFileSync(path.join(SRC, f), path.join(dir, f));
  }
  fs.writeFileSync(path.join(dir, "public/extras.js"), "void 0;");
  fs.writeFileSync(path.join(dir, "public/extras.css"), "html{}");
  writeToken(dir);
  const dbPath = path.join(tmp, "etag.sqlite");
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
      CREATE TABLE orchestration_v2_projection_threads (
        thread_id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        archived_at TEXT, deleted_at TEXT, payload_json TEXT NOT NULL
      );
      CREATE TABLE orchestration_v2_projection_messages (
        message_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, role TEXT NOT NULL,
        run_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, payload_json TEXT NOT NULL, streaming INTEGER DEFAULT 0
      );
      CREATE TABLE orchestration_v2_projection_runs (thread_id TEXT, ordinal INTEGER, status TEXT, requested_at TEXT);
      CREATE TABLE orchestration_v2_projection_runtime_requests (thread_id TEXT, status TEXT);
      CREATE TABLE orchestration_events (sequence INTEGER PRIMARY KEY, aggregate_kind TEXT, stream_id TEXT, event_type TEXT, occurred_at TEXT, payload_json TEXT);
    `);
    db.prepare("INSERT INTO orchestration_v2_projection_threads VALUES (?, ?, ?, ?, ?, ?)").run(
      "t-shim", "2026-12-10T10:00:00.000Z", "2026-12-13T05:00:00.000Z", null, null,
      JSON.stringify({ title: "PRIVATE TITLE", settledAt: "2026-12-13T04:50:00.000Z", snoozedUntil: "2026-12-14T05:00:00.000Z" }),
    );
    db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(
      "m-u1", "t-shim", "user", "r1", "2026-12-13T04:00:00.000Z", "2026-12-13T04:00:00.000Z", JSON.stringify({ text: "PRIVATE BODY" }), 0,
    );
    db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(
      "m-a1", "t-shim", "assistant", "r1", "2026-12-13T04:05:00.000Z", "2026-12-13T04:05:00.000Z", JSON.stringify({ text: "PRIVATE REPLY" }), 0,
    );
    db.prepare("INSERT INTO orchestration_v2_projection_runs VALUES (?, ?, ?, ?)").run("t-shim", 1, "completed", "2026-12-13T04:00:00.000Z");
  } finally {
    db.close();
  }

  // Also pre-seed an oversized >256KB server.log to verify startup rotation!
  const srvLog = path.join(dir, "server.log");
  fs.writeFileSync(srvLog, "X".repeat(260 * 1024), { mode: 0o644 });

  const srv = await startServer({ T3X_DIR: dir, T3X_STATEV2: dbPath });
  t.after(() => srv.child.kill());

  // Verify startup server.log rotation to server.log.1 with mode 0600
  const rotated = `${srvLog}.1`;
  assert.equal(fs.existsSync(rotated), true, "oversized server.log should rotate to server.log.1");
  assert.equal(fs.lstatSync(rotated).mode & 0o777, 0o600);
  assert.equal(fs.statSync(rotated).size, 260 * 1024);
  assert.equal(fs.lstatSync(srvLog).mode & 0o777, 0o600);
  assert.equal(fs.statSync(srvLog).size, 0);

  // Verify symlink server.log is refused (O_NOFOLLOW) and target stays untouched
  const symDir = path.join(tmp, "rot-sym");
  fs.mkdirSync(symDir, { recursive: true });
  const symTarget = path.join(symDir, "target.log");
  fs.writeFileSync(symTarget, "Y".repeat(260 * 1024), { mode: 0o644 });
  const symLog = path.join(symDir, "server.log");
  fs.symlinkSync(symTarget, symLog);
  const { rotateServerLog } = await import("../server.mjs");
  assert.equal(rotateServerLog(symLog), false);
  assert.equal(fs.existsSync(`${symLog}.1`), false);
  assert.equal(fs.statSync(symTarget).size, 260 * 1024);
  assert.equal(fs.lstatSync(symTarget).mode & 0o777, 0o644);

  // /grouping auth & compatibility shim backed by thread-times
  assert.equal((await bare("/grouping", { Origin: "t3code://app" }, "GET", srv.port)).status, 403);
  const g1 = await get("/grouping", { Origin: "t3code://app" }, "GET", srv.port);
  assert.equal(g1.status, 200);
  assert.match(g1.headers.etag || "", /^W\/"[0-9a-f]+-[0-9a-f]{16}"$/);
  assert.doesNotMatch(g1.body, /PRIVATE/);
  const gj = JSON.parse(g1.body);
  assert.equal(gj.ok, true);
  assert.equal(gj.localEnvironmentId, ENV);
  assert.deepEqual(gj.threads, [{
    id: "t-shim",
    ageAt: Date.parse("2026-12-13T04:00:00.000Z"),
    settledAt: Date.parse("2026-12-13T04:50:00.000Z"),
    snoozedUntil: Date.parse("2026-12-14T05:00:00.000Z"),
  }]);

  // Every snapshot endpoint answers with weak ETag and 304 Not Modified on matching If-None-Match
  for (const route of ["/grouping", "/thread-times", "/settle", "/burn", "/needs", "/history"]) {
    const r1 = await get(route, { Origin: "t3code://app" }, "GET", srv.port);
    assert.equal(r1.status, 200, route);
    assert.match(r1.headers.etag || "", /^W\/"[0-9a-f]+-[0-9a-f]{16}"$/, `${route} should return weak ETag`);
    const r304 = await get(route, { Origin: "t3code://app", "If-None-Match": r1.headers.etag }, "GET", srv.port);
    assert.equal(r304.status, 304, `${route} should return 304 on matching ETag`);
    assert.equal(r304.body, "", `${route} 304 has empty body`);
    assert.equal(r304.headers.etag, r1.headers.etag);
  }
});

test("writeAtomicPrivate writes mode 0600 atomically with no leftover temp files", () => {
  const dir = path.join(tmp, "atomic-test");
  const target = path.join(dir, "secret.json");
  writeAtomicPrivate(target, '{"ok":true}\n', { mkdir: true });
  assert.equal(fs.readFileSync(target, "utf8"), '{"ok":true}\n');
  assert.equal(fs.lstatSync(target).mode & 0o777, 0o600);
  writeAtomicPrivate(target, '{"ok":2}\n');
  assert.equal(fs.readFileSync(target, "utf8"), '{"ok":2}\n');
  assert.deepEqual(fs.readdirSync(dir), ["secret.json"]);
});

test("/state includes current bundle version and public/active.json serves atomic immutable releases", async (t) => {
  const dir = path.join(tmp, "active-release-srv");
  const rel1 = path.join(dir, "public/releases/v1-aaaa");
  const rel2 = path.join(dir, "public/releases/v2-bbbb");
  fs.mkdirSync(rel1, { recursive: true });
  fs.mkdirSync(rel2, { recursive: true });
  fs.mkdirSync(path.join(dir, "fonts"), { recursive: true });
  for (const f of [
    "server.mjs", "lib.mjs", "history.mjs", "sql-worker-host.mjs", "burn.mjs", "burn-core.mjs", "burn-sql-worker.mjs",
    "thread-times.mjs", "thread-times-sql-worker.mjs", "settle.mjs", "settle-core.mjs", "settle-sql-worker.mjs",
    "needs.mjs", "needs-core.mjs", "needs-sql-worker.mjs", "fonts.json", "font-about.json", "payload.mjs", "private-file.mjs",
  ]) {
    fs.copyFileSync(path.join(SRC, f), path.join(dir, f));
  }
  // Top-level files intentionally stale/mismatched to prove active.json release dir wins.
  fs.writeFileSync(path.join(dir, "public/extras.js"), "/* stale top-level */");
  fs.writeFileSync(path.join(dir, "public/extras.css"), "/* stale */");
  fs.writeFileSync(path.join(dir, "public/extras.sig"), "STALE_SIG\n");
  fs.writeFileSync(path.join(rel1, "extras.js"), "window.__rel = 1;");
  fs.writeFileSync(path.join(rel1, "extras.css"), "html { --v: 1; }");
  fs.writeFileSync(path.join(rel1, "extras.sig"), "SIG_V1\n");
  fs.writeFileSync(path.join(rel2, "extras.js"), "window.__rel = 2;");
  fs.writeFileSync(path.join(rel2, "extras.css"), "html { --v: 2; }");
  fs.writeFileSync(path.join(rel2, "extras.sig"), "SIG_V2\n");
  writeAtomicPrivate(path.join(dir, "public/active.json"), JSON.stringify({ dir: "releases/v1-aaaa" }) + "\n");
  writeToken(dir);

  const srv = await startServer({ T3X_DIR: dir });
  t.after(() => srv.child.kill());

  const ver1 = (await get("/version", { Origin: "t3code://app" }, "GET", srv.port)).body.trim();
  const st1 = JSON.parse((await get("/state", { Origin: "t3code://app" }, "GET", srv.port)).body);
  assert.equal(st1.version, ver1, "/state includes matching bundle version for automatic /diag check-in");
  assert.equal((await get("/extras.js", { Origin: "t3code://app" }, "GET", srv.port)).body, "window.__rel = 1;");
  assert.equal((await get("/extras.sig", { Origin: "t3code://app" }, "GET", srv.port)).body, "SIG_V1\n");

  // Atomically flip active.json to rel2 and verify currentFiles() switches cleanly after the 1 s stat interval.
  writeAtomicPrivate(path.join(dir, "public/active.json"), JSON.stringify({ dir: "releases/v2-bbbb" }) + "\n");
  await new Promise((r) => setTimeout(r, 1150));
  const ver2 = (await get("/version", { Origin: "t3code://app" }, "GET", srv.port)).body.trim();
  assert.notEqual(ver2, ver1);
  assert.equal((await get("/extras.js", { Origin: "t3code://app" }, "GET", srv.port)).body, "window.__rel = 2;");
  assert.equal((await get("/extras.sig", { Origin: "t3code://app" }, "GET", srv.port)).body, "SIG_V2\n");
  const st2 = JSON.parse((await get("/state", { Origin: "t3code://app" }, "GET", srv.port)).body);
  assert.equal(st2.version, ver2);
});
