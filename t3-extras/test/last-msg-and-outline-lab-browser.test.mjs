// Real headless-Chrome verification for:
// 1. Last-message relative timestamps (now, 14m, 2h, 3d, 6d) on EVERY sidebar row type & state (Option A):
//    - Card + Needs input (replaces Done, sits cleanly right of red badge, zero overlap)
//    - Card + Read first (replaces Done, sits cleanly right of open-book icon, zero overlap)
//    - Card + Idle (replaces native time cleanly with zero duplicate)
//    - Card + Working (keeps Working 2m, adds "· 2m" cleanly to its right)
//    - Outline (thread group) + lone lab icon on row 2 + Read first + green Done SVG:
//      * Lab icon moves onto row 1 beside project icon, dropping empty row 2 (height 36px, not ~56px)
//      * Green Done SVG hidden; "35m" sits flush right of open-book icon
//    - Outline + lone lab icon + idle (empty right slot): lab icon on row 1, "5h" flush right
//    - Outline + lone lab icon + native Waiting SVG: lab icon on row 1, Waiting icon kept + "40m" right beside it
//    - Outline + branch + lab icon on row 2 (NOT alone): row 2 stays intact (height > 44px), "1d" on row 1
//    - Snoozed slim ("🔔 2h"): keeps wake time and adds "3d ·" cleanly to its left
//    - Settled slim (native settledAt "4m" vs last message "6d"): hides "4m", shows "6d" with Last message + Settled tooltip
//    - Settled outline + lone lab icon: lab icon on row 1, "9d" flush right
// 2. Focus vs Hover behavior: focusing/clicking a row keeps timestamp visible; hovering fades it out cleanly.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("..", import.meta.url));
const SCREENSHOT_PATH = process.env.T3X_CAPTURE_PNG || "";

function newestHeadlessChrome() {
  const root = path.join(os.homedir(), ".t3/tools/chrome-headless-shell/mac-arm64");
  const versions = fs.existsSync(root) ? fs.readdirSync(root).filter((v) => /^\d+(\.\d+)+$/.test(v)) : [];
  versions.sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
  return path.join(root, versions[0] ?? "missing", "chrome-headless-shell");
}

const LAB_SVG = `<svg viewBox="0 0 12 12" width="12" height="12" class="opacity-60"><circle cx="6" cy="6" r="5" fill="#f97316"/></svg>`;
const CHECK_SVG = `<svg viewBox="0 0 12 12" width="12" height="12"><path d="M2 6l3 3 5-6" stroke="currentColor" fill="none" stroke-width="1.6"/></svg>`;
const SPIN_SVG = `<svg viewBox="0 0 12 12" width="12" height="12"><circle cx="6" cy="6" r="4" stroke="currentColor" fill="none" stroke-width="1.6"/></svg>`;
const CLOCK_SVG = `<svg viewBox="0 0 12 12" width="12" height="12"><circle cx="6" cy="6" r="4.4" stroke="currentColor" fill="none" stroke-width="1.5"/><path d="M6 3.5v2.6l1.7 1.1" stroke="currentColor" fill="none" stroke-width="1.5"/></svg>`;
const BELL_SVG = `<svg viewBox="0 0 12 12" width="12" height="12"><path d="M6 2a3 3 0 0 1 3 3v2l1 1.5H2L3 7V5a3 3 0 0 1 3-3z" fill="currentColor"/></svg>`;

const cardRow = (id, section, parent, proj, title, restHtml) => `
  <li data-thread-item="env:${id}" data-sidebar-section="${section}" class="list-none py-0.5">
    <div role="button" tabindex="0" data-sidebar-row="env:${id}" data-sidebar-parent="${parent}" data-testid="sidebar-row-card" class="card-row">
      <div class="relative z-10 card-inner">
        <div class="flex min-w-0 gap-1.5 h-5 items-center">
          <div class="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-clip">
            <span class="size-4 shrink-0 picon"></span>
            <span class="truncate text-xs muted">${proj}</span>
          </div>
          <span class="group/sidebar-status-slot relative ml-auto flex h-5 shrink-0 items-stretch justify-end text-xs">
            <span class="rest-slot flex items-center self-center tabular-nums muted">${restHtml}</span>
            <span class="hover-acts"><button type="button" aria-label="Settle thread">Settle</button></span>
          </span>
        </div>
        <div class="mt-0.5 flex min-w-0 items-center gap-1.5">
          <span class="min-w-0 text-start text-sm truncate grow-title">${title}</span>
        </div>
      </div>
    </div>
  </li>`;

