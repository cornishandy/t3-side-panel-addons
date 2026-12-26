#!/usr/bin/env node
/**
 * T3 sidebar keeper: puts two small changes back into T3 Code (Nightly) after every update,
 * without depending on the build's minified names.
 *
 *   extras      client/index.html  a tiny inline loader for the t3-extras add-ons (127.0.0.1:8793),
 *                                  in the room T3's own comments leave in its start-up script
 *   firstClick  desktop main.cjs   acceptFirstMouse on the Mac window, so the first click on an
 *                                  inactive T3 window also clicks (starts at T3's next launch)
 *
 * Each applies fully or not at all, and every file keeps its byte length. Both are worked out from
 * T3's own bytes (this build's backup, once the keeper has written the file), so changing one,
 * switching it off or replacing an older keeper never leaves anything behind.
 *
 * Sidebar mode: the "T3 Sidebar" app saves a request in
 * ~/Library/Application Support/T3 Sidebar/request.json. The loader carries the mode, and only
 * this keeper writes applied.json beside it, after reading the result back from app.asar on disk.
 *
 * Usage:
 *   keeper.mjs --status        what is patched in the installed build
 *   keeper.mjs --apply         patch now (needs write access to the app)
 *   keeper.mjs --auto          launchd entry: patch only after the build's first launch
 *   keeper.mjs --restore       put back this build's original bytes
 *   keeper.mjs --dry-run       patch a temporary copy and report (writes nothing to the app)
 *   keeper.mjs --probe         can this process open app.asar for writing? (changes nothing)
 *   keeper.mjs --disable extras / --enable extras
 *                              take the add-ons loader out, or put it back (kept in disabled.json)
 *
 * Safety:
 *   - Gatekeeper scans a build on its first launch and shows a "damaged" prompt
 *     if it was modified before then, so --auto only patches an app.asar that a
 *     running T3 process has open (same device and inode, checked with lsof).
 *   - Refuses to patch if Electron's asar-integrity fuse is on (T3 would not start).
 *   - Scripts are read with a real parser (vendored acorn), never by pattern.
 *   - The file on disk is swapped atomically: a clone is patched, verified and
 *     renamed over app.asar, so a crash leaves either the old or the new
 *     complete file. The running app keeps the old file open, so the same bytes
 *     are then written into that old copy too; that is what Shift-Cmd-R reloads.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const APP = process.env.T3_APP_PATH || "/Applications/T3 Code (Nightly).app";
const ASAR = process.env.T3_ASAR_PATH || path.join(APP, "Contents/Resources/app.asar");
const HOME = process.env.T3_KEEPER_HOME || path.join(os.homedir(), ".local/share/t3-sidebar-keeper");
const IS_ENTRY = Boolean(process.argv[1] && fs.existsSync(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)));
// Take the code lease before importing replaceable siblings. The installer
// marks maintenance and takes the same lock before replacing files, so a
// concurrent keeper cannot import mixed code during an update.
let entryLease = null;
if (IS_ENTRY) {
  const arg = process.argv[2] ?? "--status";
  const isAuto = arg === "--auto";
  const marker = path.join(HOME, "install-in-progress.json");
  const busy = (message = "The keeper is being updated. Try again.") => {
    if (entryLease !== null) fs.closeSync(entryLease);
    process.stdout.write(`${JSON.stringify({ ok: false, error: "busy", message })}\n`);
    process.exit(75);
  };
  if (fs.existsSync(marker)) busy();
  fs.mkdirSync(HOME, { recursive: true, mode: 0o700 });
  entryLease = fs.openSync(path.join(HOME, "code.flock"), "a+", 0o600);
  const waitSec = isAuto ? "0" : "2";
  const locked = spawnSync("/usr/bin/lockf", ["-s", "-t", waitSec, "3"], { stdio: ["ignore", "pipe", "pipe", entryLease], timeout: 5000 });
  if (locked.status === 75) {
    if (fs.existsSync(marker)) busy();
    if (isAuto) {
      fs.closeSync(entryLease);
      process.exit(0);
    }
    busy("Another keeper run is active. Try again.");
  }
  if (locked.status !== 0) {
    fs.closeSync(entryLease);
    throw new Error(`code lease failed (${locked.error?.code ?? locked.status})`);
  }
  if (fs.existsSync(marker)) busy();
}
const acorn = await import("./vendor/acorn/acorn.mjs");
const STATE = path.join(HOME, "state.json");
const DISABLED = path.join(HOME, "disabled.json");
const BACKUPS = path.join(HOME, "backups");
const USER_DATA = process.env.T3_USER_DATA_DIR || path.join(os.homedir(), "Library/Application Support/t3code-v2");
const FRAMEWORK = path.join(APP, "Contents/Frameworks/Electron Framework.framework/Electron Framework");
const KEEP_BACKUPS = 3;
const KEEPER_VERSION = 26; // bump when units change so --auto re-checks an already-handled build
const MIN_FREE_BYTES = 1024 ** 3;
const TMP_PREFIX = ".app.asar.t3-keeper-";
const PARSE = { ecmaVersion: "latest", allowHashBang: true };
const CLIENT = "apps/server/dist/client";
const INDEX = `${CLIENT}/index.html`;
const DESKTOP_MAIN = "apps/desktop/dist-electron/main.cjs";

// ---------- sidebar mode (custom add-ons sidebar, or T3's own) ----------
const SIDEBAR_DIR = process.env.T3_SIDEBAR_DIR || path.join(os.homedir(), "Library/Application Support/T3 Sidebar");
const SIDEBAR_REQUEST = path.join(SIDEBAR_DIR, "request.json");
const SIDEBAR_RECEIPT = path.join(SIDEBAR_DIR, "applied.json");
const SIDEBAR_MODES = ["custom", "native"];
const KEEP_VERIFIED_BUILDS = 5;

/** The app's saved choice. Missing means custom (today's behaviour); unreadable keeps the last verified mode. */
function readSidebarRequest() {
  let raw;
  try {
    raw = fs.readFileSync(SIDEBAR_REQUEST, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return { mode: "custom", generation: null };
    return { mode: null, generation: null, error: `the saved choice could not be read (${error.code})` };
  }
  try {
    const r = JSON.parse(raw);
    if (SIDEBAR_MODES.includes(r?.mode) && typeof r.generation === "string" && /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$/.test(r.generation)) {
      return { mode: r.mode, generation: r.generation.toUpperCase() };
    }
  } catch {}
  return { mode: null, generation: null, error: "the saved choice is not a valid sidebar request" };
}

function readSidebarReceipt() {
  try {
    const r = JSON.parse(fs.readFileSync(SIDEBAR_RECEIPT, "utf8"));
    return r && typeof r === "object" ? r : {};
  } catch {
    return {};
  }
}

/** The mode to stage, and a key that changes whenever the request does (so --auto re-runs once per request). */
function sidebarTarget(request = readSidebarRequest()) {
  const mode = request.mode ?? readSidebarReceipt().verified?.find((v) => SIDEBAR_MODES.includes(v?.mode))?.mode ?? "custom";
  return { mode, generation: request.generation, error: request.error ?? null, key: request.error ? `unreadable:${mode}` : `${mode}:${request.generation}` };
}

/**
 * Record what is on disk for this build and request. Verified only when the loader read
 * back from app.asar matches the requested mode. Per-build history, newest first.
 */
function writeSidebarReceipt({ target, version, check = null, live = null, reason = null, state = null, dropVersion = false }) {
  const prev = readSidebarReceipt();
  const at = new Date().toISOString();
  // An unreadable request is never "verified", even though disk keeps the last good mode.
  const ok = !state && Boolean(check?.ok) && !reason && !target.error;
  const kept = Array.isArray(prev.verified) ? prev.verified.filter((v) => v && typeof v.version === "string") : [];
  let verified = ok || dropVersion || state === "restored" ? kept.filter((v) => v.version !== version) : kept;
  if (ok) verified = [{ version, build: buildLabel(version), mode: target.mode, generation: target.generation, at }, ...verified];
  const receipt = {
    state: state ?? (ok ? "verified" : "failed"),
    version,
    build: buildLabel(version),
    keeperVersion: KEEPER_VERSION,
    mode: target.mode,
    generation: target.generation,
    at,
    live: ok ? live : (state === "waiting" ? live : null),
    reason: ok ? null : (reason ?? target.error ?? check?.reason ?? "the result on disk did not match the request"),
    units: check?.units ?? null,
    verified: verified.slice(0, KEEP_VERIFIED_BUILDS),
  };
  try {
    fs.mkdirSync(SIDEBAR_DIR, { recursive: true, mode: 0o700 });
    writeFileDurable(SIDEBAR_RECEIPT, JSON.stringify(receipt, null, 2));
  } catch (error) {
    log(`sidebar receipt: ${error.message}`);
  }
  return receipt;
}

function buildLabel(version) { return /-nightly\.\d+\.(\d+)$/.exec(version ?? "")?.[1] ?? version; }

// ---------- the add-ons loader ----------

// T3's renderer is t3code://app with a CSP that refuses remote <script src> and <link>, but
// allows inline scripts and fetch() to http:. So the loader fetches the add-ons' code from the
// loopback service and inserts it inline. It re-fetches when /version changes, checked only on
// window focus. Silent when the service is down. ASCII only and no "<" inside, so its bytes are
// exact and "</script>" ends it. Bump the number in EXTRAS_ID when the loader changes.
// loader-key.json (made by t3-extras/install.sh) gives it two things at patch time: the public key
// that signs the add-ons, and the token the service asks for on every request. T3 strips its own
// Origin header, so the token is what tells the service that a request comes from this page. The
// add-ons get it through window.t3xKey, which they delete as they start.
const EXTRAS_ID = "t3x-boot-4";
const LOADER_KEY = process.env.T3X_LOADER_KEY || path.join(os.homedir(), ".local/share/t3-extras/loader-key.json");

/** Which loader-key.json the last pass saw ("missing" when none), so a new key or token re-patches the loader. */
function loaderKeyId() {
  try {
    return sha(fs.readFileSync(LOADER_KEY));
  } catch {
    return "missing";
  }
}

/** The public key and token, or null when either is missing or malformed. */
function readLoader() {
  try {
    const { spki, token } = JSON.parse(fs.readFileSync(LOADER_KEY, "utf8"));
    const ok = (v, shape) => typeof v === "string" && shape.test(v);
    if (ok(spki, /^[A-Za-z0-9+/]{1,200}=*$/) && ok(token, /^[0-9a-f]{32}$/)) return { spki, token };
  } catch {}
  return null;
}

function extrasBoot({ spki, token }, mode = "custom") {
  // The mode is part of this page's bytes: set synchronously in <head>, before the add-ons
  // (or any network reply) can run, and fixed for the whole page load.
  const body = `(()=>{try{const u="http://127.0.0.1:8793/",t="${token}",d=document,w=window,k="${spki}";` +
    `d.documentElement.setAttribute("data-t3-sidebar-mode","${mode}");let v;` +
    `const g=p=>fetch(u+p+"?k="+t,{cache:"no-store"}).then(r=>r.ok?r.text():Promise.reject()),` +
    `b=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0)),` +
    `L=()=>Promise.all([g("version"),g("extras.css"),g("extras.js"),g("extras.sig")]).then(([n,c,j,sg])=>` +
    `crypto.subtle.importKey("spki",b(k),{name:"ECDSA",namedCurve:"P-256"},!1,["verify"]).then(K=>` +
    `crypto.subtle.verify({name:"ECDSA",hash:"SHA-256"},K,b(sg.trim()),new TextEncoder().encode(JSON.stringify(["t3x1",n,c,j]))))` +
    `.then(ok=>{if(!ok)return;v=n;try{w.t3xTeardown&&w.t3xTeardown()}catch(e){}` +
    `d.querySelectorAll("#t3x-css,#t3x-js").forEach(x=>x.remove());w.t3xKey=t;` +
    `const s=d.createElement("style"),e=d.createElement("script");s.id="t3x-css";s.textContent=c;e.id="t3x-js";e.textContent=j;d.head.append(s,e)}))` +
    `.catch(()=>{});w.addEventListener("focus",()=>{g("version").then(n=>{n!==v&&L()}).catch(()=>{})});L()}catch(e){}})()`;
  if (!SIDEBAR_MODES.includes(mode) || body.includes("<") || !/^[\x20-\x7e]*$/.test(body)) throw new Error("the loader is malformed");
  return `<script id="${EXTRAS_ID}">${body}</script>`;
}

// ---------- small helpers ----------

const sha = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

function log(message) {
  console.log(`${new Date().toISOString()} ${message}`);
}

function notify(message) {
  if (process.env.T3_KEEPER_QUIET) return false;
  return spawnSync("/usr/bin/osascript", ["-e", `display notification ${JSON.stringify(message)} with title "T3 sidebar fix"`]).status === 0;
}

function writeFileDurable(file, data) {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    const fd = fs.openSync(tmp, "w", 0o600);
    try {
      writeAt(fd, buf, 0);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    if (!fs.readFileSync(tmp).equals(buf)) throw new Error(`${path.basename(file)} was not written completely`);
    fs.renameSync(tmp, file);
  } catch (error) {
    try { fs.rmSync(tmp, { force: true }); } catch {}
    throw error;
  }
}

function loadState() {
  try {
    return JSON.parse(fs.readFileSync(STATE, "utf8"));
  } catch {
    return {};
  }
}

function saveState(state) {
  fs.mkdirSync(HOME, { recursive: true });
  writeFileDurable(STATE, JSON.stringify({ ...state, updatedAt: new Date().toISOString() }, null, 2));
}

// ---------- app.asar ----------

function readLayout(fd) {
  const head = Buffer.alloc(16);
  fs.readSync(fd, head, 0, 16, 0);
  const headerSize = head.readUInt32LE(12);
  const headerBuf = Buffer.alloc(headerSize);
  fs.readSync(fd, headerBuf, 0, headerSize, 16);
  const header = JSON.parse(headerBuf.toString("utf8"));
  // Re-serializing must reproduce the header exactly, or offsets can't be trusted.
  if (Buffer.byteLength(JSON.stringify(header)) !== headerSize) {
    throw new Error("app.asar header does not round-trip; refusing to patch");
  }
  return { header, headerSize, headerBuf, dataOffset: 8 + head.readUInt32LE(4) };
}

function entryAt(header, rel) {
  let node = header;
  for (const part of rel.split("/")) node = node?.files?.[part];
  return node ?? null;
}

function readAt(fd, at, size) {
  const buf = Buffer.alloc(size);
  let off = 0;
  while (off < size) {
    const n = fs.readSync(fd, buf, off, size - off, at + off);
    if (n <= 0) throw new Error("short read from app.asar");
    off += n;
  }
  return buf;
}

function writeAt(fd, buf, at) {
  let off = 0;
  while (off < buf.length) {
    const n = fs.writeSync(fd, buf, off, buf.length - off, at + off);
    if (n <= 0) throw new Error("short write to app.asar");
    off += n;
  }
}

function readEntry(fd, layout, rel) {
  const entry = entryAt(layout.header, rel);
  if (!entry || entry.unpacked || typeof entry.size !== "number") throw new Error(`missing ${rel}`);
  return readAt(fd, layout.dataOffset + Number(entry.offset), entry.size);
}

function integrityOf(buf, blockSize) {
  const blocks = [];
  for (let i = 0; i < buf.length; i += blockSize) blocks.push(sha(buf.subarray(i, i + blockSize)));
  return { algorithm: "SHA256", hash: sha(buf), blockSize, blocks };
}

/** Write file bodies, then the header with fresh integrity hashes; read everything back. */
function writeEntries(fd, layout, items) {
  const header = structuredClone(layout.header);
  const writes = [];
  for (const { rel, buf } of items) {
    const entry = entryAt(header, rel);
    if (!entry || buf.length !== entry.size) throw new Error(`size mismatch for ${rel}`);
    entry.integrity = integrityOf(buf, entry.integrity?.blockSize ?? 4194304);
    writes.push({ buf, at: layout.dataOffset + Number(entry.offset) });
  }
  const headerBuf = Buffer.from(JSON.stringify(header), "utf8");
  if (headerBuf.length !== layout.headerSize) throw new Error("header length changed; nothing written");
  for (const w of writes) writeAt(fd, w.buf, w.at);
  writeAt(fd, headerBuf, 16);
  fs.fsyncSync(fd);
  for (const w of writes) {
    if (!readAt(fd, w.at, w.buf.length).equals(w.buf)) throw new Error("read-back after write did not match");
  }
  if (!readAt(fd, 16, headerBuf.length).equals(headerBuf)) throw new Error("header read-back did not match");
}

function asarIdentity(file = ASAR) {
  const st = fs.statSync(file);
  return { dev: st.dev, ino: st.ino, size: st.size, birthtimeMs: st.birthtimeMs, mtimeMs: st.mtimeMs };
}

function identityOfFd(fd) {
  const st = fs.fstatSync(fd);
  return { dev: st.dev, ino: st.ino, size: st.size, birthtimeMs: st.birthtimeMs, mtimeMs: st.mtimeMs };
}

// Not dev: APFS gave /Applications a new device number at a Mac restart (19 Oct 2026), which
// made the keeper treat its own output as a stranger's and overwrite that build's backup.
const sameFile = (a, b) => a.ino === b.ino && a.size === b.size && a.birthtimeMs === b.birthtimeMs;

// ---------- atomic commit ----------

function removeStaleTemps() {
  const dir = path.dirname(ASAR);
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((n) => n.startsWith(TMP_PREFIX));
  } catch {
    return;
  }
  for (const name of names) {
    const pid = Number(name.slice(TMP_PREFIX.length));
    if (pid && pid !== process.pid) {
      try {
        process.kill(pid, 0);
        continue; // its writer is still running
      } catch {}
    }
    fs.rmSync(path.join(dir, name), { force: true });
    log(`removed leftover ${name}`);
  }
}

