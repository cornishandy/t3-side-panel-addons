// Dynamic Auto-Fit Sections (Option A):
// - On by default (fitSections: true) inside a scrollable sidebar viewport ([data-slot="scroll-area-viewport"])
// - Keeps every section header + at least its first item in view without scrolling; prioritizes Working rows
// - Dynamically adapts to viewport height resize (grows on taller window, vanishes completely when all fit)
// - Clicking "N more" expands in place (stable anchor -> "Show fewer"), collapses back cleanly
// - Protected open thread (aria-current="page") and focused row stay visible; pointer-down hold never jumps button
// - Merges seamlessly with Settled shelfLimits (one honest count button, no duplicate Show more, hides settled:more)
// - Multi-select (Shift+click -> Escape), drag-and-drop pause, Settings toggle, 140px narrow width,
//   WCAG AA contrast >= 4.5:1 across all 5 T3 themes, and clean t3xTeardown.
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

const THEMES = {
  stockDark: {
    dark: true,
    vars: {
      "--sidebar": "#111111",
      "--sidebar-foreground": "oklch(97% 0 none)",
      "--sidebar-muted-foreground": "oklch(70.8% 0 none)",
      "--sidebar-border": "color-mix(in oklab, #ffffff 8%, transparent)",
      "--sidebar-row-hover": "color-mix(in oklab, #ffffff 4%, transparent)",
      "--sidebar-row-active": "color-mix(in oklab, #ffffff 4%, transparent)",
      "--info": "oklch(62.3% .214 259.815)",
      "--info-foreground": "oklch(70.7% .165 254.624)",
      "--warning": "oklch(76.9% .188 70.08)",
      "--warning-foreground": "oklch(82.8% .189 84.429)",
      "--primary": "oklch(57.1% .21 264)",
      "--ring": "oklch(57.1% .21 264)",
    },
  },
  stockLight: {
    dark: false,
    vars: {
      "--sidebar": "oklch(98.5% 0 none)",
      "--sidebar-foreground": "oklch(21% .006 285.885)",
      "--sidebar-muted-foreground": "oklch(55.2% .016 285.938)",
      "--sidebar-border": "oklch(92% .004 286.32)",
      "--sidebar-row-hover": "oklch(99.2% 0 0)",
      "--sidebar-row-active": "#ffffff",
      "--info": "oklch(62.3% .214 259.815)",
      "--info-foreground": "oklch(48.8% .243 264.376)",
      "--warning": "oklch(76.9% .188 70.08)",
      "--warning-foreground": "oklch(55.5% .163 48.998)",
      "--primary": "oklch(54.6% .245 262.881)",
      "--ring": "oklch(54.6% .245 262.881)",
    },
  },
  oceanDark: {
    dark: true,
    vars: {
      "--sidebar": "oklch(0.290387 0.032043 247.274)",
      "--sidebar-foreground": "oklch(0.990339 0.008411 325.64)",
      "--sidebar-muted-foreground": "oklch(0.69099 0.01395 266.424)",
      "--sidebar-border": "oklch(0.55859 0.019001 256.223 / 0.35)",
      "--sidebar-row-hover": "oklch(0.353381 0.042285 245.043)",
      "--sidebar-row-active": "oklch(0.393878 0.048778 244.179)",
      "--info": "oklch(62.3% .214 259.815)",
      "--info-foreground": "oklch(70.7% .165 254.624)",
      "--warning": "oklch(0.772406 0.172798 65.367)",
      "--warning-foreground": "oklch(0.829017 0.171221 81.038)",
      "--primary": "oklch(0.758933 0.105833 241.548)",
      "--ring": "oklch(0.758933 0.105833 241.548)",
    },
  },
  emberDark: {
    dark: true,
    vars: {
      "--sidebar": "oklch(0.293349 0.029554 46.882)",
      "--sidebar-foreground": "oklch(0.990339 0.008411 325.64)",
      "--sidebar-muted-foreground": "oklch(0.691874 0.012538 24.638)",
      "--sidebar-border": "oklch(0.560372 0.016998 36.179 / 0.35)",
      "--sidebar-row-hover": "oklch(0.356163 0.042933 49.385)",
      "--sidebar-row-active": "oklch(0.396617 0.051353 50.201)",
      "--info": "oklch(62.3% .214 259.815)",
      "--info-foreground": "oklch(70.7% .165 254.624)",
      "--warning": "oklch(0.772406 0.172798 65.367)",
      "--warning-foreground": "oklch(0.829017 0.171221 81.038)",
      "--primary": "oklch(0.762174 0.124117 52.082)",
      "--ring": "oklch(0.762174 0.124117 52.082)",
    },
  },
  irisDark: {
    dark: true,
    vars: {
      "--sidebar": "oklch(0.266743 0.044689 294.138)",
      "--sidebar-foreground": "oklch(0.990339 0.008411 325.64)",
      "--sidebar-muted-foreground": "oklch(0.668773 0.021522 302.949)",
      "--sidebar-border": "oklch(0.545895 0.027522 299.871 / 0.35)",
      "--sidebar-row-hover": "oklch(0.320808 0.062152 294.23)",
      "--sidebar-row-active": "oklch(0.355677 0.073167 294.217)",
      "--info": "oklch(62.3% .214 259.815)",
      "--info-foreground": "oklch(70.7% .165 254.624)",
      "--warning": "oklch(0.772406 0.172798 65.367)",
      "--warning-foreground": "oklch(0.829017 0.171221 81.038)",
      "--primary": "oklch(0.671712 0.169136 293.929)",
      "--ring": "oklch(0.671712 0.169136 293.929)",
    },
  },
  orangeDusk: {
    dark: true,
    vars: {
      "--sidebar": "#DCA66F",
      "--sidebar-foreground": "#1F1308",
      "--sidebar-muted-foreground": "#3B220B",
      "--sidebar-border": "#BA8450",
      "--sidebar-row-hover": "#E6B37D",
      "--sidebar-row-active": "#EEBE8C",
      "--info": "#042F5E",
      "--info-foreground": "#EFF8FF",
      "--warning": "#521700",
      "--warning-foreground": "#FFF4E6",
      "--primary": "#7D2C00",
      "--ring": "#8A3300",
    },
  },
  yellowDusk: {
    dark: true,
    vars: {
      "--sidebar": "#CAB76B",
      "--sidebar-foreground": "#1C1708",
      "--sidebar-muted-foreground": "#31270A",
      "--sidebar-border": "#AC994E",
      "--sidebar-row-hover": "#D5C377",
      "--sidebar-row-active": "#DFCE85",
      "--info": "#063566",
      "--info-foreground": "#EFF8FF",
      "--warning": "#662000",
      "--warning-foreground": "#FFF6E6",
      "--primary": "#6D4700",
      "--ring": "#784F00",
    },
  },
};

