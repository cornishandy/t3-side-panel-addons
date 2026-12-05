// Digits beside Bold-group faces (D1, 4 Dec 2026), in T3's headless Chromium against the real extras.css/extras.js.
// Every font area: one fixture element built from the area's own CSS selector. A Bold pick draws digits in T3's
// system font at 600, or the text's weight when heavier; an ordinary pick, T3's own font and a failed system-font
// lookup draw digits exactly as the stack without the digit face (the d4da159 stack). Never attaches to T3.
// Font files: T3X_FONTS_DIR, else the installed add-on's folder.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { fontCatalogProjection, fontAboutProjection } from "../lib.mjs";

function newestHeadlessChrome() {
  const root = path.join(os.homedir(), ".t3/tools/chrome-headless-shell/mac-arm64");
  const versions = fs.existsSync(root) ? fs.readdirSync(root).filter((v) => /^\d+(\.\d+)+$/.test(v)) : [];
  versions.sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
  return path.join(root, versions[0] ?? "missing", "chrome-headless-shell");
}
const SRC = fileURLToPath(new URL("..", import.meta.url));
const CHROME = process.env.T3X_CHROME || newestHeadlessChrome();
const OUT_ROOT = process.env.T3X_GROUPING_OUT || path.join(SRC, "task-output");
const FONT_DIRS = [process.env.T3X_FONTS_DIR, path.join(os.homedir(), ".local/share/t3-extras/fonts")].filter(Boolean);
const fontFile = (f) => FONT_DIRS.map((d) => path.join(d, f)).find((p) => fs.existsSync(p));
const FONTS = JSON.parse(fs.readFileSync(path.join(SRC, "fonts.json"), "utf8"));
const ABOUT = JSON.parse(fs.readFileSync(path.join(SRC, "font-about.json"), "utf8"));
const SOURCE = fs.readFileSync(path.join(SRC, "public/extras.js"), "utf8");
const box = { window: { __T3X_TEST__: {} } };
vm.runInNewContext(SOURCE, box);
const ROLES = JSON.parse(JSON.stringify(box.window.__T3X_TEST__.core.FONT_ROLES.map((r) => ({ id: r.id, key: r.key, alias: r.alias })))); // this realm's arrays
const BOLD = "Kalam Bold", PLAIN = "Kalam"; // a Bold-group cut and its ordinary family
const HAVE = !!fontFile("kalam-latin-700.woff2") && !!fontFile("kalam-latin-400.woff2");
const SKIP = !HAVE && "Kalam's files not found (set T3X_FONTS_DIR to the pinned files)";

