// Real headless-Chrome test reproducing Andy's EXACT live T3 Code Nightly setup:
//   - Theme: Orange Dusk (#DCA66F sidebar, #1F1308 text, --info #042F5E, --success #043A1C, --warning #521700)
//   - Width: 280px, compactThreads: false, inlineIcon: false, tighter: true, marker: "outline"
//   - resultGroups: true, sectionOrder: ["needs-input","dont-settle","other","safe-to-settle","read-first","working","snoozed","settled"]
//   - 2-row cards (layout.bottom = [], lab icon on row 2 right of title) — untouched!
//   - Thread-group outline rows (active/read, working, snoozed, settled) + folder-multiline + kept-line card
//     + multi-spacer lone lab rows + mixed [subagents, agents] row staying 2 lines!
//   - C1 combined flow:
//     1. Stationary book button at fixed right X (identical at rest & hover, zero displacement)
//     2. 500ms hover tooltip delay on Read first rows (fast hover does not pop tooltip)
//     3. One click on either Done control sends the exact reply, without a second action.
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

const lum = ([r, g, b]) => [r, g, b].map((v) => {
  v /= 255;
  return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}).reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0);
const cr = (a, b) => { const l1 = lum(a), l2 = lum(b); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };

const LAB_SVG = `<svg viewBox="0 0 12 12" width="12" height="12" class="opacity-60"><circle cx="6" cy="6" r="5" fill="#3B220B"/></svg>`;
const SPIN_SVG = `<svg viewBox="0 0 12 12" width="12" height="12"><circle cx="6" cy="6" r="4" stroke="currentColor" fill="none" stroke-width="1.6"/></svg>`;
const BELL_SVG = `<svg viewBox="0 0 12 12" width="12" height="12"><path d="M6 2a3 3 0 0 1 3 3v2l1 1.5H2L3 7V5a3 3 0 0 1 3-3z" fill="currentColor"/></svg>`;

const LONE_LAB = `<div class="mt-0.5 flex min-h-4 min-w-0 items-center gap-1.5 overflow-x-clip text-xs muted"><span aria-hidden="true" class="pointer-events-none inline-flex shrink-0 items-center gap-1"><span class="inline-flex shrink-0 items-center">${LAB_SVG}</span></span></div>`;
const MULTI_SPACER_LAB = `<div class="mt-0.5 flex min-h-4 min-w-0 items-center gap-1.5 overflow-x-clip text-xs muted"><span class="min-w-0 flex-1"></span><span class="min-w-0 flex-1"></span><span aria-hidden="true" class="pointer-events-none inline-flex shrink-0 items-center gap-1"><span class="inline-flex shrink-0 items-center">${LAB_SVG}</span></span><span class="min-w-0 flex-1"></span></div>`;
const SUBAGENTS_AND_LAB = `<div class="mt-0.5 flex min-h-4 min-w-0 items-center gap-1.5 overflow-x-clip text-xs muted"><span role="img" aria-label="2 subagents running" class="inline-flex shrink-0 items-center gap-1 text-xs">2</span><span aria-hidden="true" class="pointer-events-none inline-flex shrink-0 items-center gap-1"><span class="inline-flex shrink-0 items-center">${LAB_SVG}</span></span></div>`;

const SETTLE_SVG = `<svg viewBox="0 0 14 14" width="14" height="14" style="width:14px;height:14px;flex:none"><circle cx="7" cy="7" r="5" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>`;
const SNOOZE_SVG = `<svg viewBox="0 0 12 12" width="12" height="12" style="width:12px;height:12px;flex:none"><circle cx="6" cy="6" r="4" fill="none" stroke="currentColor"/></svg>`;

// Andy's exact 2-row card (bottom: [], agents on row 2 right of title)
const twoRowCard = (id, section, parent, proj, title, restHtml, active = false) => `
  <li data-thread-item="env-local-1:${id}" data-sidebar-section="${section}" class="list-none py-0.5">
    <div role="button" tabindex="0" data-sidebar-row="env-local-1:${id}" data-sidebar-parent="${parent}" data-testid="sidebar-row-card"${active ? ' aria-current="page"' : ""} class="card-row">
      <div class="relative z-10 card-inner">
        <div class="flex min-w-0 gap-1.5 h-5 items-center">
          <div class="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-clip">
            <span class="size-4 shrink-0 picon"></span>
            <span class="truncate text-xs muted">${proj}</span>
          </div>
          <span class="group/sidebar-status-slot relative ml-auto flex h-5 shrink-0 items-stretch justify-end text-xs">
            <span class="rest-slot flex items-center self-center tabular-nums muted">${restHtml}</span>
            <span class="hover-acts"><button type="button" aria-label="Snooze thread" style="padding:0 6px">${SNOOZE_SVG}</button><button type="button" aria-label="Settle thread" style="display:inline-flex;align-items:center;gap:4px;padding:0 6px" onclick="window.__SETTLED_CLICKS.push('${id}')">${SETTLE_SVG}Settle</button></span>
          </span>
        </div>
        <div class="mt-1 flex min-w-0 gap-1.5 overflow-hidden min-h-5 items-start">
          <span class="min-w-0 text-start text-sm grow-title">${title}</span>
          <span aria-hidden="true" class="pointer-events-none inline-flex shrink-0 items-center gap-1"><span class="inline-flex shrink-0 items-center">${LAB_SVG}</span></span>
        </div>
      </div>
    </div>
  </li>`;

