// Local-only: node --test test/ uses a tiny synthetic app.asar + synthetic .app for unit/crash/rollback/CLI
// tests, and clones the installed app.asar with COPYFILE_FICLONE for 4 real-app.asar integration smoke tests
// against /Applications/T3 Code (Nightly).app. It never writes to the installed app or its backups.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";
import { signedBytes } from "../../t3-extras/payload.mjs";
import { lock, unlock } from "../install-transaction.mjs";

const REAL_APP = "/Applications/T3 Code (Nightly).app";
const INSTALLED = `${REAL_APP}/Contents/Resources/app.asar`;
const HAS_REAL_APP = fs.existsSync(INSTALLED);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "t3-keeper-test-"));

// Tiny synthetic .app bundle for fast unit/crash/rollback/CLI tests (64-byte Electron Framework fuse + Info.plist).
const SYNTH_BUILD = "0.1.99-synthetic.1";
const SYNTH_APP = path.join(tmp, "Synthetic T3.app");
const asar = path.join(SYNTH_APP, "Contents/Resources/app.asar");
fs.mkdirSync(path.dirname(asar), { recursive: true });
fs.mkdirSync(path.join(SYNTH_APP, "Contents/Frameworks/Electron Framework.framework"), { recursive: true });
fs.writeFileSync(
  path.join(SYNTH_APP, "Contents/Info.plist"),
  `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>${SYNTH_BUILD}</string></dict></plist>\n`,
);
// Electron fuse wire v1: sentinel + version(1) + count(5) + 5 ASCII flags (index 4 = '0' => integrity fuse off).
fs.writeFileSync(
  path.join(SYNTH_APP, "Contents/Frameworks/Electron Framework.framework/Electron Framework"),
  Buffer.concat([Buffer.from("dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX", "ascii"), Buffer.from([1, 5]), Buffer.from("00000", "ascii")]),
);

const REAL_BUILD = HAS_REAL_APP
  ? JSON.parse(execFileSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", `${REAL_APP}/Contents/Info.plist`], { encoding: "utf8" })).CFBundleShortVersionString
  : SYNTH_BUILD;
const REAL_BACKUP = path.join(os.homedir(), ".local/share/t3-sidebar-keeper/backups", `${REAL_BUILD}.json.gz`);

process.env.T3_APP_PATH = SYNTH_APP;
process.env.T3_ASAR_PATH = asar;
process.env.T3_KEEPER_HOME = path.join(tmp, "home");
process.env.T3_SIDEBAR_DIR = path.join(tmp, "sidebar"); // never the real T3 Sidebar request or receipt
process.env.T3_KEEPER_QUIET = "1";
process.env.T3_USER_DATA_DIR = path.join(tmp, "userdata"); // keep the real T3 caches out of tests
process.env.T3_TEMP_DIR = path.join(tmp, "tempdir");
fs.mkdirSync(process.env.T3_KEEPER_HOME);
const loaderPair = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
const LOADER_SPKI = loaderPair.publicKey.export({ type: "spki", format: "der" }).toString("base64");
process.env.T3X_LOADER_KEY = path.join(tmp, "loader-key.json");
const TOKEN = crypto.randomBytes(16).toString("hex");
const LOADER = { spki: LOADER_SPKI, token: TOKEN };
fs.writeFileSync(process.env.T3X_LOADER_KEY, `${JSON.stringify(LOADER)}\n`, { mode: 0o600 });
const K = await import("../keeper.mjs");
process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true }));

/** Build a valid Electron app.asar archive from a relative-path -> content map. */
function buildAsar(fileMap) {
  const header = { files: {} };
  const chunks = [];
  let offset = 0;
  for (const [rel, raw] of Object.entries(fileMap)) {
    const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw, "utf8");
    const parts = rel.split("/");
    let node = header;
    for (let i = 0; i < parts.length - 1; i++) {
      node.files[parts[i]] ??= { files: {} };
      node = node.files[parts[i]];
    }
    const blockSize = 4194304;
    const blocks = [];
    for (let i = 0; i < buf.length; i += blockSize) {
      blocks.push(crypto.createHash("sha256").update(buf.subarray(i, i + blockSize)).digest("hex"));
    }
    node.files[parts.at(-1)] = {
      size: buf.length,
      offset: String(offset),
      integrity: {
        algorithm: "SHA256",
        hash: crypto.createHash("sha256").update(buf).digest("hex"),
        blockSize,
        blocks,
      },
    };
    chunks.push(buf);
    offset += buf.length;
  }
  const headerBuf = Buffer.from(JSON.stringify(header), "utf8");
  const alignedHeaderLen = Math.ceil(headerBuf.length / 4) * 4;
  const padLen = alignedHeaderLen - headerBuf.length;
  const head = Buffer.alloc(16);
  head.writeUInt32LE(4, 0);
  head.writeUInt32LE(alignedHeaderLen + 8, 4);
  head.writeUInt32LE(alignedHeaderLen + 4, 8);
  head.writeUInt32LE(headerBuf.length, 12);
  return Buffer.concat([head, headerBuf, Buffer.alloc(padLen), ...chunks]);
}

const SYNTH_MAIN_JS = "apps/server/dist/client/assets/main-synth.js";
const SYNTH_INDEX = `<!doctype html><html><head>\n<script>\n${`    // Synthetic startup theme comment padding to leave ample room for the inline loader.\n`.repeat(30)}    const nativeThemeBoot = "system";\n    globalThis.__t3Theme = nativeThemeBoot;\n</script>\n</head><body><div id="root"></div></body></html>\n`;
const SYNTH_DESKTOP_MAIN = [
  `/*\n * Synthetic desktop main bundle comment block.\n${" * padding line for realistic block-comment byte absorption.\n".repeat(12)} */`,
  `function makeDesktopContentSecurityPolicy(input) {`,
  `  return ["default-src 'self'", "script-src 'self' 'unsafe-inline'", \`connect-src \${["'self'", "http:"].join(" ")}\`, "img-src 'self' data:", "style-src 'self' 'unsafe-inline'"].join("; ");`,
  `}`,
  `function getWindowTitleBarOptions(dark, platform) {`,
  `  if (platform === "darwin") return { titleBarStyle: "hiddenInset" };`,
  `  return {};`,
  `}`,
  `function createWindows(electronWindow, environment, shouldUseDarkColors, THREAD_POPOUT_SIZE) {`,
  `  electronWindow.create({`,
  `    ...environment.platform === "darwin" ? { disableAutoHideCursor: true } : {},`,
  `    title: environment.displayName,`,
  `    ...getWindowTitleBarOptions(shouldUseDarkColors, environment.platform),`,
  `    webPreferences: { contextIsolation: true },`,
  `  });`,
  `  const popup = {`,
  `    overrideBrowserWindowOptions: {`,
  `      width: THREAD_POPOUT_SIZE.width,`,
  `      ...getWindowTitleBarOptions(shouldUseDarkColors, environment.platform),`,
  `    },`,
  `  };`,
  `  return popup;`,
  `}`,
  "",
].join("\n");
const SYNTH_MAIN_ASSET = `export const SIDEBAR_MIN_WIDTH = 208;\n`;

const pristineSynth = path.join(tmp, "pristine-synth.asar");
fs.writeFileSync(pristineSynth, buildAsar({
  [K.INDEX]: SYNTH_INDEX,
  [SYNTH_MAIN_JS]: SYNTH_MAIN_ASSET,
  [K.DESKTOP_MAIN]: SYNTH_DESKTOP_MAIN,
}));

const copyClone = (srcFile, dstFile) => {
  try {
    fs.copyFileSync(srcFile, dstFile, fs.constants.COPYFILE_FICLONE);
  } catch {
    fs.copyFileSync(srcFile, dstFile);
  }
};

