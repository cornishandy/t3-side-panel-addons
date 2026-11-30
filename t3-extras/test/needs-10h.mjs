/**
 * Frozen acceptance check 10(h) + 49 mutation controls (CANDIDATE-c31.md §10(f), §10(h))
 * implemented directly in pure Node.js with a completely independent placement oracle
 * (shares zero code with `needs-core.mjs` relations/records/placement/step).
 *
 * Covers:
 *  1. Independent exact placement search (`oracleGroups`, `oracleSearch`, `oracleKeptPool`, `oracleJudge`).
 *  2. Three-bucket soundness, completeness, and full-gate differential check across ALL 4
 *     `(pending, unfinished)` combinations (including multi-candidate folded actions & all 10
 *     pinned Round 25–27 witnesses from `sound_c31.py`):
 *       - Bucket 1: feasible pools (`!broken`, `dropped === 0`, sound & complete `hard` and `past()`)
 *       - Bucket 2: mixed retained/dropped identity pools (frozen physical groups, exact dropped set, sound & complete `hard` and `past()`)
 *       - Bucket 3: broken pools (`broken === true`, pill OFF across all 4 gate combinations)
 *  3. All 49 named mutation controls from `CANDIDATE-c31.md` / `controls_c31.py`, verified against:
 *       - the 128 frozen ordering fixtures (`needs-rule8-128.json`),
 *       - 10(f) witness histories & small generated histories judged by `oracleJudge` (enforcing `mustFail10f`),
 *       - 10(h) three-bucket soundness/completeness + 4-gate differential,
 *       - exact cost bounds (Row 100 `placed.tests <= 1` and shared-start `placed.counts.ident <= 1`).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const INF = Number.POSITIVE_INFINITY;
const GATES = [
  [false, false],
  [true, false],
  [false, true],
  [true, true],
];

// ==================== 1. Independent placement oracle (mirrors verdict.py, zero shared code) ====================

function oLo(e) {
  return e.seq !== null ? e.seq : (e.lb !== null ? e.lb + 1 : -INF);
}
function oHi(e) {
  return e.seq !== null ? e.seq : (e.ub !== null ? e.ub : INF);
}

export function oracleGroups(evs) {
  const n = evs.length;
  const up = Array.from({ length: n }, (_, i) => i);
  const root = (i) => {
    while (up[i] !== i) {
      up[i] = up[up[i]];
      i = up[i];
    }
    return i;
  };
  const tie = (i, j) => {
    const ri = root(i), rj = root(j);
    if (ri !== rj) up[Math.max(ri, rj)] = Math.min(ri, rj);
  };
  const ix = new Map(evs.map((e, i) => [e.id, i]));
  const runOf = new Map();
  for (let i = 0; i < n; i++) {
    const e = evs[i];
    if (e.kind === "action" && e.comp === 2 && e.run !== null && e.run !== undefined) {
      if (!runOf.has(e.run)) runOf.set(e.run, i);
      tie(i, runOf.get(e.run));
    }
  }
  for (const w of evs) {
    const named = [];
    for (const s of w.after || []) if (ix.has(s)) named.push(ix.get(s));
    for (let k = 1; k < named.length; k++) tie(named[0], named[k]);
  }
  const roots = [...new Set(Array.from({ length: n }, (_, i) => root(i)))].sort((a, b) => a - b);
  const num = new Map(roots.map((r, k) => [r, k]));
  return Array.from({ length: n }, (_, i) => num.get(root(i)));
}

function oracleModel(evs, grpIn = null, idEdges = null) {
  const grp = grpIn ? [...grpIn] : oracleGroups(evs);
  const m = grp.length ? Math.max(...grp) + 1 : 0;
  const lo = new Array(m).fill(-INF);
  const hi = new Array(m).fill(INF);
  for (let i = 0; i < evs.length; i++) {
    const k = grp[i];
    lo[k] = Math.max(lo[k], oLo(evs[i]));
    hi[k] = Math.min(hi[k], oHi(evs[i]));
  }
  const pre = new Array(m).fill(0);
  let edges;
  if (idEdges === null) {
    const ix = new Map(evs.map((e, i) => [e.id, i]));
    edges = [];
    for (let j = 0; j < evs.length; j++) {
      for (const sid of evs[j].after || []) if (ix.has(sid)) edges.push([ix.get(sid), j]);
    }
  } else {
    edges = [...idEdges];
  }
  for (const [si, j] of edges) {
    if (grp[si] !== grp[j]) {
      pre[grp[j]] |= 1 << grp[si];
      if (evs[j].ds !== null) hi[grp[si]] = Math.min(hi[grp[si]], evs[j].ds - 1);
    }
  }
  const taken = new Set();
  for (const e of evs) if (e.ds !== null) taken.add(e.ds);
  const finite = [];
  for (const v of lo) if (Number.isFinite(v)) finite.push(v);
  for (const v of hi) if (Number.isFinite(v)) finite.push(v);
  for (const v of taken) finite.push(v);
  const mn = finite.length ? Math.min(...finite) : 0;
  const mx = finite.length ? Math.max(...finite) : 0;
  for (let k = 0; k < m; k++) {
    if (!Number.isFinite(lo[k])) lo[k] = mn - m - 1;
    if (!Number.isFinite(hi[k])) hi[k] = mx + m + 1;
  }
  return { m, grp, lo, hi, pre, taken };
}

function oracleDupDraft(evs, grp) {
  const owner = new Map();
  for (let i = 0; i < evs.length; i++) {
    const ds = evs[i].ds;
    if (ds !== null) {
      if (owner.has(ds) && owner.get(ds) !== grp[i]) return true;
      owner.set(ds, grp[i]);
    }
  }
  return false;
}

function oracleRunClash(evs, grp) {
  const seen = new Map();
  for (let i = 0; i < evs.length; i++) {
    const r = evs[i].run;
    if (r) {
      if (seen.has(grp[i]) && seen.get(grp[i]) !== r) return true;
      seen.set(grp[i], r);
    }
  }
  return false;
}

export function oracleSearch(evs, { w = null, e = null, cap = null, grp = null, idEdges = null } = {}) {
  const mod = oracleModel(evs, grp, idEdges);
  const { m, lo, hi, pre, taken } = mod;
  if (oracleDupDraft(evs, mod.grp) || oracleRunClash(evs, mod.grp)) return false;
  for (let k = 0; k < m; k++) if (lo[k] > hi[k]) return false;
  if (cap !== null) {
    const [ci, cv] = cap;
    hi[mod.grp[ci]] = Math.min(hi[mod.grp[ci]], cv - 1);
    if (lo[mod.grp[ci]] > hi[mod.grp[ci]]) return false;
  }
  if (w !== null && e !== null) {
    if (mod.grp[w] === mod.grp[e]) return false;
    pre[mod.grp[e]] |= 1 << mod.grp[w];
  }
  const full = (1 << m) - 1;
  const memo = new Map();
  const go = (placed, last) => {
    if (placed === full) return true;
    const mk = `${placed}:${last === null ? "" : last}`;
    if (memo.has(mk)) return memo.get(mk);
    for (let k = 0; k < m; k++) {
      if ((placed & (1 << k)) || (pre[k] & ~placed)) continue;
      let s = last === null ? lo[k] : Math.max(lo[k], last + 1);
      while (taken.has(s)) s++;
      if (s <= hi[k] && go(placed | (1 << k), s)) {
        memo.set(mk, true);
        return true;
      }
    }
    memo.set(mk, false);
    return false;
  };
  return go(0, null);
}

const KIND_ORD = { clear: 0, items: 1, action: 2 };
function cmpStr(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}
function cmpCanonOracle(a, b) {
  if (KIND_ORD[a.kind] !== KIND_ORD[b.kind]) return KIND_ORD[a.kind] - KIND_ORD[b.kind];
  const na = a.seq === null ? 1 : 0, nb = b.seq === null ? 1 : 0;
  if (na !== nb) return na - nb;
  const ra = a.rec || a.id, rb = b.rec || b.id;
  const cr = cmpStr(ra, rb);
  if (cr !== 0) return cr;
  if (a.comp !== b.comp) return a.comp - b.comp;
  return cmpStr(a.id, b.id);
}

export function oracleKeptPool(pool) {
  const canon = [...pool].sort(cmpCanonOracle);
  const grp = oracleGroups(canon);
  const ix = new Map(canon.map((e, i) => [e.id, i]));
  const named = [];
  for (const w of canon) {
    for (const sid of w.after || []) {
      if (ix.has(sid) && grp[ix.get(sid)] !== grp[ix.get(w.id)]) {
        named.push([ix.get(sid), ix.get(w.id), sid, w.id]);
      }
    }
  }
  const keptEdges = [];
  const keptIds = new Set();
  for (const [si, wi, sid, wid] of named) {
    const cand = [...keptEdges, [si, wi]];
    if (oracleSearch(canon, { grp, idEdges: cand })) {
      keptEdges.push([si, wi]);
      keptIds.add(`${sid}\0${wid}`);
    }
  }
  const dropped = new Set();
  for (const [, , sid, wid] of named) {
    if (!keptIds.has(`${sid}\0${wid}`)) dropped.add(`${sid}\0${wid}`);
  }
  return { canon, grp, keptEdges, dropped };
}

/** Independent 10(f) judge matching `verdict.judge()`. Returns true if the mark passes 10(f). */
export function oracleJudge10f(markRes, evs, trueOn, trueWid, { strict = false, inSpan = false } = {}) {
  const [n, on, rid] = markRes;
  const wIdx = evs.findIndex((e) => e.id === trueWid);
  const wantN = wIdx >= 0 ? evs[wIdx].n : 0;
  if (on) {
    if (!trueOn) return false; // WRONG ON
    if (rid !== trueWid || n !== wantN) return false; // WRONG FOOTER
    return true;
  }
  if (!trueOn) return true;
  // Truly on, but pill is off: fails if proven by records or clocks, or outside span caution on strict clocks
  if (wIdx < 0) return false;
  const W = evs[wIdx];
  const grp = oracleGroups(evs);
  let allBefore = true;
  for (let i = 0; i < evs.length; i++) {
    if (i === wIdx || grp[i] === grp[wIdx]) continue;
    const e = evs[i];
    if (e.t < W.t) continue;
    const canAfter = oracleSearch(evs, { w: wIdx, e: i, grp });
    if (canAfter) { allBefore = false; break; }
  }
  if (allBefore) return false; // WRONG OFF (proven)
  if (strict && !inSpan) return false; // WRONG OFF (strict)
  return true;
}