const dg = '<span class="dg">0123456789</span>';
// One element per area, each matching that area's rule in extras.css. data-area names the area it belongs to.
const BODY = `
<div data-message-role="assistant"><div class="chat-markdown">
  <h2 data-area="head">Heading ${dg}</h2>
  <p data-area="main">Reply prose ${dg}</p>
  <blockquote><p data-area="quotes">A quote ${dg}</p></blockquote>
  <p>See <a data-area="links" href="#x">a link ${dg}</a> here.</p>
  <p>Open <span class="chat-markdown-file-link" data-area="paths">notes ${dg}</span> now.</p>
  <div class="chat-markdown-table-container"><table><thead><tr><th>Col</th></tr></thead><tbody><tr><td data-area="tables">Cell ${dg}</td></tr></tbody></table></div>
</div></div>
<div data-message-role="assistant"><div class="chat-markdown">
  <p>Reply.</p><hr>
  <div class="chat-markdown-table-container"><table><thead><tr><th><span itemprop="settle-yes">Safe to settle</span></th><th> </th><th> </th></tr></thead>
  <tbody><tr><td data-area="footer">Done ${dg}</td><td>x</td><td>y</td></tr></tbody></table></div>
</div></div>
<div data-t3x-slot="reasoning"><div class="chat-markdown"><p data-area="reasoning">Reasoning ${dg}</p></div></div>
<div class="t3x-question-prose"><p data-area="questions">Question ${dg}</p></div>
<div data-timeline-row-kind="proposed-plan"><div class="chat-markdown"><p data-area="plans">Plan ${dg}</p></div></div>
<div data-user-message-body><div class="chat-markdown"><p data-area="prompts">Prompt ${dg}</p></div></div>
<div data-testid="composer-editor"><p data-area="composer">Typed ${dg}</p></div>
<div data-slot="menu-label" data-area="interface">Menu title ${dg}</div>
<div data-t3x-diagram="1"><span data-area="viz" style="font-family: var(--pele-font, var(--font-sans))">Diagram ${dg}</span></div>
<ul><li data-thread-item="t1"><div data-sidebar-row><span class="text-start text-sm" data-area="threadtitles">Thread ${dg}</span></div></li></ul>
<div data-testid="sidebar-row-card"><div class="mt-0.5 flex min-w-0 items-center gap-1.5 text-secondary-label text-xs" data-area="sidebar">2h ${dg}</div></div>
<div data-slot="tooltip-popup" data-area="tooltips">Tip ${dg}</div>
<div class="mx-auto flex w-full flex-col gap-6 px-5 pt-6 pb-12 sm:px-6"><h1>Usage</h1><table class="w-full text-sm"><tbody><tr><td data-area="usage">Week ${dg}</td></tr></tbody></table></div>
<iframe id="vizframe" data-t3x-native-html="1" sandbox="allow-scripts allow-forms" style="width:10px;height:10px" srcdoc="${"<script>addEventListener('message',(e)=>{const f=e.data&&e.data.params&&e.data.params.face;parent.postMessage({fixture:'viz',method:e.data&&e.data.method,keys:f?Object.keys(f).sort():null,source:f?Object.keys(f.source).sort():null},'*')})</script>".replace(/"/g, "&quot;")}"></iframe>`;

const PAGE = (failLocal) => `<!doctype html><html><head><meta charset="utf-8"><style>
:root { --font-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; --font-mono: Menlo, monospace; --foreground:#222; --background:#fff; }
body { margin:0; font: 16px/1.4 var(--font-sans); } [data-area] { font-size: 20px; } ul { list-style:none; margin:0; padding:0 }
</style><link rel="stylesheet" href="/extras.css"></head><body>${BODY}
<script>
window.__T3X_CHECK_TEST__ = {}; window.__T3X_PICK_TEST__ = {}; window.__errors = []; window.__viz = [];
addEventListener("error", (e) => __errors.push(String(e.message))); addEventListener("unhandledrejection", (e) => __errors.push(String(e.reason)));
addEventListener("message", (e) => { if (e.data && e.data.fixture === "viz") __viz.push(e.data); });
${failLocal ? `// A macOS rename: "System Font Regular" no longer resolves.
{ const F = window.FontFace; window.FontFace = function (family, src, opts) { if (typeof src === "string" && src.includes("System Font Regular")) src = 'local("T3X No Such Font For This Test")'; return new F(family, src, opts); }; window.FontFace.prototype = F.prototype; }` : ""}
</script><script src="/extras.js"></script></body></html>`;