// Real app.asar pristine clone (used strictly by the 4 real-app.asar integration smoke tests).
const pristineReal = path.join(tmp, "pristine-real.asar");
if (HAS_REAL_APP) {
  copyClone(INSTALLED, pristineReal);
  // The installed app is normally already patched by the keeper, so put this build's original
  // bytes (the keeper's own backup) back into the copy: the smoke tests then start from a fresh build.
  if (fs.existsSync(REAL_BACKUP)) {
    const backup = JSON.parse(zlib.gunzipSync(fs.readFileSync(REAL_BACKUP)).toString("utf8"));
    const fd = fs.openSync(pristineReal, "r+");
    try {
      const items = Object.entries(backup.files).map(([rel, info]) => ({ rel, buf: Buffer.from(info.base64, "base64") }));
      for (const { buf } of items) assert.ok(buf.length > 0);
      K.writeEntries(fd, K.readLayout(fd), items);
    } finally {
      fs.closeSync(fd);
    }
  }
}

const DISABLED = path.join(process.env.T3_KEEPER_HOME, "disabled.json");
const HOME = process.env.T3_KEEPER_HOME;
const BUILD = SYNTH_BUILD;
const setDisabled = (list) => fs.writeFileSync(DISABLED, JSON.stringify({ disabled: list }));
const fresh = () => {
  fs.rmSync(asar, { force: true });
  fs.rmSync(DISABLED, { force: true });
  fs.rmSync(path.join(HOME, "state.json"), { force: true });
  fs.rmSync(path.join(HOME, "backups"), { recursive: true, force: true });
  copyClone(pristineSynth, asar);
};
const fileSha = (file) => K.sha(fs.readFileSync(file));
const KEEPER = fileURLToPath(new URL("../keeper.mjs", import.meta.url));
const ACORN = fileURLToPath(new URL("../vendor/acorn/acorn.mjs", import.meta.url));
const run = (...args) => spawnSync(process.execPath, [KEEPER, ...args], { env: { ...process.env }, encoding: "utf8" });
const statesOf = (out) => Object.fromEntries(Object.entries(out.results).map(([name, r]) => [name, r.state]));
const PATCHED = { extras: "patched", firstClick: "patched" };
const ALREADY = { extras: "already", firstClick: "already" };

const MAIN_JS = SYNTH_MAIN_JS;
const FILES = [K.INDEX, MAIN_JS, K.DESKTOP_MAIN];
const readFiles = (file, rels) => {
  const fd = fs.openSync(file, "r");
  try {
    const layout = K.readLayout(fd);
    return Object.fromEntries(rels.map((rel) => [rel, K.readEntry(fd, layout, rel).toString("utf8")]));
  } finally { fs.closeSync(fd); }
};
const filesOf = (file = asar) => readFiles(file, FILES);
const T3 = filesOf(pristineSynth);

const REAL_MAIN_JS = HAS_REAL_APP ? (() => {
  const fd = fs.openSync(pristineReal, "r");
  try {
    const dir = "apps/server/dist/client/assets";
    const files = dir.split("/").reduce((n, p) => n.files[p], K.readLayout(fd).header).files;
    return `${dir}/${Object.keys(files).find((n) => /^main-[\w-]+\.js$/.test(n))}`;
  } finally { fs.closeSync(fd); }
})() : null;
const REAL_FILES = HAS_REAL_APP ? [K.INDEX, REAL_MAIN_JS, K.DESKTOP_MAIN] : [];
const REAL_T3 = HAS_REAL_APP ? readFiles(pristineReal, REAL_FILES) : null;

const html = (script) => `<!doctype html><html><head>\n<script>\n${script}\n</script>\n</head><body></body></html>\n`;
const CSP = 'function makeDesktopContentSecurityPolicy(input) { return ["script-src \'self\' \'unsafe-inline\'", `connect-src ${["\'self\'", "http:"].join(" ")}`, "img-src x", "style-src \'self\' \'unsafe-inline\'"].join("; "); }';
const on = (extra = {}) => ({ loader: LOADER, desktopMain: CSP, ...extra });
const boot = (mode) => K.extrasBoot(LOADER, mode);

/** Run a real-app.asar smoke worker in its own isolated temp root so real-archive tests run in parallel. */
function runRealSmoke(name, scriptBody) {
  const dir = fs.mkdtempSync(path.join(tmp, `real-${name}-`));
  const smokeAsar = path.join(dir, "Resources", "app.asar");
  fs.mkdirSync(path.dirname(smokeAsar), { recursive: true });
  copyClone(pristineReal, smokeAsar);
  const smokeHome = path.join(dir, "home");
  fs.mkdirSync(smokeHome, { recursive: true });
  const env = {
    ...process.env,
    T3_APP_PATH: REAL_APP,
    T3_ASAR_PATH: smokeAsar,
    T3_KEEPER_HOME: smokeHome,
    T3_SIDEBAR_DIR: path.join(dir, "sidebar"),
    T3_USER_DATA_DIR: path.join(dir, "userdata"),
    T3_TEMP_DIR: path.join(dir, "tempdir"),
    T3_SMOKE_PRISTINE: pristineReal,
    T3_SMOKE_BUILD: REAL_BUILD,
    T3_SMOKE_MAIN_JS: REAL_MAIN_JS,
    T3_SMOKE_KEEPER: KEEPER,
    T3_SMOKE_ACORN: ACORN,
  };
  const worker = path.join(dir, "smoke.mjs");
  fs.writeFileSync(worker, scriptBody);
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [worker], { env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (c) => { out += c; });
    child.stderr.on("data", (c) => { out += c; });
    child.on("error", reject);
    child.on("exit", (code, signal) => {
      fs.rmSync(dir, { recursive: true, force: true });
      if (code === 0) resolve(out);
      else reject(new Error(`real smoke ${name} failed (code=${code}, signal=${signal}):\n${out}`));
    });
  });
}

