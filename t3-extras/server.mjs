#!/usr/bin/env node
/**
 * t3-extras: a small read-only service for T3 Code (Nightly) add-ons.
 * Listens on 127.0.0.1:8793 only (never the tailnet). The keeper's inline loader in T3's
 * index.html fetches /extras.js and /extras.css from here.
 *
 *   GET /extras.js, /extras.css, /extras.sig
 *                                   the add-ons and the signature the loader checks
 *   GET /grouping                   this Mac's top-level thread index (metadata only)
 *   GET /version                    changes whenever those files change (reload on focus)
 *   GET /fonts/<file>               bundled fonts and their licences, allowlisted names only
 *   GET /font-catalog               the font pickers' list (fonts.json, public fields only)
 *   GET /font-about                 "About this font" records (font-about.json, public fields only)
 *   GET /state?thread=<id>&env=<id>[&fresh=1] usage snapshot, Claude routing and the handover chain
 *   GET /history[?since=<ms>]       bounded usage history samples (usage-history.jsonl)
 *   GET /burn                       per-thread burn tiers (no titles, text or paths)
 *   GET /screen?...                 fixed-token break observations and first-view events
 *   GET /diag?...                   opt-in debug counts (localStorage t3x:diag); no user content
 *
 * Usage numbers come only from `lab-usage --json --read-only` (no lock, no reset, nothing saved).
 * Handover data is read from ~/.local/share/handover/state.json; it is never written.
 * Every fresh lab-usage reading may add one history sample per lab/window (at most every 10 min).
 */

import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  PORT, guard, normId, usageView, labsFromView, antigravityView, antigravityLabsFromView, grokView, grokLabsFromView,
  historySample, chainView, diagEntry, fontCatalogProjection, fontAboutProjection, sanitizeHubRoster, claudeInstancesFromSettings,
} from "./lib.mjs";
import { createHistory } from "./history.mjs";
import { createBurn } from "./burn.mjs";
import { payloadVersion } from "./payload.mjs";
import { openPrivate, READ_ONLY, WRITE_APPEND } from "./private-file.mjs";

const DIR = process.env.T3X_DIR || path.dirname(fileURLToPath(import.meta.url));
const LISTEN_PORT = Number(process.env.T3X_PORT || PORT);
const HOME_DIR = process.env.T3X_HOME || os.homedir();
const LAB_USAGE = process.env.T3X_LAB_USAGE || path.join(os.homedir(), ".claude/bin/lab-usage");
const ANTIGRAVITY_USAGE = process.env.T3X_ANTIGRAVITY_USAGE || path.join(HOME_DIR, ".claude/bin/antigravity-usage");
const GROK_USAGE = process.env.T3X_GROK_USAGE || path.join(HOME_DIR, ".claude/bin/grok-usage");
const HANDOVER_BIN = process.env.T3X_HANDOVER_BIN || path.join(os.homedir(), ".claude/bin/handover");
const HANDOVER_STATE = process.env.T3X_HANDOVER_STATE || path.join(os.homedir(), ".local/share/handover/state.json");
// T3's id for this Mac's environment: the add-ons offer handover only for threads that run here.
const ENV_ID_FILE = process.env.T3X_ENV_ID_FILE || path.join(os.homedir(), ".t3/userdata/environment-id");
const SETTINGS_FILE = process.env.T3X_SETTINGS || path.join(os.homedir(), ".t3/userdata/settings.json");
const HUB_ROSTER_FILE = process.env.T3X_HUB_ROSTER || path.join(DIR, "hub-roster.json");
const DIAG_LOG = path.join(DIR, "diag.log");
const FONTS = JSON.parse(fs.readFileSync(path.join(DIR, "fonts.json"), "utf8"));
const FONT_FILES = new Set(FONTS.files.map((f) => f.file));
// The pickers' list: names, verdicts and measurements; never URLs or hashes.
const FONT_CATALOG = JSON.stringify(fontCatalogProjection(FONTS));
// "About this font": the writer's records, public fields only (no sources), for the families in the list.
// Missing or unreadable: no records, and the add-on shows no cards or panels.
const FONT_ABOUT = (() => {
  let about = null;
  try { about = JSON.parse(fs.readFileSync(path.join(DIR, "font-about.json"), "utf8")); } catch {}
  return JSON.stringify(fontAboutProjection(about, FONTS));
})();
const HISTORY_FILE = process.env.T3X_HISTORY || path.join(DIR, "usage-history.jsonl");
const history = createHistory(HISTORY_FILE, { log });
const SAMPLE_MAX_AGE_MS = 15 * 60_000; // only fresh readings go into the history

// ---------- burn-rate tells: ticks every 30 s while T3 asks for them ----------
const burn = createBurn({
  log, home: process.env.T3X_HOME || undefined, statev2: process.env.T3X_STATEV2 || undefined,
  settings: process.env.T3X_SETTINGS || undefined,
});
const BURN_EVERY_MS = Number(process.env.T3X_BURN_EVERY_MS || 30_000);
let burnAskedAt = 0;
let burnTicking = null;
function burnTick() {
  burnTicking ??= burn.tick().catch(() => {}).finally(() => {
    burnTicking = null;
  });
  return burnTicking;
}
setInterval(() => {
  if (Date.now() - burnAskedAt < ACTIVE_FOR_MS) burnTick();
}, BURN_EVERY_MS).unref();