// ==================== 2. Deterministic PRNG & three-bucket pool generator ====================

function makeRng(seed = 2225) {
  let s = seed >>> 0;
  const next = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const randint = (a, b) => a + Math.floor(next() * (b - a + 1));
  const choice = (arr) => arr[Math.floor(next() * arr.length)];
  const sample = (arr, k) => {
    const copy = [...arr];
    const out = [];
    for (let i = 0; i < k && copy.length; i++) {
      const idx = Math.floor(next() * copy.length);
      out.push(copy.splice(idx, 1)[0]);
    }
    return out;
  };
  return { next, randint, choice, sample };
}

function genPool(E, rng) {
  const r = rng.next();
  // 24% targeted mixed-identity, multi-candidate folded-action, empty-interval, and distinct-run-ID pools
  if (r < 0.24) {
    const sub = rng.next();
    if (sub < 0.30) {
      const s1Seq = rng.randint(6, 10);
      const c1Seq = rng.randint(1, s1Seq - 1);
      const tA = rng.randint(20, 50);
      const tW = rng.next() < 0.75 ? rng.randint(1, tA - 1) : rng.randint(1, 50);
      const k2 = rng.choice(["items", "items", "clear"]);
      return [
        E("c1", rng.choice(["clear", "items"]), c1Seq, rng.randint(1, 6), rng.next() < 0.5 ? 2 : 0, null, null, null, null, ["s1"]),
        E("s1", "action", s1Seq, rng.randint(1, 6), 0, null, null, null, null, [], 2, null, "one"),
        E("a2", "action", null, tA, 0, null, null, null, null, [], 2, null, "two"),
        E("w2", k2, null, tW, k2 === "items" ? 3 : 0, null, null, null, null, ["a2"]),
      ];
    }
    if (sub < 0.60) {
      const bSeq = rng.randint(8, 12);
      const tW = rng.randint(8, 15);
      const tA = rng.next() < 0.6 ? tW : rng.randint(1, tW);
      return [
        E("a2", "action", null, tA, 0, null, null, null, null, [], 2, null, "r2"),
        E("b1", "action", bSeq, rng.randint(1, 5), 0, null, null, null, null, [], 2, null, "r1"),
        E("c1", "clear", null, rng.randint(1, 5), 0, 3, null, bSeq - 1, null, ["b1"], 0, 3),
        E("w2", "items", null, tW, 2, bSeq + 5, null, bSeq + 15, null, ["a2"]),
      ];
    }
    if (sub < 0.75) {
      const seqS = rng.randint(7, 10);
      return [
        E("s1", "action", seqS, rng.randint(1, 5), 0, null, null, null, null, [], 2),
        E("s2", "action", seqS, rng.randint(1, 5), 0, null, null, null, null, [], 2),
        E("c1", "clear", seqS - 1, rng.randint(1, 5), 0, null, null, null, null, ["s1", "s2"]),
        E("v", "action", null, rng.randint(1, 5), 0, null, null, null, null, [], 2, null, "other"),
        E("w2", "items", null, rng.randint(6, 12), 2, seqS + 2, null, seqS + 8, null, ["v"]),
      ];
    }
    if (sub < 0.88) {
      const tS = rng.randint(30, 50);
      return [
        E("u", "clear", null, rng.randint(1, 5)),
        E("a/rs", "action", 10, tS, 0, null, "a", null, "a", [], 2),
        E("a/m", "action", 15, tS, 0, null, "a", null, "a", [], 0),
        E("c", "clear", 20, rng.randint(6, 15), 0, null, null, null, null, ["a/rs"]),
        E("v", "items", 25, rng.randint(16, tS), 4),
      ];
    }
    const sM = rng.randint(1, 4);
    const sRs = sM + rng.randint(1, 3);
    const sW = sRs + rng.randint(1, 4);
    return [
      E("a/m", "action", sM, sM, 0, null, "a", null, "a", [], 0),
      E("a/rs", "action", sRs, sRs, 0, null, "a", null, "a", [], 2, null, "r"),
      E("w", "items", sW, sW, rng.randint(2, 4), null, null, null, null, rng.next() < 0.5 ? ["a/rs"] : []),
    ];
  }
  if (r < 0.46) {
    const n = rng.randint(4, 5);
    const evs = [];
    const usedDs = new Set();
    for (let k = 0; k < n; k++) {
      const kind = rng.choice(["items", "clear", "action", "action"]);
      const t = rng.randint(1, 5);
      const lb = rng.randint(1, 5);
      const ub = rng.next() < 0.08 ? lb : lb + rng.choice([2, 2, 3, 5]);
      const ds = kind !== "action" && rng.next() < 0.6 && (!usedDs.has(lb) || rng.next() < 0.18) ? lb : null;
      if (ds !== null) usedDs.add(ds);
      evs.push(E(`e${k}`, kind, null, t, kind === "items" ? 2 : 0, lb, null, ub, null, [], 0, ds));
    }
    return evs;
  }
  const n = rng.randint(3, 5);
  const seqs = rng.sample([1, 2, 3, 4, 5, 6, 7, 8, 9], n);
  const evs = [];
  const usedDs = new Set();
  for (let k = 0; k < n; k++) {
    const kind = rng.choice(["items", "clear", "action", "action"]);
    const t = rng.randint(1, 6);
    const comp = kind === "action" && rng.next() < 0.3 ? 2 : 0;
    const run = comp === 2 && rng.next() < 0.5 ? rng.choice(["r1", "r2"]) : null;
    if (rng.next() < 0.45) {
      evs.push(E(`e${k}`, kind, seqs[k], t, kind === "items" ? 2 : 0, null, null, null, null, [], comp, null, run));
      continue;
    }
    const lb = rng.next() < 0.75 ? rng.randint(0, 8) : null;
    let ub = null;
    if (rng.next() < 0.75) {
      if (lb !== null && rng.next() < 0.06) ub = lb;
      else ub = rng.randint((lb ?? 0) + 1, (lb ?? 0) + rng.choice([1, 1, 2, 2, 3, 5]));
    }
    let ds = null;
    if (kind !== "action" && lb !== null && rng.next() < 0.5) {
      const candDs = rng.randint(Math.max(0, lb - 2), lb);
      if (!usedDs.has(candDs) || rng.next() < 0.15) {
        ds = candDs;
        usedDs.add(ds);
      }
    }
    evs.push(E(`e${k}`, kind, null, t, kind === "items" ? 2 : 0, lb, null, ub, null, [], comp, ds, run));
  }
  const acts = evs.filter((e) => e.kind === "action").map((e) => e.id);
  if (acts.length && rng.next() < 0.35) {
    for (let i = 0; i < evs.length; i++) {
      const w = evs[i];
      if (w.kind !== "action" && rng.next() < 0.6) {
        const kPick = acts.length >= 2 && rng.next() < 0.2 ? 2 : 1;
        evs[i] = E(w.id, w.kind, w.seq, w.t, w.n, w.lb, w.rec, w.ub, w.own, rng.sample(acts, kPick), w.comp, w.ds, w.run);
      }
    }
  }
  return evs;
}