const groupHdr = (key, name) => `
  <li class="group/thread-group relative flex h-9 shrink-0 list-none items-center pt-1">
    <button type="button" data-sidebar-row="${key}" aria-expanded="true" class="grp-btn">
      <span class="chev">▾</span><span class="min-w-0 flex-1 truncate">${name}</span><span class="cnt muted">4</span>
    </button>
  </li>`;

const outlineRow = (id, section, groupKey, title, restHtml, row2Html = "", slotCls = "relative ml-auto flex h-6 shrink-0 items-center justify-end") => `
  <li data-thread-item="env:${id}" data-sidebar-section="${section}" class="list-none ps-5 relative">
    <div role="button" tabindex="0" data-sidebar-row="env:${id}" data-sidebar-parent="${groupKey}" data-testid="sidebar-row-outline" class="outline-row">
      <div class="flex h-6 min-w-0 items-center gap-2.5">
        <span class="size-4 shrink-0 picon"></span>
        <span class="min-w-0 text-start text-sm truncate grow-title">${title}</span>
        <span class="flex max-w-[40%] min-w-0 items-center gap-1.5"></span>
        <span class="${slotCls}">
          <span class="rest-slot inline-flex justify-end tabular-nums muted">${restHtml}</span>
          <span class="hover-acts"><button type="button" aria-label="Settle thread">✓</button></span>
        </span>
      </div>
      ${row2Html}
    </div>
  </li>`;

const slimRow = (id, section, parent, title, restHtml) => `
  <li data-thread-item="env:${id}" data-sidebar-section="${section}" class="list-none">
    <div role="button" tabindex="0" data-sidebar-row="env:${id}" data-sidebar-parent="${parent}" data-testid="sidebar-row-slim" class="slim-row">
      <div class="contents">
        <span class="flex shrink-0 items-center"><span class="size-4 shrink-0 picon"></span></span>
        <span class="min-w-0 text-start text-sm truncate grow-title">${title}</span>
        <span class="relative ml-auto flex h-6 shrink-0 items-center justify-end min-w-8">
          <span class="rest-slot inline-flex justify-end tabular-nums muted">${restHtml}</span>
          <span class="hover-acts"><button type="button" aria-label="Wake thread now">↺</button></span>
        </span>
      </div>
    </div>
  </li>`;

const LONE_LAB_ROW2 = `<div class="mt-0.5 flex min-h-4 min-w-0 items-center gap-1.5 overflow-x-clip text-xs muted"><span aria-hidden="true" class="pointer-events-none inline-flex shrink-0 items-center gap-1"><span class="inline-flex shrink-0 items-center">${LAB_SVG}</span></span></div>`;
const BRANCH_AND_LAB_ROW2 = `<div class="mt-0.5 flex min-h-4 min-w-0 items-center gap-1.5 overflow-x-clip text-xs muted"><span class="flex items-center gap-1 text-xs">feat/audio</span><span aria-hidden="true" class="pointer-events-none inline-flex shrink-0 items-center gap-1"><span class="inline-flex shrink-0 items-center">${LAB_SVG}</span></span></div>`;

