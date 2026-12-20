// Sidebar Result Status Groups & Reorderable Sections headless Chrome test:
// - Splits active threads into collapsible Needs input, Don't settle, Read first, Other
// - Never moves T3's React-owned <li> nodes (pure CSS Flexbox order)
// - Live reordering via ✦ Settings ↑ / ↓ buttons (with focus preservation), drag-and-drop, and Reset
// - Collapse/expand persistence, Shift+click multi-select reveal, Escape restore
// - Auto-Fit integration (all headers + first rows visible, tinted "N more" <-> "Show fewer" placed cleanly)
// - 1-click Keep to read protects a reply in Read first
// - Toggling Result status groups OFF restores Older than 2 days immediately
// - Native T3 topic group bundle stays unified under highest-urgency result group
// - WCAG AA contrast >= 4.5:1 across all 6 T3 themes (Stock Dark/Light, Ocean, Ember, Iris, Orange Dusk)
// - 140px narrow width safety and clean t3xTeardown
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

const THEMES = {
  stockDark: {
    dark: true,
    sidebar: "#111111",
    vars: {
      "--sidebar": "#111111",
      "--sidebar-foreground": "#f4f4f5",
      "--foreground": "#f4f4f5",
      "--sidebar-muted-foreground": "#a1a1aa",
      "--info": "#3b82f6",
      "--info-foreground": "#93c5fd",
      "--warning": "#f59e0b",
      "--warning-foreground": "#fde68a",
      "--destructive": "#ef4444",
      "--success": "#22c55e",
      "--primary": "#7aa2ff",
      "--ring": "#7aa2ff",
    },
  },
  stockLight: {
    dark: false,
    sidebar: "#fafafa",
    vars: {
      "--sidebar": "#fafafa",
      "--sidebar-foreground": "#18181b",
      "--foreground": "#18181b",
      "--sidebar-muted-foreground": "#71717a",
      "--info": "#3b82f6",
      "--info-foreground": "#2563eb",
      "--warning": "#f59e0b",
      "--warning-foreground": "#b45309",
      "--destructive": "#dc2626",
      "--success": "#16a34a",
      "--primary": "#3b82f6",
      "--ring": "#3b82f6",
    },
  },
  oceanDark: {
    dark: true,
    sidebar: "#1e2c3e",
    vars: {
      "--sidebar": "#1e2c3e",
      "--sidebar-foreground": "#fcf8fc",
      "--foreground": "#fcf8fc",
      "--sidebar-muted-foreground": "#98a1b5",
      "--info": "#3b82f6",
      "--info-foreground": "#93c5fd",
      "--warning": "#f59e0b",
      "--warning-foreground": "#fde68a",
      "--destructive": "#ef4444",
      "--success": "#22c55e",
      "--primary": "#78b5e8",
      "--ring": "#78b5e8",
    },
  },
  emberDark: {
    dark: true,
    sidebar: "#362519",
    vars: {
      "--sidebar": "#362519",
      "--sidebar-foreground": "#fcf8fc",
      "--foreground": "#fcf8fc",
      "--sidebar-muted-foreground": "#b59d93",
      "--info": "#3b82f6",
      "--info-foreground": "#93c5fd",
      "--warning": "#f59e0b",
      "--warning-foreground": "#fde68a",
      "--destructive": "#ef4444",
      "--success": "#22c55e",
      "--primary": "#d99e63",
      "--ring": "#d99e63",
    },
  },
  irisDark: {
    dark: true,
    sidebar: "#26203a",
    vars: {
      "--sidebar": "#26203a",
      "--sidebar-foreground": "#fcf8fc",
      "--foreground": "#fcf8fc",
      "--sidebar-muted-foreground": "#9f94b0",
      "--info": "#3b82f6",
      "--info-foreground": "#93c5fd",
      "--warning": "#f59e0b",
      "--warning-foreground": "#fde68a",
      "--destructive": "#ef4444",
      "--success": "#22c55e",
      "--primary": "#9b7df2",
      "--ring": "#9b7df2",
    },
  },
  orangeDusk: {
    dark: true,
    sidebar: "#DCA66F",
    vars: {
      "--sidebar": "#DCA66F",
      "--sidebar-foreground": "#1F1308",
      "--foreground": "#1F1308",
      "--sidebar-muted-foreground": "#4d3217",
      "--info": "#1d4ed8",
      "--info-foreground": "#1e3a8a",
      "--warning": "#541900",
      "--warning-foreground": "#541900",
      "--destructive": "#991b1b",
      "--success": "#15803d",
      "--primary": "#7c2d12",
      "--ring": "#7c2d12",
    },
  },
};