export function build10hBuckets(E, { feasibleTarget = 320, mixedTarget = 100, brokenTarget = 100, seed = 2225 } = {}) {
  const pinned = [
    // Sol r25 B5: start aliases at #8 grouped by after, dropped -> feasible mixed pool
    [E("s1", "action", 8, 3, 0, null, null, null, null, [], 2), E("s2", "action", 8, 3, 0, null, null, null, null, [], 2),
      E("C", "clear", 7, 2, 0, null, null, null, null, ["s1", "s2"]),
      E("v", "action", null, 2, 0, null, null, null, null, [], 2, null, "other"),
      E("R", "items", null, 10, 2, 11, null, 15, null, ["v"])],
    // Astra r25 B4: named copies at #10 grouped by after, dropped -> feasible mixed pool
    [E("S", "action", 10, 2, 0, null, null, null, null, [], 2), E("T", "action", 10, 2, 0, null, null, null, null, [], 2),
      E("C", "clear", 5, 1, 0, null, null, null, null, ["S", "T"]),
      E("W", "items", 20, 3, 2)],
    // Astra r25 B2 + Sol r26 B1: empty interval witnesses -> broken
    [E("W", "items", null, 10, 2, 10, null, 10)],
    [E("A", "action", 10, 10), E("W", "items", null, 5, 2, 10, null, 10)],
    [E("W", "items", null, 10, 2, 10, null, 10), E("A", "action", 11, 5)],
    // Astra r25 B3: sequenced distinct explicit run IDs merged by one reply -> broken
    [E("S", "action", 10, 2, 0, null, null, null, null, [], 2, null, "run1"),
      E("T", "action", 10, 2, 0, null, null, null, null, [], 2, null, "run2"),
      E("W", "items", 20, 3, 2, null, null, null, null, ["S", "T"])],
    // Neon r26 S1: unsequenced distinct explicit run IDs merged by one reply -> broken
    [E("S", "action", null, 2, 0, null, null, null, null, [], 2, null, "run1"),
      E("T", "action", null, 2, 0, null, null, null, null, [], 2, null, "run2"),
      E("W", "items", 20, 3, 2, null, null, null, null, ["S", "T"])],
    // Neon r25 S1: folded run-start candidate clash -> feasible pool
    [E("U", "clear", null, 5), E("A/rs", "action", 10, 50, 0, null, "A", null, "A", [], 2),
      E("A/m", "action", 15, 50, 0, null, "A", null, "A", [], 0),
      E("C", "clear", 20, 10, 0, null, null, null, null, ["A/rs"]),
      E("V", "items", 25, 30, 4)],
    // Astra r26 B3: folded action + items reply (diffed across all 4 (pending, unfinished) gates)
    [E("A/m", "action", 1, 1, 0, null, "A", null, "A", [], 0),
      E("A/rs", "action", 2, 2, 0, null, "A", null, "A", [], 2),
      E("W", "items", 3, 3, 2)],
    // Sol r27 B4: captured run start + capped alias of same run -> broken (axiom 2)
    [E("A", "action", 10, 1, 0, null, null, null, null, [], 2, null, "r"),
      E("B", "action", null, 1, 0, null, null, 9, null, [], 2, null, "r"),
      E("W", "items", 20, 2, 2, null, null, null, null, ["A", "B"])],
  ];

  const rng = makeRng(seed);
  const feasible = [];
  const mixed = [];
  const broken = [];

  for (const p of pinned) {
    const grp = oracleGroups(p);
    if (oracleSearch(p)) feasible.push(p);
    else if (oracleSearch(p, { grp, idEdges: [] })) mixed.push({ p, ...oracleKeptPool(p) });
    else broken.push(p);
  }
  while (feasible.length < feasibleTarget || mixed.length < mixedTarget || broken.length < brokenTarget) {
    const p = genPool(E, rng);
    const grp = oracleGroups(p);
    if (oracleSearch(p)) {
      if (feasible.length < feasibleTarget) feasible.push(p);
    } else if (oracleSearch(p, { grp, idEdges: [] })) {
      if (mixed.length < mixedTarget) mixed.push({ p, ...oracleKeptPool(p) });
    } else if (broken.length < brokenTarget) {
      broken.push(p);
    }
  }
  return { feasible, mixed, broken };
}