const PAGE = `<!doctype html><html class="dark"><head><meta charset="utf-8"><style>
:root {
  --sidebar: #141416; --sidebar-foreground: #f1f3f7; --sidebar-muted-foreground: #9ca3af;
  --foreground: #f1f3f7; --background: #0d0d0f; --popover: #1e1e22; --popover-foreground: #f1f3f7;
  --border: #2e2e34; --warning: #f59e0b; --success: #22c55e; --success-foreground: #4ade80;
  --info: #3b82f6; --info-foreground: #60a5fa; --ring: #60a5fa;
  --font-sans: -apple-system, BlinkMacSystemFont, system-ui, sans-serif;
}
* { box-sizing: border-box; }
body { margin: 0; font: 13px var(--font-sans); background: var(--background); color: var(--foreground); }
#vp { width: 274px; height: 920px; overflow-y: auto; background: var(--sidebar); padding: 8px; }
ul { list-style: none; margin: 0; padding: 0; }
.ps-5 { padding-left: 20px; } .relative { position: relative; } .z-10 { z-index: 10; }
.flex { display: flex; } .inline-flex { display: inline-flex; } .contents { display: contents; }
.h-5 { height: 20px; } .h-6 { height: 24px; } .h-9 { height: 36px; } .min-h-4 { min-height: 16px; }
.min-w-8 { min-width: 32px; } .min-w-0 { min-width: 0; } .flex-1 { flex: 1; } .shrink-0 { flex-shrink: 0; }
.items-center { align-items: center; } .items-stretch { align-items: stretch; } .self-center { align-self: center; }
.justify-end { justify-content: flex-end; } .ml-auto { margin-left: auto; } .-ml-2\\.5 { margin-left: -10px; } .mt-0\\.5 { margin-top: 2px; }
.py-0\\.5 { padding-block: 2px; } .gap-1 { gap: 4px; } .gap-1\\.5 { gap: 6px; } .gap-2\\.5 { gap: 10px; }
.overflow-x-clip { overflow-x: clip; }
.truncate { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.text-xs { font-size: 12px; } .text-sm { font-size: 13px; } .tabular-nums { font-variant-numeric: tabular-nums; }
.muted { color: var(--sidebar-muted-foreground); }
.text-success-foreground { color: var(--success-foreground); }
.text-info-foreground { color: var(--info-foreground); }
.size-4 { width: 16px; height: 16px; display: inline-block; background: #6366f1; border-radius: 4px; }
.grow-title { min-width: 48px; flex: 100 1 0%; }
.grp-btn { display: flex; align-items: center; gap: 6px; width: 100%; height: 32px; background: transparent; color: var(--sidebar-foreground); border: 0; padding: 0 8px; text-align: left; }
.card-row { position: relative; border-radius: 6px; }
.card-inner { padding: 8px 10px; }
.outline-row { position: relative; display: flex; flex-direction: column; justify-content: center; padding: 6px 10px 6px 12px; border-radius: 6px; }
.slim-row { position: relative; display: flex; height: 36px; align-items: center; gap: 10px; padding: 0 10px; border-radius: 6px; }
.hover-acts { position: absolute; right: 0; top: 0; bottom: 0; opacity: 0; display: inline-flex; align-items: center; pointer-events: none; }
.shelf-hdr { height: 28px; display: flex; align-items: center; }
.shelf-toggle { width: 100%; height: 28px; background: transparent; color: var(--sidebar-foreground); border: 0; text-align: left; }
</style><link rel="stylesheet" href="/extras.css"></head><body>
<div id="vp" data-slot="scroll-area-viewport">
  <div data-slot="sidebar-content">
    <ul id="list">
      <li data-testid="sidebar-active-placeholder"></li>
      ${cardRow("c-needs", "active", "active", "t3-side-panel-addons", "Sidebar thread timestamps", `<span class="inline-flex items-center gap-1 text-success-foreground">${CHECK_SVG}Done</span>`)}
      ${cardRow("c-read", "active", "active", "movie-companions", "Nightly 6145 audio check", `<span class="inline-flex items-center gap-1 text-success-foreground">${CHECK_SVG}Done</span>`)}
      ${cardRow("c-idle", "active", "active", "ai-model-frontier", "Compare Flash latency", `5h`)}
      ${groupHdr("group:active:g1", "Audio fixes")}
      ${outlineRow("o-read", "active", "group:active:g1", "Speaker routing test", `<span class="inline-flex items-center gap-1 text-xs text-success-foreground">${CHECK_SVG}</span>`, LONE_LAB_ROW2)}
      ${outlineRow("o-idle", "active", "group:active:g1", "Podcast intro loudness", ``, LONE_LAB_ROW2)}
      ${outlineRow("o-wait", "active", "group:active:g1", "Waiting on subagents", `<span class="inline-flex items-center gap-1 text-xs">${CLOCK_SVG}</span>`, LONE_LAB_ROW2)}
      ${outlineRow("o-branch", "active", "group:active:g1", "Branch plus lab stays 2-row", ``, BRANCH_AND_LAB_ROW2)}
      ${outlineRow("o-6833", "active", "group:active:g1", "Nightly 6833 grouped row", `<span class="inline-flex items-center gap-1 text-xs text-success-foreground">${CHECK_SVG}</span>`, LONE_LAB_ROW2, "relative flex h-6 shrink-0 items-center justify-end -ml-2.5")}
      <li data-testid="sidebar-working-header" class="shelf-hdr"><button type="button" data-sidebar-row="shelf:working" data-testid="sidebar-working-shelf-toggle" aria-expanded="true" class="shelf-toggle">Working</button></li>
      ${cardRow("c-work", "working", "shelf:working", "imdb-explorer", "Refresh JustWatch cache", `<span class="inline-flex items-center gap-1 text-info-foreground">${SPIN_SVG}Working 2m</span>`)}
      <li data-testid="sidebar-snoozed-header" class="shelf-hdr"><button type="button" data-sidebar-row="shelf:snoozed" data-testid="sidebar-snoozed-shelf-toggle" aria-expanded="true" class="shelf-toggle">Snoozed</button></li>
      ${slimRow("sn-1", "snoozed", "shelf:snoozed", "Weekend movie list", `<span class="inline-flex items-center gap-1 text-xs text-info-foreground tabular-nums">${BELL_SVG}2h</span>`)}
      <li data-testid="sidebar-settled-header" class="shelf-hdr"><button type="button" data-sidebar-row="shelf:settled" data-testid="sidebar-settled-shelf-toggle" aria-expanded="true" class="shelf-toggle">Settled</button></li>
      ${slimRow("se-1", "settled", "shelf:settled", "Old font audit", `<span class="text-xs">4m</span>`)}
      ${groupHdr("group:settled:gse", "Settled group")}
      ${outlineRow("o-settled", "settled", "group:settled:gse", "Finished speaker EQ", ``, LONE_LAB_ROW2)}
    </ul>
  </div>
</div>
<script>
  localStorage.setItem("t3x:settings:v1", JSON.stringify({
    showLastMessageTime: true,
    inlineIcon: true,
    compactThreads: false,
    tighter: false,
    resultGroups: true,
    settleStates: true,
    needsYou: true,
    snoozedHat: true,
    settledDone: true,
    workingHeader: true,
    fitSections: false,
    timeGaps: false
  }));
</script>
<script src="/extras.js"></script>
</body></html>`;

