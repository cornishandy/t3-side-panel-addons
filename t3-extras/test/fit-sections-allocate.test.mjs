// Focused equivalence & scaling checks for fitSectionsPlan's optimized allocate closure.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const src = fs.readFileSync(new URL("../public/extras.js", import.meta.url), "utf8");
const sandbox = { window: { __T3X_TEST__: {} } };
vm.runInNewContext(src, sandbox);
const C = sandbox.window.__T3X_TEST__.core;
const plain = (v) => JSON.parse(JSON.stringify(v));

const REF_PRIMARY = Object.freeze(["active", "working", "pinned", "older", "needs-input", "dont-settle", "read-first", "other"]);
const REF_SECONDARY = Object.freeze(["snoozed", "settled"]);

// Verbatim baseline reference of fitSectionsPlan prior to the allocate optimization.
function referenceFitSectionsPlan(sections, availableHeight, opts = {}) {
  const list = Array.isArray(sections) ? sections : [];
  const foldH = Number.isFinite(opts.foldHeight) && opts.foldHeight > 0 ? opts.foldHeight : 29;
  const primaryOrder = Array.isArray(opts.primaryOrder) && opts.primaryOrder.length ? opts.primaryOrder : REF_PRIMARY;
  const out = Object.create(null);
  const blank = (n) => ({
    folded: Array(n).fill(false),
    hiddenCount: 0,
    displayHidden: 0,
    showToggle: false,
    toggleAfterIndex: -1,
    toggleMode: null,
    overridesShelfToggle: false,
    hideNativeMore: false,
  });
  if (!Number.isFinite(availableHeight)) {
    for (const s of list) out[s.id] = blank(Array.isArray(s.items) ? s.items.length : 0);
    return { naturalFit: true, sections: out };
  }
  const prepared = list.map((s) => {
    const items = Array.isArray(s.items) ? s.items : [];
    const heights = [];
    const prot = [];
    let totalItemH = 0;
    for (let i = 0; i < items.length; i++) {
      const h = Number.isFinite(items[i]?.height) && items[i].height > 0 ? items[i].height : 36;
      heights.push(h);
      prot.push(Boolean(items[i]?.protected));
      totalItemH += h;
    }
    const extraHidden = Number.isInteger(s.extraHidden) && s.extraHidden > 0 ? s.extraHidden : 0;
    const shelfToggleH = extraHidden > 0 && Number.isFinite(s.shelfToggleH) && s.shelfToggleH > 0 ? s.shelfToggleH : 0;
    const nativeMoreH = Number.isFinite(s.nativeMoreH) && s.nativeMoreH > 0 ? s.nativeMoreH : 0;
    const unexpandedFooterH = shelfToggleH + nativeMoreH;
    return {
      id: s.id,
      items,
      heights,
      prot,
      totalItemH,
      extraHidden,
      shelfToggleH,
      nativeMoreH,
      unexpandedFooterH,
      expanded: Boolean(s.expanded),
      anchorIndex: Number.isInteger(s.anchorIndex) ? s.anchorIndex : -1,
      tookShelf: Boolean(s.tookShelf),
      userExpandedShelf: Boolean(s.userExpandedShelf),
    };
  });
  const naturalTotal = prepared.reduce((sum, s) => sum + s.totalItemH + s.unexpandedFooterH, 0);
  if (naturalTotal <= availableHeight) {
    for (const s of prepared) out[s.id] = blank(s.items.length);
    return { naturalFit: true, sections: out };
  }
  const byId = Object.create(null);
  for (const s of prepared) byId[s.id] = s;

  const allocate = (outProt) => {
    const cut = Object.create(null);
    let used = 0;
    const hiddenRemaining = (s, k) => {
      const pset = outProt?.[s.id];
      let count = 0;
      for (let i = k; i < s.items.length; i++) if (!pset?.has(i)) count++;
      return count;
    };
    for (const s of prepared) {
      const minCut = s.items.length > 0 ? 1 : 0;
      cut[s.id] = minCut;
      if (minCut) used += s.heights[0];
      const pset = outProt?.[s.id];
      if (pset) for (const idx of pset) if (idx >= minCut) used += s.heights[idx];
      if (hiddenRemaining(s, minCut) > 0) used += foldH;
      else used += s.unexpandedFooterH;
    }
    let rem = Math.max(0, availableHeight - used);
    const costOfNext = (s) => {
      const k = cut[s.id];
      if (k >= s.items.length) return Infinity;
      const pset = outProt?.[s.id];
      const rowCost = pset?.has(k) ? 0 : s.heights[k];
      const hadHidden = hiddenRemaining(s, k) > 0;
      const willHaveHidden = hiddenRemaining(s, k + 1) > 0;
      const toggleDelta = hadHidden && !willHaveHidden ? (s.unexpandedFooterH - foldH) : 0;
      return Math.max(0, rowCost + toggleDelta);
    };
    const tryGrow = (s) => {
      if (!s) return false;
      const c = costOfNext(s);
      if (c <= rem) {
        cut[s.id]++;
        rem -= c;
        return true;
      }
      return false;
    };
    const work = byId.working;
    if (work) {
      const target = Math.min(3, work.items.length);
      const visWork = () => {
        const pset = outProt?.working;
        let extra = 0;
        if (pset) for (const idx of pset) if (idx >= cut.working) extra++;
        return cut.working + extra;
      };
      while (visWork() < target && tryGrow(work)) { /* grow working */ }
    }
    let progressed = true;
    while (progressed) {
      progressed = false;
      for (const id of primaryOrder) if (tryGrow(byId[id])) progressed = true;
    }
    progressed = true;
    while (progressed) {
      progressed = false;
      for (const id of REF_SECONDARY) if (tryGrow(byId[id])) progressed = true;
    }
    return cut;
  };

  let cut = allocate(null);
  let outProt = null;
  for (const s of prepared) {
    if (s.expanded || s.userExpandedShelf) continue;
    for (let i = cut[s.id]; i < s.items.length; i++) {
      if (s.prot[i]) {
        outProt ??= Object.create(null);
        (outProt[s.id] ??= new Set()).add(i);
      }
    }
  }
  if (outProt) {
    cut = allocate(outProt);
    let added = false;
    for (const s of prepared) {
      if (s.expanded || s.userExpandedShelf) continue;
      for (let i = cut[s.id]; i < s.items.length; i++) {
        if (s.prot[i] && !outProt[s.id]?.has(i)) {
          (outProt[s.id] ??= new Set()).add(i);
          added = true;
        }
      }
    }
    if (added) cut = allocate(outProt);
  }

  for (const s of prepared) {
    const n = s.items.length;
    const folded = Array(n).fill(false);
    const hiddenIndices = [];
    for (let i = cut[s.id]; i < n; i++) {
      if (!s.expanded && !s.userExpandedShelf && s.prot[i]) continue;
      hiddenIndices.push(i);
    }
    if (!hiddenIndices.length) {
      out[s.id] = blank(n);
      continue;
    }
    if (s.userExpandedShelf) {
      out[s.id] = blank(n);
      continue;
    }
    const defaultAnchor = Math.max(0, hiddenIndices[0] - 1);
    if (s.expanded) {
      const toggleAfterIndex = s.anchorIndex >= 0 && s.anchorIndex < n ? s.anchorIndex : defaultAnchor;
      out[s.id] = {
        folded,
        hiddenCount: 0,
        displayHidden: 0,
        showToggle: true,
        toggleAfterIndex,
        toggleMode: "fewer",
        overridesShelfToggle: s.tookShelf,
        hideNativeMore: false,
      };
      continue;
    }
    for (const idx of hiddenIndices) folded[idx] = true;
    const hiddenCount = hiddenIndices.length;
    const isShelf = s.id === "snoozed" || s.id === "settled";
    out[s.id] = {
      folded,
      hiddenCount,
      displayHidden: hiddenCount + s.extraHidden,
      showToggle: true,
      toggleAfterIndex: defaultAnchor,
      toggleMode: "more",
      overridesShelfToggle: isShelf,
      hideNativeMore: s.id === "settled",
    };
  }
  return { naturalFit: false, sections: out };
}

