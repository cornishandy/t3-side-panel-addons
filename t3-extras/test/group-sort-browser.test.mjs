// Headless-Chrome verification for interleaving T3 thread groups with the rest of the threads:
// 1. Result Groups ON: groups sort inline across Needs input, Read first, Working (native+routed), & Snoozed
// 2. Collapsed header ages reflect rank, clear on expansion and leave native shared wakes alone
// 3. Result Groups OFF: Active groups sort inline, stale groups fold atomically under Older, protected groups stay out
// 4. Manual drag preservation (LDS backbone), unknown-member fail-closed, Time Gaps as one unit, visual-order compact hairlines
// 5. Auto-Fit & Shelf Limits fold in exact visual order keeping groups atomic
// 6. Safety: visual-order ArrowUp/Down, Shift-click full DOM snap + Escape restore, drag-to-settle sweep guard preserving single clicks
// 7. Settings switch live toggle, narrow widths (140/156/208/268px), 6-theme AA contrast & clean teardown
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { waitForExit } from "./helpers/cdp-browser.mjs";

const SRC = fileURLToPath(new URL("..", import.meta.url));
function newestHeadlessChrome() {
  const root = path.join(os.homedir(), ".t3/tools/chrome-headless-shell/mac-arm64");
  const versions = fs.existsSync(root) ? fs.readdirSync(root).filter((v) => /^\d+(\.\d+)+$/.test(v)) : [];
  versions.sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
  return path.join(root, versions[0] ?? "missing", "chrome-headless-shell");
}

const NOW = Date.now();
const MIN = 60e3;
const H = 3600e3;
const DAY = 86400e3;

