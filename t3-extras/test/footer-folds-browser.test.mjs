// The Reply footer font reaches the whole footer (4 Dec 2026): the verdict table, a Made so far fold, a Team fold
// after it, and the closing small line, in both of its forms (a bare <sub>, or <p> holding only a <sub>), with zero,
// one or two folds. Controls, links, file paths and code keep their own fonts there, as in the first fold. It reaches
// nothing outside the footer: an ordinary table and fold before the verdict table, and content after the small line.
// Real extras.css in T3's headless Chromium; computed font-family only (no font files). Never attaches to T3.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("..", import.meta.url));
function newestHeadlessChrome() {
  const root = path.join(os.homedir(), ".t3/tools/chrome-headless-shell/mac-arm64");
  const versions = fs.existsSync(root) ? fs.readdirSync(root).filter((v) => /^\d+(\.\d+)+$/.test(v)) : [];
  versions.sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
  return path.join(root, versions[0] ?? "missing", "chrome-headless-shell");
}
const CHROME = process.env.T3X_CHROME || newestHeadlessChrome();
const OUT_ROOT = process.env.T3X_GROUPING_OUT || path.join(SRC, "task-output");

// T3's fold markup (its ChatMarkdown collapsible), with a table and the usual inline pieces in each cell.
const bits = (id) => `<span data-k="${id}-text">text 12</span> <a data-k="${id}-link" href="https://example.com/x">a link</a> <a data-k="${id}-path" class="chat-markdown-file-link" href="#f">notes.md</a> <code data-k="${id}-code">x = 1</code> <button data-k="${id}-control" type="button">Go</button>`;
const fold = (id, summary) => `<div class="my-2 border-y"><div data-slot="collapsible" data-markdown-details="" data-markdown-details-open="true"><button type="button" data-slot="collapsible-trigger" data-markdown-details-summary=""><span>${summary}</span></button><div><div data-markdown-details-content=""><h3 data-k="${id}-heading">Fold heading</h3><p data-k="${id}-p">Fold prose</p><div class="chat-markdown-table-container"><table><thead><tr><th data-k="${id}-th">Who</th><th>What</th><th>When</th></tr></thead><tbody><tr><td data-k="${id}-td">${bits(id)}</td><td>b</td><td>c</td></tr></tbody></table></div></div></div></div></div>`;
const card = (id) => `<div class="chat-markdown-table-container"><table><thead><tr><th data-k="${id}-verdict"><span itemprop="settle-no">Don't settle yet</span></th><th>reason</th><th>1 of 2 done</th></tr></thead><tbody><tr><td data-k="${id}-cardtd">${bits(`${id}-card`)}</td><td>b</td><td>c</td></tr></tbody></table></div>`;
const usage = (id, form) => form === "p" ? `<p><sub data-k="${id}-usage">${bits(`${id}-usage`)}</sub></p>` : `<sub data-k="${id}-usage">${bits(`${id}-usage`)}</sub>`;
// Before the footer: an ordinary table and an ordinary fold. After it: a fold, a small line in each form, prose.
const message = (id, folds, form) => `<div data-message-role="assistant"><div class="chat-markdown" data-msg="${id}">
<p>Body prose.</p>
<div class="chat-markdown-table-container"><table><thead><tr><th>A</th><th>B</th><th>C</th></tr></thead><tbody><tr><td data-k="${id}-before-td">ordinary 3</td><td>x</td><td>y</td></tr></tbody></table></div>
${fold(`${id}-before`, "An ordinary fold")}
<hr>
${card(id)}${folds >= 1 ? fold(`${id}-made`, '<span itemprop="made">Made so far</span> · 2 items') : ""}${folds >= 2 ? fold(`${id}-team`, "Team · Opus wrote this reply") : ""}${usage(id, form)}
${fold(`${id}-after`, "A fold after the footer")}
<p><sub data-k="${id}-after-psub">after 1</sub></p>
<p data-k="${id}-after-p">After prose</p>
</div></div>`;
const CASES = [0, 1, 2].flatMap((folds) => ["sub", "p"].map((form) => ({ id: `f${folds}${form}`, folds, form })));
const EXTRA_MSGS = [
  // Card-only, Team-only, and Made-only footers followed by an unrelated Appendix fold (must stay outside the footer).
  `<div data-message-role="assistant"><div class="chat-markdown" data-msg="card-appendix"><hr>${card("ca")}${fold("ca-appendix", "Appendix")}<p><sub data-k="ca-after-sub">Usage: 1 min</sub></p></div></div>`,
  `<div data-message-role="assistant"><div class="chat-markdown" data-msg="team-appendix"><hr>${card("ta")}${fold("ta-team", "Team · Neon wrote this reply")}${fold("ta-appendix", "Appendix")}<p><sub data-k="ta-after-sub">Usage: 1 min</sub></p></div></div>`,
  `<div data-message-role="assistant"><div class="chat-markdown" data-msg="made-appendix"><hr>${card("ma")}${fold("ma-made", '<span itemprop="made">Made so far</span> · 1 item')}${fold("ma-appendix", "Appendix")}<p><sub data-k="ma-after-sub">Usage: 1 min</sub></p></div></div>`,
  // Mixed-text prose holding a lone <sub> ("Water is H2O.") right after 0, 1 (Made), 1 (Team), and 2 (Made+Team) folds.
  `<div data-message-role="assistant"><div class="chat-markdown" data-msg="mix0"><hr>${card("m0")}<p data-k="m0-prose">Water is H<sub data-k="m0-chem">2</sub>O.</p></div></div>`,
  `<div data-message-role="assistant"><div class="chat-markdown" data-msg="mix1m"><hr>${card("m1m")}${fold("m1m-made", '<span itemprop="made">Made so far</span> · 1 item')}<p data-k="m1m-prose">Water is H<sub data-k="m1m-chem">2</sub>O.</p></div></div>`,
  `<div data-message-role="assistant"><div class="chat-markdown" data-msg="mix1t"><hr>${card("m1t")}${fold("m1t-team", "Team · Neon wrote this reply")}<p data-k="m1t-prose">Water is H<sub data-k="m1t-chem">2</sub>O.</p></div></div>`,
  `<div data-message-role="assistant"><div class="chat-markdown" data-msg="mix2"><hr>${card("m2")}${fold("m2-made", '<span itemprop="made">Made so far</span> · 1 item')}${fold("m2-team", "Team · Neon wrote this reply")}<p data-k="m2-prose">Water is H<sub data-k="m2-chem">2</sub>O.</p></div></div>`,
  // Whitespace- and comment-node-padded real footer small line must still take the Footer font.
  `<div data-message-role="assistant"><div class="chat-markdown" data-msg="ws2"><hr>${card("ws2")}${fold("ws2-made", '<span itemprop="made">Made so far</span> · 1 item')}${fold("ws2-team", "Team · Neon wrote this reply")}<p><!-- -->  <sub data-k="ws2-sub">Needs you --</sub>  </p></div></div>`,
].join("\n");
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>:root { --font-sans: Arial, sans-serif; --font-mono: Menlo, monospace; } body { font-family: var(--font-sans); }</style>
<link rel="stylesheet" href="/extras.css"><script>window.__T3X_TEST__ = {};</script><script src="/extras.js"></script></head><body>${CASES.map((c) => message(c.id, c.folds, c.form)).join("\n")}\n${EXTRA_MSGS}</body></html>`;

test("the footer font reaches every fold and the small line, keeps its exclusions, and nothing outside the footer", { timeout: 60_000 }, async (t) => {
  assert.ok(fs.existsSync(CHROME), `headless Chrome missing: ${CHROME}`);
  const srv = http.createServer((req, res) => {
    const name = new URL(req.url, "http://x").pathname;
    if (name === "/extras.css") { res.writeHead(200, { "Content-Type": "text/css; charset=utf-8" }); return res.end(fs.readFileSync(path.join(SRC, "public/extras.css"))); }
    if (name === "/extras.js") { res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8" }); return res.end(fs.readFileSync(path.join(SRC, "public/extras.js"))); }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }); res.end(PAGE);
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  fs.mkdirSync(path.join(OUT_ROOT, "tmp"), { recursive: true });
  const profile = fs.mkdtempSync(path.join(OUT_ROOT, "tmp", "chprof-"));
  const chrome = spawn(CHROME, ["--headless", "--disable-gpu", `--user-data-dir=${profile}`, "--remote-debugging-port=0", "about:blank"], { stdio: "ignore" });
  let ws;
  t.after(async () => {
    try { ws?.close(); } catch {}
    if (chrome.exitCode === null && chrome.signalCode === null) {
      const done = new Promise((r) => chrome.once("close", r));
      chrome.kill("SIGKILL");
      await done;
    }
    srv.close();
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  });
  let url = "";
  for (let i = 0; i < 150 && !url; i++) {
    await new Promise((r) => setTimeout(r, 100));
    try { const [port] = fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n"); url = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((x) => x.type === "page")?.webSocketDebuggerUrl ?? ""; } catch {}
  }
  ws = new WebSocket(url);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  let id = 0;
  const pending = new Map();
  ws.addEventListener("message", (e) => { const m = JSON.parse(e.data); if (m.id) { pending.get(m.id)?.(m); pending.delete(m.id); } });
  const send = (method, params = {}) => new Promise((resolve) => { const n = ++id; pending.set(n, resolve); ws.send(JSON.stringify({ id: n, method, params })); });
  const ev = async (expression) => { const m = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }); assert.ok(!m.result?.exceptionDetails, JSON.stringify(m.result?.exceptionDetails)); return m.result.result.value; };
  await send("Page.navigate", { url: `http://127.0.0.1:${srv.address().port}/` });
  for (let i = 0; i < 100 && !(await ev(`document.readyState === "complete" && document.styleSheets.length > 1 && typeof window.__T3X_TEST__?.core?.markFooterMixedSubs === "function"`)); i++) await new Promise((r) => setTimeout(r, 50));
  await ev(`window.__T3X_TEST__.core.markFooterMixedSubs(document); 1`);
  // First family of every marked element, under a given set of areas switched on.
  const fontsWith = (attrs) => ev(`(() => { const h = document.documentElement; for (const a of [...h.attributes]) if (a.name.startsWith("data-t3x-")) h.removeAttribute(a.name);
    for (const a of ${JSON.stringify(attrs)}) h.setAttribute(a, "");
    window.__T3X_TEST__.core.markFooterMixedSubs(document);
    return Object.fromEntries([...document.querySelectorAll("[data-k]")].map((e) => [e.dataset.k, getComputedStyle(e).fontFamily.split(",")[0].trim().replace(/^["']|["']$/g, "")])); })()`);

  const FOOTER_ONLY = ["data-t3x-ffooter"];
  const ALL = ["data-t3x-ffooter", "data-t3x-flinks", "data-t3x-fpaths", "data-t3x-ftables", "data-t3x-fm", "data-t3x-ft-replies", "data-t3x-fh", "data-t3x-ft-headings"];
  for (const [label, attrs] of [["footer alone", FOOTER_ONLY], ["footer with Links, File paths, Tables, Replies and Headings", ALL]]) {
    const f = await fontsWith(attrs);
    const on = (a) => attrs.includes(a);
    for (const c of CASES) {
      const parts = [`${c.id}-card`, `${c.id}-usage`, ...(c.folds >= 1 ? [`${c.id}-made`] : []), ...(c.folds >= 2 ? [`${c.id}-team`] : [])];
      const where = `${label}, ${c.folds} fold(s), small line as ${c.form === "p" ? "<p><sub>" : "<sub>"}`;
      assert.equal(f[`${c.id}-verdict`], "T3X Footer", `${where}: verdict`);
      assert.equal(f[`${c.id}-usage`], "T3X Footer", `${where}: the small line`);
      for (const p of parts) {
        assert.equal(f[`${p}-text`], "T3X Footer", `${where}: ${p} text`);
        assert.equal(f[`${p}-control`], "Arial", `${where}: ${p} control keeps T3's font`);
        assert.equal(f[`${p}-link`], on("data-t3x-flinks") ? "T3X Links" : "Arial", `${where}: ${p} link`);
        assert.equal(f[`${p}-path`], on("data-t3x-fpaths") ? "T3X Paths" : "Arial", `${where}: ${p} file path`);
        assert.equal(f[`${p}-code`], "Menlo", `${where}: ${p} code`);
      }
      for (const fd of [...(c.folds >= 1 ? ["made"] : []), ...(c.folds >= 2 ? ["team"] : [])]) {
        assert.equal(f[`${c.id}-${fd}-td`], "T3X Footer", `${where}: ${fd} fold cell`);
        assert.equal(f[`${c.id}-${fd}-th`], "T3X Footer", `${where}: ${fd} fold header`);
        assert.equal(f[`${c.id}-${fd}-p`], "T3X Footer", `${where}: ${fd} fold prose`);
        assert.equal(f[`${c.id}-${fd}-heading`], "T3X Footer", `${where}: ${fd} fold heading takes Footer font`);
      }
      // Outside the footer: before the verdict table and after the small line keep their own fonts.
      assert.equal(f[`${c.id}-before-td`], on("data-t3x-ftables") ? "T3X Tables" : "Arial", `${where}: ordinary table before`);
      assert.equal(f[`${c.id}-before-text`], on("data-t3x-ftables") ? "T3X Tables" : "Arial", `${where}: ordinary fold before`);
      assert.equal(f[`${c.id}-before-p`], on("data-t3x-ft-replies") ? "T3X Main" : "Arial", `${where}: ordinary fold prose before`);
      assert.equal(f[`${c.id}-before-heading`], on("data-t3x-ft-headings") ? "T3X Heading" : "Arial", `${where}: ordinary fold heading before`);
      for (const k of ["after-td", "after-text", "after-th", "after-p", "after-psub", "after-heading"]) assert.notEqual(f[`${c.id}-${k}`], "T3X Footer", `${where}: ${k} after the footer`);
      assert.equal(f[`${c.id}-after-td`], on("data-t3x-ftables") ? "T3X Tables" : "Arial", `${where}: a fold's table after the footer`);
      assert.equal(f[`${c.id}-after-p`], on("data-t3x-ft-replies") ? "T3X Main" : "Arial", `${where}: prose after the footer`);
    }
    // Card-only, Team-only, and Made-only footers + unrelated Appendix fold: footer fold takes Footer, Appendix keeps Tables/Replies/Headings.
    assert.equal(f["ca-appendix-td"], on("data-t3x-ftables") ? "T3X Tables" : "Arial", `${label}: Appendix table directly after verdict card`);
    assert.equal(f["ca-appendix-p"], on("data-t3x-ft-replies") ? "T3X Main" : "Arial", `${label}: Appendix prose directly after verdict card`);
    assert.equal(f["ca-appendix-heading"], on("data-t3x-ft-headings") ? "T3X Heading" : "Arial", `${label}: Appendix heading directly after verdict card`);
    assert.notEqual(f["ca-after-sub"], "T3X Footer", `${label}: sub after first-fold Appendix stays outside footer`);
    assert.equal(f["ta-team-td"], "T3X Footer", `${label}: single Team fold`);
    assert.equal(f["ta-appendix-td"], on("data-t3x-ftables") ? "T3X Tables" : "Arial", `${label}: Appendix table after Team-only footer`);
    assert.equal(f["ta-appendix-p"], on("data-t3x-ft-replies") ? "T3X Main" : "Arial", `${label}: Appendix prose after Team-only footer`);
    assert.equal(f["ta-appendix-heading"], on("data-t3x-ft-headings") ? "T3X Heading" : "Arial", `${label}: Appendix heading after Team-only footer`);
    assert.notEqual(f["ta-after-sub"], "T3X Footer", `${label}: sub after Appendix after Team-only footer stays outside footer`);
    assert.equal(f["ma-made-td"], "T3X Footer", `${label}: single Made fold`);
    assert.equal(f["ma-appendix-td"], on("data-t3x-ftables") ? "T3X Tables" : "Arial", `${label}: Appendix table after Made-only footer`);
    assert.equal(f["ma-appendix-p"], on("data-t3x-ft-replies") ? "T3X Main" : "Arial", `${label}: Appendix prose after Made-only footer`);
    assert.equal(f["ma-appendix-heading"], on("data-t3x-ft-headings") ? "T3X Heading" : "Arial", `${label}: Appendix heading after Made-only footer`);
    assert.notEqual(f["ma-after-sub"], "T3X Footer", `${label}: sub after Appendix after Made-only footer stays outside footer`);
    // Mixed-text prose with a lone <sub> ("Water is H2O.") after 0, 1 (Made/Team), or 2 folds stays outside the footer.
    for (const m of ["m0", "m1m", "m1t", "m2"]) {
      assert.equal(f[`${m}-prose`], on("data-t3x-ft-replies") ? "T3X Main" : "Arial", `${label}, ${m}: mixed prose keeps Replies font`);
      assert.equal(f[`${m}-chem`], "Arial", `${label}, ${m}: subscript inside prose keeps native font`);
    }
    // Whitespace-padded real footer small line still gets the Footer font.
    assert.equal(f["ws2-sub"], "T3X Footer", `${label}: whitespace-padded small line takes Footer font`);
  }
  assert.equal(await ev(`document.documentElement.getAttribute("data-t3x-footer-managed")`), "1", "managed flag set");
  assert.equal(await ev(`document.querySelectorAll('[data-t3x-footer-made-fold]').length`), 8, "exact 8 verified Made folds marked (4 CASES + ma + m1m + m2 + ws2)");
  assert.equal(await ev(`document.querySelectorAll('[data-t3x-footer-team-fold]').length`), 6, "exact 6 verified Team folds marked (2 two-fold CASES + ta + m1t + m2 + ws2)");
  assert.equal(await ev(`document.querySelectorAll('[data-t3x-footer-sub]').length`), 7, "exact 7 clean footer small lines marked (6 CASES + ws2)");
  // Without the footer area switched on, nothing in the footer takes its font.
  const off = await fontsWith(["data-t3x-ftables"]);
  assert.ok(Object.values(off).every((v) => v !== "T3X Footer"));
});