// Kept-line 3-row card (for non-Andy layouts where bottom row has only lab icon)
const keptLineCard = (id, proj, title) => `
  <li data-thread-item="env-local-1:${id}" data-sidebar-section="active" class="list-none py-0.5">
    <div role="button" tabindex="0" data-sidebar-row="env-local-1:${id}" data-sidebar-parent="active" data-testid="sidebar-row-card" class="card-row">
      <div class="relative z-10 card-inner">
        <div class="flex min-w-0 gap-1.5 h-5 items-center">
          <div class="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-clip">
            <span class="size-4 shrink-0 picon"></span>
            <span class="truncate text-xs muted">${proj}</span>
          </div>
          <span class="group/sidebar-status-slot relative ml-auto flex h-5 shrink-0 items-stretch justify-end text-xs">
            <span class="rest-slot flex items-center self-center tabular-nums muted">1h</span>
            <span class="hover-acts"><button type="button" aria-label="Settle thread" onclick="window.__SETTLED_CLICKS.push('${id}')">Settle</button></span>
          </span>
        </div>
        <div class="mt-1 flex min-w-0 gap-1.5 overflow-hidden h-5 items-center">
          <span class="min-w-0 text-start text-sm grow-title">${title}</span>
        </div>
        ${MULTI_SPACER_LAB}
      </div>
    </div>
  </li>`;

const groupHdr = (key, name) => `
  <li class="group/thread-group relative flex h-9 shrink-0 list-none items-center pt-1">
    <button type="button" data-sidebar-row="${key}" aria-expanded="true" class="grp-btn">
      <span class="chev">▾</span><span class="min-w-0 flex-1 truncate">${name}</span>
    </button>
  </li>`;

const outlineRow = (id, section, groupKey, title, restHtml, row2Html) => `
  <li data-thread-item="env-local-1:${id}" data-sidebar-section="${section}" class="list-none ps-5 relative">
    <div role="button" tabindex="0" data-sidebar-row="env-local-1:${id}" data-sidebar-parent="${groupKey}" data-testid="sidebar-row-outline" class="outline-row">
      <div class="flex h-6 min-w-0 items-center gap-2.5">
        <span class="size-4 shrink-0 picon"></span>
        <span class="min-w-0 text-start text-sm truncate grow-title">${title}</span>
        <span class="flex max-w-[40%] min-w-0 items-center gap-1.5"></span>
        <span class="relative ml-auto flex h-6 shrink-0 items-center justify-end">
          <span class="rest-slot inline-flex justify-end tabular-nums muted">${restHtml}</span>
          <span class="hover-acts"><button type="button" aria-label="Snooze thread" style="padding:0 6px">${SNOOZE_SVG}</button><button type="button" aria-label="Settle thread" style="display:inline-flex;align-items:center;padding:0 6px" onclick="window.__SETTLED_CLICKS.push('${id}')">${SETTLE_SVG}</button></span>
        </span>
      </div>
      ${row2Html}
    </div>
  </li>`;

const folderMultilineRow = (id, title, row2Html) => `
  <li data-thread-item="env-local-1:${id}" data-sidebar-section="active" class="list-none relative">
    <div role="button" tabindex="0" data-sidebar-row="env-local-1:${id}" data-sidebar-parent="folder:p1" data-testid="sidebar-row-folder" class="outline-row" style="padding-left:36px">
      <div class="flex h-6 min-w-0 items-center gap-2.5">
        <span class="min-w-0 text-start text-sm truncate grow-title">${title}</span>
        <span class="relative ml-auto flex h-6 shrink-0 items-center justify-end">
          <span class="rest-slot inline-flex justify-end tabular-nums muted">2h</span>
          <span class="hover-acts"><button type="button" aria-label="Snooze thread" style="padding:0 6px">${SNOOZE_SVG}</button><button type="button" aria-label="Settle thread" style="display:inline-flex;align-items:center;padding:0 6px" onclick="window.__SETTLED_CLICKS.push('${id}')">${SETTLE_SVG}</button></span>
        </span>
      </div>
      ${row2Html}
    </div>
  </li>`;

