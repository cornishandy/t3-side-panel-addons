// Local-only: node --test test/ reads the installed app.asar and this build's backup with cp -c, then works on that temp clone. It never writes to the app or the backup.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { serverArchive } from "./server-archive.mjs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { execFileSync, spawnSync } from "node:child_process";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";
import { signedBytes } from "../../t3-extras/payload.mjs";
import * as acorn from "../vendor/acorn/acorn.mjs";

const APP = "/Applications/T3 Code (Nightly).app";
const INSTALLED = `${APP}/Contents/Resources/app.asar`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "t3-keeper-test-"));
const asar = path.join(tmp, "Resources", "app.asar");
fs.mkdirSync(path.dirname(asar));
const pristine = path.join(tmp, "pristine.asar");
execFileSync("/bin/cp", ["-c", INSTALLED, pristine]);
const BUILD = JSON.parse(execFileSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", `${APP}/Contents/Info.plist`], { encoding: "utf8" })).CFBundleShortVersionString;
const REAL_BACKUP = path.join(os.homedir(), ".local/share/t3-sidebar-keeper/backups", `${BUILD}.json.gz`);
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
fs.writeFileSync(process.env.T3X_LOADER_KEY, `${JSON.stringify({ spki: LOADER_SPKI })}\n`, { mode: 0o600 });
const K = await import("../keeper.mjs");
process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true }));

// The installed app is normally already patched by the keeper, so put this build's original
// bytes (the keeper's own backup) back into the copy: the tests then start from a fresh build.
if (fs.existsSync(REAL_BACKUP)) {
  const backup = JSON.parse(zlib.gunzipSync(fs.readFileSync(REAL_BACKUP)).toString("utf8"));
  const fd = fs.openSync(pristine, "r+");
  try {
    const items = Object.entries(backup.files).map(([rel, info]) => ({ rel, buf: Buffer.from(info.base64, "base64") }));
    for (const { buf } of items) assert.ok(buf.length > 0);
    K.writeEntries(fd, K.readLayout(fd), items);
  } finally {
    fs.closeSync(fd);
  }
}

const DISABLED = path.join(process.env.T3_KEEPER_HOME, "disabled.json");
const setDisabled = (list) => fs.writeFileSync(DISABLED, JSON.stringify({ disabled: list }));
const fresh = () => {
  fs.rmSync(asar, { force: true });
  fs.rmSync(DISABLED, { force: true });
  execFileSync("/bin/cp", ["-c", pristine, asar]);
};
const fileSha = (file) => K.sha(fs.readFileSync(file));
const ctx = { desktopMain: "style-src 'self' 'unsafe-inline'" };
const html = (script) => `<!doctype html><html><head>\n<script>\n${script}\n</script>\n</head><body></body></html>\n`;

// Only pristine is immutable. Never cache target discovery for a mutable clone.
let pristineTargets;
const targetsFor = (file, fd, layout) => file === pristine
  ? (pristineTargets ??= K.findTargets(fd, layout))
  : K.findTargets(fd, layout);
function bundleOf(target, file = asar) {
  const fd = fs.openSync(file, "r");
  try {
    const layout = K.readLayout(fd);
    const rel = targetsFor(file, fd, layout)[target];
    return rel ? K.readEntry(fd, layout, rel).toString("utf8") : "";
  } finally {
    fs.closeSync(fd);
  }
}
const binCliOf = (file = asar) => bundleOf("binCli", file);

// The Antigravity limits probe: in the runtime bundle up to 12 Nov and from 21 Nov, in the server bundle 13–20 Nov.
const UA_MARK = "`antigravity/hub/";
const probeTarget = (file = asar) => {
  const fd = fs.openSync(file, "r");
  try {
    const layout = K.readLayout(fd);
    const t = targetsFor(file, fd, layout);
    if (!t.geminiProbe) return [];
    if (t.geminiProbe === t.binCli) return ["binCli"];
    if (t.geminiProbe === t.delegatedTitles) return ["delegatedTitles"];
    return ["geminiProbe"];
  } finally {
    fs.closeSync(fd);
  }
};

function orchestrationSections(text) {
  const ast = acorn.parse(text, { ecmaVersion: "latest", sourceType: "module" });
  const declaration = ast.body.flatMap((n) => n.type === "VariableDeclaration" ? n.declarations : [])
    .find((n) => n.id.name === "T3_CODE_ORCHESTRATION_SECTIONS");
  return vm.runInNewContext(text.slice(declaration.init.start, declaration.init.end));
}

function legacyFit(text) {
  // Pin the full helper from keeper.mjs.before, so this fixture cannot silently drift with v10.
  assert.equal(K.sha(Buffer.from(K.FIT_TITLE_V9)), "54359e27b005a882013d34b14057d7ec05403be386972cee0841afbd96d36c04");
  const oldWrapper = "function subagentThreadTitle(input) {\n\treturn t3KeeperFitTitle(subagentThreadTitle$t3orig(input && typeof input === \"object\" ? { ...input, title: t3KeeperFitTitle(input.title, 42, 64), prompt: t3KeeperFitTitle(input.prompt, 42, 64) } : input), 42);\n}\n";
  const newWrapper = oldWrapper.replace("input.title, 42, 64)", "input.title, 42, 64, true)");
  const patched = K.unitFit(text).text;
  assert.equal(patched.split(newWrapper).length, 2);
  return K.finishBinCli(patched.replace(K.FIT_TITLE, K.FIT_TITLE_V9).replace(newWrapper, oldWrapper), Buffer.byteLength(text), true);
}

const statesOf = (out) => Object.fromEntries(Object.entries(out.results).map(([name, r]) => [name, r.state]));
// Use independently authored inputs for legacy server layouts. New Nightlies
// no longer put these functions, instructions and limits in one large bundle.
const legacySanitizer = 'const MAX_THREAD_TITLE_CHARS = 120; function sanitizeThreadTitle(raw){return raw.trim().slice(0, MAX_THREAD_TITLE_CHARS) || "New thread";}';
const legacyChild = 'function subagentThreadTitle(v){return v.title?.trim() || v.prompt?.trim() || v.parentTitle+" subagent "+v.ordinal;}';
const legacyDelegate = 'function threadTitle(v){return v.title?.trim() || v.prompt?.trim() || v.parentTitle+" thread "+v.index;}';
const room = size => "\n/*\n" + " ".repeat(size) + "*/\n";
const legacyServer = [legacySanitizer, legacyChild, legacyDelegate,
  'const T3_CODE_ORCHESTRATION_SECTIONS = ["Base"];', 'const limit = "- 3-8 words, fewer than 40 characters.";', room(16000)].join("\n");
const titleFixture = () => synthServerAsar({
  "sanitizer.mjs": legacySanitizer + room(2200),
  "runtimeLayer-test.mjs": legacyChild + room(6000),
  "server-test.mjs": legacyDelegate + room(6000),
});
const freshStates = { wrap: "patched", minWidth: "patched", rule: "patched", fit: "patched", titleGuide: "patched", geminiQuota: probeTarget(pristine).length === 0 ? "absent" : bundleOf(probeTarget(pristine)[0], pristine).includes(`${UA_MARK}1.0.0 `) ? "patched" : "already", antigravityQuestions: "patched", antigravitySteer: "patched", antigravityQuotaOutcome: "patched", extras: "patched", firstClick: "patched", extrasOrigin: bundleOf("desktopMain", pristine).includes("function shouldPreserveOriginHeader(") ? "patched" : "already" };

const builtInTitles = bundleOf("sanitizeTitles", pristine).includes("function titleStyleRules(");
if (builtInTitles) Object.assign(freshStates, { rule: "native", fit: "retired", titleGuide: "retired" });
if (bundleOf("antigravityFlavor", pristine).includes("extractElicitationForm:")) freshStates.antigravityQuestions = "native";
if (bundleOf("antigravityOutcome", pristine).includes("function statusError(")) freshStates.antigravityQuotaOutcome = "native";
if (bundleOf("dispatchPolicy", pristine).includes("isNativeMaintenanceCommand(")) freshStates.antigravitySteer = "native";
const afterStates = Object.fromEntries(Object.entries(freshStates).map(([key, value]) => [key, value === "patched" ? "already" : value]));

// ---------- parser-based room making (Astra round 1 fixtures) ----------

test("wrap keeps // lines that are template-literal content", () => {
  const script = [
    "const a = 1;",
    "        // a real comment that can go, padding padding padding padding padding padding padding padding",
    ...Array.from({ length: 12 }, (_, i) => `        // filler comment ${i} padding padding padding padding padding padding padding padding`),
    "const t = `start \\` still template",
    "        // NOT a comment: inside the template",
    "end`;",
    "console.log(a, t);",
  ].join("\n");
  const out = K.unitWrap(html(script), ctx);
  assert.equal(out.state, "patched");
  assert.ok(out.text.includes("        // NOT a comment: inside the template"), "template content was stripped");
  assert.ok(!out.text.includes("// a real comment"));
  assert.equal(Buffer.byteLength(out.text), Buffer.byteLength(html(script)));
});

test("wrap refuses when there is not enough comment room", () => {
  assert.throws(() => K.unitWrap(html("const a = 1; // short"), ctx), /more bytes/);
});

test("wrap refuses when the content policy may block inline styles", () => {
  assert.throws(() => K.unitWrap(html("const a = 1;"), { desktopMain: "style-src 'self'" }), /content policy/);
});

test("binCli balance never edits a /** */ that is string content", () => {
  const fake = [
    'const s = "abc\\',
    "/**\\",
    "* looks like a comment but is string data\\",
    '*/ def";',
    "/**",
    "* a real comment with plenty of room to absorb the extra bytes we add later on",
    "* more lines more lines more lines more lines more lines more lines",
    "*/",
    "export const x = s;",
    "",
  ].join("\n");
  const grown = fake.replace("export const x = s;", "export const x = s + 'twelve bytes';");
  const out = K.finishBinCli(grown, Buffer.byteLength(fake), false);
  assert.equal(Buffer.byteLength(out), Buffer.byteLength(fake));
  assert.ok(out.includes("* looks like a comment but is string data\\"), "string data was changed");
  assert.ok(!out.includes("a real comment with plenty"));
});

