// Wave 1 client hardening verification: hot-reload leak cleanup, stale-usage fresh boot/wake,
// ETag/304 conditional polling, /grouping stale hold + /thread-times hydration, /needs startup retry,
// double-syncFitSections elimination, observer coalescing, 6833 selectors/buckets, and zero-resting-pixel CSS.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("..", import.meta.url));
const JS = fs.readFileSync(path.join(SRC, "public/extras.js"), "utf8");
const CSS = fs.readFileSync(path.join(SRC, "public/extras.css"), "utf8");

function newestHeadlessChrome() {
  const root = path.join(os.homedir(), ".t3/tools/chrome-headless-shell/mac-arm64");
  const versions = fs.existsSync(root) ? fs.readdirSync(root).filter((v) => /^\d+(\.\d+)+$/.test(v)) : [];
  versions.sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
  return path.join(root, versions[0] ?? "missing", "chrome-headless-shell");
}

const coreBox = { window: { __T3X_TEST__: {} } };
vm.runInNewContext(JS, coreBox);
const C = coreBox.window.__T3X_TEST__.core;
const plain = (v) => JSON.parse(JSON.stringify(v));

test("6833 DRIVER_LAB (githubCopilot) and new BUCKETS window IDs project cleanly without altering existing labs", () => {
  const ENV = "env-local";
  const now = Date.parse("2026-12-26T12:00:00Z");
  const checked = new Date(now - 60_000).toISOString();
  const reset = new Date(now + 86_400_000).toISOString();
  const rec = {
    schemaVersion: 1,
    environmentId: ENV,
    config: {
      providers: [
        {
          instanceId: "githubCopilot",
          driver: "githubCopilot",
          enabled: true,
          usageLimits: {
            checkedAt: checked,
            windows: [
              { id: "premium_interactions", kind: "monthly", usedPercent: 32, resetsAt: reset, windowDurationMins: 43200 },
              { id: "chat", kind: "session", usedPercent: 10, resetsAt: reset, windowDurationMins: 300 },
            ],
          },
        },
        {
          instanceId: "cursor",
          driver: "cursor",
          enabled: true,
          usageLimits: {
            checkedAt: checked,
            windows: [
              { id: "totalPercentUsed", kind: "monthly", usedPercent: 45, resetsAt: reset, windowDurationMins: 43200 },
              { id: "autoPercentUsed", kind: "other", usedPercent: 20, resetsAt: reset, windowDurationMins: 43200 },
              { id: "apiPercentUsed", kind: "other", usedPercent: 5, resetsAt: reset, windowDurationMins: 43200 },
            ],
          },
        },
        {
          instanceId: "pi",
          driver: "pi",
          enabled: true,
          usageLimits: {
            checkedAt: checked,
            windows: [
              { id: "weekly", kind: "weekly", usedPercent: 55, resetsAt: reset, windowDurationMins: 10080 },
              { id: "session", kind: "session", usedPercent: 15, resetsAt: reset, windowDurationMins: 300 },
            ],
          },
        },
      ],
    },
  };
  const proj = plain(C.projectT3Config(rec, ENV));
  assert.equal(proj.state, "ok");
  assert.deepEqual(proj.providers.map((p) => p.lab), ["copilot", "cursor", "pi"]);
  assert.deepEqual(proj.providers[0].limits.windows.map((w) => [w.id, w.label]), [
    ["premium_interactions", "Premium"],
    ["chat", "Chat"],
  ]);
  assert.deepEqual(proj.providers[1].limits.windows.map((w) => [w.id, w.label]), [
    ["totalPercentUsed", "Total"],
    ["autoPercentUsed", "Auto"],
    ["apiPercentUsed", "API"],
  ]);
  assert.deepEqual(proj.providers[2].limits.windows.map((w) => [w.id, w.label]), [
    ["weekly", "Weekly"],
    ["session", "Session"],
  ]);
  const labs = plain(C.labsFromT3(proj, now));
  assert.equal(labs.copilot.hasMeter, true);
  assert.equal(labs.cursor.hasMeter, true);
  assert.equal(labs.pi.hasMeter, true);
});

