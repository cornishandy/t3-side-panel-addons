import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { grokView, grokLabsFromView, antigravityView, antigravityLabsFromView } from "../lib.mjs";
import { withToken, writeToken } from "./helpers/token.mjs";

const SRC = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const extrasSource = fs.readFileSync(path.join(SRC, "public/extras.js"), "utf8");
const box = { window: { __T3X_TEST__: {} } };
vm.runInNewContext(extrasSource, box);
const C = box.window.__T3X_TEST__.core;

const NOW = 1796177548000;
const ENV_ID = "11111111-2222-4333-8444-555555555555";
const GROK_RAW = {
  now: NOW / 1000,
  checked_at: NOW / 1000,
  grok: {
    checked_at: NOW / 1000,
    age_min: 0,
    windows: [
      { name: "week", used: 1.0, mins: 10080, resets_at: 1796512603.995 },
    ],
  },
  error: null,
};
const AG_RAW = {
  now: NOW / 1000,
  checked_at: NOW / 1000,
  gemini: {
    checked_at: NOW / 1000,
    age_min: 0,
    windows: [
      { name: "week", used: 4.16, mins: 10080, resets_at: 1796711406 },
      { name: "5-hour", used: 4.0, mins: 300, resets_at: 1796178606 },
    ],
  },
  agclaude: {
    checked_at: NOW / 1000,
    age_min: 0,
    windows: [
      { name: "week", used: 100.0, mins: 10080, resets_at: 1796317738 },
    ],
  },
  error: null,
};
const LU_RAW = {
  now: NOW / 1000,
  claude: {
    age_min: 1,
    windows: [{ name: "week", used: 50, mins: 10080, resets_at: 1796590800, projection: 80 }],
    scoped: [{ model: "Fable", used: 20 }],
    conserve: { tier: 0, tier_name: "T0 Normal", fable_stop: 90, stops: [] },
  },
  codex: {
    windows: [{ name: "weekly", used: 31, mins: 10080, resets_at: 1796687664, projection: 90 }],
    gate: { action: "GO", reason: "69% left" },
    allowed: true,
  },
};

test("grokView and grokLabsFromView map weekly, monthly, quota fallback, and disabled", () => {
  const view = grokView(GROK_RAW, NOW);
  assert.equal(view.disabled, false);
  assert.equal(view.grok.ok, true);
  const labs = grokLabsFromView(view);
  assert.equal(labs.length, 1);
  assert.equal(labs[0].id, "grok");
  assert.equal(labs[0].source, "grok-usage");
  assert.equal(labs[0].hasMeter, true);
  assert.deepEqual(labs[0].windows.map((w) => [w.id, w.role, w.kind, w.lengthSec, w.assumeLength]), [
    ["grwk", "long", "weekly", 604800, false],
  ]);

  // Missing mins on weekly/monthly sets assumeLength: true
  const noMins = grokLabsFromView(grokView({
    checked_at: NOW / 1000,
    grok: { checked_at: NOW / 1000, windows: [{ name: "month", used: 12.5, mins: null, resets_at: 1796900000 }] },
  }, NOW));
  assert.equal(noMins.length, 1);
  assert.deepEqual(noMins[0].windows.map((w) => [w.id, w.role, w.kind, w.lengthSec, w.assumeLength]), [
    ["grmo", "long", "monthly", null, true],
  ]);

  // Quota fallback acts as long only when week/month is absent
  const quotaOnly = grokLabsFromView(grokView({
    checked_at: NOW / 1000,
    grok: { checked_at: NOW / 1000, windows: [{ name: "quota", used: 42, mins: null, resets_at: null }] },
  }, NOW));
  assert.equal(quotaOnly.length, 1);
  assert.equal(quotaOnly[0].windows[0].role, "long");
  assert.equal(quotaOnly[0].windows[0].kind, "other");
  assert.equal(quotaOnly[0].windows[0].assumeLength, false);

  // Disabled returns no labs
  assert.deepEqual(grokLabsFromView(grokView({ disabled: true, grok: GROK_RAW.grok }, NOW)), []);
});