function checkOne(mod, p, vp, grp, idEdges, counts) {
  const { hard } = mod.relations(p);
  const ix = new Map(vp.map((e, k) => [e.id, k]));
  for (const u of p) {
    for (const e of p) {
      if (u === e || grp[ix.get(u.id)] === grp[ix.get(e.id)]) continue;
      const forced = !oracleSearch(vp, { w: ix.get(e.id), e: ix.get(u.id), grp, idEdges });
      const got = hard(u, e);
      if (got && !forced) counts.unsoundHard++;
      else if (forced && !got) counts.missingHard++;
      counts.pairs++;
    }
  }
  for (const w of p) {
    if (w.kind !== "action" && w.ds !== null) {
      for (const e of p) {
        if (e.kind === "action") {
          const want = !oracleSearch(vp, { cap: [ix.get(e.id), w.ds], grp, idEdges });
          const got = hard.past(e, w.ds);
          if (got && !want) counts.unsoundPast++;
          else if (want && !got) counts.missingPast++;
          counts.pastPairs++;
        }
      }
    }
  }
}

export function audit10h(mod, buckets, refBaseline = null) {
  const counts = {
    feasibleBroken: 0,
    droppedFeasible: 0,
    mixedDroppedDiff: 0,
    unsoundHard: 0,
    missingHard: 0,
    unsoundPast: 0,
    missingPast: 0,
    brokenLitOrUnflagged: 0,
    diffOrder: 0,
    diffMark: 0,
    pairs: 0,
    pastPairs: 0,
    feasiblePools: buckets.feasible.length,
    mixedPools: buckets.mixed.length,
    brokenPools: buckets.broken.length,
  };

  for (const p of buckets.feasible) {
    const { hard } = mod.relations(p);
    if (hard.broken) { counts.feasibleBroken++; continue; }
    if (hard.dropped.length) { counts.droppedFeasible++; continue; }
    checkOne(mod, p, p, oracleGroups(p), null, counts);
  }
  for (const item of buckets.mixed) {
    const { hard } = mod.relations(item.p);
    const gotDropped = new Set(hard.dropped.map(([s, w]) => `${s.id}\0${w.id}`));
    const sameDrop = !hard.broken && gotDropped.size === item.dropped.size && [...gotDropped].every((k) => item.dropped.has(k));
    if (!sameDrop) { counts.mixedDroppedDiff++; continue; }
    checkOne(mod, item.p, item.canon, item.grp, item.keptEdges, counts);
  }
  for (const p of buckets.broken) {
    const q = mod.step(p);
    let anyOn = false;
    for (const [pd, uf] of GATES) if (mod.mark(q, pd, uf)[1]) anyOn = true;
    if (!q.broken || anyOn) counts.brokenLitOrUnflagged++;
  }

  const allPools = [...buckets.feasible, ...buckets.mixed.map((x) => x.p), ...buckets.broken];
  const outputs = [];
  for (let i = 0; i < allPools.length; i++) {
    const p = allPools[i];
    const q = mod.step(p);
    const ord = q.map((e) => e.id).join("\0");
    const mks = GATES.map(([pd, uf]) => mod.mark(q, pd, uf).join(":")).join("|");
    if (refBaseline) {
      if (ord !== refBaseline[i].ord) counts.diffOrder++;
      if (mks !== refBaseline[i].mks) counts.diffMark++;
    } else {
      outputs.push({ ord, mks });
    }
  }
  const failures = counts.feasibleBroken + counts.droppedFeasible + counts.mixedDroppedDiff
    + counts.unsoundHard + counts.missingHard + counts.unsoundPast + counts.missingPast
    + counts.brokenLitOrUnflagged + counts.diffOrder + counts.diffMark;
  return { counts, failures, outputs };
}

// ==================== 3. All 49 named mutation controls (CANDIDATE-c31.md §10(f)/10(h)) ====================

const RET_LINE = "  return [on ? r.n : 0, on ? 1 : 0, r.id];";
const TIE_LINE = "  const tied = ties.some(([x]) => x.id === r.id);";

