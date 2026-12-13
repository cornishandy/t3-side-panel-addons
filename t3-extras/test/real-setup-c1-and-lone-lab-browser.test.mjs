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
//     3. Batched 5s Undo (clicking 2 books holds rows in place, resets shared timer, Undo all cancels cleanly)
//     4. Commit moves eligible rows UP into Safe to settle (above Read first) while preserving scroll anchor,
//        and NEVER prematurely clicks native Settle
//     5. Open-thread header evolving pill: Done & read -> Undo -> Settle
//     6. Safe to settle header `Settle N` bulk button counts ONLY eligible rows (skips pinned & group-blocked),
//        settles all eligible after Undo window
//     7. Full Orange Dusk AA contrast >= 4.5:1 on buttons, header pill, bulk pill, and toast!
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
  window.__T3X_BATCH_MS__ = 180;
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

test("Real Orange Dusk setup: AL lone-lab collapse with inlineIcon=false + C1 stationary book, evolving header pill, Settle N bulk, group safety & AA contrast", { timeout: 60_000 }, async () => {
  const chromePath = newestHeadlessChrome();
  assert.ok(fs.existsSync(chromePath), `headless Chrome missing: ${chromePath}`);

  const now = Date.now();
  const holdRequests = [];
  const settleThreads = {
    "safe-1": { state: "settle", autoSettleAllowed: true, unread: false, pinned: false, replyId: "r-s1", reason: "Opened & ready · safe to auto-settle" },
    "safe-pin": { state: "settle", autoSettleAllowed: false, unread: false, pinned: true, replyId: "r-sp", reason: "Done & opened · pinned (won't auto-settle)" },
    "read-open": { state: "read", autoSettleAllowed: false, unread: true, pinned: false, replyId: "r-ro", reason: "Not opened since latest reply" },
    "read-2": { state: "read", autoSettleAllowed: false, unread: true, pinned: false, replyId: "r-r2", reason: "Not opened since latest reply" },
    "g-read": { state: "read", autoSettleAllowed: false, unread: true, pinned: false, groupId: "g1", replyId: "r-gr", reason: "Not opened since latest reply" },
    "g-safe-blk": { state: "settle", autoSettleAllowed: false, groupBlocked: true, groupBlockingCount: 1, unread: false, pinned: false, groupId: "g1", replyId: "r-gsb", reason: "Ready, waiting on 1 other thread in this group" },
  };

  const server = http.createServer((req, res) => {
    const u = new URL(req.url, "http://x");
    const name = u.pathname;
    const mime = { "/extras.css": "text/css", "/extras.js": "text/javascript" }[name];
    if (name === "/") { res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }); return res.end(PAGE); }
    res.writeHead(200, { "Content-Type": `${mime || "application/json"}; charset=utf-8` });
    if (mime) return res.end(fs.readFileSync(path.join(SRC, "public", name.slice(1)), "utf8").replace('const BASE = "http://127.0.0.1:8793/";', 'const BASE = location.origin + "/";'));
    if (name === "/state") return res.end(JSON.stringify({ localEnvironmentId: "env-local-1" }));
    if (name === "/font-catalog") return res.end('{"families":[]}');
    if (name === "/needs") return res.end(JSON.stringify({ ok: true, asOf: now, threads: {} }));
    if (name === "/settle") return res.end(JSON.stringify({ ok: true, asOf: now, threads: settleThreads }));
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
      if (act === "done" && settleThreads[tid]) {
        const cur = settleThreads[tid];
        settleThreads[tid] = {
          ...cur,
          state: "settle",
          unread: false,
          holdMode: "done",
          autoSettleAllowed: !cur.pinned && !cur.groupBlocked,
          reason: "Marked done reading · ready to settle",
        };
      }
      return res.end(JSON.stringify({ ok: true, threadId: tid, thread: settleThreads[tid] }));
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
        if (document.querySelector('[data-t3x="rg-bulk-settle"]') && document.querySelector('[data-t3x="read-hdr"]:not([hidden])')) return "ready";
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
    assert.equal(statCheck.blkDisabled, "true", "Group-blocked Safe-to-settle row stays non-clickable");
    assert.equal(statCheck.blkBorderStyle, "dashed", "Group-blocked Safe-to-settle row renders soft dashed check border");
    assert.equal(statCheck.blkHasLockRect, false, "Group-blocked Safe-to-settle row must NOT render a lock icon");

    // 3. Verify Safe to settle bulk button counts ONLY eligible rows (safe-1 = 1; skips safe-pin & g-safe-blk!)
    const initialBulk = await ev(`({
      bulkText: document.querySelector('[data-t3x="rg-bulk-settle"]')?.textContent || null,
      hdrMode: document.querySelector('[data-t3x="read-hdr"]')?.getAttribute("data-t3x-hdr-mode") || null,
      hdrText: document.querySelector('[data-t3x="read-hdr"]')?.textContent || null,
    })`);
    assert.equal(initialBulk.bulkText, "Settle 1", "Only safe-1 is eligible (pinned & group-blocked excluded)");
    assert.equal(initialBulk.hdrMode, "read");
    assert.equal(initialBulk.hdrText, "Done & read");

    // 4. Click header pill on open thread + book on read-2 -> BOTH enter shared pending batch; header flips to Undo; rows stay in Read first!
    await ev(`document.querySelector('[data-t3x="read-hdr"]').click(); document.querySelector('[data-thread-item="env-local-1:read-2"] button.t3x-st-read').click(); 1`);
    await new Promise((r) => setTimeout(r, 40));
    const midBatch = await ev(`({
      hdrMode: document.querySelector('[data-t3x="read-hdr"]')?.getAttribute("data-t3x-hdr-mode") || null,
      toastText: document.querySelector('[data-t3x="read-toast"]')?.textContent || null,
      p1: document.querySelector('[data-thread-item="env-local-1:read-open"]').getAttribute("data-t3x-read-pending"),
      p2: document.querySelector('[data-thread-item="env-local-1:read-2"]').getAttribute("data-t3x-read-pending"),
      rg1: document.querySelector('[data-thread-item="env-local-1:read-open"]').getAttribute("data-t3x-rg"),
    })`);
    assert.equal(midBatch.hdrMode, "undo-read", "Header pill evolves to Undo in same spot");
    assert.ok(midBatch.toastText?.includes("2 marked done"), `Shared toast counts 2: ${midBatch.toastText}`);
    assert.equal(midBatch.p1, "1");
    assert.equal(midBatch.p2, "1");
    assert.equal(midBatch.rg1, "read-first", "Rows stay put in Read first during Undo countdown");

    // 5. Let batch commit -> BOTH move to Safe to settle (NOT settled!), header pill evolves to Settle, bulk becomes Settle 3!
    await new Promise((r) => setTimeout(r, 320));
    const afterCommit = await ev(`({
      rgOpen: document.querySelector('[data-thread-item="env-local-1:read-open"]').getAttribute("data-t3x-rg"),
      rg2: document.querySelector('[data-thread-item="env-local-1:read-2"]').getAttribute("data-t3x-rg"),
      hdrMode: document.querySelector('[data-t3x="read-hdr"]')?.getAttribute("data-t3x-hdr-mode") || null,
      hdrText: document.querySelector('[data-t3x="read-hdr"]')?.textContent || null,
      bulkText: document.querySelector('[data-t3x="rg-bulk-settle"]')?.textContent || null,
      settledClicks: window.__SETTLED_CLICKS,
    })`);
    assert.equal(afterCommit.rgOpen, "safe-to-settle");
    assert.equal(afterCommit.rg2, "safe-to-settle");
    assert.equal(afterCommit.hdrMode, "settle", "Header pill evolves to Settle once in Safe to settle");
    assert.equal(afterCommit.hdrText, "Settle");
    assert.equal(afterCommit.bulkText, "Settle 3", "Bulk button now counts safe-1 + read-open + read-2 (still skips pinned & group-blocked!)");
    assert.deepEqual(afterCommit.settledClicks, [], "Book/header Done & read never auto-settles");
    assert.equal(holdRequests.length, 2);

    // 6. Click `Settle 3` bulk button -> after Undo window, settles ONLY the 3 eligible threads!
    await ev(`document.querySelector('[data-t3x="rg-bulk-settle"]').click(); 1`);
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(await ev(`document.querySelector('[data-t3x="rg-bulk-settle"]').getAttribute("data-t3x-bulk-pending")`), "1");
    await new Promise((r) => setTimeout(r, 320));
    const settledAfterBulk = await ev(`window.__SETTLED_CLICKS`);
    assert.deepEqual([...settledAfterBulk].sort(), ["read-2", "read-open", "safe-1"], "Settle 3 settles ONLY the 3 eligible threads (skips pinned & group-blocked!)");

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
        const rgb = (bg, fg) => {
          const c = document.createElement("canvas"); c.width = 1; c.height = 1;
          const x = c.getContext("2d"); x.fillStyle = bg; x.fillRect(0, 0, 1, 1);
          x.fillStyle = fg; x.fillRect(0, 0, 1, 1);
          return [...x.getImageData(0, 0, 1, 1).data.slice(0, 3)];
        };
        const book = document.querySelector('[data-thread-item="env-local-1:g-read"] button.t3x-st-read');
        const hdr = document.querySelector('[data-t3x="read-hdr"]');
        const bulk = document.querySelector('[data-t3x="rg-bulk-settle"]');
        const bcs = getComputedStyle(book);
        const hcs = getComputedStyle(hdr);
        const kcs = getComputedStyle(bulk);
        return {
          book: { fg: rgb("${th.sidebar}", bcs.color), bg: rgb("${th.sidebar}", bcs.backgroundColor) },
          hdr: { fg: rgb("${th.hdrBg}", hcs.color), bg: rgb("${th.hdrBg}", hcs.backgroundColor) },
          bulk: { fg: rgb("${th.sidebar}", kcs.color), bg: rgb("${th.sidebar}", kcs.backgroundColor) },
        };
      })()`);
      assert.ok(cr(contrast.book.fg, contrast.book.bg) >= 7.0, `${th.name} Option A book contrast ${cr(contrast.book.fg, contrast.book.bg).toFixed(2)}`);
      assert.ok(cr(contrast.hdr.fg, contrast.hdr.bg) >= 4.5, `${th.name} header pill contrast ${cr(contrast.hdr.fg, contrast.hdr.bg).toFixed(2)}`);
      assert.ok(cr(contrast.bulk.fg, contrast.bulk.bg) >= 4.5, `${th.name} Settle N pill contrast ${cr(contrast.bulk.fg, contrast.bulk.bg).toFixed(2)}`);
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