// Launch the 3 child real-app.asar smoke processes lazily on first non-trivial synthetic test
// so they overlap with the synthetic suite without adding fork pressure at t=0.
let smokeJobs = null;
function startRealSmokes() {
  if (smokeJobs || !HAS_REAL_APP) return;
  smokeJobs = {
    firstClick: runRealSmoke("firstClick", `
      import assert from "node:assert/strict";
      import fs from "node:fs";
      import vm from "node:vm";
      const K = await import(process.env.T3_SMOKE_KEEPER);
      const acorn = await import(process.env.T3_SMOKE_ACORN);
      const fd = fs.openSync(process.env.T3_SMOKE_PRISTINE, "r");
      const before = (() => { try { return K.readEntry(fd, K.readLayout(fd), K.DESKTOP_MAIN).toString("utf8"); } finally { fs.closeSync(fd); } })();
      const after = K.absorb(K.unitFirstClick(before), Buffer.byteLength(before), "script");
      assert.equal(Buffer.byteLength(after), Buffer.byteLength(before));
      const fn = acorn.parse(after, { ecmaVersion: "latest", sourceType: "script" }).body
        .find((n) => n.type === "FunctionDeclaration" && n.id.name === "getWindowTitleBarOptions");
      const box = { WINDOWS_TITLEBAR_HEIGHT: 40, WORKSPACE_TOPBAR_HEIGHT: 40, MACOS_WORKSPACE_TOPBAR_HEIGHT: 40, MACOS_WINDOW_BUTTON_RADIUS: 6, TITLEBAR_COLOR: "", TITLEBAR_HEIGHT: 40, TITLEBAR_DARK_SYMBOL_COLOR: "", TITLEBAR_LIGHT_SYMBOL_COLOR: "" };
      vm.runInNewContext(\`\${after.slice(fn.start, fn.end)}; mac = getWindowTitleBarOptions(false, "darwin"); other = getWindowTitleBarOptions(false, "win32");\`, box);
      if (before.includes("THREAD_POPOUT_SIZE.width") && before.split("...getWindowTitleBarOptions(").length === 3) {
        assert.equal(box.mac.acceptFirstMouse, undefined, "shared popout helper remains unchanged");
        assert.equal(after.split("acceptFirstMouse").length, 2);
        assert.match(after, /environment\\.platform === "darwin" \\? \\{acceptFirstMouse: true,\\s+disableAutoHideCursor:/);
      } else assert.equal(box.mac.acceptFirstMouse, true);
      assert.equal(box.mac.titleBarStyle, "hiddenInset");
      assert.equal(box.other.acceptFirstMouse, undefined);
      assert.equal(K.unitFirstClick(after), after);
    `),
    applyRestore: runRealSmoke("applyRestore", `
      import assert from "node:assert/strict";
      import fs from "node:fs";
      import { spawnSync } from "node:child_process";
      const K = await import(process.env.T3_SMOKE_KEEPER);
      const rels = [K.INDEX, process.env.T3_SMOKE_MAIN_JS, K.DESKTOP_MAIN];
      const readAll = (file) => {
        const fd = fs.openSync(file, "r");
        try {
          const layout = K.readLayout(fd);
          return Object.fromEntries(rels.map((rel) => [rel, K.readEntry(fd, layout, rel).toString("utf8")]));
        } finally { fs.closeSync(fd); }
      };
      const beforeFiles = readAll(process.env.T3_SMOKE_PRISTINE);
      const beforeSha = K.sha(fs.readFileSync(process.env.T3_ASAR_PATH));
      const run = (...args) => spawnSync(process.execPath, [process.env.T3_SMOKE_KEEPER, ...args], { env: { ...process.env }, encoding: "utf8" });
      const a1 = run("--apply");
      assert.equal(a1.status, 0, a1.stdout + a1.stderr);
      const now = readAll(process.env.T3_ASAR_PATH);
      assert.ok(now[K.INDEX].includes(K.extrasBoot(K.readLoader())));
      assert.equal(now[process.env.T3_SMOKE_MAIN_JS], beforeFiles[process.env.T3_SMOKE_MAIN_JS], "T3's main script is not touched");
      for (const rel of rels) assert.equal(Buffer.byteLength(now[rel]), Buffer.byteLength(beforeFiles[rel]), rel);
      const r1 = run("--restore");
      assert.equal(r1.status, 0, r1.stdout + r1.stderr);
      assert.equal(K.sha(fs.readFileSync(process.env.T3_ASAR_PATH)), beforeSha, "restore did not give back the original bytes");
    `),
    sidebarMode: runRealSmoke("sidebarMode", `
      import assert from "node:assert/strict";
      import crypto from "node:crypto";
      import fs from "node:fs";
      import path from "node:path";
      const K = await import(process.env.T3_SMOKE_KEEPER);
      const HOME = process.env.T3_KEEPER_HOME;
      const SIDEBAR_DIR = process.env.T3_SIDEBAR_DIR;
      const BUILD = process.env.T3_SMOKE_BUILD;
      const ASAR = process.env.T3_ASAR_PATH;
      const pageOf = () => {
        const fd = fs.openSync(ASAR, "r");
        try { return K.readEntry(fd, K.readLayout(fd), K.INDEX).toString("utf8"); } finally { fs.closeSync(fd); }
      };
      const writeRequest = (mode) => {
        const generation = crypto.randomUUID().toUpperCase();
        fs.mkdirSync(SIDEBAR_DIR, { recursive: true });
        fs.writeFileSync(path.join(SIDEBAR_DIR, "request.json"), JSON.stringify({ mode, generation }));
        return generation;
      };
      const produce = (out) => fs.writeFileSync(path.join(HOME, "state.json"), JSON.stringify({ produced: { build: BUILD, identity: out.produced } }));
      const statesOf = (out) => Object.fromEntries(Object.entries(out.results).map(([name, r]) => [name, r.state]));

      const g1 = writeRequest("native");
      const t1 = K.sidebarTarget();
      const nativeOut = K.apply({ reason: "smoke-sidebar", target: t1 });
      produce(nativeOut);
      assert.deepEqual(statesOf(nativeOut), { extras: "patched", firstClick: "patched" });
      assert.ok(pageOf().includes('setAttribute("data-t3-sidebar-mode","native")'));
      assert.ok(K.verifySidebar(ASAR, "native").ok);
      const receipt1 = K.recordSidebar(t1, BUILD, nativeOut);
      assert.equal(receipt1.state, "verified");
      assert.equal(receipt1.generation, g1);

      const g2 = writeRequest("custom");
      const t2 = K.sidebarTarget();
      const customOut = K.apply({ reason: "smoke-sidebar", target: t2 });
      assert.equal(customOut.wrote, true);
      assert.deepEqual(statesOf(customOut), { extras: "patched", firstClick: "already" });
      assert.ok(pageOf().includes('setAttribute("data-t3-sidebar-mode","custom")'));
      assert.ok(K.verifySidebar(ASAR, "custom").ok);
      const receipt2 = K.recordSidebar(t2, BUILD, customOut);
      assert.equal(receipt2.state, "verified");
      assert.equal(receipt2.generation, g2);
    `),
  };
  // Prevent unhandled rejection warnings if a synthetic test fails before the smoke block awaits them.
  for (const p of Object.values(smokeJobs)) p.catch(() => {});
}

