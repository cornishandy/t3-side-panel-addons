/**
 * Pure core for "Needs you" sidebar pills (no I/O, deterministic):
 *  - Exact JS port of Rule 8's 479-line exact-feasibility step/mark definition (c29-c32).
 *  - Strict plan-table footer parser (column-1 Needs you label + continuations only).
 *  - Fail-safe 3-pass card-answer authorship matcher (resolveCardAuthorship: live & kept
 *    1-to-1 reservations, conflict quarantine defaulting to 'andy', kept opening/pending/resolve
 *    sequence compatibility filter before bidirectional 1 s pruned fallback).
 *  - Thread event extractor & Rule 7 shelf visibility evaluator.
 */

import { createHash } from "node:crypto";
import { inlineNeeds, isNoneValue, parseLeanFooterLines, parseLegacyItempropTail, tableStatus } from "./settle-core.mjs";

const INF = Infinity;
const KIND = Object.freeze({ clear: 0, items: 1, action: 2 });
export const COMP = Object.freeze({
  message: 0,
  delivery: 0,
  "own-run cancel": 1,
  "run start": 2,
  "receiving run start": 2,
  resolve: 3,
});

export class ThreadBudgetError extends Error {
  constructor(msg = "thread evaluation budget exceeded") {
    super(msg);
    this.name = "ThreadBudgetError";
  }
}

export function sha16(text) {
  return createHash("sha256").update(String(text)).digest("hex").slice(0, 16);
}

/**
 * Fold newly observed live events into a persisted observation store (mutates a shallow clone
 * or target store). Stores ONLY hashes/IDs/seqs — never user message bodies, titles, or topics.
 */
export function foldObservationsInto(persisted, { liveCardLinks = [], quarantinedCards = [], msgObs = [], actionObs = [], svGaps = [], threadSvUpdates = null, nextSeq = null, hadGap = false, eligibleIds = null } = {}) {
  const MAX_LIVE_CARDS = 4000;
  const MAX_FINAL_WRITES = 8000;
  const MAX_ACTION_SEQS = 8000;
  const MAX_THREAD_SV = 8000;
  let dirty = false;

  if (!persisted.liveCardMap || typeof persisted.liveCardMap !== "object") persisted.liveCardMap = {};
  if (!persisted.finalWrites || typeof persisted.finalWrites !== "object") persisted.finalWrites = {};
  if (!persisted.actionSeqs || typeof persisted.actionSeqs !== "object") persisted.actionSeqs = {};
  if (!persisted.threadSv || typeof persisted.threadSv !== "object") persisted.threadSv = {};

  const markThreadGap = (tid, beforeSeq = INF) => {
    for (const cur of Object.values(persisted.finalWrites)) {
      if (cur && typeof cur === "object" && !cur.gap && (tid === null || cur.tid === tid) && (cur.lastSeq ?? -1) < beforeSeq) {
        cur.gap = true;
        dirty = true;
      }
    }
  };

  if (hadGap) markThreadGap(null, INF);

  if (Number.isInteger(nextSeq) && nextSeq !== persisted.lastSeq) {
    persisted.lastSeq = nextSeq;
    dirty = true;
  }

  // Blocker 4 fix: NEVER overwrite a live card link with a different command_id or thread_id;
  // quarantine conflicts permanently (including missing requestId, missing thread_id, or non-thread aggregate_kind)
  // so Pass 1 keeps them quarantined across restarts, archiving, and event pruning.
  for (const item of liveCardLinks) {
    const [rawRrid, cid, tid, aggKind] = item;
    if (typeof cid !== "string" || !cid) continue;
    const hasRrid = typeof rawRrid === "string" && rawRrid.length > 0;
    const rrid = hasRrid ? rawRrid : `__missing_req:${cid}`;
    const hasTid = typeof tid === "string" && tid.length > 0;
    const badAgg = aggKind !== undefined && aggKind !== "thread";
    const prev = persisted.liveCardMap[rrid];
    if (!hasRrid || !hasTid || badAgg) {
      const prevCids = prev?.conflict ? prev.cids : (typeof prev === "string" ? [prev] : prev?.cid ? [prev.cid] : []);
      const cids = [...new Set([...prevCids, cid])];
      persisted.liveCardMap[rrid] = { conflict: true, cids, tid: prev?.tid || (hasTid ? tid : null) };
      dirty = true;
      continue;
    }
    if (!prev) {
      persisted.liveCardMap[rrid] = { cid, tid };
      dirty = true;
    } else if (prev.conflict) {
      if (!prev.cids.includes(cid)) {
        prev.cids.push(cid);
        dirty = true;
      }
      if (!prev.tid && hasTid) { prev.tid = tid; dirty = true; }
    } else {
      const prevCid = typeof prev === "string" ? prev : prev.cid;
      const prevTid = typeof prev === "string" ? null : (prev.tid ?? null);
      if (prevCid !== cid || (prevTid && prevTid !== tid)) {
        persisted.liveCardMap[rrid] = {
          conflict: true,
          cids: [...new Set([prevCid, cid].filter(Boolean))],
          tid: prevTid || tid,
        };
        dirty = true;
      } else if (!prevTid && hasTid) {
        persisted.liveCardMap[rrid] = { cid, tid };
        dirty = true;
      }
    }
  }

  // R3 B4 fix: persist any confirmed card-authorship conflict (e.g. sequence incompatibility 35 > 32,
  // wrong aggregate, cross-thread mismatch, duplicate/reused receipt) as a permanent quarantine so
  // it survives archive -> event prune -> restart -> unarchive.
  for (const item of quarantinedCards) {
    if (!Array.isArray(item)) continue;
    const [rrid, tid, rawCids] = item;
    if (typeof rrid !== "string" || !rrid) continue;
    const prev = persisted.liveCardMap[rrid];
    const prevCids = prev?.conflict ? prev.cids : (typeof prev === "string" ? [prev] : prev?.cid ? [prev.cid] : []);
    const addCids = Array.isArray(rawCids) ? rawCids.filter((c) => typeof c === "string" && c) : [];
    const cids = [...new Set([...prevCids, ...addCids])];
    const nextTid = (typeof prev?.tid === "string" && prev.tid) ? prev.tid : (typeof tid === "string" && tid ? tid : null);
    if (!prev || !prev.conflict || prev.cids.length !== cids.length || prev.tid !== nextTid) {
      persisted.liveCardMap[rrid] = { conflict: true, cids, tid: nextTid };
      dirty = true;
    }
  }

  // Blocker 1 fix: process per-thread stream_version gaps and assistant message observations
  // strictly in sequence order so an internal missing stream_version prevents false exact finalWrites.
  const timeline = [];
  for (const g of svGaps) {
    if (g && typeof g.tid === "string" && Number.isInteger(g.seq)) timeline.push({ _k: 0, seq: g.seq, tid: g.tid });
  }
  for (const o of msgObs) {
    if (o && typeof o.mid === "string" && typeof o.hash === "string" && Number.isInteger(o.seq)) timeline.push({ _k: 1, seq: o.seq, o });
  }
  timeline.sort((a, b) => a.seq - b.seq || a._k - b._k);

  for (const ev of timeline) {
    if (ev._k === 0) {
      markThreadGap(ev.tid, ev.seq);
      continue;
    }
    const o = ev.o;
    if (typeof o.tid !== "string" || !o.tid) continue;
    const cur = persisted.finalWrites[o.mid];
    if (cur && cur.tid && cur.tid !== o.tid) continue;
    const hasSv = Number.isInteger(o.sv);
    if (!cur) {
      persisted.finalWrites[o.mid] = {
        tid: o.tid || null,
        seq: null,
        ms: null,
        lastHash: o.hash,
        lastSeq: o.seq,
        lastSv: hasSv ? o.sv : null,
        lastMs: o.ms ?? null,
        draftSeq: null,
        draftMs: null,
        unchangedThroughSeq: o.seq,
        gap: false,
      };
      dirty = true;
    } else if (o.seq > (cur.lastSeq ?? -1)) {
      const svBroken = Boolean(cur.gap) || !hasSv || !Number.isInteger(cur.lastSv) || o.sv <= cur.lastSv;
      if (svBroken) {
        // Missing stream_version or pruning gap between cur.lastSeq and o.seq: cannot claim o.seq
        // as the exact write of o.hash. Record differing draft if hashes differ and reset exact seq.
        if (o.hash !== cur.lastHash) {
          cur.draftSeq = cur.lastSeq;
          cur.draftMs = cur.lastMs;
        }
        cur.seq = null;
        cur.ms = null;
        cur.lastHash = o.hash;
        cur.gap = false;
      } else if (o.hash !== cur.lastHash) {
        cur.draftSeq = cur.lastSeq;
        cur.draftMs = cur.lastMs;
        cur.seq = o.seq;
        cur.ms = o.ms ?? null;
        cur.lastHash = o.hash;
      }
      if (o.tid && !cur.tid) cur.tid = o.tid;
      cur.lastSeq = o.seq;
      cur.lastSv = hasSv ? o.sv : null;
      cur.lastMs = o.ms ?? null;
      cur.unchangedThroughSeq = o.seq;
      dirty = true;
    }
  }

  if (threadSvUpdates && typeof threadSvUpdates === "object") {
    for (const [tid, sv] of Object.entries(threadSvUpdates)) {
      if (Number.isInteger(sv) && persisted.threadSv[tid] !== sv) {
        persisted.threadSv[tid] = sv;
        dirty = true;
      }
    }
  }

  // R3 B2 fix: scope actionSeqs strictly by `${tid}\0${id}` (requires non-empty tid) so a foreign
  // stream's resolve or user-message sequence can never collide with or be consumed by another thread.
  for (const a of actionObs) {
    if (!a || typeof a.id !== "string" || !a.id || typeof a.tid !== "string" || !a.tid || !Number.isInteger(a.seq)) continue;
    const key = `${a.tid}\0${a.id}`;
    const cur = persisted.actionSeqs[key];
    if (!cur || a.seq < cur.seq) {
      persisted.actionSeqs[key] = { tid: a.tid, seq: a.seq, ms: a.ms ?? null };
      dirty = true;
    }
  }

  const pruneObj = (obj, maxEntries, keyIsTid = false) => {
    let keys = Object.keys(obj);
    if (eligibleIds) {
      for (const k of keys) {
        const v = obj[k];
        const tid = keyIsTid ? k : (v && typeof v === "object" ? v.tid : null);
        if (tid && !eligibleIds.has(tid)) {
          delete obj[k];
          dirty = true;
        }
      }
      keys = Object.keys(obj);
    }
    if (keys.length > maxEntries) {
      for (const k of keys.slice(0, keys.length - maxEntries)) {
        delete obj[k];
        dirty = true;
      }
    }
  };

  // R2 B4 & R4 B3 fix: never evict liveCardMap on archive (eligibleIds), and NEVER evict
  // confirmed conflicts (`conflict: true`) during ordinary capacity trimming.
  const normalLcKeys = Object.keys(persisted.liveCardMap).filter((k) => !persisted.liveCardMap[k]?.conflict);
  if (normalLcKeys.length > MAX_LIVE_CARDS) {
    for (const k of normalLcKeys.slice(0, normalLcKeys.length - MAX_LIVE_CARDS)) {
      delete persisted.liveCardMap[k];
      dirty = true;
    }
  }
  pruneObj(persisted.finalWrites, MAX_FINAL_WRITES);
  pruneObj(persisted.actionSeqs, MAX_ACTION_SEQS);
  pruneObj(persisted.threadSv, MAX_THREAD_SV, true);

  return dirty;
}

/**
 * Single canonical picker for a completed run's LAST assistant message (Rule 8:
 * ordered by turn_items.ordinal when present, else created_at, else message_id).
 */
export function pickLastAssistantMessage(asstRows, turnItemRows = []) {
  if (!asstRows || !asstRows.length) return null;
  if (asstRows.length === 1) return asstRows[0];
  const ordByMsg = new Map();
  const ordByNode = new Map();
  for (const ti of turnItemRows) {
    if (ti.type && ti.type !== "assistant_message") continue;
    const ord = ti.ordinal;
    if (typeof ord !== "number") continue;
    const mid = ti.message_id || safeJson(ti.payload_json)?.messageId;
    if (mid && (!ordByMsg.has(mid) || ord > ordByMsg.get(mid))) ordByMsg.set(mid, ord);
    if (ti.node_id && (!ordByNode.has(ti.node_id) || ord > ordByNode.get(ti.node_id))) ordByNode.set(ti.node_id, ord);
  }
  let best = null;
  let bestOrd = null;
  let bestMs = -INF;
  let bestId = "";
  for (const r of asstRows) {
    const mid = r.message_id ?? r.id ?? "";
    const nid = r.node_id ?? r.nodeId ?? null;
    const ord = r.ord ?? ordByMsg.get(mid) ?? (nid ? ordByNode.get(nid) : undefined) ?? null;
    const ms = isoMs(r.created_at ?? r.createdAt) ?? 0;
    if (!best) {
      best = r; bestOrd = ord; bestMs = ms; bestId = mid;
      continue;
    }
    let better = false;
    if (ord !== null && bestOrd !== null && ord !== bestOrd) better = ord > bestOrd;
    else if (ord !== null && bestOrd === null) better = true;
    else if (ord === null && bestOrd !== null) better = false;
    else if (ms !== bestMs) better = ms > bestMs;
    else better = mid > bestId;
    if (better) {
      best = r; bestOrd = ord; bestMs = ms; bestId = mid;
    }
  }
  return best;
}

// ==================== 1. Exact Rule 8 core (SCENARIOS c29-c32) ====================

export function E(
  id,
  kind,
  seq,
  t,
  n = 0,
  lb = null,
  rec = null,
  ub = null,
  own = null,
  after = [],
  comp = 0,
  ds = null,
  run = null,
) {
  const ev = Object.freeze({
    id,
    kind,
    seq: seq ?? null,
    t,
    n: n ?? 0,
    lb: lb ?? null,
    rec: rec ?? null,
    ub: ub ?? null,
    own: own ?? null,
    after: Object.freeze(Array.isArray(after) ? [...after] : []),
    comp: comp ?? 0,
    ds: ds ?? null,
    run: run ?? null,
  });
  if (ev.seq !== null && (ev.lb !== null || ev.ub !== null)) {
    throw new Error(`E(${id}): seq cannot coexist with lb/ub`);
  }
  if (ev.ds !== null && (ev.seq !== null || ev.kind === "action" || ev.lb === null || ev.lb < ev.ds)) {
    throw new Error(`E(${id}): invalid ds`);
  }
  return ev;
}

