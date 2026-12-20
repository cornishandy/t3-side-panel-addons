// Real headless-Chrome verification for routing active working groups & helper-waiting rows into Working:
// 1. Precedence: Needs input > Working > Don't settle > Read first > Other
// 2. Mixed {working + failed} group lands in Working WITH AA-safe "N failed" pill on header (expanded & collapsed)
//    while individual failed member keeps amber rail & working member gets blue Working wash
// 3. Fallback Working header renders when 0 native shelf:working rows exist (blue band, count, collapse, WCAG AA across 6 themes + 140px)
// 4. Coexistence with native Working header: ZERO duplicate headers, React-safe merged count, single collapse hides native + routed rows
// 5. Auto-Fit sorts native + routed Working units in visual order and folds routed groups atomically
// 6. Leave-Working hysteresis prevents flicker on quick handoffs while Needs input bypasses grace immediately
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

const PAGE = `<!doctype html><html class="dark"><head><meta charset="utf-8"><style>
:root {
  --sidebar: #141416; --sidebar-foreground: #f1f3f7; --sidebar-muted-foreground: #9ca3af;
  --foreground: #f1f3f7; --background: #0d0d0f; --popover: #1e1e22; --popover-foreground: #f1f3f7;
  --border: #2e2e34; --warning: #f59e0b; --success: #22c55e; --info: #3b82f6; --ring: #60a5fa;
  --font-sans: system-ui, sans-serif;
}
* { box-sizing: border-box; }
body { margin: 0; font: 13px var(--font-sans); background: var(--background); color: var(--foreground); }
#vp { width: 268px; height: 1200px; overflow-y: auto; background: var(--sidebar); padding: 8px; }
ul { list-style: none; margin: 0; padding: 0; }
.ps-5 { padding-left: 20px; } .relative { position: relative; }
.flex { display: flex; } .h-6 { height: 24px; } .h-8 { height: 32px; } .h-9 { height: 36px; }
.items-center { align-items: center; } .justify-end { justify-content: flex-end; }
.min-w-0 { min-width: 0; } .flex-1 { flex: 1; } .shrink-0 { flex-shrink: 0; } .ml-auto { margin-left: auto; }
.gap-2\\.5 { gap: 10px; } .truncate { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.size-4 { width: 16px; height: 16px; display: inline-block; background: #6366f1; border-radius: 4px; }
.grow-title { min-width: 48px; flex: 100 1 0%; }
.grp-btn { display: flex; align-items: center; gap: 6px; width: 100%; height: 32px; background: transparent; color: var(--sidebar-foreground); border: 0; padding: 0 8px; text-align: left; }
.outline-row, .slim-row { position: relative; display: flex; flex-direction: column; justify-content: center; padding: 6px 10px 6px 12px; border-radius: 6px; min-height: 36px; }
.hover-acts { position: absolute; right: 0; opacity: 0; display: inline-flex; width: 42px; }
.shelf-hdr { display: flex; align-items: center; }
.shelf-toggle { display: flex; align-items: center; gap: 8px; width: 100%; height: 32px; padding: 0 8px; background: transparent; color: var(--sidebar-foreground); border: 0; text-align: left; cursor: pointer; }
.invisible { visibility: hidden; }
.tabular-nums { font-variant-numeric: tabular-nums; }
</style><link rel="stylesheet" href="/extras.css"></head><body>
<div id="vp" data-slot="scroll-area-viewport">
  <div data-slot="sidebar-content">
    <ul id="list"></ul>
  </div>
</div>
<script>
  window.__T3X_WORKING_GRACE_MS__ = 0;
  localStorage.setItem("t3x:settings:v1", JSON.stringify({
    resultGroups: true,
    settleStates: true,
    needsYou: true,
    workingHeader: true,
    fitSections: true,
    timeGaps: false
  }));
  const ul = document.getElementById("list");
  const state = {
    nativeWorkingCount: 0,
    nativeWorkingOpen: true,
    collapsedFailGroup: false,
  };
  function makeGroupHdr(id, name, count, expanded, extraMembers) {
    const li = document.createElement("li");
    li.className = "group/thread-group relative flex h-9 shrink-0 list-none items-center pt-1";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "grp-btn";
    btn.setAttribute("data-sidebar-row", "group:active:" + id);
    btn.setAttribute("aria-expanded", String(expanded));
    if (extraMembers) btn.setAttribute("data-t3x-group-members", extraMembers);
    btn.innerHTML = '<span class="chev">v</span><span class="min-w-0 flex-1 truncate">' + name + '</span><span class="cnt">' + count + '</span>';
    li.appendChild(btn);
    return li;
  }
  function makeOutlineRow(id, groupId, title) {
    const li = document.createElement("li");
    li.setAttribute("data-thread-item", "env:" + id);
    li.setAttribute("data-sidebar-section", "active");
    li.className = "list-none ps-5 relative";
    li.innerHTML = '<div role="button" tabindex="0" data-sidebar-row="env:' + id + '" data-sidebar-parent="group:active:' + groupId + '" data-testid="sidebar-row-outline" class="outline-row">'
      + '<div class="flex h-6 min-w-0 items-center gap-2.5">'
      + '<span class="size-4 shrink-0 picon"></span>'
      + '<span class="min-w-0 text-start text-sm truncate grow-title">' + title + '</span>'
      + '<span class="relative ml-auto flex h-6 shrink-0 items-center justify-end"><span class="ts">2m</span></span>'
      + '</div></div>';
    return li;
  }
  function makeSlimRow(id, section, parent, title) {
    const li = document.createElement("li");
    li.setAttribute("data-thread-item", "env:" + id);
    li.setAttribute("data-sidebar-section", section);
    li.className = "list-none relative";
    li.innerHTML = '<div role="button" tabindex="0" data-sidebar-row="env:' + id + '" data-sidebar-parent="' + parent + '" data-testid="sidebar-row-slim" class="slim-row">'
      + '<div class="flex h-6 min-w-0 items-center gap-2.5">'
      + '<span class="size-4 shrink-0 picon"></span>'
      + '<span class="min-w-0 text-start text-sm truncate grow-title">' + title + '</span>'
      + '<span class="relative ml-auto flex h-6 shrink-0 items-center justify-end"><span class="ts">1m</span></span>'
      + '</div></div>';
    return li;
  }
  function makeWorkingHeader(count, expanded) {
    const li = document.createElement("li");
    li.setAttribute("data-testid", "sidebar-working-header");
    li.className = "shelf-hdr h-8";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "shelf-toggle";
    btn.setAttribute("data-sidebar-row", "shelf:working");
    btn.setAttribute("data-testid", "sidebar-working-shelf-toggle");
    btn.setAttribute("aria-expanded", String(expanded));
    btn.innerHTML = '<span class="truncate">Working</span><span aria-hidden="true" class="flex-1 invisible"></span><span class="font-normal tabular-nums">' + count + '</span>';
    btn.addEventListener("click", () => {
      state.nativeWorkingOpen = !state.nativeWorkingOpen;
      renderHost();
    });
    li.appendChild(btn);
    return li;
  }
  function renderHost() {
    ul.innerHTML = "";
    const ap = document.createElement("li");
    ap.setAttribute("data-testid", "sidebar-active-placeholder");
    ul.appendChild(ap);

    // 1. Group {working + read-first} -> Working
    ul.appendChild(makeGroupHdr("g-work", "Batch workers", 2, true));
    ul.appendChild(makeOutlineRow("gw-run", "g-work", "Running worker"));
    ul.appendChild(makeOutlineRow("gw-read", "g-work", "Finished sibling"));

    // 2. Group {working + failed} -> Working WITH "1 failed" pill (expanded or collapsed)
    ul.appendChild(makeGroupHdr("g-fail", "Mixed crash batch", 2, !state.collapsedFailGroup, state.collapsedFailGroup ? "gf-run,gf-fail" : ""));
    if (!state.collapsedFailGroup) {
      ul.appendChild(makeOutlineRow("gf-run", "g-fail", "Slow running sibling"));
      ul.appendChild(makeOutlineRow("gf-fail", "g-fail", "Crashed sibling"));
    }

    // 3. Group {needs-input + working} -> Needs input (Needs ALWAYS wins!)
    ul.appendChild(makeGroupHdr("g-needs", "Blocked batch", 2, true));
    ul.appendChild(makeOutlineRow("gn-ask", "g-needs", "Waiting on approval"));
    ul.appendChild(makeOutlineRow("gn-run", "g-needs", "Still running"));

    // 4. Group {failed + read-first} (no working) -> Don't settle (NO work-fail pill)
    ul.appendChild(makeGroupHdr("g-hold", "Stopped failed batch", 2, true));
    ul.appendChild(makeOutlineRow("gh-fail", "g-hold", "Stopped crash"));
    ul.appendChild(makeOutlineRow("gh-read", "g-hold", "Stopped read"));

    // 5. Ungrouped active thread waiting on helpers -> Working
    ul.appendChild(makeSlimRow("u-wait", "active", "active", "Lone helper waiter"));

    // 6. Finished thread remains readable until it leaves
    ul.appendChild(makeSlimRow("u-safe", "active", "active", "Finished loose task"));

    // Optional native Working shelf
    if (state.nativeWorkingCount > 0) {
      ul.appendChild(makeWorkingHeader(state.nativeWorkingCount, state.nativeWorkingOpen));
      if (state.nativeWorkingOpen) {
        for (let i = 1; i <= state.nativeWorkingCount; i++) {
          ul.appendChild(makeSlimRow("nw-" + i, "working", "shelf:working", "Native working " + i));
        }
      }
    }
  }
  window.__WG__ = { state, renderHost };
  renderHost();
</script>
<script src="/extras.js"></script>
</body></html>`;

