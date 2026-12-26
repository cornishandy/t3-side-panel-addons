import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { antigravityView, antigravityLabsFromView } from "../lib.mjs";
import { withToken, writeToken } from "./helpers/token.mjs";

const SRC = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const extrasSource = fs.readFileSync(path.join(SRC, "public/extras.js"), "utf8");
const box = { window: { __T3X_TEST__: {} } };
vm.runInNewContext(extrasSource, box);
const C = box.window.__T3X_TEST__.core;

const NOW = 1795655137000;
const AG_RAW = {
  now: NOW / 1000,
  checked_at: NOW / 1000,
  gemini: {
    checked_at: NOW / 1000,
    age_min: 0,
    windows: [
      { name: "week", used: 74.62, mins: 10080, resets_at: 1796069007 },
      { name: "5-hour", used: 4.75, mins: 300, resets_at: 1795662207 },
    ],
  },
  agclaude: {
    checked_at: NOW / 1000,
    age_min: 0,
    windows: [
      { name: "week", used: 0, mins: 10080, resets_at: null },
      { name: "5-hour", used: 0, mins: 300, resets_at: null },
    ],
  },
  error: null,
};

test("antigravityView and antigravityLabsFromView map Gemini and Claude AG windows", () => {
  const view = antigravityView(AG_RAW, NOW);
  assert.equal(view.disabled, false);
  assert.equal(view.gemini.ok, true);
  assert.equal(view.agclaude.ok, true);
  const labs = antigravityLabsFromView(view);
  assert.deepEqual(labs.map((l) => [l.id, l.source, l.hasMeter]), [
    ["gemini", "antigravity-usage", true],
    ["agclaude", "antigravity-usage", true],
  ]);
  assert.deepEqual(labs[0].windows.map((w) => [w.id, w.role, w.kind, w.lengthSec]), [
    ["gwk", "long", "weekly", 604800],
    ["g5h", "short", "session", 18000],
  ]);
  assert.deepEqual(labs[1].windows.map((w) => [w.id, w.role, w.resetsAt]), [
    ["awk", "long", null],
    ["a5h", "short", null],
  ]);
  // quota fallback acts as long only when week is absent
  const fallback = antigravityLabsFromView(antigravityView({
    checked_at: NOW / 1000,
    gemini: { checked_at: NOW / 1000, windows: [{ name: "quota", used: 40, mins: null, resets_at: null }] },
  }, NOW));
  assert.equal(fallback.length, 1);
  assert.equal(fallback[0].windows[0].role, "long");
  assert.equal(fallback[0].windows[0].kind, "other");
  // disabled returns no labs
  assert.deepEqual(antigravityLabsFromView(antigravityView({ disabled: true, gemini: AG_RAW.gemini }, NOW)), []);
});

test("extras.js merges antigravity-usage fallback for T3 5258+ without breaking T3 priority or failure isolation", () => {
  const envId = "11111111-2222-4333-8444-555555555555";
  const proj = C.projectT3Config({
    schemaVersion: 1,
    environmentId: envId,
    config: { providers: [{ driver: "antigravity", instanceId: "antigravity", enabled: true }] },
  }, envId);
  const t3labs = C.labsFromT3(proj, NOW);
  const agLabs = antigravityLabsFromView(antigravityView(AG_RAW, NOW));
  const merged = C.mergeLabs(t3labs, agLabs);
  const vs = C.views(merged, NOW, { labUsage: NOW - 1000, antigravity: null, t3: null });
  const gem = vs.find((v) => v.id === "gemini");
  const agc = vs.find((v) => v.id === "agclaude");
  assert.equal(gem.hasData, true);
  assert.equal(gem.source, "antigravity-usage");
  assert.equal(gem.stale, false, "lab-usage failure must not stale antigravity-usage readings");
  assert.equal(gem.lp.left, 25);
  assert.equal(gem.sp.left, 95);
  assert.equal(agc.hasData, true);
  assert.equal(agc.lp.left, 100);
  assert.equal(agc.sp.left, 100);
  assert.equal(agc.stale, false);

  // An antigravity failure marks Gemini stale, leaving Claude fresh.
  const claudeLab = {
    id: "claude", name: "Claude", colour: "#d97757", source: "lab-usage", live: true, fetchedAt: NOW, hasMeter: true,
    windows: [{ id: "cwk", role: "long", kind: "weekly", usedPct: 30, resetsAt: NOW + 86400000, lengthSec: 604800, fetchedAt: NOW, live: true }],
  };
  const vs2 = C.views(C.mergeLabs(t3labs, [claudeLab, ...agLabs]), NOW, { labUsage: null, antigravity: NOW - 500, t3: null });
  assert.equal(vs2.find((v) => v.id === "gemini").stale, true);
  assert.equal(vs2.find((v) => v.id === "claude").stale, false);

  // Disabled Antigravity in T3 stays hidden even when antigravity-usage reports numbers.
  const disabledProj = C.projectT3Config({
    schemaVersion: 1,
    environmentId: envId,
    config: { providers: [{ driver: "antigravity", instanceId: "antigravity", enabled: false }] },
  }, envId);
  const hidden = C.mergeLabs(C.labsFromT3(disabledProj, NOW), agLabs);
  assert.equal(hidden.find((l) => l.id === "gemini").hasMeter, false);
  assert.equal(hidden.find((l) => l.id === "agclaude").hasMeter, false);

  // toolGates + labsForMerge allow antigravity-usage independently of lab-usage.
  const stateAgOnly = {
    tools: { labUsage: false, handover: false, antigravityUsage: true },
    usage: { labs: [claudeLab, ...agLabs], antigravityFetchedAt: NOW, antigravityFailedAt: null },
  };
  assert.deepEqual(C.labsForMerge(stateAgOnly).map((l) => l.id), ["gemini", "agclaude"]);
  assert.equal(C.antigravityFailure(stateAgOnly, null), null);
  assert.equal(C.antigravityFailure({ ...stateAgOnly, usage: { ...stateAgOnly.usage, antigravityFailedAt: NOW + 1 } }, null), NOW + 1);
});

