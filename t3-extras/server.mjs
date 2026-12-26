#!/usr/bin/env node
/**
 * t3-extras: a small read-only service for T3 Code (Nightly) add-ons.
 * Listens on 127.0.0.1:8793 only (never the tailnet). The keeper's inline loader in T3's
 * index.html fetches /extras.js and /extras.css from here.
 * Every request carries this install's token (?k=), which only that page has.
 *
 *   GET /extras.js, /extras.css, /extras.sig
 *                                   the add-ons and the signature the loader checks
 *   GET /grouping                   compatibility shim backed by /thread-times (id, ageAt, settledAt, snoozedUntil)
 *   GET /version                    changes whenever those files change (reload on focus)
 *   GET /fonts/<file>               bundled fonts and their licences, allowlisted names only
 *   GET /font-catalog               the font pickers' list (fonts.json, public fields only)
 *   GET /font-about                 "About this font" records (font-about.json, public fields only)
 *   GET /state?thread=<id>[&fresh=1] usage snapshot and the handover chain
 *   GET /history[?since=<ms>]       bounded usage history samples (usage-history.jsonl)
 *   GET /burn                       per-thread burn tiers (no titles, text or paths)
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
  PORT, guard, usageView, labsFromView, antigravityView, antigravityLabsFromView, grokView, grokLabsFromView,
  historySample, indexHandoverState, chainView, diagEntry, fontCatalogProjection, fontAboutProjection,
} from "./lib.mjs";
import { createHistory } from "./history.mjs";
import { createBurn } from "./burn.mjs";
import { payloadVersion } from "./payload.mjs";
import { openPrivate, writeAtomicPrivate, READ_ONLY, WRITE_APPEND } from "./private-file.mjs";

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
const DIAG_LOG = path.join(DIR, "diag.log");
const SERVER_LOG = process.env.T3X_SERVER_LOG || path.join(DIR, "server.log");
const SERVER_LOG_MAX_BYTES = 256 * 1024;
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
// This install's page token (sign.mjs makes it, the keeper puts it in T3's page). Without one, nothing is answered.
const TOKEN = (() => {
  try { return JSON.parse(fs.readFileSync(path.join(DIR, "loader-key.json"), "utf8")).token; } catch { return null; }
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
let burnTickVersion = 0;
let burnHasActiveThreads = false;
function burnTick() {
  burnTicking ??= burn.tick().catch(() => {}).finally(() => {
    burnTickVersion++;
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
let needsLastErr = null;
function needsTick() {
  if (needsCatchupTimer) { clearTimeout(needsCatchupTimer); needsCatchupTimer = null; }
  needsTicking ??= loadNeeds().then((api) => (api ? api.tick() : null)).then((snap) => {
    if (snap) needsLastErr = snap.error || "none";
    if (snap?.stats?.partial && Date.now() - needsAskedAt < ACTIVE_FOR_MS && !needsCatchupTimer) {
      needsCatchupTimer = setTimeout(() => {
        needsCatchupTimer = null;
        if (Date.now() - needsAskedAt < ACTIVE_FOR_MS) needsTick();
      }, 1500);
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
      });
    })();
  }
  return settleLoad;
}
let settleLastMs = null;
function settleTick() {
  settleTicking ??= loadSettle().then(async (api) => {
    if (!api) return null;
    const snap = await api.tick();
    const ms = api.workerStats?.()?.lastDurationMs;
    if (typeof ms === "number") settleLastMs = ms;
    return snap;
  }).catch(() => {}).finally(() => {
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
let threadTimesLastMs = null;
function threadTimesTick() {
  threadTimesTicking ??= loadThreadTimes().then(async (api) => {
    if (!api) return null;
    const snap = await api.tick();
    const ms = api.workerStats?.()?.lastDurationMs;
    if (typeof ms === "number") threadTimesLastMs = ms;
    return snap;
  }).catch(() => {}).finally(() => {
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

// ---------- static files & mtime-cached metadata ----------

function fileStamp(file) {
  try {
    const st = fs.statSync(file);
    return `${st.ino}:${st.mtimeMs}:${st.size}`;
  } catch {
    return "missing";
  }
}

const PUBLIC_DIR = path.join(DIR, "public");
const PUBLIC_ACTIVE = path.join(PUBLIC_DIR, "active.json");
const PUBLIC_JS = path.join(PUBLIC_DIR, "extras.js");
const PUBLIC_CSS = path.join(PUBLIC_DIR, "extras.css");
const PUBLIC_SIG = path.join(PUBLIC_DIR, "extras.sig");

function resolveActivePublicDir() {
  try {
    const raw = JSON.parse(fs.readFileSync(PUBLIC_ACTIVE, "utf8"));
    const dir = typeof raw?.dir === "string" ? raw.dir : "";
    if (!/^releases\/[a-zA-Z0-9._-]+$/.test(dir)) return null;
    const resolved = path.join(PUBLIC_DIR, dir);
    if (fs.existsSync(path.join(resolved, "extras.js")) && fs.existsSync(path.join(resolved, "extras.css"))) {
      return resolved;
    }
  } catch {}
  return null;
}
function publicStamp() {
  const activeStamp = fileStamp(PUBLIC_ACTIVE);
  const activeDir = activeStamp !== "missing" ? resolveActivePublicDir() : null;
  if (activeDir) {
    return `active:${activeStamp}|${fileStamp(path.join(activeDir, "extras.js"))}|${fileStamp(path.join(activeDir, "extras.css"))}|${fileStamp(path.join(activeDir, "extras.sig"))}`;
  }
  return `${fileStamp(PUBLIC_JS)}|${fileStamp(PUBLIC_CSS)}|${fileStamp(PUBLIC_SIG)}`;
}
function readPublic() {
  const activeDir = resolveActivePublicDir();
  const base = activeDir || PUBLIC_DIR;
  const js = fs.readFileSync(path.join(base, "extras.js"));
  const css = fs.readFileSync(path.join(base, "extras.css"));
  let sig = null;
  try {
    sig = fs.readFileSync(path.join(base, "extras.sig"));
  } catch {}
  return { js, css, sig, version: payloadVersion(js, css) };
}
let filesStamp = publicStamp();
let files = readPublic();
let filesCheckedAt = Date.now();
function currentFiles() {
  // Stat at most once a second; only re-read and SHA-256 hash when mtime/size changed.
  const now = Date.now();
  if (now - filesCheckedAt > 1000) {
    filesCheckedAt = now;
    const stamp = publicStamp();
    if (stamp !== filesStamp) {
      try {
        files = readPublic();
        filesStamp = stamp;
      } catch (error) {
        log(`public files unreadable: ${error.message}`);
      }
    }
  }
  return files;
}

// The build T3 is running, from the keeper's record: a few row layouts depend on it.
const KEEPER_STATE = process.env.T3X_KEEPER_STATE || path.join(os.homedir(), ".local/share/t3-sidebar-keeper/state.json");
let buildCache = { stamp: null, value: null };
function t3Build() {
  const stamp = fileStamp(KEEPER_STATE);
  if (stamp === buildCache.stamp) return buildCache.value;
  let value = null;
  if (stamp !== "missing") {
    try {
      const full = JSON.parse(fs.readFileSync(KEEPER_STATE, "utf8")).build;
      if (/^[0-9][A-Za-z0-9.+-]{0,99}$/.test(full)) value = { full, label: /-nightly\.\d+\.(\d+)$/.exec(full)?.[1] ?? full };
    } catch {}
  }
  buildCache = { stamp, value };
  return value;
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

function executableFile(file) {
  try {
    const st = fs.statSync(file);
    return st.isFile() && (st.mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

const HAS_TOOL_ENV_OVERRIDE = Boolean(
  process.env.T3X_LAB_USAGE || process.env.T3X_HANDOVER_BIN || process.env.T3X_ANTIGRAVITY_USAGE || process.env.T3X_GROK_USAGE,
);
const TOOLS_TTL_MS = process.env.T3X_TOOLS_TTL_MS !== undefined
  ? Math.max(0, Number(process.env.T3X_TOOLS_TTL_MS) || 0)
  : (HAS_TOOL_ENV_OVERRIDE ? 0 : 5_000);
let toolsCache = { at: 0, value: null };

function currentTools(bypassCache = false) {
  const now = Date.now();
  if (!bypassCache && TOOLS_TTL_MS > 0 && toolsCache.value && now - toolsCache.at < TOOLS_TTL_MS) {
    return toolsCache.value;
  }
  const value = {
    labUsage: executableFile(LAB_USAGE),
    handover: executableFile(HANDOVER_BIN),
    antigravityUsage: executableFile(ANTIGRAVITY_USAGE),
    grokUsage: executableFile(GROK_USAGE),
  };
  toolsCache = { at: now, value };
  return value;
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
      const view = usageView(JSON.parse(stdout), fetchedAt);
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
    const labs = Array.isArray(viewOrLabs) ? viewOrLabs : (viewOrLabs?.labs ?? []);
    const samples = [];
    const fresh = (ts) => typeof ts === "number" && at - ts <= SAMPLE_MAX_AGE_MS;
    for (const lab of labs) {
      for (const w of lab.windows) {
        if (w.live && fresh(w.fetchedAt)) samples.push(historySample(lab.id, w.role, w, w.fetchedAt));
      }
      const week = lab.windows.find((w) => w.role === "long");
      if (!week?.live || !fresh(week.fetchedAt)) continue;
      for (const s of lab.verdict?.scoped ?? []) {
        const model = String(s?.model ?? "").trim().toLowerCase();
        if (!/^[a-z0-9]+$/.test(model)) continue;
        const resetsAt = typeof s?.resetsAt === "number" ? s.resetsAt : week.resetsAt;
        samples.push(historySample(lab.id, `scoped:${model}`, { usedPct: s.usedPct, resetsAt, lengthSec: week.lengthSec }, week.fetchedAt));
      }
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
  const hasLu = waits.length ? executableFile(LAB_USAGE) : tools.labUsage;
  const hasAg = waits.length ? executableFile(ANTIGRAVITY_USAGE) : tools.antigravityUsage;
  const hasGrok = waits.length ? executableFile(GROK_USAGE) : tools.grokUsage;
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

// ---------- handover (read only, indexed into O(1) Maps on mtime/size change) ----------

let handover = { stamp: null, state: null };
function handoverState() {
  const stamp = fileStamp(HANDOVER_STATE);
  if (stamp === handover.stamp) return handover.state;
  if (stamp === "missing") {
    handover = { stamp, state: null };
    return null;
  }
  try {
    handover = { stamp, state: indexHandoverState(JSON.parse(fs.readFileSync(HANDOVER_STATE, "utf8"))) };
  } catch {
    handover = { stamp: null, state: null };
  }
  return handover.state;
}

let envIdCache = { stamp: null, value: null };
function localEnvironmentId() {
  const stamp = fileStamp(ENV_ID_FILE);
  if (stamp === envIdCache.stamp) return envIdCache.value;
  let value = null;
  if (stamp !== "missing") {
    try {
      const id = fs.readFileSync(ENV_ID_FILE, "utf8").trim();
      if (/^[A-Za-z0-9:_-]{1,100}$/.test(id)) value = id;
    } catch {}
  }
  envIdCache = { stamp, value };
  return value;
}

// ---------- server.log startup rotation ----------

export function rotateServerLog(logFile = SERVER_LOG, maxBytes = SERVER_LOG_MAX_BYTES) {
  let fd;
  try {
    fd = openPrivate(logFile, fs.constants.O_RDWR);
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size <= maxBytes) return false;
    const rotated = `${logFile}.1`;
    try {
      if (fs.lstatSync(rotated).isSymbolicLink()) return false;
    } catch (err) {
      if (err.code !== "ENOENT") return false;
    }
    const readCap = Math.min(st.size, 4 * 1024 * 1024);
    const buf = Buffer.allocUnsafe(readCap);
    const offset = st.size - readCap;
    let pos = 0;
    while (pos < readCap) {
      const n = fs.readSync(fd, buf, pos, readCap - pos, offset + pos);
      if (n <= 0) break;
      pos += n;
    }
    writeAtomicPrivate(rotated, pos === readCap ? buf : buf.subarray(0, pos));
    fs.ftruncateSync(fd, 0);
    return true;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
  }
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

// Each distinct Origin is logged once per outcome (the value only, never the token), so the gate can be checked.
const seenOrigins = new Set();
function noteOrigin(origin, allowed) {
  const line = `origin ${JSON.stringify(typeof origin === "string" ? origin.slice(0, 80) : "(none)")} ${allowed ? "allowed" : "refused"}`;
  if (seenOrigins.has(line) || seenOrigins.size > 50) return;
  seenOrigins.add(line);
  log(line);
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...headers });
  res.end(body);
}

// Pre-serialized JSON snapshot + weak ETag / 304 cache per snapshot endpoint.
function weakEtag(buf) {
  const hash = crypto.createHash("sha256").update(buf).digest("hex").slice(0, 16);
  return `W/"${buf.length.toString(16)}-${hash}"`;
}
function etagMatches(header, etag) {
  if (typeof header !== "string" || !header || !etag) return false;
  if (header.trim() === "*") return true;
  const norm = (s) => s.trim().replace(/^W\//, "");
  const want = norm(etag);
  return header.split(",").some((part) => norm(part) === want);
}
function createSnapshotCache() {
  let entry = { ref: null, key: null, buf: null, etag: null };
  return function sendCached(req, res, { ref = null, key = null, build }, cors) {
    const hit = entry.buf !== null
      && ((ref !== null && entry.ref === ref && entry.key === key)
        || (ref === null && key !== null && entry.key === key));
    if (!hit) {
      const buf = Buffer.from(JSON.stringify(build()));
      entry = { ref, key, buf, etag: weakEtag(buf) };
    }
    if (etagMatches(req.headers["if-none-match"], entry.etag)) {
      res.writeHead(304, { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...cors, ETag: entry.etag });
      res.end();
      return;
    }
    return send(res, 200, entry.buf, { ...cors, ETag: entry.etag, "Content-Type": "application/json" });
  };
}

const settleCache = createSnapshotCache();
const threadTimesCache = createSnapshotCache();
const groupingCache = createSnapshotCache();
const burnCache = createSnapshotCache();
const needsCache = createSnapshotCache();
const historyCache = createSnapshotCache();

export function handler(req, res) {
  const base = `http://127.0.0.1:${LISTEN_PORT}`;
  if (!URL.canParse(req.url, base)) return send(res, 400, "bad request");
  const url = new URL(req.url, base);
  const g = guard(req.headers, url.searchParams.get("k"), TOKEN, LISTEN_PORT);
  url.searchParams.delete("k"); // no route below sees it
  if (!g.hostOk) return send(res, 421, "wrong host");
  noteOrigin(req.headers.origin, g.allowOrigin);
  // Every request must come from T3's own page, so nothing here, /state and /read-hold above all,
  // answers another app's page or a plain navigation.
  if (!g.allowOrigin) return send(res, 403, "only for T3", { Vary: "Origin" });
  const cors = {
    "Access-Control-Allow-Origin": g.allowOrigin,
    "Access-Control-Allow-Private-Network": "true",
    "Access-Control-Expose-Headers": "ETag",
    Vary: "Origin",
  };
  if (req.method === "OPTIONS") {
    return send(res, 204, "", {
      ...cors,
      "Access-Control-Allow-Methods": "GET",
      "Access-Control-Allow-Headers": "If-None-Match",
      "Access-Control-Max-Age": "600",
    });
  }
  if (req.method !== "GET") return send(res, 405, "read only", cors);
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
    const first = threadTimesAskedAt === 0;
    threadTimesAskedAt = Date.now();
    const answer = () => threadTimesSnapshot().then((snap) => {
      if (!res.headersSent) {
        groupingCache(req, res, {
          ref: snap,
          build: () => ({
            ok: Boolean(snap.ok),
            asOf: snap.asOf ?? null,
            localEnvironmentId: snap.localEnvironmentId ?? localEnvironmentId(),
            threads: Object.entries(snap.threads || {}).map(([id, t]) => ({
              id,
              ageAt: t.ageAt ?? null,
              settledAt: t.settledAt ?? null,
              snoozedUntil: t.snoozedUntil ?? null,
            })),
          }),
        }, cors);
      }
    }, () => {
      if (!res.headersSent) send(res, 200, JSON.stringify({ ok: false, asOf: null, localEnvironmentId: localEnvironmentId(), threads: [] }), { ...cors, "Content-Type": "application/json" });
    });
    return first ? Promise.race([threadTimesTick(), new Promise((r) => setTimeout(r, 2_500))]).then(answer, answer) : answer();
  }
  if (p === "/burn") {
    const first = burnAskedAt === 0;
    burnAskedAt = Date.now();
    const answer = () => {
      const key = burnHasActiveThreads ? `${burnTickVersion}:${Math.floor(Date.now() / 5_000)}` : `idle:${burnTickVersion}`;
      return burnCache(req, res, {
        key,
        build: () => {
          const snap = burn.snapshot();
          burnHasActiveThreads = Object.keys(snap.threads || {}).length > 0;
          return snap;
        },
      }, cors);
    };
    return first ? Promise.race([burnTick(), new Promise((r) => setTimeout(r, 3_000))]).then(answer, answer) : answer();
  }
  if (p === "/needs") {
    const first = needsAskedAt === 0;
    needsAskedAt = Date.now();
    const answer = () => needsSnapshot().then((snap) => {
      if (!res.headersSent) needsCache(req, res, { ref: snap, build: () => snap }, cors);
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
      if (fresh && api) {
        const snap = await api.fresh();
        const ms = api.workerStats?.()?.lastDurationMs;
        if (typeof ms === "number") settleLastMs = ms;
        return snap;
      }
      if (first) await settleTick();
      return settleSnapshot();
    }).then(snap => settleCache(req, res, { ref: snap, build: () => snap }, cors),
      () => send(res, 503, "unavailable", cors));
  }
  if (p === "/thread-times") {
    const nowMs = Date.now();
    const first = threadTimesAskedAt === 0;
    const wantFresh = url.searchParams.get("fresh") === "1" && (nowMs - threadTimesFreshAt >= 4_000);
    threadTimesAskedAt = nowMs;
    if (wantFresh) threadTimesFreshAt = nowMs;
    const answer = () => threadTimesSnapshot().then((snap) => {
      if (!res.headersSent) threadTimesCache(req, res, { ref: snap, build: () => snap }, cors);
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
          const checked = await api.fresh();
          if (!checked.ok) return "unavailable";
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
    const samples = history.read(Number.isFinite(since) ? since : 0);
    const key = `${fileStamp(HISTORY_FILE)}:${samples.length}:${samples[0]?.ts ?? 0}:${samples[samples.length - 1]?.ts ?? 0}`;
    return historyCache(req, res, { key, build: () => ({ now: Date.now(), samples }) }, cors);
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
    const tools = currentTools(fresh);
    const thread = url.searchParams.get("thread");
    return usageFor(fresh, tools).then((u) => {
      const st = tools.handover ? handoverState() : null;
      send(res, 200, JSON.stringify({
        version: currentFiles().version,
        t3Build: t3Build(),
        now: Date.now(),
        localEnvironmentId: localEnvironmentId(),
        usage: u,
        tools,
        handover: { mode: typeof st?.mode === "string" ? st.mode : null, chain: thread ? chainView(st, thread) : null },
      }), { ...cors, "Content-Type": "application/json" });
    }, () => send(res, 500, "error", cors));
  }
  if (p === "/diag") {
    const entry = diagEntry(url.searchParams);
    if (Object.keys(entry).length) {
      const extra = new URLSearchParams();
      if (!Object.hasOwn(entry, "wSettleMs") && settleLastMs !== null) extra.set("wSettleMs", String(Math.min(999999, Math.max(0, Math.round(settleLastMs)))));
      if (!Object.hasOwn(entry, "wTimesMs") && threadTimesLastMs !== null) extra.set("wTimesMs", String(Math.min(999999, Math.max(0, Math.round(threadTimesLastMs)))));
      if (!Object.hasOwn(entry, "wNeedsErr") && needsLastErr !== null) extra.set("wNeedsErr", String(needsLastErr));
      writeDiag({ ...entry, ...diagEntry(extra) });
    }
    return send(res, 204, "", cors);
  }
  return send(res, 404, "not found", cors);
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  rotateServerLog();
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
  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    try { burn.close(); } catch {}
    try { needsLoad?.then((api) => api?.dispose?.()).catch(() => {}); } catch {}
    try { settleLoad?.then((api) => api?.dispose?.()).catch(() => {}); } catch {}
    try { threadTimesLoad?.then((api) => api?.dispose?.()).catch(() => {}); } catch {}
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}