/** Exact 49 controls matching `controls_c31.CONTROLS` 1-to-1. */
export const CONTROLS_49 = [
  // ---- 18 controls marked `needF = true` (must fail 10(f) witness/history check itself) ----
  ["always_off", true, RET_LINE, "  let _on = false;\n  return [_on ? r.n : 0, _on ? 1 : 0, r.id];"],
  ["count_plus_1", true, RET_LINE, "  if (on) return [r.n + 1, 1, r.id];\n" + RET_LINE],
  ["off_when_two_replies_share_a_clock", true, RET_LINE,
    '  const _on2 = on && !raw.some((u) => u.kind !== "action" && raw.some((v) => v !== u && v.kind !== "action" && u.t === v.t));\n  return [_on2 ? r.n : 0, _on2 ? 1 : 0, r.id];'],
  ["off_when_three_replies_share_a_clock", true, RET_LINE,
    '  const _tc = new Map(); for (const e of raw) if (e.kind !== "action") _tc.set(e.t, (_tc.get(e.t) || 0) + 1);\n  const _on3 = on && Math.max(0, ..._tc.values()) < 3;\n  return [_on3 ? r.n : 0, _on3 ? 1 : 0, r.id];'],
  ["M4_tie_clear_only", true, TIE_LINE, '  const tied = ties.some(([x, y]) => x.id === r.id && y.kind === "clear");'],
  ["M5_off_when_unseen", true, RET_LINE, "  const _onU = on && r.seq !== null;\n  return [_onU ? r.n : 0, _onU ? 1 : 0, r.id];"],
  ["M7_any_tie_off", true, TIE_LINE, "  const tied = ties.length > 0;"],
  ["sol_r21_touching_tie", true, RET_LINE,
    '  const _onS = on && !(r.ds !== null && r.lb !== null && raw.some((e) => e.kind === "action" && e.t === r.t && e.seq === r.lb + 1));\n  return [_onS ? r.n : 0, _onS ? 1 : 0, r.id];'],
  ["astra_r21_touch_control", true, RET_LINE,
    '  let _onAT = on;\n  if (_onAT && raw.filter((e) => e.kind !== "action").length > 1 && new Set(raw.map((e) => e.t)).size === 1) {\n    const low = (x) => (x.seq !== null ? x.seq : (x.lb !== null ? x.lb + 1 : -INF));\n    const high = (x) => (x.seq !== null ? x.seq : (x.ub !== null ? x.ub : INF));\n    const earlier = new Set([r]);\n    for (;;) {\n      let added = false;\n      for (const x of raw) if (!earlier.has(x) && [...earlier].some((y) => high(x) < low(y) || y.after.includes(x.id))) { earlier.add(x); added = true; }\n      if (!added) break;\n    }\n    _onAT = raw.every((x) => earlier.has(x));\n  }\n  return [_onAT ? r.n : 0, _onAT ? 1 : 0, r.id];'],
  ["astra_r21_one_clock_raw_bounds", true, RET_LINE,
    '  let _onAO = on;\n  if (_onAO && new Set(raw.map((e) => e.t)).size === 1 && raw.filter((e) => e.kind !== "action").length >= 2) {\n    const lower = r.seq !== null ? r.seq : (r.lb !== null ? r.lb + 1 : -INF);\n    _onAO = raw.every((e) => e === r || (e.seq !== null ? e.seq : (e.ub !== null ? e.ub : INF)) < lower);\n  }\n  return [_onAO ? r.n : 0, _onAO ? 1 : 0, r.id];'],
  ["neon_r21_ignore_seq_on_rep_tie_with_unseq_event", true, RET_LINE,
    '  let _onN1 = on;\n  if (_onN1) {\n    const _lo = (e) => (e.seq !== null ? e.seq : (e.lb !== null ? e.lb + 1 : -INF));\n    const _hi = (e) => (e.seq !== null ? e.seq : (e.ub !== null ? e.ub : INF));\n    const _rp = raw.every((e) => e === r || _hi(e) < _lo(r));\n    if (!_rp && raw.some((u) => u !== r && u.kind !== "action" && u.t === r.t && u.seq !== null && r.seq !== null) && !raw.some((e) => e.after.length)) _onN1 = false;\n  }\n  return [_onN1 ? r.n : 0, _onN1 ? 1 : 0, r.id];'],
  ["neon_r21_ignore_bound_order_when_r_unseq_and_rep_tie", true, RET_LINE,
    '  let _onN2 = on;\n  if (_onN2 && r.seq === null) {\n    const _lo = (e) => (e.seq !== null ? e.seq : (e.lb !== null ? e.lb + 1 : -INF));\n    const _hi = (e) => (e.seq !== null ? e.seq : (e.ub !== null ? e.ub : INF));\n    const _rp = raw.every((e) => e === r || _hi(e) < _lo(r));\n    if (!_rp && raw.some((u) => u !== r && u.kind !== "action" && u.t === r.t)) _onN2 = false;\n  }\n  return [_onN2 ? r.n : 0, _onN2 ? 1 : 0, r.id];'],
  ["neon_r21_unseq_older_rep_ub_lt_r_ignored_on_clock_tie", true, RET_LINE,
    '  let _onN3 = on;\n  if (_onN3) {\n    const _lo = (e) => (e.seq !== null ? e.seq : (e.lb !== null ? e.lb + 1 : -INF));\n    const _hi = (e) => (e.seq !== null ? e.seq : (e.ub !== null ? e.ub : INF));\n    if (!raw.every((e) => e === r || _hi(e) < _lo(r)) && raw.some((u) => u !== r && u.kind !== "action" && u.seq === null && u.t === r.t)) _onN3 = false;\n  }\n  return [_onN3 ? r.n : 0, _onN3 ? 1 : 0, r.id];'],
  ["neon_r21_blanket_off_if_unseen_r_and_r_ties_any_reply", true, RET_LINE,
    '  const _onN4 = on && !(r.seq === null && raw.some((u) => u !== r && u.kind !== "action" && u.t === r.t));\n  return [_onN4 ? r.n : 0, _onN4 ? 1 : 0, r.id];'],
  ["neon_r21_A_any_two_rep_tie_if_not_raw_proven", true, RET_LINE,
    '  let _onNA = on;\n  if (_onNA) {\n    const _lo = (e) => (e.seq !== null ? e.seq : (e.lb !== null ? e.lb + 1 : -INF));\n    const _hi = (e) => (e.seq !== null ? e.seq : (e.ub !== null ? e.ub : INF));\n    const _rp = raw.every((e) => e === r || _hi(e) < _lo(r));\n    const _reps = raw.filter((e) => e.kind !== "action");\n    if (!_rp && _reps.some((u) => _reps.some((v) => u !== v && u.t === v.t))) _onNA = false;\n  }\n  return [_onNA ? r.n : 0, _onNA ? 1 : 0, r.id];'],
  ["neon_r21_B_r_clock_tie_ignores_seq_if_not_raw_proven", true, RET_LINE,
    '  let _onNB = on;\n  if (_onNB) {\n    const _lo = (e) => (e.seq !== null ? e.seq : (e.lb !== null ? e.lb + 1 : -INF));\n    const _hi = (e) => (e.seq !== null ? e.seq : (e.ub !== null ? e.ub : INF));\n    const _rp = raw.every((e) => e === r || _hi(e) < _lo(r));\n    if (!_rp && raw.some((u) => u !== r && u.kind !== "action" && u.t === r.t)) _onNB = false;\n  }\n  return [_onNB ? r.n : 0, _onNB ? 1 : 0, r.id];'],
  ["neon_r21_C_unseen_r_off_on_any_distinct_clock_tie", true, RET_LINE,
    '  let _onNC = on;\n  if (_onNC && r.seq === null) {\n    const _lo = (e) => (e.seq !== null ? e.seq : (e.lb !== null ? e.lb + 1 : -INF));\n    const _hi = (e) => (e.seq !== null ? e.seq : (e.ub !== null ? e.ub : INF));\n    const _rp = raw.every((e) => e === r || _hi(e) < _lo(r));\n    const _reps = raw.filter((e) => e.kind !== "action");\n    if (!_rp && _reps.some((u) => _reps.some((v) => u !== v && u.t === v.t))) _onNC = false;\n  }\n  return [_onNC ? r.n : 0, _onNC ? 1 : 0, r.id];'],
  ["neon_r21_D_unseen_r_off_if_any_t_ge_rt_and_not_raw_proven", true, RET_LINE,
    '  let _onND = on;\n  if (_onND && r.seq === null) {\n    const _lo = (e) => (e.seq !== null ? e.seq : (e.lb !== null ? e.lb + 1 : -INF));\n    const _hi = (e) => (e.seq !== null ? e.seq : (e.ub !== null ? e.ub : INF));\n    const _rp = raw.every((e) => e === r || _hi(e) < _lo(r));\n    if (!_rp && raw.some((u) => u !== r && u.t >= r.t)) _onND = false;\n  }\n  return [_onND ? r.n : 0, _onND ? 1 : 0, r.id];'],

  // ---- 31 core/rule/gate/cost-bound controls (needF = false) ----
  ["fable_r22_off_with_three_actions_past_the_draft", false, RET_LINE,
    '  const _onF22 = on && !(r.ds !== null && new Set(raw.filter((e) => e.kind === "action" && e.seq !== null && e.seq > r.ds).map((e) => e.own || e.id)).size >= 3);\n  return [_onF22 ? r.n : 0, _onF22 ? 1 : 0, r.id];'],
  ["M1_not_s", false, "    if (s.length < r.length) {", "    if (s.length === 0) {"],
  ["c20_equal_time_ties", false,
    "if (x !== y && replyTm.get(y) >= replyTm.get(x) && !reach.get(y).has(x) && !reach.get(x).has(y))",
    "if (x !== y && replyTm.get(x) === replyTm.get(y) && !reach.get(y).has(x) && !reach.get(x).has(y))"],
  ["M2_c21_records_may_share", false,
    "    out.set(u, t);\n    t++;",
    "    out.set(u, t);"],
  ["c20_no_draft_bound", false,
    "      if (w.ds !== null) h.set(rs, Math.min(h.get(rs), w.ds - 1));",
    "      /* no draft bound */"],
  ["c21_span_raw_lower_end", false,
    "  const past = (e, ds) => (broken ? rawLo.get(e) >= ds : !canIdx(unitIdx.get(rec.get(e)), null, ds));",
    "  const past = (e, ds) => rawLo.get(e) >= ds;"],
  ["fable_r21_draft_unsequenced_start_only", false,
    "      if (w.ds !== null) h.set(rs, Math.min(h.get(rs), w.ds - 1));",
    "      if (w.ds !== null && s.seq === null) h.set(rs, Math.min(h.get(rs), w.ds - 1));"],
  ["neon_fable_r22_carry_one_pass", false,
    "    if (!moved) return [lo, hi];",
    "    return [lo, hi];"],
  ["neon_r22_carry_no_hi_shrink", false,
    "      if (hi.get(a) >= hi.get(b)) {\n        hi.set(a, hi.get(b) - 1);\n        moved = true;\n      }",
    "      /* no hi shrink */"],
  ["fable_r22_quick_test_two_wide_as_pinned", false,
    "    if (loArr[ai] >= bound) return false;",
    "    if (loArr[ai] >= bound || (cap === null && hiArr[bi] - loArr[bi] === 1 && hiArr[ai] - loArr[ai] !== 1 && loArr[ai] >= loArr[bi])) return false;"],
  ["fable_r22_records_no_copies", false,
    "  for (const e of canon) out.set(e, find(e));",
    "  for (const e of canon) out.set(e, e);"],
  ["c23_two_placements_only", false,
    '      p = runPlace("order", units, loCur, hiCur, [...beforeCur, [units[ai], units[bi]]], free);',
    '      if (beforeCur.some(([x, y]) => x === units[bi] && y === units[ai])) return false;\n      return true;'],
  ["c23_no_run_copies", false,
    "      join(first.get(e.run), e);",
    "      /* no run copies */"],
  ["c23_broken_ignored", false,
    "  const broken = Boolean(placed.broken);",
    "  const broken = false;"],
  ["neon_r23_past_pinned_only", false,
    "  const past = (e, ds) => (broken ? rawLo.get(e) >= ds : !canIdx(unitIdx.get(rec.get(e)), null, ds));",
    "  const past = (e, ds) => {\n    if (broken) return rawLo.get(e) >= ds;\n    let x = loCur.get(rec.get(e));\n    const pinned = new Set(units.filter((u) => loCur.get(u) === hiCur.get(u) && u !== rec.get(e)).map((u) => loCur.get(u)));\n    while (pinned.has(x) || drafts.has(x)) x++;\n    return x >= ds;\n  };"],
  ["neon_r23_mark_broken_only_dup_seq", false,
    "  const broken = Boolean(placed.broken);",
    "  const broken = Boolean(placed.broken) && placed.some((u) => u.seq !== null && placed.some((v) => v !== u && v.seq === u.seq));"],
  ["c24_no_negative_cache", false,
    "    if (cant.has(ck)) return false;",
    "    /* no negative cache */"],
  ["astra_r24_dup_draft_not_broken", false,
    '  const broken = dupDraft || runClash || runPlace("base", units, lo, hi, [], free) === null;',
    '  const broken = runClash || runPlace("base", units, lo, hi, [], free) === null;'],
  ["astra_r24_contra_cleared_on_drop", false,
    "  placed.contra = contra;",
    "  placed.contra = hard.dropped.length ? [] : contra;"],
  ["astra_r24_no_ident_cache", false,
    "      if (!idOk.has(k)) {\n        const [h, bef] = facts([...kept, pair]);\n        idOk.set(k, runPlace(\"ident\", units, lo, h, bef, free) !== null);\n      }",
    "      const [h, bef] = facts([...kept, pair]);\n      idOk.set(k, runPlace(\"ident\", units, lo, h, bef, free) !== null);"],
  ["neon_r24_drop_all_identities", false,
    "      if (idOk.get(k)) kept.push(pair);",
    "      /* drop all identities */"],
  ["neon_r24_no_lost", false,
    "&& !unfinished && !lost.has(r.id)",
    "&& !unfinished"],
  ["neon_r24_no_clash", false,
    "&& !clash && !tied && !broken;",
    "&& !tied && !broken;"],
  ["sol_r24_drop_all_on_conflict", false,
    "  const contra = hard.contra;",
    "  if (hard.dropped.length && hard.dropped.length < pool.reduce((s, e) => s + e.after.length, 0)) {\n    return step(pool.map((e) => E(e.id, e.kind, e.seq, e.t, e.n, e.lb, e.rec, e.ub, e.own, [], e.comp, e.ds, e.run)), opts);\n  }\n  const contra = hard.contra;"],
  ["sol_astra_r25_pending_ignored_after_action", false,
    "&& !pending && !unfinished && !lost.has(r.id)",
    "&& (!pending || j > 0) && !unfinished && !lost.has(r.id)"],
  ["astra_r25_distinct_run_ids_merged", false,
    '  const broken = dupDraft || runClash || runPlace("base", units, lo, hi, [], free) === null;',
    '  const broken = dupDraft || runPlace("base", units, lo, hi, [], free) === null;'],
  ["sol_r25_broken_past_strict_gt", false,
    "  const past = (e, ds) => (broken ? rawLo.get(e) >= ds : !canIdx(unitIdx.get(rec.get(e)), null, ds));",
    "  const past = (e, ds) => (broken ? rawLo.get(e) > ds : !canIdx(unitIdx.get(rec.get(e)), null, ds));"],
  ["neon_r25_clash_folded_pos", false,
    "  const pos = new Map(raw.map((e, i) => [e.id, i]));\n  const clash = !proven.has(r.id) && contra.some(([s, w]) => r.id === w.id || (pos.get(r.id) > pos.get(s.id) && r.t <= s.t));",
    "  const pos = new Map(folded.map((e, i) => [e.id, i]));\n  const clash = !proven.has(r.id) && contra.some(([s, w]) => r.id === w.id || (pos.has(s.id) && pos.get(r.id) > pos.get(s.id) && r.t <= s.t));"],
  ["astra_r26_folded_pending_ignored", false,
    "&& !pending && !unfinished && !lost.has(r.id)",
    "&& (!pending || folded.length < raw.length) && !unfinished && !lost.has(r.id)"],
  ["neon_r26_run_clash_seq_only", false,
    "    if (runs.size > 1) runClash = true;",
    "    if (runs.size > 1 && mem.some((e) => e.seq !== null)) runClash = true;"],
  ["sol_r27_pin_overrides_alias_bound", false,
    "    for (const e of mem) {\n      if (rawLo.get(e) > a) a = rawLo.get(e);\n      if (rawHi.get(e) < b) b = rawHi.get(e);\n      if (e.run) runs.add(e.run);\n    }",
    "    const seqs = mem.filter((e) => e.seq !== null).map((e) => e.seq);\n    for (const e of mem) if (e.run) runs.add(e.run);\n    if (seqs.length) { a = Math.max(...seqs); b = Math.min(...seqs); } else { for (const e of mem) { if (rawLo.get(e) > a) a = rawLo.get(e); if (rawHi.get(e) < b) b = rawHi.get(e); } }"],
];