test("binCli balance keeps a line break in the replaced comment (ASI)", () => {
  const fake = "let a = 1\n/**\n* comment comment comment comment comment comment\n*/\nexport default a;\n";
  const out = K.finishBinCli(fake.replace("a = 1", "a = 1234"), Buffer.byteLength(fake), false);
  assert.match(out, /\/\*\n +\*\//);
});

// ---------- whole-build patching ----------

test("the test copy starts unpatched (rebuilt from the keeper's backup when the app is patched)", () => {
  fresh();
  assert.deepEqual(statesOf(K.inspect(asar)), freshStates, "pristine copy is not a fresh build");
});

test("all units apply to the installed build; a second pass finds nothing to do", () => {
  fresh();
  const first = K.apply({ reason: "test" });
  assert.deepEqual(statesOf(first), freshStates);
  const again = K.apply({ reason: "test" });
  assert.equal(again.wrote, false);
  assert.deepEqual(statesOf(again), afterStates);
});

// ---------- title guide and already-patched upgrades ----------

test("titleGuide appends one exact last section to a clean binCli and keeps its byte length", () => {
  fresh();
  const before = legacyServer;
  const sections = orchestrationSections(before);
  const result = K.unitTitleGuide(before);
  assert.equal(result.state, "patched");
  const after = K.finishBinCli(result.text, Buffer.byteLength(before), false);
  assert.equal(Buffer.byteLength(after), Buffer.byteLength(before));
  const nextSections = orchestrationSections(after); // also parses the entire balanced module with acorn
  assert.deepEqual(Array.from(nextSections.slice(0, -1)), Array.from(sections));
  assert.equal(nextSections.at(-1), K.TITLE_GUIDE);
  assert.ok(Buffer.byteLength(nextSections.at(-1)) < 1000);
  assert.ok(Buffer.byteLength(nextSections.at(-1)) < 4000);
  assert.equal(nextSections.filter((s) => s.startsWith("## Titles\n")).length, 1);
  assert.deepEqual(K.unitTitleGuide(after), { state: "already", text: after });
});

test("titleGuide replaces its previous text in place, including after the heading changes", () => {
  const original = `const T3_CODE_ORCHESTRATION_SECTIONS = ["First",];\n/*\n${" ".repeat(2000)}*/\n`;
  const added = K.unitTitleGuide(original).text;
  const old = added.replace(JSON.stringify(K.TITLE_GUIDE), JSON.stringify("## Older title guide\n\nOld wording"));
  const updated = K.unitTitleGuide(old);
  assert.equal(updated.state, "patched");
  const balanced = K.finishBinCli(updated.text, Buffer.byteLength(original), false);
  assert.equal(Buffer.byteLength(balanced), Buffer.byteLength(original));
  assert.deepEqual(Array.from(orchestrationSections(balanced)), ["First", K.TITLE_GUIDE]);
  assert.equal(balanced.split("/*t3-keeper-title-guide*/").length, 2);
  assert.equal(K.unitTitleGuide(balanced).state, "already");
});

test("titleGuide refuses ambiguous arrays and reports an exhausted byte budget", () => {
  assert.throws(() => K.unitTitleGuide("const unrelated = [];"), /single array declaration/);
  assert.throws(() => K.unitTitleGuide('const T3_CODE_ORCHESTRATION_SECTIONS = ["## Titles\\nOld", "## Titles\\nOther"];'), /more than once/);
  const noRoom = "const T3_CODE_ORCHESTRATION_SECTIONS = [];";
  assert.throws(() => K.finishBinCli(K.unitTitleGuide(noRoom).text, Buffer.byteLength(noRoom), false), /no comment block could absorb/);
});

test("an already-patched v9 archive upgrades fit and titleGuide in place and is idempotent", async () => {
  fresh();
  const legacy = legacyFit(K.unitRule(legacyServer).text);
  fs.copyFileSync(synthServerAsar({ "binCli-test.mjs": legacy }), asar);
  for (const name of ["reminders.json", "reminder-journal.json"]) fs.rmSync(path.join(process.env.T3_KEEPER_HOME, name), { force: true });
  const archiveBytes = fs.statSync(asar).size;
  const result = K.apply({ reason: "v9 upgrade" });
  assert.equal(result.results.rule.state, "already");
  for (const unit of ["fit", "titleGuide"]) assert.equal(result.results[unit].state, "patched");
  const after = binCliOf();
  assert.equal(Buffer.byteLength(after), Buffer.byteLength(legacy));
  assert.equal(fs.statSync(asar).size, archiveBytes);
  assert.ok(after.includes(K.FIT_TITLE));
  assert.ok(!after.includes(K.FIT_TITLE_V9));
  const sections = orchestrationSections(after);
  assert.equal(sections.at(-1), K.TITLE_GUIDE);
  assert.equal(sections.filter((s) => s.startsWith("## Titles\n")).length, 1);
  assert.ok(Buffer.byteLength(sections.at(-1)) < 4000);
  assert.equal(titleFunctionsFromAsar(asar).subagentThreadTitle({ title: "/root/reminders_warm_final_gate", ordinal: 1, parentTitle: "Parent" }), "Reminders warm final gate");
  const R = await import("../reminders.mjs");
  const pending = R.readStateFile(path.join(process.env.T3_KEEPER_HOME, "reminders.json")).state.pending;
  assert.deepEqual(pending.reasons, ["fit", "titleGuide"]);
  assert.deepEqual(K.unitTitleGuide(after), { state: "already", text: after });
  const again = K.apply({ reason: "v9 upgrade repeated" });
  assert.equal(again.wrote, false);
  for (const name of ["fit", "rule", "titleGuide"]) assert.equal(again.results[name].state, "already");
});

test("fit upgrades only the exact v9 helper and refuses an unknown helper", () => {
  fresh();
  const legacy = legacyFit(legacyServer);
  assert.equal(K.unitFit(legacy).state, "patched");
  assert.equal(K.unitFit(K.unitFit(legacy).text).state, "already");
  assert.throws(() => K.unitFit(legacy.replace("let limit = max;", "let limit = max + 1;")), /exact supported v9 helper/);
});

// ---------- unit extras (add-ons loader) ----------

const indexOf = (file) => {
  const fd = fs.openSync(file, "r");
  try {
    const layout = K.readLayout(fd);
    return K.readEntry(fd, layout, K.findTargets(fd, layout).index).toString("utf8");
  } finally {
    fs.closeSync(fd);
  }
};

const loaderCsp = 'function makeDesktopContentSecurityPolicy(input) { return [`script-src "\'unsafe-inline\'"`, `connect-src "http:"`, `img-src x`].join("; "); }';
const roomyWrappedPage = () => K.unitWrap(html("// " + "padding ".repeat(500) + "\nconst nativeBoot = 1;"), ctx).text;
const extrasBoot = () => K.extrasBoot(LOADER_SPKI);
const extrasOn = (extra = {}) => ({ loaderKey: LOADER_SPKI, ...extra });

test("extras on an already wrapped page takes its bytes from wrap's padding", () => {
  const before = roomyWrappedPage();
  const out = K.unitExtras(before, extrasOn({ desktopMain: loaderCsp }));
  assert.equal(out.state, "patched");
  const next = out.text;
  assert.equal(Buffer.byteLength(next), Buffer.byteLength(before));
  const style = next.indexOf(`<style id="${K.STYLE_ID}">`);
  const end = next.indexOf("</style>", style) + "</style>".length;
  assert.ok(next.startsWith(extrasBoot(), end), "loader is not right after wrap's style");
  assert.equal(next.slice(0, style), before.slice(0, style), "roomy page's native boot changed");
  assert.equal(next.slice(end + extrasBoot().length), before.slice(before.indexOf("</style>", style) + 8), "bytes after the loader changed");
});

test("--disable extras returns the exact roomy page and leaves wrap intact", () => {
  const before = roomyWrappedPage();
  const enabled = K.unitExtras(before, extrasOn({ desktopMain: loaderCsp })).text;
  const off = K.unitExtras(enabled, { disabled: new Set(["extras"]) });
  assert.equal(off.state, "removed");
  assert.equal(off.text, before);
  assert.equal(K.unitWrap(off.text, ctx).state, "already");
  const again = K.unitExtras(off.text, { disabled: new Set(["extras"]) });
  assert.equal(again.state, "disabled");
  assert.equal(again.text, off.text);
});

test("extras refuses when wrap's padding is too small, and when the CSP would block it", () => {
  const css = `<style id="${K.STYLE_ID}">a{b:c}${" ".repeat(20)}</style>`;
  const page = `<!doctype html><html><head>${css}\n</head><body></body></html>`;
  const csp = 'function makeDesktopContentSecurityPolicy(input) { return [`script-src ${["\'self\'", "\'unsafe-inline\'"].join(" ")}`, `connect-src ${["\'self\'", "http:"].join(" ")}`, `img-src x`].join("; "); }';
  assert.ok(K.cspAllowsLoader(csp));
  assert.throws(() => K.unitExtras(page, extrasOn({ desktopMain: csp })), new RegExp(`needs ${Buffer.byteLength(extrasBoot()) - 20} more bytes`));
  const roomy = page.replace(" ".repeat(20), " ".repeat(2000));
  const out = K.unitExtras(roomy, extrasOn({ desktopMain: csp }));
  assert.equal(out.state, "patched");
  assert.equal(Buffer.byteLength(out.text), Buffer.byteLength(roomy));
  assert.throws(() => K.unitExtras(roomy, extrasOn({ desktopMain: csp.replace("\'unsafe-inline\'", "\'none\'") })), /content policy/);
  assert.throws(() => K.unitExtras(roomy, extrasOn({ desktopMain: csp.replace('"http:"', '"https:"') })), /content policy/);
  assert.throws(() => K.unitExtras("<html><head></head></html>", extrasOn({ desktopMain: csp })), /wrap's <style> is missing/);
});

test("an older loader version is replaced in place", () => {
  const css = `<style id="${K.STYLE_ID}">a{b:c}${" ".repeat(1500)}</style>`;
  const page = `<html><head>${css}\n</head></html>`;
  const csp = 'function makeDesktopContentSecurityPolicy(input) { return [`script-src ${["\'self\'", "\'unsafe-inline\'"].join(" ")}`, `connect-src http:`, `img-src x`].join("; "); }';
  const old = '<script id="t3x-boot-0">(()=>{})()</script>';
  const withOld = page.replace(" ".repeat(old.length) + "</style>", "</style>" + old);
  assert.equal(withOld.length, page.length);
  const out = K.unitExtras(withOld, extrasOn({ desktopMain: csp.replace("connect-src http:", 'connect-src "http:"') }));
  assert.equal(out.state, "patched");
  assert.ok(!out.text.includes("t3x-boot-0") && out.text.includes(extrasBoot()));
  assert.equal(out.text.length, page.length);
});

test("extras reclaims boot indentation without changing template text or automatic semicolons", () => {
  const script = `\n${" ".repeat(1600)}globalThis.result = (() => {\n    const text = \`first\n        keep template indentation\nlast\`;\n    const regex = /a  b/;\n    // keep this comment\n    return\n      [text, regex.source];\n  })();\n`;
  const page = html(script).replace("</head>", `<style id="${K.STYLE_ID}">a{b:c}</style></head>`);
  const csp = 'function makeDesktopContentSecurityPolicy(input) { return [`script-src "\'unsafe-inline\'"`, `connect-src "http:"`, `img-src x`].join("; "); }';
  const out = K.unitExtras(page, extrasOn({ desktopMain: csp }));
  assert.equal(Buffer.byteLength(out.text), Buffer.byteLength(page));
  assert.ok(out.text.includes("        keep template indentation"));
  assert.ok(out.text.includes("// keep this comment"));
  const boot = out.text.match(/<script>([\s\S]*?)<\/script>/)[1];
  const before = {}, after = {};
  vm.runInNewContext(script, before);
  vm.runInNewContext(boot, after);
  assert.equal(after.result, before.result);
  assert.equal(after.result, undefined, "return newline must not turn into return expression");
  assert.equal(K.unitExtras(out.text, extrasOn({ desktopMain: csp })).state, "already");
  const off = K.unitExtras(out.text, { disabled: new Set(["extras"]) });
  assert.equal(Buffer.byteLength(off.text), Buffer.byteLength(page));
  assert.ok(!off.text.includes("t3x-boot"));
  assert.equal(K.unitExtras(off.text, extrasOn({ desktopMain: csp })).state, "patched");
});

test("extras reclaims enough space on the current nightly and preserves native theme startup", () => {
  fresh();
  const fd = fs.openSync(asar, "r");
  let original, desktopMain;
  try {
    const layout = K.readLayout(fd), targets = K.findTargets(fd, layout);
    original = K.readEntry(fd, layout, targets.index).toString();
    desktopMain = K.readEntry(fd, layout, targets.desktopMain).toString();
  } finally { fs.closeSync(fd); }
  const wrapped = K.unitWrap(original, { desktopMain }).text;
  const out = K.unitExtras(wrapped, extrasOn({ desktopMain }));
  assert.equal(out.state, "patched");
  assert.equal(Buffer.byteLength(out.text), Buffer.byteLength(original));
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
    for (const dark of [false, true]) assert.deepEqual(runTheme(scriptOf(out.text), theme, dark), runTheme(scriptOf(original), theme, dark));
  }
});

test("the loader inserts the add-ons inline, re-fetches on a new /version, and is silent when the service is down", async () => {
  const inner = extrasBoot().slice(extrasBoot().indexOf(">") + 1, -"</script>".length);
  assert.ok(inner.includes("http://127.0.0.1:8793/"));
  assert.ok(!inner.includes("<") && /^[\x20-\x7e]*$/.test(inner));
  new vm.Script(inner);
  const sign = (version, css, js) => crypto.sign("sha256", signedBytes(version, css, js), { key: loaderPair.privateKey, dsaEncoding: "ieee-p1363" }).toString("base64");
  const run = async (serve) => {
    const head = [];
    const listeners = {};
    const marks = [];
    const doc = {
      documentElement: { setAttribute: (name, value) => marks.push([name, value, head.length, pending.length]) },
      head: { append: (...nodes) => head.push(...nodes) },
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
    return { head, listeners, win, marks };
  };
  let version = "1";
  const css = "x{}";
  const js = "void 0";
  const served = await run(async (url) => {
    const name = url.replace("http://127.0.0.1:8793/", "");
    if (name === "extras.sig") return sign(version, css, js);
    return { version, "extras.css": css, "extras.js": js }[name];
  });
  assert.deepEqual(served.head.map((n) => [n.tag, n.id, n.textContent]), [["style", "t3x-css", "x{}"], ["script", "t3x-js", "void 0"]]);
  // The mode is stamped once, before any add-on node or request exists.
  assert.deepEqual(served.marks, [["data-t3-sidebar-mode", "custom", 0, 0]]);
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
  const down = await run(async () => null);
  assert.equal(down.head.length, 0);
  assert.equal(typeof down.listeners.focus, "function");
});

// ---------- unit firstClick (acceptFirstMouse) ----------

const desktopMainOf = (file) => {
  const fd = fs.openSync(file, "r");
  try {
    const layout = K.readLayout(fd);
    return K.readEntry(fd, layout, K.findTargets(fd, layout).desktopMain).toString("utf8");
  } finally {
    fs.closeSync(fd);
  }
};

test("firstClick turns on acceptFirstMouse for the Mac window only, keeping main.cjs's length", () => {
  fresh();
  const before = desktopMainOf(asar);
  assert.equal(K.apply({ reason: "test" }).results.firstClick.state, "patched");
  const after = desktopMainOf(asar);
  assert.equal(Buffer.byteLength(after), Buffer.byteLength(before));
  const fn = acorn.parse(after, { ecmaVersion: "latest", sourceType: "script" }).body
    .find((n) => n.type === "FunctionDeclaration" && n.id.name === "getWindowTitleBarOptions");
  const box = { WINDOWS_TITLEBAR_HEIGHT: 40, WORKSPACE_TOPBAR_HEIGHT: 40, MACOS_WORKSPACE_TOPBAR_HEIGHT: 40, MACOS_WINDOW_BUTTON_RADIUS: 6, TITLEBAR_COLOR: "", TITLEBAR_HEIGHT: 40, TITLEBAR_DARK_SYMBOL_COLOR: "", TITLEBAR_LIGHT_SYMBOL_COLOR: "" };
  vm.runInNewContext(`${after.slice(fn.start, fn.end)}; mac = getWindowTitleBarOptions(false, "darwin"); other = getWindowTitleBarOptions(false, "win32");`, box);
  if (before.includes("THREAD_POPOUT_SIZE.width") && before.split("...getWindowTitleBarOptions(").length === 3) {
    assert.equal(box.mac.acceptFirstMouse, undefined, "shared popout helper remains unchanged");
    assert.equal(after.split("acceptFirstMouse").length, 2);
    assert.match(after, /environment\.platform === "darwin" \? \{acceptFirstMouse: true,\s+disableAutoHideCursor:/);
  } else assert.equal(box.mac.acceptFirstMouse, true);
  assert.equal(box.mac.titleBarStyle, "hiddenInset");
  assert.equal(box.other.acceptFirstMouse, undefined);
  assert.equal(K.unitFirstClick(after).state, "already");
});

test("firstClick refuses when T3 sets acceptFirstMouse itself or the Mac branch changes shape", () => {
  const fake = (body) => `function getWindowTitleBarOptions(dark, platform) {\n${body}\n}\nnew BrowserWindow({ ...getWindowTitleBarOptions(false, "darwin") });\n`;
  const mac = `if (platform === "darwin") return {\n\ttitleBarStyle: "hiddenInset"\n};\nreturn {};`;
  assert.equal(K.unitFirstClick(fake(mac)).state, "patched");
  assert.throws(() => K.unitFirstClick(fake(mac).replace("BrowserWindow({", "BrowserWindow({ acceptFirstMouse: false,")), /sets acceptFirstMouse itself/);
  assert.equal(K.unitFirstClick(fake(`if (platform === "darwin") return { acceptFirstMouse: true, titleBarStyle: "hiddenInset" };\nreturn {};`)).state, "already");
  assert.throws(() => K.unitFirstClick(fake(`if (platform === "darwin") return { ...base, titleBarStyle: "hiddenInset" };\nreturn {};`)), /spread/);
  assert.throws(() => K.unitFirstClick(fake(`return { titleBarStyle: "hidden" };`)), /Mac branch/);
  assert.throws(() => K.unitFirstClick(fake(mac).replace("BrowserWindow({ ...getWindowTitleBarOptions(false, \"darwin\") })", "BrowserWindow(getWindowTitleBarOptions(false, \"darwin\"))")), /no longer spreads/);
  assert.throws(() => K.unitFirstClick("function other() {}\n"), /declared 0 times/);
  assert.throws(() => K.absorb("var a = 1;\n", 5, "script"), /no comment block/);
});

test("--disable refuses units that can't be switched off on their own", () => {
  const r = spawnSync(process.execPath, [fileURLToPath(new URL("../keeper.mjs", import.meta.url)), "--disable", "wrap"], { env: { ...process.env }, encoding: "utf8" });
  assert.equal(r.status, 64);
  assert.match(r.stderr, /only extras, rule, fit, titleGuide can be switched off/);
});

test("the old copy a running app holds open gets the same bytes (live effect)", () => {
  fresh();
  const appFd = fs.openSync(asar, "r"); // what T3's running process has open
  try {
    K.apply({ reason: "test" });
    const onDisk = fs.readFileSync(asar);
    const seen = Buffer.alloc(onDisk.length);
    fs.readSync(appFd, seen, 0, seen.length, 0);
    const fd = fs.openSync(asar, "r");
    const layout = K.readLayout(fd);
    const t = K.findTargets(fd, layout);
    const bin = layout.header; // offsets are identical in both copies
    fs.closeSync(fd);
    const entry = (rel) => rel.split("/").reduce((n, p) => n.files[p], bin);
    const slice = (buf, rel) => buf.subarray(layout.dataOffset + Number(entry(rel).offset), layout.dataOffset + Number(entry(rel).offset) + entry(rel).size);
    const pristineBuf = fs.readFileSync(pristine);
    assert.ok(slice(seen, t.index).equals(slice(onDisk, t.index)), "running app's index.html not updated");
    assert.ok(slice(seen, t.mainJs).equals(slice(onDisk, t.mainJs)), "running app's main JS not updated");
    assert.ok(slice(seen, t.binCli).equals(slice(pristineBuf, t.binCli)), "server file should be left alone in the running copy");
    assert.ok(slice(seen, t.desktopMain).equals(slice(pristineBuf, t.desktopMain)), "desktop main should be left alone in the running copy");
    assert.notEqual(fs.fstatSync(appFd).ino, fs.statSync(asar).ino, "file was edited in place, not replaced");
  } finally {
    fs.closeSync(appFd);
  }
});

// ---------- crash safety (Astra round 2: "torn") ----------

test("a crash before the switch leaves app.asar untouched; the leftover clone is cleaned up", () => {
  fresh();
  const before = fileSha(asar);
  const ino = fs.statSync(asar).ino;
  assert.throws(() => K.apply({ reason: "test", hooks: { beforeRename: () => { throw new Error("simulated crash"); } } }), /simulated crash/);
  assert.equal(fileSha(asar), before);
  assert.equal(fs.statSync(asar).ino, ino);
  assert.deepEqual(fs.readdirSync(path.dirname(asar)).filter((n) => n.startsWith(K.TMP_PREFIX)), []);
  // A killed process can't run its cleanup: its clone stays until the next run removes it.
  const stale = path.join(path.dirname(asar), `${K.TMP_PREFIX}999999`);
  fs.writeFileSync(stale, "half-written");
  K.removeStaleTemps();
  assert.equal(fs.existsSync(stale), false);
  assert.equal(fileSha(asar), before);
});

// ---------- exact build generation (Astra round 2: "guard-race") ----------

test("an app.asar swapped in after the check is never written", () => {
  fresh();
  const checked = K.asarIdentity();
  const swapped = path.join(tmp, "swapped.asar");
  execFileSync("/bin/cp", ["-c", pristine, swapped]);
  fs.renameSync(swapped, asar); // update lands between the check and apply()
  const before = fileSha(asar);
  assert.throws(() => K.apply({ reason: "test", checked }), /replaced/);
  assert.equal(fileSha(asar), before);
});

test("a swap during the write is caught at the switch", () => {
  fresh();
  const checked = K.asarIdentity();
  const swapped = path.join(tmp, "swapped2.asar");
  execFileSync("/bin/cp", ["-c", pristine, swapped]);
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

// ---------- titles through the real patched functions (Astra round 2: "titles") ----------

// Load each wrapper strictly from its own balanced bundle with THAT bundle's own t3KeeperFitTitle,
// so a compact helper in ProviderEventLoggers cannot accidentally execute against runtimeLayer's helper.
function loadBundleFunction(source, fnName) {
  const ast = acorn.parse(source, { ecmaVersion: "latest", allowHashBang: true, sourceType: "module" });
  const want = new Set(["t3KeeperFitTitle", fnName, `${fnName}$t3orig`]);
  // T3's own trim helper, which subagentThreadTitle calls: the bundler names it trimmed or trimmed$N.
  const helper = /^trimmed(?:\$\d+)?$/;
  const code = ast.body
    .filter((n) => n.type === "FunctionDeclaration" && (want.has(n.id.name) || (fnName === "subagentThreadTitle" && helper.test(n.id.name))))
    .map((n) => source.slice(n.start, n.end))
    .join("\n");
  let stubs = "";
  if (fnName === "sanitizeThreadTitle") {
    const capDecl = ast.body.find((n) => n.type === "VariableDeclaration" && n.declarations.some((d) => d.id.type === "Identifier" && d.id.name === "MAX_THREAD_TITLE_CHARS"));
    assert.ok(capDecl, "MAX_THREAD_TITLE_CHARS declaration missing from sanitizer bundle");
    stubs = `${source.slice(capDecl.start, capDecl.end)}\nconst isSome = (o) => o?._tag === 'Some'; function decodeJsonThreadTitle(raw) { try { const v = JSON.parse(raw); return typeof v?.title === 'string' ? { _tag: 'Some', value: v } : { _tag: 'None' }; } catch { return { _tag: 'None' }; } }\n`;
  }
  return vm.runInNewContext(`${stubs}${code}\n(${fnName})`, { Intl });
}

function titleFunctionsFromAsar(file = asar) {
  return {
    sanitizeThreadTitle: loadBundleFunction(bundleOf("sanitizeTitles", file), "sanitizeThreadTitle"),
    subagentThreadTitle: loadBundleFunction(bundleOf("binCli", file), "subagentThreadTitle"),
    threadTitle: loadBundleFunction(bundleOf("delegatedTitles", file), "threadTitle"),
  };
}

function patchedTitleFunctions() {
  fresh();
  fs.copyFileSync(titleFixture(), asar);
  const out = K.apply({ reason: "legacy formatter fixture" });
  assert.equal(out.results.fit.state, "patched");
  return titleFunctionsFromAsar(asar);
}

test("only subagent title inputs wordify recognised native agent IDs", () => {
  const T = patchedTitleFunctions();
  const cases = [
    ["/root/reminders_warm_final_gate", "Reminders warm final gate"],
    ["/root/review_footer_rules_3", "Review footer rules 3"],
    ["review_footer_rules_3", "Review footer rules 3"],
    ["root/review_footer_rules_3", "Review footer rules 3"],
    ["/root/review/footer_rules_3", "Review footer rules 3"],
    ["Review: footer rules 3 (Astra)", "Review: footer rules 3 (Astra)"],
    ["fixTitle", "fixTitle"],
    ["Use fixTitle and review_footer_rules", "Use fixTitle and review_footer_rules"],
    ["/example/My File", "/example/My File"],
    ["Review_footer_rules", "Review_footer_rules"],
    ["review footer_rules", "review footer_rules"],
    ["fix-title", "fix-title"],
  ];
  for (const [title, expected] of cases) {
    assert.equal(T.subagentThreadTitle({ title, ordinal: 1, parentTitle: "Parent" }), expected, title);
    assert.equal(T.threadTitle({ title, index: 0, parentTitle: "Parent" }), title, `threadTitle: ${title}`);
    assert.equal(T.sanitizeThreadTitle(title), title, `sanitizeThreadTitle: ${title}`);
  }
  assert.equal(T.subagentThreadTitle({ title: "/root/review_footer_rules_3\n", ordinal: 1, parentTitle: "Parent" }), "/root/review_footer_rules_3");
  const prompt = "/root/review_footer_rules_3";
  assert.equal(T.subagentThreadTitle({ title: "", prompt, ordinal: 1, parentTitle: "Parent" }), prompt);
});

test("shortening a numbered role keeps the preceding role word", () => {
  const T = patchedTitleFunctions();
  for (const name of ["subagentThreadTitle", "threadTitle"]) {
    const out = T[name]({ title: "Code review 3: footer redesign (GPT-6.1-Sol)", ordinal: 1, index: 0, parentTitle: "Parent" });
    assert.equal(out, "Review 3: footer redesign (GPT-6.1-Sol)");
    assert.ok(!out.startsWith("3:"));
  }
  // When "Review N" plus the first subject word won't fit, the round number alone stays, so siblings differ.
  for (const [n, subject] of [["100", "authentication flow for the sidebar keeper"], ["3", "internationalization of the sidebar titles"]]) {
    const a = T.subagentThreadTitle({ title: `Code review ${n}: ${subject} (GPT-6.1-Sol)`, ordinal: 1, parentTitle: "Parent" });
    const b = T.subagentThreadTitle({ title: `Code review ${Number(n) + 1}: ${subject} (GPT-6.1-Sol)`, ordinal: 1, parentTitle: "Parent" });
    assert.notEqual(a, b);
    assert.ok(a.startsWith(`${n}: `), a);
  }
});

test("real wrappers never split emoji and keep a trailing tag", () => {
  const T = patchedTitleFunctions();
  const graphemes = (s) => [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(s)].length;
  const cases = [
    ["subagentThreadTitle", "😀".repeat(40), 42],
    ["threadTitle", "😀".repeat(41), 42],
    ["subagentThreadTitle", "😀".repeat(40) + " (audit)", 42],
    ["threadTitle", "👨‍👩‍👧".repeat(40) + " (audit)", 42],
    ["subagentThreadTitle", "Technical & Adversarial Review: sidebar persistence keeper installer (GPT-6.1-Sol)", 42],
    ["sanitizeThreadTitle", "😀".repeat(130), 40],
    ["sanitizeThreadTitle", "👨‍👩‍👧".repeat(30), 40],
  ];
  for (const [name, title, max] of cases) {
    const input = name === "sanitizeThreadTitle" ? title : { title, parentTitle: "Parent", ordinal: 1, index: 0 };
    const out = T[name](input);
    assert.ok(out.isWellFormed(), `${name}: not well formed: ${out}`);
    assert.ok(graphemes(out) <= max, `${name}: ${out} has ${graphemes(out)} > ${max}`);
    if (title.endsWith(" (audit)")) assert.ok(out.endsWith(" (audit)"), `${name}: lost tag: ${out}`);
  }
  assert.match(T.subagentThreadTitle({ title: cases[4][1], ordinal: 1, parentTitle: "P" }), /\(GPT-6\.1-Sol\)$/);
  assert.match(T.subagentThreadTitle({ title: "", prompt: "", ordinal: 3, parentTitle: "Wrap side-panel thread titles and keep them wrapped forever" }), / subagent 3$/);
  assert.equal(T.threadTitle({ title: "UI cleanup", index: 0, parentTitle: "p" }), "UI cleanup");
  assert.equal(T.sanitizeThreadTitle("Persist sidebar fix"), "Persist sidebar fix");
  assert.equal(T.sanitizeThreadTitle("   "), "New thread");
});

test("title fitter on its own: graphemes, limits, lone surrogates", () => {
  const sandbox = vm.createContext({ Intl });
  vm.runInContext(K.FIT_TITLE, sandbox);
  const fit = (s, n, u) => vm.runInContext(`t3KeeperFitTitle(${JSON.stringify(s)}, ${n}${u ? `, ${u}` : ""})`, sandbox);
  const graphemes = (s) => [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(s)].length;
  for (const [s, n] of [["a".repeat(31) + "😀" + "b".repeat(20), 32], ["Family 👨‍👩‍👧 trip planning and booking all the things", 20], ["Café au lait and many other drinks to try out", 12], ["x".repeat(80) + " (audit)", 42]]) {
    const out = fit(s, n);
    assert.ok(out.isWellFormed());
    assert.ok(graphemes(out) <= n);
  }
  assert.equal(fit("abc\uD83D", 40), "abc");
  assert.ok(fit("😀".repeat(40), 42, 64).length <= 64);
  assert.equal(fit(undefined, 40), undefined);
});

// ---------- round 3 (Astra): live tear, late swap, pathological titles, short writes ----------

test("a failed live write is rolled back; the file on disk is still fully patched", () => {
  fresh();
  const appFd = fs.openSync(asar, "r");
  try {
    let n = 0;
    const out = K.apply({ reason: "test", hooks: { liveWrite: () => { if (++n === 2) throw new Error("injected I/O error"); } } });
    assert.equal(out.live, "rolled-back");
    const seen = Buffer.alloc(fs.statSync(pristine).size);
    fs.readSync(appFd, seen, 0, seen.length, 0);
    const pristineBuf = fs.readFileSync(pristine);
    // body bytes the running app reads are all original again (its header is cached by Electron anyway)
    const fd = fs.openSync(pristine, "r");
    const layout = K.readLayout(fd);
    fs.closeSync(fd);
    assert.ok(seen.subarray(layout.dataOffset).equals(pristineBuf.subarray(layout.dataOffset)), "running copy left torn");
    assert.equal(K.inspect(asar).results.wrap.state, "already", "disk copy should be patched");
  } finally {
    fs.closeSync(appFd);
  }
});

test("a swap after the guard but before the switch is caught", () => {
  fresh();
  const swapped = path.join(tmp, "swapped3.asar");
  execFileSync("/bin/cp", ["-c", pristine, swapped]);
  let before;
  assert.throws(() => K.apply({
    reason: "test",
    checked: K.asarIdentity(),
    hooks: { afterGuard: () => { fs.renameSync(swapped, asar); before = fileSha(asar); } },
  }), /replaced/);
  assert.equal(fileSha(asar), before);
});

test("pathological titles: long family emoji, one letter with 100 accents", () => {
  const T = patchedTitleFunctions();
  const graphemes = (s) => [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(s)].length;
  const family = "👨‍👩‍👧‍👦";
  const heavy = "a" + "́".repeat(100);
  const outs = [
    T.sanitizeThreadTitle(family.repeat(30)),
    T.subagentThreadTitle({ title: heavy + " (audit)", ordinal: 1, parentTitle: "P" }),
    T.threadTitle({ title: heavy + " (audit)", index: 0, parentTitle: "P" }),
  ];
  for (const out of outs) {
    assert.ok(out.isWellFormed(), out);
    for (const g of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(out)) {
      if (g.segment.includes("‍")) assert.equal(g.segment, family, `broken family emoji in ${out}`);
    }
  }
  assert.ok(graphemes(outs[0]) <= 40);
  assert.ok(outs[1].endsWith(" (audit)"), outs[1]);
  assert.ok(outs[2].endsWith(" (audit)"), outs[2]);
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
  assert.deepEqual(statesOf(K.inspect(asar)), afterStates);
});

// ---------- round 4 (Sol): real kill mid-live-write, exact-file guard, restore, state ----------

const KEEPER = fileURLToPath(new URL("../keeper.mjs", import.meta.url));
const env = () => ({ ...process.env });

test("a keeper killed during the live update leaves each running-copy file wholly old or new", () => {
  fresh();
  const appFd = fs.openSync(asar, "r");
  try {
    const worker = path.join(tmp, "kill-worker.mjs");
    fs.writeFileSync(worker, `
      const K = await import(${JSON.stringify(KEEPER)});
      let n = 0;
      K.apply({ reason: "kill-test", hooks: { liveWrite: () => { if (++n === 2) process.kill(process.pid, "SIGKILL"); } } });
    `);
    const r = spawnSync(process.execPath, [worker], { env: env(), encoding: "utf8" });
    assert.equal(r.signal, "SIGKILL", r.stderr);
    const fd = fs.openSync(pristine, "r");
    const layout = K.readLayout(fd);
    const t = K.findTargets(fd, layout);
    fs.closeSync(fd);
    const patchedFd = fs.openSync(asar, "r"); // the new file on disk is complete and patched
    const patchedLayout = K.readLayout(patchedFd);
    for (const rel of [t.index, t.mainJs]) {
      const entry = rel.split("/").reduce((n, p) => n.files[p], layout.header);
      const seen = Buffer.alloc(entry.size);
      fs.readSync(appFd, seen, 0, entry.size, layout.dataOffset + Number(entry.offset));
      const orig = K.readEntry(fs.openSync(pristine, "r"), layout, rel);
      const next = K.readEntry(patchedFd, patchedLayout, rel);
      assert.ok(seen.equals(orig) || seen.equals(next), `${rel} is torn in the running copy`);
    }
    fs.closeSync(patchedFd);
    assert.equal(K.inspect(asar).results.wrap.state, "already");
  } finally {
    fs.closeSync(appFd);
  }
});

test("only an app.asar a running T3 process has open counts as launched", () => {
  fresh();
  const fd = fs.openSync(asar, "r"); // open by this test process, not by T3
  try {
    assert.equal(K.launchedByT3(K.asarIdentity()), false);
  } finally {
    fs.closeSync(fd);
  }
});

test("restore only undoes the exact file the keeper produced", () => {
  fresh();
  const before = fileSha(asar);
  const run = (flag) => spawnSync(process.execPath, [KEEPER, flag], { env: env(), encoding: "utf8" });
  const a1 = run("--apply");
  assert.equal(a1.status, 0, a1.stdout + a1.stderr);
  assert.notEqual(fileSha(asar), before);
  const r1 = run("--restore");
  assert.equal(r1.status, 0, r1.stdout + r1.stderr);
  assert.equal(fileSha(asar), before, "restore did not give back the original bytes");
  // a different install of the same build must never be "restored" over
  assert.equal(run("--apply").status, 0);
  fresh();
  const other = fileSha(asar);
  const r2 = run("--restore");
  assert.notEqual(r2.status, 0);
  assert.match(r2.stdout + r2.stderr, /not the file the keeper patched/);
  assert.equal(fileSha(asar), other);
});

test("a new device number after a Mac restart still counts as the keeper's own file", () => {
  fresh();
  const before = fileSha(asar);
  const run = (flag) => spawnSync(process.execPath, [KEEPER, flag], { env: env(), encoding: "utf8" });
  assert.equal(run("--apply").status, 0);
  // APFS gave /Applications a new device number at the restart on 19 Oct 2026
  const statePath = path.join(process.env.T3_KEEPER_HOME, "state.json");
  const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
  state.produced.identity.dev += 2;
  fs.writeFileSync(statePath, JSON.stringify(state));
  const r = run("--restore");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(fileSha(asar), before, "restore did not give back the original bytes");
});

test("apply reports the identity of the file it wrote, not whatever is at the path later", () => {
  fresh();
  const out = K.apply({ reason: "test" });
  const st = fs.statSync(asar);
  assert.equal(out.produced.ino, st.ino);
  assert.equal(out.produced.birthtimeMs, st.birthtimeMs);
  fresh(); // an update lands right after
  assert.notEqual(out.produced.ino, fs.statSync(asar).ino);
});

// These exercise the real archive transaction hooks, in the existing isolated
// ---------- unit extrasOrigin (keep Origin for the add-ons service) ----------

// T3's own header policy, run from the patched main.cjs: which requests keep Origin: t3code://app?
function originPolicyOf(main) {
  const ast = acorn.parse(main, { ecmaVersion: "latest", sourceType: "script" });
  const names = ["normalizeHostname", "toHttpOrigin", "isSubframe", "hasExactDesktopOriginHeader", "shouldPreserveOriginHeader", "stripDesktopOriginHeaders"];
  const src = names.map((name) => {
    const fn = ast.body.find((n) => n.type === "FunctionDeclaration" && n.id.name === name);
    assert.ok(fn, name);
    return main.slice(fn.start, fn.end);
  }).join("\n");
  const box = { URL, isLoopbackHostname$1: (h) => h === "127.0.0.1" || h === "localhost" || h === "::1" };
  vm.runInNewContext(`${src}\nstrip = stripDesktopOriginHeaders;`, box);
  const policy = { mainWebContentsId: 1, desktopOrigin: "t3code://app", isDevelopment: false };
  return (url) => box.strip(policy, { webContentsId: 1, frame: { parent: null }, url, requestHeaders: { Origin: "t3code://app", "Sec-Fetch-Mode": "cors", Accept: "*/*" } }) === undefined;
}

test("extrasOrigin keeps the Origin header for the add-ons service only, keeping main.cjs's length", (t) => {
  fresh();
  const before = desktopMainOf(asar);
  if (!before.includes("function shouldPreserveOriginHeader(")) {
    assert.equal(K.apply({ reason: "test" }).results.extrasOrigin.state, "already");
    return t.skip("this build does not strip the Origin header");
  }
  const kept = originPolicyOf(before);
  assert.equal(kept("http://127.0.0.1:8793/version"), false, "T3 strips it before the patch");
  assert.equal(K.apply({ reason: "test" }).results.extrasOrigin.state, "patched");
  const after = desktopMainOf(asar);
  assert.equal(Buffer.byteLength(after), Buffer.byteLength(before));
  const keptAfter = originPolicyOf(after);
  for (const url of ["http://127.0.0.1:8793/version", "http://127.0.0.1:8793/extras.js", "http://127.0.0.1:8793/state?since=1", "http://0x7f.1:8793/version"]) assert.equal(keptAfter(url), true, url);
  for (const url of ["http://localhost:8793/version", "http://127.0.0.1:3773/api/info", "http://127.0.0.1:8794/", "https://example.com/", "http://192.168.1.2:8793/", "https://127.0.0.1:8793/", "ws://127.0.0.1:8793/", "wss://127.0.0.1:8793/", "http://127.0.0.1:8793@example.com/", "http://[::1]:8793/"]) assert.equal(keptAfter(url), false, url);
  assert.equal(K.unitExtrasOrigin(after, { loaderKey: LOADER_SPKI }).state, "already");
  const again = K.apply({ reason: "test" });
  assert.equal(again.results.extrasOrigin.state, "already");
  assert.equal(desktopMainOf(asar), after);
  // No usable loader key (extras blocked): the exception comes back out.
  const blocked = K.unitExtrasOrigin(after, {});
  assert.equal(blocked.state, "blocked");
  assert.equal(originPolicyOf(blocked.text)("http://127.0.0.1:8793/version"), false);
  assert.equal(K.unitExtrasOrigin(before, { loaderKey: "not a key" }).state, "blocked");
  // Switching the add-ons off puts T3's own line back.
  setDisabled(["extras"]);
  assert.equal(K.apply({ reason: "test" }).results.extrasOrigin.state, "removed");
  const off = desktopMainOf(asar);
  assert.equal(Buffer.byteLength(off), Buffer.byteLength(before));
  assert.equal(originPolicyOf(off)("http://127.0.0.1:8793/version"), false);
  assert.equal(K.unitExtrasOrigin(off, { disabled: new Set(["extras"]), loaderKey: LOADER_SPKI }).state, "disabled");
  setDisabled([]);
  assert.equal(K.apply({ reason: "test" }).results.extrasOrigin.state, "patched");
  assert.equal(desktopMainOf(asar), after, "switching the add-ons off and on again gives the same bytes");
});

test("extrasOrigin: taking the exception out is reported as failed when main.cjs can't keep its length", () => {
  // A desktop main with the exception in it and no block comment to pad: the removal must not be dropped silently.
  const main = Buffer.from('function shouldPreserveOriginHeader(p, u) {\n\tif (!p.isDevelopment) return u.origin === "http://127.0.0.1:8793";\n\treturn true;\n}\nfunction stripDesktopOriginHeaders() {}\n');
  const header = Buffer.from(JSON.stringify({ files: { apps: { files: { desktop: { files: { "dist-electron": { files: { "main.cjs": { size: main.length, offset: "0" } } } } } } } } }));
  const aligned = (header.length + 3) & ~3, head = Buffer.alloc(16 + aligned);
  head.writeUInt32LE(4, 0); head.writeUInt32LE(8 + aligned, 4); head.writeUInt32LE(4 + aligned, 8); head.writeUInt32LE(header.length, 12); header.copy(head, 16);
  const file = path.join(tmp, "no-comments.asar");
  fs.writeFileSync(file, Buffer.concat([head, main]));
  setDisabled(["extras"]);
  try {
    const out = K.inspect(file);
    assert.equal(out.results.extrasOrigin.state, "failed");
    assert.match(out.results.extrasOrigin.error, /no comment block could absorb/);
    assert.equal(out.files.desktopMain, undefined);
  } finally {
    fs.rmSync(DISABLED, { force: true });
    fs.rmSync(file, { force: true });
  }
});

test("extrasOrigin leaves builds without the policy alone and refuses a changed policy", () => {
  const fn = (body) => `function shouldPreserveOriginHeader(policy, url) {\n\tconst hostname = url.hostname;\n${body}\n\treturn false;\n}\nfunction stripDesktopOriginHeaders(policy, details) {}\n`;
  const prod = "\tif (!policy.isDevelopment) return false;";
  const on = { loaderKey: LOADER_SPKI };
  assert.equal(K.unitExtrasOrigin("function other() {}\n", on).state, "already");
  const patched = K.unitExtrasOrigin(fn(prod), on);
  assert.equal(patched.state, "patched");
  assert.ok(patched.text.includes('if (!policy.isDevelopment) return url.origin === "http://127.0.0.1:8793";'));
  assert.equal(K.unitExtrasOrigin(patched.text, on).state, "already");
  assert.equal(K.unitExtrasOrigin(patched.text, {}).state, "blocked");
  assert.equal(K.unitExtrasOrigin(fn("\tif (!policy.isDevelopment) {\n\t\treturn false;\n\t}"), on).state, "patched");
  assert.equal(K.unitExtrasOrigin(fn(prod).replace(/policy, url/, "p, u").replace("policy.isDevelopment", "p.isDevelopment"), on).text.includes('return u.origin === "http://127.0.0.1:8793"'), true);
  assert.throws(() => K.unitExtrasOrigin("function stripDesktopOriginHeaders(policy, details) {}\n", on), /shouldPreserveOriginHeader is gone/);
  assert.throws(() => K.unitExtrasOrigin(fn("\tif (!policy.isDevelopment) return true;"), on), /returns something else/);
  assert.throws(() => K.unitExtrasOrigin(fn(""), on), /production branch changed shape/);
  assert.throws(() => K.unitExtrasOrigin(fn(prod).replace("(policy, url)", "({ policy, url })"), on), /parameters changed shape/);
  assert.throws(() => K.unitExtrasOrigin(fn(prod) + fn(prod), on), /declared 2 times/);
  assert.throws(() => K.unitExtrasOrigin(fn("\tif (!policy.isDevelopment) return false;\n\telse return true;"), on), /production branch changed shape/);
  assert.throws(() => K.unitExtrasOrigin(fn('\tif (!policy["isDevelopment"]) return false;'), on), /production branch changed shape/);
  assert.throws(() => K.unitExtrasOrigin(fn("\tif (!policy.isDevelopment) return;"), on), /no longer returns/);
  // With the add-ons off and no exception in the file, T3 may reshape its policy without any alert.
  assert.deepEqual(K.unitExtrasOrigin("function stripDesktopOriginHeaders() {}\n", { disabled: new Set(["extras"]) }).state, "disabled");
  assert.deepEqual(K.unitExtrasOrigin(fn("\tif (!policy.isDevelopment) return true;"), {}).state, "blocked");
  // ...but an exception of ours that can't be found again is still reported.
  assert.throws(() => K.unitExtrasOrigin('const x = "http://127.0.0.1:8793";\nfunction stripDesktopOriginHeaders() {}\n', {}), /shouldPreserveOriginHeader is gone/);
});

// APFS fixture. No real app is modified and T3_KEEPER_QUIET stays enabled.
for (const boundary of ['afterArchiveRename', 'beforeReminderFinalize']) {
  test(`restart journal recovers exactly one requirement after crash at ${boundary}`, async () => {
    const R = await import('../reminders.mjs');
    fresh();
    for (const name of ['reminders.json', 'reminder-journal.json']) fs.rmSync(path.join(process.env.T3_KEEPER_HOME, name), { force: true });
    assert.throws(() => K.apply({ reason: 'crash fixture', hooks: { [boundary]: () => { throw new Error(`crash at ${boundary}`); } } }), /crash at/);
    const actual = K.asarIdentity();
    const recovered = R.reconcileJournal({ home: process.env.T3_KEEPER_HOME, actual, build: BUILD });
    assert.equal(recovered.recovered, true);
    const first = R.readStateFile(path.join(process.env.T3_KEEPER_HOME, 'reminders.json')).state.pending;
    assert.ok(first.reasons.includes('firstClick'));
    assert.equal(R.sameArchive(first.archive, actual), true);
    assert.equal(first.boundarySource, boundary === 'afterArchiveRename' ? 'recovery' : 'published');
    assert.equal(R.reconcileJournal({ home: process.env.T3_KEEPER_HOME, actual, build: BUILD }).recovered, false);
    assert.deepEqual(R.readStateFile(path.join(process.env.T3_KEEPER_HOME, 'reminders.json')).state.pending, first);
  });
}

const uaLine = (version) => `function antigravityUserAgent(platform, architecture) {\nreturn \`antigravity/hub/${version} (aidev_client; os_type=\${platform}; arch=\${architecture}; cl=963137146)\`;\n}\n`;

test("geminiQuota: only the old 1.0.0 version is rewritten; T3's own 2.24.0 or newer is left alone", () => {
  const old = K.unitGeminiQuota(uaLine("1.0.0"));
  assert.equal(old.state, "patched");
  assert.equal(old.text, uaLine("2.24.0"));
  for (const version of ["2.24.0", "2.24.7", "2.31.0", "3.0.1"]) {
    assert.deepEqual(K.unitGeminiQuota(uaLine(version)), { state: "already", text: uaLine(version) }, version);
  }
  for (const version of ["1.0.1", "1.9.0", "2.23.9", "0.0.0"]) {
    assert.throws(() => K.unitGeminiQuota(uaLine(version)), /not known to return the Gemini rows/, version);
  }
  assert.throws(() => K.unitGeminiQuota("const ua = `other`;"), /found 0 times/);
  assert.throws(() => K.unitGeminiQuota(uaLine("1.0.0") + uaLine("2.24.0")), /found 2 times/);
});

test("geminiQuota: this build's probe is found in one server bundle and comes out sending 2.24.0 or newer", () => {
  const where = probeTarget(pristine);
  if (where.length === 0) {
    // Nightly 5258 and later: T3 dropped the probe and its quota call, so there is nothing to fix.
    const bytes = fs.readFileSync(pristine);
    assert.equal(bytes.includes(UA_MARK), false, "no probe User-Agent anywhere in the archive");
    assert.equal(bytes.includes("retrieveUserQuotaSummary"), false, "no quota call anywhere in the archive");
    assert.deepEqual(K.inspect(pristine).results.geminiQuota, { state: "absent" });
    return;
  }
  assert.equal(where.length, 1, `probe found in ${JSON.stringify(where)}`);
  const before = bundleOf(where[0], pristine);
  const state = K.inspect(pristine).results.geminiQuota;
  assert.deepEqual(state, { state: before.includes(`${UA_MARK}1.0.0 `) ? "patched" : "already" });
  if (state.state === "already") {
    assert.match(before, /`antigravity\/hub\/(?:2\.(?:2[4-9]|[3-9]\d|\d{3,})|[3-9]|\d{2,})[\d.]* \(aidev_client;/);
    fresh();
    K.apply({ reason: "test" });
    assert.equal(bundleOf(where[0]).split(UA_MARK).length, 2);
    assert.equal(bundleOf(where[0]).match(/`antigravity\/hub\/[\d.]+ /)[0], before.match(/`antigravity\/hub\/[\d.]+ /)[0], "T3's own version is kept");
  }
});

test("geminiQuota: an older runtime bundle with 1.0.0 is rewritten and keeps its byte length", () => {
  const runtime = binCliOf(pristine);
  const before = runtime.includes(UA_MARK) ? runtime.replace(/`antigravity\/hub\/[\d.]+ /, () => `${UA_MARK}1.0.0 `) : `${runtime}\n${uaLine("1.0.0")}`;
  const out = K.unitGeminiQuota(before);
  assert.equal(out.state, "patched");
  assert.ok(out.text.includes(`${UA_MARK}2.24.0 (aidev_client;`) && !out.text.includes("antigravity/hub/1.0.0"));
  assert.equal(K.unitGeminiQuota(out.text).state, "already");
  const balanced = K.finishBinCli(out.text, Buffer.byteLength(before), false);
  assert.equal(Buffer.byteLength(balanced), Buffer.byteLength(before));
  assert.ok(balanced.includes(`${UA_MARK}2.24.0 (aidev_client;`));
});

test("geminiQuota: the old version in the server bundle is reported, never half-patched", { skip: probeTarget(pristine)[0] !== "delegatedTitles" && "this build keeps the probe in the runtime bundle" }, () => {
  fresh();
  const fd = fs.openSync(asar, "r+");
  try {
    const layout = K.readLayout(fd), rel = K.findTargets(fd, layout).delegatedTitles;
    const server = K.readEntry(fd, layout, rel).toString("utf8");
    // Same byte length: the shorter version, padded inside the User-Agent text.
    const stale = server.replace(/`antigravity\/hub\/([\d.]+) \(aidev_client;/, (all, v) => `${UA_MARK}1.0.0 (aidev_client;${" ".repeat(v.length - 5)}`);
    assert.equal(Buffer.byteLength(stale), Buffer.byteLength(server));
    assert.notEqual(stale, server);
    K.writeEntries(fd, layout, [{ rel, buf: Buffer.from(stale) }]);
  } finally {
    fs.closeSync(fd);
  }
  const out = K.inspect(asar);
  assert.equal(out.results.geminiQuota.state, "failed");
  assert.match(out.results.geminiQuota.error, /server bundle sends the old version/);
  for (const [name, r] of Object.entries(out.results)) if (name !== "geminiQuota") assert.equal(r.state, "patched", name);
  assert.ok(!out.files.delegatedTitles || !out.files.delegatedTitles.buf.toString("utf8").includes(`${UA_MARK}2.24.0`));
});

test("shared minimum clamp keeps all clamps bound to one minimum and refuses drift", () => {
  const source = 'var a=`chat_thread_sidebar_width`,b=256,c=208;function d(e){return Math.max(c,Math.ceil(e))}function f(e,t=c){return Math.max(t,Math.floor(e)-640)}function g(e,t){return Math.min(e===null?b:Math.max(c,e),f(t))}';
  const out = K.unitMinWidth(source);
  assert.equal(out.text, source.replace('c=208', 'c=140'));
  assert.equal(K.unitMinWidth(out.text).state, 'already');
  assert.throws(() => K.unitMinWidth(source.replace('Math.max(c,e)', 'Math.max(208,e)')), /changed shape/);
});

test("server byte balancing preserves templates, line breaks and exact fitter on a comment-poor bundle", () => {
  const original = 'const template = `start\n    keep this indentation\nend`;\n' + Array.from({length: 1500}, (_, i) => `function padding${i}(){\n        return ${i};\n}\n`).join('');
  const added = K.FIT_TITLE + original;
  const out = K.finishBinCli(added, Buffer.byteLength(original), false);
  assert.equal(Buffer.byteLength(out), Buffer.byteLength(original));
  assert.ok(out.includes(K.FIT_TITLE));
  assert.ok(out.includes('`start\n    keep this indentation\nend`'));
  assert.equal(out.split('\n').length, added.split('\n').length);
});

test("split fit patches and disables all title bundles together", () => {
  fresh();
  fs.copyFileSync(titleFixture(), asar);
  const before = K.inspect(asar);
  assert.ok(before.targets.delegatedTitles, 'split delegate title bundle');
  assert.ok(before.targets.sanitizeTitles, 'split sanitizer title bundle');
  const out = K.apply({ reason: 'split fitter' });
  assert.equal(out.results.fit.state, 'patched');
  const fd = fs.openSync(asar, 'r');
  try {
    const layout = K.readLayout(fd);
    const child = K.readEntry(fd, layout, before.targets.delegatedTitles).toString();
    const san = K.readEntry(fd, layout, before.targets.sanitizeTitles).toString();
    const rt = K.readEntry(fd, layout, before.targets.binCli).toString();
    const T = titleFunctionsFromAsar(asar);
    assert.ok(child.includes('function threadTitle$t3orig('));
    assert.ok(child.includes(K.FIT_TITLE));
    assert.ok(rt.includes('function subagentThreadTitle$t3orig('));
    assert.ok(rt.includes(K.FIT_TITLE));
    assert.ok(san.includes('function sanitizeThreadTitle$t3orig('));
    assert.ok(san.includes(K.FIT_TITLE) || san.includes(K.FIT_TITLE_COMPACT));
    if (before.targets.sanitizeTitles !== before.targets.binCli) {
      assert.ok(san.includes(K.FIT_TITLE_COMPACT), 'small sanitizer chunk uses compact helper');
    }
    assert.equal(T.threadTitle({title: 'a '.repeat(100) + '(Grok)', parentTitle: 'Parent', index: 0}).endsWith('(Grok)'), true);
    assert.equal(T.sanitizeThreadTitle('😀'.repeat(130)).length > 0, true);
  } finally { fs.closeSync(fd); }
  fresh(); fs.copyFileSync(titleFixture(), asar); setDisabled(['fit']);
  const disabled = K.inspect(asar);
  assert.equal(disabled.results.fit.state, 'disabled');
  for (const slot of ['binCli', 'delegatedTitles', 'sanitizeTitles']) {
    assert.ok(!disabled.files[slot] || !disabled.files[slot].buf.toString().includes('function t3KeeperFitTitle('), `leaked fitter into ${slot}`);
  }
});

test("split fit refuses a missing delegate formatter without publishing half a fitter", () => {
  fresh();
  const fd = fs.openSync(asar, 'r+');
  try {
    const layout = K.readLayout(fd), target = K.findTargets(fd, layout).delegatedTitles;
    const original = K.readEntry(fd, layout, target);
    const changed = Buffer.from(original.toString().replace('function threadTitle(', 'function otherTitlex('));
    assert.equal(changed.length, original.length);
    K.writeEntries(fd, layout, [{rel: target, buf: changed}]);
  } finally { fs.closeSync(fd); }
  const out = K.inspect(asar);
  assert.equal(out.results.fit.state, 'failed');
  for (const slot of ['binCli', 'delegatedTitles', 'sanitizeTitles']) {
    assert.ok(!out.files[slot] || !out.files[slot].buf.toString().includes('function t3KeeperFitTitle('), `leaked fitter into ${slot}`);
  }
});

test("shared minimum ignores string scaffolds, handles brace-terminated 4838+ clamp, and rejects suffix identifiers", () => {
  const source = 'var a=`chat_thread_sidebar_width`,b=256,c=208;function d(e){return Math.max(c,Math.ceil(e))}function f(e,t=c){return Math.max(t,Math.floor(e)-640)}function g(e,t){return Math.min(e===null?b:Math.max(c,e),f(t))}';
  const fixture = 'const fixture=' + JSON.stringify(source) + ';\n';
  assert.equal(K.unitMinWidth(fixture + source).text, fixture + source.replace('c=208', 'c=140'));
  assert.throws(() => K.unitMinWidth('const abc=208;' + source.replace('t=c)', 't=abc)')), /changed shape/);
  const fakeClamp = 'const fixture="function f(e,t=c){return Math.max(t,Math.floor(e)-640)}";';
  assert.throws(() => K.unitMinWidth(source.replace('function f(e,t=c){return Math.max(t,Math.floor(e)-640)}', fakeClamp)), /changed shape/);
  // Nightly 4838–5051 factored the clamp helper out so the third clamp closes with "}" instead of ",".
  const braceSource = 'var fG=`chat_thread_sidebar_width`,pG=256,mG=208;function hG(e){return Math.max(mG,Math.ceil(e))}function gG(e,t=mG){return Math.max(t,Math.floor(e)-640)}function _G(e,t,n){return Math.min(n,Math.max(t,e))}function vG(e){return e===null?pG:Math.max(mG,e)}';
  const braceOut = K.unitMinWidth(braceSource);
  assert.equal(braceOut.state, 'patched');
  assert.equal(braceOut.text, braceSource.replace('mG=208', 'mG=140'));
  assert.equal(K.unitMinWidth(braceOut.text).state, 'already');
  assert.throws(() => K.unitMinWidth(braceSource.replace('Math.max(mG,e)', 'Math.max(208,e)')), /changed shape/);
});

const synthServerAsar = entries => serverArchive(tmp, entries);

test("FIT_TITLE_COMPACT matches FIT_TITLE on every case", () => {
  const fullBox = vm.createContext({ Intl });
  const compactBox = vm.createContext({ Intl });
  vm.runInContext(K.FIT_TITLE, fullBox);
  vm.runInContext(K.FIT_TITLE_COMPACT, compactBox);
  const full = (t, m, u, a) => fullBox.t3KeeperFitTitle(t, m, u, a);
  const compact = (t, m, u, a) => compactBox.t3KeeperFitTitle(t, m, u, a);
  const heavy = "a" + "\u0301".repeat(100);
  const cases = [
    [undefined, 40, undefined, false],
    [null, 40, undefined, false],
    ["Short title", 40, undefined, false],
    ["a".repeat(31) + "😀" + "b".repeat(20), 32, undefined, false],
    ["Family 👨‍👩‍👧 trip planning and booking all the things", 20, undefined, false],
    ["Cafe\u0301 au lait and many other drinks to try out", 12, undefined, false],
    ["x".repeat(80) + " (audit)", 42, undefined, false],
    ["abc\uD83D", 40, undefined, false],
    ["\uDC00abc", 40, undefined, false],
    ["😀".repeat(40), 42, 64, false],
    ["😀".repeat(40) + " (audit)", 42, 64, false],
    [heavy + " (audit)", 42, 64, false],
    ["Code review 3: footer redesign (GPT-6.1-Sol)", 42, 64, false],
    ["Code review 100: authentication flow for the sidebar keeper (GPT-6.1-Sol)", 42, 64, false],
    ["/root/reminders_warm_final_gate", 42, 64, true],
    ["/root/reminders_warm_final_gate", 42, 64, false],
    ["/root/review_footer_rules_3\n", 42, 64, true],
    ["Wrap side-panel thread titles and keep them wrapped forever subagent 3", 42, 64, false],
    ["Technical & Adversarial Review: sidebar persistence keeper installer (GPT-6.1-Sol)", 42, 64, false],
  ];
  for (const [t, m, u, a] of cases) {
    assert.strictEqual(compact(t, m, u, a), full(t, m, u, a), JSON.stringify([t, m, u, a]));
  }
});

test("unitFit locates MAX_THREAD_TITLE_CHARS via AST across compacted declarations and verifies cap on already", () => {
  const compacted = 'const MAX_THREAD_TITLE_CHARS=120;function sanitizeThreadTitle(r){return r.length<=MAX_THREAD_TITLE_CHARS?r:r.slice(0,117);}';
  const first = K.unitFit(compacted, { wrappers: [["sanitizeThreadTitle", 40, false]], compact: true });
  assert.equal(first.state, "patched");
  assert.ok(first.text.includes("const MAX_THREAD_TITLE_CHARS=Number.MAX_SAFE_INTEGER;"));
  assert.equal(K.unitFit(first.text, { wrappers: [["sanitizeThreadTitle", 40, false]], compact: true }).state, "already");
  // Half-patched cap (helper present, numeric cap still intact) must refuse rather than claim already
  const halfPatched = first.text.replace("Number.MAX_SAFE_INTEGER", "120");
  assert.throws(() => K.unitFit(halfPatched, { wrappers: [["sanitizeThreadTitle", 40, false]] }), /MAX_THREAD_TITLE_CHARS was not patched/);
  // Async and generator title functions cannot be wrapped synchronously (fresh, already, and v9-upgrade paths)
  assert.throws(() => K.unitFit('const MAX_THREAD_TITLE_CHARS=120;async function sanitizeThreadTitle(x){return x.slice(0,MAX_THREAD_TITLE_CHARS);}'), /async or a generator/);
  assert.throws(() => K.unitFit('const MAX_THREAD_TITLE_CHARS=120;function* sanitizeThreadTitle(x){yield x.slice(0,MAX_THREAD_TITLE_CHARS);}'), /async or a generator/);
  assert.throws(() => K.unitFit(first.text.replace('function sanitizeThreadTitle(', 'async function sanitizeThreadTitle('), { wrappers: [["sanitizeThreadTitle", 40, false]] }), /async or a generator/);
  const subCurrent = K.unitFit('function subagentThreadTitle(x){return x.title;}').text;
  assert.throws(() => K.unitFit(subCurrent.replace('function subagentThreadTitle(input)', 'async function subagentThreadTitle(input)')), /async or a generator/);
  const asyncV9 = subCurrent
    .replace(K.FIT_TITLE, K.FIT_TITLE_V9)
    .replace('input.title, 42, 64, true', 'input.title, 42, 64')
    .replace('function subagentThreadTitle$t3orig', 'async function subagentThreadTitle$t3orig');
  assert.throws(() => K.unitFit(asyncV9), /async or a generator/);
  // Non-sanitizer wrapper group never touches an unrelated MAX_THREAD_TITLE_CHARS declaration
  const nonSan = 'const MAX_THREAD_TITLE_CHARS = 120; function subagentThreadTitle(x){return x;}';
  const nonSanOut = K.unitFit(nonSan, { wrappers: [["subagentThreadTitle", 42, true]] });
  assert.equal(nonSanOut.state, "patched");
  assert.ok(nonSanOut.text.includes("const MAX_THREAD_TITLE_CHARS = 120;"));
});

test("geminiQuota: no probe and no quota call needs nothing; the call without a probe it knows, or two probes, still fail", () => {
  const pad = (n) => `/*\n${" ".repeat(n)}*/`;
  const gone = K.inspect(synthServerAsar({ "runtimeLayer-x.mjs": `function subagentThreadTitle(x){return x;}\n${pad(4000)}` }));
  assert.equal(gone.targets.geminiProbe, null);
  assert.deepEqual(gone.results.geminiQuota, { state: "absent" });
  const moved = K.inspect(synthServerAsar({
    "runtimeLayer-x.mjs": `function subagentThreadTitle(x){return x;}\nconst q = "/v1internal:retrieveUserQuotaSummary";\n${pad(4000)}`,
  }));
  assert.equal(moved.results.geminiQuota.state, "failed");
  assert.match(moved.results.geminiQuota.error, /geminiProbe not found in this build/);
  const twice = K.inspect(synthServerAsar({
    "runtimeLayer-x.mjs": `function subagentThreadTitle(x){return x;}\n${uaLine("2.24.0")}\n${pad(4000)}`,
    "server-x.mjs": `function threadTitle(x){return x;}\n${uaLine("2.24.0")}\n${pad(4000)}`,
  }));
  assert.equal(twice.targets.geminiProbe, null);
  assert.equal(twice.results.geminiQuota.state, "failed");
});

test("geminiQuota refuses stale 1.0.0 probe outside runtime bundle and findTargets fails closed on duplicate markers", () => {
  const pad = (n) => `/*\n${" ".repeat(n)}*/`;
  const staleProbe = uaLine("1.0.0");
  // Astra condition 1: sanitizer + stale probe with NO subagentThreadTitle must NEVER treat sanitizer as binCli
  const noSubagent = synthServerAsar({
    "ProviderEventLoggers-x.mjs": `const MAX_THREAD_TITLE_CHARS = 120;\nfunction sanitizeThreadTitle(r){return r.slice(0,MAX_THREAD_TITLE_CHARS);}\n${staleProbe}\n${pad(4000)}`,
  });
  const out1 = K.inspect(noSubagent);
  assert.equal(out1.targets.binCli, null);
  assert.equal(out1.targets.geminiProbe, "apps/server/dist/ProviderEventLoggers-x.mjs");
  assert.equal(out1.results.geminiQuota.state, "failed");
  assert.match(out1.results.geminiQuota.error, /server bundle sends the old version/);
  assert.equal(out1.files.geminiProbe, undefined);
  assert.equal(out1.files.sanitizeTitles, undefined);

  // Stale 1.0.0 probe in server-*.mjs alongside a valid runtimeLayer-*.mjs must also refuse
  const serverStale = synthServerAsar({
    "runtimeLayer-x.mjs": `function subagentThreadTitle(x){return x;}\n${pad(4000)}`,
    "server-x.mjs": `function threadTitle(x){return x;}\n${staleProbe}\n${pad(4000)}`,
  });
  const out2 = K.inspect(serverStale);
  assert.equal(out2.results.geminiQuota.state, "failed");
  assert.match(out2.results.geminiQuota.error, /server bundle sends the old version/);
  assert.ok(!out2.files.delegatedTitles || !out2.files.delegatedTitles.buf.toString().includes("2.24.0"));

  // Duplicate subagentThreadTitle (inline comment, Unicode escape, or inline export) stays ambiguous
  // and refuses a stale 1.0.0 probe even when it lives in the ordinary-looking primary bundle.
  // Parenthesized array initializer for T3_CODE_ORCHESTRATION_SECTIONS is still discovered via AST.
  for (const dupDecl of [
    `function /* kept */ subagentThreadTitle(x){return x;}`,
    String.raw`function subagent\u0054hreadTitle(x){return x;}`,
    `export function subagentThreadTitle(x){return x;}`,
  ]) {
    const dupPrimary = synthServerAsar({
      "runtimeLayer-a.mjs": `function subagentThreadTitle(x){return x;}\nconst T3_CODE_ORCHESTRATION_SECTIONS=(["First"]);\n${staleProbe}\n${pad(4000)}`,
      "runtimeLayer-b.mjs": `${dupDecl}\n${pad(4000)}`,
      "ProviderEventLoggers-x.mjs": `const MAX_THREAD_TITLE_CHARS = 120;\nfunction sanitizeThreadTitle(r){return r.slice(0,MAX_THREAD_TITLE_CHARS);}\n${pad(4000)}`,
    });
    const out3 = K.inspect(dupPrimary);
    assert.equal(out3.targets.binCli, null, dupDecl);
    assert.equal(out3.targets.titleGuideFile, "apps/server/dist/runtimeLayer-a.mjs", dupDecl);
    assert.equal(out3.results.fit.state, "failed", dupDecl);
    assert.equal(out3.results.geminiQuota.state, "failed", dupDecl);
    assert.match(out3.results.geminiQuota.error, /server bundle sends the old version/, dupDecl);
    assert.ok(!out3.files.titleGuideFile || !out3.files.titleGuideFile.buf.toString().includes("2.24.0"), dupDecl);
  }

  // Unrelated unpacked .mjs entry in apps/server/dist/ must not abort findTargets
  const rawFile = path.join(tmp, `unpacked-${crypto.randomUUID()}.raw`);
  const rtSrc = `function subagentThreadTitle(x){return x.title;}`;
  fs.writeFileSync(rawFile, rtSrc);
  const rawFd = fs.openSync(rawFile, "r");
  try {
    const layout = {
      dataOffset: 0,
      header: {
        files: {
          apps: {
            files: {
              server: {
                files: {
                  dist: {
                    files: {
                      "runtimeLayer-a.mjs": { size: Buffer.byteLength(rtSrc), offset: "0" },
                      "unrelated-unpacked.mjs": { size: 12, unpacked: true },
                    },
                  },
                },
              },
            },
          },
        },
      },
    };
    assert.equal(K.findTargets(rawFd, layout).binCli, "apps/server/dist/runtimeLayer-a.mjs");
  } finally {
    fs.closeSync(rawFd);
  }
});

test("3-way split atomic rollback preserves rule/titleGuide/antigravityQuestions when sanitizer chunk overflows", () => {
  const pad = (n) => `/*\n${" ".repeat(n)}*/`;
  const archive = synthServerAsar({
    // Zero reclaimable room for fit, but rule is 0-byte delta and must still succeed!
    "ProviderEventLoggers-x.mjs": 'const MAX_THREAD_TITLE_CHARS=120;function sanitizeThreadTitle(r){return r.slice(0,MAX_THREAD_TITLE_CHARS);}const R="- 3-8 words, fewer than 40 characters.";',
    "runtimeLayer-x.mjs": `const T3_CODE_ORCHESTRATION_SECTIONS = ["First"];\nfunction subagentThreadTitle(x){return x;}\n${uaLine("2.24.0")}\n${pad(12000)}`,
    "server-x.mjs": `function threadTitle(x){return x;}\nfunction makeAntigravityAcpAdapterFlavor(){return {driver:1,extractPermissionQuestion:f};}\n${pad(16000)}`,
  });
  const res = K.inspect(archive);
  assert.equal(res.results.fit.state, "failed");
  assert.equal(res.results.rule.state, "patched");
  assert.equal(res.results.titleGuide.state, "patched");
  assert.equal(res.results.geminiQuota.state, "already");
  assert.equal(res.results.antigravityQuestions.state, "patched");
  for (const [slot, file] of Object.entries(res.files)) {
    assert.ok(!file.buf.toString("utf8").includes("function t3KeeperFitTitle("), `leaked fitter into ${slot}`);
  }
  assert.ok(res.files.sanitizeTitles.buf.toString("utf8").includes("- 2-5 words, fewer than 36 characters."));
});

test("finishBinCli progressively reclaims horizontal whitespace and safe // comments without breaking shebang, sourcemap, regexes, or tokens", async () => {
  const lines = [
    "#!/usr/bin/env node",
    "// ../../packages/provider-core/src/server/veryLongSyntheticSourcePathCommentOne.ts",
    "// ../../packages/provider-core/src/server/veryLongSyntheticSourcePathCommentTwo.ts",
    "const tmpl = `keep = { spaces : inside } template`;",
    ...Array.from({ length: 128 }, (_, i) => `const v${i} = { a : ${i}, b : ( ${i} + 1 ) };`),
    "//# sourceMappingURL=fake.mjs.map",
    "",
  ];
  const original = lines.join("\n");
  const patched = original.replace("const tmpl", K.FIT_TITLE_COMPACT + "const tmpl");
  const out = K.finishBinCli(patched, Buffer.byteLength(original), false);
  assert.equal(Buffer.byteLength(out), Buffer.byteLength(original));
  assert.ok(out.includes(K.FIT_TITLE_COMPACT));
  assert.ok(out.startsWith("#!/usr/bin/env node\n"));
  assert.ok(out.includes("//# sourceMappingURL=fake.mjs.map"));
  assert.ok(out.includes("`keep = { spaces : inside } template`"));
  assert.ok(!out.includes("veryLongSyntheticSourcePathCommentOne.ts"), "used whole-line // strip when WS alone was short");

  // Legacy V8 //@ sourceURL= directives must never be stripped (fail closed if budget cannot absorb without dropping them).
  const sourceUrlSrc = '0;\nthrow Error("x");\n//@ sourceURL=keeper-review.mjs\n';
  assert.throws(() => K.finishBinCli(sourceUrlSrc, Buffer.byteLength(sourceUrlSrc) - 2, false), /no comment block could absorb/);
  const sourceUrlWithRoom = 'const a = 1, b = 2;\nthrow Error("x");\n//@ sourceURL=keeper-review.mjs\n';
  const shrunkUrl = K.finishBinCli(sourceUrlWithRoom, Buffer.byteLength(sourceUrlWithRoom) - 2, false);
  assert.equal(Buffer.byteLength(shrunkUrl), Buffer.byteLength(sourceUrlWithRoom) - 2);
  assert.ok(shrunkUrl.includes('//@ sourceURL=keeper-review.mjs'));

  // Parser-produced tokens must preserve regex literals after `for await (...)` without collapsing spaces inside /a = b/.
  const forAwaitSrc = 'async function f(){let hit=false;for await (const x of [1]) /a = b/.test("a = b") && (hit=true);return hit};f();';
  const shrunk = K.finishBinCli(forAwaitSrc, Buffer.byteLength(forAwaitSrc) - 1, false);
  assert.equal(Buffer.byteLength(shrunk), Buffer.byteLength(forAwaitSrc) - 1);
  assert.ok(shrunk.includes('/a = b/'), 'regex literal spaces were altered');
  assert.equal(await vm.runInNewContext(shrunk), true);
});

// ---------- sidebar mode (the T3 Sidebar app's request; 25 Nov 2026) ----------

const SIDEBAR_DIR = process.env.T3_SIDEBAR_DIR;
const writeRequest = (mode, generation = crypto.randomUUID().toUpperCase()) => {
  fs.mkdirSync(SIDEBAR_DIR, { recursive: true });
  fs.writeFileSync(path.join(SIDEBAR_DIR, "request.json"), JSON.stringify({ mode, generation }));
  return generation;
};
const clearSidebar = () => fs.rmSync(SIDEBAR_DIR, { recursive: true, force: true });
const native = { ...ctx, sidebarMode: "native" };
const sidebarFiles = (file = asar) => {
  const fd = fs.openSync(file, "r");
  try {
    const layout = K.readLayout(fd), targets = K.findTargets(fd, layout);
    return { index: K.readEntry(fd, layout, targets.index).toString(), main: K.readEntry(fd, layout, targets.mainJs).toString() };
  } finally { fs.closeSync(fd); }
};

test("sidebar mode: wrap swaps its CSS for a same-length blank comment and back, keeping the loader's room", () => {
  const custom = K.unitExtras(roomyWrappedPage(), extrasOn({ desktopMain: loaderCsp })).text;
  const nativeWrap = K.unitWrap(custom, native);
  assert.equal(nativeWrap.state, "patched");
  const nativePage = K.unitExtras(nativeWrap.text, extrasOn({ desktopMain: loaderCsp, sidebarMode: "native" }));
  assert.equal(nativePage.state, "patched", "the loader is re-stamped with the native mode");
  assert.ok(nativePage.text.includes(K.WRAP_OFF) && !nativePage.text.includes(K.WRAP_CSS));
  assert.ok(nativePage.text.includes(K.extrasBoot(LOADER_SPKI, "native")) && !nativePage.text.includes(K.extrasBoot(LOADER_SPKI)));
  assert.equal(Buffer.byteLength(nativePage.text), Buffer.byteLength(custom));
  assert.equal(K.unitWrap(nativePage.text, native).state, "already");
  const back = K.unitExtras(K.unitWrap(nativePage.text, ctx).text, extrasOn({ desktopMain: loaderCsp }));
  assert.equal(back.text, custom, "custom -> native -> custom must restore the exact bytes");
  // The loader can come out and go back in while native, and native's comment survives.
  const off = K.unitExtras(nativePage.text, { disabled: new Set(["extras"]), sidebarMode: "native" });
  assert.equal(off.state, "removed");
  assert.equal(K.unitWrap(off.text, native).state, "already");
  assert.equal(K.unitExtras(off.text, extrasOn({ desktopMain: loaderCsp, sidebarMode: "native" })).text, nativePage.text);
  // A fresh page can start in native, and switches to exactly the page a custom start makes.
  const freshNative = K.unitWrap(html("// " + "padding ".repeat(500) + "\nconst nativeBoot = 1;"), native).text;
  assert.equal(K.unitWrap(freshNative, ctx).text, roomyWrappedPage());
  // Anything else inside the style is refused, in both directions.
  const foreign = custom.replace(`${K.WRAP_CSS} `, `${K.WRAP_CSS}x`);
  assert.throws(() => K.unitWrap(foreign, native), /changed shape/);
  assert.throws(() => K.unitWrap(foreign, ctx), /changed shape/);
});

test("sidebar mode: minWidth puts T3's 208 and a separate width key in place, and returns exactly", () => {
  const source = 'var a=`chat_thread_sidebar_width`,b=256,c=208;function d(e){return Math.max(c,Math.ceil(e))}function f(e,t=c){return Math.max(t,Math.floor(e)-640)}function g(e,t){return Math.min(e===null?b:Math.max(c,e),f(t))}';
  const custom = K.unitMinWidth(source).text;
  assert.equal(custom, source.replace("c=208", "c=140"));
  const nativeOut = K.unitMinWidth(custom, { sidebarMode: "native" });
  assert.equal(nativeOut.state, "patched");
  assert.equal(nativeOut.text, source.replace("chat_thread_sidebar_width", "chat_native_sidebar_width"));
  assert.equal(K.unitMinWidth(nativeOut.text, { sidebarMode: "native" }).state, "already");
  assert.equal(K.unitMinWidth(nativeOut.text).text, custom);
  assert.equal(K.unitMinWidth(source, { sidebarMode: "native" }).text, nativeOut.text, "a fresh build goes straight to native (key only)");
  assert.throws(() => K.unitMinWidth('const s="chat_thread_sidebar_width";' + custom, { sidebarMode: "native" }), /more than once/);
  assert.throws(() => K.unitMinWidth(custom.replace("`chat_thread_sidebar_width`", "`chat_thread_sidebar_width${x}`"), { sidebarMode: "native" }));
  // Older builds: three separate literals.
  const older = 'var a=`chat_thread_sidebar_width`;function d(e){return Math.max(208,Math.ceil(e))}function f(e,t=208){return Math.max(t,Math.floor(e)-640)}function g(e,t){return Math.min(e===null?b:Math.max(208,e),f(t))}';
  const olderCustom = K.unitMinWidth(older).text;
  assert.equal(olderCustom, older.replaceAll("208", "140"));
  const olderNative = K.unitMinWidth(olderCustom, { sidebarMode: "native" }).text;
  assert.equal(olderNative, older.replace("chat_thread_sidebar_width", "chat_native_sidebar_width"));
  assert.equal(K.unitMinWidth(olderNative).text, olderCustom);
});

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

test("sidebar mode: the installed build switches both ways on disk, verified by reading it back", () => {
  clearSidebar();
  fresh();
  const customOut = K.apply({ reason: "test", target: K.sidebarTarget() });
  assert.equal(customOut.sidebarMode, "custom");
  const customFiles = sidebarFiles();
  assert.ok(K.verifySidebar(asar, "custom").ok);
  assert.equal(K.verifySidebar(asar, "native").ok, false);

  const g1 = writeRequest("native");
  const t1 = K.sidebarTarget();
  const nativeOut = K.apply({ reason: "test", target: t1 });
  assert.equal(nativeOut.wrote, true);
  assert.deepEqual(Object.keys(nativeOut.results).filter((u) => nativeOut.results[u].state === "patched").sort(), ["extras", "minWidth", "wrap"]);
  const nativeFiles = sidebarFiles();
  assert.ok(nativeFiles.index.includes(K.WRAP_OFF) && !nativeFiles.index.includes(K.WRAP_CSS));
  assert.ok(nativeFiles.index.includes('setAttribute("data-t3-sidebar-mode","native")'));
  assert.ok(nativeFiles.main.includes(K.WIDTH_KEYS.native) && !nativeFiles.main.includes(K.WIDTH_KEYS.custom));
  assert.match(nativeFiles.main, /`chat_native_sidebar_width`,[\w$]+=256,(?:[\w$]+=13,)?[\w$]+=208;/);
  assert.equal(Buffer.byteLength(nativeFiles.index), Buffer.byteLength(customFiles.index));
  assert.ok(K.verifySidebar(asar, "native").ok);
  const receipt = K.recordSidebar(t1, BUILD, nativeOut);
  assert.equal(receipt.state, "verified");
  assert.equal(receipt.generation, g1);
  assert.notEqual(receipt.live, "reload", "T3 never has this test copy open, so a reload can't show it");
  assert.deepEqual(receipt.verified.map((v) => [v.version, v.mode]), [[BUILD, "native"]]);
  assert.equal(K.apply({ reason: "test", target: t1 }).wrote, false, "a second pass finds nothing to do");

  const t2 = (writeRequest("custom"), K.sidebarTarget());
  const backOut = K.apply({ reason: "test", target: t2 });
  assert.equal(backOut.wrote, true);
  assert.deepEqual(sidebarFiles(), customFiles, "returning to custom restores the exact custom bytes");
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

test("sidebar mode: a unit that can't stage the request leaves the last verified mode on disk", () => {
  clearSidebar();
  fresh();
  const t = (writeRequest("native"), K.sidebarTarget());
  // Break minWidth's shape in the copy (same length), so native can't be staged completely.
  const fd = fs.openSync(asar, "r+");
  try {
    const layout = K.readLayout(fd), targets = K.findTargets(fd, layout);
    const main = K.readEntry(fd, layout, targets.mainJs).toString();
    const broken = main.replace(/(`chat_thread_sidebar_width`,[\w$]+=)256,/, (_, prefix) => prefix + "257,");
    assert.notEqual(broken, main);
    K.writeEntries(fd, layout, [{ rel: targets.mainJs, buf: Buffer.from(broken) }]);
  } finally { fs.closeSync(fd); }
  const out = K.apply({ reason: "test", target: t });
  assert.equal(out.sidebarMode, "custom");
  assert.match(out.sidebarError, /couldn't stage T3 sidebar/);
  const files = sidebarFiles();
  assert.ok(files.index.includes(K.WRAP_CSS) && files.index.includes('"data-t3-sidebar-mode","custom"'), "wrap and loader stay custom, not half-switched");
  const receipt = K.recordSidebar(t, BUILD, out);
  assert.equal(receipt.state, "failed");
  assert.match(receipt.reason, /couldn't stage/);
  clearSidebar();
});

test("sidebar mode: without the add-ons loader a switch stays on the last mode, and history drops what disk no longer shows", () => {
  clearSidebar();
  fresh();
  const t0 = K.sidebarTarget();
  const first = K.apply({ reason: "test", target: t0 });
  assert.equal(K.recordSidebar(t0, BUILD, first).state, "verified");
  const keyFile = process.env.T3X_LOADER_KEY;
  fs.renameSync(keyFile, `${keyFile}.away`);
  try {
    const t = (writeRequest("native"), K.sidebarTarget());
    const out = K.apply({ reason: "test", target: t });
    assert.equal(out.sidebarMode, "custom", "no half switch: wrap and width stay custom");
    assert.match(out.sidebarError, /extras: install t3-extras first/);
    const files = sidebarFiles();
    assert.ok(files.index.includes(K.WRAP_CSS) && !files.index.includes(K.WRAP_OFF));
    assert.ok(files.main.includes(K.WIDTH_KEYS.custom) && !files.main.includes(K.WIDTH_KEYS.native));
    const receipt = K.recordSidebar(t, BUILD, out);
    assert.equal(receipt.state, "failed");
    assert.equal(K.verifySidebar(asar, "custom").ok, false, "the keyless loader is gone, so custom no longer verifies either");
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
  const before = sidebarFiles();
  const headerOf = () => { const fd = fs.openSync(asar, "r"); try { return K.readLayout(fd).headerBuf; } finally { fs.closeSync(fd); } };
  const headerBefore = headerOf();
  const planned = K.inspect(asar, null, { sidebarMode: "native" });
  const items = Object.values(planned.files);
  assert.equal(items.length, 2);
  const real = fs.writeSync;
  let calls = 0;
  fs.writeSync = (...args) => {
    calls += 1;
    if (calls === 2) throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
    return real(...args);
  };
  try {
    assert.throws(() => K.commitInPlace({ checked: K.asarIdentity(asar), version: BUILD, layout: planned.layout, items }), /ENOSPC/);
  } finally {
    fs.writeSync = real;
  }
  assert.ok(calls >= 3, "the span already written was written back");
  assert.deepEqual(sidebarFiles(), before);
  assert.ok(headerOf().equals(headerBefore));
  // And the same write succeeds in place on the same file.
  const ino = fs.statSync(asar).ino;
  assert.equal(K.commitInPlace({ checked: K.asarIdentity(asar), version: BUILD, layout: planned.layout, items }).live, "updated");
  assert.equal(fs.statSync(asar).ino, ino);
  assert.ok(K.verifySidebar(asar, "native").ok);
  clearSidebar();
});