const PAGE = `<!doctype html><html class="dark"><head><meta charset="utf-8"><style>
@layer utilities {
  :root {
    --foreground:#f4f4f5; --background:#151515; --border:#333; --popover:#222; --muted-foreground:#a1a1aa;
    --sidebar:#111111; --sidebar-foreground:#f4f4f5; --sidebar-muted-foreground:#a1a1aa;
    --sidebar-row-hover:rgba(255,255,255,0.05); --sidebar-row-active:rgba(255,255,255,0.08);
    --accent:#2a2a2a; --primary:#7aa2ff; --ring:#7aa2ff;
    --info:#3b82f6; --info-foreground:#93c5fd; --warning:#f59e0b; --warning-foreground:#fde68a;
    --destructive:#ef4444; --success:#22c55e;
    --font-sans:Arial,sans-serif; --font-mono:Menlo,monospace; --sidebar-content-inset:6px; --sidebar-row-content-inset:8px;
    color-scheme:dark;
  }
  body { margin:0; background:#151515; color:#eee; font:14px/1.4 var(--font-sans); }
  #vp { width:268px; height:1120px; overflow-y:auto; overflow-x:hidden; background:var(--sidebar); color:var(--sidebar-foreground); }
  #side { display:flex; flex-direction:column; min-height:100%; }
  #grp { display:flex; flex-direction:column; flex:1; padding:6px; }
  #list { margin:0; padding:0; list-style:none; display:flex; flex-direction:column; gap:1px; flex:1; }
  li { list-style:none; }
  .mt-auto { margin-top:auto; }
  .h-8 { height:32px; }
  .flex { display:flex; } .flex-1 { flex:1; } .min-w-0 { min-width:0; } .items-center { align-items:center; } .gap-2 { gap:8px; }
  .px-2 { padding-inline:8px; } .rounded-md { border-radius:6px; } .text-xs { font-size:12px; } .text-sm { font-size:13px; }
  .w-full { width:100%; } .truncate { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; } .invisible { visibility:hidden; }
  .card-row { position:relative; display:flex; align-items:center; gap:6px; min-height:34px; padding:4px 8px; border-radius:6px; }
  .slim-row { position:relative; display:flex; align-items:center; gap:6px; min-height:28px; padding:3px 8px; border-radius:6px; }
  .row-btn { border:0; background:transparent; color:inherit; font:inherit; text-align:left; flex:1; min-width:0; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; cursor:pointer; padding:0; }
  .shelf-toggle { display:flex; align-items:center; gap:8px; width:100%; height:30px; padding:0 8px; border:0; border-radius:6px; background:transparent; color:var(--sidebar-muted-foreground); font-size:12px; cursor:pointer; text-align:left; }
  .ml-auto { margin-left:auto; }
}
</style><link rel="stylesheet" href="/extras.css"></head><body>
<div id="vp" data-slot="scroll-area-viewport">
  <div id="side" data-slot="sidebar-content" data-sidebar-scope="all">
    <div id="grp" data-sidebar="group">
      <ul id="list" role="presentation"></ul>
    </div>
  </div>
</div>
<button id="anchor" type="button" style="position:fixed;left:320px;bottom:20px">✦</button>
<script>
window.__RG__ = (() => {
  const state = {
    mode: "normal", // normal | autofit | native-group
    workingOpen: true,
    snoozedOpen: false,
    settledOpen: false,
    routeId: "n1",
  };
  const ul = document.getElementById("list");
  function makeRow(id, shelf, title, age, parentOverride) {
    const li = document.createElement("li");
    li.setAttribute("data-thread-item", "env:" + id);
    li.className = "list-none";
    const row = document.createElement("div");
    const isSlim = shelf === "snoozed" || shelf === "settled";
    row.setAttribute("data-testid", isSlim ? "sidebar-row-slim" : "sidebar-row-card");
    const parent = parentOverride || (shelf ? "shelf:" + shelf : "");
    if (parent) row.setAttribute("data-sidebar-parent", parent);
    if (state.routeId === id) row.setAttribute("aria-current", "page");
    row.className = isSlim ? "slim-row" : "card-row";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "row-btn";
    btn.textContent = title;
    row.appendChild(btn);
    const meta = document.createElement("span");
    meta.className = "group/sidebar-status-slot relative ml-auto";
    meta.innerHTML = "<span>" + age + "</span>";
    row.appendChild(meta);
    li.appendChild(row);
    return li;
  }
  function makeHeader(name, label, count, expanded, mtAuto, onClick) {
    const li = document.createElement("li");
    li.setAttribute("data-testid", "sidebar-" + name + "-header");
    li.className = "h-8" + (mtAuto ? " mt-auto" : "");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "shelf-toggle";
    btn.setAttribute("data-testid", "sidebar-" + name + "-shelf-toggle");
    btn.setAttribute("aria-expanded", String(expanded));
    btn.innerHTML = '<span class="truncate">' + label + '</span><span aria-hidden="true" class="flex-1 invisible"></span><span>' + count + '</span>';
    btn.addEventListener("click", onClick);
    li.appendChild(btn);
    return li;
  }
  function render() {
    ul.innerHTML = "";
    const pHead = document.createElement("li"); pHead.setAttribute("data-testid", "sidebar-pinned-header"); ul.appendChild(pHead);
    ul.appendChild(makeRow("p1", null, "Pinned trip plan", "2h"));
    const pDiv = document.createElement("li"); pDiv.setAttribute("data-testid", "sidebar-pinned-divider"); ul.appendChild(pDiv);
    const aPh = document.createElement("li"); aPh.setAttribute("data-testid", "sidebar-active-placeholder"); ul.appendChild(aPh);

    if (state.mode === "normal") {
      // Interleaved DOM order so visual reordering MUST come from CSS order, never DOM moves!
      ul.appendChild(makeRow("s1", null, "Safe task one", "10m"));
      ul.appendChild(makeRow("r1", null, "Read benchmark one", "20m"));
      ul.appendChild(makeRow("n1", null, "Needs decision one", "30m"));
      ul.appendChild(makeRow("h1", null, "Dont settle fix one", "40m"));
      ul.appendChild(makeRow("s2", null, "Safe task two", "3d"));
      ul.appendChild(makeRow("n2", null, "Needs decision two", "4d"));
      ul.appendChild(makeRow("o1", null, "Fresh blank thread", "5d"));
    } else if (state.mode === "autofit") {
      for (let i = 1; i <= 6; i++) ul.appendChild(makeRow("n" + i, null, "Needs item " + i, (i * 4) + "m"));
      for (let i = 1; i <= 5; i++) ul.appendChild(makeRow("r" + i, null, "Read item " + i, (i * 5) + "m"));
      for (let i = 1; i <= 6; i++) ul.appendChild(makeRow("s" + i, null, "Safe item " + i, (i * 6) + "m"));
      ul.appendChild(makeRow("h1", null, "Hold item 1", "1h"));
    } else if (state.mode === "native-group") {
      ul.appendChild(makeRow("s1", null, "Loose safe row", "10m"));
      const gLi = document.createElement("li");
      gLi.className = "list-none";
      const gBtn = document.createElement("button");
      gBtn.type = "button";
      gBtn.setAttribute("data-sidebar-row", "group:active:g1");
      gBtn.setAttribute("aria-expanded", "true");
      gBtn.textContent = "Movie companions (2)";
      gLi.appendChild(gBtn);
      ul.appendChild(gLi);
      ul.appendChild(makeRow("g-read", null, "Companion read member", "15m", "group:active:g1"));
      ul.appendChild(makeRow("g-needs", null, "Companion needs member", "18m", "group:active:g1"));
      ul.appendChild(makeRow("r1", null, "Loose read row", "25m"));
    }

    ul.appendChild(makeHeader("working", "Working", 2, state.workingOpen, true, () => { state.workingOpen = !state.workingOpen; render(); }));
    if (state.workingOpen) {
      ul.appendChild(makeRow("w1", "working", "Working batch 1", "Working"));
      ul.appendChild(makeRow("w2", "working", "Working batch 2", "Working"));
    }
    ul.appendChild(makeHeader("snoozed", "Snoozed", 2, state.snoozedOpen, false, () => { state.snoozedOpen = !state.snoozedOpen; render(); }));
    if (state.snoozedOpen) ul.appendChild(makeRow("sn1", "snoozed", "Snoozed row 1", "in 2h"));
    ul.appendChild(makeHeader("settled", "Settled", 12, state.settledOpen, false, () => { state.settledOpen = !state.settledOpen; render(); }));
    const stPh = document.createElement("li"); stPh.setAttribute("data-testid", "sidebar-settled-placeholder"); ul.appendChild(stPh);
    if (state.settledOpen) ul.appendChild(makeRow("st1", "settled", "Settled row 1", "1d"));
  }
  render();
  return { state, render };
})();
window.__T3X_PICK_TEST__ = {};
</script>
<script src="/extras.js"></script>
</body></html>`;