export function R(id, cands, run = null) {
  if (!Array.isArray(cands) || !cands.length) {
    throw new Error(`R(${id}): empty candidate set`);
  }
  return Object.freeze({
    _isR: true,
    id,
    cands: Object.freeze(cands.map((c) => Object.freeze([...c]))),
    run: run ?? null,
  });
}

export function components(r) {
  if (!r.cands.length) throw new Error(`R(${r.id}): empty candidate set`);
  const out = [];
  for (const c of r.cands) {
    const lab = c[0];
    if (!Object.hasOwn(COMP, lab)) throw new Error(`R(${r.id}): unknown candidate label ${lab}`);
    const s = c[1] ?? null;
    const t = c[2];
    const lb = c.length > 3 ? (c[3] ?? null) : null;
    const ub = c.length > 4 ? (c[4] ?? null) : null;
    const comp = COMP[lab];
    out.push(E(`${r.id}/${lab}`, "action", s, t, 0, lb, r.id, ub, r.id, [], comp, null, comp === 2 ? r.run : null));
  }
  return out;
}

export function resolve(evs) {
  const out = [];
  for (const e of evs) {
    if (e && e._isR) out.push(...components(e));
    else out.push(e);
  }
  return out;
}

export function label(e) {
  return e.own !== null ? e.own : e.id;
}

function cmpStr(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function cmpKey(a, b) {
  const ka = KIND[a.kind], kb = KIND[b.kind];
  if (ka !== kb) return ka - kb;
  const na = a.seq === null ? 1 : 0, nb = b.seq === null ? 1 : 0;
  if (na !== nb) return na - nb;
  const ra = a.rec || a.id, rb = b.rec || b.id;
  const cr = cmpStr(ra, rb);
  if (cr !== 0) return cr;
  return a.comp - b.comp;
}

function cmpCanon(a, b) {
  const c = cmpKey(a, b);
  return c !== 0 ? c : cmpStr(a.id, b.id);
}

function cmpLead(la, lb) {
  const c = cmpKey(la[0], lb[0]);
  return c !== 0 ? c : cmpKey(la[1], lb[1]);
}

export function records(pool) {
  const canon = [...pool].sort(cmpCanon);
  const idx = new Map(canon.map((e, i) => [e, i]));
  const ids = new Map(canon.map((e) => [e.id, e]));
  const rep = new Map(canon.map((e) => [e, e]));
  const find = (e) => {
    while (rep.get(e) !== e) e = rep.get(e);
    return e;
  };
  const join = (a, b) => {
    let ra = find(a), rb = find(b);
    if (ra === rb) return;
    if (idx.get(ra) > idx.get(rb)) [ra, rb] = [rb, ra];
    rep.set(rb, ra);
  };
  const first = new Map();
  for (const e of canon) {
    if (e.kind === "action" && e.comp === 2 && e.run !== null) {
      if (!first.has(e.run)) first.set(e.run, e);
      join(first.get(e.run), e);
    }
  }
  for (const w of canon) {
    const named = [];
    for (const s of w.after) if (ids.has(s)) named.push(ids.get(s));
    for (let i = 1; i < named.length; i++) join(named[0], named[i]);
  }
  const out = new Map();
  for (const e of canon) out.set(e, find(e));
  return out;
}

class MinHeap {
  constructor() {
    this.a = [];
  }
  get size() {
    return this.a.length;
  }
  push(item) {
    const a = this.a;
    a.push(item);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p][0] < a[i][0] || (a[p][0] === a[i][0] && a[p][1] <= a[i][1])) break;
      [a[p], a[i]] = [a[i], a[p]];
      i = p;
    }
  }
  pop() {
    const a = this.a;
    const top = a[0];
    const last = a.pop();
    if (a.length > 0) {
      a[0] = last;
      let i = 0;
      const n = a.length;
      while (true) {
        const l = i * 2 + 1, r = l + 1;
        let m = i;
        if (l < n && (a[l][0] < a[m][0] || (a[l][0] === a[m][0] && a[l][1] < a[m][1]))) m = l;
        if (r < n && (a[r][0] < a[m][0] || (a[r][0] === a[m][0] && a[r][1] < a[m][1]))) m = r;
        if (m === i) break;
        [a[i], a[m]] = [a[m], a[i]];
        i = m;
      }
    }
    return top;
  }
}

export function carry(units, loIn, hiIn, before, free, checkBudget = null) {
  const lo = new Map(loIn);
  const hi = new Map(hiIn);
  const up = free.up || null;
  const dn = free.dn || null;
  for (let iter = 0; iter < units.length + 2; iter++) {
    if (checkBudget) checkBudget();
    let moved = false;
    for (const u of units) {
      let a = lo.get(u), b = hi.get(u);
      if (up !== null) {
        a = up(a);
        b = dn(b);
      } else {
        while (a <= b && !free(a)) a++;
        while (b >= a && !free(b)) b--;
      }
      if (a > b) return null;
      if (a !== lo.get(u) || b !== hi.get(u)) moved = true;
      lo.set(u, a);
      hi.set(u, b);
    }
    for (const [a, b] of before) {
      if (lo.get(b) <= lo.get(a)) {
        lo.set(b, lo.get(a) + 1);
        moved = true;
      }
      if (hi.get(a) >= hi.get(b)) {
        hi.set(a, hi.get(b) - 1);
        moved = true;
      }
    }
    if (!moved) return [lo, hi];
  }
  return null;
}

export function placement(units, loIn, hiIn, before, free, checkBudget = null) {
  const got = carry(units, loIn, hiIn, before, free, checkBudget);
  if (got === null) return null;
  const [lo, hi] = got;
  const up = free.up || null;
  const rank = new Map(units.map((u, i) => [u, i]));
  const todo = [...units].sort((a, b) => (lo.get(a) - lo.get(b)) || (rank.get(a) - rank.get(b)));
  const heap = new MinHeap();
  const out = new Map();
  let i = 0;
  let t = null;
  let steps = 0;
  while (i < todo.length || heap.size > 0) {
    if (checkBudget && (++steps & 511) === 0) checkBudget();
    if (heap.size === 0) {
      t = t === null ? lo.get(todo[i]) : Math.max(t, lo.get(todo[i]));
    }
    while (i < todo.length && lo.get(todo[i]) <= t) {
      const u = todo[i++];
      heap.push([hi.get(u), rank.get(u), u]);
    }
    if (up !== null) {
      const nt = up(t);
      if (nt !== t) {
        t = nt;
        continue;
      }
    } else if (!free(t)) {
      t++;
      continue;
    }
    const [d, , u] = heap.pop();
    if (d < t) return null;
    out.set(u, t);
    t++;
  }
  return out;
}

export function relations(poolIn, opts = {}) {
  const deadlineAt = opts?.deadlineAt || 0;
  const checkBudget = () => {
    if (deadlineAt && Date.now() > deadlineAt) throw new ThreadBudgetError();
  };
  const canon = [...poolIn].sort(cmpCanon);
  const ids = new Map(canon.map((e) => [e.id, e]));
  const rawLo = new Map(canon.map((e) => [e, e.seq !== null ? e.seq : (e.lb !== null ? e.lb + 1 : -INF)]));
  const rawHi = new Map(canon.map((e) => [e, e.seq !== null ? e.seq : (e.ub !== null ? e.ub : INF)]));
  const rec = records(canon);
  const units = canon.filter((e) => rec.get(e) === e);
  const M = units.length;
  const unitIdx = new Map(units.map((u, i) => [u, i]));
  const finite = [];
  for (const e of canon) {
    const a = rawLo.get(e), b = rawHi.get(e);
    if (Number.isFinite(a)) finite.push(a);
    if (Number.isFinite(b)) finite.push(b);
    if (e.ds !== null) finite.push(e.ds);
  }
  const minF = finite.length ? finite.reduce((m, v) => (v < m ? v : m), finite[0]) : 0;
  const maxF = finite.length ? finite.reduce((m, v) => (v > m ? v : m), finite[0]) : 0;
  const bottom = minF - M - 2;
  const top = maxF + M + 2;

  const lo = new Map();
  const hi = new Map();
  const members = new Map(units.map((u) => [u, []]));
  for (const e of canon) members.get(rec.get(e)).push(e);
  let runClash = false;
  for (const u of units) {
    const mem = members.get(u);
    let a = bottom, b = top;
    const runs = new Set();
    for (const e of mem) {
      if (rawLo.get(e) > a) a = rawLo.get(e);
      if (rawHi.get(e) < b) b = rawHi.get(e);
      if (e.run) runs.add(e.run);
    }
    if (runs.size > 1) runClash = true;
    lo.set(u, a);
    hi.set(u, b);
  }

  const draftOwner = new Map();
  let dupDraft = false;
  for (const e of canon) {
    if (e.ds !== null) {
      if (draftOwner.has(e.ds) && draftOwner.get(e.ds) !== rec.get(e)) dupDraft = true;
      draftOwner.set(e.ds, rec.get(e));
    }
  }
  const drafts = new Set(draftOwner.keys());
  const sortedDrafts = [...drafts].sort((a, b) => a - b);
  const nxtFree = new Map();
  const prvFree = new Map();
  for (let i = sortedDrafts.length - 1; i >= 0; i--) {
    const v = sortedDrafts[i];
    nxtFree.set(v, nxtFree.has(v + 1) ? nxtFree.get(v + 1) : v + 1);
  }
  for (let i = 0; i < sortedDrafts.length; i++) {
    const v = sortedDrafts[i];
    prvFree.set(v, prvFree.has(v - 1) ? prvFree.get(v - 1) : v - 1);
  }
  const free = (v) => !drafts.has(v);
  free.up = (v) => (nxtFree.has(v) ? nxtFree.get(v) : v);
  free.dn = (v) => (prvFree.has(v) ? prvFree.get(v) : v);
  const freeNeg = (v) => !drafts.has(-v);
  freeNeg.up = (v) => -(prvFree.has(-v) ? prvFree.get(-v) : -v);
  freeNeg.dn = (v) => -(nxtFree.has(-v) ? nxtFree.get(-v) : -v);

  const named = [];
  for (const w of canon) {
    for (const sid of w.after) {
      const s = ids.get(sid);
      if (s && rec.get(s) !== rec.get(w)) named.push([s, w]);
    }
  }

  const facts = (pairs) => {
    const h = new Map(hi);
    const before = [];
    const seenB = new Set();
    for (const [s, w] of pairs) {
      const rs = rec.get(s), rw = rec.get(w);
      if (w.ds !== null) h.set(rs, Math.min(h.get(rs), w.ds - 1));
      const ek = `${unitIdx.get(rs)}:${unitIdx.get(rw)}`;
      if (!seenB.has(ek)) {
        seenB.add(ek);
        before.push([rs, rw]);
      }
    }
    return [h, before];
  };

  const counts = { base: 0, ident: 0, order: 0 };
  const runPlace = (phase, ...args) => {
    checkBudget();
    counts[phase]++;
    return placement(...args, checkBudget);
  };

  const kept = [];
  let loCur = lo, hiCur = hi, beforeCur = [];
  const seenArrs = []; // flat number[] indexed by unitIdx for fast O(1) lookup
  const pushSeen = (pMap) => {
    const arr = new Array(M);
    for (let i = 0; i < M; i++) arr[i] = pMap.get(units[i]);
    seenArrs.push(arr);
  };

  const broken = dupDraft || runClash || runPlace("base", units, lo, hi, [], free) === null;
  if (!broken) {
    const idOk = new Map();
    for (const pair of named) {
      const [s, w] = pair;
      const k = `${unitIdx.get(rec.get(s))}:${unitIdx.get(rec.get(w))}:${w.ds ?? ""}`;
      if (!idOk.has(k)) {
        const [h, bef] = facts([...kept, pair]);
        idOk.set(k, runPlace("ident", units, lo, h, bef, free) !== null);
      }
      if (idOk.get(k)) kept.push(pair);
    }
    [hiCur, beforeCur] = facts(kept);
    [loCur, hiCur] = carry(units, lo, hiCur, beforeCur, free);
    pushSeen(runPlace("base", units, loCur, hiCur, beforeCur, free));
    const negLo = new Map(units.map((u) => [u, -hiCur.get(u)]));
    const negHi = new Map(units.map((u) => [u, -loCur.get(u)]));
    const revBefore = beforeCur.map(([a, b]) => [b, a]);
    const late = runPlace("base", units, negLo, negHi, revBefore, freeNeg);
    const latePos = new Map();
    for (const [u, v] of late) latePos.set(u, -v);
    pushSeen(latePos);

    // Optional true O(M log M) reverse-deadline witness placement (purely a verified valid placement
    // added to `seenArrs` so unconstrained archived pools don't trigger O(M^2) order probes).
    if (M > 16) {
      const hiPre = units.map((u) => hiCur.get(u));
      const indeg = new Int32Array(M);
      const outEdges = Array.from({ length: M }, () => []);
      for (const [a, b] of beforeCur) {
        const ai = unitIdx.get(a), bi = unitIdx.get(b);
        outEdges[ai].push(bi);
        indeg[bi]++;
      }
      const ready = new MinHeap();
      for (let i = 0; i < M; i++) if (indeg[i] === 0) ready.push([-hiPre[i], i, i]);
      const pos = new Array(M);
      const minPos = units.map((u) => loCur.get(u));
      const used = new Set();
      let cursor = bottom;
      let ok = true;
      let placedCnt = 0;
      while (ready.size) {
        if ((placedCnt & 63) === 0) checkBudget();
        const [, , ui] = ready.pop();
        let t = Math.max(cursor, minPos[ui]);
        t = free.up(t);
        while (used.has(t) || !free(t)) t = free.up(t + 1);
        if (t > hiPre[ui]) { ok = false; break; }
        pos[ui] = t;
        used.add(t);
        placedCnt++;
        if (t === cursor) cursor = t + 1;
        const oe = outEdges[ui];
        for (let k = 0; k < oe.length; k++) {
          const vi = oe[k];
          if (t + 1 > minPos[vi]) minPos[vi] = t + 1;
          if (--indeg[vi] === 0) ready.push([-hiPre[vi], vi, vi]);
        }
      }
      if (ok && placedCnt === M) {
        let verified = true;
        for (let i = 0; i < M; i++) {
          if (pos[i] < loCur.get(units[i]) || pos[i] > hiPre[i] || !free(pos[i])) {
            verified = false; break;
          }
        }
        if (verified) {
          for (const [a, b] of beforeCur) {
            if (!(pos[unitIdx.get(a)] < pos[unitIdx.get(b)])) { verified = false; break; }
          }
        }
        if (verified) seenArrs.push(pos);
      }
    }
  }

  const loArr = units.map((u) => loCur.get(u));
  const hiArr = units.map((u) => hiCur.get(u));
  const cant = new Set();
  const canIdx = (ai, bi, cap = null) => {
    const bound = cap === null ? hiArr[bi] : cap;
    if (loArr[ai] >= bound) return false;
    for (let s = 0; s < seenArrs.length; s++) {
      const arr = seenArrs[s];
      if (arr[ai] < (cap === null ? arr[bi] : cap)) return true;
    }
    const ck = `${ai}:${bi === null ? "" : bi}:${cap ?? ""}`;
    if (cant.has(ck)) return false;
    let p;
    if (cap === null) {
      p = runPlace("order", units, loCur, hiCur, [...beforeCur, [units[ai], units[bi]]], free);
    } else {
      const h2 = new Map(hiCur);
      h2.set(units[ai], Math.min(hiArr[ai], cap - 1));
      p = runPlace("order", units, loCur, h2, beforeCur, free);
    }
    if (p !== null) pushSeen(p);
    else cant.add(ck);
    return p !== null;
  };

  const N = canon.length;
  const uOfCanon = new Int32Array(N);
  for (let i = 0; i < N; i++) uOfCanon[i] = unitIdx.get(rec.get(canon[i]));

  let hard;
  let succIdx = Array.from({ length: N }, () => []);
  if (broken) {
    const cIdx = new Map(canon.map((e, i) => [e, i]));
    const rLo = canon.map((e) => rawLo.get(e));
    const rHi = canon.map((e) => rawHi.get(e));
    const valid = canon.map((_, i) => rLo[i] <= rHi[i]);
    hard = (u, e) => {
      if (u === e) return false;
      const ui = cIdx.get(u), ei = cIdx.get(e);
      return valid[ui] && valid[ei] && rHi[ui] < rLo[ei];
    };
    for (let i = 0; i < N; i++) {
      if ((i & 31) === 0) checkBudget();
      if (!valid[i]) continue;
      for (let j = 0; j < N; j++) {
        if (i !== j && valid[j] && rHi[i] < rLo[j]) succIdx[i].push(j);
      }
    }
  } else {
    const firstBits = new Uint8Array(M * M);
    for (let xi = 0; xi < M; xi++) {
      checkBudget();
      const row = xi * M;
      for (let yi = 0; yi < M; yi++) {
        if ((yi & 511) === 0) checkBudget();
        if (xi === yi) continue;
        if (!canIdx(yi, xi)) firstBits[row + yi] = 1;
      }
    }
    const uToCanon = Array.from({ length: M }, () => []);
    for (let i = 0; i < N; i++) uToCanon[uOfCanon[i]].push(i);
    for (let xi = 0; xi < M; xi++) {
      checkBudget();
      const row = xi * M;
      for (let yi = 0; yi < M; yi++) {
        if (!firstBits[row + yi]) continue;
        const fromList = uToCanon[xi], toList = uToCanon[yi];
        for (let a = 0; a < fromList.length; a++) {
          const fi = fromList[a];
          for (let b = 0; b < toList.length; b++) succIdx[fi].push(toList[b]);
        }
      }
    }
    hard = (u, e) => {
      const ru = unitIdx.get(rec.get(u)), re = unitIdx.get(rec.get(e));
      return ru !== re && firstBits[ru * M + re] === 1;
    };
  }

  const reach = new Map();
  const vis = new Int32Array(N);
  let markV = 0;
  for (let i = 0; i < N; i++) {
    if ((i & 15) === 0) checkBudget();
    markV++;
    const got = new Set();
    const todo = [...succIdx[i]];
    let hops = 0;
    while (todo.length) {
      if ((++hops & 1023) === 0) checkBudget();
      const x = todo.pop();
      if (vis[x] !== markV) {
        vis[x] = markV;
        got.add(canon[x]);
        const nxList = succIdx[x];
        for (let k = 0; k < nxList.length; k++) todo.push(nxList[k]);
      }
    }
    reach.set(canon[i], got);
  }

  const past = (e, ds) => (broken ? rawLo.get(e) >= ds : !canIdx(unitIdx.get(rec.get(e)), null, ds));
  const span = (u, e) => {
    if (u.kind === "action" || u.seq !== null || e.kind !== "action" || reach.get(e).has(u)) return false;
    return e.t >= u.t || (u.ds !== null && past(e, u.ds));
  };

  const keptSet = new Set(kept);
  hard.contra = kept.filter(([s, w]) => s.t > w.t);
  hard.dropped = named.filter((p) => !keptSet.has(p));
  hard.broken = broken;
  hard.past = past;
  hard.counts = counts;
  hard.succByNode = new Map(canon.map((e, i) => [e, succIdx[i].map((j) => canon[j])]));
  return { hard, span, reach };
}

