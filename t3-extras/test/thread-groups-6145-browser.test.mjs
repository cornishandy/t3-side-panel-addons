// Real headless-Chrome verification for T3 Nightly 6145 Thread Groups + D1 zero-extra-row status indicators:
// 1. D1 right-edge 3px color rail + quiet glyph adds +0px height on sidebar-row-outline rows
// 2. Thread group headers stay glued to members across Pinned, Active, Working, Snoozed & Settled under Result Groups
// 3. Grouped rows inside Working / Snoozed / Settled never get active status rails; Snoozed gets Santa hat & Settled gets check-circle
// 4. Collapsed T3 thread group header gets the red "Needs you" pill
// 5. Auto-Fit & Shelf Limits fold T3 thread groups as atomic units (no orphaned headers or split tree lines)
// 6. Time Gaps never split members inside a T3 thread group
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

const groupHdr = (key, name, expanded = true, extra = "") => `
  <li class="group/thread-group relative flex h-9 shrink-0 list-none items-center pt-1">
    <button type="button" data-sidebar-row="${key}" aria-expanded="${expanded}" ${extra} class="grp-btn">
      <span class="chev">v</span><span class="min-w-0 flex-1 truncate">${name}</span><span class="cnt">2</span>
    </button>
  </li>`;

const outlineRow = (id, section, groupKey, title) => `
  <li data-thread-item="env:${id}" data-sidebar-section="${section}" class="list-none ps-5 relative">
    <div role="button" tabindex="0" data-sidebar-row="env:${id}" data-sidebar-parent="${groupKey}" data-testid="sidebar-row-outline" class="outline-row">
      <div class="flex h-6 min-w-0 items-center gap-2.5">
        <span class="size-4 shrink-0 picon"></span>
        <span class="min-w-0 text-start text-sm truncate grow-title">${title}</span>
        <span class="relative ml-auto flex h-6 shrink-0 items-center justify-end">
          <span class="ts"></span>
          <span class="hover-acts"><button type="button" aria-label="Settle thread">✓</button></span>
        </span>
      </div>
    </div>
  </li>`;