test("sidebar result status groups: grouping, zero DOM moves, live reordering, collapse, Auto-Fit, Keep transition, Older handoff, native topic bundle, 6-theme AA contrast & teardown", { timeout: 90_000 }, async () => {
  const chromePath = newestHeadlessChrome();
  assert.ok(fs.existsSync(chromePath), `headless Chrome missing: ${chromePath}`);

  const settleThreads = {
    n1: { state: "needs", n: 1, topics: ["1. Pick layout"], more: 0, reason: "1. Pick layout", unread: false, autoSettleAllowed: false, replyId: "rn1" },
    n2: { state: "needs", n: 2, topics: ["1. Confirm"], more: 0, reason: "1. Confirm", unread: false, autoSettleAllowed: false, replyId: "rn2" },
    n3: { state: "needs", n: 1, topics: ["1. A"], more: 0, reason: "1. A", unread: false, autoSettleAllowed: false, replyId: "rn3" },
    n4: { state: "needs", n: 1, topics: ["1. B"], more: 0, reason: "1. B", unread: false, autoSettleAllowed: false, replyId: "rn4" },
    n5: { state: "needs", n: 1, topics: ["1. C"], more: 0, reason: "1. C", unread: false, autoSettleAllowed: false, replyId: "rn5" },
    n6: { state: "needs", n: 1, topics: ["1. D"], more: 0, reason: "1. D", unread: false, autoSettleAllowed: false, replyId: "rn6" },
    h1: { state: "hold", reason: "Background task running", unread: false, autoSettleAllowed: false, replyId: "rh1" },
    r1: { state: "read", reason: "Unread benchmark", unread: true, autoSettleAllowed: false, replyId: "rr1" },
    r2: { state: "read", reason: "Unread", unread: true, autoSettleAllowed: false, replyId: "rr2" },
    r3: { state: "read", reason: "Unread", unread: true, autoSettleAllowed: false, replyId: "rr3" },
    r4: { state: "read", reason: "Unread", unread: true, autoSettleAllowed: false, replyId: "rr4" },
    r5: { state: "read", reason: "Unread", unread: true, autoSettleAllowed: false, replyId: "rr5" },
    s1: { state: "read", reason: "Opened", unread: false, autoSettleAllowed: true, replyId: "rs1" },
    s2: { state: "read", reason: "Opened", unread: false, autoSettleAllowed: true, replyId: "rs2" },
    s3: { state: "read", reason: "Opened", unread: false, autoSettleAllowed: true, replyId: "rs3" },
    s4: { state: "read", reason: "Opened", unread: false, autoSettleAllowed: true, replyId: "rs4" },
    s5: { state: "read", reason: "Opened", unread: false, autoSettleAllowed: true, replyId: "rs5" },
    s6: { state: "read", reason: "Opened", unread: false, autoSettleAllowed: true, replyId: "rs6" },
    o1: { state: "none", reason: null, unread: false, autoSettleAllowed: false, replyId: null },
    "g-read": { state: "read", reason: "Read companion", unread: false, autoSettleAllowed: false, replyId: "rgr" },
    "g-needs": { state: "needs", n: 1, topics: ["1. Pick art"], more: 0, reason: "1. Pick art", unread: false, autoSettleAllowed: false, replyId: "rgn" },
  };

  const server = http.createServer((req, res) => {
    const u = new URL(req.url, "http://x");
    const name = u.pathname;
    const mime = { "/extras.css": "text/css", "/extras.js": "text/javascript" }[name];
    if (name === "/") { res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }); return res.end(PAGE); }
    res.writeHead(200, { "Content-Type": `${mime || "application/json"}; charset=utf-8`, "Cache-Control": "no-store" });
    if (mime) return res.end(fs.readFileSync(path.join(SRC, "public", name.slice(1)), "utf8").replace('const BASE = "http://127.0.0.1:8793/";', 'const BASE = location.origin + "/";'));
    if (name === "/thread-times") {
      const now = Date.now();
      return res.end(JSON.stringify({ ok: true, asOf: now, localEnvironmentId: "env",
        threads: { w1: { at: now - 16 * 3600e3 }, w2: { at: now - 48 * 3600e3 }, s1: { at: now }, r1: { at: now - 86400e3 }, s2: { at: now - 86400e3 } } }));
    }
    if (name === "/state") return res.end(JSON.stringify({ localEnvironmentId: "env" }));
    if (name === "/font-catalog") return res.end('{"families":[]}');
    if (name === "/settle") return res.end(JSON.stringify({ ok: true, asOf: Date.now(), threads: settleThreads }));
    if (name === "/needs") return res.end(JSON.stringify({ ok: true, asOf: Date.now(), threads: { n1: { n: 1, topics: ["1. Pick layout"], more: 0, shelf: "main" } } }));
    if (name === "/read-hold") {
      const tid = u.searchParams.get("thread");
      const act = u.searchParams.get("action");
      if (act === "keep" && settleThreads[tid]) {
        settleThreads[tid] = { ...settleThreads[tid], state: "read", holdMode: "keep", autoSettleAllowed: false, reason: "Protected by you — stays until done" };
      }
      return res.end(JSON.stringify({ ok: true, threadId: tid, thread: settleThreads[tid] || null }));
    }
    res.end("{}");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "t3x-rg-browser-"));
  const chrome = spawn(chromePath, ["--headless", "--disable-gpu", `--user-data-dir=${profile}`, "--remote-debugging-port=0", "--window-size=1000,1200", "about:blank"], { stdio: "ignore" });
  const timer = setTimeout(() => chrome.kill("SIGKILL"), 85_000);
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
    assert.ok(wsUrl, "no Chrome debugger page");
    ws = new WebSocket(wsUrl);
    await new Promise((ok, fail) => { ws.addEventListener("open", ok, { once: true }); ws.addEventListener("error", fail, { once: true }); });
    let id = 0;
    const pending = new Map();
    const exceptions = [];
    ws.addEventListener("message", (e) => {
      const m = JSON.parse(e.data);
      if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
      else if (m.method === "Runtime.exceptionThrown") exceptions.push(m.params?.exceptionDetails?.exception?.description || "exception");
    });
    const send = (method, params = {}) => new Promise((resolve) => { const n = ++id; pending.set(n, resolve); ws.send(JSON.stringify({ id: n, method, params })); });
    const ev = async (expression) => {
      const m = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (m.result?.exceptionDetails) throw new Error(JSON.stringify(m.result.exceptionDetails).slice(0, 900));
      return m.result?.result?.value;
    };
    const frames = () => ev("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(1))))");

    await send("Runtime.enable");
    await send("Page.enable");
    await send("Page.navigate", { url: `http://127.0.0.1:${server.address().port}/` });
    assert.equal(await ev(`(async () => {
      for (let i = 0; i < 100; i++) {
        if (document.querySelector('[data-t3x="rg-hdr-needs-input"]:not([hidden])') && window.__T3X_PICK_TEST__?.openPanel) return "ready";
        await new Promise((r) => setTimeout(r, 50));
      }
      return "missing";
    })()`), "ready");
    await frames();

    // 1. Verify visual order matches default sectionOrder, counts are exact, DOM order untouched, and Older paused!
    const snap = () => ev(`(() => {
      const ul = document.getElementById("list");
      const domOrder = [...ul.querySelectorAll('li[data-thread-item]')].map((li) => li.getAttribute("data-thread-item").slice(4));
      const vis = [];
      for (const li of ul.children) {
        if (li.hidden || getComputedStyle(li).display === "none") continue;
        const r = li.getBoundingClientRect();
        if (r.height <= 0) continue;
        let tag = null;
        if (li.getAttribute("data-t3x")?.startsWith("rg-hdr-")) tag = "HDR:" + li.getAttribute("data-t3x-rg-sec") + ":" + li.querySelector(".t3x-rg-count").textContent;
        else if (li.getAttribute("data-t3x")?.startsWith("fit-more-")) tag = "MORE:" + li.getAttribute("data-t3x").slice(9) + ":" + li.textContent.trim();
        else if (li.getAttribute("data-t3x") === "older") tag = "OLDER";
        else if (li.getAttribute("data-testid") === "sidebar-working-header") tag = "HDR:working";
        else if (li.getAttribute("data-testid") === "sidebar-snoozed-header") tag = "HDR:snoozed";
        else if (li.getAttribute("data-testid") === "sidebar-settled-header") tag = "HDR:settled";
        else if (li.matches("li[data-thread-item]")) tag = "ROW:" + li.getAttribute("data-thread-item").slice(4);
        else if (li.querySelector('[data-sidebar-row^="group:active:"]')) tag = "NGRP:" + li.querySelector('[data-sidebar-row]').getAttribute("data-sidebar-row");
        if (tag) vis.push({ tag, top: Math.round(r.top), bottom: Math.round(r.bottom) });
      }
      vis.sort((a, b) => a.top - b.top);
      return { domOrder, vis, olderHidden: !document.querySelector(".t3x-older:not([hidden])"), olderMarked: document.querySelectorAll("[data-t3x-older]").length };
    })()`);

    const s1 = await snap();
    assert.deepEqual(s1.domOrder, ["p1", "s1", "r1", "n1", "h1", "s2", "n2", "o1", "w1", "w2"], "T3 native DOM row order MUST never be mutated");
    assert.equal(s1.olderHidden, true, "Older header pauses while Result Groups is active");
    assert.equal(s1.olderMarked, 0, "No rows marked data-t3x-older while Result Groups is active");
    assert.deepEqual(s1.vis.map((x) => x.tag), [
      "ROW:p1",
      "HDR:needs-input:2", "ROW:n1", "ROW:n2",
      "HDR:dont-settle:1", "ROW:h1",
      "HDR:working", "ROW:w1", "ROW:w2",
      "HDR:read-first:3", "ROW:s1", "ROW:r1", "ROW:s2",
      "HDR:other:1", "ROW:o1",
      "HDR:snoozed",
      "HDR:settled",
    ]);

    // 2. Collapse & expand Needs input + Shift+click multi-select reveal + Escape restore
    await ev(`document.querySelector('[data-t3x-rg-toggle="needs-input"]').click(); 1`);
    await frames();
    let s2 = await snap();
    assert.equal(s2.vis.some((x) => x.tag === "ROW:n1" || x.tag === "ROW:n2"), false, "Collapsing Needs input hides its rows");
    assert.equal(await ev(`document.querySelector('[data-t3x-rg-toggle="needs-input"]').getAttribute("aria-expanded")`), "false");
    // Multi-select temporarily reveals collapsed rows
    await ev(`document.querySelector('li[data-thread-item="env:h1"]').dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true })); 1`);
    await frames();
    assert.equal((await snap()).vis.some((x) => x.tag === "ROW:n1"), true, "Shift+click reveals collapsed rows");
    await ev(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); 1`);
    await frames();
    assert.equal((await snap()).vis.some((x) => x.tag === "ROW:n1"), false, "Escape re-collapses Needs input");
    // Expand back open
    await ev(`document.querySelector('[data-t3x-rg-toggle="needs-input"]').click(); 1`);
    await frames();
    assert.equal((await snap()).vis.some((x) => x.tag === "ROW:n1"), true, "Clicking header expands Needs input again");

    // 3. Open ✦ Settings -> Sidebar: reorder Working to the very top via ↑ buttons, drag Read first above Working, then Reset!
    await ev(`window.__T3X_PICK_TEST__.openPanel(document.getElementById("anchor")); document.querySelector(".t3x-more").open = true; 1`);
    await frames();
    // Move Working up twice (index 2 -> 1 -> 0)
    await ev(`document.querySelector('[data-focus="sec-up-working"]').click(); 1`);
    await frames();
    assert.equal(await ev(`document.activeElement?.getAttribute("data-focus")`), "sec-up-working", "focus stays on ↑ after moving up");
    await ev(`document.querySelector('[data-focus="sec-up-working"]').click(); 1`);
    await frames();
    assert.equal(await ev(`document.activeElement?.getAttribute("data-focus")`), "sec-down-working", "focus switches cleanly to ↓ when hitting top");
    const sMoved = await snap();
    const hdrOrderMoved = sMoved.vis.filter((x) => x.tag.startsWith("HDR:")).map((x) => x.tag.split(":")[1]);
    assert.deepEqual(hdrOrderMoved, ["working", "needs-input", "dont-settle", "read-first", "other", "snoozed", "settled"]);
    // Pinned STILL sits above Working!
    assert.ok(sMoved.vis.find((x) => x.tag === "ROW:p1").top < sMoved.vis.find((x) => x.tag === "HDR:working").top, "Pinned remains fixed at top");

    // Drag Read first onto Working via dragstart + drop
    await ev(`(() => {
      const from = document.querySelector('.t3x-so-item[data-sec-id="read-first"]');
      const to = document.querySelector('.t3x-so-item[data-sec-id="working"]');
      from.dispatchEvent(new Event("dragstart", { bubbles: true }));
      to.dispatchEvent(new Event("dragover", { bubbles: true, cancelable: true }));
      to.dispatchEvent(new Event("drop", { bubbles: true, cancelable: true }));
      from.dispatchEvent(new Event("dragend", { bubbles: true }));
      return 1;
    })()`);
    await frames();
    const hdrOrderDragged = (await snap()).vis.filter((x) => x.tag.startsWith("HDR:")).map((x) => x.tag.split(":")[1]);
    assert.deepEqual(hdrOrderDragged, ["read-first", "working", "needs-input", "dont-settle", "other", "snoozed", "settled"]);

    // Click Reset button in Section order
    await ev(`document.querySelector('[data-focus="sec-order-reset"]').click(); 1`);
    await frames();
    const hdrOrderReset = (await snap()).vis.filter((x) => x.tag.startsWith("HDR:")).map((x) => x.tag.split(":")[1]);
    assert.deepEqual(hdrOrderReset, ["needs-input", "dont-settle", "working", "read-first", "other", "snoozed", "settled"]);

    // Limits persist across settings repaints, work without Auto-fit or age badges,
    // and survive native DOM order differing from the chosen visual order.
    const clickKey = async key => {
      await ev(`document.querySelector('[data-focus="' + ${JSON.stringify(key)} + '"]').click(); 1`);
      await frames();
    };
    const visible = async prefix => (await snap()).vis.filter(x => x.tag.startsWith(prefix)).map(x => x.tag);
    assert.equal(await ev(`!!document.querySelector('[data-focus="sw-foldOlder"]')`), false, "no ineffective Older switch while grouped");
    await clickKey("sw-fitSections");
    await clickKey("sw-showLastMessageTime");
    await clickKey("limit-working");
    await clickKey("shelf-clock-working-message");
    await new Promise(r => setTimeout(r, 100));
    const shown = selector => ev(`(() => {
      const el = document.querySelector('${selector} [data-t3x-showing]');
      if (!el) return null;
      return [el.getAttribute("data-t3x-showing"), el.textContent, getComputedStyle(el,"::before").content];
    })()`);
    assert.deepEqual(await visible("ROW:w"), [], "zero matches hides all working rows");
    assert.deepEqual((await shown('[data-testid="sidebar-working-header"]')).slice(0,2), ["0","2"]);
    assert.deepEqual(await visible("MORE:working"), ["MORE:working:2 more"]);
    const tags = (await snap()).vis.map(x => x.tag);
    assert.equal(tags.indexOf("MORE:working:2 more"), tags.indexOf("HDR:working") + 1);
    await ev(`document.querySelector('[data-t3x-fit-toggle="working"]').click(); 1`);
    await frames();
    assert.equal((await visible("ROW:w")).length, 2);
    assert.deepEqual(await visible("MORE:working"), ["MORE:working:Show fewer"]);
    assert.equal(await shown('[data-testid="sidebar-working-header"]'), null);
    await clickKey("shelf-unit-working-rows");
    await clickKey("shelf-minus-working");
    await clickKey("shelf-minus-working");
    assert.deepEqual(await visible("ROW:w"), ["ROW:w1"]);
    assert.equal(await ev(`document.querySelector('[data-focus="shelf-input-working"]').closest("details").open`), true);
    await clickKey("limit-read-first");
    assert.equal(await ev(`document.querySelectorAll("[data-shelf-setting]").length`), 1);
    await clickKey("shelf-clock-read-first-message");
    assert.deepEqual(await visible("ROW:s"), ["ROW:s1"]);
    const safe = await shown('[data-t3x="rg-hdr-read-first"]');
    assert.deepEqual(safe.slice(0,2), ["1","3"]);
    assert.match(safe[2], /1 of /);
    await ev(`document.querySelector('[data-t3x-rg-toggle="read-first"]').click(); 1`);
    await frames();
    assert.equal(await shown('[data-t3x="rg-hdr-read-first"]'), null, "collapsed headers return to the total");
    await ev(`document.querySelector('[data-t3x-rg-toggle="read-first"]').click(); 1`);
    await frames();
    assert.deepEqual(await visible("ROW:w"), ["ROW:w1"], "other section unaffected");
    assert.equal(await ev(`document.querySelectorAll("[data-t3x-lm]").length`), 0);
    assert.equal(await ev(`document.querySelector(".t3x-pop").scrollWidth <= document.querySelector(".t3x-pop").clientWidth`), true);
    // Membership changes while the editor is closed must be reflected on its first paint.
    await ev(`document.dispatchEvent(new KeyboardEvent("keydown", {key: "Escape", bubbles: true}));
      document.querySelector('li[data-thread-item="env:s1"]').remove(); 1`);
    // Wait for the sidebar's throttled mutation pass (up to 250 ms), keeping the panel closed.
    assert.equal(await ev(`(async () => {
      for (let i = 0; i < 40; i++) {
        if (document.querySelector('[data-t3x="rg-hdr-read-first"] .t3x-rg-count')?.textContent === "2") return true;
        await new Promise(r => setTimeout(r, 25));
      }
      return false;
    })()`), true);
    assert.equal(await ev('!!document.querySelector(".t3x-pop")'), false);
    assert.equal(await ev(`(() => {
      window.__T3X_PICK_TEST__.openPanel(document.getElementById("anchor"));
      document.querySelector('[data-focus="limit-read-first"]').click();
      return document.querySelector('[data-shelf-summary="read-first"]').textContent;
    })()`), "Last message within 12 hours · 0 now");
    await ev("window.__RG__.render(); 1");
    await frames();
    await clickKey("shelf-unit-read-first-auto");
    await clickKey("limit-working");
    await clickKey("shelf-unit-working-auto");
    await clickKey("sw-showLastMessageTime");
    await clickKey("sw-fitSections");
    assert.equal((await visible("ROW:w")).length, 2);
    assert.equal((await visible("ROW:s")).length, 2);

    // Keep protects the same reply without moving it to another shelf.
    await ev(`document.querySelector('li[data-thread-item="env:s1"] .t3x-st-pill').dispatchEvent(new MouseEvent('mouseenter')); 1`);
    await new Promise(r => setTimeout(r, 570));
    await ev(`document.querySelector('.t3x-needs-tip .t3x-st-act').click(); 1`);
    await new Promise(r => setTimeout(r, 150));
    assert.equal(settleThreads.s1.holdMode, "keep");
    assert.ok((await snap()).vis.some(x => x.tag === "HDR:read-first:3"));

    // 5. Toggling Result status groups OFF restores Older than 2 days cleanly; toggling back ON pauses Older again!
    await ev(`document.querySelector('[data-focus="sw-resultGroups"]').click(); 1`);
    await frames();
    const sOff = await snap();
    assert.equal(sOff.vis.some((x) => x.tag.startsWith("HDR:needs-input")), false, "Result group headers vanish when switched off");
    assert.equal(sOff.olderHidden, false, "Older than 2 days restores immediately when Result Groups is off");
    assert.ok(sOff.olderMarked >= 2, "Rows 3d/4d/5d marked older again");
    const visibleOrder = async () => (await snap()).vis.filter(x => x.tag.startsWith("HDR:")).map(x => x.tag.split(":")[1]);
    await clickKey("sec-down-snoozed");
    assert.deepEqual(await visibleOrder(), ["working", "settled", "snoozed"]);
    await clickKey("sw-resultGroups");
    assert.deepEqual(await visibleOrder(), hdrOrderReset, "editing the flat list preserves the grouped order");
    await clickKey("sw-resultGroups");
    assert.deepEqual(await visibleOrder(), ["working", "settled", "snoozed"], "flat order restored");
    await clickKey("sec-up-snoozed");
    await clickKey("sec-down-active");
    assert.equal((await snap()).vis.find(x => x.tag === "HDR:working").top < (await snap()).vis.find(x => x.tag === "ROW:s1").top, true);
    await clickKey("sec-order-reset");
    assert.deepEqual(await visibleOrder(), ["working", "snoozed", "settled"]);
    await ev(`document.querySelector('[data-focus="sw-resultGroups"]').click(); 1`);
    await frames();
    assert.equal((await snap()).olderHidden, true, "Older pauses again when Result Groups turns back on");
    assert.deepEqual(await visibleOrder(), hdrOrderReset, "Working stays between its original neighbours");

    // 6. Auto-Fit integration inside constrained 760px viewport (~1400px natural content -> folds every crowded group so all headers + first rows fit!)
    await ev(`document.getElementById("vp").style.height = "760px"; window.__RG__.state.mode = "autofit"; window.__RG__.render(); 1`);
    await new Promise((r) => setTimeout(r, 120));
    await frames();
    const fitCheck = await ev(`(() => {
      const vp = document.getElementById("vp").getBoundingClientRect();
      const hdrs = ["needs-input", "dont-settle", "read-first"].map((id) => {
        const el = document.querySelector('[data-t3x="rg-hdr-' + id + '"]');
        const r = el.getBoundingClientRect();
        return { id, inView: r.top >= vp.top - 1 && r.bottom <= vp.bottom + 1, top: r.top };
      });
      const moreNeeds = document.querySelector('[data-t3x="fit-more-needs-input"]');
      const n1 = document.querySelector('li[data-thread-item="env:n1"]').getBoundingClientRect();
      const hdrDont = document.querySelector('[data-t3x="rg-hdr-dont-settle"]').getBoundingClientRect();
      const mRect = moreNeeds ? moreNeeds.getBoundingClientRect() : null;
      return { hdrs, hasMore: Boolean(moreNeeds && !moreNeeds.hidden), moreBetween: Boolean(mRect && mRect.top >= n1.bottom - 2 && mRect.bottom <= hdrDont.top + 2) };
    })()`);
    for (const h of fitCheck.hdrs) assert.equal(h.inView, true, `Auto-Fit keeps ${h.id} header in view`);
    assert.equal(fitCheck.hasMore, true, "Auto-Fit adds 'N more' pill to crowded Needs input group");
    assert.equal(fitCheck.moreBetween, true, "'N more' pill sits visually between cut row and next section header");
    // Expand Needs input via Auto-Fit pill -> reveals all 6 Needs input rows!
    await ev(`document.querySelector('[data-t3x-fit-toggle="needs-input"]').click(); 1`);
    await frames();
    assert.equal(await ev(`document.querySelectorAll('li[data-t3x-rg="needs-input"]:not([data-t3x-fit-folded])').length`), 6);

    // 7. Native T3 topic group stays unified inside highest-urgency result group (Needs input)
    await ev(`document.getElementById("vp").style.height = "1120px"; window.__RG__.state.mode = "native-group"; window.__RG__.render(); 1`);
    await new Promise((r) => setTimeout(r, 120));
    await frames();
    const natTags = (await snap()).vis.map((x) => x.tag);
    const idxNeeds = natTags.indexOf("HDR:needs-input:2");
    const idxNgrp = natTags.indexOf("NGRP:group:active:g1");
    assert.ok(idxNeeds >= 0 && idxNgrp === idxNeeds + 1, `Native topic group sits right under Needs input (got ${natTags.join(", ")})`);
    assert.equal(natTags[idxNgrp + 1], "ROW:g-read", "Native group member 1 stays with its group header");
    assert.equal(natTags[idxNgrp + 2], "ROW:g-needs", "Native group member 2 stays with its group header");

    // 8. WCAG AA contrast >= 4.5:1 across ALL 6 themes (Stock Dark/Light, Ocean, Ember, Iris, Orange Dusk) + 140px narrow width!
    await ev(`window.__RG__.state.mode = "normal"; window.__RG__.render(); 1`);
    assert.equal(await ev(`(async () => {
      for (let i = 0; i < 60; i++) {
        if (document.querySelector('[data-t3x-rg-toggle="other"]')) return "ready";
        await new Promise((r) => setTimeout(r, 30));
      }
      return "missing";
    })()`), "ready");
    await frames();
    for (const [themeName, th] of Object.entries(THEMES)) {
      const readings = await ev(`(() => {
        const r = document.documentElement;
        r.classList.toggle("dark", ${Boolean(th.dark)});
        for (const [k, v] of Object.entries(${JSON.stringify(th.vars)})) r.style.setProperty(k, v);
        const rgb = (bgBase, col) => {
          const c = document.createElement("canvas"); c.width = 1; c.height = 1;
          const x = c.getContext("2d"); x.fillStyle = bgBase; x.fillRect(0, 0, 1, 1);
          x.fillStyle = col; x.fillRect(0, 0, 1, 1);
          return [...x.getImageData(0, 0, 1, 1).data.slice(0, 3)];
        };
        return ["needs-input", "dont-settle", "read-first", "other"].map((id) => {
          const btn = document.querySelector('[data-t3x-rg-toggle="' + id + '"]');
          const cs = getComputedStyle(btn);
          const bg = rgb(${JSON.stringify(th.sidebar)}, cs.backgroundColor);
          const bgCss = "rgb(" + bg.join(",") + ")";
          const fg = rgb(bgCss, cs.color);
          return { id, fg, bg };
        });
      })()`);
      for (const item of readings) {
        const ratio = cr(item.fg, item.bg);
        assert.ok(ratio >= 4.5, `${themeName}/${item.id} header contrast ${ratio.toFixed(2)} < 4.5`);
      }
    }
    // Narrow 140px sidebar check: every result group header stays cleanly inside the 140px rail
    await ev(`document.getElementById("vp").style.width = "140px"; 1`);
    await frames();
    const narrowCheck = await ev(`(() => {
      const vpR = document.getElementById("vp").getBoundingClientRect().right;
      const bad = [];
      for (const btn of document.querySelectorAll(".t3x-rg-btn")) {
        const r = btn.getBoundingClientRect();
        if (r.right > vpR + 1 || btn.scrollWidth > btn.clientWidth + 1) bad.push({ id: btn.dataset.t3xRgToggle, right: r.right, vpR, sw: btn.scrollWidth, cw: btn.clientWidth });
      }
      return bad;
    })()`);
    assert.deepEqual(narrowCheck, [], `140px narrow sidebar headers must stay within rail: ${JSON.stringify(narrowCheck)}`);

    // 9. Clean teardown removes all owned nodes, attributes, and inline style.order
    await ev(`window.t3xTeardown(); 1`);
    const leftover = await ev(`({
      hdrs: document.querySelectorAll('[data-t3x^="rg-hdr-"]').length,
      attrs: document.querySelectorAll('[data-t3x-rg], [data-t3x-rg-collapsed], [data-t3x-rg-ord], [data-t3x-rg-list], [data-t3x-rg-active], [data-t3x-rg-first], [data-t3x-rg-mid]').length,
      inlineOrders: [...document.querySelectorAll('#list > li')].filter((li) => li.style.order !== "").length,
    })`);
    assert.deepEqual(leftover, { hdrs: 0, attrs: 0, inlineOrders: 0 });
    assert.deepEqual(exceptions, [], `unexpected page exceptions: ${exceptions.join("; ")}`);
  } finally {
    clearTimeout(timer);
    try { ws?.close(); } catch {}
    try { chrome.kill("SIGKILL"); } catch {}
    server.closeAllConnections?.();
    server.close();
    try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 80 }); } catch {}
  }
});