test("extras.js requires positive retirement for grok-usage and keeps T3 authoritative", () => {
  const grokLabs = grokLabsFromView(grokView(GROK_RAW, NOW));
  const agLabs = antigravityLabsFromView(antigravityView(AG_RAW, NOW));
  const claudeLab = {
    id: "claude", name: "Claude", colour: "#d97757", source: "lab-usage", live: true, fetchedAt: NOW, hasMeter: true,
    windows: [{ id: "cwk", role: "long", kind: "weekly", usedPct: 30, resetsAt: NOW + 86400000, lengthSec: 604800, fetchedAt: NOW, live: true }],
  };
  const project = (providers) => C.labsFromT3(C.projectT3Config({
    schemaVersion: 1,
    environmentId: ENV_ID,
    config: { providers },
  }, ENV_ID), NOW);

  // 1. Retired legacy grok provider (Nightly 5580 exact notice or standalone affirmative clause) -> admits grok-usage
  for (const retiredMsg of [
    "The legacy Grok Build ACP integration was retired. You can read existing threads and start new work with Grok Build.",
    "The legacy Grok Build ACP integration was retired.",
  ]) {
    for (const status of ["disabled", "error"]) {
      const retiredProj = C.projectT3Config({
        schemaVersion: 1,
        environmentId: ENV_ID,
        config: { providers: [{ instanceId: "grok", driver: "grok", enabled: false, status, message: retiredMsg }] },
      }, ENV_ID);
      assert.equal(retiredProj.providers[0].retired, true, `${status}: ${retiredMsg}`);
      const retiredMerged = C.mergeLabs(C.labsFromT3(retiredProj, NOW), grokLabs);
      assert.equal(retiredMerged.find((l) => l.id === "grok").hasMeter, true, `${status}: ${retiredMsg}`);
    }
  }
  const retiredT3 = project([
    { instanceId: "antigravity", driver: "antigravity", enabled: true },
    {
      instanceId: "grok",
      driver: "grok",
      enabled: false,
      status: "disabled",
      message: "The legacy Grok Build ACP integration was retired. You can read existing threads and start new work with Grok Build.",
    },
  ]);
  const mergedRetired = C.mergeLabs(retiredT3, [claudeLab, ...agLabs, ...grokLabs]);
  const vsRetired = C.views(mergedRetired, NOW, { labUsage: null, antigravity: null, grok: null, t3: null });
  const grokRetired = vsRetired.find((v) => v.id === "grok");
  assert.equal(grokRetired.hasData, true);
  assert.equal(grokRetired.source, "grok-usage");
  assert.equal(grokRetired.lp.left, 99);
  assert.equal(grokRetired.stale, false);

  // 2. Explicitly disabled grok (ordinary, unrelated-endpoint, or negated retirement wording) -> stays hidden
  for (const msg of [
    "Grok is disabled in T3 Code settings.",
    "Grok has not been retired.",
    "The legacy Grok integration has not been retired.",
    "The legacy Grok Build ACP integration has not been retired.",
    "Grok is disabled in settings (not retired).",
    "Grok is disabled in settings. The legacy quota endpoint was retired.",
    "The legacy Grok Build ACP integration was retired? It has not been retired. Grok is disabled in settings.",
    "The legacy Grok Build ACP integration was retired!? It has not been retired. Grok is disabled in settings.",
    "The legacy Grok Build ACP integration was retired...? It has not been retired. Grok is disabled in settings.",
    "The legacy Grok Build ACP integration was retired. Authentication failed.",
    "The legacy Grok Build ACP integration was retired. Is the account unauthorized?",
    "The legacy Grok Build ACP integration was retired. You can read existing threads and start new work with Grok Build. Authentication failed.",
    "Grok Build is disabled until you sign in. Legacy retirement notice dismissed.",
  ]) {
    for (const status of ["disabled", "error"]) {
      const disabledProj = C.projectT3Config({
        schemaVersion: 1,
        environmentId: ENV_ID,
        config: { providers: [{ instanceId: "grok", driver: "grok", enabled: false, status, message: msg }] },
      }, ENV_ID);
      assert.equal(disabledProj.providers[0].retired, false, `${status}: ${msg}`);
      const grokDisabled = C.mergeLabs(C.labsFromT3(disabledProj, NOW), grokLabs).find((l) => l.id === "grok");
      assert.equal(grokDisabled.hasMeter, false, `${status}: ${msg}`);
      assert.equal(grokDisabled.showUnknown, false, `${status}: ${msg}`);
    }
  }

  // 3. Missing grok provider in T3 config -> grok-usage NOT admitted
  const missingT3 = project([{ instanceId: "codex", driver: "codex", enabled: true }]);
  const grokMissing = C.mergeLabs(missingT3, grokLabs).find((l) => l.id === "grok");
  assert.equal(grokMissing.hasMeter, false);
  assert.equal(grokMissing.showUnknown, false);

  // 4. Enabled grok without limits -> grok-usage NOT admitted; stays T3 unavailable
  const enabledNoLimitsT3 = project([{ instanceId: "grok", driver: "grok", enabled: true, usageLimits: { checkedAt: new Date(NOW).toISOString(), windows: [], unavailable: { reason: "probeFailed" } } }]);
  const grokEnabledNoLim = C.mergeLabs(enabledNoLimitsT3, grokLabs).find((l) => l.id === "grok");
  assert.equal(grokEnabledNoLim.hasMeter, false);
  assert.equal(grokEnabledNoLim.showUnknown, true);
  assert.equal(grokEnabledNoLim.source, "t3");

  // 5. Native T3 meter present -> T3 stays authoritative over grok-usage
  const nativeT3 = project([{
    instanceId: "grok",
    driver: "grok",
    enabled: true,
    usageLimits: {
      checkedAt: new Date(NOW).toISOString(),
      windows: [{ id: "subscription", kind: "weekly", label: "Weekly", usedPercent: 25, resetsAt: new Date(NOW + 86400000).toISOString(), windowDurationMins: 10080 }],
    },
  }]);
  const grokNative = C.views(C.mergeLabs(nativeT3, grokLabs), NOW, { labUsage: null, antigravity: null, grok: null, t3: null }).find((v) => v.id === "grok");
  assert.equal(grokNative.hasData, true);
  assert.equal(grokNative.source, "t3");
  assert.equal(grokNative.lp.left, 75);

  // 6. Failure isolation across lab-usage, antigravity-usage, and grok-usage
  const vsGrokFailed = C.views(mergedRetired, NOW, { labUsage: null, antigravity: null, grok: NOW - 500, t3: null });
  assert.equal(vsGrokFailed.find((v) => v.id === "grok").stale, true);
  assert.equal(vsGrokFailed.find((v) => v.id === "gemini").stale, false);
  assert.equal(vsGrokFailed.find((v) => v.id === "claude").stale, false);

  const vsLuFailed = C.views(mergedRetired, NOW, { labUsage: NOW - 500, antigravity: null, grok: null, t3: null });
  assert.equal(vsLuFailed.find((v) => v.id === "claude").stale, true);
  assert.equal(vsLuFailed.find((v) => v.id === "gemini").stale, false);
  assert.equal(vsLuFailed.find((v) => v.id === "grok").stale, false);

  const vsAgFailed = C.views(mergedRetired, NOW, { labUsage: null, antigravity: NOW - 500, grok: null, t3: null });
  assert.equal(vsAgFailed.find((v) => v.id === "gemini").stale, true);
  assert.equal(vsAgFailed.find((v) => v.id === "agclaude").stale, true);
  assert.equal(vsAgFailed.find((v) => v.id === "grok").stale, false);
  assert.equal(vsAgFailed.find((v) => v.id === "claude").stale, false);

  // 7. toolGates + labsForMerge + grokFailure isolate grok-usage cleanly
  const stateGrokOnly = {
    tools: { labUsage: false, handover: false, antigravityUsage: false, grokUsage: true },
    usage: { labs: [claudeLab, ...agLabs, ...grokLabs], grokFetchedAt: NOW, grokFailedAt: null },
  };
  assert.deepEqual(C.labsForMerge(stateGrokOnly).map((l) => l.id), ["grok"]);
  assert.equal(C.grokFailure(stateGrokOnly, null), null);
  assert.equal(C.grokFailure({ ...stateGrokOnly, usage: { ...stateGrokOnly.usage, grokFailedAt: NOW + 1 } }, null), NOW + 1);
  assert.equal(C.grokFailure({ ...stateGrokOnly, tools: { ...stateGrokOnly.tools, grokUsage: false }, usage: { ...stateGrokOnly.usage, grokFailedAt: NOW + 1 } }, null), null);
});

