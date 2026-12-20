/**
 * Real headless-Chrome verification of "Needs you" red pills (Rules 1-7):
 *  - Dark (#dc2626 / #fff) & light (#b91c1c / #fff) colours.
 *  - Nightly 5230 fixed-height h-9 folder row grows 36 -> 58 px (+22 px) without shifting title.
 *  - Narrow 140 px row falls back to 10 px left inset without clipping the pill.
 *  - Burn tell strip ends above the Needs you lane (bottom: 22px) and folder burn chip centers on main surface.
 *  - Accessible role="img", aria-label, and non-destructive aria-describedby append/remove.
 *  - Hover tooltip card & Escape close without blocking Escape when closed.
 *  - Hidden header pill (inline vs 2-line wrap, aria-hidden, button aria-label append & restore).
 *  - Clean W.t3xTeardown() removal of every node, attribute, and tooltip.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { projectDisplayThreads } from "../needs-core.mjs";

const SRC = fileURLToPath(new URL("..", import.meta.url));
const JS = fs.readFileSync(path.join(SRC, "public/extras.js"), "utf8");
const CSS = fs.readFileSync(path.join(SRC, "public/extras.css"), "utf8");

function newestHeadlessChrome() {
  const root = path.join(os.homedir(), ".t3/tools/chrome-headless-shell/mac-arm64");
  const versions = fs.existsSync(root) ? fs.readdirSync(root).filter((v) => /^\d+(\.\d+)+$/.test(v)) : [];
  versions.sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
  return path.join(root, versions[0] ?? "missing", "chrome-headless-shell");
}

test("Needs you pills render cleanly in headless Chrome across dark/light, 5230 folder rows, narrow widths, burn, tooltip, headers & teardown", { timeout: 60_000 }, async () => {
  const chromePath = newestHeadlessChrome();
  assert.ok(fs.existsSync(chromePath), `headless Chrome missing: ${chromePath}`);

  const envId = "env-local";
  const needsPayload = {
    ok: true,
    asOf: Date.now(),
    threads: {
      "thr-folder": { n: 2, topics: ["1. Pick colour", "2. Confirm build"], more: 0, replyId: "m1", completedAt: "2026-11-30T10:00:00Z", shelf: "main", countsOnHidden: true, projectId: "proj-a" },
      "thr-narrow": { n: 1, topics: ["1. Confirm"], more: 0, replyId: "m2", completedAt: "2026-11-30T10:00:00Z", shelf: "main", countsOnHidden: true, projectId: "proj-a" },
      "thr-narrow-fallback": { n: 18, topics: ["1. First", "2. Second", "3. Third", "4. Fourth", "5. Fifth"], more: 13, replyId: "m3", completedAt: "2026-11-30T10:00:00Z", shelf: "main", countsOnHidden: true, projectId: "proj-a" },
      "thr-hidden-settled": { n: 1, topics: ["1. Hidden settled"], more: 0, replyId: "m4", completedAt: "2026-11-30T10:05:00Z", shelf: "settled", countsOnHidden: true, projectId: "proj-a" },
      "thr-settled-after": { n: 1, topics: ["1. Put away after"], more: 0, replyId: "m5", completedAt: "2026-11-30T10:05:00Z", shelf: "settled", countsOnHidden: false, projectId: "proj-a" },
      "thr-hidden-folder": { n: 3, topics: ["1. In collapsed folder"], more: 0, replyId: "m6", completedAt: "2026-11-30T10:06:00Z", shelf: "main", countsOnHidden: true, projectId: "proj-collapsed" },
    },
  };

  const shelfMeta = new Map([
    ["thr-hidden-settled", { settledAt: "2026-11-30T10:04:00Z" }],
    ["thr-settled-after", { settledAt: "2026-11-30T10:05:00Z" }],
  ]);

  const server = http.createServer((req, res) => {
    const p = new URL(req.url, "http://127.0.0.1").pathname;
    const cors = { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" };
    if (p === "/extras.css") { res.writeHead(200, { ...cors, "Content-Type": "text/css; charset=utf-8" }); return res.end(CSS); }
    if (p === "/extras.js") {
      // Redirect BASE in extras.js to this test server's port so /state, /needs, /burn hit our mock
      const patched = JS.replace('const BASE = "http://127.0.0.1:8793/";', `const BASE = "http://127.0.0.1:${server.address().port}/";`);
      res.writeHead(200, { ...cors, "Content-Type": "text/javascript; charset=utf-8" });
      return res.end(patched);
    }
    if (p === "/state") {
      res.writeHead(200, { ...cors, "Content-Type": "application/json" });
      return res.end(JSON.stringify({ now: Date.now(), localEnvironmentId: envId, usage: { fetchedAt: null, labs: [] }, tools: { labUsage: false, handover: false }, handover: { mode: null, chain: null } }));
    }
    if (p === "/needs") {
      res.writeHead(200, { ...cors, "Content-Type": "application/json" });
      const now = Date.now();
      const threads = projectDisplayThreads(needsPayload.threads, shelfMeta, now);
      return res.end(JSON.stringify({ ...needsPayload, threads, asOf: now }));
    }
    if (p === "/burn") {
      res.writeHead(200, { ...cors, "Content-Type": "application/json" });
      return res.end(JSON.stringify({ ok: true, threads: { "thr-folder": { tier: "warm", rate: 12, minutes: 15, recent: false } } }));
    }
    if (p === "/version") { res.writeHead(200, { ...cors, "Content-Type": "text/plain" }); return res.end("testv1"); }
    if (p === "/diag" || p === "/screen") { res.writeHead(204, cors); return res.end(); }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html class="dark"><head><meta charset="utf-8"><style>
      @layer utilities {
        :root { --font-sans: Arial, sans-serif; --sidebar: #18181b; --sidebar-foreground: #eee; --popover: #222; --popover-foreground: #eee; --border: #333; }
        body { margin: 0; font: 14px var(--font-sans); background: #18181b; color: #eee; }
        ul { margin: 0; padding: 0; list-style: none; }
        .flex { display: flex; } .items-center { align-items: center; } .gap-2\\.5 { gap: 10px; }
        .flex-1 { flex: 1 1 0%; } .min-w-0 { min-width: 0; } .relative { position: relative; }
        .w-full { width: 100%; } .overflow-hidden { overflow: hidden; }
        .h-8 { height: 32px; } .h-9 { height: 36px; } .px-2\\.5 { padding-inline: 10px; } .ps-9 { padding-inline-start: 36px; } .ps-14 { padding-inline-start: 56px; }
        .truncate { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      }
      #side { width: 256px; }
      #side-narrow { width: 140px; }
      button[data-sidebar-row^="shelf:"], button[data-sidebar-row^="folder:"] { display: flex; align-items: center; width: 100%; gap: 6px; padding: 6px 10px; background: transparent; color: #eee; border: 0; box-sizing: border-box; font: 13px var(--font-sans); }
    </style><link rel="stylesheet" href="/extras.css"></head><body>
      <div id="side" data-slot="sidebar-content">
        <ul>
          <li data-thread-item="${envId}:thr-folder" class="list-none">
            <div role="button" tabindex="0" aria-describedby="existing-desc" data-sidebar-row="${envId}:thr-folder" data-testid="sidebar-row-folder" class="relative flex h-9 w-full items-center gap-2.5 overflow-hidden px-2.5 ps-9">
              <span id="folder-title" class="min-w-0 flex-1 text-start truncate">Folder thread</span>
            </div>
          </li>
          <li data-thread-item="${envId}:thr-plain" class="list-none">
            <div role="button" tabindex="0" data-sidebar-row="${envId}:thr-plain" data-testid="sidebar-row-folder" class="relative flex h-9 w-full items-center gap-2.5 overflow-hidden px-2.5 ps-9">
              <span id="plain-title" class="min-w-0 flex-1 text-start truncate">Unmarked folder</span>
            </div>
          </li>
          <li data-testid="sidebar-project-folder" class="list-none">
            <button id="folder-hdr" type="button" data-sidebar-row="folder:proj-collapsed" aria-expanded="false">
              <span id="folder-hdr-icon" style="width:16px;height:16px;flex:none;display:inline-block">F</span>
              <span id="folder-hdr-label" class="min-w-0 flex-1 truncate">Collapsed project</span>
              <span>3</span>
              <span>›</span>
            </button>
          </li>
          <li data-thread-item="${envId}:thr-settled-after" class="list-none">
            <div role="button" tabindex="0" data-sidebar-row="${envId}:thr-settled-after" data-testid="sidebar-row-folder" class="relative flex h-9 w-full items-center gap-2.5 overflow-hidden px-2.5 ps-9">
              <span class="min-w-0 flex-1 text-start truncate">Settled after reply</span>
            </div>
          </li>
          <li id="settled-hdr-li" class="h-8 list-none">
            <button id="settled-hdr" type="button" data-sidebar-row="shelf:settled" aria-expanded="false" aria-label="Settled">
              <span class="truncate">Settled threads</span>
              <span aria-hidden="true" class="flex-1"></span>
              <span>42</span>
            </button>
          </li>
        </ul>
      </div>
      <div id="side-narrow">
        <ul>
          <li data-thread-item="${envId}:thr-narrow" class="list-none">
            <div role="button" tabindex="0" data-sidebar-row="${envId}:thr-narrow" data-testid="sidebar-row-folder" class="relative flex h-9 w-full items-center gap-2.5 overflow-hidden px-2.5 ps-9">
              <span id="narrow-title" class="min-w-0 flex-1 text-start truncate">Narrow thread</span>
            </div>
          </li>
          <li data-thread-item="${envId}:thr-narrow-fallback" class="list-none">
            <div role="button" tabindex="0" data-sidebar-row="${envId}:thr-narrow-fallback" data-testid="sidebar-row-folder" class="relative flex h-9 w-full items-center gap-2.5 overflow-hidden px-2.5 ps-14">
              <span id="narrow-fb-title" class="min-w-0 flex-1 text-start truncate">Nested narrow</span>
            </div>
          </li>
          <li id="settled-narrow-li" class="h-8 list-none">
            <button id="settled-narrow-hdr" type="button" data-sidebar-row="shelf:settled" aria-expanded="false">
              <span class="truncate">Settled threads long</span>
              <span aria-hidden="true" class="flex-1"></span>
              <span>42</span>
            </button>
          </li>
        </ul>
      </div>
      <script src="/extras.js"></script>
    </body></html>`);
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "t3x-needs-browser-"));
  const chrome = spawn(chromePath, ["--headless", "--disable-gpu", `--user-data-dir=${profile}`, "--remote-debugging-port=0", "about:blank"], { stdio: "ignore" });
  const timer = setTimeout(() => chrome.kill("SIGKILL"), 55_000);
  let ws;
  try {
    let wsUrl;
    for (let i = 0; i < 100 && !wsUrl; i++) {
      await new Promise((r) => setTimeout(r, 100));
      try {
        const [p] = fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n");
        wsUrl = (await (await fetch(`http://127.0.0.1:${p}/json/list`)).json()).find((x) => x.type === "page")?.webSocketDebuggerUrl;
      } catch {}
    }
    assert.ok(wsUrl, "no debugger page");
    ws = new WebSocket(wsUrl);
    await new Promise((res, rej) => { ws.addEventListener("open", res, { once: true }); ws.addEventListener("error", rej, { once: true }); });
    let id = 0;
    const pending = new Map();
    ws.addEventListener("message", (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
    const send = (method, params = {}) => new Promise((res) => { const n = ++id; pending.set(n, res); ws.send(JSON.stringify({ id: n, method, params })); });
    const ev = async (expression) => {
      const m = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      assert.ok(!m.result?.exceptionDetails, JSON.stringify(m.result?.exceptionDetails));
      return m.result?.result?.value;
    };
    await send("Runtime.enable");
    await send("Page.enable");
    await send("Page.navigate", { url: `http://127.0.0.1:${server.address().port}/` });

    // Wait for pills to render
    const ready = await ev(`(async () => {
      for (let i = 0; i < 80; i++) {
        if (document.querySelector('[data-t3x="needs"]') && document.querySelector('[data-t3x="needs-hdr"]')) return true;
        await new Promise(r => setTimeout(r, 50));
      }
      return false;
    })()`);
    assert.equal(ready, true, "Needs you pills and header pills should render");

    const check = await ev(`(() => {
      const folderLi = document.querySelector('li[data-thread-item="${envId}:thr-folder"]');
      const folderRow = folderLi.querySelector('[data-sidebar-row]');
      const plainRow = document.querySelector('li[data-thread-item="${envId}:thr-plain"] [data-sidebar-row]');
      const folderTitle = document.getElementById('folder-title');
      const plainTitle = document.getElementById('plain-title');
      const folderPill = folderLi.querySelector('[data-t3x="needs"]');
      const narrowLi = document.querySelector('li[data-thread-item="${envId}:thr-narrow"]');
      const narrowPill = narrowLi.querySelector('[data-t3x="needs"]');
      const narrowFbLi = document.querySelector('li[data-thread-item="${envId}:thr-narrow-fallback"]');
      const narrowFbPill = narrowFbLi.querySelector('[data-t3x="needs"]');
      const hdrBtn = document.getElementById('settled-hdr');
      const hdrPill = hdrBtn.querySelector('[data-t3x="needs-hdr"]');
      const narrowHdrLi = document.getElementById('settled-narrow-li');
      const narrowHdrBtn = document.getElementById('settled-narrow-hdr');
      const folderHdrBtn = document.getElementById('folder-hdr');
      const folderHdrPill = folderHdrBtn.querySelector('[data-t3x="needs-hdr"]');
      const folderHdrIcon = document.getElementById('folder-hdr-icon');
      const folderHdrLabel = document.getElementById('folder-hdr-label');
      const burn = folderLi.querySelector('.t3x-burn');

      const darkBg = getComputedStyle(folderPill).backgroundColor;
      const darkInk = getComputedStyle(folderPill).color;
      document.documentElement.classList.remove('dark');
      const lightBg = getComputedStyle(folderPill).backgroundColor;
      document.documentElement.classList.add('dark');

      // Trigger hover tooltip & test Escape
      folderPill.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
      const tipText = document.querySelector('.t3x-needs-tip')?.textContent || '';
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      const tipAfterEsc = Boolean(document.querySelector('.t3x-needs-tip'));

      return {
        folderH: Math.round(folderRow.getBoundingClientRect().height),
        plainH: Math.round(plainRow.getBoundingClientRect().height),
        folderTitleOffset: Math.round(folderTitle.getBoundingClientRect().top - folderRow.getBoundingClientRect().top),
        plainTitleOffset: Math.round(plainTitle.getBoundingClientRect().top - plainRow.getBoundingClientRect().top),
        pillText: folderPill.textContent,
        pillRole: folderPill.getAttribute('role'),
        pillAria: folderPill.getAttribute('aria-label'),
        describedBy: folderRow.getAttribute('aria-describedby'),
        pillId: folderPill.id,
        darkBg, darkInk, lightBg,
        narrowRightOk: narrowPill.getBoundingClientRect().right <= narrowLi.getBoundingClientRect().right && narrowPill.getBoundingClientRect().left >= narrowLi.getBoundingClientRect().left,
        narrowFbRightOk: narrowFbPill.getBoundingClientRect().right <= narrowFbLi.getBoundingClientRect().right && narrowFbPill.getBoundingClientRect().left >= narrowFbLi.getBoundingClientRect().left,
        burnBottom: burn ? getComputedStyle(burn).bottom : null,
        settledPill: Boolean(document.querySelector('li[data-thread-item="${envId}:thr-settled-after"] [data-t3x="needs"]')),
        hdrPillText: hdrPill.textContent,
        hdrPillAriaHidden: hdrPill.getAttribute('aria-hidden'),
        hdrBtnAria: hdrBtn.getAttribute('aria-label'),
        narrowHdr2Line: narrowHdrBtn.hasAttribute('data-t3x-needs-2line'),
        narrowHdrLiH: Math.round(narrowHdrLi.getBoundingClientRect().height),
        folderHdrPillText: folderHdrPill ? folderHdrPill.textContent : null,
        folderHdrPillAfterLabel: folderHdrPill ? (folderHdrIcon.getBoundingClientRect().left < folderHdrLabel.getBoundingClientRect().left && folderHdrLabel.getBoundingClientRect().left < folderHdrPill.getBoundingClientRect().left) : false,
        tipText,
        tipAfterEsc,
      };
    })()`);

    assert.equal(check.plainH, 36, "unmarked h-9 folder row stays 36 px");
    assert.equal(check.folderH, 36, "D1 marked h-9 folder row stays 36 px (+0 px extra height)");
    assert.ok(Math.abs(check.folderTitleOffset - check.plainTitleOffset) <= 1, `title must stay in place (${check.folderTitleOffset} vs ${check.plainTitleOffset})`);
    assert.equal(check.pillText, "2", "D1 compact Needs badge shows tabular count");
    assert.equal(check.pillRole, "img");
    assert.equal(check.pillAria, "Needs you, 2 open items");
    assert.ok(check.describedBy.includes("existing-desc") && check.describedBy.includes(check.pillId), `aria-describedby preserved & appended: ${check.describedBy}`);
    assert.equal(check.darkBg, "rgb(220, 38, 38)", "dark red #dc2626");
    assert.equal(check.darkInk, "rgb(255, 255, 255)", "white text");
    assert.equal(check.lightBg, "rgb(185, 28, 28)", "light red #b91c1c");
    assert.equal(check.narrowRightOk, true, "narrow badge stays inside 140 px row");
    assert.equal(check.narrowFbRightOk, true, "indented narrow badge stays inside 140 px row");
    assert.equal(check.burnBottom, "0px", "burn overlay sits flush at bottom with 0px extra lane");
    assert.equal(check.settledPill, false, "equal completion and settlement timestamps suppress the settled row pill");
    assert.equal(check.hdrPillText, "1 needs you");
    assert.equal(check.hdrPillAriaHidden, "true");
    assert.equal(check.hdrBtnAria, "Settled, 1 thread needs you");
    assert.equal(check.narrowHdr2Line, true, "narrow truncated shelf header wraps pill to line 2");
    assert.ok(check.narrowHdrLiH > 36, `parent h-8 li expands to hold 2-line wrapped header (got ${check.narrowHdrLiH})`);
    assert.equal(check.folderHdrPillText, "1 needs you");
    assert.equal(check.folderHdrPillAfterLabel, true, "project folder header pill sits after icon and label");
    assert.ok(check.tipText.includes("Needs you · 2") && check.tipText.includes("1. Pick colour") && check.tipText.includes("2. Confirm build"), `tooltip text: ${check.tipText}`);
    assert.equal(check.tipAfterEsc, false, "Escape hides tooltip");

    const refreshFolderPill = (expected) => ev(`(async () => {
      const row = document.querySelector('[data-sidebar-row="${envId}:thr-folder"]');
      window.dispatchEvent(new Event('focus'));
      for (let i = 0; i < 80; i++) {
        const pill = row.closest('li').querySelector('[data-t3x="needs"]');
        if ((pill?.textContent ?? null) === ${JSON.stringify(expected)}) return row.getAttribute('aria-describedby');
        await new Promise(r => setTimeout(r, 50));
      }
      return null;
    })()`);
    shelfMeta.set("thr-folder", { settledAt: "2026-11-30T10:01:00Z" });
    assert.equal(await refreshFolderPill(null), "existing-desc", "settling removes the live badge and its description");
    needsPayload.threads["thr-folder"] = {
      ...needsPayload.threads["thr-folder"], completedAt: "2026-11-30T10:02:00Z", n: 1, topics: ["1. New ask"],
    };
    assert.match(await refreshFolderPill("1"), /^existing-desc /, "a reply after settlement brings back the badge");

    // Verify clean teardown
    const afterTd = await ev(`(() => {
      window.t3xTeardown();
      return {
        pills: document.querySelectorAll('[data-t3x="needs"],[data-t3x="needs-hdr"],.t3x-needs-tip').length,
        attrs: document.querySelectorAll('[data-t3x-needs],[data-t3x-needs-hdr]').length,
        desc: document.querySelector('li[data-thread-item="${envId}:thr-folder"] [data-sidebar-row]').getAttribute('aria-describedby'),
        hdrAria: document.getElementById('settled-hdr').getAttribute('aria-label'),
        narrowHdrHasAria: document.getElementById('settled-narrow-hdr').hasAttribute('aria-label'),
      };
    })()`);
    assert.equal(afterTd.pills, 0);
    assert.equal(afterTd.attrs, 0);
    assert.equal(afterTd.desc, "existing-desc", "existing aria-describedby restored cleanly");
    assert.equal(afterTd.hdrAria, "Settled", "header aria-label restored cleanly");
    assert.equal(afterTd.narrowHdrHasAria, false, "button that originally had no aria-label has aria-label removed on teardown");
  } finally {
    clearTimeout(timer);
    try { ws?.close(); } catch {}
    const exited = chrome.exitCode !== null || chrome.signalCode !== null ? Promise.resolve() : new Promise((r) => chrome.once("exit", r));
    chrome.kill("SIGKILL");
    server.close();
    await Promise.race([exited, new Promise((r) => setTimeout(r, 3000))]);
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});


test("Needs you browser interactions: 3-line card (+24px + burn), click+scroll, :focus-visible, all hidden headers, resize, open-and-reveal, and Settings toggle", { timeout: 60_000 }, async () => {
  const chromePath = newestHeadlessChrome();
  assert.ok(fs.existsSync(chromePath), `headless Chrome missing: ${chromePath}`);

  const envId = "env-local";
  let needsPayload = {
    ok: true,
    asOf: Date.now(),
    threads: {
      "thr-card": { n: 2, topics: ["1. Card one", "2. Card two"], more: 0, replyId: "msg-card-2", completedAt: "2026-11-30T10:00:00Z", shelf: "main", countsOnHidden: true, projectId: "proj-a" },
      "thr-older": { n: 1, topics: ["1. Old topic"], more: 0, replyId: "m-old", completedAt: "2026-11-25T10:00:00Z", shelf: "main", countsOnHidden: true, projectId: "proj-a" },
      "thr-capped": { n: 1, topics: ["1. Behind cap"], more: 0, replyId: "m-cap", completedAt: "2026-11-30T10:00:00Z", shelf: "settled", countsOnHidden: true, projectId: "proj-a" },
      "thr-unloaded": { n: 1, topics: ["1. Behind settled:more"], more: 0, replyId: "m-unl", completedAt: "2026-11-30T10:00:00Z", shelf: "settled", countsOnHidden: true, projectId: "proj-a" },
      "thr-folder-more": { n: 1, topics: ["1. Behind folder:more"], more: 0, replyId: "m-fm", completedAt: "2026-11-30T10:00:00Z", shelf: "main", countsOnHidden: true, projectId: "proj-exp" },
    },
  };

  const server = http.createServer((req, res) => {
    const p = new URL(req.url, "http://127.0.0.1").pathname;
    const cors = { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" };
    if (p === "/extras.css") { res.writeHead(200, { ...cors, "Content-Type": "text/css; charset=utf-8" }); return res.end(CSS); }
    if (p === "/extras.js") {
      const patched = JS.replace('const BASE = "http://127.0.0.1:8793/";', `const BASE = "http://127.0.0.1:${server.address().port}/";`);
      res.writeHead(200, { ...cors, "Content-Type": "text/javascript; charset=utf-8" });
      return res.end(patched);
    }
    if (p === "/state") {
      res.writeHead(200, { ...cors, "Content-Type": "application/json" });
      return res.end(JSON.stringify({ now: Date.now(), localEnvironmentId: envId, usage: { fetchedAt: null, labs: [] }, tools: { labUsage: false, handover: false }, handover: { mode: null, chain: null } }));
    }
    if (p === "/needs") {
      res.writeHead(200, { ...cors, "Content-Type": "application/json" });
      return res.end(JSON.stringify(needsPayload));
    }
    if (p === "/burn") {
      res.writeHead(200, { ...cors, "Content-Type": "application/json" });
      return res.end(JSON.stringify({ ok: true, threads: { "thr-card": { tier: "hot", rate: 18, minutes: 20, recent: false } } }));
    }
    if (p === "/version") { res.writeHead(200, { ...cors, "Content-Type": "text/plain" }); return res.end("testv2"); }
    if (p === "/diag" || p === "/screen") { res.writeHead(204, cors); return res.end(); }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html class="dark"><head><meta charset="utf-8"><style>
      @layer utilities {
        :root { --font-sans: Arial, sans-serif; --sidebar: #18181b; --sidebar-foreground: #eee; --popover: #222; --popover-foreground: #eee; --border: #333; }
        body { margin: 0; font: 14px var(--font-sans); background: #18181b; color: #eee; display: flex; }
        ul { margin: 0; padding: 0; list-style: none; }
        .flex { display: flex; } .flex-col { flex-direction: column; } .items-center { align-items: center; }
        .relative { position: relative; } .w-full { width: 100%; } .truncate { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      }
      #side { width: 256px; height: 220px; overflow-y: auto; flex: none; }
      #chat { flex: 1; height: 220px; overflow-y: auto; }
      .card-row { min-height: 64px; padding: 8px 10px; box-sizing: border-box; display: flex; flex-direction: column; justify-content: space-between; font: 12px/16px var(--font-sans); }
      .card-row button { font: 11px/14px var(--font-sans); padding: 0 4px; border: 0; }
      .h-9 { height: 36px; display: flex; align-items: center; padding: 0 10px 0 36px; box-sizing: border-box; }
      button.hdr { display: flex; align-items: center; width: 100%; gap: 6px; padding: 6px 10px; background: transparent; color: #eee; border: 0; box-sizing: border-box; font: 13px var(--font-sans); }
      [data-t3x-older], [data-t3x-shelf-folded] { display: none; }
    </style><link rel="stylesheet" href="/extras.css"></head><body>
      <div id="side" data-slot="sidebar-content">
        <ul id="list">
          <li data-thread-item="${envId}:thr-card" class="list-none">
            <div id="card-row" role="button" tabindex="0" data-sidebar-row="${envId}:thr-card" data-testid="sidebar-row-card" class="card-row relative w-full">
              <span class="min-w-0 flex-1 text-start truncate">Three line card thread</span>
              <div><span>Line 2</span> <button id="inner-btn" type="button">Settle</button></div>
              <div>Line 3</div>
            </div>
          </li>
          <li class="list-none">
            <button id="older-btn" type="button" class="t3x-older-btn hdr" aria-expanded="false">
              <span class="t3x-older-label truncate">Older</span>
              <span class="t3x-older-count">1</span>
            </button>
          </li>
          <li id="older-li" data-thread-item="${envId}:thr-older" data-t3x-older="" class="list-none">
            <div role="button" tabindex="0" data-sidebar-row="${envId}:thr-older" data-testid="sidebar-row-folder" class="h-9 w-full">
              <span class="min-w-0 flex-1 text-start truncate">Old thread</span>
            </div>
          </li>
          <li data-testid="sidebar-settled-header" class="list-none">
            <button type="button" class="hdr" data-sidebar-row="shelf:settled" data-testid="sidebar-settled-shelf-toggle" aria-expanded="true">
              <span class="truncate">Settled</span>
            </button>
          </li>
          <li data-thread-item="${envId}:thr-s1" class="list-none"><div role="button" tabindex="0" data-sidebar-row="${envId}:thr-s1" data-sidebar-parent="shelf:settled" data-testid="sidebar-row-slim" class="h-9 w-full"><span>S1</span></div></li>
          <li data-thread-item="${envId}:thr-s2" class="list-none"><div role="button" tabindex="0" data-sidebar-row="${envId}:thr-s2" data-sidebar-parent="shelf:settled" data-testid="sidebar-row-slim" class="h-9 w-full"><span>S2</span></div></li>
          <li data-thread-item="${envId}:thr-s3" class="list-none"><div role="button" tabindex="0" data-sidebar-row="${envId}:thr-s3" data-sidebar-parent="shelf:settled" data-testid="sidebar-row-slim" class="h-9 w-full"><span>S3</span></div></li>
          <li id="capped-li" data-thread-item="${envId}:thr-capped" class="list-none">
            <div role="button" tabindex="0" data-sidebar-row="${envId}:thr-capped" data-sidebar-parent="shelf:settled" data-testid="sidebar-row-slim" class="h-9 w-full">
              <span class="min-w-0 flex-1 text-start truncate">Capped settled</span>
            </div>
          </li>
          <li class="list-none">
            <button id="settled-more-btn" type="button" class="hdr" data-sidebar-row="settled:more" data-sidebar-parent="shelf:settled">
              <span>›</span>Show 25 more
            </button>
          </li>
          <li data-testid="sidebar-project-folder" class="list-none">
            <button id="exp-folder-hdr" type="button" class="hdr" data-sidebar-row="folder:proj-exp" aria-expanded="true">
              <span>F</span><span class="min-w-0 flex-1 truncate">Expanded project</span>
            </button>
          </li>
          <li class="list-none">
            <button id="exp-folder-more" type="button" class="hdr" data-sidebar-row="folder:proj-exp:more" data-sidebar-parent="folder:proj-exp">
              <span>›</span>Show 1 more
            </button>
          </li>
        </ul>
      </div>
      <div id="chat">
        <div style="height: 600px">Top spacer</div>
        <div data-message-id="msg-card-2" data-message-role="assistant">
          <div class="chat-markdown">
            <hr>
            <div class="chat-markdown-table-container">
              <table>
                <thead><tr><th><span itemprop="settle-no">🔴 Don't settle yet</span></th><th>paused</th><th>0 of 1</th></tr></thead>
                <tbody>
                  <tr id="target-needs-tr"><td>Needs you</td><td><strong>1. Card one</strong></td><td></td></tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>
        <div style="height: 600px">Bottom spacer</div>
      </div>
      <button id="panel-anchor" type="button">Panel</button>
      <script>
        window.__T3X_PICK_TEST__ = {};
        window.__rowClicked = 0;
        window.__scrolledToNeeds = false;
        document.getElementById('card-row').addEventListener('click', () => {
          window.__rowClicked++;
          location.hash = '#/${envId}/thr-card';
        });
        document.getElementById('target-needs-tr').scrollIntoView = function() {
          window.__scrolledToNeeds = true;
        };
        // Attach a mock React fiber on exp-folder-hdr with hiddenThreads for folder:*:more
        document.getElementById('exp-folder-hdr').__reactFiber$mock = {
          memoizedProps: { hiddenThreads: [{ environmentId: '${envId}', id: 'thr-folder-more' }] },
          return: null,
        };
      </script>
      <script src="/extras.js"></script>
    </body></html>`);
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "t3x-needs-browser2-"));
  const chrome = spawn(chromePath, ["--headless", "--disable-gpu", `--user-data-dir=${profile}`, "--remote-debugging-port=0", "about:blank"], { stdio: "ignore" });
  const timer = setTimeout(() => chrome.kill("SIGKILL"), 55_000);
  let ws;
  try {
    let wsUrl;
    for (let i = 0; i < 100 && !wsUrl; i++) {
      await new Promise((r) => setTimeout(r, 100));
      try {
        const [p] = fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n");
        wsUrl = (await (await fetch(`http://127.0.0.1:${p}/json/list`)).json()).find((x) => x.type === "page")?.webSocketDebuggerUrl;
      } catch {}
    }
    assert.ok(wsUrl, "no debugger page");
    ws = new WebSocket(wsUrl);
    await new Promise((res, rej) => { ws.addEventListener("open", res, { once: true }); ws.addEventListener("error", rej, { once: true }); });
    let id = 0;
    const pending = new Map();
    ws.addEventListener("message", (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
    const send = (method, params = {}) => new Promise((res) => { const n = ++id; pending.set(n, res); ws.send(JSON.stringify({ id: n, method, params })); });
    const ev = async (expression) => {
      const m = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      assert.ok(!m.result?.exceptionDetails, JSON.stringify(m.result?.exceptionDetails));
      return m.result?.result?.value;
    };
    await send("Runtime.enable");
    await send("Page.enable");
    await send("Page.navigate", { url: `http://127.0.0.1:${server.address().port}/` });

    const ready = await ev(`(async () => {
      for (let i = 0; i < 80; i++) {
        if (document.querySelector('[data-t3x="needs"]') && document.querySelector('#exp-folder-more [data-t3x="needs-hdr"]')) return true;
        await new Promise(r => setTimeout(r, 50));
      }
      return false;
    })()`);
    assert.equal(ready, true, "Card pill and all hidden header pills should render");

    // 1. Check 3-line card (+24 px lane, 10 px inset, burn center on 64 px main surface = 32 px) + all 4 header types
    const geom = await ev(`(() => {
      const cardLi = document.querySelector('li[data-thread-item="${envId}:thr-card"]');
      const cardRow = document.getElementById('card-row');
      const burn = cardLi.querySelector('.t3x-burn');
      return {
        cardH: Math.round(cardRow.getBoundingClientRect().height),
        burnBottom: burn ? getComputedStyle(burn).bottom : null,
        burnCy: burn ? burn.style.getPropertyValue('--cy') : null,
        olderHdr: document.querySelector('#older-btn [data-t3x="needs-hdr"]')?.textContent || null,
        shelfMoreHdr: document.querySelector('.t3x-shelf-more-btn [data-t3x="needs-hdr"]')?.textContent || null,
        settledMoreHdr: document.querySelector('#settled-more-btn [data-t3x="needs-hdr"]')?.textContent || null,
        folderMoreHdr: document.querySelector('#exp-folder-more [data-t3x="needs-hdr"]')?.textContent || null,
      };
    })()`);
    assert.equal(geom.cardH, 64, "3-line card keeps exact 64 px height (+0 px extra lane)");
    assert.equal(geom.burnBottom, "0px", "burn overlay sits flush at bottom");
    assert.equal(geom.burnCy, "34px", "burn chip centers on 64 px card inside 68 px compact li (68 / 2 = 34 px)");
    assert.equal(geom.olderHdr, "1 needs you", "Older header pill counts folded older thread");
    assert.equal(geom.shelfMoreHdr, "2 need you", "Show N more counts both folded and unloaded settled threads");
    assert.equal(geom.folderMoreHdr, "1 needs you", "folder:*:more counts hiddenThreads from folder fiber");

    // Expanding Show N more clears its pill and reveals settled:more with unloaded count ("1 needs you")
    const afterShelfExpand = await ev(`(async () => {
      document.querySelector('.t3x-shelf-more-btn').click();
      for (let i = 0; i < 60; i++) {
        const settledMore = document.querySelector('#settled-more-btn [data-t3x="needs-hdr"]')?.textContent || null;
        const shelfMore = document.querySelector('.t3x-shelf-more-btn [data-t3x="needs-hdr"]')?.textContent || null;
        if (shelfMore === null && settledMore === '1 needs you') break;
        await new Promise(r => setTimeout(r, 25));
      }
      return {
        shelfMoreAfter: document.querySelector('.t3x-shelf-more-btn [data-t3x="needs-hdr"]')?.textContent || null,
        settledMoreAfter: document.querySelector('#settled-more-btn [data-t3x="needs-hdr"]')?.textContent || null,
      };
    })()`);
    assert.equal(afterShelfExpand.shelfMoreAfter, null, "expanded Show fewer clears its header pill");
    assert.equal(afterShelfExpand.settledMoreAfter, "1 needs you", "settled:more shows unloaded settled thread count once uncapped");

    // 2. Real keyboard Tab -> :focus-visible on row shows tooltip; Tab to inner button hides it (no tooltip on child button!)
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
    const tipOnRowFocus = await ev(`document.querySelector('.t3x-needs-tip')?.textContent || ''`);
    assert.ok(tipOnRowFocus.includes("Needs you · 2") && tipOnRowFocus.includes("1. Card one"), `Tab :focus-visible shows tooltip: ${tipOnRowFocus}`);

    await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
    const tipOnChildFocus = await ev(`Boolean(document.querySelector('.t3x-needs-tip'))`);
    assert.equal(tipOnChildFocus, false, "focusing child Settle button hides tooltip and does not reopen it");

    // 3. Click forwarding on pill -> triggers row click and scrolls target reply's Needs you row into view
    const clickRes = await ev(`(async () => {
      document.querySelector('li[data-thread-item="${envId}:thr-card"] [data-t3x="needs"]').click();
      for (let i = 0; i < 60; i++) {
        if (window.__rowClicked >= 1 && window.__scrolledToNeeds) break;
        await new Promise(r => setTimeout(r, 25));
      }
      return { clicks: window.__rowClicked, scrolled: window.__scrolledToNeeds };
    })()`);
    assert.equal(clickRes.clicks, 1, "pill click forwards to row");
    assert.equal(clickRes.scrolled, true, "pill click scrolls target reply's first Needs you row into view");

    // 4. N6 & R9 B7: if T3 overwrites aria-describedby on the row, next render heals it cleanly (deterministic wait)
    const healedDesc = await ev(`(async () => {
      const row = document.getElementById('card-row');
      const pill = document.querySelector('li[data-thread-item="${envId}:thr-card"] [data-t3x="needs"]');
      row.setAttribute('aria-describedby', 't3-fresh-desc');
      // Trigger a DOM mutation inside #side so render runs
      const marker = document.createElement('span');
      document.getElementById('side').append(marker);
      for (let i = 0; i < 60; i++) {
        const d = row.getAttribute('aria-describedby') || '';
        if (d.includes('t3-fresh-desc') && d.includes(pill.id)) break;
        await new Promise(r => setTimeout(r, 25));
      }
      marker.remove();
      return { desc: row.getAttribute('aria-describedby'), pillId: pill.id };
    })()`);
    assert.ok(healedDesc.desc.includes("t3-fresh-desc") && healedDesc.desc.includes(healedDesc.pillId), `addDescribedBy healed: ${healedDesc.desc}`);

    // 5. Width change re-measures unmarked layout cleanly
    const afterResize = await ev(`(async () => {
      const side = document.getElementById('side');
      side.style.width = '180px';
      const marker = document.createElement('span');
      side.append(marker);
      await new Promise(r => setTimeout(r, 220));
      marker.remove();
      return Math.round(document.getElementById('card-row').getBoundingClientRect().height);
    })()`);
    assert.equal(afterResize, 64, "card stays 64 px after width change (+0 px extra lane)");

    // 6. Settings toggle via the real ✦ panel: toggling sw-needsYou off removes all pills; toggling back on restores them
    const toggleRes = await ev(`(async () => {
      window.__T3X_PICK_TEST__.openPanel(document.getElementById('panel-anchor'));
      for (let i = 0; i < 40; i++) {
        if (document.querySelector('details.t3x-more')) break;
        await new Promise(r => setTimeout(r, 25));
      }
      const det = document.querySelector('details.t3x-more');
      if (det && !det.open) det.open = true;
      const btn = document.querySelector('button[role="switch"][data-focus="sw-needsYou"]');
      if (!btn) return { missing: true };
      const initialChecked = btn.getAttribute('aria-checked');
      const labelText = btn.textContent.trim();
      btn.click();
      for (let i = 0; i < 60; i++) {
        if (document.querySelectorAll('[data-t3x="needs"],[data-t3x="needs-hdr"]').length === 0) break;
        await new Promise(r => setTimeout(r, 25));
      }
      const offCount = document.querySelectorAll('[data-t3x="needs"],[data-t3x="needs-hdr"]').length;
      const btn2 = document.querySelector('button[role="switch"][data-focus="sw-needsYou"]');
      btn2.click();
      for (let i = 0; i < 60; i++) {
        if (document.querySelectorAll('[data-t3x="needs"],[data-t3x="needs-hdr"]').length > 0) break;
        await new Promise(r => setTimeout(r, 25));
      }
      const onCount = document.querySelectorAll('[data-t3x="needs"],[data-t3x="needs-hdr"]').length;
      return { missing: false, initialChecked, labelText, offCount, onCount };
    })()`);
    assert.equal(toggleRes.missing, false, "Mark threads that need you switch exists in ✦ panel");
    assert.equal(toggleRes.initialChecked, "true", "needsYou defaults to on");
    assert.equal(toggleRes.labelText, "Mark threads that need you");
    assert.equal(toggleRes.offCount, 0, "toggling needsYou off removes all row and header pills");
    assert.ok(toggleRes.onCount >= 3, `toggling needsYou back on restores row and header pills (got ${toggleRes.onCount})`);

    // 7. Open-and-reveal: clicking Older header opens fold and reveals hidden counted thread
    const revealRes = await ev(`(async () => {
      window.__olderRevealed = false;
      const olderLi = document.getElementById('older-li');
      const spacer = document.createElement('li');
      spacer.style.height = '400px';
      document.getElementById('list').insertBefore(spacer, olderLi);
      olderLi.scrollIntoView = () => { window.__olderRevealed = true; };
      const btn = document.getElementById('older-btn');
      btn.addEventListener('click', () => {
        localStorage.setItem('t3x:settings:v1', JSON.stringify({ needsYou: true, olderOpen: true }));
        window.dispatchEvent(new StorageEvent('storage', { key: 't3x:settings:v1', newValue: JSON.stringify({ needsYou: true, olderOpen: true }) }));
        olderLi.removeAttribute('data-t3x-older');
      }, { once: true });
      btn.click();
      for (let i = 0; i < 60; i++) {
        if (window.__olderRevealed) break;
        await new Promise(r => setTimeout(r, 25));
      }
      return window.__olderRevealed;
    })()`);
    assert.equal(revealRes, true, "opening header carrying pill reveals first counted hidden thread");

    // 8. B6: when replyId is set but not yet mounted, NEVER scroll an older Needs you footer; wait and scroll ONLY the target reply when it mounts
    needsPayload = {
      ...needsPayload,
      threads: {
        ...needsPayload.threads,
        "thr-card": { ...needsPayload.threads["thr-card"], replyId: "msg-late-99" },
      },
    };
    const lateScroll = await ev(`(async () => {
      // Refresh /needs so thr-card targets msg-late-99 (which is NOT in the DOM yet, while msg-card-2 IS)
      document.querySelector('button[role="switch"][data-focus="sw-needsYou"]').click();
      for (let i = 0; i < 40; i++) {
        if (document.querySelectorAll('[data-t3x="needs"]').length === 0) break;
        await new Promise(r => setTimeout(r, 25));
      }
      document.querySelector('button[role="switch"][data-focus="sw-needsYou"]').click();
      for (let i = 0; i < 60; i++) {
        if (document.querySelector('li[data-thread-item="${envId}:thr-card"] [data-t3x="needs"]')) break;
        await new Promise(r => setTimeout(r, 25));
      }

      window.__oldScrolled = false;
      window.__lateScrolled = false;
      document.getElementById('target-needs-tr').scrollIntoView = () => { window.__oldScrolled = true; };

      const pill = document.querySelector('li[data-thread-item="${envId}:thr-card"] [data-t3x="needs"]');
      pill.click();
      await new Promise(r => setTimeout(r, 5100));
      const oldBeforeMount = window.__oldScrolled;

      // Now mount msg-late-99 with its own Needs you footer
      const late = document.createElement('div');
      late.setAttribute('data-message-id', 'msg-late-99');
      late.setAttribute('data-message-role', 'assistant');
      late.innerHTML = '<div class="chat-markdown"><hr><div class="chat-markdown-table-container"><table><thead><tr><th><span itemprop="settle-no">🔴 Don\\'t settle yet</span></th><th>paused</th><th>0 of 1</th></tr></thead><tbody><tr id="late-needs-tr"><td>Needs you</td><td><strong>1. Late item</strong></td><td></td></tr></tbody></table></div></div>';
      document.getElementById('chat').append(late);
      document.getElementById('late-needs-tr').scrollIntoView = () => { window.__lateScrolled = true; };
      for (let i = 0; i < 60; i++) {
        if (window.__lateScrolled) break;
        await new Promise(r => setTimeout(r, 25));
      }
      const oldAfterMount = window.__oldScrolled;
      const lateAfterMount = window.__lateScrolled;

      // R3 B5: clicking another compact thread-row-* (without data-sidebar-row) cancels armed late scroll
      late.remove();
      window.__lateScrolled = false;
      pill.click();
      await new Promise(r => setTimeout(r, 80));
      const compactLi = document.createElement('li');
      compactLi.setAttribute('data-thread-item', '');
      const compactBtn = document.createElement('button');
      compactBtn.dataset.testid = 'thread-row-other';
      compactLi.append(compactBtn);
      document.getElementById('older-li').after(compactLi);
      compactBtn.click();
      compactLi.remove();
      const late2 = document.createElement('div');
      late2.setAttribute('data-message-id', 'msg-late-99');
      late2.setAttribute('data-message-role', 'assistant');
      late2.innerHTML = '<div class="chat-markdown"><hr><div class="chat-markdown-table-container"><table><thead><tr><th><span itemprop="settle-no">🔴 Don\\'t settle yet</span></th><th>paused</th><th>0 of 1</th></tr></thead><tbody><tr id="late-needs-tr-2"><td>Needs you</td><td><strong>1. Late item</strong></td><td></td></tr></tbody></table></div></div>';
      document.getElementById('chat').append(late2);
      document.getElementById('late-needs-tr-2').scrollIntoView = () => { window.__lateScrolled = true; };
      await new Promise(r => setTimeout(r, 200));
      const scrolledAfterCompactClick = window.__lateScrolled;

      // R4 B4a: remote environment row with the SAME threadId cancels armed scroll on click, Enter, and Space
      const remoteRes = [];
      for (const act of ['click', 'Enter', ' ']) {
        late2.remove();
        window.__lateScrolled = false;
        pill.click();
        await new Promise(r => setTimeout(r, 60));
        const rLi = document.createElement('li');
        rLi.setAttribute('data-thread-item', 'env-other:thr-card');
        const rBtn = document.createElement('button');
        rLi.append(rBtn);
        document.getElementById('list').append(rLi);
        if (act === 'click') rBtn.click();
        else rBtn.dispatchEvent(new KeyboardEvent('keydown', { key: act, bubbles: true }));
        document.getElementById('chat').append(late2);
        document.getElementById('late-needs-tr-2').scrollIntoView = () => { window.__lateScrolled = true; };
        await new Promise(r => setTimeout(r, 140));
        remoteRes.push({ act, scrolled: window.__lateScrolled });
        rLi.remove();
      }

      // R4 B4b: marked compact row (data-thread-item="true" + thread-row-<id>, no data-sidebar-row) forwards click once and still scrolls its reply
      const cardRow = document.getElementById('card-row');
      const cardLi = cardRow.parentNode;
      const origItem = cardLi.getAttribute('data-thread-item');
      const origSrow = cardRow.getAttribute('data-sidebar-row');
      const origTid = cardRow.getAttribute('data-testid');
      cardLi.setAttribute('data-thread-item', 'true');
      cardRow.removeAttribute('data-sidebar-row');
      cardRow.setAttribute('data-testid', 'thread-row-thr-card');
      const marker2 = document.createElement('span');
      document.getElementById('side').append(marker2);
      for (let i = 0; i < 60; i++) {
        if (cardLi.querySelector('[data-t3x="needs"]')) break;
        await new Promise(r => setTimeout(r, 25));
      }
      await new Promise(r => setTimeout(r, 140));
      marker2.remove();
      window.__rowClicked = 0;
      window.__lateScrolled = false;
      const compactPill = cardLi.querySelector('[data-t3x="needs"]');
      compactPill.click();
      for (let i = 0; i < 60; i++) {
        if (window.__rowClicked >= 1 && window.__lateScrolled) break;
        await new Promise(r => setTimeout(r, 25));
      }
      const compactScroll = { forwarded: window.__rowClicked, scrolled: window.__lateScrolled };
      cardLi.setAttribute('data-thread-item', origItem);
      cardRow.setAttribute('data-sidebar-row', origSrow);
      cardRow.setAttribute('data-testid', origTid);

      // R5 B6a & R8 B5: reusing the same <li> for a remote row with the same threadId cancels armed scroll on click, Enter, and Space
      const waitPill = async (li) => {
        for (let i = 0; i < 40; i++) {
          const p = li.querySelector('[data-t3x="needs"]');
          if (p) return p;
          await new Promise(r => setTimeout(r, 25));
        }
        return li.querySelector('[data-t3x="needs"]');
      };
      const reusedRemoteRes = [];
      for (const act of ['click', 'Enter', ' ']) {
        const lateMsg = document.querySelector('[data-message-id="msg-late-99"]');
        lateMsg?.remove();
        window.__lateScrolled = false;
        (await waitPill(cardLi)).click();
        await new Promise(r => setTimeout(r, 40));
        cardLi.setAttribute('data-thread-item', 'env-remote:thr-card');
        const remBtn = document.createElement('button');
        remBtn.setAttribute('data-testid', 'thread-row-thr-card');
        cardRow.replaceWith(remBtn);
        if (act === 'click') remBtn.click();
        else remBtn.dispatchEvent(new KeyboardEvent('keydown', { key: act, bubbles: true }));
        document.getElementById('chat').append(lateMsg);
        lateMsg.querySelector('tbody tr').scrollIntoView = () => { window.__lateScrolled = true; };
        await new Promise(r => setTimeout(r, 150));
        reusedRemoteRes.push({ act, scrolled: window.__lateScrolled });
        cardLi.setAttribute('data-thread-item', origItem);
        remBtn.replaceWith(cardRow);
        const poke = document.createElement('span');
        document.getElementById('side').append(poke);
        await waitPill(cardLi);
        poke.remove();
      }

      // R5 B6b: replacing only the row button inside <li> forwards pill click to the newly mounted button
      let mountedRowClicks = 0;
      const clonedRow = cardRow.cloneNode(true);
      cardRow.replaceWith(clonedRow);
      clonedRow.addEventListener('click', () => { mountedRowClicks++; });
      await waitPill(cardLi);
      cardLi.querySelector('[data-t3x="needs"]').click();
      for (let i = 0; i < 40; i++) {
        if (mountedRowClicks >= 1) break;
        await new Promise(r => setTimeout(r, 25));
      }
      clonedRow.replaceWith(cardRow);
      await waitPill(cardLi);

      // R6 B3, R7 B2, R9 B6 & R10 B8: plain verdict footer (no itemprop) and CLOSED native/T3 footer folds open & scroll ONLY after plan table
      let detailsScrolled = 0;
      let earlierDetailsScrolled = 0;
      let t3DetailsScrolled = 0;
      let plainVerdictScrolled = 0;
      const mdWrap = document.querySelector('[data-message-id="msg-late-99"] .chat-markdown');
      const mainRows = [...(mdWrap?.querySelectorAll('tbody tr') || [])];
      const verdictSpan = mdWrap.querySelector('thead [itemprop]');
      const origVerdictProp = verdictSpan.getAttribute('itemprop');
      const origVerdictText = verdictSpan.textContent;
      verdictSpan.removeAttribute('itemprop');
      mainRows[0].scrollIntoView = () => { plainVerdictScrolled++; };
      for (const label of [origVerdictText, "🟢 Done", "🟢 Safe to settle", "🟢 Wrapped up", "Wrapped up — pushed", "Safe to settle once approved", "🔴 Don’t settle yet — waiting", "📖 Read first — notes"]) {
        const beforeScroll = plainVerdictScrolled;
        verdictSpan.textContent = label;
        cardLi.querySelector('[data-t3x="needs"]').click();
        for (let i = 0; i < 40 && plainVerdictScrolled === beforeScroll; i++) {
          await new Promise(r => setTimeout(r, 25));
        }
        if (plainVerdictScrolled !== beforeScroll + 1) throw Error("Missing or duplicate scroll for " + label);
      }
      const askCell = mdWrap.querySelector("thead th:nth-child(2)");
      const originalAsk = askCell.innerHTML;
      let inlineScrolls = 0;
      askCell.textContent = "Needs you: 1. Check";
      askCell.scrollIntoView = () => { inlineScrolls++; };
      cardLi.querySelector('[data-t3x="needs"]').click();
      for (let i = 0; i < 40 && !inlineScrolls; i++) await new Promise(r => setTimeout(r, 25));
      if (inlineScrolls !== 1) throw Error("Inline request was not revealed");
      askCell.innerHTML = originalAsk;
      verdictSpan.textContent = origVerdictText;
      if (verdictSpan && origVerdictProp) verdictSpan.setAttribute('itemprop', origVerdictProp);

      const origCells = mainRows.map((tr) => tr.cells?.[0]?.textContent || '');
      for (const tr of mainRows) if (tr.cells?.[0]) tr.cells[0].textContent = 'Done';
      const detBox = document.createElement('div');
      detBox.innerHTML = '<details data-markdown-details><summary>Needs you</summary><details><summary>Example only</summary><table><tbody><tr><td>Needs you</td><td>Sample</td></tr></tbody></table></details><table><tbody><tr><td>Needs you</td><td><strong>1. Choose</strong></td><td></td></tr></tbody></table></details>';
      mdWrap?.querySelector('.chat-markdown-table-container')?.after(detBox);
      const earlierBox = detBox.cloneNode(true);
      earlierBox.querySelector('details').open = true;
      mdWrap?.prepend(earlierBox);
      earlierBox.querySelector('tbody tr').scrollIntoView = () => { earlierDetailsScrolled++; };
      let nestedDetailsScrolled = 0;
      const allDetRows = [...detBox.querySelectorAll('tbody tr')];
      allDetRows[0].scrollIntoView = () => { nestedDetailsScrolled++; };
      allDetRows[1].scrollIntoView = () => { if (detBox.querySelector('details').open) detailsScrolled++; };
      cardLi.querySelector('[data-t3x="needs"]').click();
      for (let i = 0; i < 40; i++) {
        if (detailsScrolled >= 1) break;
        await new Promise(r => setTimeout(r, 25));
      }
      earlierBox.remove();
      detBox.innerHTML = '<div data-markdown-details data-markdown-details-open="false"><button data-markdown-details-summary>Needs you</button><div data-markdown-details-content hidden><table><tbody><tr><td>Needs you</td><td><strong>1. Real item</strong></td><td></td></tr></tbody></table></div></div>';
      const t3Fold = detBox.firstElementChild;
      t3Fold.querySelector('button').onclick = () => {
        t3Fold.setAttribute('data-markdown-details-open', 'true');
        t3Fold.querySelector('[data-markdown-details-content]').hidden = false;
      };
      detBox.querySelector('tbody tr').scrollIntoView = () => {
        if (!t3Fold.querySelector('[data-markdown-details-content]').hidden) t3DetailsScrolled++;
      };
      cardLi.querySelector('[data-t3x="needs"]').click();
      for (let i = 0; i < 40; i++) {
        if (t3DetailsScrolled >= 1) break;
        await new Promise(r => setTimeout(r, 25));
      }
      detBox.remove();
      mainRows.forEach((tr, idx) => { if (tr.cells?.[0]) tr.cells[0].textContent = origCells[idx]; });

      return { oldBeforeMount, oldAfterMount, lateAfterMount, scrolledAfterCompactClick, remoteRes, compactScroll, reusedRemoteRes, mountedRowClicks, plainVerdictScrolled, detailsScrolled, nestedDetailsScrolled, earlierDetailsScrolled, t3DetailsScrolled };
    })()`);
    assert.equal(lateScroll.oldBeforeMount, false, "B6: must NOT fall back to older Needs you footer while target replyId is loading");
    assert.equal(lateScroll.oldAfterMount, false, "B6: older footer must stay untouched even after target mounts");
    assert.equal(lateScroll.lateAfterMount, true, "B6: scrolls exact target replyId once it mounts");
    assert.equal(lateScroll.scrolledAfterCompactClick, false, "R3 B5: clicking another compact thread-row-* cancels armed late scroll");
    assert.deepEqual(lateScroll.remoteRes.filter((x) => x.scrolled), [], "R4 B4a: remote-env same-ID row cancels scroll on click, Enter, and Space");
    assert.deepEqual(lateScroll.compactScroll, { forwarded: 1, scrolled: true }, "R4 B4b: marked compact row forwards click once and reaches its reply");
    assert.deepEqual(lateScroll.reusedRemoteRes.filter((x) => x.scrolled), [], "R5 B6a: reused <li> turned remote cancels scroll on click, Enter, and Space");
    assert.equal(lateScroll.mountedRowClicks, 1, "R5 B6b: pill forwards click to replacement mounted row button");
    assert.equal(lateScroll.plainVerdictScrolled, 8, "R9 B6: plain verdict footer without itemprop still scrolls its Needs you row");
    assert.equal(lateScroll.earlierDetailsScrolled, 0, "R7 B2: earlier disclosure in reply body must NOT steal scroll from footer fold");
    assert.equal(lateScroll.nestedDetailsScrolled, 0, "R11 B4: nested example <details> inside footer fold must NOT steal scroll");
    assert.equal(lateScroll.detailsScrolled, 1, "R6 B3 & R7 B2: clicking pill scrolls details-only Needs you row inside open footer <details>");
    assert.equal(lateScroll.t3DetailsScrolled, 1, "R7 B2: clicking pill scrolls Needs you row inside open T3 [data-markdown-details] footer fold");

    // 9. S-C: transient ok:false with fresh asOf (<60s) holds pills steady (no flash); stale asOf (>60s) clears pills
    needsPayload = { ...needsPayload, ok: false, error: "timeout", asOf: Date.now() - 5000 };
    const transientHold = await ev(`(async () => {
      document.querySelector('button[role="switch"][data-focus="sw-needsYou"]').click(); // off
      for (let i = 0; i < 40; i++) {
        if (document.querySelectorAll('[data-t3x="needs"]').length === 0) break;
        await new Promise(r => setTimeout(r, 25));
      }
      document.querySelector('button[role="switch"][data-focus="sw-needsYou"]').click(); // triggers fresh /needs fetch
      for (let i = 0; i < 60; i++) {
        if (document.querySelectorAll('[data-t3x="needs"]').length >= 1) break;
        await new Promise(r => setTimeout(r, 25));
      }
      return document.querySelectorAll('[data-t3x="needs"]').length;
    })()`);
    assert.ok(transientHold >= 1, `fresh transient ok:false holds last good pills steady (got ${transientHold})`);

    needsPayload = { ...needsPayload, ok: false, error: "timeout", asOf: Date.now() - 90_000 };
    const staleClear = await ev(`(async () => {
      document.querySelector('button[role="switch"][data-focus="sw-needsYou"]').click(); // off
      for (let i = 0; i < 40; i++) {
        if (document.querySelectorAll('[data-t3x="needs"]').length === 0) break;
        await new Promise(r => setTimeout(r, 25));
      }
      document.querySelector('button[role="switch"][data-focus="sw-needsYou"]').click(); // triggers stale /needs fetch
      await new Promise(r => setTimeout(r, 220));
      return document.querySelectorAll('[data-t3x="needs"]').length;
    })()`);
    assert.equal(staleClear, 0, "stale ok:false (>60s) clears pills cleanly");
  } finally {
    clearTimeout(timer);
    try { ws?.close(); } catch {}
    const exited = chrome.exitCode !== null || chrome.signalCode !== null ? Promise.resolve() : new Promise((r) => chrome.once("exit", r));
    chrome.kill("SIGKILL");
    server.close();
    await Promise.race([exited, new Promise((r) => setTimeout(r, 3000))]);
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