// ---------- "Needs you" sidebar pills: loaded when needs.mjs sits beside this file ----------
const NEEDS_EVERY_MS = Number(process.env.T3X_NEEDS_EVERY_MS || 15_000);
let needsAskedAt = 0;
let needsTicking = null;
let needsLoad = null;
function loadNeeds() {
  if (!needsLoad) {
    needsLoad = (async () => {
      const file = path.join(DIR, "needs.mjs");
      if (!fs.existsSync(file)) return null;
      const mod = await import(pathToFileURL(file).href);
      return mod.createNeeds({
        log,
        home: process.env.T3X_HOME || undefined,
        statev2: process.env.T3X_STATEV2 || undefined,
        persistFile: process.env.T3X_NEEDS_STATE || path.join(DIR, "needs-state.json"),
      });
    })();
  }
  return needsLoad;
}
let needsCatchupTimer = null;
function needsTick() {
  if (needsCatchupTimer) { clearTimeout(needsCatchupTimer); needsCatchupTimer = null; }
  needsTicking ??= loadNeeds().then((api) => (api ? api.tick() : null)).then((snap) => {
    if (snap?.threads && typeof snap.threads === "object") latestNeedsThreads = snap.threads;
    if (snap?.stats?.partial && Date.now() - needsAskedAt < ACTIVE_FOR_MS && !needsCatchupTimer) {
      needsCatchupTimer = setTimeout(() => {
        needsCatchupTimer = null;
        if (Date.now() - needsAskedAt < ACTIVE_FOR_MS) needsTick();
      }, 300);
      needsCatchupTimer.unref();
    }
    return snap;
  }).catch(() => {}).finally(() => {
    needsTicking = null;
  });
  return needsTicking;
}
function needsSnapshot() {
  return loadNeeds().then((api) => (api ? api.snapshot() : { ok: false, asOf: null, error: "missing", threads: {}, stats: null }));
}
setInterval(() => {
  if (Date.now() - needsAskedAt < ACTIVE_FOR_MS) needsTick();
}, NEEDS_EVERY_MS).unref();

// ---------- Sidebar reading status: loaded when settle.mjs sits beside this file ----------
const SETTLE_EVERY_MS = Number(process.env.T3X_SETTLE_EVERY_MS || 10_000);
let settleAskedAt = 0;

// Only the installed local service can request a guarded action. A fixture
// server on another port/home must never connect to the user's T3 session.
async function dispatchReadingAction(target, replyId, action, snapshot) {
  const t = snapshot.threads[target];
  const manual = action === "done";
  if (!snapshot.ok || !t || !replyId || t.replyId !== replyId || t.groupBlocked ||
      !(manual ? t.manualDoneReady : t.autoSettleAllowed)) return null;
  const members = Object.entries(snapshot.threads).filter(([id, row]) =>
    id === target || (t.groupId && row.groupId === t.groupId && !row.isSubagent));
  if (members.length > 25 || members.some(([id, row]) => !row.replyId || (id !== target && !row.autoSettleAllowed))) return null;
  const replies = Object.fromEntries(members.map(([id,row]) => [id,row.replyId]));
  if (DIR !== path.join(os.homedir(), ".local/share/t3-extras") || HOME_DIR !== os.homedir() ||
      LISTEN_PORT !== PORT || process.env.T3X_STATEV2 || process.env.T3X_READ_HOLDS || process.env.T3X_SETTLE_STATUS) return null;
  const folder = path.join(HOME_DIR, "Library/Caches/settle-sweep");
  const args = ["-IB", path.join(folder, "sweep.py"), "--event", manual ? "--check-done" : "--apply"];
  const ok = await new Promise(resolve => {
    const child = execFile(path.join(folder, "venv/bin/python"), args,
      {timeout: 30000, maxBuffer: 32768}, (error, out) => {
        const result = manual ? "verified" : "settled " + members.length + " of " + members.length;
        resolve(!error && out.trim() === result);
      });
    child.stdin?.on("error", () => resolve(false));
    child.stdin?.end(JSON.stringify({target, replies}));
  });
  return ok ? replies : null;
}
let settleTicking = null;
let settleLoad = null;
let latestNeedsThreads = null;
function loadSettle() {
  if (!settleLoad) {
    settleLoad = (async () => {
      const file = path.join(DIR, "settle.mjs");
      if (!fs.existsSync(file)) return null;
      const mod = await import(pathToFileURL(file).href);
      return mod.createSettle({
        log,
        home: process.env.T3X_HOME || undefined,
        statev2: process.env.T3X_STATEV2 || undefined,
        holdsFile: process.env.T3X_READ_HOLDS || path.join(DIR, "read-holds.json"),
        statusFile: process.env.T3X_SETTLE_STATUS || path.join(DIR, "settle-status.json"),
        getNeedsThreads: () => latestNeedsThreads,
      });
    })();
  }
  return settleLoad;
}
function settleTick() {
  settleTicking ??= loadSettle().then((api) => (api ? api.tick() : null)).catch(() => {}).finally(() => {
    settleTicking = null;
  });
  return settleTicking;
}
function settleSnapshot() {
  return loadSettle().then((api) => (api ? api.snapshot() : { ok: false, asOf: null, error: "missing", threads: {} }));
}
setInterval(() => {
  if (Date.now() - settleAskedAt < ACTIVE_FOR_MS) settleTick();
}, SETTLE_EVERY_MS).unref();

// ---------- per-thread last-message timestamps: loaded when thread-times.mjs sits beside this file ----------
const THREAD_TIMES_EVERY_MS = Number(process.env.T3X_THREAD_TIMES_EVERY_MS || 15_000);
let threadTimesAskedAt = 0;
let threadTimesFreshAt = 0;
let threadTimesTicking = null;
let threadTimesLoad = null;
function loadThreadTimes() {
  if (!threadTimesLoad) {
    threadTimesLoad = (async () => {
      const file = path.join(DIR, "thread-times.mjs");
      if (!fs.existsSync(file)) return null;
      const mod = await import(pathToFileURL(file).href);
      return mod.createThreadTimes({
        home: process.env.T3X_HOME || undefined,
        statev2: process.env.T3X_STATEV2 || undefined,
        getLocalEnvironmentId: () => localEnvironmentId(),
        cap: Number(process.env.T3X_THREAD_TIMES_CAP || 5000),
      });
    })();
  }
  return threadTimesLoad;
}
function threadTimesTick() {
  threadTimesTicking ??= loadThreadTimes().then((api) => (api ? api.tick() : null)).catch(() => {}).finally(() => {
    threadTimesTicking = null;
  });
  return threadTimesTicking;
}
function threadTimesSnapshot() {
  return loadThreadTimes().then((api) => (api ? api.snapshot() : { ok: false, asOf: null, localEnvironmentId: localEnvironmentId(), error: "missing", threads: {} }));
}
setInterval(() => {
  if (Date.now() - threadTimesAskedAt < ACTIVE_FOR_MS) threadTimesTick();
}, THREAD_TIMES_EVERY_MS).unref();

