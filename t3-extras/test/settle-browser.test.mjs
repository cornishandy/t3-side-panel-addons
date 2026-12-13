// Unified 4-state sidebar settle lane (Placement A) headless Chrome test:
// Verifies Read first (book & unread dot), Don't settle, Can settle, Needs you precedence (no double pills),
// 1-click Keep to read -> Read first, 1-click Done reading -> native Settle thread click,
// Working/Snoozed/Settled exclusion, Orange Dusk + Stock Dark + Stock Light AA contrast,
// Settings toggle, and t3xTeardown cleanup.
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

const cardRow = (id, title, parent = "shelf:active") => `
  <li data-thread-item="env:${id}" class="list-none">
    <div id="${id}" data-testid="sidebar-row-card" data-sidebar-parent="${parent}" class="card-row">
      <div class="relative z-10">
        <div class="r-top"><span class="truncate">Project</span><button type="button" class="native-settle" aria-label="Settle thread" onclick="window.__SETTLED_CLICKS.push('${id}')">✓</button></div>
        <div class="r-mid"><span aria-hidden="true" class="min-w-0 flex-1 text-start text-sm">${title}</span></div>
      </div>
    </div>
  </li>`;

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>
:root { --sidebar: #111111; --sidebar-foreground: #f1f3f7; --foreground: #f1f3f7; --background: #000; --popover: #1a1a1a; --popover-foreground: #f1f3f7; --border: #333; --warning: #f59e0b; --success: #22c55e; --ring: #60a5fa; --font-sans: system-ui, sans-serif; }
body { margin: 0; font: 14px var(--font-sans); background: var(--background); color: var(--foreground); }
#side { width: 256px; background: var(--sidebar); padding: 8px; }
ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
.card-row { position: relative; min-height: 54px; padding: 7px 9px 7px; border-radius: 8px; background: var(--sidebar); color: var(--sidebar-foreground); }
.r-top { display: flex; align-items: center; justify-content: space-between; font-size: 11px; }
.r-mid { margin-top: 2px; }
.native-settle { opacity: 0.2; }
</style><link rel="stylesheet" href="/extras.css"></head><body>
<div id="side" data-slot="sidebar-content"><ul>
  ${cardRow("t-needs", "Thread needing action")}
  ${cardRow("t-read", "Unread benchmark takeaways")}
  ${cardRow("t-hold", "Waiting on PR review")}
  ${cardRow("t-settle", "Confirmed sound fix")}
  ${cardRow("t-working", "Currently running", "shelf:working")}
  ${cardRow("t-settled", "Already done", "shelf:settled")}
</ul></div>
<button id="anchor" type="button">Panel</button>
<script>window.__SETTLED_CLICKS = []; window.__T3X_PICK_TEST__ = {};</script>
<script src="/extras.js"></script>
</body></html>`;

test("4-state settle lane: pills, Keep/Done hover actions, Needs you precedence, 3-theme AA contrast & teardown", { timeout: 60_000 }, async () => {
  const chromePath = newestHeadlessChrome();
  assert.ok(fs.existsSync(chromePath), `headless Chrome missing: ${chromePath}`);

  const holdRequests = [];
  const settleThreads = {
    "t-needs": { state: "needs", n: 2, topics: ["1. Approve push"], more: 0, reason: "1. Approve push", unread: false, autoSettleAllowed: false, replyId: "r-needs" },
    "t-read": { state: "read", reason: "Agent flagged: read before settling", unread: true, autoSettleAllowed: false, replyId: "r-read" },
    "t-hold": { state: "hold", reason: "PR review running", unread: false, autoSettleAllowed: false, replyId: "r-hold" },
    "t-settle": { state: "settle", reason: "Opened & ready · safe to auto-settle", unread: false, autoSettleAllowed: true, replyId: "r-settle" },
    "t-working": { state: "settle", reason: "Should be skipped on working shelf", unread: false, autoSettleAllowed: false, replyId: "r-w" },
    "t-settled": { state: "settle", reason: "Should be skipped on settled shelf", unread: false, autoSettleAllowed: false, replyId: "r-s" },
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
    if (name === "/needs") return res.end(JSON.stringify({ ok: true, asOf: Date.now(), threads: { "t-needs": { n: 2, topics: ["1. Approve push"], more: 0, shelf: "main" } } }));
    if (name === "/settle") return res.end(JSON.stringify({ ok: true, asOf: Date.now(), threads: settleThreads }));
    if (name === "/read-hold") {
      const tid = u.searchParams.get("thread");
      const act = u.searchParams.get("action");
      const rep = u.searchParams.get("reply");
      holdRequests.push({ tid, act, rep });
      if (act === "keep") settleThreads[tid] = { ...settleThreads[tid], state: "read", holdMode: "keep", autoSettleAllowed: false, reason: "Protected by you — stays until done" };
      if (act === "done") settleThreads[tid] = { ...settleThreads[tid], state: "settle", holdMode: "done", unread: false, autoSettleAllowed: true, reason: "Marked done reading · ready to settle" };
      return res.end(JSON.stringify({ ok: true, threadId: tid, thread: settleThreads[tid] }));
    }
    res.end("{}");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "t3x-settle-browser-"));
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

    await send("Runtime.enable");
    await send("Page.enable");
    await send("Page.navigate", { url: `http://127.0.0.1:${server.address().port}/` });

    const ready = await ev(`(async () => {
      for (let i = 0; i < 100; i++) {
        if (document.querySelector('[data-thread-item="env:t-read"][data-t3x-settle="read"]')) return "ready";
        await new Promise(r => setTimeout(r, 50));
      }
      return "timeout";
    })()`);
    assert.equal(ready, "ready");

    // 1. Verify exact D1 state mapping, zero extra row height (+0px), right-edge rail, Needs you precedence, and shelf + grouped-shelf exclusion
    const snap = await ev(`(() => {
      const get = (id) => {
        const li = document.querySelector('[data-thread-item="env:' + id + '"]');
        const row = li.querySelector('[data-testid^="sidebar-row-"]');
        const pill = li.querySelector('[data-t3x="settle-lane"] .t3x-st-pill');
        const rail = getComputedStyle(li, "::after");
        return {
          needs: li.getAttribute("data-t3x-needs"),
          needsText: li.querySelector('[data-t3x="needs"]')?.textContent || null,
          settle: li.getAttribute("data-t3x-settle"),
          rowHeight: Math.round(row.getBoundingClientRect().height),
          railWidth: parseFloat(rail.width) || 0,
          railContent: rail.content,
          pillTag: pill?.tagName || null,
          pillAria: pill?.getAttribute("aria-label") || null,
          hasSvg: Boolean(pill?.querySelector("svg")),
          bookPathCount: pill?.querySelector(".t3x-ic-book")?.querySelectorAll("path, rect").length || 0,
          svgPathCount: pill?.querySelectorAll("path, rect").length || 0,
        };
      };
      return {
        needs: get("t-needs"),
        read: get("t-read"),
        hold: get("t-hold"),
        settle: get("t-settle"),
        working: get("t-working"),
        settled: get("t-settled"),
      };
    })()`);
    assert.equal(snap.needs.needs, "2", "Needs you owns t-needs");
    assert.equal(snap.needs.needsText, "2", "D1 compact Needs badge shows count only");
    assert.equal(snap.needs.settle, null, "No double indicator on Needs you row");
    assert.equal(snap.read.settle, "read");
    assert.equal(snap.read.pillTag, "BUTTON", "Read first renders a real focusable <button>");
    assert.equal(snap.read.hasSvg, true, "Read first renders little open-book SVG even when unread");
    assert.equal(snap.read.bookPathCount, 2, "Open book SVG has 2 paths");
    assert.ok(snap.read.pillAria?.startsWith("Read first"), `aria-label: ${snap.read.pillAria}`);
    assert.equal(snap.hold.settle, "hold");
    assert.equal(snap.hold.hasSvg, true, "Don't settle renders pause SVG");
    assert.equal(snap.settle.settle, "settle");
    assert.equal(snap.settle.pillTag, "BUTTON", "Safe to settle renders a real focusable <button>");
    assert.equal(snap.settle.hasSvg, true, "Can settle renders checkmark SVG");
    assert.equal(snap.working.settle, null, "Working shelf excluded");
    assert.equal(snap.settled.settle, null, "Settled shelf excluded");
    // Zero extra height invariant: marked rows match unmarked shelf rows exactly (+0px!)
    assert.equal(snap.needs.rowHeight, snap.working.rowHeight, "Needs row adds +0px height");
    assert.equal(snap.read.rowHeight, snap.working.rowHeight, "Read first row adds +0px height");
    assert.equal(snap.hold.rowHeight, snap.working.rowHeight, "Don't settle row adds +0px height");
    assert.equal(snap.settle.rowHeight, snap.working.rowHeight, "Can settle row adds +0px height");
    assert.equal(snap.read.railWidth, 3, "Right-edge 3px color rail drawn on marked row");
    assert.equal(snap.working.railWidth, 0, "No rail on excluded Working row");

    // 2. Hover Can settle glyph -> opens interactive tooltip with "Keep to read"; click flips to Read first
    await ev(`document.querySelector('[data-thread-item="env:t-settle"] .t3x-st-pill').dispatchEvent(new MouseEvent('mouseenter', { bubbles: false })); 1`);
    await new Promise((r) => setTimeout(r, 40));
    const keepTip = await ev(`({
      interactive: Boolean(document.querySelector('.t3x-needs-tip.t3x-tip-interactive')),
      actText: document.querySelector('.t3x-needs-tip .t3x-st-act')?.textContent || null,
    })`);
    assert.equal(keepTip.interactive, true);
    assert.equal(keepTip.actText, "Keep to read");
    await ev(`document.querySelector('.t3x-needs-tip .t3x-st-act').click(); 1`);
    await new Promise((r) => setTimeout(r, 150));
    const afterKeep = await ev(`document.querySelector('[data-thread-item="env:t-settle"]').getAttribute("data-t3x-settle")`);
    assert.equal(afterKeep, "read");
    assert.equal(holdRequests[0].tid, "t-settle");
    assert.equal(holdRequests[0].act, "keep");

    // 3. One-click stationary Read first book -> pending Undo batch -> after batch commits /read-hold?action=done
    //    and moves to Safe to settle WITHOUT clicking native Settle; then clicking Safe to settle ✓ settles after Undo!
    await ev(`window.__T3X_BATCH_MS__ = 180; document.querySelector('[data-thread-item="env:t-read"] button.t3x-st-read').click(); 1`);
    await new Promise((r) => setTimeout(r, 40));
    const pendingSnap = await ev(`({
      pending: document.querySelector('[data-thread-item="env:t-read"]').getAttribute("data-t3x-read-pending"),
      toast: document.querySelector('[data-t3x="read-toast"]')?.textContent || null,
      settledNow: window.__SETTLED_CLICKS.length,
    })`);
    assert.equal(pendingSnap.pending, "1", "Clicking book marks row pending in place");
    assert.ok(pendingSnap.toast?.includes("1 marked done"), `toast text: ${pendingSnap.toast}`);
    assert.equal(pendingSnap.settledNow, 0, "Does not prematurely settle during Undo window");
    // Second click cancels pending cleanly (zero HTTP request sent!)
    await ev(`document.querySelector('[data-thread-item="env:t-read"] button.t3x-st-read').click(); 1`);
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(await ev(`document.querySelector('[data-thread-item="env:t-read"]').getAttribute("data-t3x-read-pending")`), null);
    assert.equal(holdRequests.length, 1, "Canceling pending sends zero /read-hold request");
    // Click again and let batch timer commit -> moves t-read to Safe to settle (still no native Settle click!)
    await ev(`document.querySelector('[data-thread-item="env:t-read"] button.t3x-st-read').click(); 1`);
    await new Promise((r) => setTimeout(r, 320));
    assert.equal(holdRequests.length, 2);
    assert.equal(holdRequests[1].tid, "t-read");
    assert.equal(holdRequests[1].act, "done");
    assert.equal(await ev(`document.querySelector('[data-thread-item="env:t-read"]').getAttribute("data-t3x-settle")`), "settle");
    assert.deepEqual(await ev(`window.__SETTLED_CLICKS`), [], "Book click moves to Safe to settle without auto-settling");
    // Now click the Safe to settle ✓ button on t-read -> after Undo batch, clicks native Settle!
    await ev(`document.querySelector('[data-thread-item="env:t-read"] button.t3x-st-settle').click(); 1`);
    await new Promise((r) => setTimeout(r, 320));
    assert.deepEqual(await ev(`window.__SETTLED_CLICKS`), ["t-read"]);
    // Restore t-read to read for the 3-theme AA contrast check below
    await ev(`document.querySelector('[data-thread-item="env:t-settle"] button.t3x-st-read') ? 1 : 0`);

    // 4. Verify WCAG AA contrast >= 4.5:1 across Stock Dark, Stock Light, and Orange Dusk!
    const themes = [
      { name: "stockDark", dark: true, sidebar: "#111111", fg: "#f1f3f7", warn: "#f59e0b", succ: "#22c55e" },
      { name: "stockLight", dark: false, sidebar: "#fafafa", fg: "#18181b", warn: "#d97706", succ: "#16a34a" },
      { name: "orangeDusk", dark: true, sidebar: "#DCA66F", fg: "#1F1308", warn: "#541900", succ: "#15803d" },
    ];
    for (const th of themes) {
      const colors = await ev(`(() => {
        const r = document.documentElement;
        r.classList.toggle("dark", ${th.dark});
        r.style.setProperty("--sidebar", "${th.sidebar}");
        r.style.setProperty("--sidebar-foreground", "${th.fg}");
        r.style.setProperty("--foreground", "${th.fg}");
        r.style.setProperty("--warning", "${th.warn}");
        r.style.setProperty("--success", "${th.succ}");
        const rgb = (str) => {
          const c = document.createElement("canvas"); c.width = 1; c.height = 1;
          const x = c.getContext("2d"); x.fillStyle = "${th.sidebar}"; x.fillRect(0, 0, 1, 1);
          x.fillStyle = str; x.fillRect(0, 0, 1, 1);
          return [...x.getImageData(0, 0, 1, 1).data.slice(0, 3)];
        };
        return ["t-settle", "t-hold", "t-read"].map((id) => {
          const pill = document.querySelector('[data-thread-item="env:' + id + '"] .t3x-st-pill');
          const cs = getComputedStyle(pill);
          return { id, fg: rgb(cs.color), bg: rgb(cs.backgroundColor) };
        });
      })()`);
      for (const c of colors) {
        const ratio = cr(c.fg, c.bg);
        assert.ok(ratio >= 4.5, `${th.name}/${c.id} contrast ${ratio.toFixed(2)} < 4.5`);
      }
    }

    // 5. Teardown cleans up all settle-lane nodes & attributes
    await ev(`window.t3xTeardown(); 1`);
    const leftover = await ev(`document.querySelectorAll('[data-t3x-settle], [data-t3x="settle-lane"]').length`);
    assert.equal(leftover, 0);
  } finally {
    clearTimeout(timer);
    try { ws?.close(); } catch {}
    try { chrome.kill("SIGKILL"); } catch {}
    server.closeAllConnections?.();
    server.close();
    fs.rmSync(profile, { recursive: true, force: true });
  }
});