let child;
let port;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "t3x-ag-test-"));
process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true }));

function get(p, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: withToken(p), method: "GET", headers: { Host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let body = "";
      res.on("data", (d) => (body += d));
      res.on("end", () => resolve({ status: res.statusCode, body }));
    });
    req.on("error", reject);
    req.end();
  });
}

before(async () => {
  const dir = path.join(tmp, "install");
  fs.mkdirSync(path.join(dir, "public"), { recursive: true });
  fs.mkdirSync(path.join(dir, "fonts"));
  for (const f of ["server.mjs", "lib.mjs", "history.mjs", "sql-worker-host.mjs", "burn.mjs", "burn-core.mjs", "burn-sql-worker.mjs", "fonts.json", "payload.mjs", "private-file.mjs"]) {
    fs.copyFileSync(path.join(SRC, f), path.join(dir, f));
  }
  fs.writeFileSync(path.join(dir, "public/extras.js"), "void 0;");
  fs.writeFileSync(path.join(dir, "public/extras.css"), "html{}");
  writeToken(dir);
  fs.mkdirSync(path.join(tmp, "home"));
  const fakeAg = path.join(tmp, "antigravity-usage");
  const counter = path.join(tmp, "ag-runs");
  const nowSec = Date.now() / 1000;
  fs.writeFileSync(path.join(tmp, "ag.json"), JSON.stringify({
    ...AG_RAW,
    now: nowSec,
    checked_at: nowSec,
    gemini: { ...AG_RAW.gemini, checked_at: nowSec },
    agclaude: { ...AG_RAW.agclaude, checked_at: nowSec },
  }));
  fs.writeFileSync(fakeAg, `#!/bin/sh\n[ "$1 $2" = "--json --read-only" ] || exit 9\necho run >> ${JSON.stringify(counter)}\ncat ${JSON.stringify(path.join(tmp, "ag.json"))}\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(tmp, "env-id"), "11111111-2222-4333-8444-555555555555\n");
  port = 18000 + Math.floor(Math.random() * 2000);
  child = spawn(process.execPath, [path.join(dir, "server.mjs")], {
    env: {
      ...process.env,
      T3X_PORT: String(port),
      T3X_LAB_USAGE: path.join(tmp, "no-lab-usage"),
      T3X_ANTIGRAVITY_USAGE: fakeAg,
      T3X_HANDOVER_BIN: path.join(tmp, "no-handover"),
      T3X_ENV_ID_FILE: path.join(tmp, "env-id"),
      T3X_HOME: path.join(tmp, "home"),
      T3X_STATEV2: path.join(tmp, "home", "no-statev2.sqlite"),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  await new Promise((resolve, reject) => {
    child.stdout.on("data", (d) => String(d).includes("listening") && resolve());
    child.on("exit", (code) => reject(new Error(`server exited ${code}`)));
  });
});
after(() => child?.kill());

test("/state serves antigravity-usage labs even without lab-usage, logs history, and clears when removed", async () => {
  const res = JSON.parse((await get("/state", { Origin: "t3code://app" })).body);
  assert.equal(res.tools.labUsage, false);
  assert.equal(res.tools.antigravityUsage, true);
  assert.deepEqual(res.usage.labs.map((l) => l.id), ["gemini", "agclaude"]);
  assert.equal(res.usage.antigravityError, null);

  const hist = JSON.parse((await get("/history", { Origin: "t3code://app" })).body);
  assert.deepEqual(hist.samples.map((s) => s.s).sort(), ["agclaude:long", "agclaude:short", "gemini:long", "gemini:short"]);

  // Single-flight + 30s floor: repeated fresh requests do not re-run helper
  const runs = () => fs.readFileSync(path.join(tmp, "ag-runs"), "utf8").trim().split("\n").length;
  assert.equal(runs(), 1);
  await Promise.all([1, 2, 3].map(() => get("/state?fresh=1", { Origin: "t3code://app" })));
  assert.equal(runs(), 1);

  // Removing helper drops cached Antigravity readings
  fs.unlinkSync(path.join(tmp, "antigravity-usage"));
  const afterRm = JSON.parse((await get("/state", { Origin: "t3code://app" })).body);
  assert.equal(afterRm.tools.antigravityUsage, false);
  assert.deepEqual(afterRm.usage.labs, []);
});