const PAGE = `<!doctype html><html class="dark"><head><meta charset="utf-8"><style>
@layer utilities {
  :root {
    --foreground:#eee; --background:#151515; --border:#444; --popover:#222; --muted-foreground:#a1a1aa;
    --sidebar:#111111; --sidebar-foreground:#f4f4f5; --sidebar-muted-foreground:#a1a1aa;
    --sidebar-row-hover:rgba(255,255,255,0.05); --sidebar-row-active:rgba(255,255,255,0.08);
    --accent:#2a2a2a; --primary:#7aa2ff; --ring:#7aa2ff;
    --info:#3b82f6; --info-foreground:#93c5fd; --warning:#f59e0b; --warning-foreground:#fde68a;
    --font-sans:Arial,sans-serif; --font-mono:Menlo,monospace; --sidebar-content-inset:6px; --sidebar-row-content-inset:8px;
    color-scheme:dark;
  }
  body { margin:0; background:#151515; color:#eee; font:14px/1.4 var(--font-sans); }
  #vp { width:260px; height:520px; overflow-y:auto; overflow-x:hidden; background:var(--sidebar); color:var(--sidebar-foreground); }
  #side { display:flex; flex-direction:column; min-height:100%; }
  #grp { display:flex; flex-direction:column; flex:1; padding:6px; }
  #list { margin:0; padding:0; list-style:none; display:flex; flex-direction:column; gap:1px; flex:1; }
  li { list-style:none; }
  .mt-auto { margin-top:auto; }
  .h-8 { height:32px; }
  .flex { display:flex; } .flex-1 { flex:1; } .min-w-0 { min-width:0; } .items-center { align-items:center; } .gap-2 { gap:8px; }
  .px-2 { padding-inline:8px; } .rounded-md { border-radius:6px; } .text-xs { font-size:12px; } .text-sm { font-size:13px; }
  .w-full { width:100%; } .truncate { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; } .invisible { visibility:hidden; }
  .card-row { display:flex; align-items:center; gap:6px; height:32px; padding:0 8px; border-radius:6px; }
  .slim-row { display:flex; align-items:center; gap:6px; height:28px; padding:0 8px; border-radius:6px; }
  .row-btn { border:0; background:transparent; color:inherit; font:inherit; text-align:left; flex:1; min-width:0; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; cursor:pointer; padding:0; }
  .shelf-toggle { display:flex; align-items:center; gap:8px; width:100%; height:30px; padding:0 8px; border:0; border-radius:6px; background:transparent; color:var(--sidebar-muted-foreground); font-size:12px; cursor:pointer; text-align:left; }
  .more-native { display:flex; align-items:center; width:100%; height:28px; padding:0 8px; border:0; background:transparent; color:var(--sidebar-muted-foreground); font-size:12px; cursor:pointer; text-align:left; }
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
window.__FIT__ = (() => {
  const state = {
    pinned: 2,
    active: 14,
    working: 3,
    snoozed: 4,
    settled: 10,
    workingOpen: true,
    snoozedOpen: false,
    settledOpen: true,
    routeId: "a1",
    scope: "all",
    dragging: false,
  };
  const ul = document.getElementById("list");
  const side = document.getElementById("side");
  function makeRow(id, shelf, title, age) {
    const li = document.createElement("li");
    li.setAttribute("data-thread-item", "env-1:" + id);
    li.className = "list-none";
    const row = document.createElement("div");
    const isSlim = shelf === "snoozed" || shelf === "settled";
    row.setAttribute("data-testid", isSlim ? "sidebar-row-slim" : "sidebar-row-card");
    if (shelf) row.setAttribute("data-sidebar-parent", "shelf:" + shelf);
    if (state.routeId === id) row.setAttribute("aria-current", "page");
    row.className = isSlim ? "slim-row" : "card-row";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "row-btn";
    btn.textContent = title;
    btn.addEventListener("click", () => {
      state.routeId = id;
      for (const el of ul.querySelectorAll('[aria-current="page"]')) el.removeAttribute("aria-current");
      row.setAttribute("aria-current", "page");
    });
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
    side.setAttribute("data-sidebar-scope", state.scope);
    ul.innerHTML = "";
    const pHead = document.createElement("li");
    pHead.setAttribute("data-testid", "sidebar-pinned-header");
    ul.appendChild(pHead);
    for (let i = 1; i <= state.pinned; i++) ul.appendChild(makeRow("p" + i, null, "Pinned thread " + i, i + "h"));
    const pDiv = document.createElement("li");
    pDiv.setAttribute("data-testid", "sidebar-pinned-divider");
    ul.appendChild(pDiv);

    const aPh = document.createElement("li");
    aPh.setAttribute("data-testid", "sidebar-active-placeholder");
    if (state.dragging) aPh.innerHTML = "<div>Drop active</div>";
    ul.appendChild(aPh);
    for (let i = 1; i <= state.active; i++) ul.appendChild(makeRow("a" + i, null, "Open thread number " + i, (i * 5) + "m"));

    if (state.working > 0) {
      ul.appendChild(makeHeader("working", "Working", state.working, state.workingOpen, true, () => {
        state.workingOpen = !state.workingOpen;
        render();
      }));
      if (state.workingOpen) {
        for (let i = 1; i <= state.working; i++) ul.appendChild(makeRow("w" + i, "working", "Working task " + i, "Working"));
      }
    }
    if (state.snoozed > 0) {
      ul.appendChild(makeHeader("snoozed", "Snoozed", state.snoozed, state.snoozedOpen, state.working === 0, () => {
        state.snoozedOpen = !state.snoozedOpen;
        render();
      }));
      if (state.snoozedOpen) {
        for (let i = 1; i <= state.snoozed; i++) ul.appendChild(makeRow("sn" + i, "snoozed", "Snoozed item " + i, "in " + (i * 2) + "h"));
      }
    }
    ul.appendChild(makeHeader("settled", "Settled", state.settled + 25, state.settledOpen, state.working === 0 && state.snoozed === 0, () => {
      state.settledOpen = !state.settledOpen;
      render();
    }));
    const stPh = document.createElement("li");
    stPh.setAttribute("data-testid", "sidebar-settled-placeholder");
    ul.appendChild(stPh);
    if (state.settledOpen) {
      for (let i = 1; i <= state.settled; i++) ul.appendChild(makeRow("st" + i, "settled", "Settled thread " + i, i + "h"));
      const moreLi = document.createElement("li");
      const moreBtn = document.createElement("button");
      moreBtn.type = "button";
      moreBtn.className = "more-native";
      moreBtn.setAttribute("data-sidebar-row", "settled:more");
      moreBtn.setAttribute("data-sidebar-parent", "shelf:settled");
      moreBtn.textContent = "Show 25 more";
      moreLi.appendChild(moreBtn);
      ul.appendChild(moreLi);
    }
  }
  render();
  return { state, render };
})();
window.__T3X_PICK_TEST__ = {};
</script>
<script src="/extras.js"></script>
</body></html>`;