describe("synthetic & unit tests", () => {
    // ---------- the add-ons loader ----------

    test("making room keeps every token, line break and template, and drops only comments and indentation", () => {
      const script = `\n    // a comment\n    globalThis.result = (() => {\n        /* two\n           lines */ const text = \`first\n        // kept: template text\nlast\`;\n        const regex = /a  \\/\\/ b/;\n        return // ends the statement here\n          [text, regex.source];\n    })();\n    globalThis.also = 1\n    globalThis.kept = [text2(), "// kept, a string"]\n    function text2() { return 2 }\n`;
      const tight = K.tighten(script);
      assert.ok(tight.length < script.length);
      assert.ok(tight.includes("        // kept: template text") && tight.includes('"// kept, a string"') && tight.includes("/a  \\/\\/ b/"));
      assert.ok(!/a comment|two|ends the statement/.test(tight));
      const [before, after] = [{}, {}];
      vm.runInNewContext(script, before);
      vm.runInNewContext(tight, after);
      assert.deepEqual({ ...after }.also, 1);
      assert.equal(after.result, before.result);
      assert.equal(after.result, undefined, "the line break after return still ends it");
      assert.equal(JSON.stringify(after.kept), JSON.stringify(before.kept));
    });

    test("the loader goes last in <head>, in the room of the comments, and the rest of the page is T3's own", () => {
      const page = html(`// ${"padding ".repeat(300)}\nconst nativeBoot = 1;`);
      const out = K.unitExtras(page, on());
      assert.equal(Buffer.byteLength(out), Buffer.byteLength(page));
      assert.match(out.slice(out.indexOf(boot()) + boot().length), /^ +<\/head><body><\/body><\/html>\n$/);
      assert.ok(out.startsWith("<!doctype html><html><head>\n<script>\nconst nativeBoot = 1;\n</script>\n<script id=\"t3x-boot-4\">"));
      assert.equal(K.unitExtras(out, on()), out, "already in place");
      assert.equal(Buffer.byteLength(K.unitExtras(page, on({ sidebarMode: "native" }))), Buffer.byteLength(page));
    });

    test("the loader is refused without room, without a policy that allows it, or on top of another loader", () => {
      const page = html(`// ${"padding ".repeat(300)}\nconst nativeBoot = 1;`);
      assert.ok(K.cspAllowsLoader(CSP));
      assert.throws(() => K.unitExtras(html("const nativeBoot = 1;"), on()), /index\.html needs \d+ more bytes/);
      for (const blocked of [CSP.replace("script-src 'self' 'unsafe-inline'", "script-src 'self'"), CSP.replace("style-src 'self' 'unsafe-inline'", "style-src 'self'"), CSP.replace('"http:"', '"https:"'), CSP.replace("script-src 'self'", "script-src 'nonce-1'"), ""]) {
        assert.throws(() => K.unitExtras(page, on({ desktopMain: blocked })), /content policy/, blocked);
      }
      assert.throws(() => K.unitExtras(page.replace("</head>", '<script id="t3x-boot-3">0</script></head>'), on()), /another loader/);
      assert.throws(() => K.unitExtras("<html><head></head></html>", on()), /boot script/);
      assert.throws(() => K.extrasBoot(LOADER, "off"), /malformed/);
    });

    test("the key and the token must both be there and well formed", () => {
      const file = process.env.T3X_LOADER_KEY, saved = fs.readFileSync(file);
      try {
        assert.deepEqual(K.readLoader(), LOADER);
        for (const bad of ["{", "{}", JSON.stringify({ spki: LOADER_SPKI }), JSON.stringify({ token: TOKEN }), JSON.stringify({ spki: '"', token: TOKEN }), JSON.stringify({ spki: LOADER_SPKI, token: `${TOKEN}0` }), JSON.stringify({ spki: LOADER_SPKI, token: 7 })]) {
          fs.writeFileSync(file, bad);
          assert.equal(K.readLoader(), null, bad);
        }
      } finally { fs.writeFileSync(file, saved); }
    });

    test("the loader inserts the add-ons inline, re-fetches on a new /version, and is silent when the service is down", async () => {
      const inner = boot().slice(boot().indexOf(">") + 1, -"</script>".length);
      assert.ok(inner.includes("http://127.0.0.1:8793/"));
      assert.ok(!inner.includes("<") && /^[\x20-\x7e]*$/.test(inner));
      new vm.Script(inner);
      const sign = (version, css, js) => crypto.sign("sha256", signedBytes(version, css, js), { key: loaderPair.privateKey, dsaEncoding: "ieee-p1363" }).toString("base64");
      const load = async (serve) => {
        const head = [];
        const listeners = {};
        const marks = [];
        const keys = [];
        const doc = {
          documentElement: { setAttribute: (name, value) => marks.push([name, value, head.length, pending.length]) },
          head: { append: (...nodes) => { keys.push(win.t3xKey); head.push(...nodes); } },
          createElement: (tag) => ({ tag, remove() { head.splice(head.indexOf(this), 1); } }),
          querySelectorAll: (sel) => head.filter((n) => sel.split(",").includes(`#${n.id}`)),
        };
        const win = { addEventListener: (type, fn) => { listeners[type] = fn; } };
        const pending = [];
        const fetch = (url) => {
          const job = (async () => {
            const body = await serve(url);
            if (body === null) throw new TypeError("Failed to fetch");
            return { ok: true, text: async () => body };
          })();
          pending.push(job);
          return job;
        };
        vm.runInNewContext(inner, { document: doc, window: win, fetch, Promise, crypto, atob, TextEncoder, Uint8Array });
        await Promise.allSettled(pending);
        await new Promise((r) => setTimeout(r, 50));
        return { head, listeners, win, marks, keys };
      };
      let version = "1";
      const css = "x{}";
      const js = "void 0";
      const served = await load(async (url) => {
        const name = url.replace("http://127.0.0.1:8793/", "").replace(`?k=${TOKEN}`, "");
        assert.ok(url.endsWith(`?k=${TOKEN}`), "every request carries the token");
        if (name === "extras.sig") return sign(version, css, js);
        return { version, "extras.css": css, "extras.js": js }[name];
      });
      assert.deepEqual(served.head.map((n) => [n.tag, n.id, n.textContent]), [["style", "t3x-css", "x{}"], ["script", "t3x-js", "void 0"]]);
      assert.deepEqual(served.marks, [["data-t3-sidebar-mode", "custom", 0, 0]]);
      assert.deepEqual(served.keys, [TOKEN], "the add-ons find the token as they start");
      let torn = 0;
      served.win.t3xTeardown = () => { torn += 1; };
      served.listeners.focus();
      await new Promise((r) => setTimeout(r, 40));
      assert.equal(torn, 0, "same version must not reload");
      version = "2";
      served.listeners.focus();
      await new Promise((r) => setTimeout(r, 40));
      assert.equal(torn, 1);
      assert.equal(served.head.length, 2, "old add-on nodes were not removed");
      const down = await load(async () => null);
      assert.equal(down.head.length, 0);
      assert.equal(down.win.t3xKey, undefined);
      assert.equal(typeof down.listeners.focus, "function");
    });

    // ---------- first click ----------

    test("firstClick refuses when T3 sets acceptFirstMouse itself or the Mac branch changes shape", () => {
      const fake = (body) => `function getWindowTitleBarOptions(dark, platform) {\n${body}\n}\nnew BrowserWindow({ ...getWindowTitleBarOptions(false, "darwin") });\n`;
      const mac = `if (platform === "darwin") return {\n\ttitleBarStyle: "hiddenInset"\n};\nreturn {};`;
      assert.match(K.unitFirstClick(fake(mac)), /return \{acceptFirstMouse: true, \n\ttitleBarStyle/);
      assert.throws(() => K.unitFirstClick(fake(mac).replace("BrowserWindow({", "BrowserWindow({ acceptFirstMouse: false,")), /sets acceptFirstMouse itself/);
      const done = fake(`if (platform === "darwin") return { acceptFirstMouse: true, titleBarStyle: "hiddenInset" };\nreturn {};`);
      assert.equal(K.unitFirstClick(done), done);
      assert.throws(() => K.unitFirstClick(fake(`if (platform === "darwin") return { ...base, titleBarStyle: "hiddenInset" };\nreturn {};`)), /spread/);
      assert.throws(() => K.unitFirstClick(fake(`return { titleBarStyle: "hidden" };`)), /Mac branch/);
      assert.throws(() => K.unitFirstClick(fake(mac).replace("BrowserWindow({ ...getWindowTitleBarOptions(false, \"darwin\") })", "BrowserWindow(getWindowTitleBarOptions(false, \"darwin\"))")), /no longer spreads/);
      assert.throws(() => K.unitFirstClick("function other() {}\n"), /declared 0 times/);
      assert.throws(() => K.absorb("var a = 1;\n", 5, "script"), /no comment block/);
    });

    const titleBar = 'function getWindowTitleBarOptions(dark, platform){if(platform==="darwin")return {titleBarStyle:"hiddenInset"};return {}}';
    const spread = '...getWindowTitleBarOptions(shouldUseDarkColors, environment.platform)';
    const main = 'electronWindow.create({...environment.platform === "darwin" ? { disableAutoHideCursor: true } : {},title:environment.displayName,' + spread + ',webPreferences:{}});';
    const popout = 'let popup={overrideBrowserWindowOptions:{width:THREAD_POPOUT_SIZE.width,' + spread + '}};';

    test("only a recognized Mac main window accepts first mouse, including with a shared helper", () => {
      const result = K.unitFirstClick(titleBar + main + popout);
      assert.equal(K.unitFirstClick(result), result);
      assert.ok(result.startsWith(titleBar) && result.endsWith(popout) && result !== titleBar + main + popout);
      for (const platform of ["darwin", "win32"]) {
        const box = { environment: { platform }, shouldUseDarkColors: false, THREAD_POPOUT_SIZE: { width: 400 } };
        box.electronWindow = { create: opts => { box.opts = opts; } };
        const popup = vm.runInNewContext(result + "popup.overrideBrowserWindowOptions", box);
        assert.equal(box.opts.acceptFirstMouse, platform === "darwin" ? true : undefined);
        assert.equal(popup.acceptFirstMouse, undefined);
      }
      for (const src of [popout, main + popout + main, main + popout.replace("THREAD_POPOUT_SIZE", "OTHER"),
        main.replace("disableAutoHideCursor", "renamed") + popout, main + popout.replace("width:", "acceptFirstMouse:false,width:")]) {
        assert.throws(() => K.unitFirstClick(titleBar + src));
      }
    });

    // ---------- the whole build (fast synthetic app.asar) ----------

    test("a fresh build gets both changes, nothing else moves, and a second pass finds nothing to do", () => {
      startRealSmokes();
      fresh();
      assert.deepEqual(statesOf(K.inspect(asar)), PATCHED, "the test copy is not a fresh build");
      const first = K.apply({ reason: "test" });
      assert.deepEqual(statesOf(first), PATCHED);
      const now = filesOf();
      assert.ok(now[K.INDEX].includes(boot()));
      assert.equal(now[MAIN_JS], T3[MAIN_JS], "T3's main script is not touched");
      for (const rel of FILES) assert.equal(Buffer.byteLength(now[rel]), Buffer.byteLength(T3[rel]), rel);
      const again = K.apply({ reason: "test" });
      assert.equal(again.wrote, false);
      assert.deepEqual(statesOf(again), ALREADY);
    });

    function writtenByOlderKeeper() {
      fresh();
      const edit = {
        [K.INDEX]: T3[K.INDEX].replace(/<\/head>/, "</HEAD>").replace("<script>", "<SCRIPT>"),
        [MAIN_JS]: T3[MAIN_JS].replace(/208/, "140"),
        [K.DESKTOP_MAIN]: T3[K.DESKTOP_MAIN].replace("function ", "function\t"),
      };
      const fd = fs.openSync(asar, "r+");
      try { K.writeEntries(fd, K.readLayout(fd), FILES.map((rel) => ({ rel, buf: Buffer.from(edit[rel]) }))); } finally { fs.closeSync(fd); }
      for (const rel of FILES) assert.notEqual(filesOf()[rel], T3[rel]);
      const files = Object.fromEntries(FILES.map((rel) => [rel, { sha: K.sha(Buffer.from(T3[rel])), base64: Buffer.from(T3[rel]).toString("base64") }]));
      fs.mkdirSync(path.join(HOME, "backups"), { recursive: true });
      fs.writeFileSync(path.join(HOME, "backups", `${BUILD}.json.gz`), zlib.gzipSync(JSON.stringify({ version: BUILD, identity: {}, files })));
      fs.writeFileSync(path.join(HOME, "state.json"), JSON.stringify({ keeperVersion: 25, produced: { build: BUILD, identity: K.asarIdentity() } }));
    }

    test("an upgrade takes everything an older keeper wrote back out in the same pass", () => {
      fresh();
      K.apply({ reason: "test" });
      const clean = filesOf();
      writtenByOlderKeeper();
      const out = K.apply({ reason: "test" });
      assert.deepEqual(statesOf(out), PATCHED);
      assert.deepEqual(filesOf(), clean, "same bytes as on a fresh build");
    });

    test("without the originals, the keeper refuses to patch its own output again", () => {
      writtenByOlderKeeper();
      const before = fileSha(asar), backup = path.join(HOME, "backups", `${BUILD}.json.gz`);
      fs.renameSync(backup, `${backup}.away`);
      try {
        assert.throws(() => K.apply({ reason: "test" }), /not backed up/);
        assert.equal(fileSha(asar), before);
      } finally { fs.renameSync(`${backup}.away`, backup); }
      const data = JSON.parse(zlib.gunzipSync(fs.readFileSync(backup)).toString("utf8"));
      data.files[MAIN_JS].base64 = Buffer.from("damaged").toString("base64");
      fs.writeFileSync(backup, zlib.gzipSync(JSON.stringify(data)));
      assert.throws(() => K.apply({ reason: "test" }), /corrupt/);
      assert.equal(fileSha(asar), before);
      fs.rmSync(backup);
    });

    test("switching the loader off gives back T3's own page and keeps first click; switching it on again restores it", () => {
      fresh();
      const own = K.apply({ reason: "test" });
      const { produced } = own;
      fs.writeFileSync(path.join(HOME, "state.json"), JSON.stringify({ produced: { build: BUILD, identity: produced } }));
      const both = filesOf();
      setDisabled(["extras", "rule", "fit"]);
      const off = K.apply({ reason: "test" });
      assert.deepEqual(statesOf(off), { extras: "disabled", firstClick: "already" });
      assert.equal(filesOf()[K.INDEX], T3[K.INDEX]);
      assert.equal(filesOf()[K.DESKTOP_MAIN], both[K.DESKTOP_MAIN]);
      fs.rmSync(DISABLED);
      fs.writeFileSync(path.join(HOME, "state.json"), JSON.stringify({ produced: { build: BUILD, identity: off.produced } }));
      assert.deepEqual(statesOf(K.apply({ reason: "test" })), { extras: "patched", firstClick: "already" });
      assert.deepEqual(filesOf(), both);
    });

    test("one change failing leaves the other working and the failed file as it was", () => {
      fresh();
      const broken = T3[K.DESKTOP_MAIN].replaceAll("getWindowTitleBarOptions", "getWindowTitleBarOptionz");
      const fd = fs.openSync(asar, "r+");
      try { K.writeEntries(fd, K.readLayout(fd), [{ rel: K.DESKTOP_MAIN, buf: Buffer.from(broken) }]); } finally { fs.closeSync(fd); }
      const out = K.apply({ reason: "test" });
      assert.deepEqual(statesOf(out), { extras: "patched", firstClick: "failed" });
      assert.deepEqual(out.failed, ["firstClick"]);
      assert.equal(filesOf()[K.DESKTOP_MAIN], broken);
      assert.ok(filesOf()[K.INDEX].includes(boot()));
    });

    test("the notice names a failure first, then a reload, and is silent when nothing changed", () => {
      const at = (extra) => K.noticeFor({ version: "0.1.18-nightly.20261222.6627", failed: [], wrote: false, ...extra });
      assert.equal(at({ failed: ["extras"], wrote: true }), "Couldn't fully apply the sidebar fix to build 6627. Ask an agent to update it.");
      assert.equal(at({ wrote: true }), "Re-applied to build 6627. Press Shift-Cmd-R in T3 to reload.");
      assert.equal(at({}), null);
    });

    test("the token never reaches the command output, the log or the saved state", () => {
      fresh();
      const seen = ["--dry-run", "--apply", "--status", "--dry-run", "--restore"].map((arg) => {
        const r = run(arg);
        assert.equal(r.status, 0, arg + r.stdout + r.stderr);
        return r.stdout + r.stderr;
      });
      assert.match(seen[0], /"firstPass": "extras:patched, firstClick:patched",\n\s+"secondPass": "extras:already, firstClick:already"/);
      assert.match(seen[2], /"extras": "patched",\n\s+"firstClick": "patched"/);
      for (const name of ["state.json"]) seen.push(fs.readFileSync(path.join(HOME, name), "utf8"));
      seen.push(fs.readFileSync(path.join(process.env.T3_SIDEBAR_DIR, "applied.json"), "utf8"));
      for (const text of seen) assert.ok(!text.includes(TOKEN));
    });

    test("commands of removed features are unknown, and only the loader can be switched on its own", () => {
      for (const arg of ["--snooze", "--reminders", "--false-alarm", "--trial-report"]) assert.equal(run(arg).status, 64, arg);
      for (const unit of ["wrap", "fit", "firstClick"]) {
        const r = run("--disable", unit);
        assert.equal(r.status, 64);
        assert.match(r.stderr, /only extras can be switched off/);
      }
    });

    test("a file with no Mac window options still says why, and byte balance needs a comment", () => {
      assert.throws(() => K.absorb("var a = 1;\n", 5, "script"), /no comment block/);
      const src = "/* one\n two */ var a = 1;\n";
      assert.equal(K.absorb(`${src}var b;`, Buffer.byteLength(src), "script").length, Buffer.byteLength(src));
    });

    test("the old copy a running app holds open gets the same bytes (live effect)", () => {
      fresh();
      const appFd = fs.openSync(asar, "r");
      try {
        K.apply({ reason: "test" });
        const layout = K.readLayout(appFd);
        const seen = (rel) => K.readEntry(appFd, layout, rel).toString("utf8");
        assert.equal(seen(K.INDEX), filesOf()[K.INDEX], "running app's index.html not updated");
        assert.equal(seen(K.DESKTOP_MAIN), T3[K.DESKTOP_MAIN], "the desktop file should be left alone in the running copy");
        assert.notEqual(fs.fstatSync(appFd).ino, fs.statSync(asar).ino, "file was edited in place, not replaced");
      } finally {
        fs.closeSync(appFd);
      }
    });

    // ---------- crash safety ----------

    test("a crash before the switch leaves app.asar untouched; the leftover clone is cleaned up", () => {
      fresh();
      const before = fileSha(asar);
      const ino = fs.statSync(asar).ino;
      assert.throws(() => K.apply({ reason: "test", hooks: { beforeRename: () => { throw new Error("simulated crash"); } } }), /simulated crash/);
      assert.equal(fileSha(asar), before);
      assert.equal(fs.statSync(asar).ino, ino);
      assert.deepEqual(fs.readdirSync(path.dirname(asar)).filter((n) => n.startsWith(K.TMP_PREFIX)), []);
      const state = JSON.parse(fs.readFileSync(path.join(HOME, "state.json"), "utf8"));
      assert.equal(state.placing, null);
      const stale = path.join(path.dirname(asar), `${K.TMP_PREFIX}999999`);
      fs.writeFileSync(stale, "half-written");
      K.removeStaleTemps();
      assert.equal(fs.existsSync(stale), false);
      assert.equal(fileSha(asar), before);
    });

    // ---------- exact build generation ----------

    test("an app.asar swapped in after the check is never written", () => {
      fresh();
      const checked = K.asarIdentity();
      const swapped = path.join(tmp, "swapped.asar");
      copyClone(pristineSynth, swapped);
      fs.renameSync(swapped, asar);
      const before = fileSha(asar);
      assert.throws(() => K.apply({ reason: "test", checked }), /replaced/);
      assert.equal(fileSha(asar), before);
    });

    test("a swap during the write is caught at the switch", () => {
      fresh();
      const checked = K.asarIdentity();
      const swapped = path.join(tmp, "swapped2.asar");
      copyClone(pristineSynth, swapped);
      let before;
      assert.throws(() => K.apply({
        reason: "test",
        checked,
        hooks: { beforeRename: () => { fs.renameSync(swapped, asar); before = fileSha(asar); } },
      }), /replaced/);
      assert.equal(fileSha(asar), before);
      assert.deepEqual(fs.readdirSync(path.dirname(asar)).filter((n) => n.startsWith(K.TMP_PREFIX)), []);
    });

    test("nothing is written once T3 for the checked build has stopped", () => {
      fresh();
      const before = fileSha(asar);
      assert.throws(() => K.apply({ reason: "test", checked: K.asarIdentity(), guard: () => false }), /no longer running/);
      assert.equal(fileSha(asar), before);
    });

    test("a failed live write is rolled back; the file on disk is still fully patched", () => {
      fresh();
      const appFd = fs.openSync(asar, "r");
      try {
        const out = K.apply({ reason: "test", hooks: { liveWrite: () => { throw new Error("injected I/O error"); } } });
        assert.equal(out.live, "rolled-back");
        const seen = Buffer.alloc(fs.statSync(pristineSynth).size);
        fs.readSync(appFd, seen, 0, seen.length, 0);
        const pristineBuf = fs.readFileSync(pristineSynth);
        const fd = fs.openSync(pristineSynth, "r");
        const layout = K.readLayout(fd);
        fs.closeSync(fd);
        assert.ok(seen.subarray(layout.dataOffset).equals(pristineBuf.subarray(layout.dataOffset)), "running copy left torn");
        assert.ok(filesOf()[K.INDEX].includes(boot()), "disk copy should be patched");
      } finally {
        fs.closeSync(appFd);
      }
    });

    test("a swap after the guard but before the switch is caught", () => {
      fresh();
      const swapped = path.join(tmp, "swapped3.asar");
      copyClone(pristineSynth, swapped);
      let before;
      assert.throws(() => K.apply({
        reason: "test",
        checked: K.asarIdentity(),
        hooks: { afterGuard: () => { fs.renameSync(swapped, asar); before = fileSha(asar); } },
      }), /replaced/);
      assert.equal(fileSha(asar), before);
    });

    test("short writes are completed, so backups stay readable", () => {
      fresh();
      const real = fs.writeSync;
      fs.writeSync = (fd, buf, off = 0, len = buf.length - off, pos = null) => real(fd, buf, off, Math.max(1, Math.floor(len / 2)), pos);
      try {
        K.apply({ reason: "test" });
      } finally {
        fs.writeSync = real;
      }
      const backups = fs.readdirSync(path.join(process.env.T3_KEEPER_HOME, "backups"));
      assert.ok(backups.length > 0);
      for (const b of backups) {
        const data = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(process.env.T3_KEEPER_HOME, "backups", b))).toString("utf8"));
        for (const info of Object.values(data.files)) assert.equal(K.sha(Buffer.from(info.base64, "base64")), info.sha);
      }
      assert.deepEqual(statesOf(K.inspect(asar)), ALREADY);
    });

    test("a keeper killed during the live update leaves the running copy whole and the new file complete and its own", () => {
      fresh();
      const appFd = fs.openSync(asar, "r");
      const before = fileSha(asar);
      try {
        const worker = path.join(tmp, "kill-worker.mjs");
        fs.writeFileSync(worker, `
          const K = await import(${JSON.stringify(KEEPER)});
          K.apply({ reason: "kill-test", hooks: { liveWrite: () => process.kill(process.pid, "SIGKILL") } });
        `);
        const r = spawnSync(process.execPath, [worker], { env: { ...process.env }, encoding: "utf8" });
        assert.equal(r.signal, "SIGKILL", r.stderr);
        assert.equal(K.readEntry(appFd, K.readLayout(appFd), K.INDEX).toString("utf8"), T3[K.INDEX], "the running copy is still whole");
        assert.ok(filesOf()[K.INDEX].includes(boot()), "the new file on disk is complete");
        const again = run("--apply");
        assert.equal(again.status, 0, again.stdout + again.stderr);
        assert.equal(run("--disable", "extras").status, 0);
        assert.equal(filesOf()[K.INDEX], T3[K.INDEX], "switched off, the page is T3's own again");
        const back = run("--restore");
        assert.equal(back.status, 0, back.stdout + back.stderr);
        assert.equal(fileSha(asar), before);
      } finally {
        fs.closeSync(appFd);
      }
    });

    test("while T3's version can't be read, nothing is written and no state is saved", () => {
      fresh();
      const [before, state] = [fileSha(asar), path.join(HOME, "state.json")];
      const saved = fs.existsSync(state) ? fs.readFileSync(state, "utf8") : null;
      const env = { ...process.env, T3_APP_PATH: path.join(tmp, "no-such-app") };
      for (const command of ["--auto", "--apply", "--restore"]) {
        const r = spawnSync(process.execPath, [KEEPER, command], { env, encoding: "utf8" });
        assert.equal(r.status, 1, command);
        assert.match(r.stdout + r.stderr, /couldn't read T3's version/, command);
      }
      assert.equal(fileSha(asar), before);
      assert.equal(fs.existsSync(state) ? fs.readFileSync(state, "utf8") : null, saved);
      assert.ok(!fs.existsSync(path.join(HOME, "backups", "unknown.json.gz")));
    });

    test("only an app.asar a running T3 process has open counts as launched", () => {
      fresh();
      const fd = fs.openSync(asar, "r");
      try {
        assert.equal(K.launchedByT3(K.asarIdentity()), false);
        assert.equal(K.desktopHasIt(K.asarIdentity()), false);
      } finally {
        fs.closeSync(fd);
      }
    });

    test("restore only undoes the exact file the keeper produced", () => {
      fresh();
      const before = fileSha(asar);
      const a1 = run("--apply");
      assert.equal(a1.status, 0, a1.stdout + a1.stderr);
      assert.notEqual(fileSha(asar), before);
      const r1 = run("--restore");
      assert.equal(r1.status, 0, r1.stdout + r1.stderr);
      assert.equal(fileSha(asar), before, "restore did not give back the original bytes");
      assert.equal(run("--apply").status, 0);
      fresh();
      const other = fileSha(asar);
      const r2 = run("--restore");
      assert.notEqual(r2.status, 0);
      assert.match(r2.stdout + r2.stderr, /not the file the keeper patched/);
      assert.equal(fileSha(asar), other);
    });

    test("a new device number after a Mac restart still counts as the keeper's own file and keeps asarKey stable", () => {
      fresh();
      const before = fileSha(asar);
      assert.equal(run("--apply").status, 0);
      const id = K.asarIdentity();
      assert.equal(K.asarKey(id), K.asarKey({ ...id, dev: id.dev + 9 }));
      const statePath = path.join(process.env.T3_KEEPER_HOME, "state.json");
      const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
      state.produced.identity.dev += 2;
      fs.writeFileSync(statePath, JSON.stringify(state));
      const auto = run("--auto");
      assert.equal(auto.status, 0, auto.stdout + auto.stderr);
      assert.equal(auto.stdout.trim(), "", "no spurious --auto re-run after dev shift");
      const r = run("--restore");
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.equal(fileSha(asar), before, "restore did not give back the original bytes");
      // Legacy 5-field dev:ino:size:birthtimeMs:mtimeMs restored state (written by pre-K4 keepers)
      // must still be recognized so --auto does NOT re-patch an already-restored build!
      const restoredId = K.asarIdentity();
      const restoredState = JSON.parse(fs.readFileSync(statePath, "utf8"));
      restoredState.key = `${restoredId.dev}:${K.asarKey(restoredId)}`;
      fs.writeFileSync(statePath, JSON.stringify(restoredState));
      const autoAfterRestore = run("--auto");
      assert.equal(autoAfterRestore.status, 0, autoAfterRestore.stdout + autoAfterRestore.stderr);
      assert.equal(fileSha(asar), before, "--auto must not re-patch a legacy-key restored build");
    });

    test("apply reports the identity of the file it wrote, not whatever is at the path later", () => {
      fresh();
      const out = K.apply({ reason: "test" });
      const st = fs.statSync(asar);
      assert.equal(out.produced.ino, st.ino);
      assert.equal(out.produced.birthtimeMs, st.birthtimeMs);
      fresh();
      assert.notEqual(out.produced.ino, fs.statSync(asar).ino);
    });

    // ---------- K2 / K7 / K8 hardening regressions ----------

    test("K2: concurrent code.flock lets --auto exit 0 quietly, while install-in-progress.json exits 75", () => {
      fresh();
      const flockFile = path.join(HOME, "code.flock");
      const markerFile = path.join(HOME, "install-in-progress.json");
      const lease = lock(flockFile);
      assert.ok(lease, "acquired code.flock");
      try {
        const auto = run("--auto");
        assert.equal(auto.status, 0, auto.stdout + auto.stderr);
        assert.equal(auto.stdout, "");
        assert.equal(auto.stderr, "");
        fs.writeFileSync(markerFile, JSON.stringify({ phase: "replacing" }));
        try {
          const duringInstall = run("--auto");
          assert.equal(duringInstall.status, 75);
          assert.match(JSON.parse(duringInstall.stdout).message, /being updated/);
        } finally {
          fs.rmSync(markerFile, { force: true });
        }
      } finally {
        unlock(lease);
      }
    });

    test("K7: --disable and --enable extras apply immediately on an already-patched build while T3 is closed", () => {
      fresh();
      const deferred = run("--disable", "extras");
      assert.equal(deferred.status, 0, deferred.stdout + deferred.stderr);
      assert.match(deferred.stdout, /background job applies it after T3 starts/);
      fs.rmSync(DISABLED, { force: true });

      assert.equal(run("--apply").status, 0);
      assert.ok(filesOf()[K.INDEX].includes(boot()));
      const off = run("--disable", "extras");
      assert.equal(off.status, 0, off.stdout + off.stderr);
      assert.match(off.stdout, /extras switched off \(disabled\)/);
      assert.equal(filesOf()[K.INDEX], T3[K.INDEX]);
      const backOn = run("--enable", "extras");
      assert.equal(backOn.status, 0, backOn.stdout + backOn.stderr);
      assert.match(backOn.stdout, /extras switched on \(patched\)/);
      assert.ok(filesOf()[K.INDEX].includes(boot()));
    });

    test("K8: writeFileDurable removes its .tmp file if writing fails", () => {
      const dir = fs.mkdtempSync(path.join(tmp, "durable-"));
      const dest = path.join(dir, "out.json");
      const realWrite = fs.writeSync;
      fs.writeSync = () => { throw new Error("disk full"); };
      try {
        assert.throws(() => K.writeFileDurable(dest, "hello"), /disk full/);
      } finally {
        fs.writeSync = realWrite;
      }
      assert.deepEqual(fs.readdirSync(dir), [], "temp file must be cleaned up on error");
    });

    // ---------- sidebar mode (the T3 Sidebar app's request; 25 Nov 2026) ----------

    const SIDEBAR_DIR = process.env.T3_SIDEBAR_DIR;
    const writeRequest = (mode, generation = crypto.randomUUID().toUpperCase()) => {
      fs.mkdirSync(SIDEBAR_DIR, { recursive: true });
      fs.writeFileSync(path.join(SIDEBAR_DIR, "request.json"), JSON.stringify({ mode, generation }));
      return generation;
    };
    const clearSidebar = () => fs.rmSync(SIDEBAR_DIR, { recursive: true, force: true });
    const pageOf = () => filesOf()[K.INDEX];
    const produce = (out) => fs.writeFileSync(path.join(HOME, "state.json"), JSON.stringify({ produced: { build: BUILD, identity: out.produced } }));

    test("sidebar mode: requests are read strictly; an unreadable one keeps the last verified mode", () => {
      clearSidebar();
      assert.deepEqual(K.readSidebarRequest(), { mode: "custom", generation: null });
      const g = writeRequest("native", "e621e1f8-c36c-495a-93fc-0c247a3e6e5f");
      assert.deepEqual(K.readSidebarRequest(), { mode: "native", generation: g.toUpperCase() });
      for (const bad of ["not json", JSON.stringify({ mode: "off", generation: g }), JSON.stringify({ mode: "native" })]) {
        fs.writeFileSync(path.join(SIDEBAR_DIR, "request.json"), bad);
        const t = K.sidebarTarget();
        assert.equal(t.mode, "custom");
        assert.match(t.error, /not a valid sidebar request/);
        assert.equal(t.key, "unreadable:custom");
      }
      K.writeSidebarReceipt({ target: { mode: "native", generation: g, error: null }, version: BUILD, check: { ok: true, units: {} }, live: "closed" });
      assert.equal(K.sidebarTarget().mode, "native", "a corrupt request never flips a verified native sidebar back");
      clearSidebar();
    });

    test("sidebar mode: the build switches both ways on disk, verified by reading it back", () => {
      clearSidebar();
      fresh();
      const customOut = K.apply({ reason: "test", target: K.sidebarTarget() });
      produce(customOut);
      assert.equal(customOut.sidebarMode, "custom");
      const customPage = pageOf();
      assert.ok(K.verifySidebar(asar, "custom").ok);
      assert.equal(K.verifySidebar(asar, "native").ok, false);

      const g1 = writeRequest("native");
      const t1 = K.sidebarTarget();
      const nativeOut = K.apply({ reason: "test", target: t1 });
      produce(nativeOut);
      assert.deepEqual(statesOf(nativeOut), { extras: "patched", firstClick: "already" });
      assert.ok(pageOf().includes('setAttribute("data-t3-sidebar-mode","native")') && !pageOf().includes('"data-t3-sidebar-mode","custom"'));
      assert.ok(K.verifySidebar(asar, "native").ok);
      const receipt = K.recordSidebar(t1, BUILD, nativeOut);
      assert.equal(receipt.state, "verified");
      assert.equal(receipt.generation, g1);
      assert.deepEqual(receipt.units, { extras: "already" });
      assert.notEqual(receipt.live, "reload", "T3 never has this test copy open, so a reload can't show it");
      assert.deepEqual(receipt.verified.map((v) => [v.version, v.mode]), [[BUILD, "native"]]);
      assert.equal(K.apply({ reason: "test", target: t1 }).wrote, false, "a second pass finds nothing to do");

      const t2 = (writeRequest("custom"), K.sidebarTarget());
      const backOut = K.apply({ reason: "test", target: t2 });
      assert.equal(backOut.wrote, true);
      assert.equal(pageOf(), customPage, "returning to custom restores the exact custom bytes");
      assert.equal(K.recordSidebar(t2, BUILD, backOut).state, "verified");
      clearSidebar();
    });

    test("sidebar mode: never verified without the loader, after a failure, or for an unreadable request", () => {
      clearSidebar();
      fresh();
      const t = (writeRequest("native"), K.sidebarTarget());
      const out = K.apply({ reason: "test", target: t });
      const keyFile = process.env.T3X_LOADER_KEY;
      fs.renameSync(keyFile, `${keyFile}.away`);
      try {
        const check = K.verifySidebar(asar, "native");
        assert.equal(check.ok, false);
        assert.match(check.reason, /no key/);
      } finally {
        fs.renameSync(`${keyFile}.away`, keyFile);
      }
      setDisabled(["extras"]);
      assert.match(K.verifySidebar(asar, "native").reason, /switched off/);
      fs.rmSync(DISABLED, { force: true });
      const denied = Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" });
      const failed = K.recordSidebar(t, BUILD, null, denied);
      assert.equal(failed.state, "failed");
      assert.match(failed.reason, /macOS did not allow/);
      assert.equal(K.recordSidebar(t, BUILD, null, new Error("app.asar was replaced; will retry")), null, "transient errors write nothing");
      assert.equal(K.recordSidebar(t, BUILD, out).state, "verified");
      fs.writeFileSync(path.join(SIDEBAR_DIR, "request.json"), "{");
      const unreadable = K.recordSidebar(K.sidebarTarget(), BUILD, out);
      assert.equal(unreadable.state, "failed");
      assert.equal(unreadable.mode, "native", "disk keeps the last verified mode");
      assert.deepEqual(unreadable.verified.map((v) => v.mode), ["native"]);
      clearSidebar();
    });

    test("sidebar mode: without the add-ons loader a switch fails, and history drops what disk no longer shows", () => {
      clearSidebar();
      fresh();
      const t0 = K.sidebarTarget();
      const first = K.apply({ reason: "test", target: t0 });
      produce(first);
      assert.equal(K.recordSidebar(t0, BUILD, first).state, "verified");
      const keyFile = process.env.T3X_LOADER_KEY;
      fs.renameSync(keyFile, `${keyFile}.away`);
      try {
        const t = (writeRequest("native"), K.sidebarTarget());
        const out = K.apply({ reason: "test", target: t });
        assert.equal(out.results.extras.state, "blocked");
        assert.match(out.sidebarError, /couldn't stage T3 sidebar .*extras: install t3-extras first/);
        assert.equal(pageOf(), T3[K.INDEX], "an unusable loader is taken out");
        const receipt = K.recordSidebar(t, BUILD, out);
        assert.equal(receipt.state, "failed");
        assert.equal(K.verifySidebar(asar, "custom").ok, false);
        assert.deepEqual(receipt.verified.filter((v) => v.version === BUILD), [], "history no longer claims this build");
      } finally {
        fs.renameSync(`${keyFile}.away`, keyFile);
      }
      clearSidebar();
    });

    test("sidebar mode: an in-place write that fails part-way puts every byte back", () => {
      clearSidebar();
      fresh();
      K.apply({ reason: "test", target: K.sidebarTarget() });
      const before = filesOf();
      const headerOf = () => { const fd = fs.openSync(asar, "r"); try { return K.readLayout(fd).headerBuf; } finally { fs.closeSync(fd); } };
      const headerBefore = headerOf();
      const originals = Object.fromEntries(FILES.map((rel) => [rel, Buffer.from(T3[rel])]));
      const { layout, files: items } = K.inspect(asar, null, { sidebarMode: "native", originals });
      assert.deepEqual(items.map((f) => [f.rel, f.live]), [[K.INDEX, true]]);
      const real = fs.writeSync;
      let calls = 0;
      fs.writeSync = (...args) => {
        calls += 1;
        if (calls === 2) throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
        return real(...args);
      };
      try {
        assert.throws(() => K.commitInPlace({ checked: K.asarIdentity(asar), version: BUILD, layout, items }), /ENOSPC/);
      } finally {
        fs.writeSync = real;
      }
      assert.ok(calls >= 3, "the span already written was written back");
      assert.deepEqual(filesOf(), before);
      assert.ok(headerOf().equals(headerBefore));
      const ino = fs.statSync(asar).ino;
      const origStatfs = fs.statfsSync;
      fs.statfsSync = () => ({ bavail: 1, bsize: 4096 });
      try {
        assert.throws(() => K.commitInPlace({ checked: K.asarIdentity(asar), version: BUILD, layout, items }), /less than 1 GB free/);
      } finally {
        fs.statfsSync = origStatfs;
      }
      assert.deepEqual(filesOf(), before, "low-space guard refuses commitInPlace before touching app.asar");
      assert.equal(K.commitInPlace({ checked: K.asarIdentity(asar), version: BUILD, layout, items }).live, "updated");
      assert.equal(fs.statSync(asar).ino, ino);
      assert.ok(K.verifySidebar(asar, "native").ok);
      clearSidebar();
    });
});