const PAGE = `<!doctype html><html class="dark"><head><meta charset="utf-8"><style>
:root {
  --sidebar: #141416; --sidebar-foreground: #f1f3f7; --sidebar-muted-foreground: #9ca3af;
  --foreground: #f1f3f7; --background: #0d0d0f; --popover: #1e1e22; --popover-foreground: #f1f3f7;
  --border: #2e2e34; --warning: #f59e0b; --success: #22c55e; --info: #3b82f6; --ring: #60a5fa;
  --font-sans: system-ui, sans-serif;
}
* { box-sizing: border-box; }
body { margin: 0; font: 13px var(--font-sans); background: var(--background); color: var(--foreground); }
#vp { width: 268px; height: 1100px; overflow-y: auto; background: var(--sidebar); padding: 8px; }
ul { list-style: none; margin: 0; padding: 0; }
.ps-5 { padding-left: 20px; } .relative { position: relative; }
.flex { display: flex; } .h-6 { height: 24px; } .h-9 { height: 36px; }
.items-center { align-items: center; } .justify-end { justify-content: flex-end; }
.min-w-0 { min-width: 0; } .flex-1 { flex: 1; } .shrink-0 { flex-shrink: 0; } .ml-auto { margin-left: auto; }
.gap-2\\.5 { gap: 10px; } .truncate { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.size-4 { width: 16px; height: 16px; display: inline-block; background: #6366f1; border-radius: 4px; }
.grow-title { min-width: 48px; flex: 100 1 0%; }
.grp-btn { display: flex; align-items: center; gap: 6px; width: 100%; height: 32px; background: transparent; color: var(--sidebar-foreground); border: 0; padding: 0 8px; text-align: left; }
.outline-row { position: relative; display: flex; flex-direction: column; justify-content: center; padding: 6px 10px 6px 12px; border-radius: 6px; min-height: 36px; }
.hover-acts { position: absolute; right: 0; opacity: 0; display: inline-flex; width: 42px; }
.shelf-hdr { height: 28px; display: flex; align-items: center; }
.shelf-toggle { width: 100%; height: 28px; background: transparent; color: var(--sidebar-foreground); border: 0; text-align: left; }
</style><link rel="stylesheet" href="/extras.css"></head><body>
<div id="vp" data-slot="scroll-area-viewport">
  <div data-slot="sidebar-content">
    <ul id="list">
      <li data-testid="sidebar-pinned-header"></li>
      ${groupHdr("group:pinned:gp1", "Pinned group")}
      ${outlineRow("p-1", "pinned", "group:pinned:gp1", "Pinned member 1")}
      <li data-testid="sidebar-pinned-divider"></li>
      <li data-testid="sidebar-active-placeholder"></li>
      ${groupHdr("group:active:ga1", "Active mixed group")}
      ${outlineRow("a-read", "active", "group:active:ga1", "Read first member")}
      ${outlineRow("a-needs", "active", "group:active:ga1", "Needs member")}
      ${outlineRow("a-plain", "active", "group:active:ga1", "Unmarked member")}
      <li data-thread-item="env:a-wait" data-sidebar-section="active" class="list-none ps-5 relative">
        <div role="button" tabindex="0" data-sidebar-row="env:a-wait" data-sidebar-parent="group:active:ga1" data-testid="sidebar-row-outline" class="outline-row">
          <div class="flex h-6 min-w-0 items-center gap-2.5">
            <span class="size-4 shrink-0 picon"></span>
            <span class="min-w-0 text-start text-sm truncate grow-title">Waiting on helpers</span>
            <span class="relative ml-auto flex h-6 shrink-0 items-center justify-end">
              <span class="ts"><svg viewBox="0 0 12 12" width="12" height="12"></svg></span>
              <span class="hover-acts"><button type="button" aria-label="Settle thread">✓</button></span>
            </span>
          </div>
        </div>
      </li>
      ${groupHdr("group:active:ga-col", "Collapsed group", false, 'data-t3x-group-members="a-hidden-need"')}
      <li data-testid="sidebar-working-header" class="shelf-hdr"><button type="button" data-sidebar-row="shelf:working" data-testid="sidebar-working-shelf-toggle" aria-expanded="true" class="shelf-toggle">Working</button></li>
      ${groupHdr("group:working:gw1", "Working group")}
      ${outlineRow("w-1", "working", "group:working:gw1", "Working member")}
      <li data-testid="sidebar-snoozed-header" class="shelf-hdr"><button type="button" data-sidebar-row="shelf:snoozed" data-testid="sidebar-snoozed-shelf-toggle" aria-expanded="true" class="shelf-toggle">Snoozed</button></li>
      ${groupHdr("group:snoozed:gsn1", "Snoozed group")}
      ${outlineRow("sn-1", "snoozed", "group:snoozed:gsn1", "Snoozed member")}
      <li data-testid="sidebar-settled-header" class="shelf-hdr"><button type="button" data-sidebar-row="shelf:settled" data-testid="sidebar-settled-shelf-toggle" aria-expanded="true" class="shelf-toggle">Settled</button></li>
      ${groupHdr("group:settled:gse1", "Settled group 1")}
      ${outlineRow("se-1", "settled", "group:settled:gse1", "Settled member 1")}
      ${outlineRow("se-2", "settled", "group:settled:gse1", "Settled member 2")}
      ${groupHdr("group:settled:gse2", "Settled group 2")}
      ${outlineRow("se-3", "settled", "group:settled:gse2", "Settled member 3")}
      ${groupHdr("group:settled:gse3", "Settled group 3")}
      ${outlineRow("se-4", "settled", "group:settled:gse3", "Settled member 4")}
      ${groupHdr("group:settled:gse4", "Settled group 4")}
      ${outlineRow("se-5", "settled", "group:settled:gse4", "Settled member 5")}
    </ul>
  </div>
</div>
<script>
  localStorage.setItem("t3x:settings:v1", JSON.stringify({
    resultGroups: true,
    settleStates: true,
    needsYou: true,
    snoozedHat: true,
    settledDone: true,
    workingHeader: true,
    fitSections: true,
    timeGaps: true,
    settledRule: { unit: "rows", value: 2 }
  }));
</script>
<script src="/extras.js"></script>
</body></html>`;