function fsyncDir(dir) {
  try {
    const fd = fs.openSync(dir, "r");
    try {
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  } catch {}
}

/** [first, last + 1) byte span where two equal-length buffers differ, or null. */
function changedSpan(a, b) {
  let start = 0;
  while (start < a.length && a[start] === b[start]) start++;
  if (start === a.length) return null;
  let end = a.length;
  while (end > start && a[end - 1] === b[end - 1]) end--;
  return [start, end];
}

/**
 * Write the changed span of each UI file into the copy the running app has open, as a
 * single write per file, so a killed keeper leaves every file wholly old or wholly new
 * (the desktop file is already loaded, so it is left alone). On a failed or short write the
 * original bytes are put back. Returns "updated", "rolled-back" or "torn".
 */
function liveUpdate(fd, layout, items, hooks = {}) {
  const written = [];
  try {
    for (const f of items.filter((x) => x.live)) {
      const base = layout.dataOffset + Number(entryAt(layout.header, f.rel).offset);
      const span = changedSpan(f.original, f.buf);
      if (!span) continue;
      const [start, end] = span;
      written.push({ at: base + start, before: f.original.subarray(start, end) });
      hooks.liveWrite?.(f.rel, start);
      const n = fs.writeSync(fd, f.buf, start, end - start, base + start);
      if (n !== end - start) throw new Error("short write");
      if (!readAt(fd, base, f.buf.length).equals(f.buf)) throw new Error("read-back did not match");
    }
    return "updated";
  } catch (error) {
    let state = "rolled-back";
    for (const w of written.reverse()) {
      try {
        writeAt(fd, w.before, w.at);
      } catch {
        state = "torn";
      }
    }
    log(`the open T3 window's copy was not updated (${error.message}); ${state}`);
    return state;
  }
}

/**
 * A sidebar-mode switch on the keeper's own output while T3 has that same file open: write
 * the page into it in place, so the copy T3 reads on Shift-Cmd-R is the copy on
 * disk. (A clone and rename would leave T3 on the old copy, and the next switch could then only
 * show after a restart.) Same checks as commit; same-length edits; read back after writing.
 */
function commitInPlace({ checked, version, layout, items, guard = () => true }) {
  const fuse = integrityFuse();
  if (fuse !== "off") throw new Error(`Electron asar integrity check is ${fuse}; patching would stop T3 starting`);
  const statfs = fs.statfsSync(path.dirname(ASAR));
  if (statfs.bavail * statfs.bsize < MIN_FREE_BYTES) throw new Error("less than 1 GB free on the app volume; refusing to patch");
  const fd = fs.openSync(ASAR, "r+");
  const written = [];
  try {
    if (!sameFile(identityOfFd(fd), checked)) throw new Error("app.asar was replaced; will retry");
    const now = readLayout(fd);
    if (!now.headerBuf.equals(layout.headerBuf)) throw new Error("app.asar changed while planning; will retry");
    // The same header writeEntries would produce (each file's integrity hash), as changed spans only.
    const header = structuredClone(now.header);
    const spans = [];
    for (const f of items) {
      if (!readEntry(fd, now, f.rel).equals(f.original)) throw new Error(`${f.rel} changed while planning; will retry`);
      const entry = entryAt(header, f.rel);
      if (!entry || f.buf.length !== entry.size) throw new Error(`size mismatch for ${f.rel}`);
      entry.integrity = integrityOf(f.buf, entry.integrity?.blockSize ?? 4194304);
      const span = changedSpan(f.original, f.buf);
      if (span) spans.push({ at: now.dataOffset + Number(entry.offset) + span[0], bytes: f.buf.subarray(span[0], span[1]), before: f.original.subarray(span[0], span[1]) });
    }
    const headerBuf = Buffer.from(JSON.stringify(header), "utf8");
    if (headerBuf.length !== now.headerSize) throw new Error("header length changed; nothing written");
    const hspan = changedSpan(now.headerBuf, headerBuf);
    if (hspan) spans.push({ at: 16 + hspan[0], bytes: headerBuf.subarray(hspan[0], hspan[1]), before: now.headerBuf.subarray(hspan[0], hspan[1]) });
    // Last-moment checks, as commit makes before its rename.
    if (bundleVersion() !== version) throw new Error("T3 was updated meanwhile; will retry");
    if (!guard()) throw new Error("T3 for this build is no longer running; will retry");
    if (!sameFile(asarIdentity(), checked)) throw new Error("app.asar was replaced; will retry");
    for (const w of spans) {
      written.push(w);
      const n = fs.writeSync(fd, w.bytes, 0, w.bytes.length, w.at);
      if (n !== w.bytes.length) throw new Error("short write");
    }
    fs.fsyncSync(fd);
    for (const f of items) {
      if (!readEntry(fd, now, f.rel).equals(f.buf)) throw new Error(`${f.rel} did not read back`);
    }
    if (!readAt(fd, 16, headerBuf.length).equals(headerBuf)) throw new Error("header read-back did not match");
    return { live: "updated", produced: identityOfFd(fd) };
  } catch (error) {
    // Put back every span already written, newest first, so the file is the old one again.
    let torn = false;
    for (const w of written.reverse()) {
      try {
        const n = fs.writeSync(fd, w.before, 0, w.before.length, w.at);
        if (n !== w.before.length) torn = true;
      } catch {
        torn = true;
      }
    }
    try { fs.fsyncSync(fd); } catch {}
    if (written.length) log(`in-place sidebar write failed (${error.message}); ${torn ? "torn: run --restore" : "rolled back"}`);
    throw torn ? new Error(`${error.message}; the rollback was incomplete, run --restore`) : error;
  } finally {
    fs.closeSync(fd);
    clearCaches();
  }
}

/**
 * Patch a clone, verify it, and rename it over app.asar. Then write the same bytes into
 * the old copy, which the running app still has open (live effect after Shift-Cmd-R).
 * "checked" is the app.asar identity that was approved for writing; any other file aborts.
 */
function commit({ checked, version, layout, items, guard = () => true, hooks = {} }) {
  const fuse = integrityFuse();
  if (fuse !== "off") throw new Error(`Electron asar integrity check is ${fuse}; patching would stop T3 starting`);
  const dir = path.dirname(ASAR);
  const free = fs.statfsSync(dir);
  if (free.bavail * free.bsize < MIN_FREE_BYTES) throw new Error("less than 1 GB free disk space");
  const tmp = path.join(dir, `${TMP_PREFIX}${process.pid}`);
  let live = "skipped";
  let produced = null;
  let placingSet = false;
  let renamed = false;
  const prevPlacing = loadState().placing ?? null;
  const oldFd = fs.openSync(ASAR, "r+");
  try {
    if (!sameFile(identityOfFd(oldFd), checked)) throw new Error("app.asar was replaced; will retry");
    const oldLayout = readLayout(oldFd);
    if (!oldLayout.headerBuf.equals(layout.headerBuf)) throw new Error("app.asar changed while planning; will retry");
    for (const f of items) {
      if (!readEntry(oldFd, oldLayout, f.rel).equals(f.original)) throw new Error(`${f.rel} changed while planning; will retry`);
    }
    fs.copyFileSync(ASAR, tmp, fs.constants.COPYFILE_FICLONE | fs.constants.COPYFILE_EXCL); // APFS clone (plain copy elsewhere)
    const tfd = fs.openSync(tmp, "r+");
    try {
      const tmpLayout = readLayout(tfd);
      if (!tmpLayout.headerBuf.equals(layout.headerBuf)) throw new Error("clone differs from the planned app.asar");
      writeEntries(tfd, tmpLayout, items);
      produced = identityOfFd(tfd);
    } finally {
      fs.closeSync(tfd);
    }
    saveState({ ...loadState(), placing: { build: version, identity: produced } }); // first, so a crash after the switch can't lose which file is the keeper's own
    placingSet = true;
    hooks.beforeRename?.();
    // Slow checks first (subprocesses), then the identity stat as the very last step before the switch.
    if (bundleVersion() !== version) throw new Error("T3 was updated meanwhile; will retry");
    if (!guard()) throw new Error("T3 for this build is no longer running; will retry");
    hooks.afterGuard?.();
    if (!sameFile(asarIdentity(), checked)) throw new Error("app.asar was replaced; will retry");
    fs.renameSync(tmp, ASAR);
    renamed = true;
    fsyncDir(dir);
    live = liveUpdate(oldFd, oldLayout, items, hooks);
  } finally {
    if (placingSet && !renamed && produced) {
      try {
        const cur = loadState();
        if (cur.placing && sameFile(cur.placing.identity, produced)) {
          saveState({ ...cur, placing: prevPlacing });
        }
      } catch {}
    }
    fs.closeSync(oldFd);
    fs.rmSync(tmp, { force: true });
  }
  clearCaches();
  return { live, produced };
}

// ---------- environment checks ----------

/** T3's build. Never a guess: while an update leaves Info.plist unreadable this throws, and the next pass tries again. */
function bundleVersion() {
  let version;
  try {
    const raw = execFileSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", path.join(APP, "Contents/Info.plist")], { encoding: "utf8" });
    version = JSON.parse(raw).CFBundleShortVersionString;
  } catch {}
  if (!version) throw new Error("couldn't read T3's version (it may be updating); will retry");
  return version;
}

let cachedFuse = null;
/** Electron fuse wire v1: index 4 is EnableEmbeddedAsarIntegrityValidation. Patching with it on would stop T3 starting. */
function integrityFuse() {
  const st = fs.statSync(FRAMEWORK);
  const key = `${st.ino}:${st.size}:${st.mtimeMs}`;
  if (cachedFuse?.key === key) return cachedFuse.value;
  const buf = fs.readFileSync(FRAMEWORK);
  const at = buf.indexOf("dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX");
  const value = at < 0 || buf[at + 32] !== 1 || buf[at + 33] < 5
    ? "unknown"
    : String.fromCharCode(buf[at + 34 + 4]) === "0" ? "off" : "on";
  cachedFuse = { key, value };
  return value;
}

// T3's desktop process is the bare executable (helpers and servers have arguments). It serves the
// windows' t3code://app files, so only its open copy decides what Shift-Cmd-R shows; T3's
// helpers, servers and bridges also open app.asar, often a newer copy than the desktop's.
const DESKTOP_EXE = `${APP}/Contents/MacOS/${path.basename(APP, ".app")}`;
const APP_MACOS_PREFIX = `${APP}/Contents/MacOS/`;

function t3Pids(desktopOnly = false) {
  let out;
  try {
    out = execFileSync("/bin/ps", ["-axww", "-o", "pid=,args="], { encoding: "utf8" });
  } catch {
    return [];
  }
  const pids = [];
  for (const line of out.split("\n")) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const pid = Number(m[1]);
    const args = m[2].trim();
    if (!pid || pid === process.pid) continue;
    if (desktopOnly ? args === DESKTOP_EXE : args.startsWith(APP_MACOS_PREFIX)) pids.push(pid);
  }
  return pids;
}