const PAGE = `<!doctype html><html class="dark"><head><meta charset="utf-8"><style>
:root, :root.dark {
  --sidebar: #DCA66F; --sidebar-foreground: #1F1308; --sidebar-muted-foreground: #3B220B;
  --sidebar-row-hover: #E6B37D; --sidebar-row-active: #EEBE8C; --sidebar-row-selected: #F2C697;
  --foreground: #1F1308; --background: #EAB984; --popover: #F9D5AE; --popover-foreground: #1F1308;
  --border: #C28B56; --warning: #521700; --warning-foreground: #FFF4E6;
  --success: #043A1C; --success-foreground: #F0FFF6; --info: #042F5E; --info-foreground: #EFF8FF;
  --destructive: #6E090C; --destructive-foreground: #FFF4F4; --ring: #8A3300;
  --font-sans: -apple-system, BlinkMacSystemFont, system-ui, sans-serif;
}
* { box-sizing: border-box; }
body { margin: 0; font: 14px var(--font-sans); background: var(--background); color: var(--foreground); display: flex; }
#vp { width: 280px; height: 900px; overflow-y: auto; background: var(--sidebar); padding: 8px; flex: none; }
#main { flex: 1; padding: 10px; }
header[data-chat-header] { display: flex; align-items: center; justify-content: space-between; background: #D8A26B; padding: 6px 10px; border-radius: 8px; }
[data-workspace-titlebar-controls] > div { display: flex; align-items: center; gap: 6px; }
ul { list-style: none; margin: 0; padding: 0; }
.ps-5 { padding-left: 20px; } .relative { position: relative; } .z-10 { z-index: 10; }
.flex { display: flex; } .inline-flex { display: inline-flex; }
.h-5 { height: 20px; } .h-6 { height: 24px; } .h-9 { height: 36px; } .min-h-4 { min-height: 16px; } .min-h-5 { min-height: 20px; }
.min-w-0 { min-width: 0; } .flex-1 { flex: 1; } .shrink-0 { flex-shrink: 0; }
.items-center { align-items: center; } .items-start { align-items: flex-start; } .items-stretch { align-items: stretch; } .self-center { align-self: center; }
.justify-end { justify-content: flex-end; } .ml-auto { margin-left: auto; } .mt-0\\.5 { margin-top: 2px; } .mt-1 { margin-top: 4px; }
.py-0\\.5 { padding-block: 2px; } .gap-1 { gap: 4px; } .gap-1\\.5 { gap: 6px; } .gap-2\\.5 { gap: 10px; }
.overflow-x-clip { overflow-x: clip; } .overflow-hidden { overflow: hidden; }
.truncate { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.text-xs { font-size: 12px; } .text-sm { font-size: 14px; } .tabular-nums { font-variant-numeric: tabular-nums; }
.muted { color: var(--sidebar-muted-foreground); }
.size-4 { width: 16px; height: 16px; display: inline-block; background: #7D2C00; border-radius: 4px; }
.grow-title { min-width: 48px; flex: 100 1 0%; }
.grp-btn { display: flex; align-items: center; gap: 6px; width: 100%; height: 32px; background: transparent; color: var(--sidebar-foreground); border: 0; padding: 0 8px; text-align: left; }
.card-row { position: relative; border-radius: 6px; }
.card-inner { padding: 6px 10px; }
.outline-row { position: relative; display: flex; flex-direction: column; justify-content: center; padding: 6px 10px 6px 12px; border-radius: 6px; }
.hover-acts { position: absolute; right: 0; top: 0; bottom: 0; opacity: 0; display: inline-flex; align-items: center; pointer-events: none; }
.hover-acts button { font-size: 11px; padding: 2px 6px; }
.shelf-hdr { height: 28px; display: flex; align-items: center; }
.shelf-toggle { width: 100%; height: 28px; background: transparent; color: var(--sidebar-foreground); border: 0; text-align: left; }
</style><link rel="stylesheet" href="/extras.css"></head><body>
<div id="vp" data-slot="scroll-area-viewport">
  <div data-slot="sidebar-content">
    <ul id="list">
      <li data-testid="sidebar-active-placeholder"></li>
      ${twoRowCard("safe-1", "active", "active", "imdb-explorer", "Existing safe thread", "2h")}
      ${twoRowCard("safe-pin", "active", "active", "movie-companions", "Pinned safe thread", "3h")}
      ${twoRowCard("read-open", "active", "active", "movie-companions", "Currently open read thread", "14m", true)}
      ${twoRowCard("read-2", "active", "active", "t3-side-panel-addons", "Second read card", "22m")}
      ${keptLineCard("kept-3", "ai-model-frontier", "Kept-line card with lone lab")}
      ${groupHdr("group:active:g1", "Tailnet tab movie batch")}
      ${outlineRow("g-read", "active", "group:active:g1", "May (2002) companion", "", LONE_LAB)}
      ${outlineRow("g-safe-blk", "active", "group:active:g1", "Darkman (1990) ready", "", MULTI_SPACER_LAB)}
      ${outlineRow("g-subagents", "active", "group:active:g1", "Running 2 helpers stays 2 rows", "", SUBAGENTS_AND_LAB)}
      <li data-testid="sidebar-working-header" class="shelf-hdr"><button type="button" data-sidebar-row="shelf:working" data-testid="sidebar-working-shelf-toggle" aria-expanded="true" class="shelf-toggle">Working</button></li>
      ${groupHdr("group:working:gw", "Working group")}
      ${outlineRow("gw-1", "working", "group:working:gw", "Podcast render", `<span class="inline-flex items-center gap-1">${SPIN_SVG}2m</span>`, LONE_LAB)}
      <li data-testid="sidebar-snoozed-header" class="shelf-hdr"><button type="button" data-sidebar-row="shelf:snoozed" data-testid="sidebar-snoozed-shelf-toggle" aria-expanded="true" class="shelf-toggle">Snoozed</button></li>
      ${groupHdr("group:snoozed:gsn", "Snoozed group")}
      ${outlineRow("gsn-1", "snoozed", "group:snoozed:gsn", "Toby Dammit", `<span class="inline-flex items-center gap-1">${BELL_SVG}6h</span>`, LONE_LAB)}
      <li data-testid="sidebar-settled-header" class="shelf-hdr"><button type="button" data-sidebar-row="shelf:settled" data-testid="sidebar-settled-shelf-toggle" aria-expanded="true" class="shelf-toggle">Settled</button></li>
      ${groupHdr("group:settled:gse", "Settled group")}
      ${outlineRow("gse-1", "settled", "group:settled:gse", "Vampyr draft", "", LONE_LAB)}
    </ul>
    <ul id="folder-test" style="margin-top:8px">
      ${folderMultilineRow("f-1", "Folder multiline lone lab", MULTI_SPACER_LAB)}
    </ul>
  </div>
</div>
<div id="main">
  <header data-chat-header>
    <div>Currently open read thread</div>
    <div data-workspace-titlebar-controls><div></div></div>
  </header>
</div>
<script>
  window.__SETTLED_CLICKS = [];
  location.hash = "#/env-local-1/read-open";
  localStorage.setItem("t3x:settings:v1", JSON.stringify({
    compactThreads: false,
    inlineIcon: false,
    tighter: true,
    marker: "outline",
    resultGroups: true,
    sectionOrder: ["needs-input", "dont-settle", "other", "safe-to-settle", "read-first", "working", "snoozed", "settled"],
    settleStates: true,
    needsYou: true,
    showLastMessageTime: true,
    workingHeader: true,
    snoozedHat: true,
    settledDone: true,
    fitSections: false,
    timeGaps: false
  }));
</script>
<script src="/extras.js"></script>
</body></html>`;