test("zero-resting-pixel CSS fixes, dead-code removal, and rootAttrs settle-states gating", () => {
  const def = C.readSettings(null);
  assert.equal(C.rootAttrs(def)["data-t3x-settle-states"], "");
  assert.equal(C.rootAttrs({ ...def, settleStates: false })["data-t3x-settle-states"], null);
  assert.equal("interfaceFontsOpen" in def, false);

  // Gated Snooze/Settle hover overrides
  assert.match(CSS, /html\[data-t3x-settle-states\] li\[data-thread-item\] button\[aria-label="Snooze thread"\]/);
  assert.match(CSS, /html\[data-t3x-settle-states\] li\[data-thread-item\] button\[aria-label="Settle thread"\]:has\(> svg\)/);

  // Settings sections inside <details class="t3x-more">
  assert.match(CSS, /\[data-t3x="pop"\]\[aria-label="Add-ons"\] \.t3x-more > section \{ margin-top: 20px; \}/);

  // Lifted tooltip & read-toast z-index above pop (2147483000) & docked Fonts (2147483001)
  assert.match(CSS, /\.t3x-needs-tip \{[\s\S]*?z-index: 2147483002;/);
  assert.match(CSS, /\.t3x-read-toast \{[\s\S]*?z-index: 2147483002;/);

  // Zero layout-thrashing transition: right
  assert.equal(CSS.includes("transition: right"), false);

  // Shared chevron mask variable & dead CSS/JS removed
  assert.match(CSS, /--t3x-chev-mask:/);
  assert.equal((CSS.match(/M4 6l4 4 4-4/g) || []).length, 1, "chevron SVG data URI defined once");
  for (const deadCss of [".t3x-radios.t3x-col", ".t3x-interface-fonts", ".t3x-font-title", ".t3x-font-browse", ".t3x-pv-head", ".t3x-jump", "[data-t3x-fb]", ".t3x-font-workspace [hidden]", ".t3x-fit-more-btn, .t3x-fit-pill"]) {
    assert.equal(CSS.includes(deadCss), false, `dead CSS removed: ${deadCss}`);
  }
  for (const deadJs of ["needsBaseCache", "NEEDS_TITLE_SEL", "settleBaseCache", "keepCardIn", "data-t3x-needs-card", "data-t3x-settle-card", "t3x:dev-until", ".t3x-g-title"]) {
    assert.equal(JS.includes(deadJs), false, `dead JS removed: ${deadJs}`);
  }
  assert.equal(JS.includes('fetch(api("version")'), false, "redundant /version boot fetch removed");
});

test("live Chromium verification: teardown leak cleanup, fast cached boot + stale follow-up, settle A->B->A ETag, pending /needs retry, observer coalescing & auto /diag version check-in", { timeout: 60_000 }, async () => {
  const chromePath = newestHeadlessChrome();
  assert.ok(fs.existsSync(chromePath), `headless Chrome missing: ${chromePath}`);

  const now = Date.now();
  const counts = { version: 0, state: 0, stateFresh: 0, needs: 0, grouping: 0, burn: 0, settle: 0, threadTimes: 0 };
  const stateCalls = [];
  const settleCalls = [];
  const diags = [];
  let needsPhase = "pending";
  let groupingMode = "ok";
  let stateEtagMode = false;
  let stateToolsDisabled = false;
  let threadTimesWithGrouping = false;
  const settleAsOf = now;

  const ENV = "env-01";
  const T1 = "thr-01";
  const T2 = "thr-02";
  const T3 = "thr-03";

  const PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>
    :root { --font-sans: Arial, sans-serif; --sidebar: #fff; --sidebar-foreground: #111; --foreground: #111; --background: #fff; --border: #ccc; --popover: #fff; --popover-foreground: #111; }
    .hidden-card { display: none; }
    .vis-card > [data-testid="sidebar-row-card"] { height: 60px; }
  </style><link rel="stylesheet" href="/extras.css"></head><body>
    <div data-slot="sidebar-content">
      <ul id="list">
        <li data-testid="sidebar-active-placeholder"></li>
        <li data-thread-item="${ENV}:${T1}" data-t3x-gap="" class="hidden-card"><div data-sidebar-row="${ENV}:${T1}" data-testid="sidebar-row-card"><div class="relative z-10"><div><div><span class="truncate">Proj1</span></div></div></div></div></li>
        <li data-thread-item="${ENV}:${T2}" class="vis-card"><div data-sidebar-row="${ENV}:${T2}" data-testid="sidebar-row-card"><div class="relative z-10"><div><div><span class="truncate">Proj2</span></div></div><span class="group/sidebar-status-slot"><span>1m</span><span class="hover-acts"><button type="button" aria-label="Snooze thread">Snooze</button><button type="button" aria-label="Settle thread"><svg width="12" height="12"></svg>Settle</button></span></span></div></div></li>
        <li data-thread-item="${ENV}:${T3}"><div data-sidebar-row="${ENV}:${T3}" data-testid="sidebar-row-outline"><div><span class="relative flex h-6 shrink-0 items-center justify-end -ml-2.5"><span></span></span></div></div></li>
      </ul>
    </div>
    <div data-slot="sidebar-footer"><ul data-slot="sidebar-menu"></ul></div>
    <div class="messages-timeline-scroll" id="timeline"><div data-timeline-row-kind="message"><div class="chat-markdown-mermaid" data-markdown-mermaid=""></div><div class="ms-7.5 mt-2 space-y-2"><div class="space-y-1"><p class="whitespace-pre-wrap">Saved Q</p></div></div></div></div>
    <div id="usage-wrap"><header class="@container/usage-header flex min-h-12"><h1>Usage</h1></header></div>
    <script>
      // Intentionally NO t3x:diag=1: verifies automatic once-per-version /diag check-in via /state.version!
      localStorage.removeItem("t3x:diag");
      localStorage.removeItem("t3x:reported-version");
      localStorage.setItem("t3x:settings:v1", JSON.stringify({
        needsYou: true, settleStates: true, timeGaps: true, showLastMessageTime: true,
        burnTells: true, resultGroups: false, fitSections: true, popMove: true,
        fontPicker: true, fontShowOnScreen: true,
      }));
      // Track document capture listeners & ResizeObserver balance for leak testing
      window.__docListeners = [];
      const origAdd = Document.prototype.addEventListener;
      const origRem = Document.prototype.removeEventListener;
      Document.prototype.addEventListener = function(type, fn, opts) {
        window.__docListeners.push({ type, fn, cap: Boolean(typeof opts === "boolean" ? opts : opts?.capture) });
        return origAdd.call(this, type, fn, opts);
      };
      Document.prototype.removeEventListener = function(type, fn, opts) {
        const cap = Boolean(typeof opts === "boolean" ? opts : opts?.capture);
        const i = window.__docListeners.findIndex((x) => x.type === type && x.fn === fn && x.cap === cap);
        if (i >= 0) window.__docListeners.splice(i, 1);
        return origRem.call(this, type, fn, opts);
      };
      window.__liveRO = new Set();
      const OrigRO = window.ResizeObserver;
      window.ResizeObserver = class extends OrigRO {
        observe(...a) { window.__liveRO.add(this); return super.observe(...a); }
        disconnect(...a) { window.__liveRO.delete(this); return super.disconnect(...a); }
      };
      window.__T3X_PICK_TEST__ = {};
    </script>
    <script src="/extras.js"></script>
  </body></html>`;

  const server = http.createServer((req, res) => {
    const u = new URL(req.url, "http://x");
    const name = u.pathname;
    if (name === "/") { res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }); return res.end(PAGE); }
    if (name === "/extras.css") { res.writeHead(200, { "Content-Type": "text/css; charset=utf-8" }); return res.end(CSS); }
    if (name === "/extras.js") {
      res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8" });
      return res.end(JS.replace('const BASE = "http://127.0.0.1:8793/";', 'const BASE = location.origin + "/";'));
    }
    if (name === "/version") { counts.version++; res.writeHead(200); return res.end("v-r2-check"); }
    if (name === "/diag") { diags.push(Object.fromEntries(u.searchParams)); res.writeHead(204); return res.end(); }
    if (name === "/font-catalog") { res.writeHead(200, { "Content-Type": "application/json" }); return res.end('{"families":[{"name":"Kalam","group":"hand","width":100,"style":"print","source":"google","file":"kalam.woff2","size":100}]}'); }
    if (name === "/state") {
      counts.state++;
      const isFresh = u.searchParams.get("fresh") === "1";
      stateCalls.push({ fresh: isFresh, inm: req.headers["if-none-match"] || null });
      if (isFresh) counts.stateFresh++;
      if (stateEtagMode && !isFresh && req.headers["if-none-match"] === '"st-1"') {
        res.writeHead(304, { ETag: '"st-1"' });
        return res.end();
      }
      const stale = !isFresh && counts.state === 1;
      res.writeHead(200, { "Content-Type": "application/json", ETag: stale ? '"st-stale"' : '"st-1"' });
      return res.end(JSON.stringify({
        version: "v-r2-check",
        localEnvironmentId: ENV,
        tools: stateToolsDisabled
          ? { labUsage: false, antigravityUsage: false, grokUsage: false }
          : { labUsage: true, antigravityUsage: false, grokUsage: false },
        usage: stateToolsDisabled
          ? { fetchedAt: null, labs: [] }
          : { fetchedAt: stale ? now - 300_000 : now, labs: [] },
      }));
    }
    if (name === "/burn") {
      counts.burn++;
      if (req.headers["if-none-match"] === '"b-1"') { res.writeHead(304, { ETag: '"b-1"' }); return res.end(); }
      res.writeHead(200, { "Content-Type": "application/json", ETag: '"b-1"' });
      return res.end(JSON.stringify({ ok: true, threads: {} }));
    }
    if (name === "/needs") {
      counts.needs++;
      if (needsPhase === "pending") {
        // Exact server.mjs 2.5s cold-start response shape: { ok: false, error: null, asOf: null }
        needsPhase = "ok";
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ ok: false, error: null, asOf: null, threads: {} }));
      }
      if (req.headers["if-none-match"] === '"n-1"') { res.writeHead(304, { ETag: '"n-1"' }); return res.end(); }
      res.writeHead(200, { "Content-Type": "application/json", ETag: '"n-1"' });
      return res.end(JSON.stringify({ ok: true, asOf: Date.now(), threads: { [T2]: { n: 1, topics: ["Check"], more: 0, shelf: "main", countsOnHidden: true } } }));
    }
    if (name === "/settle") {
      counts.settle++;
      const active = u.searchParams.get("active") || "";
      const draft = u.searchParams.get("draft") || "";
      const isFresh = u.searchParams.get("fresh") === "1";
      const hasDraft = draft.split(",").includes(T3);
      const state = hasDraft ? "hold" : (active === T3 ? "active" : "read");
      const tag = `"s-${state}"`;
      settleCalls.push({ active, draft, fresh: isFresh, inm: req.headers["if-none-match"] || null, tag });
      if (!isFresh && req.headers["if-none-match"] === tag) {
        res.writeHead(304, { ETag: tag });
        return res.end();
      }
      const threads = { [T3]: { state, reason: `state:${state}` } };
      res.writeHead(200, { "Content-Type": "application/json", ETag: tag });
      return res.end(JSON.stringify({ ok: true, asOf: settleAsOf, threads }));
    }
    if (name === "/thread-times") {
      counts.threadTimes++;
      if (req.headers["if-none-match"] === '"tt-1"' && !threadTimesWithGrouping) { res.writeHead(304, { ETag: '"tt-1"' }); return res.end(); }
      res.writeHead(200, { "Content-Type": "application/json", ETag: threadTimesWithGrouping ? '"tt-2"' : '"tt-1"' });
      return res.end(JSON.stringify({
        ok: true,
        asOf: Date.now(),
        localEnvironmentId: ENV,
        threads: threadTimesWithGrouping
          ? {
              [T1]: { at: now - 60_000, ageAt: now - 60_000, settledAt: null, snoozedUntil: null },
              [T2]: { at: now - 3 * 3600_000, ageAt: now - 3 * 3600_000, settledAt: null, snoozedUntil: null },
            }
          : { [T2]: { at: now - 3 * 3600_000 } },
      }));
    }
    if (name === "/grouping") {
      counts.grouping++;
      if (groupingMode === "fail") { res.writeHead(500); return res.end("err"); }
      if (req.headers["if-none-match"] === '"g-1"') { res.writeHead(304, { ETag: '"g-1"' }); return res.end(); }
      res.writeHead(200, { "Content-Type": "application/json", ETag: '"g-1"' });
      return res.end(JSON.stringify({
        ok: true,
        asOf: Date.now(),
        localEnvironmentId: ENV,
        threads: [
          { id: T1, ageAt: now - 60_000 },
          { id: T2, ageAt: now - 3 * 3600_000 },
        ],
      }));
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end("{}");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "t3x-hardening-"));
  const chrome = spawn(chromePath, ["--headless", "--disable-gpu", "--window-size=900,800", `--user-data-dir=${profile}`, "--remote-debugging-port=0", "about:blank"], { stdio: "ignore" });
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
    assert.ok(wsUrl, "debugger page missing");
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
    await send("Page.navigate", { url: `http://127.0.0.1:${server.address().port}/#/usage` });

    // Wait for boot + 2s /needs startup retry (triggered by { ok: false, error: null }) to resolve!
    const ready = await ev(`(async () => {
      for (let i = 0; i < 80; i++) {
        if (document.querySelector('[data-thread-item="${ENV}:${T2}"][data-t3x-needs="1"]')) return "ready";
        await new Promise((r) => setTimeout(r, 50));
      }
      return "timeout";
    })()`);
    assert.equal(ready, "ready", "cold-start /needs { ok: false, error: null } retried within 2s and rendered pill");
    assert.equal(counts.version, 0, "no redundant /version request on boot");
    assert.equal(stateCalls[0]?.fresh, false, "boot starts with fast cached /state (fresh=false) so overlays never stall");
    assert.equal(stateCalls[1]?.fresh, true, "stale usage (>180s) triggers one fresh=1 follow-up");
    assert.equal(counts.stateFresh, 1, "exactly one fresh=1 follow-up");
    assert.equal(counts.needs, 2, "initial pending snapshot followed by 1 bounded startup retry");

    // Rapid focus within 30s floor must NOT send fresh=1; ETag 304 must succeed without error
    stateEtagMode = true;
    const beforeState = counts.state;
    await ev(`window.dispatchEvent(new Event("focus")); 1`);
    await new Promise((r) => setTimeout(r, 200));
    assert.ok(counts.state > beforeState, "focus triggered /state");
    assert.equal(counts.stateFresh, 1, "30s client floor prevented fresh=1 spam on rapid focus");
    assert.equal(await ev(`Boolean(document.querySelector('[data-thread-item="${ENV}:${T2}"][data-t3x-needs="1"]'))`), true, "304 preserved cached /needs data");

    // Settle A -> B -> A single-ETag check on non-fresh polls (Opus/Neon R1 blocker):
    // Within one settleAsOf tick, add a draft on thr-03 (read -> hold), then clear it (hold -> read)
    // using non-fresh focus polls; single "settle" ETag key sends If-None-Match: "s-hold" (NOT "s-read")
    // so server returns 200 "s-read" instead of a stale 304 keeping "hold"!
    assert.equal(await ev(`document.querySelector('[data-thread-item="${ENV}:${T3}"]').getAttribute("data-t3x-settle")`), "read", "A: thr-03 starts read");
    await ev(`
      const m = document.createElement("span");
      m.setAttribute("data-testid", "sidebar-draft-indicator-${T3}");
      document.querySelector('[data-thread-item="${ENV}:${T3}"]').append(m);
      window.dispatchEvent(new Event("focus"));
      1
    `);
    const gotHold = await ev(`(async () => {
      for (let i = 0; i < 60; i++) {
        if (document.querySelector('[data-thread-item="${ENV}:${T3}"]').getAttribute("data-t3x-settle") === "hold") return true;
        await new Promise((r) => setTimeout(r, 50));
      }
      return false;
    })()`);
    assert.equal(gotHold, true, "B: draft marker flipped thr-03 to hold on non-fresh poll");
    const callsBeforeBack = settleCalls.length;
    await ev(`
      document.querySelector('[data-testid="sidebar-draft-indicator-${T3}"]').remove();
      window.dispatchEvent(new Event("focus"));
      1
    `);
    const gotReadBack = await ev(`(async () => {
      for (let i = 0; i < 60; i++) {
        if (document.querySelector('[data-thread-item="${ENV}:${T3}"]').getAttribute("data-t3x-settle") === "read") return true;
        await new Promise((r) => setTimeout(r, 50));
      }
      return false;
    })()`);
    assert.equal(gotReadBack, true, "A again: clearing draft restored read instead of keeping stale hold on 304");
    const backCall = settleCalls.slice(callsBeforeBack).find((c) => !c.fresh && c.draft === "");
    assert.ok(backCall, "non-fresh return-to-A poll observed");
    assert.equal(backCall.inm, '"s-hold"', "return-to-A sent current applied ETag (s-hold), never stale per-URL s-read");

    // 6833 Usage header marker applied to #usage-wrap
    assert.equal(await ev(`document.getElementById("usage-wrap").getAttribute("data-t3x-usage-page")`), "1");

    // Gating settle-states off restores native Snooze thread button!
    assert.equal(await ev(`getComputedStyle(document.querySelector('button[aria-label="Snooze thread"]')).display`), "none");
    await ev(`window.__T3X_PICK_TEST__.change({ settleStates: false }); 1`);
    assert.notEqual(await ev(`getComputedStyle(document.querySelector('button[aria-label="Snooze thread"]')).display`), "none");
    await ev(`window.__T3X_PICK_TEST__.change({ settleStates: true }); 1`);

    // Open Fonts workspace so fontMenuOption registers its 5 capture listeners, then open panel & inspector!
    await ev(`window.__T3X_PICK_TEST__.openFontsAt("main"); 1`);
    await new Promise((r) => setTimeout(r, 150));
    await ev(`window.__T3X_PICK_TEST__.openPanel(document.querySelector(".t3x-star")); window.__T3X_PICK_TEST__.startFontPick(); 1`);
    const roDuring = await ev(`window.__liveRO.size`);
    assert.ok(roDuring >= 1, "inspector registered ResizeObserver");
    await ev(`window.__T3X_PICK_TEST__.endInspector(); 1`);

    // Verify /thread-times with ageAt/snoozedUntil hydrates gaps directly without needing /grouping!
    threadTimesWithGrouping = true;
    groupingMode = "fail";
    const beforeGrp = counts.grouping;
    await ev(`document.querySelector('[data-thread-item="${ENV}:${T1}"]').classList.remove("hidden-card"); window.dispatchEvent(new Event("focus")); 1`);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(await ev(`document.querySelector('[data-thread-item="${ENV}:${T2}"]').hasAttribute("data-t3x-gap")`), true, "hydrated ageAt produces gap between t1 (1m) and t2 (3h)");
    assert.equal(counts.grouping, beforeGrp, "thread-times ageAt avoided extra /grouping poll");
    await ev(`document.querySelector('[data-thread-item="${ENV}:${T1}"]').classList.add("hidden-card"); 1`);

    // Streaming mutations inside .messages-timeline-scroll must NOT synchronously storm ensure()
    const streamCheck = await ev(`(async () => {
      let rafs = 0;
      const origRaf = window.requestAnimationFrame;
      window.requestAnimationFrame = (cb) => { rafs++; return origRaf(cb); };
      const tl = document.getElementById("timeline");
      for (let i = 0; i < 10; i++) {
        const p = document.createElement("p");
        p.textContent = "token " + i;
        tl.append(p);
      }
      await new Promise((r) => setTimeout(r, 400));
      window.requestAnimationFrame = origRaf;
      return rafs;
    })()`);
    assert.equal(streamCheck, 0, "pure transcript streaming mutations skipped 4Hz ensure() storm");

    // Automatic once-per-version /diag check-in (WITHOUT t3x:diag=1!) fires at 8s with visible cardH & canaries!
    const diagDeadline = Date.now() + 9500;
    while (!diags.length && Date.now() < diagDeadline) await new Promise((r) => setTimeout(r, 150));
    assert.ok(diags.length >= 1, "automatic /diag check-in fired from /state.version without t3x:diag=1");
    assert.equal(await ev(`localStorage.getItem("t3x:reported-version")`), "v-r2-check");
    const d = diags[0];
    assert.equal(d.cardH, "60", "cardH measures visible cards only (skips 0px hidden cards)");
    assert.equal(d.cUsage, "1");
    assert.equal(d.cMermaid, "1");
    assert.equal(d.cQuestions, "1");
    assert.equal(d.cOutline, "1");
    assert.equal(d.cHead, "2");

    // Teardown strips data-t3x-pop-move, data-t3x-settle-states, data-t3x-gap, and disconnects all listeners & ResizeObservers!
    const torn = await ev(`(() => {
      window.t3xTeardown();
      return {
        docListeners: window.__docListeners.length,
        liveRO: window.__liveRO.size,
        popMove: document.documentElement.hasAttribute("data-t3x-pop-move"),
        settleStates: document.documentElement.hasAttribute("data-t3x-settle-states"),
        gaps: document.querySelectorAll("[data-t3x-gap]").length,
      };
    })()`);
    assert.equal(torn.docListeners, 0, "zero leaked document listeners after t3xTeardown");
    assert.equal(torn.liveRO, 0, "zero leaked ResizeObservers after t3xTeardown");
    assert.equal(torn.popMove, false, "data-t3x-pop-move stripped on teardown");
    assert.equal(torn.settleStates, false, "data-t3x-settle-states stripped on teardown");
    assert.equal(torn.gaps, 0, "data-t3x-gap stripped on teardown");

    // Second navigation with all usage tools disabled: verifies zero fresh=1 spam when lab-usage is absent!
    stateToolsDisabled = true;
    const freshBeforeDisabled = counts.stateFresh;
    await send("Page.navigate", { url: `http://127.0.0.1:${server.address().port}/#/usage` });
    await new Promise((r) => setTimeout(r, 600));
    assert.equal(counts.stateFresh, freshBeforeDisabled, "when all usage tools are disabled, boot does NOT send fresh=1");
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