describe("real app.asar integration smoke (4 tests)", { concurrency: 3, skip: !HAS_REAL_APP }, () => {
  test("real app.asar smoke 1 (extras): the loader fits this build's page, and T3's own theme start-up runs the same", () => {
    const original = REAL_T3[K.INDEX];
    const out = K.unitExtras(original, on({ desktopMain: REAL_T3[K.DESKTOP_MAIN] }));
    assert.equal(Buffer.byteLength(out), Buffer.byteLength(original));
    const scriptOf = (text) => text.match(/<script>([\s\S]*?)<\/script>/)[1];
    const runTheme = (script, theme, dark) => {
      const result = { dataset: {}, styles: {}, classes: {}, meta: {} };
      const context = {
        window: { localStorage: { getItem: key => key === "t3code:theme" ? theme : null }, matchMedia: () => ({ matches: dark }) },
        document: {
          documentElement: { dataset: result.dataset, classList: { toggle: (key, value) => { result.classes[key] = value; } }, style: { setProperty: (key, value) => { result.styles[key] = value; }, set backgroundColor(value) { result.styles.backgroundColor = value; } } },
          querySelectorAll: () => [{ setAttribute: (key, value) => { result.meta[key] = value; } }],
        },
        CSS: { supports: () => true },
      };
      vm.runInNewContext(script, context);
      return result;
    };
    for (const theme of [null, "system", "light", "dark", "grove", "t3-chat"]) {
      for (const dark of [false, true]) assert.deepEqual(runTheme(scriptOf(out), theme, dark), runTheme(scriptOf(original), theme, dark));
    }
  });

  test("real app.asar smoke 2 (firstClick): acceptFirstMouse for the Mac main window only, keeping main.cjs's length", () => {
    startRealSmokes();
    return smokeJobs.firstClick;
  });

  test("real app.asar smoke 3 (full apply + --restore): patches both units, leaves main asset untouched, and restores original bytes", () => {
    startRealSmokes();
    return smokeJobs.applyRestore;
  });

  test("real app.asar smoke 4 (sidebar mode): switches native -> custom on the real archive and verifies on disk", () => {
    startRealSmokes();
    return smokeJobs.sidebarMode;
  });
});