test("Last-message timestamps across all row types/states + thread-group lone lab icon on title row", { timeout: 60_000 }, async () => {
  const chromePath = newestHeadlessChrome();
  assert.ok(fs.existsSync(chromePath), `headless Chrome missing: ${chromePath}`);

  const now = Date.now();
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, "http://x");
    const name = u.pathname;
    const mime = { "/extras.css": "text/css", "/extras.js": "text/javascript" }[name];
    if (name === "/") { res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }); return res.end(PAGE); }
    res.writeHead(200, { "Content-Type": `${mime || "application/json"}; charset=utf-8` });
    if (mime) return res.end(fs.readFileSync(path.join(SRC, "public", name.slice(1)), "utf8").replace('const BASE = "http://127.0.0.1:8793/";', 'const BASE = location.origin + "/";'));
    if (name === "/state") return res.end(JSON.stringify({ localEnvironmentId: "env" }));
    if (name === "/font-catalog") return res.end('{"families":[]}');
    if (name === "/needs") return res.end(JSON.stringify({
      ok: true,
      asOf: now,
      threads: {
        "c-needs": { n: 2, topics: ["1. Pick layout"], more: 0, shelf: "main", countsOnHidden: true },
      },
    }));
    if (name === "/settle") return res.end(JSON.stringify({
      ok: true,
      asOf: now,
      threads: {
        "c-needs": { state: "needs", n: 2, topics: ["1. Pick layout"], more: 0, reason: "1. Pick layout", unread: true, autoSettleAllowed: false },
        "c-read": { state: "read", reason: "Unread summary", unread: true, autoSettleAllowed: false },
        "o-read": { state: "read", reason: "Unread outline summary", unread: true, autoSettleAllowed: false },
        "o-6833": { state: "read", reason: "Unread 6833 outline summary", unread: true, autoSettleAllowed: false },
        "o-wait": { state: "working", workingKind: "waiting", activeChildCount: 2, reason: "Waiting on 2 helpers", unread: false, autoSettleAllowed: false },
      },
    }));
    if (name === "/thread-times") return res.end(JSON.stringify({
      ok: true,
      asOf: now,
      localEnvironmentId: "env",
      threads: {
        "c-needs": { at: now - 14 * 60_000 },
        "c-read": { at: now - 2 * 3600_000 },
        "c-idle": { at: now - 5 * 3600_000 },
        "o-read": { at: now - 35 * 60_000 },
        "o-idle": { at: now - 5 * 3600_000 },
        "o-wait": { at: now - 40 * 60_000 },
        "o-branch": { at: now - 26 * 3600_000 },
        "o-6833": { at: now - 45 * 60_000 },
        "c-work": { at: now - 2 * 60_000 },
        "sn-1": { at: now - 3 * 86400_000 },
        "se-1": { at: now - 6 * 86400_000, settledAt: now - 4 * 60_000 },
        "o-settled": { at: now - 9 * 86400_000, settledAt: now - 10 * 60_000 },
      },
    }));
    res.end("{}");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "t3x-lm-"));
  const chrome = spawn(chromePath, ["--headless", "--disable-gpu", "--window-size=320,940", `--user-data-dir=${profile}`, "--remote-debugging-port=0", "about:blank"], { stdio: "ignore" });
  const timer = setTimeout(() => chrome.kill("SIGKILL"), 55_000);
  timer.unref();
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
        if (document.querySelector('[data-thread-item="env:o-settled"] [data-t3x="last-msg"]')
          && document.querySelector('[data-thread-item="env:c-needs"] [data-t3x="needs"]')
          && document.querySelector('[data-thread-item="env:c-read"] [data-t3x="settle-lane"]')) return "ready";
        await new Promise(r => setTimeout(r, 50));
      }
      return "timeout";
    })()`);
    assert.equal(ready, "ready");
    // Let 110ms CSS right-position transitions settle before measuring/capturing
    await new Promise((r) => setTimeout(r, 220));

    if (SCREENSHOT_PATH) {
      const shot = await send("Page.captureScreenshot", { format: "png", clip: { x: 0, y: 0, width: 274, height: 860, scale: 2 } });
      if (shot?.result?.data) fs.writeFileSync(SCREENSHOT_PATH, Buffer.from(shot.result.data, "base64"));
    }

    const res = await ev(`(async () => {
      const box = (el) => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { l: Math.round(r.left), r: Math.round(r.right), t: Math.round(r.top), b: Math.round(r.bottom), w: Math.round(r.width), h: Math.round(r.height) };
      };
      const rowInfo = (tid) => {
        const li = document.querySelector('[data-thread-item="env:' + tid + '"]');
        const row = li.querySelector('[data-sidebar-row]');
        const lm = li.querySelector('[data-t3x="last-msg"]');
        const rest = row.querySelector('.rest-slot');
        const d1 = li.querySelector('[data-t3x="needs"], [data-t3x="settle-lane"]');
        const picon = row.querySelector('.picon');
        const lab = row.querySelector('span[aria-hidden="true"].inline-flex');
        const title = row.querySelector('.grow-title');
        return {
          mode: li.getAttribute("data-t3x-lm"),
          text: lm?.textContent || null,
          titleAttr: lm?.title || null,
          restDisplay: rest ? getComputedStyle(rest).display : null,
          rowBox: box(row),
          lmBox: box(lm),
          restBox: box(rest),
          d1Box: box(d1),
          piconBox: box(picon),
          labBox: box(lab),
          titleBox: box(title),
        };
      };

      const all = {};
      for (const tid of ["c-needs", "c-read", "c-idle", "o-read", "o-idle", "o-wait", "o-branch", "o-6833", "c-work", "sn-1", "se-1", "o-settled"]) {
        all[tid] = rowInfo(tid);
      }

      // Focus check: clicking/focusing a row must keep last-msg visible
      const oIdleRow = document.querySelector('[data-thread-item="env:o-idle"] [data-sidebar-row]');
      oIdleRow.focus();
      await new Promise(r => setTimeout(r, 150));
      const focusedOpacity = parseFloat(getComputedStyle(document.querySelector('[data-thread-item="env:o-idle"] [data-t3x="last-msg"]')).opacity);
      oIdleRow.blur();

      // Hover check: .bg-sidebar-row-hover on the row must fade last-msg to 0
      oIdleRow.classList.add("bg-sidebar-row-hover");
      await new Promise(r => setTimeout(r, 180));
      const hoveredOpacity = parseFloat(getComputedStyle(document.querySelector('[data-thread-item="env:o-idle"] [data-t3x="last-msg"]')).opacity);
      oIdleRow.classList.remove("bg-sidebar-row-hover");

      return { all, focusedOpacity, hoveredOpacity };
    })()`);

    const a = res.all;
    // 1. Option A replaces Done on cards & outline rows
    assert.equal(a["c-needs"].mode, "replace");
    assert.equal(a["c-needs"].text, "14m");
    assert.equal(a["c-needs"].restDisplay, "none", "Done badge hidden on Needs card");
    assert.ok(a["c-needs"].d1Box.r + 4 <= a["c-needs"].lmBox.l, `Needs badge must have >=4px gap before timestamp: ${JSON.stringify(a["c-needs"])}`);

    assert.equal(a["c-read"].mode, "replace");
    assert.equal(a["c-read"].text, "2h");
    assert.equal(a["c-read"].restDisplay, "none", "Done badge hidden on Read first card");
    assert.ok(a["c-read"].d1Box.r + 4 <= a["c-read"].lmBox.l, `Read book icon must have >=4px gap before timestamp: ${JSON.stringify(a["c-read"])}`);

    // 2. Idle card replaced cleanly without duplicate
    assert.equal(a["c-idle"].mode, "replace");
    assert.equal(a["c-idle"].text, "5h");
    assert.equal(a["c-idle"].restDisplay, "none");

    // 3. Working card keeps Working 2m and adds · 2m right beside it with zero overlap
    assert.equal(a["c-work"].mode, "after");
    assert.equal(a["c-work"].text, "\u00b72m");
    assert.notEqual(a["c-work"].restDisplay, "none");
    assert.ok(a["c-work"].restBox.r <= a["c-work"].lmBox.l, `Working badge must not overlap timestamp: ${JSON.stringify(a["c-work"])}`);

    // 4. Thread-group outline rows with LONE lab icon: lab icon sits on title row, row height = 36px (1 row!)
    for (const tid of ["o-read", "o-idle", "o-wait", "o-6833", "o-settled"]) {
      const r = a[tid];
      assert.equal(r.rowBox.h, 36, `${tid} lone lab icon should collapse outline row to 1 row (36px), got ${r.rowBox.h}`);
      assert.ok(Math.abs(r.labBox.t - r.piconBox.t) <= 6, `${tid} lab icon must sit on same horizontal row as project icon: lab=${JSON.stringify(r.labBox)} picon=${JSON.stringify(r.piconBox)}`);
      assert.ok(r.piconBox.r <= r.labBox.l, `${tid} lab icon sits right of project icon`);
      assert.ok(r.labBox.r <= r.titleBox.l, `${tid} title sits right of lab icon`);
    }
    assert.equal(a["o-read"].mode, "replace");
    assert.equal(a["o-read"].text, "35m");
    assert.equal(a["o-read"].restDisplay, "none", "Outline green Done SVG replaced cleanly");
    assert.ok(a["o-read"].d1Box.r + 4 <= a["o-read"].lmBox.l, `Outline Read first book icon must have >=4px gap before timestamp: ${JSON.stringify(a["o-read"])}`);
    assert.equal(a["o-6833"].mode, "replace");
    assert.equal(a["o-6833"].text, "45m");
    assert.equal(a["o-6833"].restDisplay, "none", "6833 -ml-2.5 outline Done SVG replaced cleanly");
    assert.ok(a["o-6833"].d1Box.r + 4 <= a["o-6833"].lmBox.l, `6833 -ml-2.5 outline Read first book icon must have >=4px gap before timestamp: ${JSON.stringify(a["o-6833"])}`);

    assert.equal(a["o-idle"].mode, "replace");
    assert.equal(a["o-idle"].text, "5h");

    assert.equal(a["o-wait"].mode, "after");
    assert.equal(a["o-wait"].text, "40m");
    assert.notEqual(a["o-wait"].restDisplay, "none", "Outline native Waiting clock kept");
    assert.ok(a["o-wait"].restBox.r <= a["o-wait"].lmBox.l, `Outline Waiting clock must not overlap timestamp: ${JSON.stringify(a["o-wait"])}`);

    // 5. Outline row with branch + lab icon on row 2 stays 2 rows!
    assert.ok(a["o-branch"].rowBox.h >= 48, `Branch + lab outline row must keep row 2, got h=${a["o-branch"].rowBox.h}`);
    assert.ok(a["o-branch"].labBox.t >= a["o-branch"].titleBox.b - 2, "Lab icon stays on row 2 when branch is beside it");
    assert.equal(a["o-branch"].text, "1d");

    // 6. Snoozed slim keeps wake time ("2h") and puts "3d ·" cleanly to its left
    assert.equal(a["sn-1"].mode, "before");
    assert.equal(a["sn-1"].text, "3d\u00b7");
    assert.notEqual(a["sn-1"].restDisplay, "none");
    assert.ok(a["sn-1"].lmBox.r <= a["sn-1"].restBox.l, `Snoozed last-msg must sit left of wake time with zero overlap: ${JSON.stringify(a["sn-1"])}`);
    assert.ok(a["sn-1"].titleBox.r <= a["sn-1"].lmBox.l, `Snoozed title must not overlap last-msg: ${JSON.stringify(a["sn-1"])}`);

    // 7. Settled slim replaces settledAt ("4m") with last message ("6d") and includes both in tooltip
    assert.equal(a["se-1"].mode, "replace");
    assert.equal(a["se-1"].text, "6d");
    assert.equal(a["se-1"].restDisplay, "none");
    assert.ok(a["se-1"].titleAttr.includes("Last message:") && a["se-1"].titleAttr.includes("Settled:"));
    assert.equal(a["o-settled"].text, "9d");

    // 8. Focus keeps timestamp visible; hover fades it out
    assert.ok(res.focusedOpacity > 0.5, `Focusing a row must keep timestamp visible, got opacity=${res.focusedOpacity}`);
    assert.equal(res.hoveredOpacity, 0, "Hovering a row must fade timestamp out for native hover actions");

    // Hit the on-screen time with a real pointer. The age fades and ignores
    // pointer events, so inspecting its title attribute alone is insufficient.
    const moveTo = async (tid, selector) => {
      const pos = await ev(`(() => {
        const el = document.querySelector('[data-thread-item="env:${tid}"] ${selector}');
        const r = el.getBoundingClientRect();
        return { x:r.left + r.width/2, y:r.top + r.height/2 };
      })()`);
      await send("Input.dispatchMouseEvent", { type: "mouseMoved", ...pos });
    };
    const readHint = () => ev(`document.querySelector('[data-t3x="time-tip"]')?.innerText || ""`);
    const waitForHint = async (text) => {
      for (let i = 0; i < 30; i++) {
        if ((await readHint()) === text) return;
        await new Promise(r => setTimeout(r, 50));
      }
      assert.equal(await readHint(), text);
    };
    await ev(`document.querySelector('[data-sidebar-row="env:se-1"]').setAttribute("aria-describedby","existing  existing")`);
    await moveTo("se-1", '[data-t3x="last-msg"]');
    const exactTimes = a["se-1"].titleAttr.replace(" · ", "\n");
    await waitForHint(exactTimes);
    assert.equal(await ev(`getComputedStyle(document.querySelector('[data-t3x="time-tip"]')).pointerEvents`), "none");
    assert.equal(await ev(`document.querySelector('[data-sidebar-row="env:se-1"]').getAttribute("aria-describedby")`), "existing t3x-time-tip");
    await ev(`document.querySelector('[data-thread-item="env:c-idle"]').dispatchEvent(new Event("scroll"))`);
    assert.equal(await readHint(), exactTimes, "Scrolling outside the row leaves the time visible");
    await send("Input.dispatchKeyEvent", {type:"keyDown", key:"Escape", code:"Escape"});
    assert.equal(await readHint(), "");
    assert.equal(await ev(`document.querySelector('[data-sidebar-row="env:se-1"]').getAttribute("aria-describedby")`), "existing");
    await moveTo("c-idle", ".grow-title");
    await waitForHint(a["c-idle"].titleAttr);
    await ev(`document.querySelector("#vp").dispatchEvent(new Event("scroll"))`);
    assert.equal(await readHint(), "", "Scrolling the sidebar dismisses a detached hint");
    await moveTo("o-settled", ".grow-title");
    await waitForHint(a["o-settled"].titleAttr.replace(" · ", "\n"));
    await send("Input.dispatchMouseEvent", {type:"mouseMoved", x:310, y:5});
    assert.equal(await readHint(), "");
    await send("Input.dispatchKeyEvent", {type:"keyDown", key:"Tab", code:"Tab", windowsVirtualKeyCode:9});
    await ev(`document.querySelector('[data-sidebar-row="env:se-1"]').focus()`);
    await waitForHint(exactTimes);
    await ev(`document.querySelector('[data-sidebar-row="env:se-1"]').blur()`);
    assert.equal(await readHint(), "");
    // Compact rows put the project icon next to its name. The project hint owns that target.
    await ev(`(() => {
      const header = document.querySelector('[data-sidebar-row="env:c-idle"] .card-inner').firstElementChild;
      header.firstElementChild.replaceWith(...header.firstElementChild.children);
      header.children[1].classList.add("min-w-0", "flex-1");
      document.documentElement.setAttribute("data-t3x-compact", "");
    })()`);
    await moveTo("c-idle", ".grow-title");
    await waitForHint(a["c-idle"].titleAttr);
    await moveTo("c-idle", ".picon");
    assert.equal(await readHint(), "", "Project icons take priority over the row time");
    await moveTo("se-1", ".grow-title");
    await waitForHint(exactTimes);
    await ev(`window.t3xTeardown()`);
    assert.equal(await readHint(), "");
    assert.equal(await ev(`document.querySelector('[data-sidebar-row="env:se-1"]').getAttribute("aria-describedby")`), "existing");
  } finally {
    clearTimeout(timer);
    try { ws?.close(); } catch {}
    const exited = chrome.exitCode !== null || chrome.signalCode !== null ? Promise.resolve() : new Promise((r) => chrome.once("exit", r));
    try { chrome.kill("SIGKILL"); } catch {}
    server.closeAllConnections?.();
    server.close();
    await Promise.race([exited, new Promise((r) => setTimeout(r, 3000).unref())]);
    try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {}
  }
});