function make10fWitnesses(E) {
  return [
    // Exact 7 witness histories from controls_c31.py (plus targeted tie & non-raw-proven witnesses for all 18 need_f controls)
    [[E("older", "items", 11, 10, 2), E("middle", "items", 21, 10, 3), E("newest", "items", 31, 10, 4)], true, "newest", false, false],
    [[E("W", "items", null, 10, 2, 10, null, 18, null, [], 0, 10), E("A", "action", 11, 10)], true, "W", false, true],
    [[E("W", "items", null, 10, 3, 10, null, 16, null, [], 0, 10), E("A", "action", 11, 11), E("B", "action", 12, 12)], true, "W", false, true],
    [[E("A0", "action", null, 5), E("W0", "clear", 10, 10), E("W1", "items", null, 10, 2, 10)], true, "W1", false, false],
    [[E("old", "clear", 10, 9), E("start", "action", 20, 9), E("W", "items", null, 9, 3, 20, null, null, null, ["start"]), E("steer", "action", 21, 9)], true, "W", false, false],
    [[E("W", "items", null, 10, 3, 10, null, 16, null, [], 0, 10), E("A", "action", null, 11, 0, 10, null, 12, null, [], 3), E("B", "action", null, 12, 0, 10, null, 12, null, [], 3)], true, "W", false, true],
    [[E("A/s", "action", null, 10, 0, null, "A", null, "A", [], 2, null, "r"), E("B/s", "action", null, 10, 0, null, "B", null, "B", [], 2, null, "r"), E("B/m", "action", 11, 10, 0, null, "B", null, "B", [], 0), E("W", "items", 12, 10, 3, null, null, null, null, ["A/s"])], true, "W", false, false],
    // Additional 10(f) witnesses covering M4 (tied items replies must stay OFF), M7 (unrelated older tie must NOT turn W off),
    // and neon_r21_ignore_seq / unseq_older_rep_ub / C / D (unsequenced unrelated earlier action t=5 with tied replies)
    [[E("R1", "items", null, 10, 2), E("R2", "items", null, 10, 3)], false, null, false, false],
    [[E("U1", "clear", null, 5), E("U2", "clear", null, 5), E("W", "items", 30, 20, 2)], true, "W", false, false],
    [[E("A0", "action", null, 1), E("R0", "clear", 10, 10), E("W", "items", 20, 10, 2)], true, "W", false, false],
    [[E("A0", "action", null, 1), E("R0", "clear", null, 10, 0, 1, null, 10), E("W", "items", 20, 10, 2)], true, "W", false, false],
    [[E("A0", "action", null, 1), E("R0", "clear", 10, 5), E("R1", "clear", 15, 5), E("W", "items", null, 20, 2, 16)], true, "W", false, false],
    [[E("A0", "action", null, 1), E("R0", "clear", 10, 20), E("W", "items", null, 10, 2, 10)], true, "W", false, false],
  ];
}

