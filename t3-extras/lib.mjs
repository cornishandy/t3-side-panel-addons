/**
 * Pure helpers for the t3-extras service (no I/O), so the tests can run them directly.
 */

export const PORT = 8793;
const hostsFor = (port) => new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
// T3's renderer is t3code://app (t3code-dev://app in development). Exactly these, nothing broader.
export const ALLOWED_ORIGINS = new Set(["t3code://app", "t3code-dev://app"]);

/** Thread ids are opaque; agents' launches carry an "mcp:" prefix. Compare without it (read side only). */
export const normId = (id) => String(id ?? "").trim().replace(/^mcp:/, "");

export const shortId = (id) => normId(id).slice(0, 8);

/** Request guard: loopback Host only (DNS-rebinding), and the CORS origin to echo, if any. */
export function guard(headers, port = PORT) {
  const host = String(headers.host ?? "").toLowerCase();
  const origin = headers.origin;
  return {
    hostOk: hostsFor(port).has(host),
    allowOrigin: typeof origin === "string" && ALLOWED_ORIGINS.has(origin) ? origin : null,
    hasOrigin: typeof origin === "string",
  };
}

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const pct = (v) => (num(v) === null ? null : Math.max(0, Math.min(100, v)));
const bool = (v) => (typeof v === "boolean" ? v : null);
const epochMs = (v) => (num(v) === null ? null : num(v * 1000));
const dataTime = (at, ageMin) => (ageMin === null ? null : num(at - ageMin * 60_000));
const list = (v) => (Array.isArray(v) ? v : []);

export const HUB_STATUSES = new Set(["active", "ok", "error", "disabled", "cooling", "unavailable"]);
export const HUB_SCOPED_MODELS = Object.freeze({ fable: "Fable", opus: "Opus", sonnet: "Sonnet" });
const SAFE_HUB_ID = /^[a-z0-9][a-z0-9-]{0,23}$/;
const SAFE_HUB_LABEL = /^[A-Za-z0-9][A-Za-z0-9 -]{0,23}$/;
const MAX_HUB_ACCOUNTS = 16;
export const sanitizeHubId = (v, fallback) => (typeof v === "string" && SAFE_HUB_ID.test(v) ? v : fallback);
export const sanitizeHubLabel = (v, fallback) => (typeof v === "string" && SAFE_HUB_LABEL.test(v) ? v : fallback);

function hubIdentity(a, idx) {
  return {
    id: sanitizeHubId(a.id, `account-${idx + 1}`),
    label: sanitizeHubLabel(a.label, `Account ${idx + 1}`),
    direct: Boolean(a.direct),
  };
}

export function sanitizeHubRoster(raw) {
  const byId = new Map();
  for (const [idx, a] of list(Array.isArray(raw) ? raw : raw?.accounts).entries()) {
    if (!a || typeof a !== "object" || Array.isArray(a)) continue;
    const entry = hubIdentity(a, idx);
    if (!byId.has(entry.id)) byId.set(entry.id, entry);
    if (byId.size === MAX_HUB_ACCOUNTS) break;
  }
  return [...byId.values()];
}