test("Real Orange Dusk setup: AL lone-lab collapse with inlineIcon=false + C1 stationary book, reading controls, group safety & AA contrast", { timeout: 60_000 }, async () => {
  const chromePath = newestHeadlessChrome();
  assert.ok(fs.existsSync(chromePath), `headless Chrome missing: ${chromePath}`);

  const now = Date.now();
  const holdRequests = [];
  let refusal = null;
  let failSnapshot = false;
  let releaseLeave;
  let checks = 0;
  const settleThreads = {
    "safe-1": { state: "read", onLeave:true, autoSettleAllowed: true, unread: false, pinned: false, replyId: "r-s1", reason: "Finished" },
    "safe-pin": { state: "hold", autoSettleAllowed: false, unread: false, pinned: true, replyId: "r-sp", reason: "Done & opened · pinned (won't auto-settle)" },
    "read-open": { state: "read", autoSettleAllowed: false, unread: true, pinned: false, replyId: "r-ro", reason: "Not opened since latest reply" },
    "read-2": { state: "read", autoSettleAllowed: false, unread: true, pinned: false, replyId: "r-r2", reason: "Not opened since latest reply" },
    "g-read": { state: "read", autoSettleAllowed: false, unread: true, pinned: false, groupId: "g1", replyId: "r-gr", reason: "Not opened since latest reply" },
    "g-safe-blk": { state: "hold", autoSettleAllowed: false, groupBlocked: true, groupBlockingCount: 1, unread: false, pinned: false, groupId: "g1", replyId: "r-gsb", reason: "Ready, waiting on 1 other thread in this group" },
  };

  const server = http.createServer((req, res) => {
    const u = new URL(req.url, "http://x");
    const name = u.pathname;
    const mime = { "/extras.css": "text/css", "/extras.js": "text/javascript" }[name];
    if (name === "/") { res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }); return res.end(PAGE); }
    if (name === "/read-hold" && refusal) {
      res.writeHead(refusal.status, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ ok: false, error: refusal.error }));
    }
    res.writeHead(200, { "Content-Type": `${mime || "application/json"}; charset=utf-8` });
    if (mime) return res.end(fs.readFileSync(path.join(SRC, "public", name.slice(1)), "utf8").replace('const BASE = "http://127.0.0.1:8793/";', 'const BASE = location.origin + "/";'));
    if (name === "/state") return res.end(JSON.stringify({ localEnvironmentId: "env-local-1" }));
    if (name === "/font-catalog") return res.end('{"families":[]}');
    if (name === "/needs") return res.end(JSON.stringify({ ok: true, asOf: now, threads: {} }));
    if (name === "/settle") {
      checks++;
      return res.end(JSON.stringify(failSnapshot
        ? {ok:false, error:"timeout", asOf:now-120000, threads:{}}
        : {ok:true, asOf:Date.now(), threads:settleThreads}));
    }
    if (name === "/thread-times") {
      const threads = {};
      for (const k of ["safe-1", "safe-pin", "read-open", "read-2", "kept-3", "g-read", "g-safe-blk", "g-subagents", "gw-1", "gsn-1", "gse-1", "f-1"]) {
        threads[k] = { at: now - 15 * 60_000 };
      }
      return res.end(JSON.stringify({ ok: true, asOf: now, localEnvironmentId: "env-local-1", threads }));
    }
    if (name === "/read-hold") {
      const tid = u.searchParams.get("thread");
      const act = u.searchParams.get("action");
      const rep = u.searchParams.get("reply");
      holdRequests.push({ tid, act, rep });
      if (act === "leave") {
        releaseLeave = () => res.end(JSON.stringify({ok:true,thread:settleThreads[tid]}));
        return;
      }
      if (act === "done" && settleThreads[tid]) {
        const cur = settleThreads[tid];
        settleThreads[tid] = {
          ...cur,
          state: "read",
          unread: false,
          holdAt: Date.now(),
          holdMode: "done",
          manualDoneReady: true,
          autoSettleAllowed: !cur.pinned && !cur.groupBlocked,
          reason: "Marked done reading · ready to settle",
        };
      }
      return res.end(JSON.stringify({ ok: true, threadId: tid, thread: settleThreads[tid], manual: act === "done" ? {[tid]:rep} : null }));
    }
    res.end("{}");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "t3x-real-c1-"));
  const chrome = spawn(chromePath, ["--headless", "--disable-gpu", "--window-size=1100,920", `--user-data-dir=${profile}`, "--remote-debugging-port=0", "about:blank"], { stdio: "ignore" });
  const timer = setTimeout(() => chrome.kill("SIGKILL"), 55_000);
  let ws;
  try {
    let wsUrl;
    for (let i = 0; i < 100 && !wsUrl; i++) {
      await new Promise((r) => setTimeout(r, 100));
      try {
        const [port] = fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n");
        wsUrl = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((p) => p.type === "page")?.webSocketDebuggerUrl;
      } catch {}
    }
    ws = new WebSocket(wsUrl);
    await new Promise((ok, fail) => { ws.addEventListener("open", ok, { once: true }); ws.addEventListener("error", fail, { once: true }); });
    let id = 0;
    const pending = new Map();
    ws.addEventListener("message", (e) => {
      const m = JSON.parse(e.data);
      if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    });
    const send = (method, params = {}) => new Promise((r) => { const n = ++id; pending.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
    const ev = async (expr) => {
      const m = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
      assert.ok(!m.result?.exceptionDetails, JSON.stringify(m.result?.exceptionDetails));
      return m.result?.result?.value;
    };

    await send("Runtime.enable");
    await send("Page.enable");
    await send("Page.navigate", { url: `http://127.0.0.1:${server.address().port}/` });

    const ready = await ev(`(async () => {
      for (let i = 0; i < 100; i++) {
        if (document.querySelector('[data-t3x="read-hdr"]:not([hidden])')) return "ready";
        await new Promise(r => setTimeout(r, 50));
      }
      return "timeout";
    })()`);
    assert.equal(ready, "ready");
    await new Promise((r) => setTimeout(r, 120));

    // 1. Verify AL lone-lab collapse runs EVEN WITH inlineIcon: false across ALL states (active, working, snoozed, settled, folder, kept-line card)
    const layoutCheck = await ev(`(() => {
      const box = (el) => { const r = el.getBoundingClientRect(); return { l: Math.round(r.left), r: Math.round(r.right), t: Math.round(r.top), b: Math.round(r.bottom), w: Math.round(r.width), h: Math.round(r.height) }; };
      const info = (tid) => {
        const li = document.querySelector('[data-thread-item="env-local-1:' + tid + '"]');
        const row = li.querySelector('[data-sidebar-row]');
        const picon = row.querySelector('.picon');
        const lab = row.querySelector('span[aria-hidden="true"].inline-flex');
        const title = row.querySelector('.grow-title');
        return { row: box(row), picon: picon ? box(picon) : null, lab: lab ? box(lab) : null, title: box(title) };
      };
      return {
        hasInlineAttr: document.documentElement.hasAttribute("data-t3x-inline-icon"),
        gRead: info("g-read"),
        gSafeBlk: info("g-safe-blk"),
        gSubagents: info("g-subagents"),
        gw1: info("gw-1"),
        gsn1: info("gsn-1"),
        gse1: info("gse-1"),
        f1: info("f-1"),
        kept3: info("kept-3"),
        card2: info("read-open"),
      };
    })()`);
    assert.equal(layoutCheck.hasInlineAttr, false, "Confirmed Andy's inlineIcon: false is active");
    for (const [key, r] of [["gRead", layoutCheck.gRead], ["gSafeBlk", layoutCheck.gSafeBlk], ["gw1", layoutCheck.gw1], ["gsn1", layoutCheck.gsn1], ["gse1", layoutCheck.gse1]]) {
      assert.ok(r.row.h <= 36, `${key} lone-lab outline row must collapse to single line (<=36px), got ${r.row.h}`);
      assert.ok(Math.abs((r.lab.t + r.lab.h / 2) - (r.picon.t + r.picon.h / 2)) <= 6, `${key} lab icon vertically centered on row 1 beside project icon: lab=${JSON.stringify(r.lab)} picon=${JSON.stringify(r.picon)}`);
      assert.ok(r.picon.r <= r.lab.l && r.lab.r <= r.title.l, `${key} Option L order: projectIcon -> lab -> title`);
    }
    assert.ok(layoutCheck.f1.row.h <= 36 && layoutCheck.f1.lab.r <= layoutCheck.f1.title.l, "Folder-multiline multi-spacer lone lab collapses Option L");
    assert.ok(layoutCheck.gSubagents.row.h >= 44, "Row with [subagents, agents] MUST stay 2 rows!");
    assert.ok(layoutCheck.kept3.lab.r <= layoutCheck.kept3.title.l && Math.abs(layoutCheck.kept3.lab.t - layoutCheck.kept3.title.t) <= 6, "Kept-line 3-row card pulls lone lab beside row 2 title");
    assert.ok(layoutCheck.card2.title.r <= layoutCheck.card2.lab.l, "Andy's 2-row card keeps lab icon RIGHT of title untouched");

    // 2. Verify stationary book button (exact same right X at rest & hover), Snooze hidden, icon-only Settle, tight right placement, dashed check (no lock!), + 500ms tooltip delay!
    const statCheck = await ev(`(() => {
      const li = document.querySelector('[data-thread-item="env-local-1:read-2"]');
      const btn = li.querySelector('button.t3x-st-read');
      const snooze = li.querySelector('button[aria-label="Snooze thread"]');
      const settle = li.querySelector('button[aria-label="Settle thread"]');
      const blkBtn = document.querySelector('[data-thread-item="env-local-1:g-safe-blk"] button.t3x-st-settle');
      const restLeft = Math.round(btn.getBoundingClientRect().left);
      const restRight = Math.round(btn.getBoundingClientRect().right);
      const laneRight = li.style.getPropertyValue("--t3x-settle-r");
      const hoverRight = li.style.getPropertyValue("--t3x-settle-hover-r");
      btn.dispatchEvent(new MouseEvent("mouseenter", { bubbles: false }));
      const immediateTip = Boolean(document.querySelector('[data-t3x="settle-tip"]'));
      btn.dispatchEvent(new MouseEvent("mouseleave", { bubbles: false }));
      return {
        restLeft,
        restRight,
        laneRight,
        hoverRight,
        immediateTip,
        snoozeDisplay: snooze ? getComputedStyle(snooze).display : null,
        snoozeWidth: snooze ? Math.round(snooze.getBoundingClientRect().width) : null,
        settleWidth: settle ? Math.round(settle.getBoundingClientRect().width) : null,
        blkDisabled: blkBtn?.getAttribute("aria-disabled") || null,
        blkBorderStyle: blkBtn ? getComputedStyle(blkBtn).borderTopStyle : null,
        blkHasLockRect: Boolean(blkBtn?.querySelector("svg rect")),
      };
    })()`);
    assert.equal(statCheck.laneRight, statCheck.hoverRight, "Read-first book must have identical rest & hover right offset");
    assert.equal(statCheck.immediateTip, false, "Read-first hover tooltip must NOT pop immediately (500ms delay)");
    assert.equal(statCheck.snoozeDisplay, "none", "Per-row hover Snooze button must be hidden");
    assert.equal(statCheck.snoozeWidth, 0, "Hidden Snooze button must take 0px");
    assert.ok(statCheck.settleWidth <= 30, `Card Settle button collapses to compact icon-only width (<=30px), got ${statCheck.settleWidth}`);
    assert.ok(parseInt(statCheck.laneRight, 10) <= 50, `Stationary book button sits snug near right edge (<=50px), got ${statCheck.laneRight}`);
    assert.equal(statCheck.blkBorderStyle, null, "Blocked group has no extra settle action");
    assert.equal(await ev(`document.querySelectorAll('[data-t3x="rg-bulk-settle"], [data-t3x-rg-sec="safe-to-settle"]').length`), 0);
    assert.equal(await ev(`document.querySelector('[data-t3x="read-hdr"]').textContent`), "Done & read");
    // Losing a scan during navigation must not erase the section or allow
    // stale controls to authorize a write. A fresh map can remove rows.
    const refresh = async () => {
      const before = checks;
      await ev('window.dispatchEvent(new Event("focus")); 1');
      for (let i=0; i<30 && checks===before; ++i) await new Promise(r=>setTimeout(r,20));
      assert.ok(checks > before);
      await new Promise(r=>setTimeout(r,100));
    };
    const positions = () => ev(`[...document.querySelectorAll('#list > li')].filter(el =>
      el.dataset.t3xRgSec || el.dataset.threadItem).map(el =>
      [el.dataset.t3xRgSec || el.dataset.threadItem, el.style.order, el.offsetTop])`);
    const layout = await positions();
    assert.ok(layout.some(([key])=>key==="read-first"));
    failSnapshot = true;
    await refresh();
    assert.deepEqual(await positions(),layout,"failed refresh keeps every section and position");
    await ev('document.querySelector(".t3x-read-hdr").click(); 1');
    await new Promise(r=>setTimeout(r,180));
    assert.equal(holdRequests.length,0);
    assert.match(await ev('document.querySelector(".t3x-read-toast").textContent'),/check this thread/);
    // Keep must not claim the reply is protected when there was no write.
    const hoverBook = async () => {
      await ev(`document.querySelector('[data-thread-item="env-local-1:read-open"] button.t3x-st-read')
        .dispatchEvent(new MouseEvent("mouseenter")); 1`);
      await new Promise(r=>setTimeout(r,600));
    };
    await hoverBook();
    await ev('document.querySelector(".t3x-st-act").click(); 1');
    await new Promise(r=>setTimeout(r,100));
    await hoverBook();
    assert.equal(holdRequests.length,0);
    assert.equal(await ev('document.querySelector(".t3x-st-act")?.textContent'),"Keep to read");
    assert.doesNotMatch(await ev('document.querySelector(".t3x-needs-tip").textContent'),/Protected by you/);
    await ev(`document.querySelector('[data-thread-item="env-local-1:read-open"] button.t3x-st-read')
      .dispatchEvent(new MouseEvent("mouseleave")); 1`);
    failSnapshot = false;
    const original = settleThreads["read-open"];
    settleThreads["read-open"] = {...original, state:"working"};
    await refresh();
    assert.equal(await ev('document.querySelector(".t3x-read-hdr").hidden'),true);
    settleThreads["read-open"] = original;
    await refresh();
    // Neither entry point may trigger a native click after a refused write.
    for (const [status, error, expected] of [
      [400, "draft", /draft.*another window/], [400, "changed", /latest reply/],
      [503, "unavailable", /Try again/], [400, "unrecognized", /^Couldn't save reading status$/],
      [409, "deferred", /Still open.*Try Done/],
      [409, "superseded", /Keep to read/],
      [409, "missing", /no longer in the open list/],
    ]) {
      refusal = { status, error };
      const text = await ev(`(async () => {
        const old = document.querySelector(".t3x-read-toast");
        document.querySelector('${status === 409 ? '[data-thread-item="env-local-1:read-2"] button.t3x-st-read' : '[data-t3x="read-hdr"]'}').click();
        for (let i = 0; i < 60; i++) {
          const toast = document.querySelector(".t3x-read-toast");
          if (toast && toast !== old) return toast.textContent;
          await new Promise(r => setTimeout(r, 25));
        }
        return "";
      })()`);
      assert.match(text, expected);
    }
    refusal = null;
    assert.deepEqual(await ev("window.__SETTLED_CLICKS"), []);
    await ev(`document.querySelector('[data-t3x="read-hdr"]').click();
      document.querySelector('[data-thread-item="env-local-1:read-2"] button.t3x-st-read').click(); 1`);
    await new Promise(r => setTimeout(r, 210));
    assert.deepEqual(holdRequests.map(r=>r.tid).sort(), ["read-2","read-open"]);
    assert.ok(holdRequests.every(r => r.act==="done" && r.rep));
    assert.deepEqual(await ev("window.__SETTLED_CLICKS.slice().sort()"), ["read-2","read-open"]);
    assert.equal(await ev('!!document.querySelector(".t3x-read-toast")'), false, "Successful retry clears the error");
    // The server has accepted Done but the native update has not landed.
    assert.equal(await ev('document.querySelector(".t3x-read-hdr").getAttribute("aria-busy")'),"true");
    await ev(`document.querySelector(".t3x-read-hdr").click();
      document.querySelector('[data-thread-item="env-local-1:read-2"] button.t3x-st-read').click(); 1`);
    delete settleThreads["read-open"];
    delete settleThreads["read-2"];
    await new Promise(r => setTimeout(r, 420));
    assert.equal(holdRequests.length,2,"no duplicate send after acceptance");
    assert.equal(await ev('document.querySelector(".t3x-read-hdr").hidden'),true);
    assert.equal(await ev('!!document.querySelector(".t3x-read-toast")'),false);

    // A focus change or an unsent draft does not count as leaving a finished thread.
    const changeRoute = async tid => {
      await ev(`location.hash = "#/env-local-1/" + ` + JSON.stringify(tid));
      await new Promise(r => setTimeout(r, tid === "safe-1" ? 1850 : 1000));
    };
    await changeRoute("safe-1");
    await ev(`window.dispatchEvent(new Event("blur"));
      localStorage.setItem("t3code:composer-drafts:v1", JSON.stringify({state:{draftsByThreadKey:{"env-local-1:safe-1":{prompt:"still typing"}}}}));
      document.querySelector('[data-t3x="read-hdr"]').click(); 1`);
    assert.match(await ev('document.querySelector(".t3x-read-toast").textContent'), /draft/);
    await changeRoute("read-open");
    assert.equal(holdRequests.length, 2, "Draft blocks Done and leaving");
    await ev(`localStorage.removeItem("t3code:composer-drafts:v1"); 1`);
    await changeRoute("safe-1");
    assert.equal(holdRequests.length, 2, "Opening the thread cannot settle it");
    await changeRoute("read-open");
    assert.deepEqual(holdRequests.slice(2), [{tid:"safe-1", act:"leave", rep:"r-s1"}]);
    assert.deepEqual(await ev("window.__SETTLED_CLICKS.slice().sort()"), ["read-2","read-open"], "No Settle clicks on departure");

    // Clicking while the automatic departure request is pending must queue
    // exactly one explicit action, then check the same reply again.
    const queued = await ev(`(() => {
      const btn = document.querySelector('[data-thread-item="env-local-1:safe-1"] button.t3x-st-read');
      btn.click(); btn.click();
      return btn.getAttribute("aria-busy");
    })()`);
    assert.equal(queued,"true");
    await new Promise(r=>setTimeout(r,70));
    assert.equal(holdRequests.length,3,"wait for departure before sending Done");
    assert.equal(typeof releaseLeave,"function");
    releaseLeave();
    await new Promise(r=>setTimeout(r,220));
    assert.deepEqual(holdRequests.slice(3),[{tid:"safe-1",act:"done",rep:"r-s1"}]);
    assert.deepEqual(await ev("window.__SETTLED_CLICKS.slice(2)"),["safe-1"]);
    delete settleThreads["safe-1"];

    // A fixture with a saved Done and a native control temporarily missing.
    // Force a genuine reply change, a draft and a lost click during revalidation.
    const replay = async mode => {
      const r = await ev(`(async () => {
        const native = document.querySelector('[data-thread-item="env-local-1:read-open"] [aria-label="Settle thread"]');
        const button = document.querySelector(".t3x-read-hdr");
        const orig = window.fetch;
        let release, sent = 0;
        const gate = new Promise(r=>{release=r});
        window.fetch = async (url,opts) => {
          if(!String(url).includes("/read-hold?")) return orig(url,opts);
          sent++;
          await gate;
          const info = {state:"read",holdMode:"done",replyId:"r-ro",holdAt:22,manualDoneReady:true};
          return new Response(JSON.stringify({ok:true,manual:{"read-open":"r-ro"},thread:info,verifiedAt:Date.now()}));
        };
        const mode = ${JSON.stringify(mode)};
        const before = window.__SETTLED_CLICKS.length;
        button.click();button.click();
        const busy = button.getAttribute("aria-busy");
        const key = "t3code:composer-drafts:v1";
        if(mode==="draft")localStorage.setItem(key,JSON.stringify({state:{draftsByThreadKey:{"env-local-1:read-open":{prompt:"pending"}}}}));
        if(mode==="missing")native.disabled = true;
        if(mode==="navigate") {
          // Route changed before hashchange handling can update the token.
          history.replaceState(null, "", "#/env-local-1/g-read");
        }
        if(mode==="changed") {
          window.fetch = async url=>String(url).includes("/settle?")
            ? new Response(JSON.stringify({ok:true,asOf:Date.now(),threads:{"read-open":{state:"read",replyId:"new-reply"}}}))
            : orig(url);
          window.dispatchEvent(new Event("focus"));
          await new Promise(r=>setTimeout(r,80));
        }
        release();
        await new Promise(r=>setTimeout(r,100));
        window.fetch = orig;
        localStorage.removeItem(key);
        native.disabled = false;
        return [sent,busy,window.__SETTLED_CLICKS.length-before,!button.hidden && button.hasAttribute("aria-busy")];
      })()`);
      assert.deepEqual(r,[1,"true",mode==="retry"?1:0,mode==="retry"],mode);
    };
    settleThreads["read-open"] = {...original, holdMode:"done", holdAt:22, autoSettleAllowed:true};
    await refresh();
    await replay("navigate");
    assert.match(await ev('document.querySelector(".t3x-read-toast")?.textContent'),/Marked read.*automatic settlement/);
    assert.equal(await ev('document.querySelector(".t3x-read-toast").dataset.t3xToastErr'),"0");
    await changeRoute("read-open");
    for(const mode of ["draft","changed","missing","retry"]) {
      await replay(mode);
      await refresh();
    }
    await new Promise(r=>setTimeout(r,2000));
    assert.match(await ev('document.querySelector(".t3x-read-toast").textContent'),/Marked read.*still open/);
    assert.equal(await ev('document.querySelector(".t3x-read-hdr").hidden'),false);
    assert.equal(await ev('document.querySelector(".t3x-read-hdr").hasAttribute("aria-busy")'),false);
    // A stale UI must still be able to protect this exact reply if an
    // earlier Done landed in the meantime.
    failSnapshot = true;
    await refresh();
    await hoverBook();
    const priorRequests = holdRequests.length;
    failSnapshot = false;
    settleThreads["read-open"] = {...original,holdMode:"done",holdAt:32};
    await ev('document.querySelector(".t3x-st-act").click(); 1');
    await new Promise(r=>setTimeout(r,200));
    assert.deepEqual(holdRequests.slice(priorRequests),[{tid:"read-open",act:"keep",rep:"r-ro"}]);
    delete settleThreads["read-open"];
    await refresh();
    assert.equal(await ev('document.querySelector(".t3x-read-hdr").hidden'),true);
    // 7. Regular Dark, Regular Light, and Orange Dusk AA contrast >= 4.5:1 + neutral crisp ink/paper Read first (Option A)!
    const themeSpecs = [
      { name: "regularDark", dark: true, sidebar: "#111111", hdrBg: "#18181b", fg: "#f5f5f5", bg: "#111111", warn: "#f59e0b", succ: "#10b981", info: "#3b82f6" },
      { name: "regularLight", dark: false, sidebar: "#fafafa", hdrBg: "#ffffff", fg: "#18181b", bg: "#ffffff", warn: "#d97706", succ: "#16a34a", info: "#2563eb" },
      { name: "orangeDusk", dark: true, sidebar: "#DCA66F", hdrBg: "#D8A26B", fg: "#1F1308", bg: "#EAB984", warn: "#521700", succ: "#043A1C", info: "#042F5E" },
    ];
    for (const th of themeSpecs) {
      const contrast = await ev(`(() => {
        const r = document.documentElement;
        r.classList.toggle("dark", ${th.dark});
        r.style.setProperty("--sidebar", "${th.sidebar}");
        r.style.setProperty("--sidebar-foreground", "${th.fg}");
        r.style.setProperty("--foreground", "${th.fg}");
        r.style.setProperty("--background", "${th.bg}");
        r.style.setProperty("--warning", "${th.warn}");
        r.style.setProperty("--success", "${th.succ}");
        r.style.setProperty("--info", "${th.info}");
        // Reproduce a host theme whose destructive pair is red on red.
        r.style.setProperty("--destructive", "#a82222");
        r.style.setProperty("--destructive-foreground", "#a82222");
        const rgb = (bg, fg) => {
          const c = document.createElement("canvas"); c.width = 1; c.height = 1;
          const x = c.getContext("2d"); x.fillStyle = bg; x.fillRect(0, 0, 1, 1);
          x.fillStyle = fg; x.fillRect(0, 0, 1, 1);
          return [...x.getImageData(0, 0, 1, 1).data.slice(0, 3)];
        };
        const book = document.querySelector('[data-thread-item="env-local-1:g-read"] button.t3x-st-read');
        const hdr = document.querySelector('[data-t3x="read-hdr"]');
        const bcs = getComputedStyle(book);
        const hcs = getComputedStyle(hdr);
        const side = document.querySelector('[data-slot="sidebar-content"]');
        side.style.width = "140px";
        localStorage.setItem("t3code:composer-drafts:v1", JSON.stringify({state:{draftsByThreadKey:{"env-local-1:g-read":{prompt:"draft"}}}}));
        book.click();
        localStorage.removeItem("t3code:composer-drafts:v1");
        const toast = document.querySelector(".t3x-read-toast");
        const label = toast.querySelector(".t3x-read-toast-txt");
        const tcs = getComputedStyle(toast), lcs = getComputedStyle(label);
        return {
          toast: { fg: rgb(tcs.backgroundColor, lcs.color), bg: rgb("${th.sidebar}", tcs.backgroundColor),
            wraps: label.clientHeight > parseFloat(lcs.lineHeight), fits: label.scrollWidth <= label.clientWidth &&
              label.scrollHeight <= label.clientHeight && toast.getBoundingClientRect().right <= side.getBoundingClientRect().right },
          book: { fg: rgb("${th.sidebar}", bcs.color), bg: rgb("${th.sidebar}", bcs.backgroundColor) },
          hdr: { fg: rgb("${th.hdrBg}", hcs.color), bg: rgb("${th.hdrBg}", hcs.backgroundColor) },
        };
      })()`);
      assert.ok(cr(contrast.book.fg, contrast.book.bg) >= 7.0, `${th.name} Option A book contrast ${cr(contrast.book.fg, contrast.book.bg).toFixed(2)}`);
      assert.ok(cr(contrast.hdr.fg, contrast.hdr.bg) >= 4.5, `${th.name} header pill contrast ${cr(contrast.hdr.fg, contrast.hdr.bg).toFixed(2)}`);
      assert.ok(cr(contrast.toast.fg, contrast.toast.bg) >= 4.5, `${th.name} error contrast`);
      assert.ok(contrast.toast.wraps && contrast.toast.fits, `${th.name} whole error fits the narrow sidebar`);
      if (th.name !== "orangeDusk") {
        const spread = Math.max(...contrast.book.bg) - Math.min(...contrast.book.bg);
        assert.ok(spread <= 20, `${th.name} Read-first book must be neutral ink/paper (zero hue clash), got rgb(${contrast.book.bg})`);
      }
    }
  } finally {
    clearTimeout(timer);
    try { ws?.close(); } catch {}
    try { chrome.kill("SIGKILL"); } catch {}
    server.closeAllConnections?.();
    server.close();
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  }
});