// ---------- live server integration: failure isolation, exit-1-with-JSON, 401 floor, disabled clear, removal ----------

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "t3x-grok-test-"));
process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true }));

function startServer({ floorMs = 30_000, hasLu = true, hasAg = true, hasGrok = true, env = {} } = {}) {
  const dir = path.join(tmp, `srv-${Math.random().toString(36).slice(2, 8)}`);
  fs.mkdirSync(path.join(dir, "public"), { recursive: true });
  fs.mkdirSync(path.join(dir, "fonts"));
  for (const f of ["server.mjs", "lib.mjs", "history.mjs", "sql-worker-host.mjs", "burn.mjs", "burn-core.mjs", "burn-sql-worker.mjs", "fonts.json", "payload.mjs", "private-file.mjs"]) {
    fs.copyFileSync(path.join(SRC, f), path.join(dir, f));
  }
  fs.writeFileSync(path.join(dir, "public/extras.js"), "void 0;");
  fs.writeFileSync(path.join(dir, "public/extras.css"), "html{}");
  const home = path.join(dir, "home");
  fs.mkdirSync(home);

  const nowSec = Date.now() / 1000;
  const files = {
    luJson: path.join(dir, "lu.json"),
    agJson: path.join(dir, "ag.json"),
    grokJson: path.join(dir, "grok.json"),
    luExit: path.join(dir, "lu.exit"),
    agExit: path.join(dir, "ag.exit"),
    grokExit: path.join(dir, "grok.exit"),
    luRuns: path.join(dir, "lu.runs"),
    agRuns: path.join(dir, "ag.runs"),
    grokRuns: path.join(dir, "grok.runs"),
    luBin: path.join(dir, "lab-usage"),
    agBin: path.join(dir, "antigravity-usage"),
    grokBin: path.join(dir, "grok-usage"),
  };

  fs.writeFileSync(files.luJson, JSON.stringify({ ...LU_RAW, now: nowSec }));
  fs.writeFileSync(files.agJson, JSON.stringify({
    ...AG_RAW, now: nowSec, checked_at: nowSec,
    gemini: { ...AG_RAW.gemini, checked_at: nowSec },
    agclaude: { ...AG_RAW.agclaude, checked_at: nowSec },
  }));
  fs.writeFileSync(files.grokJson, JSON.stringify({
    ...GROK_RAW, now: nowSec, checked_at: nowSec,
    grok: { ...GROK_RAW.grok, checked_at: nowSec },
  }));
  fs.writeFileSync(files.luExit, "0");
  fs.writeFileSync(files.agExit, "0");
  fs.writeFileSync(files.grokExit, "0");

  const mkHelper = (bin, jsonFile, exitFile, runFile) => {
    fs.writeFileSync(bin, `#!/bin/sh
[ "$1 $2" = "--json --read-only" ] || exit 9
echo run >> ${JSON.stringify(runFile)}
cat ${JSON.stringify(jsonFile)}
exit "$(cat ${JSON.stringify(exitFile)})"
`, { mode: 0o755 });
  };
  if (hasLu) mkHelper(files.luBin, files.luJson, files.luExit, files.luRuns);
  if (hasAg) mkHelper(files.agBin, files.agJson, files.agExit, files.agRuns);
  if (hasGrok) mkHelper(files.grokBin, files.grokJson, files.grokExit, files.grokRuns);

  fs.writeFileSync(path.join(dir, "env-id"), `${ENV_ID}\n`);
  writeToken(dir);
  const port = 18000 + Math.floor(Math.random() * 2000);
  const child = spawn(process.execPath, [path.join(dir, "server.mjs")], {
    env: {
      ...process.env,
      T3X_PORT: String(port),
      T3X_FRESH_FLOOR_MS: String(floorMs),
      T3X_LAB_USAGE: files.luBin,
      T3X_ANTIGRAVITY_USAGE: files.agBin,
      T3X_GROK_USAGE: files.grokBin,
      T3X_HANDOVER_BIN: path.join(dir, "no-handover"),
      T3X_ENV_ID_FILE: path.join(dir, "env-id"),
      T3X_HOME: home,
      T3X_STATEV2: path.join(home, "no-statev2.sqlite"),
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  const get = (p, headers = {}) => new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: withToken(p), method: "GET", headers: { Host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let body = "";
      res.on("data", (d) => (body += d));
      res.on("end", () => resolve({ status: res.statusCode, body }));
    });
    req.on("error", reject);
    req.end();
  });

  const runs = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim().split("\n").filter(Boolean).length : 0);

  return new Promise((resolve, reject) => {
    child.stdout.on("data", (d) => String(d).includes("listening") && resolve({ child, get, files, runs }));
    child.on("exit", (code) => reject(new Error(`server exited ${code}`)));
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("/state isolates failures across lab-usage, antigravity-usage, and grok-usage, rejects exit-1 JSON, clears on disabled, and logs history", async (t) => {
  const srv = await startServer({ floorMs: 120 });
  t.after(() => srv.child.kill());

  // 1. Initial load: all 3 sources succeed and log history
  const s1Res = await srv.get("/state", { Origin: "t3code://app" });
  assert.equal(s1Res.status, 200);
  const s1 = JSON.parse(s1Res.body);
  assert.deepEqual(s1.tools, { labUsage: true, handover: false, antigravityUsage: true, grokUsage: true });
  assert.deepEqual(s1.usage.labs.map((l) => l.id).sort(), ["agclaude", "claude", "codex", "gemini", "grok"]);
  assert.equal(s1.usage.error, null);
  assert.equal(s1.usage.antigravityError, null);
  assert.equal(s1.usage.grokError, null);
  const tLu = s1.usage.fetchedAt;
  const tAg = s1.usage.antigravityFetchedAt;
  const tGrok = s1.usage.grokFetchedAt;
  assert.ok(tLu && tAg && tGrok);

  const hist = JSON.parse((await srv.get("/history", { Origin: "t3code://app" })).body);
  assert.ok(hist.samples.some((x) => x.s === "grok:long"), "grok:long logged to history");

  // 2. Grok exits 1 EVEN WITH valid JSON -> marked failed, previous Grok view kept, others unaffected
  await sleep(160);
  fs.writeFileSync(srv.files.grokExit, "1");
  const s2Res = await srv.get("/state?fresh=1", { Origin: "t3code://app" });
  assert.equal(s2Res.status, 200);
  const s2 = JSON.parse(s2Res.body);
  assert.equal(s2.usage.grokFetchedAt, tGrok, "exit-1 JSON must not advance grokFetchedAt");
  assert.ok(s2.usage.grokFailedAt >= tGrok, "grokFailedAt set on exit 1");
  assert.ok(s2.usage.grokError, "grokError set on exit 1");
  assert.equal(s2.usage.error, null);
  assert.equal(s2.usage.antigravityError, null);
  assert.ok(s2.usage.fetchedAt > tLu, "lab-usage refreshed cleanly");
  assert.ok(s2.usage.antigravityFetchedAt > tAg, "antigravity-usage refreshed cleanly");
  assert.ok(s2.usage.labs.some((l) => l.id === "grok"), "cached grok lab kept for stale display");

  // 3. Antigravity exits 1 with valid JSON -> only antigravity fails; lab-usage & grok stay isolated
  await sleep(160);
  fs.writeFileSync(srv.files.grokExit, "0");
  fs.writeFileSync(srv.files.agExit, "1");
  const s3 = JSON.parse((await srv.get("/state?fresh=1", { Origin: "t3code://app" })).body);
  assert.equal(s3.usage.grokError, null, "grok recovered");
  assert.equal(s3.usage.error, null, "lab-usage healthy");
  assert.ok(s3.usage.antigravityFailedAt && s3.usage.antigravityError, "antigravity marked failed on exit-1 JSON");
  assert.equal(s3.usage.antigravityFetchedAt, s2.usage.antigravityFetchedAt, "antigravityFetchedAt did not advance");

  // 4. lab-usage exits 1 with valid JSON -> only lab-usage fails; antigravity & grok stay healthy
  await sleep(160);
  fs.writeFileSync(srv.files.agExit, "0");
  fs.writeFileSync(srv.files.luExit, "1");
  const s4 = JSON.parse((await srv.get("/state?fresh=1", { Origin: "t3code://app" })).body);
  assert.ok(s4.usage.failedAt && s4.usage.error, "lab-usage marked failed on exit-1 JSON");
  assert.equal(s4.usage.fetchedAt, s3.usage.fetchedAt, "lab-usage fetchedAt did not advance");
  assert.equal(s4.usage.antigravityError, null);
  assert.equal(s4.usage.grokError, null);

  // 5. Removing lab-usage leaves antigravity and grok readings intact
  fs.unlinkSync(srv.files.luBin);
  const s5Res = await srv.get("/state", { Origin: "t3code://app" });
  assert.equal(s5Res.status, 200);
  const s5 = JSON.parse(s5Res.body);
  assert.equal(s5.tools.labUsage, false);
  assert.deepEqual(s5.usage.labs.map((l) => l.id).sort(), ["agclaude", "gemini", "grok"]);
  assert.equal(s5.usage.antigravityFetchedAt, s4.usage.antigravityFetchedAt);
  assert.equal(s5.usage.grokFetchedAt, s4.usage.grokFetchedAt);

  // 6. grok-usage returning disabled: true (exit 0) clears cached grok lab even when Nightly reports retired
  await sleep(160);
  fs.writeFileSync(srv.files.grokJson, JSON.stringify({ now: Date.now() / 1000, checked_at: Date.now() / 1000, disabled: true, grok: null, error: null }));
  const s6 = JSON.parse((await srv.get("/state?fresh=1", { Origin: "t3code://app" })).body);
  assert.equal(s6.usage.grokError, null);
  assert.equal(s6.usage.grokFailedAt, null);
  assert.deepEqual(s6.usage.labs.map((l) => l.id).sort(), ["agclaude", "gemini"]);

  // 7. Removing antigravity-usage leaves grok tool state clean, and removing grok-usage clears grok fields
  fs.unlinkSync(srv.files.agBin);
  const s7 = JSON.parse((await srv.get("/state", { Origin: "t3code://app" })).body);
  assert.equal(s7.tools.antigravityUsage, false);
  assert.equal(s7.tools.grokUsage, true);
  assert.deepEqual(s7.usage.labs, []);
  fs.unlinkSync(srv.files.grokBin);
  const s8 = JSON.parse((await srv.get("/state", { Origin: "t3code://app" })).body);
  assert.equal(s8.tools.grokUsage, false);
  assert.equal("grokFetchedAt" in s8.usage, false);
});

test("repeated /state and /state?fresh=1 after cold-start 401 respect the refresh floor", async (t) => {
  const srv = await startServer({ floorMs: 30_000, hasLu: false, hasAg: false, hasGrok: true });
  t.after(() => srv.child.kill());

  fs.writeFileSync(srv.files.grokJson, JSON.stringify({ now: Date.now() / 1000, checked_at: Date.now() / 1000, grok: null, error: "HTTP 401 (Grok sign-in unauthorized or expired)" }));
  fs.writeFileSync(srv.files.grokExit, "1");

  const first = JSON.parse((await srv.get("/state", { Origin: "t3code://app" })).body);
  assert.equal(srv.runs(srv.files.grokRuns), 1);
  assert.equal(first.usage.grokFetchedAt, null);
  assert.ok(first.usage.grokFailedAt);
  assert.match(first.usage.grokError, /401/);

  // Repeated /state and /state?fresh=1 within the 30 s floor must NOT re-spawn grok-usage
  await srv.get("/state", { Origin: "t3code://app" });
  await Promise.all([1, 2, 3].map(() => srv.get("/state?fresh=1", { Origin: "t3code://app" })));
  assert.equal(srv.runs(srv.files.grokRuns), 1, "401 failure must respect FRESH_FLOOR_MS");
});

test("a slow healthy helper succeeds alongside a hanging grok helper under the helper timeout", async (t) => {
  const srv = await startServer({
    floorMs: 30_000,
    hasLu: true,
    hasAg: true,
    hasGrok: true,
    env: { T3X_HELPER_TIMEOUT_MS: "350", T3X_USAGE_WAIT_MS: "550" },
  });
  t.after(() => srv.child.kill());

  const agBody = fs.readFileSync(srv.files.agJson, "utf8").replace(/'/g, "'\\''");
  fs.writeFileSync(srv.files.agBin, `#!/bin/sh
[ "$1 $2" = "--json --read-only" ] || exit 9
sleep 0.12
printf '%s\n' '${agBody}'
`, { mode: 0o755 });
  fs.writeFileSync(srv.files.grokBin, "#!/bin/sh\nsleep 0.8\nexit 1\n", { mode: 0o755 });
  const t0 = Date.now();
  const res = await srv.get("/state", { Origin: "t3code://app" });
  const elapsed = Date.now() - t0;

  assert.equal(res.status, 200);
  assert.ok(elapsed >= 100 && elapsed < 1_200, `cold /state took ${elapsed}ms, expected 100ms-1200ms`);
  const st = JSON.parse(res.body);
  assert.deepEqual(st.usage.labs.map((l) => l.id).sort(), ["agclaude", "claude", "codex", "gemini"]);
  assert.equal(st.usage.error, null);
  assert.equal(st.usage.failedAt, null);
  assert.equal(st.usage.antigravityError, null);
  assert.equal(st.usage.antigravityFailedAt, null);
  assert.match(st.usage.grokError || "", /timed out/);
  assert.ok(st.usage.grokFailedAt > 0);

  // Panel rendering: all four healthy sources render fresh; only Grok reports failure
  assert.equal(C.labFailure(st, null), null);
  assert.equal(C.antigravityFailure(st, null), null);
  assert.equal(C.grokFailure(st, null), st.usage.grokFailedAt);
  const t3Retired = C.labsFromT3(C.projectT3Config({
    schemaVersion: 1,
    environmentId: ENV_ID,
    config: {
      providers: [
        { instanceId: "antigravity", driver: "antigravity", enabled: true },
        { instanceId: "grok", driver: "grok", enabled: false, status: "disabled", message: "The legacy Grok Build ACP integration was retired. You can read existing threads and start new work with Grok Build." },
      ],
    },
  }, ENV_ID), Date.now());
  const vs = C.views(
    C.mergeLabs(t3Retired, C.labsForMerge(st)),
    Date.now(),
    { labUsage: C.labFailure(st, null), antigravity: C.antigravityFailure(st, null), grok: C.grokFailure(st, null), t3: null },
  );
  for (const id of ["claude", "codex", "gemini", "agclaude"]) {
    const v = vs.find((x) => x.id === id);
    assert.equal(v.hasData, true, `${id} should have data`);
    assert.equal(v.stale, false, `${id} should be fresh`);
  }
});

test("runHelper closes captured stdout and stderr promptly on timeout even with a lingering descendant", async () => {
  const { execFile } = await import("node:child_process");
  const serverSrc = fs.readFileSync(path.join(SRC, "server.mjs"), "utf8");
  let child;
  const runHelper = vm.runInNewContext(
    `${serverSrc.match(/function runHelper\([\s\S]*?\n}\n/)[0]}\nrunHelper`,
    { execFile: (...args) => (child = execFile(...args)), setTimeout, clearTimeout },
  );
  const t0 = Date.now();
  const res = await runHelper("/bin/sh", ["-c", "trap '' TERM; sleep 1.3 & wait"], { timeoutMs: 120, maxBuffer: 1024 });
  const dt = Date.now() - t0;
  assert.equal(res.error?.code, "ETIMEDOUT");
  assert.ok(dt < 500, `timed-out helper should settle promptly (took ${dt}ms)`);
  assert.equal(child.stdout.destroyed, true, "stdout stream must be destroyed on timeout");
  assert.equal(child.stderr.destroyed, true, "stderr stream must be destroyed on timeout");
  await new Promise((resolve) => child.once("exit", resolve));
});