export function step(poolIn, opts = {}) {
  const deadlineAt = opts?.deadlineAt || 0;
  const pool = [...poolIn];
  const N = pool.length;
  const { hard, span, reach } = relations(pool, opts);
  const contra = hard.contra;
  const tm = new Array(N);
  for (let i = 0; i < N; i++) {
    const e = pool[i];
    let m = e.t;
    for (const x of reach.get(e)) if (x.t < m) m = x.t;
    tm[i] = m;
  }
  const lead = new Array(N);
  for (let i = 0; i < N; i++) {
    const e = pool[i];
    const t = tm[i];
    let best = e.t === t ? e : null;
    for (const x of reach.get(e)) {
      if (x.t === t && (best === null || cmpKey(x, best) < 0)) best = x;
    }
    lead[i] = [best, e];
  }

  // Precompute directed graphs for incremental in-degree tracking & O(V+E) Kosaraju SCC
  const poolIdx = new Map(pool.map((e, i) => [e, i]));
  const hardSucc = Array.from({ length: N }, () => []);
  const hardPred = Array.from({ length: N }, () => []);
  const spanSucc = Array.from({ length: N }, () => []);
  const spanPred = Array.from({ length: N }, () => []);
  const hardIn = new Int32Array(N);
  const spanIn = new Int32Array(N);
  for (let i = 0; i < N; i++) {
    if (deadlineAt && (i & 15) === 0 && Date.now() > deadlineAt) throw new ThreadBudgetError();
    const ei = pool[i];
    const hsNodes = hard.succByNode.get(ei) || [];
    for (let k = 0; k < hsNodes.length; k++) {
      const j = poolIdx.get(hsNodes[k]);
      if (j !== undefined && j !== i) {
        hardSucc[i].push(j);
        hardPred[j].push(i);
        hardIn[j]++;
      }
    }
    if (ei.kind !== "action" && ei.seq === null) {
      for (let j = 0; j < N; j++) {
        if (deadlineAt && (j & 63) === 0 && Date.now() > deadlineAt) throw new ThreadBudgetError();
        if (i !== j && pool[j].kind === "action" && span(ei, pool[j])) {
          spanSucc[i].push(j);
          spanPred[j].push(i);
          spanIn[j]++;
        }
      }
    }
  }

  const alive = new Uint8Array(N).fill(1);
  const vis1 = new Int32Array(N);
  const compId = new Int32Array(N);
  let sccEpoch = 0;

  const placed = [];
  const dropped = [];
  for (let done = 0; done < N; done++) {
    if (deadlineAt && Date.now() > deadlineAt) throw new ThreadBudgetError();
    const r = [];
    let s = [];
    for (let i = 0; i < N; i++) {
      if (!alive[i] || hardIn[i] !== 0) continue;
      r.push(i);
      if (spanIn[i] === 0) s.push(i);
    }
    if (!r.length) throw new Error("no event allowed next");

    if (s.length < r.length) {
      // Exact source-SCC filter (equivalent to forall u in anc(v): v in anc(u)) in O(V + E)
      sccEpoch++;
      const order = [];
      for (let start = 0; start < N; start++) {
        if (!alive[start] || vis1[start] === sccEpoch) continue;
        const stk = [start, 0];
        vis1[start] = sccEpoch;
        while (stk.length) {
          const state = stk.pop();
          const u = stk.pop();
          const hs = hardSucc[u], ss = spanSucc[u];
          const total = hs.length + ss.length;
          if (state < total) {
            stk.push(u, state + 1);
            const v = state < hs.length ? hs[state] : ss[state - hs.length];
            if (alive[v] && vis1[v] !== sccEpoch) {
              vis1[v] = sccEpoch;
              stk.push(v, 0);
            }
          } else {
            order.push(u);
          }
        }
      }
      compId.fill(-1);
      let compCount = 0;
      for (let oi = order.length - 1; oi >= 0; oi--) {
        const root = order[oi];
        if (compId[root] !== -1) continue;
        const cid = compCount++;
        const stk = [root];
        compId[root] = cid;
        while (stk.length) {
          const u = stk.pop();
          const hp = hardPred[u], sp = spanPred[u];
          for (let k = 0; k < hp.length; k++) {
            const p = hp[k];
            if (alive[p] && compId[p] === -1) { compId[p] = cid; stk.push(p); }
          }
          for (let k = 0; k < sp.length; k++) {
            const p = sp[k];
            if (alive[p] && compId[p] === -1) { compId[p] = cid; stk.push(p); }
          }
        }
      }
      const compHasIn = new Uint8Array(compCount);
      for (let v = 0; v < N; v++) {
        if (!alive[v]) continue;
        const cv = compId[v];
        if (compHasIn[cv]) continue;
        const hp = hardPred[v], sp = spanPred[v];
        let hit = false;
        for (let k = 0; k < hp.length; k++) {
          const p = hp[k];
          if (alive[p] && compId[p] !== cv) { hit = true; break; }
        }
        if (!hit) {
          for (let k = 0; k < sp.length; k++) {
            const p = sp[k];
            if (alive[p] && compId[p] !== cv) { hit = true; break; }
          }
        }
        if (hit) compHasIn[cv] = 1;
      }
      s = r.filter((i) => !compHasIn[compId[i]]);
    }

    let minT = INF;
    for (let k = 0; k < s.length; k++) if (tm[s[k]] < minT) minT = tm[s[k]];
    const tied = [];
    for (let k = 0; k < s.length; k++) if (tm[s[k]] === minT) tied.push(s[k]);
    let allAct = true;
    for (let k = 0; k < tied.length; k++) if (pool[tied[k]].kind !== "action") { allAct = false; break; }
    let nxtIdx = tied[0];
    for (let k = 1; k < tied.length; k++) {
      const candIdx = tied[k];
      const cmp = allAct ? cmpLead(lead[candIdx], lead[nxtIdx]) : cmpKey(pool[candIdx], pool[nxtIdx]);
      if (cmp < 0) nxtIdx = candIdx;
    }
    const nxt = pool[nxtIdx];
    const sp = spanPred[nxtIdx];
    if (sp.length) {
      const dropHere = [];
      for (let k = 0; k < sp.length; k++) if (alive[sp[k]]) dropHere.push(pool[sp[k]]);
      if (dropHere.length) {
        dropHere.sort(cmpKey);
        for (const u of dropHere) dropped.push([u, nxt]);
      }
    }
    alive[nxtIdx] = 0;
    const hs = hardSucc[nxtIdx];
    for (let k = 0; k < hs.length; k++) hardIn[hs[k]]--;
    const ss = spanSucc[nxtIdx];
    for (let k = 0; k < ss.length; k++) spanIn[ss[k]]--;
    placed.push(nxt);
  }

  const replies = [];
  const replyTm = new Map();
  for (let i = 0; i < N; i++) {
    if (pool[i].kind !== "action") replyTm.set(pool[i], tm[i]);
  }
  for (const e of placed) if (e.kind !== "action") replies.push(e);
  const ties = [];
  for (const x of replies) {
    for (const y of replies) {
      if (x !== y && replyTm.get(y) >= replyTm.get(x) && !reach.get(y).has(x) && !reach.get(x).has(y)) {
        ties.push([x, y]);
      }
    }
  }
  const last = replies.filter((r) => placed.every((e) => e === r || reach.get(e).has(r)));

  placed.dropped = dropped;
  placed.contra = contra;
  placed.unkept = hard.dropped;
  placed.broken = hard.broken;
  placed.counts = { ...hard.counts };
  placed.tests = hard.counts.order;
  placed.ties = ties;
  placed.last = last;
  return placed;
}

export function fold(placed) {
  const last = new Map();
  for (const e of placed) if (e.own !== null) last.set(e.own, e);
  return placed.filter((e) => e.own === null || last.get(e.own) === e);
}

export function mark(placed, pending = false, unfinished = false) {
  const lost = new Set((placed.dropped || []).filter(([, v]) => v.kind === "action").map(([u]) => u.id));
  const contra = placed.contra || [];
  const ties = placed.ties || [];
  const proven = new Set((placed.last || []).map((e) => e.id));
  const broken = Boolean(placed.broken);
  const raw = [...placed];
  const folded = fold(placed);
  let j = -1;
  for (let i = folded.length - 1; i >= 0; i--) {
    if (folded[i].kind !== "action") {
      j = i;
      break;
    }
  }
  if (j < 0) return [0, 0, null];
  const r = folded[j];
  const pos = new Map(raw.map((e, i) => [e.id, i]));
  const clash = !proven.has(r.id) && contra.some(([s, w]) => r.id === w.id || (pos.get(r.id) > pos.get(s.id) && r.t <= s.t));
  const tied = ties.some(([x]) => x.id === r.id);
  const on = r.kind === "items" && j === folded.length - 1 && !pending && !unfinished && !lost.has(r.id) && !clash && !tied && !broken;
  return [on ? r.n : 0, on ? 1 : 0, r.id];
}

export function order(placed) {
  return fold(placed).map(label);
}

// ==================== 2. Strict footer plan-table parser ====================