function t3Running() {
  return t3Pids(true).length > 0;
}

/**
 * True only when a matching running T3 process has this exact app.asar (same device and inode)
 * open. Finds T3 PIDs via ps first so closed-T3 checks skip lsof entirely, then scopes lsof to
 * those PIDs with consistent device + inode verification.
 */
function t3HasAsar(identity, { desktopOnly = false } = {}) {
  const pids = t3Pids(desktopOnly);
  if (!pids.length) return false;
  let out;
  try {
    out = execFileSync("/usr/sbin/lsof", ["-nP", "-a", "-p", pids.join(","), "-F", "pDi", "--", ASAR], { encoding: "utf8" });
  } catch {
    return false; // lsof exits 1 when none of those processes have the file open
  }
  const allowed = new Set(pids);
  let pid = null;
  let dev = null;
  for (const line of out.split("\n")) {
    const tag = line[0];
    const value = line.slice(1);
    if (tag === "p") {
      pid = Number(value);
      dev = null;
    } else if (tag === "f") {
      dev = null;
    } else if (tag === "D") {
      dev = Number.parseInt(value, 16);
    } else if (tag === "i" && pid && allowed.has(pid) && Number(value) === identity.ino && dev === identity.dev) {
      return true;
    }
  }
  return false;
}

const launchedByT3 = (identity) => t3HasAsar(identity, { desktopOnly: false });
const desktopHasIt = (identity) => t3HasAsar(identity, { desktopOnly: true });