const mkRows = (heights, prot = []) =>
  heights.map((height, i) => ({ height, protected: prot.includes(i) }));

function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

test("fitSectionsPlan matches baseline across targeted allocation edge cases", () => {
  const cases = [
    // Empty, non-finite, zero, and negative heights
    { name: "empty negative", sections: [], h: -10, opts: {} },
    { name: "empty NaN", sections: [], h: NaN, opts: {} },
    { name: "non-finite height", sections: [{ id: "active", items: mkRows([36, 36]) }], h: Infinity, opts: {} },

    // Zero-cost last hidden row (rowHeight <= foldH, unexpandedFooterH = 0) when rem = 0
    {
      name: "zero-cost last row when rem is 0",
      sections: [
        { id: "active", items: mkRows([36, 20]) },
        { id: "working", items: mkRows([36, 20, 40, 40]) },
        { id: "settled", items: mkRows([30, 18]) },
      ],
      h: 0,
      opts: { foldHeight: 29 },
    },

    // Positive toggleDelta (unexpandedFooterH > foldH)
    {
      name: "positive toggleDelta from shelfToggleH + nativeMoreH",
      sections: [
        { id: "active", items: mkRows([36, 36, 36]) },
        { id: "settled", items: mkRows([30, 30, 30]), extraHidden: 4, shelfToggleH: 28, nativeMoreH: 28 },
      ],
      h: 220,
      opts: { foldHeight: 29 },
    },

    // Working Phase 1 with protected rows at index 1, [1, 4], [1, 2, 3, 4], and tail
    {
      name: "working protected index 1 steps past at zero cost",
      sections: [
        { id: "working", items: mkRows([36, 36, 36, 36, 36], [1]) },
        { id: "active", items: mkRows([36, 36, 36, 36, 36, 36]) },
      ],
      h: 230,
      opts: { foldHeight: 29 },
    },
    {
      name: "working already has 3 visible via protected rows",
      sections: [
        { id: "working", items: mkRows([36, 36, 36, 36, 36], [1, 4]) },
        { id: "active", items: mkRows([36, 36, 36, 36, 36, 36]) },
      ],
      h: 250,
      opts: { foldHeight: 29 },
    },
    {
      name: "working all tail rows protected",
      sections: [
        { id: "working", items: mkRows([36, 36, 36, 36], [1, 2, 3]) },
        { id: "active", items: mkRows([36, 36, 36, 36, 36]) },
      ],
      h: 200,
      opts: { foldHeight: 29 },
    },

    // Pass 3 cascade: pass 2 shrinks cut and exposes another protected row
    {
      name: "pass 3 protected cascade",
      sections: [
        { id: "active", items: mkRows([36, 36, 36, 36, 36, 36, 36], [2, 6]) },
        { id: "working", items: mkRows([36, 36, 36, 36, 36], [2, 4]) },
        { id: "snoozed", items: mkRows([30, 30, 30, 30], [1, 3]) },
      ],
      h: 320,
      opts: { foldHeight: 28 },
    },

    // Duplicate IDs and missing IDs in primaryOrder, plus unlisted section ID
    {
      name: "duplicate and missing primaryOrder entries",
      sections: [
        { id: "active", items: mkRows([36, 36, 36, 36, 36, 36]) },
        { id: "working", items: mkRows([36, 36, 36, 36]) },
        { id: "custom-unlisted", items: mkRows([36, 36, 36]) },
        { id: "empty-sec", items: [], extraHidden: 3, shelfToggleH: 24, nativeMoreH: 18 },
      ],
      h: 350,
      opts: { foldHeight: 29, primaryOrder: ["missing", "active", "working", "active", "empty-sec"] },
    },

    // Fractional heights and foldHeight
    {
      name: "fractional heights and foldHeight",
      sections: [
        { id: "needs-input", items: mkRows([35.3, 35.7, 36.1, 34.9], [3]) },
        { id: "working", items: mkRows([36.5, 36.5, 36.5, 36.5], [2]) },
        { id: "settled", items: mkRows([29.2, 29.8, 30.4], [2]), extraHidden: 2, shelfToggleH: 27.5 },
      ],
      h: 268.4,
      opts: { foldHeight: 28.7 },
    },

    // Expanded & userExpandedShelf mixed with protected rows
    {
      name: "expanded and userExpandedShelf with protected rows",
      sections: [
        { id: "active", items: mkRows([36, 36, 36, 36, 36], [3]), expanded: true, anchorIndex: 2 },
        { id: "working", items: mkRows([36, 36, 36, 36], [2]) },
        { id: "settled", items: mkRows([30, 30, 30, 30], [2]), userExpandedShelf: true },
      ],
      h: 260,
      opts: { foldHeight: 29 },
    },
  ];

  for (const tc of cases) {
    const actual = plain(C.fitSectionsPlan(tc.sections, tc.h, tc.opts));
    const expected = plain(referenceFitSectionsPlan(tc.sections, tc.h, tc.opts));
    assert.deepEqual(actual, expected, `mismatch in case: ${tc.name}`);
  }
});