let chrome, ws, srv, profile, nextId = 0, failLocal = false, catalogOverride = null;
const pending = new Map();
const send = (method, params = {}) => new Promise((resolve) => { const id = ++nextId; pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params })); });
async function ev(expression) {
  const m = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (m.result?.exceptionDetails) throw new Error(JSON.stringify(m.result.exceptionDetails).slice(0, 600));
  return m.result?.result?.value;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(expression, what, tries = 200) {
  for (let i = 0; i < tries; i++) { const v = await ev(expression); if (v) return v; await sleep(50); }
  assert.fail(`timed out: ${what}`);
}

before(async () => {
  if (!HAVE) return;
  srv = http.createServer((req, res) => {
    const name = new URL(req.url, "http://x").pathname;
    const json = (o) => { res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify(o)); };
    if (name === "/extras.css" || name === "/extras.js") {
      res.writeHead(200, { "Content-Type": `${name.endsWith("css") ? "text/css" : "text/javascript"}; charset=utf-8`, "Cache-Control": "no-store" });
      return res.end(fs.readFileSync(path.join(SRC, "public", name.slice(1)), "utf8").replace('const BASE = "http://127.0.0.1:8793/";', 'const BASE = location.origin + "/";'));
    }
    if (name === "/font-catalog") return json(fontCatalogProjection(catalogOverride ?? FONTS));
    if (name === "/font-about") return json(fontAboutProjection(ABOUT, FONTS));
    if (name.startsWith("/fonts/")) {
      const f = fontFile(path.basename(name));
      if (!f) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { "Content-Type": "font/woff2" }); return res.end(fs.readFileSync(f));
    }
    if (name === "/") { res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }); return res.end(PAGE(failLocal)); }
    json({});
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  fs.mkdirSync(path.join(OUT_ROOT, "tmp"), { recursive: true });
  profile = fs.mkdtempSync(path.join(OUT_ROOT, "tmp", "chprof-"));
  chrome = spawn(CHROME, ["--headless", "--disable-gpu", "--hide-scrollbars", `--user-data-dir=${profile}`, "--remote-debugging-port=0", "--window-size=1200,1400", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  let wsUrl = "";
  for (let i = 0; i < 150 && !wsUrl; i++) {
    await sleep(100);
    try { const [port] = fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n"); wsUrl = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === "page")?.webSocketDebuggerUrl ?? ""; } catch {}
  }
  ws = new WebSocket(wsUrl);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  ws.addEventListener("message", (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
  await send("Runtime.enable");
  await send("Page.enable");
});
after(async () => {
  try { ws?.close(); } catch {}
  chrome?.kill("SIGKILL");
  srv?.close();
  await sleep(200);
  if (profile) fs.rmSync(profile, { recursive: true, force: true });
});

const picks = (family, size = 120) => Object.fromEntries(ROLES.map((r) => [r.key, { family, size: family.startsWith("T3 ") || family === "off" ? null : size }]));
const SETTINGS = (family) => ({
  fontSchema: 2, ...picks(family), fontSources: Object.fromEntries(ROLES.map((r) => [r.id, "own"])),
  fontTargets: { composer: true, quotes: true, projects: true, pills: true, headings: true, replies: true, mine: true, menutitles: true },
});
async function load(family, { local = false } = {}) {
  failLocal = local;
  await send("Page.navigate", { url: `http://127.0.0.1:${srv.address().port}/#/usage` });
  await sleep(300);
  await ev(`localStorage.setItem("t3x:settings:v1", ${JSON.stringify(JSON.stringify(SETTINGS(family)))}), 1`);
  await send("Page.navigate", { url: `http://127.0.0.1:${srv.address().port}/?r=${Math.random()}#/usage` });
  await until(`!!window.__T3X_CHECK_TEST__?.change`, "the add-ons loaded");
}
const change = (family, size = 120) => ev(`window.__T3X_CHECK_TEST__.change(${JSON.stringify(picks(family, size))}), 1`);
// Every area's attribute set and, for a face pick, its letter face loaded.
const settled = (n) => until(`(() => { const r = ${JSON.stringify(ROLES)}; const fams = [...document.fonts].filter((f) => f.status === "loaded").map((f) => f.family.replace(/^["']|["']$/g, ""));
  return document.fonts.status === "loaded" && r.every((x) => fams.includes(x.alias)) && fams.filter((f) => f.endsWith(" Digits")).length === ${n}; })()`, `faces loaded with ${n} digit faces`);
const digitFaces = () => ev(`[...document.fonts].map((f) => f.family.replace(/^["']|["']$/g, "")).filter((f) => f.endsWith(" Digits")).sort()`);

// Per area: its stack, and the digits' width at text weights 400/600/800 beside the same digits in (a) the area's stack
// without its digit face (what d4da159 drew) and (b) T3's system font at 600-or-heavier (D1's promise).
const MEASURE = `(() => {
  const out = {};
  for (const el of document.querySelectorAll("[data-area]")) {
    const span = el.querySelector(".dg"), cs0 = getComputedStyle(span);
    const fams = cs0.fontFamily.split(",").map((s) => s.trim());
    const oldStack = fams.filter((f) => !/ Digits["']?$/.test(f)).join(", ");
    const row = { stack: fams.slice(0, 2).map((s) => s.replace(/^["']|["']$/g, "")), w: {} };
    for (const w of [400, 600, 800]) {
      el.style.fontWeight = String(w);
      const cs = getComputedStyle(span);
      const twin = (family, weight) => {
        const t = document.createElement("span"); t.textContent = "0123456789";
        t.style.cssText = "position:absolute;left:0;top:0;white-space:nowrap";
        Object.assign(t.style, { fontFamily: family, fontWeight: String(weight), fontSize: cs.fontSize, fontVariantNumeric: cs.fontVariantNumeric, fontFeatureSettings: cs.fontFeatureSettings, letterSpacing: cs.letterSpacing, fontStretch: cs.fontStretch, fontStyle: cs.fontStyle });
        document.body.append(t); const width = t.getBoundingClientRect().width; t.remove(); return width;
      };
      row.w[w] = { got: span.getBoundingClientRect().width, old: twin(oldStack, w), sys: twin("BlinkMacSystemFont", Math.max(600, w)) };
    }
    el.style.fontWeight = "";
    // Letters: the area's own text against the same text in the stack's fallback alone (no add-on faces).
    const textNode = [...span.parentElement.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim());
    const range = document.createRange(); range.selectNodeContents(textNode);
    const cs = getComputedStyle(span.parentElement), fallback = fams.filter((f) => !/^["']?T3X /.test(f)).join(", ");
    const t = document.createElement("span"); t.textContent = textNode.textContent; t.style.cssText = "position:absolute;left:0;top:0;white-space:pre";
    Object.assign(t.style, { fontFamily: fallback, fontWeight: cs.fontWeight, fontSize: cs.fontSize, letterSpacing: cs.letterSpacing });
    document.body.append(t); row.letters = { got: range.getBoundingClientRect().width, fallback: t.getBoundingClientRect().width }; t.remove();
    out[el.dataset.area] = row;
  }
  return out;
})()`;
const near = (a, b) => Math.abs(a - b) < 0.3;

test("every area: a Bold pick draws digits at 600 (or heavier text's weight) in T3's font; letters in the pick", { timeout: 120_000, skip: SKIP }, async () => {
  await load(BOLD);
  await settled(ROLES.length);
  assert.deepEqual(await digitFaces(), ROLES.map((r) => `${r.alias} Digits`).sort(), "one digit face per area");
  const m = await ev(MEASURE);
  assert.deepEqual(Object.keys(m).sort(), ROLES.map((r) => r.id).sort(), "a fixture for every area");
  for (const r of ROLES) {
    const row = m[r.id];
    assert.deepEqual(row.stack, [r.alias, `${r.alias} Digits`], `${r.id}: the area's face, then its digit face`);
    for (const w of [400, 600, 800]) assert.ok(near(row.w[w].got, row.w[w].sys), `${r.id} at ${w}: digits ${row.w[w].got} vs system ${Math.max(600, w)} ${row.w[w].sys}`);
    assert.ok(!near(row.w[400].got, row.w[400].old), `${r.id}: regular-weight text's digits are heavier than before (${row.w[400].got} vs ${row.w[400].old})`);
    assert.ok(Math.abs(row.letters.got - row.letters.fallback) > 1, `${r.id}: letters drawn in the pick (${row.letters.got} vs fallback ${row.letters.fallback})`);
  }
  if (process.env.T3X_DIGITS_REPORT) fs.writeFileSync(process.env.T3X_DIGITS_REPORT, `${JSON.stringify(m, null, 1)}\n`);
  assert.deepEqual(await ev("window.__errors"), []);
});

test("every area: Bold → ordinary → T3 font: ordinary digits equal the old stack's, and no digit face survives", { timeout: 120_000, skip: SKIP }, async () => {
  await load(BOLD);
  await settled(ROLES.length);
  await change(PLAIN, 110);
  await settled(0);
  const m = await ev(MEASURE);
  for (const r of ROLES) {
    assert.deepEqual(m[r.id].stack, [r.alias, `${r.alias} Digits`], `${r.id}: the stack still names the (absent) digit face`);
    for (const w of [400, 600, 800]) assert.ok(near(m[r.id].w[w].got, m[r.id].w[w].old), `${r.id} at ${w}: ordinary digits ${m[r.id].w[w].got} equal the d4da159 stack's ${m[r.id].w[w].old}`);
  }
  assert.deepEqual(await digitFaces(), []);
  await change("T3 system font");
  await until(`[...document.fonts].filter((f) => /^["']?T3X /.test(f.family) && !/Pick /.test(f.family)).length === 0`, "T3's own font loads no faces");
  await change(BOLD);
  await settled(ROLES.length);
  await change("off");
  await until(`[...document.fonts].filter((f) => /^["']?T3X /.test(f.family) && !/Pick /.test(f.family)).length === 0`, "off: no faces left");
  assert.deepEqual(await digitFaces(), []);
  assert.deepEqual(await ev("window.__errors"), []);
});

test("rapid switches settle on the last pick: one digit face per area for Bold, none for ordinary", { timeout: 120_000, skip: SKIP }, async () => {
  await load(PLAIN);
  await settled(0);
  await ev(`(() => { const c = window.__T3X_CHECK_TEST__.change, p = (f, s) => Object.fromEntries(${JSON.stringify(ROLES.map((r) => r.key))}.map((k) => [k, { family: f, size: s }]));
    c(p(${JSON.stringify(BOLD)}, 120)); c(p(${JSON.stringify(PLAIN)}, 115)); c(p(${JSON.stringify(BOLD)}, 125)); c(p("off", null)); c(p(${JSON.stringify(BOLD)}, 130)); return 1; })()`);
  await settled(ROLES.length);
  await sleep(500);
  assert.deepEqual(await digitFaces(), ROLES.map((r) => `${r.alias} Digits`).sort(), "exactly one digit face per area");
  await ev(`(() => { const c = window.__T3X_CHECK_TEST__.change, p = (f, s) => Object.fromEntries(${JSON.stringify(ROLES.map((r) => r.key))}.map((k) => [k, { family: f, size: s }]));
    c(p(${JSON.stringify(PLAIN)}, 120)); c(p(${JSON.stringify(BOLD)}, 120)); c(p(${JSON.stringify(PLAIN)}, 135)); return 1; })()`);
  await settled(0);
  await sleep(500);
  assert.deepEqual(await digitFaces(), [], "no stale digit face after ending on an ordinary pick");
  const m = await ev(MEASURE);
  for (const r of ROLES) assert.ok(near(m[r.id].w[400].got, m[r.id].w[400].old), `${r.id}: digits as before`);
});

test("a failed system-font lookup: letters still in the Bold pick, digits exactly as before, nothing throws", { timeout: 120_000, skip: SKIP }, async () => {
  await load(BOLD, { local: true });
  await settled(0);
  const m = await ev(MEASURE);
  for (const r of ROLES) {
    assert.deepEqual(m[r.id].stack, [r.alias, `${r.alias} Digits`], r.id);
    for (const w of [400, 600, 800]) assert.ok(near(m[r.id].w[w].got, m[r.id].w[w].old), `${r.id} at ${w}: fallback digits ${m[r.id].w[w].got} equal the d4da159 stack's ${m[r.id].w[w].old}`);
  }
  assert.ok(await ev(`[...document.querySelectorAll("[data-area]")].every((el) => document.documentElement.hasAttribute("data-t3x-" + ({ head: "fh", main: "fm", quotes: "fq", composer: "fc", interface: "fi", plans: "fp", reasoning: "fr", viz: "fv" }[el.dataset.area] ?? "f" + el.dataset.area)))`), "every area keeps its pick");
  assert.deepEqual(await ev("window.__errors"), []);
});

test("visualizations: diagrams in the page use the digit face; the sandboxed frame still gets its one v1 face", { timeout: 60_000, skip: SKIP }, async () => {
  await load(BOLD);
  await settled(ROLES.length);
  await until(`window.__viz.some((m) => m.keys)`, "the frame got a face");
  const last = await ev(`window.__viz.filter((m) => m.keys).at(-1)`);
  assert.deepEqual([last.method, last.keys, last.source], ["t3x/notifications/font-faces", ["size", "source"], ["buf", "type"]], "the frame's payload is unchanged (its loader is T3's native bridge, outside this repo)");
  const m = await ev(MEASURE);
  assert.deepEqual(m.viz.stack, ["T3X Viz", "T3X Viz Digits"], "--pele-font carries the digit face");
  assert.ok(near(m.viz.w[400].got, m.viz.w[400].sys));
});

test("catalog upgrade from list 3 to list 4 loads the digit face for an active Mochiy Pop One pick without a settings change", { timeout: 60_000, skip: (!HAVE || !fontFile("mochiy-pop-one-latin-400.woff2")) && "Mochiy Pop One file not found" }, async () => {
  catalogOverride = { ...FONTS, listVersion: 3, families: FONTS.families.map((f) => f.name === "Mochiy Pop One" ? { ...f, group: "round" } : f) };
  try {
    await send("Page.navigate", { url: `http://127.0.0.1:${srv.address().port}/#/usage` });
    await sleep(200);
    await ev(`localStorage.setItem("t3x:settings:v1", ${JSON.stringify(JSON.stringify({ ...SETTINGS("off"), fontThreadtitles: { family: "Mochiy Pop One", size: 100 } }))}), 1`);
    await send("Page.navigate", { url: `http://127.0.0.1:${srv.address().port}/?r=${Math.random()}#/usage` });
    await until(`!!window.__T3X_CHECK_TEST__?.read && !!window.__T3X_PICK_TEST__?.openFontsAt`, "add-ons loaded");
    await until(`[...document.fonts].some((f) => f.family.replace(/^["']|["']$/g, "") === "T3X Thread titles" && f.status === "loaded")`, "list 3 letter face loaded");
    assert.deepEqual(await digitFaces(), [], "no digit face while list 3 classifies Mochiy Pop One as round");
    catalogOverride = null;
    await ev(`window.__T3X_PICK_TEST__.openFontsAt("threadtitles"), 1`);
    await until(`window.__T3X_CHECK_TEST__.read().bolddigits?.matched === 1`, "catalog upgrade to list 4 loads the digit face and reaches ok 1/1");
    assert.deepEqual(await ev(`window.__T3X_CHECK_TEST__.read().bolddigits`), { result: "ok", seen: 1, matched: 1 });
    assert.deepEqual(await digitFaces(), ["T3X Thread titles Digits"]);
    const sample = await ev(`(() => {
      const e = document.querySelector(".t3x-workspace-sample"), c = document.createElement("canvas").getContext("2d");
      const w = (s) => { c.font = s; return c.measureText("123").width; };
      const family = getComputedStyle(e).fontFamily;
      return { family, drawn: w("400 40px " + family), sys600: w("600 40px BlinkMacSystemFont") };
    })()`);
    assert.ok(sample.family.includes("T3X Thread titles Digits"), "Fonts… sample stack includes the digit face");
    assert.ok(near(sample.drawn, sample.sys600), `Fonts… sample digits ${sample.drawn} match system 600 (${sample.sys600})`);
    // Switching to an ordinary pick drops the digit face and reverts the Fonts… sample digits to system 400.
    await ev(`window.__T3X_CHECK_TEST__.change({ fontThreadtitles: { family: ${JSON.stringify(PLAIN)}, size: 100 } }), 1`);
    await until(`[...document.fonts].every((f) => !f.family.includes("Digits"))`, "ordinary pick drops digit face");
    const plainSample = await ev(`(() => {
      const e = document.querySelector(".t3x-workspace-sample"), c = document.createElement("canvas").getContext("2d");
      const w = (s) => { c.font = s; return c.measureText("123").width; };
      const family = getComputedStyle(e).fontFamily;
      return { drawn: w("400 40px " + family), sys400: w("400 40px BlinkMacSystemFont") };
    })()`);
    assert.ok(near(plainSample.drawn, plainSample.sys400), `ordinary pick sample digits ${plainSample.drawn} match system 400 (${plainSample.sys400})`);
    assert.deepEqual(await ev("window.__errors"), []);
  } finally {
    catalogOverride = null;
  }
});