// ---------- parsing ----------

function parseTokens(src, sourceType) {
  const tokens = [];
  acorn.parse(src, { ...PARSE, sourceType, onToken: tokens });
  return tokens;
}

function tokenSignature(src, sourceType) {
  const out = [];
  let prevEnd = 0;
  for (const t of parseTokens(src, sourceType)) {
    const v = t.type.label === "regexp" ? `${t.value.pattern}/${t.value.flags}` : String(t.value ?? "");
    const newline = /[\n\r\u2028\u2029]/.test(src.slice(prevEnd, t.start)); // what ASI sees
    out.push(`${t.type.label}\u0000${v}\u0000${newline}`);
    prevEnd = t.end;
  }
  return out;
}

const sameTokens = (a, b, sourceType) => {
  const x = tokenSignature(a, sourceType);
  const y = tokenSignature(b, sourceType);
  return x.length === y.length && x.every((t, i) => t === y[i]);
};

function walkAst(node, visit) {
  if (!node || typeof node !== "object") return;
  if (visit(node) === false) return;
  for (const [k, v] of Object.entries(node)) {
    if (k === "start" || k === "end" || k === "loc" || k === "type") continue;
    if (Array.isArray(v)) {
      for (const item of v) walkAst(item, visit);
    } else if (v && typeof v === "object" && typeof v.type === "string") {
      walkAst(v, visit);
    }
  }
}