const PAGE = `<!doctype html><html class="dark"><head><meta charset="utf-8"><style>
:root {
  --sidebar: #141416; --sidebar-foreground: #f1f3f7; --sidebar-muted-foreground: #9ca3af;
  --foreground: #f1f3f7; --background: #0d0d0f; --popover: #1e1e22; --popover-foreground: #f1f3f7;
  --border: #2e2e34; --warning: #f59e0b; --success: #22c55e; --info: #3b82f6; --info-foreground: #60a5fa; --ring: #60a5fa;
  --font-sans: system-ui, sans-serif;
}
* { box-sizing: border-box; }
body { margin: 0; font: 13px var(--font-sans); background: var(--background); color: var(--foreground); }
#vp { width: 268px; height: 1400px; overflow-y: auto; background: var(--sidebar); padding: 8px; }
ul { list-style: none; margin: 0; padding: 0; }
.ps-5 { padding-left: 20px; } .relative { position: relative; }
.flex { display: flex; } .h-6 { height: 24px; } .h-8 { height: 32px; } .h-9 { height: 36px; }
.items-center { align-items: center; } .justify-end { justify-content: flex-end; }
.min-w-0 { min-width: 0; } .flex-1 { flex: 1; } .shrink-0 { flex-shrink: 0; } .ml-auto { margin-left: auto; }
.gap-2 { gap: 8px; } .truncate { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.size-4 { width: 16px; height: 16px; display: inline-block; background: #6366f1; border-radius: 4px; }
.grp-btn { display: flex; align-items: center; gap: 8px; width: 100%; height: 32px; background: transparent; color: var(--sidebar-foreground); border: 0; padding: 0 8px; text-align: left; }
.outline-row, .slim-row { position: relative; display: flex; flex-direction: column; justify-content: center; padding: 6px 10px 6px 12px; border-radius: 6px; min-height: 36px; }
.shelf-hdr { display: flex; align-items: center; height: 32px; }
.shelf-toggle { display: flex; align-items: center; gap: 8px; width: 100%; height: 32px; padding: 0 8px; background: transparent; color: var(--sidebar-foreground); border: 0; text-align: left; cursor: pointer; }
.hover-acts { position: absolute; right: 4px; display: inline-flex; gap: 4px; }
.text-info-foreground { color: #60a5fa; }
.invisible { visibility: hidden; }
.tabular-nums { font-variant-numeric: tabular-nums; }
</style><link rel="stylesheet" href="/extras.css"></head><body>
<div id="vp" data-slot="scroll-area-viewport">
  <div data-slot="sidebar-content">
    <ul id="list"></ul>
  </div>
</div>
<button id="anchor" style="position:fixed;left:300px;bottom:20px">✦</button>
<script>
  window.__T3X_PICK_TEST__ = {};
  window.__T3X_WORKING_GRACE_MS__ = 0;
  const NOW = ${NOW};
  const MIN = 60e3, H = 3600e3, DAY = 86400e3;
  const iso = (ms) => new Date(ms).toISOString();
  const ul = document.getElementById("list");
  window.__SWEEP__ = { pointerDownReachedRoot: 0, clickCount: 0 };
  // Simulate React root delegation inside document
  document.getElementById("vp").addEventListener("pointerdown", (e) => {
    if (e.target.closest('button[aria-label="Settle thread"], button[aria-label="Wake thread now"]')) {
      window.__SWEEP__.pointerDownReachedRoot++;
    }
  });
  document.getElementById("vp").addEventListener("click", (e) => {
    if (e.target.closest('button[aria-label="Settle thread"], button[aria-label="Wake thread now"]')) {
      window.__SWEEP__.clickCount++;
    }
  });

  function attachFiber(el, props) {
    const f = { memoizedProps: props };
    const root = { child: f, stateNode: { current: null } };
    root.stateNode.current = root;
    f.return = root;
    el.__reactFiber$test = f;
  }
  function makeGroupHdr(sec, id, name, count, expanded, outline, sharedWake) {
    const li = document.createElement("li");
    li.className = "group/thread-group relative flex h-9 shrink-0 list-none items-center pt-1";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "grp-btn";
    btn.setAttribute("data-sidebar-row", "group:" + sec + ":" + id);
    btn.setAttribute("aria-expanded", String(expanded));
    btn.innerHTML = '<span class="chev">v</span><span class="min-w-0 flex-1 truncate">' + name + '</span>'
      + (sharedWake ? '<span class="text-info-foreground">in 4h</span>' : '')
      + '<span class="cnt tabular-nums">' + count + '</span>';
    li.appendChild(btn);
    if (outline) attachFiber(btn, { outline });
    return li;
  }
  function makeOutlineRow(sec, groupId, id, title, badge, threadObj) {
    const li = document.createElement("li");
    li.setAttribute("data-thread-item", "env:" + id);
    li.setAttribute("data-sidebar-section", sec);
    li.className = "list-none ps-5 relative";
    const row = document.createElement("div");
    row.setAttribute("role", "button");
    row.tabIndex = 0;
    row.setAttribute("data-sidebar-row", "env:" + id);
    row.setAttribute("data-sidebar-parent", "group:" + sec + ":" + groupId);
    row.setAttribute("data-testid", "sidebar-row-outline");
    row.className = "outline-row";
    row.innerHTML = '<div class="flex h-6 min-w-0 items-center gap-2">'
      + '<span class="size-4 shrink-0"></span>'
      + '<span class="min-w-0 flex-1 text-start text-sm truncate">' + title + '</span>'
      + '<span class="group/sidebar-status-slot relative ml-auto flex h-6 shrink-0 items-center justify-end">'
      + '<span>' + badge + '</span>'
      + '<span class="hover-acts"><button type="button" aria-label="Settle thread">✓</button></span>'
      + '</span></div>';
    li.appendChild(row);
    if (threadObj) attachFiber(row, { thread: threadObj });
    return li;
  }
  function makeLooseRow(sec, parent, id, title, badge, threadObj, wakeBtn) {
    const li = document.createElement("li");
    li.setAttribute("data-thread-item", "env:" + id);
    li.setAttribute("data-sidebar-section", sec);
    li.className = "list-none relative";
    const row = document.createElement("div");
    row.setAttribute("role", "button");
    row.tabIndex = 0;
    row.setAttribute("data-sidebar-row", "env:" + id);
    row.setAttribute("data-sidebar-parent", parent);
    row.setAttribute("data-testid", "sidebar-row-slim");
    row.className = "slim-row";
    const actLabel = wakeBtn ? "Wake thread now" : "Settle thread";
    row.innerHTML = '<div class="flex h-6 min-w-0 items-center gap-2">'
      + '<span class="size-4 shrink-0"></span>'
      + '<span class="min-w-0 flex-1 text-start text-sm truncate">' + title + '</span>'
      + '<span class="group/sidebar-status-slot relative ml-auto flex h-6 shrink-0 items-center justify-end">'
      + '<span>' + badge + '</span>'
      + '<span class="hover-acts"><button type="button" aria-label="' + actLabel + '">✓</button></span>'
      + '</span></div>';
    li.appendChild(row);
    if (threadObj) attachFiber(row, { thread: threadObj });
    return li;
  }
  function makeShelfHdr(sec, label, count) {
    const li = document.createElement("li");
    li.setAttribute("data-testid", "sidebar-" + sec + "-header");
    li.className = "shelf-hdr";
    li.innerHTML = '<button type="button" data-sidebar-row="shelf:' + sec + '" data-testid="sidebar-' + sec + '-shelf-toggle" aria-expanded="true" class="shelf-toggle">'
      + '<span class="truncate">' + label + '</span><span aria-hidden="true" class="flex-1 invisible"></span><span class="font-normal tabular-nums">' + count + '</span></button>';
    return li;
  }

  function buildScenario(mode) {
    ul.innerHTML = "";
    const ap = document.createElement("li");
    ap.setAttribute("data-testid", "sidebar-active-placeholder");
    ul.appendChild(ap);

    if (mode === "result-groups") {
      // T3 puts ALL active groups FIRST in DOM order (groupsFirst=true):
      // 1. Read-first open group g-rf-mid: oldest member 3d, newest member 45m -> should sort BETWEEN rf-1 (10m) and rf-2 (2h)!
      const grpRf = { id: "g-rf-mid", name: "Audio polish" };
      const mRfOld = { environmentId: "env", id: "rf-g-old", group: grpRf, title: "Old draft", createdAt: iso(NOW - 3 * DAY) };
      const mRfNew = { environmentId: "env", id: "rf-g-new", group: grpRf, title: "Fresh reply", createdAt: iso(NOW - 45 * MIN) };
      ul.appendChild(makeGroupHdr("active", "g-rf-mid", "Audio polish", 2, true, { id: "group:active:g-rf-mid", section: "active", group: grpRf, collapsed: false, members: [mRfOld, mRfNew] }));
      ul.appendChild(makeOutlineRow("active", "g-rf-mid", "rf-g-old", "Old draft", "3d", mRfOld));
      ul.appendChild(makeOutlineRow("active", "g-rf-mid", "rf-g-new", "Fresh reply", "45m", mRfNew));

      // 2. An unrelated 15m reply cannot lift a 3d ask above a 2h ask.
      const grpNeed = { id: "g-need-col", name: "Release checklist" };
      const mNeedAsk = { environmentId: "env", id: "need-g-ask", group: grpNeed, title: "Approve deploy", createdAt: iso(NOW - 3 * DAY), hasPendingApprovals: true };
      const mNeedSib = { environmentId: "env", id: "need-g-sib", group: grpNeed, title: "Recent check", createdAt: iso(NOW - 15 * MIN) };
      ul.appendChild(makeGroupHdr("active", "g-need-col", "Release checklist", 2, false, { id: "group:active:g-need-col", section: "active", group: grpNeed, collapsed: true, members: [mNeedAsk, mNeedSib] }));

      // 3. Working routed group g-work-mid: send time 12m ago -> should interleave BETWEEN nw-1 (3m) and nw-2 (40m)!
      const grpWork = { id: "g-work-mid", name: "Batch workers" };
      const mWork1 = { environmentId: "env", id: "wk-g-1", group: grpWork, title: "Worker A", createdAt: iso(NOW - 2 * H), latestUserAuthoredMessageAt: iso(NOW - 12 * MIN), runtime: { status: "running" } };
      ul.appendChild(makeGroupHdr("active", "g-work-mid", "Batch workers", 1, true, { id: "group:active:g-work-mid", section: "active", group: grpWork, collapsed: false, members: [mWork1] }));
      ul.appendChild(makeOutlineRow("active", "g-work-mid", "wk-g-1", "Worker A", "", mWork1));

      // 4. Unknown-time group g-unknown -> must fail closed and stay at top of Read first!
      const grpUnk = { id: "g-unknown", name: "Unknown batch" };
      ul.appendChild(makeGroupHdr("active", "g-unknown", "Unknown batch", 2, true, { id: "group:active:g-unknown", section: "active", group: grpUnk, collapsed: false, members: [{ environmentId: "env", id: "unk-1", group: grpUnk, title: "Missing ts" }, { environmentId: "env", id: "unk-2", group: grpUnk, title: "Missing ts 2" }] }));
      ul.appendChild(makeOutlineRow("active", "g-unknown", "unk-1", "Missing ts", "", null));
      ul.appendChild(makeOutlineRow("active", "g-unknown", "unk-2", "Missing ts 2", "", null));

      // Loose Active rows (in T3 order, including an upward-dragged 4d row at top of Read first and downward-dragged 2m row):
      ul.appendChild(makeLooseRow("active", "active", "need-1", "Fresh question", "5m", { environmentId: "env", id: "need-1", createdAt: iso(NOW - 5 * MIN) }));
      ul.appendChild(makeLooseRow("active", "active", "need-2", "Older question", "2h", { environmentId: "env", id: "need-2", createdAt: iso(NOW - 2 * H) }));
      ul.appendChild(makeLooseRow("active", "active", "need-3", "Oldest question", "4d", { environmentId: "env", id: "need-3", createdAt: iso(NOW - 4 * DAY) }));

      ul.appendChild(makeLooseRow("active", "active", "rf-drag-up", "Manually pinned top", "4d", { environmentId: "env", id: "rf-drag-up", createdAt: iso(NOW - 4 * DAY) }));
      ul.appendChild(makeLooseRow("active", "active", "rf-1", "Recent summary", "10m", { environmentId: "env", id: "rf-1", createdAt: iso(NOW - 10 * MIN) }));
      ul.appendChild(makeLooseRow("active", "active", "rf-2", "Earlier summary", "2h", { environmentId: "env", id: "rf-2", createdAt: iso(NOW - 2 * H) }));
      ul.appendChild(makeLooseRow("active", "active", "rf-drag-dn", "Dragged down fresh", "2m", { environmentId: "env", id: "rf-drag-dn", createdAt: iso(NOW - 2 * MIN) }));
      ul.appendChild(makeLooseRow("active", "active", "rf-3", "Yesterday summary", "1d", { environmentId: "env", id: "rf-3", createdAt: iso(NOW - 1 * DAY) }));

      // Native Working shelf (nw-1 sent 3m ago, nw-2 sent 40m ago)
      ul.appendChild(makeShelfHdr("working", "Working", 2));
      ul.appendChild(makeLooseRow("working", "shelf:working", "nw-1", "Fast run", "", { environmentId: "env", id: "nw-1", createdAt: iso(NOW - 3 * MIN), latestUserAuthoredMessageAt: iso(NOW - 3 * MIN) }));
      ul.appendChild(makeLooseRow("working", "shelf:working", "nw-2", "Long run", "", { environmentId: "env", id: "nw-2", createdAt: iso(NOW - 40 * MIN), latestUserAuthoredMessageAt: iso(NOW - 40 * MIN) }));

      // Snoozed shelf: T3 puts snoozed groups FIRST (groupsFirst=true):
      // g-sn-mixed wakes at min(80m, 8h) = 80m -> T3 rounds up to "2h" with clock icon & blue tint, sitting BETWEEN sn-1 (20m) and sn-2 (3h)!
      // g-sn-shared wakes at 4h (has sharedWakeAt -> skips duplicate badge and sits AFTER sn-2 3h!)
      ul.appendChild(makeShelfHdr("snoozed", "Snoozed", 5));
      const grpSnMix = { id: "g-sn-mixed", name: "Mixed wake group" };
      const mSn1 = { environmentId: "env", id: "sn-g1", group: grpSnMix, title: "Soon wake", snoozedUntil: iso(NOW + 80 * MIN) };
      const mSn2 = { environmentId: "env", id: "sn-g2", group: grpSnMix, title: "Late wake", snoozedUntil: iso(NOW + 8 * H) };
      ul.appendChild(makeGroupHdr("snoozed", "g-sn-mixed", "Mixed wake group", 2, true, { id: "group:snoozed:g-sn-mixed", section: "snoozed", group: grpSnMix, collapsed: false, sharedWakeAt: null, members: [mSn1, mSn2] }, false));
      ul.appendChild(makeOutlineRow("snoozed", "g-sn-mixed", "sn-g1", "Soon wake", "2h", mSn1));
      ul.appendChild(makeOutlineRow("snoozed", "g-sn-mixed", "sn-g2", "Late wake", "8h", mSn2));

      const grpSnSh = { id: "g-sn-shared", name: "Shared wake group" };
      const mSn3 = { environmentId: "env", id: "sn-g3", group: grpSnSh, title: "Shared wake", snoozedUntil: iso(NOW + 4 * H) };
      ul.appendChild(makeGroupHdr("snoozed", "g-sn-shared", "Shared wake group", 1, false, { id: "group:snoozed:g-sn-shared", section: "snoozed", group: grpSnSh, collapsed: true, sharedWakeAt: iso(NOW + 4 * H), members: [mSn3] }, true));

      ul.appendChild(makeLooseRow("snoozed", "shelf:snoozed", "sn-1", "Wakes in 20m", "20m", { environmentId: "env", id: "sn-1", snoozedUntil: iso(NOW + 20 * MIN) }, true));
      ul.appendChild(makeLooseRow("snoozed", "shelf:snoozed", "sn-2", "Wakes in 3h", "3h", { environmentId: "env", id: "sn-2", snoozedUntil: iso(NOW + 3 * H) }, true));
    } else if (mode === "ungrouped-older") {
      // Result groups OFF + foldOlder ON (2d):
      // g-dragged (20h old, unexpired activeOrderKey) stays at index 0!
      // g-fresh (newest 30m) sorts between act-1 (5m) and act-2 (3h)
      // g-stale (all members 4d & 5d) sorts after act-3 (3d) and folds atomically under Older!
      // g-stale-need (collapsed 4d group with local /needs ask) MUST NOT fold under Older!
      // g-stale-open (all members 6d, one has aria-current="page") stays OUT of Older!
      const grpDrag = { id: "g-dragged", name: "Dragged group" };
      const md1 = { environmentId: "env", id: "dg-1", group: grpDrag, title: "Dragged child", createdAt: iso(NOW - 20 * H), activeOrderKey: "0000000001n", activeOrderAt: iso(NOW - 1 * MIN) };
      ul.appendChild(makeGroupHdr("active", "g-dragged", "Dragged group", 1, true, { id: "group:active:g-dragged", section: "active", group: grpDrag, collapsed: false, members: [md1] }));
      ul.appendChild(makeOutlineRow("active", "g-dragged", "dg-1", "Dragged child", "20h", md1));

      const grpFresh = { id: "g-fresh", name: "Fresh group" };
      const mf1 = { environmentId: "env", id: "fg-1", group: grpFresh, title: "Fresh child", createdAt: iso(NOW - 30 * MIN) };
      ul.appendChild(makeGroupHdr("active", "g-fresh", "Fresh group", 1, true, { id: "group:active:g-fresh", section: "active", group: grpFresh, collapsed: false, members: [mf1] }));
      ul.appendChild(makeOutlineRow("active", "g-fresh", "fg-1", "Fresh child", "30m", mf1));

      const grpStale = { id: "g-stale", name: "Stale group" };
      const ms1 = { environmentId: "env", id: "sg-1", group: grpStale, title: "Stale A", createdAt: iso(NOW - 4 * DAY) };
      const ms2 = { environmentId: "env", id: "sg-2", group: grpStale, title: "Stale B", createdAt: iso(NOW - 5 * DAY) };
      ul.appendChild(makeGroupHdr("active", "g-stale", "Stale group", 2, true, { id: "group:active:g-stale", section: "active", group: grpStale, collapsed: false, members: [ms1, ms2] }));
      ul.appendChild(makeOutlineRow("active", "g-stale", "sg-1", "Stale A", "4d", ms1));
      ul.appendChild(makeOutlineRow("active", "g-stale", "sg-2", "Stale B", "5d", ms2));

      const grpStaleNeed = { id: "g-stale-need", name: "Stale ask group" };
      const msn1 = { environmentId: "env", id: "sn-ask-1", group: grpStaleNeed, title: "Waiting on you", createdAt: iso(NOW - 4 * DAY), latestRun: { completedAt: iso(NOW - 4 * DAY), status: "completed" } };
      ul.appendChild(makeGroupHdr("active", "g-stale-need", "Stale ask group", 1, false, { id: "group:active:g-stale-need", section: "active", group: grpStaleNeed, collapsed: true, members: [msn1] }));

      const grpOpen = { id: "g-stale-open", name: "Open old group" };
      const mo1 = { environmentId: "env", id: "og-1", group: grpOpen, title: "Currently open", createdAt: iso(NOW - 6 * DAY) };
      ul.appendChild(makeGroupHdr("active", "g-stale-open", "Open old group", 1, true, { id: "group:active:g-stale-open", section: "active", group: grpOpen, collapsed: false, active: true, members: [mo1] }));
      const openRow = makeOutlineRow("active", "g-stale-open", "og-1", "Currently open", "6d", mo1);
      openRow.querySelector("[data-sidebar-row]").setAttribute("aria-current", "page");
      ul.appendChild(openRow);

      ul.appendChild(makeLooseRow("active", "active", "act-1", "Five min ago", "5m", { environmentId: "env", id: "act-1", createdAt: iso(NOW - 5 * MIN) }));
      ul.appendChild(makeLooseRow("active", "active", "act-2", "Three hours ago", "3h", { environmentId: "env", id: "act-2", createdAt: iso(NOW - 3 * H) }));
      ul.appendChild(makeLooseRow("active", "active", "act-3", "Three days ago", "3d", { environmentId: "env", id: "act-3", createdAt: iso(NOW - 3 * DAY) }));
      ul.appendChild(makeLooseRow("active", "active", "act-4", "Seven days ago", "7d", { environmentId: "env", id: "act-4", createdAt: iso(NOW - 7 * DAY) }));
    } else if (mode === "collapsed-only-rg") {
      // Only a collapsed 3-day-old group carries a named Result Group status (Needs input); all loose rows are Other + stale.
      // Result Groups MUST stay active and Older MUST stay paused (zero Other rows folded)!
      const grpColOnly = { id: "g-col-only", name: "Hidden ask group" };
      const mc1 = { environmentId: "env", id: "need-g-ask", group: grpColOnly, title: "Approve deploy", createdAt: iso(NOW - 3 * DAY), hasPendingApprovals: true };
      ul.appendChild(makeGroupHdr("active", "g-col-only", "Hidden ask group", 1, false, { id: "group:active:g-col-only", section: "active", group: grpColOnly, collapsed: true, members: [mc1] }));
      ul.appendChild(makeLooseRow("active", "active", "act-3", "Three days ago", "3d", { environmentId: "env", id: "act-3", createdAt: iso(NOW - 3 * DAY) }));
      ul.appendChild(makeLooseRow("active", "active", "act-4", "Seven days ago", "7d", { environmentId: "env", id: "act-4", createdAt: iso(NOW - 7 * DAY) }));
      // Unreordered Snoozed shelf (no groups) to verify per-section sweep guard leaves Snoozed Wake sweep intact!
      ul.appendChild(makeShelfHdr("snoozed", "Snoozed", 2));
      ul.appendChild(makeLooseRow("snoozed", "shelf:snoozed", "sn-1", "Wakes in 20m", "20m", { environmentId: "env", id: "sn-1", snoozedUntil: iso(NOW + 20 * MIN) }, true));
      ul.appendChild(makeLooseRow("snoozed", "shelf:snoozed", "sn-2", "Wakes in 3h", "3h", { environmentId: "env", id: "sn-2", snoozedUntil: iso(NOW + 3 * H) }, true));
    }
  }

  localStorage.setItem("t3x:settings:v1", JSON.stringify({
    sortGroupsWithThreads: true,
    resultGroups: true,
    settleStates: true,
    needsYou: true,
    showLastMessageTime: true,
    compactThreads: true,
    timeGaps: true,
    workingHeader: true,
    fitSections: true,
    snoozedRule: { unit: "rows", value: 2 },
  }));
  window.__GS__ = { buildScenario };
  buildScenario("result-groups");
</script>
<script src="/extras.js"></script>
</body></html>`;