test("fitSectionsPlan matches baseline across 500 seeded randomized scenarios", () => {
  const rng = makeRng(0x5eedf17);
  const allIds = [...REF_PRIMARY, ...REF_SECONDARY, "unlisted"];

  for (let trial = 0; trial < 500; trial++) {
    const sections = [];
    const secCount = 1 + Math.floor(rng() * 8);
    const chosen = new Set();
    for (let i = 0; i < secCount; i++) {
      const id = allIds[Math.floor(rng() * allIds.length)];
      if (chosen.has(id)) continue;
      chosen.add(id);

      const n = Math.floor(rng() * 35);
      const protProb = rng() < 0.45 ? 0 : rng() * 0.6;
      const items = [];
      for (let j = 0; j < n; j++) {
        const baseH = 12 + rng() * 52;
        const height = rng() < 0.25 ? Math.round(baseH * 10) / 10 : Math.round(baseH);
        items.push({ height, protected: rng() < protProb });
      }
      const extraHidden = rng() < 0.25 ? 1 + Math.floor(rng() * 10) : 0;
      const shelfToggleH = extraHidden > 0 && rng() < 0.7 ? 20 + Math.floor(rng() * 20) : 0;
      const nativeMoreH = rng() < 0.25 ? 18 + Math.floor(rng() * 22) : 0;
      const expanded = rng() < 0.15;
      const anchorIndex = expanded && rng() < 0.5 ? Math.floor(rng() * Math.max(1, n)) : -1;
      const tookShelf = expanded && rng() < 0.3;
      const userExpandedShelf = !expanded && (id === "snoozed" || id === "settled") && rng() < 0.2;

      sections.push({
        id,
        items,
        extraHidden,
        shelfToggleH,
        nativeMoreH,
        expanded,
        anchorIndex,
        tookShelf,
        userExpandedShelf,
      });
    }

    const totalEst = sections.reduce((sum, s) => sum + s.items.reduce((a, b) => a + b.height, 0), 0);
    const availHeight = rng() < 0.08
      ? -20 + rng() * 40
      : Math.round((rng() * 1.15) * totalEst * 10) / 10;
    const foldHeight = 16 + Math.round(rng() * 24 * 10) / 10;
    const opts = { foldHeight };
    if (rng() < 0.35) {
      const customOrder = [];
      const orderLen = 1 + Math.floor(rng() * 7);
      for (let i = 0; i < orderLen; i++) {
        customOrder.push(allIds[Math.floor(rng() * allIds.length)]);
      }
      opts.primaryOrder = customOrder;
    }

    const actual = plain(C.fitSectionsPlan(sections, availHeight, opts));
    const expected = plain(referenceFitSectionsPlan(sections, availHeight, opts));
    assert.deepEqual(actual, expected, `mismatch at randomized trial ${trial}`);
  }
});