export function plainObject(v) {
  if (!v || typeof v !== "object") return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

export function claudeInstancesFromSettings(settings) {
  const known = plainObject(settings);
  const instances = known && plainObject(settings.providerInstances) ? settings.providerInstances : {};
  const byId = Object.create(null);
  if (!Object.hasOwn(instances, "claudeAgent")) {
    byId.claudeAgent = { driver: "claudeAgent", enabled: true, usesHub: false, customHome: false };
  }
  for (const [id, entry] of Object.entries(instances)) {
    if (!plainObject(entry) || entry.driver !== "claudeAgent") continue;
    const config = plainObject(entry.config) ? entry.config : null;
    const launchArgs = config?.launchArgs ?? entry.launchArgs;
    const homePath = config?.homePath ?? entry.homePath;
    const args = typeof launchArgs === "string" ? [launchArgs] : list(launchArgs);
    byId[id] = {
      driver: "claudeAgent",
      enabled: entry.enabled !== false,
      usesHub: args.some((arg) => typeof arg === "string" && arg.includes("claude-hub/settings.json")),
      customHome: typeof homePath === "string" && homePath.trim() !== "",
    };
  }
  const enabled = Object.values(byId).filter((instance) => instance.enabled);
  const hasDirectEnabled = enabled.some((instance) => !instance.usesHub);
  return { known, anyEnabled: enabled.length > 0, hasDirectEnabled, allHub: !hasDirectEnabled, byId };
}

// Claude's plan has had no 5-hour window since 13 Nov 2026 (lab-usage lists the week alone); the
// name stays so a reading that lists one is still drawn.
const CLAUDE_WINDOW_NAMES = { "5-hour": ["c5h", "Claude 5-hour"], week: ["cwk", "Claude week"] };
const CODEX_WINDOW_NAMES = { "5-hour": ["x5h", "Codex 5-hour"], weekly: ["xwk", "Codex week"], week: ["xwk", "Codex week"] };
const GEMINI_WINDOW_NAMES = { "5-hour": ["g5h", "Gemini 5-hour"], week: ["gwk", "Gemini week"], weekly: ["gwk", "Gemini week"], quota: ["gqt", "Gemini quota"] };
const AGCLAUDE_WINDOW_NAMES = { "5-hour": ["a5h", "Claude AG 5-hour"], week: ["awk", "Claude AG week"], weekly: ["awk", "Claude AG week"], quota: ["aqt", "Claude AG quota"] };
const GROK_WINDOW_NAMES = { week: ["grwk", "Grok week"], weekly: ["grwk", "Grok week"], month: ["grmo", "Grok month"], monthly: ["grmo", "Grok month"], quota: ["grqt", "Grok quota"] };

function windowView(w, names, fallbackPrefix, now) {
  // Not capped at 100: a reading past the limit keeps its overage (the drawing clamps it).
  const used = num(w?.used) === null ? null : Math.max(0, w.used);
  const rawName = typeof w?.name === "string" ? w.name : null;
  const [id, name] = Object.hasOwn(names, rawName)
    ? names[rawName]
    : [`${fallbackPrefix}-${rawName ?? "window"}`, `${fallbackPrefix} ${rawName ?? "window"}`];
  const mins = num(w?.mins);
  return {
    id,
    name,
    usedPct: used,
    leftPct: used === null ? null : Math.max(0, 100 - used),
    resetsAt: epochMs(w?.resets_at),
    lengthSec: mins !== null && mins > 0 ? mins * 60 : null,
    // lab-usage's projection is the % used AT the reset, worked out at `projectionAt` from
    // `projectionUsed` (its own reading; it allows for manual Codex resets).
    projection: num(w?.projection),
    projectionAt: num(w?.projection) === null ? null : now,
    projectionUsed: num(w?.projection) === null ? null : num(w?.used),
  };
}

function hubView(h, now, roster) {
  if (!plainObject(h)) return null;
  const offline = Boolean(h.error);
  const checkedAt = epochMs(h.checked_at) ?? now;
  const entries = list(h.accounts).flatMap((a, idx) => (plainObject(a) ? [{ a, idx }] : []));
  entries.sort((x, y) => Number(Boolean(y.a.direct)) - Number(Boolean(x.a.direct)));
  const accounts = entries.slice(0, MAX_HUB_ACCOUNTS).map(({ a, idx }) => {
    const identity = hubIdentity(a, idx);
    const ageMin = num(a.age_min);
    const dataAt = dataTime(checkedAt, ageMin);
    const usageAgeMin = num(a.usage_age_min);
    const fableResetsAt = epochMs(a.fable_resets_at);
    const windows = list(a.windows)
      .filter((w) => typeof w?.name === "string" && Object.hasOwn(CLAUDE_WINDOW_NAMES, w.name))
      .map((w) => {
        const window = windowView(w, CLAUDE_WINDOW_NAMES, identity.label, checkedAt);
        return { ...labWindow(window, dataAt, !offline), name: window.name, leftPct: window.leftPct };
      });
    const scoped = list(a.scoped).flatMap((s) => {
      if (typeof s?.model !== "string") return [];
      const key = s.model.trim().toLowerCase();
      if (!Object.hasOwn(HUB_SCOPED_MODELS, key)) return [];
      return [{
        model: HUB_SCOPED_MODELS[key],
        usedPct: pct(s.used),
        resetsAt: epochMs(s.resets_at) ?? (key === "fable" ? fableResetsAt : null),
      }];
    });
    return {
      ...identity,
      disabled: Boolean(a.disabled),
      status: HUB_STATUSES.has(a.status) ? a.status : null,
      unavailable: Boolean(a.unavailable),
      cooling: Boolean(a.cooling),
      cooldownUntil: epochMs(a.cooldown_until),
      fableCooling: Boolean(a.fable_cooling),
      fableCooldownUntil: epochMs(a.fable_cooldown_until),
      source: a.source === "usage-api" || a.source === "headers" ? a.source : null,
      ageMin,
      dataAt,
      usageAgeMin,
      usageDataAt: dataTime(checkedAt, usageAgeMin),
      hasRoomField: Object.hasOwn(a, "room"),
      room: bool(a.room),
      hasFableRoomField: Object.hasOwn(a, "fable_room"),
      fableRoom: bool(a.fable_room),
      fableResetsAt,
      windows,
      scoped,
    };
  });
  return {
    offline,
    checkedAt,
    ageMin: num(h.age_min),
    room: bool(h.room),
    fableRoom: bool(h.fable_room),
    accounts,
    roster: offline && accounts.length === 0 ? sanitizeHubRoster(roster) : [],
  };
}

/**
 * Trim `lab-usage --json --read-only` output into what the add-ons show. Unknown stays null
 * (shown as "—"), never 0. fetchedAt is when lab-usage ran (ms); dataAt is how old each lab's
 * numbers really are.
 */
export function usageView(raw, fetchedAt, opts = {}) {
  const out = { fetchedAt, claude: { ok: false }, codex: { ok: false }, claudeHub: null };
  if (!raw || typeof raw !== "object") return out;
  const now = epochMs(raw.now) ?? fetchedAt;
  out.claudeHub = hubView(raw.claude_hub, now, opts.roster);
  const c = raw.claude;
  if (c && typeof c === "object" && !c.error && Array.isArray(c.windows)) {
    const conserve = c.conserve && typeof c.conserve === "object" ? c.conserve : {};
    const tier = num(conserve.tier);
    const knownHubLabels = new Set([...(out.claudeHub?.accounts ?? []), ...(out.claudeHub?.roster ?? [])].map((a) => a.label));
    const rawWithRoom = list(conserve.hub?.with_room);
    const knownLabel = (label) => typeof label === "string" && knownHubLabels.has(label);
    out.claude = {
      ok: true,
      dataAt: num(c.age_min) === null ? null : now - c.age_min * 60000,
      windows: c.windows.map((w) => windowView(w, CLAUDE_WINDOW_NAMES, "Claude", now)),
      scoped: (Array.isArray(c.scoped) ? c.scoped : []).map((s) => ({ model: String(s?.model ?? ""), usedPct: pct(s?.used) })),
      tier: tier === null ? null : `T${tier}`,
      tierName: typeof conserve.tier_name === "string" ? conserve.tier_name : null,
      today: conserve.today && typeof conserve.today === "object"
        ? { share: num(conserve.today.share), spent: num(conserve.today.spent), usedUp: Boolean(conserve.today.used_up) }
        : null,
      stops: Array.isArray(conserve.stops) ? conserve.stops.map(String) : [],
      // Percent used at which ordinary Fable work stops. Absent or not a number: no numeric stop.
      fableStop: num(conserve.fable_stop),
      conserveError: typeof conserve.error === "string" ? conserve.error : null,
      hubPool: Boolean(conserve.hub_pool),
      hubWithRoom: rawWithRoom.filter(knownLabel).slice(0, MAX_HUB_ACCOUNTS),
      hubWithRoomUnmatched: rawWithRoom.some((label) => !knownLabel(label)),
      hubWeekUsed: num(conserve.hub_week_used),
      hubFableShare: num(conserve.hub_fable_share),
      // The hub's pooled pace (lab-usage conserve.pool, Andy 4 Dec 2026): the pooled Fable footer clause and note
      // (from the runnable plan's own Fable reading), and whether the pooled tier is held from a stale reading.
      fablePaceClause: typeof conserve.pool?.fable_clause === "string" && conserve.pool.fable_clause ? conserve.pool.fable_clause : null,
      fablePaceNote: typeof conserve.pool?.fable_note === "string" && conserve.pool.fable_note ? conserve.pool.fable_note : null,
      poolStale: Boolean(conserve.pool?.stale),
    };
  } else if (c && typeof c === "object") {
    out.claude = { ok: false, error: String(c.error ?? "unreadable") };
  }
  const x = raw.codex;
  if (x && typeof x === "object" && Array.isArray(x.windows)) {
    const live = !x.stale_since;
    const stale = typeof x.stale_since === "string" ? Date.parse(x.stale_since) : num(x.stale_since) === null ? NaN : x.stale_since * 1000;
    const chal = x.challenge && typeof x.challenge === "object" ? x.challenge : {};
    const resets = Array.isArray(x.resets) ? x.resets : [];
    out.codex = {
      ok: true,
      live,
      dataAt: live ? now : Number.isNaN(stale) ? null : stale,
      windows: x.windows.map((w) => windowView(w, CODEX_WINDOW_NAMES, "Codex", now)),
      // A gate verdict is only shown from a live read; a stale read never looks like a current GO.
      gate: live && x.gate && typeof x.gate === "object" ? { action: String(x.gate.action ?? ""), reason: String(x.gate.reason ?? "") } : null,
      level: typeof chal.level === "string" ? chal.level : null,
      challengeDay: num(chal.day),
      resetsAvailable: live ? num(x.available) : null,
      resetExpiries: live ? resets.map((r) => num(r?.expires_at)).filter((v) => v !== null).map((v) => v * 1000) : [],
      resetsAtRisk: live && Array.isArray(x.at_risk) ? x.at_risk.length : null,
      blocked: live ? x.allowed === false || Boolean(x.reached) : null,
      plan: typeof x.plan === "string" ? x.plan : null,
    };
  } else {
    out.codex = { ok: false, error: typeof raw.codex_error === "string" ? raw.codex_error.slice(0, 200) : "unreadable" };
  }
  return out;
}

// ---------- the generic lab model ----------

/** Every lab the add-ons know. Labs without a meter are listed in the detail only. */
export const LAB_INFO = [
  { id: "claude", name: "Claude", colour: "#d97757" },
  { id: "agclaude", name: "Claude AG", colour: "#b8664c" }, // Antigravity's shared Claude & GPT windows; only the T3 window reads them
  { id: "codex", name: "Codex", colour: "#2fa37a" },
  { id: "gemini", name: "Gemini", colour: "#5b8def" },
  { id: "grok", name: "Grok", colour: "#9a9aa5" },
  { id: "opencode", name: "OpenCode", colour: "#8b7fd6" },
  { id: "cursor", name: "Cursor", colour: "#8a8f98" },
  { id: "pi", name: "Pi", colour: "#c08a3e" },
  { id: "muse", name: "Muse", colour: "#c0679a" },
];
const LAB_BY_ID = Object.fromEntries(LAB_INFO.map((l) => [l.id, l]));

const ROLE_BY_ID = { c5h: "short", cwk: "long", x5h: "short", xwk: "long", g5h: "short", gwk: "long", gqt: "long", a5h: "short", awk: "long", aqt: "long", grwk: "long", grmo: "long", grqt: "long" };
const KIND_BY_ID = { c5h: "session", cwk: "weekly", x5h: "session", xwk: "weekly", g5h: "session", gwk: "weekly", gqt: "other", a5h: "session", awk: "weekly", aqt: "other", grwk: "weekly", grmo: "monthly", grqt: "other" };

function antigravityLabView(rawLab, names, prefix, now) {
  if (!rawLab || typeof rawLab !== "object" || rawLab.error || !Array.isArray(rawLab.windows)) {
    return rawLab && typeof rawLab === "object"
      ? { ok: false, error: typeof rawLab.error === "string" ? rawLab.error.slice(0, 200) : "unreadable" }
      : { ok: false };
  }
  const checkedAt = num(rawLab.checked_at) !== null ? rawLab.checked_at * 1000 : null;
  const ageMin = num(rawLab.age_min);
  const dataAt = checkedAt ?? (ageMin !== null ? now - ageMin * 60_000 : now);
  return {
    ok: true,
    live: rawLab.stale !== true,
    dataAt,
    windows: rawLab.windows.map((w) => windowView(w, names, prefix, dataAt)),
  };
}

/** Trim `antigravity-usage --json --read-only` output into Gemini and Claude AG lab readings. */
export function antigravityView(raw, fetchedAt) {
  const out = { fetchedAt, disabled: false, gemini: { ok: false }, agclaude: { ok: false }, error: null };
  if (!raw || typeof raw !== "object") return out;
  const now = num(raw.checked_at) !== null ? raw.checked_at * 1000 : (num(raw.now) !== null ? raw.now * 1000 : fetchedAt);
  out.disabled = raw.disabled === true;
  out.error = typeof raw.error === "string" ? raw.error.slice(0, 200) : null;
  if (out.disabled) return out;
  out.gemini = antigravityLabView(raw.gemini, GEMINI_WINDOW_NAMES, "Gemini", now);
  out.agclaude = antigravityLabView(raw.agclaude, AGCLAUDE_WINDOW_NAMES, "Claude AG", now);
  return out;
}

/** Antigravity helper's Gemini and Claude AG readings as generic labs. */
export function antigravityLabsFromView(view) {
  if (!view || view.disabled) return [];
  const out = [];
  for (const [id, weekId, quotaId] of [["gemini", "gwk", "gqt"], ["agclaude", "awk", "aqt"]]) {
    const lab = view[id];
    if (!lab?.ok) continue;
    const live = lab.live !== false;
    const hasWeek = (lab.windows ?? []).some((w) => w.id === weekId && num(w.usedPct) !== null);
    const windows = (lab.windows ?? []).map((w) => ({
      id: w.id,
      role: w.id === quotaId && hasWeek ? "extra" : (ROLE_BY_ID[w.id] ?? "extra"),
      kind: KIND_BY_ID[w.id] ?? "other",
      label: w.name,
      usedPct: w.usedPct,
      resetsAt: w.resetsAt,
      lengthSec: w.lengthSec ?? null,
      fetchedAt: lab.dataAt ?? null,
      live,
      projection: w.projection,
      projectionAt: w.projectionAt ?? null,
      projectionUsed: w.projectionUsed ?? null,
    }));
    const hasMeter = windows.some((w) => w.role === "long" && num(w.usedPct) !== null);
    if (!hasMeter) continue;
    out.push({ ...LAB_BY_ID[id], source: "antigravity-usage", live, fetchedAt: lab.dataAt ?? null, windows, hasMeter, verdict: null });
  }
  return out;
}

/** Trim `grok-usage --json --read-only` output into a Grok lab reading. */
export function grokView(raw, fetchedAt) {
  const out = { fetchedAt, disabled: false, grok: { ok: false }, error: null };
  if (!raw || typeof raw !== "object") return out;
  const now = num(raw.checked_at) !== null ? raw.checked_at * 1000 : (num(raw.now) !== null ? raw.now * 1000 : fetchedAt);
  out.disabled = raw.disabled === true;
  out.error = typeof raw.error === "string" ? raw.error.slice(0, 200) : null;
  if (out.disabled) return out;
  out.grok = antigravityLabView(raw.grok, GROK_WINDOW_NAMES, "Grok", now);
  return out;
}

/** Grok helper's reading as a generic lab. */
export function grokLabsFromView(view) {
  if (!view || view.disabled || !view.grok?.ok) return [];
  const lab = view.grok;
  const live = lab.live !== false;
  const hasPrimary = (lab.windows ?? []).some((w) => (w.id === "grwk" || w.id === "grmo") && num(w.usedPct) !== null);
  const windows = (lab.windows ?? []).map((w) => {
    const kind = KIND_BY_ID[w.id] ?? "other";
    const lengthSec = w.lengthSec ?? null;
    return {
      id: w.id,
      role: w.id === "grqt" && hasPrimary ? "extra" : (ROLE_BY_ID[w.id] ?? "extra"),
      kind,
      label: w.name,
      usedPct: w.usedPct,
      resetsAt: w.resetsAt,
      lengthSec,
      assumeLength: lengthSec === null && (kind === "weekly" || kind === "monthly"),
      fetchedAt: lab.dataAt ?? null,
      live,
      projection: w.projection,
      projectionAt: w.projectionAt ?? null,
      projectionUsed: w.projectionUsed ?? null,
    };
  });
  const hasMeter = windows.some((w) => w.role === "long" && num(w.usedPct) !== null);
  if (!hasMeter) return [];
  return [{ ...LAB_BY_ID.grok, source: "grok-usage", live, fetchedAt: lab.dataAt ?? null, windows, hasMeter, verdict: null }];
}

function labWindow(w, fetchedAt, live) {
  return {
    id: w.id,
    role: ROLE_BY_ID[w.id] ?? "extra",
    kind: KIND_BY_ID[w.id] ?? "other",
    label: w.name,
    usedPct: w.usedPct,
    resetsAt: w.resetsAt,
    lengthSec: w.lengthSec ?? null,
    fetchedAt,
    live,
    projection: w.projection,
    projectionAt: w.projectionAt ?? null,
    projectionUsed: w.projectionUsed ?? null,
  };
}

const hasLongMeter = (windows) => windows.some((w) => w.role === "long" && num(w.usedPct) !== null);

function hubLabs(hub) {
  const base = { colour: LAB_BY_ID.claude.colour, source: "lab-usage", hubAccount: true, carrierAt: hub.checkedAt };
  const accountLab = (a) => ({ ...base, id: `claude-${a.id}`, name: `Claude ${a.label}`, shortName: a.label });
  if (!hub.offline) {
    return hub.accounts.filter((a) => !a.direct).map((a) => {
      const { dataAt, usageDataAt, windows, scoped, ...metadata } = a;
      return {
        ...accountLab(a),
        live: true,
        fetchedAt: dataAt,
        usageFetchedAt: usageDataAt,
        windows,
        hasMeter: hasLongMeter(windows),
        hub: { ...metadata, offline: false },
        verdict: { scoped, fableStop: null },
      };
    });
  }
  const entries = hub.accounts.length ? hub.accounts : hub.roster;
  const offline = {
    live: false, hubOffline: true, hasMeter: false, showUnknown: true, fetchedAt: null,
    usageFetchedAt: null, windows: [], verdict: null,
  };
  if (entries.length === 0) {
    return [{
      ...base, ...offline, id: "claude-hub", name: "Claude hub", shortName: "Hub",
      hubColdStart: true, noMeter: "offline", hub: { offline: true, coldStart: true },
    }];
  }
  return entries.filter((a) => !a.direct).map((a) => ({
    ...accountLab(a), ...offline, noMeter: "hub offline",
    hub: { id: a.id, label: a.label, direct: false, offline: true },
  }));
}

/**
 * lab-usage's Claude and Codex readings as generic labs:
 * {id, name, colour, source, live, fetchedAt, windows: [{id, role, kind, label, usedPct, resetsAt,
 * lengthSec, fetchedAt, live, projection, projectionAt, projectionUsed}], verdict}.
 * role: "long" (week) or "short" (5-hour). Unknown numbers stay null.
 */
export function labsFromView(view) {
  const out = [];
  for (const id of ["claude", "codex"]) {
    const lab = view?.[id];
    if (!lab?.ok) continue;
    const live = id === "codex" ? lab.live !== false : true;
    const windows = (lab.windows ?? []).map((w) => labWindow(w, lab.dataAt ?? null, live));
    const verdict = id === "claude"
      ? {
        tier: lab.tier, tierName: lab.tierName, today: lab.today, stops: lab.stops, scoped: lab.scoped, fableStop: lab.fableStop,
        hubPool: lab.hubPool, hubWithRoom: lab.hubWithRoom, hubWithRoomUnmatched: lab.hubWithRoomUnmatched,
        fablePaceClause: lab.fablePaceClause ?? null, fablePaceNote: lab.fablePaceNote ?? null, poolStale: Boolean(lab.poolStale),
      }
      : { gate: lab.gate, level: lab.level, challengeDay: lab.challengeDay, resetsAvailable: lab.resetsAvailable, resetsAtRisk: lab.resetsAtRisk, blocked: lab.blocked };
    // Per-model readings stay on verdict.scoped; they are not windows. The service logs each one
    // beside the long and short windows, as the series "<lab>:scoped:<model>" (server.mjs, logHistory).
    out.push({ ...LAB_BY_ID[id], source: "lab-usage", live, fetchedAt: lab.dataAt ?? null, windows, hasMeter: hasLongMeter(windows), verdict });
  }
  if (view?.claudeHub) out.push(...hubLabs(view.claudeHub));
  return out;
}

// ---------- usage history (pure rules; the file I/O is in history.mjs) ----------

export const HISTORY = Object.freeze({
  everyMs: 10 * 60_000, // at most one sample per lab/window per 10 min
  keepMs: 15 * 86_400_000, // 15 days
  maxLines: 20_000, // global record cap
  maxBytes: 2_500_000, // global byte cap (the file is compacted below this)
  maxLineBytes: 240, // a longer line is refused
  maxReturn: 6_000, // samples returned by /history
});
const SERIES_LABS = new Set(LAB_INFO.map((l) => l.id));

export function isValidSeriesLab(lab) {
  return SERIES_LABS.has(lab) || (typeof lab === "string" && lab !== "claude-hub" && /^claude-[a-z0-9][a-z0-9-]{0,23}$/.test(lab));
}

/** One history sample, or null if anything is off. series = "<lab>:<long|short>" or "<lab>:scoped:<model>". */
export function historySample(lab, role, w, ts) {
  const scoped = typeof role === "string" && /^scoped:[a-z0-9]+$/.test(role);
  if (!isValidSeriesLab(lab) || (role !== "long" && role !== "short" && !scoped)) return null;
  const used = typeof w?.usedPct === "number" && Number.isFinite(w.usedPct) ? Math.round(w.usedPct * 100) / 100 : null;
  if (used === null || used < 0 || used > 1000 || !Number.isFinite(ts)) return null;
  const resetsAt = typeof w?.resetsAt === "number" && Number.isFinite(w.resetsAt) ? Math.round(w.resetsAt) : null;
  const lengthSec = typeof w?.lengthSec === "number" && w.lengthSec > 0 ? Math.round(w.lengthSec) : null;
  return { ts: Math.round(ts), s: `${lab}:${role}`, used, resetsAt, lengthSec };
}

/** A parsed history line, or null (bad JSON, wrong shape, too long). */
export function parseSample(line) {
  if (!line || line.length > HISTORY.maxLineBytes) return null;
  let o;
  try {
    o = JSON.parse(line);
  } catch {
    return null;
  }
  if (!o || typeof o !== "object" || typeof o.s !== "string") return null;
  const cut = o.s.indexOf(":");
  if (cut <= 0) return null;
  const lab = o.s.slice(0, cut);
  const role = o.s.slice(cut + 1);
  return historySample(lab, role, { usedPct: o.used, resetsAt: o.resetsAt, lengthSec: o.lengthSec }, o.ts);
}

/** Samples kept after retention and the caps: the newest first wins, oldest dropped. */
export function compactSamples(samples, now) {
  const keep = samples.filter((x) => x && x.ts >= now - HISTORY.keepMs && x.ts <= now + 60_000).sort((a, b) => a.ts - b.ts);
  // Down to 90% of the line cap and 80% of the byte cap, so the next appends have room.
  let out = keep.slice(-Math.floor(HISTORY.maxLines * 0.9));
  let bytes = out.reduce((n, x) => n + JSON.stringify(x).length + 1, 0);
  let drop = 0;
  while (bytes > HISTORY.maxBytes * 0.8 && drop < out.length) bytes -= JSON.stringify(out[drop++]).length + 1;
  return drop ? out.slice(drop) : out;
}

/** Samples for one response: newest kept, at most HISTORY.maxReturn, per series in time order. */
export function boundedSamples(samples, since = 0) {
  return samples.filter((x) => x.ts >= since).slice(-HISTORY.maxReturn);
}

/**
 * The handover chain the thread belongs to, from ~/.local/share/handover/state.json (read only).
 * position is 1 for the chain's first thread, 2 after one handover, and so on.
 */
export function chainView(state, threadId) {
  if (!state || typeof state !== "object" || !threadId) return null;
  const want = normId(threadId);
  if (!want) return null;
  const threads = state.threads && typeof state.threads === "object" ? state.threads : {};
  const chains = state.chains && typeof state.chains === "object" ? state.chains : {};
  const key = Object.keys(threads).find((k) => normId(k) === want);
  if (!key) return null;
  const chainKey = Object.keys(chains).find((k) => normId(k) === normId(threads[key]?.chain));
  if (!chainKey) return null;
  const chain = chains[chainKey] ?? {};
  const history = (Array.isArray(chain.history) ? chain.history : []).filter((h) => h && typeof h === "object");
  const members = history.length ? [history[0].from, ...history.map((h) => h.to)] : [chain.owner ?? chainKey];
  let index = members.findIndex((m) => normId(m) === want);
  if (index < 0) {
    // Not in the history (yet): count predecessors instead.
    index = 0;
    const seen = new Set();
    for (let cur = threads[key]; cur?.predecessor && !seen.has(normId(cur.predecessor)); index++) {
      seen.add(normId(cur.predecessor));
      cur = threads[Object.keys(threads).find((k) => normId(k) === normId(cur.predecessor))];
    }
  }
  return {
    id: normId(chainKey),
    short: shortId(chainKey),
    title: typeof chain.title === "string" ? chain.title : null,
    file: typeof chain.file === "string" ? chain.file : null,
    position: index + 1,
    length: Math.max(members.length, index + 1),
    current: normId(chain.owner) === want,
    pending: Boolean(chain.pending),
    history: history.map((h) => ({ at: typeof h.at === "string" ? h.at : null, from: shortId(h.from), to: shortId(h.to) })),
  };
}

// /diag keeps only these keys, each checked for its type; everything else is dropped.
const COUNT = (s) => /^\d{1,6}$/.test(s);
const BOOL = (s) => s === "true" || s === "false";
const oneOf = (...values) => (s) => values.includes(s);
const FEATURE = oneOf("on", "off", "missing", "ambiguous", "unstable", "error");
const DIAG_KEYS = {
  v: oneOf("final", "r2"),
  route: oneOf("thread", "draft", "home", "other", "unknown"),
  local: BOOL,
  chain: BOOL,
  editor: BOOL,
  paused: BOOL,
  "f.panel": FEATURE,
  "f.bars": FEATURE,
  "f.header": FEATURE,
  "f.composer": FEATURE,
  cards: COUNT,
  cardsInline: COUNT,
  owned: COUNT,
  errors: COUNT,
  cardH: (s) => /^\d{1,4}(\|\d{1,4}){0,5}$/.test(s), // up to six row heights in px
  marker: oneOf("bar", "outline", "none", "norow"),
  curW: (s) => COUNT(s) || s === "none",
  usageAgeS: (s) => COUNT(s) || s === "none",
  t3cache: oneOf("waiting", "ok", "noenv", "unsupported", "absent", "missing", "schema", "error"),
  labs: COUNT,
  labsFresh: COUNT,
  labsT3: COUNT,
  hist: (s) => COUNT(s) || s === "none" || s === "broken",
  fh: BOOL,
  fb: BOOL,
  fm: BOOL,
  fmFace: oneOf("unloaded", "loading", "loaded", "error", "none"), // the Replies face's FontFace status
  fmSet: BOOL, // that face is in document.fonts
  fmCss: oneOf("true", "false", "none"), // a reply paragraph's computed font names it ("none": no reply on screen)
  fmDraw: BOOL, // text measured in that face differs from the fallback
  ftReplies: BOOL,
  fc: BOOL,
  fcFace: oneOf("unloaded", "loading", "loaded", "error", "none"),
  fcCss: oneOf("true", "false", "none"),
  fcDraw: BOOL,
  fq: BOOL,
  fqCss: oneOf("true", "false", "none"), // an open question card's prose ("none": no card on screen)
  fqOpt: oneOf("true", "false", "none"), // an open question card's option label
  fr: BOOL,
  frCss: oneOf("true", "false", "none"), // expanded reasoning prose ("none": none expanded)
  faces: COUNT, // add-on FontFaces in document.fonts
  fontsReady: oneOf("loading", "loaded"),
  burnN: COUNT, // threads with a burn tier
  burnHot: COUNT, // of those: warm, hot or blazing
  burnEmber: COUNT, // of those: bursts (embers)
  burnRows: COUNT, // sidebar rows decorated
  // Break check, flags only (DECISIONS.md, 15 Nov 2026 evening)
  bc: oneOf("ok", "nover", "nostate", "nomain"), // checkBuild's first failing condition
  bcRT: BOOL, // the loaded main script has a resource-timing entry
  bcDom: BOOL, // ... or a modulepreload link / script src in the page
  bcRTn: COUNT, // resource entries in the buffer
  bcRTapp: COUNT, // of those: on the page's own scheme and host
  bcFocus: BOOL, // the window had focus at the check-in
  bcPending: BOOL, // a pair was waiting for its second reading
  bcStarted: COUNT, // 5-second pairs started since this copy loaded
  bcPairs: COUNT, // of those: read to the end
  bcCancelled: COUNT, // of those: cancelled while waiting
  bcStop: oneOf("none", "focus", "hash", "options", "build", "fonts", "other"), // why the last pair ended unread
  bcRead: COUNT, // add-ons with a reading in the last completed pair
  bcAgree: COUNT, // of those: both readings agreed
  bcSent: COUNT, // /screen requests sent
  bcSend: (s) => s === "none" || s === "err" || /^[1-5]\d\d$/.test(s), // the last /screen status
  needsN: COUNT, // threads currently marked Needs you by /needs
  needsRows: COUNT, // sidebar rows currently wearing a Needs you pill
  needsHdrs: COUNT, // hidden headers currently wearing a Needs you count pill
  needsErr: oneOf("none", "timeout", "read", "schema", "exit", "worker", "fetch", "err"), // last /needs error state
  needsBudget: COUNT, // threads skipped for per-thread budget on the last /needs scan
};

/** /diag stores counts, flags and a few fixed words only: never titles, paths or other text. */
export function diagEntry(params) {
  const out = {};
  for (const [k, v] of params) {
    if (Object.hasOwn(DIAG_KEYS, k) && !Object.hasOwn(out, k) && DIAG_KEYS[k](String(v))) out[k] = String(v);
  }
  return out;
}

// ---------- font catalog and "About this font" records (public projections) ----------

const intOrNull = (v) => (Number.isInteger(v) ? v : null);
/** The pickers' list: names, verdicts and measurements; never URLs or hashes. `listVersion` counts changes to
 *  the list; a family added in a change carries `newIn` = that version ("new" in the menus until the next). */
export function fontCatalogProjection(fonts) {
  const files = new Set((fonts?.files ?? []).map((f) => f.file));
  return {
    listVersion: intOrNull(fonts?.listVersion),
    xRatioMedian: intOrNull(fonts?.xRatioMedian),
    uiWidth: Number.isFinite(fonts?.measuredWith?.uiWidth) ? fonts.measuredWith.uiWidth : (Number.isFinite(fonts?.uiWidth) ? fonts.uiWidth : null),
    families: (fonts?.families ?? []).map((f) => {
      const letters = Number.isFinite(f.screen?.letters) ? f.screen.letters : f.screen?.letter;
      const reading = Number.isFinite(f.screen?.reading) ? f.screen.reading : f.screen?.familiar;
      const screen = f.screen && Number.isFinite(f.screen.score) && Number.isFinite(letters) && Number.isFinite(reading)
        ? { score: f.screen.score, letters, reading } : undefined;
      return {
      name: f.name, source: f.source, group: f.group, style: f.style, star: Boolean(f.star), hard: Boolean(f.hard),
      file: files.has(f.file) ? f.file : null, local: Array.isArray(f.local) ? f.local : null,
      width: f.width ?? null, tallness: f.tallness ?? null, narrow: Boolean(f.narrow), tall: Boolean(f.tall), size: f.size ?? 100,
      newIn: intOrNull(f.newIn), note: typeof f.note === "string" ? f.note : null,
      xRatio: intOrNull(f.xRatio), widthVsSystem: intOrNull(f.widthVsSystem), sizeClamped: Boolean(f.sizeClamped),
      oneWeight: Boolean(f.oneWeight), smallCaps: Boolean(f.smallCaps),
      ...(screen ? { screen } : {}),
      };
    }),
  };
}

/** One record's public fields (the writer's `sources` and anything else stay build-side). */
const ABOUT_FIELDS = Object.freeze({
  strip: "text", desc: "text", madeShort: "text", background: "text", weight: "text", letters: "text", weightLoaded: "text",
  apart: "list", familyScripts: "list", copyLatinOnly: "flag",
  apartWarn: "indexes", // which traits (0-based, into apart) warn how the font draws in T3; the short-window pane swap keeps them
  story: "story", storySources: "sources",
});
const aboutText = (v) => typeof v === "string" && v.length > 0 && v.length <= 600;
/** The "About this font" records the service sends: only families in the catalog (exact name), only the public
 *  fields, plain strings (the add-on renders them as text). `listVersion` is the records' own: the add-on uses
 *  them only when it equals the catalog's. */
export function fontAboutProjection(about, fonts) {
  const names = new Set((fonts?.families ?? []).map((f) => f.name));
  const raw = about && typeof about.records === "object" && !Array.isArray(about.records) ? about.records : {};
  const records = {};
  for (const [name, r] of Object.entries(raw)) {
    if (!names.has(name) || !r || typeof r !== "object") continue;
    const out = {};
    for (const [k, kind] of Object.entries(ABOUT_FIELDS)) {
      const v = r[k];
      if (kind === "text" && aboutText(v)) out[k] = v;
      else if (kind === "list" && Array.isArray(v)) out[k] = v.filter(aboutText).slice(0, 8);
      else if (kind === "flag") out[k] = v === true;
      else if (kind === "indexes" && Array.isArray(v)) out[k] = [...new Set(v.filter((i) => Number.isInteger(i) && i >= 0 && i < 8))];
      else if (kind === "story" && Array.isArray(v)) {
        const rows = v.filter((row) => row && aboutText(row.row) && aboutText(row.text)).slice(0, 8).map((row) => ({ row: row.row, text: row.text }));
        if (rows.length) out[k] = rows;
      } else if (kind === "sources" && v && aboutText(v.text)) {
        const links = (Array.isArray(v.links) ? v.links : []).filter((l) => l && aboutText(l.text) && typeof l.url === "string" && l.url.startsWith("https://") && l.url.length < 500).slice(0, 8)
          .map((l) => ({ text: l.text, url: l.url }));
        out[k] = { text: v.text, links };
      }
    }
    // Warning indexes name the record's own traits: follow them past the list filter above (Sol, 14 Nov 2026).
    if (out.apartWarn && Array.isArray(r.apart)) {
      const kept = r.apart.flatMap((x, i) => (aboutText(x) ? [i] : [])).slice(0, 8);
      out.apartWarn = out.apartWarn.map((i) => kept.indexOf(i)).filter((i) => i >= 0);
    }
    records[name] = out;
  }
  return { listVersion: intOrNull(about?.listVersion), records };
}