/** Compile a mutated copy of `needs-core.mjs` Rule 8 core functions in-memory (no temp files, ~1 ms each). */
function loadMutatedCore(coreSource, oldStr, newStr) {
  const parts = coreSource.split(oldStr);
  if (parts.length !== 2) {
    throw new Error(`Mutant target matched ${parts.length - 1} times (expected 1): ${oldStr.slice(0, 80)}`);
  }
  const mutated = parts[0] + newStr + parts[1];
  // Extract only Section 1 (Rule 8 core + helpers) to execute cleanly without node:crypto/import overhead
  const startIdx = mutated.indexOf("const INF = Infinity;");
  const endIdx = mutated.indexOf("// ==================== 2. Strict footer plan-table parser ====================");
  if (startIdx < 0 || endIdx < 0) throw new Error("Could not locate Rule 8 core section boundaries");
  const coreBody = mutated
    .slice(startIdx, endIdx)
    .replace(/export function sha16[\s\S]*?\n\}/, "")
    .replace(/\bexport\s+(?=(?:const|function|class)\s+)/g, "");
  const fn = new Function(`${coreBody}\nreturn { E, R, resolve, records, relations, step, fold, mark };`);
  return fn();
}

function hydrateFixtureEvents(mod, evs) {
  return evs.map((d) =>
    d.R
      ? mod.R(d.id, d.cands, d.run ?? null)
      : mod.E(
          d.id, d.kind, d.seq ?? null, d.t, d.n ?? 0,
          d.lb ?? null, d.rec ?? null, d.ub ?? null, d.own ?? null,
          d.after ?? [], d.comp ?? 0, d.ds ?? null, d.run ?? null,
        )
  );
}