test("live extras.js refreshes footer markers on in-place text edits and clears them on teardown", { timeout: 60_000 }, async (t) => {
  assert.ok(fs.existsSync(CHROME), `headless Chrome missing: ${CHROME}`);
  const livePage = `<!doctype html><html><head><meta charset="utf-8"><style>:root { --font-sans: Arial, sans-serif; --font-mono: Menlo, monospace; } body { font-family: var(--font-sans); }</style>
<link rel="stylesheet" href="/extras.css"></head><body>
<div data-message-role="assistant"><div class="chat-markdown"><hr>${card("l0")}<p id="live-p"> <!-- --> <sub id="live-sub">2</sub> </p></div></div>
<div data-message-role="assistant"><div class="chat-markdown"><hr>${card("l1")}${fold("l1-made", '<span itemprop="made">Made so far</span> · 1 item')}${fold("l1-second", "Appendix")}<p id="l1-sub-p"><sub id="l1-sub">Usage: 1 min</sub></p></div></div>
<script>
const nativeFetch = window.fetch.bind(window);
window.fetch = (url, opts) => nativeFetch(typeof url === "string" ? url.replace("http://127.0.0.1:8793/", location.origin + "/") : url, opts);
localStorage.setItem("t3x:settings:v1", JSON.stringify({
  fontFooter: { family: "Chalkboard SE" }, fontTables: { family: "Chalkboard SE" },
  fontMain: { family: "Chalkboard SE" }, fontHead: { family: "Chalkboard SE" },
  fontTargets: { replies: true, headings: true },
  fontSources: { footer: "own", tables: "own", main: "own", head: "own" },
  footerTeam: "start-open", usageHeader: false, usageComposer: false, usageSidebar: false, burnTells: false, needsYou: false,
}));
</script><script src="/extras.js"></script></body></html>`;
  const srv = http.createServer((req, res) => {
    const name = new URL(req.url, "http://x").pathname;
    if (name === "/extras.css") { res.writeHead(200, { "Content-Type": "text/css; charset=utf-8" }); return res.end(fs.readFileSync(path.join(SRC, "public/extras.css"))); }
    if (name === "/extras.js") { res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8" }); return res.end(fs.readFileSync(path.join(SRC, "public/extras.js"))); }
    if (name === "/font-catalog") { res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" }); return res.end(fs.readFileSync(path.join(SRC, "fonts.json"))); }
    if (name === "/") { res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }); return res.end(livePage); }
    res.writeHead(404).end();
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  fs.mkdirSync(path.join(OUT_ROOT, "tmp"), { recursive: true });
  const profile = fs.mkdtempSync(path.join(OUT_ROOT, "tmp", "chprof-"));
  const chrome = spawn(CHROME, ["--headless", "--disable-gpu", `--user-data-dir=${profile}`, "--remote-debugging-port=0", "about:blank"], { stdio: "ignore" });
  let ws;
  t.after(async () => {
    try { ws?.close(); } catch {}
    if (chrome.exitCode === null && chrome.signalCode === null) {
      const done = new Promise((r) => chrome.once("close", r));
      chrome.kill("SIGKILL");
      await done;
    }
    srv.close();
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  });
  let url = "";
  for (let i = 0; i < 150 && !url; i++) {
    await new Promise((r) => setTimeout(r, 100));
    try { const [port] = fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n"); url = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((x) => x.type === "page")?.webSocketDebuggerUrl ?? ""; } catch {}
  }
  ws = new WebSocket(url);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  let id = 0;
  const pending = new Map();
  ws.addEventListener("message", (e) => { const m = JSON.parse(e.data); if (m.id) { pending.get(m.id)?.(m); pending.delete(m.id); } });
  const send = (method, params = {}) => new Promise((resolve) => { const n = ++id; pending.set(n, resolve); ws.send(JSON.stringify({ id: n, method, params })); });
  const ev = async (expression) => { const m = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }); assert.ok(!m.result?.exceptionDetails, JSON.stringify(m.result?.exceptionDetails)); return m.result.result.value; };
  await send("Page.navigate", { url: `http://127.0.0.1:${srv.address().port}/` });
  const ready = `typeof window.t3xTeardown === "function" && ["ffooter","ftables","fm","fh"].every((k) => document.documentElement.hasAttribute("data-t3x-" + k))`;
  for (let i = 0; i < 100 && !(await ev(ready)); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(await ev(ready), "live extras.js initialized");
  const fam = (sel) => ev(`getComputedStyle(document.querySelector(${JSON.stringify(sel)})).fontFamily.split(",")[0].trim().replace(/^["']|["']$/g, "")`);
  const waitFor = async (expr) => {
    for (let i = 0; i < 40; i++) { if (await ev(expr)) return true; await new Promise((r) => setTimeout(r, 50)); }
    return false;
  };
  // Initial state: whitespace-only <p><sub> is Footer; Appendix after Made is non-Team and outside Footer.
  assert.equal(await fam("#live-sub"), "T3X Footer");
  assert.equal(await fam('[data-k="l1-second-td"]'), "T3X Tables");
  assert.equal(await fam('[data-k="l1-second-p"]'), "T3X Main");
  assert.equal(await fam('[data-k="l1-second-heading"]'), "T3X Heading");
  assert.equal(await fam("#l1-sub"), "Arial");
  // In-place characterData edit turns whitespace-padded <sub> into "Water is H2O." -> loses data-t3x-footer-sub, takes Replies/Arial.
  await ev(`{ const p = document.getElementById("live-p"); p.firstChild.data = "Water is H"; p.lastChild.data = "O."; } 1`);
  assert.ok(await waitFor(`!document.getElementById("live-p").hasAttribute("data-t3x-footer-sub")`), "sub marker cleared after characterData edit");
  assert.equal(await fam("#live-p"), "T3X Main");
  assert.equal(await fam("#live-sub"), "Arial");
  // Editing text nodes back to whitespace restores data-t3x-footer-sub and Footer on <sub>.
  await ev(`{ const p = document.getElementById("live-p"); p.firstChild.data = " "; p.lastChild.data = " "; } 1`);
  assert.ok(await waitFor(`document.getElementById("live-p").getAttribute("data-t3x-footer-sub") === "1"`), "sub marker restored when text reverts to whitespace");
  assert.equal(await fam("#live-sub"), "T3X Footer");
  // Bare closing <sub> directly inside .chat-markdown starts in Footer and reverts to Arial on in-place text edits.
  const bareReadings = await ev(`(async () => {
    const p = document.getElementById("live-p"), sub = document.getElementById("live-sub");
    const start = document.createTextNode(" "), end = document.createTextNode(" ");
    p.replaceWith(start, sub, end);
    await new Promise((r) => requestAnimationFrame(r));
    const famNow = () => getComputedStyle(sub).fontFamily.split(",")[0].trim().replace(/^["']|["']$/g, "");
    const closing = famNow();
    start.data = "Water is H"; end.data = "O.";
    await new Promise((r) => requestAnimationFrame(r));
    return [closing, famNow()];
  })()`);
  assert.deepEqual(bareReadings, ["T3X Footer", "Arial"], "bare closing <sub> starts in Footer and switches to native on inline text edit");
  // Bare inline isotope notation (<sub>6</sub><sup>14</sup>C) after the verdict card stays native (next sibling is inline <sup>).
  const isotopeBare = await ev(`(async () => {
    const sub = document.getElementById("live-sub");
    sub.previousSibling.data = "";
    sub.nextSibling.data = "";
    sub.outerHTML = '<sub id="isotope-bare">6</sub><sup>14</sup>C';
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    return getComputedStyle(document.getElementById("isotope-bare")).fontFamily.split(",")[0].trim().replace(/^["']|["']$/g, "");
  })()`);
  assert.equal(isotopeBare, "Arial", "bare <sub> followed by inline <sup> stays native");
  // Standalone closing <sub> lines with a trailing <br> keep T3X Footer across 0, 1, and 2 folds (bare and <p>-wrapped),
  // while inline text or inline elements after <br> stay native Arial (and <p> keeps T3X Main).
  const brResults = await ev(`(async () => {
    const made = ${JSON.stringify(fold("br-made", '<span itemprop="made">Made so far</span> · 1 item'))};
    const team = ${JSON.stringify(fold("br-team", "Team · Neon"))};
    const c = ${JSON.stringify(card("br"))};
    const famOf = (sel) => getComputedStyle(document.querySelector(sel)).fontFamily.split(",")[0].trim().replace(/^["']|["']$/g, "");
    const stage = document.createElement("div");
    document.body.append(stage);
    const clean = [];
    for (const folds of [0, 1, 2]) {
      const pre = '<div data-message-role="assistant"><div class="chat-markdown"><hr>' + c + (folds >= 1 ? made : "") + (folds >= 2 ? team : "");
      for (const wrapped of [false, true]) {
        const id = "br-" + folds + "-" + Number(wrapped);
        const inner = '<sub id="' + id + '">Usage: 1 min · <a id="' + id + '-a" href="https://example.com">x</a> · <code id="' + id + '-c">k=1</code></sub><br>';
        const html = pre + (wrapped ? "<p>" + inner + "</p>" : inner) + "<p>Next paragraph</p></div></div>";
        stage.insertAdjacentHTML("beforeend", html);
      }
    }
    stage.insertAdjacentHTML("beforeend",
      '<div data-message-role="assistant"><div class="chat-markdown"><hr>' + c + '<p id="br-live-p"><sub id="br-live-sub">Usage: 1 min</sub><br> </p></div></div>' +
      '<div data-message-role="assistant"><div class="chat-markdown"><hr>' + c + '<p id="br-bad-p"><sub id="br-bad-psub">Usage: 1 min</sub><br>More prose</p></div></div>' +
      '<div data-message-role="assistant"><div class="chat-markdown"><hr>' + c + '<sub id="br-bad-bare">Usage: 1 min</sub><br>More prose<p>Next</p></div></div>' +
      '<div data-message-role="assistant"><div class="chat-markdown"><hr>' + c + '<p><sub id="br-bad-sup">6</sub><br><sup>14</sup>C</p></div></div>' +
      '<div data-message-role="assistant"><div class="chat-markdown"><hr>' + c + '<sub id="br-bad-baresup">6</sub><br><sup>14</sup>C</div></div>');
    await new Promise((r) => requestAnimationFrame(r));
    for (const folds of [0, 1, 2]) {
      for (const wrapped of [false, true]) {
        const id = "br-" + folds + "-" + Number(wrapped);
        clean.push([id, famOf("#" + id), famOf("#" + id + "-a"), famOf("#" + id + "-c")]);
      }
    }
    const liveInitial = famOf("#br-live-sub");
    const liveP = document.getElementById("br-live-p");
    liveP.lastChild.data = "More prose";
    await new Promise((r) => requestAnimationFrame(r));
    const liveEdited = [famOf("#br-live-p"), famOf("#br-live-sub")];
    liveP.lastChild.data = " ";
    await new Promise((r) => requestAnimationFrame(r));
    const liveRestored = famOf("#br-live-sub");
    const out = {
      clean,
      liveInitial,
      liveEdited,
      liveRestored,
      badP: famOf("#br-bad-p"),
      badPSub: famOf("#br-bad-psub"),
      badBare: famOf("#br-bad-bare"),
      badSup: famOf("#br-bad-sup"),
      badBareSup: famOf("#br-bad-baresup"),
    };
    stage.remove();
    await new Promise((r) => requestAnimationFrame(r));
    return out;
  })()`);
  assert.deepEqual(brResults.clean, brResults.clean.map(([id]) => [id, "T3X Footer", "Arial", "Menlo"]), "closing <sub> with trailing <br> takes Footer font and keeps exclusions across 0/1/2 folds");
  assert.equal(brResults.liveInitial, "T3X Footer", "<p><sub><br>whitespace starts in Footer");
  assert.deepEqual(brResults.liveEdited, ["T3X Main", "Arial"], "editing trailing text after <br> switches <p> to Replies and <sub> to native");
  assert.equal(brResults.liveRestored, "T3X Footer", "reverting trailing text after <br> to whitespace restores Footer");
  assert.equal(brResults.badP, "T3X Main", "<p> holding <sub><br>prose keeps Replies font");
  assert.equal(brResults.badPSub, "Arial", "<sub> inside <p> before <br>prose stays native");
  assert.equal(brResults.badBare, "Arial", "bare <sub> before <br>prose stays native");
  assert.equal(brResults.badSup, "Arial", "<sub> inside <p> before <br><sup> stays native");
  assert.equal(brResults.badBareSup, "Arial", "bare <sub> before <br><sup> stays native");
  // Intervening ordinary text node directly inside .chat-markdown terminates the footer before Made, Team, or closing <sub>.
  const interveningResults = await ev(`(async () => {
    const made = ${JSON.stringify(fold("iv-made", '<span itemprop="made">Made so far</span> · 1 item'))};
    const team = ${JSON.stringify(fold("iv-team", '<span><strong>Team</strong> · <em>Report</em></span>'))};
    const c = ${JSON.stringify(card("iv"))};
    const famOf = (sel) => getComputedStyle(document.querySelector(sel)).fontFamily.split(",")[0].trim().replace(/^["']|["']$/g, "");
    const stage = document.createElement("div");
    stage.innerHTML =
      '<div data-message-role="assistant"><div class="chat-markdown" id="iv-m1"><hr>' + c + made + team + '<p id="iv-p1"><sub id="iv-s1">Usage: 1 min</sub></p></div></div>' +
      '<div data-message-role="assistant"><div class="chat-markdown" id="iv-m2"><hr>' + c + '<p id="iv-p2"><sub id="iv-s2">Reference 4</sub></p></div></div>';
    document.body.append(stage);
    await new Promise((r) => requestAnimationFrame(r));
    const before = [famOf('[data-k="iv-made-heading"]'), famOf('[data-k="iv-team-heading"]'), famOf("#iv-s1"), famOf("#iv-s2")];
    // Insert text before Team fold: Made stays Footer; Team and trailing <sub> leave Footer.
    const teamEl = stage.querySelector('[data-k="iv-team-heading"]').closest('[data-markdown-details]').parentElement;
    const tTeam = document.createTextNode("Intervening prose before Team.");
    teamEl.before(tTeam);
    const p2 = document.getElementById("iv-p2");
    const tSub = document.createTextNode("Separate ordinary reply prose.");
    p2.before(tSub);
    await new Promise((r) => requestAnimationFrame(r));
    const afterTeamAndSub = [famOf('[data-k="iv-made-heading"]'), famOf('[data-k="iv-team-heading"]'), famOf("#iv-s1"), famOf("#iv-p2"), famOf("#iv-s2")];
    // Insert text before Made fold: Made also leaves Footer.
    const madeEl = stage.querySelector('[data-k="iv-made-heading"]').closest('[data-markdown-details]').parentElement;
    const tMade = document.createTextNode("Intervening prose before Made.");
    madeEl.before(tMade);
    await new Promise((r) => requestAnimationFrame(r));
    const afterMade = [famOf('[data-k="iv-made-heading"]'), famOf('[data-k="iv-made-td"]'), famOf('[data-k="iv-team-heading"]'), famOf("#iv-s1")];
    // Mutating all intervening text nodes back to whitespace restores the full footer chain.
    tMade.data = " "; tTeam.data = " "; tSub.data = " ";
    await new Promise((r) => requestAnimationFrame(r));
    const restored = [famOf('[data-k="iv-made-heading"]'), famOf('[data-k="iv-team-heading"]'), famOf("#iv-s1"), famOf("#iv-s2")];
    stage.remove();
    await new Promise((r) => requestAnimationFrame(r));
    return { before, afterTeamAndSub, afterMade, restored };
  })()`);
  assert.deepEqual(interveningResults.before, ["T3X Footer", "T3X Footer", "T3X Footer", "T3X Footer"], "full footer chain starts in Footer");
  assert.deepEqual(interveningResults.afterTeamAndSub, ["T3X Footer", "T3X Heading", "Arial", "T3X Main", "Arial"], "intervening text stops footer before Team fold and before <p><sub>");
  assert.deepEqual(interveningResults.afterMade, ["T3X Heading", "T3X Tables", "T3X Heading", "Arial"], "intervening text before Made fold stops footer before Made");
  assert.deepEqual(interveningResults.restored, ["T3X Footer", "T3X Footer", "T3X Footer", "T3X Footer"], "clearing intervening text back to whitespace restores footer");
  // Headings wrapped inside controls, links, file links, or code — and elements that are themselves controls/editable —
  // inside a footer fold keep their enclosing or native font while ordinary fold headings/prose keep Footer.
  const wrappedHeadings = await ev(`(async () => {
    const made = ${JSON.stringify(fold("wh-made", '<span itemprop="made">Made so far</span> · 1 item'))};
    const c = ${JSON.stringify(card("wh"))};
    const famOf = (sel) => getComputedStyle(document.querySelector(sel)).fontFamily.split(",")[0].trim().replace(/^["']|["']$/g, "");
    const stage = document.createElement("div");
    stage.innerHTML = '<div data-message-role="assistant"><div class="chat-markdown"><hr>' + c + made + '<p contenteditable="true"><sub id="wh-ed-sub">Editable sub</sub></p></div></div>';
    stage.querySelector("[data-markdown-details-content]").insertAdjacentHTML("afterbegin",
      '<h3 role="button" tabindex="0" id="wh-btn-h">Expand</h3>' +
      '<p contenteditable="true" id="wh-ed-p">Editable</p>' +
      '<ul><li role="menuitem" id="wh-mi">Action</li></ul>' +
      '<details><summary id="wh-sum"><h3 id="wh-sum-h">Control heading</h3></summary><p id="wh-det-p">Details prose</p></details>' +
      '<a id="wh-a" href="#x"><h3 id="wh-a-h">Link heading</h3></a>' +
      '<a id="wh-path" class="chat-markdown-file-link" href="#f"><h4 id="wh-path-h">Path heading</h4></a>' +
      '<pre id="wh-pre"><h5 id="wh-code-h">Code heading</h5></pre>' +
      '<h2 id="wh-outer-h"><a id="wh-inner-a" href="#x">Heading with link</a></h2>');
    stage.querySelector("tbody tr").insertAdjacentHTML("beforeend", '<td role="button" id="wh-td-btn">Cell btn</td>');
    document.body.append(stage);
    document.documentElement.setAttribute("data-t3x-flinks", "");
    document.documentElement.setAttribute("data-t3x-fpaths", "");
    await new Promise((r) => requestAnimationFrame(r));
    const on = {
      btnH: famOf("#wh-btn-h"), edP: famOf("#wh-ed-p"), mi: famOf("#wh-mi"), tdBtn: famOf("#wh-td-btn"), edSub: famOf("#wh-ed-sub"),
      sum: famOf("#wh-sum"), sumH: famOf("#wh-sum-h"), detP: famOf("#wh-det-p"),
      a: famOf("#wh-a"), aH: famOf("#wh-a-h"),
      path: famOf("#wh-path"), pathH: famOf("#wh-path-h"),
      pre: famOf("#wh-pre"), codeH: famOf("#wh-code-h"),
      outerH: famOf("#wh-outer-h"), innerA: famOf("#wh-inner-a"),
    };
    document.documentElement.removeAttribute("data-t3x-flinks");
    document.documentElement.removeAttribute("data-t3x-fpaths");
    await new Promise((r) => requestAnimationFrame(r));
    const off = { aH: famOf("#wh-a-h"), pathH: famOf("#wh-path-h"), innerA: famOf("#wh-inner-a") };
    stage.remove();
    await new Promise((r) => requestAnimationFrame(r));
    return { on, off };
  })()`);
  assert.deepEqual(wrappedHeadings.on, {
    btnH: "Arial", edP: "Arial", mi: "Arial", tdBtn: "Arial", edSub: "Arial",
    sum: "Arial", sumH: "Arial", detP: "T3X Footer",
    a: "T3X Links", aH: "T3X Links",
    path: "T3X Paths", pathH: "T3X Paths",
    pre: "Menlo", codeH: "Menlo",
    outerH: "T3X Footer", innerA: "T3X Links",
  }, "self-protected and wrapped footer elements keep native/enclosing font while ordinary fold headings/prose keep Footer");
  assert.deepEqual(wrappedHeadings.off, { aH: "Arial", pathH: "Arial", innerA: "Arial" }, "link/path headings stay native when Links/Paths fonts are off");
  // Direct prose inside a recognized fold's content wrapper takes Footer (keeping inline controls/links/code excluded),
  // and a bare closing <sub> before HTML5 block elements like <address> stays in Footer while <sub>2</sub><i>p</i> stays native.
  const directAndBlock = await ev(`(async () => {
    const team = ${JSON.stringify(fold("dp-team", "Team"))};
    const c = ${JSON.stringify(card("dp"))};
    const famOf = (sel) => getComputedStyle(document.querySelector(sel)).fontFamily.split(",")[0].trim().replace(/^["']|["']$/g, "");
    const stage = document.createElement("div");
    stage.innerHTML =
      '<div data-message-role="assistant"><div class="chat-markdown"><hr>' + c + team + '</div></div>' +
      '<div data-message-role="assistant"><div class="chat-markdown"><hr>' + c + '<sub id="dp-addr-sub">3 tokens</sub><br><address>Editorial office</address></div></div>' +
      '<div data-message-role="assistant"><div class="chat-markdown"><hr>' + c + '<sub id="dp-chem-sub">2</sub><i>p</i> orbital</div></div>';
    stage.querySelector("[data-markdown-details-content]").innerHTML =
      'Reviewed by <strong id="dp-strong">Sol</strong> · <a id="dp-link" href="#x">link</a> · <code id="dp-code">x=1</code> · <button id="dp-btn" type="button">Go</button>';
    document.body.append(stage);
    await new Promise((r) => requestAnimationFrame(r));
    const out = {
      strong: famOf("#dp-strong"), link: famOf("#dp-link"), code: famOf("#dp-code"), btn: famOf("#dp-btn"),
      addrSub: famOf("#dp-addr-sub"), chemSub: famOf("#dp-chem-sub"),
    };
    stage.remove();
    await new Promise((r) => requestAnimationFrame(r));
    return out;
  })()`);
  assert.deepEqual(directAndBlock, {
    strong: "T3X Footer", link: "Arial", code: "Menlo", btn: "Arial",
    addrSub: "T3X Footer", chemSub: "Arial",
  }, "direct fold prose takes Footer with exclusions preserved; bare <sub> before <address> stays Footer while <sub>2</sub><i>p</i> stays native");
  // In-place characterData edit on second fold summary ("Appendix" -> "Team · Neon") moves fold (including headings) and trailing <sub> into Footer.
  await ev(`document.querySelectorAll("[data-markdown-details-summary]")[1].querySelector("span").firstChild.data = "Team · Neon"; 1`);
  assert.ok(await waitFor(`document.querySelectorAll("[data-t3x-footer-team-fold]").length === 1`), "team-fold marker set when summary becomes Team");
  assert.equal(await fam('[data-k="l1-second-td"]'), "T3X Footer");
  assert.equal(await fam('[data-k="l1-second-heading"]'), "T3X Footer");
  assert.equal(await fam("#l1-sub"), "T3X Footer");
  // Editing summary to Team-prefixed ordinary titles ("Team planning appendix", "Team-building notes") and "Appendix" clears data-t3x-footer-team-fold.
  for (const title of ["Team planning appendix", "Team-building notes", "Appendix"]) {
    await ev(`document.querySelectorAll("[data-markdown-details-summary]")[1].querySelector("span").firstChild.data = ${JSON.stringify(title)}; 1`);
    assert.ok(await waitFor(`document.querySelectorAll("[data-t3x-footer-team-fold]").length === 0`), `team-fold marker cleared when summary becomes ${title}`);
    assert.equal(await fam('[data-k="l1-second-td"]'), "T3X Tables", `${title}: table keeps Tables font`);
    assert.equal(await fam('[data-k="l1-second-p"]'), "T3X Main", `${title}: prose keeps Replies font`);
    assert.equal(await fam('[data-k="l1-second-heading"]'), "T3X Heading", `${title}: heading keeps Headings font`);
    assert.equal(await fam("#l1-sub"), "Arial", `${title}: trailing sub stays outside Footer`);
  }
  // Streamed Appendix replacement stays in Replies on first painted frame and after settling.
  const firstPaint = await ev(`(async () => {
    const orig = document.querySelectorAll("[data-markdown-details]")[1].parentElement;
    orig.outerHTML = orig.outerHTML;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    return getComputedStyle(document.querySelector('[data-k="l1-second-p"]')).fontFamily.split(",")[0].trim().replace(/^["']|["']$/g, "");
  })()`);
  assert.equal(firstPaint, "T3X Main", "streamed Appendix never flashes Footer on first paint");
  assert.equal(await fam('[data-k="l1-second-p"]'), "T3X Main", "streamed Appendix settles in Replies");
  // Removing Made leaves Appendix immediately after the verdict card; it stays outside Footer too.
  await ev(`document.querySelectorAll("[data-markdown-details]")[0].parentElement.remove(); 1`);
  assert.ok(await waitFor(`document.querySelectorAll("[data-t3x-footer-team-fold]").length === 0`), "first-fold Appendix stays unmarked");
  assert.equal(await fam('[data-k="l1-second-p"]'), "T3X Main");
  assert.equal(await fam('[data-k="l1-second-td"]'), "T3X Tables");
  assert.equal(await fam('[data-k="l1-second-heading"]'), "T3X Heading");
  assert.equal(await fam("#l1-sub"), "Arial");
  // Adding itemprop="settle-yes" or class="chat-markdown-table-container" onto mounted wrappers keeps adjacent Appendix in Replies on first paint.
  const attrFirstPaint = await ev(`(async () => {
    document.body.insertAdjacentHTML("afterbegin", '<div data-message-role="assistant"><div class="chat-markdown"><hr><div id="cls-wrap"><table><thead><tr><th><span id="attr-verdict">Settle</span></th><th>Reason</th><th>Status</th></tr></thead></table></div><div><div data-markdown-details><button data-markdown-details-summary>Appendix</button><div data-markdown-details-content><p id="attr-appendix">Ordinary prose</p></div></div></div></div></div>');
    await new Promise((r) => requestAnimationFrame(() => {
      document.getElementById("attr-verdict").setAttribute("itemprop", "settle-yes");
      document.getElementById("cls-wrap").classList.add("chat-markdown-table-container");
      requestAnimationFrame(r);
    }));
    return getComputedStyle(document.getElementById("attr-appendix")).fontFamily.split(",")[0].trim().replace(/^["']|["']$/g, "");
  })()`);
  assert.equal(attrFirstPaint, "T3X Main", "itemprop and class verdict mutations never flash Footer on first paint");
  // Re-mark a Team fold and mount a Made fold before teardown so teardown proves all four attributes clear.
  await ev(`document.querySelectorAll("[data-markdown-details-summary]")[1].querySelector("span").firstChild.data = "Team · Neon";
    document.body.insertAdjacentHTML("beforeend", '<div data-message-role="assistant"><div class="chat-markdown"><hr>' + ${JSON.stringify(card("td"))} + ${JSON.stringify(fold("td-made", '<span itemprop="made">Made so far</span> · 1 item'))} + '</div></div>'); 1`);
  assert.ok(await waitFor(`document.querySelectorAll("[data-t3x-footer-team-fold]").length === 1 && document.querySelectorAll("[data-t3x-footer-made-fold]").length === 1`), "team-fold and made-fold set before teardown");
  await ev(`window.t3xTeardown(); 1`);
  assert.equal(await ev(`document.documentElement.hasAttribute("data-t3x-footer-managed")`), false, "teardown clears data-t3x-footer-managed");
  assert.equal(await ev(`document.querySelectorAll("[data-t3x-footer-made-fold]").length`), 0, "teardown clears data-t3x-footer-made-fold");
  assert.equal(await ev(`document.querySelectorAll("[data-t3x-footer-team-fold]").length`), 0, "teardown clears data-t3x-footer-team-fold");
  assert.equal(await ev(`document.querySelectorAll("[data-t3x-footer-sub]").length`), 0, "teardown clears data-t3x-footer-sub");
});