test("Working group placement: precedence, fallback & native header sync, failure badge, blue wash, Auto-Fit & hysteresis", { timeout: 60_000 }, async () => {
  const chromePath = newestHeadlessChrome();
  assert.ok(fs.existsSync(chromePath), `headless Chrome missing: ${chromePath}`);

  let settleThreads = {
    "gw-run": { state: "working", workingKind: "running", reason: "Running right now", unread: false, autoSettleAllowed: false, groupId: "g-work" },
    "gw-read": { state: "read", reason: "Unread summary", unread: true, autoSettleAllowed: false, groupId: "g-work" },
    "gf-run": { state: "working", workingKind: "running", reason: "Running right now", unread: false, autoSettleAllowed: false, groupId: "g-fail" },
    "gf-fail": { state: "hold", holdKind: "failed", reason: "Last run failed", unread: false, autoSettleAllowed: false, groupId: "g-fail" },
    "gn-ask": { state: "needs", n: 1, topics: ["1. Approve push"], more: 0, reason: "1. Approve push", unread: false, autoSettleAllowed: false, groupId: "g-needs" },
    "gn-run": { state: "working", workingKind: "running", reason: "Running right now", unread: false, autoSettleAllowed: false, groupId: "g-needs" },
    "gh-fail": { state: "hold", holdKind: "failed", reason: "Last run failed", unread: false, autoSettleAllowed: false, groupId: "g-hold" },
    "gh-read": { state: "read", reason: "Unread", unread: true, autoSettleAllowed: false, groupId: "g-hold" },
    "u-wait": { state: "working", workingKind: "waiting", activeChildCount: 2, reason: "Waiting on 2 running helpers", unread: false, autoSettleAllowed: false },
    "u-safe": { state: "read", reason: "Opened & ready", unread: false, autoSettleAllowed: true },
  };
  let needsThreads = {
    "gn-ask": { n: 1, topics: ["1. Approve push"], more: 0, shelf: "main", countsOnHidden: true },
  };

  const server = http.createServer((req, res) => {
    const u = new URL(req.url, "http://x");
    const name = u.pathname;
    const mime = { "/extras.css": "text/css", "/extras.js": "text/javascript" }[name];
    if (name === "/") { res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }); return res.end(PAGE); }
    res.writeHead(200, { "Content-Type": `${mime || "application/json"}; charset=utf-8` });
    if (mime) return res.end(fs.readFileSync(path.join(SRC, "public", name.slice(1)), "utf8").replace('const BASE = "http://127.0.0.1:8793/";', 'const BASE = location.origin + "/";'));
    if (name === "/state") return res.end(JSON.stringify({ localEnvironmentId: "env" }));
    if (name === "/font-catalog") return res.end('{"families":[]}');
    if (name === "/needs") return res.end(JSON.stringify({ ok: true, asOf: Date.now(), threads: needsThreads }));
    if (name === "/settle") return res.end(JSON.stringify({ ok: true, asOf: Date.now(), threads: settleThreads }));
    res.end("{}");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "t3x-wg-"));
  const chrome = spawn(chromePath, ["--headless", "--disable-gpu", `--user-data-dir=${profile}`, "--remote-debugging-port=0", "about:blank"], { stdio: "ignore" });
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
    const frames = () => ev(`new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))`);

    await send("Runtime.enable");
    await send("Page.enable");
    await send("Page.navigate", { url: `http://127.0.0.1:${server.address().port}/` });

    const ready = await ev(`(async () => {
      for (let i = 0; i < 100; i++) {
        if (document.querySelector('[data-t3x="rg-hdr-working"]:not([hidden])')) return "ready";
        await new Promise(r => setTimeout(r, 50));
      }
      return "timeout";
    })()`);
    assert.equal(ready, "ready", "Fallback Working header mounted when 0 native working rows exist");

    // 1. Verify precedence, fallback Working header count (2 + 2 + 1 = 5), failure badge, and selective blue wash
    const s1 = await ev(`(() => {
      const rgOf = (sel) => document.querySelector(sel)?.closest("li")?.getAttribute("data-t3x-rg") || null;
      const workRow = (id) => document.querySelector('[data-thread-item="env:' + id + '"]')?.hasAttribute("data-t3x-rg-work-row");
      const bgImg = (id) => getComputedStyle(document.querySelector('[data-thread-item="env:' + id + '"] [data-sidebar-row]')).backgroundImage;
      const failPill = (g) => document.querySelector('button[data-sidebar-row="group:active:' + g + '"] [data-t3x="work-fail-hdr"]')?.textContent || null;
      const fbHdr = document.querySelector('[data-t3x="rg-hdr-working"]');
      return {
        gWork: rgOf('button[data-sidebar-row="group:active:g-work"]'),
        gFail: rgOf('button[data-sidebar-row="group:active:g-fail"]'),
        gNeeds: rgOf('button[data-sidebar-row="group:active:g-needs"]'),
        gHold: rgOf('button[data-sidebar-row="group:active:g-hold"]'),
        uWait: rgOf('[data-thread-item="env:u-wait"]'),
        uSafe: rgOf('[data-thread-item="env:u-safe"]'),
        fallbackCount: fbHdr?.querySelector(".t3x-rg-count")?.textContent || null,
        nativeHdrCount: document.querySelectorAll('[data-testid="sidebar-working-header"]').length,
        failPillOnWorking: failPill("g-fail"),
        failPillOnHealthyWork: failPill("g-work"),
        failPillOnDontSettle: failPill("g-hold"),
        gfFailSettleAttr: document.querySelector('[data-thread-item="env:gf-fail"]')?.getAttribute("data-t3x-settle"),
        gwRunTinted: workRow("gw-run") && bgImg("gw-run").includes("linear-gradient"),
        gwReadUntinted: !workRow("gw-read") && bgImg("gw-read") === "none",
        uWaitTinted: workRow("u-wait") && bgImg("u-wait").includes("linear-gradient"),
        gfFailUntinted: !workRow("gf-fail") && bgImg("gf-fail") === "none",
      };
    })()`);
    assert.equal(s1.gWork, "working", "{working + read} group routes to Working");
    assert.equal(s1.gFail, "working", "{working + failed} group routes to Working");
    assert.equal(s1.gNeeds, "needs-input", "{needs + working} group stays in Needs input");
    assert.equal(s1.gHold, "dont-settle", "{failed + read} group without working stays in Don't settle");
    assert.equal(s1.uWait, "working", "Ungrouped waiting-on-helpers thread routes to Working");
    assert.equal(s1.uSafe, "read-first", "Finished row stays readable until leaving");
    assert.equal(s1.fallbackCount, "5", "Fallback Working header counts 2 + 2 + 1 = 5 threads");
    assert.equal(s1.nativeHdrCount, 0);
    assert.equal(s1.failPillOnWorking, "1 failed", "Mixed working+failed group header shows 1 failed warning pill");
    assert.equal(s1.failPillOnHealthyWork, null, "Healthy working group has no failure pill");
    assert.equal(s1.failPillOnDontSettle, null, "Don't settle group has no working-failure pill");
    assert.equal(s1.gfFailSettleAttr, "hold", "Failed member inside Working group keeps its individual hold indicator");
    assert.equal(s1.gwRunTinted, true, "Working member row gets blue Working wash");
    assert.equal(s1.gwReadUntinted, true, "Finished sibling inside Working group stays untinted");
    assert.equal(s1.uWaitTinted, true, "Ungrouped helper-waiting row gets blue Working wash");
    assert.equal(s1.gfFailUntinted, true, "Failed sibling inside Working group stays untinted");

    // 2. Collapsed {working + failed} group still routes to Working AND exposes "1 failed" pill!
    await ev(`window.__WG__.state.collapsedFailGroup = true; window.__WG__.renderHost(); 1`);
    await new Promise((r) => setTimeout(r, 320));
    await frames();
    const s2 = await ev(`(() => {
      const btn = document.querySelector('button[data-sidebar-row="group:active:g-fail"]');
      return {
        rg: btn?.closest("li")?.getAttribute("data-t3x-rg"),
        pill: btn?.querySelector('[data-t3x="work-fail-hdr"]')?.textContent || null,
        aria: btn?.getAttribute("aria-label") || "",
      };
    })()`);
    assert.equal(await ev(`document.querySelector('[data-t3x="rg-hdr-working"] .t3x-rg-count').textContent`), "5", "collapsed group still counts both members");
    assert.equal(s2.rg, "working", "Collapsed mixed group still routes to Working");
    assert.equal(s2.pill, "1 failed", "Collapsed mixed group still exposes 1 failed pill");
    assert.match(s2.aria, /1 failed thread/, "Collapsed mixed group aria-label mentions failed thread");

    // Restore expanded fail group and test clicking fallback Working header collapses & re-expands cleanly
    await ev(`window.__WG__.state.collapsedFailGroup = false; window.__WG__.renderHost(); 1`);
    await new Promise((r) => setTimeout(r, 320));
    await ev(`document.querySelector('[data-t3x="rg-hdr-working"] button').click(); 1`);
    await frames();
    const s2b = await ev(`({
      expanded: document.querySelector('[data-t3x="rg-hdr-working"] button')?.getAttribute("aria-expanded"),
      gwHidden: getComputedStyle(document.querySelector('[data-thread-item="env:gw-run"]')).display === "none",
      uWaitHidden: getComputedStyle(document.querySelector('[data-thread-item="env:u-wait"]')).display === "none",
    })`);
    assert.equal(s2b.expanded, "false");
    assert.equal(s2b.gwHidden, true, "Collapsing fallback Working header hides routed group members");
    assert.equal(s2b.uWaitHidden, true, "Collapsing fallback Working header hides routed lone rows");
    await ev(`document.querySelector('[data-t3x="rg-hdr-working"] button').click(); 1`);
    await frames();

    // 3. Native Working shelf appears (2 native threads): ZERO duplicate headers, merged count = 2 + 5 = 7, single collapse hides both!
    await ev(`window.__WG__.state.nativeWorkingCount = 2; window.__WG__.state.nativeWorkingOpen = true; window.__WG__.renderHost(); 1`);
    await new Promise((r) => setTimeout(r, 350));
    await frames();
    const s3 = await ev(`(() => {
      const toggle = document.querySelector('[data-testid="sidebar-working-shelf-toggle"]');
      const orig = toggle?.querySelector("[data-t3x-work-orig-count]");
      const merged = toggle?.querySelector('[data-t3x="work-count"]');
      const fbVisible = Boolean(document.querySelector('[data-t3x="rg-hdr-working"]:not([hidden])'));
      const ord = (sel) => Number(document.querySelector(sel)?.closest("li")?.style.order || -1);
      return {
        fbVisible,
        origText: orig?.textContent,
        origHidden: orig ? getComputedStyle(orig).display === "none" : false,
        mergedText: merged?.textContent,
        hdrOrd: ord('[data-testid="sidebar-working-header"]'),
        native1Ord: ord('[data-thread-item="env:nw-1"]'),
        native2Ord: ord('[data-thread-item="env:nw-2"]'),
        routedGrpOrd: ord('button[data-sidebar-row="group:active:g-work"]'),
        routedRowOrd: ord('[data-thread-item="env:gw-run"]'),
      };
    })()`);
    assert.equal(s3.fbVisible, false, "Fallback Working header disappears when native Working header appears (no duplicates)");
    assert.equal(s3.origText, "2", "React-owned native count span text stays untouched");
    assert.equal(s3.origHidden, true, "React-owned native count span is hidden cleanly via CSS");
    assert.equal(s3.mergedText, "7", "Merged Working count displays native 2 + routed 5 = 7");
    assert.ok(s3.hdrOrd < s3.native1Ord && s3.native1Ord < s3.native2Ord && s3.native2Ord < s3.routedGrpOrd && s3.routedGrpOrd < s3.routedRowOrd,
      `Visual order puts native Working rows before routed Working groups: ${JSON.stringify(s3)}`);

    // Clicking T3's native Working toggle collapses BOTH native rows AND routed Working groups!
    await ev(`document.querySelector('[data-testid="sidebar-working-shelf-toggle"]').click(); 1`);
    await new Promise((r) => setTimeout(r, 350));
    await frames();
    const s3col = await ev(`({
      expanded: document.querySelector('[data-testid="sidebar-working-shelf-toggle"]')?.getAttribute("aria-expanded"),
      mergedText: document.querySelector('[data-testid="sidebar-working-shelf-toggle"] [data-t3x="work-count"]')?.textContent,
      nativeRows: document.querySelectorAll('[data-thread-item^="env:nw-"]').length,
      routedGrpHidden: getComputedStyle(document.querySelector('button[data-sidebar-row="group:active:g-work"]').closest("li")).display === "none",
      routedMemHidden: getComputedStyle(document.querySelector('[data-thread-item="env:gw-run"]')).display === "none",
      routedLoneHidden: getComputedStyle(document.querySelector('[data-thread-item="env:u-wait"]')).display === "none",
    })`);
    assert.equal(s3col.expanded, "false");
    assert.equal(s3col.mergedText, "7", "Merged count stays 7 even while native Working shelf is collapsed");
    assert.equal(s3col.nativeRows, 0);
    assert.equal(s3col.routedGrpHidden, true, "Native Working collapse hides routed group header");
    assert.equal(s3col.routedMemHidden, true, "Native Working collapse hides routed group members");
    assert.equal(s3col.routedLoneHidden, true, "Native Working collapse hides routed lone rows");

    // Re-expand native Working shelf and verify Auto-Fit keeps visual order & folds routed groups atomically!
    await ev(`document.querySelector('[data-testid="sidebar-working-shelf-toggle"]').click(); 1`);
    await new Promise((r) => setTimeout(r, 350));
    await ev(`document.getElementById("vp").style.height = "460px"; window.dispatchEvent(new Event("resize")); 1`);
    await new Promise((r) => setTimeout(r, 350));
    await frames();
    const s4 = await ev(`(() => {
      const folded = (sel) => document.querySelector(sel)?.closest("li")?.hasAttribute("data-t3x-fit-folded");
      const ord = (sel) => Number(document.querySelector(sel)?.closest("li")?.style.order || -1);
      const toggle = document.querySelector('[data-t3x="fit-more-working"]:not([hidden])');
      return {
        nw1Folded: folded('[data-thread-item="env:nw-1"]'),
        gFailHdrFolded: folded('button[data-sidebar-row="group:active:g-fail"]'),
        gFailM1Folded: folded('[data-thread-item="env:gf-run"]'),
        gFailM2Folded: folded('[data-thread-item="env:gf-fail"]'),
        togglePresent: Boolean(toggle),
        toggleOrd: toggle ? Number(toggle.style.order) : -1,
        nw1Ord: ord('[data-thread-item="env:nw-1"]'),
      };
    })()`);
    assert.equal(s4.nw1Folded, false, "Auto-Fit keeps first native Working row visible in visual order");
    assert.equal(s4.gFailHdrFolded, s4.gFailM1Folded, "Auto-Fit folds routed group header atomically with member 1");
    assert.equal(s4.gFailM1Folded, s4.gFailM2Folded, "Auto-Fit folds routed group members together");
    if (s4.togglePresent) {
      assert.ok(s4.toggleOrd > s4.nw1Ord, "Working N-more fold toggle sits below visible Working anchor in visual order");
    }

    // 4. WCAG AA contrast >= 4.5:1 for fallback Working header + "1 failed" pill across ALL 6 themes + 140px narrow width!
    await ev(`window.__WG__.state.nativeWorkingCount = 0; document.getElementById("vp").style.height = "1200px"; window.__WG__.renderHost(); 1`);
    await new Promise((r) => setTimeout(r, 350));
    await frames();
    const themes = [
      { name: "Stock Dark", cls: "dark", vars: { "--sidebar": "#141416", "--sidebar-foreground": "#f1f3f7", "--info": "#3b82f6", "--warning": "#f59e0b" } },
      { name: "Stock Light", cls: "", vars: { "--sidebar": "#f8f9fb", "--sidebar-foreground": "#18181b", "--info": "#2563eb", "--warning": "#d97706" } },
      { name: "Ocean Dark", cls: "dark", vars: { "--sidebar": "#0b192c", "--sidebar-foreground": "#e6f1ff", "--info": "#38bdf8", "--warning": "#fbbf24" } },
      { name: "Ember Dark", cls: "dark", vars: { "--sidebar": "#1c1310", "--sidebar-foreground": "#f8ede8", "--info": "#60a5fa", "--warning": "#f59e0b" } },
      { name: "Iris Dark", cls: "dark", vars: { "--sidebar": "#151226", "--sidebar-foreground": "#eee9ff", "--info": "#60a5fa", "--warning": "#fbbf24" } },
      { name: "Orange Dusk", cls: "dark", vars: { "--sidebar": "#1f1512", "--sidebar-foreground": "#ffefe6", "--info": "#60a5fa", "--warning": "#fb923c" } },
    ];
    const contrastRes = await ev(`((themes) => {
      const rgb = (bgBase, col) => {
        const c = document.createElement("canvas"); c.width = 1; c.height = 1;
        const x = c.getContext("2d"); x.fillStyle = bgBase; x.fillRect(0, 0, 1, 1);
        x.fillStyle = col; x.fillRect(0, 0, 1, 1);
        return [...x.getImageData(0, 0, 1, 1).data.slice(0, 3)];
      };
      const lum = ([r,g,b]) => [r,g,b].map(v => { v /= 255; return v <= 0.03928 ? v/12.92 : Math.pow((v+0.055)/1.055, 2.4); }).reduce((a,v,i) => a + v*[0.2126,0.7152,0.0722][i], 0);
      const ratio = (a, b) => { const la = lum(a), lb = lum(b); return (Math.max(la,lb)+0.05)/(Math.min(la,lb)+0.05); };
      const out = [];
      for (const th of themes) {
        document.documentElement.className = th.cls;
        for (const [k, v] of Object.entries(th.vars)) document.documentElement.style.setProperty(k, v);
        const wBtn = document.querySelector('[data-t3x="rg-hdr-working"] button');
        const wCs = getComputedStyle(wBtn);
        const wBg = rgb(th.vars["--sidebar"], wCs.backgroundColor);
        const wFg = rgb("rgb(" + wBg.join(",") + ")", wCs.color);
        const pEl = document.querySelector('[data-t3x="work-fail-hdr"]');
        const pCs = getComputedStyle(pEl);
        const pBg = rgb(th.vars["--sidebar"], pCs.backgroundColor);
        const pFg = rgb("rgb(" + pBg.join(",") + ")", pCs.color);
        out.push({ name: th.name, workRatio: +ratio(wFg, wBg).toFixed(2), failPillRatio: +ratio(pFg, pBg).toFixed(2) });
      }
      document.getElementById("vp").style.width = "140px";
      const wRect = document.querySelector('[data-t3x="rg-hdr-working"] button').getBoundingClientRect();
      return { themes: out, narrowFits: wRect.width <= 140 };
    })(${JSON.stringify(themes)})`);
    for (const t of contrastRes.themes) {
      assert.ok(t.workRatio >= 4.5, `${t.name}: fallback Working header contrast ${t.workRatio} < 4.5`);
      assert.ok(t.failPillRatio >= 4.5, `${t.name}: failure pill contrast ${t.failPillRatio} < 4.5`);
    }
    assert.equal(contrastRes.narrowFits, true, "Fallback Working header stays inside 140px narrow sidebar");

    // 5. Leave-Working hysteresis holds briefly when working finishes, then moves; Needs input bypasses immediately!
    await ev(`document.getElementById("vp").style.width = "268px"; window.__T3X_WORKING_GRACE_MS__ = 350; window.__WG__.renderHost(); 1`);
    await new Promise((r) => setTimeout(r, 320));
    // Now g-work finishes (gw-run -> read) and g-fail gets an urgent ask (gf-run -> needs)
    settleThreads["gw-run"] = { state: "read", reason: "Done", unread: true, autoSettleAllowed: false, groupId: "g-work" };
    settleThreads["gf-run"] = { state: "needs", n: 1, topics: ["1. Pick fix"], more: 0, reason: "1. Pick fix", unread: false, autoSettleAllowed: false, groupId: "g-fail" };
    needsThreads["gf-run"] = { n: 1, topics: ["1. Pick fix"], more: 0, shelf: "main", countsOnHidden: true };
    // Trigger focus refresh so extras fetches updated /settle + /needs immediately
    await ev(`window.dispatchEvent(new Event("focus")); 1`);
    await new Promise((r) => setTimeout(r, 120));
    const duringGrace = await ev(`({
      gWork: document.querySelector('button[data-sidebar-row="group:active:g-work"]').closest("li").getAttribute("data-t3x-rg"),
      gFail: document.querySelector('button[data-sidebar-row="group:active:g-fail"]').closest("li").getAttribute("data-t3x-rg"),
      gFailPill: document.querySelector('button[data-sidebar-row="group:active:g-fail"] [data-t3x="work-fail-hdr"]'),
    })`);
    assert.equal(duringGrace.gWork, "working", "Hysteresis holds finished group in Working during grace window");
    assert.equal(duringGrace.gFail, "needs-input", "Needs input bypasses Working hysteresis immediately");
    assert.equal(duringGrace.gFailPill, null, "Failure pill clears once group leaves Working");

    await new Promise((r) => setTimeout(r, 420));
    await frames();
    const afterGrace = await ev(`document.querySelector('button[data-sidebar-row="group:active:g-work"]').closest("li").getAttribute("data-t3x-rg")`);
    assert.equal(afterGrace, "read-first", "Finished group moves smoothly to Read first once grace window expires");

    // 6. Clean teardown removes fallback Working header, merged count, failure pills, and routed working attributes
    await ev(`window.t3xTeardown(); 1`);
    const leftover = await ev(`({
      fbHdr: document.querySelectorAll('[data-t3x="rg-hdr-working"]').length,
      workCount: document.querySelectorAll('[data-t3x="work-count"], [data-t3x-work-orig-count]').length,
      failPills: document.querySelectorAll('[data-t3x="work-fail-hdr"], [data-t3x-work-fail-hdr]').length,
      workRows: document.querySelectorAll('[data-t3x-rg-work-row]').length,
    })`);
    assert.deepEqual(leftover, { fbHdr: 0, workCount: 0, failPills: 0, workRows: 0 });
  } finally {
    clearTimeout(timer);
    try { ws?.close(); } catch {}
    try { chrome.kill("SIGKILL"); } catch {}
    server.closeAllConnections?.();
    server.close();
    fs.rmSync(profile, { recursive: true, force: true });
  }
});