/**
 * Run all 49 mutation controls against the 128 fixtures, 10(f) witnesses, 10(h) three-bucket suite,
 * and cost bounds. Returns `{ total: 49, caught, uncaught, details }`.
 */
export function run49MutationControls(rows, smallBuckets, smallBaseline) {
  const corePath = path.join(path.dirname(fileURLToPath(import.meta.url)), "../needs-core.mjs");
  const coreSource = fs.readFileSync(corePath, "utf8");
  const row100 = rows.find((f) => f.name === "An occupied sequence pushes a card answer past the draft");
  if (!row100) throw new Error("Row 100 fixture missing");

  const uncaught = [];
  const details = [];
  for (const [name, needF, oldStr, newStr] of CONTROLS_49) {
    const m = loadMutatedCore(coreSource, oldStr, newStr);

    // 1. 128 frozen fixtures (full state: order, mark, dropped, contra, unkept, ties, last, broken)
    let fxFail = false;
    for (const row of rows) {
      try {
        const p = m.step(m.resolve(hydrateFixtureEvents(m, row.evs)));
        const got = {
          order: m.fold(p).map((e) => e.own ?? e.id),
          mark: m.mark(p, Boolean(row.kw?.pending), Boolean(row.kw?.unfinished)),
          dropped: p.dropped.map(([u, v]) => [u.id, v.id]),
          contra: p.contra.map(([u, v]) => [u.id, v.id]),
          unkept: p.unkept.map(([u, v]) => [u.id, v.id]),
          ties: p.ties.map(([u, v]) => [u.id, v.id]),
          last: p.last.map((e) => e.id),
          broken: Boolean(p.broken),
        };
        if (JSON.stringify(got) !== JSON.stringify(row.want)) {
          fxFail = true;
          break;
        }
      } catch {
        fxFail = true;
        break;
      }
    }

    // 2. 10(f) witnesses
    let fFail = false;
    for (const [evs, trueOn, trueWid, strict, inSpan] of make10fWitnesses(m.E)) {
      try {
        const mk = m.mark(m.step(evs));
        if (!oracleJudge10f(mk, evs, trueOn, trueWid, { strict, inSpan })) {
          fFail = true;
          break;
        }
      } catch {
        fFail = true;
        break;
      }
    }

    // 3. 10(h) three-bucket + 4-gate differential (runs beside 10(a), 10(f), and cost bounds on all 49 controls)
    let hFail = false;
    try {
      const resH = audit10h(m, smallBuckets, smallBaseline);
      hFail = resH.failures > 0;
    } catch {
      hFail = true;
    }

    // 4. Cost bounds (Row 100 order tests <= 1; negative cache on repeated past()/two-alias <= 1; shared-start ident tests <= 1)
    let costFail = false;
    try {
      const p100Evs = hydrateFixtureEvents(m, row100.evs);
      const p100 = m.step(m.resolve(p100Evs));
      if (p100.tests > 1) costFail = true;
      const r100 = m.relations(p100Evs);
      const a100 = p100Evs.find((e) => e.id === "A");
      r100.hard.past(a100, 5);
      r100.hard.past(a100, 5);
      if (r100.hard.counts.order > 1) costFail = true;
      const twoAlias = [
        m.E("W", "items", null, 10, 2, 5, null, null, null, [], 0, 5),
        m.E("A1", "action", null, 4, 0, 3, "A", null, "A", [], 2, null, "r"),
        m.E("A2", "action", null, 4, 0, 3, "A", null, "A", [], 2, null, "r"),
        m.E("B", "clear", 4, 1),
      ];
      if (m.step(twoAlias).tests > 1) costFail = true;
      const shared = [
        m.E("a", "action", 2, 10, 0, null, null, null, null, [], 2, null, "r"),
        m.E("b", "action", 2, 10, 0, null, null, null, null, [], 2, null, "r"),
        m.E("w", "items", 5, 20, 3, null, null, null, null, ["a", "b"]),
      ];
      if (m.step(shared).counts.ident > 1) costFail = true;
    } catch {
      costFail = true;
    }

    const caught = (fxFail || fFail || hFail || costFail) && (!needF || fFail);
    details.push({ name, needF, fxFail, fFail, hFail, costFail, caught });
    if (!caught) uncaught.push(name);
  }
  return { total: CONTROLS_49.length, caught: CONTROLS_49.length - uncaught.length, uncaught, details };
}