// ---------- the two changes ----------
// Each takes T3's own text and returns the text to write, or throws and leaves the file alone.

/** True when T3's desktop CSP (main.cjs) still lets an inline script fetch() from http: and insert a <style>. */
function cspAllowsLoader(desktopMain) {
  const at = desktopMain.indexOf("function makeDesktopContentSecurityPolicy(");
  if (at < 0) return false;
  const body = desktopMain.slice(at, desktopMain.indexOf('].join("; ")', at));
  const part = (name, next) => body.slice(body.indexOf(name), body.indexOf(next, body.indexOf(name)));
  const script = part("script-src", "connect-src");
  const connect = part("connect-src", "img-src");
  return desktopMain.includes("style-src 'self' 'unsafe-inline'") && script.includes("'unsafe-inline'") && !script.includes("strict-dynamic") && !script.includes("nonce-") && /["'`]http:["'`]/.test(connect);
}

/** T3's start-up script without its comments and indentation. Each line break between tokens stays (ASI), and so does every token. */
function tighten(script) {
  let out = "";
  let end = 0;
  for (const t of parseTokens(script, "script")) {
    const gap = script.slice(end, t.start);
    out += (/[\n\r\u2028\u2029]/.test(gap) ? "\n" : gap && " ") + script.slice(t.start, t.end);
    end = t.end;
  }
  if (!sameTokens(script, out, "script")) throw new Error("making room would change T3's start-up script");
  return out;
}

/** extras: the loader goes last in <head>, its bytes taken from the comments and indentation of T3's start-up script. */
function unitExtras(text, { loader, desktopMain, sidebarMode = "custom" }) {
  const boot = extrasBoot(loader, sidebarMode);
  if (text.includes(boot)) return text;
  if (text.includes('<script id="t3x-boot-')) throw new Error("another loader is in place and T3's own page is not backed up; the next T3 update replaces it");
  if (!cspAllowsLoader(desktopMain)) throw new Error("T3's content policy may block the add-ons loader");
  const open = text.indexOf("<script>") + "<script>".length;
  const close = text.indexOf("</script>", open);
  const headEnd = text.indexOf("</head>");
  if (open < "<script>".length || close < 0 || headEnd < close) throw new Error("boot script or </head> not found");
  const before = text.slice(0, open) + tighten(text.slice(open, close)) + text.slice(close, headEnd) + boot;
  const after = text.slice(headEnd);
  const room = Buffer.byteLength(text) - Buffer.byteLength(before) - Buffer.byteLength(after);
  if (room < 0) throw new Error(`index.html needs ${-room} more bytes`);
  return before + " ".repeat(room) + after;
}

const FIRST_CLICK = "acceptFirstMouse: true, ";
const keyName = (p) => (p.type !== "Property" || p.computed ? null : p.key.type === "Identifier" ? p.key.name : String(p.key.value));
const isDarwinTest = (t) =>
  t.type === "BinaryExpression" && (t.operator === "===" || t.operator === "==") &&
  [t.left, t.right].some((x) => x.type === "Literal" && x.value === "darwin");

/**
 * firstClick: add Electron's acceptFirstMouse to the main Mac window only.
 * Use the helper only on older builds where no popout shares it.
 * Without it, the first click on an inactive T3 window only brings the window forward.
 * Main-process code, so it starts at T3's next launch.
 */
function unitFirstClick(text) {
  const ast = acorn.parse(text, { ...PARSE, sourceType: "script" });
  const fns = ast.body.filter((n) => n.type === "FunctionDeclaration" && n.id?.name === "getWindowTitleBarOptions");
  if (fns.length !== 1) throw new Error(`getWindowTitleBarOptions declared ${fns.length} times`);
  // Newer desktop builds share this helper with a popout. Change only the
  // main window's Mac options. The single-spread legacy path is unchanged.
  const spreads = [], mainOptions = new Set();
  walkAst(ast, n => {
    if ((n.type === "NewExpression" && (n.callee.name === "BrowserWindow" ||
         (n.callee.object?.name === "electron" && n.callee.property?.name === "BrowserWindow"))) ||
        (n.type === "CallExpression" && n.callee.type === "MemberExpression" &&
         n.callee.object.name === "electronWindow" && n.callee.property.name === "create")) {
      mainOptions.add(n.arguments[0]);
    }
    if (n.type === "ObjectExpression" && n.properties.some(p => p.type === "SpreadElement" &&
        p.argument.type === "CallExpression" && p.argument.callee.name === "getWindowTitleBarOptions")) spreads.push(n);
  });
  if (spreads.length === 2) {
    const main = spreads.filter(n => mainOptions.has(n) && n.properties.some(p => keyName(p) === "webPreferences") &&
      n.properties.some(p => keyName(p) === "title" && text.slice(p.value.start, p.value.end) === "environment.displayName"));
    const popup = spreads.filter(n => n.properties.some(p => keyName(p) === "width" &&
      text.slice(p.value.start, p.value.end).includes("THREAD_POPOUT_SIZE.width")));
    if (main.length !== 1 || popup.length !== 1 || main[0] === popup[0] ||
        spreads.some(n => n.properties.filter(p => p.type === "SpreadElement" &&
          text.slice(p.argument.start, p.argument.end) === "getWindowTitleBarOptions(shouldUseDarkColors, environment.platform)").length !== 1)) {
      throw new Error("ambiguous window title bar consumers");
    }
    const branches = main[0].properties.filter(p => p.type === "SpreadElement" &&
      p.argument.type === "ConditionalExpression" && isDarwinTest(p.argument.test) &&
      text.slice(p.argument.test.left.start, p.argument.test.left.end) === "environment.platform");
    const mac = branches[0]?.argument.consequent;
    if (branches.length !== 1 || mac?.type !== "ObjectExpression" || !mac.properties.some(p => keyName(p) === "disableAutoHideCursor")) {
      throw new Error("main window Mac options changed shape");
    }
    const count = text.split("acceptFirstMouse").length - 1;
    if (count === 1 && mac.properties.some(p => keyName(p) === "acceptFirstMouse" && p.value.value === true)) return text;
    if (count) throw new Error("T3 now sets acceptFirstMouse itself");
    return text.slice(0, mac.start + 1) + FIRST_CLICK + text.slice(mac.start + 1);
  }
  if (spreads.length !== 1 || !mainOptions.has(spreads[0]) ||
      spreads[0].properties.some(p => keyName(p) === "width" && text.slice(p.value.start, p.value.end).includes("THREAD_POPOUT_SIZE")) ||
      text.split("...getWindowTitleBarOptions(").length !== 2) {
    throw new Error("the main window no longer spreads getWindowTitleBarOptions");
  }
  const branches = fns[0].body.body.filter((s) => s.type === "IfStatement" && isDarwinTest(s.test));
  if (branches.length !== 1) throw new Error("the Mac branch of getWindowTitleBarOptions changed shape");
  let ret = branches[0].consequent;
  if (ret.type === "BlockStatement" && ret.body.length === 1) ret = ret.body[0];
  if (ret.type !== "ReturnStatement" || ret.argument?.type !== "ObjectExpression") throw new Error("the Mac window options changed shape");
  const props = ret.argument.properties;
  if (!props.some((p) => keyName(p) === "titleBarStyle")) throw new Error("the Mac window options no longer set titleBarStyle");
  if (props.some((p) => p.type !== "Property")) throw new Error("the Mac window options now use a spread");
  const ours = props.filter((p) => keyName(p) === "acceptFirstMouse");
  const mentions = text.split("acceptFirstMouse").length - 1;
  if (ours.length === 1 && ours[0].value.type === "Literal" && ours[0].value.value === true && mentions === 1) return text;
  if (mentions > 0) throw new Error("T3 now sets acceptFirstMouse itself; check whether this unit is still needed");
  const at = ret.argument.start + 1; // just inside the "{"
  return text.slice(0, at) + FIRST_CLICK + text.slice(at);
}

/** Restore the original byte length by shrinking or padding ASCII block comment(s) that span lines. */
function absorb(text, targetBytes, sourceType) {
  const delta = Buffer.byteLength(text) - targetBytes;
  if (delta === 0) return text;
  const comments = [];
  acorn.parse(text, { ...PARSE, sourceType, onComment: comments });
  const eligible = [];
  for (const c of comments) {
    if (c.type !== "Block") continue;
    const old = text.slice(c.start, c.end);
    if (!/^[\x00-\x7f]*$/.test(old) || !/[\n\r]/.test(old)) continue;
    const fill = old.length - delta - 5; // "/*" + "\n" + spaces + "*/"
    if (fill >= 0) {
      const next = text.slice(0, c.start) + `/*\n${" ".repeat(fill)}*/` + text.slice(c.end);
      if (Buffer.byteLength(next) === targetBytes) {
        acorn.parse(next, { ...PARSE, sourceType });
        return next;
      }
    }
    if (old.length > 5) eligible.push({ start: c.start, end: c.end, maxSave: old.length - 5 });
  }
  if (delta > 0 && eligible.length > 1) {
    let remaining = delta;
    const edits = [];
    for (const c of eligible.sort((a, b) => b.maxSave - a.maxSave)) {
      if (remaining <= 0) break;
      const take = Math.min(c.maxSave, remaining);
      edits.push({ start: c.start, end: c.end, fill: c.maxSave - take });
      remaining -= take;
    }
    if (remaining === 0) {
      let next = text;
      for (const e of edits.sort((a, b) => b.start - a.start)) {
        next = next.slice(0, e.start) + `/*\n${" ".repeat(e.fill)}*/` + next.slice(e.end);
      }
      if (Buffer.byteLength(next) === targetBytes) {
        acorn.parse(next, { ...PARSE, sourceType });
        return next;
      }
    }
  }
  throw new Error(`no comment block could absorb ${delta} bytes`);
}

const UNITS = [
  { name: "extras", file: INDEX, run: unitExtras },
  { name: "firstClick", file: DESKTOP_MAIN, run: (text) => absorb(unitFirstClick(text), Buffer.byteLength(text), "script") },
];

// The loader can be taken out on its own (disabled.json); --restore undoes everything.
const SWITCHABLE = ["extras"];

function loadDisabled() {
  try {
    const list = JSON.parse(fs.readFileSync(DISABLED, "utf8")).disabled;
    return new Set(Array.isArray(list) ? list.filter((u) => SWITCHABLE.includes(u)) : []);
  } catch {
    return new Set();
  }
}

/** Whether this app.asar is the keeper's own output: the last one recorded, or one it was putting in place when it was stopped. */
const isOwn = ({ produced, placing }, version, identity) => [produced, placing].some((p) => p?.build === version && sameFile(p.identity, identity));

/** T3's own bytes by path when this app.asar is the keeper's own output, else {} (what is on disk is T3's own). */
function ownOriginals(version, identity) {
  if (!isOwn(loadState(), version, identity)) return {};
  const file = path.join(BACKUPS, `${version}.json.gz`);
  if (!fs.existsSync(file)) throw new Error("the originals for this build are not backed up, so the keeper will not patch its own output again");
  const backup = JSON.parse(zlib.gunzipSync(fs.readFileSync(file)).toString("utf8"));
  return Object.fromEntries(Object.entries(backup.files).map(([rel, info]) => {
    const buf = Buffer.from(info.base64, "base64");
    if (sha(buf) !== info.sha) throw new Error(`backup for ${rel} is corrupt`);
    return [rel, buf];
  }));
}

/** Per-unit results, and the files whose bytes on disk differ from T3's own plus the units that are on. */
function plan(fd, layout, { sidebarMode = sidebarTarget().mode, originals = {} } = {}) {
  const disk = new Map();
  const onDisk = (rel) => {
    if (!disk.has(rel)) disk.set(rel, readEntry(fd, layout, rel));
    return disk.get(rel);
  };
  const own = (rel) => originals[rel] ?? onDisk(rel);
  const ctx = { desktopMain: entryAt(layout.header, DESKTOP_MAIN) ? own(DESKTOP_MAIN).toString("utf8") : "", loader: readLoader(), sidebarMode };
  const disabled = loadDisabled();
  const results = {};
  const want = new Map(Object.entries(originals));
  for (const { name, file, run } of UNITS) {
    if (disabled.has(name)) {
      results[name] = { state: "disabled" };
      continue;
    }
    if (name === "extras" && !ctx.loader) {
      results[name] = { state: "blocked", error: "install t3-extras first" };
      continue;
    }
    try {
      const buf = Buffer.from(run(own(file).toString("utf8"), ctx), "utf8");
      if (buf.length !== own(file).length) throw new Error("byte length changed");
      want.set(file, buf);
      results[name] = { state: buf.equals(onDisk(file)) ? "already" : "patched" };
    } catch (error) {
      want.delete(file); // what is on disk stays
      results[name] = { state: "failed", error: error.message };
    }
  }
  // Only the page files are re-read by a running T3 (Shift-Cmd-R); its desktop process has already loaded its own.
  const files = [...want].filter(([rel, buf]) => !buf.equals(onDisk(rel)))
    .map(([rel, buf]) => ({ rel, buf, original: onDisk(rel), live: rel.startsWith(`${CLIENT}/`) }));
  return { results, files };
}

function inspect(asarPath = ASAR, checked = null, opts = undefined) {
  const fd = fs.openSync(asarPath, "r");
  try {
    if (checked && !sameFile(identityOfFd(fd), checked)) throw new Error("app.asar was replaced; will retry");
    const layout = readLayout(fd);
    return { layout, ...plan(fd, layout, opts) };
  } finally {
    fs.closeSync(fd);
  }
}

/** Read index.html back from app.asar on disk: is it exactly the loader for `mode`? Reads only; never throws. */
function verifySidebar(asarPath, mode) {
  // Ready needs the loader: it carries the page's mode marker and the add-ons.
  if (loadDisabled().has("extras")) return { ok: false, units: { extras: "disabled" }, reason: "the add-ons loader is switched off (keeper.mjs --enable extras)" };
  const loader = readLoader();
  if (!loader) return { ok: false, units: { extras: "blocked" }, reason: "the add-ons loader has no key (install t3-extras first)" };
  let fd;
  try {
    fd = fs.openSync(asarPath, "r");
    const html = readEntry(fd, readLayout(fd), INDEX).toString("utf8");
    const ok = html.split('<script id="t3x-boot-').length === 2 && html.includes(extrasBoot(loader, mode));
    return { ok, units: { extras: ok ? "already" : "patched" }, reason: ok ? null : "on disk: extras does not match" };
  } catch (error) {
    return { ok: false, units: null, reason: `couldn't read T3's app to check it (${error.code ?? error.message})` };
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/**
 * After a run: read the result back from disk and write applied.json (verified only when it matches).
 * live: "closed" (T3 not running), "reload" (the copy T3 has open has these bytes, so Shift-Cmd-R
 * shows them), or "restart" (T3 still has an older copy open: quit and reopen to finish).
 */
function recordSidebar(target, version, out = null, error = null) {
  if (!version) return null;
  if (error && /will retry$/.test(error.message)) return null; // transient: the next pass tries again
  const check = error ? null : verifySidebar(ASAR, target.mode);
  // Failed: keep this build's earlier verified mode only while disk still verifies it.
  const earlier = readSidebarReceipt().verified?.find((v) => v?.version === version);
  const stale = !check?.ok && earlier && !verifySidebar(ASAR, earlier.mode).ok;
  const live = !t3Running() ? "closed" : out?.t3Copy ? "reload" : "restart";
  const reason = error ? (error.code === "EPERM" || error.code === "EACCES"
    ? "macOS did not allow the keeper to update T3 (App Management)"
    : `the keeper couldn't apply it: ${error.message}`) : out?.sidebarError ?? null;
  return writeSidebarReceipt({ target, version, check, live, reason, dropVersion: Boolean(stale) });
}

/** A build T3 hasn't opened yet (Gatekeeper's first launch): say so once per build and request. */
function recordSidebarWaiting(target, version) {
  const r = readSidebarReceipt();
  if (!version || (r.state === "waiting" && r.version === version && r.generation === target.generation && r.mode === target.mode)) return;
  writeSidebarReceipt({ target, version, state: "waiting", live: t3Running() ? "restart" : "closed", reason: "T3 hasn't opened this build yet" });
}

// ---------- caches and backups ----------

function userTempDir() {
  if (process.env.T3_TEMP_DIR) return process.env.T3_TEMP_DIR;
  try {
    return execFileSync("/usr/bin/getconf", ["DARWIN_USER_TEMP_DIR"], { encoding: "utf8" }).trim();
  } catch {
    return os.tmpdir();
  }
}

function clearCaches() {
  // Same-length JS edits can match stale V8 bytecode, so drop it.
  for (const dir of [path.join(userTempDir(), "t3code", "compile-cache"), path.join(USER_DATA, "Code Cache", "js")]) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {}
  }
}

function saveBackup(version, identity, items, producedByUs = false) {
  fs.mkdirSync(BACKUPS, { recursive: true, mode: 0o700 });
  const file = path.join(BACKUPS, `${version}.json.gz`);
  let backup = { version, identity, files: {} };
  try {
    const old = JSON.parse(zlib.gunzipSync(fs.readFileSync(file)).toString("utf8"));
    // Same file again, or our own patched output of it: keep the first (true) originals.
    if (old.identity && (sameFile(old.identity, identity) || producedByUs)) backup = old;
  } catch {}
  for (const { rel, original } of items) backup.files[rel] ??= { sha: sha(original), base64: original.toString("base64") };
  writeFileDurable(file, zlib.gzipSync(JSON.stringify(backup)));
  const check = JSON.parse(zlib.gunzipSync(fs.readFileSync(file)).toString("utf8"));
  for (const { rel } of items) {
    if (sha(Buffer.from(check.files[rel].base64, "base64")) !== check.files[rel].sha) throw new Error(`backup of ${rel} did not verify`);
  }
  const all = fs.readdirSync(BACKUPS).filter((n) => n.endsWith(".json.gz"))
    .map((n) => ({ n, t: fs.statSync(path.join(BACKUPS, n)).mtimeMs }))
    .sort((a, b) => b.t - a.t);
  for (const old of all.slice(KEEP_BACKUPS)) fs.rmSync(path.join(BACKUPS, old.n), { force: true });
}

// ---------- apply / restore ----------

/** Plan read-only against the approved app.asar; commit only when something changes. */
function apply({ reason, checked = asarIdentity(), version = bundleVersion(), guard, hooks, target = sidebarTarget() }) {
  // Whether T3's desktop process has this exact file open (then a write reaches what it reloads).
  const t3HasIt = desktopHasIt(checked);
  const originals = ownOriginals(version, checked);
  const ours = Object.keys(originals).length > 0;
  const { layout, results, files } = inspect(ASAR, checked, { sidebarMode: target.mode, originals });
  let live = "skipped";
  let produced = null;
  let inPlace = false;
  if (files.length > 0) {
    saveBackup(version, checked, files, ours);
    inPlace = ours && t3HasIt && files.every((f) => f.live);
    ({ live, produced } = (inPlace ? commitInPlace : commit)({ checked, version, layout, items: files, guard, hooks }));
  }
  const failed = Object.entries(results).filter(([, v]) => v.state === "failed").map(([k]) => k);
  const sidebarError = ["already", "patched"].includes(results.extras.state) ? null
    : `the keeper couldn't stage ${target.mode === "native" ? "T3 sidebar" : "My custom sidebar"} on this build (extras: ${results.extras.error ?? "the add-ons loader is switched off"})`;
  // T3's open copy matches disk: written in place, live-written into the file T3 had open, or nothing to write.
  const t3Copy = t3HasIt && (files.length === 0 || live === "updated");
  log(`${reason}: build ${version}: ${summary(results)}; sidebar ${target.mode}${sidebarError ? " failed" : ""}${inPlace ? " in place" : ""}`);
  return { version, wrote: files.length > 0, live, produced: produced ?? (ours ? checked : null), checked, failed, results, sidebarMode: target.mode, sidebarError, t3Copy, inPlace };
}

function cmdRestore() {
  removeStaleTemps();
  const version = bundleVersion();
  const checked = asarIdentity();
  // Only undo our own work: the file at the path must be exactly the one the keeper wrote.
  const originals = Object.entries(ownOriginals(version, checked));
  if (!originals.length) throw new Error("app.asar is not the file the keeper patched (T3 was updated or reinstalled); nothing to restore");
  const fd = fs.openSync(ASAR, "r");
  let layout;
  let items;
  try {
    if (!sameFile(identityOfFd(fd), checked)) throw new Error("app.asar was replaced; try again");
    layout = readLayout(fd);
    items = originals.map(([rel, buf]) => ({ rel, buf, original: readEntry(fd, layout, rel), live: false }));
  } finally {
    fs.closeSync(fd);
  }
  const out = commit({ checked, version, layout, items });
  // Keyed to the restored file, so --auto leaves it alone until T3's next update.
  const target = sidebarTarget();
  saveState({ keeperVersion: KEEPER_VERSION, loaderKey: loaderKeyId(), key: asarKey(out.produced), status: "restored", build: version, produced: null, sidebarKey: target.key });
  // T3's original bytes: no add-ons loader and no mode, so nothing is verified for this build now.
  writeSidebarReceipt({ target, version, state: "restored", reason: "the keeper's changes were removed with --restore; it re-applies them at the next T3 update" });
  log(`restored original bytes for build ${version}; quit and reopen T3 to see it; the keeper re-patches at the next T3 update`);
}

// ---------- commands ----------

function summary(results) {
  return Object.entries(results).map(([k, v]) => `${k}:${v.state}${v.error ? ` (${v.error})` : ""}`).join(", ");
}

// Exclude dev (same as sameFile): APFS can change /Applications's device number across reboots.
const asarKey = (id = asarIdentity()) => `${id.ino}:${id.size}:${id.birthtimeMs}:${id.mtimeMs}`;
// Match both current 4-field keys and legacy 5-field keys ("dev:ino:size:birthtimeMs:mtimeMs")
// so a --restore saved by an older keeper is never re-patched after upgrading.
function sameAsarKey(saved, id = asarIdentity()) {
  if (typeof saved !== "string" || !saved) return false;
  const cur = asarKey(id);
  if (saved === cur) return true;
  const parts = saved.split(":");
  return parts.length === 5 && parts.slice(1).join(":") === cur;
}

function cmdStatus() {
  const version = bundleVersion();
  let originals = {};
  try { originals = ownOriginals(version, asarIdentity()); } catch {}
  const { results } = inspect(ASAR, null, { originals });
  const words = { already: "patched", patched: "not patched", disabled: "switched off" };
  console.log(JSON.stringify({
    app: APP,
    build: version,
    launchedByT3: launchedByT3(asarIdentity()),
    asarIntegrityFuse: integrityFuse(),
    units: Object.fromEntries(Object.entries(results).map(([k, v]) => [k, words[v.state] ?? v.error])),
    results,
    sidebar: { request: readSidebarRequest(), applied: readSidebarReceipt() },
    state: loadState(),
  }, null, 2));
}

function cmdProbe() {
  try {
    fs.closeSync(fs.openSync(ASAR, "r+"));
    console.log("PROBE: can write app.asar");
  } catch (error) {
    console.log(`PROBE: cannot write app.asar (${error.code})`);
    process.exitCode = 3;
  }
}

function cmdDryRun() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "t3-keeper-dry-"));
  const copy = path.join(tmpDir, "app.asar");
  try {
    fs.copyFileSync(ASAR, copy, fs.constants.COPYFILE_FICLONE);
  } catch {
    fs.copyFileSync(ASAR, copy);
  }
  try {
    const originals = ownOriginals(bundleVersion(), asarIdentity());
    const first = inspect(copy, null, { originals });
    const fd = fs.openSync(copy, "r+");
    try {
      if (first.files.length) writeEntries(fd, first.layout, first.files);
    } finally {
      fs.closeSync(fd);
    }
    console.log(JSON.stringify({ firstPass: summary(first.results), secondPass: summary(inspect(copy, null, { originals }).results) }, null, 2));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function noticeFor(out) {
  const build = buildLabel(out.version);
  if (out.failed.length) return `Couldn't fully apply the sidebar fix to build ${build}. Ask an agent to update it.`;
  return out.wrote ? `Re-applied to build ${build}. Press Shift-Cmd-R in T3 to reload.` : null;
}

function recordApply(out, target = sidebarTarget()) {
  const prev = loadState();
  saveState({
    keeperVersion: KEEPER_VERSION,
    loaderKey: loaderKeyId(),
    key: asarKey(out.produced ?? out.checked),
    build: out.version,
    status: out.failed.length ? "partial" : "patched",
    results: out.results,
    produced: out.produced ? { build: out.version, identity: out.produced } : prev.produced ?? null,
    lastPatchedAt: out.wrote ? new Date().toISOString() : prev.lastPatchedAt ?? null,
    notice: prev.notice ?? null,
    sidebarKey: target.key,
    sidebarMode: out.sidebarMode,
  });
  recordSidebar(target, out.version, out);
  return out.failed.length ? 2 : 0;
}

function cmdApply() {
  removeStaleTemps();
  const target = sidebarTarget();
  return recordApply(apply({ reason: "manual", target }), target);
}

/** --disable / --enable <unit>: record the switch, then apply it now if this build has had its first launch. */
function cmdSwitch(on) {
  const unit = process.argv[3];
  if (!SWITCHABLE.includes(unit)) {
    console.error(`only extras can be switched ${on ? "on" : "off"} on its own; --restore undoes everything`);
    return 64;
  }
  removeStaleTemps();
  const set = loadDisabled();
  if (on) set.delete(unit);
  else set.add(unit);
  writeFileDurable(DISABLED, JSON.stringify({ disabled: [...set], updatedAt: new Date().toISOString() }, null, 2));
  const identity = asarIdentity();
  const version = bundleVersion();
  const ours = isOwn(loadState(), version, identity);
  if (!ours && !launchedByT3(identity)) {
    saveState({ ...loadState(), key: null }); // --auto applies it once T3 is running this build
    console.log(`${unit} switched ${on ? "on" : "off"}; T3 isn't running this build, so the background job applies it after T3 starts`);
    return 0;
  }
  const target = sidebarTarget();
  const out = apply({ reason: `${on ? "enable" : "disable"} ${unit}`, checked: identity, version, guard: () => ours || launchedByT3(identity), target });
  console.log(`${unit} switched ${on ? "on" : "off"} (${out.results[unit].state}); press Shift-Cmd-R in T3 to see it`);
  return recordApply(out, target);
}

function cmdAuto() {
  if (!fs.existsSync(ASAR)) return 0;
  const state = loadState();
  const identity = asarIdentity();
  const target = sidebarTarget(); // one snapshot of the request per pass; a newer one gets the next pass
  if (sameAsarKey(state.key, identity) && state.keeperVersion === KEEPER_VERSION && state.loaderKey === loaderKeyId() && state.sidebarKey === target.key) return 0; // this exact app.asar was handled, with this key and sidebar request
  removeStaleTemps();
  const version = bundleVersion();
  // Gatekeeper scans a build at its first launch, so a build is patched only once T3 has opened it.
  // The keeper's own output for this build has had that launch already, so a later change to it
  // (a sidebar switch) may be written while T3 is closed.
  const ours = isOwn(state, version, identity);
  if (!ours && !launchedByT3(identity)) {
    if (state.status !== "waiting-first-launch" || state.waitingFor !== version) {
      log(`build ${version}: waiting for its first launch so Gatekeeper scans it unpatched`);
      saveState({ ...state, key: null, build: version, status: "waiting-first-launch", waitingFor: version });
    }
    recordSidebarWaiting(target, version);
    return 0;
  }
  // After a failure on this same file and request, wait 10 minutes before trying again.
  // A new request (the app's Apply or Retry) tries again at once.
  if (state.status === "error" && sameAsarKey(state.errorKey, identity) && state.errorSidebarKey === target.key && Date.now() - (state.errorAt ?? 0) < 10 * 60 * 1000) return 0;
  let out;
  try {
    fs.closeSync(fs.openSync(ASAR, "r+")); // cheap App Management check before the expensive part
    out = apply({ reason: "auto", checked: identity, version, guard: () => ours || launchedByT3(identity), target });
  } catch (error) {
    const denied = error.code === "EPERM" || error.code === "EACCES";
    log(`build ${version}: ${denied ? "macOS blocked the write (App Management not granted)" : error.message}`);
    if (state.errorBuild !== version) {
      notify(denied
        ? "Can't re-apply the T3 sidebar fix: switch on node in System Settings > Privacy & Security > App Management (a Homebrew node update can switch it off)."
        : `T3 sidebar fix failed on build ${version}: ${error.message}`);
    }
    const cur = loadState();
    const placing = cur.placing && sameFile(cur.placing.identity, identity) ? cur.placing : null;
    saveState({ ...cur, placing, key: null, build: version, status: "error", errorBuild: version, error: error.message, errorKey: asarKey(identity), errorSidebarKey: target.key, errorAt: Date.now() });
    recordSidebar(target, version, null, error);
    return 1;
  }
  recordApply(out, target);
  const notice = noticeFor(out); // each wording once per build
  if (notice && notice !== state.notice && notify(notice)) saveState({ ...loadState(), notice });
  return 0;
}

// For the tests.
export {
  APP, INDEX, DESKTOP_MAIN, EXTRAS_ID, TMP_PREFIX, sha, extrasBoot, readLoader, cspAllowsLoader, tighten, unitExtras, unitFirstClick, absorb,
  readLayout, readEntry, writeEntries, asarIdentity, asarKey, launchedByT3, desktopHasIt, removeStaleTemps, commitInPlace,
  readSidebarRequest, sidebarTarget, writeSidebarReceipt, verifySidebar, recordSidebar, noticeFor, inspect, apply, writeFileDurable,
};

function rotateLog() {
  const file = path.join(HOME, "keeper.log");
  let fd;
  let size = 0;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    size = fs.fstatSync(fd).size;
    fs.fchmodSync(fd, 0o600);
  } catch {
    return; // missing, or a symlink this will not follow
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
  }
  if (size <= 1024 * 1024) return;
  try {
    const rotated = `${file}.1`;
    fs.renameSync(file, rotated);
    const out = fs.openSync(rotated, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try { fs.fchmodSync(out, 0o600); } finally { fs.closeSync(out); }
  } catch {}
}

function mainBody() {
  const arg = process.argv[2] ?? "--status";
  if (arg === "--auto") rotateLog();
  const commands = {
    "--status": cmdStatus, "--apply": cmdApply, "--auto": cmdAuto, "--restore": cmdRestore, "--dry-run": cmdDryRun, "--probe": cmdProbe,
    "--disable": () => cmdSwitch(false), "--enable": () => cmdSwitch(true),
  };
  const run = commands[arg];
  if (!run) {
    console.error(`unknown command ${arg}; use ${Object.keys(commands).join(" | ")}`);
    process.exit(64);
  }
  try {
    const code = run();
    if (typeof code === "number" && code !== 0) process.exitCode = code;
  } catch (error) {
    log(`error: ${error.stack ?? error.message}`);
    process.exitCode = 1;
  }
}

if (IS_ENTRY) {
  try { mainBody(); }
  finally { if (entryLease !== null) fs.closeSync(entryLease); }
}