test("dynamic auto-fit sections (Option A): viewport fit, resize, Working priority, merged shelves, protection, contrast, and teardown", { timeout: 90_000 }, async () => {
  const CHROME = newestHeadlessChrome();
  assert.ok(fs.existsSync(CHROME), `headless Chrome missing: ${CHROME}`);
  const server = http.createServer((req, res) => {
    const name = new URL(req.url, "http://x").pathname;
    const file = { "/extras.css": "text/css", "/extras.js": "text/javascript" }[name];
    res.writeHead(200, { "Content-Type": `${file || "text/html"}; charset=utf-8`, "Cache-Control": "no-store" });
    if (name === "/font-catalog") return res.end('{"families":[]}');
    if (name === "/grouping") return res.end('{"ok":false,"threads":[]}');
    if (name !== "/" && !file) return res.end("{}");
    res.end(file ? fs.readFileSync(path.join(SRC, "public", name.slice(1)), "utf8").replace('const BASE = "http://127.0.0.1:8793/";', 'const BASE = location.origin + "/";') : PAGE);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "t3x-fit-"));
  const chrome = spawn(CHROME, ["--headless", "--disable-gpu", "--hide-scrollbars", `--user-data-dir=${profile}`, "--remote-debugging-port=0", "--window-size=1100,900", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  const killTimer = setTimeout(() => chrome.kill("SIGKILL"), 85_000);
  let ws;
  try {
    let wsUrl = "";
    for (let i = 0; i < 100 && !wsUrl; i++) {
      await new Promise((r) => setTimeout(r, 100));
      try {
        const [port] = fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n");
        wsUrl = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === "page")?.webSocketDebuggerUrl ?? "";
      } catch {}
    }
    assert.ok(wsUrl, "no debugger page");
    ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => { ws.addEventListener("open", resolve, { once: true }); ws.addEventListener("error", reject, { once: true }); });
    let id = 0;
    const pending = new Map();
    const exceptions = [];
    ws.addEventListener("message", (event) => {
      const m = JSON.parse(event.data);
      if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
      else if (m.method === "Runtime.exceptionThrown") exceptions.push(m.params?.exceptionDetails?.exception?.description ?? "exception");
    });
    const send = (method, params = {}) => new Promise((resolve) => { const n = ++id; pending.set(n, resolve); ws.send(JSON.stringify({ id: n, method, params })); });
    const ev = async (expression) => {
      const m = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (m.result?.exceptionDetails) throw new Error(JSON.stringify(m.result.exceptionDetails).slice(0, 900));
      return m.result?.result?.value;
    };
    const settle = () => ev(`new Promise(r => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(() => r(1))), 350))`);
    const frames = () => ev(`new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(1))))`);
    const mouse = (type, x, y, button = "left", clickCount = 1) => send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" ? "none" : button, clickCount: type === "mouseMoved" ? 0 : clickCount });
    const realClick = async (sel, holdMs = 0) => {
      const pos = await ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); const b = el.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
      await mouse("mouseMoved", pos.x, pos.y);
      await frames();
      await mouse("mousePressed", pos.x, pos.y);
      if (holdMs) await new Promise((r) => setTimeout(r, holdMs));
      await mouse("mouseReleased", pos.x, pos.y);
      await settle();
    };
    const forcePseudo = async (selector, forcedPseudoClasses) => {
      const doc = await send("DOM.getDocument", { depth: -1 });
      const q = await send("DOM.querySelector", { nodeId: doc.result.root.nodeId, selector });
      assert.ok(q.result?.nodeId, `missing node for ${selector}`);
      await send("CSS.forcePseudoState", { nodeId: q.result.nodeId, forcedPseudoClasses });
      await frames();
    };
    const snap = () => ev(`(() => {
      const vp = document.getElementById("vp");
      const vpRect = vp.getBoundingClientRect();
      const inView = (el) => {
        if (!el || !el.checkVisibility()) return false;
        const r = el.getBoundingClientRect();
        return r.top >= vpRect.top - 1 && r.bottom <= vpRect.bottom + 2;
      };
      const rowsByPrefix = (pre) => [...document.querySelectorAll('li[data-thread-item^="env-1:' + pre + '"]')];
      const vis = (pre) => rowsByPrefix(pre).filter(li => li.checkVisibility()).map(li => li.getAttribute("data-thread-item").slice(6));
      const fitBtn = (sec) => {
        const li = document.querySelector('li[data-t3x="fit-more-' + sec + '"]');
        const btn = li?.querySelector("button");
        return li && !li.hidden && li.checkVisibility() ? {
          text: btn.textContent.trim(),
          expanded: btn.getAttribute("aria-expanded"),
          top: btn.getBoundingClientRect().top,
          prev: li.previousElementSibling?.getAttribute?.("data-thread-item")?.slice(6) ?? null,
        } : null;
      };
      const shelfMoreSettled = document.querySelector('li[data-t3x="shelf-more-settled"]');
      const nativeMore = document.querySelector('button[data-sidebar-row="settled:more"]');
      return {
        vpH: vp.clientHeight,
        scrollH: vp.scrollHeight,
        overflows: vp.scrollHeight > vp.clientHeight + 2,
        pinnedVis: vis("p"),
        activeVis: vis("a"),
        workingVis: vis("w"),
        snoozedVis: vis("sn"),
        settledVis: vis("st"),
        workingHeaderInView: inView(document.querySelector('[data-testid="sidebar-working-header"]')),
        workingFirstInView: inView(document.querySelector('li[data-thread-item="env-1:w1"]')),
        snoozedHeaderInView: inView(document.querySelector('[data-testid="sidebar-snoozed-header"]')),
        settledHeaderInView: inView(document.querySelector('[data-testid="sidebar-settled-header"]')),
        settledFirstInView: inView(document.querySelector('li[data-thread-item="env-1:st1"]')),
        fitActive: fitBtn("active"),
        fitWorking: fitBtn("working"),
        fitSettled: fitBtn("settled"),
        shelfMoreSettledVis: Boolean(shelfMoreSettled && shelfMoreSettled.checkVisibility()),
        nativeMoreVis: Boolean(nativeMore && nativeMore.checkVisibility()),
        hasFitAttr: document.documentElement.hasAttribute("data-t3x-fit"),
      };
    })()`);

    await send("Runtime.enable");
    await send("Page.enable");
    await send("DOM.enable");
    await send("CSS.enable");
    const url = `http://127.0.0.1:${server.address().port}/`;
    await send("Page.navigate", { url });
    await settle();
    await ev(`localStorage.removeItem("t3x:settings:v1"), 1`);
    await send("Page.navigate", { url });
    assert.equal(await ev(`(async () => {
      for (let i = 0; i < 100; i++) {
        if (window.__T3X_PICK_TEST__?.openPanel && document.querySelector('li[data-t3x="fit-more-active"]:not([hidden])')) return "ready";
        await new Promise(r => setTimeout(r, 50));
      }
      return "missing";
    })()`), "ready");
    await settle();

    // 1. Default ON at 520px: every section header & first item fits inside the 520px viewport with ZERO scrolling, and all 3 Working rows shine!
    let s = await snap();
    assert.equal(s.hasFitAttr, true);
    assert.equal(s.overflows, false, `sidebar must fit inside viewport without scrolling (scrollH=${s.scrollH}, vpH=${s.vpH})`);
    assert.deepEqual(s.pinnedVis, ["p1", "p2"], "both Pinned items visible");
    assert.deepEqual(s.workingVis, ["w1", "w2", "w3"], "all 3 Working items prioritized in view");
    assert.equal(s.workingHeaderInView, true);
    assert.equal(s.workingFirstInView, true);
    assert.equal(s.snoozedHeaderInView, true);
    assert.equal(s.settledHeaderInView, true);
    assert.equal(s.settledFirstInView, true);
    assert.ok(s.activeVis.length >= 1 && s.activeVis.length < 14, `Active trimmed cleanly (${s.activeVis.length}/14)`);
    assert.equal(s.fitActive?.text, `${14 - s.activeVis.length} more`);
    // Settled has 10 mounted rows, shelfLimits caps to 3 (7 hidden); at 520px fit folds 2 of those 3 -> single merged "9 more" button!
    if (s.settledVis.length < 3) {
      assert.equal(s.fitSettled?.text, `${10 - s.settledVis.length} more`, "Settled merges fit + shelfLimits hidden count");
      assert.equal(s.shelfMoreSettledVis, false, "no duplicate shelf-more-settled button");
      assert.equal(s.nativeMoreVis, false, "native settled:more hidden while folded");
    }

    // 2. Dynamic resize taller (520px -> 760px -> 1400px): Active expands dynamically; at 1400px all 14 Active rows show & fit-more-active vanishes!
    const count520 = s.activeVis.length;
    await ev(`document.getElementById("vp").style.height = "760px"; 1`);
    await settle();
    s = await snap();
    assert.equal(s.overflows, false);
    assert.ok(s.activeVis.length > count520, `taller viewport reveals more Open rows (${s.activeVis.length} > ${count520})`);
    await ev(`document.getElementById("vp").style.height = "1400px"; 1`);
    await settle();
    s = await snap();
    assert.equal(s.activeVis.length, 14, "1400px viewport fits all 14 Open threads naturally");
    assert.equal(s.fitActive, null, "no fit-more-active when everything fits");
    // Resize back to 520px -> dynamically refolds!
    await ev(`document.getElementById("vp").style.height = "520px"; 1`);
    await settle();
    s = await snap();
    assert.equal(s.overflows, false);
    assert.equal(s.activeVis.length, count520, "shrinking back restores exact dynamic fit");

    // 3. Click "N more" on Active -> expands all 14 in place, anchor top stays IDENTICAL (P6), flips to "Show fewer"; click again collapses back!
    const topBefore = s.fitActive.top;
    const prevBefore = s.fitActive.prev;
    await realClick('[data-t3x-fit-toggle="active"]');
    s = await snap();
    assert.equal(s.activeVis.length, 14, "clicking N more reveals all 14 Active rows");
    assert.equal(s.fitActive?.text, "Show fewer");
    assert.equal(s.fitActive?.expanded, "true");
    assert.equal(s.fitActive?.prev, prevBefore, "Show fewer stays anchored right after the exact same row");
    assert.ok(Math.abs(s.fitActive.top - topBefore) <= 1, `button never jumps vertically (${s.fitActive.top} vs ${topBefore})`);
    await realClick('[data-t3x-fit-toggle="active"]');
    s = await snap();
    assert.equal(s.activeVis.length, count520, "Show fewer snaps cleanly back to auto-fit");
    assert.equal(s.overflows, false);

    // 4. Merged Settled toggle: clicking "9 more" on Settled reveals all 10 mounted rows with ONE "Show fewer"; clicking "Show fewer" restores!
    await ev(`document.getElementById("vp").style.height = "460px"; 1`);
    await settle();
    s = await snap();
    assert.equal(s.settledVis.length, 1, "at 460px Settled keeps 1st item visible");
    assert.equal(s.fitSettled?.text, "9 more");
    assert.equal(s.shelfMoreSettledVis, false, "zero duplicate shelf-more button");
    await realClick('[data-t3x-fit-toggle="settled"]');
    s = await snap();
    assert.equal(s.settledVis.length, 10, "clicking merged 9 more reveals all 10 mounted Settled rows");
    assert.equal(s.fitSettled?.text, "Show fewer");
    assert.equal(s.shelfMoreSettledVis, false, "still only ONE Show fewer button when expanded");
    assert.equal(s.nativeMoreVis, true, "native Show 25 more available once all 10 mounted rows are visible");
    await realClick('[data-t3x-fit-toggle="settled"]');
    s = await snap();
    assert.equal(s.settledVis.length, 1, "clicking Show fewer collapses Settled back cleanly");
    assert.equal(s.fitSettled?.text, "9 more");
    assert.equal(s.shelfMoreSettledVis, false);
    assert.equal(s.nativeMoreVis, false);

    // 5. Protected open thread below cut (a10) + pointer-down hold stability while row has focus!
    await ev(`document.getElementById("vp").style.height = "520px"; window.__FIT__.state.routeId = "a10"; window.__FIT__.render(); 1`);
    await settle();
    s = await snap();
    assert.ok(s.activeVis.includes("a1"), "first Active row stays visible");
    assert.ok(s.activeVis.includes("a10"), "open route thread a10 stays visible even below cut");
    const a10PrevBefore = s.fitActive.prev;
    await ev(`document.querySelector('li[data-thread-item="env-1:a1"] button').focus(); 1`);
    await frames();
    await realClick('[data-t3x-fit-toggle="active"]', 140);
    s = await snap();
    assert.equal(s.activeVis.length, 14, "holding pointer on N more while a1 has focus still expands cleanly");
    assert.equal(s.fitActive?.prev, a10PrevBefore, "expanding while a10 is open keeps Show fewer anchored after the exact same row");
    await realClick('[data-t3x-fit-toggle="active"]');

    // 5b. Thread click stability: pressing & holding (140ms) then clicking ANY visible thread row
    // (including last visible row above "N more" in Active/Working and rows inside expanded Settled/Active)
    // must shift ZERO rows mid-press or post-click and must always navigate to the exact clicked thread!
    const measureVisibleRects = () => ev(`(() => {
      const out = {};
      for (const li of document.querySelectorAll('li[data-thread-item], li[data-t3x^="fit-more-"]')) {
        if (!li.checkVisibility()) continue;
        const key = li.getAttribute("data-thread-item")?.slice(6) ?? li.getAttribute("data-t3x");
        out[key] = Math.round(li.getBoundingClientRect().top);
      }
      return out;
    })()`);
    const clickRowAndAssertZeroShift = async (threadId, label) => {
      const sel = `li[data-thread-item="env-1:${threadId}"] button.row-btn`;
      const before = await measureVisibleRects();
      assert.ok(threadId in before, `${label}: ${threadId} must be visible before click`);
      const pos = await ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); el.scrollIntoView({ block: "nearest" }); const b = el.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
      await frames();
      const beforeScrolled = await measureVisibleRects();
      await mouse("mouseMoved", pos.x, pos.y);
      await frames();
      await mouse("mousePressed", pos.x, pos.y);
      await new Promise((r) => setTimeout(r, 140)); // longer than multiple rAF + setTimeout(0) ticks!
      const during = await measureVisibleRects();
      assert.deepEqual(during, beforeScrolled, `${label}: zero rows shift during mousedown hold on ${threadId}`);
      await mouse("mouseReleased", pos.x, pos.y);
      await settle();
      assert.equal(await ev(`window.__FIT__.state.routeId`), threadId, `${label}: click lands on ${threadId}`);
      const after = await measureVisibleRects();
      assert.deepEqual(after, beforeScrolled, `${label}: zero rows shift after click on ${threadId}`);
    };
    await ev(`Object.assign(window.__FIT__.state, { working: 6, active: 12, snoozedOpen: true, settledOpen: true, routeId: "a1" }); document.getElementById("vp").style.height = "660px"; window.__FIT__.render(); 1`);
    await settle();
    s = await snap();
    const lastActive = s.activeVis[s.activeVis.length - 1];
    const lastWorking = s.workingVis[s.workingVis.length - 1];
    assert.ok(s.activeVis.length >= 2 && s.activeVis.length < 12 && s.workingVis.length >= 3 && s.workingVis.length < 6, `folded Active (${s.activeVis.length}/12) and Working (${s.workingVis.length}/6) have multiple visible rows`);
    await clickRowAndAssertZeroShift(lastActive, "last visible Active row above N more");
    await clickRowAndAssertZeroShift("p2", "Pinned row");
    await clickRowAndAssertZeroShift(lastWorking, "last visible Working row above N more");
    await clickRowAndAssertZeroShift("w1", "first Working row");
    await clickRowAndAssertZeroShift("sn1", "Snoozed row");
    await clickRowAndAssertZeroShift("st1", "Settled row");
    await clickRowAndAssertZeroShift("a1", "first Active row");
    // Expand Settled and click a deep row (st6): must NOT fold rows in Active above or yank st6 under the cursor!
    await realClick('[data-t3x-fit-toggle="settled"]');
    await clickRowAndAssertZeroShift("st6", "deep row inside expanded Settled");
    await ev(`document.querySelector('[data-t3x-fit-toggle="settled"]').scrollIntoView({ block: "nearest" }); 1`);
    await frames();
    await realClick('[data-t3x-fit-toggle="settled"]');
    // Navigate back to a1 (clears below-cut st6 protection), then expand Active and click deep row (a8) and anchor row!
    await ev(`document.querySelector('li[data-thread-item="env-1:a1"] button.row-btn').scrollIntoView({ block: "nearest" }); 1`);
    await frames();
    await realClick('li[data-thread-item="env-1:a1"] button.row-btn', 140);
    assert.equal(await ev(`window.__FIT__.state.routeId`), "a1");
    await ev(`document.querySelector('[data-t3x-fit-toggle="active"]').scrollIntoView({ block: "nearest" }); 1`);
    await frames();
    await realClick('[data-t3x-fit-toggle="active"]');
    await clickRowAndAssertZeroShift("a8", "deep row inside expanded Active");
    await clickRowAndAssertZeroShift(lastActive, "row at anchor inside expanded Active");
    await ev(`document.querySelector('[data-t3x-fit-toggle="active"]').scrollIntoView({ block: "nearest" }); 1`);
    await frames();
    await realClick('[data-t3x-fit-toggle="active"]');
    await ev(`document.getElementById("vp").style.height = "520px"; Object.assign(window.__FIT__.state, { working: 3, active: 14, snoozedOpen: false, settledOpen: true, routeId: "a1" }); window.__FIT__.render(); 1`);
    await settle();

    // 6. Heavy Working (6 Working, 10 Open, Snoozed open):
    // First at tight 520px (all 5 sections open) -> every section keeps >=1 row with zero overflow;
    // then at 600px -> Working gets prioritized >=3 rows + blue-tinted fit pill; multi-select unhides everything; Escape restores!
    await ev(`Object.assign(window.__FIT__.state, { working: 6, active: 10, snoozedOpen: true, routeId: "a1" }); window.__FIT__.render(); 1`);
    await settle();
    s = await snap();
    assert.equal(s.overflows, false, "all 5 open sections fit cleanly inside 520px");
    assert.ok(s.workingVis.length >= 1 && s.snoozedVis.length >= 1 && s.settledVis.length >= 1, "every open section keeps >=1 item at 520px");
    await ev(`document.getElementById("vp").style.height = "600px"; 1`);
    await settle();
    s = await snap();
    assert.equal(s.overflows, false);
    assert.ok(s.workingVis.length >= 3 && s.workingVis.length < 6, `Working gets >=3 rows (${s.workingVis.length}/6)`);
    assert.ok(s.fitWorking, "Working has its own fit-more toggle when > budget");
    assert.ok(s.snoozedVis.length >= 1 && s.settledVis.length >= 1, "Snoozed and Settled each keep >=1 item visible");

    // Shift-click unhides all folded rows; Escape restores.
    await ev(`document.querySelector('li[data-thread-item="env-1:a1"]').dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true })); 1`);
    await frames();
    s = await snap();
    assert.equal(s.activeVis.length, 10, "Shift-click reveals all Active rows");
    assert.equal(s.workingVis.length, 6, "Shift-click reveals all Working rows");
    assert.equal(s.fitActive, null, "fit toggles step aside during multi-select");
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await frames();
    s = await snap();
    assert.ok(s.activeVis.length < 10 && s.workingVis.length < 6, "Escape restores auto-fit");

    // 7. WCAG AA contrast >= 4.5:1 across all 5 T3 themes for default, working, and snoozed fit pills (rest + hover)!
    const readPillContrast = () => ev(`(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 1; canvas.height = 1;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      const blend = (color, base = [0, 0, 0]) => {
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = "rgb(" + base.join(",") + ")";
        ctx.fillRect(0, 0, 1, 1);
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, 1, 1);
        return [...ctx.getImageData(0, 0, 1, 1).data.slice(0, 3)];
      };
      const lum = ([r, g, b]) => {
        const lin = c => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
        return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
      };
      const cr = (a, b) => { const l1 = lum(a), l2 = lum(b); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };
      const sideBg = blend(getComputedStyle(document.getElementById("vp")).backgroundColor);
      const out = {};
      for (const sec of ["active", "working", "snoozed"]) {
        const btn = document.querySelector('[data-t3x-fit-toggle="' + sec + '"]');
        if (!btn) continue;
        const pill = btn.querySelector(".t3x-fit-pill");
        const bcs = getComputedStyle(btn);
        const pcs = getComputedStyle(pill);
        const btnSurf = blend(bcs.backgroundColor, sideBg);
        const pillSurf = blend(pcs.backgroundColor, btnSurf);
        const fg = blend(pcs.color, pillSurf);
        out[sec] = cr(fg, pillSurf);
      }
      return out;
    })()`);
    for (const [themeKey, th] of Object.entries(THEMES)) {
      await ev(`(() => {
        const r = document.documentElement;
        r.classList.toggle("dark", ${Boolean(th.dark)});
        for (const [k, v] of Object.entries(${JSON.stringify(th.vars)})) r.style.setProperty(k, v);
        return 1;
      })()`);
      await frames();
      const restCR = await readPillContrast();
      assert.ok(restCR.active && restCR.working && restCR.snoozed, `all 3 pill tones present in ${themeKey}`);
      for (const [sec, ratio] of Object.entries(restCR)) {
        assert.ok(ratio >= 4.5, `${themeKey} ${sec} rest fit-pill contrast ${ratio.toFixed(2)}:1 < 4.5:1`);
      }
      for (const sec of ["active", "working", "snoozed"]) {
        await forcePseudo(`[data-t3x-fit-toggle="${sec}"]`, ["hover"]);
        const hovCR = await readPillContrast();
        assert.ok(hovCR[sec] >= 4.5, `${themeKey} ${sec} hover fit-pill contrast ${hovCR[sec].toFixed(2)}:1 < 4.5:1`);
        await forcePseudo(`[data-t3x-fit-toggle="${sec}"]`, []);
      }
    }

    // 8. Narrow 140px sidebar: fit-more pill stays cleanly inside width with zero horizontal overflow.
    await ev(`document.getElementById("vp").style.width = "140px"; 1`);
    await settle();
    const narrowOk = await ev(`(() => {
      const vp = document.getElementById("vp");
      const btn = document.querySelector('[data-t3x-fit-toggle="active"]');
      return { overflowX: vp.scrollWidth > vp.clientWidth + 1, btnW: btn.getBoundingClientRect().width, vpW: vp.clientWidth };
    })()`);
    assert.equal(narrowOk.overflowX, false, "no horizontal overflow at 140px sidebar width");
    assert.ok(narrowOk.btnW <= narrowOk.vpW, "fit button stays within 140px viewport");

    // 9. Settings switch turns Auto-fit sections cleanly OFF and back ON.
    await ev(`window.__T3X_PICK_TEST__.openPanel(document.getElementById("anchor")); 1`);
    await frames();
    await ev(`(() => { const d = document.querySelector(".t3x-more"); if (!d.open) d.querySelector("summary").click(); return 1; })()`);
    await frames();
    const swText = await ev(`document.querySelector('[data-focus="sw-fitSections"]')?.closest(".t3x-set")?.textContent || ""`);
    assert.match(swText, /Auto-fit sections/);
    await ev(`document.querySelector('[data-focus="sw-fitSections"]').click(); 1`);
    await settle();
    s = await snap();
    assert.equal(s.hasFitAttr, false);
    assert.equal(s.activeVis.length, 10, "switching Auto-fit sections off reveals every Active row");
    assert.equal(s.workingVis.length, 6, "switching Auto-fit sections off reveals every Working row");
    assert.equal(s.fitActive, null);
    await ev(`document.querySelector('[data-focus="sw-fitSections"]').click(); 1`);
    await settle();
    s = await snap();
    assert.equal(s.hasFitAttr, true);
    assert.equal(s.overflows, false, "switching Auto-fit sections back on restores fit");

    // Pre-existing limits are authoritative even in a crowded 140px panel.
    await ev(`(() => {
      window.__FIT__.state.settledOpen = true;
      window.__FIT__.state.settled = 10;
      window.__FIT__.render();
      window.dispatchEvent(new StorageEvent("storage", { key: "t3x:settings:v1",
        newValue: JSON.stringify({fitSections: true, settledRule: {unit:"rows", value:5}}) }));
      return 1;
    })()`);
    await settle();
    assert.equal((await snap()).settledVis.length, 5, "saved five-row rule survives Auto-fit");
    await ev(`document.querySelector('[data-focus="limit-settled"]').click(); document.querySelector('[data-focus="shelf-unit-settled-all"]').click(); 1`);
    await settle();
    assert.equal((await snap()).settledVis.length, 10, "No limit restores all mounted rows");
    // 10. Clean t3xTeardown removes all fit attributes & owned toggle nodes.
    await ev(`window.t3xTeardown(); 1`);
    await frames();
    assert.equal(await ev(`document.querySelectorAll('[data-t3x-fit-folded], [data-t3x-fit-shelf], [data-t3x-fit-hide-settled-more], [data-t3x^="fit-more-"]').length`), 0);
    assert.equal(await ev(`document.documentElement.hasAttribute("data-t3x-fit")`), false);

    assert.deepEqual(exceptions, []);
  } finally {
    clearTimeout(killTimer);
    try { ws?.close(); } catch {}
    chrome.kill("SIGKILL");
    await new Promise((resolve) => {
      if (chrome.exitCode != null || chrome.signalCode != null) resolve();
      else { chrome.once("exit", resolve); setTimeout(resolve, 3000); }
    });
    server.close();
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});