function splitTableRow(line) {
  let s = line.trim();
  if (!s.includes("|")) return null;
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  const cells = [];
  let cur = "";
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "\\" && i + 1 < s.length && s[i + 1] === "|") {
      cur += "|";
      i++;
    } else if (s[i] === "|") {
      cells.push(cur.trim());
      cur = "";
    } else {
      cur += s[i];
    }
  }
  cells.push(cur.trim());
  return cells;
}

function isSeparatorRow(cells) {
  return Boolean(cells && cells.length >= 2 && cells.every((c) => /^:?-{1,}:?$/.test(c.trim())));
}

function stripInlineMarkup(s) {
  return String(s || "")
    .replace(/<[^>]+>/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function extractTopic(cell) {
  const plain = stripInlineMarkup(cell);
  if (isNoneValue(plain)) return "";
  // Prefer leading "N. Topic" before a middle dot or long explanation, falling back to clean snippet.
  const dotIdx = plain.indexOf(" · ");
  let head = dotIdx > 0 && dotIdx <= 64 ? plain.slice(0, dotIdx).trim() : plain;
  head = head.replace(/\s*\(still open\)\s*$/i, "").trim();
  if (head.length > 72) head = `${head.slice(0, 69).trimEnd()}…`;
  return head;
}

const VERDICT_PLAIN_RE = /^[^\p{L}\p{N}]*(?:Done|(?:Not (?:yet )?)?Safe to settle|Don['’]?t settle yet|Do not settle yet|(?:Not )?Wrapped up|Read first|Settle (?:after|but) reading)\b/iu;

function isVerdictHeader(headerCells) {
  if (!headerCells || headerCells.length < 3) return false;
  const h0 = headerCells[0];
  return /itemprop\s*=\s*["'][^"']*\bsettle-(?:yes|no|read)\b/i.test(h0)
    || VERDICT_PLAIN_RE.test(stripInlineMarkup(h0));
}

function isNeedsYouLabel(cell) {
  const plain = stripInlineMarkup(cell).toLowerCase();
  return plain === "needs you";
}

function isIndentedCodeLine(line) {
  return /^(?: {4}| {0,3}\t)/.test(line);
}

function parseFenceOpen(line) {
  const m = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
  if (!m) return null;
  const ch = m[1][0];
  if (ch === "`" && m[2].includes("`")) return null;
  return { ch, len: m[1].length };
}

function isFenceClose(line, fence) {
  const m = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
  return Boolean(m && m[1][0] === fence.ch && m[1].length >= fence.len);
}

function parseTableItemsFromLines(lines, startIdx) {
  const items = [];
  let inNeeds = false;
  let i = startIdx;
  for (; i < lines.length; i++) {
    if (isIndentedCodeLine(lines[i])) break;
    const raw = lines[i].trim();
    if (!raw) break;
    if (/^<sub\b/i.test(raw)) break;
    if (/^<\/?details\b|^<summary\b/i.test(raw)) break;
    const cells = splitTableRow(raw);
    if (!cells || cells.length < 2) break;
    const labRaw = stripInlineMarkup(cells[0]);
    if (labRaw) {
      inNeeds = isNeedsYouLabel(cells[0]);
    }
    if (inNeeds) {
      const stepCell = cells[1] ?? "";
      // Handle a single Needs you row that packs a <details> list of items or a single numbered item.
      const detailMatches = [...stepCell.matchAll(/(?:^|<br\s*\/?>|\n)\s*\*\*(\d+)\.\s*([^*<]+?)\*\*/gi)];
      if (detailMatches.length > 1) {
        for (const m of detailMatches) {
          const topic = extractTopic(`${m[1]}. ${m[2]}`);
          if (topic) items.push(topic);
        }
      } else {
        const topic = extractTopic(stepCell);
        if (topic) items.push(topic);
      }
    }
  }
  return { items, endIdx: i };
}

/**
 * Parse a reply's footer plan table (strictly after the last top-level horizontal rule `---`,
 * matching a 3-column verdict header table and column-1 `Needs you` label + continuation rows).
 * Returns `{ kind: "none" }`, `{ kind: "clear" }`, or `{ kind: "items", n, topics, more }`.
 */
const CM_HTML_BLOCK_OPEN = /^ {0,3}<\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|pre|script|search|section|style|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?:\s|\/?>|$)/i;
const CM_RAW_HTML_OPEN = /^ {0,3}<(pre|script|style|textarea)(?:[\s>]|$)/i;
const FOOTER_PRECHECK_RE = /\bdone\b|\bwrapped\s+up\b|settle\s+(?:after|but)\s+read|settle-(?:yes|no|read)|safe[^|\n]{0,16}settle|don['’]t[^|\n]{0,16}settle|read\s+first|needs\s+you(?:\*\*|__)?\s*:/i;

function isAnySepRow(cells) {
  return Boolean(cells && cells.length >= 1 && cells.every((c) => /^:?-{1,}:?$/.test(c.trim())));
}

function lineIndent(line) {
  let col = 0;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === " ") col++;
    else if (ch === "\t") col += 4 - (col % 4);
    else break;
  }
  return col;
}

function parseListItemIndent(line) {
  const m = /^( {0,3})([-+*]|\d{1,9}[.)])([ \t]+|$)/.exec(line);
  if (!m) return null;
  const base = m[1].length + m[2].length;
  const ws = m[3];
  if (!ws) return base + 1;
  let col = base;
  for (let i = 0; i < ws.length; i++) {
    if (ws[i] === " ") col++;
    else if (ws[i] === "\t") col += 4 - (col % 4);
  }
  if (!line.slice(m[0].length).trim()) return base + 1;
  return (col - base) >= 5 ? base + 1 : col;
}

/**
 * Strip inline backtick spans and HTML comments from one line (updating `commentState.open`),
 * then return the cleaned fragment plus the net `<details>` / `</details>` sequence on that line.
 */
function stripCommentsAndCode(rawLine, commentState) {
  let s = rawLine;
  if (commentState.open) {
    const end = s.indexOf("-->");
    if (end < 0) return "";
    commentState.open = false;
    s = s.slice(end + 3);
  }
  // Remove inline backtick spans before scanning HTML comments so `<!--` in inline code does not open a comment.
  s = s.replace(/`+[^`]*`+/g, "");
  let out = "";
  let pos = 0;
  while (pos < s.length) {
    const open = s.indexOf("<!--", pos);
    if (open < 0) {
      out += s.slice(pos);
      break;
    }
    out += s.slice(pos, open);
    // CommonMark §4.6: `<!-->` and `<!--->` close on the same token.
    if (s.startsWith("<!-->", open)) { pos = open + 5; continue; }
    if (s.startsWith("<!--->", open)) { pos = open + 6; continue; }
    const close = s.indexOf("-->", open + 4);
    if (close < 0) {
      commentState.open = true;
      break;
    }
    pos = close + 3;
  }
  return out;
}

function applyDetailsTags(cleanLine, depth) {
  const tagRe = /<\/?details(?:\s|\/?>|$)/gi;
  let d = depth;
  let m;
  while ((m = tagRe.exec(cleanLine)) !== null) {
    if (m[0][1] === "/") d = Math.max(0, d - 1);
    else d++;
  }
  return d;
}

function needsFromFooter(footer) {
  return {
    kind: footer.needsCount ? "items" : "clear",
    n: footer.needsCount,
    topics: footer.needsItems.slice(0, 5),
    more: Math.max(0, footer.needsCount - 5),
  };
}

export function parseNeedsFooter(text) {
  // A lean footer has Status, a plan table has a separator cell, and the
  // oldest one-line tables use itemprop. Avoid splitting huge ordinary replies.
  if (typeof text !== "string" || !FOOTER_PRECHECK_RE.test(text)
    || !/\bstatus\b|\|[ \t]*:?-+:?[ \t]*\||\bitemprop\b/i.test(text)) {
    return { kind: "none", n: 0, topics: [], more: 0 };
  }
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let fence = null;
  let rawHtmlEndRe = null;
  const commentState = { open: false };
  let detailsDepth = 0;
  let listIndent = null;
  let inParagraph = false;
  let inTable = false;
  let lastHr = -1;
  let legacyRow = -1;

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    if (fence) {
      if (isFenceClose(rawLine, fence)) fence = null;
      inParagraph = false;
      inTable = false;
      continue;
    }
    if (rawHtmlEndRe) {
      if (rawHtmlEndRe.test(rawLine)) rawHtmlEndRe = null;
      inParagraph = false;
      inTable = false;
      continue;
    }
    if (commentState.open) {
      const rem = stripCommentsAndCode(rawLine, commentState);
      if (rem) detailsDepth = applyDetailsTags(rem, detailsDepth);
      inParagraph = false;
      inTable = false;
      continue;
    }
    const trimmedEnd = rawLine.trimEnd();
    const trimmed = trimmedEnd.trim();
    if (!trimmed) {
      inParagraph = false;
      inTable = false;
      continue;
    }
    // CommonMark §5.2: lines indented to or beyond the active list item's content indent belong to that list item.
    if (listIndent !== null) {
      if (lineIndent(rawLine) >= listIndent) {
        inParagraph = false;
        inTable = false;
        continue;
      }
      // Dropped below the active list indent -> close the list and evaluate this line at top level.
      listIndent = null;
    }
    if (isIndentedCodeLine(rawLine)) {
      if (!inParagraph) inTable = false;
      continue;
    }
    const opened = parseFenceOpen(rawLine);
    if (opened) {
      fence = opened;
      inParagraph = false;
      inTable = false;
      continue;
    }
    const rawOpen = CM_RAW_HTML_OPEN.exec(rawLine);
    if (rawOpen) {
      const endRe = new RegExp(`<\\/${rawOpen[1]}\\s*>`, "i");
      if (!endRe.test(rawLine)) rawHtmlEndRe = endRe;
      inParagraph = false;
      inTable = false;
      continue;
    }
    if (/^ {0,3}<!--/.test(rawLine)) {
      const rem = stripCommentsAndCode(rawLine, commentState);
      if (rem) detailsDepth = applyDetailsTags(rem, detailsDepth);
      inParagraph = false;
      inTable = false;
      continue;
    }
    // CommonMark §4.3: `---` immediately after a paragraph line is a Setext H2 underline, NOT a thematic break.
    if (inParagraph && /^ {0,3}(?:=+|-+)[ \t]*$/.test(trimmedEnd)) {
      inParagraph = false;
      inTable = false;
      continue;
    }
    if (/^ {0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/.test(trimmedEnd)) {
      if (detailsDepth === 0) lastHr = i;
      inParagraph = false;
      inTable = false;
      continue;
    }
    if (/^ {0,3}<\/?details(?:\s|\/?>|$)/i.test(rawLine) || (detailsDepth > 0 && /<\/details\s*>/i.test(rawLine))) {
      const clean = stripCommentsAndCode(rawLine, commentState);
      detailsDepth = applyDetailsTags(clean, detailsDepth);
      inParagraph = false;
      inTable = false;
      continue;
    }
    const liIndent = parseListItemIndent(rawLine);
    if (liIndent !== null) {
      listIndent = liIndent;
      inParagraph = false;
      inTable = false;
      continue;
    }
    if (
      /^ {0,3}#{1,6}(?:[ \t]|$)/.test(rawLine)
      || /^ {0,3}>/.test(rawLine)
      || CM_HTML_BLOCK_OPEN.test(rawLine)
      || /^ {0,3}<[!?]/.test(rawLine)
    ) {
      inParagraph = false;
      inTable = false;
      continue;
    }
    if (detailsDepth === 0 && trimmed.startsWith("|") && /itemprop\s*=\s*["'][^"']*\bsettle-(?:yes|no|read)\b/i.test(trimmed)) {
      legacyRow = i;
    }
    if (inTable) {
      if (rawLine.includes("|")) {
        inParagraph = false;
        continue;
      }
      inTable = false;
    }
    if (rawLine.includes("|") && i + 1 < lines.length && lines[i + 1].includes("-") && /^[ \t|:\-]+$/.test(lines[i + 1]) && !isIndentedCodeLine(lines[i + 1])) {
      const hCells = splitTableRow(rawLine);
      const sCells = splitTableRow(lines[i + 1]);
      if (hCells && sCells && isAnySepRow(sCells) && hCells.length === sCells.length) {
        inTable = true;
        inParagraph = false;
        continue;
      }
    }
    inParagraph = true;
  }
  // Old single-row itemprop footers can omit the rule and separator.
  // Only recover outstanding asks here. An example must not clear a request.
  const legacyAsks = () => {
    const old = legacyRow > lastHr && parseLegacyItempropTail(lines.slice(legacyRow));
    return old?.needsCount ? needsFromFooter(old) : { kind: "none", n: 0, topics: [], more: 0 };
  };
  if (lastHr < 0) return legacyAsks();

  // Find the first non-blank line after the last top-level HR; match either the Zero-Cruft lean
  // 3-line footer (`- **Status:**` / `- **Needs you:**`) OR the legacy 3-column verdict plan table.
  let idx = lastHr + 1;
  while (idx < lines.length && !lines[idx].trim()) idx++;
  if (idx >= lines.length) return { kind: "none", n: 0, topics: [], more: 0 };
  if (isIndentedCodeLine(lines[idx])) {
    return { kind: "none", n: 0, topics: [], more: 0 };
  }

  const lean = parseLeanFooterLines(lines, idx);
  if (lean) return needsFromFooter(lean);

  if (idx + 1 >= lines.length || isIndentedCodeLine(lines[idx + 1])) return legacyAsks();
  const headerCells = splitTableRow(lines[idx]);
  const sepCells = splitTableRow(lines[idx + 1]);
  if (!isVerdictHeader(headerCells) || !isSeparatorRow(sepCells) || headerCells.length !== sepCells.length) {
    return legacyAsks();
  }

  const { items, endIdx } = parseTableItemsFromLines(lines, idx + 2);
  items.unshift(...inlineNeeds(headerCells.slice(1)));

  // Also allow immediately following footer <details> sibling(s) whose <summary> (same line or following line)
  // explicitly names Needs you items (e.g., long Thread health watch lists folded after the plan table).
  let tailIdx = endIdx;
  for (;;) {
    while (tailIdx < lines.length && !lines[tailIdx].trim()) tailIdx++;
    if (tailIdx >= lines.length || isIndentedCodeLine(lines[tailIdx]) || !/^<details\b/i.test(lines[tailIdx].trim())) {
      break;
    }
    const detCommentState = { open: false };
    const openClean = stripCommentsAndCode(lines[tailIdx], detCommentState);
    let foldDepth = applyDetailsTags(openClean, 0);
    let summaryText = openClean.trim();
    let bodyStart = tailIdx + 1;
    // R7 B4 & R11 B3 fix: handle one-line `<details><summary>...</summary></details>` AND multi-line `<details>\n<summary>...</summary>`
    if (foldDepth > 0 && !/<\/summary>/i.test(summaryText)) {
      let sIdx = tailIdx + 1;
      const parts = [summaryText];
      while (sIdx < lines.length && sIdx <= tailIdx + 6) {
        const sClean = stripCommentsAndCode(lines[sIdx], detCommentState);
        const sLine = sClean.trim();
        if (/^<\/details>/i.test(sLine) || sLine.startsWith("|")) break;
        foldDepth = applyDetailsTags(sClean, foldDepth);
        if (sLine) parts.push(sLine);
        sIdx++;
        if (foldDepth === 0 || /<\/summary>/i.test(sLine)) break;
      }
      summaryText = parts.join(" ");
      bodyStart = sIdx;
    }
    const sumMatch = /<summary\b[^>]*>([\s\S]*?)<\/summary>/i.exec(summaryText);
    const sumInner = sumMatch ? sumMatch[1] : summaryText;
    const isNeedsFold = /needs\s+you/i.test(stripInlineMarkup(sumInner)) && !/itemprop\s*=\s*["']made["']/i.test(summaryText);
    // If the disclosure already closed on its opening/summary line (e.g. `<details><summary>Notes</summary></details>`),
    // skip straight to the next sibling without consuming following disclosures.
    if (foldDepth === 0) {
      tailIdx = bodyStart;
      continue;
    }
    let j = bodyStart;
    let detFence = null;
    let detRawHtmlEndRe = null;
    let inNeedsRun = false;
    while (j < lines.length && foldDepth > 0) {
      const rawLine = lines[j];
      if (detFence) {
        if (isFenceClose(rawLine, detFence)) detFence = null;
        j++;
        continue;
      }
      if (detRawHtmlEndRe) {
        if (detRawHtmlEndRe.test(rawLine)) detRawHtmlEndRe = null;
        j++;
        continue;
      }
      if (detCommentState.open) {
        const rem = stripCommentsAndCode(rawLine, detCommentState);
        if (rem) foldDepth = applyDetailsTags(rem, foldDepth);
        j++;
        continue;
      }
      if (isIndentedCodeLine(rawLine)) { j++; continue; }
      const opened = parseFenceOpen(rawLine);
      if (opened) { detFence = opened; j++; continue; }
      const rawOpen = CM_RAW_HTML_OPEN.exec(rawLine);
      if (rawOpen) {
        const endRe = new RegExp(`<\\/${rawOpen[1]}\\s*>`, "i");
        if (!endRe.test(rawLine)) detRawHtmlEndRe = endRe;
        j++;
        continue;
      }
      if (/^ {0,3}<!--/.test(rawLine)) {
        const rem = stripCommentsAndCode(rawLine, detCommentState);
        if (rem) foldDepth = applyDetailsTags(rem, foldDepth);
        j++;
        continue;
      }
      const cleanLine = stripCommentsAndCode(rawLine, detCommentState);
      const nextDepth = applyDetailsTags(cleanLine, foldDepth);
      if (nextDepth !== foldDepth || /^ {0,3}<\/?details(?:\s|\/?>|$)/i.test(cleanLine)) {
        foldDepth = nextDepth;
        inNeedsRun = false;
        j++;
        continue;
      }
      if (isNeedsFold && foldDepth === 1) {
        const line = rawLine.trim();
        const cells = splitTableRow(line);
        if (cells && cells.length >= 2 && !isSeparatorRow(cells)) {
          const col0Plain = stripInlineMarkup(cells[0]);
          if (isNeedsYouLabel(cells[0])) {
            inNeedsRun = true;
            const topic = extractTopic(cells[1]);
            if (topic) items.push(topic);
          } else if (/^\d+\.?(?:\s|$)/.test(col0Plain)) {
            inNeedsRun = false;
            const topic = extractTopic(`${cells[0]} ${cells[1]}`);
            if (topic) items.push(topic);
          } else if (!col0Plain) {
            // R6 B2 fix: blank col-1 continuation inside <details> only counts when continuing a Needs you row
            if (inNeedsRun) {
              const topic = extractTopic(cells[1]);
              if (topic) items.push(topic);
            }
          } else {
            // Another explicit col-1 label (e.g. Running, Done, Next) never counts as a Needs you item
            inNeedsRun = false;
          }
        } else if (!line) {
          inNeedsRun = false;
        }
      }
      j++;
    }
    tailIdx = j;
  }

  // A qualifying note can invalidate a positive heading. With no new asks
  // an ambiguous table, like an ambiguous lean footer, changes nothing.
  if (!items.length) {
    return { kind: tableStatus(headerCells).verdict ? "clear" : "none", n: 0, topics: [], more: 0 };
  }
  return {
    kind: "items",
    n: items.length,
    topics: items.slice(0, 5),
    more: Math.max(0, items.length - 5),
  };
}

// ==================== 3. Fail-safe card-answer authorship (c32 run_intervals) ====================

export function parseIsoSec(iso) {
  if (typeof iso !== "string" || !iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms / 1000 : null;
}

/**
 * Shared 3-pass fail-safe 1-to-1 card authorship resolver (exact port of c32 run_intervals.py):
 *  - Pass 1 (liveMap): live-recorded request_id -> command_id links (persisted across restarts).
 *  - Pass 2 (keptEvents): kept `runtime-request.updated` (status === 'resolved') links.
 *    Validates resolved request, accepted `runtime-request.respond` receipt, non-null IDs,
 *    all 3 thread IDs equal, and sequence compatibility against kept opening/pending/resolve seqs.
 *    Any invalid/malformed/cross-thread/duplicate/conflicting link quarantines BOTH sides and
 *    drops conflicted bindings -> fails safe to `'andy'`.
 *  - Pass 3 (pruned 1 s fallback): over untouched unreserved & unconflicted pairs ONLY, FIRST
 *    excluding any `(req, rec)` violating a kept opening/pending (`open_sq >= rec_rs`) or resolve
 *    (`res_sq > rec_rs`) sequence BEFORE testing strict bidirectional uniqueness (<= 1.0 s).
 */
export function resolveCardAuthorship({ requests = [], receipts = [], keptEvents = [], liveMap = null }) {
  const validTid = (t) => typeof t === "string" && t.length > 0;
  const reqInfo = new Map(); // rrid -> { tid, tSec }
  for (const r of requests) {
    if (r.status === "resolved" && typeof r.runtime_request_id === "string" && r.runtime_request_id) {
      reqInfo.set(r.runtime_request_id, {
        tid: validTid(r.thread_id) ? r.thread_id : null,
        tSec: parseIsoSec(r.resolved_at),
      });
    }
  }
  const recInfo = new Map(); // cid -> { tid, tSec, rs }
  for (const rc of receipts) {
    if (
      rc.command_type === "runtime-request.respond"
      && rc.status === "accepted"
      && rc.aggregate_kind === "thread"
      && typeof rc.command_id === "string"
      && rc.command_id
    ) {
      recInfo.set(rc.command_id, {
        tid: validTid(rc.aggregate_id) ? rc.aggregate_id : null,
        tSec: parseIsoSec(rc.accepted_at),
        rs: Number.isInteger(rc.result_sequence) ? rc.result_sequence : null,
      });
    }
  }

  const keptResolved = [];
  const reqOpenSeqs = new Map(); // `${tid}\0${rrid}` -> number[]
  const reqResSeqs = new Map();
  const pushSeq = (map, tid, rrid, sq) => {
    if (!validTid(tid)) return;
    const k = `${tid}\0${rrid}`;
    let arr = map.get(k);
    if (!arr) { arr = []; map.set(k, arr); }
    arr.push(sq);
  };
  for (const ev of keptEvents) {
    if (ev.event_type !== "runtime-request.updated") continue;
    const rrid = ev.requestId ?? null;
    const sq = Number.isInteger(ev.sequence) ? ev.sequence : null;
    const evTid = validTid(ev.stream_id) ? ev.stream_id : null;
    const aggKind = ev.aggregate_kind === undefined ? "thread" : ev.aggregate_kind;
    if (ev.status === "resolved") {
      keptResolved.push({ sq, rrid, cid: ev.command_id ?? null, tid: evTid, aggKind });
      if (aggKind === "thread" && rrid && sq !== null) pushSeq(reqResSeqs, evTid, rrid, sq);
    } else if (aggKind === "thread" && rrid && sq !== null) {
      pushSeq(reqOpenSeqs, evTid, rrid, sq);
    }
  }

  const bindings = new Map(); // rrid -> [cid, source]
  const recOwner = new Map(); // cid -> rrid
  const reservedReqs = new Set();
  const reservedRecs = new Set();
  const conflictedReqs = new Set();
  const conflictedRecs = new Set();
  const conflictedReqRecs = new Map(); // rrid -> Set<cid> (R5 B3: exact per-request receipts, never O(N^2) broadcast)
  const orphanConflictedRecs = new Set();
  const conflicts = [];

  const linkConflictRec = (r, c) => {
    let s = conflictedReqRecs.get(r);
    if (!s) { s = new Set(); conflictedReqRecs.set(r, s); }
    if (c != null) s.add(c);
  };

  const quarantine = (rrid, cid) => {
    let attached = false;
    if (rrid != null) {
      conflictedReqs.add(rrid);
      reservedReqs.delete(rrid);
      linkConflictRec(rrid, cid);
      if (cid != null) attached = true;
      const old = bindings.get(rrid);
      if (old) {
        bindings.delete(rrid);
        const oldCid = old[0];
        conflictedRecs.add(oldCid);
        reservedRecs.delete(oldCid);
        linkConflictRec(rrid, oldCid);
        if (recOwner.get(oldCid) === rrid) recOwner.delete(oldCid);
      }
    }
    if (cid != null) {
      conflictedRecs.add(cid);
      reservedRecs.delete(cid);
      const oldRr = recOwner.get(cid);
      if (oldRr != null) {
        recOwner.delete(cid);
        conflictedReqs.add(oldRr);
        reservedReqs.delete(oldRr);
        bindings.delete(oldRr);
        linkConflictRec(oldRr, cid);
        attached = true;
      }
      if (!attached) orphanConflictedRecs.add(cid);
    }
  };

  const seqCompatible = (tid, rrid, recRs) => {
    if (recRs === null) return true;
    if (!validTid(tid)) return false;
    const k = `${tid}\0${rrid}`;
    const opens = reqOpenSeqs.get(k);
    if (opens && opens.some((s) => s >= recRs)) return false;
    const ress = reqResSeqs.get(k);
    if (ress && ress.some((s) => s > recRs)) return false;
    return true;
  };

  // Pass 1: live-recorded map (supports string cid, { cid, tid }, or quarantined { conflict: true, cids })
  if (liveMap) {
    const entries = liveMap instanceof Map ? [...liveMap.entries()] : Object.entries(liveMap);
    entries.sort(([a], [b]) => cmpStr(a, b));
    for (const [rrid, rawVal] of entries) {
      if (rawVal && typeof rawVal === "object" && rawVal.conflict) {
        const cids = Array.isArray(rawVal.cids) ? rawVal.cids : [];
        conflicts.push(["live_link_conflict", rrid, cids]);
        quarantine(rrid, null);
        for (const c of cids) quarantine(rrid, c);
        continue;
      }
      const cid = typeof rawVal === "string" ? rawVal : (rawVal && typeof rawVal === "object" ? rawVal.cid : null);
      const hasEntryTidProp = Boolean(rawVal && typeof rawVal === "object" && Object.hasOwn(rawVal, "tid"));
      const entryTid = hasEntryTidProp && validTid(rawVal.tid) ? rawVal.tid : null;
      if (!cid || typeof cid !== "string" || (hasEntryTidProp && !entryTid)) {
        conflicts.push(["live_missing_cid_or_tid", rrid, cid]);
        quarantine(rrid, typeof cid === "string" ? cid : null);
        continue;
      }
      if (!reqInfo.has(rrid)) {
        conflicts.push(["live_request_missing_or_unresolved", rrid, cid]);
        quarantine(rrid, cid);
        continue;
      }
      if (!recInfo.has(cid)) {
        conflicts.push(["live_receipt_missing_or_unaccepted", rrid, cid]);
        quarantine(rrid, cid);
        continue;
      }
      const rq = reqInfo.get(rrid), rc = recInfo.get(cid);
      if (!validTid(rq.tid) || !validTid(rc.tid) || rq.tid !== rc.tid || (entryTid && entryTid !== rq.tid) || !seqCompatible(rq.tid, rrid, rc.rs)) {
        conflicts.push(["live_receipt_foreign_or_seq", cid, rrid]);
        quarantine(rrid, cid);
        continue;
      }
      if (recOwner.has(cid) && recOwner.get(cid) !== rrid) {
        const prev = recOwner.get(cid);
        conflicts.push(["live_receipt_reused", cid, prev, rrid]);
        quarantine(prev, cid);
        quarantine(rrid, cid);
        continue;
      }
      if (conflictedRecs.has(cid) || conflictedReqs.has(rrid)) {
        conflicts.push(["live_receipt_reused", cid, null, rrid]);
        quarantine(rrid, cid);
        continue;
      }
      bindings.set(rrid, [cid, "live"]);
      recOwner.set(cid, rrid);
      reservedReqs.add(rrid);
      reservedRecs.add(cid);
    }
  }

  // Pass 2: kept runtime-request.updated (resolved) links
  const keptByReq = new Map();
  const keptByRec = new Map();
  const addSet = (m, k, v) => {
    let s = m.get(k);
    if (!s) { s = new Set(); m.set(k, s); }
    s.add(v);
  };
  for (const row of keptResolved) {
    if (row.aggKind !== "thread") {
      conflicts.push(["kept_resolve_wrong_aggregate", row.sq, row.aggKind, row.tid, row.cid, row.rrid]);
      quarantine(row.rrid, row.cid);
      continue;
    }
    if (!row.rrid || !row.cid || !validTid(row.tid)) {
      conflicts.push(["kept_resolve_missing_id", row.sq, row.tid, row.cid, row.rrid]);
      quarantine(row.rrid, row.cid);
      continue;
    }
    const rq = reqInfo.get(row.rrid);
    const rc = recInfo.get(row.cid);
    if (!rq || !rc || !validTid(rq.tid) || !validTid(rc.tid) || rq.tid !== row.tid || rc.tid !== row.tid || !seqCompatible(row.tid, row.rrid, rc.rs)) {
      conflicts.push(["kept_resolve_invalid_or_cross_thread", row.sq, row.rrid, row.cid, row.tid]);
      quarantine(row.rrid, row.cid);
      continue;
    }
    addSet(keptByReq, row.rrid, row.cid);
    addSet(keptByRec, row.cid, row.rrid);
  }
  for (const [cid, rrids] of [...keptByRec.entries()].sort(([a], [b]) => cmpStr(a, b))) {
    if (rrids.size > 1) {
      conflicts.push(["kept_receipt_reused", cid, [...rrids].sort()]);
      for (const rr of rrids) quarantine(rr, cid);
    }
  }
  for (const [rrid, cids] of [...keptByReq.entries()].sort(([a], [b]) => cmpStr(a, b))) {
    if (cids.size > 1) {
      conflicts.push(["kept_request_multi_receipt", rrid, [...cids].sort()]);
      for (const cid of cids) quarantine(rrid, cid);
    }
  }
  for (const [rrid, cids] of [...keptByReq.entries()].sort(([a], [b]) => cmpStr(a, b))) {
    if (cids.size !== 1) continue;
    const cid = [...cids][0];
    if (conflictedReqs.has(rrid) || conflictedRecs.has(cid)) {
      quarantine(rrid, cid);
      continue;
    }
    if (reservedReqs.has(rrid)) {
      if (bindings.get(rrid)?.[0] !== cid) {
        conflicts.push(["live_kept_mismatch", rrid, bindings.get(rrid)?.[0], cid]);
        quarantine(rrid, cid);
      }
      continue;
    }
    if (reservedRecs.has(cid)) {
      const prev = recOwner.get(cid);
      conflicts.push(["live_kept_receipt_collision", cid, prev, rrid]);
      quarantine(prev, cid);
      quarantine(rrid, cid);
      continue;
    }
    bindings.set(rrid, [cid, "kept"]);
    recOwner.set(cid, rrid);
    reservedReqs.add(rrid);
    reservedRecs.add(cid);
  }

  // Pass 3: pruned time-window fallback ONLY over untouched unreserved & unconflicted pairs with valid thread_id
  const freeReqsByTid = new Map();
  for (const [rrid, { tid, tSec }] of reqInfo) {
    if (!reservedReqs.has(rrid) && !conflictedReqs.has(rrid) && validTid(tid) && tSec !== null) {
      let arr = freeReqsByTid.get(tid);
      if (!arr) { arr = []; freeReqsByTid.set(tid, arr); }
      arr.push([rrid, tSec]);
    }
  }
  const freeRecsByTid = new Map();
  for (const [cid, { tid, tSec, rs }] of recInfo) {
    if (!reservedRecs.has(cid) && !conflictedRecs.has(cid) && validTid(tid) && tSec !== null) {
      let arr = freeRecsByTid.get(tid);
      if (!arr) { arr = []; freeRecsByTid.set(tid, arr); }
      arr.push([cid, tSec, rs]);
    }
  }
  const candReqs = new Map();
  const candRecs = new Map();
  for (const [tid, recs] of freeRecsByTid) {
    const reqs = freeReqsByTid.get(tid) || [];
    for (const [cid, tA, rs] of recs) {
      const s = new Set();
      for (const [rrid, tR] of reqs) {
        if (Math.abs(tA - tR) <= 1.0 && seqCompatible(tid, rrid, rs)) s.add(rrid);
      }
      candReqs.set(cid, s);
    }
  }
  for (const [tid, reqs] of freeReqsByTid) {
    const recs = freeRecsByTid.get(tid) || [];
    for (const [rrid, tR] of reqs) {
      const s = new Set();
      for (const [cid, tA, rs] of recs) {
        if (Math.abs(tA - tR) <= 1.0 && seqCompatible(tid, rrid, rs)) s.add(cid);
      }
      candRecs.set(rrid, s);
    }
  }
  const ambiguousMcpReqs = new Set();
  const ambiguousUbReqs = new Set();
  for (const [cid, reqs] of [...candReqs.entries()].sort(([a], [b]) => cmpStr(a, b))) {
    if (reqs.size === 1) {
      const rrid = [...reqs][0];
      if (candRecs.get(rrid)?.size === 1) {
        bindings.set(rrid, [cid, "unique_time"]);
        recOwner.set(cid, rrid);
      }
    } else if (reqs.size > 1) {
      for (const rrid of reqs) {
        if (candRecs.get(rrid)?.size !== 1) continue;
        if (cid.startsWith("mcp:")) ambiguousMcpReqs.add(rrid);
        else if ((recInfo.get(cid)?.rs ?? null) !== null) ambiguousUbReqs.add(rrid);
      }
    }
  }

  const coveredRecs = new Set();
  const conflictedPairs = [];
  for (const [rrid, cset] of [...conflictedReqRecs.entries()].sort(([a], [b]) => cmpStr(a, b))) {
    const cids = [...cset].sort(cmpStr);
    for (const c of cids) coveredRecs.add(c);
    conflictedPairs.push([rrid, cids]);
  }
  for (const cid of [...orphanConflictedRecs].sort(cmpStr)) {
    if (!coveredRecs.has(cid)) conflictedPairs.push([`__quarantined_cid:${cid}`, [cid]]);
  }

  return {
    bindings,
    conflicts,
    conflictedReqs: [...conflictedReqs],
    conflictedRecs: [...conflictedRecs],
    conflictedPairs,
    ambiguousMcpReqs,
    ambiguousUbReqs,
    recInfo,
    reqOpenSeqs,
    authorOf(rrid) {
      const b = bindings.get(rrid);
      return b && b[0].startsWith("mcp:") ? "agent" : "andy";
    },
    receiptSeqOf(rrid) {
      const b = bindings.get(rrid);
      if (!b) return null;
      return recInfo.get(b[0])?.rs ?? null;
    },
  };
}

// ==================== 4. Thread event extraction & Rule 7/8 evaluator ====================

const UNFINISHED_RUN_STATUSES = new Set(["queued", "preparing", "starting", "running", "waiting"]);
const COMPACT_SLASH = /^\/compact(?:\s|$)/i;
const NO_TURN_SLASH = /^\/(?:model|clear|help|status|login|logout|cost|config|permissions|doctor|bug|exit|quit)(?:\s|$)/i;

function safeJson(raw) {
  if (typeof raw !== "string" || !raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

function isoMs(iso) {
  if (typeof iso !== "string" || !iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

/** Check whether a resolved user_input request has at least one real (non-"Not now") answer. */
export function hasRealCardAnswer(reqPayload, kind) {
  if (!reqPayload || typeof reqPayload !== "object") return false;
  if (kind === "command") {
    const dec = reqPayload.decision ?? reqPayload.response?.decision;
    return typeof dec === "string" && dec.length > 0 && dec !== "cancel";
  }
  const dec = reqPayload.decision ?? reqPayload.response?.decision;
  if (dec === "cancel") return false;
  const ans = reqPayload.answers ?? reqPayload.response?.answers;
  if (!ans || typeof ans !== "object") return false;
  const vals = Array.isArray(ans) ? ans : Object.values(ans);
  const texts = [];
  for (const v of vals) {
    if (typeof v === "string") {
      texts.push(v.trim());
    } else if (Array.isArray(v)) {
      for (const x of v) if (typeof x === "string") texts.push(x.trim());
    } else if (v && typeof v === "object") {
      if (typeof v.label === "string") texts.push(v.label.trim());
      else if (typeof v.value === "string") texts.push(v.value.trim());
      else if (typeof v.answer === "string") texts.push(v.answer.trim());
    }
  }
  const nonEmpty = texts.filter(Boolean);
  if (!nonEmpty.length) return false;
  return nonEmpty.some((t) => !/^not\s+now\b/i.test(t));
}

/** Match an async-answer:* message_id to its paired runtime_request_id. */
function matchAsyncAnswerReqId(messageId, reqIds) {
  if (typeof messageId !== "string" || !messageId.startsWith("async-answer:")) return null;
  const rest = messageId.slice("async-answer:".length);
  if (reqIds.has(rest)) return rest;
  // T3 appends `:<uuid>` after the runtime_request_id
  const lastColon = rest.lastIndexOf(":");
  if (lastColon > 0) {
    const base = rest.slice(0, lastColon);
    if (reqIds.has(base)) return base;
  }
  for (const rid of reqIds) {
    if (rest === rid || rest.startsWith(`${rid}:`)) return rid;
  }
  return null;
}

/** Fast O(N log N) exact Axiom-6 broken check over the full resolved pool. */
export function isPoolBrokenFast(pool) {
  const canon = [...pool].sort(cmpCanon);
  const rawLo = new Map(canon.map((e) => [e, e.seq !== null ? e.seq : (e.lb !== null ? e.lb + 1 : -INF)]));
  const rawHi = new Map(canon.map((e) => [e, e.seq !== null ? e.seq : (e.ub !== null ? e.ub : INF)]));
  const rec = records(canon);
  const units = canon.filter((e) => rec.get(e) === e);
  const finite = [];
  for (const e of canon) {
    const a = rawLo.get(e), b = rawHi.get(e);
    if (Number.isFinite(a)) finite.push(a);
    if (Number.isFinite(b)) finite.push(b);
    if (e.ds !== null) finite.push(e.ds);
  }
  const minF = finite.length ? finite.reduce((m, v) => (v < m ? v : m), finite[0]) : 0;
  const maxF = finite.length ? finite.reduce((m, v) => (v > m ? v : m), finite[0]) : 0;
  const bottom = minF - units.length - 2;
  const top = maxF + units.length + 2;
  const lo = new Map();
  const hi = new Map();
  const members = new Map(units.map((u) => [u, []]));
  for (const e of canon) members.get(rec.get(e)).push(e);
  for (const u of units) {
    let a = bottom, b = top;
    const runs = new Set();
    for (const e of members.get(u)) {
      if (rawLo.get(e) > a) a = rawLo.get(e);
      if (rawHi.get(e) < b) b = rawHi.get(e);
      if (e.run) runs.add(e.run);
    }
    if (runs.size > 1) return true;
    lo.set(u, a);
    hi.set(u, b);
  }
  const draftOwner = new Map();
  for (const e of canon) {
    if (e.ds !== null) {
      if (draftOwner.has(e.ds) && draftOwner.get(e.ds) !== rec.get(e)) return true;
      draftOwner.set(e.ds, rec.get(e));
    }
  }
  const drafts = new Set(draftOwner.keys());
  const sortedDrafts = [...drafts].sort((a, b) => a - b);
  const nxtFree = new Map();
  const prvFree = new Map();
  for (let i = sortedDrafts.length - 1; i >= 0; i--) {
    const v = sortedDrafts[i];
    nxtFree.set(v, nxtFree.has(v + 1) ? nxtFree.get(v + 1) : v + 1);
  }
  for (let i = 0; i < sortedDrafts.length; i++) {
    const v = sortedDrafts[i];
    prvFree.set(v, prvFree.has(v - 1) ? prvFree.get(v - 1) : v - 1);
  }
  const free = (v) => !drafts.has(v);
  free.up = (v) => (nxtFree.has(v) ? nxtFree.get(v) : v);
  free.dn = (v) => (prvFree.has(v) ? prvFree.get(v) : v);
  return placement(units, lo, hi, [], free) === null;
}

/**
 * Provably-exact suffix reduction for long threads (e.g. 500+ historical runs):
 * Finds a sequence cut `cutSeq` strictly below the newest plan-table reply's window such that:
 *  - every kept event has finite `rawLo >= cutSeq` (and `ds >= cutSeq` if present),
 *  - every dropped event has finite `rawHi < cutSeq` AND `t < minT(kept)`,
 *  - no `own`, `run`, or `after` link crosses between dropped and kept events.
 * Before returning the trimmed pool, verifies the full pool is NOT broken (Axiom 6) via
 * `isPoolBrokenFast(pool)` so a contradictory dropped prefix is never hidden.
 */
export function trimExactPrefix(pool) {
  if (pool.length <= 24) return pool;
  const rawLo = (e) => (e.seq !== null ? e.seq : (e.lb !== null ? e.lb + 1 : -INF));
  const rawHi = (e) => (e.seq !== null ? e.seq : (e.ub !== null ? e.ub : INF));
  const replies = pool.filter((e) => e.kind !== "action");
  if (replies.length <= 4) return pool;

  const sortedReplies = [...replies].sort((a, b) => (rawLo(a) - rawLo(b)) || (a.t - b.t));
  const anchor = sortedReplies[Math.max(0, sortedReplies.length - 3)];
  const cutSeq = rawLo(anchor);
  if (!Number.isFinite(cutSeq)) return pool;

  const kept = new Set();
  for (const e of pool) {
    if (rawHi(e) >= cutSeq || !Number.isFinite(rawLo(e)) || !Number.isFinite(rawHi(e))) kept.add(e);
  }
  const byId = new Map(pool.map((e) => [e.id, e]));
  let changed = true;
  while (changed) {
    changed = false;
    let minKeptLo = INF;
    let minKeptT = INF;
    const keptOwns = new Set();
    const keptRuns = new Set();
    for (const e of kept) {
      const lo = rawLo(e);
      if (lo < minKeptLo) minKeptLo = lo;
      if (e.ds !== null && e.ds < minKeptLo) minKeptLo = e.ds;
      if (e.t < minKeptT) minKeptT = e.t;
      if (e.own !== null) keptOwns.add(e.own);
      if (e.run !== null) keptRuns.add(e.run);
      for (const sid of e.after) {
        const s = byId.get(sid);
        if (s && !kept.has(s)) { kept.add(s); changed = true; }
      }
    }
    if (!Number.isFinite(minKeptLo)) return pool;
    for (const e of pool) {
      if (kept.has(e)) continue;
      if (
        rawHi(e) >= minKeptLo
        || e.t >= minKeptT
        || (e.own !== null && keptOwns.has(e.own))
        || (e.run !== null && keptRuns.has(e.run))
        || e.after.some((sid) => kept.has(byId.get(sid)))
      ) {
        kept.add(e);
        changed = true;
      }
    }
  }
  if (kept.size >= pool.length || kept.size === 0) return pool;
  // Never trim away a contradiction in the dropped prefix (Should 2)
  if (isPoolBrokenFast(pool)) return pool;
  return pool.filter((e) => kept.has(e));
}

/**
 * Evaluate one top-level thread under Rule 8 + Rule 7.
 * All timestamps are passed into Rule 8 as integer milliseconds (`Math.round(ms)`).
 */
export function evaluateThread({
  thread,
  runs = [],
  attempts = [],
  messages = [],
  turnItems = [],
  requests = [],
  receipts = [],
  keptEvents = [],
  persisted = null,
  svContiguous = null,
  deadlineAt = 0,
  nowMs = Date.now(),
}) {
  const tid = thread.thread_id;
  const runMap = new Map();
  for (const r of runs) {
    const p = safeJson(r.payload_json) || {};
    runMap.set(r.run_id, {
      id: r.run_id,
      ordinal: r.ordinal,
      status: r.status,
      requestedAt: r.requested_at || p.requestedAt || null,
      completedAt: r.completed_at || p.completedAt || null,
      userMessageId: p.userMessageId || null,
      checkpointId: p.checkpointId || null,
      activeAttemptId: p.activeAttemptId || null,
    });
  }

  // First-attempt startedAt from orchestration_v2_projection_run_attempts (attempt_ordinal = 1)
  const att1Start = new Map(); // run_id -> { iso, ms }
  for (const a of attempts) {
    if (a.attempt_ordinal !== 1) continue;
    const p = safeJson(a.payload_json) || {};
    const iso = p.startedAt || null;
    const ms = isoMs(iso);
    if (ms !== null) att1Start.set(a.run_id, { iso, ms });
  }

  // Index kept orchestration_events for this thread
  const runStartSeq = new Map(); // run_id -> { seq, ms } (proven first-attempt running update)
  const runLaterRunSeq = new Map(); // run_id -> min seq of later running update (ub = seq - 1)
  const runCompletedSeq = new Map(); // run_id -> min seq of completed update (ub = seq - 1)
  const runCompletedSv = new Map(); // run_id -> stream_version of runCompletedSeq
  const runCancelledSeq = new Map(); // run_id -> { seq, ms }
  const msgCreatedSeq = new Map(); // message_id -> { seq, ms }
  const msgTextEvents = new Map(); // message_id -> [{ seq, sv, ms, text }]
  const reqOpenSeq = new Map(); // rrid -> max opening/pending seq
  const reqResolveSeq = new Map(); // rrid -> { seq, ms }
  const keptReqEvents = [];
  const keptSvs = new Set();

  for (const ev of keptEvents) {
    const p = safeJson(ev.payload_json) || {};
    const sq = Number.isInteger(ev.sequence) ? ev.sequence : null;
    const sv = Number.isInteger(ev.stream_version) ? ev.stream_version : null;
    const ms = isoMs(ev.occurred_at);
    const aggKind = ev.aggregate_kind === undefined ? "thread" : ev.aggregate_kind;
    const isOwnStream = aggKind === "thread" && (ev.stream_id === undefined || ev.stream_id === tid);
    if (sv !== null && isOwnStream) keptSvs.add(sv);

    if (ev.event_type === "run.updated") {
      if (!isOwnStream) continue;
      const rid = p.id || p.runId;
      const st = p.status;
      if (!rid || sq === null) continue;
      if (st === "running") {
        const activeAtt = typeof p.activeAttemptId === "string" ? p.activeAttemptId : "";
        const att1 = att1Start.get(rid);
        const isFirst = activeAtt.endsWith(":attempt:1") && p.startedAt && att1 && ev.occurred_at === att1.iso;
        if (isFirst) {
          if (!runStartSeq.has(rid) || sq < runStartSeq.get(rid).seq) runStartSeq.set(rid, { seq: sq, ms });
        } else {
          if (!runLaterRunSeq.has(rid) || sq < runLaterRunSeq.get(rid)) runLaterRunSeq.set(rid, sq);
        }
      } else if (st === "completed") {
        if (!runCompletedSeq.has(rid) || sq < runCompletedSeq.get(rid)) {
          runCompletedSeq.set(rid, sq);
          if (sv !== null) runCompletedSv.set(rid, sv);
        }
      } else if (st === "cancelled") {
        if (!runCancelledSeq.has(rid) || sq < runCancelledSeq.get(rid).seq) runCancelledSeq.set(rid, { seq: sq, ms });
      }
    } else if (ev.event_type === "message.updated") {
      if (!isOwnStream) continue;
      const mid = p.id || p.messageId;
      if (!mid || sq === null) continue;
      if (!msgCreatedSeq.has(mid) || sq < msgCreatedSeq.get(mid).seq) msgCreatedSeq.set(mid, { seq: sq, ms });
      if (typeof p.text === "string") {
        let arr = msgTextEvents.get(mid);
        if (!arr) { arr = []; msgTextEvents.set(mid, arr); }
        arr.push({ seq: sq, sv, ms, text: p.text });
      }
    } else if (ev.event_type === "turn-item.updated") {
      if (!isOwnStream) continue;
      if (p.type === "assistant_message" && sq !== null) {
        const mid = p.messageId || (typeof p.nodeId === "string" && p.nodeId.startsWith("node:") ? `message:${p.nodeId.slice(5)}` : null);
        if (mid && typeof p.text === "string") {
          let arr = msgTextEvents.get(mid);
          if (!arr) { arr = []; msgTextEvents.set(mid, arr); }
          arr.push({ seq: sq, sv, ms, text: p.text });
        }
      }
    } else if (ev.event_type === "runtime-request.updated") {
      const rrid = (typeof p.id === "string" && p.id) ? p.id : ((typeof p.requestId === "string" && p.requestId) ? p.requestId : null);
      const st = typeof p.status === "string" ? p.status : null;
      keptReqEvents.push({
        event_type: ev.event_type,
        aggregate_kind: aggKind,
        sequence: sq,
        stream_id: typeof ev.stream_id === "string" && ev.stream_id ? ev.stream_id : null,
        command_id: ev.command_id || null,
        requestId: rrid,
        status: st,
      });
      if (isOwnStream && rrid && sq !== null) {
        if (st === "resolved") {
          if (!reqResolveSeq.has(rrid) || sq < reqResolveSeq.get(rrid).seq) reqResolveSeq.set(rrid, { seq: sq, ms });
        } else {
          if (!reqOpenSeq.has(rrid) || sq > reqOpenSeq.get(rrid)) reqOpenSeq.set(rrid, sq);
        }
      }
    }
  }

  // Checkpoint receipts: command_type === 'checkpoint.capture' (command_id = 'command:effect:checkpoint.capture:<run_id>') -> ub = rs - 1
  const checkpointByRun = new Map(); // run_id -> min result_sequence
  const CK_PREFIX = "command:effect:checkpoint.capture:";
  for (const rc of receipts) {
    if (rc.status !== "accepted" || !Number.isInteger(rc.result_sequence)) continue;
    if (typeof rc.command_id === "string" && rc.command_id.startsWith(CK_PREFIX)) {
      const rid = rc.command_id.slice(CK_PREFIX.length);
      if (rid && (!checkpointByRun.has(rid) || rc.result_sequence < checkpointByRun.get(rid))) {
        checkpointByRun.set(rid, rc.result_sequence);
      }
    }
  }

  // Authorship resolution for all resolved requests on this thread (scoped per thread; preserves conflicts & cross-thread collisions!)
  let threadLiveMap = null;
  if (persisted?.liveCardMap && typeof persisted.liveCardMap === "object") {
    const reqIdsForLive = new Set(requests.map((r) => r.runtime_request_id));
    const recIdsForLive = new Set(receipts.map((rc) => rc.command_id));
    threadLiveMap = {};
    for (const [rrid, entry] of Object.entries(persisted.liveCardMap)) {
      if (typeof entry === "string") {
        if (reqIdsForLive.has(rrid) || recIdsForLive.has(entry)) threadLiveMap[rrid] = entry;
      } else if (entry && typeof entry === "object") {
        if (entry.conflict) {
          const touchesRec = Array.isArray(entry.cids) && entry.cids.some((c) => recIdsForLive.has(c));
          if (entry.tid === tid || reqIdsForLive.has(rrid) || touchesRec) threadLiveMap[rrid] = entry;
        } else if (typeof entry.cid === "string") {
          if (entry.tid === tid || reqIdsForLive.has(rrid) || recIdsForLive.has(entry.cid)) {
            threadLiveMap[rrid] = entry;
          }
        }
      }
    }
  }
  const cardAuth = resolveCardAuthorship({
    requests,
    receipts,
    keptEvents: keptReqEvents,
    liveMap: threadLiveMap,
  });

  // Group turn items and assistant messages per run (shared canonical picker)
  const turnItemsByRun = new Map();
  for (const ti of turnItems) {
    if (ti.type !== "assistant_message" || !ti.run_id) continue;
    let arr = turnItemsByRun.get(ti.run_id);
    if (!arr) { arr = []; turnItemsByRun.set(ti.run_id, arr); }
    arr.push(ti);
  }
  const asstByRun = new Map();
  const userMsgs = [];
  for (const m of messages) {
    const p = m.payload_json ? safeJson(m.payload_json) || {} : {};
    if (m.role === "assistant") {
      if (!m.run_id) continue;
      let arr = asstByRun.get(m.run_id);
      if (!arr) { arr = []; asstByRun.set(m.run_id, arr); }
      const text = typeof m.text === "string" ? m.text : (typeof p.text === "string" ? p.text : "");
      arr.push({
        id: m.message_id,
        nodeId: m.node_id || null,
        runId: m.run_id,
        createdAt: m.created_at,
        updatedAt: m.updated_at,
        text,
      });
    } else if (m.role === "user") {
      const text = typeof m.text === "string" ? m.text : (typeof p.text === "string" ? p.text : "");
      userMsgs.push({
        id: m.message_id,
        runId: m.run_id || null,
        createdAt: m.created_at,
        createdBy: m.created_by ?? p.createdBy ?? null,
        creationSource: m.creation_source ?? p.creationSource ?? null,
        text,
      });
    }
  }

  // Map message_id -> cancelled-unstarted own run (for promoted steers; check ONLY attempt_ordinal=1)
  const ownCancelledRun = new Map();
  for (const r of runMap.values()) {
    if (r.status === "cancelled" && r.userMessageId && !att1Start.has(r.id)) {
      ownCancelledRun.set(r.userMessageId, r);
    }
  }

  // Build request lookup
  const reqMap = new Map();
  for (const req of requests) {
    reqMap.set(req.runtime_request_id, {
      id: req.runtime_request_id,
      kind: req.kind,
      status: req.status,
      createdAt: req.created_at,
      resolvedAt: req.resolved_at,
      payload: safeJson(req.payload_json) || {},
    });
  }
  const reqIdSet = new Set(reqMap.keys());

  // 1. Identify Andy's actions & pending/unfinished state
  const pool = [];
  const startEventByRun = new Map(); // run_id -> action start event IDs (for reply.after)
  const pairedReqIds = new Set();
  let pending = false;
  let unfinished = false;
  let hasAmbiguousMcpPass3 = false;
  let hasUsedReceiptUb = false;
  let hasAmbiguousUbPass3 = false;

  const minUb = (...vals) => {
    const nums = vals.filter((v) => Number.isInteger(v));
    return nums.length ? Math.min(...nums) : null;
  };
  const maxLb = (...vals) => {
    const nums = vals.filter((v) => Number.isInteger(v));
    return nums.length ? Math.max(...nums) : null;
  };

  const ownActionSeq = (id) => {
    const scoped = persisted?.actionSeqs?.[`${tid}\0${id}`];
    if (scoped && scoped.tid === tid) return scoped;
    const legacy = persisted?.actionSeqs?.[id];
    if (legacy && legacy.tid === tid) return legacy;
    return null;
  };

  for (const um of userMsgs) {
    // Only user-created messages; exclude limit-resume, idle-compact, /compact, and no-turn slash commands
    // (R10 B2 fix: require whitespace/EOL boundary so hyphenated skills like /model-review count, and any
    // non-/compact command with a recorded run counts as starting an agent turn).
    if (um.createdBy !== "user") continue;
    if (um.id.startsWith("limit-resume:") || um.id.startsWith("idle-compact:")) continue;
    const trimmed = um.text.trim();
    const run = um.runId ? runMap.get(um.runId) : null;
    if (!um.id.startsWith("async-answer:")) {
      if (COMPACT_SLASH.test(trimmed)) continue;
      if (!run && NO_TURN_SLASH.test(trimmed)) continue;
    }

    // If async-answer:*, check paired request for all-"Not now" and agent mcp: authorship
    const pairedRid = matchAsyncAnswerReqId(um.id, reqIdSet);
    if (pairedRid) {
      pairedReqIds.add(pairedRid);
      const req = reqMap.get(pairedRid);
      if (req && hasRealCardAnswer(req.payload, req.kind) && cardAuth.ambiguousMcpReqs.has(pairedRid)) {
        hasAmbiguousMcpPass3 = true;
      }
      if (req && (!hasRealCardAnswer(req.payload, req.kind) || cardAuth.authorOf(pairedRid) === "agent")) {
        continue;
      }
    }

    const msgMs = isoMs(um.createdAt);
    if (msgMs === null) continue; // unreadable time -> counts as not his

    // Determine run taking up this message
    if (!run) {
      // Legacy no-run message (18 Sep - 2 Oct 2026) -> reaches at its own created_at
      const mSeq = msgCreatedSeq.get(um.id) || ownActionSeq(um.id);
      pool.push(E(`M:${um.id}`, "action", mSeq?.seq ?? null, mSeq?.ms ?? msgMs, 0, null, um.id, null, null, [], 0));
      continue;
    }

    if (UNFINISHED_RUN_STATUSES.has(run.status)) {
      if (run.status === "queued" && !att1Start.has(run.id)) pending = true;
      else unfinished = true;
      continue;
    }

    // Did the run ever start? First attempt startedAt (attempt_ordinal=1) or proven run start event (never run row startedAt)
    const att1 = att1Start.get(run.id);
    const rsEv = runStartSeq.get(run.id);
    const startMs = rsEv?.ms ?? att1?.ms ?? null;
    if (startMs === null) {
      // Run ended (cancelled/failed/interrupted) WITHOUT ever starting -> undelivered, NO action!
      continue;
    }

    const cands = [];
    // Delivery candidate (kept event or durable persisted actionSeq)
    const mSeq = msgCreatedSeq.get(um.id) || ownActionSeq(um.id);
    const delivT = mSeq?.ms ?? msgMs;
    cands.push(["message", mSeq?.seq ?? null, delivT]);

    // Promoted steer: own cancelled-unstarted run cancel candidate
    const ownCanc = ownCancelledRun.get(um.id);
    if (ownCanc && ownCanc.id !== run.id) {
      const cEv = runCancelledSeq.get(ownCanc.id);
      const cMs = cEv?.ms ?? isoMs(ownCanc.completedAt);
      if (cMs !== null) cands.push(["own-run cancel", cEv?.seq ?? null, cMs]);
    }

    // Receiving / own run start candidate (comp = 2)
    const laterRunSq = runLaterRunSeq.get(run.id);
    const compSq = runCompletedSeq.get(run.id);
    const cpSq = checkpointByRun.get(run.id);
    const startUb = rsEv
      ? null
      : minUb(
          laterRunSq !== undefined ? laterRunSq - 1 : null,
          compSq !== undefined ? compSq - 1 : null,
          cpSq !== undefined ? cpSq - 1 : null,
        );
    cands.push(["run start", rsEv?.seq ?? null, startMs, null, startUb]);

    const actId = `A:${um.id}`;
    pool.push(R(actId, cands, run.id));
    let arr = startEventByRun.get(run.id);
    if (!arr) { arr = []; startEventByRun.set(run.id, arr); }
    arr.push(`${actId}/run start`);
  }

  // Rule 8(c) fast exit: while any Andy message is pending or any Andy run is unfinished,
  // the mark is guaranteed OFF without running step().
  if (pending || unfinished) {
    return {
      threadId: tid,
      projectId: thread.project_id || null,
      shelf: "main",
      on: false,
      n: 0,
      topics: [],
      more: 0,
      replyId: null,
      completedAt: null,
      countsOnHidden: false,
      broken: false,
      dropped: 0,
      contra: 0,
      ties: 0,
      unkept: 0,
      cardConflicts: cardAuth.conflicts.length,
      quarantinedCardReqs: cardAuth.conflictedReqs,
      quarantinedCardRecs: cardAuth.conflictedRecs,
      quarantinedCardPairs: cardAuth.conflictedPairs,
      hasAmbiguousMcpPass3,
      hasUsedReceiptUb: false,
      hasAmbiguousUbPass3: false,
    };
  }

  // 2. Live cards (resolved, no paired async-answer:* message) & command approvals
  for (const req of reqMap.values()) {
    if (req.status !== "resolved") continue;
    if (pairedReqIds.has(req.id)) continue;
    if (!hasRealCardAnswer(req.payload, req.kind)) continue;
    if (cardAuth.ambiguousMcpReqs.has(req.id)) hasAmbiguousMcpPass3 = true;
    if (cardAuth.authorOf(req.id) === "agent") continue;
    const resEv = reqResolveSeq.get(req.id) || ownActionSeq(req.id);
    const resMs = resEv?.ms ?? isoMs(req.resolvedAt);
    if (resMs === null) continue;
    if (resEv) {
      pool.push(E(`C:${req.id}`, "action", resEv.seq, resMs, 0, null, req.id, null, null, [], 3));
    } else {
      const lb = reqOpenSeq.get(req.id) ?? null;
      const ub = cardAuth.receiptSeqOf(req.id);
      if (ub !== null) hasUsedReceiptUb = true;
      if (cardAuth.ambiguousUbReqs.has(req.id)) hasAmbiguousUbPass3 = true;
      pool.push(E(`C:${req.id}`, "action", null, resMs, 0, lb, req.id, ub, null, [], 3));
    }
  }

  // 3. Finished replies with a plan table (last assistant message of each completed run)
  const replyMeta = new Map(); // `W:${msg.id}` -> { parsed, runId, completedAt, messageId }
  for (const r of runMap.values()) {
    if (r.status !== "completed") continue;
    const msgs = asstByRun.get(r.id);
    if (!msgs || !msgs.length) continue;
    const lastMsg = pickLastAssistantMessage(msgs, turnItemsByRun.get(r.id) || []);
    if (!lastMsg) continue;
    const parsed = parseNeedsFooter(lastMsg.text);
    if (parsed.kind === "none") continue; // no plan table -> neither sets nor clears

    const wid = `W:${lastMsg.id}`;
    const afterIds = startEventByRun.get(r.id) || [];
    const compSq = runCompletedSeq.get(r.id);
    const cpSq = checkpointByRun.get(r.id);
    const rsEv = runStartSeq.get(r.id);

    // Positive final-write verification (B1 fix): accept liveObs ONLY when owned by this thread,
    // lastHash matches the projected final text, AND no later kept text event after unchangedThroughSeq differs.
    const rawLiveObs = persisted?.finalWrites?.[lastMsg.id] || null;
    const liveObs = rawLiveObs && rawLiveObs.tid === tid ? rawLiveObs : null;
    const finalHash = sha16(lastMsg.text);
    const tevs = (msgTextEvents.get(lastMsg.id) || []).slice().sort((a, b) => a.seq - b.seq);
    const liveCoversFinal = Boolean(
      liveObs
      && !liveObs.gap
      && liveObs.lastHash === finalHash
      && !tevs.some((ev) => Number.isInteger(liveObs.unchangedThroughSeq) && ev.seq > liveObs.unchangedThroughSeq && ev.text !== lastMsg.text),
    );

    let finalSeq = null;
    let finalMs = null;
    let ds = null;
    let spanLb = null;
    let spanUbStable = null;
    let spanT = isoMs(lastMsg.createdAt);

    const isSvContiguous = (svA, svB) => {
      if (!Number.isInteger(svA) || !Number.isInteger(svB) || svB < svA) return false;
      if (typeof svContiguous === "function") return Boolean(svContiguous(svA, svB));
      for (let v = svA; v <= svB; v++) if (!keptSvs.has(v)) return false;
      return true;
    };

    if (liveCoversFinal && Number.isInteger(liveObs.seq) && Number.isFinite(liveObs.ms)) {
      finalSeq = liveObs.seq;
      finalMs = liveObs.ms;
    } else {
      // Derive exact final write from kept text events ONLY when stream_version is contiguous
      // across both the text-changing transition and through run completion (Blocker 1 fix).
      const compSv = runCompletedSv.get(r.id) ?? null;
      if (tevs.length >= 2 && compSq !== undefined && compSv !== null) {
        let lastChangeIdx = -1;
        for (let i = 1; i < tevs.length; i++) {
          if (tevs[i].seq < compSq && tevs[i].text !== tevs[i - 1].text) lastChangeIdx = i;
        }
        const tailAllMatch = lastChangeIdx >= 1
          && tevs.slice(lastChangeIdx).every((ev) => ev.text === lastMsg.text);
        const endSv = lastChangeIdx >= 1 && Number.isInteger(tevs[tevs.length - 1].sv)
          ? Math.max(compSv, tevs[tevs.length - 1].sv)
          : compSv;
        if (
          tailAllMatch
          && isSvContiguous(tevs[lastChangeIdx - 1].sv, tevs[lastChangeIdx].sv)
          && isSvContiguous(tevs[lastChangeIdx].sv, endSv)
        ) {
          finalSeq = tevs[lastChangeIdx].seq;
          finalMs = tevs[lastChangeIdx].ms;
        }
      }
      // If still unsequenced, collect latest known differing draft (from kept events and/or liveObs)
      if (finalSeq === null) {
        for (const ev of tevs) {
          if (ev.text !== lastMsg.text && (ds === null || ev.seq > ds)) {
            ds = ev.seq;
            spanT = ev.ms ?? spanT;
            spanLb = maxLb(spanLb, ev.seq);
          }
        }
        if (liveObs) {
          if (liveCoversFinal) {
            if (Number.isInteger(liveObs.draftSeq) && (ds === null || liveObs.draftSeq > ds)) {
              ds = liveObs.draftSeq;
              spanT = liveObs.draftMs ?? spanT;
              spanLb = maxLb(spanLb, liveObs.draftSeq);
            }
            if (Number.isInteger(liveObs.unchangedThroughSeq)) {
              spanUbStable = liveObs.unchangedThroughSeq;
            }
          } else if (Number.isInteger(liveObs.lastSeq) && liveObs.lastHash !== finalHash) {
            // Live observer saw an older differing draft before the final text was written
            if (ds === null || liveObs.lastSeq > ds) {
              ds = liveObs.lastSeq;
              spanT = liveObs.lastMs ?? spanT;
              spanLb = maxLb(spanLb, liveObs.lastSeq);
            }
          }
        }
      }
    }

    if (finalSeq !== null && finalMs !== null) {
      pool.push(E(wid, parsed.kind, finalSeq, finalMs, parsed.n, null, lastMsg.id, null, null, afterIds, 0, null));
    } else {
      if (spanT === null) continue;
      const lb = maxLb(spanLb, rsEv?.seq ?? null);
      const ub = minUb(
        compSq !== undefined ? compSq - 1 : null,
        cpSq !== undefined ? cpSq - 1 : null,
        spanUbStable,
      );
      const effLb = ds !== null ? maxLb(lb, ds) : lb;
      pool.push(E(wid, parsed.kind, null, spanT, parsed.n, effLb, lastMsg.id, ub, null, afterIds, 0, ds));
    }

    replyMeta.set(wid, {
      parsed,
      runId: r.id,
      completedAt: r.completedAt,
      messageId: lastMsg.id,
    });
  }

  // Fast exit: no plan-table replies at all
  if (replyMeta.size === 0) {
    return {
      threadId: tid,
      projectId: thread.project_id || null,
      shelf: "main",
      on: false,
      n: 0,
      topics: [],
      more: 0,
      replyId: null,
      completedAt: null,
      countsOnHidden: false,
      broken: false,
      dropped: 0,
      contra: 0,
      ties: 0,
      unkept: 0,
      cardConflicts: cardAuth.conflicts.length,
      quarantinedCardReqs: cardAuth.conflictedReqs,
      quarantinedCardRecs: cardAuth.conflictedRecs,
      quarantinedCardPairs: cardAuth.conflictedPairs,
      hasAmbiguousMcpPass3: false,
      hasUsedReceiptUb: false,
      hasAmbiguousUbPass3: false,
    };
  }

  const resolvedPool = resolve(pool);
  const evalPool = trimExactPrefix(resolvedPool);
  const placed = step(evalPool, { deadlineAt });
  const [n, onInt, rid] = mark(placed, pending, unfinished);
  const on = onInt === 1;
  const meta = rid ? replyMeta.get(rid) : null;

  // Rule 7: settled/snoozed header count rule (put away BEFORE marked reply's producing run completed -> counts)
  const tp = safeJson(thread.payload_json) || {};
  const settledAtMs = isoMs(tp.settledAt);
  const snoozedAtMs = isoMs(tp.snoozedAt);
  const snoozedUntilMs = isoMs(tp.snoozedUntil);
  const isSettled = tp.settledOverride === "settled" || tp.settledOverride === true || (tp.settledOverride == null && Boolean(tp.settledAt));
  const isSnoozed = Boolean(snoozedUntilMs !== null && snoozedUntilMs > nowMs);
  const shelf = isSnoozed ? "snoozed" : isSettled ? "settled" : "main";
  const compMs = isoMs(meta?.completedAt);

  let countsOnHidden = on;
  if (on && shelf === "settled") {
    countsOnHidden = settledAtMs === null || compMs === null ? true : settledAtMs < compMs;
  } else if (on && shelf === "snoozed") {
    countsOnHidden = snoozedAtMs === null || compMs === null ? true : snoozedAtMs < compMs;
  }

  return {
    threadId: tid,
    projectId: thread.project_id || null,
    shelf,
    on,
    n: on ? n : 0,
    topics: on && meta ? meta.parsed.topics : [],
    more: on && meta ? meta.parsed.more : 0,
    replyId: on && meta ? meta.messageId : null,
    completedAt: on && meta ? meta.completedAt : null,
    countsOnHidden,
    broken: Boolean(placed.broken),
    dropped: placed.dropped.length,
    contra: placed.contra.length,
    ties: placed.ties.length,
    unkept: placed.unkept.length,
    cardConflicts: cardAuth.conflicts.length,
    quarantinedCardReqs: cardAuth.conflictedReqs,
    quarantinedCardRecs: cardAuth.conflictedRecs,
    quarantinedCardPairs: cardAuth.conflictedPairs,
    hasAmbiguousMcpPass3,
    hasUsedReceiptUb,
    hasAmbiguousUbPass3,
  };
}

/** Build the live /needs view while retaining raw marks for reopened threads. */
export function projectDisplayThreads(rawThreads, threadShelfMeta, nowMs) {
  const threads = {};
  for (const [tid, mark] of Object.entries(rawThreads)) {
    const meta = threadShelfMeta.get(tid);
    const settledAt = isoMs(meta?.settledAt);
    const snoozedAt = isoMs(meta?.snoozedAt);
    const snoozedUntil = isoMs(meta?.snoozedUntil);
    const completedAt = isoMs(mark.completedAt);
    const isSettled = meta?.settledOverride === "settled" || meta?.settledOverride === true || meta?.settledOverride === 1
      || (meta?.settledOverride == null && Boolean(meta?.settledAt));
    const shelf = snoozedUntil !== null && snoozedUntil > nowMs ? "snoozed" : isSettled ? "settled" : "main";
    if (shelf === "settled" && settledAt !== null && completedAt !== null && settledAt >= completedAt) continue;
    const countsOnHidden = shelf !== "snoozed" || snoozedAt === null || completedAt === null || snoozedAt < completedAt;
    threads[tid] = mark.shelf === shelf && mark.countsOnHidden === countsOnHidden ? mark : { ...mark, shelf, countsOnHidden };
  }
  return threads;
}