test("thread groups sort inline with threads across Result Groups, Working, Snoozed, Active/Older, Gaps, Hairlines, Fit & Safety", { timeout: 90_000 }, async () => {
  const chromePath = newestHeadlessChrome();
  assert.ok(fs.existsSync(chromePath), `headless Chrome missing: ${chromePath}`);

  const threadTimes = {
    "rf-g-old": { at: NOW - 3 * DAY, ageAt: NOW - 3 * DAY },
    "rf-g-new": { at: NOW - 45 * MIN, ageAt: NOW - 45 * MIN },
    "need-g-ask": { at: NOW - 3 * DAY, ageAt: NOW - 3 * DAY },
    "need-g-sib": { at: NOW - 15 * MIN, ageAt: NOW - 15 * MIN },
    "wk-g-1": { at: NOW - 1 * MIN, ageAt: NOW - 12 * MIN }, // at is streaming 1m, send clock ageAt is 12m!
    // Long runs: the user's send is much older than the reply asking for input.
    "need-1": { at: NOW - 5 * MIN, ageAt: NOW - 2 * H },
    "need-2": { at: NOW - 2 * H, ageAt: NOW - 3 * DAY },
    "need-3": { at: NOW - 4 * DAY, ageAt: NOW - 4 * DAY },
    "rf-drag-up": { at: NOW - 4 * DAY, ageAt: NOW - 4 * DAY },
    "rf-1": { at: NOW - 10 * MIN, ageAt: NOW - 10 * MIN },
    "rf-2": { at: NOW - 2 * H, ageAt: NOW - 2 * H },
    "rf-drag-dn": { at: NOW - 2 * MIN, ageAt: NOW - 2 * MIN },
    "rf-3": { at: NOW - 1 * DAY, ageAt: NOW - 1 * DAY },
    "nw-1": { at: NOW - 2 * MIN, ageAt: NOW - 3 * MIN },
    "nw-2": { at: NOW - 1 * MIN, ageAt: NOW - 40 * MIN },
    "sn-g1": { at: NOW - 2 * H, snoozedUntil: NOW + 80 * MIN },
    "sn-g2": { at: NOW - 2 * H, snoozedUntil: NOW + 8 * H },
    "sn-g3": { at: NOW - 2 * H, snoozedUntil: NOW + 4 * H },
    "sn-1": { at: NOW - 1 * H, snoozedUntil: NOW + 20 * MIN },
    "sn-2": { at: NOW - 1 * H, snoozedUntil: NOW + 3 * H },
    "dg-1": { at: NOW - 20 * H, ageAt: NOW - 20 * H },
    "fg-1": { at: NOW - 30 * MIN, ageAt: NOW - 30 * MIN },
    "sg-1": { at: NOW - 4 * DAY, ageAt: NOW - 4 * DAY },
    "sg-2": { at: NOW - 5 * DAY, ageAt: NOW - 5 * DAY },
    "sn-ask-1": { at: NOW - 4 * DAY, ageAt: NOW - 4 * DAY },
    "og-1": { at: NOW - 6 * DAY, ageAt: NOW - 6 * DAY },
    "act-1": { at: NOW - 5 * MIN, ageAt: NOW - 5 * MIN },
    "act-2": { at: NOW - 3 * H, ageAt: NOW - 3 * H },
    "act-3": { at: NOW - 3 * DAY, ageAt: NOW - 3 * DAY },
    "act-4": { at: NOW - 7 * DAY, ageAt: NOW - 7 * DAY },
  };

  const server = http.createServer((req, res) => {
    const u = new URL(req.url, "http://x");
    const name = u.pathname;
    const mime = { "/extras.css": "text/css", "/extras.js": "text/javascript" }[name];
    if (name === "/") { res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }); return res.end(PAGE); }
    res.writeHead(200, { "Content-Type": `${mime || "application/json"}; charset=utf-8`, "Cache-Control": "no-store" });
    if (mime) return res.end(fs.readFileSync(path.join(SRC, "public", name.slice(1)), "utf8").replace('const BASE = "http://127.0.0.1:8793/";', 'const BASE = location.origin + "/";'));
    if (name === "/state") return res.end(JSON.stringify({ localEnvironmentId: "env" }));
    if (name === "/font-catalog") return res.end('{"families":[]}');
    if (name === "/thread-times") return res.end(JSON.stringify({ ok: true, asOf: NOW, localEnvironmentId: "env", threads: threadTimes }));
    if (name === "/grouping") return res.end(JSON.stringify({
      ok: true, asOf: NOW, localEnvironmentId: "env",
      threads: Object.entries(threadTimes).map(([id, v]) => ({ id, ...v })),
    }));
    if (name === "/needs") return res.end(JSON.stringify({
      ok: true, asOf: NOW,
      threads: {
        "need-1": { n: 1, topics: ["1. Confirm"], more: 0, shelf: "main", countsOnHidden: true },
        "need-2": { n: 1, topics: ["1. Old ask"], more: 0, shelf: "main", countsOnHidden: true },
        "need-g-ask": { n: 1, topics: ["1. Approve deploy"], more: 0, shelf: "main", countsOnHidden: true },
        "sn-ask-1": { n: 1, topics: ["1. Stale open ask"], more: 0, shelf: "main", countsOnHidden: true, completedAt: new Date(NOW - 4 * DAY).toISOString() },
      },
    }));
    if (name === "/settle") return res.end(JSON.stringify({
      ok: true, asOf: NOW,
      threads: {
        "need-1": { state: "needs", n: 1, topics: ["1. Confirm"], more: 0, reason: "1. Confirm", unread: false, autoSettleAllowed: false },
        "need-2": { state: "needs", n: 1, topics: ["1. Old ask"], more: 0, reason: "1. Old ask", unread: false, autoSettleAllowed: false },
        "need-3": { state: "needs", n: 1 },
        "second-ask": { state: "needs", n: 1 },
        "untimed-reply": { state: "read" },
        "need-g-ask": { state: "needs", n: 1, topics: ["1. Approve deploy"], more: 0, reason: "1. Approve deploy", unread: false, autoSettleAllowed: false, groupId: "g-need-col" },
        "need-g-sib": { state: "read", reason: "Done", unread: false, autoSettleAllowed: false, groupId: "g-need-col" },
        "wk-g-1": { state: "working", workingKind: "running", reason: "Running", unread: false, autoSettleAllowed: false, groupId: "g-work-mid" },
        "rf-g-old": { state: "read", reason: "Read", unread: true, autoSettleAllowed: false, groupId: "g-rf-mid" },
        "rf-g-new": { state: "read", reason: "Read", unread: true, autoSettleAllowed: false, groupId: "g-rf-mid" },
        "unk-1": { state: "read", reason: "Read", unread: true, autoSettleAllowed: false, groupId: "g-unknown" },
        "unk-2": { state: "read", reason: "Read", unread: true, autoSettleAllowed: false, groupId: "g-unknown" },
        "rf-drag-up": { state: "read", reason: "Read", unread: true, autoSettleAllowed: false },
        "rf-1": { state: "read", reason: "Read", unread: true, autoSettleAllowed: false },
        "rf-2": { state: "read", reason: "Read", unread: true, autoSettleAllowed: false },
        "rf-drag-dn": { state: "read", reason: "Read", unread: true, autoSettleAllowed: false },
        "rf-3": { state: "read", reason: "Read", unread: true, autoSettleAllowed: false },
      },
    }));
    res.end("{}");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "t3x-gs-"));
  const chrome = spawn(chromePath, ["--headless", "--disable-gpu", `--user-data-dir=${profile}`, "--remote-debugging-port=0", "about:blank"], { stdio: "ignore" });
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
    assert.ok(wsUrl, "Chrome CDP page missing");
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
      for (let i = 0; i < 120; i++) {
        if (document.querySelector('#list[data-t3x-rg-active][data-t3x-rg-reordered]')
          && document.querySelector('button[data-sidebar-row="group:active:g-need-col"] [data-t3x="group-age"]')) return "ready";
        await new Promise(r => setTimeout(r, 50));
      }
      return "timeout";
    })()`);
    assert.equal(ready, "ready", "Result groups with interleaved group sorting and header ages mounted");

    // 1. Verify visual ordering across Needs input, Working, Read first (with manual drags + unknown fail-closed), and Snoozed!
    const s1 = await ev(`(() => {
      const ul = document.getElementById("list");
      const visual = [...ul.children]
        .map((el, i) => ({ el, i, ord: Number(el.style.order || 0) }))
        .sort((a, b) => (a.ord - b.ord) || (a.i - b.i))
        .map((x) => {
          const el = x.el;
          if (el.hasAttribute("data-t3x")) return "OWN:" + el.getAttribute("data-t3x") + (el.hidden ? ":hidden" : "");
          const row = el.querySelector("[data-sidebar-row]");
          const key = row ? row.getAttribute("data-sidebar-row") : (el.getAttribute("data-testid") || "");
          return key + (el.hasAttribute("data-t3x-shelf-folded") ? ":folded" : "");
        }).filter(Boolean);
      const age = (g) => document.querySelector('button[data-sidebar-row="' + g + '"] [data-t3x="group-age"]')?.textContent || null;
      const gap = (sel) => document.querySelector(sel)?.closest("li")?.hasAttribute("data-t3x-gap") || false;
      return {
        visual,
        ages: {
          rfOpen: age("group:active:g-rf-mid"),
          needCol: age("group:active:g-need-col"),
          work: age("group:active:g-work-mid"),
          unk: age("group:active:g-unknown"),
          snMixed: age("group:snoozed:g-sn-mixed"),
          nativeWake: document.querySelector('button[data-sidebar-row="group:snoozed:g-sn-shared"] .text-info-foreground')?.textContent,
          snShared: age("group:snoozed:g-sn-shared"),
          ageOrder: getComputedStyle(document.querySelector('button[data-sidebar-row="group:active:g-need-col"] [data-t3x="group-age"]')).order,
          cntOrder: getComputedStyle(document.querySelector('button[data-sidebar-row="group:active:g-need-col"] .cnt')).order,
        },
        gaps: {
          rfGrpGap: gap('button[data-sidebar-row="group:active:g-rf-mid"]'),
          rfAfterGrpGap: gap('[data-thread-item="env:rf-2"]'),
          rfIntraGap: gap('[data-thread-item="env:rf-g-new"]'),
          needColGap: gap('button[data-sidebar-row="group:active:g-need-col"]'),
          need2Gap: gap('[data-thread-item="env:need-2"]'),
        },
      };
    })()`);

    const idxOf = (k) => s1.visual.indexOf(k);
    assert.ok(idxOf("env:need-1") < idxOf("env:need-2") && idxOf("env:need-2") < idxOf("group:active:g-need-col")
      && idxOf("group:active:g-need-col") < idxOf("env:need-3"),
      `Needs input order wrong: ${JSON.stringify(s1.visual)}`);
    // Working: nw-1 (3m send) < g-work-mid (12m send, NOT 1m streaming at!) < nw-2 (40m send)
    assert.ok(idxOf("env:nw-1") < idxOf("group:active:g-work-mid") && idxOf("group:active:g-work-mid") < idxOf("env:nw-2"),
      `Working native+routed order wrong: ${JSON.stringify(s1.visual)}`);
    // Read first: rf-drag-up (slot 0) < g-unknown (EXACT native index 1 — never moved!) < rf-1 (10m) < g-rf-mid (45m) < rf-2 (2h) < rf-drag-dn (2m dragged down!) < rf-3 (1d)
    assert.ok(
      idxOf("env:rf-drag-up") < idxOf("group:active:g-unknown")
      && idxOf("group:active:g-unknown") < idxOf("env:rf-1")
      && idxOf("env:rf-1") < idxOf("group:active:g-rf-mid")
      && idxOf("group:active:g-rf-mid") < idxOf("env:rf-2")
      && idxOf("env:rf-2") < idxOf("env:rf-drag-dn")
      && idxOf("env:rf-drag-dn") < idxOf("env:rf-3"),
      `Read first LDS backbone + exact-index unknown group order wrong: ${JSON.stringify(s1.visual)}`,
    );
    // Snoozed (limit 2 rows): sn-1 (20m) < g-sn-mixed (80m -> 2h) < sn-2:folded (3h) < g-sn-shared:folded (4h)!
    assert.ok(idxOf("env:sn-1") < idxOf("group:snoozed:g-sn-mixed"), `Snoozed order wrong: ${JSON.stringify(s1.visual)}`);
    assert.ok(idxOf("env:sn-2:folded") > idxOf("group:snoozed:g-sn-mixed"), `Snoozed shelf limit should fold sn-2 in visual order: ${JSON.stringify(s1.visual)}`);
    assert.ok(idxOf("group:snoozed:g-sn-shared:folded") > idxOf("env:sn-2:folded"), `Snoozed shared group should fold after sn-2: ${JSON.stringify(s1.visual)}`);

    // Header ages + Snoozed T3 clock/rounding + count alignment (age order 3 < count order 4)
    assert.equal(s1.ages.rfOpen, null, "Open active group omits the header age");
    assert.equal(s1.ages.needCol, "3d", "Collapsed age follows the ask, ignoring the 15m reply");
    assert.equal(s1.ages.work, null, "Working group omits age to avoid streaming churn");
    assert.equal(s1.ages.unk, null, "Unknown-time group omits age");
    assert.equal(s1.ages.snMixed, null, "Expanded Snoozed group omits the injected wake");
    assert.equal(s1.ages.nativeWake, "in 4h");
    assert.equal(s1.ages.snShared, null, "Shared-wake Snoozed group skips duplicate badge");
    assert.ok(Number(s1.ages.ageOrder) < Number(s1.ages.cntOrder), "Age sits left of count so counts align vertically");

    // Time Gaps treat each group as ONE unit (gaps before/after group, NEVER inside) and suppress compact hairlines
    assert.equal(s1.gaps.rfGrpGap, true, "35m jump from rf-1 (10m) to g-rf-mid (45m) puts gap on group header");
    assert.equal(s1.gaps.rfAfterGrpGap, true, "75m jump from g-rf-mid (45m) to rf-2 (2h) puts gap on rf-2");
    assert.equal(s1.gaps.rfIntraGap, false, "Zero intra-group time gaps");
    assert.equal(s1.gaps.needColGap, true, "Gap before the 3d ask follows its rank, ignoring the 15m reply");
    assert.equal(s1.gaps.need2Gap, true, "Gap between 5m and 2h asks");
    const gapBg = await ev(`getComputedStyle(document.querySelector('[data-thread-item="env:rf-2"]')).backgroundImage`);
    assert.equal(gapBg, "none", "Time Gaps ON suppresses compact hairline background-image even on DOM-adjacent loose rows");

    // Toggle existing header nodes. An aria-only change must also refresh mixed Snoozed wakes.
    await ev(`(() => {
      const btn = key => document.querySelector('[data-sidebar-row="' + key + '"]');
      const ask = btn("group:active:g-need-col"), wake = btn("group:snoozed:g-sn-mixed");
      const outline = b => b.__reactFiber$test.memoizedProps.outline;
      const toggle = (b, open) => {
        outline(b).collapsed = !open;
        b.setAttribute("aria-expanded", String(open));
      };
      const badge = b => b.querySelector('[data-t3x="group-age"]');
      const snapshot = () => {
        const label = badge(ask);
        const order = el => Number(el.closest('li').style.order);
        return {
          age: label?.textContent ?? null,
          after2h: order(ask) > order(btn('env:need-2')),
          before5m: order(ask) < order(btn('env:need-1')),
          gap: ask.closest('li').hasAttribute("data-t3x-gap"),
        };
      };
      window.testGroup = { ask, wake, outline, toggle, badge, snapshot };
      toggle(wake, false);
    })()`);
    await frames();
    assert.deepEqual(await ev(`(() => {
      const { wake, badge, toggle } = testGroup, el = badge(wake);
      const state = [el?.textContent, el?.dataset.t3xGroupAgeKind, Boolean(el?.querySelector("svg"))];
      toggle(wake, true);
      return [...state, getComputedStyle(el).display];
    })()`), ["2h", "wake", true, "none"], "80m rounds up with the clock, hidden synchronously on expansion");
    await frames();
    assert.equal(await ev(`testGroup.badge(testGroup.wake) === null`), true);

    const askRank = { age: "3d", after2h: true, before5m: false, gap: true };
    const nativeRank = { age: null, after2h: false, before5m: true, gap: false };
    const updateGroup = async (mutation, patch = {}) => {
      await ev(`(() => {
        const { ask, outline, toggle } = testGroup, group = outline(ask);
        ${mutation}
        window.__T3X_PICK_TEST__.change(${JSON.stringify(patch)});
      })()`);
      await frames();
      return ev("testGroup.snapshot()");
    };
    assert.equal(await ev(`(() => {
      const { ask, badge } = testGroup, label = badge(ask);
      return label.title.includes("needing input") && label.title === label.getAttribute("aria-label");
    })()`), true);
    assert.deepEqual(await updateGroup(`
      toggle(ask, true);
      ask.closest("li").after(...group.members.map(m =>
        makeOutlineRow("active", "g-need-col", m.id, m.title, "", m)));
    `), { ...askRank, age: null }, "Opening shows individual threads without changing rank or gaps");
    assert.deepEqual(await updateGroup(`
      document.querySelectorAll('[data-sidebar-parent="group:active:g-need-col"]').forEach(r => r.closest("li").remove());
      toggle(ask, false);
    `), askRank, "Closing restores the matching age");
    assert.deepEqual(await updateGroup("", { showLastMessageTime: false }), { ...askRank, age: null });
    assert.equal((await updateGroup("", { showLastMessageTime: true, resultGroups: false })).age, "15m",
      "Flat Active keeps whole-group activity");
    assert.deepEqual(await updateGroup("", { resultGroups: true }), askRank);
    assert.deepEqual(await updateGroup(`group.partial = true;`), nativeRank, "Partial membership stays native");
    assert.deepEqual(await updateGroup(`group.partial = false; ask.querySelector(".cnt").textContent = "3";`),
      nativeRank, "An unaccounted member prevents guessing the age");
    assert.deepEqual(await updateGroup(`
      group.members.push({ environmentId: "env", id: "untimed-reply", title: "Read", group: group.group });
    `), askRank, "A nonmatching sibling needs no clock");
    assert.deepEqual(await updateGroup(`
      Object.assign(group.members[2], { environmentId: "remote", id: "need-1", createdAt: iso(NOW - 45 * MIN) });
    `), askRank, "An unrelated remote member cannot inherit a local ask with the same ID");
    const remoteRank = { age: "45m", after2h: false, before5m: false, gap: true };
    assert.deepEqual(await updateGroup(`group.members[2].hasPendingApprovals = true;`),
      remoteRank, "A collapsed remote approval uses its own clock despite a local ID collision");
    assert.deepEqual(await updateGroup(`
      const m = group.members[2];
      const remote = makeOutlineRow("active", "g-need-col", m.id, m.title, "Approval", m);
      remote.dataset.threadItem = "remote:" + m.id;
      remote.firstElementChild.dataset.sidebarRow = remote.dataset.threadItem;
      ask.closest("li").after(remote);
      toggle(ask, true);
    `), { ...remoteRank, age: null }, "Opening the remote approval preserves its rank");
    assert.deepEqual(await updateGroup(`
      document.querySelector('[data-thread-item="remote:need-1"]').remove();
      toggle(ask, false);
      group.members[2].hasPendingApprovals = false;
      group.members[2].hasPendingUserInput = true;
    `), remoteRank, "A pending remote question also survives collapse");
    assert.deepEqual(await updateGroup(`
      Object.assign(group.members[2], { environmentId: "env", id: "new-local" });
    `), remoteRank, "A pending local question is visible before the status feed catches up");
    assert.deepEqual(await updateGroup(`group.members[2].id = "untimed-reply";`),
      askRank, "An explicit read state overrides the preview fallback");
    assert.deepEqual(await updateGroup(`
      group.members[2] = { environmentId: "env", id: "second-ask", group: group.group, title: "Confirm" };
    `),
      nativeRank, "A missing matching clock suppresses rank, gap and age");
    assert.deepEqual(await updateGroup(`group.members[2].createdAt = iso(NOW - 12 * MIN);`),
      { age: "12m", after2h: false, before5m: false, gap: false }, "Newest matching ask moves the whole group");
    assert.deepEqual(await updateGroup(`group.members[2].createdAt = iso(NOW - 115 * MIN);`),
      { age: "1h", after2h: false, before5m: false, gap: true }, "A 5m reply followed by a 115m ask gets a gap");
    assert.equal(await ev(`document.querySelector('[data-thread-item="env:need-2"]').hasAttribute('data-t3x-gap')`),
      false, "A 115m ask and a 120m reply are only five minutes apart, regardless of send times");
    assert.deepEqual(await updateGroup(`
      group.members.pop();
      ask.querySelector(".cnt").textContent = "2";
    `), askRank);
    assert.deepEqual(await updateGroup(`
      testGroup.fiber = ask.__reactFiber$test;
      delete ask.__reactFiber$test;
    `), askRank, "Hidden membership from status data works without a mounted outline");
    await ev("testGroup.ask.__reactFiber$test = testGroup.fiber; delete window.testGroup");

    // 2. Compact hairlines (when timeGaps OFF): computed backgroundImage must be "none" on rows adjacent to groups!
    await ev(`(() => { const s = JSON.parse(localStorage.getItem("t3x:settings:v1")); window.dispatchEvent(new StorageEvent("storage", { key: "t3x:settings:v1", newValue: JSON.stringify({ ...s, timeGaps: false }) })); return 1; })()`);
    await frames();
    const edges = await ev(`(() => {
      const attrs = (id) => {
        const li = document.querySelector('[data-thread-item="env:' + id + '"]');
        return {
          first: li.hasAttribute("data-t3x-rg-first"),
          mid: li.hasAttribute("data-t3x-rg-mid"),
          bg: getComputedStyle(li).backgroundImage,
        };
      };
      return {
        rfDragUp: attrs("rf-drag-up"), // first row in Read first -> first, bg none
        rf1: attrs("rf-1"),            // follows g-unknown -> first, bg none (no hairline touching group!)
        rf2: attrs("rf-2"),            // follows g-rf-mid -> first, bg none (beats DOM rf-1 + rf-2 rule!)
        rfDragDn: attrs("rf-drag-dn"), // follows rf-2 -> mid, hairline gradient!
        need2: attrs("need-2"),
        need3: attrs("need-3"),
      };
    })()`);
    assert.equal(edges.rfDragUp.first, true);
    assert.equal(edges.rfDragUp.bg, "none");
    assert.equal(edges.rf1.first, true);
    assert.equal(edges.rf1.bg, "none");
    assert.equal(edges.rf2.first, true);
    assert.equal(edges.rf2.bg, "none", "DOM-adjacent loose row after interleaved group has zero computed hairline");
    assert.equal(edges.rfDragDn.mid, true);
    assert.match(edges.rfDragDn.bg, /linear-gradient/, "Adjacent visual loose rows keep compact hairline");
    assert.equal(edges.need2.mid, true);
    assert.match(edges.need2.bg, /linear-gradient/);
    assert.equal(edges.need3.first, true);
    assert.equal(edges.need3.bg, "none");

    // 3. Safety: visual-order ArrowDown/Up/Home/End (entering closed group previews!), inner-button non-hijack,
    //    per-section sweep guard, Cmd-click (NO jump) vs Shift-click (DOM snap + Escape restore)!
    const safety = await ev(`(() => {
      const need1 = document.querySelector('[data-sidebar-row="env:need-1"]');
      need1.focus();
      const press = (k) => document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
      press("ArrowDown");
      const afterDown1 = document.activeElement.getAttribute("data-sidebar-row");
      press("ArrowDown");
      const afterDown2 = document.activeElement.getAttribute("data-sidebar-row");
      // g-need-col has a Closed Group Preview: ArrowDown MUST enter the preview (not skip it!)
      press("ArrowDown");
      const enteredPreview = Boolean(document.activeElement.closest('[data-t3x="group-preview"]'));
      // Advance through preview buttons until leaving the preview into visual next row (need-3)
      for (let i = 0; i < 6 && document.activeElement.closest('[data-t3x="group-preview"]'); i++) press("ArrowDown");
      const afterPreviewExit = document.activeElement.getAttribute("data-sidebar-row");
      press("ArrowUp");
      const afterUp1 = document.activeElement.getAttribute("data-sidebar-row");
      press("Home");
      const atHome = document.activeElement.getAttribute("data-sidebar-row");
      press("End");
      const atEnd = document.activeElement.getAttribute("data-sidebar-row");

      // Inner button focus must NOT be hijacked by visual-order row ArrowDown
      const innerBtn = document.querySelector('[data-thread-item="env:rf-1"] button[aria-label="Settle thread"]');
      innerBtn.focus();
      press("ArrowDown");
      const stayedOnInnerBtn = document.activeElement === innerBtn;

      // Sweep guard on reordered Active section: pointerdown blocked, single click intact
      innerBtn.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true }));
      innerBtn.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, cancelable: true }));
      innerBtn.click();
      const sweep = { ...window.__SWEEP__ };

      // Cmd-click MUST NOT snap order or hide Result Group headers!
      const rf1Li = document.querySelector('[data-thread-item="env:rf-1"]');
      const beforeOrder = getComputedStyle(rf1Li).order;
      rf1Li.dispatchEvent(new MouseEvent("click", { bubbles: true, metaKey: true }));
      const cmdOrder = getComputedStyle(rf1Li).order;
      const cmdHdrDisplay = getComputedStyle(document.querySelector('[data-t3x="rg-hdr-read-first"]')).display;

      // Shift-click sets data-t3x-range-selecting -> CSS snaps order to 0, hides rg headers, clears hairlines!
      rf1Li.dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));
      const selectingOrder = getComputedStyle(rf1Li).order;
      const rgHdrDisplay = getComputedStyle(document.querySelector('[data-t3x="rg-hdr-read-first"]')).display;
      const snapMidBg = getComputedStyle(document.querySelector('[data-thread-item="env:rf-drag-dn"]')).backgroundImage;
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      const restoredOrder = getComputedStyle(rf1Li).order;
      return {
        afterDown1, afterDown2, enteredPreview, afterPreviewExit, afterUp1, atHome, atEnd, stayedOnInnerBtn,
        sweep, beforeOrder, cmdOrder, cmdHdrDisplay, selectingOrder, rgHdrDisplay, snapMidBg, restoredOrder,
      };
    })()`);
    assert.equal(safety.afterDown1, "env:need-2");
    assert.equal(safety.afterDown2, "group:active:g-need-col", "ArrowDown reaches the group after the 2h request");
    assert.equal(safety.enteredPreview, true, "ArrowDown enters Closed Group Preview instead of skipping it");
    assert.equal(safety.afterPreviewExit, "env:need-3", "ArrowDown exits the preview into the 4d request");
    assert.equal(safety.afterUp1, "group:active:g-need-col", "ArrowUp reverses cleanly in visual order");
    assert.equal(safety.atHome, "env:need-1", "Home jumps to first visual sidebar row");
    assert.ok(safety.atEnd && safety.atEnd !== "env:need-1", "End jumps to last visual sidebar row");
    assert.equal(safety.stayedOnInnerBtn, true, "ArrowDown on nested row button is not hijacked");
    assert.equal(safety.sweep.pointerDownReachedRoot, 0, "Drag-to-settle pointerdown blocked on reordered section");
    assert.equal(safety.sweep.clickCount, 1, "Single-click Settle still fires onClick normally");
    assert.equal(safety.cmdOrder, safety.beforeOrder, "Cmd-click keeps visual order intact without jumping");
    assert.notEqual(safety.cmdHdrDisplay, "none", "Cmd-click keeps Result Group headers visible");
    assert.equal(safety.selectingOrder, "0", "Shift-click snaps CSS order back to 0");
    assert.equal(safety.rgHdrDisplay, "none", "Shift-click hides synthetic Result Group headers");
    assert.equal(safety.snapMidBg, "none", "Shift-click snap suppresses compact hairlines");
    assert.notEqual(safety.restoredOrder, "0", "Escape restores interleaved visual order");

    // 3b. Delayed Shift-click across a sidebar refresh -> Escape MUST recalculate Snoozed shelf limits in visual order!
    await ev(`document.querySelector('[data-thread-item="env:rf-1"]').dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }))`);
    // Trigger a refresh while Shift-range selection is active (simulates background poll/mutation)
    await ev(`(() => { const s = JSON.parse(localStorage.getItem("t3x:settings:v1")); window.dispatchEvent(new StorageEvent("storage", { key: "t3x:settings:v1", newValue: JSON.stringify({ ...s, timeGaps: true }) })); return 1; })()`);
    await frames();
    const duringSnapFold = await ev(`document.querySelector('[data-thread-item="env:sn-1"]').hasAttribute("data-t3x-shelf-folded")`);
    assert.equal(duringSnapFold, true, "Refresh during Shift-range snap temporarily folds sn-1 in DOM order");
    await ev(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
    await frames();
    const afterDelayedEsc = await ev(`({
      sn1Folded: document.querySelector('[data-thread-item="env:sn-1"]').hasAttribute("data-t3x-shelf-folded"),
      snMixFolded: document.querySelector('button[data-sidebar-row="group:snoozed:g-sn-mixed"]').closest("li").hasAttribute("data-t3x-shelf-folded"),
      sn2Folded: document.querySelector('[data-thread-item="env:sn-2"]').hasAttribute("data-t3x-shelf-folded"),
      snShFolded: document.querySelector('button[data-sidebar-row="group:snoozed:g-sn-shared"]').closest("li").hasAttribute("data-t3x-shelf-folded"),
    })`);
    assert.deepEqual(afterDelayedEsc, { sn1Folded: false, snMixFolded: false, sn2Folded: true, snShFolded: true },
      "Leaving Shift-range selection after a refresh immediately restores visual-order Snoozed shelf limits");

    // 4. Reduced motion honored on [data-t3x="group-age"] (not overridden by later rule!)
    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    const rmDur = await ev(`getComputedStyle(document.querySelector('button[data-sidebar-row="group:active:g-need-col"] [data-t3x="group-age"]')).transitionDuration`);
    assert.equal(rmDur, "0s", "prefers-reduced-motion disables group-age opacity transition");
    await send("Emulation.setEmulatedMedia", { features: [] });

    // 4. 6-theme WCAG AA contrast (>= 4.5:1) & narrow widths (140px, 156px, 208px) on [data-t3x="group-age"]
    const themes = [
      { name: "Stock Dark", cls: "dark", vars: { "--sidebar": "#141416", "--sidebar-foreground": "#f1f3f7", "--sidebar-muted-foreground": "#9ca3af" } },
      { name: "Stock Light", cls: "", vars: { "--sidebar": "#f8f9fb", "--sidebar-foreground": "#18181b", "--sidebar-muted-foreground": "#52525b" } },
      { name: "Ocean Dark", cls: "dark", vars: { "--sidebar": "#0b192c", "--sidebar-foreground": "#e6f1ff", "--sidebar-muted-foreground": "#93b3d6" } },
      { name: "Ember Dark", cls: "dark", vars: { "--sidebar": "#1c1310", "--sidebar-foreground": "#f8ede8", "--sidebar-muted-foreground": "#bba69e" } },
      { name: "Iris Dark", cls: "dark", vars: { "--sidebar": "#151226", "--sidebar-foreground": "#eee9ff", "--sidebar-muted-foreground": "#aaa1c8" } },
      { name: "Orange Dusk", cls: "dark", vars: { "--sidebar": "#1f1512", "--sidebar-foreground": "#ffefe6", "--sidebar-muted-foreground": "#c2a89d" } },
    ];
    const visualAudit = await ev(`((themes) => {
      const rgb = (bgBase, col) => {
        const c = document.createElement("canvas"); c.width = 1; c.height = 1;
        const x = c.getContext("2d"); x.fillStyle = bgBase; x.fillRect(0, 0, 1, 1);
        x.fillStyle = col; x.fillRect(0, 0, 1, 1);
        return [...x.getImageData(0, 0, 1, 1).data.slice(0, 3)];
      };
      const lum = ([r,g,b]) => [r,g,b].map(v => { v /= 255; return v <= 0.03928 ? v/12.92 : Math.pow((v+0.055)/1.055, 2.4); }).reduce((a,v,i) => a + v*[0.2126,0.7152,0.0722][i], 0);
      const ratio = (a, b) => { const la = lum(a), lb = lum(b); return (Math.max(la,lb)+0.05)/(Math.min(la,lb)+0.05); };
      const out = [];
      const ageEl = document.querySelector('button[data-sidebar-row="group:active:g-need-col"] [data-t3x="group-age"]');
      for (const th of themes) {
        document.documentElement.className = th.cls;
        for (const [k, v] of Object.entries(th.vars)) document.documentElement.style.setProperty(k, v);
        const bg = rgb(th.vars["--sidebar"], th.vars["--sidebar"]);
        const fg = rgb(th.vars["--sidebar"], getComputedStyle(ageEl).color);
        out.push({ name: th.name, ratio: +ratio(fg, bg).toFixed(2) });
      }
      const widths = {};
      for (const w of [140, 156, 208, 268]) {
        document.getElementById("vp").style.width = w + "px";
        const li = ageEl.closest("li");
        widths[w] = li.scrollWidth <= li.clientWidth + 1;
      }
      return { themes: out, widths, tabular: getComputedStyle(ageEl).fontVariantNumeric };
    })(${JSON.stringify(themes)})`);
    for (const t of visualAudit.themes) {
      assert.ok(t.ratio >= 4.5, `${t.name}: group-age contrast ${t.ratio} < 4.5`);
    }
    assert.deepEqual(visualAudit.widths, { 140: true, 156: true, 208: true, 268: true }, "No overflow across narrow & wide widths");
    assert.match(visualAudit.tabular, /tabular-nums/);

    // 5. Result Groups OFF + foldOlder ON: fresh group interleaves, stale group folds atomically under Older, open stale group stays out!
    await ev(`(() => {
      window.__GS__.buildScenario("ungrouped-older");
      const s = JSON.parse(localStorage.getItem("t3x:settings:v1"));
      window.dispatchEvent(new StorageEvent("storage", { key: "t3x:settings:v1", newValue: JSON.stringify({ ...s, resultGroups: false, foldOlder: true, olderOpen: false, olderAfter: "2d" }) }));
      return 1;
    })()`);
    await new Promise((r) => setTimeout(r, 150));
    await frames();
    const s2 = await ev(`(() => {
      const ul = document.getElementById("list");
      const visual = [...ul.children]
        .map((el, i) => ({ el, i, ord: Number(el.style.order || 0) }))
        .sort((a, b) => (a.ord - b.ord) || (a.i - b.i))
        .map((x) => {
          const el = x.el;
          if (el.getAttribute("data-t3x") === "older") return "OLDER:" + el.querySelector(".t3x-older-count")?.textContent;
          const row = el.querySelector("[data-sidebar-row]");
          return row ? row.getAttribute("data-sidebar-row") + (el.hasAttribute("data-t3x-older") ? ":old" : "") : null;
        }).filter(Boolean);
      const staleHdrHidden = getComputedStyle(document.querySelector('button[data-sidebar-row="group:active:g-stale"]').closest("li")).display === "none";
      const staleM1Hidden = getComputedStyle(document.querySelector('[data-thread-item="env:sg-1"]')).display === "none";
      const staleNeedVisible = getComputedStyle(document.querySelector('button[data-sidebar-row="group:active:g-stale-need"]').closest("li")).display !== "none";
      const staleNeedHasOlder = document.querySelector('button[data-sidebar-row="group:active:g-stale-need"]').closest("li").hasAttribute("data-t3x-older");
      const openStaleVisible = getComputedStyle(document.querySelector('button[data-sidebar-row="group:active:g-stale-open"]').closest("li")).display !== "none";
      return { visual, staleHdrHidden, staleM1Hidden, staleNeedVisible, staleNeedHasOlder, openStaleVisible };
    })()`);
    const v2 = s2.visual;
    assert.equal(v2[0], "group:active:g-dragged", `Manually dragged activeOrderKey group stays at slot 0: ${JSON.stringify(v2)}`);
    assert.ok(v2.indexOf("env:act-1") < v2.indexOf("group:active:g-fresh") && v2.indexOf("group:active:g-fresh") < v2.indexOf("env:act-2"),
      `Ungrouped Active fresh group order wrong: ${JSON.stringify(v2)}`);
    assert.ok(v2.includes("OLDER:4"), `Older header should count act-3 + 2 stale group threads + act-4 = 4: ${JSON.stringify(v2)}`);
    assert.ok(v2.indexOf("OLDER:4") < v2.indexOf("env:act-3:old") && v2.indexOf("env:act-3:old") < v2.indexOf("group:active:g-stale:old") && v2.indexOf("group:active:g-stale:old") < v2.indexOf("env:act-4:old"),
      `Stale group should sort between act-3 (3d) and act-4 (7d) inside Older: ${JSON.stringify(v2)}`);
    assert.equal(s2.staleHdrHidden, true, "Stale group header hides atomically when Older is folded");
    assert.equal(s2.staleM1Hidden, true, "Stale group members hide atomically when Older is folded");
    assert.equal(s2.staleNeedVisible, true, "Stale collapsed group with /needs ask MUST NOT fold under Older");
    assert.equal(s2.staleNeedHasOlder, false, "Stale collapsed group with /needs ask does not get data-t3x-older");
    assert.equal(s2.openStaleVisible, true, "Stale group containing the open thread stays visible outside Older");

    // 6. Toggle Settings switch "Sort thread groups with threads" OFF -> groups snap back to top and header ages vanish!
    await ev(`window.__T3X_PICK_TEST__.openPanel(document.getElementById("anchor")), 1`);
    await frames();
    await ev(`(() => { const d = document.querySelector(".t3x-more"); if (d && !d.open) d.querySelector("summary").click(); return 1; })()`);
    await frames();
    const swText = await ev(`document.querySelector('[data-focus="sw-sortGroupsWithThreads"]')?.textContent || null`);
    assert.equal(swText, "Sort thread groups with threads");
    await ev(`document.querySelector('[data-focus="sw-sortGroupsWithThreads"]').click(), 1`);
    await frames();
    await frames();
    const afterOff = await ev(`({
      attr: document.documentElement.hasAttribute("data-t3x-sort-groups"),
      rgList: document.getElementById("list").hasAttribute("data-t3x-rg-list"),
      ages: document.querySelectorAll('[data-t3x="group-age"]').length,
    })`);
    assert.deepEqual(afterOff, { attr: false, rgList: false, ages: 0 });

    // 7. Collapsed group holding the ONLY named Result Group status + switch OFF preserves Cmd/Shift & unreordered Snoozed Wake sweep!
    await ev(`(() => {
      window.__GS__.buildScenario("collapsed-only-rg");
      const s = JSON.parse(localStorage.getItem("t3x:settings:v1"));
      window.dispatchEvent(new StorageEvent("storage", { key: "t3x:settings:v1", newValue: JSON.stringify({ ...s, resultGroups: true, foldOlder: true, olderOpen: false, olderAfter: "2d", sortGroupsWithThreads: false }) }));
      return 1;
    })()`);
    await new Promise((r) => setTimeout(r, 150));
    await frames();
    const s3 = await ev(`(() => {
      const ul = document.getElementById("list");
      const olderEl = ul.querySelector('li[data-t3x="older"]');
      const olderHidden = !olderEl || olderEl.hidden;
      const anyOlderMarked = ul.querySelectorAll("li[data-t3x-older]").length;
      const rgActive = ul.hasAttribute("data-t3x-rg-active");
      const needsHdrVisible = Boolean(ul.querySelector('[data-t3x="rg-hdr-needs-input"]:not([hidden])'));

      // With sortGroupsWithThreads OFF: neither Cmd-click nor Shift-click resets order or hides Result Group headers!
      const act3Li = document.querySelector('[data-thread-item="env:act-3"]');
      const ordBefore = getComputedStyle(act3Li).order;
      act3Li.dispatchEvent(new MouseEvent("click", { bubbles: true, metaKey: true }));
      const ordCmd = getComputedStyle(act3Li).order;
      const hdrCmd = getComputedStyle(document.querySelector('[data-t3x="rg-hdr-needs-input"]')).display;
      act3Li.dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));
      const ordShift = getComputedStyle(act3Li).order;
      const hdrShift = getComputedStyle(document.querySelector('[data-t3x="rg-hdr-needs-input"]')).display;
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));

      // Per-section sweep guard: Snoozed has NO reordered rows, so Wake thread now pointerdown MUST reach #vp!
      window.__SWEEP__.pointerDownReachedRoot = 0;
      const wakeBtn = document.querySelector('[data-thread-item="env:sn-1"] button[aria-label="Wake thread now"]');
      wakeBtn.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true }));
      const snoozedPointerDownReached = window.__SWEEP__.pointerDownReachedRoot;
      return { olderHidden, anyOlderMarked, rgActive, needsHdrVisible, ordBefore, ordCmd, hdrCmd, ordShift, hdrShift, snoozedPointerDownReached };
    })()`);
    assert.equal(s3.rgActive, true, "Collapsed group alone activates Result Groups");
    assert.equal(s3.needsHdrVisible, true, "Needs input header visible from collapsed group");
    assert.equal(s3.olderHidden, true, "Older stays hidden when collapsed group activates Result Groups");
    assert.equal(s3.anyOlderMarked, 0, "Zero Other rows folded under Older while Result Groups is active");
    assert.equal(s3.ordCmd, s3.ordBefore, "Switch OFF: Cmd-click does not reshuffle Result Groups");
    assert.notEqual(s3.hdrCmd, "none", "Switch OFF: Cmd-click keeps Result Group headers");
    assert.equal(s3.ordShift, s3.ordBefore, "Switch OFF: Shift-click does not reshuffle Result Groups");
    assert.notEqual(s3.hdrShift, "none", "Switch OFF: Shift-click keeps Result Group headers");
    assert.equal(s3.snoozedPointerDownReached, 1, "Unreordered Snoozed Wake sweep stays live");

    // 8. Clean teardown
    await ev(`window.t3xTeardown(); 1`);
    const leftover = await ev(`({
      ages: document.querySelectorAll('[data-t3x="group-age"]').length,
      reordered: document.querySelectorAll('[data-t3x-rg-reordered]').length,
      grpReordered: document.querySelectorAll('[data-t3x-group-reordered]').length,
      secReordered: document.querySelectorAll('[data-t3x-sec-reordered]').length,
      sortAttr: document.documentElement.hasAttribute("data-t3x-sort-groups"),
      rangeSelAttr: document.documentElement.hasAttribute("data-t3x-range-selecting"),
    })`);
    assert.deepEqual(leftover, { ages: 0, reordered: 0, grpReordered: 0, secReordered: 0, sortAttr: false, rangeSelAttr: false });
  } finally {
    clearTimeout(timer);
    try { ws?.close(); } catch {}
    try { chrome.kill("SIGKILL"); } catch {}
    await waitForExit(chrome);
    server.closeAllConnections?.();
    server.close();
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});