test("fitSectionsPlan stays fast and accurate on large sections (no O(n^2) blowup)", () => {
  const n = 5000;
  const activeItems = Array.from({ length: n }, (_, i) => ({
    height: 36,
    protected: i === n - 5,
  }));
  const settledItems = Array.from({ length: n }, () => ({ height: 30, protected: false }));
  const sections = [
    { id: "working", items: Array.from({ length: 4 }, () => ({ height: 36, protected: false })) },
    { id: "active", items: activeItems },
    { id: "settled", items: settledItems },
  ];
  // Fits working (4) + ~2500 active rows + protected row at n-5 + fold controls.
  const availableHeight = 4 * 36 + 2500 * 36 + 36 + 29 + 30 + 29;

  const t0 = performance.now();
  const plan = plain(C.fitSectionsPlan(sections, availableHeight, { foldHeight: 29 }));
  const elapsedMs = performance.now() - t0;

  assert.equal(plan.naturalFit, false);
  assert.equal(plan.sections.working.hiddenCount, 0);
  assert.equal(plan.sections.active.folded[0], false);
  assert.equal(plan.sections.active.folded[n - 5], false, "protected tail row stays visible");
  assert.equal(plan.sections.active.hiddenCount, n - 2501);
  assert.equal(plan.sections.active.toggleAfterIndex, 2499);
  assert.equal(plan.sections.settled.hiddenCount, n - 1);
  assert.ok(elapsedMs < 500, `expected linear-time allocation well under 500ms, took ${elapsedMs.toFixed(1)}ms`);
});