test("Nightly 6145 thread groups work cleanly across Result Groups, D1 indicators, Shelves, Auto-Fit, Hats/Checks & Gaps", { timeout: 60_000 }, async () => {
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
        "a-needs": { n: 2, topics: ["1. Pick style"], more: 0, shelf: "main", countsOnHidden: true },
        "a-hidden-need": { n: 1, topics: ["1. Hidden question"], more: 0, shelf: "main", countsOnHidden: true },
      },
    }));
    if (name === "/settle") return res.end(JSON.stringify({
      ok: true,
      asOf: now,
      threads: {
        "a-read": { state: "read", reason: "Read summary first", unread: true, autoSettleAllowed: false, replyId: "r1" },
        "a-needs": { state: "needs", n: 2, topics: ["1. Pick style"], more: 0, reason: "1. Pick style", unread: false, autoSettleAllowed: false, replyId: "r2" },
        "a-wait": { state: "working", workingKind: "waiting", activeChildCount: 2, reason: "Waiting on 2 running helpers", unread: false, autoSettleAllowed: false, replyId: "r3" },
        "w-1": { state: "settle", reason: "Should be skipped in working group", unread: false, autoSettleAllowed: false },
        "sn-1": { state: "settle", reason: "Should be skipped in snoozed group", unread: false, autoSettleAllowed: false },
        "se-1": { state: "settle", reason: "Should be skipped in settled group", unread: false, autoSettleAllowed: false },
      },
    }));
    if (name === "/grouping") return res.end(JSON.stringify({
      ok: true,
      asOf: now,
      localEnvironmentId: "env",
      threads: [
        { id: "a-read", ageAt: now - 60_000 },
        { id: "a-needs", ageAt: now - 48 * 3600_000 },
        { id: "a-plain", ageAt: now - 96 * 3600_000 },
      ],
    }));
    res.end("{}");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "t3x-tg6145-"));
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
        if (document.querySelector('[data-thread-item="env:a-read"][data-t3x-settle="read"]')
          && document.querySelector('#list[data-t3x-rg-active]')
          && document.querySelector('button[data-sidebar-row="group:active:ga-col"] [data-t3x="needs-hdr"]')) return "ready";
        await new Promise(r => setTimeout(r, 50));
      }
      return "timeout";
    })()`);
    assert.equal(ready, "ready");

    const res = await ev(`(() => {
      const ord = (sel) => Number(document.querySelector(sel)?.closest("li")?.style.order || -1);
      const h = (id) => Math.round(document.querySelector('[data-thread-item="env:' + id + '"] [data-testid="sidebar-row-outline"]').getBoundingClientRect().height);
      const rail = (id) => {
        const li = document.querySelector('[data-thread-item="env:' + id + '"]');
        const cs = getComputedStyle(li, "::after");
        return { content: cs.content, width: parseFloat(cs.width) || 0 };
      };
      const before = (id) => {
        const row = document.querySelector('[data-thread-item="env:' + id + '"] [data-testid="sidebar-row-outline"]');
        const cs = getComputedStyle(row, "::before");
        return { content: cs.content, width: parseFloat(cs.width) || 0, bg: cs.backgroundImage };
      };
      return {
        // 1. D1 zero extra height on outline rows
        hRead: h("a-read"),
        hNeeds: h("a-needs"),
        hPlain: h("a-plain"),
        readRail: rail("a-read"),
        needsRail: rail("a-needs"),
        plainRail: rail("a-plain"),
        waitRail: rail("a-wait"),
        waitRailOnly: document.querySelector('[data-thread-item="env:a-wait"]').hasAttribute("data-t3x-settle-rail-only"),
        waitDuplicateGlyph: Boolean(document.querySelector('[data-thread-item="env:a-wait"] [data-t3x="settle-lane"]')),
        // 2. Group headers stay immediately before their members across ALL 5 sections (never detached to order 0)
        orders: {
          pinnedHdr: ord('button[data-sidebar-row="group:pinned:gp1"]'),
          pinnedMem: ord('[data-thread-item="env:p-1"]'),
          activeHdr: ord('button[data-sidebar-row="group:active:ga1"]'),
          activeMem: ord('[data-thread-item="env:a-read"]'),
          workHdr: ord('button[data-sidebar-row="group:working:gw1"]'),
          workMem: ord('[data-thread-item="env:w-1"]'),
          snoozeHdr: ord('button[data-sidebar-row="group:snoozed:gsn1"]'),
          snoozeMem: ord('[data-thread-item="env:sn-1"]'),
          settleHdr: ord('button[data-sidebar-row="group:settled:gse1"]'),
          settleMem: ord('[data-thread-item="env:se-1"]'),
        },
        // 3. Grouped shelf rows excluded from active settle status, and receive Snoozed hat / Settled check
        shelfSettleAttrs: ["w-1", "sn-1", "se-1"].map((x) => document.querySelector('[data-thread-item="env:' + x + '"]').getAttribute("data-t3x-settle")),
        snoozeBefore: before("sn-1"),
        settleBefore: before("se-1"),
        // 4. Collapsed active thread group gets red Needs you header pill AND sorts into Needs input bucket
        collapsedHdrPill: document.querySelector('button[data-sidebar-row="group:active:ga-col"] [data-t3x="needs-hdr"]')?.textContent || null,
        collapsedHdrBucket: document.querySelector('button[data-sidebar-row="group:active:ga-col"]')?.closest("li")?.getAttribute("data-t3x-rg") || null,
        // 5. Shelf limit (n: 2) folds settled groups 3 & 4 atomically (headers AND members folded together, group 1 & 2 intact)
        gse1HdrFolded: document.querySelector('button[data-sidebar-row="group:settled:gse1"]').closest("li").hasAttribute("data-t3x-shelf-folded"),
        gse1Mem2Folded: document.querySelector('[data-thread-item="env:se-2"]').hasAttribute("data-t3x-shelf-folded"),
        gse3HdrFolded: document.querySelector('button[data-sidebar-row="group:settled:gse3"]').closest("li").hasAttribute("data-t3x-shelf-folded"),
        gse3MemFolded: document.querySelector('[data-thread-item="env:se-4"]').hasAttribute("data-t3x-shelf-folded"),
        // 6. Time gaps skip intra-group outline members
        intraGroupGaps: document.querySelectorAll('[data-thread-item^="env:a-"][data-t3x-gap]').length,
      };
    })()`);

    assert.equal(res.hRead, res.hPlain, "Read first outline row adds +0px height");
    assert.equal(res.hNeeds, res.hPlain, "Needs outline row adds +0px height");
    assert.equal(res.readRail.width, 3, "Read first outline row has 3px right rail");
    assert.equal(res.needsRail.width, 3, "Needs outline row has 3px right rail");
    assert.equal(res.plainRail.width, 0, "Unmarked outline row has no rail");
    assert.equal(res.waitRail.width, 3, "Waiting outline row keeps 3px blue right rail");
    assert.equal(res.waitRailOnly, true, "Waiting row with native T3 Waiting SVG sets rail-only mode");
    assert.equal(res.waitDuplicateGlyph, false, "No duplicate blue clock glyph next to T3's native Waiting icon");

    assert.equal(res.orders.pinnedMem, res.orders.pinnedHdr + 2, `Pinned group glued: ${JSON.stringify(res.orders)}`);
    assert.equal(res.orders.activeMem, res.orders.activeHdr + 2, `Active group glued: ${JSON.stringify(res.orders)}`);
    assert.equal(res.orders.workMem, res.orders.workHdr + 2, `Working group glued: ${JSON.stringify(res.orders)}`);
    assert.equal(res.orders.snoozeMem, res.orders.snoozeHdr + 2, `Snoozed group glued: ${JSON.stringify(res.orders)}`);
    assert.equal(res.orders.settleMem, res.orders.settleHdr + 2, `Settled group glued: ${JSON.stringify(res.orders)}`);
    assert.ok(res.orders.workHdr >= 10000 && res.orders.snoozeHdr >= 10000 && res.orders.settleHdr >= 10000, "Shelf group headers stay in their shelf order band");

    assert.deepEqual(res.shelfSettleAttrs, [null, null, null], "No active status indicators on Working/Snoozed/Settled grouped rows");
    assert.ok(res.snoozeBefore.width >= 15 && res.snoozeBefore.bg.includes("data:image/svg+xml"), "Grouped snoozed row wears Santa hat");
    assert.ok(res.settleBefore.width >= 14 && res.settleBefore.content === '""', "Grouped settled row draws check-circle");

    assert.equal(res.collapsedHdrPill, "1 needs you", "Collapsed thread group shows red Needs you pill");
    assert.equal(res.collapsedHdrBucket, "needs-input", "Collapsed thread group with hidden ask sorts into Needs input bucket");

    assert.equal(res.gse1HdrFolded, false, "Settled group 1 header stays visible");
    assert.equal(res.gse1Mem2Folded, false, "Settled group 1 second member stays intact with its group");
    assert.equal(res.gse3HdrFolded, true, "Settled group 3 header folds atomically with its members");
    assert.equal(res.gse3MemFolded, true, "Settled group 3 member folds atomically with its header");

    assert.equal(res.intraGroupGaps, 0, "Time gaps never split intra-group outline rows");

    // 7. Auto-Fit under tight viewport folds settled group 2 atomically (header + member together, zero orphaned header)
    const fitRes = await ev(`(async () => {
      document.getElementById("vp").style.height = "380px";
      window.dispatchEvent(new Event("resize"));
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const second = document.querySelector('button[data-sidebar-row="group:settled:gse2"]').closest("li");
      if (!second.checkVisibility()) throw Error("Auto-fit overrode the manual two-group limit");
      const saved = JSON.parse(localStorage.getItem("t3x:settings:v1") || "{}");
      window.dispatchEvent(new StorageEvent("storage", { key: "t3x:settings:v1",
        newValue: JSON.stringify({ ...saved, settledRule: { unit: "auto" } }) }));
      for (let i = 0; i < 40; i++) {
        if (document.querySelector('button[data-sidebar-row="group:settled:gse2"]').closest("li").hasAttribute("data-t3x-fit-folded")) break;
        await new Promise(r => setTimeout(r, 40));
      }
      const g2Hdr = document.querySelector('button[data-sidebar-row="group:settled:gse2"]').closest("li").hasAttribute("data-t3x-fit-folded");
      const g2Mem = document.querySelector('[data-thread-item="env:se-3"]').hasAttribute("data-t3x-fit-folded");
      const g1Hdr = document.querySelector('button[data-sidebar-row="group:settled:gse1"]').closest("li").hasAttribute("data-t3x-fit-folded");
      const g1M1 = document.querySelector('[data-thread-item="env:se-1"]').hasAttribute("data-t3x-fit-folded");
      const g1M2 = document.querySelector('[data-thread-item="env:se-2"]').hasAttribute("data-t3x-fit-folded");
      return { g2Hdr, g2Mem, g1Hdr, g1M1, g1M2 };
    })()`);
    assert.equal(fitRes.g2Hdr, true, "Auto-Fit folds settled group 2 header atomically");
    assert.equal(fitRes.g2Mem, true, "Auto-Fit folds settled group 2 member atomically with header");
    assert.equal(fitRes.g1Hdr, fitRes.g1M1, "Auto-Fit never orphans group 1 header from member 1");
    assert.equal(fitRes.g1M1, fitRes.g1M2, "Auto-Fit never splits group 1 members apart");

    // The same header can now supply an authoritative live outline. Use a
    // mixed remote/local ID and leave the hidden Needs you signal in place.
    const grouped = await ev(`(async () => {
      const header = document.querySelector('button[data-sidebar-row="group:active:ga-col"]');
      const li = header.parentElement;
      const list = document.getElementById("list");
      const vp = document.getElementById("vp");
      vp.style.height = "1600px";
      const calls = [];
      const group = { id: "ga-col", name: "Mix" };
      const member = (id, fields) => ({ environmentId: "env", id, group, title: id, runtime: null, ...fields });
      const outline = {
        id: header.dataset.sidebarRow, section: "active", group, collapsed: true,
        members: [
          member("first", { title: "<approval>", hasPendingApprovals: true }),
          member("first", { environmentId: "other", title: "Failure", latestRun: { status: "failed" } }),
          member("a-hidden-need"), member("busy", { runtime: { status: "running" } }),
        ]
      };
      // Simulate an unrelated render. Both roots share the current sidebar,
      // while the host still points to its original, obsolete outline.
      const stale = { memoizedProps: { outline: { ...outline, members: outline.members.slice() } } };
      const live = { memoizedProps: { outline }, alternate: stale };
      stale.alternate = live;
      const root = { child: live };
      const other = { child: live, alternate: root };
      root.alternate = other;
      root.stateNode = other.stateNode = { current: root };
      stale.return = root;
      live.return = other;
      header.__reactFiber$fixture = stale;
      const row = list.querySelector('[data-sidebar-row="env:a-plain"]');
      row.__reactFiber$fixture = { memoizedProps: {
        thread: { id: "a-plain", environmentId: "env" },
        onThreadActivate: ref => calls.push(ref),
      } };
      const wait = async fn => {
        for (let i = 0; i < 60 && !fn(); i++) await new Promise(r => setTimeout(r, 35));
        if (!fn()) throw Error("group controls did not settle");
      };
      header.setAttribute("aria-expanded", "false");
      const names = () => [...li.querySelectorAll(".t3x-gp-name")].map(n => n.textContent);
      await wait(() => names().length === 2);
      const result = {
        total: header.querySelector('[data-t3x="group-total"]').textContent,
        oldPill: !!header.querySelector('[data-t3x="needs-hdr"]'),
        names: names(), nested: !!header.querySelector('button'),
        counts: li.querySelector('.t3x-gp-counts').textContent,
        overflow: li.querySelector('.t3x-gp-more').innerText.replace(/\\s+/g, ' '),
      };
      // Cross the last preview control into the next native sidebar row.
      const key = key => document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      header.focus();
      for (let i = 0; i < 5; i++) key("ArrowDown");
      result.next = document.activeElement.dataset.sidebarRow;
      root.stateNode.current = other;
      const more = li.querySelector(".t3x-gp-more");
      more.focus();
      const destination = more.getAttribute("aria-label");
      for (let i = 0; i < 3; i++) {
        header.setAttribute("aria-expanded", "false");
        await new Promise(resolve => setTimeout(resolve, 30));
        if (document.activeElement !== more || destination !== more.getAttribute("aria-label") ||
            names().join() !== result.names.join()) throw Error("unstable overflow focus");
      }
      const failure = li.querySelectorAll(".t3x-gp-row")[1];
      failure.focus();
      failure.click();
      result.stillClosed = header.getAttribute("aria-expanded") === "false";
      result.calls = calls;
      vp.style.width = "156px";
      result.fits = li.scrollWidth <= li.clientWidth + 1;
      result.stacked = getComputedStyle(failure).flexDirection;
      // A stale button must never open a former member.
      outline.members.splice(1, 1);
      root.stateNode.current = root;
      failure.click();
      await wait(() => !failure.isConnected);
      result.focusReturned = document.activeElement === header;
      outline.members.push(member("another", { hasPendingUserInput: true }));
      header.setAttribute("aria-expanded", "false");
      await wait(() => li.querySelector(".t3x-gp-more"));
      header.onclick = () => {
        outline.collapsed = false;
        header.setAttribute("aria-expanded", "true");
        for (const member of outline.members) {
          const child = document.createElement("li");
          child.dataset.threadItem = member.environmentId + ":" + member.id;
          const target = document.createElement("button");
          target.dataset.sidebarParent = outline.id;
          target.dataset.sidebarRow = child.dataset.threadItem;
          child.append(target);
          li.after(child);
        }
      };
      li.querySelector(".t3x-gp-more").click();
      await wait(() => document.activeElement?.dataset.sidebarParent === outline.id);
      result.focused = document.activeElement.dataset.sidebarRow;
      result.duplicate = !!li.querySelector('[data-t3x="group-preview"]');
      return result;
    })()`);
    assert.deepEqual(grouped, {
      next: "shelf:working", total: "4", oldPill: false, names: ["<approval>", "Failure"], nested: false,
      counts: "1 working", overflow: "+1 more 1 request", stillClosed: true,
      calls: [{ environmentId: "other", threadId: "first" }], fits: true, stacked: "column",
      focusReturned: true, focused: "env:a-hidden-need", duplicate: false,
    });
  } finally {
    clearTimeout(timer);
    try { ws?.close(); } catch {}
    try { chrome.kill("SIGKILL"); } catch {}
    server.closeAllConnections?.();
    server.close();
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  }
});