const USAGE_EVERY_MS = Number(process.env.T3X_USAGE_EVERY_MS || 180_000); // Codex is read every 3 min while T3 polls
const FRESH_FLOOR_MS = Number(process.env.T3X_FRESH_FLOOR_MS || 30_000); // a popover may ask for a fresh read, at most every 30 s
const ACTIVE_FOR_MS = 5 * 60_000; // T3 counts as open for 5 min after its last /state poll

function log(message) {
  console.log(`${new Date().toISOString()} ${message}`);
}

// ---------- static files ----------

function readOptionalPublic(name) {
  const file = path.join(DIR, "public", name);
  return fs.existsSync(file) ? fs.readFileSync(file) : null;
}
function readPublic() {
  // Grouping is concatenated only when its files are installed. A copy of this server without
  // them (the service test) keeps serving extras.js and extras.css unchanged.
  const js = fs.readFileSync(path.join(DIR, "public/extras.js"));
  const css = fs.readFileSync(path.join(DIR, "public/extras.css"));
  const groupJs = readOptionalPublic("grouping.js");
  const groupCss = readOptionalPublic("grouping.css");
  const jsOut = groupJs ? Buffer.concat([js, Buffer.from("\n;\n"), groupJs]) : js;
  const cssOut = groupCss ? Buffer.concat([css, Buffer.from("\n"), groupCss]) : css;
  let sig = null;
  try {
    sig = fs.readFileSync(path.join(DIR, "public/extras.sig"));
  } catch {}
  return { js: jsOut, css: cssOut, sig, version: payloadVersion(jsOut, cssOut) };
}
let files = readPublic();
let filesCheckedAt = Date.now();
function currentFiles() {
  // Picked up without a restart (cheap: two small files, at most once a second).
  if (Date.now() - filesCheckedAt > 1000) {
    filesCheckedAt = Date.now();
    try {
      files = readPublic();
    } catch (error) {
      log(`public files unreadable: ${error.message}`);
    }
  }
  return files;
}

// ---------- break check: fixed tokens only; keeper files are read on every request ----------
const KEEPER_STATE = process.env.T3X_KEEPER_STATE || path.join(os.homedir(), ".local/share/t3-sidebar-keeper/state.json");
const KEEPER_COMPAT = process.env.T3X_KEEPER_COMPAT || path.join(os.homedir(), ".local/share/t3-sidebar-keeper/compat.json");
const SCREEN_FILE = process.env.T3X_SCREEN_FILE || path.join(DIR, "screen.json");
const CHECK_ADDONS = Object.freeze({ threadtitles: "Thread titles font", onerow: "One-row titles", compact: "Compact threads", marker: "Selected thread marker", panel: "panel", bars: "bars", header: "header", composer: "composer", older: "Older" });
const validBuild = v => typeof v === "string" && /^[0-9][A-Za-z0-9.+-]{0,99}$/.test(v);
function checkJson(file) {
  try { const j = JSON.parse(fs.readFileSync(file, "utf8")); return j && typeof j === "object" && !Array.isArray(j) ? j : {}; } catch { return {}; }
}
function checkState() {
  const k = checkJson(KEEPER_STATE), c = checkJson(KEEPER_COMPAT);
  const outcomes = Array.isArray(c.outcomes) ? c.outcomes.filter(x => validBuild(x?.build) && Object.values({ wrap: "Wrapped titles", ...CHECK_ADDONS }).includes(x.addon) && ["real", "false-alarm"].includes(x.outcome)).map(({build, addon, outcome, recordedAt}) => ({build, addon, outcome, recordedAt})) : [];
  const falseAlarms = new Set(outcomes.filter(x => x.outcome === "false-alarm").map(x => JSON.stringify([x.build, x.addon]))).size;
  const full = validBuild(k.build) ? k.build : null;
  return { t3Build: full ? { full, label: /-nightly\.\d+\.(\d+)$/.exec(full)?.[1] ?? full } : null,
    t3MainJs: typeof k.mainJs === "string" && /^main-[\w-]+\.js$/.test(k.mainJs) ? k.mainJs : null,
    compat: { outcomes, trial: c.trial?.startedAt && c.trial?.endsAt ? { startedAt: c.trial.startedAt, endsAt: c.trial.endsAt, ended: Date.now() > Date.parse(c.trial.endsAt), falseAlarms, alertsStopped: falseAlarms >= 2, status: falseAlarms >= 2 ? "alerts stopped after 2 false alarms" : null } : null } };
}
function screenResults() {
  const j = checkJson(SCREEN_FILE);
  return Array.isArray(j.results) ? j.results.filter(x => validBuild(x?.build) && Object.hasOwn(CHECK_ADDONS, x.id) && CHECK_ADDONS[x.id] === x.addon && /^[a-f0-9]{16}$/.test(x.version) && x.checker === "1" && ["ok", "broken"].includes(x.result) && Number.isInteger(x.seen) && x.seen >= 0 && x.seen <= 10000 && Number.isInteger(x.matched) && x.matched >= 0 && x.matched <= x.seen).map(x => ({ build:x.build, id:x.id, addon:x.addon, version:x.version, checker:x.checker, result:x.result, seen:x.seen, matched:x.matched, observedAt:x.observedAt, firstShownAt:x.firstShownAt })) : [];
}
// A rejected report's reason, as a fixed word for server.log (never a request value).
let screenWhy = "";
const screenNo = (code, why) => ((screenWhy = why), code);
function screenReport(params) {
  const fields = ["kind", "build", "addon", "result", "version", "checker", "seen", "matched"];
  if ([...params.keys()].some(k => !fields.includes(k) || params.getAll(k).length !== 1)) return screenNo(400, "params");
  const p = Object.fromEntries(params), shown = p.kind === "shown";
  const expected = shown ? fields.filter(k => !["result", "seen", "matched"].includes(k)) : fields;
  if (params.size !== expected.length || expected.some(k => !params.has(k)) || !["result", "shown"].includes(p.kind) || !Object.hasOwn(CHECK_ADDONS, p.addon) || p.checker !== "1" || !/^[a-f0-9]{16}$/.test(p.version)) return screenNo(400, "params");
  // Refresh the actual payload for reports; stale tabs can never replace a current result.
  const served = readPublic();
  files = served;
  filesCheckedAt = Date.now();
  if (p.version !== served.version) return screenNo(409, "version");
  const state = checkState();
  if (!state.t3Build || p.build !== state.t3Build.label) return screenNo(409, "build");
  if (!shown && (!["ok", "broken"].includes(p.result) || !/^(0|[1-9][0-9]{0,4})$/.test(p.seen) || !/^(0|[1-9][0-9]{0,4})$/.test(p.matched) || +p.seen > 10000 || +p.matched > +p.seen)) return screenNo(400, "result");
  const results = screenResults();
  const old = results.find(x => x.build === state.t3Build.full && x.id === p.addon && x.version === p.version);
  if (shown) {
    if (!old || old.result !== "broken") return screenNo(409, "notbroken");
    old.firstShownAt ??= new Date().toISOString();
  } else {
    const line = { build: state.t3Build.full, id: p.addon, addon: CHECK_ADDONS[p.addon], version: p.version, checker: p.checker, result: p.result, seen: +p.seen, matched: +p.matched, observedAt: new Date().toISOString(), ...(old?.firstShownAt ? {firstShownAt:old.firstShownAt} : {}) };
    if (old) results.splice(results.indexOf(old), 1, line); else results.push(line);
  }
  const tmp = `${SCREEN_FILE}.${process.pid}.tmp`;
  try {
    const fd = fs.openSync(tmp, "wx", 0o600);
    try { fs.writeFileSync(fd, JSON.stringify({ results }, null, 2)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, SCREEN_FILE);
  } finally { try { fs.unlinkSync(tmp); } catch {} }
  return 204;
}

// ---------- usage (lab-usage --json --read-only), single-flight ----------

let usage = { fetchedAt: null, view: null, error: null, failedAt: null };
let inflight = null;
let agUsage = { fetchedAt: null, view: null, error: null, failedAt: null };
let agInflight = null;
let grokUsage = { fetchedAt: null, view: null, error: null, failedAt: null };
let grokInflight = null;
let lastActive = 0;
const lastAttemptOf = (s) => Math.max(s.fetchedAt ?? 0, s.failedAt ?? 0);

function readHubRoster() {
  let fd;
  try {
    if (!fs.lstatSync(HUB_ROSTER_FILE).isFile()) return [];
    fd = openPrivate(HUB_ROSTER_FILE, READ_ONLY);
    const buf = Buffer.alloc(8193);
    const bytesRead = fs.readSync(fd, buf, 0, 8193, 0);
    if (bytesRead > 8192) return [];
    return sanitizeHubRoster(JSON.parse(buf.toString("utf8", 0, bytesRead)));
  } catch {
    return [];
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function saveHubRoster(hub, previous) {
  if (!hub || hub.offline || hub.accounts.length === 0) return;
  const accounts = sanitizeHubRoster(hub.accounts);
  if (JSON.stringify(accounts) === JSON.stringify(previous)) return;
  const tmp = `${HUB_ROSTER_FILE}.${crypto.randomUUID()}.tmp`;
  let created = false;
  try {
    const existing = fs.lstatSync(HUB_ROSTER_FILE, { throwIfNoEntry: false });
    if (existing && !existing.isFile()) return;
    const fd = fs.openSync(tmp, "wx", 0o600);
    created = true;
    try {
      fs.writeFileSync(fd, JSON.stringify({ accounts }));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, HUB_ROSTER_FILE);
    created = false;
  } catch {
    // A roster write failure must not discard the current usage reading.
  } finally {
    if (created) {
      try { fs.unlinkSync(tmp); } catch {}
    }
  }
}

function executableFile(file) {
  try {
    const st = fs.statSync(file);
    return st.isFile() && (st.mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

function currentTools() {
  return {
    labUsage: executableFile(LAB_USAGE),
    handover: executableFile(HANDOVER_BIN),
    antigravityUsage: executableFile(ANTIGRAVITY_USAGE),
    grokUsage: executableFile(GROK_USAGE),
  };
}

function clearUsage() {
  usage = { fetchedAt: null, view: null, error: null, failedAt: null };
}

function clearAgUsage() {
  agUsage = { fetchedAt: null, view: null, error: null, failedAt: null };
}

function clearGrokUsage() {
  grokUsage = { fetchedAt: null, view: null, error: null, failedAt: null };
}

function emptyUsage() {
  return { ...usageView(null, null), labs: [], error: null, failedAt: null };
}

const positiveMs = (raw, fallback) => {
  const n = Number(raw);
  return Number.isFinite(n) && n >= 100 ? n : fallback;
};
const HELPER_TIMEOUT_MS = positiveMs(process.env.T3X_HELPER_TIMEOUT_MS, 8_500);
const USAGE_WAIT_MS = positiveMs(process.env.T3X_USAGE_WAIT_MS, 8_800);

function runHelper(bin, args, { timeoutMs, maxBuffer }) {
  return new Promise((resolve) => {
    let settled = false;
    let child = null;
    let killTimer = null;
    const done = (error, stdout = "") => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ error, stdout });
    };
    const timer = setTimeout(() => {
      try { child?.stdout?.destroy(); } catch {}
      try { child?.stderr?.destroy(); } catch {}
      try { child?.kill("SIGTERM"); } catch {}
      killTimer = setTimeout(() => { try { child?.kill("SIGKILL"); } catch {} }, 250);
      killTimer.unref();
      const err = new Error("timed out");
      err.code = "ETIMEDOUT";
      done(err, "");
    }, timeoutMs);
    timer.unref();
    child = execFile(bin, args, { maxBuffer }, (error, stdout) => {
      done(error, stdout);
    });
    child.once?.("exit", () => {
      if (killTimer) { clearTimeout(killTimer); killTimer = null; }
    });
  });
}

function helperErrorMessage(name, error) {
  if (error?.code === "ETIMEDOUT") return `${name} timed out`;
  return `${name} failed${error?.code ? ` (exit ${error.code})` : ""}`;
}

function refreshUsage() {
  if (!executableFile(LAB_USAGE)) {
    clearUsage();
    return inflight ?? Promise.resolve();
  }
  if (inflight) return inflight;
  inflight = runHelper(LAB_USAGE, ["--json", "--read-only"], { timeoutMs: HELPER_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 }).then(({ error, stdout }) => {
    const fetchedAt = Date.now();
    // The tool disappeared while this run was in flight: drop the result, don't keep a stale view.
    if (!executableFile(LAB_USAGE)) {
      clearUsage();
      inflight = null;
      return;
    }
    try {
      if (error) throw error;
      const raw = JSON.parse(stdout);
      const roster = raw?.claude_hub ? readHubRoster() : [];
      const view = usageView(raw, fetchedAt, { roster });
      saveHubRoster(view.claudeHub, roster);
      view.labs = labsFromView(view);
      usage = { fetchedAt, view, error: null, failedAt: null };
      logHistory(view, fetchedAt);
    } catch {
      // Keep the last good numbers (they carry their own age); report the failure.
      usage = { ...usage, error: helperErrorMessage("lab-usage", error), failedAt: fetchedAt };
    }
    inflight = null;
  });
  return inflight;
}

function refreshAgUsage() {
  if (!executableFile(ANTIGRAVITY_USAGE)) {
    clearAgUsage();
    return agInflight ?? Promise.resolve();
  }
  if (agInflight) return agInflight;
  agInflight = runHelper(ANTIGRAVITY_USAGE, ["--json", "--read-only"], { timeoutMs: HELPER_TIMEOUT_MS, maxBuffer: 1024 * 1024 }).then(({ error, stdout }) => {
    const fetchedAt = Date.now();
    if (!executableFile(ANTIGRAVITY_USAGE)) {
      clearAgUsage();
      agInflight = null;
      return;
    }
    try {
      if (error?.code === "ETIMEDOUT") throw error;
      const view = antigravityView(JSON.parse(stdout), fetchedAt);
      const labs = antigravityLabsFromView(view);
      if (!error && (view.disabled || labs.length > 0)) {
        agUsage = { fetchedAt, view, error: null, failedAt: null };
        if (labs.length > 0) logHistory(labs, fetchedAt);
      } else {
        agUsage = { ...agUsage, error: view.error || helperErrorMessage("antigravity-usage", error), failedAt: fetchedAt };
      }
    } catch {
      agUsage = { ...agUsage, error: helperErrorMessage("antigravity-usage", error), failedAt: fetchedAt };
    }
    agInflight = null;
  });
  return agInflight;
}

function refreshGrokUsage() {
  if (!executableFile(GROK_USAGE)) {
    clearGrokUsage();
    return grokInflight ?? Promise.resolve();
  }
  if (grokInflight) return grokInflight;
  grokInflight = runHelper(GROK_USAGE, ["--json", "--read-only"], { timeoutMs: HELPER_TIMEOUT_MS, maxBuffer: 1024 * 1024 }).then(({ error, stdout }) => {
    const fetchedAt = Date.now();
    if (!executableFile(GROK_USAGE)) {
      clearGrokUsage();
      grokInflight = null;
      return;
    }
    try {
      if (error?.code === "ETIMEDOUT") throw error;
      const view = grokView(JSON.parse(stdout), fetchedAt);
      const labs = grokLabsFromView(view);
      if (!error && (view.disabled || labs.length > 0)) {
        grokUsage = { fetchedAt, view, error: null, failedAt: null };
        if (labs.length > 0) logHistory(labs, fetchedAt);
      } else {
        grokUsage = { ...grokUsage, error: view.error || helperErrorMessage("grok-usage", error), failedAt: fetchedAt };
      }
    } catch {
      grokUsage = { ...grokUsage, error: helperErrorMessage("grok-usage", error), failedAt: fetchedAt };
    }
    grokInflight = null;
  });
  return grokInflight;
}

/** One sample per live lab/window, timed by when the lab measured it (not when we asked). */
function logHistory(viewOrLabs, at) {
  try {
    const view = Array.isArray(viewOrLabs) ? null : viewOrLabs;
    const labs = Array.isArray(viewOrLabs) ? viewOrLabs : (view?.labs ?? []);
    const samples = [];
    const loggedDirectScoped = new Set();
    const fresh = (ts) => typeof ts === "number" && at - ts <= SAMPLE_MAX_AGE_MS;
    function addWindows(id, windows) {
      for (const w of windows) {
        if (w.live && fresh(w.fetchedAt)) samples.push(historySample(id, w.role, w, w.fetchedAt));
      }
    }
    function addScoped(id, scoped, ts, week) {
      if (!fresh(ts)) return;
      for (const s of scoped ?? []) {
        const model = s.model.trim().toLowerCase();
        if (id === "claude" && loggedDirectScoped.has(model)) continue;
        const reading = week ? { usedPct: s.usedPct, resetsAt: week.resetsAt, lengthSec: week.lengthSec } : s;
        const sample = historySample(id, `scoped:${model}`, reading, ts);
        if (!sample) continue;
        samples.push(sample);
        if (id === "claude") loggedDirectScoped.add(model);
      }
    }
    for (const lab of labs) {
      addWindows(lab.id, lab.windows);
      if (lab.hubAccount) {
        addScoped(lab.id, lab.verdict?.scoped, lab.usageFetchedAt);
      } else {
        const week = lab.windows.find((w) => w.role === "long");
        if (week?.live) addScoped(lab.id, lab.verdict?.scoped, week.fetchedAt, week);
      }
    }
    const hub = view?.claudeHub;
    const direct = hub && !hub.offline ? hub.accounts.find((a) => a.direct) : null;
    if (direct) {
      if (!view.claude?.ok) addWindows("claude", direct.windows);
      addScoped("claude", direct.scoped, direct.usageDataAt);
    }
    history.append(samples.filter(Boolean));
  } catch (error) {
    log(`history skipped: ${error.message}`);
  }
}

setInterval(() => {
  const now = Date.now();
  const active = now - lastActive < ACTIVE_FOR_MS;
  if (!executableFile(LAB_USAGE)) {
    clearUsage();
  } else if (active && now - lastAttemptOf(usage) >= USAGE_EVERY_MS) {
    refreshUsage();
  }
  if (!executableFile(ANTIGRAVITY_USAGE)) {
    clearAgUsage();
  } else if (active && now - lastAttemptOf(agUsage) >= USAGE_EVERY_MS) {
    refreshAgUsage();
  }
  if (!executableFile(GROK_USAGE)) {
    clearGrokUsage();
  } else if (active && now - lastAttemptOf(grokUsage) >= USAGE_EVERY_MS) {
    refreshGrokUsage();
  }
}, 15_000).unref();

async function usageFor(fresh, tools = currentTools()) {
  if (!tools.labUsage) clearUsage();
  if (!tools.antigravityUsage) clearAgUsage();
  if (!tools.grokUsage) clearGrokUsage();
  if (!tools.labUsage && !tools.antigravityUsage && !tools.grokUsage) return emptyUsage();
  const now = Date.now();
  const waits = [];
  if (tools.labUsage) {
    const last = lastAttemptOf(usage);
    if (last === 0 || (fresh && now - last >= FRESH_FLOOR_MS)) waits.push(refreshUsage());
  }
  if (tools.antigravityUsage) {
    const last = lastAttemptOf(agUsage);
    if (last === 0 || (fresh && now - last >= FRESH_FLOOR_MS)) waits.push(refreshAgUsage());
  }
  if (tools.grokUsage) {
    const last = lastAttemptOf(grokUsage);
    if (last === 0 || (fresh && now - last >= FRESH_FLOOR_MS)) waits.push(refreshGrokUsage());
  }
  if (waits.length) {
    const waitMs = fresh ? Math.max(USAGE_WAIT_MS, Math.min(14_000, HELPER_TIMEOUT_MS + 500)) : USAGE_WAIT_MS;
    await Promise.race([Promise.all(waits), new Promise((r) => setTimeout(r, waitMs))]);
  }
  const hasLu = executableFile(LAB_USAGE);
  const hasAg = executableFile(ANTIGRAVITY_USAGE);
  const hasGrok = executableFile(GROK_USAGE);
  if (!hasLu) clearUsage();
  if (!hasAg) clearAgUsage();
  if (!hasGrok) clearGrokUsage();
  if (!hasLu && !hasAg && !hasGrok) return emptyUsage();
  const base = hasLu && usage.view ? usage.view : emptyUsage();
  const agLabs = hasAg ? antigravityLabsFromView(agUsage.view) : [];
  const grokLabs = hasGrok ? grokLabsFromView(grokUsage.view) : [];
  const extLabs = [...agLabs, ...grokLabs];
  const extIds = new Set(extLabs.map((l) => l.id));
  const labs = [...(base.labs ?? []).filter((l) => !extIds.has(l?.id)), ...extLabs];
  return {
    ...base,
    labs,
    error: hasLu ? usage.error : null,
    failedAt: hasLu ? (usage.failedAt ?? null) : null,
    ...(hasAg ? {
      antigravityFetchedAt: agUsage.fetchedAt,
      antigravityError: agUsage.error,
      antigravityFailedAt: agUsage.failedAt ?? null,
    } : {}),
    ...(hasGrok ? {
      grokFetchedAt: grokUsage.fetchedAt,
      grokError: grokUsage.error,
      grokFailedAt: grokUsage.failedAt ?? null,
    } : {}),
  };
}

// ---------- handover (read only) ----------

let handover = { mtimeMs: -1, state: null };
function handoverState() {
  try {
    const st = fs.statSync(HANDOVER_STATE);
    if (st.mtimeMs !== handover.mtimeMs) handover = { mtimeMs: st.mtimeMs, state: JSON.parse(fs.readFileSync(HANDOVER_STATE, "utf8")) };
  } catch {
    handover = { mtimeMs: -1, state: null };
  }
  return handover.state;
}

function localEnvironmentId() {
  try {
    const id = fs.readFileSync(ENV_ID_FILE, "utf8").trim();
    return /^[A-Za-z0-9:_-]{1,100}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

let settings = { key: null, config: claudeInstancesFromSettings(null) };
function claudeConfig() {
  try {
    const fd = fs.openSync(SETTINGS_FILE, fs.constants.O_RDONLY);
    try {
      const st = fs.fstatSync(fd);
      const key = `${st.mtimeMs}:${st.ctimeMs}:${st.size}:${st.ino}`;
      if (key !== settings.key) {
        settings = { key, config: claudeInstancesFromSettings(JSON.parse(fs.readFileSync(fd, "utf8"))) };
      }
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    settings = { key: null, config: claudeInstancesFromSettings(null) };
  }
  return settings.config;
}

async function claudeRouting(thread, environment, localEnvironment) {
  const localEnvNorm = normId(localEnvironment);
  const reqEnvNorm = normId(environment);
  const local = Boolean(localEnvNorm) && Boolean(reqEnvNorm) && reqEnvNorm === localEnvNorm;
  const lookup = local && thread && thread.length <= 300 && normId(thread);
  const provider = lookup ? await burn.lookupThreadProvider(thread) : null;
  const { byId, known, anyEnabled, hasDirectEnabled, allHub } = claudeConfig();
  const direct = known && provider?.driver === "claudeAgent" && byId[provider.instanceId]?.usesHub === false;
  return {
    claudeRoute: direct ? "direct" : "hub",
    claudeRouteFor: lookup ? thread : null,
    claudeRouteEnv: local ? localEnvironment : null,
    claudeInstances: { known, anyEnabled, hasDirectEnabled, allHub },
  };
}

// Loaded on the first /grouping request, and only when grouping.mjs sits beside this file.
// The request never chooses a file, a query, or a cap.
let groupingLoad;
function groupingSnapshot() {
  if (!groupingLoad) {
    groupingLoad = (async () => {
      const file = path.join(DIR, "grouping.mjs");
      if (!fs.existsSync(file)) return null;
      const mod = await import(pathToFileURL(file).href);
      const cap = Math.max(1, Math.min(1000, Number(process.env.T3X_GROUP_CAP) || 1000));
      return mod.createGrouping({
        home: process.env.T3X_HOME || undefined,
        statev2: process.env.T3X_STATEV2 || undefined,
        envIdFile: ENV_ID_FILE,
        cap,
        timeoutMs: Number(process.env.T3X_GROUP_TIMEOUT_MS || 2000),
      });
    })();
  }
  return groupingLoad.then((api) => {
    if (!api) {
      return {
        ok: false, unavailable: true, reason: "missing", asOf: Date.now(),
        localEnvironmentId: localEnvironmentId(), source: "v2", coverage: null, threads: null,
      };
    }
    return api.snapshot();
  });
}
function groupingFailure() {
  return {
    ok: false, unavailable: true, reason: "read", asOf: Date.now(),
    localEnvironmentId: localEnvironmentId(), source: "v2", coverage: null, threads: null,
  };
}

// ---------- diag (opt-in, bounded) ----------

function writeDiag(entry) {
  if (!Object.keys(entry).length) return;
  let fd;
  let size = 0;
  try {
    fd = openPrivate(DIAG_LOG, READ_ONLY);
    size = fs.fstatSync(fd).size;
  } catch (error) {
    if (error.code !== "ENOENT") return; // a symlink is not followed and not written through
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
  }
  if (size > 256 * 1024) {
    const rotated = `${DIAG_LOG}.1`;
    try {
      fs.renameSync(DIAG_LOG, rotated);
      const out = openPrivate(rotated, READ_ONLY);
      fs.closeSync(out);
    } catch {
      return;
    }
  }
  const line = `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`;
  const out = openPrivate(DIAG_LOG, WRITE_APPEND);
  try {
    fs.writeSync(out, line);
  } finally {
    fs.closeSync(out);
  }
}

// ---------- http ----------

// Each distinct Origin is logged once (the value only), so the allowlist can be checked.
const seenOrigins = new Set();
function noteOrigin(origin, allowed) {
  const key = typeof origin === "string" ? origin.slice(0, 80) : "(none)";
  if (seenOrigins.has(key) || seenOrigins.size > 50) return;
  seenOrigins.add(key);
  log(`origin ${JSON.stringify(key)} ${allowed ? "allowed" : typeof origin === "string" ? "refused" : "no CORS header sent"}`);
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...headers });
  res.end(body);
}

export function handler(req, res) {
  const g = guard(req.headers, LISTEN_PORT);
  if (!g.hostOk) return send(res, 421, "wrong host");
  const cors = g.allowOrigin
    ? { "Access-Control-Allow-Origin": g.allowOrigin, "Access-Control-Allow-Private-Network": "true", Vary: "Origin" }
    : { Vary: "Origin" };
  noteOrigin(req.headers.origin, g.allowOrigin);
  // Every request must come from T3's own page (its loader's fetch() always sends Origin), so
  // nothing here, /state above all, answers an Origin-less navigation or another app's page.
  if (!g.allowOrigin) return send(res, 403, g.hasOrigin ? "origin not allowed" : "only for T3", cors);
  if (req.method === "OPTIONS") {
    return send(res, 204, "", { ...cors, "Access-Control-Allow-Methods": "GET", "Access-Control-Max-Age": "600" });
  }
  if (req.method !== "GET") return send(res, 405, "read only", cors);
  const url = new URL(req.url, `http://127.0.0.1:${LISTEN_PORT}`);
  const p = url.pathname;
  if (p === "/extras.js") return send(res, 200, currentFiles().js, { ...cors, "Content-Type": "text/javascript; charset=utf-8" });
  if (p === "/extras.css") return send(res, 200, currentFiles().css, { ...cors, "Content-Type": "text/css; charset=utf-8" });
  if (p === "/extras.sig") {
    const sig = currentFiles().sig;
    if (!sig) return send(res, 404, "not found", cors);
    return send(res, 200, sig, { ...cors, "Content-Type": "text/plain; charset=utf-8" });
  }
  if (p === "/version") return send(res, 200, currentFiles().version, { ...cors, "Content-Type": "text/plain" });
  if (p === "/grouping") {
    return groupingSnapshot().then((body) => {
      if (!res.headersSent) send(res, 200, JSON.stringify(body), { ...cors, "Content-Type": "application/json" });
    }, () => {
      if (!res.headersSent) send(res, 200, JSON.stringify(groupingFailure()), { ...cors, "Content-Type": "application/json" });
    });
  }
  if (p === "/burn") {
    const first = burnAskedAt === 0;
    burnAskedAt = Date.now();
    const answer = () => send(res, 200, JSON.stringify(burn.snapshot()), { ...cors, "Content-Type": "application/json" });
    return first ? Promise.race([burnTick(), new Promise((r) => setTimeout(r, 3_000))]).then(answer, answer) : answer();
  }
  if (p === "/needs") {
    const first = needsAskedAt === 0;
    needsAskedAt = Date.now();
    const answer = () => needsSnapshot().then((snap) => {
      if (snap?.threads && typeof snap.threads === "object") latestNeedsThreads = snap.threads;
      if (!res.headersSent) send(res, 200, JSON.stringify(snap), { ...cors, "Content-Type": "application/json" });
    }, () => {
      if (!res.headersSent) send(res, 200, JSON.stringify({ ok: false, asOf: null, error: "read", threads: {} }), { ...cors, "Content-Type": "application/json" });
    });
    return first ? Promise.race([needsTick(), new Promise((r) => setTimeout(r, 2_500))]).then(answer, answer) : answer();
  }
  if (p === "/settle") {
    const first = settleAskedAt === 0;
    settleAskedAt = Date.now();
    const fresh = url.searchParams.get("fresh") === "1";
    return loadSettle().then(async api => {
      if (url.searchParams.has("tab")) api?.updateView(url.searchParams);
      // Confirmation after a click cannot reuse an earlier scan. fresh()
      // coalesces concurrent callers behind the current worker transaction.
      if (fresh && api) return api.fresh();
      if (first) await settleTick();
      return settleSnapshot();
    }).then(snap => send(res, 200, JSON.stringify(snap), { ...cors, "Content-Type": "application/json" }),
      () => send(res, 503, "unavailable", cors));
  }
  if (p === "/thread-times") {
    const nowMs = Date.now();
    const first = threadTimesAskedAt === 0;
    const wantFresh = url.searchParams.get("fresh") === "1" && (nowMs - threadTimesFreshAt >= 4_000);
    threadTimesAskedAt = nowMs;
    if (wantFresh) threadTimesFreshAt = nowMs;
    const answer = () => threadTimesSnapshot().then((snap) => {
      if (!res.headersSent) send(res, 200, JSON.stringify(snap), { ...cors, "Content-Type": "application/json" });
    }, () => {
      if (!res.headersSent) send(res, 200, JSON.stringify({ ok: false, asOf: null, localEnvironmentId: localEnvironmentId(), error: "read", threads: {} }), { ...cors, "Content-Type": "application/json" });
    });
    return (first || wantFresh)
      ? Promise.race([threadTimesTick(), new Promise((r) => setTimeout(r, 2_500))]).then(answer, answer)
      : answer();
  }
  if (p === "/read-hold") {
    const q = url.searchParams;
    const answer = (code, body) => send(res, code, JSON.stringify(body), { ...cors, "Content-Type": "application/json" });
    return loadSettle().then(async api => {
      const tid = q.get("thread"), replyId = q.get("reply"), action = q.get("action");
      if (!api || !tid || !replyId || !["keep","done","leave"].includes(action) || !api.updateView(q))
        return answer(400, {ok:false, error:"invalid"});
      if (action === "leave" && !api.justLeft(q.get("tab"),tid)) return answer(409, {ok:false, error:"changed"});
      if (action !== "keep") {
        const needs = await needsTick();
        if (!needs?.ok) return answer(503, {ok:false, error:"unavailable"});
      }
      const fresh = await api.fresh();
      const row = fresh.threads?.[tid];
      if (!fresh.ok) return answer(503, {ok:false, error:"unavailable"});
      if (!row) return answer(409, {ok:false, error:"missing"});
      if (row.isSubagent) return answer(409, {ok:false, error:"deferred"});
      if (row.replyId !== replyId) return answer(409, {ok:false, error:"changed"});
      if (action === "leave" && !api.confirmLeave(q.get("tab"),tid,replyId)) return answer(409, {ok:false,error:"changed"});
      const out = action === "leave" ? {ok:true, thread:api.snapshot().threads[tid]}
        : api.applyHold({threadId:tid,replyId,action,expectedAt:Number(q.get("expectedAt"))}, q.get("tab"));
      if (!out.ok) return answer(400, out);
      if (action === "done") {
        // Complete the save or rollback before the client can see a result
        // and retry. A failed check is not evidence of a different reply.
        const validate = async () => {
          if (!out.thread.manualDoneReady) return out.thread.groupBlocked ? null : "deferred";
          const replies = await dispatchReadingAction(tid, replyId, action, api.snapshot());
          if (!replies) return "deferred";
          const needs = await needsTick();
          const checked = await api.fresh();
          if (!needs?.ok || !checked.ok) return "unavailable";
          if (!api.confirmDone(q.get("tab"),tid,out.thread.holdAt,replies)) {
            const current = checked.threads[tid];
            if (!current) return "missing";
            if (current.replyId !== replyId) return "changed";
            return current?.holdMode === "keep" ? "superseded" : "deferred";
          }
          out.manual = replies;
          out.verifiedAt = Date.now();
          return null;
        };
        let error = "unavailable";
        try {
          error = await validate();
        } finally {
          api.finishDone(tid, out.thread.holdAt, !error);
        }
        if (error) return answer(error === "unavailable" ? 503 : 409, {ok:false, error});
      } else if (action === "leave") {
        if (await dispatchReadingAction(tid, replyId, action, api.snapshot())) {
          await api.fresh();
          out.thread = {state:"none", replyId};
        }
      }
      return answer(200, out);
    }).catch(() => answer(503, {ok:false, error:"unavailable"}));
  }
  if (p === "/font-catalog") return send(res, 200, FONT_CATALOG, { ...cors, "Content-Type": "application/json" });
  if (p === "/font-about") return send(res, 200, FONT_ABOUT, { ...cors, "Content-Type": "application/json" });
  if (p === "/history") {
    const since = Number(url.searchParams.get("since"));
    return send(res, 200, JSON.stringify({ now: Date.now(), samples: history.read(Number.isFinite(since) ? since : 0) }), { ...cors, "Content-Type": "application/json" });
  }
  if (p.startsWith("/fonts/")) {
    const name = p.slice("/fonts/".length);
    if (!FONT_FILES.has(name)) return send(res, 404, "not found", cors);
    try {
      return send(res, 200, fs.readFileSync(path.join(DIR, "fonts", name)), { ...cors, "Content-Type": name.endsWith(".woff2") ? "font/woff2" : "text/plain; charset=utf-8", "Cache-Control": "max-age=86400" });
    } catch {
      return send(res, 404, "not installed", cors);
    }
  }
  if (p === "/state") {
    lastActive = Date.now();
    const fresh = url.searchParams.get("fresh") === "1";
    const tools = currentTools();
    const thread = url.searchParams.get("thread");
    const localEnvironment = localEnvironmentId();
    const routing = claudeRouting(thread, url.searchParams.get("env"), localEnvironment);
    return Promise.all([usageFor(fresh, tools), routing]).then(([u, claude]) => {
      const st = tools.handover ? handoverState() : null;
      send(res, 200, JSON.stringify({
        ...checkState(),
        screen: screenResults().filter(x => x.version === currentFiles().version),
        now: Date.now(),
        localEnvironmentId: localEnvironment,
        ...claude,
        usage: u,
        tools,
        handover: { mode: typeof st?.mode === "string" ? st.mode : null, chain: thread ? chainView(st, thread) : null },
      }), { ...cors, "Content-Type": "application/json" });
    }, () => send(res, 500, "error", cors));
  }
  if (p === "/screen") {
    const code = screenReport(url.searchParams);
    if (code !== 204) log(`screen ${code} ${screenWhy}`);
    return send(res, code, "", cors);
  }
  if (p === "/diag") {
    writeDiag(diagEntry(url.searchParams));
    return send(res, 204, "", cors);
  }
  return send(res, 404, "not found", cors);
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  const server = http.createServer((req, res) => {
    try {
      handler(req, res);
    } catch (error) {
      log(`error: ${error.message}`);
      if (!res.headersSent) send(res, 500, "error");
    }
  });
  server.headersTimeout = 10_000;
  server.requestTimeout = 30_000;
  history.load();
  setInterval(() => history.compact(), 6 * 3600_000).unref();
  setTimeout(() => burn.recalibrate(), 5_000).unref(); // then every 6 h
  setInterval(() => burn.recalibrate(), 6 * 3600_000).unref();
  server.listen(LISTEN_PORT, "127.0.0.1", () => {
    const { address, port } = server.address();
    log(`t3-extras listening on ${address}:${port}`);
  });
  server.on("error", (error) => {
    log(`listen failed: ${error.message}`);
    process.exit(1);
  });
}
