/*
 * t3-extras: add-ons for T3 Code (Nightly). Plain JS, no build step, no framework.
 * The keeper's inline loader fetches this file from 127.0.0.1:8793 and inserts it inline.
 *
 * Rules this file keeps (BRIEF-extras + ADDENDUM-1 + Astra round 1; BRIEF-round2 + STEER + Astra round 2):
 *  - Only appends its own nodes (marked data-t3x) next to/inside T3's markup; never moves,
 *    edits or removes T3's own nodes. Sidebar polish is CSS only, switched by <html> attributes.
 *  - Finds anchors by data-* attributes; skips a feature when its anchor is missing or ambiguous.
 *  - One throttled MutationObserver that ignores its own nodes; every handler in try/catch; it
 *    pauses itself after repeated errors, so a broken add-on can't freeze T3.
 *  - Usage: one item per lab. Numbers come from T3's own cached quota readings (its IndexedDB,
 *    read only, closed at once) and lab-usage (tier, gate, projection). REMAINING everywhere;
 *    unknown is "—", never 0; stale is marked and never looks current.
 *  - History: our own IndexedDB ring (t3x-usage-history), bounded; never T3's database.
 *  - Handover: inserts a request at the end of the composer (never replaces, never sends).
 */
(() => {
  "use strict";
  const W = window;
  const BASE = "http://127.0.0.1:8793/";
  const MIN = 60e3;
  const HOUR = 3600e3;
  const DAY = 86400e3;
  const STALE_MS = 10 * MIN; // lab-usage readings
  const HUB_STALE_MS = 15 * MIN;
  const T3_STALE_MS = 15 * MIN; // T3's own readings, by usageLimits.checkedAt
  const POLL_MS = 60e3;
  const SETTINGS_KEY = "t3x:settings:v1";
  const NARROW_SIDEBAR_QUERY = "(max-width: 767px)"; // T3's sidebar: narrower than this, it hides (see wrapMatchMedia)
  const HIST = Object.freeze({ everyMs: 10 * MIN, keepMs: 15 * DAY, gapMs: 25 * MIN, maxRecords: 20_000, maxRecordBytes: 200, maxBytes: 4_000_000, maxPerSeries: 2_500 });

  // ===================================================================== core (pure, unit-tested)

  // Only verified noninteractive text leaves. These are separate from the older, opt-out targets.
  const INTERFACE_TARGETS = [
    ["settingtitles", "Settings section headings"],
    ["settinglabels", "Settings labels"],
    ["settingdescriptions", "Settings descriptions"],
    ["menutitles", "Menu group headings"],
    ["popovertitles", "Popover titles"],
    ["dialogtitles", "Dialog titles"],
    ["dialogdescriptions", "Dialog descriptions"],
    ["alerttitles", "Alert dialog titles"],
    ["alertdescriptions", "Alert dialog descriptions"],
    ["sheettitles", "Side sheet titles"],
    ["sheetdescriptions", "Side sheet descriptions"],
    ["toasttitles", "Notification titles"],
    ["toastdescriptions", "Notification descriptions"],
    ["plantext", "Proposed plan text"],
    ["addonheadings", "Add-ons panel headings"],
    ["addonnotes", "Add-ons panel notes"],
  ];
  const TARGETS = ["composer", "quotes", "projects", "pills", "headings", "replies", "mine", ...INTERFACE_TARGETS.map(([key]) => key)];
  const DEFAULTS = Object.freeze({
    usageHeader: true,
    usageComposer: true,
    usageSidebar: true,
    usageSidebarShort: true, // one line per lab while the window is under SHORT_WINDOW px tall
    claudeAg: "line", // CLAUDE_AG: how much room Claude AG gets outside the usage popup
    burnTells: true,
    needsYou: true,
    settleStates: true, // shows Read first / Don't settle in the unified bottom lane with Keep / Done actions
    groupPreviews: true, // show individual requests and failures in closed thread groups
    resultGroups: true, // splits open threads into collapsible Needs input / Don't settle / Read first groups
    sectionOrder: Object.freeze(["needs-input", "dont-settle", "working", "read-first", "other", "snoozed", "settled"]),
    resultGroupOpen: Object.freeze({ "needs-input": true, "dont-settle": true, "read-first": true, other: true }),
    handoverButton: true,
    chainPill: true,
    tighter: true,
    inlineIcon: true,
    projectFull: true,
    workingHeader: true,
    fitSections: true, // dynamically fit every section header + at least its first thread in view
    snoozedHat: true, // a little striped nightcap perched on each snoozed thread's icon
    settledDone: true, // a quiet check-circle and soft recess on settled threads
    showLastMessageTime: true, // short relative last-message age (now, 14m, 2h, 3d) on every thread row
    compactThreads: true,
    pinnedLabel: true, // a small "Pinned" label above pinned threads and a line below them
    foldOlder: true, // active threads older than olderAfter fold under one "Older than 2 days" header
    olderOpen: false, // that header's remembered state
    olderAfter: "2d", // OLDER_AFTER: from what age a thread counts as older ("auto" = by gaps)
    snoozedRule: Object.freeze({ unit: "rows", value: 3, lastUnit: "rows", last: Object.freeze({ rows: 3, min: 30, hours: 12, days: 1 }) }),
    settledRule: Object.freeze({ unit: "rows", value: 3, lastUnit: "rows", last: Object.freeze({ rows: 3, min: 30, hours: 12, days: 1 }) }),
    oneRowTitles: true, // one line per title; a trailing (N) or (Model) stays visible
    titleLines: 2, // TITLE_LINES: with one-row titles off (compact threads), lines at most, used only as needed
    timeGaps: true, // a gap between active threads last active 25+ min apart, instead of lines
    fitTitles: true,
    narrowAutoHide: false, // T3's own auto-hide below NARROW_SIDEBAR_QUERY; off keeps the sidebar docked
    marker: "bar", // bar | outline | off
    fontHead: Object.freeze({ family: "off", size: null }), // size null = the font's own default
    fontBody: Object.freeze({ family: "off", size: null }), // retained only as the migration source
    fontSchema: 2,
    fontComposer: Object.freeze({ family: "off", size: null }),
    fontQuotes: Object.freeze({ family: "off", size: null }),
    fontInterface: Object.freeze({ family: "off", size: null }),
    fontPlans: Object.freeze({ family: "off", size: null }),
    fontQuestions: Object.freeze({ family: "off", size: null }),
    fontReasoning: Object.freeze({ family: "off", size: null }),
    fontViz: Object.freeze({ family: "off", size: null }),
    fontFooter: Object.freeze({ family: "off", size: null }),
    fontTables: Object.freeze({ family: "off", size: null }),
    fontLinks: Object.freeze({ family: "off", size: null }),
    fontPaths: Object.freeze({ family: "off", size: null }),
    fontThreadtitles: Object.freeze({ family: "off", size: null }),
    fontTooltips: Object.freeze({ family: "off", size: null }),
    fontUsage: Object.freeze({ family: "off", size: null }),
    fontSidebar: Object.freeze({ family: "off", size: null }),

    fontPrompts: Object.freeze({ family: "off", size: null }), // messages you have sent
    fontMain: Object.freeze({ family: "off", size: null }), // assistant reply prose
    printOnly: true,
    showPartly: false,
    showHidden: false, // list fonts you hid; off until you ask, and only offered once one is hidden
    hiddenFonts: Object.freeze([]), // family names hidden from every font list
    interfaceFontsOpen: false,
    settingsOpen: false, // the ✦ panel's Settings show/hide, remembered
    fontPicker: true, // Fonts: "Pick from screen" (hover names the area under the pointer; click opens it)
    fontPickDock: true, // a picked area opens as a small Fonts card beside the text, not the full window
    fontPickLabels: true, // while picking, hold Shift to label every area on screen
    fontShowOnScreen: true, // Fonts: "Show on screen" outlines where an area applies
    popMove: true, // popups drag by their top bar and reopen there; Fonts skips the dark wash and offers a small card
    popSpots: Object.freeze({}), // each moved popup's spot, from the window edges nearest it (see readSpots)
    footerTeam: "start-open", // the reply footer's team list: always-show | start-open | start-folded | always-hide
    footerMade: "open-short", // the reply footer's Made so far list: start-folded | open-short | always-open | hide
    footerMadeGroup: "flat", // Made so far grouping: flat | day
    footerMadeBadges: "pills", // Made so far type badges: pills | dots | plain
    footerMadePreview: "hover-alt", // Made so far floating mini-viewer: hover-alt | direct | alt-only | off
    footerMadePreviewAll: false, // opt-in: also enable floating mini-viewer on links outside Made so far
    footerMadeMoreOpen: false, // ✦ panel "Display & mini-viewer" disclosure state
    detailsFloat: true, // T3's docked thread details card floats over the chat instead of pushing the text left
    detailsMode: "locked", // DETAILS_MODES: while floating, "locked" keeps the card shown, "auto" tucks it until pointed at
    detailsCenter: false, // spend spare margins on centering the chat beside a locked card
    chatAutoSize: false, // fit between panels, including locked thread details
    chatWidthLimit: "full", // preserve the original auto-size behavior until a limit is chosen
    fontTargets: Object.freeze({ composer: true, quotes: true, projects: true, pills: true, headings: true, replies: true, mine: true, ...Object.fromEntries(INTERFACE_TARGETS.map(([key]) => [key, false])) }),
  });
  const BOOL_KEYS = ["groupPreviews", "usageHeader", "usageComposer", "usageSidebar", "usageSidebarShort", "burnTells", "needsYou", "settleStates", "resultGroups", "handoverButton", "chainPill", "tighter", "inlineIcon", "projectFull", "workingHeader", "fitSections", "snoozedHat", "settledDone", "showLastMessageTime", "compactThreads", "pinnedLabel", "foldOlder", "olderOpen", "oneRowTitles", "timeGaps", "fitTitles", "narrowAutoHide", "printOnly", "showPartly", "showHidden", "interfaceFontsOpen", "settingsOpen", "fontPicker", "fontPickDock", "fontPickLabels", "fontShowOnScreen", "popMove", "footerMadePreviewAll", "footerMadeMoreOpen", "detailsFloat", "detailsCenter", "chatAutoSize"];
  const RESULT_GROUPS = Object.freeze([
    Object.freeze({ id: "needs-input", label: "Needs input", short: "Needs input" }),
    Object.freeze({ id: "dont-settle", label: "Don't settle", short: "Don't settle" }),
    Object.freeze({ id: "read-first", label: "Read first", short: "Read first" }),
    Object.freeze({ id: "other", label: "Other", short: "Other" }),
  ]);
  const RESULT_GROUP_IDS = Object.freeze(RESULT_GROUPS.map((g) => g.id));
  const RESULT_GROUP_RANK = Object.freeze({ "needs-input": 0, working: 1, "dont-settle": 2, "read-first": 3, other: 4 });
  const WORKING_GRACE_MS = 4000;
  const SECTION_ORDER_DEFAULT = Object.freeze(["needs-input", "dont-settle", "working", "read-first", "other", "snoozed", "settled"]);
  const SECTION_META = Object.freeze({
    "needs-input": Object.freeze({ id: "needs-input", label: "Needs input", kind: "result" }),
    "dont-settle": Object.freeze({ id: "dont-settle", label: "Don't settle", kind: "result" }),
    working: Object.freeze({ id: "working", label: "Working", kind: "native" }),
    "read-first": Object.freeze({ id: "read-first", label: "Read first", kind: "result" }),
    other: Object.freeze({ id: "other", label: "Other", kind: "result" }),
    snoozed: Object.freeze({ id: "snoozed", label: "Snoozed", kind: "native" }),
    settled: Object.freeze({ id: "settled", label: "Settled", kind: "native" }),
  });
  function normalizeSectionOrder(raw) {
    const out = [];
    const seen = new Set();
    if (Array.isArray(raw)) {
      for (const item of raw) {
        if (typeof item === "string" && Object.prototype.hasOwnProperty.call(SECTION_META, item) && !seen.has(item)) {
          seen.add(item);
          out.push(item);
        }
      }
    }
    for (const id of SECTION_ORDER_DEFAULT) {
      if (!seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
    return out;
  }
  const UNGROUPED_DEFAULT = Object.freeze(["active", "working", "snoozed", "settled"]);
  function ungroupedOrder(s) {
    // Inherit the old layout until an ungrouped order is explicitly saved.
    // Moving Active must never compress the saved, interleaved status groups.
    if (s.ungroupedOrder) return s.ungroupedOrder;
    return [...new Set(s.sectionOrder.map(id => RESULT_GROUP_IDS.includes(id) ? "active" : id))];
  }
  function sectionOrderIsDefault(order) {
    if (!Array.isArray(order) || order.length !== SECTION_ORDER_DEFAULT.length) return false;
    return SECTION_ORDER_DEFAULT.every((id, i) => order[i] === id);
  }
  function moveSectionOrder(order, id, delta) {
    const list = normalizeSectionOrder(order);
    const idx = list.indexOf(id);
    if (idx < 0) return list;
    const to = Math.max(0, Math.min(list.length - 1, idx + delta));
    if (to === idx) return list;
    const [item] = list.splice(idx, 1);
    list.splice(to, 0, item);
    return list;
  }
  function reorderSectionOrder(order, fromId, toId) {
    const list = normalizeSectionOrder(order);
    const from = list.indexOf(fromId);
    const to = list.indexOf(toId);
    if (from < 0 || to < 0 || from === to) return list;
    const [item] = list.splice(from, 1);
    list.splice(to, 0, item);
    return list;
  }
  function normalizeResultGroupOpen(raw) {
    const out = {};
    for (const id of RESULT_GROUP_IDS) {
      out[id] = raw && typeof raw === "object" && typeof raw[id] === "boolean" ? raw[id] : true;
    }
    return out;
  }
  /** Map unified /settle + /needs state (with DOM status fallback) into one mutually exclusive section bucket. */
  function classifyRowResultGroup(settleInfo, needsInfo, domStatusText = "") {
    const st = settleInfo?.state;
    if (st === "needs") return "needs-input";
    if (st === "working") return "working";
    if (st === "hold") return "dont-settle";
    if (st === "read") return "read-first";
    if (needsInfo && Number(needsInfo.n) > 0) return "needs-input";
    const dom = String(domStatusText ?? "").trim();
    if (/^(?:input|approval|question|waiting\s+on\s+you)\b/i.test(dom)) return "needs-input";
    if (/^(?:working|running|preparing|starting|waiting)\b/i.test(dom)) return "working";
    if (/^(?:failed|interrupted|error)\b/i.test(dom)) return "dont-settle";
    return "other";
  }
  /** /needs can be a minute behind /settle: drop the asks /settle has already seen answered or replaced.
   *  Settled and snoozed threads have no reading there, so theirs stay. */
  function currentAsks(needsThreads, settleThreads) {
    return Object.fromEntries(Object.entries(needsThreads ?? {}).filter(([id, ask]) => {
      const t = settleThreads?.[id];
      return !t || t.state === "none" || (t.state === "needs" && t.replyId === ask.replyId);
    }));
  }
  function isFailureHold(settleInfo, domStatusText = "") {
    if (settleInfo?.state === "hold") {
      if (settleInfo.holdKind === "failed" || settleInfo.holdKind === "interrupted") return true;
      if (/^last run (?:failed|interrupted)\b/i.test(String(settleInfo.reason ?? ""))) return true;
    }
    return /^(?:failed|interrupted|error)\b/i.test(String(domStatusText ?? "").trim());
  }
  const workFailHeaderPillText = (n) => `${n} failed`;
  const workFailHeaderAriaSuffix = (n) => `, ${n} failed thread${n === 1 ? "" : "s"}`;
  /** Hold an entry briefly in Working after a run/helper finishes so quick handoffs don't flicker sections.
   *  Never delays transitions into Needs input, and never fires on an entry's first render. */
  function resolveWorkingHysteresis(key, rawBucket, now, holdMap, graceMs = WORKING_GRACE_MS) {
    if (!key || !holdMap || !(graceMs > 0)) return { bucket: rawBucket, wakeAt: null };
    if (rawBucket === "working") {
      holdMap.set(key, now + graceMs);
      return { bucket: "working", wakeAt: null };
    }
    if (rawBucket === "needs-input") {
      holdMap.delete(key);
      return { bucket: "needs-input", wakeAt: null };
    }
    const until = holdMap.get(key);
    if (Number.isFinite(until) && now < until) return { bucket: "working", wakeAt: until };
    holdMap.delete(key);
    return { bucket: rawBucket, wakeAt: null };
  }
  const MARKERS = ["bar", "outline", "off"];
  const DETAILS_MODES = ["locked", "auto"];
  const CHAT_WIDTH_LIMITS = [
    ["t3", "Follow T3"], ["full", "Always full"],
    ["comfortable", "Comfortable"], ["wide", "Wide"],
  ];
  const TITLE_LINES = Object.freeze([2, 3, "unlimited"]);
  // Claude AG outside the usage popup (glanceLabs): value, panel label.
  const CLAUDE_AG = Object.freeze([["line", "Thin line"], ["row", "Full row"], ["off", "Popup only"]]);
  // The Older section's choices: value, hours (null = by gaps, olderCutoff), panel label, header words.
  const OLDER_AFTER = Object.freeze([
    ["12h", 12, "12 hours", "12 hours"],
    ["1d", 24, "1 day", "1 day"],
    ["2d", 48, "2 days", "2 days"],
    ["3d", 72, "3 days", "3 days"],
    ["1w", 168, "1 week", "a week"],
    ["auto", null, "Auto", null],
  ]);
  const SHELF_UNITS = Object.freeze(["rows", "min", "hours", "days"]);
  const SHELF_UNIT_MS = Object.freeze({ min: 60e3, hours: 3600e3, days: 86400e3 });
  const SHELF_LIMITS = Object.freeze({
    snoozed: Object.freeze({
      key: "snoozedRule", legacyKey: "snoozedLimit", legacyLastKey: "snoozedLimitLast",
      label: "Snoozed",
      units: Object.freeze({
        rows: Object.freeze({ min: 1, max: 25, def: 3 }),
        min: Object.freeze({ min: 1, max: 1440, def: 30 }),
        hours: Object.freeze({ min: 1, max: 168, def: 12 }),
        days: Object.freeze({ min: 1, max: 365, def: 1 }),
      }),
    }),
    settled: Object.freeze({
      key: "settledRule", legacyKey: "settledLimit", legacyLastKey: "settledLimitLast",
      label: "Settled",
      units: Object.freeze({
        rows: Object.freeze({ min: 1, max: 10, def: 3 }),
        min: Object.freeze({ min: 1, max: 1440, def: 30 }),
        hours: Object.freeze({ min: 1, max: 168, def: 12 }),
        days: Object.freeze({ min: 1, max: 365, def: 1 }),
      }),
    }),
  });
  // Only the two native shelves have wake/settle clocks and legacy storage keys.
  const SECTION_LIMITS = Object.freeze({
    ...SHELF_LIMITS,
    ...Object.fromEntries([...RESULT_GROUP_IDS, "working", "pinned", "active", "older"].map((id) => [id, {
      label: SECTION_META[id]?.label ?? ({ pinned: "Pinned", active: "Active", older: "Older" })[id],
      key: id + "Rule",
      units: { ...SHELF_LIMITS.snoozed.units, rows: { min: 1, max: 100, def: 3 } },
    }])),
  });
  function defaultShelfRule(shelf) {
    const cfg = SECTION_LIMITS[shelf];
    const last = {};
    for (const u of SHELF_UNITS) last[u] = cfg.units[u].def;
    // Old versions saved the three-row default even on unrelated edits.
    // Explicitly choosing three in the new editor records autoCap: false.
    return SHELF_LIMITS[shelf]
      ? { unit: "rows", value: cfg.units.rows.def, lastUnit: "rows", last, autoCap: true }
      : { unit: "auto", value: cfg.units.rows.def, lastUnit: "rows", last };
  }
  function parseShelfUnitValue(v, shelf, unit) {
    const u = SECTION_LIMITS[shelf]?.units?.[unit];
    if (!u) return null;
    return Number.isInteger(v) && v >= u.min && v <= u.max ? v : null;
  }
  function normalizeShelfRule(rawRule, legacyVal, legacyLast, shelf) {
    const cfg = SECTION_LIMITS[shelf];
    if (!cfg) return null;
    const base = defaultShelfRule(shelf);
    if (rawRule && typeof rawRule === "object" && !Array.isArray(rawRule)) {
      const last = { ...base.last };
      if (rawRule.last && typeof rawRule.last === "object") {
        for (const u of SHELF_UNITS) {
          const v = parseShelfUnitValue(rawRule.last[u], shelf, u);
          if (v !== null) last[u] = v;
        }
      }
      const unit = ["auto", "all", ...SHELF_UNITS].includes(rawRule.unit) ? rawRule.unit : base.unit;
      const lastUnit = SHELF_UNITS.includes(unit) ? unit : (SHELF_UNITS.includes(rawRule.lastUnit) ? rawRule.lastUnit : "rows");
      const valUnit = lastUnit;
      const parsedVal = parseShelfUnitValue(rawRule.value, shelf, valUnit);
      const value = parsedVal ?? last[valUnit];
      if (SHELF_UNITS.includes(unit)) last[unit] = value;
      const rule = { unit, value, lastUnit, last };
      if (SHELF_LIMITS[shelf] && rawRule.clock === "message") rule.clock = "message";
      if (base.autoCap && unit === "rows" && value === base.value) rule.autoCap = rawRule.autoCap !== false;
      return rule;
    }
    // Migrate legacy D'' numeric/"all" keys cleanly into unit="rows" / "all".
    if (legacyVal === "all") {
      const l = parseShelfUnitValue(legacyLast, shelf, "rows") ?? base.last.rows;
      return { unit: "all", value: l, lastUnit: "rows", last: { ...base.last, rows: l } };
    }
    const n = parseShelfUnitValue(legacyVal, shelf, "rows");
    if (n !== null) {
      if (base.autoCap && n === base.value) return base;
      return { unit: "rows", value: n, lastUnit: "rows", last: { ...base.last, rows: n } };
    }
    return base;
  }
  function shelfRuleEqual(a, b) {
    if (!a || !b) return a === b;
    return a.unit === b.unit && a.clock === b.clock && a.autoCap === b.autoCap
      && (a.unit === "all" || a.unit === "auto" || a.value === b.value);
  }
  function isShelfTimeRule(rule) {
    return Boolean(rule && Object.prototype.hasOwnProperty.call(SHELF_UNIT_MS, rule.unit));
  }
  function shelfUnitLabel(unit, n) {
    if (unit === "rows") return n === 1 ? "row" : "rows";
    if (unit === "min") return n === 1 ? "minute" : "minutes";
    if (unit === "hours") return n === 1 ? "hour" : "hours";
    if (unit === "days") return n === 1 ? "day" : "days";
    return "";
  }
  function shelfRuleSummary(shelf, rule, liveCount = null) {
    if (rule?.autoCap) return "Up to " + rule.value + " rows with Auto-fit";
    if (rule?.unit === "auto") return "Follows Auto-fit";
    if (!rule || rule.unit === "all") return "All rows";
    if (rule.unit === "rows") return rule.value === 1 ? "First row" : `First ${rule.value} rows`;
    const span = `${rule.value} ${shelfUnitLabel(rule.unit, rule.value)}`;
    const base = !SHELF_LIMITS[shelf] || rule.clock === "message" ? "Last message within " + span
      : shelf === "snoozed" ? `Waking in less than ${span}` : `Settled less than ${span} ago`;
    return Number.isInteger(liveCount) ? `${base} \u00b7 ${liveCount} now` : base;
  }
  /** Typed Settings input: unsigned digits clamp to [min, max] for the active unit; empty or non-digit text is invalid (null). */
  function parseShelfInput(text, shelf, unit = "rows") {
    const u = SECTION_LIMITS[shelf]?.units?.[unit];
    if (!u) return null;
    const trimmed = String(text ?? "").trim();
    if (!/^\d+$/.test(trimmed)) return null;
    const n = Number(trimmed);
    return Math.min(u.max, Math.max(u.min, n));
  }
  const FOOTER_TEAM = [
    ["always-show", "Always show"],
    ["start-open", "Start open, click to fold"],
    ["start-folded", "Start folded, click to open"],
    ["always-hide", "Always hide"],
  ];
  // Andy's four choices for the Made so far list, in panel order. open-short is the default.
  const FOOTER_MADE_MODES = [
    ["start-folded", "Start folded"],
    ["open-short", "Open short lists"],
    ["always-open", "Always open"],
    ["hide", "Hide"],
  ];
  const FOOTER_MADE_GROUPS = [
    ["flat", "Flat"],
    ["day", "By day"],
  ];
  const FOOTER_MADE_BADGES = [
    ["pills", "Color pills"],
    ["dots", "Color dots"],
    ["plain", "Plain text"],
  ];
  const FOOTER_MADE_PREVIEWS = [
    ["hover-alt", "Hover + ⌥-click"],
    ["direct", "Direct click"],
    ["alt-only", "⌥-click"],
    ["off", "Off"],
  ];
  // Round 1's four presets, as heading + body families.
  const LEGACY_PRESETS = { "3A": ["Caveat", "Kalam"], "3B": ["Noteworthy", "Bradley Hand"], "3C": ["Architects Daughter", "Patrick Hand"], "3D": ["SignPainter", "Chalkboard SE"] };
  const familyName = (v) => (typeof v === "string" && (v === "off" || /^[A-Za-z0-9 ]{2,40}$/.test(v)) ? v : null);
  // Font sizes: 5% steps from 80% to 200%. "Your fonts" stops drawing a name bigger at NAME_CAP so its line keeps its height.
  const SIZE_MIN = 80, SIZE_MAX = 200, NAME_CAP = 150;
  const sizePct = (v) => (Number.isInteger(v) && v >= SIZE_MIN && v <= SIZE_MAX && v % 5 === 0 ? v : null);
  const fontPick = (v) => ({ family: familyName(v?.family) ?? "off", size: sizePct(v?.size) });


  // Eighteen public areas. Body stays a migration source only. Presentation of the
  // pickers is separate: these ids, aliases and the source graph do not depend on the panel.
  const FONT_ROLES = Object.freeze([
    Object.freeze({ id: "head", key: "fontHead", alias: "T3X Heading", attr: "data-t3x-fh", title: "Headings" }),
    Object.freeze({ id: "composer", key: "fontComposer", alias: "T3X Composer", attr: "data-t3x-fc", title: "Message composer" }),
    Object.freeze({ id: "prompts", key: "fontPrompts", alias: "T3X Prompts", attr: "data-t3x-fprompts", title: "Your prompts" }),
    Object.freeze({ id: "main", key: "fontMain", alias: "T3X Main", attr: "data-t3x-fm", title: "Replies" }),
    Object.freeze({ id: "quotes", key: "fontQuotes", alias: "T3X Quotes", attr: "data-t3x-fq", title: "Quotes" }),
    Object.freeze({ id: "footer", key: "fontFooter", alias: "T3X Footer", attr: "data-t3x-ffooter", title: "Reply footer" }),
    Object.freeze({ id: "reasoning", key: "fontReasoning", alias: "T3X Reasoning", attr: "data-t3x-fr", title: "Reasoning" }),
    Object.freeze({ id: "plans", key: "fontPlans", alias: "T3X Plans", attr: "data-t3x-fp", title: "Plans" }),
    Object.freeze({ id: "questions", key: "fontQuestions", alias: "T3X Questions", attr: "data-t3x-fquestions", title: "Questions" }),
    Object.freeze({ id: "viz", key: "fontViz", alias: "T3X Viz", attr: "data-t3x-fv", title: "Visualizations" }),
    Object.freeze({ id: "interface", key: "fontInterface", alias: "T3X Interface", attr: "data-t3x-fi", title: "Interface" }),
    Object.freeze({ id: "tables", key: "fontTables", alias: "T3X Tables", attr: "data-t3x-ftables", title: "Tables" }),
    Object.freeze({ id: "links", key: "fontLinks", alias: "T3X Links", attr: "data-t3x-flinks", title: "Links" }),
    Object.freeze({ id: "paths", key: "fontPaths", alias: "T3X Paths", attr: "data-t3x-fpaths", title: "File paths" }),
    Object.freeze({ id: "threadtitles", key: "fontThreadtitles", alias: "T3X Thread titles", attr: "data-t3x-fthreadtitles", title: "Thread titles" }),
    Object.freeze({ id: "tooltips", key: "fontTooltips", alias: "T3X Tooltips", attr: "data-t3x-ftooltips", title: "Tooltips" }),
    Object.freeze({ id: "usage", key: "fontUsage", alias: "T3X Usage", attr: "data-t3x-fusage", title: "Usage page" }),
    Object.freeze({ id: "sidebar", key: "fontSidebar", alias: "T3X Sidebar", attr: "data-t3x-fsidebar", title: "Sidebar labels" }),
  ]);
  const FONT_ROLE_BY_ID = Object.create(null);
  for (const role of FONT_ROLES) FONT_ROLE_BY_ID[role.id] = role;

  function cleanSource(value, id) {
    if (value === "native" || value === "own") return value;
    if (typeof value !== "string" || !value.startsWith("link:")) return "native";
    const target = value.slice(5);
    if (!FONT_ROLE_BY_ID[target] || target === id) return "native";
    return `link:${target}`;
  }
  function inferSource(id, picks, plantext) {
    const pick = picks[id] || { family: "off", size: null };
    if (id === "plans" && pick.family === "off" && plantext && picks.interface && picks.interface.family !== "off") return "link:interface";
    return pick.family === "off" ? "native" : "own";
  }
  /** A present invalid map (array, null, non-object) is all native and does not infer.
   *  A present invalid entry is native. An absent map or entry infers from the stored pick. */
  function normalizeFontSources(raw, out, plantext) {
    const ids = FONT_ROLES.map((role) => role.id);
    const picks = Object.create(null);
    for (const role of FONT_ROLES) picks[role.id] = out[role.key];
    const allNative = () => {
      const sources = Object.create(null);
      for (const id of ids) sources[id] = "native";
      return sources;
    };
    if (raw !== undefined && (raw === null || typeof raw !== "object" || Array.isArray(raw))) return allNative();
    const present = raw !== undefined;
    const sources = Object.create(null);
    for (const id of ids) {
      if (!present || !Object.prototype.hasOwnProperty.call(raw, id)) sources[id] = inferSource(id, picks, plantext);
      else sources[id] = cleanSource(raw[id], id);
    }
    return sources;
  }
  /** Terminal role id, or null when the chain is native or enters a cycle. Each start walks
   *  its own chain, so the result does not depend on key order. */
  function resolveFontGraph(sources) {
    const ids = FONT_ROLES.map((role) => role.id);
    const safe = sources && typeof sources === "object" && !Array.isArray(sources) ? sources : {};
    const terminal = Object.create(null);
    for (const start of ids) {
      const seen = new Set();
      let cur = start;
      let found = null;
      for (let n = 0; n <= ids.length; n++) {
        if (seen.has(cur)) { found = null; break; }
        seen.add(cur);
        const src = Object.prototype.hasOwnProperty.call(safe, cur) ? safe[cur] : "native";
        if (src === "own") { found = cur; break; }
        if (typeof src === "string" && src.startsWith("link:")) {
          const next = src.slice(5);
          if (!ids.includes(next) || next === cur) { found = null; break; }
          cur = next;
          continue;
        }
        found = null;
        break;
      }
      terminal[start] = found;
    }
    return terminal;
  }
  function effectiveFontPick(settings, role) {
    const blank = { family: "off", size: null };
    if (!FONT_ROLE_BY_ID[role]) return { ...blank };
    const terminal = resolveFontGraph(settings && settings.fontSources)[role];
    if (!terminal) return { ...blank };
    const pick = settings[FONT_ROLE_BY_ID[terminal].key];
    if (!pick || pick.family === "off") return { ...blank };
    return { family: pick.family, size: pick.size ?? null };
  }
  function fontLinkWouldCycle(sources, role, target) {
    if (!FONT_ROLE_BY_ID[role] || !FONT_ROLE_BY_ID[target] || role === target) return true;
    const seen = new Set();
    let cur = target;
    while (cur && !seen.has(cur)) {
      if (cur === role) return true;
      seen.add(cur);
      const src = sources && Object.prototype.hasOwnProperty.call(sources, cur) ? sources[cur] : "native";
      if (typeof src === "string" && src.startsWith("link:")) cur = src.slice(5);
      else return false;
    }
    return true;
  }
  /** Areas close enough to share a font. Nothing follows these on its own: the ✦ panel and Fonts
   *  offer to point the rest of an area's group at it, and only when asked. */
  const FONT_SIMILAR_GROUPS = Object.freeze([
    Object.freeze(["main", "quotes", "reasoning", "plans", "questions"]),
    Object.freeze(["composer", "prompts"]),
    Object.freeze(["head", "threadtitles"]),
    Object.freeze(["tables", "footer"]),
    Object.freeze(["links", "paths"]),
    Object.freeze(["sidebar", "tooltips", "interface", "usage"]),
  ]);
  /** The rest of id's group that doesn't already use id's font and could follow it without a cycle. */
  function similarFontAreas(sources, id) {
    const group = FONT_SIMILAR_GROUPS.find((g) => g.includes(id));
    if (!group) return [];
    const terminal = resolveFontGraph(sources);
    return group.filter((a) => a !== id && terminal[a] !== id && !fontLinkWouldCycle(sources, a, id));
  }
  function usagePageHash(hash) {
    const path = String(hash ?? "").replace(/^#/, "").split(/[?#]/)[0];
    let parts;
    try {
      parts = path.split("/").filter(Boolean).map((part) => decodeURIComponent(part));
    } catch {
      return false;
    }
    return parts.length === 1 && parts[0] === "usage";
  }
  function usageContainerMatches(classNames, headingText, hash) {
    if (!usagePageHash(hash)) return false;
    const names = new Set(String(classNames ?? "").split(/\s+/).filter(Boolean));
    for (const need of ["mx-auto", "flex", "w-full", "flex-col", "gap-6", "px-5", "pt-6", "pb-12", "sm:px-6"]) {
      if (!names.has(need)) return false;
    }
    return String(headingText ?? "").trim() === "Usage";
  }

  function readSettings(raw) {
    let s = {};
    try {
      s = raw ? JSON.parse(raw) : {};
    } catch {}
    if (!s || typeof s !== "object") s = {};
    const hasPrompts = Object.prototype.hasOwnProperty.call(s, "fontPrompts");
    const out = { ...DEFAULTS, fontHead: { ...DEFAULTS.fontHead }, fontBody: { ...DEFAULTS.fontBody }, fontMain: fontPick(s.fontMain), fontTargets: { ...DEFAULTS.fontTargets } };
    for (const k of BOOL_KEYS) if (typeof s[k] === "boolean") out[k] = s[k];
    if (MARKERS.includes(s.marker)) out.marker = s.marker;
    if (DETAILS_MODES.includes(s.detailsMode)) out.detailsMode = s.detailsMode;
    if (CHAT_WIDTH_LIMITS.some(([value]) => value === s.chatWidthLimit)) out.chatWidthLimit = s.chatWidthLimit;
    if (FOOTER_TEAM.some(([v]) => v === s.footerTeam)) out.footerTeam = s.footerTeam;
    if (FOOTER_MADE_MODES.some(([v]) => v === s.footerMade)) out.footerMade = s.footerMade;
    if (FOOTER_MADE_GROUPS.some(([v]) => v === s.footerMadeGroup)) out.footerMadeGroup = s.footerMadeGroup;
    if (FOOTER_MADE_BADGES.some(([v]) => v === s.footerMadeBadges)) out.footerMadeBadges = s.footerMadeBadges;
    if (FOOTER_MADE_PREVIEWS.some(([v]) => v === s.footerMadePreview)) out.footerMadePreview = s.footerMadePreview;
    if (OLDER_AFTER.some(([v]) => v === s.olderAfter)) out.olderAfter = s.olderAfter;
    if (CLAUDE_AG.some(([v]) => v === s.claudeAg)) out.claudeAg = s.claudeAg;
    if (TITLE_LINES.includes(s.titleLines)) out.titleLines = s.titleLines;
    for (const [shelf, cfg] of Object.entries(SECTION_LIMITS)) {
      out[cfg.key] = normalizeShelfRule(s[cfg.key], cfg.legacyKey && s[cfg.legacyKey], cfg.legacyLastKey && s[cfg.legacyLastKey], shelf);
    }
    out.sectionOrder = normalizeSectionOrder(s.sectionOrder);
    if (Array.isArray(s.ungroupedOrder) && s.ungroupedOrder.length === UNGROUPED_DEFAULT.length
        && UNGROUPED_DEFAULT.every(id => s.ungroupedOrder.includes(id))) {
      out.ungroupedOrder = s.ungroupedOrder;
    }
    out.resultGroupOpen = normalizeResultGroupOpen(s.resultGroupOpen);
    out.popSpots = readSpots(s.popSpots);
    if (s.fontHead || s.fontBody) {
      out.fontHead = fontPick(s.fontHead);
      out.fontBody = fontPick(s.fontBody);
    } else if (LEGACY_PRESETS[s.font]) {
      const [head, body] = LEGACY_PRESETS[s.font];
      out.fontHead = { family: head, size: null };
      out.fontBody = { family: body, size: null };
    }
    if (s.fontTargets && typeof s.fontTargets === "object") {
      for (const t of TARGETS) if (typeof s.fontTargets[t] === "boolean") out.fontTargets[t] = s.fontTargets[t];
    }
    const migrated = { Composer: out.fontBody, Quotes: out.fontBody, Interface: out.fontMain,
      Plans: out.fontTargets.plantext ? out.fontMain : DEFAULTS.fontPlans };
    for (const name of ["Composer", "Quotes", "Interface", "Plans", "Questions", "Reasoning", "Viz", "Footer", "Tables", "Links", "Paths", "Threadtitles", "Tooltips", "Usage", "Sidebar"]) {
      const key = `font${name}`;
      out[key] = fontPick(s.fontSchema === 2 || Object.prototype.hasOwnProperty.call(s, key) ? s[key] : migrated[name]);
    }
    // The raw key is the once marker; explicit Off survives later Main/mine changes.
    out.fontPrompts = fontPick(hasPrompts ? s.fontPrompts : out.fontTargets.mine !== false ? out.fontMain : DEFAULTS.fontPrompts);
    out.fontSchema = 2;
    // A missing list is none. Names use the same family rule as a pick (not "off").
    out.hiddenFonts = [...new Set((Array.isArray(s.hiddenFonts) ? s.hiddenFonts : []).filter((n) => typeof n === "string" && n !== "off" && /^[A-Za-z0-9 ]{2,40}$/.test(n)))];
    out.fontSources = normalizeFontSources(Object.prototype.hasOwnProperty.call(s, "fontSources") ? s.fontSources : undefined, out, out.fontTargets.plantext === true);
    return out;
  }

  // ---------- moving popups (the pure part) ----------

  const POP_KINDS = Object.freeze(["panel", "usage", "handover", "chain", "fonts", "card", "pickbar"]);
  /** Saved spots: { kind: { ax: "l"|"r", x, ay: "t"|"b", y } }, each measured from the window edges nearest the
   *  popup, so one dragged to the right stays on the right when the window changes size. */
  function readSpots(v) {
    const out = {}, num = (n) => Math.round(Math.min(4000, Math.max(-4000, n)));
    if (!v || typeof v !== "object") return out;
    for (const k of POP_KINDS) {
      const p = v[k];
      if (p && (p.ax === "l" || p.ax === "r") && (p.ay === "t" || p.ay === "b") && Number.isFinite(p.x) && Number.isFinite(p.y)) out[k] = { ax: p.ax, x: num(p.x), ay: p.ay, y: num(p.y) };
    }
    return out;
  }
  /** A box's spot in a vw×vh window, from the nearer left/right and top/bottom edges. */
  function spotFrom(b, vw, vh) {
    const ax = b.left + (b.right - b.left) / 2 <= vw / 2 ? "l" : "r", ay = b.top + (b.bottom - b.top) / 2 <= vh / 2 ? "t" : "b";
    return { ax, x: Math.round(ax === "l" ? b.left : vw - b.right), ay, y: Math.round(ay === "t" ? b.top : vh - b.bottom) };
  }
  /** Where a w×h card covers the least of the `avoid` rects, inside a vw×vh window with margin m. Candidates line
   *  up with every rect's edges, touching or m away, and with the window's (plus a coarse grid), so an exact gap
   *  is never missed. Order: `keep` (text just picked) uncovered whenever any spot allows; least text covered;
   *  least of the m-wide breathing room around the text; nearest `keep`, else the text, else the top right.
   *  Among equals, the right-hand side first. */
  function clearSpot(w, h, avoid, { vw, vh, m = 12, keep = null } = {}) {
    const maxX = Math.max(m, vw - w - m), maxY = Math.max(m, vh - h - m), xs = new Set([m, maxX]), ys = new Set([m, maxY]);
    for (let x = m; x < maxX; x += 48) xs.add(x);
    for (let y = m; y < maxY; y += 48) ys.add(y);
    const all = keep ? [...avoid, keep] : avoid;
    for (const r of all) {
      for (const x of [r.right, r.right + m, r.left - w, r.left - m - w]) xs.add(x); // unrounded: text edges sit on fractions
      for (const y of [r.bottom, r.bottom + m, r.top - h, r.top - m - h]) ys.add(y);
    }
    const inX = [...xs].filter((x) => x >= m && x <= maxX).sort((a, b) => b - a), inY = [...ys].filter((y) => y >= m && y <= maxY).sort((a, b) => a - b);
    const padded = all.map((r) => ({ left: r.left - m, top: r.top - m, right: r.right + m, bottom: r.bottom + m }));
    const area = (x, y, r) => Math.max(0, Math.min(x + w, r.right) - Math.max(x, r.left)) * Math.max(0, Math.min(y + h, r.bottom) - Math.max(y, r.top));
    const gap = (x, y, r) => Math.hypot(Math.max(0, r.left - (x + w), x - r.right), Math.max(0, r.top - (y + h), y - r.bottom));
    const same = (a, b) => Math.abs(a - b) <= 0.5;
    let best = null;
    for (const x of inX) for (const y of inY) {
      const k = keep && area(x, y, keep) > 0 ? 1 : 0;
      if (best && k > best.k) continue;
      const tied = best && k === best.k;
      let cover = 0, pad = 0;
      for (const r of avoid) { cover += area(x, y, r); if (tied && cover > best.cover + 0.5) break; }
      if (tied && cover > best.cover + 0.5) continue;
      const level = tied && same(cover, best.cover);
      for (const r of padded) { pad += area(x, y, r); if (level && pad > best.pad + 0.5) break; }
      if (level && pad > best.pad + 0.5) continue;
      let near = keep ? gap(x, y, keep) : avoid.length ? Infinity : maxX - x + y - m;
      if (!keep) for (const r of avoid) near = Math.min(near, gap(x, y, r));
      if (!best || k < best.k || (!same(cover, best.cover) ? cover < best.cover : !same(pad, best.pad) ? pad < best.pad : near < best.near)) best = { left: x, top: y, k, cover, pad, near };
    }
    return best ? { left: best.left, top: best.top } : { left: maxX, top: m };
  }

  // ---------- font lists ----------

  /** Which styles the two filter chips show: print always; semi-cursive ("partly") with "Show semi-cursive"
   *  or with "Print only" off; cursive ("joined") only when both chips are off. */
  function fontVisible(f, s) {
    if (f.style === "print") return true;
    if (f.style === "partly") return Boolean(s.showPartly || !s.printOnly);
    return !s.printOnly && !s.showPartly;
  }
  function fontTags(f, native = true) {
    return [
      f.isNew ? "new" : null, // added in the list's current version (catalog listVersion), first until the list next changes
      f.source !== "t3" && f.note ? f.note : null, // a family's own menu note, e.g. Iansui's "a darker Klee One"
      f.narrow ? "narrow" : null,
      f.tall ? "tall" : null,
      f.style === "partly" ? "semi-cursive" : f.style === "joined" ? "cursive" : null,
      f.hard ? "hard to read small" : null,
      f.source === "mac" ? (native ? "on your Mac" : "not on this Mac") : null,
      f.source === "t3" ? f.note : null,
    ].filter(Boolean);
  }
  /** T3's own typography settings (Settings → Appearance), listed first in the font menus. They
   *  follow T3's current values live through its CSS variables, so they need no font file and take
   *  no size. Visualizations are left out: their sandboxed frames can't see T3's variables. */
  const T3_SYSTEM_STACK = '-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif';
  const T3_FONTS = Object.freeze([
    ["T3 interface font", "var(--font-sans)", "follows T3's interface font"],
    ["T3 composer font", "var(--font-composer, var(--font-sans))", "follows T3's composer font"],
    ["T3 code font", "var(--font-mono)", "follows T3's code font"],
    ["T3 system font", T3_SYSTEM_STACK, "T3's built-in default"],
  ].map(([name, css, note]) => Object.freeze({ name, css, note, source: "t3", group: "t3", style: "print", width: 0 })));
  const t3Font = (name) => T3_FONTS.find((f) => f.name === name) || null;

  /** The menus' groups, in order (Small capitals first after T3 Code settings, 6 Dec 2026; Rounded print 13 Nov 2026). */
  const FONT_GROUPS = Object.freeze([["t3", "T3 Code settings"], ["sc", "Small capitals"], ["hand", "Handwritten"], ["round", "Rounded print"], ["cond", "Condensed print"]]);
  /** The service's catalog as the pickers use it: T3's own fonts first, then the families (names checked, at most
   *  200), each marked isNew while its defined newIn equals the list's defined listVersion. A catalog from before
   *  list versions (no listVersion) marks nothing new. */
  function normalizeCatalog(c) {
    const listVersion = Number.isInteger(c?.listVersion) ? c.listVersion : null;
    const families = (Array.isArray(c?.families) ? c.families : [])
      .filter((f) => f && typeof f.name === "string" && f.source !== "t3" && !t3Font(f.name)).slice(0, 200)
      .map((f) => ({ ...f, isNew: listVersion !== null && Number.isInteger(f.newIn) && f.newIn === listVersion }));
    const list = [...T3_FONTS, ...families];
    list.listVersion = listVersion;
    list.xRatioMedian = Number.isInteger(c?.xRatioMedian) ? c.xRatioMedian : null;
    list.uiWidth = Number.isFinite(c?.uiWidth) ? c.uiWidth : null; // the system sentence width the Width lines use
    return list;
  }
  /** You hid this family from every list. Independent of the style chips. */
  function fontUserHidden(f, s) {
    return Boolean(f && Array.isArray(s?.hiddenFonts) && s.hiddenFonts.includes(f.name));
  }
  /** In a list: the style chips, then (unless it is the current choice) a font you hid while Show hidden is off. */
  function fontListed(f, s, current) {
    if (!f) return false;
    if (f.name === current) return true;
    if (!fontVisible(f, s)) return false;
    if (fontUserHidden(f, s) && !s?.showHidden) return false;
    return true;
  }

  /** Picker groups, narrowest first (the board's measured sentence width); near-ties put ★ first.
   *  The current choice always stays listed, marked when the filter would hide it.
   *  T3's own fonts come first when the catalog carries them, except for Visualizations. */
  function fontOptions(catalog, s, current, native = () => true, role = null) {
    const groups = FONT_GROUPS.filter(([g]) => g !== "t3" || role !== "viz");
    return groups.map(([g, label]) => ({
      label,
      options: (Array.isArray(catalog) ? catalog : [])
        .filter((f) => f && f.group === g && fontListed(f, s, current))
        .sort((a, b) => Math.round(a.width / 10) - Math.round(b.width / 10) || Number(Boolean(b.star)) - Number(Boolean(a.star)) || a.width - b.width)
        .map((f) => {
          const hidden = !fontVisible(f, s);
          const userHidden = fontUserHidden(f, s);
          const tags = fontTags(f, f.source !== "mac" || native(f.name));
          // Gap G6 (Andy, 14 Nov 2026 7:16 PM)
          const mark = fontMenuMark(hidden, userHidden);
          return { name: f.name, hidden, userHidden, label: `${f.name}${f.star ? " ★" : ""}${tags.length ? ` · ${tags.join(", ")}` : ""}${mark}` };
        }),
    })).filter((g) => g.options.length);
  }

  /** Follow the displayed menu order, retaining a missing Mac choice as an anchor. */
  function fontNeighbor(catalog, settings, current, direction, native = () => true, role = null) {
    const entries = fontOptions(catalog, settings, current, native, role).flatMap((g) => g.options);
    const available = new Set((catalog ?? []).filter((f) => (f.source !== "mac" || native(f.name)) && (f.source !== "t3" || role !== "viz")).map((f) => f.name));
    const start = entries.findIndex((f) => f.name === current);
    const delta = direction < 0 ? -1 : 1;
    for (let n = 1; n <= entries.length; n++) {
      const i = start < 0 ? (delta > 0 ? n - 1 : entries.length - n) : (start + delta * n + entries.length) % entries.length;
      const name = entries[i].name;
      if (name !== current && available.has(name)) return name;
    }
    return null;
  }

  // ---------- "About this font" (13 Nov 2026, design S′): the words ----------
  // Every user-visible template for the font details lives here, so a wording change is one edit. Wording
  // confirmed by Andy on 13 Nov 2026, 9:51 PM ("Yes, use this wording"), the design team's W3.
  // The records' own prose (desc, apart, background…) comes from the service's /font-about, never from this file.
  const joinAnd = (xs) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);
  const FONT_TEXT = Object.freeze({
    panelTitle: "About this font",
    paneSwapSub: "About the highlighted font",
    paneSwapHead: (area) => `${area} · ${FONT_TEXT.paneSwapSub}`, // the short window's swap: one heading line (10G′, 14 Nov 2026)
    apartHead: "What sets it apart",
    usingHead: "Using it here",
    backgroundHead: "Background",
    technicalHead: "Technical",
    lowerCaseLabel: "Lower case",
    widthLabel: "Width",
    weightLabel: "Weight",
    lettersLabel: "Letters",
    // Card, Technical line.
    lowerCaseLine: (n, median) => `Lower case ${n}% as tall as capitals (typical here: about ${median}%).`,
    smallCapsLine: (n) => `Lower-case letters appear as small capitals, ${n}% as tall as capitals.`,
    weightLine: (w, latinOnly) => (latinOnly ? `${w} weight; Latin letters only in this copy.` : `${w} weight.`),
    // Panel, Technical rows.
    lowerCaseRow: (n, median) => `${n}% of capital height; typical here is about ${median}%`,
    smallCapsRow: (n) => `Small capitals, ${n}% of capital height`,
    widthRow: (n) => (n > 0 ? `A sample sentence at the default size is about ${n}% wider than in T3's built-in system font at 100%`
      : n < 0 ? `A sample sentence at the default size is about ${-n}% narrower than in T3's built-in system font at 100%` : FONT_TEXT.widthSame),
    widthSame: "A sample sentence at the default size is about as wide as in T3's built-in system font at 100%",
    // Panel Width (14 Nov 2026): stacked lines from the unrounded ratio, not the integer widthVsSystem.
    widthIntro: "A sample sentence, against T3's system font at 100%, is about:",
    scoreHead: "Screen readability test",
    scoreExp: " · experimental",
    scoreHard: "The menu's “hard to read small” mark is from a look at the letters, separate from this test.",
    scoreMethodTail: "Score = 100 × √(letters × reading), each part capped at 1.15. Moving the accuracy standards by 5 points moves most fonts under 1 point, a few messy hand fonts up to 10.",
    hideFoot: "Hide this font",
    unhideFoot: "Unhide", // the menu pill; the About button says unhidePanel
    unhidePanel: "Unhide this font",
    hideNote: "Hides it from every font list; Show hidden brings it back.",
    hideNoteYou: "Hidden by you; Unhide puts it back in every font list.",
    hideNotePrint: "Hidden by you and by Print only; Unhide undoes only your part.",
    hideNoteFilter: "Hidden by you and by the filter; Unhide leaves it hidden until Print only and Show semi-cursive are both off.",
    storyHead: "Story",
    hiddenByYou: "hidden by you",
    hiddenShort: "hidden", // line 3 where "hidden by you" would add a line (gate gap Q1, Andy 15 Nov 2026)
    // Using it here: why the default size (the floor form only when the match fell below 80%), the style, bold, usage.
    defaultSize: (size) => `Default size here ${size}%, to bring its lower case close to the height of T3's built-in system font at 100%.`,
    defaultSizeFloor: (size) => `Default size here ${size}%, the smallest size; its lower case is still taller than the lower case of T3's built-in system font at 100%.`,
    defaultSizeSmallCaps: (size) => `Default size here ${size}%, to bring its small capitals close to the lower-case height of T3's built-in system font at 100%.`,
    defaultSizeSmallCapsFloor: (size) => `Default size here ${size}%, the smallest size; its small capitals are still taller than the lower case of T3's built-in system font at 100%.`,
    style: Object.freeze({ print: "Print: letters mostly stand apart.", partly: "Semi-cursive: some letters join.", joined: "Cursive: most letters join up." }),
    boldSame: "Bold text shows in the same weight.", // one-weight families, only where BOLD_SAME_CHECKED says T3 showed it
    // Usage (card line and panel), in the ✦ panel's order.
    usageNone: "Not used anywhere yet.",
    usageSame: (list, size) => `You use it for ${list}, at ${size}%.`,
    usageMixed: (list) => `You use it for ${list}.`,
    usageMixedMore: (list) => `You use it for ${list}, sizes not listed.`,
    usageNoSize: (list) => `You use it for ${list}.`, // T3's own fonts take T3's size
    // Special kinds and states.
    t3Follows: (which, now) => `Follows T3's Settings → Appearance ${which} font (now: ${now}). The size buttons don't apply.`,
    nowSystem: "the system font",
    t3System: "Uses T3's built-in system font. The size buttons don't apply.",
    macMissing: "Not on this Mac; text would stay in T3's font.",
    hiddenPrint: "Hidden by Print only; listed because it's your current choice.", // a semi-cursive choice
    hiddenCursive: "Hidden until Print only and Show semi-cursive are both off; listed because it's your current choice.",
    detailsFailed: "Font details couldn't load.",
    detailsNone: "No details for this font.", // a font with no record: the panel and docked card only (7A, 14 Nov 2026)
    // The ✦ row's size number, last sentence, on rows whose name is drawn capped (11C add-on, 14 Nov 2026).
    sizeCapNote: (cap, size) => `The font name above is drawn at ${cap}%; the app uses ${size}%.`,
  });
  /** Where T3 showed bold text in a one-weight family in the same weight, by source (the build's live check,
   *  13 Nov 2026, T3's web UI in Chromium 152 and 157): a Mac family's own file (Bradley Hand) drew bold text
   *  pixel for pixel the same; a Google family's file (Zen Kurenaido) drew it slightly heavier (made-up bold),
   *  so Google families never say so. */
  const BOLD_SAME_CHECKED = Object.freeze({ google: false, mac: true });
  const T3_FONT_KIND = Object.freeze({ "T3 interface font": "interface", "T3 composer font": "composer", "T3 code font": "code" });
  const SYSTEM_ALIASES = new Set(["-apple-system", "system-ui", "blinkmacsystemfont", "ui-sans-serif", "ui-monospace", "ui-serif", "ui-rounded"]);
  /** The first family a CSS font-family list names, unquoted, or "the system font" for a system alias. */
  function firstFamily(stack) {
    const first = String(stack ?? "").split(",")[0]?.trim().replace(/^["']|["']$/g, "") ?? "";
    if (!first) return null;
    return SYSTEM_ALIASES.has(first.toLowerCase()) ? FONT_TEXT.nowSystem : first;
  }
  /** "You use it for …": entries are { label, size } in the ✦ panel's order; T3's own fonts have no size. Three
   *  areas, then "and N more"; the shared size only when every area has it; semicolons when a shown name has a comma,
   *  and then "; and" before the last area, at any count (9B, 14 Nov 2026), "and N more" included ("A; B; C; and 2
   *  more", 1B, 14 Nov 2026). */
  function usageSentence(entries, { noSize = false } = {}) {
    if (!entries.length) return FONT_TEXT.usageNone;
    const shown = entries.slice(0, 3), more = entries.length - shown.length;
    const sep = shown.some((e) => e.label.includes(",")) ? "; " : ", ", last = sep === "; " ? "; and " : " and ";
    const list = (xs) => (more ? `${xs.join(sep)}${last}${more} more` : xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(sep)}${last}${xs.at(-1)}`);
    if (noSize) return FONT_TEXT.usageNoSize(list(shown.map((e) => e.label)));
    if (new Set(entries.map((e) => e.size)).size === 1) return FONT_TEXT.usageSame(list(shown.map((e) => e.label)), entries[0].size);
    const mixed = list(shown.map((e) => `${e.label} at ${e.size}%`));
    return more ? FONT_TEXT.usageMixedMore(mixed) : FONT_TEXT.usageMixed(mixed);
  }
  /** A record string with any "YEARS(1992, 1993, 2001)" token from the writer filled in as the file gives them. */
  const creditText = (v) => String(v ?? "").replace(/YEARS\(([^)]*)\)/g, (_, ys) => joinAnd(ys.split(/\s*,\s*/).filter(Boolean)));
  const recordOk = (r) => r && typeof r === "object" && ["desc", "strip", "madeShort", "weightLoaded"].every((k) => typeof r[k] === "string" && r[k]);
  /** Everything the card, panel and docked card show for one family, as plain strings (pure; tested).
   *  f: the catalog family; rec: its record or null; ctx: { median, usage: [{label,size}], hidden: listed though the
   *  filter hides it, native: is a Mac font on this Mac, now: the T3 font's resolved first family }.
   *  Null: nothing to show (a font without a usable record). */
  /** Signed whole % of the sample sentence at `size` against the system sentence (unrounded ratio × size). */
  function widthPct(width, uiWidth, size) {
    if (!Number.isFinite(width) || !(uiWidth > 0) || !Number.isInteger(size)) return null;
    return Math.round((100 * width * size) / uiWidth / 100 - 100);
  }
  /** Panel Width lines. Distinct sizes in order: Default, then 100, then his size. "your" whenever his size
   *  is its own line (S4 amended, Andy 14 Nov 2026 7:16 PM). Roles on one size share a line. */
  function widthLines(f, ctx = {}) {
    if (!f || !Number.isFinite(f.width)) return null;
    const def = Number.isInteger(f.size) ? f.size : null;
    if (def === null) return null;
    const areaSize = Number.isInteger(ctx.areaSize) ? ctx.areaSize : def;
    const area = typeof ctx.areaLabel === "string" && ctx.areaLabel ? ctx.areaLabel : "this area";
    const slots = [];
    const push = (size, role) => {
      let slot = slots.find((s) => s.size === size);
      if (!slot) { slot = { size, roles: [] }; slots.push(slot); }
      if (!slot.roles.includes(role)) slot.roles.push(role);
    };
    push(def, "default");
    push(100, "hundred");
    push(areaSize, "yours");
    const lines = [];
    for (const slot of slots) {
      const pct = widthPct(f.width, ctx.uiWidth, slot.size);
      if (pct === null) return null;
      // Gap G1 (Andy, 14 Nov 2026 7:16 PM)
      const bit = pct > 0 ? `${pct}% wider` : pct < 0 ? `${-pct}% narrower` : "the same width";
      let where;
      if (slot.roles.includes("yours") && !slot.roles.includes("default")) where = `at your ${slot.size}% (${area})`;
      else if (slot.roles.includes("default") && slot.roles.includes("hundred")) where = "at 100% (Default)";
      else if (slot.roles.includes("default")) where = `at its Default ${slot.size}%`; // his size equal to Default stays merged: no "your" line
      else where = "at 100%";
      lines.push(`${bit} ${where}`);
    }
    return { intro: FONT_TEXT.widthIntro, lines };
  }
  /** Screen readability block from a family's { score, letters, reading } (v3.1). Null when the numbers are missing. */
  function screenBlock(f, ctx = {}) {
    const s = f?.screen;
    const letters = Number.isFinite(s?.letters) ? s.letters : s?.letter;
    const reading = Number.isFinite(s?.reading) ? s.reading : s?.familiar;
    if (!s || !Number.isFinite(s.score) || !Number.isFinite(letters) || !Number.isFinite(reading)) return null;
    const score = Math.round(s.score); // half up, as JS Math.round; no cap, no rank
    const band = score >= 95 ? "in the same range as T3's font (100) in this test"
      : score >= 70 ? "below T3's font (100) in this test"
      : "well below T3's font (100) in this test";
    const def = Number.isInteger(f.size) ? f.size : 100;
    const area = Number.isInteger(ctx.areaSize) ? ctx.areaSize : def;
    const yours = area === def ? "" : `not your ${area}%, `;
    const conditions = `Automated blur-and-OCR test: Default ${def}%, 14 px, 2× screen, light background; ${yours}not a test with people. Standard fonts like Arial and Verdana score 98–114 here, so over 100 doesn't mean easier reading; only low scores flag difficulty.`;
    const method = `Two parts, each against T3's font: its 62 letters and digits told apart as blur grows (an ideal-observer model): ${Number(letters).toFixed(2)}×; two paragraphs read by OCR as blur grows, averaged over accuracy standards from 70% to 95%: ${Number(reading).toFixed(2)}×. ${FONT_TEXT.scoreMethodTail}`;
    return {
      score, letters: Number(Number(letters).toFixed(2)), reading: Number(Number(reading).toFixed(2)), band, conditions, method,
      hardNote: f.hard ? FONT_TEXT.scoreHard : null,
      cardLine: `Screen readability test (experimental, at its Default): ${score}, ${band.replace(" in this test", "")}.`,
    };
  }
  /** The sources line, or null. Links are https only, first non-overlapping match. */
  function storySourcesOf(src) {
    if (!src || typeof src.text !== "string" || !src.text || src.text.length > 600) return null;
    const text = src.text;
    const used = [];
    const links = [];
    for (const l of (Array.isArray(src.links) ? src.links : []).slice(0, 8)) {
      if (!l || typeof l.text !== "string" || !l.text || typeof l.url !== "string" || !l.url.startsWith("https://") || l.url.length >= 500) continue;
      let at = text.indexOf(l.text);
      while (at >= 0 && used.some(([a, b]) => at < b && at + l.text.length > a)) at = text.indexOf(l.text, at + 1);
      if (at < 0) continue; // missing, or it would nest inside a link already placed
      used.push([at, at + l.text.length]);
      links.push({ text: l.text, url: l.url, start: at });
    }
    links.sort((a, b) => a.start - b.start);
    return { text, links };
  }
  /** Story rows and the sources line. No rows and no sources line: null. Links are https only. */
  function storyBlock(rec) {
    const raw = Array.isArray(rec?.story) ? rec.story : [];
    const rows = raw.filter((r) => r && typeof r.row === "string" && r.row && typeof r.text === "string" && r.text && r.row.length <= 600 && r.text.length <= 600).slice(0, 8)
      .map((r) => ({ row: r.row, text: r.text }));
    const sources = storySourcesOf(rec?.storySources);
    // Gap G3 (Andy, 14 Nov 2026 7:16 PM)
    if (!rows.length && !sources) return null;
    return { rows, sources };
  }
  /** One dot-tag for the menu's hidden states. The pill's Unhide on a both-ways row leaves the filter mark. */
  function fontMenuMark(hidden, userHidden) {
    if (hidden && userHidden) return " · hidden by the filter and by you";
    if (hidden) return " · hidden by the filter";
    if (userHidden) return " · hidden by you";
    return "";
  }
  function fontMenuMarkAfterPill(hiddenByFilter, userHidden) {
    return fontMenuMark(Boolean(hiddenByFilter), Boolean(userHidden));
  }
  /** About's Hide / Unhide foot. Null for T3's own fonts and a Mac font missing on this Mac. */
  function hideFootCopy(f, s, native = true) {
    if (!f || f.source === "t3" || (f.source === "mac" && native === false)) return null;
    if (!fontUserHidden(f, s)) return { button: FONT_TEXT.hideFoot, note: FONT_TEXT.hideNote };
    // Gap G5 (Andy, 14 Nov 2026 7:16 PM)
    if (fontVisible(f, s)) return { button: FONT_TEXT.unhidePanel, note: FONT_TEXT.hideNoteYou };
    if (f.style === "partly" && s?.printOnly) return { button: FONT_TEXT.unhidePanel, note: FONT_TEXT.hideNotePrint };
    if (f.style === "joined") return { button: FONT_TEXT.unhidePanel, note: FONT_TEXT.hideNoteFilter };
    // DESIGN-GAP: hidden by you, not listed by the chips, and neither a semi-cursive font with Print only on nor a cursive font.
    return { button: FONT_TEXT.unhidePanel, note: FONT_TEXT.hideNoteYou };
  }
  /** Which pane-swap lines stay. `fits` is read after each try. Null: not even the must-show lines fit.
   *  Score is tried after Technical and before Background; a miss restores the earlier lines and tries Background. */
  function fitSwapKeep(opts, fits) {
    const st = { strip: true, traits: "warn", tech: "off", score: false, bg: false, hidden: false };
    if (!fits(st)) {
      st.strip = false;
      if (!fits(st)) return null;
      return st; // the strip goes before any optional line; dropping it leaves the must-show lines only
    }
    if (opts.traits) {
      st.traits = "all";
      if (!fits(st)) st.traits = "warn";
    } else st.traits = "all";
    st.tech = "whole";
    if (!fits(st)) {
      st.tech = "first";
      if (!fits(st)) st.tech = "off";
    }
    const techKept = st.tech; // Gap G4 (Andy, 14 Nov 2026 7:16 PM): never shorten Technical to admit the score
    if (opts.score) {
      st.score = true;
      if (!fits(st)) st.score = false;
    }
    // Gate gap Q3 (Andy, 15 Nov 2026; changes 10G′): the credit once every trait showed, Technical no longer
    // required when at least one ordinary trait is on screen; never back-filled where a trait was dropped.
    if (st.traits === "all" && (st.tech !== "off" || opts.ordinary)) {
      st.bg = true;
      if (!fits(st)) st.bg = false;
    }
    if (opts.hidden && st.strip && st.traits === "all" && st.tech === "whole" && st.bg) {
      st.hidden = true;
      if (!fits(st)) st.hidden = false;
    }
    st.tech = techKept;
    return st;
  }
  function fontAbout(f, rec, ctx = {}) {
    if (!f) return null;
    const usage = ctx.usage ?? [];
    const hiddenLine = !ctx.hidden ? null : f.style === "joined" ? FONT_TEXT.hiddenCursive : FONT_TEXT.hiddenPrint;
    const userHidden = Boolean(ctx.userHidden);
    if (f.source === "t3") {
      const which = T3_FONT_KIND[f.name];
      const sentence = which ? FONT_TEXT.t3Follows(which, ctx.now || FONT_TEXT.nowSystem) : FONT_TEXT.t3System;
      return { kind: "t3", name: f.name, nameCss: f.css, sentence, usage: usageSentence(usage, { noSize: true }), hiddenLine, userHidden };
    }
    if (f.source === "mac" && ctx.native === false) return { kind: "missing", name: f.name, nameCss: null, sentence: FONT_TEXT.macMissing, userHidden };
    if (!recordOk(rec) || !Number.isInteger(f.xRatio) || !Number.isInteger(ctx.median)) return null;
    const rawApart = Array.isArray(rec.apart) ? rec.apart : [], kept = rawApart.flatMap((x, i) => (typeof x === "string" && x ? [i] : []));
    const apart = kept.map((i) => rawApart[i]); // warning indexes name the record's own traits: they follow them past this filter
    const latinOnly = rec.copyLatinOnly === true && f.source !== "mac";
    const technicalFirst = f.smallCaps ? FONT_TEXT.smallCapsLine(f.xRatio) : FONT_TEXT.lowerCaseLine(f.xRatio, ctx.median);
    const technical = `${technicalFirst} ${FONT_TEXT.weightLine(rec.weightLoaded, latinOnly)}`;
    const card = apart.slice(0, 2), warn = new Set((Array.isArray(rec.apartWarn) ? rec.apartWarn : []).map((i) => kept.indexOf(i)).filter((i) => i >= 0));
    const size = Number.isInteger(f.size) ? f.size : 100, floor = f.sizeClamped && size <= 80;
    const sizeWords = f.smallCaps ? (floor ? FONT_TEXT.defaultSizeSmallCapsFloor(size) : FONT_TEXT.defaultSizeSmallCaps(size)) : floor ? FONT_TEXT.defaultSizeFloor(size) : FONT_TEXT.defaultSize(size);
    const using = [sizeWords, FONT_TEXT.style[f.style] ?? null, BOLD_SAME_CHECKED[f.source] === true && f.oneWeight ? FONT_TEXT.boldSame : null, usageSentence(usage)].filter(Boolean).join(" ");
    const width = widthLines(f, ctx);
    const screen = screenBlock(f, ctx);
    const story = storyBlock(rec);
    const rows = [
      [FONT_TEXT.lowerCaseLabel, f.smallCaps ? FONT_TEXT.smallCapsRow(f.xRatio) : FONT_TEXT.lowerCaseRow(f.xRatio, ctx.median)],
      width ? [FONT_TEXT.widthLabel, width] : null,
      typeof rec.weight === "string" && rec.weight ? [FONT_TEXT.weightLabel, rec.weight] : null,
      typeof rec.letters === "string" && rec.letters ? [FONT_TEXT.lettersLabel, rec.letters] : null,
    ].filter(Boolean);
    return {
      kind: "font", name: f.name, nameCss: null, strip: rec.strip, desc: rec.desc, apart, card,
      cardWarn: card.map((_, i) => i).filter((i) => warn.has(i)), // the card's traits that warn how the font draws in T3
      background: creditText(rec.madeShort), technical, technicalFirst, usage: usageSentence(usage), hiddenLine,
      userHidden, screen, story,
      panel: { using, background: creditText(rec.background || rec.madeShort), rows },
    };
  }
  /** S3′'s spot: 12 px beside the panel (right, else left), level with the row, or slid up just enough to fit
   *  (12 px above the window's foot; 1B, 14 Nov 2026); only if the whole card is inside the window and covers
   *  neither the panel nor any of `avoid` (the row's text). Null: no card (pure; tested). */
  function besideSpot(size, panel, top, avoid, { vw, vh, gap = 12 } = {}) {
    const hit = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
    top = Math.min(top, vh - gap - size.h);
    for (const left of [panel.right + gap, panel.left - gap - size.w]) {
      const b = { left, top, right: left + size.w, bottom: top + size.h };
      if (b.left >= 0 && b.top >= 0 && b.right <= vw && b.bottom <= vh && !hit(b, panel) && !avoid.some((r) => hit(b, r))) return { left, top };
    }
    return null;
  }

  // ---------- routes, formatting ----------

  const normId = (id) => String(id ?? "").trim().replace(/^mcp:/, "");

  // Routes are in the hash (#/$environmentId/$threadId). Two-segment routes that are not threads:
  const NOT_THREADS = new Set(["settings", "draft", "projects", "pull-requests", "pair", "usage", "welcome"]);
  function parseRoute(hash) {
    const path = String(hash ?? "").replace(/^#/, "").split(/[?#]/)[0];
    const seg = path.split("/").filter(Boolean);
    let parts;
    try {
      parts = seg.map((s) => decodeURIComponent(s));
    } catch {
      return { kind: "unknown" };
    }
    if (parts[0] === "draft") return { kind: "draft" };
    if (parts.length === 2 && !NOT_THREADS.has(parts[0]) && /^[A-Za-z0-9:_-]{6,}$/.test(parts[0]) && /^(?:[A-Za-z0-9:_-]|%3[Aa]){6,}$/.test(parts[1])) {
      return { kind: "thread", environmentId: parts[0], threadId: parts[1] };
    }
    return { kind: parts.length ? "other" : "home" };
  }

  // Read composer data only in the renderer. Share IDs, never draft text.
  function draftIds(raw, env) {
    const ids = new Set();
    if (raw == null) return ids;
    const state = JSON.parse(raw)?.state;
    const map = state?.draftsByThreadKey ?? state?.draftsByThreadId;
    if (!map || typeof map !== "object" || Array.isArray(map)) throw Error("Unknown draft store");
    for (const [key,d] of Object.entries(map)) {
      if (d == null) continue;
      if (typeof d !== "object" || (d.prompt != null && typeof d.prompt !== "string")) throw Error("Unknown draft");
      if (d.prompt?.trim() || d.replyTo || Object.values(d).some(v => Array.isArray(v) && v.length)) {
        if (key.startsWith(env + ":")) ids.add(key.slice(env.length + 1));
        else if (!state.draftsByThreadKey || !key.includes(":")) ids.add(key);
      }
    }
    return ids;
  }
  function hasDraft(raw, env, tid) {
    try { return draftIds(raw, env).has(tid); } catch { return true; }
  }

  const known = (v) => typeof v === "number" && Number.isFinite(v);
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const fmtPct = (v) => (known(v) ? `${Math.round(v)}%` : "—");

  function fmtAge(ms) {
    if (!known(ms)) return "age unknown";
    const m = Math.max(0, Math.floor(ms / 60e3));
    if (m < 1) return "just now";
    if (m < 60) return `${m} min ago`;
    const h = Math.round(m / 60);
    if (h < 48) return `${h} h ago`;
    return `${Math.round(h / 24)} days ago`;
  }
  const fmtWhen = (at) => {
    if (!known(at)) return "unknown";
    const d = new Date(at);
    return `${d.toLocaleDateString(undefined, { weekday: "short" })} ${d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
  };
  const fmtTime = (at, ampm = true) => {
    const s = new Date(at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
    return ampm ? s : s.replace(/\s?[AaPp]\.?[Mm]\.?$/, "");
  };
  /** A reset as a clock time: "1:59 AM" within 24 h, else "Sat 8:07 PM". */
  const fmtClock = (at, now) => (!known(at) ? "unknown" : at - now < 24 * 3600e3 ? fmtTime(at) : fmtWhen(at));
  /** "refills in 1 h 12 min (1:59 AM)"; over 24 h "refills Sat 8:07 PM". */
  function fmtReset(at, now) {
    if (!known(at)) return "refill time unknown";
    const ms = at - now;
    if (ms <= 0) return "refilling now";
    if (ms < 60e3) return `refills in under 1 min (${fmtTime(at)})`;
    const mins = Math.round(ms / 60e3);
    if (mins < 60) return `refills in ${mins} min (${fmtTime(at)})`;
    if (mins < 24 * 60) return `refills in ${Math.floor(mins / 60)} h ${mins % 60} min (${fmtTime(at)})`;
    return `refills ${fmtWhen(at)}`;
  }

  // lab-usage's gate verdicts (read only here), each with its own plain label.
  const GATE_LABELS = { GO: "GO", REDEEM: "Reset needed", CLAUDE: "Use Claude" };
  const gateLabel = (action) => GATE_LABELS[action] ?? (action ? String(action).slice(0, 16) : "—");

  // ---------- labs ----------

  const LABS = [
    { id: "claude", name: "Claude", colour: "#d97757" },
    { id: "agclaude", name: "Claude AG", colour: "#b8664c", note: "Claude and GPT models in Antigravity (Google AI Ultra) share these limits; not your Claude plan." },
    { id: "codex", name: "Codex", colour: "#2fa37a" },
    { id: "gemini", name: "Gemini", colour: "#5b8def" },
    { id: "grok", name: "Grok", colour: "#9a9aa5" },
    { id: "opencode", name: "OpenCode", colour: "#8b7fd6" },
    { id: "cursor", name: "Cursor", colour: "#8a8f98" },
    { id: "pi", name: "Pi", colour: "#c08a3e" },
    { id: "muse", name: "Muse", colour: "#c0679a" },
  ];
  const DRIVER_LAB = { claudeAgent: "claude", codex: "codex", antigravity: "gemini", grok: "grok", opencode: "opencode", cursor: "cursor", pi: "pi", muse: "muse" };
  // One provider's reading can hold another lab's windows: Antigravity's shared "Claude & GPT"
  // windows (3p-*) are their own lab, Claude AG, apart from its Gemini windows and the Claude plan.
  const SPLIT_LAB = { gemini: { agclaude: ["3p-5h", "3p-weekly"] } };
  // Labs whose windows are known by id; the rest go by kind (first weekly/monthly = long, first session = short).
  // Ids in order of preference. gemini-quota: Google's per-model Gemini quota (no stated window
  // length), T3's fallback when Google's quota summary comes back empty.
  const LONG_ID = { claude: ["seven_day"], gemini: ["gemini-weekly", "gemini-quota"], agclaude: ["3p-weekly"] };
  const SHORT_ID = { claude: ["five_hour"], gemini: ["gemini-5h"], agclaude: ["3p-5h"] };

  /** A window's start and end, from its reset and a valid length; as in T3, no valid length means
   *  no pace. The one disclosed inference: a Grok window reporting no length at all
   *  (assumeLength) is taken as 7 days (weekly) or the calendar month before its reset (monthly). */
  function windowBounds(w) {
    if (!w || !known(w.resetsAt)) return null;
    const end = w.resetsAt;
    if (known(w.lengthSec) && w.lengthSec > 0) return { start: end - w.lengthSec * 1000, end, assumed: null };
    if (w.assumeLength !== true || (w.lengthSec !== null && w.lengthSec !== undefined)) return null;
    if (w.kind === "weekly") return { start: end - 7 * DAY, end, assumed: "week" };
    if (w.kind === "monthly") {
      const e = new Date(end);
      const y = e.getUTCFullYear();
      const m = e.getUTCMonth() - 1;
      const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
      const start = Date.UTC(y, m, Math.min(e.getUTCDate(), lastDay), e.getUTCHours(), e.getUTCMinutes(), e.getUTCSeconds(), e.getUTCMilliseconds());
      return { start, end, assumed: "month" };
    }
    return null;
  }

  /** T3's own pace maths (ChatGptUsageButton bundle): remaining, even pace and ahead/on/under at
   *  ±5 points; no window length or reset means no pace. Exact values kept for colour and geometry. */
  function paceOf(w, now) {
    if (!w || !known(w.usedPct)) return null;
    const used = w.usedPct;
    const leftExact = 100 - clamp(used, 0, 100);
    const out = { used, left: Math.round(leftExact), leftExact, elapsed: null, timeLeft: null, timeLeftExact: null, pace: null, bounds: windowBounds(w) };
    const b = out.bounds;
    if (!b || !(b.end - b.start > 0)) return out;
    const D = b.end - b.start;
    const elapsed = clamp((D - (b.end - now)) / D, 0, 1);
    const diff = used - elapsed * 100;
    return { ...out, elapsed, timeLeftExact: (1 - elapsed) * 100, timeLeft: Math.round((1 - elapsed) * 100), pace: diff > 5 ? "ahead" : diff < -5 ? "under" : "on" };
  }

  // ---------- T3's cached server config -> numbers only ----------

  const T3_KINDS = new Set(["session", "weekly", "monthly", "other"]);
  const str = (v, n) => (typeof v === "string" ? v.slice(0, n) : null);
  const isoMs = (v) => {
    if (typeof v !== "string" || v.length > 40) return null;
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : null;
  };
  // The quota buckets T3 reports, by id -> our own fixed name and label. Anything else is dropped,
  // so no provider- or account-specific string ever enters the model.
  const BUCKETS = {
    five_hour: "Session", seven_day: "Weekly", seven_day_fable: "Weekly · Fable", seven_day_opus: "Weekly · Opus", seven_day_sonnet: "Weekly · Sonnet",
    primary: null, secondary: null, subscription: null, // labelled by kind
    "gemini-5h": "5-hour", "gemini-weekly": "Weekly", "gemini-quota": "Quota", "3p-5h": "5-hour", "3p-weekly": "Weekly",
  };
  const KIND_LABEL = { session: "Session", weekly: "Weekly", monthly: "Monthly", other: "Window" };
  function projectLimits(u) {
    if (!u || typeof u !== "object") return null;
    const windows = (Array.isArray(u.windows) ? u.windows : []).slice(0, 16)
      .filter((w) => w && typeof w === "object" && typeof w.id === "string" && Object.hasOwn(BUCKETS, w.id))
      .map((w) => {
        const id = Object.keys(BUCKETS).find((k) => k === w.id); // our own string, not T3's
        const kind = T3_KINDS.has(w.kind) ? w.kind : "other";
        const absent = w.windowDurationMins === undefined || w.windowDurationMins === null;
        return {
          id,
          kind,
          label: BUCKETS[id] ?? KIND_LABEL[kind],
          usedPercent: known(w.usedPercent) ? w.usedPercent : null,
          resetsAt: isoMs(w.resetsAt),
          durationMins: known(w.windowDurationMins) && w.windowDurationMins > 0 ? w.windowDurationMins : null,
          durationAbsent: absent, // absent (Grok may infer) vs present but invalid (never inferred)
        };
      });
    const rc = u.resetCredits && typeof u.resetCredits === "object" ? u.resetCredits : null;
    const un = u.unavailable && typeof u.unavailable === "object" ? u.unavailable : null;
    return {
      checkedAt: isoMs(u.checkedAt),
      windows,
      resetCredits: rc ? { availableCount: known(rc.availableCount) ? rc.availableCount : null, nextExpiresAt: isoMs(rc.nextExpiresAt) } : null,
      unavailable: un ? { reason: un.reason === "unsupported" || un.reason === "probeFailed" ? un.reason : "other" } : null,
    };
  }
  /** The persisted record ({schemaVersion: 1, environmentId, config}) cut down to providers'
   *  numbers, labels, times and status. Anything unexpected fails closed ("schema"). */
  function projectT3Config(value, envId) {
    if (value === undefined || value === null) return { state: "missing" };
    let rec = value;
    if (typeof rec === "string") {
      if (rec.length > 16e6) return { state: "schema" };
      try {
        rec = JSON.parse(rec);
      } catch {
        return { state: "schema" };
      }
    }
    if (!rec || typeof rec !== "object" || rec.schemaVersion !== 1 || !envId || normId(rec.environmentId) !== normId(envId)) return { state: "schema" };
    const providers = rec.config && typeof rec.config === "object" && Array.isArray(rec.config.providers) ? rec.config.providers : null;
    if (!providers) return { state: "schema" };
    return {
      state: "ok",
      // Only known drivers, as our lab id; the instance only as "is it the driver's own instance".
      providers: providers.slice(0, 40).filter((p) => p && typeof p === "object" && typeof p.driver === "string" && Object.hasOwn(DRIVER_LAB, p.driver)).map((p) => ({
        lab: DRIVER_LAB[p.driver],
        canonical: p.instanceId === p.driver,
        enabled: p.enabled !== false,
        retired: p.driver === "grok" && p.enabled === false && typeof p.message === "string"
          && /^\s*(?:the\s+)?legacy\s+grok(?:\s+build)?\s+(?:acp\s+)?(?:integration|provider|driver)\s+(?:was|is|has\s+been)\s+retired(?:\.(?:\s+you\s+can\s+read\s+existing\s+threads\s+and\s+start\s+new\s+work\s+with\s+grok\s+build\.?)?)?\s*$/i.test(p.message),
        limits: projectLimits(p.usageLimits),
      })),
    };
  }

  /** Generic labs from T3's readings: {id: {..., windows: [{role: long|short|extra}], hasMeter}}. */
  function labsFromT3(projected, now) {
    const out = {};
    if (projected?.state !== "ok") return out;
    const meta = { canonical: null, anyEnabled: false, hasClaudeProvider: false };
    for (const p of projected.providers) {
      const lim = p.limits;
      const listed = lim?.windows ?? [];
      const split = SPLIT_LAB[p.lab] ?? {};
      const moved = new Set(Object.values(split).flat());
      // The provider's own lab keeps the rest. A split-off lab appears only when the reading lists
      // its windows (a percentage may still be missing: then it shows "—"), or when the reading has
      // no windows at all (not known yet, so it can't be ruled out).
      const parts = [[p.lab, listed.filter((w) => !moved.has(w.id))]];
      for (const [lab, ids] of Object.entries(split)) {
        const own = listed.filter((w) => ids.includes(w.id));
        if (own.length || !listed.length) parts.push([lab, own]);
      }
      for (const [id, mine] of parts) {
        if (!LABS.some((l) => l.id === id)) continue;
        // A listed per-model week with no percentage is kept (usedPct null) so the popover can
        // say it has no reading. It is never chosen as the long or short window.
        const readable = mine.filter((w) => known(w.usedPercent));
        const unreadScoped = mine.filter((w) => !known(w.usedPercent) && /^seven_day_[a-z0-9]+$/.test(w.id));
        const ws = readable;
        const byId = (map) => (map[id] ? map[id].map((x) => ws.find((w) => w.id === x)).find(Boolean) ?? null : undefined);
        const long = byId(LONG_ID) !== undefined ? byId(LONG_ID) : ws.find((w) => w.kind === "weekly") ?? ws.find((w) => w.kind === "monthly") ?? ws.find((w) => w.kind === "other") ?? null;
        const short = byId(SHORT_ID) !== undefined ? byId(SHORT_ID) : ws.find((w) => w.kind === "session" && w !== long) ?? null;
        const checkedAt = lim?.checkedAt ?? null;
        const stale = !known(checkedAt) || now - checkedAt > T3_STALE_MS;
        const windows = ws.map((w) => ({
          id: w.id,
          role: w === long ? "long" : w === short ? "short" : "extra",
          kind: w.kind,
          label: w.label,
          usedPct: Math.max(0, w.usedPercent),
          resetsAt: w.resetsAt,
          lengthSec: w.durationMins ? w.durationMins * 60 : null,
          // Grok reports no window length; only then is one assumed (and said so).
          assumeLength: id === "grok" && w.durationAbsent,
          fetchedAt: checkedAt,
          live: !stale,
        })).concat(unreadScoped.map((w) => ({
          id: w.id,
          role: "extra",
          kind: w.kind,
          label: w.label,
          usedPct: null,
          resetsAt: w.resetsAt,
          lengthSec: w.durationMins ? w.durationMins * 60 : null,
          assumeLength: false,
          fetchedAt: checkedAt,
          live: !stale,
        })));
        const entry = {
          ...LABS.find((l) => l.id === id),
          source: "t3",
          canonical: p.canonical,
          enabled: p.enabled,
          retired: Boolean(p.retired && id === p.lab),
          fetchedAt: checkedAt,
          live: !stale,
          windows,
          // Banked resets belong to the provider's own lab (Codex), never a split-off one.
          resetCredits: id === p.lab ? lim?.resetCredits ?? null : null,
          unavailable: lim?.unavailable ?? null,
          hasMeter: Boolean(long),
        };
        // Several instances of one driver (Codex and its paid API instance, or two Antigravity
        // instances): keep a turned-on one, then one whose own long window has a reading, then the
        // instance named like the driver. Ties keep the first.
        const rank = (l) => (l.enabled !== false ? 8 : 0) + (l.hasMeter ? 4 : 0) + (l.canonical ? 2 : 0) + (l.retired ? 1 : 0);
        if (id === "claude") {
          meta.hasClaudeProvider = true;
          if (p.enabled !== false) meta.anyEnabled = true;
          if (p.canonical) meta.canonical = entry;
        }
        if (!out[id] || rank(entry) > rank(out[id])) out[id] = entry;
      }
    }
    Object.defineProperty(out, "_claudeHubMeta", { value: meta });
    return out;
  }

  function figureStale(at, now, limit) {
    return !known(at) || now - at > limit;
  }

  function hubCarrierStale(hub, now, fails) {
    return !hub || hub.offline || Boolean(fails?.labUsage) || figureStale(hub.checkedAt, now, STALE_MS);
  }

  // Keep each source independent until the week winner is known. Status belongs to the
  // hub even when the freshest quota and the account's tier come from different sources.
  function mergeHubClaude(info, t3labs, labs, opts) {
    const { claudeHub: hub, claudeInstances: instances, now = Date.now(), fails = {} } = opts;
    const meta = t3labs?._claudeHubMeta;
    const disabled = instances?.known ? !instances.anyEnabled : (meta?.hasClaudeProvider ? !meta.anyEnabled : false);
    const list = hub.accounts.length ? hub.accounts : hub.roster ?? [];
    const direct = list.find((a) => a.direct);
    const offline = Boolean(hub.offline);
    const staleStatus = Boolean(opts.carrierStale) || hubCarrierStale(hub, now, fails);
    const current = !offline && direct;
    const candT3 = meta?.canonical;
    const candLU = labs.find((l) => l.id === "claude" && !l.hubAccount);
    const candHub = current && { source: "lab-usage", fetchedAt: direct.dataAt, live: true, windows: direct.windows, hubFigures: true };
    const valid = [candT3, candLU, candHub].filter((c) => c?.windows?.some((w) => w.role === "long" && known(w.usedPct)));
    const stale = (c) => {
      if (c === candHub) return staleStatus || figureStale(c.fetchedAt, now, HUB_STALE_MS);
      const t3 = c === candT3;
      return c.live === false || Boolean(t3 ? fails.t3 : fails.labUsage) || figureStale(c.fetchedAt, now, t3 ? T3_STALE_MS : STALE_MS);
    };
    const winner = valid.sort((a, b) => Number(stale(a)) - Number(stale(b)) || (b.fetchedAt ?? -Infinity) - (a.fetchedAt ?? -Infinity))[0];
    const luWeek = candLU?.windows?.find((w) => w.role === "long");
    const luScoped = candLU?.verdict?.scoped ?? [];
    const scoped = [...luScoped];
    for (const s of current ? direct.scoped : []) {
      if (!known(s.usedPct)) continue;
      const i = scoped.findIndex((e) => e.model.toLowerCase() === s.model.toLowerCase());
      if (candLU && i >= 0 && known(scoped[i].usedPct)) {
        // Headers can refresh the week without refreshing a per-model reading.
        const hubStale = staleStatus || figureStale(direct.usageDataAt, now, HUB_STALE_MS);
        const luStale = stale(candLU);
        const hubNewer = (direct.usageDataAt ?? -Infinity) > (candLU.fetchedAt ?? -Infinity);
        if (hubStale === luStale ? !hubNewer : hubStale) continue;
      }
      const entry = { ...s, hubScoped: true, usageFetchedAt: direct.usageDataAt };
      if (i < 0) scoped.push(entry);
      else scoped[i] = entry;
    }
    const directLab = {
      ...info, ...winner, enabled: !disabled, hasMeter: Boolean(winner), showUnknown: !winner,
      windows: winner === candT3 && winner ? withProjections(winner.windows, candLU) : winner?.windows ?? [],
      name: direct ? `Claude ${direct.label}` : info.name, shortName: direct?.label,
      carrierAt: hub.checkedAt, usageFetchedAt: current ? direct.usageDataAt : null,
      hub: { ...direct, direct: true, listed: Boolean(direct), offline }, hubStatusStale: staleStatus,
      verdict: candLU?.verdict || scoped.length ? { ...candLU?.verdict, scoped } : null,
      verdictWeek: luWeek, verdictAt: candLU?.fetchedAt ?? null, verdictLive: candLU?.live ?? false,
    };
    const peers = labs.filter((l) => l.hubAccount).map((lab) => ({
      ...lab, hubFigures: true, showUnknown: !lab.hasMeter, hubStatusStale: staleStatus,
    }));
    const rows = [directLab, ...peers];
    return disabled ? rows.map((v) => ({ ...v, enabled: false, hasMeter: false, showUnknown: false, noMeter: "turned off in T3", windows: [] })) : rows;
  }

  function withProjections(windows, source) {
    return windows.map((w) => {
      const sw = w.role === "extra" ? null : source?.windows?.find((x) => x.role === w.role);
      return sw && known(sw.projection)
        ? { ...w, projection: sw.projection, projectionAt: sw.projectionAt, projectionUsed: sw.projectionUsed, projectionResetsAt: sw.resetsAt ?? null, projectionFrom: { live: source.live !== false && sw.live !== false, at: source.fetchedAt ?? null } }
        : w;
    });
  }

  /** Every lab once: T3's numbers where it has them (they match T3's own UI), lab-usage's tier,
   *  gate and projections beside them; lab-usage's own numbers only when T3 has none. */
  function mergeLabs(t3labs, serverLabs, opts = {}) {
    const labs = Array.isArray(serverLabs) ? serverLabs : [];
    return LABS.flatMap((info) => {
      if (info.id === "claude" && opts.claudeHub) return mergeHubClaude(info, t3labs, labs, opts);
      const t = t3labs?.[info.id];
      const s = labs.find((l) => l && l.id === info.id);
      if (t?.hasMeter && t.enabled !== false) {
        // lab-usage's projection, with what's needed to check it belongs to this reading (labView).
        const windows = withProjections(t.windows, s);
        // lab-usage's own week bounds travel with its verdict: a per-model reading that only
        // lab-usage reports is dated by them, never by T3's week.
        const sLong = s?.windows?.find((x) => x.role === "long") ?? null;
        const verdictWeek = sLong ? { resetsAt: sLong.resetsAt ?? null, lengthSec: sLong.lengthSec ?? null } : null;
        return { ...t, windows, verdict: s?.verdict ?? null, verdictLive: s?.live ?? null, verdictAt: s?.fetchedAt ?? null, verdictWeek };
      }
      // lab-usage/antigravity-usage stand in when T3 has no reading for an enabled provider;
      // grok-usage stands in only when T3's legacy grok provider is explicitly retired.
      const allowStandIn = s?.source === "grok-usage"
        ? Boolean(t && t.enabled === false && t.retired === true)
        : t?.enabled !== false;
      if (s && allowStandIn && (s.windows ?? []).some((w) => w.role === "long" && known(w.usedPct))) {
        return { ...info, ...s, hasMeter: true, verdictLive: s.live, verdictAt: s.fetchedAt };
      }
      const why = !t ? "no meter yet"
        : t.enabled === false ? "turned off in T3"
        : t.unavailable?.reason === "unsupported" ? "T3 has no meter for it"
        : t.unavailable?.reason === "probeFailed" ? "T3 couldn't read it"
        : `${info.name} did not report a usage percentage`;
      // A configured quota provider remains visible when its response has no number.
      // Keep unknown separate from measured zero, and do not add disabled/unconfigured labs.
      const showUnknown = Boolean(t && t.enabled !== false && ["claude", "agclaude", "codex", "gemini", "grok"].includes(info.id));
      return { ...info, ...t, hasMeter: false, showUnknown, windows: [], noMeter: why };
    });
  }

  /** lab-usage's projection is used only for the reading it was made from: a fresh, unfailed
   *  lab-usage snapshot (≤ 10 min), the same reset (± 120 s), the same usage (± 3 points), and no
   *  drop in T3's usage since it was worked out (a drop = a reset). */
  function projectionFits(w, now, fails) {
    if (!w || !known(w.projection) || !known(w.projectionAt) || !known(w.projectionUsed)) return false;
    const from = w.projectionFrom;
    if (from) {
      if (!from.live || !known(from.at) || now - from.at > STALE_MS || now - w.projectionAt > STALE_MS || fails.labUsage) return false;
      if (!known(w.projectionResetsAt) || !known(w.resetsAt) || Math.abs(w.projectionResetsAt - w.resetsAt) > 120e3) return false;
      if (!known(w.usedPct) || Math.abs(w.usedPct - w.projectionUsed) > 3) return false;
      if (known(w.fetchedAt) && w.fetchedAt >= w.projectionAt && w.usedPct < w.projectionUsed) return false;
    }
    return true;
  }
  const NO_PROJECTION = { projection: null, projectionAt: null, projectionUsed: null, projectionResetsAt: null, projectionFrom: null };

  /** "seven_day_fable" -> "fable". The all-model week "seven_day" is not a per-model limit. */
  function scopedModelOf(id) {
    const m = /^seven_day_([a-z0-9]+)$/.exec(String(id ?? ""));
    return m ? m[1] : null;
  }
  const modelName = (model) => (model ? model.charAt(0).toUpperCase() + model.slice(1) : "");
  /** Lab-usage's numeric stop is fresh on the same test as the tier line. Out of 0–100: no stop. */
  function stopLeftOf(lab, now, fails) {
    const vd = lab?.verdict;
    const at = lab?.verdictAt;
    const fresh = vd && lab.verdictLive !== false && known(at) && now - at <= STALE_MS && !fails.labUsage;
    if (!fresh || !known(vd.fableStop) || vd.fableStop < 0 || vd.fableStop > 100) return null;
    return 100 - vd.fableStop;
  }
  function scopedEntry(w, model, source, lab, now, fails) {
    const pace = paceOf(w, now);
    const fetchedAt = w.hubScoped ? w.fetchedAt : source === "lab-usage" ? (lab.verdictAt ?? w.fetchedAt ?? null) : (w.fetchedAt ?? null);
    const age = known(fetchedAt) ? now - fetchedAt : null;
    const stale = w.hubScoped ? figureStale(fetchedAt, now, HUB_STALE_MS) || Boolean(lab.hubStatusStale || fails.labUsage) : source === "lab-usage"
      ? age === null || age > STALE_MS || lab.verdictLive === false || Boolean(fails.labUsage)
      : age === null || age > T3_STALE_MS || w.live === false || Boolean(fails.t3);
    return {
      model,
      name: modelName(model),
      used: w.usedPct,
      left: pace?.left ?? Math.round(100 - clamp(w.usedPct, 0, 100)),
      leftExact: pace?.leftExact ?? (100 - clamp(w.usedPct, 0, 100)),
      resetsAt: known(w.resetsAt) ? w.resetsAt : null,
      lengthSec: known(w.lengthSec) && w.lengthSec > 0 ? w.lengthSec : null,
      pace,
      source,
      fetchedAt,
      live: w.live !== false && lab.live !== false,
      stale,
      age,
      epochStart: pace?.bounds?.start ?? null,
    };
  }
  /** Per-model weeks. T3's reading wins; lab-usage fills a model T3 did not read, with its own reset. */
  function collectScoped(lab, long, now, fails) {
    const by = new Map();
    const unread = new Map();
    for (const w of lab.windows ?? []) {
      const fromRole = typeof w.role === "string" && /^scoped:([a-z0-9]+)$/.exec(w.role);
      const model = scopedModelOf(w.id) || (fromRole ? fromRole[1] : null);
      if (!model) continue;
      if (!known(w.usedPct)) {
        if (!by.has(model)) unread.set(model, { model, name: modelName(model) });
        continue;
      }
      by.set(model, scopedEntry(w, model, lab.source === "lab-usage" ? "lab-usage" : "t3", lab, now, fails));
      unread.delete(model);
    }
    // lab-usage's reading is dated by lab-usage's own week: the stand-in lab's long window, or the
    // bounds the merge carried beside the verdict. T3's week is never lent to it.
    const week = lab.verdictWeek ?? (lab.source === "lab-usage" ? (long ?? lab.windows?.find((w) => w.role === "long") ?? null) : null);
    for (const s of lab.verdict?.scoped ?? []) {
      const model = typeof s?.model === "string" ? s.model.trim().toLowerCase() : "";
      if (!/^[a-z0-9]+$/.test(model) || by.has(model)) continue;
      if (!known(s.usedPct)) {
        if (!unread.has(model)) unread.set(model, { model, name: modelName(model) });
        continue;
      }
      const hubScoped = Boolean(s.hubScoped || lab.hubAccount);
      const w = {
        hubScoped, id: `seven_day_${model}`,
        usedPct: s.usedPct,
        resetsAt: hubScoped ? s.resetsAt ?? null : week?.resetsAt ?? null,
        lengthSec: hubScoped ? long?.lengthSec ?? null : week?.lengthSec ?? null,
        fetchedAt: hubScoped ? s.usageFetchedAt ?? lab.usageFetchedAt ?? null : lab.verdictAt ?? null,
        live: hubScoped ? !lab.hubStatusStale : lab.verdictLive !== false,
      };
      const entry = scopedEntry(w, model, "lab-usage", lab, now, fails);
      by.set(model, entry);
      unread.delete(model);
    }
    const scoped = [...by.values()].sort((a, b) => a.name.localeCompare(b.name));
    const scopedNoReading = [...unread.values()].filter((e) => !by.has(e.model)).sort((a, b) => a.name.localeCompare(b.name));
    const fable = scoped.find((e) => e.model === "fable") ?? null;
    if (lab.hub && fable) fable.hasStop = known(stopLeftOf(lab, now, fails));
    const barScoped = lab.hub ? fable : scoped.slice().sort((a, b) => a.leftExact - b.leftExact || a.name.localeCompare(b.name))[0] ?? null;
    return { scoped, scopedNoReading, barScoped, fable };
  }

  const sourceFailed = (source, fails) => (
    source === "t3" ? fails.t3
    : source === "antigravity-usage" ? fails.antigravity
    : source === "grok-usage" ? fails.grok
    : fails.labUsage
  );

  /** What every place shows for one lab. fails: {labUsage, antigravity, grok, t3} = when that source last failed. */
  function labView(lab, now, fails = {}) {
    if (!lab?.hasMeter) {
      const age = known(lab?.fetchedAt) ? now - lab.fetchedAt : null;
      const failed = sourceFailed(lab?.source, fails);
      const limit = lab?.hubFigures ? HUB_STALE_MS : lab?.source === "t3" ? T3_STALE_MS : STALE_MS;
      return { ...lab, hasData: false, minLeft: null, age,
        headersOnly: lab?.hub?.source === "headers" && !(lab.verdict?.scoped?.length || lab.windows?.some((w) => scopedModelOf(w.id))),
        stale: age === null || age > limit || Boolean(failed) || lab?.live === false || Boolean(lab?.hubFigures && lab.hubStatusStale) };
    }
    let long = lab.windows.find((w) => w.role === "long") ?? null;
    if (long && known(long.projection) && !projectionFits(long, now, fails)) long = { ...long, ...NO_PROJECTION };
    let short = lab.windows.find((w) => w.role === "short") ?? null;
    if (short && known(short.projection) && !projectionFits(short, now, fails)) short = { ...short, ...NO_PROJECTION };
    const lp = paceOf(long, now);
    if (!lp) return { ...lab, hasData: false };
    const age = known(lab.fetchedAt) ? now - lab.fetchedAt : null;
    const failed = sourceFailed(lab.source, fails);
    const limit = lab.hubFigures ? HUB_STALE_MS : lab.source === "t3" ? T3_STALE_MS : STALE_MS;
    const stale = age === null || age > limit || Boolean(failed) || lab.live === false || Boolean(lab.hubFigures && lab.hubStatusStale);
    // T3's rule: once Claude's week or Codex's weekly limit is used up, a 5-hour window shows
    // as fully used, with no pace, until the weekly reset. Only for a reading that lists one:
    // Claude's has listed none since 13 Nov 2026, so its used-up week reads "0% left" alone.
    const blocked = Boolean(short && (lab.hub || lab.id === "claude" || lab.id === "codex") && long.usedPct >= 100 && (!lab.hub || !passed(long.resetsAt, now)));
    const sp = !short ? null : blocked ? { used: 100, left: 0, leftExact: 0, elapsed: null, timeLeft: null, timeLeftExact: null, pace: null, bounds: windowBounds(short) } : paceOf(short, now);
    const scopedPack = collectScoped(lab, long, now, fails);
    // A per-model limit at zero leaves the tightest-limit comparison. It never sets blocked.
    const limits = [lp.leftExact, short && !blocked ? sp?.leftExact : null, ...scopedPack.scoped.filter((e) => e.leftExact > 0).map((e) => e.leftExact)].filter(known);
    // The usage epoch: lab-usage's projection P = u·(end−s)/(t−s) gives its start s (it moves
    // after a manual Codex reset); otherwise the window start, unless the lab has manual resets.
    let epochStart = null;
    const b = lp.bounds;
    if (b && known(long.projection) && known(long.projectionUsed) && known(long.projectionAt) && long.projection > long.projectionUsed) {
      const s = (long.projectionUsed * b.end - long.projection * long.projectionAt) / (long.projectionUsed - long.projection);
      if (known(s) && s >= b.start - HOUR && s < long.projectionAt) epochStart = Math.max(s, b.start);
    } else if (b && lab.id !== "codex" && !lab.resetCredits) {
      epochStart = b.start;
    }
    const shortHours = short && known(short.lengthSec) ? short.lengthSec / 3600 : null;
    return {
      ...lab,
      hasData: true,
      long,
      short: short && sp ? short : null,
      lp,
      sp: short ? sp : null,
      blocked,
      headersOnly: Boolean(lab.hub?.source === "headers" && !scopedPack.scoped.length && !scopedPack.scopedNoReading.length),
      stale,
      age,
      epochStart,
      epochUnknown: lab.id === "codex" || Boolean(lab.resetCredits),
      minLeft: limits.length ? Math.min(...limits) : null,
      scoped: scopedPack.scoped,
      scopedNoReading: scopedPack.scopedNoReading,
      barScoped: scopedPack.barScoped,
      fable: scopedPack.fable,
      stopLeft: stopLeftOf(lab, now, fails),
      longWord: long.kind === "monthly" ? "Month" : long.kind === "weekly" ? "Week" : "Window",
      longAdj: long.kind === "monthly" ? "monthly" : long.kind === "weekly" ? "weekly" : "main",
      shortWord: shortHours ? (Number.isInteger(shortHours) ? `${shortHours}-hour` : `${Math.round(shortHours * 60)}-minute`) : "Short window",
      shortTag: shortHours && Number.isInteger(shortHours) ? `${shortHours}h` : "short",
    };
  }

  const views = (labs, now, fails) => labs.map((l) => labView(l, now, fails));
  const compactLabs = (vs) => vs.filter((v) => v.hasData);
  const visibleLabs = (vs) => vs.filter((v) => v.hasData || v.showUnknown);
  /** What the sidebar, header and composer show. The popup and the history always read every lab.
   *  Claude AG matters least, so it is a lab of its own only as a "row", right after Gemini. As a
   *  "line" it rides on Gemini as `under` (same Google plan, same reading), which only the sidebar
   *  draws. It never joins Gemini's own limits, so it can't make Gemini look tight. */
  function glanceLabs(vs, mode) {
    const ag = vs.find((v) => v.id === "agclaude");
    if (!ag) return vs;
    const rest = vs.filter((v) => v !== ag);
    const at = rest.findIndex((v) => v.id === "gemini");
    if (mode === "row") return at < 0 ? [...rest, ag] : [...rest.slice(0, at + 1), ag, ...rest.slice(at + 1)];
    if (mode === "off" || !(ag.hasData || ag.showUnknown)) return rest;
    return rest.map((v, i) => (i === at ? { ...v, under: ag } : v));
  }
  /** The composer's lab: the one with the least left in any valid limit, short windows included. */
  function mostConstrained(vs) {
    return vs.filter((v) => (v.hasData || v.chipLabel) && known(v.minLeft)).reduce((a, b) => (!a || b.minLeft < a.minLeft ? b : a), null);
  }

  /** When a window is running low, its refill time goes into the compact places: the short window
   *  at ≤ 25% left, ahead of its clock (amber) or blocked; the long window at ≤ 15% left. */
  function lowRefills(v) {
    if (!v?.hasData) return [];
    const out = [];
    if (v.short && v.sp) {
      // Blocked: it refills with the long window, whose own note (it's at 0%) says when.
      if (!v.blocked && (v.sp.leftExact <= 25 || v.sp.pace === "ahead")) out.push({ which: "short", at: v.short.resetsAt, word: v.shortTag });
    }
    if (v.lp.leftExact <= 15) out.push({ which: "long", at: v.long.resetsAt, word: v.longWord.toLowerCase() });
    return out.filter((r) => known(r.at));
  }
  /** "63% left · 5h 12% · refills 1:59 AM" as parts; rw = the "refills" words, dropped when narrow. */
  function compactParts(v, now) {
    if (!v?.hasData) return v?.showUnknown ? [{ t: v.hubOffline ? `— · ${v.noMeter}` : "— · unavailable" }] : [];
    const parts = [{ t: `${fmtPct(v.lp.left)} left` }];
    if (v.short) parts.push({ t: ` · ${v.shortTag} ${v.blocked ? "blocked" : fmtPct(v.sp?.left)}` });
    for (const r of lowRefills(v)) {
      parts.push({ t: " · " });
      if (r.which === "long") parts.push({ t: `${r.word} ` });
      parts.push({ t: "refills ", rw: true }, { t: fmtClock(r.at, now) });
    }
    return parts;
  }
  const part = (t, low = false) => ({ t, low: Boolean(low) });
  const plain = (parts) => (Array.isArray(parts) ? parts : []).map((p) => p.t).join(" · ");
  /** First candidate that fits. No width: the fullest. None fit: the last. */
  function fitParts(cands, px, measure) {
    if (!cands?.length) return [];
    cands = cands.filter((c, i) => cands.findIndex((x) => plain(x) === plain(c)) === i);
    if (typeof px !== "number" || typeof measure !== "function") return cands[0];
    for (const c of cands) if (measure(plain(c)) <= px) return c;
    return cands[cands.length - 1];
  }
  function scopedPart(entry, stopLeft) {
    if (!entry) return null;
    if (entry.leftExact <= 0) return part(`${entry.name} out`, entry.model === "fable" && entry.hasStop !== false);
    const showLeft = entry.leftExact <= 15;
    const warn = entry.model === "fable" && known(stopLeft) && entry.leftExact <= stopLeft;
    return part(`${entry.name} ${fmtPct(entry.left)}${showLeft ? " left" : ""}`, warn);
  }
  const lowScoped = (e) => Boolean(e && e.leftExact <= 15);
  /** The whole percent a limit shows. Limits are compared by it, and a tie goes to the broader
   *  limit: the week, then the short window, then a per-model limit. */
  const shownLeft = (p) => (p && known(p.leftExact) ? Math.round(p.leftExact) : Infinity);
  const shortShown = (v) => (!v?.short || !v.sp ? Infinity : v.blocked ? 0 : shownLeft(v.sp));
  const lowShort = (v) => Boolean(v?.short && v.sp && (v.blocked || v.sp.leftExact <= 25 || v.sp.pace === "ahead"));
  const clockPart = (at, now, withWord) => (known(at) ? part(withWord ? `refills ${fmtClock(at, now)}` : fmtClock(at, now)) : null);
  /** Sidebar candidates, fullest first, only when a per-model reading is drawn. Every limit is
   *  its own part, so a number at or below the stop keeps its warning colour on every candidate. */
  function sidebarCands(v, now) {
    if (!v?.barScoped) return null;
    const wk = part(`${fmtPct(v.lp.left)} left`);
    const wkS = part(`${fmtPct(v.lp.left)}`);
    const five = v.short ? part(`${v.shortTag} ${v.blocked ? "blocked" : fmtPct(v.sp?.left)}`) : null;
    const bar = v.barScoped;
    const f = scopedPart(bar, v.stopLeft);
    const lowF = lowScoped(bar);
    const lowS = lowShort(v);
    // A week at 15% left or less is itself a low limit: its number never gives way.
    const lowWeek = v.lp.leftExact <= 15;
    const withWeek = (cands) => (lowWeek ? cands.filter((c) => c.includes(wk) || c.includes(wkS)) : cands);
    const L = (...a) => a.filter(Boolean);
    if (lowF && lowS) {
      // The sooner refill is shown, directly after the limit it belongs to, and that limit goes last.
      const fiveAt = v.blocked ? v.long?.resetsAt : v.short?.resetsAt;
      const fableSooner = known(bar.resetsAt) && (!known(fiveAt) || bar.resetsAt < fiveAt);
      const sooner = fableSooner ? bar.resetsAt : known(fiveAt) ? fiveAt : null;
      const pair = fableSooner ? [five, f] : [f, five];
      const clkR = clockPart(sooner, now, true);
      const clk = clockPart(sooner, now, false);
      return withWeek([L(wk, ...pair, clkR), L(wk, ...pair, clk), L(wkS, ...pair, clk), L(...pair, clk), L(wkS, ...pair), L(...pair)]);
    }
    if (lowF) {
      const clk = clockPart(bar.resetsAt, now, false);
      const clkR = clockPart(bar.resetsAt, now, true);
      const bare = part(String(f.t).replace(" left", ""), f.low);
      return withWeek([L(wk, five, f, clkR), L(wk, f, clkR), L(wk, f, clk), L(wkS, f, clk), L(wkS, bare, clk), L(wkS, f), L(f)]);
    }
    if (lowS) {
      // Healthy per-model text is inserted, then gives way to today's wide line, then today's narrow line.
      const wideParts = compactParts(v, now);
      const wide = wideParts.map((p) => p.t).join("");
      const narrow = wideParts.filter((p) => !p.rw).map((p) => p.t).join("");
      const i = wide.indexOf(" · ");
      const head = i >= 0 ? wide.slice(0, i) : wide;
      const tail = i >= 0 ? wide.slice(i + 3) : "";
      return [[part(head), f, tail ? part(tail) : null].filter(Boolean), [part(wide)], [part(narrow)]];
    }
    if (lowWeek) {
      const longR = lowRefills(v).find((r) => r.which === "long");
      const clock = longR ? fmtClock(longR.at, now) : null;
      const ref = clock ? part(`${longR.word} refills ${clock}`) : null;
      const refBare = clock ? part(`${longR.word} ${clock}`) : null;
      return [L(wk, f, five, ref), L(wk, ref), L(wk, refBare), L(wkS, refBare)];
    }
    // All healthy: the secondary numbers give way one at a time, the less tight first (a tie
    // keeps the short window), then the week's word "left".
    const tighter = five && shortShown(v) <= shownLeft(bar) ? five : f;
    return [L(wk, f, five), five ? L(wk, tighter) : null, L(wk), L(wkS)].filter(Boolean);
  }
  /** Today's one-line text: "63% · 5h 70%", plus the refill clock when one runs low. */
  const fmtClockCompact = (at, now) => fmtClock(at, now).replace(/\s?([ap])\.?m\.?$/i, (_, a) => a.toLowerCase());
  function todayLine(v, now, px, measure) {
    const low = lowRefills(v)[0];
    const limits = `${fmtPct(v.lp.left)}${v.short ? ` · ${v.shortTag} ${v.blocked ? "blocked" : fmtPct(v.sp?.left)}` : ""}`;
    if (!low) return limits;
    const full = `${limits} · ${fmtClock(low.at, now)}`;
    return known(px) && measure && measure(full) > px ? `${limits} · ${fmtClockCompact(low.at, now)}` : full;
  }
  /** One-line mode with a low per-model limit: the groups that share the line when they fit and
   *  take a line each when they do not (never a third line). The week at 15% left or less: its
   *  number, with the short window when that is low too, then the per-model limit. A healthy week
   *  and a low short window: the two named limits, tighter first. Otherwise null. */
  function lineGroups(v) {
    const bar = v?.barScoped;
    if (!lowScoped(bar)) return null;
    const f = scopedPart(bar, v.stopLeft);
    const five = lowShort(v) ? part(`${v.shortTag} ${v.blocked ? "blocked" : fmtPct(v.sp?.left)}`) : null;
    if (v.lp.leftExact <= 15) return [[part(`${fmtPct(v.lp.left)}`), five].filter(Boolean), [f]];
    if (!five) return null;
    return shortShown(v) <= shownLeft(bar) ? [[five], [f]] : [[f], [five]];
  }
  /** One-line candidates, or null for today's line word for word. No per-model limit low: today's
   *  line whenever it carries a refill clock or "blocked" (5-hour low or ahead of its clock, week
   *  low, week used up); otherwise the week plus the tighter of the per-model limit and the short
   *  window, and when that does not fit with the per-model limit second, that limit alone if its
   *  number is lower than the week's, else today's line. A per-model limit low: lineGroups, or
   *  with nothing else low, that limit first and the week's number, which gives way. */
  function lineCands(v) {
    if (!v?.barScoped) return null;
    const bar = v.barScoped;
    const f = scopedPart(bar, v.stopLeft);
    const five = v.short ? part(`${v.shortTag} ${v.blocked ? "blocked" : fmtPct(v.sp?.left)}`) : null;
    const wk = part(`${fmtPct(v.lp.left)}`);
    if (!lowScoped(bar)) {
      if (v.blocked || lowRefills(v).length) return null;
      if (five && shortShown(v) <= shownLeft(bar)) return [[wk, five]];
      return [[wk, f], shownLeft(bar) < shownLeft(v.lp) ? [f] : [wk, five].filter(Boolean)];
    }
    const groups = lineGroups(v);
    return groups ? [groups.flat()] : [[f, wk], [f]];
  }
  /** keep: a per-model limit is low, so the text is never ellipsized. wrap: the groups do not
   *  fit on one line; the caller draws `lines`, one group per line. */
  function lineLayout(v, now, px, measure) {
    const cands = v?.barScoped ? lineCands(v) : null;
    if (!cands) {
      const text = todayLine(v, now, px, measure);
      const layout = { text, parts: null, wrap: false, keep: false, lines: null };
      const at = lowRefills(v)[0]?.at;
      if (known(at) && text !== todayLine(v, now)) layout.compactAt = at;
      return layout;
    }
    const parts = fitParts(cands, typeof px === "number" ? px : null, measure);
    const text = plain(parts);
    const keep = lowScoped(v.barScoped);
    const groups = keep ? lineGroups(v) : null;
    const wrap = Boolean(groups) && typeof px === "number" && typeof measure === "function" && measure(text) > px;
    return { text, parts, wrap, keep, lines: wrap ? groups : null };
  }
  /** The composer chip: "Gemini 5h 12%" (the tightest limit), plus "· refills 12:00 AM" when that
   *  one runs low; a refill on another day keeps its day ("Fri 12:00 AM"). A per-model limit
   *  at zero is left out of the comparison. */
  function composerLabel(v, now = Date.now()) {
    let which = "long";
    // Compared by the whole percent shown; a narrower limit is named only when strictly lower.
    let left = shownLeft(v.lp);
    let scopedTight = null;
    if (v.short && !v.blocked && known(v.sp?.leftExact) && shownLeft(v.sp) < left) {
      which = "short";
      left = shownLeft(v.sp);
    }
    for (const e of v.scoped ?? []) {
      if (e.leftExact > 0 && shownLeft(e) < left) {
        which = "scoped";
        left = shownLeft(e);
        scopedTight = e;
      }
    }
    let refill = null;
    if (which === "scoped" && scopedTight.leftExact <= 15 && known(scopedTight.resetsAt)) {
      const same = new Date(scopedTight.resetsAt).toDateString() === new Date(now).toDateString();
      refill = same ? fmtTime(scopedTight.resetsAt) : fmtWhen(scopedTight.resetsAt);
    } else if (which !== "scoped") {
      const low = lowRefills(v).find((r) => r.which === which);
      if (low) {
        const same = new Date(low.at).toDateString() === new Date(now).toDateString();
        refill = same ? fmtTime(low.at) : fmtWhen(low.at);
      }
    }
    const num = which === "scoped" ? fmtPct(scopedTight.left) : fmtPct(v.minLeft);
    const mid = which === "short" ? `${v.shortTag} ` : which === "scoped" ? `${scopedTight.name} ` : "";
    const out = { main: `${v.name} ${mid}${num}`, refill };
    if (scopedTight) out.scopedTight = scopedTight;
    return out;
  }
  /** The short-window sidebar line: "63% · 5h 70%", plus the refill clock when one runs low.
   *  With a per-model reading, the one-line candidates; pass a width and a measurer to fit. */
  function shortBarText(v, now, px, measure) {
    if (!v?.hasData) return v?.hubOffline ? `— · ${v.noMeter}` : v?.showUnknown ? "—" : "";
    return lineLayout(v, now, px, measure).text;
  }
  /** "63% left · 5h 70%" (+ refill times when low); narrow drops the "refills" words.
   *  With a per-model reading, a numeric third argument is the pixel width to fit. */
  function compactLabel(v, now = Date.now(), narrow = false, measure = null) {
    if (!v?.hasData && !v?.showUnknown) return null;
    if (!v?.barScoped) return compactParts(v, now).filter((p) => !(narrow === true && p.rw)).map((p) => p.t).join("");
    const px = typeof narrow === "number" ? narrow : null;
    return plain(fitParts(sidebarCands(v, now), px, measure));
  }
  /** Spoken label: every reading, each named, including ones the fitted line gave way. */
  function spokenUsage(v, includeSimple = false) {
    if (!v?.hasData) return null;
    if (!includeSimple && !v.barScoped && !(v.scopedNoReading ?? []).length) return null;
    const bits = [`${v.longWord} ${fmtPct(v.lp.left)} left`];
    if (v.short) bits.push(v.blocked ? `${v.shortWord} blocked` : `${v.shortWord} ${fmtPct(v.sp.left)} left`);
    for (const e of v.scoped ?? []) bits.push(`${e.name} ${fmtPct(e.left)} left`);
    for (const e of v.scopedNoReading ?? []) bits.push(`${e.name}: no reading`);
    return bits.join(", ");
  }

  // Keep the tightest measured limit, with explicit notices for missing quota readings.
  // Missing readings never enter the percentage comparison or its projections/history.
  const passed = (at, now) => known(at) && at <= now;
  const future = (at, now) => known(at) && at > now;
  const exhausted = (w, now) => w?.usedPct >= 100 && !passed(w.resetsAt, now);

  function hubAccountEval(v, now, opts = {}) {
    const h = v.hub ?? {};
    const statusStale = Boolean(opts.carrierStale || h.offline || v.hubStatusStale);
    const cooling = future(h.cooldownUntil, now);
    const elapsed = passed(h.cooldownUntil, now);
    const unavailable = h.unavailable && !cooling && !elapsed && !h.cooling;
    const unknownCooldown = h.cooling && !cooling;
    const fableCooling = !statusStale && h.fableCooling && !passed(h.fableCooldownUntil, now);
    const windows = [v.long, v.short].filter(Boolean);
    const out = windows.filter((w) => exhausted(w, now));
    const valid = v.hasData && windows.length && windows.every((w) => known(w.usedPct) && !passed(w.resetsAt, now))
      && !(v.windows ?? []).some((w) => (w.role === "short" || w.role === "long") && !known(w.usedPct));
    const left = valid ? Math.min(...windows.map((w) => 100 - clamp(w.usedPct, 0, 100))) : null;
    const fresh = !statusStale && !v.stale;
    const roomCause = Boolean(h.disabled || cooling || unavailable || out.length);
    const veto = !h.direct && h.hasRoomField && h.room !== true;
    let room = "unknown";
    if (h.disabled || cooling || unavailable || out.length) {
      if (!statusStale && (h.disabled || cooling || unavailable || fresh && out.length)) room = "out";
    } else if (!elapsed && !unknownCooldown && !veto && left > 0) {
      room = fresh ? "in" : "stale";
    }
    // A false verdict with a remaining exhausted window survives another window's reset.
    // Without a remaining cause, neither false nor null can confirm usable room.
    if (veto && !cooling && !unavailable && (h.room !== false || !roomCause)) room = "unknown";
    if (h.offline || h.listed === false || v.enabled === false) room = "unknown";

    const f = v.fable;
    const fOut = Boolean(f && f.leftExact <= 0 && !passed(f.resetsAt, now));
    const fVeto = !h.direct && h.hasFableRoomField && h.fableRoom !== true;
    let fableRoom = "unknown";
    if (room === "out") fableRoom = "out";
    else if (!statusStale && !h.offline) {
      if (fVeto) {
        if (h.fableRoom === false && (future(h.fableCooldownUntil, now) || fOut)) fableRoom = "out";
      } else if (fOut || fableCooling) fableRoom = "out";
      else if (room === "in" && f && !f.stale && !passed(f.resetsAt, now) && !passed(h.fableCooldownUntil, now)) fableRoom = "in";
    }

    const recovery = [cooling ? h.cooldownUntil : null, ...out.map((w) => w.resetsAt)].filter(known);
    const recoveryAt = room === "out" && !h.disabled && !unavailable && recovery.length && out.every((w) => known(w.resetsAt))
      ? Math.max(...recovery) : null;
    return {
      view: v, label: h.label ?? v.name, disabled: v.enabled === false || Boolean(h.disabled && !statusStale),
      room, fableRoom, left, recoveryAt, coolingBinds: cooling && recoveryAt === h.cooldownUntil,
      cooling, unavailable, fableCooling, statusStale,
      fableCoolingLabel: fableCooling && !cooling ? `Fable cooling${future(h.fableCooldownUntil, now) ? ` until ${fmtWhen(h.fableCooldownUntil)}` : ""}` : null,
    };
  }

  const hubRead = (age) => known(age) ? `read ${fmtAge(age)}` : "read time unknown";
  function hubSummaryLine(vs, now, opts = {}) {
    const entries = vs.filter((v) => v.hub && v.hub.listed !== false).map((v) => hubAccountEval(v, now, opts)).filter((e) => !e.disabled);
    const roomOn = [], supporting = [], missing = [];
    function clause(key, noun, names) {
      const named = entries.filter((e) => e[key] === "in");
      const unknowns = entries.filter((e) => e[key] === "unknown" || e[key] === "stale");
      for (const e of named.length ? named : unknowns.length ? unknowns : entries) {
        const v = e.view;
        const f = v.fable;
        if (named.length) names.push(e.label);
        if (unknowns.length && !named.length) {
          if (v.stale && e.room !== "in" && known(v.age)) missing.push({ label: e.label, age: v.age });
          if (key === "fableRoom" && f?.stale && !passed(f.resetsAt, now)) missing.push({ label: `${e.label} Fable`, age: f.age });
        } else {
          // When a status alone rules the account out, its evidence is the carrier.
          // Otherwise the window or scoped reading that justified this clause owns its age.
          const statusOut = e.cooling || e.unavailable || key === "fableRoom" && e.fableCooling;
          const useFable = key === "fableRoom" && e.room !== "out";
          const age = statusOut && known(v.carrierAt) ? now - v.carrierAt : useFable ? f?.age : v.age;
          if (known(age)) supporting.push(age);
        }
      }
      if (named.length) return `${noun} on ${names.join(", ")}`;
      return unknowns.length || !entries.length ? `${noun} —` : `no ${noun}`;
    }
    const room = clause("room", "room", roomOn);
    const fable = clause("fableRoom", "Fable room", []);
    const oldest = missing.sort((a, b) => (b.age ?? -1) - (a.age ?? -1))[0];
    const carrierAge = known(opts.claudeHub?.checkedAt) ? now - opts.claudeHub.checkedAt : null;
    const tail = oldest ? `${oldest.label} ${hubRead(oldest.age)}` : hubRead(supporting.length ? Math.max(...supporting) : carrierAge);
    return { roomOn, text: `Claude hub · ${room} · ${fable} · ${tail}` };
  }

  function hubTierLine(v, summary, now, fails = {}) {
    const vd = v?.verdict;
    if (!vd?.hubPool || !summary) return null;
    const carrierAt = known(v.carrierAt) ? v.carrierAt : v.verdictAt;
    const stale = figureStale(carrierAt, now, STALE_MS) || Boolean(v.hub?.offline) || Boolean(v.hubStatusStale)
      || Boolean(fails.labUsage) || Boolean(vd.hubWithRoomUnmatched)
      || (vd.hubWithRoom ?? []).some((name) => !summary.roomOn.includes(name));
    const tier = vd.tier == null ? "tier unknown" : String(vd.tier).replace(/^(\d+)$/, "T$1");
    const text = stale ? `${tier} (stale)` : vd.tierName ?? tier;
    return { text: text + (!stale && vd.stops?.length ? ` · stops: ${vd.stops.join(", ")}` : ""), title: stale ? vd.tierName ?? "" : "" };
  }

  function hubAccountTags(v, instances, now) {
    if (!v.hub || v.hubOffline || v.hub.listed === false) return [];
    const h = v.hub;
    const e = hubAccountEval(v, now);
    const direct = h.direct && instances?.hasDirectEnabled;
    const tag = h.disabled ? direct ? "direct · off in hub" : "off in hub" : direct ? "direct and hub" : "hub";
    return [tag, !e.statusStale && e.cooling ? `cooling until ${fmtWhen(h.cooldownUntil)}` : !e.statusStale && e.unavailable ? "unavailable" : null,
      v.headersOnly ? "headers only" : null].filter(Boolean);
  }

  function hubSourceText(v) {
    if (!v.hubAccount || v.hubOffline || !v.hub.source) return null;
    const headers = v.hub.source === "headers";
    const fAge = v.fable?.age;
    return `${headers ? "hub headers" : "hub usage API"} · ${hubRead(v.age)}${headers && v.fable ? ` · Fable ${hubRead(fAge)}` : ""}`;
  }

  function hubChipCandidate(vs, now, opts) {
    const ultra = vs.find((v) => v.id === "claude");
    if (!ultra || ultra.enabled === false) return null;
    const direct = opts.route === "direct";
    const entries = vs.filter((v) => v.hub && v.hub.listed !== false).map((v) => hubAccountEval(v, now, opts)).filter((e) => !e.disabled);
    let chosen;
    if (direct) {
      if (!ultra.hasData) return ultra;
      chosen = hubAccountEval(ultra, now, opts);
    } else if (!opts.claudeHub.offline) {
      for (const state of ["in", "stale"]) {
        chosen = entries.filter((e) => e.room === state).sort((a, b) => b.left - a.left)[0];
        if (chosen) break;
      }
      if (!chosen && entries.length && entries.every((e) => e.room === "out")) {
        const e = entries.filter((e) => known(e.recoveryAt)).sort((a, b) => a.recoveryAt - b.recoveryAt)[0];
        if (e) {
          const clock = new Date(e.recoveryAt).toDateString() === new Date(now).toDateString() ? fmtTime(e.recoveryAt) : fmtWhen(e.recoveryAt);
          const main = e.coolingBinds ? `${e.view.name} cooling · until ${clock}` : `${e.view.name} 0%`;
          return { ...e.view, minLeft: 0, chipLabel: { main, refill: e.coolingBinds ? null : clock } };
        }
      }
    }
    if (!chosen) return { id: "claude-hub", name: "Claude hub", colour: ultra.colour, hasData: false, showUnknown: true, noMeter: "hub room unknown" };
    const v = chosen.view;
    const f = v.fable;
    const fableAllowed = !chosen.fableCooling && (direct || !passed(v.hub?.fableCooldownUntil, now)
      && (v.hub.direct || !v.hub.hasFableRoomField || v.hub.fableRoom === true || (f?.stale && v.hub.fableRoom === null)));
    const useFable = f && f.leftExact > 0 && !passed(f.resetsAt, now) && fableAllowed;
    const scoped = (v.scoped ?? []).filter((s) => s.model !== "fable" || useFable);
    const limits = [v.lp.leftExact, ...(!v.blocked && v.sp ? [v.sp.leftExact] : []), ...scoped.filter((s) => s.leftExact > 0).map((s) => s.leftExact)];
    const candidate = { ...v, scoped, minLeft: Math.min(...limits), stale: v.stale || !direct && chosen.room === "stale" };
    const label = composerLabel(candidate, now);
    if (candidate.minLeft > 0 && Math.round(candidate.minLeft) === 0) label.main = label.main.replace(/ 0%$/, " <1%");
    if (label.scopedTight?.stale) candidate.stale = true;
    return { ...candidate, chipLabel: label };
  }

  function composerSummary(vs, now, opts = {}) {
    if (opts.claudeHub) {
      const candidate = hubChipCandidate(vs, now, opts);
      vs = vs.flatMap((v) => v.id === "claude" ? candidate ? [candidate] : [] : v.hubAccount ? [] : [v]);
    }
    const unknown = visibleLabs(vs).filter((v) => !v.hasData && !v.chipLabel);
    const measured = mostConstrained(vs);
    const view = measured ?? unknown[0];
    if (!view) return null;
    const c = measured ? measured.chipLabel ?? composerLabel(measured, now) : { main: `${view.name} —`, refill: null };
    const extra = unknown.filter((v) => v !== view).map((v) => `${v.name} —`);
    const summary = { view, main: [c.main, ...extra].join(" · "), refill: c.refill, unknown };
    if (c.scopedTight) summary.scopedTight = c.scopedTight;
    return summary;
  }

  /** B's tooltip (Astra round 2, exact wording; "Week" becomes "Month" for monthly plans). */
  function bTooltip(v, now, sidebar = false) {
    const note = v?.note ? ` ${v.note}` : "";
    const under = sidebar && v?.under ? underText(v.under, v.hasData) : null;
    if (!v?.hasData) return `${v?.name ?? "Lab"} · This Mac.${note} Usage unavailable: ${v?.noMeter ?? "no reading yet"}.${known(v?.age) ? ` Last checked ${fmtAge(v.age)}${v.stale ? " (stale)" : ""}.` : ""}${under ? ` ${under}` : ""}`;
    const lp = v.lp;
    const out = [];
    // Running low: lead with the refill time.
    for (const r of lowRefills(v)) {
      if (r.which === "short") out.push(`${v.shortWord}: ${fmtPct(v.sp.left)} left, refills ${fmtClock(r.at, now)}.`);
      else out.push(`${v.longWord}: ${fmtPct(lp.left)} left${v.blocked ? ` (${v.shortWord} blocked too)` : ""}, refills ${fmtClock(r.at, now)}.`);
    }
    out.push(`${v.name} · This Mac.${note}`);
    out.push(`${v.longWord}: ${fmtPct(lp.left)} left; even pace ${known(lp.timeLeft) ? `${lp.timeLeft}% left` : "unknown"}; resets ${fmtWhen(v.long.resetsAt)}.`);
    if (v.short) {
      if (v.blocked) out.push(`${v.shortWord}: blocked by the ${v.longAdj} limit until ${fmtWhen(v.long.resetsAt)}.`);
      else out.push(`${v.shortWord}: ${fmtPct(v.sp.left)} left; even pace ${known(v.sp.timeLeft) ? `${v.sp.timeLeft}% left` : "unknown"}; resets ${fmtWhen(v.short.resetsAt)}.`);
      if (!sidebar) out.push(`Amber tank means spending more than 5 percentage points ahead of the ${v.shortWord} clock.`);
    }
    if (sidebar && lp.bounds && lp.bounds.end - lp.bounds.start > DAY && lp.bounds.end - lp.bounds.start <= 31 * DAY) {
      out.push("Faint marks show days. The taller mark shows even pace.");
    }
    if (lp.bounds?.assumed) out.push(`Pace assumed: ${v.name} doesn't report its window length.`);
    for (const e of v.scoped ?? []) out.push(`${e.name}: ${fmtPct(e.left)} left${known(e.resetsAt) ? `; resets ${fmtWhen(e.resetsAt)}` : ""}.`);
    for (const e of v.scopedNoReading ?? []) out.push(`${e.name}: no reading.`);
    if (v.hub) {
      const tags = hubAccountTags(v, null, now).filter((tag) => tag !== "hub");
      if (tags.length) out.push(tags.join(" · ") + ".");
      const from = hubSourceText(v);
      if (from) out.push(from + ".");
    }
    if (under) out.push(under);
    out.push(`Updated ${fmtAge(v.age)}${v.stale ? " (stale)" : ""}.`);
    return out.join(" ");
  }
  /** Claude AG's line under Gemini's bar: the lower of its week and 5-hour limits, so it never says
   *  "plenty" while one of them is empty. Drawn only once that reads below 100%: unused, no room at all. */
  const underLeft = (u) => (u?.hasData ? Math.round(u.minLeft) : null); // the whole percent it reads
  const underDrawn = (u) => u?.hasData === true && underLeft(u) < 100;
  function underText(u, hasBar) {
    if (!u.hasData) return `${u.name}: no reading.`;
    const limit = (word, left, at) => `${word} ${fmtPct(left)} left${known(at) ? `, resets ${fmtWhen(at)}` : ""}`;
    const limits = [limit(u.longWord.toLowerCase(), u.lp.left, u.long.resetsAt), u.short ? limit(u.shortWord, u.sp.left, u.short.resetsAt) : null, u.stale ? "stale" : null].filter(Boolean).join("; ");
    return hasBar && underDrawn(u) ? `Thin line: ${u.name}'s ${u.short ? "lower " : ""}limit (${limits}).` : `${u.name}: ${limits}.`;
  }
  /** Legend lines added when a Fable reading is drawn. The tick sentence only while the tick is drawn. */
  function fableLegend(vs) {
    const shown = (Array.isArray(vs) ? vs : []).filter((v) => v?.hasData && v.fable);
    if (!shown.length) return [];
    const lines = ["Strip: thick line = all models, thin line = Fable, both % used."];
    const bars = shown.filter((v) => v.barScoped?.model === "fable");
    if (!bars.length) return lines;
    let thin = bars.every((bar) => resetsTogether(bar.long?.resetsAt, bar.fable.resetsAt))
      ? "Thin bar: Fable's own weekly limit, same refill."
      : "Thin bar: Fable's own weekly limit.";
    for (const bar of bars.filter((v) => v.fable.leftExact > 0 && known(v.stopLeft))) {
      thin += bars.length === 1 ? ` Tick: your rules stop ordinary Fable work at ${Math.round(bar.stopLeft)}% left.`
        : ` Tick on ${bar.name}: your rules stop ordinary Fable work at ${Math.round(bar.stopLeft)}% left.`;
    }
    lines.push(thin);
    return lines;
  }
  /** B's legend (Astra round 2), in the shown windows' own words ("month" for monthly plans). */
  function bLegend(vs) {
    const shown = (Array.isArray(vs) ? vs : []).filter((v) => v?.hasData);
    const longs = [...new Set(shown.map((v) => v.longWord.toLowerCase()))];
    const shorts = [...new Set(shown.filter((v) => v.short).map((v) => v.shortWord))];
    const unit = longs.length === 1 ? longs[0] : longs.length ? longs.join(" or ") : "week";
    const adj = longs.length === 1 ? (shown[0].longAdj) : longs.length ? shown.map((v) => v.longAdj).filter((a, i, all) => all.indexOf(a) === i).join(" or ") : "weekly";
    // The tank sentence only while a shown lab has a short window (Claude's plan has had none
    // since 13 Nov 2026): the legend never names a tank that isn't drawn.
    const tank = shorts.length ? ` Tank level${shown.some((v) => v.hub) && shown.some((v) => !v.short) ? " (where shown)" : ""}: ${shorts.join(" or ")} remaining, a separate limit.` : "";
    return `Bar: ${unit} remaining. Needle position: even ${adj} pace.${tank}`;
  }

  /** B, "pace needle with a 5-hour tank": track; fill = long window left; the even-pace line at
   *  the long window's time left; a tank there whose level is the short window left (its own
   *  scale). No short-window reading: the plain line, never an empty tank. */
  /** Both resets are known and within 2 minutes of each other. An unknown reset is never "together". */
  function resetsTogether(weekAt, modelAt) {
    return known(weekAt) && known(modelAt) && Math.abs(weekAt - modelAt) <= 2 * MIN;
  }
  function addFableTrack(out, v, width, size, y, trackH, gap, fH) {
    const bar = v.barScoped;
    const left = bar.leftExact;
    const fy = y + trackH + gap;
    const zero = left <= 0;
    out.fable = {
      track: { x: 0, y: fy, w: width, h: fH, r: fH / 2 },
      fillW: zero ? 0 : Math.max(fH, (width * left) / 100),
      zero: zero ? { x: 0, y: fy - 1, w: size === "lg" ? 3 : 2, h: fH + 2 } : null,
    };
    // The stop tick is the popover's big bar only, and only on Fable while it is above zero.
    const showStop = size === "lg" && bar.model === "fable" && known(v.stopLeft) && left > 0;
    out.stop = showStop ? { x: (width * v.stopLeft) / 100, y1: fy - 1.5, y2: fy + fH + 1.5 } : null;
  }
  function bGeometry(v, width, height, size = "md") {
    const trackH = size === "lg" ? 10 : size === "sm" ? 5 : 7;
    const tankW = size === "lg" ? 8 : size === "sm" ? 5 : 6;
    const twin = Boolean(v?.barScoped);
    const fH = size === "lg" ? 6 : size === "sm" ? 3 : 4;
    const gap = size === "lg" ? 3 : 2;
    const y = twin ? (height - trackH - gap - fH) / 2 : (height - trackH) / 2;
    const out = { width, height, track: { x: 0, y, w: width, h: trackH, r: trackH / 2 }, fillW: 0, needle: null, tank: null };
    if (!v?.hasData) return out;
    out.fillW = (width * v.lp.leftExact) / 100;
    const finish = () => {
      if (twin) addFableTrack(out, v, width, size, y, trackH, gap, fH);
      return out;
    };
    if (!known(v.lp.timeLeftExact)) return finish();
    const x = clamp((width * v.lp.timeLeftExact) / 100, tankW / 2, width - tankW / 2);
    if (v.short && v.sp && known(v.sp.leftExact)) {
      if (!twin) {
        out.tank = { x: x - tankW / 2, cx: x, w: tankW, h: height, r: tankW / 2, level: v.sp.leftExact / 100, amber: v.sp.pace === "ahead", blocked: v.blocked };
      } else {
        const wkBot = Math.min(height, y + trackH + 1.5);
        out.tank = { x: x - tankW / 2, cx: x, w: tankW, h: wkBot - 0.5, y: 0.5, r: tankW / 2, level: v.sp.leftExact / 100, amber: v.sp.pace === "ahead", blocked: v.blocked, twin: true };
        if (resetsTogether(v.long?.resetsAt, v.barScoped.resetsAt)) out.needleBelow = { x, y1: wkBot, y2: height };
      }
    } else if (!twin) {
      out.needle = { x, y1: Math.max(0, y - 3), y2: Math.min(height, y + trackH + 3) };
    } else if (resetsTogether(v.long?.resetsAt, v.barScoped.resetsAt)) {
      out.needle = { x, y1: 0, y2: height };
    } else {
      out.needle = { x, y1: 0, y2: Math.min(height, y + trackH + 1.5) };
    }
    return finish();
  }

  /** One projection for D's line, crossing and words. lab-usage's projection P is the % used AT
   *  the reset, worked out at time t from reading u: rate = (P − u) / (end − t). Without it, the
   *  average since the window started, only when that start is known. */
  function forecast(v, now) {
    const w = v?.long;
    const b = v?.lp?.bounds;
    if (!w || !v.lp) return { state: "unavailable", text: "Estimate unavailable" };
    const used = w.usedPct;
    const assumed = b?.assumed ? ` (pace assumed: ${v.name} doesn't report its window length)` : "";
    if (known(used) && used >= 100) return { state: "limit", text: `Limit reached (${Math.round(used)}% used)`, anchor: { t: known(w.fetchedAt) ? w.fetchedAt : now, u: used } };
    if (v.stale) return { state: "stale", text: `Estimate withheld: the reading is stale${known(v.age) ? ` (${fmtAge(v.age)})` : " (age unknown)"}` };
    if (!b || !known(b.start) || !known(b.end) || !(b.end > b.start) || b.start > now || b.end <= now || !known(used)) return { state: "unavailable", text: "Estimate unavailable" };
    if (used <= 0) return { state: "none", text: "No usage measured yet" };
    let anchor;
    let rate;
    let source;
    if (known(w.projection) && known(w.projectionAt) && known(w.projectionUsed) && w.projectionAt > b.start && w.projectionAt < b.end && w.projection >= 0 && w.projectionUsed < 100) {
      anchor = { t: w.projectionAt, u: w.projectionUsed };
      rate = Math.max(0, (w.projection - w.projectionUsed) / (b.end - w.projectionAt));
      source = "lab-usage";
    } else {
      const t = known(w.fetchedAt) ? w.fetchedAt : now;
      if (v.epochUnknown || !known(v.epochStart) || t <= v.epochStart) return { state: "unavailable", text: "Estimate unavailable" };
      anchor = { t, u: used };
      rate = used / (t - v.epochStart);
      source = "average";
    }
    if (!(rate > 0)) return { state: "lasts", anchor, rate: 0, endUsed: anchor.u, source, text: `Estimated to last until reset at this pace${assumed}.` };
    const crossing = anchor.t + (100 - anchor.u) / rate;
    const endUsed = anchor.u + rate * (b.end - anchor.t);
    if (crossing < b.end) {
      return { state: "out", anchor, rate, crossing, endUsed, source, text: crossing <= now ? `Estimated to run out about now at this pace${assumed}` : `Estimated to run out ${fmtWhen(crossing)} at this pace${assumed}` };
    }
    return { state: "lasts", anchor, rate, crossing, endUsed, source, text: `Estimated to last until reset at this pace${assumed}.` };
  }

  /** Fable's own forecast. Its bounds, epoch and freshness are its own, never the week's. */
  function fableForecast(entry, now) {
    if (!entry) return null;
    const synthetic = {
      name: entry.name,
      long: { usedPct: entry.used, resetsAt: entry.resetsAt, lengthSec: entry.lengthSec, fetchedAt: entry.fetchedAt, projection: null },
      lp: entry.pace,
      stale: entry.stale,
      age: entry.age,
      epochStart: entry.epochStart,
      epochUnknown: false,
    };
    return forecast(synthetic, now);
  }
  function fableForecastLine(entry, fc, now) {
    const when = known(entry.resetsAt) ? fmtWhen(entry.resetsAt) : "unknown";
    if (entry.leftExact <= 0) return { kind: "out", text: `Fable: limit reached; refills ${when}` };
    if (!fc || fc.state === "stale" || fc.state === "unavailable" || fc.state === "none" || fc.state === "limit") {
      if (fc?.state === "limit") return { kind: "out", text: `Fable: limit reached; refills ${when}` };
      return { kind: "none", text: "Fable: no estimate yet" };
    }
    if (fc.state === "out") {
      const at = known(fc.crossing) && fc.crossing <= now ? "about now" : fmtWhen(fc.crossing);
      return { kind: "out", text: `Fable: estimated to run out ${at} at this pace` };
    }
    return { kind: "lasts", text: "Fable: estimated to last until reset at this pace." };
  }
  function multiForecast(v) {
    return Boolean(v.hub && v.short && [v.long, v.short].some((w) => known(w.projection)));
  }

  function windowForecast(v, w, now) {
    if (passed(w.resetsAt, now)) return null;
    const name = w === v.long ? v.longWord : v.shortWord;
    if (exhausted(w, now)) return { kind: "limit", text: `${name}: limit reached; refills ${fmtWhen(w.resetsAt)}` };
    const fc = w === v.long ? forecast(v, now) : forecast({
      ...v, long: w, lp: v.sp, epochStart: v.sp?.bounds?.start, epochUnknown: false,
    }, now);
    return { kind: fc.state, crossing: fc.crossing, text: `${name}: ${fc.text[0].toLowerCase()}${fc.text.slice(1)}` };
  }

  function fableForecastSuppressed(v, now) {
    if (!v?.hub) return false;
    const e = hubAccountEval(v, now);
    return exhausted(v.long, now) || e.fableCooling || (!v.hub.direct && !e.statusStale && e.cooling);
  }

  /** Week line, plus a Fable line when Fable is at its stop, at zero, or projected to run out. */
  function forecastBlocks(v, now) {
    const week = forecast(v, now);
    const multi = multiForecast(v);
    let lines;
    if (multi) {
      const windows = exhausted(v.long, now) ? [v.long] : [v.long, v.short];
      const rank = (l) => l.kind === "limit" ? 0 : l.kind === "out" ? 1 : 2;
      lines = windows.map((w) => windowForecast(v, w, now)).filter(Boolean)
        .sort((a, b) => rank(a) - rank(b) || (a.kind === "out" && b.kind === "out" ? a.crossing - b.crossing : 0));
    } else {
      lines = v.hub && passed(v.long?.resetsAt, now) ? [] : [{ kind: week.state, text: week.text }];
    }
    // Keep exhausted windows first, including when their readings have aged.
    if (v.hub && v.stale) {
      for (const line of lines) {
        if (line.kind === "limit") line.kind = "stale";
      }
    }
    const entry = v?.fable;
    if (!entry || v.hub && passed(entry.resetsAt, now)) return { lines };
    const suppressed = fableForecastSuppressed(v, now);
    const fc = suppressed ? null : fableForecast(entry, now);
    const atStop = known(v.stopLeft) && entry.leftExact <= v.stopLeft;
    if (entry.leftExact <= 0 || !suppressed && (atStop || fc?.state === "out")) {
      if (!multi && lines.length) lines[0].text = `All models: ${week.text[0].toLowerCase()}${week.text.slice(1)}`;
      const line = fableForecastLine(entry, fc, now);
      if (v.hub && entry.stale && entry.leftExact <= 0) line.kind = "stale";
      lines.push(line);
    }
    return { lines };
  }
  /** One popover row for a per-model limit. The about-clause uses that limit's own forecast. */
  function scopedRowText(entry, v, now) {
    if (!entry) return null;
    const used = known(entry.used) ? Math.round(entry.used) : null;
    if (entry.leftExact <= 0) return { lead: "0% left", rest: "100% used", second: null, warn: false };
    const lead = `${fmtPct(entry.left)} left`;
    let rest = `${used}% used`;
    if (entry.leftExact <= 15 || entry.model === "fable" && fableForecastSuppressed(v, now)) rest += known(entry.resetsAt) ? ` · refills ${fmtWhen(entry.resetsAt)}` : "";
    else {
      const fc = fableForecast(entry, now);
      if (fc && known(fc.endUsed) && (fc.state === "lasts" || fc.state === "out")) rest += ` · about ${Math.round(fc.endUsed)}% used at reset`;
    }
    let second = null;
    if (entry.model === "fable" && known(v?.stopLeft) && entry.leftExact > 0) {
      const n = Math.round(v.stopLeft);
      second = entry.leftExact <= v.stopLeft
        ? `At or below your ${n}% stop: your rules don't allow ordinary Fable work`
        : `Your rules stop ordinary Fable work at ${n}% left`;
    }
    return { lead, rest, second, warn: false };
  }

  /** Measured history as unbroken runs. A run never crosses a change of reset epoch (reset times
   *  compared to the minute; any other difference is a new epoch; samples without one are left
   *  out), a missing interval (> 25 min) or any drop in usage (a reset). cur = the latest reading,
   *  in the window's own epoch. The same rule for both stores (the ring and the service's log). */
  const epochMinute = (t) => Math.round(t / MIN);
  function seriesSegments(samples, b, cur) {
    if (!b) return [];
    const pts = (Array.isArray(samples) ? samples : [])
      .filter((x) => x && known(x.ts) && known(x.used) && x.ts >= b.start && x.ts <= b.end && known(x.resetsAt))
      .map((x) => ({ ts: x.ts, used: x.used, epoch: epochMinute(x.resetsAt) }))
      .sort((p, q) => p.ts - q.ts);
    if (cur && known(cur.t) && known(cur.u) && cur.t >= b.start && cur.t <= b.end && (!pts.length || cur.t > pts.at(-1).ts)) pts.push({ ts: cur.t, used: cur.u, epoch: epochMinute(b.end) });
    const segs = [];
    let seg = [];
    for (const x of pts) {
      const prev = seg.at(-1);
      if (prev && (x.epoch !== prev.epoch || x.ts - prev.t > HIST.gapMs || x.used < prev.u)) {
        segs.push(seg);
        seg = [];
      }
      seg.push({ t: x.ts, u: x.used, epoch: x.epoch });
    }
    if (seg.length) segs.push(seg);
    return segs;
  }

  /** One series per lab/window: T3-cache samples first, the service's lab-usage samples only
   *  where T3 has none within 10 minutes. Both lists bounded. */
  function mergeSeries(t3, srv) {
    const ok = (x) => x && known(x.ts) && known(x.used);
    const a = (Array.isArray(t3) ? t3 : []).filter(ok).sort((p, q) => p.ts - q.ts);
    const out = a.slice();
    let i = 0;
    for (const x of (Array.isArray(srv) ? srv : []).filter(ok).sort((p, q) => p.ts - q.ts)) {
      while (i < a.length && a[i].ts < x.ts - HIST.everyMs) i++;
      if (!(i < a.length && Math.abs(a[i].ts - x.ts) < HIST.everyMs)) out.push(x);
    }
    return out.sort((p, q) => p.ts - q.ts).slice(-HIST.maxPerSeries);
  }

  /** D, the run-out strip. x = the long window from start to reset; y = % used (drawing clamped
   *  to 0–100); a lane below for the short window at its true time. */
  function dGeometry(v, samples, now, width, height, fableSamples) {
    const b = v?.lp?.bounds;
    if (!v?.hasData || !b || !(b.end > b.start)) return null;
    const laneH = v.short ? 9 : 0;
    const gap = v.short ? 5 : 0;
    const plotH = height - laneH - gap;
    const X = (t) => width * clamp((t - b.start) / (b.end - b.start), 0, 1);
    const Y = (u) => plotH * (1 - clamp(u, 0, 100) / 100);
    const fc = forecast(v, now);
    const cur = known(v.long.fetchedAt) && known(v.long.usedPct) ? { t: v.long.fetchedAt, u: v.long.usedPct } : null;
    const runs = seriesSegments(samples, b, cur);
    const segs = runs.map((seg) => seg.map((p) => [X(p.t), Y(p.u)]));
    // Before the first logged point: a straight guess from the epoch start, marked as an estimate,
    // only when that start is known and inside what the history could have seen.
    let estimate = null;
    const es = v.epochStart;
    if (known(es) && es >= now - HIST.keepMs) {
      const first = runs.flat().find((p) => p.t >= es && p.epoch === epochMinute(b.end));
      if (first && first.t - es > HIST.gapMs) estimate = [[X(es), Y(0)], [X(first.t), Y(first.u)]];
    }
    let proj = null;
    let cross = null;
    if (fc.anchor && (fc.state === "out" || fc.state === "lasts")) {
      const end = fc.state === "out" ? [X(fc.crossing), Y(100)] : [X(b.end), Y(fc.endUsed)];
      proj = [[X(fc.anchor.t), Y(fc.anchor.u)], end];
      if (fc.state === "out") cross = { x: X(fc.crossing), y: Y(100) };
    }
    let lane = null;
    const sb = v.short ? windowBounds(v.short) : null;
    if (sb && v.sp) {
      const x0 = X(Math.max(sb.start, b.start));
      const x1 = X(Math.min(sb.end, b.end));
      if (x1 > x0) lane = { x: x0, w: x1 - x0, hitX: Math.min(x0, (x0 + x1) / 2 - 4), hitW: Math.max(8, x1 - x0), fill: clamp(v.sp.used, 0, 100) / 100, amber: v.sp.pace === "ahead", blocked: v.blocked };
    }
    const out = { width, height, plotH, laneY: plotH + gap, laneH, pace: [[0, plotH], [width, 0]], segs, estimate, proj, cross, cur: cur ? [X(cur.t), Y(cur.u)] : null, lane, nowX: X(now), fc };
    const fb = v.fable?.pace?.bounds;
    if (v.fable && fb && fb.end > fb.start) {
      const fcur = known(v.fable.fetchedAt) && known(v.fable.used) ? { t: v.fable.fetchedAt, u: v.fable.used } : null;
      const fruns = seriesSegments(fableSamples, fb, fcur);
      out.fableSegs = fruns.map((seg) => seg.map((p) => [X(p.t), Y(p.u)]));
      out.fableEstimate = null;
      const es = v.fable.epochStart;
      if (known(es) && es >= now - HIST.keepMs) {
        const first = fruns.flat().find((p) => p.t >= es && p.epoch === epochMinute(fb.end));
        if (first && first.t - es > HIST.gapMs) out.fableEstimate = [[X(es), Y(0)], [X(first.t), Y(first.u)]];
      }
      out.fableCur = fcur ? [X(fcur.t), Y(fcur.u)] : null;
    }
    return out;
  }

  const HANDOVER_REQUEST =
    "Please hand this thread over to a fresh thread at the next clean boundary, in the same workspace. " +
    "If this thread has no handoff file, run `handover init` first. Update the file, run `handover finalize`, launch the new thread with the message it prints, " +
    "then run `handover start`. Tell me which thread to use when it's done.";

  const chainLabel = (chain) => (chain && known(chain.position) ? `Handover ${chain.position}` : null);

  // WCAG contrast of two [r,g,b] (0-255).
  function contrast(a, b) {
    const lum = ([r, g, bl]) => {
      const f = (c) => {
        c /= 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(bl);
    };
    const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
    return (x + 0.05) / (y + 0.05);
  }

  // ---------- burn-rate tells (rows in the sidebar) ----------

  /** data-thread-item="ENV:THREAD" -> {env, threadId}; compact rows' "true" (or anything else) -> null.
   *  Environment ids have no colon; thread ids may ("mcp:…", "thread:…:…"), so split at the first. */
  function parseThreadItem(v) {
    if (typeof v !== "string") return null;
    const i = v.indexOf(":");
    if (i <= 0) return null;
    const env = v.slice(0, i);
    const threadId = v.slice(i + 1);
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(env) || !threadId || threadId.length > 300) return null;
    return { env, threadId };
  }
  const BURN_TIERS = new Set(["burst", "building", "warm", "hot", "blazing"]);
  const BURN_NOTE = "Estimated API cost equivalent; not your subscription charge.";
  const money = (x) => (!known(x) ? "—" : x >= 10 ? `$${Math.round(x)}` : `$${x.toFixed(2)}`);
  /** What a sidebar row shows for one /burn entry (null = nothing). */
  function burnView(e) {
    if (!e || typeof e !== "object" || !BURN_TIERS.has(e.tier)) return null;
    const rate = known(e.rateUsdPerHour) ? Math.round(e.rateUsdPerHour) : null;
    const mins = known(e.hotForMin) ? Math.max(0, Math.round(e.hotForMin)) : null;
    const usual = known(e.usualUsdPerHour) ? ` Your usual is about ${money(e.usualUsdPerHour)}/h (your last 7 days, same model).` : "";
    if (e.tier === "burst") {
      const tip = e.recent
        ? `Recent burst: about ${money(e.burstUsd)} in 2 minutes. ${BURN_NOTE}`
        : e.provider === "grok"
          ? `Short burst: about ${money(e.burstUsd)} recorded in the last 2 minutes. ${BURN_NOTE}`
          : `Short burst: about ${money(e.burstUsd)} in the last 2 minutes. ${BURN_NOTE}`;
      return { tier: "burst", strip: null, ember: true, recent: Boolean(e.recent), chip: null, chipShort: null, tooltip: tip };
    }
    if (e.tier === "building") {
      return { tier: "building", strip: "thin", ember: true, recent: false, chip: null, chipShort: null, tooltip: `Running hot (building): about ${rate === null ? "—" : `$${rate}`} per hour for ${mins ?? "—"} minutes. ${BURN_NOTE}${usual}` };
    }
    return {
      tier: e.tier, strip: e.tier, ember: false, recent: false,
      chip: rate === null ? null : `🔥 $${rate}/h${mins === null ? "" : ` · ${mins} min`}`, chipShort: rate === null ? null : `$${rate}/h`,
      tooltip: `${e.tier === "blazing" ? "Blazing: b" : e.tier === "hot" ? "Hot: b" : "B"}urning about ${rate === null ? "—" : `$${rate}`} per hour for ${mins ?? "—"} minutes. ${BURN_NOTE}${usual}`,
    };
  }
  /** The rows to decorate: [{li, threadId, kind}] for this Mac's threads that have a tier. Card and
   *  slim rows carry their environment; a compact row (no environment) needs independent proof
   *  that it's local: the same thread on a local card/slim row, or the open local thread's route. */
  function burnTargets(lis, threads, localEnv, route) {
    const out = [];
    const local = new Set();
    const compact = [];
    if (!localEnv || !threads) return out;
    for (const li of lis) {
      const item = parseThreadItem(li.getAttribute("data-thread-item"));
      if (item) {
        if (normId(item.env) !== normId(localEnv)) continue;
        local.add(item.threadId);
        if (Object.hasOwn(threads, item.threadId)) out.push({ li, threadId: item.threadId, kind: (li.querySelector('[data-testid="sidebar-row-slim"]') || li.querySelector('[data-testid="sidebar-row-outline"]') || li.querySelector('[data-testid="sidebar-row-folder"]')) ? "slim" : "card" });
        continue;
      }
      const b = li.querySelector('[data-testid^="thread-row-"]');
      const id = b?.getAttribute("data-testid")?.slice("thread-row-".length);
      if (id) compact.push({ li, threadId: id, kind: "compact" });
    }
    const open = route?.kind === "thread" && normId(route.environmentId) === normId(localEnv) ? route.threadId : null;
    for (const c of compact) if (Object.hasOwn(threads, c.threadId) && (local.has(c.threadId) || c.threadId === open)) out.push(c);
    return out;
  }

  /** Pure helpers for "Needs you" row and header pills (Rules 2, 6, 7). */
  function needsTargets(lis, threads, localEnv, route) {
    const out = [];
    const local = new Set();
    const compact = [];
    if (!localEnv || !threads) return out;
    for (const li of lis) {
      const item = parseThreadItem(li.getAttribute("data-thread-item"));
      if (item) {
        if (normId(item.env) !== normId(localEnv)) continue;
        local.add(item.threadId);
        if (Object.hasOwn(threads, item.threadId)) out.push({ li, threadId: item.threadId });
        continue;
      }
      const b = li.querySelector('[data-testid^="thread-row-"]');
      const id = b?.getAttribute("data-testid")?.slice("thread-row-".length);
      if (id) compact.push({ li, threadId: id });
    }
    const open = route?.kind === "thread" && normId(route.environmentId) === normId(localEnv) ? route.threadId : null;
    for (const c of compact) if (Object.hasOwn(threads, c.threadId) && (local.has(c.threadId) || c.threadId === open)) out.push(c);
    return out;
  }
  const needsPillText = (n) => `Needs you · ${n}`;
  const needsAriaLabel = (n) => `Needs you, ${n} open item${n === 1 ? "" : "s"}`;
  const needsHeaderPillText = (n) => `${n} need${n === 1 ? "s" : ""} you`;
  const needsHeaderAriaSuffix = (n) => `, ${n} thread${n === 1 ? "" : "s"} need${n === 1 ? "s" : ""} you`;

  // ---------- reply footer: the team list and the Made so far list ----------
  // T3 renders <details> as its own collapsible (open state in React, attribute
  // data-markdown-details-open). Folding means clicking its summary button. The Made fold is the
  // collapsible right after the three-column verdict card whose summary carries itemprop=made;
  // the team fold is the collapsible after the card or after Made, without that hook. Nothing else
  // is clicked, and no attribute is set on T3's elements.
  const FOOTER_CARD = '.chat-markdown > hr:last-of-type + .chat-markdown-table-container:has([itemprop~="settle-yes"], [itemprop~="settle-no"]):has(thead th:nth-child(3))';
  const FOOTER_MADE_WRAP = FOOTER_CARD + ' + div:has(> [data-markdown-details] > [data-markdown-details-summary] [itemprop~="made"])';
  const FOOTER_MADE = FOOTER_MADE_WRAP + ' > [data-markdown-details]';
  const FOOTER_DETAILS = ':is(' + FOOTER_CARD + ', ' + FOOTER_MADE_WRAP + ') + div:has(> [data-markdown-details]):not(:has(> [data-markdown-details] > [data-markdown-details-summary] [itemprop~="made"])) > [data-markdown-details]';
  const footerControls = new WeakMap();
  let footerControlsActive = true; // Old direct listeners become inert on loader replacement.
  let suppressShelfCommit = false; // Declared before __T3X_TEST__ early-return so teardown-splice harnesses avoid TDZ.
  let needsTipEl = null;
  let needsTipOwner = null;
  const needsNodes = new Map(); // li -> { pill, threadId }
  let settleTipEl = null;
  let settleTipOwner = null;
  let settleTipShowTimer = 0;
  const settleNodes = new Map(); // li -> { lane, pill, act, threadId, state }
  const savingReadHolds = new Map(); // Keep may supersede a pending action.
  let readErrorToast = null;
  let pendingErrTimer = 0;
  const lastMsgNodes = new Map(); // li -> { el, threadId, sig, mode, pad, hasPos }
  // Capture before T3's delegated handlers: preventing activation keeps the panel mounted
  // and its summary focused. A closed list must still accept our restoration click.
  function footerControl(el, btn, mode) {
    let state = footerControls.get(btn);
    if (!state) {
      state = { mode };
      const guard = (event) => {
        if (!footerControlsActive || state.mode !== "always-show" || el.getAttribute("data-markdown-details-open") !== "true") return;
        if (event.type !== "click" && event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        event.stopImmediatePropagation();
      };
      for (const type of ["click", "keydown", "keyup"]) btn.addEventListener(type, guard, true);
      footerControls.set(btn, state);
    }
    state.mode = mode;
  }
  /** start-folded: fold each footer list once, the first time it's seen open (remembered in
   *  `seen`, a WeakSet), so Andy's own clicks are never undone. always-show: open any folded
   *  footer list on every pass, including saved settings and newly rendered replies. Returns how many it clicked. */
  function footerPass(root, mode, seen) {
    let clicks = 0;
    for (const el of root.querySelectorAll(FOOTER_DETAILS)) {
      const open = el.getAttribute("data-markdown-details-open") === "true";
      const btn = el.querySelector(":scope > [data-markdown-details-summary]");
      if (btn) footerControl(el, btn, mode);
      if (mode === "start-folded") {
        if (seen.has(el)) continue;
        seen.add(el);
        if (open && btn) {
          btn.click();
          clicks++;
        }
      } else if (mode === "always-show" && !open && btn) {
        btn.click();
        clicks++;
      }
    }
    return clicks;
  }

  // Session memory for the Made list. Keys are thread id + message id. Our own clicks are
  // untrusted, so they never land in `choices`. A missing timeline or thread id fails closed.
  // `held` marks a list we opened in which he then clicked a link: it stays ours (not a choice),
  // and only the width test is waived for it, so it still folds once a newer reply arrives.
  const madeSession = {
    choices: new Map(), auto: new Set(), held: new Set(), settling: new Set(), settleNode: new Map(),
    pendingEl: new WeakMap(), gesture: new WeakMap(), linkWired: new WeakSet(),
  };
  let madeBag = madeSession;
  const madeControls = new WeakMap();
  const MADE_SUMMARY = ":scope > [data-markdown-details-summary]";

  function madeOpen(el) {
    return el.getAttribute("data-markdown-details-open") === "true";
  }
  function madeSummary(el) {
    return el.querySelector ? el.querySelector(MADE_SUMMARY) : null;
  }
  /** The count only when the summary has a finished "Made so far · N:" (legacy) or
   *  "Made so far · N item(s) · [newest ]<day> <Mon>[ <YYYY>] · <h:mm AM/PM>" (v4).
   *  A half-written summary or an open content block with zero rendered table rows counts as unknown. */
  function madeCount(el) {
    const btn = madeSummary(el);
    const text = btn && btn.textContent != null ? String(btn.textContent) : "";
    const m = /Made so far\s*·\s*(\d+)(?:\s*:|\s+items?\s*·\s*(?:newest\s+)?\d{1,2}\s+[A-Z][a-z]{2}(?:\s+\d{4})?\s*·\s*\d{1,2}:\d{2}\s*[AP]M\b)/.exec(text);
    if (!m) return null;
    try {
      const content = el && el.querySelector ? el.querySelector("[data-markdown-details-content]") : null;
      if (content && content.querySelector && !content.querySelector("table tr")) return null;
    } catch {}
    return Number(m[1]);
  }
  function madeMessageId(el) {
    try {
      const row = el && el.closest ? el.closest('[data-message-role="assistant"]') : null;
      if (!row || row.getAttribute("data-message-role") !== "assistant") return null;
      const id = row.getAttribute("data-message-id");
      return id ? String(id) : null;
    } catch {
      return null;
    }
  }
  function madeThreadId(bag) {
    try {
      if (bag && typeof bag.threadIdOf === "function") {
        const id = bag.threadIdOf();
        return id ? String(id) : null;
      }
    } catch {
      return null;
    }
    return bag && bag.threadId ? String(bag.threadId) : null;
  }
  function madeKey(bag, el) {
    const threadId = madeThreadId(bag);
    const messageId = madeMessageId(el);
    return threadId && messageId ? threadId + "\0" + messageId : null;
  }
  function isTimelineRow(item) {
    return !!item && typeof item === "object" && typeof item.kind === "string" && Object.prototype.hasOwnProperty.call(item, "id");
  }
  /** Last assistant message in T3's timeline array. Messages without a footer still count. Null when there is none. */
  function newestAssistantId(data) {
    if (!Array.isArray(data)) return null;
    for (let i = data.length - 1; i >= 0; i--) {
      const item = data[i];
      const message = item && item.kind === "message" ? item.message : null;
      if (message && message.role === "assistant" && message.id != null && message.id !== "") return String(message.id);
    }
    return null;
  }
  /** Walk up from a rendered row's React fiber to the virtual list whose `data` is the whole timeline. */
  function timelineFromFiber(fiber, messageId) {
    let withAssistant = null;
    for (let f = fiber, hops = 0; f && hops < 400; f = f.return, hops++) {
      const props = f.memoizedProps;
      const data = props && props.data;
      if (!Array.isArray(data) || typeof props.keyExtractor !== "function") continue;
      if (!data.some(isTimelineRow)) continue;
      const sample = data.find(isTimelineRow);
      try {
        if (sample && props.keyExtractor(sample) !== sample.id) continue;
      } catch {
        continue;
      }
      if (messageId && data.some((item) => item && item.kind === "message" && item.message && String(item.message.id) === String(messageId))) return data;
      if (!withAssistant && data.some((item) => item && item.kind === "message" && item.message && item.message.role === "assistant")) withAssistant = data;
    }
    return messageId ? null : withAssistant;
  }
  function reactFiber(node) {
    if (!node || typeof node !== "object") return null;
    let names;
    try {
      names = Object.getOwnPropertyNames(node);
    } catch {
      return null;
    }
    const key = names.find((k) => k.startsWith("__reactFiber$"));
    if (!key) return null;
    try {
      return node[key];
    } catch {
      return null;
    }
  }
  /** The list's `data`, or null when no mounted row exposes it. Never the DOM order. */
  function readHostTimeline(root, fiberOf) {
    const find = fiberOf || reactFiber;
    const host = root && root.querySelector ? root.querySelector("[data-timeline-row-id], [data-timeline-root], [data-message-id]") : null;
    if (!host) return null;
    const fiber = find(host);
    if (!fiber) return null;
    let id = null;
    try {
      const row = host.closest ? host.closest("[data-message-id]") || host : host;
      id = row.getAttribute ? row.getAttribute("data-message-id") : null;
    } catch {
      id = null;
    }
    return timelineFromFiber(fiber, id || null);
  }
  function hostNewestId(root, fiberOf) {
    const data = readHostTimeline(root, fiberOf);
    return Array.isArray(data) ? newestAssistantId(data) : null;
  }
  /** True when the t3x-lane content box is at least 30rem. Null when the container can't be measured. */
  function laneIsWide(el, getStyle) {
    if (!el || typeof getStyle !== "function") return null;
    let node = el;
    for (let hops = 0; node && node.nodeType === 1 && hops < 40; hops++) {
      let cs;
      try {
        cs = getStyle(node) || {};
      } catch {
        return null;
      }
      const name = String(cs.containerName || "");
      if (name.split(/\s+/).includes("t3x-lane")) {
        const rem = parseFloat(cs.rem);
        const content = Number(cs.contentWidth);
        if (!Number.isFinite(rem) || rem <= 0 || !Number.isFinite(content)) return null;
        return content / rem >= 30;
      }
      node = node.parentElement || node.parent || null;
    }
    return null;
  }
  /** Confirmed only for the string the Mac app's bridge returns. A promise result is unwrapped by readMacPlatform. */
  function macAppOn(platform) {
    return platform === "darwin";
  }
  async function readMacPlatform(bridge) {
    try {
      const get = bridge && bridge.getClientPlatform;
      if (typeof get !== "function") return null;
      const value = get.call(bridge);
      return value && typeof value.then === "function" ? await value : value;
    } catch {
      return null;
    }
  }
  function madeToggleEvent(event) {
    if (!event) return false;
    if (event.type === "click") return true;
    if (event.type === "keydown" && event.key === "Enter") return true;
    if (event.type === "keyup" && (event.key === " " || event.key === "Spacebar")) return true;
    return false;
  }
  function madeActivation(event) {
    if (!event) return false;
    if (event.type !== "click" && event.type !== "keydown" && event.type !== "keyup") return false;
    return event.type === "click" || event.key === "Enter" || event.key === " " || event.key === "Spacebar";
  }
  function noteMadeToggle(el, event, bag) {
    if (!event || event.isTrusted !== true || !madeToggleEvent(event)) return;
    const key = madeKey(bag, el);
    if (!key) return;
    const open = madeOpen(el);
    const prev = bag.gesture.get(el);
    if (prev && prev.key === key && prev.open === open) return;
    bag.gesture.set(el, { key, open });
    bag.choices.set(key, open ? "closed" : "open");
    bag.settling.add(key);
    bag.settleNode.set(key, el);
    bag.auto.delete(key);
    if (bag.held) bag.held.delete(key);
    bag.pendingEl.delete(el);
  }
  /** Hold an auto-opened short list open after Andy interacts with an item (direct link click, Float button, or ⌥-click). */
  function holdMadeFromEl(el, bag) {
    if (!el || !bag) return false;
    const key = madeKey(bag, el);
    if (!key || !bag.auto || !bag.auto.has(key) || !madeOpen(el)) return false;
    bag.held = bag.held || new Set();
    bag.held.add(key);
    // He clicked inside the open list, so our open click has landed: retire it. Without this,
    // the same node redrawn closed before the next pass would never reopen. A fold-back still
    // in flight (false) stays recorded, so the next pass can't queue a second toggle.
    if (bag.pendingEl && bag.pendingEl.get(el) === true) bag.pendingEl.delete(el);
    return true;
  }
  /** A trusted click on a link in the list's rows. Only a list we opened ourselves is held;
   *  a list he opened or closed already has his choice, and that stays as it is. */
  function noteMadeLink(el, event, bag) {
    if (!event || event.isTrusted !== true || event.type !== "click") return;
    const target = event.target;
    const link = target && target.closest ? target.closest("a") : null;
    if (!link) return;
    try {
      if (el.contains && !el.contains(link)) return;
    } catch {
      return;
    }
    const btn = madeSummary(el);
    if (btn && btn.contains && btn.contains(link)) return;
    holdMadeFromEl(el, bag);
  }
  function madeControl(el, btn, mode) {
    let rec = madeControls.get(btn);
    if (!rec) {
      rec = { mode };
      const onSummary = (event) => {
        if (!footerControlsActive) return;
        if (rec.mode === "always-open" && madeOpen(el)) {
          if (!madeActivation(event)) return;
          event.preventDefault();
          event.stopImmediatePropagation();
          return;
        }
        noteMadeToggle(el, event, madeBag);
      };
      for (const type of ["click", "keydown", "keyup"]) btn.addEventListener(type, onSummary, true);
      madeControls.set(btn, rec);
    }
    rec.mode = mode;
    if (madeSession.linkWired.has(el)) return;
    if (el.addEventListener) {
      el.addEventListener("click", (event) => {
        if (!footerControlsActive) return;
        noteMadeLink(el, event, madeBag);
      }, true);
      madeSession.linkWired.add(el);
    }
  }
  function madeEligible(el, bag, count, key) {
    if (count === null || count > 5 || !key) return false;
    const messageId = key.slice(key.indexOf("\0") + 1);
    if (bag.newestId == null || messageId !== String(bag.newestId)) return false;
    if (bag.held && bag.held.has(key)) return true;
    let wide = null;
    try {
      wide = typeof bag.laneWide === "function" ? bag.laneWide(el) : bag.laneWide;
    } catch {
      wide = null;
    }
    return wide === true;
  }
  function madeClick(el, btn, bag, want) {
    if (!btn || madeCount(el) === null) return 0;
    if (bag.pendingEl.get(el) === want) return 0;
    btn.click();
    bag.pendingEl.set(el, want);
    return 1;
  }
  /** Open or fold Made lists. Returns how many summaries it clicked. hide is CSS only.
   *  A stored choice (except always-open and hide) wins. open-short opens five or fewer on the
   *  newest assistant reply in a lane of at least 30rem, and folds that opening back once when
   *  any of those stops holding; a held list (a link click in one we opened) skips the lane test.
   *  Never clicks while the count isn't a finished "· N:". */
  function madePass(root, mode, state) {
    const bag = state || madeSession;
    madeBag = bag;
    bag.choices = bag.choices || new Map();
    bag.auto = bag.auto || new Set();
    bag.held = bag.held || new Set();
    bag.settling = bag.settling || new Set();
    bag.settleNode = bag.settleNode || new Map();
    bag.pendingEl = bag.pendingEl || new WeakMap();
    bag.gesture = bag.gesture || new WeakMap();
    bag.threadId = madeThreadId(bag);
    let clicks = 0;
    for (const el of root.querySelectorAll(FOOTER_MADE)) {
      const btn = madeSummary(el);
      if (btn) madeControl(el, btn, mode);
      if (mode === "hide") continue;
      const open = madeOpen(el);
      const count = madeCount(el);
      const key = madeKey(bag, el);
      if (mode === "always-open") {
        if (open) bag.pendingEl.delete(el);
        else clicks += madeClick(el, btn, bag, true);
        continue;
      }
      if (key && bag.choices.has(key)) {
        const want = bag.choices.get(key) === "open";
        if (open === want) {
          bag.settling.delete(key);
          bag.settleNode.delete(key);
          bag.pendingEl.delete(el);
          continue;
        }
        if (bag.settling.has(key) && bag.settleNode.get(key) === el) continue;
        const restored = madeClick(el, btn, bag, want);
        clicks += restored;
        if (restored) bag.settling.delete(key);
        continue;
      }
      if (mode !== "open-short" || !key) continue;
      const eligible = madeEligible(el, bag, count, key);
      if (bag.auto.has(key)) {
        if (open) {
          // One click. pendingEl stops a second click while the attribute is still open.
          if (!eligible) clicks += madeClick(el, btn, bag, false);
          // Our open has landed: retire it. A fold-back still in flight (false) stays recorded
          // even when the list qualifies again, so nothing can queue a second toggle beside it;
          // once it lands, the closed fold opens again below if it still qualifies.
          else if (bag.pendingEl.get(el) === true) bag.pendingEl.delete(el);
          continue;
        }
        // Keep the flag while our own open click has not landed.
        if (bag.pendingEl.get(el) === true) continue;
        // A closed fold with no in-flight open is no longer one we opened (our fold-back landed,
        // or T3 redrew it closed). If it still qualifies, it opens again below, in this pass.
        bag.pendingEl.delete(el);
        bag.auto.delete(key);
      }
      if (eligible && !open) {
        const opened = madeClick(el, btn, bag, true);
        clicks += opened;
        if (opened) bag.auto.add(key);
      }
    }
    return clicks;
  }

  // ---------- Made so far v4 enhancements: hostname tailnet fallback, By day grouping, Floating mini-viewer ----------

  const MADE_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const MADE_DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  /** True only when href parses to an http(s) URL whose hostname ends in .ts.net (never matches path/query substrings). */
  function isTailnetUrl(href, baseHref) {
    if (!href || typeof href !== "string") return false;
    try {
      const u = new URL(href, baseHref || "http://localhost/");
      return (u.protocol === "http:" || u.protocol === "https:") && u.hostname.toLowerCase().endsWith(".ts.net");
    } catch {
      return false;
    }
  }
  /** Parse an ISO datetime into local-day heading + clock string, or null when invalid. */
  function dayHeadingFor(isoDatetime, nowDate) {
    if (!isoDatetime || typeof isoDatetime !== "string") return null;
    const d = new Date(isoDatetime);
    if (!Number.isFinite(d.getTime())) return null;
    const now = nowDate instanceof Date ? nowDate : new Date();
    const y = d.getFullYear(), m = d.getMonth(), day = d.getDate();
    const key = `${y}-${String(m + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    const today0 = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const row0 = new Date(y, m, day).getTime();
    const diffDays = Math.round((today0 - row0) / 86400000);
    const shortDate = `${day} ${MADE_MONTHS[m]}${y !== now.getFullYear() ? ` ${y}` : ""}`;
    let label;
    if (diffDays === 0) label = `Today · ${shortDate}`;
    else if (diffDays === 1) label = `Yesterday · ${shortDate}`;
    else if (diffDays > 1 && diffDays < 7 && y === now.getFullYear()) label = `${MADE_DAYS[d.getDay()]} · ${shortDate}`;
    else label = shortDate;
    const hh = d.getHours(), mm = d.getMinutes();
    const clock = `${hh % 12 || 12}:${String(mm).padStart(2, "0")} ${hh >= 12 ? "PM" : "AM"}`;
    return { key, label, clock };
  }
  /** Pure zero-overlap position for the shared body-level Float overlay (viewport coords).
   *  Modes: narrow-band1 (phone <30rem), desktop-inline, desktop-col3-below, desktop-outside-right, desktop-col3-above. */
  function computeFloatPos(rowRect, cellRect, col3Rect, whenRect, lastRect, btnW, btnH, narrow, extraRight, vw, vh, prevWhenRect) {
    const clampX = (x) => Math.max(4, Math.min(x, Math.max(4, (vw || 9999) - btnW - 4)));
    const clampY = (y) => Math.max(4, Math.min(y, Math.max(4, (vh || 9999) - btnH - 4)));
    if (narrow) {
      const left = clampX((rowRect.left || 0) + 74);
      const top = clampY((rowRect.top || 0) + 6);
      return { left: Math.round(left), top: Math.round(top), mode: "narrow-band1" };
    }
    const idealLeft = (lastRect.right || 0) + 8 + (extraRight || 0);
    const maxInlineRight = (cellRect.right || 0) - 4;
    if (idealLeft + btnW <= maxInlineRight) {
      const top = (lastRect.top || 0) + ((lastRect.height || btnH) - btnH) / 2;
      return { left: Math.round(clampX(idealLeft)), top: Math.round(clampY(top)), mode: "desktop-inline" };
    }
    const fbLeft = clampX((col3Rect.right || rowRect.right || 0) - btnW - 6);
    const whenBottom = whenRect ? whenRect.bottom : (rowRect.top + 20);
    const fitsBelowInsideRow = (whenBottom + 3 + btnH) <= ((rowRect.bottom || 0) - 1);
    if (fitsBelowInsideRow) {
      return { left: Math.round(fbLeft), top: Math.round(clampY(whenBottom + 3)), mode: "desktop-col3-below" };
    }
    // For short 1-line full-width rows, prefer the margin right of the table so adjacent rows' timestamps are never covered.
    const outsideRight = (rowRect.right || 0) + 6;
    if (outsideRight + btnW <= (vw || 9999) - 4) {
      const midTop = (rowRect.top || 0) + (((rowRect.bottom || 0) - (rowRect.top || 0) - btnH) / 2);
      return { left: Math.round(outsideRight), top: Math.round(clampY(midTop)), mode: "desktop-outside-right" };
    }
    const fbTopAbove = clampY((rowRect.top || 0) - btnH - 2);
    let aboveLeft = fbLeft;
    for (const obstacle of [prevWhenRect, whenRect]) {
      if (!obstacle) continue;
      const hitY = fbTopAbove < (obstacle.bottom || 0) && (fbTopAbove + btnH) > (obstacle.top || 0);
      const hitX = aboveLeft < (obstacle.right || 0) && (aboveLeft + btnW) > (obstacle.left || 0);
      if (hitX && hitY) {
        const shifted = (obstacle.left || 0) - btnW - 6;
        if (shifted >= 4) aboveLeft = clampX(shifted);
      }
    }
    return { left: Math.round(aboveLeft), top: Math.round(fbTopAbove), mode: "desktop-col3-above" };
  }
  /** Shape checks for T3's Zustand preview stores (never depend on minified export names). */
  function isMiniPlayerStore(x) {
    if (!x || typeof x.getState !== "function") return false;
    try {
      const s = x.getState();
      return Boolean(s && typeof s === "object" && s.byThreadKey && typeof s.byThreadKey === "object"
        && typeof s.open === "function" && typeof s.close === "function"
        && typeof s.move === "function" && typeof s.resize === "function");
    } catch {
      return false;
    }
  }
  function isRightPanelStore(x) {
    if (!x || typeof x.getState !== "function") return false;
    try {
      const s = x.getState();
      return Boolean(s && typeof s === "object" && s.byThreadKey && typeof s.byThreadKey === "object"
        && typeof s.openBrowser === "function" && typeof s.close === "function"
        && typeof s.toggle === "function");
    } catch {
      return false;
    }
  }
  function isBrowserSurfaceStore(x) {
    if (!x || typeof x.getState !== "function" || typeof x.subscribe !== "function") return false;
    try {
      const s = x.getState();
      return Boolean(s && typeof s === "object" && s.byTabId && typeof s.byTabId === "object"
        && typeof s.claim === "function" && typeof s.present === "function"
        && typeof s.presentContent === "function" && typeof s.release === "function");
    } catch {
      return false;
    }
  }
  const MINI_STORE_ASSET_RE = /\/assets\/previewMiniPlayerStore-[^/?#]+\.js$/;
  const RIGHT_STORE_ASSET_RE = /\/assets\/rightPanelStore-[^/?#]+\.js$/;
  const MAIN_STORE_ASSET_RE = /\/assets\/main-[^/?#]+\.js$/;
  /** Restrict dynamic store imports strictly to trusted same-origin host asset URLs (never foreign origins). */
  function isTrustedAppAsset(candidateUrl, baseHref, pathRe) {
    if (!candidateUrl || typeof candidateUrl !== "string") return false;
    try {
      const app = new URL(baseHref || "http://localhost/");
      const parsed = new URL(candidateUrl, app.href);
      if (!pathRe.test(parsed.pathname)) return false;
      if (app.origin && app.origin !== "null") return parsed.origin === app.origin;
      if (parsed.protocol !== app.protocol || parsed.host !== app.host) return false;
      const appDir = app.pathname.replace(/[^/]*$/, "");
      return parsed.pathname.startsWith(appDir);
    } catch {
      return false;
    }
  }
  /** Discover T3's live previewMiniPlayerStore, rightPanelStore, and main browserSurfaceStore via same-origin Vite ESM URLs + shape checks. */
  async function findMiniPlayerStores(opts = {}) {
    if (opts.stores && (isMiniPlayerStore(opts.stores.miniPlayerStore) || isRightPanelStore(opts.stores.rightPanelStore) || isBrowserSurfaceStore(opts.stores.browserSurfaceStore))) {
      return {
        miniPlayerStore: isMiniPlayerStore(opts.stores.miniPlayerStore) ? opts.stores.miniPlayerStore : null,
        rightPanelStore: isRightPanelStore(opts.stores.rightPanelStore) ? opts.stores.rightPanelStore : null,
        browserSurfaceStore: isBrowserSurfaceStore(opts.stores.browserSurfaceStore) ? opts.stores.browserSurfaceStore : null,
      };
    }
    const base = opts.baseHref || (typeof location !== "undefined" ? location.href : "http://localhost/");
    const urls = [];
    if (Array.isArray(opts.resourceUrls)) {
      urls.push(...opts.resourceUrls);
    } else if (typeof performance !== "undefined" && typeof performance.getEntriesByType === "function") {
      try {
        for (const e of performance.getEntriesByType("resource")) {
          if (e && typeof e.name === "string") urls.push(e.name);
        }
      } catch {}
    }
    const doc = opts.doc || (typeof document !== "undefined" ? document : null);
    if (doc && doc.querySelectorAll) {
      for (const el of doc.querySelectorAll('link[rel="modulepreload"][href], script[type="module"][src]')) {
        const raw = el.getAttribute("href") || el.getAttribute("src") || "";
        if (!raw) continue;
        try { urls.push(new URL(raw, base).href); } catch {}
      }
    }
    const miniCandidate = opts.miniPlayerUrl && isTrustedAppAsset(opts.miniPlayerUrl, base, MINI_STORE_ASSET_RE)
      ? opts.miniPlayerUrl
      : urls.find((u) => isTrustedAppAsset(u, base, MINI_STORE_ASSET_RE)) || null;
    const rightCandidate = opts.rightPanelUrl && isTrustedAppAsset(opts.rightPanelUrl, base, RIGHT_STORE_ASSET_RE)
      ? opts.rightPanelUrl
      : urls.find((u) => isTrustedAppAsset(u, base, RIGHT_STORE_ASSET_RE)) || null;
    const mainCandidate = opts.mainAssetUrl && isTrustedAppAsset(opts.mainAssetUrl, base, MAIN_STORE_ASSET_RE)
      ? opts.mainAssetUrl
      : urls.find((u) => isTrustedAppAsset(u, base, MAIN_STORE_ASSET_RE)) || null;
    const load = typeof opts.importModule === "function" ? opts.importModule : (u) => import(u);
    const pick = (mod, check) => {
      if (!mod || typeof mod !== "object") return null;
      for (const v of Object.values(mod)) if (check(v)) return v;
      return null;
    };
    let miniPlayerStore = null, rightPanelStore = null, browserSurfaceStore = null;
    if (miniCandidate) {
      try { miniPlayerStore = pick(await load(miniCandidate), isMiniPlayerStore); } catch {}
    }
    if (rightCandidate) {
      try { rightPanelStore = pick(await load(rightCandidate), isRightPanelStore); } catch {}
    }
    if (mainCandidate) {
      try { browserSurfaceStore = pick(await load(mainCandidate), isBrowserSurfaceStore); } catch {}
    }
    return { miniPlayerStore, rightPanelStore, browserSurfaceStore };
  }
  /** True once T3's docked PreviewPanel has presented a live non-zero rect AND measured content for the latest
   *  serverEpoch of exact (threadRef, tabId). Rejects released (owner===null), already-fitted floating surfaces,
   *  and stale serverEpoch entries whenever a newer epoch or updatedAt exists for that environment/tab. */
  function hasMeasuredBrowserSurface(surfaceStore, threadRef, tabId, expectedEpoch) {
    if (!isBrowserSurfaceStore(surfaceStore) || !threadRef || !threadRef.threadId || !tabId) return false;
    try {
      const by = surfaceStore.getState().byTabId;
      if (!by || typeof by !== "object") return false;
      const wantEnv = threadRef.environmentId ? String(threadRef.environmentId) : "";
      const wantTid = String(threadRef.threadId);
      const wantTab = String(tabId);
      let maxNumericEnvEpoch = null;
      const matches = [];
      for (const [k, rec] of Object.entries(by)) {
        if (!rec || typeof rec !== "object") continue;
        if (k === wantTab) {
          if (!wantEnv) matches.push({ epoch: null, updatedAt: Number(rec.updatedAt) || 0, rec });
          continue;
        }
        let parsed;
        try { parsed = JSON.parse(k); } catch { continue; }
        if (!Array.isArray(parsed) || parsed.length < 4) continue;
        if (String(parsed[0] || "") !== wantEnv) continue;
        const ep = parsed[2];
        if (typeof ep === "number" && Number.isFinite(ep)) {
          if (maxNumericEnvEpoch === null || ep > maxNumericEnvEpoch) maxNumericEnvEpoch = ep;
        }
        if (String(parsed[1] || "") === wantTid && String(parsed[3] || "") === wantTab) {
          matches.push({ epoch: ep, updatedAt: Number(rec.updatedAt) || 0, rec });
        }
      }
      if (!matches.length) return false;
      const isNumEp = (e) => typeof e === "number" && Number.isFinite(e);
      const isLiveMeasured = (rec) => Boolean(
        rec && rec.owner !== null && rec.fitSourceContent !== true
        && rec.visible && rec.rect && rec.rect.width > 0 && rec.rect.height > 0
        && rec.content && rec.content.width > 0 && rec.content.height > 0,
      );
      if (expectedEpoch !== undefined && expectedEpoch !== null) {
        if (maxNumericEnvEpoch !== null && (!isNumEp(expectedEpoch) || expectedEpoch < maxNumericEnvEpoch)) return false;
        const exact = matches.filter((m) => m.epoch === expectedEpoch);
        if (!exact.length) return false;
        const maxAt = exact.reduce((hi, m) => (m.updatedAt > hi ? m.updatedAt : hi), -Infinity);
        // Fail closed across any same-timestamp ties so order of insertion can never flip the verdict.
        return exact.filter((m) => m.updatedAt === maxAt).every((m) => isLiveMeasured(m.rec));
      }
      // Strict transitive lexicographic order: (hasNumericEpoch, numericEpoch, updatedAt) — invariant to key order.
      matches.sort((a, b) => {
        const at = isNumEp(a.epoch) ? 1 : 0;
        const bt = isNumEp(b.epoch) ? 1 : 0;
        if (at !== bt) return bt - at;
        if (at === 1 && a.epoch !== b.epoch) return b.epoch - a.epoch;
        return b.updatedAt - a.updatedAt;
      });
      const best = matches[0];
      if (!best) return false;
      const bestTier = isNumEp(best.epoch) ? 1 : 0;
      if (maxNumericEnvEpoch !== null && (bestTier === 0 || best.epoch < maxNumericEnvEpoch)) return false;
      // Fail closed across any tied top entries (same tier, epoch, and updatedAt).
      const topTied = matches.filter((m) => (isNumEp(m.epoch) ? 1 : 0) === bestTier && (bestTier === 0 || m.epoch === best.epoch) && m.updatedAt === best.updatedAt);
      return topTied.every((m) => isLiveMeasured(m.rec));
    } catch {}
    return false;
  }
  function isAlreadyFloatingTab(miniPlayerStore, threadRef, tabId) {
    if (!isMiniPlayerStore(miniPlayerStore) || !threadRef || !threadRef.threadId || !tabId) return false;
    try {
      const by = miniPlayerStore.getState().byThreadKey;
      if (!by || typeof by !== "object") return false;
      const tid = String(threadRef.threadId);
      const env = threadRef.environmentId ? String(threadRef.environmentId) : "";
      const entry = env ? (by[`${env}:${tid}`] || null) : (by[tid] || null);
      return Boolean(entry && entry.source && entry.source.kind === "browser" && entry.source.tabId === tabId);
    } catch {
      return false;
    }
  }
  /** Read the active open browser preview tabId written by T3's openBrowser(threadRef, tabId) into rightPanelStore.
   *  Requires an exact environmentId:threadId key whenever environmentId is present (never crosses environments). */
  function activeBrowserTabIdFromRightPanel(rightPanelStore, threadRef) {
    if (!isRightPanelStore(rightPanelStore) || !threadRef || !threadRef.threadId) return null;
    try {
      const by = rightPanelStore.getState().byThreadKey;
      if (!by || typeof by !== "object") return null;
      const tid = String(threadRef.threadId);
      const env = threadRef.environmentId ? String(threadRef.environmentId) : "";
      const entry = env ? (by[`${env}:${tid}`] || null) : (by[tid] || null);
      if (!entry || !entry.isOpen) return null;
      const activeId = typeof entry.activeSurfaceId === "string" ? entry.activeSurfaceId : "";
      if (Array.isArray(entry.surfaces)) {
        const surf = entry.surfaces.find((s) => s && s.id === activeId);
        if (surf && surf.kind === "preview" && typeof surf.resourceId === "string" && surf.resourceId) return surf.resourceId;
      }
      if (activeId.startsWith("browser:") && activeId !== "browser:new") return activeId.slice("browser:".length);
    } catch {}
    return null;
  }
  /** Store-first Float: idempotently opens (threadRef, { kind: "browser", tabId }) in previewMiniPlayerStore
   *  and closes the docked right panel via rightPanelStore.close(threadRef). */
  function tryFloatViaStores(stores, threadRef, tabId) {
    if (!stores || !isMiniPlayerStore(stores.miniPlayerStore) || !threadRef || !tabId) return false;
    try {
      stores.miniPlayerStore.getState().open(threadRef, { kind: "browser", tabId });
      if (isRightPanelStore(stores.rightPanelStore)) {
        try { stores.rightPanelStore.getState().close(threadRef); } catch {}
      }
      return true;
    } catch {
      return false;
    }
  }
  /** Walk React fibers by shape (never minified names) to locate ChatMarkdown preview context & optional file-link chip props. */
  function findMarkdownPreviewCtx(node, fiberOf) {
    const find = fiberOf || reactFiber;
    let ctx = null, chip = null;
    for (let cur = node, depth = 0; cur && depth < 8; cur = cur.parentElement, depth++) {
      const start = find(cur);
      if (!start) continue;
      for (let f = start, hops = 0; f && hops < 250; f = f.return, hops++) {
        const p = f.memoizedProps;
        if (!p || typeof p !== "object") continue;
        if (!chip && (typeof p.onOpenInBrowser === "function" || typeof p.onOpenMedia === "function")) {
          chip = { onOpenInBrowser: p.onOpenInBrowser, onOpenMedia: p.onOpenMedia, targetPath: p.targetPath, threadRef: p.threadRef };
        }
        const v = p.value;
        if (!ctx && v && typeof v === "object" && typeof v.openExternalLinkInPreview === "function" && v.threadRef && typeof v.threadRef.threadId === "string") {
          ctx = v;
        }
        if (ctx && chip) break;
      }
      if (ctx) break;
    }
    return { ctx, chip };
  }
  /** Resolve how an anchor can open in T3's floating browser mini-viewer (or native media lightbox), or null when unsupported. */
  function resolvePreviewTarget(anchor, fiberOf, baseHref) {
    if (!anchor || anchor.nodeType !== 1) return null;
    const rawHref = anchor.getAttribute ? (anchor.getAttribute("href") || "") : "";
    const { ctx, chip } = findMarkdownPreviewCtx(anchor, fiberOf);
    const canPreview = Boolean(ctx && typeof ctx.openExternalLinkInPreview === "function" && ctx.canOperatePreview !== false);
    const threadRef = (chip && chip.threadRef) || (ctx && ctx.threadRef) || null;
    if (/^https?:\/\//i.test(rawHref)) {
      if (!canPreview) return null;
      return { kind: "external", url: rawHref, threadRef, open: () => ctx.openExternalLinkInPreview(rawHref) };
    }
    if (chip && typeof chip.onOpenInBrowser === "function") {
      if (!ctx || ctx.canOperatePreview === false) return null;
      return { kind: "file-browser", path: chip.targetPath || rawHref, threadRef, open: () => chip.onOpenInBrowser() };
    }
    if (chip && typeof chip.onOpenMedia === "function") {
      return { kind: "media-lightbox", path: chip.targetPath || rawHref, threadRef, open: () => chip.onOpenMedia() };
    }
    // Local audio/media row in Made so far with a trailing [phone] Tailscale mirror link: float that mirror!
    const tr = anchor.closest ? anchor.closest("tr") : null;
    if (tr && canPreview) {
      const descLink = tr.querySelector ? tr.querySelector('[itemprop="made-desc"] a[href]') : null;
      const mirrorHref = descLink && descLink.getAttribute ? descLink.getAttribute("href") : "";
      if (mirrorHref && isTailnetUrl(mirrorHref, baseHref)) {
        return { kind: "external", url: mirrorHref, threadRef, open: () => ctx.openExternalLinkInPreview(mirrorHref) };
      }
    }
    return null;
  }
  function sameThreadRef(a, b) {
    if (!a || !b) return false;
    if (String(a.threadId || "") !== String(b.threadId || "")) return false;
    const ea = a.environmentId ? String(a.environmentId) : "";
    const eb = b.environmentId ? String(b.environmentId) : "";
    if (ea || eb) return ea === eb;
    return true;
  }
  function reactProps(node) {
    if (!node || typeof node !== "object") return null;
    try {
      for (const k of Object.keys(node)) {
        if (k.startsWith("__reactProps$")) return node[k];
      }
    } catch {}
    return null;
  }
  /** Enumerate committed PreviewPanel toolbar buttons owned by exact threadRef.
   *  Requires threadRef and tabId on the SAME nearest owning preview fiber (matching Nightly's PreviewPanel props),
   *  rejects conflicting child tabIds, and dispatches through the committed button (__reactProps$.onClick / btn.click). */
  function listPreviewPanelFloatActions(doc, threadRef, tabId, fiberOf) {
    if (!doc || !doc.querySelectorAll || !threadRef) return [];
    const find = fiberOf || reactFiber;
    const buttons = doc.querySelectorAll('button[aria-label="Float preview over chat"], button[aria-label="Close floating preview"]');
    const out = [];
    for (const btn of buttons) {
      if (!btn || btn.isConnected === false) continue;
      const start = find(btn);
      if (!start) continue;
      const domPipOn = btn.getAttribute("aria-label") === "Close floating preview" || btn.getAttribute("aria-pressed") === "true";
      let ownerThreadRef = null, ownerTabId = null, fiberPipOn = false;
      const seenTabIds = new Set();
      for (let f = start, hops = 0; f && hops < 80; f = f.return, hops++) {
        const p = f.memoizedProps;
        if (!p || typeof p !== "object") continue;
        if (typeof p.onPictureInPicture === "function" && p.pictureInPicture === true) fiberPipOn = true;
        const fThread = p.threadRef && typeof p.threadRef === "object" && typeof p.threadRef.threadId === "string" ? p.threadRef : null;
        if (fThread) {
          // Stop at the nearest owning preview fiber: threadRef and tabId must belong to this exact instance.
          ownerThreadRef = fThread;
          ownerTabId = typeof p.tabId === "string" && p.tabId ? p.tabId : null;
          if (typeof p.activeTabId === "string" && p.activeTabId) seenTabIds.add(p.activeTabId);
          break;
        }
        if (typeof p.tabId === "string" && p.tabId) seenTabIds.add(p.tabId);
        if (typeof p.activeTabId === "string" && p.activeTabId) seenTabIds.add(p.activeTabId);
      }
      if (!ownerThreadRef || !sameThreadRef(ownerThreadRef, threadRef)) continue;
      let tabConflict = false;
      for (const sid of seenTabIds) if (sid !== ownerTabId) { tabConflict = true; break; }
      if (!ownerTabId || tabConflict) continue;
      if (tabId && ownerTabId !== tabId) continue;
      const disabled = Boolean(btn.disabled) || btn.getAttribute("aria-disabled") === "true";
      out.push({
        btn,
        tabId: ownerTabId,
        alreadyFloating: domPipOn || fiberPipOn,
        disabled,
        invoke: () => {
          const rp = reactProps(btn);
          if (rp && typeof rp.onClick === "function") return rp.onClick();
          if (typeof btn.click === "function") return btn.click();
          return undefined;
        },
      });
    }
    return out;
  }
  /** Inspect committed PreviewPanel toolbar buttons by fiber shape to find the exact float action for (threadRef, tabId).
   *  When tabId is null (e.g. Nightly Success with value: undefined & undiscoverable rightPanelStore), recovers a unique
   *  newly-committed preview for exact threadRef and fails closed when a pre-open snapshot has zero fresh matches. */
  function findPreviewPanelFloatAction(doc, threadRef, tabId, fiberOf, prevSnapshot) {
    const matches = listPreviewPanelFloatActions(doc, threadRef, tabId || null, fiberOf);
    if (!matches.length) return null;
    if (tabId) return matches.length === 1 ? matches[0] : null;
    if (prevSnapshot && prevSnapshot.size > 0) {
      const fresh = matches.filter((m) => !prevSnapshot.has(m.tabId ? `tab:${m.tabId}` : m.btn));
      return fresh.length === 1 ? fresh[0] : null;
    }
    return matches.length === 1 ? matches[0] : null;
  }
  const madeDayCache = new WeakMap(); // table -> { sig, rows, dividers }
  /** Enhance open v4 Made so far tables: hostname-parsed data-t3x-tailnet fallback & optional By day divider rows. */
  function enhanceMadeLists(root, opts = {}) {
    if (!root || !root.querySelectorAll) return;
    const groupMode = opts.group === "day" ? "day" : "flat";
    const baseHref = opts.baseHref || (typeof location !== "undefined" ? location.href : "http://localhost/");
    const nowDate = opts.now instanceof Date ? opts.now : new Date();
    const ownAttr = opts.ownAttr || "data-t3x";
    let folds;
    try {
      folds = root.querySelectorAll(FOOTER_MADE);
    } catch {
      return;
    }
    for (const fold of folds) {
      const tables = fold.querySelectorAll ? fold.querySelectorAll('table:has([itemprop~="made-pill"])') : [];
      for (const tbl of tables) {
        // 1. Hostname-parsed .ts.net fallback on primary col-2 links only (never nested [itemprop="made-desc"] a)
        for (const a of tbl.querySelectorAll(':is(th, td):nth-child(2) > a')) {
          const href = a.getAttribute("href") || "";
          const next = a.nextElementSibling;
          const hasExplicit = Boolean(next && (next.getAttribute("itemprop") || "").split(/\s+/).includes("made-tailnet"));
          if (!hasExplicit && isTailnetUrl(href, baseHref)) a.setAttribute("data-t3x-tailnet", "1");
          else a.removeAttribute("data-t3x-tailnet");
        }
        // 2. Optional By day grouping (inserted rows marked with ownAttr="made-day" for clean teardown/Flat restore)
        const doc = tbl.ownerDocument || (typeof document !== "undefined" ? document : null);
        if (groupMode !== "day") {
          for (const hdr of tbl.querySelectorAll(`tr[${ownAttr}="made-day"]`)) hdr.remove();
          for (const w of tbl.querySelectorAll('[itemprop="made-when"][data-t3x-clock]')) {
            w.removeAttribute("data-t3x-clock");
            if (w.getAttribute("data-t3x-title") === "1") { w.removeAttribute("title"); w.removeAttribute("data-t3x-title"); }
          }
          madeDayCache.delete(tbl);
          continue;
        }
        const itemRows = [...tbl.querySelectorAll("thead > tr, tbody > tr")].filter((tr) => !tr.classList.contains("t3x-made-day"));
        const dayKeyToday = `${nowDate.getFullYear()}-${nowDate.getMonth()}-${nowDate.getDate()}`;
        const sig = dayKeyToday + "|" + itemRows.map((tr) => tr.querySelector('[itemprop="made-when"]')?.getAttribute("datetime") || "").join(",");
        const cached = madeDayCache.get(tbl);
        const cacheValid = Boolean(
          cached &&
          cached.sig === sig &&
          cached.rows.length === itemRows.length &&
          cached.rows.every((r, i) => r === itemRows[i]) &&
          cached.dividers.every((d) => d.hdr.isConnected && d.hdr.nextElementSibling === d.beforeRow) &&
          itemRows.every((tr) => {
            const w = tr.querySelector('[itemprop="made-when"]');
            return !w || !dayHeadingFor(w.getAttribute("datetime") || "", nowDate) || w.hasAttribute("data-t3x-clock");
          }),
        );
        if (cacheValid) continue;
        for (const hdr of tbl.querySelectorAll(`tr[${ownAttr}="made-day"]`)) hdr.remove();
        let lastKey = null;
        const dividers = [];
        for (const tr of itemRows) {
          const when = tr.querySelector('[itemprop="made-when"]');
          const info = dayHeadingFor(when?.getAttribute("datetime") || "", nowDate);
          if (!info) continue;
          when.setAttribute("data-t3x-clock", info.clock);
          if (!when.hasAttribute("title")) {
            when.setAttribute("title", (when.textContent || "").trim());
            when.setAttribute("data-t3x-title", "1");
          }
          if (info.key !== lastKey && doc) {
            lastKey = info.key;
            const hdr = doc.createElement("tr");
            hdr.className = "t3x-made-day";
            hdr.setAttribute(ownAttr, "made-day");
            const cell = doc.createElement(tr.parentElement && tr.parentElement.tagName === "THEAD" ? "th" : "td");
            cell.colSpan = 3;
            cell.textContent = info.label;
            hdr.append(cell);
            tr.before(hdr);
            dividers.push({ hdr, beforeRow: tr });
          }
        }
        madeDayCache.set(tbl, { sig, rows: itemRows, dividers });
      }
    }
  }

  /** Positive opt-in classifier for footer folds and closing <sub> lines (sets data-t3x-footer-managed="1" on
   *  <html> so CSS never defaults an unmarked fold or mixed-prose subscript to the Footer font, even on first paint
   *  under arbitrary DOM/class/attribute mutations). Walks the exact DOM sibling chain from each verdict card and
   *  stops at any intervening non-whitespace text node (which CSS + would otherwise skip):
   *  (1) Stamps data-t3x-footer-made-fold="1" ONLY on a Made so far fold directly after the verdict card.
   *  (2) Stamps data-t3x-footer-team-fold="1" ONLY on a non-Made fold directly after the verdict card or verified
   *      Made so far fold whose summary is "Team" or "Team · …".
   *  (3) Stamps data-t3x-footer-sub="1" ONLY on a closing bare <sub> or <p> holding a single <sub> (plus optional
   *      trailing <br> hard breaks) directly after the footer (0, 1, or 2 verified folds) with no non-whitespace
   *      intervening or sibling text. */
  const FOOTER_MADE_FOLD = 'div:has(> [data-markdown-details] > [data-markdown-details-summary] [itemprop~="made"])';
  const FOOTER_TEAM_FOLD = 'div:has(> [data-markdown-details]):not(:has(> [data-markdown-details] > [data-markdown-details-summary] [itemprop~="made"]))';
  const FOOTER_BLOCK_TAGS = /^(?:ADDRESS|ARTICLE|ASIDE|BLOCKQUOTE|DD|DETAILS|DIALOG|DIV|DL|DT|FIELDSET|FIGCAPTION|FIGURE|FOOTER|FORM|H[1-6]|HEADER|HGROUP|HR|LI|MAIN|MENU|NAV|OL|P|PRE|SEARCH|SECTION|TABLE|UL)$/i;
  function isFooterBlockEl(el) {
    if (FOOTER_BLOCK_TAGS.test(el.tagName || "")) return true;
    const view = el.ownerDocument?.defaultView;
    if (!view?.getComputedStyle || !el.isConnected) return false;
    return /^(?:block|flex|grid|table|list-item|flow-root)$/i.test(view.getComputedStyle(el).display || "");
  }
  function hasLeadingText(el) {
    for (let n = el.previousSibling; n && n.nodeType !== 1; n = n.previousSibling) {
      if (n.nodeType === 3 && /\S/.test(n.nodeValue || "")) return true;
    }
    return false;
  }
  function bareSubHasText(sub) {
    if (hasLeadingText(sub)) return true;
    for (let n = sub.nextSibling; n; n = n.nextSibling) {
      if (n.nodeType === 3 && /\S/.test(n.nodeValue || "")) return true;
      if (n.nodeType === 1) {
        if (n.tagName === "BR") continue;
        return !isFooterBlockEl(n);
      }
    }
    return false;
  }
  function isCleanFooterSubParagraph(p) {
    const kids = p.children;
    if (!kids.length || kids[0].tagName !== "SUB") return false;
    for (let i = 1; i < kids.length; i++) if (kids[i].tagName !== "BR") return false;
    for (let n = p.firstChild; n; n = n.nextSibling) {
      if (n.nodeType === 3 && /\S/.test(n.nodeValue || "")) return false;
    }
    return true;
  }
  function markFooterMixedSubs(root) {
    if (!root || !root.querySelectorAll) return;
    const htmlEl = (root.ownerDocument || root).documentElement;
    if (htmlEl && !htmlEl.hasAttribute("data-t3x-footer-managed")) htmlEl.setAttribute("data-t3x-footer-managed", "1");
    let cards;
    try { cards = root.querySelectorAll(FOOTER_CARD); } catch { return; }
    const okMade = new Set(), okTeam = new Set(), okSub = new Set();
    for (const card of cards) {
      let cur = card;
      let next = cur.nextElementSibling;
      try {
        if (next && next.tagName === "DIV" && !hasLeadingText(next) && next.matches(FOOTER_MADE_FOLD)) {
          okMade.add(next);
          cur = next;
          next = cur.nextElementSibling;
        }
        if (next && next.tagName === "DIV" && !hasLeadingText(next) && next.matches(FOOTER_TEAM_FOLD)) {
          const sum = next.querySelector(":scope > [data-markdown-details] > [data-markdown-details-summary], :scope > [data-markdown-details] > summary");
          if (Boolean(sum) && /^Team(?:\s*·|\s*$)/i.test((sum.textContent || "").trim())) {
            okTeam.add(next);
            cur = next;
            next = cur.nextElementSibling;
          }
        }
      } catch { continue; }
      if (next && !hasLeadingText(next)) {
        if (next.tagName === "P" && isCleanFooterSubParagraph(next)) okSub.add(next);
        else if (next.tagName === "SUB" && !bareSubHasText(next)) okSub.add(next);
      }
    }
    for (const [attr, set] of [["data-t3x-footer-made-fold", okMade], ["data-t3x-footer-team-fold", okTeam], ["data-t3x-footer-sub", okSub]]) {
      for (const el of root.querySelectorAll(`[${attr}]`)) if (!set.has(el)) el.removeAttribute(attr);
      for (const el of set) if (!el.hasAttribute(attr)) el.setAttribute(attr, "1");
    }
  }

  function fmtShortAge(atMs, nowMs = Date.now()) {
    if (!Number.isFinite(atMs)) return "";
    const diff = Math.max(0, (Number.isFinite(nowMs) ? nowMs : Date.now()) - atMs);
    if (diff < 60_000) return "now";
    const min = Math.floor(diff / 60_000);
    if (min < 60) return `${min}m`;
    const hr = Math.floor(min / 60);
    if (hr < 24) return `${hr}h`;
    return `${Math.floor(hr / 24)}d`;
  }

  function fmtLastMsgExact(atMs, nowMs = Date.now()) {
    if (!Number.isFinite(atMs)) return "";
    const d = new Date(atMs);
    const ref = new Date(Number.isFinite(nowMs) ? nowMs : Date.now());
    const opts = { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" };
    if (d.getFullYear() !== ref.getFullYear()) opts.year = "numeric";
    try {
      return d.toLocaleString(undefined, opts);
    } catch {
      return d.toISOString().slice(0, 16).replace("T", " ");
    }
  }

  function fmtLastMsgTooltip(atMs, settledAtMs, isSettled, nowMs = Date.now()) {
    const main = fmtLastMsgExact(atMs, nowMs);
    if (!main) return "";
    if (isSettled && Number.isFinite(settledAtMs)) {
      const st = fmtLastMsgExact(settledAtMs, nowMs);
      if (st) return `Last message: ${main} · Settled: ${st}`;
    }
    return `Last message: ${main}`;
  }

  function classifyLastMsgSlot({ restText = "", restHasSvg = false, restIsDoneSuccess = false, isSnoozed = false, isSettled = false } = {}) {
    const text = String(restText || "").trim();
    if (!text && !restHasSvg) return { mode: "replace", dot: false };
    if (isSnoozed && (restHasSvg || text)) return { mode: "before", dot: true };
    if (/^done$/i.test(text)) return { mode: "replace", dot: false };
    if (!text && restHasSvg && restIsDoneSuccess) return { mode: "replace", dot: false };
    if (!restHasSvg && /^(?:now|\d+\s*[smhdwy])$/i.test(text)) return { mode: "replace", dot: false };
    if (isSettled && !restHasSvg) return { mode: "replace", dot: false };
    return { mode: "after", dot: Boolean(text) };
  }

  /** The <html> attributes for the CSS-only parts (the footer team and Made modes are always set). */
  function rootAttrs(st, nativeTitles = false) {
    const out = {
      "data-t3x-tight": st.tighter ? "" : null,
      "data-t3x-pop-move": st.popMove ? "" : null,
      "data-t3x-compact": st.compactThreads ? "" : null,
      "data-t3x-pinned-label": st.pinnedLabel ? "" : null,
      "data-t3x-fold": st.foldOlder ? "" : null,
      "data-t3x-older-open": st.foldOlder && st.olderOpen ? "" : null,
      "data-t3x-onerow": !nativeTitles && st.oneRowTitles ? "" : null,
      "data-t3x-title-lines": nativeTitles || st.oneRowTitles ? null : String(st.titleLines),
      "data-t3x-gaps": st.timeGaps ? "" : null,
      "data-t3x-inline-icon": st.inlineIcon ? "" : null,
      "data-t3x-project-full": st.projectFull ? "" : null,
      "data-t3x-working": st.workingHeader ? "" : null,
      "data-t3x-result-groups": st.resultGroups ? "" : null,
      "data-t3x-fit": st.fitSections ? "" : null,
      "data-t3x-snoozed-hat": st.snoozedHat ? "" : null,
      "data-t3x-settled-done": st.settledDone ? "" : null,
      "data-t3x-last-msg": st.showLastMessageTime ? "" : null,
      "data-t3x-keep-sidebar": st.narrowAutoHide ? null : "",
      "data-t3x-marker": st.marker !== "off" ? st.marker : null,
      "data-t3x-footer-team": st.footerTeam,
      "data-t3x-footer-made": st.footerMade,
      "data-t3x-footer-made-group": st.footerMadeGroup,
      "data-t3x-footer-made-badges": st.footerMadeBadges,
      "data-t3x-footer-made-preview": st.footerMadePreview,
      "data-t3x-details-float": st.detailsFloat ? "" : null,
      "data-t3x-details-mode": st.detailsFloat ? st.detailsMode : null,
      "data-t3x-chat-fit": st.chatAutoSize ? st.chatWidthLimit : null,
    };
    for (const t of TARGETS) out[`data-t3x-ft-${t}`] = st.fontTargets[t] ? "" : null;
    return out;
  }

  /** Thread details: the strip from the header buttons down to the card's top edge (null when the card starts above them). */
  function detailsCorridor(buttons, card) {
    if (!buttons || !card || !(card.top > buttons.bottom)) return null;
    return { left: Math.min(buttons.left, card.left), right: Math.max(buttons.right, card.right), top: buttons.bottom, bottom: card.top };
  }
  const inRect = (r, x, y) => Boolean(r) && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;

  /** When the service's lab-usage numbers count as failed (a failed refresh, or no answer). */
  function labUsageFailedSince(usage, transportFailedAt) {
    const u = usage && typeof usage === "object" ? usage : {};
    const fails = [known(u.failedAt) && u.failedAt >= (u.fetchedAt ?? 0) ? u.failedAt : null, transportFailedAt].filter(known);
    return fails.length ? Math.min(...fails) : null;
  }
  /** When the service's antigravity-usage numbers count as failed. */
  function antigravityUsageFailedSince(usage, transportFailedAt) {
    const u = usage && typeof usage === "object" ? usage : {};
    const fails = [known(u.antigravityFailedAt) && u.antigravityFailedAt >= (u.antigravityFetchedAt ?? 0) ? u.antigravityFailedAt : null, transportFailedAt].filter(known);
    return fails.length ? Math.min(...fails) : null;
  }

  /** When the service's grok-usage numbers count as failed. */
  function grokUsageFailedSince(usage, transportFailedAt) {
    const u = usage && typeof usage === "object" ? usage : {};
    const fails = [known(u.grokFailedAt) && u.grokFailedAt >= (u.grokFetchedAt ?? 0) ? u.grokFailedAt : null, transportFailedAt].filter(known);
    return fails.length ? Math.min(...fails) : null;
  }

  /** Missing `tools` means all tools are present, so older mocked /state keeps its behaviour. */
  function toolGates(state) {
    const tools = state && typeof state === "object" ? state.tools : undefined;
    if (!tools || typeof tools !== "object") return { labUsage: true, handover: true, antigravityUsage: true, grokUsage: true };
    return {
      labUsage: tools.labUsage !== false,
      handover: tools.handover !== false,
      antigravityUsage: tools.antigravityUsage === true,
      grokUsage: tools.grokUsage === true,
    };
  }
  function labsForMerge(state) {
    const gates = toolGates(state);
    const labs = state?.usage?.labs;
    if (!Array.isArray(labs)) return null;
    if (gates.labUsage && gates.antigravityUsage && gates.grokUsage) return labs;
    if (!gates.labUsage && !gates.antigravityUsage && !gates.grokUsage) return null;
    const kept = labs.filter((l) => (
      l?.source === "antigravity-usage" ? gates.antigravityUsage
      : l?.source === "grok-usage" ? gates.grokUsage
      : gates.labUsage
    ));
    return kept.length ? kept : null;
  }
  /** No lab-usage failure when that tool is absent. Transport failure is reported on its own. */
  function labFailure(state, transportFailedAt) {
    if (!toolGates(state).labUsage) return null;
    return labUsageFailedSince(state?.usage, transportFailedAt);
  }
  function effectiveClaudeRoute(st, sent, live) {
    if (sent?.kind !== "thread" || live?.kind !== "thread" || st?.claudeRoute !== "direct") return "hub";
    const env = normId(sent.environmentId);
    return env && sent.environmentId === live.environmentId && sent.threadId === live.threadId
      && st.claudeRouteFor === sent.threadId && normId(st.claudeRouteEnv) === env ? "direct" : "hub";
  }

  function antigravityFailure(state, transportFailedAt) {
    if (!toolGates(state).antigravityUsage) return null;
    return antigravityUsageFailedSince(state?.usage, transportFailedAt);
  }
  function grokFailure(state, transportFailedAt) {
    if (!toolGates(state).grokUsage) return null;
    return grokUsageFailedSince(state?.usage, transportFailedAt);
  }
  function handoverGate(state) {
    return toolGates(state).handover ? null : "needs the handover tool";
  }

  // ---------- sidebar sections: which active threads count as older ----------

  /** T3's row age ("now", "24m", "13h", "2d"; always rounded down) in hours, or null for anything
   *  else (a status such as Working, Done or Approval, or text this doesn't know). */
  function rowAgeHours(text) {
    const m = /^(?:(now)|(\d{1,4})([mhd]))$/.exec(String(text ?? "").trim());
    if (!m) return null;
    if (m[1]) return 0;
    const n = Number(m[2]);
    return m[3] === "m" ? n / 60 : m[3] === "h" ? n : n * 24;
  }

  /** The age (hours) from which active threads fold away, or null when nothing should fold.
   *  Current = the newest threads, carried on while the next one follows within 2 h (or within
   *  half the previous one's age, for older sessions); everything within 3 h of the newest and at
   *  least the newest 3 always count as current. Folding fewer than 2 saves nothing, so it doesn't. */
  function olderCutoff(ages) {
    const a = ages.filter((x) => typeof x === "number" && Number.isFinite(x) && x >= 0).sort((x, y) => x - y);
    let i = 1;
    for (; i < a.length; i++) {
      if (i < 3 || a[i] < a[0] + 3) continue;
      if (a[i] - a[i - 1] >= Math.max(2, a[i - 1] / 2)) break;
    }
    return a.length - i >= 2 ? a[i] : null;
  }

  /** Which active threads go in the Older section: for each row's age (hours; null = a status, the
   *  open thread or unknown, never older), whether it's older. A set age compares with T3's own
   *  rounded-down age, so "2d" and up is older than 2 days; "auto" is olderCutoff. */
  function olderRows(ages, after) {
    const o = OLDER_AFTER.find(([v]) => v === after) ?? OLDER_AFTER.find(([v]) => v === DEFAULTS.olderAfter);
    const cut = o[1] ?? olderCutoff(ages);
    return ages.map((x) => cut !== null && typeof x === "number" && Number.isFinite(x) && x >= cut);
  }
  /** The Older section header's words for a choice: "Older than 2 days", or "Older" for auto. */
  const olderTitle = (after) => {
    const o = OLDER_AFTER.find(([v]) => v === after);
    return o?.[3] ? `Older than ${o[3]}` : "Older";
  };

  /** T3's Math.floor-rounded Settled relative-age badge ("now", "35m", "1h", "2d") as an exact
   *  [lo, hi) ms interval, or null when absent/unrecognized (e.g. "2w" -> treated like no badge). */
  function parseSettledBadgeInterval(text) {
    const m = /^(?:(now)|(\d{1,4})([mhd]))$/.exec(String(text ?? "").trim());
    if (!m) return null;
    if (m[1]) return { lo: 0, hi: 60e3 };
    const n = Number(m[2]);
    const unitMs = m[3] === "m" ? 60e3 : m[3] === "h" ? 3600e3 : 86400e3;
    return { lo: n * unitMs, hi: (n + 1) * unitMs };
  }

  /** Verify cached snapshot timestamps agree with T3's live shelf order (Settled non-increasing
   *  settledAt; Snoozed non-decreasing snoozedUntil). Disagreement invalidates the shelf snapshot. */
  function shelfSnapshotOrderValid(shelf, items) {
    let prev = null;
    for (const item of Array.isArray(items) ? items : []) {
      const ts = shelf === "settled" ? item?.settledAt : item?.snoozedUntil;
      if (!Number.isFinite(ts)) continue;
      if (prev !== null) {
        if (shelf === "settled" && ts > prev) return false;
        if (shelf === "snoozed" && ts < prev) return false;
      }
      prev = ts;
    }
    return true;
  }

  /** Evaluate one shelf row against a strict < limitMs window. Returns "match" | "outside" | "unknown".
   *  Settled: fresh local snapshot authoritative when inside the live DOM badge [lo, hi) (or when no
   *  recognized badge exists); small future skew (<= 120s) clamps to 0ms; stale/missing falls back to
   *  the DOM badge and folds ONLY when lo >= limitMs (fail-open otherwise).
   *  Snoozed: uses snoozedUntil only (overdue <= 0 counts as inside < T; unknown fails open). */
  function evaluateShelfRowTime(shelf, item, limitMs, now, snapshotFresh) {
    if (shelf === "settled") {
      const badge = parseSettledBadgeInterval(item?.badgeText);
      const ts = item?.settledAt;
      if (snapshotFresh && Number.isFinite(ts) && ts <= now + 120e3) {
        const ageMs = Math.max(0, now - ts);
        if (!badge || (ageMs >= badge.lo && ageMs < badge.hi)) {
          return ageMs < limitMs ? "match" : "outside";
        }
      }
      if (!badge) return "unknown";
      if (badge.lo >= limitMs) return "outside";
      if (badge.hi <= limitMs) return "match";
      return "unknown";
    }
    if (shelf === "snoozed") {
      const until = item?.snoozedUntil;
      if (!snapshotFresh || !Number.isFinite(until)) return "unknown";
      const remMs = until - now;
      return remMs < limitMs ? "match" : "outside";
    }
    return "unknown";
  }

  function evaluateMessageAge(at, limitMs, now) {
    if (!Number.isFinite(at) || at <= 0 || at > now + 120e3) return "unknown";
    return now - at < limitMs ? "match" : "outside";
  }
  function needsMessageTimes(st) {
    return st.showLastMessageTime || Object.entries(SECTION_LIMITS).some(([id, cfg]) => {
      const rule = st[cfg.key];
      return isShelfTimeRule(rule) && (!SHELF_LIMITS[id] || rule.clock === "message");
    });
  }

  /** Plan which mounted rows of an open shelf fold behind its rule (rows, time, or all).
   *  Protected rows (open route thread or focused/renaming row) are never hidden and never consume
   *  ordinary slots in rows mode. Unknown-time rows fail open ONLY in time mode (never rows mode).
   *  Zero matches in time mode anchor at toggleAfterIndex = -1 (right after the header/placeholder). */
  function shelfFoldPlan(items, ruleOrLimit, expandedAll, opts = {}) {
    const list = Array.isArray(items) ? items : [];
    const folded = list.map(() => false);
    const rule = typeof ruleOrLimit === "object" && ruleOrLimit !== null
      ? ruleOrLimit
      : (ruleOrLimit === "all" ? { unit: "all", value: 3 } : { unit: "rows", value: ruleOrLimit });
    if (!rule || rule.unit === "all" || rule.unit === "auto") {
      return { folded, hiddenCount: 0, showToggle: false, toggleAfterIndex: -1, toggleMode: null, hideNativeMore: false, liveCount: null };
    }
    if (rule.unit === "rows") {
      const limit = rule.value;
      if (!Number.isInteger(limit) || limit < 1) {
        return { folded, hiddenCount: 0, showToggle: false, toggleAfterIndex: -1, toggleMode: null, hideNativeMore: false, liveCount: null };
      }
      let ordinary = 0;
      let boundaryIndex = -1;
      const overflow = [];
      for (let i = 0; i < list.length; i++) {
        if (list[i]?.protected) continue;
        ordinary++;
        if (ordinary === limit) boundaryIndex = i;
        else if (ordinary > limit) overflow.push(i);
      }
      if (!overflow.length) {
        return { folded, hiddenCount: 0, showToggle: false, toggleAfterIndex: -1, toggleMode: null, hideNativeMore: false, liveCount: null };
      }
      if (expandedAll) {
        return { folded, hiddenCount: 0, showToggle: true, toggleAfterIndex: boundaryIndex, toggleMode: "fewer", hideNativeMore: false, liveCount: null };
      }
      for (const i of overflow) folded[i] = true;
      return { folded, hiddenCount: overflow.length, showToggle: true, toggleAfterIndex: boundaryIndex, toggleMode: "more", hideNativeMore: true, liveCount: null };
    }
    const unitMs = SHELF_UNIT_MS[rule.unit];
    if (!unitMs || !Number.isInteger(rule.value) || rule.value < 1) {
      return { folded, hiddenCount: 0, showToggle: false, toggleAfterIndex: -1, toggleMode: null, hideNativeMore: false, liveCount: null };
    }
    const limitMs = rule.value * unitMs;
    const shelf = opts.shelf || "settled";
    const now = Number.isFinite(opts.now) ? opts.now : Date.now();
    const snapshotFresh = Boolean(opts.snapshotFresh);
    const byMessage = !SHELF_LIMITS[shelf] || rule.clock === "message";
    const overflow = [];
    let lastVisible = -1;
    let matchCount = 0;
    let knownCount = 0;
    for (let i = 0; i < list.length; i++) {
      const ev = byMessage
        ? evaluateMessageAge(list[i]?.messageAt, limitMs, now)
        : evaluateShelfRowTime(shelf, list[i], limitMs, now, snapshotFresh);
      if (ev !== "unknown") knownCount++;
      if (ev === "match") matchCount++;
      if (!list[i]?.protected && ev === "outside") overflow.push(i);
      else lastVisible = i;
    }
    const liveCount = list.length === 0 ? 0 : (knownCount > 0 ? matchCount : null);
    if (!overflow.length) {
      return { folded, hiddenCount: 0, showToggle: false, toggleAfterIndex: -1, toggleMode: null, hideNativeMore: false, liveCount };
    }
    // Message ages can be interleaved in any section. Keep the reveal after
    // the final visible row even when expanded, or at the header if none match.
    const toggleAfterIndex = byMessage ? lastVisible : overflow[0] - 1;
    if (expandedAll) {
      return { folded, hiddenCount: 0, showToggle: true, toggleAfterIndex, toggleMode: "fewer", hideNativeMore: false, liveCount };
    }
    for (const i of overflow) folded[i] = true;
    const toggleMode = shelf === "snoozed" && rule.clock !== "message" ? "later" : "older";
    return { folded, hiddenCount: overflow.length, showToggle: true, toggleAfterIndex, toggleMode, hideNativeMore: true, liveCount };
  }

  /** Detect a project-scope switch for an expanded shelf without resetting on pagination (10->35)
   *  or single-thread updates inside the same scope. Handles disjoint singletons cleanly. */
  function shelfScopeChanged(prevKeys, nextKeys, shelf) {
    if (!prevKeys?.length || !nextKeys?.length) return false;
    const prevSet = new Set(prevKeys);
    let overlap = 0;
    for (const k of nextKeys) if (prevSet.has(k)) overlap++;
    if (shelf === "settled" && prevKeys.length > 10 && nextKeys.length <= 10 && (prevKeys.length - nextKeys.length >= 2 || overlap < nextKeys.length)) return true;
    const minLen = Math.min(prevKeys.length, nextKeys.length);
    if (minLen >= 1 && overlap * 2 < minLen) return true;
    return false;
  }

  // Reserve manual sections first. Only the remaining space goes to Auto-fit.
  // A manual row/time choice works even if the list has no measurable viewport.
  function sectionDisplayPlan(sections, availableHeight, opts) {
    const manual = Object.create(null);
    const automatic = [];
    for (const s of sections) {
      const rule = s.rule;
      const native = Boolean(SHELF_LIMITS[s.id]);
      if (!rule || rule.unit === "auto" || (native && rule.autoCap)) {
        automatic.push(s);
        continue;
      }
      // Native shelf rules were applied before measuring. Never fold these twice.
      const plan = shelfFoldPlan(s.items, native ? "all" : rule, s.expanded, { shelf: s.id, now: opts.now });
      manual[s.id] = { ...plan, displayHidden: plan.hiddenCount, overridesShelfToggle: false, hideNativeMore: false };
      for (let i = 0; i < s.items.length; i++) {
        if (!plan.folded[i]) availableHeight -= s.items[i].height;
      }
      availableHeight -= (plan.showToggle ? opts.foldHeight : 0) + (s.shelfToggleH || 0) + (s.nativeMoreH || 0);
    }
    const plan = fitSectionsPlan(automatic, availableHeight, opts);
    Object.assign(plan.sections, manual);
    return plan;
  }

  /** Dynamic sidebar auto-fit (Option A): given the sidebar's populated sections and the vertical
   *  height available for their thread rows (viewport height minus headers, padding and fixed
   *  chrome), decide which rows fold so every section's header and at least its first item sit in
   *  view without scrolling. When every section fits naturally, nothing folds. Otherwise:
   *  - Protected rows (open route thread or focused/renaming row) are never hidden.
   *  - Every populated section keeps its first item (index 0) visible.
   *  - Leftover height prioritizes Working (up to 3 visible rows first), then round-robins across
   *    Active, Working, Pinned and open Older, then Snoozed and Settled.
   *  - Expanding a section keeps its toggle anchored at the unexpanded cut (P6) and flips to
   *    "Show fewer"; if everything fits naturally, stale "Show fewer" toggles vanish. */
  const FIT_SECTIONS = Object.freeze(["pinned", "active", "older", "needs-input", "dont-settle", "read-first", "other", "working", "snoozed", "settled"]);
  const FIT_PRIMARY = Object.freeze(["active", "working", "pinned", "older", "needs-input", "dont-settle", "read-first", "other"]);
  const FIT_SECONDARY = Object.freeze(["snoozed", "settled"]);
  function fitSectionsPlan(sections, availableHeight, opts = {}) {
    const list = Array.isArray(sections) ? sections : [];
    const foldH = Number.isFinite(opts.foldHeight) && opts.foldHeight > 0 ? opts.foldHeight : 29;
    const primaryOrder = Array.isArray(opts.primaryOrder) && opts.primaryOrder.length ? opts.primaryOrder : FIT_PRIMARY;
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

    // Allocate contiguous leading prefix cuts (0..cut[s]-1) from heights alone, then reserve height
    // ONLY for protected rows that genuinely sit below the cut in a folded section. Clicking or
    // focusing any already-visible row (above the cut or inside an expanded section) never alters
    // budgets, row counts, or toggle placement, eliminating mid-click and post-click thread shifts.
    const allocate = (outProt) => {
      const cut = Object.create(null);
      const hidden = Object.create(null);
      let used = 0;
      for (const s of prepared) {
        const n = s.items.length;
        const minCut = n > 0 ? 1 : 0;
        cut[s.id] = minCut;
        if (minCut) used += s.heights[0];
        const pset = outProt?.[s.id];
        let protBelow = 0;
        if (pset) {
          for (const idx of pset) {
            if (idx >= minCut) {
              used += s.heights[idx];
              if (idx < n) protBelow++;
            }
          }
        }
        const remHidden = n - minCut - protBelow;
        hidden[s.id] = remHidden;
        if (remHidden > 0) used += foldH;
        else used += s.unexpandedFooterH;
      }
      let rem = Math.max(0, availableHeight - used);
      const tryGrow = (s) => {
        if (!s) return false;
        const id = s.id;
        const k = cut[id];
        if (k >= s.items.length) return false;
        const pset = outProt ? outProt[id] : null;
        const isProt = pset ? pset.has(k) : false;
        const rowCost = isProt ? 0 : s.heights[k];
        // Revealing the last hidden row removes our fold control (restoring shelfToggleH/nativeMoreH if needed).
        const toggleDelta = !isProt && hidden[id] === 1 ? (s.unexpandedFooterH - foldH) : 0;
        const c = Math.max(0, rowCost + toggleDelta);
        if (c <= rem) {
          cut[id] = k + 1;
          if (!isProt) hidden[id]--;
          rem -= c;
          return true;
        }
        return false;
      };
      // Phase 1: prioritize Working up to 3 visible rows so active runs stay visible at a glance.
      const work = byId.working;
      if (work) {
        const target = Math.min(3, work.items.length);
        while (work.items.length - hidden.working < target && tryGrow(work)) { /* grow working */ }
      }
      const growRoundRobin = (order) => {
        const active = [];
        for (let i = 0; i < order.length; i++) {
          const s = byId[order[i]];
          if (s && cut[s.id] < s.items.length) active.push(s);
        }
        let len = active.length;
        while (len > 0) {
          if (len === 1) {
            const s = active[0];
            while (tryGrow(s)) { /* grow sole remaining section */ }
            break;
          }
          let nextLen = 0;
          for (let i = 0; i < len; i++) {
            const s = active[i];
            if (tryGrow(s) && cut[s.id] < s.items.length) active[nextLen++] = s;
          }
          len = nextLen;
        }
      };
      // Phase 2: fair round-robin across primary sections (Active, Working, Pinned, open Older, and Result Groups).
      growRoundRobin(primaryOrder);
      // Phase 3: leftover vertical space fills secondary shelves (Snoozed, Settled).
      growRoundRobin(FIT_SECONDARY);
      return cut;
    };

    // Pass 1: pure, protection-independent sequential cuts.
    let cut = allocate(null);

    // Pass 2 (only if a non-expanded section has a protected row strictly below its cut):
    // reserve height for those out-of-cut protected rows so the viewport still fits without scrolling.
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
        // User explicitly expanded this shelf via shelfLimits' own toggle; don't re-fold or duplicate "Show fewer".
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

  /** Gaps by time: for neighbouring rows' age times (ms, newest first; null = unknown), whether a
   *  gap goes before each row. Only where both times are known and the older row was last active
   *  at least GAP_MIN minutes before the newer one; a fixed threshold, so unchanged threads never
   *  regroup just because the clock moved on. */
  const GAP_MIN = 25;
  function gapsBefore(times) {
    return times.map((t, i) => i > 0 && Number.isFinite(t) && Number.isFinite(times[i - 1]) && times[i - 1] - t >= GAP_MIN * 60e3);
  }

  /** A title's trailing "(N)" or "(Model)" (kept visible when a one-row title is cut), or "". */
  function titleSuffix(title) {
    const m = /\s(\([^()]{1,24}\))$/.exec(String(title ?? "").trim());
    return m && m.index > 0 ? m[1] : "";
  }

  /** The Claude verdict line's parts (tier name, today's points, the hub's pooled Fable warning, stops). `tier` is the
   *  hub tier line when one is shown (then the tier name and stops are left to it). "(stale)" marks a stale read or
   *  a pooled tier held from a stale reading, once. The pooled Fable clause names its plan, from the pooled note
   *  ("Fable pace (hub: Ultra 2): ..."), so a warning about a backup plan never reads as the direct account's. */
  function claudeVerdictParts(vd, vFresh, tier) {
    if (!vd) return [];
    const has = (x) => x !== undefined && x !== null && Number.isFinite(Number(x));
    const today = vd.today && has(vd.today.share) ? `today ${has(vd.today.spent) ? Number(vd.today.spent).toFixed(1) : "—"} of ${Number(vd.today.share).toFixed(1)} points` : "";
    const name = String(vd.tierName ?? vd.tier ?? "tier unknown");
    const stale = (!vFresh || vd.poolStale) && !/\(stale\)/.test(name) ? " (stale)" : "";
    const plan = typeof vd.fablePaceNote === "string" ? /^Fable pace \(hub: ([^)]{1,40})\)/.exec(vd.fablePaceNote)?.[1] : null;
    const clause = typeof vd.fablePaceClause === "string" ? vd.fablePaceClause.replace(/^\s*·\s*/, "").trim() : "";
    return [tier ? "" : name + stale, today, clause ? (plan ? `${plan}: ${clause}` : clause) : "",
      !tier && vd.stops?.length ? `stops: ${vd.stops.join(", ")}` : ""].filter(Boolean);
  }

  // A native outline already contains the members of this section, including
  // remote environments. Never merge membership inferred from another shelf.
  const previewIssues = ["approval", "input", "action", "request", "failed"];
  const previewCounts = ["working", "waiting", "unread", "limited", "offline", "unknown", "read"];
  const previewLabels = { approval: "Needs approval", input: "Needs input", action: "Needs you", request: "Request", failed: "Failed" };

  function groupMemberStatus(t, localNeed, visited) {
    if (t.hasPendingApprovals || t.pendingSubagentRequest === "approval") return "approval";
    if (t.hasPendingUserInput || t.pendingSubagentRequest === "user_input") {
      const question = t.pendingSubagentRequest === "user_input" || t.source?.pendingRuntimeRequest?.kind === "user_input";
      return !question && t.pendingBackgroundTasks?.some(task => task.needsUserAction) ? "action" : "input";
    }
    if (t.pendingGuestMessageCount > 0) return "request";
    const runtime = t.runtime?.status, run = t.latestRun;
    const busy = ["preparing", "queued", "starting", "running", "waiting"].includes(runtime);
    const idleWait = runtime === "idle" && t.pendingBackgroundTasks?.some(task =>
      task.awaited || task.kind === "subagent" || task.kind === "background_task");
    if (busy || idleWait) {
      if (["offline", "error", "unsupported", "available"].includes(t.connectionPhase)) return "offline";
      if (["connecting", "reconnecting"].includes(t.connectionPhase)) return "unknown";
    }
    if (runtime === "running" && t.blockedOnThreadWait) return "waiting";
    if (busy || t.remoteWorking) return "working";
    if (runtime === "failed" && t.runtime.lastErrorClass === "usage_limit") return "limited";
    // A visit can clear the native unread error badge without fixing the run.
    if (runtime === "failed" || run?.status === "failed") return "failed";
    // Completed threads can also have idle runtimes without a pending task.
    if (idleWait) return "waiting";
    if (localNeed?.n > 0 && localNeed.countsOnHidden && localNeed.shelf === "main"
        && !(Date.parse(localNeed.completedAt) < Date.parse(run?.completedAt))) return "action";
    if (t.runtime === undefined && run === undefined) return "unknown";
    if (!run?.completedAt || run.status === "interrupted" || run.status === "cancelled" || t.source?.latestRunQuiet) return "read";
    const seen = t.lastVisitedAt === undefined ? visited : t.lastVisitedAt;
    const end = Date.parse(run.completedAt), visit = Date.parse(seen);
    return Number.isFinite(visit) && visit < end ? "unread" : "read";
  }

  function groupPreviewPlan(outline, groupKey, { previous = [], held, current, localEnv, needs, visits } = {}) {
    if (!outline?.collapsed || outline.partial || outline.id !== groupKey || !outline.group?.id || !Array.isArray(outline.members) || !outline.members.length ||
        !["active", "pinned"].includes(outline.section) || groupKey !== "group:" + outline.section + ":" + outline.group?.id) return null;
    const seen = new Set(), issues = [], counts = new Map();
    for (const t of outline.members) {
      if (!t || typeof t.id !== "string" || !t.id || typeof t.environmentId !== "string" || !t.environmentId ||
          t.archivedAt || t.group?.id !== outline.group.id || typeof t.title !== "string") return null;
      const key = t.environmentId + ":" + t.id;
      if (seen.has(key)) return null;
      seen.add(key);
      const need = needs && normId(t.environmentId) === normId(localEnv) && Object.hasOwn(needs, t.id) ? needs[t.id] : null;
      const state = groupMemberStatus(t, need, visits?.[key]);
      if (previewIssues.includes(state)) {
        issues.push({ key, state, name: t.title.trim() || "Untitled thread", environmentId: t.environmentId, threadId: t.id });
      } else counts.set(state, (counts.get(state) || 0) + 1);
    }
    // Rank within a kind. An existing target wins a tie with an arriving
    // issue, but cannot use the slot reserved for the other kind.
    const rank = item => item.key === held ? -2 : item.key === current ? -1 : previewIssues.indexOf(item.state);
    const sorted = issues.slice().sort((a, b) => rank(a) - rank(b));
    const first = sorted[0];
    const second = sorted.find(row => (row.state === "failed") !== (first.state === "failed")) || sorted[1];
    const show = [first, second].filter(Boolean);
    if (second && (previous[1] === first.key || previous[0] === second.key ||
        (!previous.length && first.state === "failed" && second.state !== "failed"))) show.reverse();
    const extra = issues.filter(row => !show.includes(row));
    const failures = extra.filter(row => row.state === "failed").length;
    const requests = extra.length - failures;
    const detail = [requests && requests + (requests === 1 ? " request" : " requests"), failures && failures + " failed"].filter(Boolean).join(" · ");
    if (counts.get("read") === seen.size) counts.clear();
    const summary = previewCounts.filter(status => counts.has(status)).map(status => [status, counts.get(status)]);
    return { total: seen.size, show, extra, detail, summary };
  }

  const core = {
    groupMemberStatus, groupPreviewPlan,
    claudeVerdictParts,
    rowAgeHours, olderCutoff, olderRows, olderTitle, OLDER_AFTER, TITLE_LINES, titleSuffix, gapsBefore,
    SHELF_UNITS, SHELF_UNIT_MS, SHELF_LIMITS, defaultShelfRule, normalizeShelfRule, shelfRuleEqual, isShelfTimeRule, shelfRuleSummary, parseShelfInput, parseSettledBadgeInterval, shelfSnapshotOrderValid, evaluateShelfRowTime, shelfFoldPlan, shelfScopeChanged, FIT_SECTIONS, fitSectionsPlan, sectionDisplayPlan, needsMessageTimes, SECTION_LIMITS,
    RESULT_GROUPS, RESULT_GROUP_IDS, RESULT_GROUP_RANK, WORKING_GRACE_MS, SECTION_ORDER_DEFAULT, SECTION_META, normalizeSectionOrder, sectionOrderIsDefault, moveSectionOrder, reorderSectionOrder, normalizeResultGroupOpen, classifyRowResultGroup, currentAsks, isFailureHold, workFailHeaderPillText, workFailHeaderAriaSuffix, resolveWorkingHysteresis,
    DEFAULTS, POP_KINDS, readSpots, spotFrom, clearSpot, LEGACY_PRESETS, INTERFACE_TARGETS, FONT_ROLES, HIST, bLegend, readSettings, fontVisible, fontUserHidden, fontListed, fontOptions, fontNeighbor, fontTags, T3_FONTS, parseRoute, hasDraft, widthPct, widthLines, screenBlock, storyBlock, fontMenuMark, fontMenuMarkAfterPill, hideFootCopy, fitSwapKeep,
    FONT_GROUPS, normalizeCatalog, FONT_TEXT, BOLD_SAME_CHECKED, firstFamily, usageSentence, fontAbout, creditText, besideSpot, normId, fmtPct, fmtAge, fmtReset, fmtWhen,
    HUB_STALE_MS, fmtClockCompact, collectScoped, figureStale, hubCarrierStale, mergeHubClaude, withProjections, passed, future, exhausted, hubRead, hubAccountEval, hubChipCandidate, hubSummaryLine, hubTierLine, hubAccountTags, hubSourceText, effectiveClaudeRoute, windowForecast, fableForecastSuppressed, multiForecast,
    effectiveFontPick, resolveFontGraph, fontLinkWouldCycle, FONT_SIMILAR_GROUPS, similarFontAreas, usagePageHash, usageContainerMatches,
    FOOTER_TEAM, FOOTER_MADE_MODES, FOOTER_MADE_GROUPS, FOOTER_MADE_BADGES, FOOTER_MADE_PREVIEWS, FOOTER_CARD, FOOTER_MADE, FOOTER_DETAILS, footerPass, madePass, madeCount, holdMadeFromEl, isTailnetUrl, dayHeadingFor, computeFloatPos, isMiniPlayerStore, isRightPanelStore, isBrowserSurfaceStore, findMiniPlayerStores, hasMeasuredBrowserSurface, isAlreadyFloatingTab, activeBrowserTabIdFromRightPanel, tryFloatViaStores, findMarkdownPreviewCtx, resolvePreviewTarget, findPreviewPanelFloatAction, enhanceMadeLists, markFooterMixedSubs, newestAssistantId, timelineFromFiber, readHostTimeline, hostNewestId, laneIsWide, macAppOn, readMacPlatform, rootAttrs, parseThreadItem, burnView, burnTargets, needsTargets, needsPillText, needsAriaLabel, needsHeaderPillText, needsHeaderAriaSuffix, gateLabel, windowBounds, paceOf, projectT3Config, labsFromT3, mergeLabs, labView, views, visibleLabs, CLAUDE_AG, glanceLabs, underLeft, underDrawn, mostConstrained, composerSummary, compactLabel, bTooltip, bGeometry,
    forecast, seriesSegments, mergeSeries, dGeometry, fmtClock, lowRefills, compactParts, composerLabel, labUsageFailedSince, antigravityUsageFailedSince, grokUsageFailedSince, toolGates, labsForMerge, labFailure, antigravityFailure, grokFailure, handoverGate, HANDOVER_REQUEST, chainLabel, contrast, STALE_MS, T3_STALE_MS,
    DETAILS_MODES, detailsCorridor, inRect,
    fmtShortAge, fmtLastMsgExact, fmtLastMsgTooltip, classifyLastMsgSlot,
    wrapMatchMedia, refreshNarrowSidebar, lowShort, scopedPart, sidebarCands, lineCands, lineGroups, lineLayout, fitParts, plain, forecastBlocks, fableForecast, fableLegend, scopedRowText, spokenUsage, shortBarText, scopedModelOf, resetsTogether, stopLeftOf, lowScoped,
  };
  if (W.__T3X_TEST__) {
    W.__T3X_TEST__.core = core;
    return;
  }

  // ===================================================================== DOM

  const D = document;
  const OWN = "data-t3x";
  const SVG = "http://www.w3.org/2000/svg";
  const cleanups = [];
  const timers = new Set();
  let settings = readSettings(safeGet(SETTINGS_KEY));
  let lastState = null; // last /state response (shared by every surface)
  let route = parseRoute(location.hash);
  let routeToken = 0;
  let enteredAt = Date.now();
  let composerHasText = false;
  const readingTab = "tab-" + Date.now() + "-" + Math.random().toString(36).slice(2);
  let paused = false;
  let observer = null;
  const errors = [];
  const status = {}; // feature -> "on" | "missing" | "ambiguous" | "off"

  function safeGet(k) {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  }
  function saveSettings() {
    checkCancel("options");
    checkVersionReady.then(() => checkWake(true));
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch {}
  }
  function noteError(where, error) {
    const now = Date.now();
    errors.push(now);
    while (errors.length && now - errors[0] > 60e3) errors.shift();
    try {
      console.warn(`[t3-extras] ${where}:`, error);
    } catch {}
    if (errors.length > 10 && !paused) {
      paused = true;
      observer?.disconnect();
      console.warn("[t3-extras] paused after repeated errors; Shift-Cmd-R to retry");
    }
  }
  const guarded = (where, fn) => (...a) => {
    try {
      return fn(...a);
    } catch (e) {
      noteError(where, e);
    }
  };
  function every(ms, fn) {
    const id = setInterval(guarded("timer", fn), ms);
    timers.add(id);
    return id;
  }
  function later(ms, fn) {
    const id = setTimeout(() => {
      timers.delete(id);
      guarded("timer", fn)();
    }, ms);
    timers.add(id);
    return id;
  }
  function listen(target, type, fn, opts) {
    const g = guarded(type, fn);
    target.addEventListener(type, g, opts);
    cleanups.push(() => target.removeEventListener(type, g, opts));
  }

  /** Element builder: text only (never innerHTML), so titles and paths can't inject markup. */
  function h(tag, attrs = {}, ...kids) {
    const el = D.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === "class") el.className = v;
      else if (k === "text") el.textContent = v;
      else if (k.startsWith("on")) el.addEventListener(k.slice(2), guarded(k, v));
      else el.setAttribute(k, v === true ? "" : String(v));
    }
    for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) el.append(kid.nodeType ? kid : D.createTextNode(String(kid)));
    return el;
  }
  /** SVG builder, numbers rounded to 0.1 px. */
  function s(tag, attrs = {}, ...kids) {
    const el = D.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === "text") el.textContent = v;
      else el.setAttribute(k, typeof v === "number" ? String(Math.round(v * 10) / 10) : String(v));
    }
    for (const kid of kids.flat()) if (kid) el.append(kid);
    return el;
  }
  const pts = (list) => list.map(([x, y]) => `${Math.round(x * 10) / 10},${Math.round(y * 10) / 10}`).join(" ");

  const usable = (el) => Boolean(el && el.isConnected && !el.closest("[inert]") && el.getClientRects().length > 0);
  /** The single visible match, or null when there are none ("missing") or several ("ambiguous"). */
  function single(sel, root = D) {
    let pick = null;
    for (const el of root.querySelectorAll(sel)) {
      if (!usable(el) || el.closest(`[${OWN}]`)) continue;
      if (pick) return { el: null, why: "ambiguous" };
      pick = el;
    }
    return { el: pick, why: pick ? "on" : "missing" };
  }

  // ---------- <html> switches for the CSS-only parts ----------

  const ROOT_ATTRS = ["data-t3x-title-fit", "data-t3x-selecting", "data-t3x-tight", "data-t3x-compact", "data-t3x-pinned-label", "data-t3x-fold", "data-t3x-older-open", "data-t3x-onerow", "data-t3x-title-lines", "data-t3x-gaps", "data-t3x-inline-icon", "data-t3x-project-full", "data-t3x-working", "data-t3x-result-groups", "data-t3x-fit", "data-t3x-snoozed-hat", "data-t3x-settled-done", "data-t3x-last-msg", "data-t3x-keep-sidebar", "data-t3x-marker", "data-t3x-footer-team", "data-t3x-footer-made", "data-t3x-footer-made-group", "data-t3x-footer-made-badges", "data-t3x-footer-made-preview", "data-t3x-mac-app", "data-t3x-fh", "data-t3x-fb", "data-t3x-fm", ...TARGETS.map((t) => `data-t3x-ft-${t}`)];
  // T3 owns wrapping for the rest of the window's lifetime once a customizable row appears.
  let nativeTitles = false;
  function applyRootAttrs() {
    const r = D.documentElement;
    for (const [name, value] of Object.entries(rootAttrs(settings, nativeTitles))) (value === null ? r.removeAttribute(name) : r.setAttribute(name, value));
    if (!settings.fitTitles) r.removeAttribute(TITLE_FIT);
    if (!settings.compactThreads) hideProjectTip();
    if (!settings.showLastMessageTime) hideTimeHint();
    // Initial load, local edits (including Reset) and changes from another window all pass here.
    detailsSync();
  }

  // ---------- T3's narrow-window sidebar ----------
  // Under 768 px wide, T3 swaps the docked sidebar for a pop-over that starts hidden. Its sidebar
  // asks matchMedia(NARROW_SIDEBAR_QUERY) on every render, so with auto-hide off that one query
  // answers "not narrow"; extras.css then shows the docked sidebar, and T3's own width rule
  // (at least 640 px left for the chat) narrows it. Every other query passes through untouched.
  function narrowQueryList(real, keep) {
    return {
      get matches() { return keep() ? false : real.matches; },
      get media() { return real.media; },
      get onchange() { return real.onchange; },
      set onchange(fn) { real.onchange = fn; },
      addEventListener: (...a) => real.addEventListener(...a),
      removeEventListener: (...a) => real.removeEventListener(...a),
      addListener: (fn) => real.addListener(fn),
      removeListener: (fn) => real.removeListener(fn),
      dispatchEvent: (e) => real.dispatchEvent(e),
    };
  }
  /** Wraps window.matchMedia once; returns the undo. keep() is read on every call. */
  function wrapMatchMedia(win, keep) {
    const current = win.matchMedia;
    if (typeof current !== "function") return () => {};
    const native = current.t3xNative || current; // never wrap a copy left by an older load
    const wrapped = function matchMedia(query) {
      const real = native.call(win, query);
      return String(query).trim() === NARROW_SIDEBAR_QUERY ? narrowQueryList(real, keep) : real;
    };
    wrapped.t3xNative = native;
    win.matchMedia = wrapped;
    return () => {
      if (win.matchMedia === wrapped) win.matchMedia = native;
    };
  }
  /** T3 only re-reads the query when its sidebar renders, so nudge each sidebar store: open the
   *  pop-over and close it again in one task (React renders once, closed). Uses the sidebar
   *  context's own setOpenMobile, found from the wrapper's React fiber. Returns how many it reached. */
  function refreshNarrowSidebar(doc, fiberOf) {
    let reached = 0;
    for (const el of doc.querySelectorAll('[data-slot="sidebar-wrapper"]')) {
      for (let f = fiberOf(el), i = 0; f && i < 6; f = f.return, i++) {
        const v = f.memoizedProps?.value;
        if (!v || typeof v.setOpenMobile !== "function" || typeof v.openMobile !== "boolean") continue;
        try {
          if (!v.openMobile) v.setOpenMobile(true);
          v.setOpenMobile(false);
          reached++;
        } catch {}
        break;
      }
    }
    return reached;
  }
  const footerSeen = new WeakSet(); // footer team lists already handled in start-folded mode

  // Dynamic values live in one owned <style> (never on T3's own elements).
  const dyn = h("style", { [OWN]: "dyn", id: "t3x-dyn" });
  D.head.append(dyn);
  const dynVals = { mark: null, hdrW: 0 };
  function writeDyn() {
    const bases = Object.entries(roleBases).map(([k, v]) => `--t3x-base-${k}:${v};`).join("");
    dyn.textContent = `:root{${dynVals.mark ? `--t3x-mark:${dynVals.mark};` : ""}--t3x-hdr-w:${Math.ceil(dynVals.hdrW)}px;${bases}}`;
  }

  // ---------- compact threads: the project tooltip ----------
  // Compact rows hide the project name and the branch line; hovering the project icon shows both.
  // The text comes from T3's own (hidden) row nodes.
  let projectTip = null, projectTipFor = null, projectTipTimer = 0;
  function projectIconOf(node) {
    if (!D.documentElement.hasAttribute("data-t3x-compact")) return null;
    return node?.closest?.('[data-testid="sidebar-row-card"] > div.relative > div:first-child > .size-4') ?? null;
  }
  function projectTipText(icon) {
    const content = icon.parentElement?.parentElement;
    const name = content?.firstElementChild?.querySelector(":scope > span.min-w-0.flex-1")?.textContent.trim() || "";
    const meta = content?.children[2];
    const branch = meta?.querySelector(":scope > span.flex.flex-1:not(.truncate)")?.textContent.trim() || "";
    const machine = meta?.querySelector(":scope > span.flex-1.truncate")?.textContent.trim() || "";
    const diff = meta?.querySelector(":scope > span.font-mono")?.textContent.replace(/\s+/g, " ").trim() || "";
    return { name, detail: [branch ? `Branch: ${branch}` : machine, diff].filter(Boolean).join(" · ") };
  }
  function hideProjectTip() {
    if (projectTipTimer) { clearTimeout(projectTipTimer); timers.delete(projectTipTimer); projectTipTimer = 0; }
    projectTipFor = null;
    projectTip?.remove();
    projectTip = null;
  }
  function showProjectTip(icon) {
    const { name, detail } = projectTipText(icon);
    if (!name && !detail) return;
    hideTimeHint();
    projectTip?.remove();
    projectTip = h("div", { [OWN]: "project-tip", class: "t3x-ptip", role: "tooltip" },
      name ? h("strong", { text: name }) : null, detail ? h("span", { class: "t3x-ptip-sub", text: detail }) : null);
    D.body.append(projectTip);
    const r = icon.getBoundingClientRect(), w = projectTip.offsetWidth, ht = projectTip.offsetHeight;
    projectTip.style.left = `${Math.max(4, Math.min(r.left - 4, innerWidth - w - 4))}px`;
    projectTip.style.top = `${r.bottom + ht + 10 > innerHeight ? Math.max(4, r.top - ht - 6) : r.bottom + 6}px`;
  }
  listen(D, "pointerover", (e) => {
    const icon = projectIconOf(e.target);
    if (icon && icon === projectTipFor) return;
    hideProjectTip();
    if (!icon) return;
    projectTipFor = icon;
    projectTipTimer = later(250, () => {
      projectTipTimer = 0;
      if (projectTipFor === icon && icon.isConnected && projectIconOf(icon)) showProjectTip(icon);
    });
  }, true);
  listen(D, "pointerout", (e) => { if (!e.relatedTarget) hideProjectTip(); }, true);
  listen(D, "pointerdown", hideProjectTip, true);
  listen(D, "scroll", hideProjectTip, true);
  listen(W, "blur", hideProjectTip);

  /** Selected-row marker colour: T3's primary when it stands out against the sidebar, else the text colour. */
  function toRgb(color) {
    const c = D.createElement("canvas");
    c.width = c.height = 1;
    const x = c.getContext("2d");
    x.fillStyle = "#000";
    x.fillStyle = color;
    x.fillRect(0, 0, 1, 1);
    const [r, g, b] = x.getImageData(0, 0, 1, 1).data;
    return [r, g, b];
  }
  function updateMarkColor() {
    const side = D.querySelector('[data-slot="sidebar-inner"]') ?? D.body;
    const cs = getComputedStyle(D.documentElement);
    const primary = cs.getPropertyValue("--primary").trim();
    const fg = cs.getPropertyValue("--sidebar-foreground").trim() || cs.getPropertyValue("--foreground").trim();
    const bg = getComputedStyle(side).backgroundColor;
    let pick = fg || "currentColor";
    if (primary && bg) {
      try {
        if (contrast(toRgb(primary), toRgb(bg)) >= 3) pick = primary;
      } catch {}
    }
    if (pick !== dynVals.mark) {
      dynVals.mark = pick;
      writeDyn();
    }
  }

  // ---------- server state ----------

  // Teardown bookkeeping: once disposed, no late response, animation frame or font callback
  // may render or mount anything again.
  let disposed = false;
  const requests = new Set(); // AbortControllers of in-flight fetches
  let rafId = 0;

  let inflight = null; // { token, p }
  async function fetchState({ fresh = false } = {}) {
    if (disposed) return;
    if (inflight && !fresh && inflight.token === routeToken) return inflight.p;
    const token = routeToken; // changes on navigation and on teardown
    const sentRoute = { ...route };
    const thread = sentRoute.kind === "thread" ? sentRoute.threadId : "";
    const env = sentRoute.kind === "thread" ? sentRoute.environmentId : "";
    const ctrl = new AbortController();
    requests.add(ctrl);
    const kill = setTimeout(() => ctrl.abort(), fresh ? 20e3 : 10e3);
    const current = () => !disposed && token === routeToken;
    const p = fetch(`${BASE}state?thread=${encodeURIComponent(thread)}&env=${encodeURIComponent(env)}${fresh ? "&fresh=1" : ""}`, { cache: "no-store", signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`state ${r.status}`))))
      .then((st) => {
        if (!current()) return; // a response for the previous thread, or for a torn-down copy
        const priorBuild = lastState?.t3Build?.full, priorMain = lastState?.t3MainJs;
        const firstLocalView = st.localEnvironmentId && st.localEnvironmentId !== lastState?.localEnvironmentId;
        lastState = { ...st, claudeRoute: effectiveClaudeRoute(st, sentRoute, parseRoute(location.hash)), receivedAt: Date.now() };
        if (firstLocalView) fetchSettle(true);
        if (priorBuild !== st.t3Build?.full || priorMain !== st.t3MainJs) checkCancel("build");
        checkVersionReady.then(() => checkWake());
        render();
        readT3Cache();
      })
      .catch(() => {
        if (!current()) return;
        // The service didn't answer (or answered with an error): keep the old numbers, marked stale now.
        lastState = { ...(lastState ?? {}), transportFailedAt: Date.now() };
        render();
      })
      .finally(() => {
        clearTimeout(kill);
        requests.delete(ctrl);
        if (inflight?.p === p) inflight = null;
      });
    if (!fresh) inflight = { token, p };
    return p;
  }

  function syncUsageMarker() {
    if (!D || typeof D.querySelectorAll !== "function") return;
    const hash = String(location.hash ?? "");
    const wanted = new Set();
    if (usagePageHash(hash)) {
      for (const el of D.querySelectorAll("div.mx-auto.flex.w-full.flex-col")) {
        const heading = el.querySelector("h1");
        if (usageContainerMatches(el.className, heading ? heading.textContent : "", hash)) {
          el.setAttribute("data-t3x-usage-page", "1");
          wanted.add(el);
        }
      }
    }
    for (const el of D.querySelectorAll("[data-t3x-usage-page]")) {
      if (!wanted.has(el)) el.removeAttribute("data-t3x-usage-page");
    }
  }
  // T3 saves drafts after an input debounce. Only signal a local departure,
  // never focus loss, an open tab, a settings refresh, or a changed reply.
  function hasUnsentDraft(env, tid) {
    try {
      return hasDraft(localStorage.getItem("t3code:composer-drafts:v1"), env, tid);
    } catch { return true; }
  }
  function readingView() {
    const q = new URLSearchParams({tab: readingTab});
    const env = lastState?.localEnvironmentId;
    const current = parseRoute(location.hash);
    if (!env || current.kind === "unknown") { q.set("unknown","1"); return q; }
    const active = current.kind === "thread" && normId(current.environmentId) === normId(env) && current.threadId;
    if (active) q.set("active", active);
    try {
      const ids = draftIds(localStorage.getItem("t3code:composer-drafts:v1"), env);
      for (const marker of D.querySelectorAll('[data-testid^="sidebar-draft-indicator-"]')) {
        const tid = extractRowThreadId(marker.closest("li"), env) || marker.dataset.testid.slice("sidebar-draft-indicator-".length);
        if (tid) ids.add(tid);
      }
      if (active && D.querySelector('[data-testid="composer-editor"]')?.textContent?.trim()) ids.add(active);
      if (ids.size > 50 || [...ids].some(id => !/^[A-Za-z0-9:%._-]{1,200}$/.test(id))) q.set("unknown","1");
      else for (const id of ids) q.append("draft", id);
    } catch { q.set("unknown","1"); }
    return q;
  }
  function leaveReply(previous, next) {
    if (!isLocalThread() || previous.threadId === next.threadId || !settleData?.ok) return;
    const { threadId: tid, environmentId: env } = previous;
    const info = settleData.threads[tid];
    if (!info?.replyId || !info.onLeave || info.holdMode === "keep" || info.pinned) return;
    const now = Date.now();
    if (D.visibilityState !== "visible" || !D.hasFocus() || now - enteredAt < 1500 ||
        (info.replyAt && now - info.replyAt < 2000)) return;
    const token = routeToken + 1;
    later(750, () => {
      if (disposed || token !== routeToken || parseRoute(location.hash).threadId === tid || hasUnsentDraft(env, tid)) return;
      const latest = settleData?.threads?.[tid];
      if (latest?.replyId !== info.replyId || !latest.onLeave || latest.holdMode === "keep") return;
      applyReadHold(tid, "leave", info.replyId);
    });
  }
  function checkRoute() {
    if (disposed) return false;
    syncUsageMarker();
    const next = parseRoute(location.hash);
    if (JSON.stringify(next) === JSON.stringify(route)) return false;
    leaveReply(route, next);
    route = next;
    composerHasText = false;
    enteredAt = Date.now();
    routeToken++;
    fetchSettle(true);
    checkCancel("hash");
    checkVersionReady.then(() => checkWake(true));
    if (lastState) lastState = { ...lastState, claudeRoute: "hub", claudeRouteFor: null, claudeRouteEnv: null, handover: { ...(lastState.handover ?? {}), chain: null } }; // clear on navigation
    if (pop?.kind === "chain" || pop?.kind === "handover") closePopover();
    checkUI();
    fetchState();
    return true;
  }

  const isLocalThread = () =>
    route.kind === "thread" && Boolean(lastState?.localEnvironmentId) && normId(lastState.localEnvironmentId) === normId(route.environmentId);
  /** Why handover can't be offered here, or null. Unknown locality counts as "not here". */
  const handoverBlocker = () =>
    handoverGate(lastState) ? handoverGate(lastState)
    : route.kind === "draft" ? "Not on a draft: send the first message, then hand over."
      : route.kind !== "thread" ? "Open a thread first."
      : !lastState ? "Waiting for the add-ons service to say which threads run on this Mac."
      : !lastState.localEnvironmentId ? "Can't tell whether this thread runs on this Mac (T3's environment id couldn't be read)."
      : !isLocalThread() ? "This thread runs on another machine; handover works for threads on this Mac."
      : null;

  // ---------- T3's own quota readings: its IndexedDB, read only ----------
  // Database t3code:connection-runtime, store server-config, key = this Mac's environment id.
  // Never created, upgraded or written: no version passed to open(); an upgrade (= the database
  // doesn't exist) is aborted; one readonly transaction, then the connection is closed at once.

  const T3_DB = "t3code:connection-runtime";
  const T3_STORE = "server-config";
  let t3 = { state: "waiting", labs: null, readAt: null, failedAt: null };
  let t3Inflight = null;

  // Every read in flight, so teardown can abort it. Each read's cleanup (one place): clear its
  // timer, abort its transaction if still open, close its connection.
  const t3Pending = new Set();
  function t3Get(key) {
    return new Promise((resolve, reject) => {
      let done = false;
      let db = null;
      let tx = null;
      let timer = null;
      const cleanup = () => {
        if (timer !== null) clearTimeout(timer);
        timer = null;
        if (tx) {
          try {
            tx.abort();
          } catch {}
        }
        tx = null;
        if (db) {
          try {
            db.close();
          } catch {}
        }
        db = null;
      };
      const finish = (fn, v) => {
        if (done) return;
        done = true;
        t3Pending.delete(stop);
        cleanup();
        fn(v);
      };
      const stop = () => finish(reject, new Error("stopped"));
      if (disposed) return reject(new Error("disposed"));
      let req;
      try {
        req = indexedDB.open(T3_DB);
      } catch (e) {
        return reject(e);
      }
      t3Pending.add(stop);
      timer = setTimeout(() => finish(reject, new Error("timeout")), 5000);
      req.onupgradeneeded = () => {
        try {
          req.transaction.abort(); // the database didn't exist: don't create it
        } catch {}
        finish(resolve, undefined);
      };
      req.onblocked = () => finish(reject, new Error("blocked"));
      req.onerror = () => finish(reject, req.error);
      req.onsuccess = () => {
        const conn = req.result;
        if (done || disposed) {
          try {
            conn.close(); // a late open (after a timeout or teardown) is closed at once
          } catch {}
          return finish(reject, new Error("late"));
        }
        db = conn;
        db.onversionchange = () => finish(reject, new Error("versionchange")); // never hold up a T3 upgrade
        try {
          if (!db.objectStoreNames.contains(T3_STORE)) return finish(resolve, undefined);
          tx = db.transaction(T3_STORE, "readonly");
          const g = tx.objectStore(T3_STORE).get(key);
          g.onsuccess = () => {
            const v = g.result;
            tx = null; // finished: nothing to abort
            finish(resolve, v);
          };
          g.onerror = () => finish(reject, g.error);
          tx.onabort = () => finish(reject, tx?.error ?? new Error("abort"));
        } catch (e) {
          finish(reject, e);
        }
      };
    });
  }

  function readT3Cache() {
    if (disposed || t3Inflight) return t3Inflight;
    const envId = lastState?.localEnvironmentId;
    t3Inflight = (async () => {
      if (!envId) return { state: "noenv" };
      if (typeof indexedDB === "undefined" || typeof indexedDB.databases !== "function") return { state: "unsupported" };
      const list = await indexedDB.databases();
      if (disposed) return { state: "disposed" }; // never open after teardown
      if (!list.some((d) => d && d.name === T3_DB)) return { state: "absent" };
      const raw = await t3Get(envId);
      if (disposed) return { state: "disposed" };
      return projectT3Config(raw, envId);
    })()
      .catch(() => ({ state: "error" }))
      .then(guarded("t3cache", (res) => {
        if (disposed) return;
        const now = Date.now();
        if (res.state === "ok") {
          t3 = { state: "ok", labs: labsFromT3(res, now), readAt: now, failedAt: null };
          logT3History(t3.labs);
        } else {
          // Keep the last good numbers (each carries its own checkedAt), marked stale.
          t3 = { ...t3, state: res.state, failedAt: t3.labs ? now : null };
        }
        render();
      }))
      .finally(() => {
        t3Inflight = null;
      });
    return t3Inflight;
  }

  // ---------- usage history: our own IndexedDB ring ----------
  // t3x-usage-history / samples, key [series, ts], index ts. One writer queue; at most one sample
  // per series per 10 min (checked inside the write transaction, so two T3 windows can't double
  // up); 15 days; record cap (and a per-record size cap, so a byte cap); bounded reads. Errors
  // are swallowed: the strip then shows only what it can estimate.

  const HIST_DB = "t3x-usage-history";
  const HIST_STORE = "samples";
  let histQueue = Promise.resolve();
  let histErrors = 0;
  let histCount = null;
  let histPrunedAt = 0;
  const histLast = new Map();
  const histBroken = () => histErrors >= 3 || typeof indexedDB === "undefined";

  function histOpen() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(HIST_DB, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(HIST_STORE)) db.createObjectStore(HIST_STORE, { keyPath: ["s", "ts"] }).createIndex("ts", "ts");
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => db.close();
        resolve(db);
      };
      req.onerror = () => reject(req.error);
      req.onblocked = () => reject(new Error("blocked"));
    });
  }
  function histTx(db, mode, body) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(HIST_STORE, mode);
      let result;
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error("abort"));
      result = body(tx.objectStore(HIST_STORE), (v) => (result = v));
    });
  }
  function histPrune(db) {
    return histTx(db, "readwrite", (store) => {
      const idx = store.index("ts");
      const old = idx.openCursor(IDBKeyRange.upperBound(Date.now() - HIST.keepMs));
      old.onsuccess = () => {
        const c = old.result;
        if (c) {
          c.delete();
          c.continue();
        } else countAndTrim(); // only once the expired ones are gone
      };
      const countAndTrim = () => {
        const n = store.count();
        n.onsuccess = () => {
          histCount = n.result;
          let extra = n.result - HIST.maxRecords;
          if (extra <= 0) return;
          const o = idx.openCursor();
          o.onsuccess = () => {
            const c = o.result;
            if (c && extra-- > 0) {
              c.delete();
              c.continue();
            }
          };
        };
      };
    });
  }
  function histWrite(samples) {
    if (histBroken() || disposed) return;
    const due = samples.filter((x) => x && x.ts - (histLast.get(x.s) ?? 0) >= HIST.everyMs && JSON.stringify(x).length <= HIST.maxRecordBytes);
    if (!due.length) return;
    for (const x of due) histLast.set(x.s, x.ts);
    histQueue = histQueue
      .then(async () => {
        const db = await histOpen();
        try {
          await histTx(db, "readwrite", (store) => {
            for (const x of due) {
              const c = store.openCursor(IDBKeyRange.bound([x.s, -Infinity], [x.s, Infinity]), "prev");
              c.onsuccess = () => {
                const last = c.result?.value;
                if (!last || x.ts - last.ts >= HIST.everyMs) store.put(x);
              };
            }
          });
          if (histCount === null || histCount + due.length > HIST.maxRecords - 50 || Date.now() - histPrunedAt > HOUR) {
            histPrunedAt = Date.now();
            await histPrune(db);
          } else histCount += due.length;
        } finally {
          db.close();
        }
      })
      .catch(() => {
        histErrors++;
      });
  }
  function histRead(series, since) {
    if (histBroken()) return Promise.resolve([]);
    return histQueue.then(async () => {
      const db = await histOpen();
      try {
        return await histTx(db, "readonly", (store, set) => {
          const r = store.getAll(IDBKeyRange.bound([series, since], [series, Infinity]), HIST.maxPerSeries);
          r.onsuccess = () => set(r.result);
        });
      } finally {
        db.close();
      }
    }).catch(() => {
      histErrors++;
      return [];
    });
  }
  function logT3History(labs) {
    const samples = [];
    for (const lab of Object.values(labs ?? {})) {
      if (!lab.live) continue;
      for (const w of lab.windows) {
        const model = scopedModelOf(w.id);
        const role = w.role === "long" || w.role === "short" ? w.role : model ? `scoped:${model}` : null;
        if (!role || !known(w.fetchedAt) || !known(w.usedPct)) continue;
        samples.push({ s: `${lab.id}:${role}`, ts: w.fetchedAt, used: Math.round(w.usedPct * 100) / 100, resetsAt: w.resetsAt ?? null, lengthSec: w.lengthSec ?? null });
      }
    }
    histWrite(samples);
  }

  // History for the detail: our ring + the service's lab-usage log, merged; refreshed at most every minute.
  let history = { at: 0, bySeries: {}, loading: null };
  function loadHistory(vs) {
    if (history.loading || Date.now() - history.at < 60e3) return history.loading;
    const since = Date.now() - HIST.keepMs;
    const ctrl = new AbortController();
    requests.add(ctrl);
    const srv = fetch(`${BASE}history?since=${since}`, { cache: "no-store", signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => (Array.isArray(j?.samples) ? j.samples.slice(-HIST.maxPerSeries * 8) : []))
      .catch(() => [])
      .finally(() => requests.delete(ctrl));
    const ids = compactLabs(vs).flatMap((v) => [`${v.id}:long`, ...(v.fable ? [`${v.id}:scoped:fable`] : [])]);
    history.loading = Promise.all([srv, ...ids.map((id) => histRead(id, since))])
      .then(guarded("history", ([server, ...mine]) => {
        if (disposed) return;
        const bySeries = {};
        ids.forEach((id, i) => {
          bySeries[id] = mergeSeries(mine[i], server.filter((x) => x && x.s === id));
        });
        history = { at: Date.now(), bySeries, loading: null };
        if (pop?.kind === "usage") fillPopover();
      }))
      .finally(() => {
        history.loading = null;
      });
    return history.loading;
  }

  // ---------- the one model every usage place reads ----------

  function hubOptions(now) {
    const claudeHub = toolGates(lastState).labUsage ? lastState?.usage?.claudeHub : null;
    return { claudeHub, route: effectiveClaudeRoute(lastState, route, parseRoute(location.hash)),
      carrierStale: hubCarrierStale(claudeHub, now, { labUsage: labFailure(lastState, lastState?.transportFailedAt) })
        || figureStale(lastState?.usage?.fetchedAt, now, STALE_MS) };
  }

  function currentViews(now = Date.now()) {
    const fails = {
      labUsage: labFailure(lastState, lastState?.transportFailedAt ?? null),
      antigravity: antigravityFailure(lastState, lastState?.transportFailedAt ?? null),
      grok: grokFailure(lastState, lastState?.transportFailedAt ?? null),
      t3: t3.failedAt,
    };
    return views(mergeLabs(t3.labs, labsForMerge(lastState), { now, fails, ...hubOptions(now), claudeInstances: lastState?.claudeInstances }), now, fails);
  }

  // ---------- B glyphs ----------

  function bSvg(v, width, height, size) {
    if (!v?.hasData) return s("svg", { class: `t3x-b${v.stale ? " t3x-dim" : ""}`, width, height, viewBox: `0 0 ${width} ${height}`, "aria-hidden": "true", focusable: "false" },
      s("text", { x: width / 2, y: height / 2, "text-anchor": "middle", "dominant-baseline": "central", "font-size": height, fill: v.colour, text: "—" }));
    const g = bGeometry(v, width, height, size);
    const kids = [
      s("rect", { class: "t3x-b-track", x: g.track.x, y: g.track.y, width: g.track.w, height: g.track.h, rx: g.track.r }),
    ];
    if (g.fillW > 0) kids.push(s("rect", { class: "t3x-b-fill", x: 0, y: g.track.y, width: g.fillW, height: g.track.h, rx: g.track.r, fill: v.colour }));
    if (g.fable) {
      const f = g.fable;
      const thin = [];
      thin.push(s("rect", { class: "t3x-b-track", x: f.track.x, y: f.track.y, width: f.track.w, height: f.track.h, rx: f.track.r }));
      if (f.zero) thin.push(s("rect", { class: v.hub && !known(v.stopLeft) ? "t3x-b-end" : "t3x-b-zero", x: f.zero.x, y: f.zero.y, width: f.zero.w, height: f.zero.h, rx: 1 }));
      if (f.fillW > 0) thin.push(s("rect", { class: "t3x-b-fill", x: 0, y: f.track.y, width: f.fillW, height: f.track.h, rx: f.track.r, fill: v.colour }));
      kids.push(s("g", { class: v.hub && v.barScoped?.stale ? "t3x-dim" : null }, thin));
    }
    if (g.stop) kids.push(s("line", { class: "t3x-b-stop", x1: g.stop.x, x2: g.stop.x, y1: g.stop.y1, y2: g.stop.y2 }));
    if (g.needle) kids.push(s("line", { class: "t3x-b-needle", x1: g.needle.x, x2: g.needle.x, y1: g.needle.y1, y2: g.needle.y2 }));
    if (g.needleBelow) kids.push(s("line", { class: "t3x-b-needle", x1: g.needleBelow.x, x2: g.needleBelow.x, y1: g.needleBelow.y1, y2: g.needleBelow.y2 }));
    if (g.tank && !g.tank.twin) {
      const t = g.tank;
      const lh = t.h * t.level;
      kids.push(
        s("rect", { class: "t3x-b-tank", x: t.x, y: 0.5, width: t.w, height: t.h - 1, rx: t.r }),
        lh > 0 ? s("rect", { class: `t3x-b-level${t.amber ? " t3x-amber" : ""}`, x: t.x + 1, y: t.h - 0.5 - Math.max(0, lh - 1), width: t.w - 2, height: Math.max(0, lh - 1), rx: Math.max(0, t.r - 1), fill: t.amber ? null : v.colour }) : null,
        t.blocked ? s("line", { class: "t3x-b-blocked", x1: t.x, x2: t.x + t.w, y1: t.h - 1, y2: 1 }) : null,
      );
    } else if (g.tank) {
      const t = g.tank;
      const lh = t.h * t.level;
      kids.push(
        s("rect", { class: "t3x-b-tank", x: t.x, y: 0.5, width: t.w, height: t.h, rx: t.r }),
        lh > 1 ? s("rect", { class: `t3x-b-level${t.amber ? " t3x-amber" : ""}`, x: t.x + 1, y: t.h - Math.max(0, lh - 1), width: t.w - 2, height: Math.max(0, lh - 1), rx: Math.max(0, t.r - 1), fill: t.amber ? null : v.colour }) : null,
        t.blocked ? s("line", { class: "t3x-b-blocked", x1: t.x, x2: t.x + t.w, y1: 0.5 + t.h, y2: 1 }) : null,
      );
    }
    return s("svg", { class: `t3x-b${v.stale ? " t3x-dim" : ""}`, width, height, viewBox: `0 0 ${width} ${height}`, "aria-hidden": "true", focusable: "false" }, kids);
  }

  // ---------- D strips ----------

  function dSvg(v, samples, now, width, height, fableSamples) {
    const g = dGeometry(v, samples, now, width, height, fableSamples);
    if (!g) return null;
    const kids = [
      s("rect", { class: "t3x-d-bg", x: 0, y: 0, width, height: g.plotH, rx: 3 }),
      s("polyline", { class: "t3x-d-pace", points: pts(g.pace) }),
      s("line", { class: "t3x-d-now", x1: g.nowX, x2: g.nowX, y1: 0, y2: height }),
    ];
    if (g.estimate) kids.push(s("polyline", { class: "t3x-d-est", points: pts(g.estimate), stroke: v.colour }));
    for (const seg of g.segs) {
      kids.push(seg.length > 1 ? s("polyline", { class: "t3x-d-run", points: pts(seg), stroke: v.colour }) : s("circle", { class: "t3x-d-dot", cx: seg[0][0], cy: seg[0][1], r: 1.4, fill: v.colour }));
    }
    if (g.proj) kids.push(s("polyline", { class: "t3x-d-proj", points: pts(g.proj), stroke: v.colour }));
    if (g.fableEstimate) kids.push(s("polyline", { class: "t3x-d-est t3x-d-fable", points: pts(g.fableEstimate), stroke: v.colour }));
    for (const seg of g.fableSegs ?? []) {
      kids.push(seg.length > 1 ? s("polyline", { class: "t3x-d-fable", points: pts(seg), stroke: v.colour }) : s("circle", { class: "t3x-d-dot", cx: seg[0][0], cy: seg[0][1], r: 1.2, fill: v.colour }));
    }
    if (g.fableCur) {
      kids.push(s("circle", { class: "t3x-d-fable-cur", cx: g.fableCur[0], cy: g.fableCur[1], r: 2, fill: "var(--t3x-surface)", stroke: v.colour }));
      kids.push(s("text", { class: "t3x-d-name", x: g.fableCur[0] - 6, y: g.fableCur[1] - 5, "text-anchor": "end", text: "Fable" }));
    }
    if (g.cur) kids.push(s("circle", { class: "t3x-d-cur", cx: g.cur[0], cy: g.cur[1], r: 2.6, fill: v.colour }));
    if (g.fableCur && g.cur) kids.push(s("text", { class: "t3x-d-name", x: g.cur[0] - 6, y: g.cur[1] + 11, "text-anchor": "end", text: "All models" }));
    if (g.cross) {
      const { x, y } = g.cross;
      kids.push(s("path", { class: "t3x-d-cross", d: `M${x - 3.5} ${y - 3.5} L${x + 3.5} ${y + 3.5} M${x + 3.5} ${y - 3.5} L${x - 3.5} ${y + 3.5}` }));
    }
    // The short window's own lane: its true time span, filled to its own % used.
    if (g.laneH) {
      kids.push(s("rect", { class: "t3x-d-lane", x: 0, y: g.laneY, width, height: g.laneH, rx: 2 }));
      const right = g.lane && g.lane.x < 40;
      kids.push(s("text", { class: "t3x-d-lanelabel", x: right ? width - 3 : 3, y: g.laneY + g.laneH - 2, "text-anchor": right ? "end" : "start", text: v.shortTag }));
    }
    if (g.lane) {
      const l = g.lane;
      kids.push(
        s("rect", { class: "t3x-d-slot", x: l.x, y: g.laneY, width: Math.max(1, l.w), height: g.laneH }),
        s("rect", { class: `t3x-d-slot-fill${l.amber ? " t3x-amber" : ""}${l.blocked ? " t3x-blocked" : ""}`, x: l.x, y: g.laneY + g.laneH * (1 - l.fill), width: Math.max(1, l.w), height: g.laneH * l.fill, fill: l.amber || l.blocked ? null : v.colour }),
        s("rect", { class: "t3x-d-hit", x: l.hitX, y: g.laneY - 2, width: l.hitW, height: g.laneH + 4 }, s("title", { text: `${v.shortWord} window: ${v.blocked ? "blocked" : `${fmtPct(v.sp.used)} used`}, ${fmtWhen(windowBounds(v.short)?.start)} to ${fmtWhen(v.short.resetsAt)}` })),
      );
    }
    return s("svg", { class: `t3x-d${v.stale ? " t3x-dim" : ""}`, width, height, viewBox: `0 0 ${width} ${height}`, role: "img", "aria-label": `${v.name} ${v.longWord.toLowerCase()} usage over time. ${g.fc.text}` }, kids);
  }

  // ---------- popover (usage detail, chain history, add-ons panel) ----------

  let pop = null;
  function closePopover(restoreFocus = false) {
    rowCardHide();
    if (!pop) return;
    const { el, trigger, onClose } = pop;
    closeFontPreviews();
    pop = null;
    el.remove();
    trigger?.setAttribute("aria-expanded", "false");
    onClose?.();
    if (restoreFocus && trigger?.isConnected) trigger.focus();
  }
  function openPopover(trigger, kind, build, { width = 340, onClose } = {}) {
    if (pop && pop.kind === kind && pop.trigger === trigger) return closePopover(true);
    closePopover();
    const el = h("div", { [OWN]: "pop", class: "t3x-pop", role: "dialog", "aria-label": build.label, tabindex: "-1" });
    el.style.width = `${width}px`;
    D.body.append(el);
    movable(el, () => ({ kind, reset: place, done: place }), ".t3x-pop-head");
    pop = { el, trigger, kind, build, onClose };
    trigger.setAttribute("aria-expanded", "true");
    fillPopover();
    place();
    el.focus({ preventScroll: true });
  }
  function restorePanelFocus(focusKey, preferForward = false) {
    if (!pop || !focusKey) return;
    const next = pop.el.querySelector(`[data-focus="${CSS.escape(focusKey)}"]`);
    let focus = next;
    const match = /^(prev|next|minus|plus|reset)-(\w+)$/.exec(focusKey);
    const shelfMatch = /^shelf-(minus|plus|input|unit)-([a-z-]+?)(?:-(rows|min|hours|days|all|auto))?$/.exec(focusKey);
    if (match && (!next || next.disabled)) {
      const [, action, role] = match;
      const candidates = action === "minus" ? ["plus", "sel"] : action === "plus" ? ["minus", "sel"] : action === "reset" ? ["plus", "minus", "sel"] : ["sel"];
      focus = candidates.map((key) => pop.el.querySelector(`[data-focus="${key}-${role}"]`)).find((node) => node && !node.disabled);
    } else if (shelfMatch && (!next || next.disabled)) {
      const [, action, shelf] = shelfMatch;
      const candidates = action === "minus"
        ? (preferForward ? [`shelf-input-${shelf}`, `shelf-plus-${shelf}`, `shelf-unit-${shelf}-rows`] : [`shelf-plus-${shelf}`, `shelf-input-${shelf}`, `shelf-unit-${shelf}-rows`])
        : action === "plus"
          ? (preferForward ? [`shelf-unit-${shelf}-rows`, `shelf-unit-${shelf}-all`, `shelf-minus-${shelf}`, `shelf-input-${shelf}`] : [`shelf-minus-${shelf}`, `shelf-input-${shelf}`, `shelf-unit-${shelf}-rows`])
          : action === "input"
            ? [`shelf-unit-${shelf}-all`, `shelf-unit-${shelf}-rows`, `shelf-plus-${shelf}`, `shelf-minus-${shelf}`]
            : [`shelf-unit-${shelf}-all`, `shelf-unit-${shelf}-rows`, `shelf-input-${shelf}`];
      focus = candidates.map((key) => pop.el.querySelector(`[data-focus="${CSS.escape(key)}"]`)).find((node) => node && !node.disabled);
    }
    if (focus?.closest("[hidden]")) focus = pop.el.querySelector('[data-focus="font-interface"]');
    focus?.focus({ preventScroll: true });
  }
  function fillPopover(focusOverride, preferForward = false) {
    if (!pop) return;
    if (pop.kind === "panel" && panelTimeMenuOpen()) {
      panelRebuildPending = true;
      return;
    }
    rowCardHide(); // its row is about to be replaced
    const keep = pop.el.scrollTop;
    const focusKey = focusOverride !== undefined
      ? focusOverride
      : (D.activeElement?.closest?.(".t3x-pop") ? D.activeElement.getAttribute("data-focus") : null);
    pop.el.replaceChildren(...[pop.build()].flat(4).filter((n) => n !== null && n !== undefined && n !== false));
    if (settings.popMove) pop.el.querySelector(".t3x-pop-head")?.prepend(grip("this popup"));
    pop.el.scrollTop = keep;
    checkObserveBox();
    if (pop.kind === "panel") { warmSelectedNames(); watchFsHide(pop.el.querySelector(".t3x-fs")); }
    restorePanelFocus(focusKey, preferForward);
  }
  function place() {
    if (!pop) return;
    const spot = settings.popMove && settings.popSpots[pop.kind];
    if (spot) return placePopAt(pop.el, spot);
    const r = pop.trigger.getBoundingClientRect();
    const el = pop.el;
    const vw = innerWidth;
    const vh = innerHeight;
    const w = Math.min(el.offsetWidth, vw - 16);
    let left = Math.min(Math.max(8, r.left + r.width / 2 - w / 2), vw - w - 8);
    if (r.left < vw / 3) left = Math.max(8, Math.min(r.left, vw - w - 8)); // sidebar: align left
    const below = r.top < vh / 2;
    el.style.left = `${left}px`;
    el.style.maxHeight = `${Math.max(160, (below ? vh - r.bottom : r.top) - 16)}px`;
    if (below) {
      el.style.top = `${r.bottom + 6}px`;
      el.style.bottom = "";
    } else {
      el.style.bottom = `${vh - r.top + 6}px`;
      el.style.top = "";
    }
  }
  listen(D, "keydown", (e) => {
    if (e.key === "Escape" && pop) {
      if (pop.el.querySelector("select:open")) return; // native picker dismisses before its panel
      e.stopPropagation();
      suppressShelfCommit = true;
      try { closePopover(true); } finally { suppressShelfCommit = false; }
    }
  }, true);
  listen(D, "pointerdown", (e) => {
    if (pop && !pop.el.contains(e.target) && !pop.trigger.contains(e.target)) closePopover();
  }, true);
  listen(W, "resize", () => { closePopover(); preserveFontWorkspaceOnResize(); });

  // ---------- moving popups (popMove): drag by the top bar or ⠿, a spot remembered per kind ----------

  const NO_DRAG = "button:not(.t3x-grip), a, input, select, textarea, summary, label, [contenteditable]";
  const BIG_KEEP = Object.freeze({ w: 160, h: 48 }); // the Fonts window may hang off an edge, but this much of its header stays in
  const grip = (what) => h("button", { type: "button", class: "t3x-grip", "data-focus": "grip", "aria-label": `Move ${what}: drag, or arrow keys; Home puts it back`, title: "Drag to move · double-click the bar to put it back" }, "⠿");
  function saveSpot(kind, spot) {
    settings = readSettings(JSON.stringify({ ...settings, popSpots: { ...settings.popSpots, [kind]: spot } }));
    saveSettings();
  }
  function forgetSpot(kind) {
    const { [kind]: _, ...rest } = settings.popSpots;
    settings = readSettings(JSON.stringify({ ...settings, popSpots: rest }));
    saveSettings();
  }
  /** Move a fixed box to left/top, inside the window by margin m (keep: only that much of its top-left must stay in). */
  function moveBox(el, left, top, keep = null, m = 8) {
    const w = el.offsetWidth, ht = el.offsetHeight, vw = innerWidth, vh = innerHeight;
    left = keep ? clamp(left, keep.w - w, vw - keep.w) : clamp(left, m, Math.max(m, vw - w - m));
    top = keep ? clamp(top, 0, vh - keep.h) : clamp(top, m, Math.max(m, vh - ht - m));
    Object.assign(el.style, { left: `${left}px`, top: `${top}px`, right: "", bottom: "" });
  }
  /** The Find-fonts bar at its spot, pinned by that spot's edges (its width follows its text), inside the window. */
  function pinBar(el, spot, m = 8) {
    const x = clamp(spot.x, m, Math.max(m, innerWidth - el.offsetWidth - m)), y = clamp(spot.y, m, Math.max(m, innerHeight - el.offsetHeight - m));
    Object.assign(el.style, spot.ax === "l" ? { left: `${x}px`, right: "auto" } : { right: `${x}px`, left: "auto" }, spot.ay === "t" ? { top: `${y}px`, bottom: "auto" } : { bottom: `${y}px`, top: "auto" });
  }
  const spotXY = (el, spot) => [spot.ax === "l" ? spot.x : innerWidth - spot.x - el.offsetWidth, spot.ay === "t" ? spot.y : innerHeight - spot.y - el.offsetHeight];
  /** A popover at its saved spot, anchored to that spot's edges (one near the bottom grows upward, as from ✦). */
  function placePopAt(el, spot) {
    const m = 8, vw = innerWidth, vh = innerHeight, w = el.offsetWidth, y = Math.round(clamp(spot.y, m, Math.max(m, vh - 160 - m)));
    el.style.left = `${Math.round(clamp(spot.ax === "l" ? spot.x : vw - spot.x - w, m, Math.max(m, vw - w - m)))}px`;
    el.style.maxHeight = `${Math.max(160, vh - y - m)}px`;
    if (spot.ay === "t") Object.assign(el.style, { top: `${y}px`, bottom: "" });
    else Object.assign(el.style, { bottom: `${y}px`, top: "" });
  }
  /** Drag `box` by any `handles` element inside it (not its buttons or fields, except ⠿); arrow keys on ⠿ move it,
   *  Home or a double-click on the bar puts it back. The box itself holds the pointer capture, so a popup that
   *  rebuilds its header mid-drag keeps moving. `config()` gives { kind, keep, m, reset, done } at that moment. */
  function movable(box, config, handles) {
    const handleOf = (t) => { const hd = t?.closest?.(handles); return hd && box.contains(hd) && !t.closest(NO_DRAG) ? hd : null; };
    const put = (left, top) => { const c = config(); box.setAttribute("data-t3x-moved", ""); moveBox(box, left, top, c.keep, c.m); };
    const keepIt = () => { const c = config(); saveSpot(c.kind, spotFrom(box.getBoundingClientRect(), innerWidth, innerHeight)); c.done?.(); };
    const putBack = () => { const c = config(); forgetSpot(c.kind); c.reset(); };
    let downOnBar = false; // the box holds the capture, so a double-click's own target is the box, not the bar
    box.addEventListener("pointerdown", guarded("move-down", (e) => {
      downOnBar = !!handleOf(e.target);
      if (!settings.popMove || e.button !== 0 || !e.isPrimary || !downOnBar) return;
      e.preventDefault();
      const b = box.getBoundingClientRect(), dx = e.clientX - b.left, dy = e.clientY - b.top, id = e.pointerId;
      let moved = false;
      box.setAttribute("data-t3x-dragging", "");
      const move = (ev) => {
        if (ev.pointerId !== id || (!moved && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 3)) return;
        moved = true;
        put(ev.clientX - dx, ev.clientY - dy);
      };
      const end = (ev) => {
        if (ev.pointerId !== id) return;
        for (const [type, fn] of fns) box.removeEventListener(type, fn);
        box.removeAttribute("data-t3x-dragging");
        if (box.hasPointerCapture?.(id)) box.releasePointerCapture(id);
        if (moved) keepIt();
      };
      const fns = [["pointermove", move], ["pointerup", end], ["pointercancel", end], ["lostpointercapture", end]].map(([type, fn]) => [type, guarded(`move-${type}`, fn)]);
      for (const [type, fn] of fns) box.addEventListener(type, fn);
      try { box.setPointerCapture(id); } catch { /* the pointer already left */ }
    }));
    box.addEventListener("dblclick", guarded("move-reset", (e) => {
      if (!settings.popMove || !(downOnBar || handleOf(e.target))) return;
      e.preventDefault();
      putBack();
    }));
    box.addEventListener("keydown", guarded("move-key", (e) => {
      if (!settings.popMove || !e.target?.matches?.(".t3x-grip") || !box.contains(e.target)) return;
      const step = e.shiftKey ? 64 : 16, d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
      if (e.key !== "Home" && !d) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Home") return putBack();
      const b = box.getBoundingClientRect();
      put(b.left + d[0], b.top + d[1]);
      keepIt();
    }));
  }

  // ---------- usage detail (D, one strip per lab) ----------

  function usageDetail() {
    const now = Date.now();
    const vs = glanceLabs(currentViews(now), "row");
    const lu = lastState?.usage ?? {};
    const gates = toolGates(lastState);
    const luFailed = labFailure(lastState, lastState?.transportFailedAt ?? null);
    const agFailed = antigravityFailure(lastState, lastState?.transportFailedAt ?? null);
    const grokFailed = grokFailure(lastState, lastState?.transportFailedAt ?? null);
    const opts = typeof hubOptions === "function" ? hubOptions(now) : {};
    const summary = opts.claudeHub ? hubSummaryLine(vs, now, opts) : null;
    const tier = hubTierLine(vs.find((v) => v.id === "claude"), summary, now, { labUsage: luFailed });
    const heading = (v) => h("h3", {}, h("span", { class: "t3x-swatch", style: `background:${v.colour}` }), v.name,
      hubAccountTags(v, lastState?.claudeInstances, now).map((tag) => h("span", {
        class: tag === "unavailable" || tag.startsWith("cooling until") ? "t3x-hub-warn" : "t3x-hub-tag", text: tag,
      })), v.stale ? h("span", { class: "t3x-tag", text: "stale" }) : null);
    const width = 312;
    const section = (v) => {
      const fc = forecast(v, now);
      const samples = history.bySeries[`${v.id}:long`] ?? [];
      const lp = v.lp;
      const rows = [];
      rows.push(h("div", { class: "t3x-row" }, h("span", { class: "t3x-row-name", text: v.longWord }),
        h("span", { class: "t3x-row-val" }, h("b", { text: `${fmtPct(lp.left)} left` }),
          ` · ${known(v.long.usedPct) ? `${Math.round(v.long.usedPct)}%` : "—"} used · even pace ${known(lp.timeLeft) ? `${lp.timeLeft}% left` : "—"} · ${fmtReset(v.long.resetsAt, now)}`)));
      if (v.short) {
        rows.push(h("div", { class: "t3x-row" }, h("span", { class: "t3x-row-name", text: v.shortWord }),
          h("span", { class: "t3x-row-val" }, v.blocked
            ? h("b", { text: `blocked by the ${v.longAdj} limit until ${fmtWhen(v.long.resetsAt)}` })
            : [h("b", { text: `${fmtPct(v.sp.left)} left` }), ` · even pace ${known(v.sp.timeLeft) ? `${v.sp.timeLeft}% left` : "—"} · ${fmtReset(v.short.resetsAt, now)}${v.sp.pace === "ahead" ? " · ahead of its clock" : ""}`])));
      }
      const projectionLabel = multiForecast(v) ? "Week projection" : "Projection";
      if (gates.labUsage && fc.source === "lab-usage") rows.push(h("div", { class: "t3x-row" }, h("span", { class: "t3x-row-name", text: projectionLabel }), h("span", { class: "t3x-row-val", text: `about ${Math.round(v.long.projection)}% used at reset (lab-usage, allowing for manual resets)` })));
      else if (fc.source === "average") rows.push(h("div", { class: "t3x-row" }, h("span", { class: "t3x-row-name", text: projectionLabel }), h("span", { class: "t3x-row-val", text: `about ${Math.round(fc.endUsed)}% used at reset (average since the window started)` })));
      const coolingLabel = v.hub && hubAccountEval(v, now).fableCoolingLabel;
      const coolingWord = () => coolingLabel ? h("div", { class: "t3x-fable-cool", text: coolingLabel }) : null;
      for (const e of v.scoped ?? []) {
        const row = scopedRowText(e, v, now);
        rows.push(h("div", { class: `t3x-row${v.hub && e.stale ? " t3x-row-stale" : ""}` }, h("span", { class: "t3x-row-name", text: e.name }),
          h("span", { class: "t3x-row-val" }, e.model === "fable" ? coolingWord() : null, h("b", { text: row.lead }), row.rest ? ` · ${row.rest}` : "",
            row.second ? h("div", { text: row.second }) : null)));
      }
      for (const e of v.scopedNoReading ?? []) {
        rows.push(h("div", { class: "t3x-row" }, h("span", { class: "t3x-row-name", text: e.name }),
          h("span", { class: "t3x-row-val" }, e.model === "fable" ? coolingWord() : null, `${e.name}: no reading`)));
      }
      if (v.headersOnly || coolingLabel && !v.fable && !v.scopedNoReading?.some((e) => e.model === "fable")) {
        rows.push(h("div", { class: "t3x-row" }, h("span", { class: "t3x-row-name", text: "Fable" }), h("span", { class: "t3x-row-val" }, coolingWord(), "—")));
      }
      if (lp.bounds?.assumed) rows.push(h("div", { class: "t3x-muted", text: `Pace assumed: ${v.name} doesn't report its window length (taken as ${lp.bounds.assumed === "week" ? "7 days" : "the calendar month"} before the reset).` }));
      // Claude's tier and today's share; Codex's gate, level and resets (lab-usage), shown only from a fresh read.
      const vd = v.verdict;
      const vFresh = vd && v.verdictLive !== false && known(v.verdictAt) && now - v.verdictAt <= STALE_MS && !luFailed;
      if (gates.labUsage && vd && v.id === "claude" && (!v.hub || vd.tier != null || vd.tierName || vd.today || vd.stops?.length)) {
        const parts = claudeVerdictParts(vd, vFresh, tier);
        if (parts.length) rows.push(h("div", { class: "t3x-line", text: parts.join(" · ") }));
      }
      if (gates.labUsage && v.id === "codex") {
        rows.push(h("div", { class: "t3x-line" },
          vd && vFresh && vd.gate ? `gate: ${gateLabel(vd.gate.action)} (${vd.gate.action}${vd.gate.reason ? `, ${vd.gate.reason}` : ""})` : "gate — (needs a fresh live read)",
          vd?.level ? ` · ${vd.level}${known(vd.challengeDay) ? ` day ${vd.challengeDay}` : ""}` : "",
          known(v.resetCredits?.availableCount) ? ` · banked resets ${v.resetCredits.availableCount}${known(v.resetCredits.nextExpiresAt) ? ` (next expires ${new Date(v.resetCredits.nextExpiresAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })})` : ""}` : vd && vFresh && known(vd.resetsAvailable) ? ` · banked resets ${vd.resetsAvailable}` : "",
          vd && vFresh && known(vd.resetsAtRisk) ? (vd.resetsAtRisk ? ` · ${vd.resetsAtRisk} at risk` : " · none at risk") : ""));
      }
      // Also keeps only a per-model limit that has no row of its own. Each read limit has a row.
      const rowed = new Set([...(v.scoped ?? []), ...(v.scopedNoReading ?? [])].map((e) => e.model));
      // An extra window that is not a per-model limit stays here under its own label, as before.
      const extras = (v.windows ?? []).filter((w) => w.role === "extra" && known(w.usedPct) && !(scopedModelOf(w.id) && rowed.has(scopedModelOf(w.id))));
      if (extras.length) rows.push(h("div", { class: "t3x-muted" }, `Also: ${extras.map((w) => `${scopedModelOf(w.id) ? modelName(scopedModelOf(w.id)) : (w.label ?? w.id)} ${Math.round(100 - clamp(w.usedPct, 0, 100))}% left`).join(" · ")}`));
      if (v.note) rows.push(h("div", { class: "t3x-muted", text: v.note }));
      const blocks = forecastBlocks(v, now);
      const fableSamples = history.bySeries[`${v.id}:scoped:fable`] ?? [];
      return h("section", { class: `t3x-lab${v.stale ? " t3x-stale" : ""}` },
        heading(v),
        h("div", { class: "t3x-b-big", title: bTooltip(v, now) }, bSvg(v, width, 22, "lg")),
        dSvg(v, samples, now, width, 64, fableSamples),
        blocks.lines.map((line) => h("div", { class: `t3x-fc t3x-fc-${line.kind}`, text: line.text })),
        rows,
        h("div", { class: "t3x-muted", text: hubSourceText(v) ?? `${v.source === "t3" ? "T3's reading" : v.source === "antigravity-usage" ? "Antigravity reading" : v.source === "grok-usage" ? "Grok reading" : "lab-usage's reading"} ${fmtAge(v.age)}` }));
    };
    const withData = vs.filter((v) => v.hasData);
    const without = vs.filter((v) => !v.hasData && !v.showUnknown);
    const t3Note = t3.state === "ok" || t3.state === "waiting" ? null
      : t3.state === "absent" || t3.state === "missing" ? "T3 hasn't saved any quota readings on this Mac yet."
      : t3.state === "schema" ? "T3's saved quota readings are in a shape these add-ons don't know."
      : t3.state === "noenv" ? "Waiting for the add-ons service to say which T3 environment is this Mac."
      : "Couldn't read T3's saved quota readings just now.";
    return [
      h("header", { class: "t3x-pop-head" }, h("strong", { text: "Usage · This Mac" }),
        h("span", { class: "t3x-muted", text: t3.readAt ? `T3 cache read ${fmtAge(now - t3.readAt)}` : lu.fetchedAt ? `lab-usage updated ${fmtAge(now - lu.fetchedAt)}` : lu.antigravityFetchedAt ? `Antigravity updated ${fmtAge(now - lu.antigravityFetchedAt)}` : lu.grokFetchedAt ? `Grok updated ${fmtAge(now - lu.grokFetchedAt)}` : "not read yet" })),
      summary ? h("div", { class: "t3x-hub-line", text: summary.text }) : null,
      tier ? h("div", { class: "t3x-hub-tier", text: tier.text, title: tier.title }) : null,
      h("div", { class: "t3x-legend" }, h("div", { text: bLegend(withData) }), ...fableLegend(withData).filter((text) => text.startsWith("Thin bar")).map((text) => h("div", { text })), h("div", { text: `Strip: time across the window, height = % used. Dashed diagonal = even pace; solid = measured; faint dashes = estimated before logging; dots = projection; ✕ = estimated run-out.${withData.some((v) => v.short) ? ` Lane below: the ${[...new Set(withData.filter((v) => v.short).map((v) => v.shortWord))].join(" or ")} window at its real time, filled to its own % used.` : ""}` }),
        ...fableLegend(withData).filter((text) => !text.startsWith("Thin bar")).map((text) => h("div", { text }))),
      lastState?.transportFailedAt ? h("div", { class: "t3x-warn", text: `Couldn't reach the add-ons service ${fmtAge(now - lastState.transportFailedAt)}; its numbers are marked stale.` })
        : luFailed ? h("div", { class: "t3x-warn", text: `lab-usage's last refresh failed ${fmtAge(now - luFailed)}; its numbers are marked stale.` }) : null,
      !lastState?.transportFailedAt && agFailed ? h("div", { class: "t3x-warn", text: `antigravity-usage's last refresh failed ${fmtAge(now - agFailed)}; Gemini numbers are marked stale.` }) : null,
      !lastState?.transportFailedAt && grokFailed ? h("div", { class: "t3x-warn", text: `grok-usage's last refresh failed ${fmtAge(now - grokFailed)}; Grok numbers are marked stale.` }) : null,
      t3Note ? h("div", { class: "t3x-warn", text: t3Note + (withData.some((v) => v.source === "lab-usage") ? " Showing lab-usage readings." : withData.some((v) => v.source === "antigravity-usage") ? " Showing Antigravity readings." : withData.some((v) => v.source === "grok-usage") ? " Showing Grok readings." : "") }) : null,
      withData.length ? null : h("div", { class: "t3x-muted", text: "No usage readings yet." }),
      visibleLabs(vs).map((v) => v.hasData ? section(v) : h("section", { class: `t3x-lab${v.stale ? " t3x-stale" : ""}` },
        heading(v),
        h("div", { text: v.hubOffline ? `— · ${v.noMeter}` : "— · Usage unavailable" }),
        v.hubOffline ? null : h("div", { class: "t3x-muted", text: v.noMeter }),
        v.note ? h("div", { class: "t3x-muted", text: v.note }) : null,
        v.hubOffline ? null : h("div", { class: "t3x-muted", text: hubSourceText(v) ?? (known(v.age) ? `T3 last checked ${fmtAge(v.age)}` : "Last check unknown") }))),
      without.length ? h("section", { class: "t3x-lab" }, h("h3", { text: "No meter yet" }),
        h("div", { class: "t3x-muted", text: without.map((v) => `${v.name} (${v.noMeter ?? "no meter yet"})`).join(" · ") })) : null,
      h("div", { class: "t3x-muted t3x-foot", text: gates.labUsage ? "From T3's own saved quota readings (read only) and lab-usage --json --read-only (tier, gate, projections). Remaining is shown everywhere." : "From T3's own saved quota readings (read only). Remaining is shown everywhere." }),
    ];
  }
  usageDetail.label = "Usage on this Mac";
  const openUsage = (trigger) => {
    openPopover(trigger, "usage", usageDetail, { width: 344 });
    fetchState({ fresh: true });
    readT3Cache();
    loadHistory(currentViews());
  };

  // ---------- features ----------

  const features = {};
  const sig = (node, key) => {
    if (node.__t3xSig === key) return false;
    node.__t3xSig = key;
    return true;
  };
  const viewKey = (v) => `${v.id}|${v.name}|${Boolean(v.hub)}|${v.hub?.cooldownUntil ?? ""}|${v.fable?.stale ?? ""}|${v.hasData}|${v.noMeter}|${!v.hasData ? v.fetchedAt : ""}|${v.lp?.leftExact?.toFixed(1)}|${v.lp?.timeLeftExact?.toFixed(1)}|${v.sp?.leftExact?.toFixed(1)}|${v.sp?.pace}|${v.blocked}|${v.stale}|${v.barScoped?.model ?? ""}|${(v.scoped ?? []).map((e) => `${e.model}:${e.left}:${e.leftExact.toFixed(1)}:${e.resetsAt ?? ""}`).join(",")}|${v.stopLeft ?? ""}|${(v.scopedNoReading ?? []).map((e) => e.model).join(",")}${v.under ? `>${viewKey(v.under)}` : ""}`;

  // Display names and Settings labels share one source; keeper identifiers stay in CHECK_NAMES.
  const ADDON_NAMES = [
    { id: "threadtitles", name: "Thread titles font", plural: false, setting: null, settingsLabel: "Fonts… → Thread titles" },
    { id: "onerow", name: "One-row titles", plural: true, setting: "oneRowTitles", settingsLabel: "One-row titles" },
    { id: "compact", name: "Compact threads", plural: true, setting: "compactThreads", settingsLabel: "Compact threads" },
    { id: "marker", name: "Selected thread marker", plural: false, setting: "marker", settingsLabel: "Selected thread marker" },
    { id: "older", name: "Older threads section", plural: false, setting: "foldOlder", settingsLabel: "Older threads section" },
    { id: "bars", name: "One row per lab in sidebar", plural: false, setting: "usageSidebar", settingsLabel: "One row per lab in sidebar" },
    { id: "glyphs", name: "Header glyphs", plural: true, setting: "usageHeader", settingsLabel: "Header glyphs" },
    { id: "chain", name: "Handover chain pill", plural: false, setting: "chainPill", settingsLabel: "Handover chain pill" },
    { id: "burn", name: "Thread burn tells in the header", plural: true, setting: "burnTells", settingsLabel: "Thread burn tells" },
    { id: "needs", name: "Needs you red pills", plural: true, setting: "needsYou", settingsLabel: "Mark threads that need you" },
    { id: "meter", name: "Tightest lab in composer", plural: false, setting: "usageComposer", settingsLabel: "Tightest lab in composer" },
    { id: "handover", name: "Prepare handover button", plural: false, setting: "handoverButton", settingsLabel: "Prepare handover button" },
    { id: "shortbars", name: null, plural: false, setting: "usageSidebarShort", settingsLabel: "Compact lab rows in a short window" },
  ];
  const addonSettingLabel = (setting) => ADDON_NAMES.find(n => n.setting === setting).settingsLabel;

  // These return the same truthy data the renderers need, so checking and rendering cannot drift.
  const pieceVisible = {
    glyphs: () => settings.usageHeader,
    chain: () => settings.chainPill && toolGates(lastState).handover && isLocalThread() && lastState?.handover?.chain,
    burn: () => {
      const view = settings.burnTells && burnData && isLocalThread() ? burnView(burnData.threads[route.threadId]) : null;
      return view?.chip ? view : null;
    },
    meter: (vs, now, summary = composerSummary(vs, now, vs.some((v) => v.hub) ? hubOptions(now) : undefined)) => settings.usageComposer && summary,
    handover: () => settings.handoverButton && toolGates(lastState).handover,
    bars: () => settings.usageSidebar,
    older: (list, ages = activeRows(list).map(rowAge)) => !rgActiveForList(list) && settings.foldOlder && olderRows(ages, settings.olderAfter).some(Boolean),
  };

  // Header: the chain pill, one compact B glyph per lab, and the Done & read pill.
  const HEADER_ANCHOR = "[data-workspace-titlebar-controls]";
  features.header = {
    on: () => settings.usageHeader || settings.chainPill || settings.burnTells || settings.settleStates,
    node: null,
    find: () => single(`${HEADER_ANCHOR} > div:not([aria-hidden])`),
    build() {
      const chain = h("button", { type: "button", class: "t3x-pill t3x-chain", [OWN]: "chain", "aria-haspopup": "dialog", "aria-expanded": "false", onclick: (e) => openChain(e.currentTarget) });
      const heat = h("span", { class: "t3x-pill t3x-burn-hdr", [OWN]: "burn-hdr", role: "img" });
      const usage = h("button", { type: "button", class: "t3x-pill t3x-hdr-usage", [OWN]: "hdr-usage", "aria-haspopup": "dialog", "aria-expanded": "false", onclick: (e) => openUsage(e.currentTarget) });
      const readHdr = h("button", { type: "button", class: "t3x-pill t3x-read-hdr", [OWN]: "read-hdr", hidden: true, onclick: guarded("read-hdr-click", () => handleHeaderReadClick()) });
      const box = h("div", { [OWN]: "hdr", class: "t3x-hdr" }, heat, chain, usage, readHdr);
      if (W.ResizeObserver) {
        const ro = new ResizeObserver(guarded("resize", () => {
          if (disposed) return;
          const width = box.isConnected ? box.getBoundingClientRect().width : 0;
          dynVals.hdrW = width ? width + 8 : 0;
          writeDyn();
        }));
        ro.observe(box);
        cleanups.push(() => ro.disconnect());
      }
      return box;
    },
    mount: (anchor, node) => anchor.prepend(node),
    update(node, vs, now) {
      const chain = node.querySelector(".t3x-chain");
      const c = pieceVisible.chain();
      const showChain = Boolean(c);
      chain.hidden = !showChain;
      if (showChain) {
        chain.textContent = chainLabel(c);
        chain.title = `Handover chain ${c.short} · thread ${c.position} of ${c.length}. Click for its history.`;
      }
      // The open thread's own heat, as on its sidebar row (warm, hot or blazing).
      const heat = node.querySelector(".t3x-burn-hdr");
      const hv = pieceVisible.burn();
      heat.hidden = !hv?.chip;
      if (hv?.chip) {
        heat.textContent = hv.chip;
        heat.setAttribute("data-t3x-burn", hv.tier);
        heat.title = hv.tooltip;
        heat.setAttribute("aria-label", hv.tooltip);
      }
      const usage = node.querySelector(".t3x-hdr-usage");
      usage.hidden = !pieceVisible.glyphs();
      updateHeaderReadPill(node.querySelector(".t3x-read-hdr"));
      node.hidden = !node.querySelector(":scope > :not([hidden])");
      if (usage.hidden) return;
      const labs = visibleLabs(vs);
      if (sig(usage, labs.map(viewKey).join(";"))) {
        usage.replaceChildren(...(labs.length
          ? labs.map((v) => h("span", { class: v.hub ? "t3x-glyph t3x-glyph-hub" : "t3x-glyph" }, bSvg(v, 34, 14, "sm")))
          : [h("span", { text: "Usage —" })]));
      }
      updateUsageTitles(usage.querySelectorAll(".t3x-glyph"), labs, now);
      const spoken = (v) => spokenUsage(v) ?? compactLabel(v, now);
      usage.setAttribute("aria-label", labs.length ? `Usage on this Mac: ${labs.map((v) => `${v.name} ${spoken(v)}${v.stale ? " (stale)" : ""}`).join("; ")}. Click for details.` : "Usage on this Mac: no readings yet. Click for details.");
      usage.title = labs.length ? "" : "Usage on this Mac: no readings yet. Click for details.";
    },
  };

  // Composer: the handover button, and the single most constrained lab (hidden first when narrow).
  features.composer = {
    on: () => settings.usageComposer || settings.handoverButton,
    node: null,
    find: () => single('[data-chat-composer-actions="right"]'),
    build() {
      const label = h("span", { class: "t3x-ho-label", text: "Prepare handover" });
      const btn = h("button", { type: "button", class: "t3x-chip t3x-handover", [OWN]: "handover", onclick: (e) => prepareHandover(e.currentTarget) },
        h("span", { class: "t3x-ho-icon", "aria-hidden": "true", text: "⇢" }), label);
      const meters = h("button", { type: "button", class: "t3x-chip t3x-meters", [OWN]: "meters", "aria-haspopup": "dialog", "aria-expanded": "false", onclick: (e) => openUsage(e.currentTarget) });
      return h("div", { [OWN]: "composer", class: "t3x-composer" }, btn, meters);
    },
    mount: (anchor, node) => anchor.prepend(node),
    update(node, vs, now, all = vs) {
      const btn = node.querySelector(".t3x-handover");
      btn.hidden = !pieceVisible.handover();
      const why = handoverBlocker();
      btn.setAttribute("aria-disabled", String(Boolean(why)));
      btn.title = why ?? "Adds a handover request to the end of your message; you send it.";
      btn.setAttribute("aria-label", why ? `Prepare handover (unavailable: ${why})` : "Prepare handover: adds a request to the end of your message; you send it");
      const meters = node.querySelector(".t3x-meters");
      const c = composerSummary(vs, now, vs.some((v) => v.hub) ? hubOptions(now) : undefined);
      meters.hidden = !pieceVisible.meter(vs, now, c);
      if (!c) return;
      const v = c.view;
      if (sig(meters, `${viewKey(v)}|${c.main}|${c.refill}|${lowRefills(v).map((r) => `${r.which}${r.at}`).join()}`)) {
        meters.replaceChildren(bSvg(v, 40, 14, "sm"), h("span", { class: `t3x-meter-text${v.stale ? " t3x-dim" : ""}` }, c.main,
          c.refill ? [" · ", h("span", { class: "t3x-rw", text: "refills " }), c.refill] : null));
      }
      const own = c.scopedTight ? `${c.scopedTight.name}'s own weekly limit, ${fmtPct(c.scopedTight.left)} left; it counts only ${c.scopedTight.name} work. ` : "";
      // Claude AG without a row of its own is not compared; say so when it is the lower one.
      const ag = all.find((x) => x.id === "agclaude" && x.hasData && x.minLeft < v.minLeft && !vs.includes(x));
      meters.title = `${own}${v.hasData ? `Most constrained measured lab right now${ag ? `, leaving out ${ag.name}` : ""}. ` : ""}${bTooltip(v, now)} ${c.unknown.filter((u) => u !== v).map((u) => bTooltip(u, now)).join(" ")} Click for details.`;
      meters.setAttribute("aria-label", meters.title);
    },
  };

  // Sidebar footer: one aligned bar and remaining percentage per lab
  // (a lab with no short window, like Claude since 13 Nov 2026, has no "5h" part).
  // A short window uses the same scale with tighter rows.
  const SHORT_WINDOW = 800;
  const barsCompact = () => settings.usageSidebarShort && (W.innerHeight || 1000) < SHORT_WINDOW;
  // Whole days of remaining quota, counted back from this specific limit's reset.
  // No guessed week for an unknown window, or dense comb for a multi-month plan.
  function sidebarDays(bounds) {
    if (!bounds) return [];
    const days = (bounds.end - bounds.start) / DAY;
    if (!(days > 1 && days <= 31)) return [];
    return Array.from({ length: Math.ceil(days) - 1 }, (_, i) =>
      h("span", { class: "t3x-day", style: `left:${(i + 1) / days * 100}%` }));
  }

  function sidebarTime(at, now, label) {
    if (!Number.isFinite(at) || at <= now || !Number.isFinite(new Date(at).getTime())) return null;
    const full = fmtWhen(at);
    const clock = full.replace(/\s?([ap])\.?m\.?$/i, (_, a) => a.toLowerCase());
    return h("time", { datetime: new Date(at).toISOString(), title: `${label} resets ${full}`, text: clock });
  }

  function sidebarMeter(v, now, compact) {
    const label = v.shortName && v.name.endsWith(v.shortName)
      ? [compact ? null : h("span", { class: "t3x-family", text: v.name.slice(0, -v.shortName.length) }), v.shortName]
      : v.name;
    const name = h("span", { class: "t3x-bar-label" }, h("span", { class: "t3x-lab-name" }, label));
    const row = h("span", { class: `t3x-bar${v.stale ? " t3x-dim" : ""}` }, name);
    if (!v.hasData) {
      row.append(h("span", { class: "t3x-unavailable", text: compactParts(v, now)[0]?.t ?? "—" }));
      return row;
    }

    const { lp, barScoped: model, under } = v;
    row.style.setProperty("--t3x-left", lp.leftExact + "%");
    row.style.setProperty("--t3x-lab", v.colour);
    const primary = h("span", { class: "t3x-main-left" }, fmtPct(lp.left), h("span", { text: " left" }));
    const extra = h("span", { class: "t3x-other-left" });
    // Keep routine clocks and secondary numbers in the tooltip and popover.
    // Each urgent time stays with its limit. Shared resets only need one clock.
    const modelLabel = scopedPart(model, v.stopLeft);
    const showModel = lowScoped(model) || modelLabel?.low;
    const sharedReset = model && resetsTogether(v.long.resetsAt, model.resetsAt);
    if (lp.leftExact <= 15 && !(showModel && sharedReset)) {
      const clock = sidebarTime(v.long.resetsAt, now, v.longWord);
      if (clock) extra.append(h("span", { class: "t3x-long-reset" }, clock));
    }
    if (showModel) {
      extra.append(h("span", { class: `t3x-model${modelLabel.low ? " t3x-low" : ""}${model.stale ? " t3x-dim" : ""}` },
        modelLabel.t.replace(/ left$/, ""), sidebarTime(model.resetsAt, now, model.name)));
    }
    if (lowShort(v)) {
      extra.append(h("span", { class: "t3x-short t3x-low" },
        `${v.shortTag} ${v.blocked ? "blocked" : fmtPct(v.sp.left)}`,
        v.blocked ? null : sidebarTime(v.short.resetsAt, now, v.shortTag)));
    }
    const rail = h("span", { class: "t3x-rail", "aria-hidden": "true" }, sidebarDays(lp.bounds));
    if (model) {
      rail.style.setProperty("--t3x-model-left", model.leftExact + "%");
      rail.append(h("span", { class: `t3x-model-rail${model.stale ? " t3x-dim" : ""}` },
        model.leftExact <= 0 ? h("span", { class: model.hasStop === false ? "t3x-model-end" : "t3x-model-end t3x-low" }) : null));
    }
    if (underDrawn(under)) {
      // An old Gemini reading already fades the whole row.
      rail.append(h("span", { class: `t3x-under${under.stale && !v.stale ? " t3x-dim" : ""}`, style: `--t3x-lab:${under.colour};--t3x-left:${under.minLeft}%` },
        underLeft(under) <= 0 ? h("span", { class: "t3x-model-end" }) : null)); // the end cap every used-up thin line has
    }
    if (Number.isFinite(lp.timeLeftExact)) {
      rail.append(h("span", { class: `t3x-pace${sharedReset ? " t3x-both" : ""}`, style: `left:${lp.timeLeftExact}%` }));
    }
    row.append(rail, primary);
    if (extra.childElementCount) row.append(extra);
    return row;
  }

  // Header glyphs and sidebar rows can keep their geometry when only their titles change.
  function updateUsageTitles(nodes, labs, now, sidebar = false) {
    labs.forEach((v, i) => {
      const title = bTooltip(v, now, sidebar);
      if (nodes[i].title !== title) nodes[i].title = title;
    });
  }
  features.bars = {
    on: pieceVisible.bars,
    node: null,
    find: () => single('[data-slot="sidebar-footer"]'),
    build() {
      const node = h("button", { type: "button", [OWN]: "bars", class: "t3x-bars", "aria-haspopup": "dialog", "aria-expanded": "false", onclick: (e) => openUsage(e.currentTarget) });
      const onResize = guarded("resize", () => {
        if (!disposed && node.isConnected && barsCompact() !== node.classList.contains("t3x-bars-c")) render();
      });
      W.addEventListener("resize", onResize);
      cleanups.push(() => W.removeEventListener("resize", onResize));
      return node;
    },
    mount: (anchor, node) => anchor.prepend(node),
    update(node, vs, now) {
      const labs = visibleLabs(vs);
      const compact = barsCompact();
      node.classList.toggle("t3x-bars-c", compact);
      const key = labs.map((v) => [
        viewKey(v), underLeft(v.under), v.long?.resetsAt, v.short?.resetsAt, v.long?.lengthSec,
        v.long?.resetsAt > now, v.short?.resetsAt > now, v.barScoped?.resetsAt > now,
        v.sp?.left, v.lp?.left, lowShort(v), lowScoped(v.barScoped), v.lp?.leftExact <= 15,
        v.barScoped?.stale, v.barScoped?.hasStop, scopedPart(v.barScoped, v.stopLeft)?.low, v.shortName, v.colour, v.shortTag, v.longWord,
      ].join("|")).join(";");
      if (sig(node, `${compact}#${key}`)) {
        node.replaceChildren(...(labs.length ? labs.map((v) => sidebarMeter(v, now, compact))
          : [h("span", { class: "t3x-bar" }, h("span", { class: "t3x-bar-label", text: "Usage" }), h("span", { class: "t3x-unavailable", text: "—" }))]));
      }
      updateUsageTitles(node.querySelectorAll(".t3x-bar"), labs, now, true);
      const spoken = (v) => {
        if (!v.hasData) return compactLabel(v, now);
        const limits = spokenUsage(v, true);
        const resets = [[v.longWord, v.long.resetsAt], [v.shortTag, !v.blocked && v.short?.resetsAt],
          [v.barScoped?.name, v.barScoped?.resetsAt]].filter(([, at]) => Number.isFinite(at) && at > now);
        return [limits, ...resets.map(([name, at]) => `${name} resets ${fmtWhen(at)}`)].join(", ");
      };
      node.setAttribute("aria-label", labs.length ? `This Mac: ${labs.flatMap((v) => (v.under ? [v, v.under] : [v])).map((v) => `${v.name} ${spoken(v)}${v.stale ? " (stale)" : ""}`).join("; ")}. Click for details.` : "Usage: no readings yet. Click for details.");
    },
  };

  // ---------- sidebar sections: fold older active threads ----------
  // T3's active threads sit between its active-placeholder marker and the next marker (Working,
  // Snoozed or Settled). Older ones (olderRows: past the age chosen in the panel, from each row's
  // own age) get an attribute that CSS hides; one owned header, drawn like T3's own Settled shelf
  // header and just above the first of them, shows or hides them again, so the threads open below
  // the clicked header and it never moves. The open thread, and any row showing a
  // status (Working, Done, Approval, Failed...) instead of an age, always stays visible.
  const isMarker = (li) => li.matches('li[data-testid^="sidebar-"]:not([data-thread-item])');
  function activeRows(list) {
    const out = [];
    let li = list.querySelector(':scope > li[data-testid="sidebar-active-placeholder"]')?.nextElementSibling;
    for (; li; li = li.nextElementSibling) {
      if (li.hasAttribute(OWN)) continue;
      if (isMarker(li)) break;
      if (li.matches("li[data-thread-item]")) out.push(li);
    }
    return out;
  }
  function rowAge(li) {
    if (rowNativeGroup(li)) return null; // never split a member out of a T3 thread group
    if (li.querySelector('[aria-current]:not([aria-current="false"])')) return null; // the open thread
    if (li.contains(D.activeElement)) return null; // focused, or being renamed
    const slot = li.querySelector('[class*="group/sidebar-status-slot"]');
    return rowAgeHours(slot?.firstElementChild?.textContent ?? readSettledRowBadgeText(li));
  }
  const ageText = (hrs) => (hrs < 24 ? `${Math.floor(hrs)}h` : `${Math.floor(hrs / 24)}d`);
  // While a row is dragged T3 fills its zero-height markers with hints.
  const olderDragging = (list) => Boolean(list.querySelector(':scope > li:is([data-testid="sidebar-pinned-header"], [data-testid="sidebar-pinned-divider"], [data-testid="sidebar-active-placeholder"]):has(> *)'));
  features.older = {
    on: () => settings.foldOlder,
    node: null,
    find() {
      const { el, why } = single('li[data-testid="sidebar-active-placeholder"]');
      return { el: el?.parentElement ?? null, why };
    },
    build() {
      const label = h("span", { class: "t3x-older-label" });
      const count = h("span", { class: "t3x-older-count", "aria-hidden": "true" });
      const btn = h("button", { type: "button", class: "t3x-older-btn", "aria-expanded": "false", onclick: () => change({ olderOpen: !settings.olderOpen }) },
        label, count, h("span", { class: "t3x-older-chev", "aria-hidden": "true" }));
      return h("li", { [OWN]: "older", class: "t3x-older", hidden: true }, btn);
    },
    mount: (list, node) => list.append(node),
    update(node) {
      const list = node.parentElement;
      if (olderDragging(list)) return;
      if (rgActiveForList(list)) {
        for (const li of list.querySelectorAll(":scope > li[data-t3x-older]")) li.removeAttribute("data-t3x-older");
        node.hidden = true;
        return;
      }
      const rows = activeRows(list);
      const ages = rows.map(rowAge);
      const isOlder = olderRows(ages, settings.olderAfter);
      const older = rows.filter((_, i) => isOlder[i]);
      const set = new Set(older);
      for (const li of list.querySelectorAll(":scope > li[data-t3x-older]")) if (!set.has(li)) li.removeAttribute("data-t3x-older");
      for (const li of older) if (!li.hasAttribute("data-t3x-older")) li.setAttribute("data-t3x-older", "");
      node.hidden = !pieceVisible.older(list, ages);
      if (!older.length) return;
      if (node.nextElementSibling !== older[0]) list.insertBefore(node, older[0]);
      const open = settings.olderOpen;
      const olderAges = older.map((li) => ages[rows.indexOf(li)]);
      const lo = ageText(Math.min(...olderAges)), hi = ageText(Math.max(...olderAges));
      const [btn] = node.children;
      const [label, count] = btn.children;
      const title = olderTitle(settings.olderAfter);
      if (label.textContent !== title) label.textContent = title;
      if (count.textContent !== String(older.length)) count.textContent = String(older.length);
      const n = older.length === 1 ? "1 thread" : `${older.length} threads`;
      const idle = lo === hi ? `idle ${lo}` : `idle ${lo} to ${hi}`;
      btn.setAttribute("aria-expanded", open ? "true" : "false");
      btn.setAttribute("aria-label", `${title}: ${n}, ${idle}`);
      btn.title = `${n}, ${idle}. Click to ${open ? "fold" : "show"} them.`;
    },
  };

  // T3's Shift-click (and Cmd/Ctrl) selection runs over its full thread order, folded rows
  // included, and T3 marks no selection in the DOM. So from any multi-select click or key in the
  // list until a plain click on a thread or Escape (T3's ways out of it), every older thread shows
  // and the fold row steps aside (data-t3x-selecting): a bulk action never reaches a hidden thread.
  // It runs after T3 has handled the click or key (document bubble phase), so the click lands.
  const multiSelect = (e) => (e.shiftKey || e.metaKey || e.ctrlKey) && Boolean(e.target?.closest?.("li[data-thread-item]")?.parentElement?.querySelector(':scope > li:is([data-testid="sidebar-active-placeholder"], [data-testid="sidebar-snoozed-header"], [data-testid="sidebar-settled-header"])'));
  const setSelecting = (on) => D.documentElement.toggleAttribute("data-t3x-selecting", on);
  const trackSelection = (e) => {
    if (e.type === "keydown" && e.key === "Escape") return setSelecting(false);
    if (e.type === "keydown" && !/^(Arrow|Home$|End$|PageUp$|PageDown$| $|Enter$|a$|A$)/.test(e.key)) return;
    if (multiSelect(e)) return setSelecting(true);
    if (e.type === "click" && e.target?.closest?.("li[data-thread-item]")) setSelecting(false);
  };
  listen(D, "click", trackSelection);
  listen(D, "keydown", trackSelection);

  // ---------- sidebar sections: Snoozed & Settled count & time-period limits ----------
  // Open Snoozed (rows 1-25, or waking in < N min/hours/days, or No limit) and Settled (rows 1-10,
  // or settled < N min/hours/days ago, or No limit) fold rows past their rule via
  // data-t3x-shelf-folded, placing one owned toggle row right at the cut ("Show N more" in rows
  // mode; "Show N older" / "Show N later" in time mode; flips in place to "Show fewer").
  const shelfExpandedAll = { snoozed: false, settled: false };
  const shelfLiveCount = { snoozed: null, settled: null };
  const shelfHoverDeferred = { snoozed: false, settled: false };
  const shelfState = {
    snoozed: { list: null, scope: "", keys: [], toggleNode: null, toggleEl: null, classObs: null },
    settled: { list: null, scope: "", keys: [], toggleNode: null, toggleEl: null, classObs: null },
  };
  let shelfSyncTimer = 0;
  let shelfSyncUser = false;
  let shelfTogglePressed = false;
  let shelfPendingNativeMoreFocus = false;
  let shelfNativeMorePending = false;
  let shelfNativeMoreTimer = 0;
  function clearShelfNativeMorePending() {
    shelfNativeMorePending = false;
    if (shelfNativeMoreTimer) {
      clearTimeout(shelfNativeMoreTimer);
      timers.delete(shelfNativeMoreTimer);
      shelfNativeMoreTimer = 0;
    }
  }
  function scheduleShelfSync(opts) {
    if (opts?.user) shelfSyncUser = true;
    if (disposed || paused || shelfSyncTimer) return;
    shelfSyncTimer = later(0, () => {
      shelfSyncTimer = 0;
      const user = shelfSyncUser;
      shelfSyncUser = false;
      if (!disposed && !paused) syncShelfLimits({ user });
    });
  }
  function findShelfToggle(shelf) {
    const { el } = single(`[data-testid="sidebar-${shelf}-shelf-toggle"]`);
    return el;
  }
  function shelfRowProtected(li) {
    if (li.querySelector('[aria-current]:not([aria-current="false"])')) return true;
    if (li.contains(D.activeElement)) return true;
    return false;
  }
  const shelfDragging = (list) => Boolean(
    olderDragging(list)
    || list.querySelector(':scope > li[data-testid="sidebar-settled-placeholder"]:has(> *)')
    || list.querySelector(':scope > li[data-testid="sidebar-snoozed-placeholder"]:has(> *)')
    || list.querySelector('[data-testid="sidebar-settled-shelf-toggle"].text-primary, [data-testid="sidebar-snoozed-shelf-toggle"].text-primary')
    || D.documentElement.hasAttribute("data-t3x-dragging")
  );
  function readSettledRowBadgeText(li) {
    // T3's sidebar-row-slim puts the relative age inside the right-hand slot's first span
    // (or card's .group/sidebar-status-slot > span:first-child).
    const cardSlot = li.querySelector('[class*="group/sidebar-status-slot"] > span:first-child');
    if (cardSlot) return cardSlot.textContent?.trim() ?? "";
    const slimSlot = li.querySelector('[data-testid="sidebar-row-slim"] span:is(.ml-auto,.ms-auto) > span:first-child');
    if (slimSlot) return slimSlot.textContent?.trim() ?? "";
    const explicit = li.querySelector("[data-sidebar-age]");
    if (explicit) return explicit.textContent?.trim() ?? "";
    return "";
  }
  function readShelfRowTimes(li) {
    if (!groupTimes || !groupEnv) return null;
    const id = extractRowThreadId(li, groupEnv);
    return id ? groupTimes.get(id) ?? null : null;
  }
  function shelfHeaderAnchor(list, headerLi, shelf) {
    const ph = list.querySelector(`:scope > li[data-testid="sidebar-${shelf}-placeholder"]`);
    if (ph && ph.parentElement === list) return ph;
    return headerLi;
  }
  function watchShelfToggleClass(shelf, toggleEl) {
    const st = shelfState[shelf];
    if (st.toggleEl === toggleEl) return;
    st.classObs?.disconnect();
    st.classObs = null;
    st.toggleEl = toggleEl;
    if (toggleEl) {
      const obs = new MutationObserver(() => scheduleShelfSync());
      obs.observe(toggleEl, { attributes: true, attributeFilter: ["class"] });
      st.classObs = obs;
    }
  }
  cleanups.push(() => {
    for (const st of Object.values(shelfState)) {
      st.classObs?.disconnect();
      st.classObs = null;
      st.toggleEl = null;
    }
  });
  function buildShelfToggle(shelf) {
    const label = h("span", { class: "t3x-shelf-more-label" });
    const chev = h("span", { class: "t3x-shelf-more-chev", "aria-hidden": "true" });
    const btn = h("button", {
      type: "button",
      class: "t3x-shelf-more-btn",
      "data-t3x-shelf-toggle": shelf,
      "aria-expanded": "false",
      onpointerdown: () => { shelfTogglePressed = true; },
      onclick: () => {
        shelfTogglePressed = false;
        sidebarPointerPressed = false;
        shelfExpandedAll[shelf] = !shelfExpandedAll[shelf];
        syncShelfLimits({ user: true });
        decorateLastMsg();
        decorateNeeds();
        decorateSettle();
      },
    }, label, chev);
    return h("li", { [OWN]: `shelf-more-${shelf}`, class: "t3x-shelf-more list-none", hidden: true }, btn);
  }
  const finishShelfTogglePointer = () => {
    if (!shelfTogglePressed) return;
    shelfTogglePressed = false;
    later(0, () => { if (!disposed && !paused && !shelfTogglePressed && !fitTogglePressed && !sidebarPointerPressed) syncShelfLimits(); });
  };
  listen(W, "pointerup", finishShelfTogglePointer, true);
  listen(W, "pointercancel", finishShelfTogglePointer, true);
  function updateShelfSummaryText(shelf) {
    if (pop?.kind !== "panel") return;
    const el = pop.el.querySelector(`[data-shelf-summary="${shelf}"]`);
    if (!el) return;
    const cfg = SECTION_LIMITS[shelf];
    const next = shelfRuleSummary(shelf, settings[cfg.key], shelfLiveCount[shelf]);
    if (el.textContent !== next) el.textContent = next;
  }
  function isShelfHovered(rows, toggleNode) {
    if (toggleNode?.isConnected && toggleNode.matches(":hover")) return true;
    for (const li of rows) if (li.matches(":hover")) return true;
    return false;
  }
  function shelfOfElement(el) {
    const li = el?.closest?.('li[data-thread-item], li[data-t3x^="shelf-more-"], li.group\\/thread-group');
    if (!li) return null;
    const own = li.getAttribute(OWN);
    if (own === "shelf-more-snoozed") return "snoozed";
    if (own === "shelf-more-settled") return "settled";
    const sec = rowSection(li);
    if (sec === "snoozed" || sec === "settled") return sec;
    const grp = li.querySelector('button[data-sidebar-row^="group:"]')?.getAttribute("data-sidebar-row") || "";
    if (grp.startsWith("group:snoozed:")) return "snoozed";
    if (grp.startsWith("group:settled:")) return "settled";
    return null;
  }
  listen(D, "pointerout", (e) => {
    if (!shelfHoverDeferred.snoozed && !shelfHoverDeferred.settled) return;
    const fromShelf = shelfOfElement(e.target);
    if (!fromShelf || !shelfHoverDeferred[fromShelf]) return;
    if (shelfOfElement(e.relatedTarget) === fromShelf) return;
    shelfHoverDeferred[fromShelf] = false;
    scheduleShelfSync();
  });
  listen(D, "pointermove", (e) => {
    if (!shelfHoverDeferred.snoozed && !shelfHoverDeferred.settled) return;
    const cur = shelfOfElement(e.target);
    let resume = false;
    for (const s of ["snoozed", "settled"]) {
      if (shelfHoverDeferred[s] && cur !== s) {
        shelfHoverDeferred[s] = false;
        resume = true;
      }
    }
    if (resume) scheduleShelfSync();
  }, { passive: true });
  function syncShelfLimits(opts = {}) {
    if (paused || disposed || shelfTogglePressed || fitTogglePressed || sidebarPointerPressed) {
      if (shelfTogglePressed || fitTogglePressed || sidebarPointerPressed) shelfSyncDeferred = true;
      return;
    }
    shelfSyncDeferred = false;
    const now = Date.now();
    const anyOpenTime = Object.entries(SHELF_LIMITS).some(([shelf, cfg]) => {
      if (!isShelfTimeRule(settings[cfg.key]) || settings[cfg.key].clock === "message") return false;
      return findShelfToggle(shelf)?.getAttribute("aria-expanded") === "true";
    });
    if (anyOpenTime) fetchGroupingTimes();
    const baseSnapshotFresh = Boolean(
      groupTimes && groupEnv && groupOk
      && Number.isFinite(groupAsOf)
      && (now - groupAsOf) <= 180e3
      && (groupAsOf - now) <= 120e3
    );
    for (const [shelf, cfg] of Object.entries(SHELF_LIMITS)) {
      const st = shelfState[shelf];
      const rule = settings[cfg.key];
      const toggle = findShelfToggle(shelf);
      watchShelfToggleClass(shelf, toggle);
      const headerLi = toggle?.closest?.("li");
      const list = headerLi?.parentElement?.tagName === "UL" ? headerLi.parentElement : null;
      const isOpen = toggle?.getAttribute("aria-expanded") === "true";
      if (!list || !isOpen) {
        shelfExpandedAll[shelf] = false;
        shelfLiveCount[shelf] = null;
        st.toggleAnchor = null;
        st.hiddenThreads = 0;
        st.loadedThreads = 0;
        shelfHoverDeferred[shelf] = false;
        if (shelf === "settled") {
          shelfPendingNativeMoreFocus = false;
          clearShelfNativeMorePending();
        }
        st.list = list;
        st.scope = "";
        st.keys = [];
        for (const li of D.querySelectorAll(`li[data-t3x-shelf-folded="${shelf}"]`)) li.removeAttribute("data-t3x-shelf-folded");
        if (shelf === "settled") {
          for (const u of D.querySelectorAll("ul[data-t3x-settled-folded]")) u.removeAttribute("data-t3x-settled-folded");
        }
        if (st.toggleNode) {
          const hadFocus = st.toggleNode.contains(D.activeElement);
          st.toggleNode.hidden = true;
          if (st.toggleNode.isConnected) st.toggleNode.remove();
          if (hadFocus && toggle?.isConnected) toggle.focus({ preventScroll: true });
        }
        updateShelfSummaryText(shelf);
        continue;
      }
      if (shelfDragging(list)) continue;
      // Collect standalone rows and native T3 thread groups as atomic units so folding never splits a group header from its members.
      const units = [];
      const groupsByKey = new Map();
      const rows = [];
      for (const li of list.children) {
        if (li.hasAttribute(OWN)) continue;
        const grpBtn = !li.matches("li[data-thread-item]") && li.querySelector(`button[data-sidebar-row^="group:${shelf}:"]`);
        if (grpBtn) {
          const gKey = grpBtn.getAttribute("data-sidebar-row");
          const unit = { lis: [li], rows: [], groupKey: gKey };
          groupsByKey.set(gKey, unit);
          units.push(unit);
          continue;
        }
        if (li.matches("li[data-thread-item]")) {
          const parent = li.querySelector("[data-sidebar-parent]")?.getAttribute("data-sidebar-parent") || "";
          const sec = rowSection(li);
          if (parent === `shelf:${shelf}` || sec === shelf) {
            rows.push(li);
            if (parent.startsWith(`group:${shelf}:`) && groupsByKey.has(parent)) {
              const unit = groupsByKey.get(parent);
              unit.lis.push(li);
              unit.rows.push(li);
            } else {
              units.push({ lis: [li], rows: [li], groupKey: null });
            }
          }
        }
      }
      const keys = rows.map((li) => li.getAttribute("data-thread-item") || "");
      const moreLanded = shelf === "settled" && shelfNativeMorePending && keys.length > st.keys.length;
      if (moreLanded) clearShelfNativeMorePending();
      const userAction = Boolean(opts?.user) || moreLanded;
      // While the pointer hovers a time-mode shelf, defer every non-user sync (30s tick,
      // T3's 1-minute age-badge mutation, and 60s /grouping refreshes) so rows never vanish under the cursor.
      // If T3 replaced the rows or removed the reveal button, the old layout
      // is already gone. Restore the saved filter even under a parked pointer.
      const needsRestore = st.list !== list || (st.toggleNode && !st.toggleNode.hidden && !st.toggleNode.isConnected);
      if (!userAction && !needsRestore && isShelfTimeRule(rule) && isShelfHovered(units.flatMap((u) => u.lis), st.toggleNode)) {
        shelfHoverDeferred[shelf] = true;
        continue;
      }
      shelfHoverDeferred[shelf] = false;
      const scope = list.closest('[data-slot="sidebar-content"]')?.getAttribute("data-sidebar-scope") ?? "";
      const prevKeys = st.keys;
      const keysChanged = prevKeys.length > 0 && (prevKeys.length !== keys.length || prevKeys.some((k, i) => k !== keys[i]));
      // Do NOT reset expandedAll merely because <ul> was remounted on same-scope pagination;
      // reset only on an actual scope change (attribute change or key-set change).
      if (shelfExpandedAll[shelf]) {
        const scopeAttrChanged = st.list !== null && st.scope !== scope;
        if (scopeAttrChanged || shelfScopeChanged(prevKeys, keys, shelf)) {
          shelfExpandedAll[shelf] = false;
        }
      }
      st.list = list;
      st.scope = scope;
      st.keys = keys;
      if (shelf === "snoozed" && rule.clock !== "message" && isShelfTimeRule(rule) && keysChanged) {
        fetchGroupingTimes(true); // bounded 5s refresh when Snoozed membership/order changes
      }
      const items = units.map((u) => {
        const lead = u.rows[0] || u.lis[0];
        const times = u.rows.length ? readShelfRowTimes(lead) : null;
        return {
          protected: u.lis.some((li) => shelfRowProtected(li)),
          messageAt: rule.clock === "message" && isShelfTimeRule(rule) ? unitMessageAt(u, now) : null,
          badgeText: shelf === "settled" && u.rows.length ? readSettledRowBadgeText(lead) : "",
          settledAt: times?.settledAt ?? null,
          snoozedUntil: times?.snoozedUntil ?? null,
        };
      });
      let snapshotFresh = baseSnapshotFresh;
      if (snapshotFresh && rule.clock !== "message" && isShelfTimeRule(rule) && !shelfSnapshotOrderValid(shelf, items)) {
        snapshotFresh = false;
        fetchGroupingTimes(true); // bounded immediate refresh on order disagreement
      }
      const plan = shelfFoldPlan(items, rule, shelfExpandedAll[shelf], { shelf, now, snapshotFresh });
      shelfLiveCount[shelf] = plan.liveCount;
      updateShelfSummaryText(shelf);
      const nativeMoreBtn = shelf === "settled" ? list.querySelector('button[data-sidebar-row="settled:more"]') : null;
      const activeEl = D.activeElement;
      const focusLeftNativeMore = Boolean(activeEl && activeEl !== D.body && activeEl !== D.documentElement && (!nativeMoreBtn || !nativeMoreBtn.contains(activeEl)));
      if (shelf === "settled" && shelfPendingNativeMoreFocus && focusLeftNativeMore) {
        shelfPendingNativeMoreFocus = false;
      }
      const nativeMoreFocused = Boolean(
        shelf === "settled" && (
          (nativeMoreBtn && nativeMoreBtn.contains(activeEl))
          || shelfPendingNativeMoreFocus
        )
      );
      if (shelf === "settled" && (moreLanded || plan.hideNativeMore || !shelfNativeMorePending)) {
        shelfPendingNativeMoreFocus = false;
      }
      const foldedSet = new Set();
      let foldedThreadCount = 0;
      units.forEach((u, i) => {
        if (plan.folded[i]) {
          foldedThreadCount += unitThreadCount(u);
          for (const li of u.lis) {
            foldedSet.add(li);
            if (li.getAttribute("data-t3x-shelf-folded") !== shelf) li.setAttribute("data-t3x-shelf-folded", shelf);
          }
        } else {
          for (const li of u.lis) {
            if (li.getAttribute("data-t3x-shelf-folded") === shelf) li.removeAttribute("data-t3x-shelf-folded");
          }
        }
      });
      const hiddenCount = foldedThreadCount || plan.hiddenCount;
      st.toggleAnchor = plan.toggleAfterIndex >= 0 ? units[plan.toggleAfterIndex].lis.at(-1) : null;
      st.hiddenThreads = hiddenCount;
      st.loadedThreads = units.reduce((n, unit) => n + unitThreadCount(unit), 0);
      for (const li of D.querySelectorAll(`li[data-t3x-shelf-folded="${shelf}"]`)) {
        if (!foldedSet.has(li)) li.removeAttribute("data-t3x-shelf-folded");
      }
      if (shelf === "settled") {
        for (const u of D.querySelectorAll("ul[data-t3x-settled-folded]")) {
          if (u !== list || !plan.hideNativeMore) u.removeAttribute("data-t3x-settled-folded");
        }
        if (plan.hideNativeMore && !list.hasAttribute("data-t3x-settled-folded")) list.setAttribute("data-t3x-settled-folded", "");
      }
      if (!plan.showToggle) {
        if (st.toggleNode) {
          const hadFocus = st.toggleNode.contains(D.activeElement);
          st.toggleNode.hidden = true;
          if (st.toggleNode.isConnected) st.toggleNode.remove();
          if (hadFocus && toggle?.isConnected) toggle.focus({ preventScroll: true });
        }
      } else {
        st.toggleNode ??= buildShelfToggle(shelf);
        const node = st.toggleNode;
        const hadFocus = node.contains(D.activeElement);
        const anchor = st.toggleAnchor || shelfHeaderAnchor(list, headerLi, shelf);
        if (list.hasAttribute("data-t3x-rg-list")) {
          if (node.parentElement !== list) {
            list.append(node);
            if (hadFocus) node.firstElementChild?.focus({ preventScroll: true });
          }
          const ord = shelfToggleOrder(st, headerLi);
          if (ord !== null) setListOrder(node, ord);
        } else if (anchor && (node.parentElement !== list || node.previousElementSibling !== anchor)) {
          anchor.after(node);
          if (hadFocus) node.firstElementChild?.focus({ preventScroll: true });
        }
        node.hidden = false;
        const btn = node.firstElementChild;
        const labelEl = btn.firstElementChild;
        const isFewer = plan.toggleMode === "fewer";
        const suffixWord = plan.toggleMode === "older" ? "older" : plan.toggleMode === "later" ? "later" : "more";
        const text = isFewer ? "Show fewer" : `Show ${hiddenCount} ${suffixWord}`;
        if (labelEl.textContent !== text) labelEl.textContent = text;
        btn.setAttribute("aria-expanded", isFewer ? "true" : "false");
        const lower = cfg.label.toLowerCase();
        const ariaLabel = isFewer
          ? `Show fewer ${lower} threads`
          : `Show ${hiddenCount} ${suffixWord} ${lower} ${hiddenCount === 1 ? "thread" : "threads"}`;
        btn.setAttribute("aria-label", ariaLabel);
        btn.title = isFewer ? `Return ${cfg.label} to ${shelfRuleSummary(shelf, rule).toLowerCase()}` : ariaLabel;
        if (shelf === "settled" && plan.hideNativeMore && nativeMoreFocused && !isFewer) {
          btn.focus({ preventScroll: true });
        }
      }
    }
    if (!opts?.fromFit) scheduleFitSync();
  }
  function openShelfIfCollapsed(shelf) {
    const toggle = findShelfToggle(shelf);
    if (toggle && toggle.getAttribute("aria-expanded") === "false") {
      toggle.click();
      return true;
    }
    return false;
  }
  // Clicking T3's native "Show 25 more": in rows mode, counts as a temporary reveal for the current
  // scope so newly loaded rows stay visible immediately; in time mode, keeps the active time cutoff
  // in charge (unless the user already expanded via "Show N older") and transfers keyboard focus to
  // "Show N older" if newly loaded older rows fold and hide the native button.
  listen(D, "click", (e) => {
    const btn = e.target?.closest?.('button[data-sidebar-row="settled:more"]');
    if (!btn || btn.disabled || btn.getAttribute("aria-disabled") === "true") return;
    if (settings.settledRule.unit === "rows") {
      shelfExpandedAll.settled = true;
    } else if (isShelfTimeRule(settings.settledRule) && !shelfExpandedAll.settled) {
      clearShelfNativeMorePending();
      shelfNativeMorePending = true;
      shelfNativeMoreTimer = later(15e3, () => {
        shelfNativeMorePending = false;
        shelfNativeMoreTimer = 0;
        shelfPendingNativeMoreFocus = false;
      });
      if (btn.contains(D.activeElement)) shelfPendingNativeMoreFocus = true;
    }
    scheduleShelfSync({ user: true });
  }, true);
  // Protect focused/renaming shelf rows immediately, and re-fold once focus leaves.
  const onShelfFocus = (e) => {
    if (e.target?.closest?.("li[data-thread-item]") || e.relatedTarget?.closest?.("li[data-thread-item]")) {
      scheduleShelfSync();
      scheduleFitSync();
    }
  };
  listen(D, "focusin", onShelfFocus);
  listen(D, "focusout", onShelfFocus);

  // ---------- sidebar sections: result status groups & reorderable section order ----------
  // Splits open (active) threads into collapsible semantic sections matching T3's Working/Snoozed
  // shelves (Needs input, Don't settle, Working, Read first, and Other when non-empty),
  // driven by the live /settle + /needs single source of truth. Uses CSS Flexbox `order` on the
  // sidebar <ul> so every section (result groups + Working/Snoozed/Settled) rearranges live in
  // Andy's chosen order WITHOUT ever moving or removing a React-owned DOM node.
  const WORKING_FALLBACK_OPEN_KEY = "t3x:working-fallback-open:v1";
  const rgState = Object.fromEntries([...RESULT_GROUP_IDS, "working"].map((id) => [id, { headerNode: null, rows: [] }]));
  let rgDragId = null;
  let rgWorkingOpen = (() => {
    try { return localStorage.getItem(WORKING_FALLBACK_OPEN_KEY) !== "false"; } catch { return true; }
  })();
  const workingHoldUntil = new Map();
  let workingHoldTimer = 0;

  function workingGraceMs() {
    const v = Number(W.__T3X_WORKING_GRACE_MS__);
    return Number.isFinite(v) && v >= 0 ? v : WORKING_GRACE_MS;
  }
  function clearWorkingHoldTimer() {
    if (workingHoldTimer) {
      clearTimeout(workingHoldTimer);
      timers.delete(workingHoldTimer);
      workingHoldTimer = 0;
    }
  }
  cleanups.push(() => {
    clearWorkingHoldTimer();
    workingHoldUntil.clear();
  });
  function setWorkingFallbackOpen(nextOpen) {
    rgWorkingOpen = Boolean(nextOpen);
    try { localStorage.setItem(WORKING_FALLBACK_OPEN_KEY, rgWorkingOpen ? "true" : "false"); } catch {}
    if (!rgWorkingOpen) {
      fitExpanded.working = false;
      fitState.working.expandAnchorEl = null;
    }
    render({ user: true });
  }
  function findNativeCountSpan(toggleBtn) {
    if (!toggleBtn) return null;
    const explicit = [...toggleBtn.querySelectorAll("span.tabular-nums:not([data-t3x])")]
      .find((el) => /^\d+$/.test((el.textContent || "").trim()));
    if (explicit) return explicit;
    const kids = [...toggleBtn.children];
    const ruleIdx = kids.findIndex((el) => el.matches?.("span[aria-hidden].flex-1"));
    const start = ruleIdx >= 0 ? ruleIdx + 1 : 1;
    for (let i = start; i < kids.length; i++) {
      const el = kids[i];
      if (el.tagName === "SPAN" && !el.hasAttribute(OWN) && /^\d+$/.test((el.textContent || "").trim())) return el;
    }
    return null;
  }
  function clearNativeWorkingCount(scope) {
    const root = scope || D;
    for (const el of root.querySelectorAll('[data-t3x="work-count"]')) el.remove();
    for (const el of root.querySelectorAll("[data-t3x-work-orig-count]")) el.removeAttribute("data-t3x-work-orig-count");
  }
  function syncNativeWorkingCount(workingHeader, extraCount, nativeFallbackCount = 0) {
    if (!workingHeader) return;
    const toggle = workingHeader.querySelector('[data-testid="sidebar-working-shelf-toggle"]');
    if (!toggle || !(extraCount > 0)) {
      clearNativeWorkingCount(workingHeader);
      return;
    }
    const orig = findNativeCountSpan(toggle);
    if (!orig) {
      clearNativeWorkingCount(workingHeader);
      return;
    }
    const parsed = parseInt((orig.textContent || "").trim(), 10);
    const total = (Number.isFinite(parsed) ? parsed : nativeFallbackCount) + extraCount;
    if (!orig.hasAttribute("data-t3x-work-orig-count")) orig.setAttribute("data-t3x-work-orig-count", "");
    let badge = toggle.querySelector('[data-t3x="work-count"]');
    if (!badge) {
      badge = h("span", { [OWN]: "work-count", class: "t3x-work-count font-normal tabular-nums" });
      orig.after(badge);
    } else if (badge.previousElementSibling !== orig) {
      orig.after(badge);
    }
    const text = String(total);
    if (badge.textContent !== text) badge.textContent = text;
  }
  function setWorkFailHeaderPill(btn, failedCount) {
    if (groupPreviews.has(btn)) failedCount = 0;
    if (!btn) return;
    let pill = btn.querySelector(':scope > [data-t3x="work-fail-hdr"]');
    if (!(failedCount > 0)) {
      if (pill) pill.remove();
      btn.removeAttribute("data-t3x-work-fail-hdr");
      btn.removeAttribute("data-t3x-work-fail-2line");
      if (btn.dataset.t3xWorkFailHadAria !== undefined) {
        if (btn.dataset.t3xWorkFailHadAria === "1") btn.setAttribute("aria-label", btn.dataset.t3xWorkFailOrigAria || "");
        else btn.removeAttribute("aria-label");
        delete btn.dataset.t3xWorkFailHadAria;
        delete btn.dataset.t3xWorkFailOrigAria;
        delete btn.dataset.t3xWorkFailSetAria;
      }
      if (btn.dataset.t3xWorkFailHadTitle !== undefined) {
        if (btn.dataset.t3xWorkFailHadTitle === "1") btn.setAttribute("title", btn.dataset.t3xWorkFailOrigTitle || "");
        else btn.removeAttribute("title");
        delete btn.dataset.t3xWorkFailHadTitle;
        delete btn.dataset.t3xWorkFailOrigTitle;
      }
      return;
    }
    if (!pill) {
      pill = h("span", { [OWN]: "work-fail-hdr", "aria-hidden": "true" });
      btn.append(pill); // appended last so [chevron, label, count] children stay intact
    }
    const text = workFailHeaderPillText(failedCount);
    if (pill.textContent !== text) pill.textContent = text;
    btn.setAttribute("data-t3x-work-fail-hdr", "");
    const suffix = workFailHeaderAriaSuffix(failedCount);
    const curAria = btn.getAttribute("aria-label");
    if (btn.dataset.t3xWorkFailHadAria === undefined || curAria !== btn.dataset.t3xWorkFailSetAria) {
      btn.dataset.t3xWorkFailHadAria = btn.hasAttribute("aria-label") ? "1" : "0";
      btn.dataset.t3xWorkFailOrigAria = (curAria || "").replace(/,\s*\d+\s+failed\s+threads?$/i, "");
    }
    const labelText = btn.textContent.replace(text, "").replace(/\s+/g, " ").trim();
    const baseAria = btn.dataset.t3xWorkFailHadAria === "1" && btn.dataset.t3xWorkFailOrigAria ? btn.dataset.t3xWorkFailOrigAria : labelText;
    const wantAria = `${baseAria}${suffix}`;
    if (curAria !== wantAria) btn.setAttribute("aria-label", wantAria);
    btn.dataset.t3xWorkFailSetAria = wantAria;
    if (btn.dataset.t3xWorkFailHadTitle === undefined) {
      btn.dataset.t3xWorkFailHadTitle = btn.hasAttribute("title") ? "1" : "0";
      btn.dataset.t3xWorkFailOrigTitle = btn.getAttribute("title") || "";
    }
    const tipText = `${failedCount} failed or interrupted ${failedCount === 1 ? "thread" : "threads"} in this working group`;
    if (btn.getAttribute("title") !== tipText) btn.setAttribute("title", tipText);
    btn.removeAttribute("data-t3x-work-fail-2line");
    const lab = btn.querySelector("span.truncate, span.min-w-0") || btn.firstElementChild;
    if ((lab && lab.scrollWidth > lab.clientWidth + 0.5) || btn.scrollWidth > btn.clientWidth + 0.5) {
      btn.setAttribute("data-t3x-work-fail-2line", "");
    }
  }
  function buildFallbackWorkingHeader() {
    const label = h("span", { class: "t3x-rg-label", text: "Working" });
    const rule = h("span", { class: "t3x-rg-rule", "aria-hidden": "true" });
    const count = h("span", { class: "t3x-rg-count", "aria-hidden": "true" });
    const chev = h("span", { class: "t3x-rg-chev", "aria-hidden": "true" });
    const btn = h("button", {
      type: "button",
      class: "t3x-rg-btn",
      "data-t3x-rg-toggle": "working",
      "aria-expanded": "true",
      onclick: () => setWorkingFallbackOpen(!rgWorkingOpen),
    }, label, rule, count, chev);
    return h("li", { [OWN]: "rg-hdr-working", class: "t3x-rg-hdr list-none", "data-t3x-rg-sec": "working", hidden: true }, btn);
  }

  function setListOrder(el, ord) {
    if (!el) return;
    const s = String(ord);
    if (el.getAttribute("data-t3x-rg-ord") !== s) el.setAttribute("data-t3x-rg-ord", s);
    if (el.style.order !== s) el.style.order = s;
  }
  function clearListOrder(el) {
    if (!el) return;
    if (el.hasAttribute("data-t3x-rg-ord")) el.removeAttribute("data-t3x-rg-ord");
    if (el.style.order) el.style.removeProperty("order");
  }
  function extractRowThreadId(li, localEnv) {
    if (!li || !localEnv) return null;
    const item = parseThreadItem(li.getAttribute("data-thread-item"));
    if (item) {
      if (normId(item.env) !== normId(localEnv)) return null;
      return item.threadId;
    }
    const compactRow = li.querySelector('[data-testid^="thread-row-"]');
    return compactRow?.getAttribute("data-testid")?.slice("thread-row-".length) || null;
  }
  function readRowDomStatus(li) {
    const slot = li?.querySelector?.('[class*="group/sidebar-status-slot"] > span:first-child');
    return slot?.textContent?.trim() ?? "";
  }
  function classifyActiveLi(li, localEnv, settleThreads, needsThreads) {
    const tid = extractRowThreadId(li, localEnv);
    const sInfo = tid && settleThreads ? settleThreads[tid] : null;
    const nInfo = tid && needsThreads ? needsThreads[tid] : null;
    return classifyRowResultGroup(sInfo, nInfo, readRowDomStatus(li));
  }
  function listHasActiveFolderRows(list) {
    if (!list) return false;
    let zone = "top";
    for (const li of list.children) {
      if (li.hasAttribute(OWN)) continue;
      const tid = li.getAttribute("data-testid") || "";
      if (tid === "sidebar-active-placeholder") { zone = "active"; continue; }
      if (tid === "sidebar-working-header" || tid === "sidebar-snoozed-header" || tid === "sidebar-settled-header") { zone = "shelf"; continue; }
      if (zone === "active" && li.matches("li[data-thread-item]") && li.querySelector('[data-testid="sidebar-row-folder"]')) return true;
    }
    return false;
  }
  function rgActiveForList(list) {
    if (!settings.resultGroups || !list) return false;
    if (listHasActiveFolderRows(list)) return false;
    const localEnv = lastState?.localEnvironmentId || null;
    const settleThreads = settleData?.threads || null;
    const needsThreads = needsData?.threads || null;
    if (!localEnv || (!settleThreads && !needsThreads)) return false;
    for (const li of activeRows(list)) {
      const gid = classifyActiveLi(li, localEnv, settleThreads, needsThreads);
      if (gid !== "other") return true;
    }
    return false;
  }
  function buildResultGroupHeader(gid) {
    const meta = SECTION_META[gid];
    const label = h("span", { class: "t3x-rg-label", text: meta.label });
    const rule = h("span", { class: "t3x-rg-rule", "aria-hidden": "true" });
    const count = h("span", { class: "t3x-rg-count", "aria-hidden": "true" });
    const chev = h("span", { class: "t3x-rg-chev", "aria-hidden": "true" });
    const btn = h("button", {
      type: "button",
      class: "t3x-rg-btn",
      "data-t3x-rg-toggle": gid,
      "aria-expanded": "true",
      onclick: () => {
        const nextOpen = settings.resultGroupOpen[gid] === false;
        if (!nextOpen) {
          fitExpanded[gid] = false;
          fitState[gid].expandAnchorEl = null;
        }
        change({ resultGroupOpen: { ...settings.resultGroupOpen, [gid]: nextOpen } });
      },
    }, label, rule, count, chev);
    return h("li", { [OWN]: `rg-hdr-${gid}`, class: "t3x-rg-hdr list-none", "data-t3x-rg-sec": gid, hidden: true }, btn);
  }
  function syncResultGroupRowEdges(list) {
    if (!list) return;
    for (const li of list.querySelectorAll(":scope > li[data-t3x-rg-first]")) li.removeAttribute("data-t3x-rg-first");
    for (const li of list.querySelectorAll(":scope > li[data-t3x-rg-mid]")) li.removeAttribute("data-t3x-rg-mid");
    if (!list.hasAttribute("data-t3x-rg-active")) return;
    for (const gid of RESULT_GROUP_IDS) {
      let seen = 0;
      for (const li of rgState[gid].rows) {
        if (!li.isConnected || li.hasAttribute("data-t3x-rg-collapsed") || li.hasAttribute("data-t3x-fit-folded")) continue;
        if (rowNativeGroup(li)) {
          seen++;
          continue; // keep T3 thread-group tree connectors free of compact divider hairlines
        }
        if (seen === 0) li.setAttribute("data-t3x-rg-first", "");
        else li.setAttribute("data-t3x-rg-mid", "");
        seen++;
      }
    }
  }
  function clearResultGroupsDom(list) {
    const scope = list || D;
    for (const u of D.querySelectorAll("ul[data-t3x-rg-list]")) {
      if (!list || u === list) u.removeAttribute("data-t3x-rg-list");
    }
    for (const u of D.querySelectorAll("ul[data-t3x-rg-active]")) {
      if (!list || u === list) u.removeAttribute("data-t3x-rg-active");
    }
    for (const id of [...RESULT_GROUP_IDS, "working"]) {
      const st = rgState[id];
      st.rows = [];
      if (st.headerNode) {
        const hadFocus = st.headerNode.contains(D.activeElement);
        st.headerNode.hidden = true;
        if (st.headerNode.isConnected) st.headerNode.remove();
        if (hadFocus) focusFitFallback(id === "working" ? "working" : "active", []);
      }
    }
    clearNativeWorkingCount(scope);
    clearWorkingHoldTimer();
    workingHoldUntil.clear();
    for (const btn of scope.querySelectorAll("[data-t3x-work-fail-hdr]")) setWorkFailHeaderPill(btn, 0);
    for (const el of scope.querySelectorAll("[data-t3x-rg]")) el.removeAttribute("data-t3x-rg");
    for (const el of scope.querySelectorAll("[data-t3x-rg-work-row]")) el.removeAttribute("data-t3x-rg-work-row");
    for (const el of scope.querySelectorAll("[data-t3x-rg-collapsed]")) el.removeAttribute("data-t3x-rg-collapsed");
    for (const el of scope.querySelectorAll("[data-t3x-rg-first]")) el.removeAttribute("data-t3x-rg-first");
    for (const el of scope.querySelectorAll("[data-t3x-rg-mid]")) el.removeAttribute("data-t3x-rg-mid");
    for (const el of scope.querySelectorAll("[data-t3x-rg-ord]")) clearListOrder(el);
  }
  // Both the shelf pass and the CSS ordering pass use the same anchor.
  // Expanded rows no longer have folded attributes, but the anchor stays put.
  function shelfToggleOrder(st, header) {
    const ord = st.toggleAnchor?.getAttribute("data-t3x-rg-ord");
    if (ord != null && st.toggleAnchor.parentElement === header?.parentElement) return Number(ord) + 1;
    const base = header?.getAttribute("data-t3x-rg-ord");
    return base != null ? Number(base) + 5 : null;
  }
  function syncResultGroups() {
    const list = findFitList();
    if (!list) {
      clearResultGroupsDom();
      return;
    }
    if (shelfDragging(list)) return;
    if (listHasActiveFolderRows(list)) {
      clearResultGroupsDom(list);
      return;
    }
    const localEnv = lastState?.localEnvironmentId || null;
    const settleThreads = settleData?.threads || null;
    const needsThreads = needsData?.threads || null;
    const hasStatusData = Boolean(localEnv && (settleThreads || needsThreads));

    // Partition list children into zones without moving any T3-owned node.
    // Capture native T3 thread groups (`group:<section>:<id>`) across ALL five sections so
    // group headers NEVER detach from their members when CSS flexbox order rearranges sections.
    const beforePinned = [];
    let pinnedHeader = null, pinnedDivider = null, activePlaceholder = null;
    const zoneEntries = { pinned: [], active: [], working: [], snoozed: [], settled: [] };
    const nativeGroupsByKey = new Map();
    let workingHeader = null, snoozedHeader = null, settledHeader = null;
    let snoozedPlaceholder = null, settledPlaceholder = null;
    let snoozedMore = null, settledMore = null, settledNativeMore = null;
    let olderHeader = null;
    let zone = "top";

    const pushRowToZone = (targetZone, li, shelfParent) => {
      if (shelfParent.startsWith("group:") && nativeGroupsByKey.has(shelfParent)) {
        nativeGroupsByKey.get(shelfParent).memberLis.push(li);
      } else {
        zoneEntries[targetZone].push({ kind: "row", li });
      }
    };

    for (const li of list.children) {
      const own = li.getAttribute(OWN);
      if (own?.startsWith("rg-hdr-") || own?.startsWith("fit-more-")) continue;
      if (own === "older") { olderHeader = li; continue; }
      if (own === "shelf-more-snoozed") { snoozedMore = li; continue; }
      if (own === "shelf-more-settled") { settledMore = li; continue; }
      const tid = li.getAttribute("data-testid") || "";
      if (tid === "sidebar-pinned-header") { zone = "pinned"; pinnedHeader = li; continue; }
      if (tid === "sidebar-pinned-divider") { zone = "between"; pinnedDivider = li; continue; }
      if (tid === "sidebar-active-placeholder") { zone = "active"; activePlaceholder = li; continue; }
      if (tid === "sidebar-working-header") { zone = "working"; workingHeader = li; continue; }
      if (tid === "sidebar-snoozed-header") { zone = "snoozed"; snoozedHeader = li; continue; }
      if (tid === "sidebar-settled-header") { zone = "settled"; settledHeader = li; continue; }
      if (tid === "sidebar-snoozed-placeholder") { snoozedPlaceholder = li; continue; }
      if (tid === "sidebar-settled-placeholder") { settledPlaceholder = li; continue; }
      if (li.querySelector('button[data-sidebar-row="settled:more"]')) { settledNativeMore = li; continue; }

      if (li.matches("li[data-thread-item]")) {
        const shelfParent = li.querySelector("[data-sidebar-parent]")?.getAttribute("data-sidebar-parent") || "";
        const sec = rowSection(li);
        if (shelfParent === "shelf:working" || sec === "working" || zone === "working") { pushRowToZone("working", li, shelfParent); continue; }
        if (shelfParent === "shelf:snoozed" || sec === "snoozed" || zone === "snoozed") { pushRowToZone("snoozed", li, shelfParent); continue; }
        if (shelfParent === "shelf:settled" || sec === "settled" || zone === "settled") { pushRowToZone("settled", li, shelfParent); continue; }
        if (sec === "pinned" || zone === "pinned") { pushRowToZone("pinned", li, shelfParent); continue; }
        if (sec === "active" || zone === "active") { pushRowToZone("active", li, shelfParent); continue; }
      }
      const nativeGrpBtn = li.querySelector('button[data-sidebar-row^="group:"]');
      if (nativeGrpBtn) {
        const gKey = nativeGrpBtn.getAttribute("data-sidebar-row");
        const gm = /^group:([a-z]+):/.exec(gKey);
        const gZone = (gm && Object.prototype.hasOwnProperty.call(zoneEntries, gm[1]))
          ? gm[1]
          : (Object.prototype.hasOwnProperty.call(zoneEntries, zone) ? zone : "active");
        const bundle = { kind: "native-group", groupKey: gKey, headerLi: li, memberLis: [] };
        nativeGroupsByKey.set(gKey, bundle);
        zoneEntries[gZone].push(bundle);
        continue;
      }
      if (zone === "top" || zone === "between") beforePinned.push(li);
    }

    const activeEntries = zoneEntries.active;

    // Classify every active entry; keep native T3 thread groups unified under their highest-urgency member
    // (checking both visible DOM members and hidden members in React fiber when collapsed).
    // Precedence: Needs input > Working > Don't settle > Read first > Other.
    const buckets = Object.fromEntries([...RESULT_GROUP_IDS, "working"].map((id) => [id, []]));
    let hasNamedResult = false;
    const nowMs = Date.now();
    const graceMs = workingGraceMs();
    const seenHoldKeys = new Set();
    let nextHoldWakeAt = Infinity;
    if (settings.resultGroups && hasStatusData) {
      for (const entry of activeEntries) {
        let rawGid = "other";
        let holdKey = null;
        if (entry.kind === "row") {
          const tid = extractRowThreadId(entry.li, localEnv);
          holdKey = tid ? `row:${tid}` : null;
          rawGid = classifyActiveLi(entry.li, localEnv, settleThreads, needsThreads);
          entry.isOwnWorking = rawGid === "working";
        } else {
          holdKey = entry.groupKey || null;
          let bestRank = RESULT_GROUP_RANK.other;
          const seenMemberIds = new Set();
          const failedMemberKeys = new Set();
          const workingMemberLis = new Set();
          for (const m of entry.memberLis) {
            const mtid = extractRowThreadId(m, localEnv);
            if (mtid) seenMemberIds.add(mtid);
            const sInfo = mtid && settleThreads ? settleThreads[mtid] : null;
            const nInfo = mtid && needsThreads ? needsThreads[mtid] : null;
            const domSt = readRowDomStatus(m);
            const mg = classifyRowResultGroup(sInfo, nInfo, domSt);
            if (mg === "working") workingMemberLis.add(m);
            if (isFailureHold(sInfo, domSt)) failedMemberKeys.add(mtid || m);
            if (RESULT_GROUP_RANK[mg] < bestRank) {
              bestRank = RESULT_GROUP_RANK[mg];
              rawGid = mg;
            }
          }
          const hdrBtn = entry.headerLi.querySelector('button[data-sidebar-row^="group:"]') || entry.headerLi.firstElementChild;
          const hiddenIds = new Set();
          const outline = groupOutlineFromFiber(entry.headerLi) || groupOutlineFromFiber(hdrBtn);
          if (outline?.members) {
            for (const t of outline.members) {
              if (t?.id && normId(t.environmentId) === normId(localEnv) && !seenMemberIds.has(t.id)) hiddenIds.add(t.id);
            }
          }
          const rawGroupId = /^group:[^:]+:(.+)$/.exec(entry.groupKey || "")?.[1] || null;
          if (rawGroupId && settleThreads && !outline?.members) {
            for (const [tid, info] of Object.entries(settleThreads)) {
              if (info?.groupId === rawGroupId && !seenMemberIds.has(tid)) hiddenIds.add(tid);
            }
          }
          const attrMembers = hdrBtn?.getAttribute?.("data-t3x-group-members");
          if (attrMembers) {
            for (const id of attrMembers.split(",").map((s) => s.trim()).filter(Boolean)) {
              if (!seenMemberIds.has(id)) hiddenIds.add(id);
            }
          }
          entry.memberCount = Math.max(entry.memberLis.length + hiddenIds.size,
            unitThreadCount({ groupKey: entry.groupKey, lis: [entry.headerLi], rows: entry.memberLis }));
          entry.hdrBtn = hdrBtn;
          entry.workingMemberLis = workingMemberLis;
          for (const hid of hiddenIds) {
            const sInfo = settleThreads?.[hid] ?? null;
            const nInfo = needsThreads?.[hid] ?? null;
            const mg = classifyRowResultGroup(sInfo, nInfo, "");
            if (isFailureHold(sInfo, "")) failedMemberKeys.add(hid);
            if (RESULT_GROUP_RANK[mg] < bestRank) {
              bestRank = RESULT_GROUP_RANK[mg];
              rawGid = mg;
            }
          }
          entry.failedCount = failedMemberKeys.size;
        }
        if (holdKey) seenHoldKeys.add(holdKey);
        const resolved = resolveWorkingHysteresis(holdKey, rawGid, nowMs, workingHoldUntil, graceMs);
        const gid = resolved.bucket;
        if (resolved.wakeAt !== null && resolved.wakeAt < nextHoldWakeAt) nextHoldWakeAt = resolved.wakeAt;
        if (gid !== "other") hasNamedResult = true;
        buckets[gid].push(entry);
      }
      for (const k of [...workingHoldUntil.keys()]) {
        if (!seenHoldKeys.has(k)) workingHoldUntil.delete(k);
      }
      clearWorkingHoldTimer();
      if (Number.isFinite(nextHoldWakeAt)) {
        workingHoldTimer = later(Math.max(40, nextHoldWakeAt - nowMs + 20), () => {
          workingHoldTimer = 0;
          if (!disposed && !paused) render();
        });
      }
    } else {
      clearWorkingHoldTimer();
      workingHoldUntil.clear();
    }

    const rgGroupingOn = Boolean(settings.resultGroups && hasNamedResult);
    const flatOrder = ungroupedOrder(settings);
    if (!rgGroupingOn && UNGROUPED_DEFAULT.every((id, i) => flatOrder[i] === id)) {
      clearResultGroupsDom(list);
      return;
    }

    if (!list.hasAttribute("data-t3x-rg-list")) list.setAttribute("data-t3x-rg-list", "");
    list.toggleAttribute("data-t3x-rg-active", rgGroupingOn);

    // Pause Older while Result Groups owns the active zone.
    if (rgGroupingOn) {
      for (const li of list.querySelectorAll(":scope > li[data-t3x-older]")) li.removeAttribute("data-t3x-older");
      if (olderHeader) olderHeader.hidden = true;
    }

    const assignedOrd = new Set();
    const assignedRg = new Set();
    const collapsedSet = new Set();
    const workRowLis = new Set();
    const workFailButtons = new Map();
    const assign = (el, ord) => {
      if (!el) return;
      assignedOrd.add(el);
      setListOrder(el, ord);
    };
    const assignZoneEntries = (entries, startOrd) => {
      let cur = startOrd;
      const flatLis = [];
      for (const entry of entries) {
        if (entry.kind === "row") {
          assign(entry.li, cur);
          flatLis.push(entry.li);
          cur += 2;
        } else {
          assign(entry.headerLi, cur);
          flatLis.push(entry.headerLi);
          cur += 2;
          for (const m of entry.memberLis) {
            assign(m, cur);
            flatLis.push(m);
            cur += 2;
          }
        }
      }
      return flatLis;
    };

    // Fixed top zone (drafts + Pinned + active placeholder)
    beforePinned.forEach((li, i) => assign(li, i));
    if (pinnedHeader) assign(pinnedHeader, 100);
    assignZoneEntries(zoneEntries.pinned, 110);
    if (pinnedDivider) assign(pinnedDivider, 9000);
    if (activePlaceholder) assign(activePlaceholder, 9100);

    const orderList = rgGroupingOn ? settings.sectionOrder
      : flatOrder.flatMap(id => id === "active" ? RESULT_GROUP_IDS : [id]);
    let placedUngroupedActive = false;

    orderList.forEach((secId, slotIdx) => {
      const base = (slotIdx + 1) * 10000;
      if (RESULT_GROUP_IDS.includes(secId)) {
        const st = rgState[secId];
        if (rgGroupingOn) {
          const entries = buckets[secId];
          if (!entries.length) {
            st.rows = [];
            if (st.headerNode) {
              const hadFocus = st.headerNode.contains(D.activeElement);
              st.headerNode.hidden = true;
              if (st.headerNode.isConnected) st.headerNode.remove();
              if (hadFocus) focusFitFallback("active", []);
            }
            return;
          }
          st.headerNode ??= buildResultGroupHeader(secId);
          const hdr = st.headerNode;
          if (hdr.parentElement !== list) list.append(hdr);
          hdr.hidden = false;
          assign(hdr, base);
          const open = settings.resultGroupOpen[secId] !== false;
          const rows = [];
          let countNum = 0;
          let ordCursor = base + 10;
          for (const entry of entries) {
            if (entry.kind === "row") {
              const li = entry.li;
              rows.push(li);
              countNum += 1;
              assignedRg.add(li);
              if (li.getAttribute("data-t3x-rg") !== secId) li.setAttribute("data-t3x-rg", secId);
              if (!open) collapsedSet.add(li);
              assign(li, ordCursor);
              ordCursor += 2;
            } else {
              countNum += Math.max(1, entry.memberCount || entry.memberLis.length);
              assignedRg.add(entry.headerLi);
              if (entry.headerLi.getAttribute("data-t3x-rg") !== secId) entry.headerLi.setAttribute("data-t3x-rg", secId);
              if (!open) collapsedSet.add(entry.headerLi);
              assign(entry.headerLi, ordCursor);
              ordCursor += 2;
              for (const m of entry.memberLis) {
                rows.push(m);
                assignedRg.add(m);
                if (m.getAttribute("data-t3x-rg") !== secId) m.setAttribute("data-t3x-rg", secId);
                if (!open) collapsedSet.add(m);
                assign(m, ordCursor);
                ordCursor += 2;
              }
            }
          }
          st.rows = rows;
          const btn = hdr.firstElementChild;
          const countEl = btn.querySelector(".t3x-rg-count");
          const countText = String(countNum);
          if (countEl && countEl.textContent !== countText) countEl.textContent = countText;
          btn.setAttribute("aria-expanded", open ? "true" : "false");
          const meta = SECTION_META[secId];
          const nText = countNum === 1 ? "1 thread" : `${countNum} threads`;
          btn.setAttribute("aria-label", `${meta.label}: ${nText}`);
          btn.title = `${meta.label}: ${nText}. Click to ${open ? "collapse" : "expand"}.`;
        } else {
          // Result groups turned off (or no status data), but user customized section order:
          // place ungrouped Active (+ Older) rows at the first result-group slot.
          st.rows = [];
          if (st.headerNode) {
            st.headerNode.hidden = true;
            if (st.headerNode.isConnected) st.headerNode.remove();
          }
          if (!placedUngroupedActive) {
            placedUngroupedActive = true;
            let ordCursor = base + 10;
            let olderPlaced = false;
            for (const entry of activeEntries) {
              if (entry.kind === "row") {
                if (!olderPlaced && olderHeader && !olderHeader.hidden && entry.li.hasAttribute("data-t3x-older")) {
                  olderPlaced = true;
                  assign(olderHeader, ordCursor);
                  ordCursor += 2;
                }
                assign(entry.li, ordCursor);
                ordCursor += 2;
              } else {
                assign(entry.headerLi, ordCursor);
                ordCursor += 2;
                for (const m of entry.memberLis) {
                  assign(m, ordCursor);
                  ordCursor += 2;
                }
              }
            }
          }
        }
        return;
      }
      if (secId === "working") {
        const st = rgState.working;
        const routed = rgGroupingOn ? buckets.working : [];
        const routedCount = routed.reduce((acc, e) => acc + (e.kind === "row" ? 1 : Math.max(1, e.memberCount || e.memberLis.length)), 0);
        const placeRoutedWorking = (startOrd, open) => {
          const rows = [];
          let ordCursor = startOrd;
          for (const entry of routed) {
            if (entry.kind === "row") {
              const li = entry.li;
              rows.push(li);
              assignedRg.add(li);
              if (li.getAttribute("data-t3x-rg") !== "working") li.setAttribute("data-t3x-rg", "working");
              if (entry.isOwnWorking) workRowLis.add(li);
              if (!open) collapsedSet.add(li);
              assign(li, ordCursor);
              ordCursor += 2;
            } else {
              assignedRg.add(entry.headerLi);
              if (entry.headerLi.getAttribute("data-t3x-rg") !== "working") entry.headerLi.setAttribute("data-t3x-rg", "working");
              if (!open) collapsedSet.add(entry.headerLi);
              assign(entry.headerLi, ordCursor);
              ordCursor += 2;
              if (entry.failedCount > 0 && entry.hdrBtn) workFailButtons.set(entry.hdrBtn, entry.failedCount);
              for (const m of entry.memberLis) {
                rows.push(m);
                assignedRg.add(m);
                if (m.getAttribute("data-t3x-rg") !== "working") m.setAttribute("data-t3x-rg", "working");
                if (entry.workingMemberLis?.has(m)) workRowLis.add(m);
                if (!open) collapsedSet.add(m);
                assign(m, ordCursor);
                ordCursor += 2;
              }
            }
          }
          st.rows = rows;
        };

        if (workingHeader) {
          if (st.headerNode) {
            const hadFocus = st.headerNode.contains(D.activeElement);
            st.headerNode.hidden = true;
            if (st.headerNode.isConnected) st.headerNode.remove();
            if (hadFocus) focusFitFallback("working", []);
          }
          assign(workingHeader, base);
          const nativeFlat = assignZoneEntries(zoneEntries.working, base + 10);
          const nativeToggle = workingHeader.querySelector('[data-testid="sidebar-working-shelf-toggle"]');
          const workOpen = nativeToggle?.getAttribute("aria-expanded") !== "false";
          const nativeCountFallback = zoneEntries.working.reduce((acc, e) => acc + (e.kind === "row" ? 1 : Math.max(1, e.memberLis.length)), 0);
          syncNativeWorkingCount(workingHeader, routedCount, nativeCountFallback);
          placeRoutedWorking(base + 10 + nativeFlat.length * 2, workOpen);
        } else if (routed.length > 0) {
          clearNativeWorkingCount(list);
          st.headerNode ??= buildFallbackWorkingHeader();
          const hdr = st.headerNode;
          if (hdr.parentElement !== list) list.append(hdr);
          hdr.hidden = false;
          assign(hdr, base);
          const workOpen = rgWorkingOpen;
          placeRoutedWorking(base + 10, workOpen);
          const btn = hdr.firstElementChild;
          const countEl = btn.querySelector(".t3x-rg-count");
          const countText = String(routedCount);
          if (countEl && countEl.textContent !== countText) countEl.textContent = countText;
          btn.setAttribute("aria-expanded", workOpen ? "true" : "false");
          const nText = routedCount === 1 ? "1 thread" : `${routedCount} threads`;
          btn.setAttribute("aria-label", `Working: ${nText}`);
          btn.title = `Working: ${nText}. Click to ${workOpen ? "collapse" : "expand"}.`;
        } else {
          clearNativeWorkingCount(list);
          st.rows = [];
          if (st.headerNode) {
            const hadFocus = st.headerNode.contains(D.activeElement);
            st.headerNode.hidden = true;
            if (st.headerNode.isConnected) st.headerNode.remove();
            if (hadFocus) focusFitFallback("working", []);
          }
        }
        return;
      }
      if (secId === "snoozed") {
        if (snoozedHeader) assign(snoozedHeader, base);
        if (snoozedPlaceholder) assign(snoozedPlaceholder, base + 2);
        assignZoneEntries(zoneEntries.snoozed, base + 10);
        if (snoozedMore && !snoozedMore.hidden) {
          assign(snoozedMore, shelfToggleOrder(shelfState.snoozed, snoozedHeader) ?? base + 5);
        }
        return;
      }
      if (secId === "settled") {
        if (settledHeader) assign(settledHeader, base);
        if (settledPlaceholder) assign(settledPlaceholder, base + 2);
        assignZoneEntries(zoneEntries.settled, base + 10);
        if (settledMore && !settledMore.hidden) {
          assign(settledMore, shelfToggleOrder(shelfState.settled, settledHeader) ?? base + 5);
        }
        if (settledNativeMore) assign(settledNativeMore, base + 9900);
      }
    });

    // Clean stale attributes/orders on any rows no longer assigned.
    for (const el of list.querySelectorAll(":scope > [data-t3x-rg]")) {
      if (!assignedRg.has(el)) el.removeAttribute("data-t3x-rg");
    }
    for (const el of list.querySelectorAll(":scope > [data-t3x-rg-work-row]")) {
      if (!workRowLis.has(el)) el.removeAttribute("data-t3x-rg-work-row");
    }
    for (const el of workRowLis) {
      if (el.getAttribute("data-t3x-rg-work-row") !== "1") el.setAttribute("data-t3x-rg-work-row", "1");
    }
    for (const [btn, n] of workFailButtons) setWorkFailHeaderPill(btn, n);
    for (const btn of list.querySelectorAll("[data-t3x-work-fail-hdr]")) {
      if (!workFailButtons.has(btn)) setWorkFailHeaderPill(btn, 0);
    }
    for (const el of list.querySelectorAll(":scope > [data-t3x-rg-collapsed]")) {
      if (!collapsedSet.has(el)) el.removeAttribute("data-t3x-rg-collapsed");
    }
    for (const el of collapsedSet) {
      const sec = el.getAttribute("data-t3x-rg") || "";
      if (el.getAttribute("data-t3x-rg-collapsed") !== sec) el.setAttribute("data-t3x-rg-collapsed", sec);
    }
    for (const el of list.querySelectorAll(":scope > [data-t3x-rg-ord]")) {
      if (!assignedOrd.has(el) && !el.getAttribute(OWN)?.startsWith("fit-more-")) clearListOrder(el);
    }
    syncResultGroupRowEdges(list);
  }

  // ---------- sidebar sections: dynamic auto-fit (Option A) ----------
  // Dynamically measures the sidebar scroll viewport and every section's rows so each present
  // section's header and at least its first thread stay in view without scrolling. Prioritizes
  // Working rows first, then balances Active / Result Groups / Pinned / open Older, then Snoozed / Settled.
  const FIT_LABELS = Object.freeze({
    pinned: "pinned",
    active: "open",
    older: "older",
    "needs-input": "needs input",
    "dont-settle": "don't settle",
    "read-first": "read first",
    other: "other",
    working: "working",
    snoozed: "snoozed",
    settled: "settled",
  });
  const fitExpanded = Object.fromEntries(FIT_SECTIONS.map((id) => [id, false]));
  const fitTookShelf = { snoozed: false, settled: false };
  const fitState = Object.fromEntries(FIT_SECTIONS.map((id) => [id, { toggleNode: null, hasExtraHidden: false, rows: [], lastAnchorEl: null, expandAnchorEl: null }]));
  let fitRowHeights = new WeakMap();
  let fitFoldHeight = 29;
  let fitTogglePressed = false;
  let sidebarPointerPressed = false;
  let shelfSyncDeferred = false;
  let fitSyncDeferred = false;
  let fitSyncRaf = 0;
  let fitSyncUser = false;
  let fitResizeObs = null;
  let fitObservedVp = null;
  let fitLastWidth = 0;
  let fitLastScope = "";
  let fitLastList = null;
  let fitLastKeys = [];

  function resetChangedSectionLimits(before) {
    for (const id of FIT_PRIMARY) {
      const key = SECTION_LIMITS[id].key;
      if (!shelfRuleEqual(before[key], settings[key])) {
        fitExpanded[id] = false;
        fitState[id].expandAnchorEl = null;
      }
    }
  }
  function resetFitExpandState() {
    for (const id of FIT_SECTIONS) {
      fitExpanded[id] = false;
      fitState[id].expandAnchorEl = null;
    }
    fitTookShelf.snoozed = false;
    fitTookShelf.settled = false;
  }
  function clearFitHeightCache() {
    fitRowHeights = new WeakMap();
    fitFoldHeight = 29;
  }
  function detachFitResizeObserver() {
    fitResizeObs?.disconnect();
    fitResizeObs = null;
    fitObservedVp = null;
  }
  function clearFitDom() {
    detachFitResizeObserver();
    for (const id of FIT_PRIMARY) {
      shelfLiveCount[id] = null;
      updateShelfSummaryText(id);
    }
    for (const li of D.querySelectorAll("li[data-t3x-fit-folded]")) li.removeAttribute("data-t3x-fit-folded");
    for (const u of D.querySelectorAll("ul[data-t3x-fit-shelf]")) u.removeAttribute("data-t3x-fit-shelf");
    for (const u of D.querySelectorAll("ul[data-t3x-fit-hide-settled-more]")) u.removeAttribute("data-t3x-fit-hide-settled-more");
    for (const id of FIT_SECTIONS) {
      const st = fitState[id];
      if (st.toggleNode) {
        const hadFocus = st.toggleNode.contains(D.activeElement);
        st.toggleNode.hidden = true;
        if (st.toggleNode.isConnected) st.toggleNode.remove();
        if (hadFocus) focusFitFallback(id, st.rows);
      }
      st.hasExtraHidden = false;
      st.rows = [];
      st.lastAnchorEl = null;
      st.expandAnchorEl = null;
    }
    fitLastList = null;
    fitLastScope = "";
    fitLastKeys = [];
  }
  function focusFitFallback(secId, rows) {
    if (secId === "working" || secId === "snoozed" || secId === "settled") {
      const hdr = findShelfToggle(secId);
      if (hdr?.isConnected) { hdr.focus({ preventScroll: true }); return; }
      if (secId === "working") {
        const fb = rgState.working?.headerNode?.querySelector?.(".t3x-rg-btn");
        if (fb?.isConnected && !rgState.working.headerNode.hidden) { fb.focus({ preventScroll: true }); return; }
      }
    }
    if (RESULT_GROUP_IDS.includes(secId)) {
      const rgBtn = rgState[secId]?.headerNode?.querySelector?.(".t3x-rg-btn");
      if (rgBtn?.isConnected && !rgState[secId].headerNode.hidden) { rgBtn.focus({ preventScroll: true }); return; }
    }
    if (secId === "older") {
      const olderBtn = features.older?.node?.querySelector?.(".t3x-older-btn");
      if (olderBtn?.isConnected && !features.older.node.hidden) { olderBtn.focus({ preventScroll: true }); return; }
    }
    const list = Array.isArray(rows) ? rows : [];
    for (let i = list.length - 1; i >= 0; i--) {
      const li = list[i];
      if (!li?.isConnected || li.hasAttribute("data-t3x-fit-folded")) continue;
      const target = li.querySelector('button, [role="button"], a[href], [tabindex]');
      if (target) { target.focus({ preventScroll: true }); return; }
    }
  }
  function scheduleFitSync(opts) {
    if (disposed || paused) return;
    if (opts?.user) fitSyncUser = true;
    if (fitSyncRaf) return;
    fitSyncRaf = requestAnimationFrame(() => {
      fitSyncRaf = 0;
      const user = fitSyncUser;
      fitSyncUser = false;
      if (disposed || paused) return;
      if (fitTogglePressed || shelfTogglePressed || sidebarPointerPressed) {
        fitSyncDeferred = true;
        return;
      }
      syncFitSections({ user });
    });
  }
  const isSidebarInteractiveTarget = (target) => {
    if (!target || target.nodeType !== 1) return false;
    if (target.closest?.('li[data-thread-item], li[data-t3x^="fit-more-"], li[data-t3x^="shelf-more-"], li[data-t3x^="rg-hdr-"], li[data-t3x="older"], [data-testid^="sidebar-"][data-testid$="-shelf-toggle"]')) return true;
    const list = findFitList();
    return Boolean(list && list.contains(target));
  };
  listen(D, "pointerdown", (e) => {
    if (disposed || paused) return;
    if (isSidebarInteractiveTarget(e.target)) sidebarPointerPressed = true;
  }, true);
  const finishSidebarPointer = () => {
    if (!sidebarPointerPressed) return;
    sidebarPointerPressed = false;
    later(0, () => {
      if (disposed || paused || sidebarPointerPressed || fitTogglePressed || shelfTogglePressed) return;
      if (shelfSyncDeferred) {
        shelfSyncDeferred = false;
        syncShelfLimits({ fromFit: true });
      }
      if (fitSyncDeferred) {
        fitSyncDeferred = false;
        syncFitSections();
      }
    });
  };
  const clearSidebarPointer = () => {
    sidebarPointerPressed = false;
  };
  const finishFitTogglePointer = () => {
    if (!fitTogglePressed) return;
    fitTogglePressed = false;
    later(0, () => {
      if (!disposed && !paused && !fitTogglePressed && !shelfTogglePressed && !sidebarPointerPressed) {
        syncShelfLimits({ fromFit: true });
        syncFitSections();
      }
    });
  };
  listen(W, "pointerup", finishSidebarPointer, true);
  listen(W, "pointercancel", finishSidebarPointer, true);
  listen(W, "dragstart", clearSidebarPointer, true);
  listen(W, "dragend", finishSidebarPointer, true);
  listen(W, "blur", finishSidebarPointer);
  listen(W, "pointerup", finishFitTogglePointer, true);
  listen(W, "pointercancel", finishFitTogglePointer, true);
  listen(W, "resize", () => { if (settings.fitSections) scheduleFitSync(); });
  cleanups.push(() => {
    if (fitSyncRaf && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(fitSyncRaf);
      fitSyncRaf = 0;
    }
    detachFitResizeObserver();
  });

  function findFitList() {
    const ph = single('li[data-testid="sidebar-active-placeholder"]').el;
    if (ph?.parentElement?.tagName === "UL") return ph.parentElement;
    for (const tid of ["sidebar-working-header", "sidebar-settled-header", "sidebar-snoozed-header"]) {
      const hdr = single(`li[data-testid="${tid}"]`).el;
      if (hdr?.parentElement?.tagName === "UL") return hdr.parentElement;
    }
    return null;
  }
  function findFitViewport(list) {
    if (!list) return null;
    const explicit = list.closest('[data-slot="scroll-area-viewport"]');
    if (explicit) return explicit;
    for (let cur = list.parentElement; cur && cur !== D.body && cur !== D.documentElement; cur = cur.parentElement) {
      const oy = getComputedStyle(cur).overflowY;
      if (oy === "auto" || oy === "scroll" || oy === "overlay") return cur;
    }
    return null;
  }
  function observeFitViewport(vp) {
    if (fitObservedVp === vp) return;
    detachFitResizeObserver();
    fitObservedVp = vp;
    if (vp && typeof ResizeObserver === "function") {
      fitResizeObs = new ResizeObserver(() => scheduleFitSync());
      fitResizeObs.observe(vp);
    }
  }
  function buildFitToggle(secId) {
    const chev = h("span", { class: "t3x-fit-chev", "aria-hidden": "true" });
    const label = h("span", { class: "t3x-fit-label" });
    const pill = h("span", { class: "t3x-fit-pill" }, chev, label);
    const rule = h("span", { class: "t3x-fit-rule", "aria-hidden": "true" });
    const btn = h("button", {
      type: "button",
      class: "t3x-fit-more-btn",
      "data-t3x-fit-toggle": secId,
      "aria-expanded": "false",
      onpointerdown: () => { fitTogglePressed = true; },
      onclick: () => {
        fitTogglePressed = false;
        sidebarPointerPressed = false;
        const next = !fitExpanded[secId];
        fitExpanded[secId] = next;
        fitState[secId].expandAnchorEl = next ? fitState[secId].lastAnchorEl : null;
        let touchedShelf = false;
        if (secId === "snoozed" || secId === "settled") {
          if (next && fitState[secId].hasExtraHidden) {
            fitTookShelf[secId] = true;
            shelfExpandedAll[secId] = true;
            touchedShelf = true;
          } else if (!next && fitTookShelf[secId]) {
            fitTookShelf[secId] = false;
            shelfExpandedAll[secId] = false;
            touchedShelf = true;
          }
        }
        if (touchedShelf) syncShelfLimits({ user: true, fromFit: true });
        syncFitSections({ user: true });
        decorateLastMsg();
        decorateNeeds();
        decorateSettle();
      },
    }, pill, rule);
    return h("li", { [OWN]: `fit-more-${secId}`, class: "t3x-fit-more list-none", hidden: true }, btn);
  }
  function fitElementHeight(el, rowGap, ignoreAutoMargin) {
    if (!el || el.hidden) return 0;
    const h = el.offsetHeight;
    if (h <= 0) return 0;
    let mt = 0, mb = 0;
    if (!ignoreAutoMargin) {
      const cs = getComputedStyle(el);
      mt = parseFloat(cs.marginTop) || 0;
      mb = parseFloat(cs.marginBottom) || 0;
    }
    return h + mt + mb + rowGap;
  }
  // Prefix the existing total without changing React-owned text or counting group headers.
  // A paginated shelf's total can exceed the number of loaded threads.
  function syncShownCounts(list, fitHidden = {}, rawUnits = {}) {
    const stale = new Set(D.querySelectorAll("[data-t3x-showing]"));
    const mark = (el, text) => {
      if (!el) return;
      stale.delete(el);
      if (el.getAttribute("data-t3x-showing") !== text) el.setAttribute("data-t3x-showing", text);
    };
    if (list) for (const id of FIT_SECTIONS) {
      const shelf = shelfState[id];
      const hidden = (fitHidden[id] || 0) + (shelf?.hiddenThreads || 0);
      if (!hidden) continue;
      const custom = rgState[id]?.headerNode;
      const btn = id === "older" ? list.querySelector(".t3x-older-btn")
        : custom?.isConnected && !custom.hidden ? custom.firstElementChild
        : SHELF_LIMITS[id] || id === "working" ? findShelfToggle(id) : null;
      if (btn && btn.getAttribute("aria-expanded") !== "true") continue;
      const counter = btn?.querySelector('.t3x-rg-count,.t3x-older-count,[data-t3x="work-count"]') || findNativeCountSpan(btn);
      const total = Number(counter?.textContent);
      if (counter && total >= hidden) {
        const loaded = shelf?.loadedThreads || total;
        mark(counter, String(Math.max(0, Math.min(total, loaded) - hidden)));
      } else if (id === "pinned" || id === "active") {
        const loaded = rawUnits[id]?.reduce((n, unit) => n + unitThreadCount(unit), 0) || 0;
        const marker = id === "pinned" ? list.querySelector('[data-testid="sidebar-pinned-header"]') : null;
        const text = (loaded - hidden) + " of " + loaded;
        if (marker && settings.pinnedLabel) mark(marker, text);
        else mark(fitState[id].toggleNode?.querySelector(".t3x-fit-label"), text + " · ");
      }
    }
    for (const el of stale) el.removeAttribute("data-t3x-showing");
  }
  function syncFitSections(opts = {}) {
    if (paused || disposed || fitTogglePressed || shelfTogglePressed || sidebarPointerPressed) {
      if (fitTogglePressed || shelfTogglePressed || sidebarPointerPressed) fitSyncDeferred = true;
      return;
    }
    fitSyncDeferred = false;
    const manualLimits = FIT_PRIMARY.some((id) => settings[SECTION_LIMITS[id].key].unit !== "auto");
    if (!settings.fitSections && !manualLimits) {
      resetFitExpandState();
      clearFitDom();
      syncShownCounts(findFitList());
      return;
    }
    const list = findFitList();
    const vp = findFitViewport(list);
    if (!list || (!vp && !manualLimits)) {
      clearFitDom();
      syncShownCounts(list);
      return;
    }
    observeFitViewport(settings.fitSections ? vp : null);
    const vpH = vp?.clientHeight || 0;
    const vpW = vp?.clientWidth || 0;
    if (vpH <= 0 && !manualLimits) return;
    if (fitLastWidth > 0 && Math.abs(vpW - fitLastWidth) > 2) clearFitHeightCache();
    fitLastWidth = vpW;
    if (shelfDragging(list)) return;

    const listStyle = getComputedStyle(list);
    const rowGap = parseFloat(listStyle.rowGap) || 0;
    // Measure vertical wrapper padding/borders from list up through viewport + tiny cushion so rounding never scrolls.
    let chromeH = 4;
    for (let cur = list; cur; cur = cur.parentElement) {
      const cs = cur === list ? listStyle : getComputedStyle(cur);
      chromeH += (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
      if (cur !== vp) {
        chromeH += (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.borderBottomWidth) || 0);
      } else {
        break;
      }
    }

    const nativeWorkToggle = findShelfToggle("working");
    const fallbackWorkBtn = rgState.working?.headerNode && !rgState.working.headerNode.hidden
      ? rgState.working.headerNode.querySelector(".t3x-rg-btn")
      : null;
    const workExpanded = nativeWorkToggle
      ? nativeWorkToggle.getAttribute("aria-expanded") !== "false"
      : (fallbackWorkBtn ? fallbackWorkBtn.getAttribute("aria-expanded") !== "false" : true);
    const snoozeExpanded = findShelfToggle("snoozed")?.getAttribute("aria-expanded") === "true";
    const settleExpanded = findShelfToggle("settled")?.getAttribute("aria-expanded") === "true";
    if (!workExpanded) { fitExpanded.working = false; fitState.working.expandAnchorEl = null; }
    if (!snoozeExpanded) { fitExpanded.snoozed = false; fitTookShelf.snoozed = false; fitState.snoozed.expandAnchorEl = null; }
    if (!settleExpanded) { fitExpanded.settled = false; fitTookShelf.settled = false; fitState.settled.expandAnchorEl = null; }

    const rawUnits = Object.fromEntries(FIT_SECTIONS.map((id) => [id, []]));
    const fitGroupsByKey = new Map();
    const extraHidden = { snoozed: shelfState.snoozed.hiddenThreads || 0, settled: shelfState.settled.hiddenThreads || 0 };
    const shelfToggleH = { snoozed: 0, settled: 0 };
    let settledNativeMoreH = 0;
    let shelfHeaderCount = 0;
    let rgHeaderCount = 0;
    let olderHeaderVisible = false;
    let zone = "top";

    const pushFitRow = (secId, li, shelfParent) => {
      if (shelfParent.startsWith("group:") && fitGroupsByKey.has(shelfParent)) {
        const g = fitGroupsByKey.get(shelfParent);
        g.lis.push(li);
        g.rows.push(li);
      } else {
        rawUnits[secId].push({ lis: [li], rows: [li], isGroup: false });
      }
    };

    for (const li of list.children) {
      const own = li.getAttribute(OWN);
      if (own?.startsWith("fit-more-")) continue;
      if (own?.startsWith("rg-hdr-")) {
        if (!li.hidden) {
          rgHeaderCount++;
          chromeH += fitElementHeight(li, rowGap, false);
        }
        continue;
      }
      if (own === "shelf-more-snoozed" || own === "shelf-more-settled") {
        const key = own === "shelf-more-snoozed" ? "snoozed" : "settled";
        if (!li.hidden) {
          const sh = fitElementHeight(li, rowGap, false);
          if (sh > 0) fitRowHeights.set(li, sh);
          shelfToggleH[key] = sh || fitRowHeights.get(li) || 29;
        }
        continue;
      }
      const tid = li.getAttribute("data-testid") || "";
      if (tid === "sidebar-pinned-header") {
        zone = "pinned";
        chromeH += fitElementHeight(li, rowGap, false);
        continue;
      }
      if (tid === "sidebar-pinned-divider") {
        zone = "between";
        chromeH += fitElementHeight(li, rowGap, false);
        continue;
      }
      if (tid === "sidebar-active-placeholder") {
        zone = "active";
        chromeH += fitElementHeight(li, rowGap, false);
        continue;
      }
      if (tid === "sidebar-working-header") {
        zone = "working";
        shelfHeaderCount++;
        chromeH += fitElementHeight(li, rowGap, true); // never count Tailwind mt-auto spacer!
        continue;
      }
      if (tid === "sidebar-snoozed-header") {
        zone = "snoozed";
        shelfHeaderCount++;
        chromeH += fitElementHeight(li, rowGap, true);
        continue;
      }
      if (tid === "sidebar-settled-header") {
        zone = "settled";
        shelfHeaderCount++;
        chromeH += fitElementHeight(li, rowGap, true);
        continue;
      }
      if (tid === "sidebar-settled-placeholder" || tid === "sidebar-snoozed-placeholder") {
        chromeH += fitElementHeight(li, rowGap, false);
        continue;
      }
      if (own === "older") {
        if (!li.hidden) {
          olderHeaderVisible = true;
          chromeH += fitElementHeight(li, rowGap, false);
        }
        continue;
      }
      // Native T3 thread group header: keep header + all its outline members as one atomic Auto-Fit unit.
      const grpBtn = !li.matches("li[data-thread-item]") && li.querySelector('button[data-sidebar-row^="group:"]');
      if (grpBtn) {
        const gKey = grpBtn.getAttribute("data-sidebar-row");
        const gm = /^group:([a-z]+):/.exec(gKey);
        const gZone = gm ? gm[1] : zone;
        if (gZone === "working" && !workExpanded) continue;
        if (gZone === "snoozed") {
          if (!snoozeExpanded || li.hasAttribute("data-t3x-shelf-folded")) continue;
        }
        if (gZone === "settled") {
          if (!settleExpanded || li.hasAttribute("data-t3x-shelf-folded")) continue;
        }
        let targetSec = gZone;
        if (gZone === "active" && list.hasAttribute("data-t3x-rg-active")) {
          const gid = li.getAttribute("data-t3x-rg");
          if (gid && Object.prototype.hasOwnProperty.call(rawUnits, gid)) {
            if (li.hasAttribute("data-t3x-rg-collapsed")) continue;
            targetSec = gid;
          }
        }
        if (Object.prototype.hasOwnProperty.call(rawUnits, targetSec)) {
          const unit = { lis: [li], rows: [], isGroup: true, groupKey: gKey };
          fitGroupsByKey.set(gKey, unit);
          rawUnits[targetSec].push(unit);
          continue;
        }
      }
      if (li.matches("li[data-thread-item]")) {
        // Respect T3's project-folder mode: never fold rows nested under project folders.
        if (li.querySelector('[data-testid="sidebar-row-folder"]')) {
          chromeH += fitElementHeight(li, rowGap, false);
          continue;
        }
        const shelfParent = li.querySelector("[data-sidebar-parent]")?.getAttribute("data-sidebar-parent") || "";
        const sec = rowSection(li);
        if (shelfParent === "shelf:working" || sec === "working" || zone === "working") {
          if (workExpanded) pushFitRow("working", li, shelfParent);
          continue;
        }
        if (shelfParent === "shelf:snoozed" || sec === "snoozed" || zone === "snoozed") {
          if (!snoozeExpanded) continue;
          if (!li.hasAttribute("data-t3x-shelf-folded")) pushFitRow("snoozed", li, shelfParent);
          continue;
        }
        if (shelfParent === "shelf:settled" || sec === "settled" || zone === "settled") {
          if (!settleExpanded) continue;
          if (!li.hasAttribute("data-t3x-shelf-folded")) pushFitRow("settled", li, shelfParent);
          continue;
        }
        if (sec === "pinned" || zone === "pinned") {
          pushFitRow("pinned", li, shelfParent);
          continue;
        }
        if (sec === "active" || zone === "active") {
          if (list.hasAttribute("data-t3x-rg-active")) {
            const gid = li.getAttribute("data-t3x-rg");
            if (gid && Object.prototype.hasOwnProperty.call(rawUnits, gid)) {
              if (!li.hasAttribute("data-t3x-rg-collapsed")) {
                pushFitRow(gid, li, shelfParent);
              }
              continue;
            }
          }
          if (settings.foldOlder && li.hasAttribute("data-t3x-older")) {
            if (settings.olderOpen) pushFitRow("older", li, shelfParent);
          } else {
            pushFitRow("active", li, shelfParent);
          }
          continue;
        }
      }
      // Draft rows, project-folder headers, native settled:more (when visible), or any other chrome <li>.
      if (li.querySelector('button[data-sidebar-row="settled:more"]')) {
        if (!list.hasAttribute("data-t3x-settled-folded")) {
          const mh = fitElementHeight(li, rowGap, false);
          if (mh > 0) fitRowHeights.set(li, mh);
          settledNativeMoreH = mh || fitRowHeights.get(li) || 29;
        }
        continue;
      }
      chromeH += fitElementHeight(li, rowGap, li.classList.contains("mt-auto"));
    }

    // Keep Working Auto-Fit units in exact CSS Flexbox visual order (native Working rows first, then routed Working groups/rows).
    if (list.hasAttribute("data-t3x-rg-list") && rawUnits.working.length > 1) {
      const unitOrd = (u) => {
        const n = Number(u.lis[0]?.getAttribute?.("data-t3x-rg-ord"));
        return Number.isFinite(n) ? n : Infinity;
      };
      rawUnits.working.sort((a, b) => unitOrd(a) - unitOrd(b));
    }

    const rawRows = Object.fromEntries(FIT_SECTIONS.map((id) => [id, rawUnits[id].flatMap((u) => u.rows)]));

    // If only one section exists with no shelf, result group, or older header below it, there is no other section to reveal.
    const presentSections = (rawUnits.pinned.length > 0 ? 1 : 0) + (rawUnits.active.length > 0 ? 1 : 0) + (olderHeaderVisible ? 1 : 0) + rgHeaderCount + shelfHeaderCount;
    if (presentSections < 2 && !manualLimits) {
      for (const li of D.querySelectorAll("li[data-t3x-fit-folded]")) li.removeAttribute("data-t3x-fit-folded");
      for (const u of D.querySelectorAll("ul[data-t3x-fit-shelf]")) u.removeAttribute("data-t3x-fit-shelf");
      for (const u of D.querySelectorAll("ul[data-t3x-fit-hide-settled-more]")) u.removeAttribute("data-t3x-fit-hide-settled-more");
      for (const id of FIT_SECTIONS) {
        const st = fitState[id];
        if (st.toggleNode) {
          const hadFocus = st.toggleNode.contains(D.activeElement);
          st.toggleNode.hidden = true;
          if (st.toggleNode.isConnected) st.toggleNode.remove();
          if (hadFocus) focusFitFallback(id, rawRows[id]);
        }
      }
      syncShownCounts(list);
      syncResultGroupRowEdges(list);
      return;
    }

    // Reset temporary expands on project-scope switch (not on small row updates or pagination).
    const scope = list.closest('[data-slot="sidebar-content"]')?.getAttribute("data-sidebar-scope") ?? "";
    const allKeys = [...rawRows.pinned, ...rawRows.active, ...RESULT_GROUP_IDS.flatMap((id) => rawRows[id]), ...rawRows.working].map((li) => li.getAttribute("data-thread-item") || "");
    if (fitLastList !== null && ((fitLastScope !== scope) || shelfScopeChanged(fitLastKeys, allKeys, "active"))) {
      resetFitExpandState();
    }
    fitLastList = list;
    fitLastScope = scope;
    fitLastKeys = allKeys;

    // Measure or recall each atomic unit's outer height without forcing layout thrash on hidden rows.
    const sectionsInput = [];
    const ruleNow = Date.now();
    for (const id of FIT_SECTIONS) {
      const units = rawUnits[id];
      const rule = settings[SECTION_LIMITS[id].key];
      fitState[id].rows = rawRows[id];
      fitState[id].hasExtraHidden = (id === "snoozed" || id === "settled") && extraHidden[id] > 0;
      if (!units.length) {
        sectionsInput.push({ id, rule, items: [], expanded: false, extraHidden: 0,
          shelfToggleH: shelfToggleH[id] || 0, nativeMoreH: id === "settled" ? settledNativeMoreH : 0 });
        continue;
      }
      let sumVis = 0, countVis = 0;
      const measured = units.map((u) => {
        let total = 0, allVis = true;
        for (const li of u.lis) {
          if (!li.hasAttribute("data-t3x-fit-folded") && li.offsetHeight > 0) {
            const h = fitElementHeight(li, rowGap, false);
            fitRowHeights.set(li, h);
            total += h;
          } else {
            allVis = false;
            total += fitRowHeights.get(li) || 0;
          }
        }
        if (allVis && total > 0) {
          sumVis += total;
          countVis++;
          return total;
        }
        return total > 0 ? total : null;
      });
      const fallbackH = id === "snoozed" || id === "settled" ? 32 : 38;
      const avgH = countVis > 0 ? sumVis / countVis : fallbackH;
      const items = units.map((u, i) => ({
        height: measured[i] ?? (u.lis.reduce((acc, li) => acc + (fitRowHeights.get(li) ?? fallbackH), 0) || avgH),
        protected: u.lis.some((li) => shelfRowProtected(li)),
        messageAt: !SHELF_LIMITS[id] && isShelfTimeRule(rule) ? unitMessageAt(u, ruleNow) : null,
      }));
      const isShelf = id === "snoozed" || id === "settled";
      const anchorEl = fitExpanded[id] ? fitState[id].expandAnchorEl : null;
      const anchorIndex = anchorEl ? units.findIndex((u) => u.lis.includes(anchorEl)) : -1;
      sectionsInput.push({
        id,
        rule,
        items,
        expanded: fitExpanded[id],
        anchorIndex,
        extraHidden: isShelf ? extraHidden[id] : 0,
        shelfToggleH: isShelf ? shelfToggleH[id] : 0,
        nativeMoreH: id === "settled" ? settledNativeMoreH : 0,
        tookShelf: isShelf && fitTookShelf[id],
        userExpandedShelf: isShelf && shelfExpandedAll[id] && !fitExpanded[id],
      });
    }

    let foldHeight = fitFoldHeight;
    for (const id of FIT_SECTIONS) {
      const n = fitState[id].toggleNode;
      if (n && n.isConnected && !n.hidden && n.offsetHeight > 0) {
        foldHeight = fitElementHeight(n, rowGap, false);
        fitFoldHeight = foldHeight;
        break;
      }
    }

    const primaryOrder = list.hasAttribute("data-t3x-rg-active")
      ? [...normalizeSectionOrder(settings.sectionOrder).filter((id) => id !== "snoozed" && id !== "settled"), "pinned", "active", "older"]
      : null;
    const available = settings.fitSections && vpH > 0 && presentSections >= 2 ? vpH - chromeH : Infinity;
    const plan = sectionDisplayPlan(sectionsInput, available, { foldHeight, primaryOrder, now: ruleNow });
    const foldedSet = new Set();
    const fitHidden = {};
    const overrideShelves = [];
    let hideSettledMore = false;
    let unfoldedActiveOrOlder = false;
    let unfoldedAny = false;

    for (const id of FIT_SECTIONS) {
      const st = fitState[id];
      const units = rawUnits[id];
      const rows = rawRows[id];
      const sp = plan.sections[id];
      if (!sp) continue;
      if (!SHELF_LIMITS[id]) {
        shelfLiveCount[id] = sp.liveCount ?? null;
        updateShelfSummaryText(id);
      }
      let foldedThreadCount = 0;
      units.forEach((u, i) => {
        if (sp.folded[i]) {
          foldedThreadCount += unitThreadCount(u);
          for (const li of u.lis) {
            foldedSet.add(li);
            if (li.getAttribute("data-t3x-fit-folded") !== id) li.setAttribute("data-t3x-fit-folded", id);
          }
        } else {
          for (const li of u.lis) {
            if (li.getAttribute("data-t3x-fit-folded") === id) {
              li.removeAttribute("data-t3x-fit-folded");
              unfoldedAny = true;
              if (id === "active" || id === "older" || RESULT_GROUP_IDS.includes(id)) unfoldedActiveOrOlder = true;
            }
          }
        }
      });
      fitHidden[id] = foldedThreadCount;
      if (sp.overridesShelfToggle) overrideShelves.push(id);
      if (sp.hideNativeMore) hideSettledMore = true;

      if (!sp.showToggle) {
        st.lastAnchorEl = null;
        fitExpanded[id] = false;
        st.expandAnchorEl = null;
        if (st.toggleNode) {
          const hadFocus = st.toggleNode.contains(D.activeElement);
          st.toggleNode.hidden = true;
          if (st.toggleNode.isConnected) st.toggleNode.remove();
          if (hadFocus) focusFitFallback(id, rows);
        }
      } else {
        st.toggleNode ??= buildFitToggle(id);
        const node = st.toggleNode;
        const hadFocus = node.contains(D.activeElement);
        const anchor = sp.toggleAfterIndex >= 0 ? units[sp.toggleAfterIndex].lis.at(-1) : null;
        const first = units[0]?.lis[0];
        if (sp.toggleMode !== "fewer") st.lastAnchorEl = anchor;
        if (list.hasAttribute("data-t3x-rg-list")) {
          if (node.parentElement !== list) {
            list.append(node);
            if (hadFocus) node.firstElementChild?.focus({ preventScroll: true });
          }
          const ord = (anchor || first)?.getAttribute("data-t3x-rg-ord");
          if (ord != null) setListOrder(node, Number(ord) + (anchor ? 1 : -1));
        } else {
          clearListOrder(node);
          if (anchor && node.previousElementSibling !== anchor) anchor.after(node);
          else if (!anchor && first && node.nextElementSibling !== first) first.before(node);
          if (hadFocus && !node.contains(D.activeElement)) node.firstElementChild?.focus({ preventScroll: true });
        }
        node.hidden = false;
        const btn = node.firstElementChild;
        const pill = btn.firstElementChild;
        const labelEl = pill.lastElementChild;
        const isFewer = sp.toggleMode === "fewer";
        const shownHidden = foldedThreadCount + ((id === "snoozed" || id === "settled") ? extraHidden[id] : 0) || sp.displayHidden;
        const text = isFewer ? "Show fewer" : `${shownHidden} more`;
        if (labelEl.textContent !== text) labelEl.textContent = text;
        btn.setAttribute("aria-expanded", isFewer ? "true" : "false");
        const secWord = FIT_LABELS[id] || id;
        const ariaLabel = isFewer
          ? `Show fewer ${secWord} threads`
          : `Show ${shownHidden} more ${secWord} ${shownHidden === 1 ? "thread" : "threads"}`;
        btn.setAttribute("aria-label", ariaLabel);
        btn.title = isFewer ? `Return ${secWord} threads to their saved limit` : ariaLabel;
      }
    }

    for (const li of D.querySelectorAll("li[data-t3x-fit-folded]")) {
      if (!foldedSet.has(li)) {
        const old = li.getAttribute("data-t3x-fit-folded");
        li.removeAttribute("data-t3x-fit-folded");
        unfoldedAny = true;
        if (old === "active" || old === "older" || RESULT_GROUP_IDS.includes(old)) unfoldedActiveOrOlder = true;
      }
    }
    const shelfAttr = overrideShelves.join(" ");
    for (const u of D.querySelectorAll("ul[data-t3x-fit-shelf]")) {
      if (u !== list || !shelfAttr) u.removeAttribute("data-t3x-fit-shelf");
    }
    if (shelfAttr && list.getAttribute("data-t3x-fit-shelf") !== shelfAttr) {
      list.setAttribute("data-t3x-fit-shelf", shelfAttr);
    }
    for (const u of D.querySelectorAll("ul[data-t3x-fit-hide-settled-more]")) {
      if (u !== list || !hideSettledMore) u.removeAttribute("data-t3x-fit-hide-settled-more");
    }
    if (hideSettledMore && !list.hasAttribute("data-t3x-fit-hide-settled-more")) {
      list.setAttribute("data-t3x-fit-hide-settled-more", "");
    }
    syncShownCounts(list, fitHidden, rawUnits);
    syncResultGroupRowEdges(list);
    if (unfoldedActiveOrOlder && settings.timeGaps && !opts?.fromGaps) {
      const tracked = [...rawRows.active, ...rawRows.older, ...RESULT_GROUP_IDS.flatMap((id) => rawRows[id])];
      const beforeGaps = tracked.map((li) => li.hasAttribute("data-t3x-gap"));
      decorateGaps();
      if (tracked.some((li, i) => li.hasAttribute("data-t3x-gap") !== beforeGaps[i])) {
        syncFitSections({ ...opts, fromGaps: true });
      }
    }
    if (unfoldedAny && settings.showLastMessageTime) decorateLastMsg();
    if (unfoldedAny && settings.needsYou) decorateNeeds();
    if (unfoldedAny && settings.settleStates) decorateSettle();
  }

  // ---------- shared /grouping timestamps (gaps by time + shelf time limits) ----------
  let gapTimes = null, groupTimes = null, groupInflight = null, groupTriedAt = 0, groupForceAt = 0, groupEnv = null, groupAsOf = 0, groupOk = false;
  function fetchGroupingTimes(force = false) {
    if (disposed || groupInflight) return;
    const now = Date.now();
    if (force) {
      if (now - groupForceAt < 5e3) return;
      groupForceAt = now;
    } else if (now - groupTriedAt < 60e3) {
      return;
    }
    groupTriedAt = now;
    const ctrl = new AbortController();
    requests.add(ctrl);
    const kill = setTimeout(() => ctrl.abort(), 15e3);
    const req = fetch(`${BASE}grouping`, { cache: "no-store", signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then(guarded("gaps", (j) => {
        if (disposed) return;
        const gm = new Map();
        const tm = new Map();
        for (const t of Array.isArray(j?.threads) ? j.threads : []) {
          if (typeof t?.id !== "string") continue;
          if (Number.isFinite(t.ageAt)) gm.set(t.id, t.ageAt);
          if (Number.isFinite(t.ageAt) || Number.isFinite(t.settledAt) || Number.isFinite(t.snoozedUntil)) {
            tm.set(t.id, {
              ageAt: Number.isFinite(t.ageAt) ? t.ageAt : null,
              settledAt: Number.isFinite(t.settledAt) ? t.settledAt : null,
              snoozedUntil: Number.isFinite(t.snoozedUntil) ? t.snoozedUntil : null,
            });
          }
        }
        gapTimes = gm.size ? gm : null;
        groupTimes = tm.size ? tm : null;
        groupEnv = typeof j?.localEnvironmentId === "string" && j.localEnvironmentId ? j.localEnvironmentId : null;
        groupOk = j?.ok === true && Boolean(groupEnv);
        groupAsOf = Number.isFinite(j?.asOf) ? j.asOf : 0;
        if (groupInflight === req) groupInflight = null;
        decorateGaps();
        syncShelfLimits();
      }), () => {
        if (groupInflight === req) groupInflight = null;
        if (!disposed) {
          gapTimes = null;
          groupTimes = null;
          groupOk = false;
          groupAsOf = 0;
          syncShelfLimits();
        }
      })
      .finally(() => {
        clearTimeout(kill);
        requests.delete(ctrl);
        if (groupInflight === req) groupInflight = null;
      });
    groupInflight = req;
  }
  function fetchGapTimes() {
    if (!settings.timeGaps) return;
    fetchGroupingTimes(false);
  }
  // T3 keys a row "<environment id>:<thread id>"; the service reads this Mac's database only, so
  // a row matches only with this Mac's environment and the complete thread id.
  function rowTime(li) {
    if (!gapTimes || !groupEnv) return null;
    const key = li.getAttribute("data-thread-item") || "";
    if (!key.startsWith(`${groupEnv}:`)) return null;
    return gapTimes.get(key.slice(groupEnv.length + 1)) ?? null;
  }
  function decorateGaps() {
    const on = settings.timeGaps;
    if (on) fetchGapTimes();
    const marked = new Set(D.querySelectorAll("li[data-t3x-gap]"));
    if (on && gapTimes) {
      for (const ph of D.querySelectorAll('li[data-testid="sidebar-active-placeholder"]')) {
        const ul = ph.parentElement;
        if (ul?.hasAttribute("data-t3x-rg-active")) {
          for (const gid of RESULT_GROUP_IDS) {
            const run = rgState[gid].rows.filter((li) => li.isConnected && !rowNativeGroup(li) && li.checkVisibility());
            gapsBefore(run.map(rowTime)).forEach((g, i) => {
              if (!g) return;
              marked.delete(run[i]);
              if (!run[i].hasAttribute("data-t3x-gap")) run[i].setAttribute("data-t3x-gap", "");
            });
          }
          continue;
        }
        let run = [];
        const flush = () => {
          gapsBefore(run.map(rowTime)).forEach((g, i) => {
            if (!g) return;
            marked.delete(run[i]);
            if (!run[i].hasAttribute("data-t3x-gap")) run[i].setAttribute("data-t3x-gap", "");
          });
          run = [];
        };
        for (let li = ph.nextElementSibling; li; li = li.nextElementSibling) {
          if (li.hasAttribute(OWN)) { flush(); continue; } // the fold row
          if (isMarker(li)) break;
          if (!li.matches("li[data-thread-item]")) { flush(); continue; } // T3 thread-group header
          if (rowNativeGroup(li)) { flush(); continue; } // never insert time gaps inside a thread group
          if (li.checkVisibility()) run.push(li);
        }
        flush();
      }
    }
    for (const li of marked) li.removeAttribute("data-t3x-gap");
  }

  // ---------- one-row titles: keep a trailing (N) or (Model) visible ----------
  // T3's title span already ends in "…" on one line once the wrap is undone (CSS). When a title
  // ending in "(2)" or "(Opus)" is cut, an owned aria-hidden copy of that ending sits beside it, so
  // handover chains stay apart. Screen readers keep T3's own label; the text is never edited.
  // 4736 removed the title attributes; data-thread-item is T3's stable row hook.
  const TITLE_SEL = '[data-thread-item] [data-sidebar-row] span.text-start.text-sm, [data-thread-item] span.min-w-0.flex-1.text-start, :is([data-testid="sidebar-row-card"], [data-testid="sidebar-row-slim"], [data-testid="sidebar-row-outline"]) span[aria-hidden].min-w-0.flex-1';

  // ---------- break check (checker 1) ----------
  // No DOM text, ids, settings values or discovered font families enter a result.
  const CHECKER_VERSION = "1";
  const CHECK_NAMES = { threadtitles: "Thread titles font", onerow: "One-row titles", compact: "Compact threads", marker: "Selected thread marker", panel: "panel", bars: "bars", header: "header", composer: "composer", older: "Older" };
  const CHECK_CACHE = "t3x:break-check:v1";
  let checkVersion = null, checkPair = null, checkEpoch = 0, checkIdentity = null;
  let checkResults = {};
  const checkShown = new Set(), checkViewed = new Set(), checkSending = new Set();
  // Flags only, for the once-per-version check-in: pairs started and read, why the last one stopped, the last /screen status.
  // stop: why the last pair ended unread (its callback or a cancel); read/agree: readings in the last completed pair.
  const checkDiag = { started: 0, pairs: 0, cancelled: 0, stop: "none", read: 0, agree: 0, sent: 0, send: "none" };
  // Readings whose send failed; sent again on the next completed pair even when unchanged.
  const checkUnsent = new Set();
  let checkPairFonts = true;
  let checkInViewObserver = null, checkObserved = null;
  cleanups.push(() => { checkCancel(); checkInViewObserver?.disconnect(); });
  // Capture bytes now, before the loader can replace either node on a later focus.
  const runningJs = D.getElementById("t3x-js")?.textContent;
  const runningCss = D.getElementById("t3x-css")?.textContent;
  const checkVersionReady = runningJs != null && runningCss != null && W.crypto?.subtle
    ? W.crypto.subtle.digest("SHA-256", new TextEncoder().encode(runningJs + runningCss)).then(bytes => {
      checkVersion = [...new Uint8Array(bytes)].map(x => x.toString(16).padStart(2, "0")).join("").slice(0, 16);
    }).catch(() => {}) : Promise.resolve();
  function checkVisible(el) {
    if (!el || el.closest('[hidden], [inert]')) return false;
    const r = el.getBoundingClientRect(), c = getComputedStyle(el);
    if (r.height <= 0 || r.width <= 0 || r.bottom <= 0 || r.top >= W.innerHeight || r.right <= 0 || r.left >= W.innerWidth || c.visibility !== "visible" || c.display === "none") return false;
    for (let p = el.parentElement; p; p = p.parentElement) {
      const style = getComputedStyle(p);
      if (style.visibility !== "visible" || style.display === "none") return false;
      if (/(auto|scroll|hidden|clip)/.test(style.overflow + style.overflowY)) {
        const b = p.getBoundingClientRect();
        if (r.bottom <= b.top || r.top >= b.bottom || r.right <= b.left || r.left >= b.right) return false;
      }
    }
    return true;
  }
  // The page's own record of the main script it loaded: a resource entry, or (T3's t3code://
  // scheme may leave none) the modulepreload link Vite's import helper adds, or a script src.
  // A page that loaded a name keeps it, so a positive answer is remembered until the recorded
  // name changes (a new build); a negative one is asked again on the next call.
  let checkMainLoaded = null;
  function checkIsMain(url, name, own = false) {
    try {
      const u = new URL(url, location.href), p = u.pathname;
      return (!own || (u.protocol === location.protocol && u.host === location.host)) && p.split("/").pop() === name && /\/main-[\w-]+\.js$/.test(p);
    } catch { return false; }
  }
  const checkMainRT = (name) => Boolean(name) && performance.getEntriesByType("resource").some(e => checkIsMain(e.name, name));
  const checkMainDom = (name) => Boolean(name) && [...D.querySelectorAll('link[rel="modulepreload"][href], script[src]')].some(el => checkIsMain(el.href || el.src, name, true));
  function checkBuildWhy() {
    const build = lastState?.t3Build, name = lastState?.t3MainJs;
    if (!checkVersion) return "nover";
    if (!build?.full || !build?.label || !name) return "nostate";
    if (checkMainLoaded !== name) checkMainLoaded = checkMainRT(name) || checkMainDom(name) ? name : null;
    return checkMainLoaded === name ? "ok" : "nomain";
  }
  function checkBuild() {
    return checkBuildWhy() === "ok" ? { ...lastState.t3Build, key: JSON.stringify([lastState.t3Build.full, checkVersion, CHECKER_VERSION]) } : null;
  }
  function checkOn(id) {
    if (id === "threadtitles") return activePick("threadtitles").family !== "off";
    if (id === "onerow") return !nativeTitles && settings.oneRowTitles && !D.documentElement.hasAttribute(TITLE_FIT);
    if (id === "compact") return settings.compactThreads;
    if (id === "marker") return settings.marker !== "off";
    return features[id].on();
  }
  // Both readings and display-time naming require the same current on-screen anchor.
  // Display keeps Older named through a drag; only its reading is skipped then.
  function checkAnchor(id, display = false) {
    const el = id === "header" ? single(HEADER_ANCHOR).el : features[id].find().el;
    if (!checkVisible(el)) return null;
    if (id === "older" && ((!display && olderDragging(el)) || !pieceVisible.older(el))) return null;
    return el;
  }
  // Chrome snaps outline widths to whole device pixels, so the marker's 2px outline can read back
  // thinner: 1.6px at 1.25 device pixels per CSS pixel (Andy's T3 on Nightly 5230, 25 Nov 2026).
  // Compare in device pixels. w: computed outline width in CSS px; dpr: devicePixelRatio.
  const markerOutlineWide = (w, dpr) => { const r = dpr > 0 ? dpr : 1; return w > 0 && Math.round(w * r) >= Math.max(1, Math.floor(2 * r)); };
  function checkRead() {
    const out = {};
    // Eligibility is independent of TITLE_SEL. Grouping hides native rows, so it is unchecked.
    const grouped = checkVisible(D.querySelector('div[data-t3x="grouping-root"]'));
    const rows = grouped ? [] : [...D.querySelectorAll('li[data-thread-item]')].filter(row => !row.querySelector('input, [data-testid="sidebar-draft-row"]') && !row.closest('#sidebar-thread-search-results') && checkVisible(row));
    const result = (id, seen, matched) => { out[id] = { result: matched === seen ? "ok" : "broken", seen, matched }; };
    if (rows.length >= 2) {
      for (const id of ["threadtitles", "onerow", "compact"]) {
        if (!checkOn(id)) continue;
        const matched = rows.filter(row => {
          // Since 5465 a spacer can have flex-1 while the title has its own grow value.
          const title = (id === "threadtitles" && row.querySelector('[data-sidebar-row] span.text-start.text-sm')) || row.querySelector(TITLE_SEL);
          if (!title) return false;
          const css = getComputedStyle(title);
          if (id === "threadtitles") return css.fontFamily.split(",")[0].trim().replace(/^["']|["']$/g, "") === ROLE.threadtitles.alias;
          if (id === "onerow") return css.whiteSpace === "nowrap" && css.textOverflow === "ellipsis";
          // The shared compact row rule applies to cards and slim rows alike.
          // Card-only clamps are superseded by one-row titles and do not apply to slim rows.
          const rowCss = getComputedStyle(row);
          return parseFloat(rowCss.paddingTop) === 2 && parseFloat(rowCss.paddingBottom) === 2;
        }).length;
        result(id, rows.length, matched);
      }
      if (checkOn("marker")) {
        const selected = rows.map(r => r.querySelector('[aria-current="page"], [data-active="true"]')).filter(checkVisible);
        if (selected.length) result("marker", selected.length, selected.filter(el => settings.marker === "outline" ? getComputedStyle(el).outlineStyle === "solid" && markerOutlineWide(parseFloat(getComputedStyle(el).outlineWidth), devicePixelRatio) : getComputedStyle(el, "::after").content === '""' && parseFloat(getComputedStyle(el, "::after").width) === 3).length);
      }
    }
    // Inserted features: eligible only with their existing, unique anchor on screen.
    // Healthy = own connected node inside it; broken = that node missing. No anchor = unchecked.
    // Older also requires a qualifying age according to its existing folding function.
    for (const id of ORDER) {
      if (!checkOn(id)) continue;
      const f = features[id], el = checkAnchor(id);
      if (!el) continue;
      result(id, 1, f.node?.isConnected && el.contains(f.node) ? 1 : 0);
    }
    return out;
  }
  function checkCancel(why = "other") {
    checkEpoch++;
    if (checkPair !== null) { clearTimeout(checkPair); timers.delete(checkPair); checkPair = null; checkDiag.cancelled++; checkDiag.stop = why; }
  }
  function checkHydrate(build) {
    if (checkIdentity === build.key) return;
    checkCancel("build");
    checkIdentity = build.key;
    checkUnsent.clear();
    let cache = {};
    try { cache = JSON.parse(safeGet(CHECK_CACHE) ?? "{}"); } catch {}
    if (!cache || typeof cache !== "object" || Array.isArray(cache)) cache = {};
    checkResults = {};
    for (const [id, r] of Object.entries(cache[build.key] ?? {})) if (Object.hasOwn(CHECK_NAMES, id) && ["ok", "broken"].includes(r?.result) && Number.isInteger(r.seen) && Number.isInteger(r.matched) && r.seen >= 0 && r.seen <= 10000 && r.matched >= 0 && r.matched <= r.seen) checkResults[id] = {result:r.result, seen:r.seen, matched:r.matched};
    for (const r of lastState?.screen ?? []) if (r.build === build.full && r.version === checkVersion && r.checker === CHECKER_VERSION && Object.hasOwn(CHECK_NAMES, r.id)) {
      checkResults[r.id] = { result:r.result, seen:r.seen, matched:r.matched };
      if (r.firstShownAt) checkShown.add(JSON.stringify([build.full, r.id]));
    }
  }
  function checkStore(build) {
    let cache = {};
    try { cache = JSON.parse(safeGet(CHECK_CACHE) ?? "{}"); } catch {}
    if (!cache || typeof cache !== "object" || Array.isArray(cache)) cache = {};
    cache[build.key] = checkResults;
    try { localStorage.setItem(CHECK_CACHE, JSON.stringify(cache)); } catch {}
  }
  async function checkSend(build, id, kind, reading) {
    const p = new URLSearchParams({ kind, build:build.label, addon:id, version:checkVersion, checker:CHECKER_VERSION });
    if (reading) for (const key of ["result", "seen", "matched"]) p.set(key, String(reading[key]));
    const ctrl = new AbortController(); requests.add(ctrl);
    checkDiag.sent++;
    try { const r = await fetch(`${BASE}screen?${p}`, {cache:"no-store", signal:ctrl.signal}); checkDiag.send = String(r.status); return r.ok; }
    catch { checkDiag.send = "err"; return false; } finally { requests.delete(ctrl); }
  }
  function checkWake(force = false) {
    if (disposed || paused || D.visibilityState !== "visible" || !D.hasFocus()) return;
    const build = checkBuild();
    if (!build) { checkCancel("build"); checkUI(); return; }
    checkHydrate(build);
    checkUI();
    if (checkPair !== null) return;
    const active = Object.keys(CHECK_NAMES).filter(checkOn), before = checkRead();
    for (const id of checkUnsent) if (!active.includes(id)) checkUnsent.delete(id); // switched off since: nothing to resend
    if (!force && !checkUnsent.size && active.every(id => before[id]?.result === "ok" && checkResults[id]?.result === "ok")) return;
    const epoch = checkEpoch, hash = location.hash, options = JSON.stringify(settings);
    const fontsLoaded = D.fonts.status === "loaded";
    checkPairFonts = fontsLoaded;
    checkDiag.started++;
    checkPair = later(5000, () => {
      checkPair = null;
      if (epoch !== checkEpoch || disposed) return;
      const stop = D.visibilityState !== "visible" || !D.hasFocus() ? "focus" : hash !== location.hash ? "hash" : options !== JSON.stringify(settings) ? "options"
        : build.key !== checkBuild()?.key ? "build" : !fontsLoaded || D.fonts.status !== "loaded" ? "fonts" : null;
      if (stop) { checkDiag.stop = stop; return; }
      checkDiag.pairs++;
      const after = checkRead();
      checkDiag.read = active.filter(id => after[id]).length;
      checkDiag.agree = 0;
      for (const id of active) {
        if (!before[id] || JSON.stringify(before[id]) !== JSON.stringify(after[id])) continue;
        checkDiag.agree++;
        const changed = JSON.stringify(checkResults[id]) !== JSON.stringify(after[id]);
        checkResults[id] = after[id];
        if (changed || checkUnsent.has(id)) {
          checkUnsent.delete(id);
          const key = build.key;
          checkSend(build, id, "result", after[id]).then(ok => { if (ok) checkUI(); else if (checkIdentity === key) checkUnsent.add(id); });
        }
      }
      checkStore(build);
      checkUI();
    });
  }
  function checkDisplay() {
    const build = checkBuild();
    if (!build || build.key !== checkIdentity || lastState?.compat?.trial?.alertsStopped) return { parts: [], names: [] };
    if (!Object.values(checkResults).some(r => r?.result === "broken")) return { parts: [], names: [] };
    const now = Date.now(), vs = glanceLabs(currentViews(now), settings.claudeAg);
    const pieces = { header: ["glyphs", "chain", "burn"], composer: ["meter", "handover"] };
    const parts = Object.keys(CHECK_NAMES).filter(id => checkOn(id) && checkResults[id]?.result === "broken" && !(lastState?.compat?.outcomes ?? []).some(x => x.build === build.full && x.addon === CHECK_NAMES[id] && x.outcome === "false-alarm"))
      .map(id => {
        const anchor = features[id] ? checkAnchor(id, true) : null;
        if (id === "panel" || (features[id] && !anchor)) return { id, names: [] };
        const names = ADDON_NAMES.filter(n => (pieces[id] ?? [id]).includes(n.id) &&
          (pieces[id] ? pieceVisible[n.id](vs, now) && !(n.id === "meter" && composerNarrow(anchor)) : true));
        return { id, names };
      }).filter(p => p.names.length);
    return { parts, names: ADDON_NAMES.filter(n => parts.some(p => p.names.includes(n))) };
  }
  // extras.css hides the meter in a composer-surface container 500 px wide or less.
  function composerNarrow(anchor) {
    for (let p = anchor?.parentElement; p; p = p.parentElement) {
      const c = getComputedStyle(p);
      if (c.containerName.split(/\s+/).includes("composer-surface")) return p.clientWidth - parseFloat(c.paddingLeft) - parseFloat(c.paddingRight) <= 500;
    }
    return false;
  }
  function checkBroken() { return checkDisplay().parts.map(p => p.id); }
  function checkCopy(build, parts) {
    const checks = { threadtitles:`title hook with the add-on's font ("${ROLE.threadtitles.alias}"); failed check: title's font wasn't the add-on's font`, onerow:"title with one-row ellipsis", compact:"compact title layout", marker:"selected thread marker" };
    return [`T3 version: ${build.full}`, `Add-ons version: ${checkVersion}`, `Checker version: ${CHECKER_VERSION}`,
      ...parts.map(({id, names}) => [
        `${id}: ${names.map(n => n.name).join("; ")} (as shown on the thread open when copied).`,
        ...names.map(n => n.setting ? `${n.name} — Settings label "${n.settingsLabel}"` : `${n.name} — ${n.settingsLabel}`),
        checks[id] ? `looked for ${checks[id]}; eligible rows seen: ${checkResults[id].seen}; rows matched: ${checkResults[id].matched}.`
          : "its spot on screen: yes; the add-on's node inside it: no.",
      ].join("\n")),
      "Repo: ~/Documents/ChatGPT/t3-side-panel-addons", ...parts.flatMap(({id}) => [
        `node ~/.local/share/t3-sidebar-keeper/keeper.mjs --false-alarm "${CHECK_NAMES[id]}" --build "${build.full}"`,
        `node ~/.local/share/t3-sidebar-keeper/keeper.mjs --confirm-real "${CHECK_NAMES[id]}" --build "${build.full}"`])].join("\n");
  }
  function checkBox() {
    const {parts, names} = checkDisplay(), build = checkBuild();
    if (!names.length) return null;
    const labels = names.map(n => n.name);
    const list = labels.length === 1 ? labels[0] : labels.slice(0, -1).join(", ") + " and " + labels.at(-1);
    const text = names.length === 1 ? `On T3 build ${build.label}, ${list} ${names[0].plural ? "aren't" : "isn't"} showing.` : `On T3 build ${build.label}, ${names.length} add-ons aren't showing: ${list}.`;
    const hint = h("span", {class:"t3x-muted", text:"Paste it into an agent thread"});
    const btn = h("button", {type:"button", class:"t3x-btn t3x-check-copy", onclick:async () => {
      try { await navigator.clipboard.writeText(checkCopy(checkBuild(), checkDisplay().parts)); btn.textContent = "Copied"; }
      catch { btn.textContent = "Couldn't copy"; hint.hidden = true; }
      later(2000, () => { btn.textContent = "Copy fix request"; hint.hidden = false; });
    }}, "Copy fix request");
    return h("div", {class:"t3x-warn t3x-breakcheck", role:"status", "data-check-ids":parts.map(p => p.id).join(","), "data-check-names":names.map(n => n.id).join(",")}, h("div", {text}), h("div", {class:"t3x-check-actions"}, btn, hint));
  }
  function checkSeen() {
    const box = pop?.kind === "panel" ? pop.el.querySelector(".t3x-breakcheck") : null;
    if (D.visibilityState !== "visible" || !D.hasFocus() || !checkVisible(box)) return;
    const build = checkBuild();
    let viewed = false;
    for (const id of checkBroken()) {
      const key = JSON.stringify([build.full, id]);
      if (!checkViewed.has(key)) { checkViewed.add(key); viewed = true; }
      if (checkShown.has(key) || checkSending.has(key)) continue;
      checkSending.add(key);
      checkSend(build, id, "shown").then(ok => {
        checkSending.delete(key);
        if (ok) { checkShown.add(key); checkUI(); }
      });
    }
    if (viewed) checkUI();
  }
  function checkUI() {
    const {parts, names} = checkDisplay(), ids = parts.map(p => p.id), build = checkBuild(), star = features.panel.node?.querySelector(".t3x-star");
    if (star) {
      const title = names.length ? `Add-ons · ${names.length} ${names.length === 1 ? "isn't" : "aren't"} showing` : "Add-ons";
      star.title = title;
      star.setAttribute("aria-label", ids.length ? title : "Add-ons (switch each one on or off)");
      const dot = ids.some(id => !checkShown.has(JSON.stringify([build.full, id])) && !checkViewed.has(JSON.stringify([build.full, id])));
      if (dot && !star.querySelector(".t3x-check-dot")) star.append(h("i", {class:"t3x-check-dot", "aria-hidden":"true"}));
      if (!dot) star.querySelector(".t3x-check-dot")?.remove();
    }
    if (pop?.kind === "panel") {
      const old = pop.el.querySelector(".t3x-breakcheck");
      if ((old?.dataset.checkNames ?? "") !== names.map(n => n.id).join(",")) {
        const next = checkBox();
        if (old) old.remove();
        if (next) pop.el.querySelector(".t3x-pop-head").after(next);
      }
      checkObserveBox();
    }
  }
  function checkObserveBox() {
    const box = pop?.kind === "panel" ? pop.el.querySelector(".t3x-breakcheck") : null;
    if (box && box === checkObserved && checkInViewObserver) return;
    checkInViewObserver?.disconnect();
    checkInViewObserver = null;
    checkObserved = box;
    if (!box) return;
    checkInViewObserver = new IntersectionObserver(checkSeen, {root:pop.el});
    checkInViewObserver.observe(box);
  }
  // Double-click the left rail to fit titles. Use the wrapper's committed props:
  // a DOM node's original React fiber can still hold the previous window size.
  const TITLE_FIT = "data-t3x-title-fit";
  const LEFT_RAIL = '[data-slot="sidebar"][data-side="left"][data-state="expanded"] [data-app-sidebar] button[data-slot="sidebar-rail"]';
  function fittedSidebarWidth(box, maxWidth) {
    // One layout at the widest allowed size accounts for nested rows, flexible
    // metadata and icons. A Range measures only the title, not its shimmer copy.
    const root = D.documentElement, text = D.createRange();
    root.setAttribute("data-t3x-measure-titles", maxWidth);
    try {
      const width = box.getBoundingClientRect().width;
      let fit = 0;
      for (const title of box.querySelectorAll(TITLE_SEL + ", .t3x-g-title")) {
        if (title.firstChild?.nodeType !== 3 || !usable(title)) continue;
        text.selectNodeContents(title.firstChild);
        const needed = text.getBoundingClientRect().width;
        if (needed) fit = Math.max(fit, width - title.getBoundingClientRect().width + needed);
      }
      return fit ? Math.ceil(fit) + 1 : 0;
    } finally {
      root.removeAttribute("data-t3x-measure-titles");
    }
  }

  listen(D, "dblclick", (e) => {
    if (paused || !settings.fitTitles || D.documentElement.dataset.t3SidebarMode === "native" || e.defaultPrevented || e.button !== 0 ||
        e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const rail = e.target.closest?.(LEFT_RAIL);
    if (!usable(rail)) return;
    const box = rail.closest("[data-app-sidebar]"), wrapper = box.closest('[data-slot="sidebar-wrapper"]');
    const children = reactProps(wrapper)?.children;
    if (!Array.isArray(children)) return;
    const sidebars = children.flatMap(c => c?.props?.children ?? []).filter(c =>
      c?.props?.side === "left" && c.props["data-app-sidebar"] != null);
    const resize = sidebars.length === 1 && sidebars[0].props.resizable;
    if (typeof resize?.onResize !== "function") return;
    const { minWidth, maxWidth, storageKey } = resize;
    if (!(minWidth > 0 && Number.isFinite(minWidth) && Number.isFinite(maxWidth) && maxWidth >= minWidth)) return;
    const root = D.documentElement, currentWidth = box.getBoundingClientRect().width;
    let compact = root.hasAttribute(TITLE_FIT), nextWidth = minWidth;
    if (!compact) {
      // The wrapper can be narrower than the window. Only search when
      // T3's drag guard rejects the advertised maximum.
      let limit = maxWidth;
      if (limit > currentWidth && resize.shouldAcceptWidth) {
        const sidebarRoot = rail.closest('[data-slot="sidebar"]');
        const accepts = width => resize.shouldAcceptWidth({ currentWidth, nextWidth: width, rail, side: "left", sidebarRoot, wrapper });
        if (!accepts(limit)) {
          let low = Math.floor(currentWidth), high = Math.ceil(limit);
          while (high - low > 1) {
            const mid = Math.floor((low + high) / 2);
            if (accepts(mid)) low = mid;
            else high = mid;
          }
          limit = Math.max(minWidth, currentWidth, low);
        }
      }
      const fit = fittedSidebarWidth(box, limit);
      if (!fit) return;
      nextWidth = Math.max(minWidth, Math.min(fit, limit));
      // A reload keeps T3's saved width but drops the temporary fit styles.
      if (fit <= limit && nextWidth > minWidth && Math.abs(currentWidth - nextWidth) <= 1) {
        compact = true;
        nextWidth = minWidth;
      }
    }
    resize.onResize(nextWidth);
    e.preventDefault();
    e.stopPropagation();
    root.toggleAttribute(TITLE_FIT, !compact);
    // T3 saves the pre-double-click width on pointerup, separately from onResize.
    if (storageKey === "chat_thread_sidebar_width") {
      try { localStorage.setItem(storageKey, String(nextWidth)); } catch {}
    }
  }, true);
  // Match T3's drag threshold. A window resize can also change the sidebar's
  // width, but the next double-click must still return to the minimum.
  let railPress = null;
  listen(D, "pointerdown", (e) => {
    railPress = e.button === 0 && D.documentElement.hasAttribute(TITLE_FIT) && e.target.closest?.(LEFT_RAIL)
      ? { id: e.pointerId, x: e.clientX } : null;
  }, true);
  const finishRailPress = (e) => {
    if (!railPress || railPress.id !== e.pointerId) return;
    if (e.type === "pointercancel" || Math.abs(e.clientX - railPress.x) > 2) D.documentElement.removeAttribute(TITLE_FIT);
    railPress = null;
  };
  listen(D, "pointerup", finishRailPress, true);
  listen(D, "pointercancel", finishRailPress, true);

  // Dragging the sidebar wider or narrower changes no DOM, so a resize watcher re-checks the cuts.
  let titleBox = null, titleRO = null, titleRaf = 0;
  function watchTitleBox(t) {
    const box = t?.closest('[data-slot="sidebar-content"]') ?? t?.closest("ul") ?? null;
    if (box === titleBox || !W.ResizeObserver) return;
    if (!titleRO) {
      titleRO = new ResizeObserver(guarded("titles", () => {
        if (titleRaf || disposed) return;
        titleRaf = requestAnimationFrame(guarded("titles", () => {
          titleRaf = 0;
          if (!disposed && !paused) decorateTitles();
        }));
      }));
      cleanups.push(() => titleRO.disconnect());
    }
    if (titleBox) titleRO.unobserve(titleBox);
    titleBox = box;
    if (box) titleRO.observe(box);
  }
  if (D.fonts?.addEventListener) listen(D.fonts, "loadingdone", () => { if (!disposed && !paused) decorateTitles(); });
  function decorateTitles() {
    if (nativeTitles) return;
    // 6465 also covers opening Settings before the first row mounts. Match the layout
    // itself on earlier builds or when the service cannot identify the build.
    // Plain truncate also appears on legacy slim and folder rows.
    const build = Number(lastState?.t3Build?.label);
    if (build >= 6465 ||
        D.querySelector("[data-thread-item] [data-sidebar-row] span.text-start.text-sm:is(.line-clamp-2, .basis-0)") ||
        (!build && D.querySelector('[data-thread-item] [data-sidebar-row][data-testid="sidebar-row-card"] span.text-start.text-sm.truncate'))) {
      nativeTitles = true;
      D.documentElement.removeAttribute("data-t3x-onerow");
      D.documentElement.removeAttribute("data-t3x-title-lines");
      titleRO?.disconnect();
      for (const copy of D.querySelectorAll('[data-t3x="sfx"]')) copy.remove();
      if (pop?.kind === "panel") fillPopover();
      return;
    }
    const on = settings.oneRowTitles;
    if (!on && !D.querySelector('[data-t3x="sfx"]')) return;
    if (on) watchTitleBox(D.querySelector(TITLE_SEL));
    // A copy belongs straight after a live title; any other (left behind when T3 swapped the title
    // for its rename box and back) goes, so a title never shows its ending twice.
    for (const c of D.querySelectorAll('[data-t3x="sfx"]')) if (!c.previousElementSibling?.matches(TITLE_SEL)) c.remove();
    for (const t of D.querySelectorAll(TITLE_SEL)) {
      let sfx = t.nextElementSibling?.getAttribute(OWN) === "sfx" ? t.nextElementSibling : null;
      const want = on ? titleSuffix(t.textContent) : "";
      if (!want) {
        sfx?.remove();
        continue;
      }
      if (!sfx) {
        const keep = [...t.classList].filter((c) => /^(text-|font-)/.test(c) && c !== "text-start");
        sfx = h("span", { [OWN]: "sfx", class: ["t3x-sfx", ...keep].join(" "), "aria-hidden": "true", hidden: true });
        t.after(sfx);
      }
      if (sfx.textContent !== want) sfx.textContent = want;
      sfx.classList.toggle("t3x-sfx-n", /^\(\d+\)$/.test(want)); // a chain number never shrinks; a model name can
      if (!sfx.hidden || sfx.__t3xW === undefined || sfx.__t3xFor !== want) {
        const was = sfx.hidden;
        sfx.hidden = false;
        sfx.__t3xW = sfx.scrollWidth; // the copy's natural width
        sfx.__t3xFor = want;
        sfx.hidden = was;
      }
      const room = t.clientWidth + (sfx.hidden ? 0 : sfx.offsetWidth);
      // Show the copy only when the title is cut and at least a letter of it still fits beside a
      // whole copy; in a column too narrow for that, the title's own start ("Th…") says more.
      const show = t.scrollWidth > room + 1 && room - sfx.__t3xW >= 10;
      if (sfx.hidden === show) sfx.hidden = !show;
    }
  }

  // ✦ panel button in the sidebar footer row (always on: it is the off switch for everything else).
  // T3 marks the footer and menu two ways. Let it add wrappers (e.g. 6171's drag region)
  // but still require one visible native menu, never a list elsewhere in the sidebar.
  const FOOTER_MENU = ':is([data-slot="sidebar-footer"], [data-sidebar="footer"]) ul:is([data-slot="sidebar-menu"], [data-sidebar="menu"])';
  const isFooterRightItem = (li) => !li.hasAttribute(OWN) && li.matches("[data-sidebar-update], .ml-auto, .ms-auto");
  features.panel = {
    on: () => true,
    node: null,
    find: () => single(FOOTER_MENU),
    build() {
      const btn = h("button", { type: "button", class: "t3x-star", "aria-label": "Add-ons (switch each one on or off)", title: "Add-ons", "aria-haspopup": "dialog", "aria-expanded": "false", onclick: (e) => openPanel(e.currentTarget) }, "✦");
      return h("li", { [OWN]: "panel-li", class: "t3x-star-li" }, btn);
    },
    mount(anchor, node) {
      // After T3's own icon buttons, before its right-aligned item (if any).
      const right = [...anchor.children].find(isFooterRightItem);
      anchor.insertBefore(node, right ?? null);
    },
    update(node) {
      const anchor = node?.parentElement;
      if (!anchor || node.contains(D.activeElement)) return;
      const right = [...anchor.children].find(isFooterRightItem);
      if (right && (right.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING)) anchor.insertBefore(node, right);
    },
  };

  // ---------- burn-rate tells: /burn every 30 s while visible, rows decorated with our own nodes ----------

  let burnData = null; // last /burn answer
  let burnInflight = null;
  function fetchBurn() {
    if (disposed || !settings.burnTells || burnInflight) return burnInflight;
    const ctrl = new AbortController();
    requests.add(ctrl);
    const kill = setTimeout(() => ctrl.abort(), 10e3);
    burnInflight = fetch(`${BASE}burn`, { cache: "no-store", signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then(guarded("burn", (j) => {
        if (disposed) return;
        burnData = j && typeof j === "object" && j.threads && typeof j.threads === "object" ? { at: Date.now(), threads: j.threads, ok: j.ok !== false } : null;
        render();
      }), () => {
        if (!disposed) burnData = null; // unreachable: show nothing rather than old heat
      })
      .finally(() => {
        clearTimeout(kill);
        requests.delete(ctrl);
        burnInflight = null;
      });
    return burnInflight;
  }

  const burnNodes = new Map(); // T3's <li> -> our node inside it
  function burnNode(li, kind) {
    const node = h("span", { [OWN]: "burn", class: "t3x-burn" },
      h("span", { class: "t3x-burn-tint", "aria-hidden": "true" }),
      h("span", { class: "t3x-burn-strip", "aria-hidden": "true" }),
      h("span", { class: "t3x-burn-ember", role: "img" }),
      h("span", { class: "t3x-burn-chip", role: "img" }));
    // The ember and chip take hover (for their tooltips); a click goes on to the row as usual.
    const forward = (e) => {
      e.preventDefault();
      e.stopPropagation();
      li.querySelector('[data-testid^="sidebar-row-"], [data-testid^="thread-row-"]')?.click();
    };
    for (const el of node.querySelectorAll(".t3x-burn-ember, .t3x-burn-chip")) el.addEventListener("click", guarded("burn-click", forward));
    node.dataset.kind = kind;
    return node;
  }
  /** Places the ember just left of the row's time/status slot and the chip left of the model icon
   *  (card) or of the time (slim), measured each time; T3's nodes are only read, never moved. */
  function layoutBurn(li, node, kind) {
    const L = li.getBoundingClientRect();
    if (!L.width) return;
    const slot = kind === "card" ? li.querySelector('[class*="group/sidebar-status-slot"]') : kind === "slim" ? li.querySelector(':is([data-testid="sidebar-row-slim"], [data-testid="sidebar-row-outline"], [data-testid="sidebar-row-folder"]) span.relative[class*="ml-auto"]') : null;
    const icon = kind === "card" ? li.querySelector('[data-testid="sidebar-row-card"] div.relative > div:nth-child(3) > span.ml-auto, [data-testid="sidebar-row-card"] div.relative > div:nth-child(2):last-child > span.min-w-0.flex-1.text-start ~ span[aria-hidden].inline-flex') : null;
    const S = slot?.getBoundingClientRect();
    const I = icon?.getBoundingClientRect();
    const px = (v) => `${Math.round(v)}px`;
    node.style.setProperty("--ex", px(S && S.width ? S.left - L.left - 10 : L.width - 18));
    node.style.setProperty("--ey", px(S && S.height ? S.top - L.top + S.height / 2 - 3 : 10));
    const besideTime = () => {
      node.style.setProperty("--cr", px(S && S.width ? L.right - S.left + 4 : 10));
      node.style.setProperty("--cy", px(S && S.height ? S.top - L.top + S.height / 2 : L.height / 2));
    };
    node.classList.toggle("t3x-burn-narrow", L.width <= 160);
    if (kind === "card" && I && I.width) {
      node.style.setProperty("--cr", px(L.right - I.left + 6));
      node.style.setProperty("--cy", px(I.top - L.top + I.height / 2));
      // The icon may have moved beside the title (or the line be short): then beside the time.
      const chip = node.querySelector(".t3x-burn-chip");
      const C = chip && !chip.hidden ? chip.getBoundingClientRect() : null;
      if (C && C.width && (C.left < L.left + 6 || C.right > L.right)) besideTime();
    } else besideTime();
  }
  const burnCounts = { rows: 0 };
  function decorateBurn() {
    const keep = new Set();
    if (settings.burnTells && burnData && lastState?.localEnvironmentId) {
      const lis = [...D.querySelectorAll("li[data-thread-item]")].slice(0, 600);
      for (const { li, threadId, kind } of burnTargets(lis, burnData.threads, lastState.localEnvironmentId, route)) {
        const v = burnView(burnData.threads[threadId]);
        if (!v) continue;
        let node = burnNodes.get(li);
        if (!node || node.dataset.kind !== kind) {
          node?.remove();
          node = burnNode(li, kind);
          burnNodes.set(li, node);
        }
        if (node.parentElement !== li) li.append(node);
        node.setAttribute("data-t3x-burn", v.tier);
        node.classList.toggle("t3x-burn-recent", v.recent);
        const ember = node.querySelector(".t3x-burn-ember");
        ember.hidden = !v.ember;
        ember.title = v.tooltip;
        ember.setAttribute("aria-label", v.tooltip);
        const chip = node.querySelector(".t3x-burn-chip");
        chip.hidden = !v.chip || kind === "compact";
        chip.textContent = v.chip ?? "";
        chip.dataset.short = v.chipShort ?? "";
        chip.title = v.tooltip;
        chip.setAttribute("aria-label", v.tooltip);
        layoutBurn(li, node, kind);
        keep.add(li);
      }
    }
    for (const [li, node] of burnNodes) {
      if (!keep.has(li)) {
        node.remove();
        burnNodes.delete(li);
      }
    }
    burnCounts.rows = keep.size;
  }

  // ---------- "Needs you" red pills: /needs every 15 s while visible (Rules 1-7) ----------

  let needsData = null;
  let needsInflight = null;
  let needsSeq = 0;
  let pendingNeedsScroll = null; // { env, threadId, replyId, liEl, at, seenRoute }
  let forwardingNeedsClick = false;
  let pendingHeaderReveal = null; // { btn, shelf, targetIds: Set, at, loadsLeft, lastLoadAt }
  const needsBaseCache = new WeakMap(); // li -> { key, base, pb, card }
  const needsCounts = { rows: 0, hdrs: 0, err: "none", budget: 0 };
  const NEEDS_ERR_TOKENS = new Set(["none", "timeout", "read", "schema", "exit", "worker", "fetch", "err"]);
  const NEEDS_STALE_HOLD_MS = 60e3; // keep last good snapshot through a single transient busy-DB poll, then clear

  function fetchNeeds() {
    if (disposed || !settings.needsYou || needsInflight) return needsInflight;
    const ctrl = new AbortController();
    requests.add(ctrl);
    const kill = setTimeout(() => ctrl.abort(), 10e3);
    needsInflight = fetch(`${BASE}needs`, { cache: "no-store", signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then(guarded("needs", (j) => {
        if (disposed) return;
        const now = Date.now();
        if (j && typeof j === "object" && j.ok !== false && j.threads && typeof j.threads === "object") {
          needsData = { at: Number.isFinite(j.asOf) ? j.asOf : now, threads: j.threads, ok: true };
          needsCounts.err = "none";
          needsCounts.budget = Number(j.stats?.budgetSkipped) || 0;
        } else {
          const code = typeof j?.error === "string" && NEEDS_ERR_TOKENS.has(j.error) ? j.error : "err";
          needsCounts.err = code;
          const asOf = Number.isFinite(j?.asOf) ? j.asOf : (needsData?.at ?? 0);
          const freshEnough = Boolean(j && j.threads && typeof j.threads === "object" && asOf > 0 && now - asOf <= NEEDS_STALE_HOLD_MS);
          needsData = freshEnough ? { at: asOf, threads: j.threads, ok: false } : null;
        }
        render();
      }), () => {
        if (!disposed) {
          needsCounts.err = "fetch";
          if (!needsData || Date.now() - needsData.at > NEEDS_STALE_HOLD_MS) needsData = null;
          render();
        }
      })
      .finally(() => {
        clearTimeout(kill);
        requests.delete(ctrl);
        needsInflight = null;
      });
    return needsInflight;
  }

  function hideNeedsTip() {
    if (needsTipEl) {
      needsTipEl.remove();
      needsTipEl = null;
    }
    needsTipOwner = null;
  }

  function showNeedsTip(anchorEl, info, threadId = null) {
    if (!anchorEl || !info || !info.n) return hideNeedsTip();
    hideTimeHint();
    hideNeedsTip();
    const topics = Array.isArray(info.topics) ? info.topics.slice(0, 5) : [];
    const more = Number(info.more) > 0 ? Number(info.more) : Math.max(0, info.n - topics.length);
    const lm = threadId ? threadLastMsgInfo(threadId) : null;
    const lmText = lm ? fmtLastMsgTooltip(lm.at, lm.settledAt, false) : "";
    const tip = h("div", { [OWN]: "needs-tip", class: "t3x-needs-tip", role: "tooltip" },
      h("span", { class: "t3x-needs-tip-ttl", text: needsPillText(info.n) }),
      ...topics.map((t, i) => h("div", { class: "t3x-needs-tip-row", text: /^\d+\.\s/.test(t) ? t : `${i + 1}. ${t}` })),
      more > 0 ? h("div", { class: "t3x-needs-tip-more", text: `+${more} more in the reply` }) : null,
      lmText ? h("div", { class: "t3x-lm-tip-when", text: lmText }) : null,
    );
    D.body.append(tip);
    const ar = anchorEl.getBoundingClientRect();
    const tr = tip.getBoundingClientRect();
    const vw = W.innerWidth || 1000;
    const vh = W.innerHeight || 800;
    const left = Math.max(8, Math.min(ar.left, vw - tr.width - 8));
    const top = ar.bottom + 6 + tr.height <= vh - 8 ? ar.bottom + 6 : Math.max(8, ar.top - tr.height - 6);
    tip.style.left = `${Math.round(left)}px`;
    tip.style.top = `${Math.round(top)}px`;
    needsTipEl = tip;
    needsTipOwner = anchorEl;
  }

  function addDescribedBy(row, id) {
    if (!row || !id) return;
    const prevAdded = row.dataset.t3xNeedsDesc;
    let tokens = (row.getAttribute("aria-describedby") || "").split(/\s+/).filter(Boolean);
    if (prevAdded === id && tokens.includes(id)) return;
    if (prevAdded && prevAdded !== id) tokens = tokens.filter((t) => t !== prevAdded);
    if (!tokens.includes(id)) tokens.push(id);
    row.setAttribute("aria-describedby", tokens.join(" "));
    row.dataset.t3xNeedsDesc = id;
  }

  function removeDescribedBy(row) {
    if (!row || !row.dataset.t3xNeedsDesc) return;
    const id = row.dataset.t3xNeedsDesc;
    const tokens = (row.getAttribute("aria-describedby") || "").split(/\s+/).filter((t) => t && t !== id);
    if (tokens.length) row.setAttribute("aria-describedby", tokens.join(" "));
    else row.removeAttribute("aria-describedby");
    delete row.dataset.t3xNeedsDesc;
  }

  const NEEDS_ROW_SEL = '[data-sidebar-row], [data-testid^="sidebar-row-"], [data-testid^="thread-row-"]';
  const NEEDS_TITLE_SEL = 'span.min-w-0.flex-1.text-start, span[aria-hidden].min-w-0.flex-1, span.text-start';

  function folderHiddenFromFiber(node) {
    let f = reactFiber(node);
    for (let i = 0; f && i < 10; i++, f = f.return) {
      const p = f.memoizedProps;
      if (p && Array.isArray(p.hiddenThreads)) {
        return { hiddenThreads: p.hiddenThreads, memberProjects: p.group?.memberProjects || null };
      }
    }
    return null;
  }

  // A chat update can flip React's root while the sidebar keeps the same
  // children. Follow committed child links, since return pointers alone can
  // then lead through an obsolete outline. A detached path has no targets.
  function mountedPath(node) {
    const path = [];
    for (let f = reactFiber(node); f; f = f.return) path.push(f);
    const root = path.at(-1);
    let current = root?.stateNode?.current;
    if (!current) return root?.alternate || root?.stateNode ? [] : path;
    path[path.length - 1] = current;
    for (let i = path.length - 2; i >= 0; i--) {
      const hint = path[i];
      current = current.child;
      while (current && current !== hint && current !== hint.alternate) current = current.sibling;
      if (!current) return [];
      path[i] = current;
    }
    return path;
  }

  function outlineFiber(node) {
    return mountedPath(node).find((f, i) => i < 12 && Array.isArray(f.memoizedProps?.outline?.members));
  }

  function groupOutlineFromFiber(node) {
    return outlineFiber(node)?.memoizedProps.outline || null;
  }

  // On older threads without a server visit time, the collapsed group
  // subscribes to the native visit map. Read only the keys in this outline.
  function previewVisits(fiber, members) {
    const missing = members.filter(t => t && t.lastVisitedAt === undefined).map(t => t.environmentId + ":" + t.id);
    if (!missing.length) return null;
    let hook = fiber.memoizedState;
    for (let i = 0; hook && i < 40; i++, hook = hook.next) {
      const map = hook.memoizedState;
      if (map && typeof map === "object" && missing.some(key => Object.hasOwn(map, key) && typeof map[key] === "string" && Number.isFinite(Date.parse(map[key])))) return map;
    }
    return null;
  }

  const previewSelector = 'button[data-sidebar-row^="group:active:"],button[data-sidebar-row^="group:pinned:"]';
  const groupPreviews = new Map(); // native toggle -> owned controls
  const previewTargets = new WeakMap(); // never put route data in HTML or an event string
  let previewPress = null, previewRepeat = null, previewAim = null;
  const previewIcons = {
    approval: "M12 2 4 5v6c0 5 4 9 8 11 4-2 8-6 8-11V5Z M8 12l3 3 5-6",
    input: "M21 11a9 9 0 1 0-16 6L3 22l6-2a9 9 0 0 0 12-9Z M9 9a3 3 0 1 1 5 2c-1 .7-2 1-2 2 M12 16h.01",
    request: "M3 4h18v13H9l-6 4Z M7 9h10 M7 13h6",
    action: "M12 3 2 21h20Z M12 10v4 M12 17h.01",
    failed: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M12 7v6 M12 17h.01",
  };

  function previewNavigate(header, ref) {
    const list = header.closest("ul");
    // Reuse the ordinary sidebar action, including selection and drawer handling.
    for (const row of list.querySelectorAll("li[data-thread-item] [data-sidebar-row]")) {
      for (const f of mountedPath(row).slice(0, 16)) {
        const p = f.memoizedProps;
        if (p?.thread && typeof p.onThreadActivate === "function" &&
            p.thread.environmentId + ":" + p.thread.id === row.getAttribute("data-sidebar-row")) {
          return p.onThreadActivate(ref);
        }
      }
    }
    // Every group can be closed at once. Use the same scoped TanStack route.
    for (const f of mountedPath(header)) {
      const router = f.memoizedProps?.value;
      if (typeof router?.navigate === "function" && typeof router.buildLocation === "function") {
        return router.navigate({ to: "/$environmentId/$threadId", params: ref });
      }
    }
    previewReveal(header, ref.environmentId + ":" + ref.threadId);
  }

  function previewReveal(header, key) {
    const list = header.closest("ul"), group = header.dataset.sidebarRow;
    header.focus({ preventScroll: true });
    if (header.getAttribute("aria-expanded") === "false") header.click();
    // Expansion is asynchronous. Never steal focus after the user has moved on.
    let remaining = 12;
    function reveal() {
      if (disposed || !header.isConnected || D.activeElement !== header || header.dataset.sidebarRow !== group) return;
      const row = Array.from(list.querySelectorAll("li[data-thread-item] [data-sidebar-parent]"))
        .find(node => node.dataset.sidebarParent === group && node.dataset.sidebarRow === key);
      if (row) row.focus();
      else if (--remaining) later(32, reveal);
    }
    later(0, reveal);
  }

  function previewClick(e, state) {
    e.stopPropagation();
    const button = e.target.closest("button");
    const { header, box } = state;
    if (!button || !box.contains(button) || disposed || paused || !settings.groupPreviews) return;
    const info = previewTargets.get(button);
    if (!info || (previewPress && previewPress.button !== button)) return;
    if (previewRepeat && previewRepeat.removed && performance.now() < previewRepeat.until &&
        Math.hypot(e.clientX - previewRepeat.x, e.clientY - previewRepeat.y) <= previewRepeat.radius) return;
    const outline = groupOutlineFromFiber(header);
    if (!outline?.collapsed || outline.id !== state.group || outline.partial || !outline.group?.id || header.getAttribute("aria-expanded") !== "false" ||
        header.dataset.sidebarRow !== state.group) return;
    if (button === state.summary) {
      header.focus({ preventScroll: true });
      header.click();
      return;
    }
    const t = outline.members.find(m => m?.id === info.threadId && m.environmentId === info.environmentId);
    if (!t || t.archivedAt || t.group?.id !== outline.group.id ||
        outline.members.some(m => m !== t && m?.id === info.threadId && m.environmentId === info.environmentId)) {
      syncGroupPreviews();
      return;
    }
    if (button === state.more) return previewReveal(header, info.key);
    if (e.detail) previewRepeat = { button, x: e.clientX, y: e.clientY, radius: e.pointerType === "touch" ? 16 : 8, until: performance.now() + 520 };
    const ref = { environmentId: t.environmentId, threadId: t.id };
    const recover = () => {
      if (!disposed && header.isConnected && header.dataset.sidebarRow === state.group && D.activeElement === button) previewReveal(header, info.key);
    };
    try { Promise.resolve(previewNavigate(header, ref)).catch(recover); }
    catch { recover(); }
  }

  function previewKey(e, state) {
    if (e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const { header, box } = state;
    const controls = [header, ...box.querySelectorAll("button:not([hidden])")];
    const pos = controls.indexOf(e.target);
    if (pos < 0) return;
    if (e.key === "Enter" || e.key === " ") {
      if (pos === 0) return;
      e.stopPropagation();
      if (e.repeat) e.preventDefault();
      else previewPress = { button: e.target, code: e.code || e.key };
      return;
    }
    let next;
    if (e.key === "ArrowDown") next = controls[pos + 1];
    if (e.key === "ArrowUp") next = controls[pos - 1];
    if (pos && (e.key === "ArrowLeft" || e.key === "Escape")) next = header;
    // T3 handles arrows only on native rows. Leave a preview through the
    // next available row in this same list, including a shelf or group.
    if (pos && ((!next && e.key === "ArrowDown") || e.key === "Home" || e.key === "End")) {
      const rows = Array.from(header.closest("ul").querySelectorAll("[data-sidebar-row]"))
        .filter(row => !row.matches(":disabled") && !row.closest('[hidden],[inert],[aria-hidden="true"]') && row.getClientRects().length);
      const index = rows.indexOf(header);
      if (index >= 0) next = e.key === "Home" ? rows[0] : e.key === "End" ? rows.at(-1) : rows[index + 1];
    }
    if (next) {
      e.preventDefault();
      e.stopPropagation();
      next.scrollIntoView({ block: "nearest" });
      next.focus({ preventScroll: true });
    }
  }

  function beginPreview(header) {
    const summary = h("button", { type: "button", class: "t3x-gp-counts" });
    const more = h("button", { type: "button", class: "t3x-gp-more" });
    const total = h("span", { [OWN]: "group-total" });
    const box = h("div", { [OWN]: "group-preview" }, summary);
    const state = { header, box, total, summary, more, group: header.dataset.sidebarRow, previous: [] };
    previewTargets.set(summary, {});
    box.addEventListener("pointerdown", guarded("groupPreview", e => {
      e.stopPropagation();
      const button = e.target.closest("button");
      if (button && e.isPrimary && e.button === 0 && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey)
        previewPress = { button, pointer: e.pointerId };
    }));
    box.addEventListener("pointermove", e => {
      if (e.pointerType === "touch") return;
      const button = e.target.closest("button");
      previewAim = button ? { button, x: e.clientX, y: e.clientY } : null;
    });
    box.addEventListener("pointerleave", () => { previewAim = null; });
    box.addEventListener("click", guarded("groupPreview", e => previewClick(e, state)));
    box.addEventListener("dblclick", e => e.stopPropagation());
    groupPreviews.set(header, state);
    return state;
  }

  function endPreviewPress() {
    if (!previewPress) return;
    previewPress = null;
    if (!paused && !disposed) render();
  }
  function finishPreviewPress() {
    const press = previewPress;
    if (press) later(0, () => { if (press === previewPress) endPreviewPress(); });
  }
  listen(D, "pointerup", e => { if (previewPress?.pointer === e.pointerId) finishPreviewPress(); }, true);
  listen(D, "keyup", e => { if (previewPress && (previewPress.code === (e.code || e.key) || e.key === "Meta")) finishPreviewPress(); }, true);
  listen(D, "pointercancel", endPreviewPress, true);
  listen(D, "contextmenu", endPreviewPress, true);
  listen(W, "blur", endPreviewPress);
  listen(D, "visibilitychange", () => { if (D.hidden) endPreviewPress(); });
  listen(D, "keydown", e => {
    previewAim = previewRepeat = null;
    if (paused || disposed || !groupPreviews.size) return;
    const header = e.target.matches?.(previewSelector) ? e.target : e.target.closest?.('[data-t3x="group-preview"]')?.parentElement.querySelector(previewSelector);
    const state = header && groupPreviews.get(header);
    if (state) previewKey(e, state);
  }, true);

  function previewRemove(node, header) {
    if (node.contains(D.activeElement)) header.focus({ preventScroll: true });
    if (previewRepeat && node.contains(previewRepeat.button)) previewRepeat.removed = true;
    if (previewAim && node.contains(previewAim.button)) {
      const until = previewRepeat?.button === previewAim.button ? previewRepeat.until : 0;
      previewRepeat = { ...previewAim, removed: true, until: Math.max(until, performance.now() + 350), radius: 8 };
      previewAim = null;
    }
    node.remove();
  }

  function syncPreviewRows(state, plan, current) {
    const { header, box, total, summary, more } = state;
    if (total.parentElement !== header) header.append(total);
    if (box.parentElement !== header.parentElement) header.parentElement.append(box);
    const selected = plan.show.find(row => row.key === current)?.key;
    const signature = JSON.stringify([plan.total, plan.show, plan.extra[0], plan.detail, plan.summary, selected]);
    if (state.signature === signature) return;
    scheduleFitSync();
    total.textContent = String(plan.total);
    if (!plan.summary.length && D.activeElement === summary) header.focus({ preventScroll: true });
    summary.hidden = !plan.summary.length;
    summary.replaceChildren(...plan.summary.map(([status, count]) => h("span", { "data-kind": status, text: count + " " + status })));
    summary.setAttribute("aria-label", "Expand " + plan.summary.map(([kind, n]) => n + " " + kind).join(", "));
    const old = new Map(Array.from(box.querySelectorAll(".t3x-gp-row"), node => [previewTargets.get(node).key, node]));
    let cursor = summary;
    for (const row of plan.show) {
      const button = old.get(row.key) || h("button", { type: "button", class: "t3x-gp-row" });
      old.delete(row.key);
      const prev = previewTargets.get(button);
      previewTargets.set(button, row);
      if (prev?.state !== row.state || prev?.name !== row.name) {
        const label = previewLabels[row.state];
        const short = row.state === "approval" || row.state === "input" ? label.slice(6) : null;
        const icon = s("svg", { viewBox: "0 0 24 24", "aria-hidden": "true" }, s("path", { d: previewIcons[row.state] }));
        const tag = h("span", { class: "t3x-gp-status", "data-kind": row.state }, icon,
          h("span", { class: short ? "t3x-gp-long" : "", text: label }),
          short && h("span", { class: "t3x-gp-short", text: short[0].toUpperCase() + short.slice(1) }));
        button.replaceChildren(h("span", { class: "t3x-gp-name", text: row.name, dir: "auto" }), tag);
        button.title = row.name + " · " + label;
        button.setAttribute("aria-label", row.name + ", " + label);
      }
      if (row.key === current) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
      if (button !== cursor.nextElementSibling) {
        if (box.moveBefore && button.parentNode === box) box.moveBefore(button, cursor.nextSibling);
        else cursor.after(button);
      }
      cursor = button;
    }
    for (const orphan of old.values()) previewRemove(orphan, header);
    if (plan.extra.length) {
      const n = "+" + plan.extra.length + " more";
      more.replaceChildren(h("span", { text: n }), h("span", { text: plan.detail }));
      more.setAttribute("aria-label", n + ", " + plan.detail + ". Expand and focus " + plan.extra[0].name);
      previewTargets.set(more, plan.extra[0]);
      if (!more.parentElement) box.append(more);
    } else if (more.parentElement) previewRemove(more, header);
    state.previous = plan.show.map(row => row.key);
    state.signature = signature;
  }

  // A changed Nightly data shape should leave the sidebar usable. Stop
  // this feature for the current load without interrupting other add-ons.
  let previewUnavailable = false;
  function syncGroupPreviews() {
    if (previewUnavailable) return;
    try {
      updateGroupPreviews();
    } catch (e) {
      previewUnavailable = true;
      previewPress = previewRepeat = previewAim = null;
      for (const state of groupPreviews.values()) {
        state.box.remove();
        state.total.remove();
      }
      groupPreviews.clear();
      noteError("groupPreviews", e);
    }
  }

  function updateGroupPreviews() {
    const list = settings.groupPreviews && findFitList();
    if (list && shelfDragging(list)) return;
    const keep = new Set();
    const current = route?.kind === "thread" ? route.environmentId + ":" + route.threadId : null;
    const needs = settings.needsYou && needsData && Date.now() - needsData.at <= NEEDS_STALE_HOLD_MS ? currentAsks(needsData.threads, settleData?.threads) : null;
    if (list) for (const header of list.querySelectorAll(previewSelector)) {
      if (header.parentElement?.parentElement !== list || header.getAttribute("aria-expanded") !== "false") continue;
      const fiber = outlineFiber(header);
      if (!fiber) continue;
      const outline = fiber.memoizedProps.outline;
      let state = groupPreviews.get(header);
      if (state && state.group !== header.dataset.sidebarRow) {
        previewRemove(state.box, header);
        state.total.remove();
        groupPreviews.delete(header);
        state = null;
      }
      if (state && previewPress && state.box.contains(previewPress.button)) { keep.add(header); continue; }
      // The overflow button points to a hidden member. Treating that member
      // as a hovered row would swap it into the preview on every refresh.
      const target = previewAim?.button || D.activeElement;
      const held = state?.box.contains(target) && target.matches(".t3x-gp-row") ? previewTargets.get(target)?.key : null;
      const plan = groupPreviewPlan(outline, header.dataset.sidebarRow, {
        current, previous: state?.previous, localEnv: lastState?.localEnvironmentId, needs,
        held,
        visits: previewVisits(fiber, outline.members),
      });
      if (!plan) continue;
      keep.add(header);
      syncPreviewRows(state || beginPreview(header), plan, current);
    }
    for (const [header, state] of groupPreviews) {
      if (keep.has(header)) continue;
      previewRemove(state.box, header);
      state.total.remove();
      groupPreviews.delete(header);
    }
  }

  function unitOutline(unit) {
    const header = unit.lis[0];
    return groupOutlineFromFiber(header) || groupOutlineFromFiber(header.querySelector('button[data-sidebar-row^="group:"]'));
  }
  function unitThreadCount(unit) {
    if (!unit.groupKey) return 1;
    const btn = unit.lis[0].querySelector('button[data-sidebar-row^="group:"]');
    const badge = btn?.querySelector(".tabular-nums:not([data-t3x]), .cnt")?.textContent?.trim();
    return Math.max(1, unit.rows.length, unitOutline(unit)?.members?.length || 0,
      /^\d+$/.test(badge) ? Number(badge) : 0, btn?.getAttribute("data-t3x-group-members")?.split(",").filter(Boolean).length || 0);
  }

  function rowSection(li, row = null) {
    const sec = li?.getAttribute?.("data-sidebar-section") || "";
    if (sec) return sec;
    const r = row || li?.querySelector?.("[data-sidebar-parent]");
    const parent = r?.getAttribute?.("data-sidebar-parent") || "";
    if (parent.startsWith("shelf:")) return parent.slice("shelf:".length);
    const gm = /^group:([a-z]+):/.exec(parent);
    return gm ? gm[1] : "";
  }

  function rowNativeGroup(li, row = null) {
    const r = row || li?.querySelector?.("[data-sidebar-parent]");
    const parent = r?.getAttribute?.("data-sidebar-parent") || "";
    return parent.startsWith("group:") ? parent : "";
  }

  function measureRightGlyphPos(li, row, stationary = false) {
    const L = li.getBoundingClientRect();
    if (L.width <= 0 || L.height <= 0) return null;
    const R = row.getBoundingClientRect();
    const slot = row.querySelector('[class*="group/sidebar-status-slot"], span.relative.ml-auto');
    if (slot) {
      const sr = slot.getBoundingClientRect();
      if (sr.width > 0 && sr.height > 0) {
        const top = Math.max(10, Math.round((sr.top + sr.height / 2) - L.top));
        const hoverBox = slot.children.length >= 2 ? slot.children[1] : null;
        const hr = hoverBox ? hoverBox.getBoundingClientRect() : null;
        if (stationary) {
          const tailRight = Math.max(8, Math.round(L.right - sr.right));
          const isCard = row.matches('[data-testid="sidebar-row-card"]');
          const settleBtn = slot.querySelector('button[aria-label="Settle thread"]');
          const sbr = settleBtn ? settleBtn.getBoundingClientRect() : null;
          const hoverTail = hr && hr.width > 0
            ? Math.max(0, Math.ceil(sr.right - hr.left))
            : (sbr && sbr.width > 0 ? Math.max(0, Math.ceil(sr.right - sbr.left)) : (isCard ? 24 : 22));
          const lm = li.querySelector('[data-t3x="last-msg"]');
          const lmW = lm ? Math.ceil(lm.getBoundingClientRect().width) : 0;
          const restEl = slot.firstElementChild;
          const rr = restEl ? restEl.getBoundingClientRect() : null;
          const restTail = rr && rr.width > 0 ? Math.max(Math.ceil(rr.width), Math.ceil(sr.right - rr.left)) : 0;
          const rawTail = Math.max(hoverTail, lmW, restTail, 22);
          const tailW = Math.min(rawTail, Math.max(24, Math.round(L.width * 0.30)));
          const fixedRight = Math.max(10, Math.min(Math.round(L.width - 36), Math.round(tailRight + tailW + 3)));
          return { restRight: fixedRight, hoverRight: fixedRight, top, slotMin: Math.ceil(tailW + 26) };
        }
        const restRight = Math.max(10, Math.min(Math.round(L.width - 36), Math.round(L.right - (sr.left + 18))));
        const hoverRight = hr && hr.width > 0
          ? Math.max(restRight, Math.min(Math.round(L.width - 36), Math.round(L.right - hr.left + 4)))
          : restRight;
        return { restRight, hoverRight, top, slotMin: 0 };
      }
    }
    const nativeSettle = row.querySelector('button[aria-label="Settle thread"]');
    const nr = nativeSettle ? nativeSettle.getBoundingClientRect() : null;
    const restRight = nr && nr.width > 0
      ? Math.max(12, Math.min(Math.round(L.width - 36), Math.round(L.right - nr.left + 6)))
      : 12;
    const top = R.height > 44
      ? Math.max(12, Math.round((R.top - L.top) + 16))
      : Math.max(10, Math.round((R.top + R.height / 2) - L.top));
    return { restRight, hoverRight: restRight, top, slotMin: 0 };
  }

  function clearNeedsRow(li, entry) {
    if (entry?.pill) entry.pill.remove();
    const row = li.querySelector(NEEDS_ROW_SEL);
    removeDescribedBy(row);
    li.removeAttribute("data-t3x-needs");
    li.removeAttribute("data-t3x-needs-card");
    li.style.removeProperty("--t3x-needs-base");
    li.style.removeProperty("--t3x-needs-pb");
    li.style.removeProperty("--t3x-needs-x");
    li.style.removeProperty("--t3x-needs-r");
    li.style.removeProperty("--t3x-needs-hover-r");
    li.style.removeProperty("--t3x-needs-top");
    if (needsTipOwner && (needsTipOwner === entry?.pill || needsTipOwner === row)) hideNeedsTip();
    needsNodes.delete(li);
  }

  function isSamePendingNeedsRow(target) {
    if (!pendingNeedsScroll || forwardingNeedsClick) return true;
    const li = target.closest("li[data-thread-item]");
    if (!li) return false;
    const item = parseThreadItem(li.getAttribute("data-thread-item"));
    if (item) {
      if (item.threadId !== pendingNeedsScroll.threadId) return false;
      if (pendingNeedsScroll.env && normId(item.env) !== normId(pendingNeedsScroll.env)) return false;
      return true;
    }
    // Compact row (`data-thread-item="true"`): must be the exact same `<li>` AND still hold the same `thread-row-<id>`
    if (!pendingNeedsScroll.liEl || li !== pendingNeedsScroll.liEl) return false;
    const compactRow = li.querySelector('[data-testid^="thread-row-"]');
    const compactId = compactRow?.getAttribute("data-testid")?.slice("thread-row-".length) || null;
    return !compactId || compactId === pendingNeedsScroll.threadId;
  }

  function tryScrollToNeedsRow() {
    if (!pendingNeedsScroll) return;
    const onTarget = route?.kind === "thread"
      && route.threadId === pendingNeedsScroll.threadId
      && (!pendingNeedsScroll.env || normId(route.environmentId) === normId(pendingNeedsScroll.env));
    if (onTarget) {
      pendingNeedsScroll.seenRoute = true;
    } else {
      if (pendingNeedsScroll.seenRoute || Date.now() - pendingNeedsScroll.at > 15_000) {
        pendingNeedsScroll = null;
      }
      return;
    }
    // R2 B5 fix: while still on the clicked thread waiting for a late-mounting replyId, wait up to 60 s
    // (manual scroll, clicking another row, or navigating away cancels immediately).
    if (Date.now() - pendingNeedsScroll.at > 60_000) {
      pendingNeedsScroll = null;
      return;
    }
    const findHit = (card, ownerDetails = null) => {
      if (!ownerDetails) {
        const inline = [...card.querySelectorAll("thead th:not(:first-child)")].find((cell) =>
          /(?:^|[·•;]\s*)needs you\s*:\s*\S/i.test(cell.textContent.trim()));
        if (inline) return inline;
      }
      const rows = [...card.querySelectorAll("tbody tr")];
      return rows.find((tr) => {
        if (tr.closest("details, [data-markdown-details]") !== ownerDetails) return false;
        const first = tr.querySelector("td");
        return first && first.textContent.trim().toLowerCase() === "needs you";
      });
    };
    // R6 B3, R7 B2, R10 B8 & R11 B4 fix: inspect ONLY footer disclosure sibling(s) immediately following the marked card
    // (never an earlier disclosure in the reply body, and never a nested <details> example inside a footer fold),
    // opening closed native <details> or T3 [data-markdown-details] folds so the counted row is revealed and scrolled.
    const PENDING_FOLD = Symbol("pending-fold");
    const findDetailsHit = (card) => {
      if (!card) return null;
      let sib = card.nextElementSibling;
      while (sib) {
        const det = sib.matches("details, [data-markdown-details]")
          ? sib
          : sib.querySelector(":scope > details, :scope > [data-markdown-details]");
        if (!det) break;
        const isNative = det.tagName === "DETAILS";
        const sum = isNative
          ? det.querySelector(":scope > summary")
          : det.querySelector(":scope > [data-markdown-details-summary]");
        const isMade = Boolean(sum?.querySelector('[itemprop="made"]'));
        if (!isMade && sum && /needs\s+you/i.test(sum.textContent || "")) {
          const isOpenNow = () => {
            if (isNative) return Boolean(det.open);
            if (det.getAttribute("data-markdown-details-open") !== "true") return false;
            const c = det.querySelector(":scope > [data-markdown-details-content]");
            return !c || !c.hidden;
          };
          const pickRow = () => {
            const scope = isNative ? det : (det.querySelector(":scope > [data-markdown-details-content]") || det);
            return findHit(scope, det) || [...scope.querySelectorAll("tbody tr")].find((tr) => {
              if (tr.closest("details, [data-markdown-details]") !== det) return false;
              const first = tr.querySelector("td");
              return first && /^\d+\.?(?:\s|$)/.test(first.textContent.trim());
            }) || null;
          };
          const preHit = pickRow();
          if (isNative && !preHit) {
            sib = sib.nextElementSibling;
            continue;
          }
          if (!isOpenNow()) {
            if (!pendingNeedsScroll.openedFolds) pendingNeedsScroll.openedFolds = new WeakSet();
            if (!pendingNeedsScroll.openedFolds.has(det)) {
              pendingNeedsScroll.openedFolds.add(det);
              if (isNative) det.open = true;
              else sum.click();
            }
            if (!isOpenNow()) {
              pendingNeedsScroll.foldRetries = (pendingNeedsScroll.foldRetries || 0) + 1;
              if (pendingNeedsScroll.foldRetries <= 25) {
                setTimeout(tryScrollToNeedsRow, 40);
                return PENDING_FOLD;
              }
              return preHit ? sum : null;
            }
          }
          const hit = pickRow() || preHit;
          if (hit) return hit;
        }
        sib = sib.nextElementSibling;
      }
      return null;
    };
    const isVerdictCard = (el) => {
      if (!el) return false;
      if (el.matches(FOOTER_CARD)) return true;
      const ths = el.querySelectorAll("thead th");
      if (ths.length < 3) return false;
      const h0 = ths[0];
      const verdict = '[itemprop~="settle-yes"], [itemprop~="settle-no"], [itemprop~="settle-read"]';
      if (h0.matches(verdict) || h0.querySelector(verdict)) return true;
      return /^[^\p{L}\p{N}]*(?:Done|(?:Not (?:yet )?)?Safe to settle|Don['’]?t settle yet|Do not settle yet|(?:Not )?Wrapped up|Read first|Settle (?:after|but) reading)\b/iu.test((h0.textContent || "").trim());
    };
    const FOOTER_TABLE_CAND = ".chat-markdown > hr:last-of-type + .chat-markdown-table-container";
    const findFooterCards = (root) => {
      const fast = [...root.querySelectorAll(FOOTER_CARD)];
      const all = [...root.querySelectorAll(FOOTER_TABLE_CAND)].filter((el) => fast.includes(el) || isVerdictCard(el));
      return all.length ? all : fast;
    };
    const findLeanNeedsHit = (root) => {
      const hrs = [...root.querySelectorAll(".chat-markdown > hr")];
      const hr = hrs[hrs.length - 1];
      if (!hr) return null;
      let sib = hr.nextElementSibling;
      while (sib) {
        const strongs = [...sib.querySelectorAll("strong, b")];
        const hit = strongs.find((el) => /^needs\s+you\s*:?$/i.test((el.textContent || "").trim()));
        if (hit) return hit.closest("li, p") || hit;
        sib = sib.nextElementSibling;
      }
      return null;
    };
    if (pendingNeedsScroll.replyId) {
      const msgEl = D.querySelector(`[data-message-id="${CSS.escape(pendingNeedsScroll.replyId)}"]`);
      const card = msgEl ? (msgEl.querySelector(FOOTER_CARD) || findFooterCards(msgEl)[0] || null) : null;
      const hit = (card ? (findHit(card) || findDetailsHit(card)) : null) || (msgEl ? findLeanNeedsHit(msgEl) : null);
      if (hit && hit !== PENDING_FOLD) {
        hit.scrollIntoView({ block: "center", behavior: "smooth" });
        pendingNeedsScroll = null;
      }
      // Blocker 6 fix: while waiting for the exact marked replyId to mount, never fall back to an older footer.
      return;
    }
    const cards = findFooterCards(D);
    for (let i = cards.length - 1; i >= 0; i--) {
      const hit = findHit(cards[i]) || findDetailsHit(cards[i]);
      if (hit === PENDING_FOLD) return;
      if (hit) {
        hit.scrollIntoView({ block: "center", behavior: "smooth" });
        pendingNeedsScroll = null;
        return;
      }
    }
    const asstMsgs = [...D.querySelectorAll('[data-message-role="assistant"]')];
    for (let i = asstMsgs.length - 1; i >= 0; i--) {
      const hit = findLeanNeedsHit(asstMsgs[i]);
      if (hit) {
        hit.scrollIntoView({ block: "center", behavior: "smooth" });
        pendingNeedsScroll = null;
        return;
      }
    }
  }

  function setHeaderPill(btn, n, targetIds, meta) {
    let pill = btn.querySelector(':scope > [data-t3x="needs-hdr"]');
    if (!n) {
      if (pill) pill.remove();
      btn.removeAttribute("data-t3x-needs-hdr");
      btn.removeAttribute("data-t3x-needs-2line");
      if (btn.dataset.t3xHadAria !== undefined) {
        if (btn.hasAttribute("data-t3x-work-fail-hdr") && btn.dataset.t3xWorkFailSetAria) {
          btn.setAttribute("aria-label", btn.dataset.t3xWorkFailSetAria);
        } else if (btn.dataset.t3xHadAria === "1") btn.setAttribute("aria-label", btn.dataset.t3xOrigAria || "");
        else btn.removeAttribute("aria-label");
        delete btn.dataset.t3xHadAria;
        delete btn.dataset.t3xOrigAria;
        delete btn.dataset.t3xSetAria;
      }
      delete btn._t3xNeedsHdr;
      return false;
    }
    if (!pill) {
      pill = h("span", { [OWN]: "needs-hdr", "aria-hidden": "true" });
      btn.append(pill); // appended last so [label, count] = btn.children stays intact
    }
    const text = needsHeaderPillText(n);
    if (pill.textContent !== text) pill.textContent = text;
    btn.setAttribute("data-t3x-needs-hdr", "");
    const suffix = needsHeaderAriaSuffix(n);
    const curAria = btn.getAttribute("aria-label");
    if (btn.dataset.t3xHadAria === undefined || curAria !== btn.dataset.t3xSetAria) {
      btn.dataset.t3xHadAria = btn.hasAttribute("aria-label") ? "1" : "0";
      btn.dataset.t3xOrigAria = (curAria || "").replace(/,\s*\d+\s+threads?\s+needs?\s+you$/i, "");
    }
    const labelText = btn.textContent.replace(text, "").replace(/\s+/g, " ").trim();
    const baseAria = btn.dataset.t3xHadAria === "1" && btn.dataset.t3xOrigAria ? btn.dataset.t3xOrigAria : labelText;
    const wantAria = `${baseAria}${suffix}`;
    if (curAria !== wantAria) btn.setAttribute("aria-label", wantAria);
    btn.dataset.t3xSetAria = wantAria;
    // Inline when the label fits in full (divider shrinks to 0 via CSS first); else 2-line inside same button
    btn.removeAttribute("data-t3x-needs-2line");
    const lab = btn.querySelector(".t3x-older-label, .t3x-shelf-more-label, span.truncate, span.min-w-0") || btn.firstElementChild;
    if ((lab && lab.scrollWidth > lab.clientWidth + 0.5) || btn.scrollWidth > btn.clientWidth + 0.5) {
      btn.setAttribute("data-t3x-needs-2line", "");
    }
    btn._t3xNeedsHdr = { targetIds, btn, ...meta };
    return true;
  }

  function tryRevealFromHeader() {
    if (!pendingHeaderReveal) return;
    if (Date.now() - pendingHeaderReveal.at > 6000) {
      pendingHeaderReveal = null;
      return;
    }
    const { shelf, targetIds, btn } = pendingHeaderReveal;
    const localEnv = lastState?.localEnvironmentId;
    if (!localEnv) return;
    // Stop if Andy collapsed the shelf or folder again
    if (shelf === "older" && !settings.olderOpen) { pendingHeaderReveal = null; return; }
    if ((shelf === "snoozed" || shelf === "settled") && findShelfToggle(shelf)?.getAttribute("aria-expanded") === "false") {
      pendingHeaderReveal = null;
      return;
    }
    if ((shelf === "folder" || shelf === "group") && btn?.isConnected && btn.getAttribute("aria-expanded") === "false") {
      pendingHeaderReveal = null;
      return;
    }
    const lis = [...D.querySelectorAll("li[data-thread-item]")];
    for (const li of lis) {
      const item = parseThreadItem(li.getAttribute("data-thread-item"));
      if (!item || normId(item.env) !== normId(localEnv) || !targetIds.has(item.threadId)) continue;
      // If still behind our shelf cap, open the shelf cap automatically
      const foldedShelf = li.getAttribute("data-t3x-shelf-folded");
      if (foldedShelf && !shelfExpandedAll[foldedShelf]) {
        shelfExpandedAll[foldedShelf] = true;
        scheduleShelfSync({ user: true });
        return;
      }
      const limited = li.getAttribute("data-t3x-fit-folded");
      if (limited && !fitExpanded[limited]) {
        fitExpanded[limited] = true;
        fitState[limited].expandAnchorEl = fitState[limited].lastAnchorEl;
        scheduleFitSync({ user: true });
        return;
      }
      const r = li.getBoundingClientRect();
      if (r.height > 0) {
        const scroller = li.closest('[data-slot="sidebar-content"], [class*="overflow-y-auto"]') || li.parentElement;
        const sr = scroller?.getBoundingClientRect();
        const visible = sr ? (r.top >= sr.top && r.bottom <= sr.bottom) : (r.top >= 0 && r.bottom <= (W.innerHeight || 800));
        if (!visible) {
          // Minimal scroll that reveals the row, keeping the clicked header in view whenever both fit (Rule 7)
          if (scroller && sr && btn?.isConnected) {
            const hr = btn.getBoundingClientRect();
            const needDown = r.bottom > sr.bottom ? (r.bottom - sr.bottom + 8) : 0;
            if (needDown > 0 && r.bottom - hr.top <= sr.height - 8) {
              scroller.scrollBy({ top: needDown, behavior: "smooth" });
            } else {
              li.scrollIntoView({ block: "nearest", behavior: "smooth" });
            }
          } else {
            li.scrollIntoView({ block: "nearest", behavior: "smooth" });
          }
        }
        pendingHeaderReveal = null;
        return;
      }
    }
    // If settled thread isn't loaded yet, click T3's settled:more (bounded & paced)
    if (shelf === "settled" && pendingHeaderReveal.loadsLeft > 0) {
      const now = Date.now();
      if (pendingHeaderReveal.lastLoadAt && now - pendingHeaderReveal.lastLoadAt < 250) return;
      const moreBtn = D.querySelector('button[data-sidebar-row="settled:more"]');
      if (moreBtn && !moreBtn.disabled && moreBtn.getAttribute("aria-disabled") !== "true") {
        pendingHeaderReveal.loadsLeft--;
        pendingHeaderReveal.lastLoadAt = now;
        moreBtn.click();
        later(300, tryRevealFromHeader);
      }
    }
  }

  // ---------- per-thread last-message timestamps: /thread-times every 15 s while visible ----------
  let threadTimesData = null;
  let threadTimesInflight = null;
  let threadTimesFreshAt = 0;
  const THREAD_TIMES_STALE_HOLD_MS = 120e3;

  function threadLastMsgInfo(threadId) {
    if (!threadId || !threadTimesData?.threads) return null;
    if (!Object.prototype.hasOwnProperty.call(threadTimesData.threads, threadId)) return null;
    const rec = threadTimesData.threads[threadId];
    return rec && Number.isFinite(rec.at) ? rec : null;
  }

  function unitMessageAt(unit, now) {
    const data = threadTimesData;
    const env = data?.env || lastState?.localEnvironmentId;
    if (!env || !data?.ok || now - data.at > THREAD_TIMES_STALE_HOLD_MS || data.at > now + 120e3) return null;
    if (!unit.groupKey) return threadLastMsgInfo(extractRowThreadId(unit.rows[0], env))?.at ?? null;
    // A native group stays together. Missing timestamps or remote members keep it visible.
    const outline = unitOutline(unit);
    const members = outline?.members;
    const times = members?.length
      ? members.map((m) => normId(m.environmentId) === normId(env) ? threadLastMsgInfo(m.id)?.at : null)
      : unit.rows.map((li) => threadLastMsgInfo(extractRowThreadId(li, env))?.at);
    if (times.length < unitThreadCount(unit) || !times.every(Number.isFinite)) return null;
    return Math.max(...times);
  }

  function fetchThreadTimes(fresh = false) {
    if (disposed || !needsMessageTimes(settings) || threadTimesInflight) return threadTimesInflight;
    const now = Date.now();
    if (fresh) {
      if (now - threadTimesFreshAt < 6e3) return null;
      threadTimesFreshAt = now;
    }
    const ctrl = new AbortController();
    requests.add(ctrl);
    const kill = setTimeout(() => ctrl.abort(), 10e3);
    const qs = fresh ? "?fresh=1" : "";
    threadTimesInflight = fetch(`${BASE}thread-times${qs}`, { cache: "no-store", signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then(guarded("thread-times", (j) => {
        if (disposed) return;
        const ts = Date.now();
        if (j && typeof j === "object" && j.ok !== false && j.threads && typeof j.threads === "object") {
          threadTimesData = {
            at: Number.isFinite(j.asOf) ? j.asOf : ts,
            env: typeof j.localEnvironmentId === "string" && j.localEnvironmentId ? j.localEnvironmentId : null,
            threads: j.threads,
            ok: true,
          };
        } else {
          const asOf = Number.isFinite(j?.asOf) ? j.asOf : (threadTimesData?.at ?? 0);
          const freshEnough = Boolean(j && j.threads && typeof j.threads === "object" && asOf > 0 && ts - asOf <= THREAD_TIMES_STALE_HOLD_MS);
          threadTimesData = freshEnough ? {
            at: asOf,
            env: typeof j.localEnvironmentId === "string" && j.localEnvironmentId ? j.localEnvironmentId : (threadTimesData?.env ?? null),
            threads: j.threads,
            ok: false,
          } : null;
        }
        render();
      }), () => {
        if (!disposed) {
          if (!threadTimesData || Date.now() - threadTimesData.at > THREAD_TIMES_STALE_HOLD_MS) threadTimesData = null;
          render();
        }
      })
      .finally(() => {
        clearTimeout(kill);
        requests.delete(ctrl);
        threadTimesInflight = null;
      });
    return threadTimesInflight;
  }

  // The time lets pointer events through so the native row actions stay clickable.
  // Anchor its tooltip to the row, which stays put when those actions replace it.
  let timeHint = null;
  function hideTimeHint() {
    if (!timeHint) return;
    const { timer, tip, row } = timeHint;
    timeHint = null;
    if (timer) { clearTimeout(timer); timers.delete(timer); }
    if (!tip) return;
    tip.remove();
    const ids = (row.getAttribute("aria-describedby") || "").split(/\s+/).filter(id => id && id !== tip.id);
    if (ids.length) row.setAttribute("aria-describedby", ids.join(" "));
    else row.removeAttribute("aria-describedby");
  }

  function timeRow(target) {
    const row = target?.closest?.(NEEDS_ROW_SEL);
    if (!row || !row.closest("li[data-t3x-lm]") || projectIconOf(target)) return null;
    const control = target.closest('button, a, input, [contenteditable="true"], [role="button"], [role="checkbox"], [data-t3x]');
    return control && control !== row && row.contains(control) ? null : row;
  }

  function requestTimeHint(row, keyboard) {
    if (!row || paused || disposed || !settings.showLastMessageTime) return;
    if (timeHint?.row === row) return;
    hideTimeHint();
    const li = row.closest("li[data-t3x-lm]");
    const entry = lastMsgNodes.get(li);
    if (!entry?.el.title) return;
    const hint = timeHint = { row, entry };
    hint.timer = later(keyboard ? 0 : 350, () => {
      hint.timer = 0;
      if (timeHint !== hint) return;
      if (!row.isConnected || !entry.el.isConnected || needsTipEl || settleTipEl || projectTip ||
          !(keyboard ? row.matches(":focus-visible") : row.matches(":hover"))) return hideTimeHint();
      const tip = hint.tip = h("div", { [OWN]: "time-tip", id: "t3x-time-tip", class: "t3x-needs-tip", role: "tooltip" },
        ...entry.el.title.split(" · ").map(text => h("div", { text })));
      D.body.append(tip);
      const r = row.getBoundingClientRect();
      const { width, height } = tip.getBoundingClientRect();
      tip.style.left = Math.max(6, Math.min(r.right - width, W.innerWidth - width - 6)) + "px";
      tip.style.top = (r.bottom + height + 12 <= W.innerHeight ? r.bottom + 6 : Math.max(6, r.top - height - 6)) + "px";
      const ids = new Set((row.getAttribute("aria-describedby") || "").split(/\s+/).filter(Boolean));
      row.setAttribute("aria-describedby", [...ids.add(tip.id)].join(" "));
    });
  }

  listen(D, "pointerover", e => {
    if (e.pointerType !== "touch" && lastMsgNodes.size) requestTimeHint(timeRow(e.target), false);
  }, true);
  listen(D, "pointerout", e => {
    if (timeHint && timeRow(e.relatedTarget) !== timeHint.row) hideTimeHint();
  }, true);
  listen(D, "focusin", e => {
    if (lastMsgNodes.size && e.target.matches?.(NEEDS_ROW_SEL) && e.target.matches(":focus-visible")) requestTimeHint(e.target, true);
  });
  listen(D, "focusout", hideTimeHint);
  listen(D, "keydown", e => { if (e.key === "Escape") hideTimeHint(); }, true);
  listen(D, "pointerdown", hideTimeHint, true);
  listen(D, "scroll", e => {
    if (timeHint && (e.target === D || e.target?.contains?.(timeHint.row))) hideTimeHint();
  }, true);
  listen(W, "blur", hideTimeHint);
  listen(W, "resize", hideTimeHint);
  cleanups.push(hideTimeHint);

  function clearLastMsgRow(li, entry) {
    if (timeHint?.entry === entry) hideTimeHint();
    if (entry?.el) entry.el.remove();
    li.removeAttribute("data-t3x-lm");
    li.style.removeProperty("--t3x-lm-pad");
    li.style.removeProperty("--t3x-lm-r");
    li.style.removeProperty("--t3x-lm-top");
    lastMsgNodes.delete(li);
  }

  function decorateLastMsg() {
    const keep = new Set();
    const localEnv = threadTimesData?.env || lastState?.localEnvironmentId || null;
    const threads = settings.showLastMessageTime && threadTimesData?.threads && localEnv ? threadTimesData.threads : null;

    if (threads) {
      const nowMs = Date.now();
      const lis = [...D.querySelectorAll("li[data-thread-item]")].slice(0, 800);
      const targets = [];
      let sawMissing = false;

      for (const li of lis) {
        const row = li.querySelector(NEEDS_ROW_SEL);
        if (!row) continue;
        const slot = row.querySelector('[class*="group/sidebar-status-slot"], span.relative[class*="ml-auto"]');
        if (!slot) continue;
        const item = parseThreadItem(li.getAttribute("data-thread-item"));
        let tid = null;
        if (item) {
          if (normId(item.env) !== normId(localEnv)) continue;
          tid = item.threadId;
        } else {
          const compactRow = li.querySelector('[data-testid^="thread-row-"]');
          tid = compactRow?.getAttribute("data-testid")?.slice("thread-row-".length) || null;
        }
        if (!tid) continue;
        const rec = Object.prototype.hasOwnProperty.call(threads, tid) ? threads[tid] : null;
        if (!rec || !Number.isFinite(rec.at)) {
          if (li.checkVisibility?.() !== false) sawMissing = true;
          continue;
        }
        const sec = rowSection(li, row);
        const parentShelf = row.getAttribute("data-sidebar-parent") || "";
        const isSnoozed = sec === "snoozed" || parentShelf === "shelf:snoozed";
        const isSettled = sec === "settled" || parentShelf === "shelf:settled";
        const rest = slot.firstElementChild;
        const restText = rest ? (rest.textContent || "") : "";
        const restHasSvg = Boolean(rest?.querySelector?.("svg"));
        const restIsDoneSuccess = Boolean(rest && (rest.classList?.contains?.("text-success-foreground") || rest.querySelector?.(".text-success-foreground")));
        const cls = classifyLastMsgSlot({ restText, restHasSvg, restIsDoneSuccess, isSnoozed, isSettled });
        const shortText = fmtShortAge(rec.at, nowMs);
        if (!shortText) continue;
        const tipText = fmtLastMsgTooltip(rec.at, rec.settledAt, isSettled, nowMs);
        targets.push({ li, row, slot, rest, tid, mode: cls.mode, dot: cls.dot, shortText, tipText });
      }

      const needMeasure = [];
      for (const t of targets) {
        let entry = lastMsgNodes.get(t.li);
        if (!entry || !entry.el) {
          const el = h("span", { [OWN]: "last-msg" });
          entry = { el, threadId: t.tid, sig: "", mode: "", pad: "", hasPos: false };
          lastMsgNodes.set(t.li, entry);
        }
        if (timeHint?.entry === entry &&
            (entry.threadId !== t.tid || timeHint.row !== t.row || entry.el.title !== t.tipText)) hideTimeHint();
        entry.threadId = t.tid;
        if (entry.el.parentElement !== t.li) t.li.append(entry.el);
        if (t.li.getAttribute("data-t3x-lm") !== t.mode) t.li.setAttribute("data-t3x-lm", t.mode);
        const sig = `${t.mode}|${t.dot ? 1 : 0}|${t.shortText}|${t.tipText}`;
        if (entry.sig !== sig) {
          entry.sig = sig;
          entry.mode = t.mode;
          const txt = h("span", { class: "t3x-lm-txt", text: t.shortText });
          const sep = t.dot ? h("span", { class: "t3x-lm-sep", "aria-hidden": "true", text: "\u00b7" }) : null;
          if (t.mode === "before") entry.el.replaceChildren(txt, ...(sep ? [sep] : []));
          else entry.el.replaceChildren(...(sep ? [sep] : []), txt);
          if (t.tipText) {
            entry.el.title = t.tipText;
            entry.el.setAttribute("aria-label", t.tipText);
          }
          needMeasure.push({ ...t, entry });
        } else if (!entry.pad) {
          needMeasure.push({ ...t, entry });
        }
        keep.add(t.li);
      }

      const padWrites = [];
      for (const item of needMeasure) {
        const w = Math.ceil(item.entry.el.getBoundingClientRect().width);
        if (w > 0) {
          const extra = item.mode === "replace" ? 4 : (item.mode === "before" ? 6 : (item.dot ? 4 : 5));
          padWrites.push([item.li, item.entry, `${w + extra}px`]);
        }
      }
      for (const [li, entry, padPx] of padWrites) {
        entry.pad = padPx;
        if (li.style.getPropertyValue("--t3x-lm-pad") !== padPx) li.style.setProperty("--t3x-lm-pad", padPx);
      }

      const posWrites = [];
      for (const t of targets) {
        const entry = lastMsgNodes.get(t.li);
        if (!entry) continue;
        let hovered = false;
        try { hovered = t.li.matches(":hover") || t.li.classList.contains("bg-sidebar-row-hover") || t.row.classList.contains("bg-sidebar-row-hover"); } catch {}
        if (hovered && entry.hasPos) continue;
        const L = t.li.getBoundingClientRect();
        if (L.width <= 0 || L.height <= 0) continue;
        const sr = t.slot.getBoundingClientRect();
        if (sr.height <= 0) continue;
        let right = Math.max(6, Math.round(L.right - sr.right));
        if (t.mode === "before" && t.rest) {
          const rr = t.rest.getBoundingClientRect();
          if (rr.width > 0) right = Math.max(6, Math.round(L.right - rr.left + 4));
        }
        const top = Math.max(8, Math.round((sr.top + sr.height / 2) - L.top));
        posWrites.push([t.li, entry, `${right}px`, `${top}px`]);
      }
      for (const [li, entry, rPx, tPx] of posWrites) {
        entry.hasPos = true;
        if (li.style.getPropertyValue("--t3x-lm-r") !== rPx) li.style.setProperty("--t3x-lm-r", rPx);
        if (li.style.getPropertyValue("--t3x-lm-top") !== tPx) li.style.setProperty("--t3x-lm-top", tPx);
      }

      if (sawMissing) fetchThreadTimes(true);
    }

    for (const [li, entry] of [...lastMsgNodes.entries()]) {
      if (!keep.has(li)) clearLastMsgRow(li, entry);
    }
  }

  function decorateNeeds() {
    const keep = new Set();
    const threads = settings.needsYou && needsData?.threads && lastState?.localEnvironmentId ? currentAsks(needsData.threads, settleData?.threads) : null;
    const localEnv = lastState?.localEnvironmentId || null;

    if (threads) {
      const lis = [...D.querySelectorAll("li[data-thread-item]")].slice(0, 800);
      const targets = needsTargets(lis, threads, localEnv, route);

      // Phase 1 (writes only): apply zero-extra-row D1 marks, compact red count badge, and accessible descriptions
      const placedRows = [];
      for (const { li, threadId } of targets) {
        const info = threads[threadId];
        if (!info || !info.n) continue;
        const row = li.querySelector(NEEDS_ROW_SEL);
        if (!row) continue;

        if (li.getAttribute("data-t3x-needs") !== String(info.n)) li.setAttribute("data-t3x-needs", String(info.n));
        li.removeAttribute("data-t3x-needs-card");

        let entry = needsNodes.get(li);
        if (!entry) {
          const pillId = `t3x-needs-${++needsSeq}`;
          const pill = h("span", { [OWN]: "needs", id: pillId, role: "img" });
          pill.addEventListener("mouseenter", guarded("needs-hover", () => {
            const cur = needsNodes.get(li);
            const curInfo = cur && needsData?.threads?.[cur.threadId];
            if (curInfo) showNeedsTip(pill, curInfo, cur.threadId);
          }));
          pill.addEventListener("mouseleave", guarded("needs-leave", () => {
            if (needsTipOwner === pill) hideNeedsTip();
          }));
          pill.addEventListener("click", guarded("needs-click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            hideNeedsTip();
            const cur = needsNodes.get(li);
            const curInfo = cur && needsData?.threads?.[cur.threadId];
            if (cur) {
              const env = lastState?.localEnvironmentId || null;
              pendingNeedsScroll = {
                env,
                threadId: cur.threadId,
                replyId: curInfo?.replyId || null,
                liEl: li,
                at: Date.now(),
                seenRoute: route?.kind === "thread" && route.threadId === cur.threadId && (!env || normId(route.environmentId) === normId(env)),
              };
            }
            const liveRow = li.querySelector(NEEDS_ROW_SEL);
            if (liveRow) {
              forwardingNeedsClick = true;
              try { liveRow.click(); } finally { forwardingNeedsClick = false; }
            }
            later(120, tryScrollToNeedsRow);
          }));
          entry = { pill, threadId };
          needsNodes.set(li, entry);
        }
        entry.threadId = threadId;
        if (entry.pill.parentElement !== li) li.append(entry.pill);
        const countText = String(info.n);
        if (entry.pill.textContent !== countText) entry.pill.textContent = countText;
        const aria = needsAriaLabel(info.n);
        if (entry.pill.getAttribute("aria-label") !== aria) entry.pill.setAttribute("aria-label", aria);
        addDescribedBy(row, entry.pill.id);
        placedRows.push({ li, row });
        keep.add(li);
      }

      // Phase 2 (reads only -> batched writes): align compact badge inside the reserved right-slot pocket (+0px row height)
      const posWrites = [];
      for (const { li, row } of placedRows) {
        const pos = measureRightGlyphPos(li, row);
        if (pos) posWrites.push([li, pos]);
      }
      for (const [li, pos] of posWrites) {
        const rPx = `${pos.restRight}px`;
        const hrPx = `${pos.hoverRight}px`;
        const tPx = `${pos.top}px`;
        if (li.style.getPropertyValue("--t3x-needs-r") !== rPx) li.style.setProperty("--t3x-needs-r", rPx);
        if (li.style.getPropertyValue("--t3x-needs-hover-r") !== hrPx) li.style.setProperty("--t3x-needs-hover-r", hrPx);
        if (li.style.getPropertyValue("--t3x-needs-top") !== tPx) li.style.setProperty("--t3x-needs-top", tPx);
      }
    }

    for (const [li, entry] of [...needsNodes.entries()]) {
      if (!keep.has(li)) clearNeedsRow(li, entry);
    }
    needsCounts.rows = keep.size;

    // Phase 3: hidden-thread header pills (Rule 7) — reading the exact same `threads` map
    let hdrCount = 0;
    const allHdrBtns = new Set([
      ...D.querySelectorAll('.t3x-older-btn, .t3x-shelf-more-btn, button[data-sidebar-row="shelf:snoozed"], button[data-sidebar-row="shelf:settled"], button[data-sidebar-row="settled:more"], button[data-sidebar-row^="folder:"], button[data-sidebar-row^="project:"], button[data-sidebar-row^="group:"], button[data-testid^="sidebar-folder-"]'),
      ...D.querySelectorAll("[data-t3x-needs-hdr]"),
    ]);

    if (!threads) {
      for (const btn of allHdrBtns) setHeaderPill(btn, 0, new Set(), {});
    } else {
      const domThreadIds = new Set();
      const visibleDomIds = new Set();
      for (const li of D.querySelectorAll("li[data-thread-item]")) {
        const item = parseThreadItem(li.getAttribute("data-thread-item"));
        if (!item || normId(item.env) !== normId(localEnv)) continue;
        domThreadIds.add(item.threadId);
        if (li.getBoundingClientRect().height > 0) visibleDomIds.add(item.threadId);
      }

      for (const btn of allHdrBtns) {
        if (!btn.isConnected) continue;
        // 1. Older fold header
        if (btn.classList.contains("t3x-older-btn")) {
          const ids = new Set();
          if (!settings.olderOpen) {
            for (const li of D.querySelectorAll("li[data-t3x-older]")) {
              const item = parseThreadItem(li.getAttribute("data-thread-item"));
              if (item && normId(item.env) === normId(localEnv) && threads[item.threadId]?.n > 0) ids.add(item.threadId);
            }
          }
          if (setHeaderPill(btn, ids.size, ids, { shelf: "older" })) hdrCount++;
          continue;
        }
        // 2. Snoozed & Settled collapsed shelf headers
        const srow = btn.getAttribute("data-sidebar-row") || "";
        if (srow === "shelf:snoozed" || srow === "shelf:settled") {
          const shelf = srow.slice("shelf:".length);
          const collapsed = btn.getAttribute("aria-expanded") === "false";
          const ids = new Set();
          if (collapsed) {
            for (const [tid, info] of Object.entries(threads)) {
              if (info?.n > 0 && info.shelf === shelf && info.countsOnHidden) ids.add(tid);
            }
          }
          if (setHeaderPill(btn, ids.size, ids, { shelf })) hdrCount++;
          continue;
        }
        // 3. Capped shelf "Show N more" button
        if (btn.classList.contains("t3x-shelf-more-btn")) {
          const shelf = btn.getAttribute("data-t3x-shelf-toggle") || (btn.closest("ul")?.querySelector('[data-t3x-shelf-folded]')?.getAttribute("data-t3x-shelf-folded")) || "";
          const collapsed = btn.getAttribute("aria-expanded") === "false";
          const ids = new Set();
          if (collapsed && shelf) {
            for (const li of D.querySelectorAll(`li[data-t3x-shelf-folded="${shelf}"]`)) {
              const item = parseThreadItem(li.getAttribute("data-thread-item"));
              if (item && normId(item.env) === normId(localEnv) && threads[item.threadId]?.n > 0 && threads[item.threadId].countsOnHidden) {
                ids.add(item.threadId);
              }
            }
            if (shelf === "settled") {
              for (const [tid, info] of Object.entries(threads)) {
                if (info?.n > 0 && info.shelf === "settled" && info.countsOnHidden && !domThreadIds.has(tid)) ids.add(tid);
              }
            }
          }
          if (setHeaderPill(btn, ids.size, ids, { shelf })) hdrCount++;
          continue;
        }
        // 4. T3's own settled:more button
        if (srow === "settled:more") {
          const ids = new Set();
          if (btn.getBoundingClientRect().height > 0) {
            for (const [tid, info] of Object.entries(threads)) {
              if (info?.n > 0 && info.shelf === "settled" && info.countsOnHidden && !domThreadIds.has(tid)) ids.add(tid);
            }
          }
          if (setHeaderPill(btn, ids.size, ids, { shelf: "settled" })) hdrCount++;
          continue;
        }
        // 5. T3 Nightly project folder "Show N more" cap button (`folder:<key>:more`)
        if (srow.startsWith("folder:") && srow.endsWith(":more")) {
          const parentRow = btn.getAttribute("data-sidebar-parent") || srow.slice(0, -":more".length);
          const ids = new Set();
          if (!/^show\s+less/i.test(btn.textContent.trim())) {
            const hdr = parentRow ? D.querySelector(`button[data-sidebar-row="${CSS.escape(parentRow)}"]`) : null;
            const fib = hdr ? (folderHiddenFromFiber(hdr) || folderHiddenFromFiber(hdr.parentElement)) : null;
            if (fib?.hiddenThreads) {
              for (const t of fib.hiddenThreads) {
                if (t && normId(t.environmentId) === normId(localEnv) && !visibleDomIds.has(t.id) && threads[t.id]?.n > 0 && threads[t.id].countsOnHidden) {
                  ids.add(t.id);
                }
              }
            }
          }
          if (setHeaderPill(btn, ids.size, ids, { shelf: "folder" })) hdrCount++;
          continue;
        }
        // 6. Collapsed project folders (Nightly `folder:<projectKey>`, plus legacy `project:` / `sidebar-folder-`)
        if ((srow.startsWith("folder:") || srow.startsWith("project:") || btn.getAttribute("data-testid")?.startsWith("sidebar-folder-")) && btn.getAttribute("aria-expanded") === "false") {
          const ids = new Set();
          const fib = folderHiddenFromFiber(btn) || folderHiddenFromFiber(btn.parentElement);
          if (fib?.hiddenThreads) {
            for (const t of fib.hiddenThreads) {
              if (t && normId(t.environmentId) === normId(localEnv) && !visibleDomIds.has(t.id) && threads[t.id]?.n > 0 && threads[t.id].countsOnHidden) {
                ids.add(t.id);
              }
            }
          } else {
            const pids = new Set();
            if (fib?.memberProjects) for (const mp of fib.memberProjects) if (mp?.id) pids.add(mp.id);
            const attrPid = btn.getAttribute("data-project-id");
            if (attrPid) pids.add(attrPid);
            if (srow.startsWith("project:")) pids.add(srow.slice("project:".length));
            else if (srow.startsWith("folder:")) pids.add(srow.slice("folder:".length));
            for (const [tid, info] of Object.entries(threads)) {
              if (info?.n > 0 && info.shelf === "main" && info.countsOnHidden && pids.has(info.projectId) && !visibleDomIds.has(tid)) {
                ids.add(tid);
              }
            }
          }
          if (setHeaderPill(btn, ids.size, ids, { shelf: "folder" })) hdrCount++;
          continue;
        }
        // 7. Collapsed T3 Nightly thread groups (`group:<section>:<id>`)
        if (srow.startsWith("group:") && btn.getAttribute("aria-expanded") === "false" && !groupPreviews.has(btn)) {
          const ids = new Set();
          const outline = groupOutlineFromFiber(btn) || groupOutlineFromFiber(btn.parentElement);
          if (outline?.members) {
            for (const t of outline.members) {
              if (t && normId(t.environmentId) === normId(localEnv) && !visibleDomIds.has(t.id) && threads[t.id]?.n > 0 && threads[t.id].countsOnHidden) {
                ids.add(t.id);
              }
            }
          } else {
            const attrIds = (btn.getAttribute("data-t3x-group-members") || "").split(",").map((x) => x.trim()).filter(Boolean);
            for (const tid of attrIds) {
              if (!visibleDomIds.has(tid) && threads[tid]?.n > 0 && threads[tid].countsOnHidden) ids.add(tid);
            }
          }
          if (setHeaderPill(btn, ids.size, ids, { shelf: "group" })) hdrCount++;
          continue;
        }
        setHeaderPill(btn, 0, new Set(), {});
      }
    }
    needsCounts.hdrs = hdrCount;
    tryScrollToNeedsRow();
    tryRevealFromHeader();
  }

  // ---------- Reading controls and status indicators ----------
  let settleData = null;
  let settleInflight = null;
  let settleQueued = null;
  let readingRevision = 0;
  let lastViewReport = 0;
  let viewClosed = false;
  let settleSeq = 0;
  const settleBaseCache = new WeakMap(); // li -> { key, base, pb, card }
  // A failed refresh has no authority to move rows or authorize a click.
  // Keep the last complete map for display until a successful replacement.
  function markReadingStale() {
    if (settleData) settleData.ok = false;
  }
  const SETTLE_SKIP_SHELVES = new Set(["shelf:working", "shelf:snoozed", "shelf:settled"]);

  function closeReadingView() {
    if (viewClosed || !lastViewReport) return;
    viewClosed = true;
    const q = new URLSearchParams({tab:readingTab, closed:"1"});
    fetch(`${BASE}settle?${q}`, {cache:"no-store",keepalive:true}).catch(() => {});
  }

  function fetchSettle(fresh = false) {
    if (disposed || viewClosed || (!settings.settleStates && !settings.resultGroups)) return;
    if (settleInflight) {
      if (!fresh) return settleInflight;
      // Navigation bursts need just one follow-up, for the latest route.
      settleQueued ??= settleInflight.then(() => {
        settleQueued = null;
        return fetchSettle(true);
      });
      return settleQueued;
    }
    const revision = readingRevision;
    const q = readingView();
    lastViewReport = Date.now();
    if (fresh) q.set("fresh","1");
    const ctrl = new AbortController();
    requests.add(ctrl);
    const kill = setTimeout(() => ctrl.abort(), 10e3);
    settleInflight = fetch(`${BASE}settle?${q}`, { cache: "no-store", signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then(guarded("settle", (j) => {
        if (disposed || revision !== readingRevision) return;
        if (j?.ok === true && j.threads && typeof j.threads === "object" && !Array.isArray(j.threads)) {
          const at = Number.isFinite(j.asOf) ? j.asOf : Date.now();
          if (at < (settleData?.at ?? 0)) return;
          settleData = { at, threads: j.threads, ok: true };
        } else {
          markReadingStale();
        }
        render();
        return settleData;
      }), () => {
        if (!disposed && revision === readingRevision) markReadingStale();
      })
      .finally(() => {
        clearTimeout(kill);
        requests.delete(ctrl);
        settleInflight = null;
      });
    return settleInflight;
  }

  async function confirmedReadingData() {
    // A concurrent save invalidates an older response. Retry once rather
    // than treating a locally edited display map as a verified snapshot.
    for (let attempt = 0; attempt < 2; attempt++) {
      const revision = readingRevision;
      const snapshot = await fetchSettle(true);
      if (revision !== readingRevision) continue;
      return snapshot?.ok && snapshot === settleData ? snapshot : null;
    }
    return null;
  }

  function changedReadingRoute(token) {
    return token !== routeToken || JSON.stringify(route) !== JSON.stringify(parseRoute(location.hash));
  }

  let settleTipHideTimer = 0;
  function cancelSettleTipHide() {
    if (settleTipHideTimer) {
      clearTimeout(settleTipHideTimer);
      timers.delete(settleTipHideTimer);
      settleTipHideTimer = 0;
    }
  }
  function scheduleSettleTipHide() {
    cancelSettleTipHide();
    settleTipHideTimer = later(220, () => {
      settleTipHideTimer = 0;
      hideSettleTip();
    });
  }
  function cancelSettleTipShow() {
    if (settleTipShowTimer) {
      clearTimeout(settleTipShowTimer);
      timers.delete(settleTipShowTimer);
      settleTipShowTimer = 0;
    }
  }
  function hideSettleTip() {
    cancelSettleTipShow();
    cancelSettleTipHide();
    if (settleTipEl) {
      settleTipEl.remove();
      settleTipEl = null;
    }
    settleTipOwner = null;
  }

  function settleStateLabel(info) {
    if (!info) return "";
    if (info.state === "needs") return needsPillText(info.n || 1);
    if (info.state === "read") return "Read first";
    if (info.state === "hold") return "Don't settle";
    if (info.state === "working") return info.workingKind === "waiting" ? "Waiting" : "Working";
    return "";
  }

  function makeBookSvg(cls = "") {
    return s("svg", { class: cls || undefined, viewBox: "0 0 14 14", fill: "none", stroke: "currentColor", "stroke-width": "1.6", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" }, [
      s("path", { d: "M2 3.2c1.8-.6 3.5-.4 5 .6 1.5-1 3.2-1.2 5-.6v7.6c-1.8-.6-3.5-.4-5 .6-1.5-1-3.2-1.2-5-.6V3.2Z" }),
      s("path", { d: "M7 3.8v7.6" }),
    ]);
  }
  function makeCheckSvg(cls = "") {
    return s("svg", { class: cls || undefined, viewBox: "0 0 12 12", fill: "none", stroke: "currentColor", "stroke-width": "1.9", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" }, [
      s("path", { d: "M2.5 6.3 5 8.8 9.5 3.6" }),
    ]);
  }
  function makeSettleGlyph(info) {
    if (info.state === "needs") return null;
    if (info.state === "read") return makeBookSvg();
    if (info.state === "hold") {
      return s("svg", { viewBox: "0 0 12 12", fill: "currentColor", "aria-hidden": "true" }, [
        s("rect", { x: "3", y: "2.5", width: "2.2", height: "7", rx: ".6" }),
        s("rect", { x: "6.8", y: "2.5", width: "2.2", height: "7", rx: ".6" }),
      ]);
    }
    if (info.state === "working") {
      if (info.workingKind === "waiting") {
        return s("svg", { viewBox: "0 0 12 12", fill: "none", stroke: "currentColor", "stroke-width": "1.5", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" }, [
          s("circle", { cx: "6", cy: "6", r: "4.4" }),
          s("path", { d: "M6 3.5v2.6l1.7 1.1" }),
        ]);
      }
      return s("svg", { viewBox: "0 0 12 12", fill: "none", stroke: "currentColor", "stroke-width": "1.6", "stroke-linecap": "round", "aria-hidden": "true" }, [
        s("path", { d: "M6 1.7a4.3 4.3 0 1 1-3.4 1.7" }),
      ]);
    }
    return null;
  }

  function hideReadErrorToast() {
    if (pendingErrTimer) {
      clearTimeout(pendingErrTimer);
      timers.delete(pendingErrTimer);
      pendingErrTimer = 0;
    }
    if (readErrorToast) {
      readErrorToast.remove();
      readErrorToast = null;
    }
  }

  function positionReadToast(el) {
    const side = D.querySelector('[data-slot="sidebar-content"], [data-slot="sidebar-inner"]');
    const sr = side?.getBoundingClientRect?.();
    if (sr && sr.width >= 140) {
      el.style.left = `${Math.max(6, Math.round(sr.left + 8))}px`;
      el.style.width = `${Math.round(sr.width - 16)}px`;
    } else {
      el.style.left = "8px";
      el.style.width = "264px";
    }
  }

  function showReadingError(msg) { showReadingNotice(msg, true); }

  function showReadingNotice(msg, error = false) {
    hideReadErrorToast();
    const el = h("div", { [OWN]: "read-toast", class: "t3x-read-toast", role: "status", "data-t3x-toast-err": error ? "1" : "0" },
      h("span", { class: "t3x-read-toast-txt", text: msg }),
    );
    D.body.append(el);
    positionReadToast(el);
    readErrorToast = el;
    pendingErrTimer = later(6000, () => {
      pendingErrTimer = 0;
      if (readErrorToast === el) hideReadErrorToast();
    });
  }

  function handleThreadAction(threadId, info) {
    if (disposed || !threadId) return;
    hideSettleTip();
    if (info?.state === "read" && info.replyId) {
      applyReadHold(threadId, "done", info.replyId || null);
    }
  }

  function handleHeaderReadClick() {
    if (disposed || !settings.settleStates || !isLocalThread() || !route.threadId) return;
    const tid = route.threadId;
    const info = settleData?.threads?.[tid] || null;
    if (info?.replyId && features.header.node?.querySelector(".t3x-read-hdr")?.dataset.replyId === info.replyId) handleThreadAction(tid, info);
  }

  function setReadingBusy(btn, tid) {
    const busy = savingReadHolds.get(tid)?.action === "done";
    if (busy) {
      btn.setAttribute("aria-busy", "true");
      btn.setAttribute("aria-disabled", "true");
      btn.setAttribute("aria-label", "Checking whether this thread can settle");
    } else {
      btn.removeAttribute("aria-busy");
      btn.removeAttribute("aria-disabled");
    }
  }

  function updateHeaderReadPill(btn) {
    if (!btn) return;
    const tid = settings.settleStates && isLocalThread() ? route.threadId : null;
    const info = tid ? settleData?.threads?.[tid] : null;
    let mode = "";
    let label = "";
    let title = "";
    let icon = null;
    if (tid && info?.state === "read" && info.replyId && !info.pinned && !info.isSubagent) {
      mode = "read";
      label = "Done & read";
      title = "Finish reading and settle when unblocked";
      icon = () => makeBookSvg();
    }
    if (!mode) {
      btn.hidden = true;
      btn.removeAttribute("data-t3x-hdr-mode");
      return;
    }
    btn.hidden = false;
    btn.dataset.replyId = info.replyId;
    btn.setAttribute("data-t3x-hdr-mode", mode);
    btn.setAttribute("aria-label", `${label}: ${title}`);
    btn.title = title;
    setReadingBusy(btn, tid);
    if (sig(btn, `${mode}|${label}`)) {
      btn.replaceChildren(icon(), h("span", { class: "t3x-read-hdr-lbl", text: label }));
    }
  }

  function captureSidebarScrollAnchor(excludeTid) {
    const scroller = D.querySelector('[data-slot="scroll-area-viewport"]') || D.querySelector('[data-slot="sidebar-content"]');
    if (!scroller) return null;
    const sr = scroller.getBoundingClientRect();
    const localEnv = lastState?.localEnvironmentId || null;
    for (const li of scroller.querySelectorAll("li[data-thread-item]")) {
      const item = parseThreadItem(li.getAttribute("data-thread-item"));
      const tid = item && (!localEnv || normId(item.env) === normId(localEnv)) ? item.threadId : null;
      if (tid === excludeTid) continue;
      const r = li.getBoundingClientRect();
      if (r.height > 0 && r.bottom > sr.top + 2 && r.top < sr.bottom) {
        return { scroller, li, topBefore: r.top };
      }
    }
    return null;
  }

  function restoreSidebarScrollAnchor(anchor) {
    if (!anchor || !anchor.li?.isConnected || !anchor.scroller?.isConnected) return;
    const r = anchor.li.getBoundingClientRect();
    if (r.height <= 0) return;
    const delta = r.top - anchor.topBefore;
    if (Math.abs(delta) >= 1) anchor.scroller.scrollTop += delta;
  }


  function showSettleTip(anchorEl, info, threadId = null) {
    if (!anchorEl || !info || !info.state || info.state === "none") return hideSettleTip();
    hideTimeHint();
    hideSettleTip();
    const label = settleStateLabel(info);
    const guardText = info.holdMode === "done" ? "Marked read"
      : info.onLeave ? "Settles on leaving" : "Stays open";
    const topics = info.state === "needs" && Array.isArray(info.topics) ? info.topics.slice(0, 5) : [];
    const tipGlyph = makeSettleGlyph(info);
    let actBtn = null;
    if (threadId && info.state === "read" && info.replyId && !info.pinned && !info.isSubagent && info.holdMode !== "keep") {
      actBtn = h("button", {
        type: "button",
        class: "t3x-st-act",
        "data-act": "keep",
        text: "Keep to read",
        title: "Protect from auto-settling until you finish reading",
        onclick: guarded("settle-tip-act", (e) => {
          e.preventDefault();
          e.stopPropagation();
          applyReadHold(threadId, "keep", info.replyId || null);
        }),
      });
    }
    const lm = threadId ? threadLastMsgInfo(threadId) : null;
    const lmText = lm ? fmtLastMsgTooltip(lm.at, lm.settledAt, false) : "";
    const tip = h("div", { [OWN]: "settle-tip", class: `t3x-needs-tip${actBtn ? " t3x-tip-interactive" : ""}`, role: actBtn ? "dialog" : "tooltip" },
      h("div", { style: "display:flex;align-items:center;margin-bottom:4px" },
        h("span", { class: `t3x-st-pill t3x-st-${info.state}` }, ...(tipGlyph ? [tipGlyph] : []), D.createTextNode(label)),
        h("span", { class: "t3x-st-tip-guard t3x-st-tip-lock", text: guardText }),
      ),
      topics.length
        ? topics.map((t, i) => h("div", { class: "t3x-needs-tip-row", text: /^\d+\.\s/.test(t) ? t : `${i + 1}. ${t}` }))
        : (info.reason ? h("div", { class: "t3x-needs-tip-row", style: "white-space:normal", text: info.reason }) : null),
      lmText ? h("div", { class: "t3x-lm-tip-when", text: lmText }) : null,
      actBtn ? h("div", { class: "t3x-st-tip-foot" }, actBtn) : null,
    );
    if (actBtn) {
      tip.addEventListener("mouseenter", cancelSettleTipHide);
      tip.addEventListener("mouseleave", scheduleSettleTipHide);
    }
    D.body.append(tip);
    const ar = anchorEl.getBoundingClientRect();
    const tr = tip.getBoundingClientRect();
    const vw = W.innerWidth || 1000;
    const vh = W.innerHeight || 800;
    const left = Math.max(8, Math.min(ar.left, vw - tr.width - 8));
    const top = ar.bottom + 6 + tr.height <= vh - 8 ? ar.bottom + 6 : Math.max(8, ar.top - tr.height - 6);
    tip.style.left = `${Math.round(left)}px`;
    tip.style.top = `${Math.round(top)}px`;
    settleTipEl = tip;
    settleTipOwner = anchorEl;
  }

  // Only the user's explicit Done gesture may invoke T3's manual action.
  // Validate every group member before the first click.
  function finishReading(replies, tid, replyId, token, start, prev, accepted, verifiedAt) {
    // Slow I/O before the final guard does not make that guard stale.
    // Reject a delayed response, abandoned gesture, or any navigation.
    const now = Date.now();
    if (changedReadingRoute(token) || now - start > 30000 || now - (verifiedAt ?? start) > 10000 ||
        replies[tid] !== replyId) return false;
    const view = readingView();
    if (view.has("unknown") || !settleData?.ok || !accepted?.manualDoneReady || accepted.groupBlocked ||
        accepted.replyId !== replyId || accepted.holdMode !== "done") return false;
    const drafts = new Set(view.getAll("draft"));
    const buttons = new Map();
    for (const li of D.querySelectorAll('li[data-thread-item], li:has([data-testid^="thread-row-"])')) {
      const id = extractRowThreadId(li, lastState?.localEnvironmentId);
      if (!id || !Object.hasOwn(replies,id)) continue;
      const btn = li.querySelector('button[aria-label="Settle thread"]');
      if (btn && !btn.disabled && btn.getAttribute("aria-disabled") !== "true") buttons.set(id,btn);
    }
    const members = Object.keys(replies);
    for (const id of members) {
      const current = settleData.threads[id];
      if (!buttons.has(id) || drafts.has(id) || savingReadHolds.has(id) || !current ||
          current.replyId !== replies[id] || current.pinned || current.n ||
          !["read","none"].includes(current.state)) return false;
      if (id === tid) {
        const unchanged = current.holdMode === prev?.holdMode && current.holdAt === prev?.holdAt;
        const saved = current.holdMode === "done" && current.holdAt === accepted.holdAt;
        if (!unchanged && !saved) return false;
      } else if (current.holdMode === "keep" || view.get("active") === id) return false;
    }
    for (const id of members) buttons.get(id).click();
    return true;
  }

  function checkNativeSettlement(replies, tid, holdAt, token, request) {
    // Keep both controls busy across the native click. Most settlements
    // appear in the first refresh. Allow a slower one time to finish.
    const clicked = Date.now();
    const ids = Object.keys(replies);
    for (const id of ids) savingReadHolds.set(id, request);
    const release = () => {
      for (const id of ids) {
        if (savingReadHolds.get(id) === request) savingReadHolds.delete(id);
      }
      if (!disposed) render();
    };
    const check = async final => {
      if (disposed) return;
      if (savingReadHolds.get(tid) !== request) return release();
      const snapshot = await confirmedReadingData();
      if (disposed) return;
      if (savingReadHolds.get(tid) !== request) return release();
      const fresh = snapshot && snapshot.at > clicked;
      const current = snapshot?.threads?.[tid];
      const stillOpen = ids.some(id => savingReadHolds.get(id) === request &&
        snapshot?.threads?.[id]?.replyId === replies[id]);
      if (fresh && !stillOpen) return release();
      if (!final) return later(Math.max(0, clicked + 1800 - Date.now()), () => check(true));
      release();
      if (changedReadingRoute(token)) return;
      if (!fresh) return showReadingError("Couldn't confirm settlement. Check the thread before retrying.");
      if (current && (current.holdAt !== holdAt || current.holdMode !== "done")) return;
      showReadingError("Marked read, but still open. Try Done again.");
    };
    later(350, () => check(false));
  }

  async function applyReadHold(threadId, action, replyId) {
    if (disposed || !threadId || !replyId) return;
    const pending = savingReadHolds.get(threadId);
    const afterLeave = action === "done" && pending?.action === "leave";
    if (pending && !afterLeave && (action !== "keep" || pending.action === "keep")) {
      if (action === "done" && pending.action === "keep") showReadingError("Saving Keep to read. Try Done after it saves.");
      return;
    }
    if (action !== "leave") hideReadErrorToast();
    if (action === "done") {
      const editor = route.threadId === threadId && D.querySelector('[data-testid="composer-editor"]');
      if (editor?.textContent?.trim() || hasUnsentDraft(lastState?.localEnvironmentId, threadId)) {
        showReadingError("Send or clear your draft first");
        return;
      }
    }
    hideSettleTip();
    let prev = settleData?.threads?.[threadId] ? { ...settleData.threads[threadId] } : null;
    // Only a confirmed save can label a reply as protected. This also
    // leaves Keep available for retry during a failed or stale refresh.
    const start = Date.now(), token = routeToken;
    const request = {action};
    savingReadHolds.set(threadId,request);
    if (action === "done") render();
    let result;
    try {
      // A click can arrive just as a departure is being checked. Take
      // ownership now, then check the reply again after that request ends.
      if (afterLeave && pending.post) await pending.post.catch(() => {});
      if (disposed || savingReadHolds.get(threadId) !== request) return;
      if (afterLeave || !settleData?.ok) {
        const snapshot = await confirmedReadingData();
        const current = snapshot?.threads?.[threadId];
        if (disposed || savingReadHolds.get(threadId) !== request) return;
        // A protective Keep follows this reply across navigation and a
        // missed Done receipt. A Done may never bypass a more recent Keep.
        const moved = action !== "keep" && changedReadingRoute(token);
        const superseded = action === "done" && current?.replyId === replyId &&
          current.holdAt !== prev?.holdAt && current.holdMode !== "done";
        if (!snapshot || moved || superseded || current?.replyId !== replyId || current?.state !== "read") {
          savingReadHolds.delete(threadId);
          render();
          if (afterLeave && snapshot && !current) return; // Already settled.
          if (action !== "leave") showReadingError(!snapshot
            ? "Couldn't check this thread. Try again in a moment."
            : moved ? "Switched threads before saving. Try Done again."
            : superseded ? "Reading status changed. Check Keep to read before trying again."
            : "Check the latest reply before trying again.");
          return;
        }
        prev = { ...current };
      }
      const qs = readingView();
      qs.set("thread",threadId);
      qs.set("action",action);
      if (replyId) qs.set("reply", replyId);
      if (action === "done") qs.set("expectedAt", String(prev?.holdAt || 0));
      request.post = fetch(`${BASE}read-hold?${qs}`, { cache: "no-store", keepalive: true });
      const r = await request.post;
      const body = await r.json();
      result = r.ok ? body : { error: body?.error };
    } catch {
      // Handle network errors and rejected saves identically below.
    }
    if (savingReadHolds.get(threadId) !== request) return;
    savingReadHolds.delete(threadId);
    if (disposed) return;
    const live = settleData?.threads?.[threadId];
    if (!live || live.replyId !== replyId) {
      render();
      if (live && action !== "leave") showReadingError("Thread changed. Check the latest reply.");
      return;
    }
    if (result?.ok && result.thread) {
      const anchor = action === "done" ? captureSidebarScrollAnchor(threadId) : null;
      if (action === "done" && result.manual) {
        const sent = finishReading(result.manual,threadId,replyId,token,start,prev,result.thread,result.verifiedAt);
        if (!sent) {
          // A saved Done still belongs to this reply. Preserve any newer
          // Keep/needs state and refresh before offering another attempt.
          if (live.holdAt === prev?.holdAt && live.state === "read") {
            live.holdAt = result.thread.holdAt;
            live.holdMode = result.thread.holdMode;
          }
          render();
          if (changedReadingRoute(token)) {
            // Never click across navigation. The exact saved decision can
            // still finish through T3's existing guarded background check.
            const snapshot = await confirmedReadingData();
            if (disposed || savingReadHolds.has(threadId)) return;
            const saved = snapshot?.threads?.[threadId];
            if (!snapshot) return showReadingError("Marked read. Couldn't confirm settlement.");
            if (!saved || saved.replyId !== replyId || saved.holdAt !== result.thread.holdAt) return;
            if (saved.holdMode === "done" && saved.autoSettleAllowed) {
              return showReadingNotice("Marked read. Waiting for automatic settlement.");
            }
            if (saved.holdMode === "done" && saved.groupBlocked) {
              return showReadingNotice("Marked read. Other threads in this group are still open.");
            }
          } else {
            fetchSettle(true);
          }
          showReadingError("Still open. Check the thread and try Done again.");
          return;
        }
        checkNativeSettlement(result.manual, threadId, result.thread.holdAt, token, request);
      }
      readingRevision++;
      settleData.threads[threadId] = result.thread;
      render();
      if (action === "done" && result.thread.groupBlocked) {
        showReadingNotice("Marked read. Other threads in this group are still open.");
      }
      restoreSidebarScrollAnchor(anchor);
    } else {
      render();
      if (action !== "leave") {
        switch (result?.error) {
          case "draft": showReadingError("Check for a draft or another window with this thread open."); break;
          case "changed": showReadingError("Thread changed. Check the latest reply."); break;
          case "superseded": showReadingError("Reading status changed. Check Keep to read before trying again."); break;
          case "missing": showReadingError("This thread is no longer in the open list."); break;
          case "deferred": showReadingError("Still open. Try Done again when the thread is ready."); break;
          case "busy":
          case "unavailable": showReadingError("Couldn't check this thread. Try again in a moment."); break;
          default: showReadingError("Couldn't save reading status");
        }
      }
      fetchSettle(true);
    }
  }

  function hasNativeWorkingIcon(row) {
    const slot = row?.querySelector?.('[class*="group/sidebar-status-slot"], span.relative.ml-auto');
    if (!slot) return false;
    const rest = slot.firstElementChild;
    if (!rest) return false;
    if (rest.querySelector("svg")) return true;
    return /^(?:waiting|working|preparing)\b/i.test((rest.textContent || "").trim());
  }

  function clearSettleRow(li, entry) {
    if (entry?.lane) entry.lane.remove();
    li.removeAttribute("data-t3x-settle");
    li.removeAttribute("data-t3x-settle-card");
    li.removeAttribute("data-t3x-settle-rail-only");
    li.style.removeProperty("--t3x-settle-base");
    li.style.removeProperty("--t3x-settle-pb");
    li.style.removeProperty("--t3x-settle-x");
    li.style.removeProperty("--t3x-settle-r");
    li.style.removeProperty("--t3x-settle-hover-r");
    li.style.removeProperty("--t3x-settle-top");
    li.style.removeProperty("--t3x-st-slot-min");
    if (settleTipOwner && (settleTipOwner === entry?.pill || settleTipOwner === entry?.lane)) hideSettleTip();
    settleNodes.delete(li);
  }

  function decorateSettle() {
    const keep = new Set();
    const threads = settings.settleStates && settleData?.threads && lastState?.localEnvironmentId ? settleData.threads : null;
    const localEnv = lastState?.localEnvironmentId || null;

    if (threads) {
      const lis = [...D.querySelectorAll("li[data-thread-item]")].slice(0, 600);
      const targets = [];
      for (const li of lis) {
        if (li.hasAttribute("data-t3x-needs")) continue; // Needs you owns the right-side indicator
        const row = li.querySelector(NEEDS_ROW_SEL);
        if (!row) continue;
        const parentShelf = row.getAttribute("data-sidebar-parent") || "";
        const sec = rowSection(li, row);
        if (SETTLE_SKIP_SHELVES.has(parentShelf) || sec === "working" || sec === "snoozed" || sec === "settled") continue;
        const item = parseThreadItem(li.getAttribute("data-thread-item"));
        let tid = null;
        if (item) {
          if (normId(item.env) !== normId(localEnv)) continue;
          tid = item.threadId;
        } else {
          const compactRow = li.querySelector('[data-testid^="thread-row-"]');
          tid = compactRow?.getAttribute("data-testid")?.slice("thread-row-".length) || null;
        }
        if (!tid) continue;
        const info = threads[tid];
        if (!info || !["read", "hold", "needs", "working"].includes(info.state)) continue;
        if (info.state === "needs" && !settings.needsYou) continue;
        targets.push({ li, row, threadId: tid, info });
      }

      const placed = [];
      for (const { li, row, threadId, info } of targets) {
        const railOnly = info.state === "working" && hasNativeWorkingIcon(row);
        if (li.getAttribute("data-t3x-settle") !== info.state) li.setAttribute("data-t3x-settle", info.state);
        li.toggleAttribute("data-t3x-settle-rail-only", railOnly);
        li.removeAttribute("data-t3x-settle-card");
        if (railOnly) {
          const prev = settleNodes.get(li);
          if (prev?.lane) {
            if (settleTipOwner && (settleTipOwner === prev.pill || settleTipOwner === prev.lane)) hideSettleTip();
            prev.lane.remove();
          }
          settleNodes.set(li, { lane: null, pill: null, threadId, sig: "rail-only" });
          keep.add(li);
          continue;
        }

        const wantsButton = info.state === "read" && Boolean(info.replyId) && !info.pinned && !info.isSubagent;
        let entry = settleNodes.get(li);
        if (!entry || !entry.lane || entry.isButton !== wantsButton) {
          if (entry?.lane) {
            if (settleTipOwner && (settleTipOwner === entry.pill || settleTipOwner === entry.lane)) hideSettleTip();
            entry.lane.remove();
          }
          const pillId = `t3x-st-${++settleSeq}`;
          const pill = wantsButton
            ? h("button", { type: "button", class: "t3x-st-pill", id: pillId })
            : h("span", { class: "t3x-st-pill", id: pillId, role: "img" });
          const lane = h("span", { [OWN]: "settle-lane" }, pill);

          pill.addEventListener("mouseenter", guarded("settle-hover", () => {
            cancelSettleTipHide();
            cancelSettleTipShow();
            const cur = settleNodes.get(li);
            const curInfo = cur && settleData?.threads?.[cur.threadId];
            if (!curInfo) return;
            if (curInfo.state === "read") {
              settleTipShowTimer = later(500, () => {
                settleTipShowTimer = 0;
                const live = settleNodes.get(li);
                const liveInfo = live && settleData?.threads?.[live.threadId];
                if (liveInfo && pill.isConnected) showSettleTip(pill, liveInfo, live.threadId);
              });
            } else {
              showSettleTip(pill, curInfo, cur.threadId);
            }
          }));
          pill.addEventListener("mouseleave", guarded("settle-leave", () => {
            cancelSettleTipShow();
            if (settleTipOwner === pill) scheduleSettleTipHide();
          }));
          pill.addEventListener("click", guarded("settle-pill-click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            hideSettleTip();
            const cur = settleNodes.get(li);
            const curInfo = cur && settleData?.threads?.[cur.threadId];
            if (cur?.isButton && curInfo?.state === "read" && curInfo.replyId && curInfo.replyId === cur.replyId) {
              handleThreadAction(cur.threadId, curInfo);
              return;
            }
            if (cur && curInfo?.state === "needs") {
              pendingNeedsScroll = {
                env: lastState?.localEnvironmentId || null,
                threadId: cur.threadId,
                replyId: curInfo.replyId || null,
                liEl: li,
                at: Date.now(),
                seenRoute: route?.kind === "thread" && route.threadId === cur.threadId,
              };
            }
            const liveRow = li.querySelector(NEEDS_ROW_SEL);
            if (liveRow) {
              forwardingNeedsClick = true;
              try { liveRow.click(); } finally { forwardingNeedsClick = false; }
            }
            if (curInfo?.state === "needs") later(120, tryScrollToNeedsRow);
          }));
          entry = { lane, pill, threadId, sig: "", isButton: wantsButton };
          settleNodes.set(li, entry);
        }
        entry.threadId = threadId;
        entry.replyId = info.replyId;
        if (entry.lane.parentElement !== li) li.append(entry.lane);

        const labelText = settleStateLabel(info);
        const countStr = info.state === "needs" ? String(info.n || 1) : "";
        const sigKey = `${info.state}|${info.workingKind || ""}|${countStr}|${labelText}|${info.reason || ""}|${info.replyId || ""}|${info.groupBlocked ? 1 : 0}`;
        const busy = savingReadHolds.get(threadId)?.action === "done";
        if (entry.sig !== sigKey || entry.pill.hasAttribute("aria-busy") !== busy) {
          entry.sig = sigKey;
          entry.pill.className = `t3x-st-pill t3x-st-${info.state}`;
          if (info.state === "needs") {
            entry.pill.replaceChildren(D.createTextNode(countStr));
            entry.pill.setAttribute("aria-label", `${labelText}${info.reason ? `: ${info.reason}` : ""}`);
          } else if (info.state === "read") {
            entry.pill.replaceChildren(makeBookSvg("t3x-ic-book"), makeCheckSvg("t3x-ic-check"));
            entry.pill.removeAttribute("aria-pressed");
            entry.pill.setAttribute("aria-label", wantsButton
              ? `Read first: click to mark done & read${info.reason ? ` (${info.reason})` : ""}`
              : labelText);
            setReadingBusy(entry.pill, threadId);
          } else {
            const glyph = makeSettleGlyph(info);
            entry.pill.replaceChildren(...(glyph ? [glyph] : []));
            entry.pill.setAttribute("aria-label", `${labelText}${info.reason ? `: ${info.reason}` : ""}`);
          }
        }
        placed.push({ li, row, stationary: wantsButton });
        keep.add(li);
      }

      const posWrites = [];
      for (const { li, row, stationary } of placed) {
        const pos = measureRightGlyphPos(li, row, stationary);
        if (pos) posWrites.push([li, pos, stationary]);
      }
      for (const [li, pos, stationary] of posWrites) {
        const rPx = `${pos.restRight}px`;
        const hrPx = `${pos.hoverRight}px`;
        const tPx = `${pos.top}px`;
        if (li.style.getPropertyValue("--t3x-settle-r") !== rPx) li.style.setProperty("--t3x-settle-r", rPx);
        if (li.style.getPropertyValue("--t3x-settle-hover-r") !== hrPx) li.style.setProperty("--t3x-settle-hover-r", hrPx);
        if (li.style.getPropertyValue("--t3x-settle-top") !== tPx) li.style.setProperty("--t3x-settle-top", tPx);
        if (stationary && pos.slotMin > 0) {
          const minPx = `${pos.slotMin}px`;
          if (li.style.getPropertyValue("--t3x-st-slot-min") !== minPx) li.style.setProperty("--t3x-st-slot-min", minPx);
        } else if (li.style.getPropertyValue("--t3x-st-slot-min")) {
          li.style.removeProperty("--t3x-st-slot-min");
        }
      }
    }

    for (const [li, entry] of [...settleNodes.entries()]) {
      if (!keep.has(li)) clearSettleRow(li, entry);
    }
  }

  // Rule 6: keyboard :focus-visible on the row itself shows the tooltip; Escape hides it only when open
  listen(D, "focusin", (e) => {
    const t = e.target;
    if (!(t instanceof Element) || !t.matches(NEEDS_ROW_SEL)) return;
    const li = t.closest("li[data-thread-item]");
    const entry = li ? needsNodes.get(li) : null;
    if (!entry) return;
    let focusVis = false;
    try { focusVis = t.matches(":focus-visible"); } catch {}
    if (!focusVis) return;
    const info = needsData?.threads?.[entry.threadId];
    if (info) showNeedsTip(t, info, entry.threadId);
  });
  listen(D, "focusout", (e) => {
    if (needsTipOwner && (e.target === needsTipOwner || (e.target instanceof Element && needsTipOwner.contains?.(e.target)))) {
      hideNeedsTip();
    }
  });
  listen(D, "keydown", (e) => {
    if (e.key === "Escape" && (needsTipEl || settleTipEl)) {
      e.preventDefault();
      e.stopPropagation();
      hideNeedsTip();
      hideSettleTip();
    }
    // Rule 7: opening a header carrying a Needs you pill via Enter or Space triggers scroll-to-first-counted-thread
    if (e.key === "Enter" || e.key === " ") {
      if (pendingNeedsScroll && e.target instanceof Element && e.target.closest(`${NEEDS_ROW_SEL}, li[data-thread-item]`) && !e.target.closest('[data-t3x="needs"]')) {
        if (!isSamePendingNeedsRow(e.target)) pendingNeedsScroll = null;
      }
      const btn = e.target?.closest?.("[data-t3x-needs-hdr]");
      if (btn?._t3xNeedsHdr?.targetIds?.size) {
        pendingHeaderReveal = { ...btn._t3xNeedsHdr, at: Date.now(), loadsLeft: 5, lastLoadAt: 0 };
        later(120, tryRevealFromHeader);
      }
    }
  }, true);
  listen(D, "click", (e) => {
    if (pendingNeedsScroll && e.target instanceof Element && e.target.closest(`${NEEDS_ROW_SEL}, li[data-thread-item]`) && !e.target.closest('[data-t3x="needs"]')) {
      if (!isSamePendingNeedsRow(e.target)) pendingNeedsScroll = null;
    }
    const btn = e.target?.closest?.("[data-t3x-needs-hdr]");
    if (btn?._t3xNeedsHdr?.targetIds?.size) {
      pendingHeaderReveal = { ...btn._t3xNeedsHdr, at: Date.now(), loadsLeft: 5, lastLoadAt: 0 };
      later(120, tryRevealFromHeader);
    }
  }, true);
  listen(D, "wheel", () => { pendingHeaderReveal = null; pendingNeedsScroll = null; }, { passive: true });
  listen(D, "touchstart", () => { pendingHeaderReveal = null; pendingNeedsScroll = null; }, { passive: true });

  function styleForLane(node) {
    const view = node && node.ownerDocument && node.ownerDocument.defaultView;
    if (!view || typeof view.getComputedStyle !== "function") return null;
    const cs = view.getComputedStyle(node);
    const root = view.getComputedStyle(node.ownerDocument.documentElement);
    const padL = parseFloat(cs.paddingLeft) || 0;
    const padR = parseFloat(cs.paddingRight) || 0;
    const containerName = cs.containerName || (typeof cs.getPropertyValue === "function" ? cs.getPropertyValue("container-name") : "");
    return { containerName, contentWidth: node.clientWidth - padL - padR, rem: parseFloat(root.fontSize) };
  }
  const laneWatchers = new WeakMap();
  let madeResizePending = false;
  function syncMadeHost() {
    madeSession.threadIdOf = () => (route && route.kind === "thread" ? route.threadId : null);
    madeSession.newestId = hostNewestId(D);
    madeSession.laneWide = (el) => laneIsWide(el, styleForLane);
  }
  function rerunMade() {
    if (madeResizePending || disposed || paused) return;
    madeResizePending = true;
    const kick = () => {
      madeResizePending = false;
      if (disposed || paused) return;
      try {
        syncMadeHost();
        madePass(D, settings.footerMade, madeSession);
        enhanceMadeLists(D, { group: settings.footerMadeGroup, ownAttr: OWN });
      } catch (e) {
        noteError("footer", e);
      }
    };
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(kick);
    else kick();
  }
  function watchMadeLanes(root) {
    if (typeof ResizeObserver !== "function") return;
    for (const [lane, off] of watchedLanes) {
      if (lane.isConnected) continue;
      off();
      watchedLanes.delete(lane);
      laneWatchers.delete(lane);
      const at = cleanups.indexOf(off);
      if (at >= 0) cleanups.splice(at, 1);
    }
    let folds;
    try {
      folds = root.querySelectorAll(FOOTER_MADE);
    } catch {
      return;
    }
    for (const fold of folds) {
      let node = fold;
      for (let hops = 0; node && node.nodeType === 1 && hops < 40; hops++) {
        const named = styleForLane(node);
        const name = named && named.containerName || "";
        if (String(name).split(/\s+/).includes("t3x-lane")) {
          if (!laneWatchers.has(node)) {
            const ro = new ResizeObserver(() => rerunMade());
            ro.observe(node);
            laneWatchers.set(node, ro);
            const off = () => ro.disconnect();
            cleanups.push(off);
            watchedLanes.set(node, off);
          }
          break;
        }
        node = node.parentElement;
      }
    }
  }
  const watchedLanes = new Map();
  let macToken = 0;
  function syncMacApp() {
    const token = ++macToken;
    readMacPlatform(W.desktopBridge).then((platform) => {
      if (disposed || token !== macToken) return;
      if (macAppOn(platform)) D.documentElement.setAttribute("data-t3x-mac-app", "");
      else D.documentElement.removeAttribute("data-t3x-mac-app");
    }, () => {});
  }

  // ---------- Floating browser mini-viewer overlay & ⌥-click handler ----------
  let floatSeq = 0;
  let floatHideTimer = 0;
  let floatBtn = null;
  let floatActive = null; // { target, madeEl, row, anchor }
  let activeFloatCancel = null;
  let floatQueue = Promise.resolve();
  let cachedMiniStores = null;
  function cancelPendingFloat() {
    floatSeq++;
    const fn = activeFloatCancel;
    activeFloatCancel = null;
    if (fn) {
      try { fn(); } catch {}
    }
  }
  async function getMiniPlayerStores() {
    if (cachedMiniStores?.miniPlayerStore) return cachedMiniStores;
    const found = await findMiniPlayerStores({ doc: D, baseHref: location.href });
    if (found.miniPlayerStore) cachedMiniStores = found;
    return found;
  }
  function hideMadeFloat() {
    clearTimeout(floatHideTimer);
    floatHideTimer = 0;
    if (floatActive?.row) floatActive.row.classList.remove("t3x-made-hover");
    floatActive = null;
    if (floatBtn) floatBtn.hidden = true;
  }
  function scheduleHideMadeFloat() {
    clearTimeout(floatHideTimer);
    floatHideTimer = setTimeout(guarded("made-float-hide", () => {
      floatHideTimer = 0;
      if (floatBtn && floatBtn.matches(":hover")) return;
      hideMadeFloat();
    }), 140);
  }
  function waitForBrowserSurface(surfaceStore, threadRef, tabId, seq, expectedEpoch) {
    if (!isBrowserSurfaceStore(surfaceStore) || disposed || seq !== floatSeq) return Promise.resolve(false);
    return new Promise((resolve) => {
      let done = false;
      let t = 0;
      let raf1 = 0;
      let raf2 = 0;
      let unsub = null;
      const finish = (ok) => {
        if (done) return;
        done = true;
        if (activeFloatCancel === cancel) activeFloatCancel = null;
        if (t) { clearTimeout(t); timers.delete(t); t = 0; }
        if (raf1 && typeof cancelAnimationFrame === "function") { cancelAnimationFrame(raf1); raf1 = 0; }
        if (raf2 && typeof cancelAnimationFrame === "function") { cancelAnimationFrame(raf2); raf2 = 0; }
        if (typeof unsub === "function") { try { unsub(); } catch {} unsub = null; }
        resolve(ok);
      };
      const cancel = () => finish(false);
      activeFloatCancel = cancel;
      const isReady = () => hasMeasuredBrowserSurface(surfaceStore, threadRef, tabId, expectedEpoch);
      const scheduleFinish = () => {
        if (done || raf1 || raf2) return;
        if (typeof requestAnimationFrame !== "function") return finish(isReady());
        raf1 = requestAnimationFrame(() => {
          raf1 = 0;
          if (done || disposed || seq !== floatSeq) return finish(false);
          if (!isReady()) return; // measurement vanished before raf1 — stay subscribed until re-measured or deadline
          raf2 = requestAnimationFrame(() => {
            raf2 = 0;
            if (done || disposed || seq !== floatSeq) return finish(false);
            if (isReady()) finish(true);
            // measurement vanished between raf1 and raf2 — stay subscribed until re-measured or deadline
          });
        });
      };
      // Always arm subscription + deadline timer on BOTH already-measured and pending paths so a
      // throttled background rAF can never hang floatQueue and an unmeasured timeout fails closed.
      try {
        unsub = surfaceStore.subscribe(() => {
          if (done || disposed || seq !== floatSeq) return finish(false);
          if (isReady()) scheduleFinish();
        });
      } catch {
        return finish(false);
      }
      t = setTimeout(() => finish(!disposed && seq === floatSeq && isReady()), 800);
      timers.add(t);
      if (isReady()) scheduleFinish();
    });
  }
  function openInFloatingMiniViewer(target) {
    if (!target || typeof target.open !== "function" || disposed) return Promise.resolve(false);
    cancelPendingFloat();
    const seq = floatSeq;
    const run = async () => {
      if (disposed || seq !== floatSeq) return false;
      if (target.kind === "media-lightbox") {
        try { await target.open(); } catch {}
        return !disposed && seq === floatSeq;
      }
      const threadRef = target.threadRef;
      if (!threadRef) return false;
      const preFloatSnap = new Set(listPreviewPanelFloatActions(D, threadRef, null, reactFiber).map((m) => (m.tabId ? `tab:${m.tabId}` : m.btn)));
      let res;
      try {
        res = await target.open();
      } catch {
        return false;
      }
      if (disposed || seq !== floatSeq) return false;
      if (res && res._tag === "Failure") return false;
      const isOk = Boolean(res && res._tag === "Success");

      // 1. Discover T3's live Zustand stores (same-origin real ESM singletons) and resolve tabId.
      //    Note: T3's openFileInPreview returns Exit.map(res, () => openBrowser(...)) -> { _tag: "Success", value: undefined },
      //    having synchronously recorded activeSurfaceId: "browser:<tabId>" in rightPanelStore.
      const stores = await getMiniPlayerStores();
      if (disposed || seq !== floatSeq) return false;
      const tabId = (isOk && typeof res.value?.tabId === "string" && res.value.tabId)
        || (res && typeof res.tabId === "string" && res.tabId)
        || (isOk ? activeBrowserTabIdFromRightPanel(stores.rightPanelStore, threadRef) : null);

      // Store-first Float path: wait briefly for docked PreviewPanel's browserSurfaceStore rect+content measurement
      // so Nightly's mini-player inherits the tall docked panel aspect ratio instead of falling back to 1280x800,
      // then open previewMiniPlayerStore and close rightPanelStore.
      if (tabId && isMiniPlayerStore(stores.miniPlayerStore)) {
        if (!isAlreadyFloatingTab(stores.miniPlayerStore, threadRef, tabId) && isBrowserSurfaceStore(stores.browserSurfaceStore)) {
          const ready = await waitForBrowserSurface(stores.browserSurfaceStore, threadRef, tabId, seq);
          if (!ready || disposed || seq !== floatSeq) return false;
        }
        if (tryFloatViaStores(stores, threadRef, tabId)) return true;
      }

      // 2. Fallback: committed-DOM PreviewPanel toolbar button bound to exact threadRef (+ exact tabId when known,
      //    or unique newly-committed preview on Nightly { _tag: "Success", value: undefined } when stores are absent).
      if (!tabId && !isOk) return false;
      const tryFloat = () => {
        if (disposed || seq !== floatSeq) return false;
        const found = findPreviewPanelFloatAction(D, threadRef, tabId, reactFiber, preFloatSnap);
        if (!found) return false;
        if (found.alreadyFloating) return true;
        if (found.disabled) return false;
        try { found.invoke(); } catch { return false; }
        return true;
      };
      if (tryFloat()) return true;
      return await new Promise((resolve) => {
        let done = false;
        let raf = 0;
        let t = 0;
        const finish = (ok) => {
          if (done) return;
          done = true;
          if (activeFloatCancel === cancel) activeFloatCancel = null;
          if (t) { clearTimeout(t); timers.delete(t); t = 0; }
          if (raf && typeof cancelAnimationFrame === "function") { cancelAnimationFrame(raf); raf = 0; }
          mo.disconnect();
          resolve(ok);
        };
        const cancel = () => finish(false);
        activeFloatCancel = cancel;
        const mo = new MutationObserver(() => {
          if (disposed || seq !== floatSeq) return finish(false);
          if (tryFloat()) finish(true);
        });
        if (D.body) mo.observe(D.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["disabled", "aria-label", "aria-pressed"] });
        t = setTimeout(() => finish(!disposed && seq === floatSeq && tryFloat()), 1200);
        timers.add(t);
        const tick = () => {
          raf = 0;
          if (done || disposed || seq !== floatSeq) return finish(false);
          if (tryFloat()) return finish(true);
          if (typeof requestAnimationFrame === "function") raf = requestAnimationFrame(tick);
        };
        if (typeof requestAnimationFrame === "function") raf = requestAnimationFrame(tick);
      });
    };
    const p = floatQueue.catch(() => false).then(run);
    floatQueue = p.catch(() => false);
    return p;
  }
  function showMadeFloatFor(anchor, madeEl) {
    if (disposed || settings.footerMadePreview !== "hover-alt") return hideMadeFloat();
    const target = resolvePreviewTarget(anchor, reactFiber, location.href);
    if (!target) return hideMadeFloat();
    clearTimeout(floatHideTimer);
    floatHideTimer = 0;
    if (!floatBtn || !floatBtn.isConnected) {
      floatBtn = h("button", {
        type: "button",
        [OWN]: "made-float",
        class: "t3x-made-float",
        title: "Open in floating mini-viewer · ⌥-click",
        "aria-label": "Open in floating mini-viewer",
        "aria-keyshortcuts": "Alt+Enter",
        hidden: true,
        onpointerenter: () => { clearTimeout(floatHideTimer); floatHideTimer = 0; },
        onpointerleave: () => scheduleHideMadeFloat(),
        onclick: (e) => {
          e.preventDefault();
          e.stopPropagation();
          const cur = floatActive;
          if (!cur) return;
          const restoreFocus = D.activeElement === floatBtn && cur.anchor?.isConnected ? cur.anchor : null;
          if (cur.madeEl && e.isTrusted) holdMadeFromEl(cur.madeEl, madeSession);
          hideMadeFloat();
          if (restoreFocus) { try { restoreFocus.focus(); } catch {} }
          openInFloatingMiniViewer(cur.target);
        },
      }, "⧉ Float");
      D.body.append(floatBtn);
    }
    const prevRow = floatActive?.row;
    const row = madeEl ? anchor.closest("tr") : null;
    if (prevRow && prevRow !== row) prevRow.classList.remove("t3x-made-hover");
    floatActive = { target, madeEl, row, anchor };
    floatBtn.textContent = target.kind === "media-lightbox" ? "⧉ View" : "⧉ Float";
    floatBtn.hidden = false;
    const btnW = floatBtn.offsetWidth || 56, btnH = floatBtn.offsetHeight || 20;
    let pos;
    if (row && madeEl && row.querySelector('[itemprop~="made-pill"]')) {
      row.classList.add("t3x-made-hover");
      const cell = row.querySelector(":is(th, td):nth-child(2)");
      const col3 = row.querySelector(":is(th, td):nth-child(3)");
      const when = col3 ? col3.querySelector('[itemprop="made-when"]') : null;
      const tbl = row.closest("table");
      let prevWhenRect = null;
      if (tbl) {
        const rows = [...tbl.querySelectorAll("thead > tr, tbody > tr")].filter((r) => !r.classList.contains("t3x-made-day"));
        const idx = rows.indexOf(row);
        const prevWhen = idx > 0 ? rows[idx - 1].querySelector('[itemprop="made-when"]') : null;
        if (prevWhen) prevWhenRect = prevWhen.getBoundingClientRect();
      }
      const primary = cell ? (cell.querySelector(":scope > a") || anchor) : anchor;
      const next = primary.nextElementSibling;
      const tailEl = next && (next.getAttribute("itemprop") || "").split(/\s+/).includes("made-tailnet") ? next : primary;
      let lastRect;
      try {
        const range = D.createRange();
        range.selectNodeContents(tailEl);
        const rects = range.getClientRects();
        lastRect = rects[rects.length - 1] || tailEl.getBoundingClientRect();
      } catch {
        lastRect = tailEl.getBoundingClientRect();
      }
      const extraRight = tailEl === primary && primary.hasAttribute("data-t3x-tailnet") ? 50 : 0;
      const wide = laneIsWide(madeEl, styleForLane);
      const narrow = wide === false || row.getBoundingClientRect().width < 480;
      pos = computeFloatPos(
        row.getBoundingClientRect(),
        (cell || row).getBoundingClientRect(),
        (col3 || row).getBoundingClientRect(),
        when ? when.getBoundingClientRect() : null,
        lastRect, btnW, btnH, narrow, extraRight, innerWidth, innerHeight, prevWhenRect,
      );
    } else {
      const r = anchor.getBoundingClientRect();
      pos = {
        left: Math.round(Math.max(4, Math.min(r.right + 6, innerWidth - btnW - 4))),
        top: Math.round(Math.max(4, Math.min(r.top + (r.height - btnH) / 2, innerHeight - btnH - 4))),
      };
    }
    floatBtn.style.left = `${pos.left}px`;
    floatBtn.style.top = `${pos.top}px`;
  }
  function findHoverTarget(targetEl) {
    if (!targetEl || targetEl.nodeType !== 1) return null;
    if (floatBtn && (targetEl === floatBtn || floatBtn.contains(targetEl))) return "keep";
    const madeEl = targetEl.closest ? targetEl.closest(FOOTER_MADE) : null;
    if (madeEl) {
      const tr = targetEl.closest("tr");
      if (!tr || tr.classList.contains("t3x-made-day")) return null;
      const a = targetEl.closest("a[href]") || tr.querySelector(":is(th, td):nth-child(2) > a[href]") || tr.querySelector('[itemprop="made-desc"] a[href]');
      return a ? { anchor: a, madeEl } : null;
    }
    if (settings.footerMadePreviewAll) {
      const a = targetEl.closest ? targetEl.closest(".chat-markdown a[href]") : null;
      if (a) return { anchor: a, madeEl: null };
    }
    return null;
  }
  listen(D, "pointerover", (e) => {
    if (disposed || settings.footerMadePreview !== "hover-alt") return;
    const hit = findHoverTarget(e.target);
    if (hit === "keep") return;
    if (!hit) { if (floatActive) scheduleHideMadeFloat(); return; }
    showMadeFloatFor(hit.anchor, hit.madeEl);
  });
  listen(D, "focusin", (e) => {
    if (disposed || settings.footerMadePreview !== "hover-alt") return;
    const hit = findHoverTarget(e.target);
    if (hit === "keep") return;
    if (!hit) { hideMadeFloat(); return; }
    showMadeFloatFor(hit.anchor, hit.madeEl);
  });
  listen(D, "scroll", () => { if (floatActive) hideMadeFloat(); }, true);
  listen(W, "resize", () => { if (floatActive) hideMadeFloat(); });
  // Capture-phase ⌥-click and Direct-click interception (blocks Chromium Alt-download and Electron openExternal)
  listen(D, "click", (e) => {
    if (disposed || settings.footerMadePreview === "off") return;
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return;
    const a = e.target && e.target.closest ? e.target.closest(".chat-markdown a[href]") : null;
    if (!a) return;
    const madeEl = a.closest(FOOTER_MADE);
    if (!madeEl && !settings.footerMadePreviewAll) return;
    if (madeEl && madeSummary(madeEl)?.contains(a)) return;
    const isAlt = Boolean(e.altKey);
    const isDirect = !isAlt && settings.footerMadePreview === "direct";
    if (!isAlt && !isDirect) return;
    const target = resolvePreviewTarget(a, reactFiber, location.href);
    if (!target) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (madeEl && e.isTrusted) holdMadeFromEl(madeEl, madeSession);
    hideMadeFloat();
    openInFloatingMiniViewer(target);
  }, true);
  function nextFocusableAfter(anchor) {
    const sel = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
    const all = [...D.querySelectorAll(sel)].filter((el) => el !== floatBtn && !el.hidden && el.offsetParent !== null);
    const idx = all.indexOf(anchor);
    return idx >= 0 && idx + 1 < all.length ? all[idx + 1] : null;
  }
  listen(D, "keydown", (e) => {
    if (disposed) return;
    if (e.key === "Escape" && floatActive) {
      const back = D.activeElement === floatBtn && floatActive.anchor?.isConnected ? floatActive.anchor : null;
      hideMadeFloat();
      if (back) { try { back.focus(); } catch {} }
      return;
    }
    // Natural Tab-order bridge to/from the shared body-level Float button (without mutating React DOM).
    if (e.key === "Tab" && !e.altKey && !e.ctrlKey && !e.metaKey && floatBtn && !floatBtn.hidden && floatActive?.anchor?.isConnected) {
      if (!e.shiftKey && e.target === floatActive.anchor) {
        e.preventDefault();
        floatBtn.focus();
        return;
      }
      if (e.target === floatBtn) {
        if (e.shiftKey) {
          e.preventDefault();
          floatActive.anchor.focus();
          return;
        }
        const next = nextFocusableAfter(floatActive.anchor);
        if (next) {
          e.preventDefault();
          hideMadeFloat();
          next.focus();
          return;
        }
      }
    }
    if (settings.footerMadePreview === "off" || !e.altKey || e.key !== "Enter") return;
    const a = e.target && e.target.closest ? e.target.closest(".chat-markdown a[href]") : null;
    if (!a) return;
    const madeEl = a.closest(FOOTER_MADE);
    if (!madeEl && !settings.footerMadePreviewAll) return;
    if (madeEl && madeSummary(madeEl)?.contains(a)) return;
    const target = resolvePreviewTarget(a, reactFiber, location.href);
    if (!target) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (madeEl && e.isTrusted) holdMadeFromEl(madeEl, madeSession);
    hideMadeFloat();
    openInFloatingMiniViewer(target);
  }, true);
  cleanups.push(() => { cancelPendingFloat(); cachedMiniStores = null; hideMadeFloat(); });

  const ORDER = ["panel", "bars", "header", "composer", "older"];
  const insertCounts = {};
  let hadFooterLists = false;
  function ensure(opts) {
    if (paused || disposed) return;
    try {
      // Run one cleanup pass when the last old footer leaves the document.
      const hasLists = Boolean(D.querySelector('[itemprop~="settle-yes"], [itemprop~="settle-no"]'));
      if (hasLists || hadFooterLists || watchedLanes.size) {
        footerPass(D, settings.footerTeam, footerSeen);
        syncMadeHost();
        madePass(D, settings.footerMade, madeSession);
        enhanceMadeLists(D, { group: settings.footerMadeGroup, ownAttr: OWN });
        markFooterMixedSubs(D);
        watchMadeLanes(D);
      }
      hadFooterLists = hasLists;
    } catch (e) {
      noteError("footer", e);
    }
    const now = Date.now();
    const all = currentViews(now), vs = glanceLabs(all, settings.claudeAg);
    for (const name of ORDER) {
      const f = features[name];
      try {
        if (!f.on()) {
          f.node?.remove();
          status[name] = "off";
          continue;
        }
        const { el, why } = f.find();
        status[name] = why;
        if (!el) {
          if (f.node?.isConnected && !f.node.closest("[inert]")) f.node.remove();
          continue;
        }
        f.node ??= f.build();
        if (f.node.parentElement !== el) {
          // Re-inserting is cheap, but if T3 keeps removing it, stop rather than fight.
          const n = (insertCounts[name] = (insertCounts[name] ?? 0) + 1);
          if (n > 120) {
            status[name] = "unstable";
            continue;
          }
          f.mount(el, f.node);
        }
        f.update(f.node, vs, now, all);
      } catch (e) {
        status[name] = "error";
        noteError(name, e);
      }
    }
    try {
      syncShelfLimits(opts);
    } catch (e) {
      noteError("shelves", e);
    }
    syncGroupPreviews();
    try {
      syncResultGroups();
    } catch (e) {
      noteError("resultGroups", e);
    }
    try {
      decorateLastMsg();
    } catch (e) {
      noteError("lastMsg", e);
    }
    try {
      decorateNeeds();
    } catch (e) {
      noteError("needs", e);
    }
    try {
      decorateSettle();
    } catch (e) {
      noteError("settle", e);
    }
    try {
      decorateBurn();
    } catch (e) {
      noteError("burn", e);
    }
    try {
      decorateTitles();
    } catch (e) {
      noteError("titles", e);
    }
    try {
      decorateGaps();
    } catch (e) {
      noteError("gaps", e);
    }
    try {
      syncFitSections(opts);
    } catch (e) {
      noteError("fit", e);
    }
  }
  every(60e3, () => {
    for (const k of Object.keys(insertCounts)) insertCounts[k] = Math.max(0, insertCounts[k] - 60);
  });

  function render(opts) {
    if (paused || disposed) return;
    ensure(opts);
    checkUI();
    if (pop?.kind === "usage" || pop?.kind === "chain") fillPopover();
  }

  // ---------- handover ----------

  function composerEditor() {
    const { el } = single('[data-testid="composer-editor"]');
    const ed = el?.editor;
    return ed && !ed.isDestroyed && ed.isEditable && ed.commands && typeof ed.chain === "function" ? ed : null;
  }

  /** Adds the request after whatever is already in the composer, as one undoable step. Never sends. */
  function insertRequest(ed, text) {
    const before = ed.getText();
    const end = ed.state.doc.content.size;
    let ok;
    if (!before.trim()) ok = ed.chain().focus("end").insertContent(text).run();
    else if (ed.schema?.nodes?.paragraph) ok = ed.chain().insertContentAt(end, { type: "paragraph", content: [{ type: "text", text }] }).focus("end").run();
    else ok = ed.chain().focus("end").insertContent(` ${text}`).run();
    const after = ed.getText();
    if (ok && after.includes(text) && after.startsWith(before.trimEnd())) return true;
    if (ok && after !== before) ed.commands.undo?.(); // something odd happened: put the draft back
    return false;
  }

  function toast(anchor, text) {
    const t = h("div", { [OWN]: "toast", class: "t3x-toast", role: "status", text });
    D.body.append(t);
    const r = anchor.getBoundingClientRect();
    t.style.left = `${Math.max(8, Math.min(r.left, innerWidth - t.offsetWidth - 8))}px`;
    t.style.bottom = `${innerHeight - r.top + 8}px`;
    later(2600, () => t.remove());
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  }

  function prepareHandover(btn) {
    checkRoute(); // re-check the route and locality at the moment of the click
    const why = handoverBlocker();
    if (why) {
      btn.setAttribute("aria-disabled", "true");
      btn.title = why;
      toast(btn, why);
      return;
    }
    const ed = composerEditor();
    if (ed && insertRequest(ed, HANDOVER_REQUEST)) {
      toast(btn, "Added to your message. Read it, then press Enter to send.");
      return;
    }
    const build = () => [
      h("header", { class: "t3x-pop-head" }, h("strong", { text: "Couldn't add it to the composer" })),
      h("p", { text: "Your message was left exactly as it was. Copy the request and paste it yourself:" }),
      h("blockquote", { class: "t3x-quote", text: HANDOVER_REQUEST }),
      h("button", { type: "button", class: "t3x-btn", onclick: async (e) => { e.currentTarget.textContent = (await copyText(HANDOVER_REQUEST)) ? "Copied" : "Copy failed"; } }, "Copy handover request"),
    ];
    build.label = "Handover request";
    openPopover(btn, "handover", build);
  }

  function openChain(btn) {
    const build = () => {
      const c = lastState?.handover?.chain;
      if (!c) return [h("div", { class: "t3x-muted", text: "No handover chain for this thread." })];
      const when = (at) => (at ? new Date(at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "—");
      return [
        h("header", { class: "t3x-pop-head" }, h("strong", { text: chainLabel(c) }), h("span", { class: "t3x-muted", text: `chain ${c.short}` })),
        c.title ? h("div", { class: "t3x-line", text: c.title }) : null,
        h("div", { class: "t3x-muted", text: `This thread is ${c.position} of ${c.length}${c.current ? " (the current one)" : ""}.` }),
        c.history.length
          ? h("ol", { class: "t3x-history" }, c.history.map((x) => h("li", {}, h("span", { class: "t3x-muted", text: when(x.at) }), ` ${x.from} → ${x.to}`)))
          : h("div", { class: "t3x-muted", text: "No handovers yet: this thread has a living handoff file." }),
        c.file ? h("code", { class: "t3x-path", text: c.file }) : null,
        c.file ? h("button", { type: "button", class: "t3x-btn", onclick: async (e) => { e.currentTarget.textContent = (await copyText(c.file)) ? "Copied" : "Copy failed"; } }, "Copy file path") : null,
      ];
    };
    build.label = "Handover chain";
    openPopover(btn, "chain", build, { width: 320 });
  }

  // ---------- fonts: three roles, each its own face alias ----------
  // "T3X Heading", "T3X Body" and "T3X Main" are FontFaces made from the chosen family, with the role's size as
  // size-adjust (no font-size or font-size-adjust in the CSS, so nothing is scaled twice) and a
  // unicode-range without the digits 0-9, so numbers stay in T3's own font. Only the chosen
  // families and demanded picker names are fetched from the allowlist; macOS uses local().

  const DIGITLESS = "U+0-2F, U+3A-10FFFF";
  const ROLE = {
    head: { key: "fontHead", alias: "T3X Heading", attr: "data-t3x-fh" },
    body: { key: "fontBody", alias: "T3X Body", attr: "data-t3x-fb" },
    main: { key: "fontMain", alias: "T3X Main", attr: "data-t3x-fm" },
    prompts: { key: "fontPrompts", alias: "T3X Prompts", attr: "data-t3x-fprompts" },
    composer: { key: "fontComposer", alias: "T3X Composer", attr: "data-t3x-fc" },
    quotes: { key: "fontQuotes", alias: "T3X Quotes", attr: "data-t3x-fq" },
    interface: { key: "fontInterface", alias: "T3X Interface", attr: "data-t3x-fi" },
    plans: { key: "fontPlans", alias: "T3X Plans", attr: "data-t3x-fp" },
    questions: { key: "fontQuestions", alias: "T3X Questions", attr: "data-t3x-fquestions" },
    reasoning: { key: "fontReasoning", alias: "T3X Reasoning", attr: "data-t3x-fr" },
    viz: { key: "fontViz", alias: "T3X Viz", attr: "data-t3x-fv" },
    footer: { key: "fontFooter", alias: "T3X Footer", attr: "data-t3x-ffooter" },
    tables: { key: "fontTables", alias: "T3X Tables", attr: "data-t3x-ftables" },
    links: { key: "fontLinks", alias: "T3X Links", attr: "data-t3x-flinks" },
    paths: { key: "fontPaths", alias: "T3X Paths", attr: "data-t3x-fpaths" },
    threadtitles: { key: "fontThreadtitles", alias: "T3X Thread titles", attr: "data-t3x-fthreadtitles" },
    tooltips: { key: "fontTooltips", alias: "T3X Tooltips", attr: "data-t3x-ftooltips" },
    usage: { key: "fontUsage", alias: "T3X Usage", attr: "data-t3x-fusage" },
    sidebar: { key: "fontSidebar", alias: "T3X Sidebar", attr: "data-t3x-fsidebar" },
  };
  let catalog = null;
  let catalogP = null;
  let catalogLoadedOnce = false;
  const rowCard = { timer: 0, el: null, pending: null, btn: null, tip: null }; // the ✦ "Your fonts" row's About card (S3′); btn's tooltip while held back (11C)
  function loadCatalog() {
    if (catalog) return Promise.resolve(catalog);
    catalogP ??= fetch(`${BASE}font-catalog`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((c) => {
        const upgraded = catalogLoadedOnce;
        catalog = normalizeCatalog(c);
        catalogLoadedOnce = true;
        fontWorkspace?.hover?.end(); // a replaced catalog cancels the hover card's timers
        rowCardHide();
        if (upgraded && !disposed) applyFonts();
        if (pop?.kind === "panel") fillPopover();
        syncFontWorkspace();
        return catalog;
      })
      .catch(() => {
        catalogP = null;
        return null;
      });
    return catalogP;
  }
  // "About this font" records: fetched once the catalog is in, used only when their listVersion equals the
  // catalog's. A records list newer than this page's catalog means the catalog is old: it reloads once.
  // Missing, failed or mismatched: no records, so no cards and no panels (T3's own fonts need none).
  let aboutRecords = null, aboutP = null, aboutUpgraded = false, aboutFailedAt = -Infinity, aboutStatus = "idle"; // idle, loading, ready, failed
  function loadAbout() {
    if (aboutRecords) return Promise.resolve(aboutRecords);
    if (!aboutP && performance.now() - aboutFailedAt < 60_000) return Promise.resolve(null);
    if (!aboutP) aboutStatus = "loading";
    aboutP ??= loadCatalog()
      .then((cat) => (cat ? fetch(`${BASE}font-about`, { cache: "no-store" }) : Promise.reject(new Error("no catalog"))))
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((a) => {
        const v = Number.isInteger(a?.listVersion) ? a.listVersion : null;
        if (v !== null && v !== catalog?.listVersion && !aboutUpgraded) {
          aboutUpgraded = true;
          catalog = null;
          catalogP = null;
          aboutP = null;
          return loadAbout();
        }
        const ok = v !== null && v === catalog?.listVersion && a.records && typeof a.records === "object" && !Array.isArray(a.records);
        aboutRecords = new Map(ok ? Object.entries(a.records).filter(([, r]) => r && typeof r === "object") : []);
        aboutStatus = ok ? "ready" : "failed";
        if (!disposed) {
          syncFontWorkspace();
          fontWorkspace?.hover?.render();
        }
        return aboutRecords;
      })
      .catch(() => {
        aboutP = null;
        aboutFailedAt = performance.now();
        aboutStatus = "failed";
        if (!disposed) syncFontWorkspace();
        return null;
      });
    return aboutP;
  }
  const nativeCache = new Map();
  function nativeAvailable(name) {
    if (nativeCache.has(name)) return nativeCache.get(name);
    const c = D.createElement("canvas").getContext("2d");
    const sample = "Handwriting mmmWWW iii";
    const ok = ["monospace", "serif"].some((base) => {
      c.font = `32px ${base}`;
      const a = c.measureText(sample).width;
      c.font = `32px "${name}", ${base}`;
      return Math.abs(c.measureText(sample).width - a) > 0.5;
    });
    nativeCache.set(name, ok);
    return ok;
  }
  const fontBuffers = new Map(); // shared file bytes; role loads never wait on the preview queue
  async function fontSource(f) {
    if (f.source === "google" && f.file) {
      if (!fontBuffers.has(f.file)) {
        fontBuffers.set(f.file, fetch(`${BASE}fonts/${encodeURIComponent(f.file)}`, { cache: "force-cache" })
          .then((x) => x.ok ? x.arrayBuffer() : Promise.reject(new Error(String(x.status))))
          .catch((e) => { fontBuffers.delete(f.file); throw e; }));
      }
      return (await fontBuffers.get(f.file)).slice(0); // FontFace may detach its input
    }
    if (Array.isArray(f.local) && nativeAvailable(f.name)) return f.local.map((n) => `local("${String(n).replace(/["\\]/g, "")}")`).join(", ");
    return null;
  }
  const nameFaces = new Map(); // one stable alias per catalog family, shared by every picker
  /** A name face the panel, the menu card or a ✦ row card waited for has loaded or failed: redraw them once
   *  (FontFace.load() on a face outside document.fonts fires no loadingdone). */
  const nameFaceWaiters = new Set();
  let nameFaceTimer = 0;
  function nameFaceSettled(name) {
    if (!nameFaceWaiters.delete(name) || nameFaceTimer) return;
    nameFaceTimer = setTimeout(guarded("font-face-ready", () => {
      nameFaceTimer = 0;
      if (disposed) return;
      syncFontWorkspace();
      fontWorkspace?.hover?.render();
      const p = rowCard.pending;
      if (p && p.btn.matches(":hover")) showRowCard(p.id, p.btn);
    }), 0);
  }
  const nameAlias = (name) => `T3X Pick ${name}`;
  const nameStyle = (name) => `font-family:${t3Font(name)?.css ?? `"${nameAlias(name)}",var(--font-sans)`}`;
  let nameGeneration = 0, nameActive = 0;
  const nameQueue = [];
  function closeFontPreviews() {
    nameGeneration++;
    nameQueue.length = 0;
    for (const entry of nameFaces.values()) if (entry.face) D.fonts.delete(entry.face);
    nameFaces.clear();
  }
  function queueFontName(name, priority = false) {
    if (disposed || (pop?.kind !== "panel" && (typeof fontWorkspace === "undefined" || !fontWorkspace))) return;
    const f = catalog?.find((x) => x.name === name);
    if (!f || f.source === "t3" || (f.source === "mac" && !nativeAvailable(name))) return;
    let entry = nameFaces.get(name);
    if (!entry) {
      entry = { f, generation: nameGeneration, state: "queued", face: null };
      nameFaces.set(name, entry);
      nameQueue.push(entry);
    }
    if (priority && entry.state === "queued") {
      nameQueue.splice(nameQueue.indexOf(entry), 1);
      nameQueue.unshift(entry);
    }
    pumpFontNames();
  }
  function pumpFontNames() {
    while (!disposed && nameActive < 4 && nameQueue.length) {
      const entry = nameQueue.shift();
      if (entry.generation !== nameGeneration) continue;
      entry.state = "loading";
      nameActive++;
      (async () => {
        const src = await fontSource(entry.f);
        if (disposed || entry.generation !== nameGeneration) return;
        if (!src) throw new Error("no font source");
        const face = new FontFace(nameAlias(entry.f.name), src, { weight: "1 1000" });
        await face.load();
        if (disposed || entry.generation !== nameGeneration) return;
        D.fonts.add(face);
        entry.face = face;
        entry.state = "loaded";
        nameFaceSettled(entry.f.name);
      })().catch(() => { entry.state = "failed"; nameFaceSettled(entry.f.name); }).finally(() => {
        nameActive--;
        pumpFontNames();
      });
    }
  }
  function activePick(role) {
    const stored = settings[ROLE[role].key];
    if (role === "body" || typeof effectiveFontPick !== "function") return stored;
    return effectiveFontPick(settings, role);
  }
  function warmSelectedNames() {
    for (const role of Object.keys(ROLE)) {
      if (role === "body") continue;
      const pick = activePick(role);
      if (pick && pick.family && pick.family !== "off") queueFontName(pick.family, true);
    }
  }
  function warmMenuNames(select) {
    queueFontName(select.value, true);
    for (const option of select.options) queueFontName(option.value);
  }

  const roleFaces = Object.fromEntries(Object.keys(ROLE).map(k => [k, null])); // { key, face }
  const roleTokens = Object.fromEntries(Object.keys(ROLE).map(k => [k, 0]));
  /** Removes an area's letter face from the document. */
  function dropRoleFaces(role) {
    const cur = roleFaces[role];
    if (cur) D.fonts.delete(cur.face);
    roleFaces[role] = null;
  }
  /** An area set to one of T3's own fonts loads no face: its CSS falls back to this variable instead
   *  (written into the owned #t3x-dyn style as --t3x-base-<attr>). */
  const roleBases = {};
  function setRoleBase(role, css) {
    const key = ROLE[role].attr.slice("data-t3x-".length);
    if ((roleBases[key] ?? null) === (css ?? null)) return;
    if (css) roleBases[key] = css;
    else delete roleBases[key];
    if (typeof writeDyn === "function") writeDyn();
  }
  const sizeOf = (f, pick) => pick.size ?? (sizePct(f?.size) ?? 100);
  const defaultSizeOf = (f) => sizePct(f?.size) ?? 100;
  // "Default" on a size goes both ways. The size it left is kept here per area until T3 reloads (never saved),
  // so it outlives closing the panel; a new font, − or +, or "Use for similar" drops it.
  const sizeBack = new Map(); // area id -> { family, size }
  /** The size Default would go back to for this area: only while the area still follows that font's default. */
  function sizeBackFor(id) {
    const pick = settings[ROLE[id]?.key], back = sizeBack.get(id);
    return back && back.family === pick?.family && pick.size === null ? back.size : null;
  }
  /** Default, both ways: to the font's own default size (stored as "follow the default"), or back to the size it left. */
  function toggleDefaultSize(id) {
    const r = ROLE[id], pick = r && settings[r.key], f = catalog?.find((x) => x.name === pick?.family);
    if (!f || f.source === "t3") return;
    const n = sizeOf(f, pick), back = sizeBackFor(id);
    if (n !== defaultSizeOf(f)) { sizeBack.set(id, { family: pick.family, size: n }); change({ [r.key]: { family: pick.family, size: null } }); }
    else if (back !== null) { sizeBack.delete(id); change({ [r.key]: { family: pick.family, size: back } }); }
  }
  /** A remembered size lasts only while its area keeps that font at "follow the default" (what Default stores).
   *  Any other state ends it for good, however it came about: a new font, following another area even for a
   *  moment, or a size set by − or +, here or in another T3 window. Runs on every settings change. */
  function pruneSizeBack() {
    for (const [id, back] of sizeBack) {
      const pick = settings[ROLE[id]?.key];
      if (settings.fontSources?.[id] !== "own" || pick?.family !== back.family || pick.size !== null) sizeBack.delete(id);
    }
  }

  /** Errors are handled here, with the same token and disposal checks as success, so a late
   *  failure can never switch off a newer choice or a newer copy of the add-ons. */
  async function applyRole(role) {
    const token = ++roleTokens[role];
    if (role === "viz") beginVisualization(activePick("viz"));
    try {
      await applyRoleNow(role, token);
    } catch {
      if (!disposed && token === roleTokens[role]) {
        dropRoleFaces(role);
        D.documentElement.removeAttribute(ROLE[role].attr);
        if (role === "viz") publishVisualization(null);
      }
    } finally {
      if (!disposed && typeof syncFontWorkspace === "function") syncFontWorkspace();
      // the ✦ panel's font names switch to their face once it loads
      if (!disposed && typeof pop === "object" && pop?.kind === "panel" && typeof fillPopover === "function" && !(typeof fontSelectOpen === "function" && fontSelectOpen())) {
        if (typeof panelPointerDown === "boolean" && panelPointerDown) {
          if (typeof panelRebuildPending === "boolean") panelRebuildPending = true;
        } else if (!(typeof panelRebuildPending === "boolean" && panelRebuildPending)) {
          fillPopover();
        }
      }
    }
  }
  async function applyRoleNow(role, token) {
    const r = ROLE[role];
    const pick = activePick(role);
    const drop = () => {
      dropRoleFaces(role);
      setRoleBase(role, null);
      D.documentElement.removeAttribute(r.attr);
      if (role === "viz") publishVisualization(null);
    };
    if (pick.family === "off") return drop();
    const cat = await loadCatalog();
    if (disposed || token !== roleTokens[role]) return;
    const f = cat?.find((x) => x.name === pick.family);
    if (!f || (f.source === "t3" && role === "viz")) return drop();
    if (f.source === "t3") {
      dropRoleFaces(role);
      setRoleBase(role, f.css);
      D.documentElement.setAttribute(r.attr, "");
      return;
    }
    setRoleBase(role, null);
    const size = sizeOf(f, pick);
    const key = `${f.name}|${size}`;
    if (roleFaces[role]?.key === key) {
      D.documentElement.setAttribute(r.attr, "");
      if (role === "viz" && !vizWire?.face) await prepareVisualization(f, size, token);
      return;
    }
    const src = await fontSource(f);
    if (disposed || token !== roleTokens[role]) return;
    if (!src) return drop();
    const face = new FontFace(r.alias, src, { unicodeRange: DIGITLESS, sizeAdjust: `${size}%`, weight: "1 1000" });
    await face.load();
    if (disposed || token !== roleTokens[role]) return;
    dropRoleFaces(role);
    D.fonts.add(face);
    roleFaces[role] = { key, face };
    D.documentElement.setAttribute(r.attr, "");
    if (role === "viz") await prepareVisualization(f, size, token);
  }
  function applyFonts() {
    // applyRole handles its own failures (token- and disposal-checked); nothing late acts here.
    for (const role of Object.keys(ROLE)) if (role !== "body") applyRole(role).catch(() => {});
  }

  // Host-owned pushes only. Opaque child frames cannot request fonts or choose URLs.
  let vizWire = null, vizSelection = "", vizListening = false, vizEmbedNode = null;
  function nextVizEpoch() {
    const previous = Number.isSafeInteger(W.__t3xVizEpoch) ? W.__t3xVizEpoch : Date.now() * 1000;
    W.__t3xVizEpoch = previous + 1;
    return W.__t3xVizEpoch;
  }
  const isVizFrame = (frame) => frame?.matches?.('iframe[data-t3x-native-html="1"][sandbox="allow-scripts allow-forms"]') && !frame.closest('[data-mcp-app-fullscreen]');
  function pushVisualization(frame) {
    if (!isVizFrame(frame)) return;
    const face = vizWire?.face;
    const copy = face ? { size: face.size, source: face.source.type === "bytes" ? { type: "bytes", buf: face.source.buf.slice(0) } : { type: "local", names: [...face.source.names] } } : null;
    frame.contentWindow?.postMessage({ jsonrpc: "2.0", method: "t3x/notifications/font-faces", params: { v: 1, epoch: vizWire?.epoch ?? nextVizEpoch(), face: copy } }, "*", copy?.source.type === "bytes" ? [copy.source.buf] : []);
  }
  function onVizFrameLoad(event) {
    if (!disposed && isVizFrame(event.target)) try { pushVisualization(event.target); } catch {}
  }
  function publishVisualization(payload) {
    if (!payload && vizWire?.face === null) return;
    const epoch = nextVizEpoch();
    vizWire = { epoch, face: payload?.face ?? null };
    const root = D.documentElement;
    root.setAttribute("data-t3x-viz-epoch", String(epoch));
    if (!payload) root.removeAttribute("data-t3x-fv");
    vizEmbedNode?.remove();
    vizEmbedNode = null;
    if (payload?.base64) {
      // Only our clone serializer reads this inert metadata; native SVG stays untouched.
      if (!D.getElementById("t3x-pele-embed")) {
        vizEmbedNode = D.createElement("script");
        vizEmbedNode.type = "application/json";
        vizEmbedNode.id = "t3x-pele-embed";
        vizEmbedNode.setAttribute("data-t3x", "viz-embed");
        vizEmbedNode.textContent = JSON.stringify({v: 1, epoch, size: payload.face.size, base64: payload.base64});
        D.head.append(vizEmbedNode);
      }
    }
    for (const frame of D.querySelectorAll('iframe[data-t3x-native-html="1"]')) try { pushVisualization(frame); } catch {}
    D.dispatchEvent(new CustomEvent("t3x-pele-font", {detail: {epoch}}));
  }
  function beginVisualization(pick) {
    if (!vizListening) { D.addEventListener("load", onVizFrameLoad, true); vizListening = true; }
    const signature = JSON.stringify(pick);
    if (signature !== vizSelection) { vizSelection = signature; publishVisualization(null); }
  }
  async function prepareVisualization(f, size, token) {
    const source = await fontSource(f);
    if (disposed || token !== roleTokens.viz) return;
    let face, base64;
    if (source instanceof ArrayBuffer) {
      const bytes = new Uint8Array(source);
      if (bytes.length < 4 || bytes.length > 2_000_000 || String.fromCharCode(...bytes.subarray(0,4)) !== "wOF2") throw Error("Not a supported visualization font");
      let binary = "";
      for (let i = 0; i < bytes.length; i += 32768) binary += String.fromCharCode(...bytes.subarray(i, i+32768));
      base64 = btoa(binary);
      face = {size, source:{type:"bytes",buf:source}};
    } else if (Array.isArray(f.local) && nativeAvailable(f.name)) {
      face = {size, source:{type:"local",names:[...f.local]}};
    } else throw Error("Visualization font unavailable");
    if (disposed || token !== roleTokens.viz) return;
    publishVisualization({face,base64});
  }
  function teardownVisualization() {
    if (vizListening) D.removeEventListener("load", onVizFrameLoad, true);
    vizListening = false;
    if (vizWire) publishVisualization(null);
    vizWire = null;
    vizEmbedNode?.remove();
    vizEmbedNode = null;
    D.documentElement.removeAttribute("data-t3x-viz-epoch");
  }

  // ---------- add-ons panel ----------

  let panelPointerDown = false, panelPointerTarget = null, panelRebuildPending = false;
  listen(D, "pointerdown", (e) => {
    if (pop?.kind === "panel" && e.target?.closest?.(".t3x-pop") && !e.target.closest(".t3x-shelf-input")) {
      panelPointerDown = true;
      panelPointerTarget = e.target;
    }
  }, true);
  function flushPanelRebuild() {
    if (!panelRebuildPending) return;
    // A blur can save the number just before its unit menu opens. Keep the
    // select mounted until a choice or blur, and let any button click land.
    later(0, () => {
      if (disposed || !panelRebuildPending || panelPointerDown) return;
      if (D.activeElement?.matches(".t3x-shelf-set select") || panelTimeMenuOpen()) return;
      panelRebuildPending = false;
      if (pop?.kind === "panel" && !fontSelectOpen()) fillPopover();
    });
  }
  function panelTimeMenuOpen() {
    try { return !!pop?.el.querySelector(".t3x-shelf-set select:open"); } catch { return false; }
  }
  const finishPanelPointer = () => {
    if (!panelPointerDown) return;
    panelPointerDown = false;
    panelPointerTarget = null;
    flushPanelRebuild();
  };
  listen(W, "pointerup", finishPanelPointer, true);
  listen(W, "pointercancel", finishPanelPointer, true);

  function applyShelfRule(shelf, nextRule, focusTarget, { deferFill = false, preferForward = false, allowOpen = true } = {}) {
    const cfg = SECTION_LIMITS[shelf];
    const prevRule = settings[cfg.key];
    const normalized = normalizeShelfRule({ ...nextRule, autoCap: false }, null, null, shelf);
    const changed = !shelfRuleEqual(prevRule, normalized);
    const patch = { [cfg.key]: normalized };
    if (changed && allowOpen) {
      if (RESULT_GROUP_IDS.includes(shelf)) patch.resultGroupOpen = { ...settings.resultGroupOpen, [shelf]: true };
      if (shelf === "older") patch.olderOpen = true;
      if (shelf === "working" && !findShelfToggle("working") && !rgWorkingOpen) setWorkingFallbackOpen(true);
    }
    panelRebuildPending = false;
    change(patch, { deferFill, focusOverride: focusTarget, preferForward });
    if (changed && allowOpen) {
      const beforeFocus = D.activeElement;
      const opened = openShelfIfCollapsed(shelf);
      if (opened) {
        if (focusTarget) restorePanelFocus(focusTarget, preferForward);
        else if (beforeFocus && beforeFocus.isConnected && D.activeElement !== beforeFocus && !beforeFocus.closest?.(".t3x-pop")) {
          beforeFocus.focus?.({ preventScroll: true });
        }
      }
    }
  }
  function commitShelfInput(shelf, input, fromEnter, blurEvent) {
    if (disposed || suppressShelfCommit || input.dataset.t3xCommitted || !input.isConnected) return;
    const cfg = SECTION_LIMITS[shelf];
    const cur = settings[cfg.key];
    if (!cur || !SHELF_UNITS.includes(cur.unit)) return;
    const rel = blurEvent?.relatedTarget;
    // Reset defaults discards any unsaved draft and never auto-opens a closed shelf.
    if (!fromEnter && (panelPointerTarget?.closest?.('[data-focus="reset"]') || rel?.closest?.('[data-focus="reset"]'))) {
      input.value = String(cur.value);
      return;
    }
    const parsed = parseShelfInput(input.value, shelf, cur.unit);
    const confirmDefault = cur.autoCap && (fromEnter || input.dataset.edited);
    if (parsed === null || (parsed === cur.value && !confirmDefault)) {
      input.value = String(cur.value);
      return;
    }
    input.dataset.t3xCommitted = "1";
    const nextRule = { ...cur, value: parsed, last: { ...cur.last, [cur.unit]: parsed } };
    // If the user edited the field and clicked a different unit chip for this same shelf,
    // save the draft under the previous unit's memory without triggering a premature rebuild or open;
    // the chip's click handler immediately switches to the new unit and opens the shelf if needed.
    const chipEl = !fromEnter ? panelPointerTarget?.closest?.(`[data-focus^="shelf-unit-${shelf}-"]`) : null;
    const clickedOtherUnit = Boolean(chipEl && chipEl.getAttribute("data-focus") !== `shelf-unit-${shelf}-${cur.unit}`);
    if (clickedOtherUnit) {
      applyShelfRule(shelf, nextRule, null, { deferFill: true, allowOpen: false });
      return;
    }
    const tabFocusKey = !fromEnter && rel?.closest?.(".t3x-pop") ? rel.getAttribute("data-focus") : null;
    const focusTarget = fromEnter ? `shelf-input-${shelf}` : (panelPointerDown ? null : tabFocusKey);
    applyShelfRule(shelf, nextRule, focusTarget, {
      deferFill: !fromEnter && (panelPointerDown || tabFocusKey === "shelf-time-" + shelf),
      preferForward: !fromEnter && Boolean(tabFocusKey),
    });
  }
  function shelfLimitRow(shelf, label) {
    const cfg = SECTION_LIMITS[shelf];
    const rule = settings[cfg.key];
    const isAll = !SHELF_UNITS.includes(rule.unit);
    const activeUnit = isAll ? rule.lastUnit : rule.unit;
    const uCfg = cfg.units[activeUnit];
    const shown = isAll ? rule.last[activeUnit] : rule.value;
    const input = h("input", {
      type: "text",
      inputmode: "numeric",
      class: "t3x-shelf-input",
      value: String(shown),
      disabled: isAll ? true : null,
      "data-focus": `shelf-input-${shelf}`,
      "aria-label": `${label} (${uCfg.min} to ${uCfg.max} ${activeUnit})`,
      onkeydown: (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          commitShelfInput(shelf, input, true, null);
        } else if (e.key === "Escape") {
          const live = settings[cfg.key];
          delete input.dataset.edited;
          input.value = String(!SHELF_UNITS.includes(live.unit) ? live.last[live.lastUnit] : live.value);
        }
      },
      oninput: () => { input.dataset.edited = "1"; },
      onblur: (e) => commitShelfInput(shelf, input, false, e),
    });
    const isNative = Boolean(SHELF_LIMITS[shelf]);
    const eventLabel = shelf === "snoozed" ? "Wake time" : "Settled time";
    const modes = [
      ["auto", "Auto"], ["rows", "Rows"], ["message", "Last message"],
      ...(isNative ? [["event", eventLabel]] : []), ["all", "All"],
    ];
    const picked = isShelfTimeRule(rule) ? (isNative && !rule.clock ? "event" : "message") : rule.unit;
    return h("div", { class: "t3x-set t3x-shelf-set", "data-shelf-setting": shelf },
      h("div", { class: "t3x-chips t3x-shelf-units", role: "group", "aria-label": label + " limit" },
        modes.map(([mode, caption]) => {
          const time = mode === "message" || mode === "event";
          const key = (time ? "shelf-clock-" + shelf + "-" : "shelf-unit-" + shelf + "-") + mode;
          return h("button", {
            type: "button", class: "t3x-chipbtn t3x-shelf-unit", "data-focus": key,
            "aria-pressed": String(picked === mode),
            onclick: () => {
              const cur = settings[cfg.key];
              const lastUnit = SHELF_UNITS.includes(cur.unit) ? cur.unit : cur.lastUnit;
              const unit = time ? (lastUnit === "rows" ? "hours" : lastUnit) : mode;
              const value = cur.last[SHELF_UNITS.includes(unit) ? unit : lastUnit];
              applyShelfRule(shelf, { ...cur, clock: time ? mode : cur.clock, unit, value, lastUnit }, key);
            },
          }, caption);
        })),
      h("div", { class: "t3x-shelf-summary", "data-shelf-summary": shelf, text: shelfRuleSummary(shelf, rule, shelfLiveCount[shelf]) }),
      !isAll ? h("div", { class: "t3x-stepper t3x-shelf-stepper" },
        h("button", {
          type: "button",
          class: "t3x-btn t3x-step",
          "data-focus": `shelf-minus-${shelf}`,
          "aria-label": `Decrease ${cfg.label.toLowerCase()} limit`,
          disabled: isAll || shown <= uCfg.min ? true : null,
          onclick: () => {
            const cur = settings[cfg.key];
            if (!SHELF_UNITS.includes(cur.unit)) return;
            const uc = cfg.units[cur.unit];
            const nextVal = Math.max(uc.min, cur.value - 1);
            applyShelfRule(shelf, { ...cur, value: nextVal, last: { ...cur.last, [cur.unit]: nextVal } }, `shelf-minus-${shelf}`);
          },
        }, "\u2212"),
        input,
        h("button", {
          type: "button",
          class: "t3x-btn t3x-step",
          "data-focus": `shelf-plus-${shelf}`,
          "aria-label": `Increase ${cfg.label.toLowerCase()} limit`,
          disabled: isAll || shown >= uCfg.max ? true : null,
          onclick: () => {
            const cur = settings[cfg.key];
            if (!SHELF_UNITS.includes(cur.unit)) return;
            const uc = cfg.units[cur.unit];
            const nextVal = Math.min(uc.max, cur.value + 1);
            applyShelfRule(shelf, { ...cur, value: nextVal, last: { ...cur.last, [cur.unit]: nextVal } }, `shelf-plus-${shelf}`);
          },
        }, "+"),
        isShelfTimeRule(rule) ? h("select", {
          class: "t3x-so-limit", "aria-label": label + " time unit", "data-focus": "shelf-time-" + shelf,
          onblur: flushPanelRebuild,
          onchange: (e) => {
            const cur = settings[cfg.key], unit = e.currentTarget.value;
            applyShelfRule(shelf, { ...cur, unit, value: cur.last[unit] }, "shelf-time-" + shelf);
          },
        }, ["min", "hours", "days"].map((unit) => h("option", { value: unit, selected: rule.unit === unit,
          text: unit === "min" ? "minutes" : unit }))) : h("span", { text: shelfUnitLabel("rows", shown) })
      ) : null);
  }

  function sw(label, key, note, disabled = false) {
    const on = settings[key];
    return h("div", { class: "t3x-set" },
      h("button", { type: "button", role: "switch", disabled, "aria-checked": String(on), class: "t3x-switch", "data-focus": `sw-${key}`, onclick: () => change({ [key]: !settings[key] }) },
        h("span", { class: "t3x-knob", "aria-hidden": "true" }), h("span", { class: "t3x-set-label", text: label })),
      note ? h("div", { class: "t3x-note", text: note }) : null);
  }
  function radio(group, value, current, label, onPick, extra) {
    return h("button", { type: "button", role: "radio", "aria-checked": String(value === current), class: "t3x-radio", "data-focus": `r-${group}-${value}`, onclick: () => onPick(value) },
      h("span", { class: "t3x-dot", "aria-hidden": "true" }), h("span", { class: "t3x-set-label", text: label }), extra ?? null);
  }
  function chip(label, key) {
    return h("button", { type: "button", class: "t3x-chipbtn", "aria-pressed": String(settings[key]), "data-focus": `chip-${key}`, onclick: () => change({ [key]: !settings[key] }) }, label);
  }
  const where = (name, ok) => {
    const st = status[name];
    if (st === "missing") return "Not on this screen right now (or not found in this build).";
    if (st === "ambiguous") return "Skipped: more than one place matched on this screen.";
    if (st === "unstable" || st === "error") return "Paused: T3 kept replacing its spot.";
    return ok ?? null;
  };
  // One viewport-bounded settings surface; navigation is deliberately not persisted as settings.
  const FONT_AREAS = [
    {id:"prompts",group:"Your text",label:"Your sent prompts",scope:"Messages you have already sent. The message composer has its own font.",sample:"Can you explain this with a small example? 123"},
    {id:"composer",group:"Your text",label:"Message composer",scope:"The message you type before sending. Sent prompts are a separate area.",sample:"Write your next message here 123",targets:[["composer","Composer text"]]},
    {id:"main",group:"Assistant replies",label:"Replies",scope:"Ordinary assistant reply prose. Headings, quotes, tables, links, file paths, reasoning, plans, questions and the footer have their own choices.",sample:"Here is the explanation, with a small example. 123",targets:[["replies","Reply prose"]]},
    {id:"head",group:"Assistant replies",label:"Reply headings, project & add-on labels",scope:"Reply headings h1–h6, project headings and add-on labels, selected below. Headings inside quotes, reasoning, plans and questions follow those areas.",sample:"A clearer plan for the next step 123",targets:[["headings","Headings in replies"],["projects","Project headings"],["pills","Add-on labels"]]},
    {id:"quotes",group:"Assistant replies",label:"Quotes in replies",scope:"Quoted passages and their headings inside replies.",sample:"“Keep the explanation close to the example.” 123",targets:[["quotes","Quotes in replies"]]},
    {id:"tables",group:"Assistant replies",label:"Tables in replies",scope:"Text in ordinary assistant tables. The reply footer and its team list use Reply footer instead.",sample:"Step     Owner     Time\nReview   Sol       10 min"},
    {id:"links",group:"Assistant replies",label:"Links in replies",scope:"Ordinary text links in assistant replies. Recognized file links use File paths. Buttons and other controls keep T3’s font.",sample:"Read the supporting source 123"},
    {id:"paths",group:"Assistant replies",label:"File paths",scope:"Recognized file links, workspace breadcrumbs and context-chip text. This takes precedence over Links; code blocks keep T3’s technical font.",sample:"src/components/FontSettings.tsx 123"},
    {id:"reasoning",group:"Assistant replies",label:"Expanded reasoning",scope:"Expanded reasoning prose and its headings. Collapsed work rows and tool output stay native.",sample:"First, consider what changes when the input grows. 123"},
    {id:"plans",group:"Assistant replies",label:"Proposed plans",scope:"Proposed plan prose and its headings. Plan controls stay native.",sample:"Review the example, then check the result. 123"},
    {id:"questions",group:"Assistant replies",label:"Questions & saved answers",scope:"Question text, its option labels and descriptions, and saved-answer prose. The card header, number shortcuts and input controls stay native.",sample:"Which result would be most useful to you? 123"},
    {id:"viz",group:"Assistant replies",label:"Visualizations & diagrams",scope:"Compatible native HTML visualizations and diagrams when the native bridge is active. Authored styles, images, canvas, math and foreign app cards may keep their own fonts. Expanded diagrams use bundled faces; Mac faces use a fresh layout in T3’s font.",sample:"Input → Process → Result 123"},
    {id:"footer",group:"Assistant replies",label:"Reply footer",scope:"The recognized verdict and plan table, immediate team list and small usage line at the end of an assistant reply. Ordinary tables are separate.",sample:"Done   Review the example\nSol · 10 min · planned 10"},
    {id:"threadtitles",group:"App & interface",label:"Thread titles",scope:"Native thread-title text and grouping thread titles. Project headings and sidebar metadata are separate.",sample:"Visualization font sections 123"},
    {id:"sidebar",group:"App & interface",label:"Sidebar & status labels",scope:"Informational sidebar metadata, branch, machine, age, state, status and grouping notes. Excludes thread titles, project headings, icons and Group, Sort or Native controls.",sample:"Working · local branch · updated just now 123"},
    {id:"interface",group:"App & interface",label:"Settings text",scope:"Only the verified noninteractive text areas selected below. Some settings notes, theme headings, account prose and the diagnostics table are not covered. Menu items, buttons and other control labels keep T3’s font.",sample:"Choose how this workspace appears. 123",targets:INTERFACE_TARGETS.filter(([key])=>key!=="plantext")},
    {id:"tooltips",group:"App & interface",label:"Tooltips",scope:"Text inside native tooltip popups. Trigger controls and icons stay native.",sample:"Show the details for this thread 123"},
    {id:"usage",group:"App & interface",label:"Usage-page text",scope:"Verified headings, explanatory text and table text on T3’s Usage page only. Buttons, numbers and technical text keep T3’s fonts.",sample:"Usage totals and breakdown 123"},
  ];
  const fontArea = id => FONT_AREAS.find(a=>a.id===id);
  const NATIVE_FONT_GUIDANCE = "Code, diffs, terminal text, ASCII digits 0–9 and control labels (buttons, menus and inputs) keep T3’s native fonts. Use T3’s font settings for technical text. Other settings prose and foreign image, canvas, math or app content are not all covered.";
  let fontWorkspace = null;
  let similarUndo = null; // the last "Use for similar areas": {id, prev: {area: its old source}}
  const fontNav = {role:"main",query:"",editor:false,scroll:new Map(),indexScroll:0,returns:[]};
  function fontsCustomized() {
    return FONT_ROLES.filter(r=>activePick(r.id).family!=="off").length;
  }
  function fontResolvedText(id) {
    const pick=activePick(id), f=catalog?.find(f=>f.name===pick.family);
    if(pick.family==="off") return "T3 default";
    if(!f) return `${pick.family} · unavailable`;
    if(f.source==="t3") return id==="viz"?"T3 default":pick.family;
    if(f.source==="mac"&&!nativeAvailable(f.name)) return `${pick.family} · not installed`;
    return `${pick.family} · ${sizeOf(f,pick)}%`;
  }
  function fontSummary(id) {
    const src=settings.fontSources[id];
    return src?.startsWith("link:")?`Same as ${fontArea(src.slice(5))?.label || "another area"} · ${fontResolvedText(id)}`:fontResolvedText(id);
  }
  function rememberFontScroll() {
    if(fontWorkspace) {
      if(fontWorkspace.switchingArea)return;
      if(fontWorkspace.editor.getClientRects().length)fontNav.scroll.set(fontNav.role,fontWorkspace.editor.scrollTop);
      if(fontWorkspace.index.getClientRects().length)fontNav.indexScroll=fontWorkspace.index.scrollTop;
    }
  }
  function selectFontArea(id,{fromSource=false,returning=false}={}) {
    if(!fontArea(id)||!fontWorkspace)return;
    rememberFontScroll();
    if(fromSource)fontNav.returns.push(fontNav.role);
    else if(!returning)fontNav.returns.length=0;
    const position=fontNav.scroll.get(id)||0;
    fontWorkspace.switchingArea=true;
    fontNav.role=id;fontNav.editor=true;
    syncFontWorkspace(true);
    fontWorkspace.editor.scrollTop=position;
    fontWorkspace.switchingArea=false;
    fontWorkspace.title.focus({preventScroll:true});
  }
  function fontSelectOpen() {
    try {return !!fontWorkspace?.el.querySelector("select:open");}catch{return false;}
  }
  function closeFontWorkspace(restore=true) {
    const ui=fontWorkspace;if(!ui)return;
    ui.hover?.end();
    // Dock spacing S5 (15 Nov 2026): these watch the card only, and leave with it.
    ui.dockFootRO?.disconnect();
    ui.dockSizeRO?.disconnect();
    rememberFontScroll();fontWorkspace=null;
    ui.el.close();ui.el.remove();closeFontPreviews();
    if(!restore||disposed)return;
    const trigger=ui.trigger?.isConnected?ui.trigger:D.querySelector('[data-t3x="panel-li"] .t3x-star');
    if(trigger?.isConnected){openPanel(trigger);pop?.el.querySelector('[data-focus="open-fonts"]')?.focus({preventScroll:true});}
  }
  function preserveFontWorkspaceOnResize() {
    const ui=fontWorkspace;if(!ui)return;
    if(ui.el.dataset.mode==="dock"){
      // Dock spacing S5 (Andy, 15 Nov 2026): a shorter window keeps the 12 px gap, and a pin from it clears when the space comes back.
      fitDock(ui);return;
    }
    if(ui.el.hasAttribute("data-t3x-moved"))placeBigSaved(ui.el);
    const previous=ui.lastFocus;
    // A narrow window keeps the pane the user is working in, including active search.
    if(innerWidth<720&&previous?.isConnected&&ui.navigation.contains(previous)) {
      fontNav.editor=false;ui.el.dataset.view="index";
      ui.index.scrollTop=fontNav.indexScroll;
    }
    if(!ui.el.contains(D.activeElement)||!D.activeElement.getClientRects().length) {
      const target=previous?.isConnected&&previous.getClientRects().length?previous:fontNav.editor?ui.title:ui.search;
      target.focus({preventScroll:true});
    }
  }
  function openFontWorkspace(trigger, {dock=null, dockAnchor=null, note=""}={}) {
    if(fontWorkspace)return;
    const anchor=pop?.trigger||trigger;closePopover();
    const el=h("dialog",{[OWN]:"fonts",class:"t3x-font-workspace","aria-labelledby":"t3x-fonts-title"});
    const title=h("h2",{id:"t3x-fonts-title",text:"Fonts"});
    const search=h("input",{type:"search",class:"t3x-font-search",id:"t3x-font-search",placeholder:"Find an area or font",value:fontNav.query,oninput:e=>{fontNav.query=e.currentTarget.value;syncFontIndex();}});
    const index=h("div",{class:"t3x-font-index"});
    const rows=new Map();
    for(const group of ["Your text","Assistant replies","App & interface"]){
      const section=h("section",{class:"t3x-font-area-group"},h("h3",{text:group}));
      for(const area of FONT_AREAS.filter(a=>a.group===group)){
        const summary=h("span",{class:"t3x-font-area-summary"});
        const button=h("button",{type:"button",class:"t3x-font-area","data-area":area.id,onclick:()=>selectFontArea(area.id)},h("span",{class:"t3x-font-area-name",text:area.label}),summary);
        rows.set(area.id,{button,summary,section});section.append(button);
      }index.append(section);
    }
    const empty=h("div",{class:"t3x-font-empty",hidden:true},h("p",{text:"No matching areas."}),h("button",{type:"button",class:"t3x-btn",onclick:()=>{fontNav.query="";search.value="";syncFontIndex();search.focus();}},"Clear search"));index.append(empty);
    const guidance=h("p",{class:"t3x-font-guidance",text:NATIVE_FONT_GUIDANCE});index.append(guidance);
    const editor=h("section",{class:"t3x-font-editor","aria-labelledby":"t3x-font-editor-title"});
    const back=h("button",{type:"button",class:"t3x-btn t3x-font-back",onclick:()=>{rememberFontScroll();fontNav.editor=false;el.dataset.view="index";index.scrollTop=fontNav.indexScroll;const selected=rows.get(fontNav.role)?.button; (selected?.getClientRects().length?selected:search).focus({preventScroll:true});}},"Back to areas");
    const returnButton=h("button",{type:"button",class:"t3x-btn t3x-font-return",hidden:true,onclick:()=>{const id=fontNav.returns.pop();if(id)selectFontArea(id,{returning:true});}});
    const editorTitle=h("h3",{id:"t3x-font-editor-title",tabindex:"-1"});
    const scope=h("p",{class:"t3x-font-scope"});
    const targets=h("div",{class:"t3x-targets t3x-font-local-targets",role:"group","aria-label":"Applies to"});
    const source=h("select",{class:"t3x-select",id:"t3x-font-source",onchange:e=>change({fontSources:{...settings.fontSources,[fontNav.role]:e.currentTarget.value}})});
    const resolved=h("p",{class:"t3x-font-resolved",role:"status","aria-live":"polite"});
    const editSource=h("button",{type:"button",class:"t3x-btn",hidden:true,onclick:()=>selectFontArea(settings.fontSources[fontNav.role].slice(5),{fromSource:true})},"Edit source");
    const similarNote=h("p",{class:"t3x-note"});
    const similarApply=h("button",{type:"button",class:"t3x-btn",onclick:()=>applySimilar(fontNav.role)},"Use for similar areas");
    const similarBack=h("button",{type:"button",class:"t3x-btn",onclick:()=>undoSimilar()},"Undo");
    const similar=h("div",{class:"t3x-font-similar",role:"group","aria-label":"Similar areas",hidden:true},similarNote,h("div",{class:"t3x-font-similar-actions"},similarApply,similarBack));
    const choose=family=>{const r=ROLE[fontNav.role];if(family!=="off"&&(family!==settings[r.key].family||settings.fontSources[fontNav.role]!=="own"))change({[r.key]:{family,size:null},fontSources:{...settings.fontSources,[fontNav.role]:"own"}});};
    const family=h("select",{class:"t3x-select t3x-font-select",id:"t3x-font-family","aria-label":"Font family","data-focus":"workspace-family",onpointerdown:e=>{if(!fontSelectOpen())flushPendingFontMenu();warmMenuNames(e.currentTarget);},onkeydown:e=>{if([" ","Enter","ArrowDown","ArrowUp","F4"].includes(e.key)){if(!fontSelectOpen())flushPendingFontMenu();warmMenuNames(e.currentTarget);}else if(e.key==="Escape")queueMicrotask(()=>{if(fontWorkspace&&!fontSelectOpen())flushPendingFontMenu();});},onchange:e=>choose(e.currentTarget.value),onblur:()=>{if(fontWorkspace?.pending){syncFontWorkspace();if(pop?.kind==="panel"&&!fontSelectOpen())fillPopover();}}});
    family.addEventListener("toggle",()=>{if(!fontSelectOpen())flushPendingFontMenu();});
    const prev=h("button",{type:"button",class:"t3x-btn","aria-label":"Previous font",onclick:()=>choose(fontNeighbor(catalog,settings,settings[ROLE[fontNav.role].key].family,-1,nativeAvailable,fontNav.role))},"Previous");
    const next=h("button",{type:"button",class:"t3x-btn","aria-label":"Next font",onclick:()=>choose(fontNeighbor(catalog,settings,settings[ROLE[fontNav.role].key].family,1,nativeAvailable,fontNav.role))},"Next");
    const size=h("output",{id:"t3x-font-size","aria-live":"polite"});
    const step=d=>{const r=ROLE[fontNav.role],pick=settings[r.key],f=catalog?.find(f=>f.name===pick.family);sizeBack.delete(fontNav.role);change({[r.key]:{family:pick.family,size:clamp(sizeOf(f,pick)+d,SIZE_MIN,SIZE_MAX)}});};
    const minus=h("button",{type:"button",class:"t3x-btn","aria-label":"Smaller font",onclick:()=>step(-5)},"−");
    const plus=h("button",{type:"button",class:"t3x-btn","aria-label":"Larger font",onclick:()=>step(5)},"+");
    const reset=h("button",{type:"button",class:"t3x-btn",onclick:()=>toggleDefaultSize(fontNav.role)},"Default size");
    const filter=(key,label)=>h("button",{type:"button",class:"t3x-chipbtn","data-filter":key,"aria-pressed":String(settings[key]),onclick:()=>change({[key]:!settings[key]})},label);
    const showHiddenChip=h("button",{type:"button",class:"t3x-chipbtn","data-filter":"showHidden",hidden:true,"aria-pressed":String(settings.showHidden),onclick:()=>change({showHidden:!settings.showHidden})},"Show hidden (0)");
    const own=h("div",{class:"t3x-font-own"},h("div",{class:"t3x-chips"},filter("printOnly","Print only"),filter("showPartly","Show semi-cursive"),showHiddenChip),h("p",{class:"t3x-note",text:"Turn both off to include script fonts. Narrowest first; ★ marks a good fit."}),h("label",{for:"t3x-font-family",text:"Font family"}),h("div",{class:"t3x-workspace-browse"},prev,family,next),h("div",{class:"t3x-workspace-size",role:"group","aria-label":"Font size"},h("span",{text:"Size"}),minus,size,plus,reset));
    const fontNote=h("p",{class:"t3x-note"});
    const sample=h("div",{class:"t3x-font-preview t3x-workspace-sample"});
    const pickNote=h("p",{class:"t3x-font-picknote",role:"note",hidden:true});
    const showBtn=h("button",{type:"button",class:"t3x-btn t3x-font-show",onclick:()=>showAreaOnScreen(fontNav.role)},"Show on screen");
    // Dock spacing S5 (Andy, 15 Nov 2026): the ⌄ tab. The button is the clear gap; the span is the 28×9 tab.
    const dockCue=h("button",{type:"button",class:"t3x-dock-cue",tabindex:"-1","aria-label":"Show more below",hidden:true,onclick:()=>{
      const b=fontWorkspace?.el.querySelector(".t3x-font-workspace-body");
      if(b)b.scrollTop=b.scrollHeight;
      if(fontWorkspace)syncDockCue(fontWorkspace);
    }},h("span",{class:"t3x-dock-cue-tab","aria-hidden":"true"}));
    const dockbar=h("div",{class:"t3x-font-dockbar"},
      h("button",{type:"button",class:"t3x-btn",onclick:()=>startFontPick()},"Pick other text"),
      h("button",{type:"button",class:"t3x-btn",onclick:()=>undockFonts()},"All fonts…"),
      h("button",{type:"button",class:"t3x-btn t3x-font-done",onclick:()=>closeFontWorkspace(false)},"Done"),
      dockCue);
    // About this font: the panel after Preview's note (full window); the sentence and a closed About in the docked card.
    const aboutPanel=h("section",{class:"t3x-fabout","aria-label":FONT_TEXT.panelTitle,hidden:true});
    const dockSentence=h("p",{class:"t3x-font-docksentence"}),dockBody=h("div",{class:"t3x-fabout t3x-fabout-docked"});
    const dockSummary=h("summary",{text:FONT_TEXT.panelTitle}),dockDetails=h("details",{class:"t3x-font-dockdetails"},dockSummary,dockBody);
    const dockFoot=h("div",{class:"t3x-font-dockfoot",hidden:true});
    const dockAbout=h("div",{class:"t3x-font-dockabout",hidden:true},dockSentence,dockFoot,dockDetails);
    editor.append(back,returnButton,editorTitle,pickNote,h("div",{class:"t3x-font-tools"},showBtn),h("strong",{class:"t3x-font-scope-label",text:"Applies to"}),scope,targets,h("label",{for:"t3x-font-source",text:"Font source"}),source,resolved,editSource,similar,own,fontNote,dockAbout,h("div",{class:"t3x-font-preview-label",text:"Preview"}),sample,h("p",{class:"t3x-note t3x-font-preview-note",text:"Changes apply immediately. A preview illustrates the face; native surfaces may have different text sizes and layout."}),aboutPanel,dockbar);
    el.append(h("div",{class:"t3x-font-dockgrip"},grip("the Fonts card")),h("header",{class:"t3x-font-workspace-head"},grip("Fonts"),h("div",{},title,h("p",{text:"Choose an area, then its font"})),h("div",{class:"t3x-font-head-actions"},h("button",{type:"button",class:"t3x-btn t3x-font-small",title:"Shrink to a small card for this area, placed clear of its text",onclick:()=>shrinkFonts()},"Small card"),settings.fontPicker?h("button",{type:"button",class:"t3x-btn",onclick:()=>startFontPick()},"Pick from screen"):null,h("button",{type:"button",class:"t3x-btn","aria-label":"Close Fonts",onclick:()=>closeFontWorkspace()},"Close"))),h("div",{class:"t3x-font-workspace-body"},h("nav",{class:"t3x-font-navigation","aria-label":"Font areas"},h("label",{for:"t3x-font-search",text:"Find an area"}),search,index),editor));
    fontWorkspace={el,trigger:anchor,search,index,editor,navigation:el.querySelector(".t3x-font-navigation"),lastFocus:null,switchingArea:true,rows,empty,guidance,title:editorTitle,scope,targets,source,resolved,editSource,similar,similarNote,similarApply,similarBack,own,family,prev,next,minus,plus,size,reset,sample,fontNote,returnButton,pickNote,showBtn,role:null,optionsKey:null,aboutPanel,dockAbout,dockSentence,dockFoot,dockDetails,dockBody,dockbar,dockCue,aboutKey:null};
    fontWorkspace.hover=fontMenuHover(fontWorkspace);
    // Docked: opening About keeps the card's outer box as it was (its text scrolls inside), and the scroll keeps
    // clear of the foot bar's actual height (Pick other text, All fonts…, Done), which stays put.
    dockSummary.addEventListener("click",()=>{
      if(el.dataset.mode==="dock"&&!dockDetails.open&&fontWorkspace?.el===el){
        fontWorkspace.dockFrozen=el.offsetHeight;
        el.style.height=`${el.offsetHeight}px`;
      }
    });
    dockDetails.addEventListener("toggle",()=>{
      if(fontWorkspace?.el!==el)return;
      if(!dockDetails.open){fontWorkspace.dockFrozen=0;el.style.removeProperty("height");}
      if(el.dataset.mode==="dock")fitDock(fontWorkspace);else padDockScroll(fontWorkspace);
    });
    fontWorkspace.dockFootRO=new ResizeObserver(guarded("dock-foot",()=>{if(fontWorkspace?.el!==el)return;padDockScroll(fontWorkspace);syncDockCue(fontWorkspace);}));
    fontWorkspace.dockFootRO.observe(dockbar);
    // Dock spacing S5: growth that leaves the window or lands on the picked text refits. A card already clear stays put.
    fontWorkspace.dockSizeRO=new ResizeObserver(guarded("card-size",()=>{
      if(!el.open||el.dataset.mode!=="dock"||fontWorkspace?.el!==el||fontWorkspace.dockFitting)return;
      const b=el.getBoundingClientRect();
      const outside=b.top<-0.5||b.left<-0.5||b.bottom>innerHeight+0.5||b.right>innerWidth+0.5;
      if(outside||cardHits(el,dockKeep(fontWorkspace)))fitDock(fontWorkspace);
    }));
    fontWorkspace.dockSizeRO.observe(el);
    // Dock spacing S5: latch a touch before the details arrive, so a pointer, key, press or scroll during the wait counts.
    const markDockTouch=()=>{if(fontWorkspace?.el===el)fontWorkspace.dockTouched=true;};
    el.addEventListener("pointerenter",markDockTouch,true);
    el.addEventListener("pointerdown",markDockTouch,true);
    el.addEventListener("keydown",markDockTouch,true);
    el.addEventListener("wheel",markDockTouch,true);
    el.querySelector(".t3x-font-workspace-body").addEventListener("scroll",(e)=>{
      if(fontWorkspace?.el!==el)return;
      // The one scroll sets this, so its own trusted scroll event is not a touch.
      const own=fontWorkspace.dockOwnScroll||0;
      if(own>0)fontWorkspace.dockOwnScroll=own-1;
      else if(e.isTrusted)fontWorkspace.dockTouched=true;
      if(el.dataset.mode==="dock"&&!fontWorkspace.dockFitting)syncDockCue(fontWorkspace);
    });
    movable(el,()=>el.dataset.mode==="dock"?{kind:"card",m:12,reset:()=>placeCard(el)}:{kind:"fonts",keep:BIG_KEEP,reset:()=>{el.removeAttribute("data-t3x-moved");el.style.removeProperty("left");el.style.removeProperty("top");}},".t3x-font-workspace-head, .t3x-font-dockgrip");
    el.addEventListener("focusin",e=>{if(fontWorkspace?.el===el){rememberFontScroll();fontWorkspace.lastFocus=e.target;}});
    for(const pane of [index,editor])pane.addEventListener("scroll",()=>{if(fontWorkspace?.el===el)rememberFontScroll();});
    el.addEventListener("cancel",e=>{e.preventDefault();if(!fontSelectOpen())closeFontWorkspace();});
    el.addEventListener("keydown",e=>{
      // Docked beside picked text: no focus trap (the page stays usable), and Esc closes it.
      if(el.dataset.mode==="dock"){if(e.key==="Escape"&&!fontSelectOpen()){e.preventDefault();closeFontWorkspace(false);}return;}
      if(e.key!=="Tab"||fontSelectOpen())return;
      const controls=[...el.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex="0"]')].filter(n=>n.getClientRects().length&&!n.closest("[hidden]"));
      const first=controls[0],last=controls.at(-1);
      if(e.shiftKey&&D.activeElement===first){e.preventDefault();last?.focus();}
      else if(!e.shiftKey&&D.activeElement===last){e.preventDefault();first?.focus();}
    });
    if(dock){el.dataset.mode="dock";el.setAttribute("aria-labelledby","t3x-font-editor-title");beginDock(fontWorkspace);}
    D.body.append(el);loadAbout();syncFontWorkspace(true);
    pickNote.textContent=note;pickNote.hidden=!note;
    if(dock){fontWorkspace.dockAnchor=dockAnchor;fontWorkspace.dockPicked=dock;el.show();placeCard(el,dock);}
    else{el.showModal();placeBigSaved(el);}
    index.scrollTop=fontNav.indexScroll;editor.scrollTop=fontNav.scroll.get(fontNav.role)||0;
    fontWorkspace.switchingArea=false;
    (fontNav.editor?editorTitle:search).focus({preventScroll:true});
    loadCatalog();
  }
  function syncFontIndex() {
    const ui=fontWorkspace;if(!ui)return;
    const q=fontNav.query.trim().toLocaleLowerCase();let count=0;
    for(const area of FONT_AREAS){
      const row=ui.rows.get(area.id),summary=fontSummary(area.id);
      row.summary.textContent=summary;
      row.button.setAttribute("aria-current",String(area.id===fontNav.role));
      const nativeMatch=/code|diff|terminal|number|digit|button|control|menu|input/.test(q);
      row.button.hidden=!!q&&!`${area.label} ${area.scope} ${summary}`.toLocaleLowerCase().includes(q);
      if(!row.button.hidden)count++;
      ui.guidance.dataset.match=String(nativeMatch);
    }
    for(const section of ui.index.querySelectorAll(".t3x-font-area-group"))section.hidden=![...section.querySelectorAll(".t3x-font-area")].some(b=>!b.hidden);
    ui.empty.hidden=count>0;
  }
  let hideStayId = null; // the ✦ row whose Hide stays visible after a keyboard or pointer hide
  let pillGuardOn = false;
  let fsHideObserver = null;
  let fsHideLock = false;
  function setFontHidden(name, hidden) {
    if (typeof name !== "string" || !/^[A-Za-z0-9 ]{2,40}$/.test(name) || name === "off") return;
    const has = settings.hiddenFonts.includes(name);
    if (has === hidden) return;
    change({ hiddenFonts: hidden ? [...settings.hiddenFonts, name] : settings.hiddenFonts.filter((n) => n !== name) });
  }
  /** The closed menu's face. replaceChildren wipes it, so every rebuild prepends it again. */
  function mountFontMenuButton(select) {
    const btn = D.createElement("button");
    btn.type = "button";
    btn.tabIndex = -1;
    btn.append(D.createElement("selectedcontent"));
    select.prepend(btn);
  }
  /** One menu row: name, tags, the hidden mark, and the Hide pill. The pill does not choose the font.
   *  The mark sits in the tag span (same size and font as "· new"); the closed face shows .mkt too (gate gap Q2, 15 Nov 2026). */
  function fontMenuOption(select, o, current) {
    const mark = fontMenuMark(o.hidden, o.userHidden);
    const metaText = o.label.slice(o.name.length, mark ? o.label.length - mark.length : undefined);
    const opt = h("option", {
      value: o.name, style: nameStyle(o.name),
      class: [o.userHidden ? "t3x-font-userhidden" : "", o.name === current ? "t3x-font-hot" : ""].filter(Boolean).join(" ") || null,
    }, h("span", { text: o.name }), h("span", { class: "t3x-font-meta" }, metaText, mark ? h("span", { class: "mkt", text: mark }) : null));
    const pill = h("span", { class: "mk", "aria-hidden": "true", text: o.userHidden ? FONT_TEXT.unhideFoot : "Hide" });
    opt.append(pill);
    // Chromium 152 closes the menu from the select's own listener, which runs before a listener on the
    // pill. Stopping the event at the document, on the way down, is early enough that the click neither
    // chooses the font nor closes the menu.
    if (!pillGuardOn) {
      pillGuardOn = true;
      for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
        D.addEventListener(type, (e) => {
          const hit = e.target?.closest?.(".mk");
          const menu = hit?.closest?.("select");
          if (!hit || !menu) return;
          e.preventDefault();
          e.stopPropagation();
          if (type !== "click") return;
          const row = hit.closest("option");
          if (!row || row.disabled) return;
          const prev = menu.value;
          const next = !settings.hiddenFonts.includes(row.value);
          row.classList.toggle("t3x-font-userhidden", next);
          hit.textContent = next ? FONT_TEXT.unhideFoot : "Hide";
          const mark = row.querySelector(".mkt");
          const filter = Boolean(mark && mark.textContent.includes("hidden by the filter"));
          const text = fontMenuMarkAfterPill(filter, next);
          const meta = row.querySelector(".t3x-font-meta");
          if (text) {
            if (mark) mark.textContent = text;
            else meta?.append(h("span", { class: "mkt", text }));
          } else if (mark) mark.remove();
          setFontHidden(row.value, next);
          queueMicrotask(() => { if (menu.value !== prev) menu.value = prev; });
        }, true);
      }
    }
    return opt;
  }
  function watchFsHide(root) {
    fsHideObserver?.disconnect();
    fsHideObserver = null;
    if (!root) return;
    const run = () => {
      if (fsHideLock) return;
      fsHideLock = true;
      try { for (const row of root.querySelectorAll(".t3x-fs-row")) { fitFsHiddenPos(row); fitFsHideRow(row); } }
      finally { fsHideLock = false; }
    };
    fsHideObserver = new ResizeObserver(guarded("fs-hide", run));
    fsHideObserver.observe(root);
    run();
  }
  /** Gate gap Q1 (Andy, 15 Nov 2026): a row hidden by you says "hidden by you" on line 3 where that keeps line 3
   *  to one line, else "hidden", which fits the slot "34 of 60" holds. Every hide route; re-checked on resize. */
  function fitFsHiddenPos(row) {
    const pos = row.querySelector(".t3x-fs-pos[data-you]"), meta = row.querySelector(".t3x-fs-meta");
    if (!pos || !meta) return;
    pos.textContent = FONT_TEXT.hiddenShort;
    const short = meta.offsetHeight;
    pos.textContent = FONT_TEXT.hiddenByYou;
    if (meta.offsetHeight > short) pos.textContent = FONT_TEXT.hiddenShort;
  }
  /** The Hide control stays only where hiding moves nothing: the button, and line 3's "hidden by you"
   *  in place of the N-of-M slot at its resting width. "Use for similar" may shift; it is in the flow. */
  function fitFsHideRow(row) {
    const slot = row.querySelector(".t3x-fs-hide-slot");
    if (!slot) return;
    const head = row.querySelector(".t3x-fs-head");
    const lead = row.querySelector(".t3x-fs-lead");
    const similar = row.querySelector(".t3x-fs-similar");
    const meta = row.querySelector(".t3x-fs-meta");
    const pos = row.querySelector(".t3x-fs-pos");
    const metrics = () => ({
      row: row.offsetHeight, head: head ? head.offsetHeight : 0,
      lead: lead ? lead.getClientRects().length : 0, sim: similar ? similar.offsetTop : 0,
      meta: meta ? meta.offsetHeight : 0,
    });
    row.classList.remove("t3x-fs-hide-off");
    const shown = metrics();
    const saved = pos ? { text: pos.textContent, min: pos.style.minWidth } : null;
    if (pos) { pos.textContent = FONT_TEXT.hiddenByYou; if (meta && meta.offsetHeight > shown.meta) pos.textContent = FONT_TEXT.hiddenShort; }
    const marked = metrics();
    if (pos && saved) { pos.textContent = saved.text; pos.style.minWidth = saved.min; }
    row.classList.add("t3x-fs-hide-off");
    const bare = metrics();
    const same = shown.row === bare.row && shown.head === bare.head && shown.lead === bare.lead && shown.sim === bare.sim
      && shown.meta === marked.meta && shown.row === marked.row;
    if (same) row.classList.remove("t3x-fs-hide-off");
  }
  /** Rebuild a menu that changed while it was open, once it has closed (Escape included) or just before it opens again. */
  function flushPendingFontMenu() {
    const ui = fontWorkspace;
    if (!ui?.pending || fontSelectOpen()) return;
    syncFontWorkspace();
    if (pop?.kind === "panel" && !fontSelectOpen()) fillPopover();
  }
  function syncFontWorkspace(force=false) {
    const ui=fontWorkspace;if(!ui)return;
    const id=fontNav.role,area=fontArea(id),r=ROLE[id],pick=settings[r.key],effective=activePick(id),src=settings.fontSources[id],f=catalog?.find(f=>f.name===pick.family);
    const focusBefore=D.activeElement;
    const hadFocus=ui.el.contains(focusBefore);
    const changed=ui.role!==id;ui.role=id;
    ui.el.dataset.view=fontNav.editor?"editor":"index";
    syncFontIndex();
    ui.title.textContent=area.label;ui.scope.textContent=area.scope;
    if(changed)ui.pickNote.hidden=true;
    ui.showBtn.hidden=!settings.fontShowOnScreen;
    if(changed||force){
      ui.targets.replaceChildren(...(area.targets||[]).map(([key,label])=>h("button",{type:"button",role:"checkbox","data-target":key,"aria-checked":String(settings.fontTargets[key]),class:"t3x-check",onclick:()=>change({fontTargets:{...settings.fontTargets,[key]:!settings.fontTargets[key]}})},h("span",{class:"t3x-box","aria-hidden":"true"}),h("span",{class:"t3x-set-label",text:label}))));
      ui.targets.hidden=!area.targets?.length;
    }
    for(const target of ui.targets.querySelectorAll("[data-target]"))target.setAttribute("aria-checked",String(settings.fontTargets[target.dataset.target]));
    const sourceKey=FONT_AREAS.filter(a=>!fontLinkWouldCycle(settings.fontSources,id,a.id)).map(a=>a.id).join(",");
    if(ui.sourceKey!==sourceKey||changed){
      if(D.activeElement!==ui.source||!fontSelectOpen()){
        ui.source.replaceChildren(h("option",{value:"native",text:"T3 default"}),h("option",{value:"own",text:"Own font"}),h("optgroup",{label:"Same as"},FONT_AREAS.filter(a=>!fontLinkWouldCycle(settings.fontSources,id,a.id)).map(a=>h("option",{value:`link:${a.id}`,text:`Same as ${a.label}`}))));ui.sourceKey=sourceKey;
      }
    }
    if(D.activeElement!==ui.source||!fontSelectOpen()){
      if(![...ui.source.options].some(o=>o.value===src))ui.source.append(h("option",{value:src,text:"Linked cycle · uses T3 default",disabled:true}));
      ui.source.value=src;
    }
    // Docked beside picked text: the font list shows straight away (choosing one makes it this area's own).
    ui.own.hidden=src!=="own"&&ui.el.dataset.mode!=="dock";ui.editSource.hidden=!src.startsWith("link:");
    const offer=similarOffer(id);ui.similar.hidden=!offer;
    if(offer){ui.similarNote.textContent=offer.text;ui.similarApply.hidden=!offer.areas.length;ui.similarBack.hidden=!offer.undo;}
    ui.resolved.textContent=`${src.startsWith("link:")?`Same as ${fontArea(src.slice(5))?.label}. `:""}${fontResolvedText(id)}${effective.family==="off"?" · follows current T3 settings":""}`;
    const options=fontOptions(catalog,settings,pick.family,nativeAvailable,id),optionsKey=JSON.stringify([options,pick.family]);
    if(ui.optionsKey!==optionsKey){
      if(!fontSelectOpen()){
        ui.family.replaceChildren(...options.map(g=>h("optgroup",{label:g.label},g.options.filter(o=>o.name!=="off").map(o=>fontMenuOption(ui.family,o,pick.family)))));
        if(pick.family==="off")ui.family.prepend(h("option",{value:"off",text:catalog?"Choose a font":"Loading fonts…",disabled:true}));
        else if(![...ui.family.options].some(o=>o.value===pick.family))ui.family.prepend(h("option",{value:pick.family,text:`${pick.family} (unavailable)`}));
        mountFontMenuButton(ui.family);
        ui.optionsKey=optionsKey;ui.pending=false;
      }else ui.pending=true;
    }
    if(!fontSelectOpen())ui.family.value=pick.family;
    ui.family.style.fontFamily=f?.source==="t3"?f.css:f?`"${nameAlias(f.name)}",var(--font-sans)`:"var(--font-sans)";
    ui.prev.disabled=!fontNeighbor(catalog,settings,pick.family,-1,nativeAvailable,id);ui.next.disabled=!fontNeighbor(catalog,settings,pick.family,1,nativeAvailable,id);
    const n=sizeOf(f,pick),disabled=pick.family==="off"||!f||f.source==="t3";
    const def=defaultSizeOf(f),back=disabled?null:sizeBackFor(id);
    ui.size.textContent=disabled?"—":`${n}%`;ui.minus.disabled=disabled||n<=SIZE_MIN;ui.plus.disabled=disabled||n>=SIZE_MAX;
    // Default goes both ways: after it, the same button reads "Back to 130%"; with nothing to go back to it greys out.
    ui.reset.disabled=disabled||(n===def&&back===null);ui.reset.textContent=n===def&&back!==null?`Back to ${back}%`:`Default ${def}%`;
    for(const filter of ui.own.querySelectorAll("[data-filter]"))filter.setAttribute("aria-pressed",String(settings[filter.dataset.filter]));
    const hiddenN=(settings.hiddenFonts||[]).filter(n=>catalog?.some(f=>f.name===n)).length;
    const hiddenChip=ui.own.querySelector('[data-filter="showHidden"]');
    if(hiddenChip){hiddenChip.hidden=hiddenN<1;hiddenChip.textContent=`Show hidden (${hiddenN})`;}
    const ef=catalog?.find(f=>f.name===effective.family),t3=ef?.source==="t3"&&id!=="viz";
    const loaded=t3||roleFaces[id]?.key===`${effective.family}|${sizeOf(ef,effective)}`;
    ui.fontNote.textContent=effective.family==="off"?"Your saved own font and size stay stored while this area uses the default or follows another area.":ef?.source==="t3"?(t3?"Follows your T3 setting as it changes. The size buttons don't apply to T3's own fonts.":"Visualizations can't use T3's own fonts, so they keep T3's default."):!loaded?"Loading this font, or unavailable. Text keeps T3’s font until the face is ready.":"Font ready. Digits 0–9 keep T3’s font.";
    ui.sample.textContent=area.sample;
    const native=id==="composer"?"var(--font-composer,var(--font-sans))":id==="paths"?"var(--font-mono,var(--font-sans))":"var(--font-sans)";
    ui.sample.style.fontFamily=t3?ef.css:effective.family!=="off"&&loaded?`"${r.alias}",${native}`:native;
    ui.returnButton.hidden=!fontNav.returns.length;ui.returnButton.textContent=fontNav.returns.length?`Back to ${fontArea(fontNav.returns.at(-1)).label}`:"";
    syncFontAbout(ui,id==="viz"&&ef?.source==="t3"?"off":effective.family);
    ui.hover?.render();
    // External settings can hide a focused Own control. Keep focus in a visible modal control.
    if(hadFocus&&(!ui.el.contains(D.activeElement)||!focusBefore.getClientRects().length)) {
      (ui.source.getClientRects().length?ui.source:ui.search).focus({preventScroll:true});
    }
    warmSelectedNames();
  }
  /** S2 and S4′ for the area's effective font: nothing on T3 default, while loading, or when its face failed;
   *  one muted line when its details couldn't load, or when the font has no record (7A). The docked card's
   *  "About this font" leaves out the sentence it already shows above (2B). */
  function syncFontAbout(ui, family) {
    const m = family && family !== "off" ? aboutModelFor(family) : null, failed = m?.kind === "failed" || m?.kind === "norecord";
    const note = m?.kind === "norecord" ? FONT_TEXT.detailsNone : FONT_TEXT.detailsFailed;
    const show = !!m && (failed || aboutFace(m) === "loaded");
    const docked = ui.el.dataset.mode === "dock";
    // Dock spacing S5 (Andy, 15 Nov 2026): hold the outer box while the next font's details are still on the way.
    if (docked && !show && !ui.dockAbout.hidden && !ui.dockLoadHold) ui.dockLoadHold = ui.el.offsetHeight;
    if (show && ui.dockLoadHold) ui.dockLoadHold = 0;
    const key = show ? JSON.stringify(m) : "";
    if (ui.aboutKey !== key) {
      ui.aboutKey = key;
      // Gap G7 (Andy, 14 Nov 2026 7:16 PM)
      const failedFoot = show && failed ? aboutFoot(m) : null;
      ui.aboutPanel.replaceChildren(...(!show ? [] : failed ? [h("p", { class: "t3x-fabout-failed", text: note }), failedFoot] : aboutPanelBody(m)).filter(Boolean));
      ui.dockSentence.textContent = !show ? "" : failed ? note : m.kind === "font" ? m.desc : m.sentence;
      ui.dockBody.replaceChildren(...(show && m.kind === "font" ? aboutPanelBody(m, { title: false, desc: false }) : []).filter(Boolean));
      // Gate gap Q4 (Andy, 15 Nov 2026): the same foot directly under the docked card's failed sentence.
      ui.dockFoot.replaceChildren(...[show && failed ? aboutFoot(m) : null].filter(Boolean));
    }
    ui.dockFoot.hidden = !ui.dockFoot.childElementCount;
    ui.aboutPanel.hidden = !show;
    ui.aboutPanel.classList.toggle("t3x-fabout-failedbox", show && failed);
    ui.dockSentence.classList.toggle("t3x-font-docksentence-failed", show && failed);
    ui.dockAbout.hidden = !show;
    ui.dockDetails.hidden = !show || m.kind !== "font";
    if (!docked) {
      ui.el.style.removeProperty("height");
      ui.el.style.removeProperty("max-height");
      padDockScroll(ui);
    } else if (ui.el.open && ui.dockPlaced) fitDock(ui);
    else padDockScroll(ui);
  }
  /** The picked text a docked card must stay clear of: the anchor's box and its text, so a short line
   *  still counts the whole element (the popup test) and a line that sticks out still counts (the late pick). */
  function dockKeep(ui) {
    const el = ui.dockAnchor?.isConnected ? ui.dockAnchor : null;
    let box = null;
    if (el) {
      const b = el.getBoundingClientRect();
      if (b.width > 0 || b.height > 0) box = { left: b.left, top: b.top, right: b.right, bottom: b.bottom };
      const r = D.createRange();
      r.selectNodeContents(el);
      const t = r.getBoundingClientRect();
      if (t.width > 0 || t.height > 0) {
        const text = { left: t.left, top: t.top, right: t.right, bottom: t.bottom };
        box = box ? { left: Math.min(box.left, text.left), top: Math.min(box.top, text.top), right: Math.max(box.right, text.right), bottom: Math.max(box.bottom, text.bottom) } : text;
      }
    }
    if (box) return box;
    const p = ui.dockPicked;
    return p && p.right > p.left && p.bottom > p.top ? { left: p.left, top: p.top, right: p.right, bottom: p.bottom } : null;
  }
  const boxHits = (x, y, w, h, r) => !!r && x < r.right && r.left < x + w && y < r.bottom && r.top < y + h;
  const cardHits = (el, keep) => { if (!keep) return false; const b = el.getBoundingClientRect(); return boxHits(b.left, b.top, b.width, b.height, keep); };
  /** Gap between the card and the picked text: 0 when they overlap, else the separated-axis gap. */
  function dockClearance(el, keep) {
    if (!keep) return Infinity;
    const b = el.getBoundingClientRect();
    const sepX = Math.max(0, keep.left - b.right, b.left - keep.right);
    const sepY = Math.max(0, keep.top - b.bottom, b.top - keep.bottom);
    if (sepX === 0 && sepY === 0) return 0;
    if (sepX === 0) return sepY;
    if (sepY === 0) return sepX;
    return Math.hypot(sepX, sepY);
  }
  const dockOffWindow = (el) => { const b = el.getBoundingClientRect(); return b.top < -0.5 || b.left < -0.5 || b.bottom > innerHeight + 0.5 || b.right > innerWidth + 0.5; };
  const dockInsideMargins = (el) => { const b = el.getBoundingClientRect(), m = 12; return b.top >= m - 0.5 && b.left >= m - 0.5 && b.bottom <= innerHeight - m + 0.5 && b.right <= innerWidth - m + 0.5; };
  /** A new dock (open or Small card). Next and Previous do not call this, so they cannot re-arm the one scroll. */
  function beginDock(ui) {
    ui.dockTouched = false;
    ui.dockScrolledOnce = false;
    ui.dockLoadHold = 0;
    ui.dockFrozen = 0;
    ui.dockPlaced = false;
    ui.dockFitting = 0;
  }
  /** Grip (when it is on screen) plus the family row plus the foot bar, measured, not a fixed number. */
  function dockMinChrome(ui) {
    const grip = ui.el.querySelector(".t3x-font-dockgrip");
    const gs = grip ? getComputedStyle(grip) : null;
    const gripH = gs && gs.display !== "none" ? grip.getBoundingClientRect().height : 0;
    const family = ui.el.querySelector(".t3x-workspace-browse");
    const famH = family ? family.getBoundingClientRect().height : 0;
    const barH = ui.dockbar.getBoundingClientRect().height;
    return Math.ceil(gripH + famH + barH);
  }
  /** Room on his side: above the text when his top is above it, else below it. Zero when his top sits in the text. */
  function roomAt(el, keep) {
    const m = 12, top = el.getBoundingClientRect().top;
    if (!keep) return Math.max(0, innerHeight - m - top);
    if (top <= keep.top) return Math.max(0, keep.top - m - top);
    if (top >= keep.bottom) return Math.max(0, innerHeight - m - top);
    return 0;
  }
  /** His saved left and top. The top is not pulled down to fit the card's full height; a cap does that. */
  function applySavedSpot(el) {
    const spot = settings.popSpots.card;
    if (!spot) return;
    const m = 12, [x, y] = spotXY(el, spot);
    const left = clamp(x, m, Math.max(m, innerWidth - el.offsetWidth - m));
    const top = spot.ay === "t" ? Math.max(m, y) : y;
    Object.assign(el.style, { left: `${left}px`, top: `${top}px`, right: "", bottom: "" });
  }
  /** Pin to the larger gap, 12 px clear of the text and of the window. Does not write his saved spot. */
  function pinDockGap(el, keep) {
    const m = 12;
    // Dock spacing S5 (Andy, 15 Nov 2026): the gap is 12 px, so the card's edge stops m short of the text.
    const above = keep ? Math.max(0, keep.top - 2 * m) : 0;
    const below = keep ? Math.max(0, innerHeight - 2 * m - keep.bottom) : 0;
    const useAbove = !keep || above >= below;
    const cap = Math.min(600, Math.max(0, innerHeight - 2 * m));
    const gap = Math.floor(Math.min(cap, useAbove ? above : below));
    if (gap > 0 && gap < el.offsetHeight - 0.5) el.style.height = `${gap}px`;
    const top = useAbove ? m : Math.max(m, keep ? keep.bottom + m : m);
    moveBox(el, Math.max(m, innerWidth - el.offsetWidth - m), top, null, m);
  }
  function fitAutoDock(ui, keep) {
    const el = ui.el;
    if (dockClearance(el, keep) >= 12 && dockInsideMargins(el)) return;
    if (!settings.popMove) positionDock(el, keep);
    else {
      const avoid = areaRects(fontNav.role).slice(0, 120).map((c) => c.rect);
      const at = clearSpot(el.offsetWidth, el.offsetHeight, avoid, { vw: innerWidth, vh: innerHeight, m: 12, keep });
      moveBox(el, at.left, at.top, null, 12);
    }
    if (dockClearance(el, keep) >= 12 && dockInsideMargins(el)) return;
    pinDockGap(el, keep);
  }
  function fitSavedDock(ui, keep) {
    const el = ui.el;
    applySavedSpot(el);
    if (!(keep && cardHits(el, keep))) {
      if (!dockOffWindow(el)) return; // his spot stays, even inside 12 px of the text, while it misses the text
      const b = el.getBoundingClientRect();
      const left2 = clamp(b.left, 12, Math.max(12, innerWidth - b.width - 12));
      const top2 = clamp(b.top, 12, Math.max(12, innerHeight - b.height - 12));
      if (!keep || !boxHits(left2, top2, b.width, b.height, keep)) {
        Object.assign(el.style, { left: `${left2}px`, top: `${top2}px` });
        return;
      }
      applySavedSpot(el);
    }
    const room = roomAt(el, keep);
    if (room + 0.5 >= dockMinChrome(ui) && room >= 48) {
      const capH = Math.floor(room);
      if (capH < el.offsetHeight - 0.5) el.style.height = `${capH}px`;
      if (!keep || !cardHits(el, keep)) return;
    }
    pinDockGap(el, keep);
  }
  /** How short the frozen About box must go so the window, or the text under it, still has its 12 px. */
  function dockForcedHeight(ui, keep) {
    const m = 12, b = ui.el.getBoundingClientRect();
    let limit = innerHeight - m;
    if (keep && b.left < keep.right - 0.5 && keep.left < b.right - 0.5 && b.top < keep.top) limit = Math.min(limit, keep.top - m);
    const cap = Math.floor(limit - Math.max(b.top, m));
    if (cap < ui.dockFrozen - 0.5) return Math.max(48, cap);
    return null;
  }
  /** One 12 px keep-clear for the whole time the card is docked. Never writes settings.popSpots. */
  function fitDock(ui) {
    if (!ui || ui !== fontWorkspace || !ui.el?.open || ui.el.dataset.mode !== "dock" || !ui.dockPlaced) return;
    if (!(ui.el.offsetWidth > 0) || ui.dockFitting) return;
    ui.dockFitting = 1;
    try {
      const el = ui.el, keep = dockKeep(ui);
      if (ui.dockLoadHold) {
        el.style.height = `${ui.dockLoadHold}px`;
        padDockScroll(ui);
        syncDockCue(ui);
        return;
      }
      if (ui.dockFrozen) {
        // Dock spacing S5 (15 Nov 2026): keep About's box unless the window forces it shorter, and still stay 12 px clear.
        el.style.height = `${ui.dockFrozen}px`;
        const maxH = Math.max(48, Math.floor(innerHeight - 24));
        if (el.offsetHeight > maxH) el.style.height = `${maxH}px`;
        const saved = !!(settings.popMove && settings.popSpots.card);
        if (!saved) {
          const forced = dockForcedHeight(ui, keep);
          if (forced != null) el.style.height = `${forced}px`;
          // Keep an in-place shorten only when it stays 12 px clear and inside the window. A sliver that still covers the text, or sits off the window, is not a placement.
          const held = forced != null && (!keep || dockClearance(el, keep) >= 12) && dockInsideMargins(el);
          if (!held) el.style.height = `${Math.min(ui.dockFrozen, maxH)}px`;
          if (!held && dockOffWindow(el)) { const b = el.getBoundingClientRect(); moveBox(el, b.left, b.top, null, 12); }
          if (!held && (!keep || dockClearance(el, keep) < 12 || !dockInsideMargins(el))) fitAutoDock(ui, keep);
        } else fitSavedDock(ui, keep);
      } else {
        el.style.removeProperty("height");
        el.style.removeProperty("max-height");
        if (settings.popMove && settings.popSpots.card) fitSavedDock(ui, keep);
        else fitAutoDock(ui, keep);
      }
      padDockScroll(ui);
      scrollFailedOnce(ui);
      syncDockCue(ui);
    } finally { ui.dockFitting = 0; }
  }
  /** The failed sentence's one scroll: the Hide foot sits just above the bar. Once per dock, and only before a touch. */
  function scrollFailedOnce(ui) {
    if (!ui.dockSentence.classList.contains("t3x-font-docksentence-failed") || ui.dockScrolledOnce) return;
    ui.dockScrolledOnce = true;
    if (ui.dockTouched) return;
    const body = ui.el.querySelector(".t3x-font-workspace-body"), foot = ui.dockFoot;
    if (!body || !foot || foot.hidden || !foot.getClientRects().length) return;
    const own = () => { ui.dockOwnScroll = (ui.dockOwnScroll || 0) + 1; };
    if (getComputedStyle(ui.dockbar).position === "sticky") {
      const over = foot.getBoundingClientRect().bottom - ui.dockbar.getBoundingClientRect().top;
      if (over > 1) { own(); body.scrollTop += over; }
    } else if (foot.getBoundingClientRect().bottom > body.getBoundingClientRect().bottom + 1) { own(); body.scrollTop = body.scrollHeight; }
  }
  /** The ⌄ tab between the button before Done and Done. A wrapped bar keeps it off the buttons. */
  function placeDockCue(ui) {
    const bar = ui.dockbar, cue = ui.dockCue, tab = cue?.querySelector(".t3x-dock-cue-tab");
    const done = bar.querySelector(".t3x-font-done");
    const buttons = [...bar.querySelectorAll(":scope > .t3x-btn")].filter((b) => b.getClientRects().length);
    const before = buttons.filter((b) => b !== done).at(-1);
    if (!done || !before || !tab) { if (cue) cue.hidden = true; return; }
    const br = bar.getBoundingClientRect(), a = before.getBoundingClientRect(), d = done.getBoundingClientRect();
    const hits = (l, t, w, h) => buttons.some((b) => { const r = b.getBoundingClientRect(); return l < r.right - 0.4 && r.left < l + w - 0.4 && t < r.bottom - 0.4 && r.top < t + h - 0.4; });
    const sameRow = Math.abs((a.top + a.bottom) / 2 - (d.top + d.bottom) / 2) < Math.min(a.height, d.height) * 0.6;
    if (sameRow && d.left - a.right >= 8) {
      const left = a.right - br.left, width = d.left - a.right;
      Object.assign(cue.style, { left: `${left}px`, top: "0px", width: `${width}px`, height: `${br.height}px` });
      let centre = width / 2;
      if (hits(br.left + left + centre - 14, br.top - 1, 28, 9)) {
        const lo = 14, hi = width - 14;
        for (let c = lo; c <= hi; c += 1) if (!hits(br.left + left + c - 14, br.top - 1, 28, 9)) { centre = c; break; }
      }
      tab.style.setProperty("--tab-x", `${centre}px`);
      return;
    }
    const band = 12;
    const occ = buttons.map((b) => b.getBoundingClientRect()).filter((r) => r.top < br.top + band && r.bottom > br.top).map((r) => [r.left, r.right]).sort((p, q) => p[0] - q[0]);
    const gaps = [];
    let x = br.left;
    for (const [l, r] of occ) { if (l > x + 0.5) gaps.push([x, l]); x = Math.max(x, r); }
    if (br.right > x + 0.5) gaps.push([x, br.right]);
    const centre = (br.left + br.right) / 2;
    const fits = gaps.filter((g) => g[1] - g[0] >= 28);
    const pool = (fits.length ? fits : gaps).slice().sort((g, h) => Math.abs((g[0] + g[1]) / 2 - centre) - Math.abs((h[0] + h[1]) / 2 - centre));
    const gap = pool[0];
    if (!gap || gap[1] - gap[0] < 4) { cue.hidden = true; return; }
    Object.assign(cue.style, { left: `${gap[0] - br.left}px`, top: "0px", width: `${gap[1] - gap[0]}px`, height: `${band}px` });
    let tabLeft = (gap[0] + gap[1]) / 2 - 14;
    if (gap[1] - gap[0] >= 28) tabLeft = Math.min(Math.max(tabLeft, gap[0]), gap[1] - 28);
    else {
      let best = null;
      for (let x0 = br.left; x0 <= br.right - 28; x0 += 2) {
        if (hits(x0, br.top - 1, 28, 9)) continue;
        const dist = Math.abs(x0 + 14 - (gap[0] + gap[1]) / 2);
        if (!best || dist < best.dist) best = { x0, dist };
      }
      if (!best) { cue.hidden = true; return; }
      tabLeft = best.x0;
    }
    tab.style.setProperty("--tab-x", `${tabLeft + 14 - gap[0]}px`);
  }
  function syncDockCue(ui) {
    const cue = ui?.dockCue, body = ui?.el?.querySelector(".t3x-font-workspace-body");
    if (!cue || !body || ui.el.dataset.mode !== "dock" || !ui.el.open) return;
    if (body.scrollHeight - body.scrollTop - body.clientHeight <= 1) { cue.hidden = true; return; }
    cue.hidden = false;
    placeDockCue(ui);
  }
  /** The docked card's scroll keeps the foot bar's height clear (scroll-padding), recomputed as it changes. */
  function padDockScroll(ui) {
    const body = ui?.el.querySelector(".t3x-font-workspace-body");
    if (!body) return;
    const sticky = ui.el.dataset.mode === "dock" && getComputedStyle(ui.dockbar).position === "sticky";
    if (sticky) body.style.scrollPaddingBottom = `${Math.ceil(ui.dockbar.getBoundingClientRect().height)}px`;
    else body.style.removeProperty("scroll-padding-bottom");
  }
  let openLimitEditor = null;
  function limitButton(id) {
    const cfg = SECTION_LIMITS[id];
    const rule = settings[cfg.key];
    const value = rule.autoCap ? "Up to " + rule.value : rule.unit === "auto" ? (settings.fitSections ? "Auto" : "Auto (all)")
      : rule.unit === "all" ? "All" : rule.value + " " + shelfUnitLabel(rule.unit, rule.value);
    const key = "limit-" + id;
    return h("button", { type: "button", class: "t3x-so-limit", "data-focus": key,
      "aria-label": cfg.label + " limit, " + shelfRuleSummary(id, rule), "aria-expanded": String(openLimitEditor === id),
      title: shelfRuleSummary(id, rule), onclick: () => {
        openLimitEditor = openLimitEditor === id ? null : id;
        fillPopover(key);
        const target = pop?.el.querySelector('[data-shelf-setting="' + id + '"]') || pop?.el.querySelector('[data-focus="' + key + '"]');
        target?.scrollIntoView({ block: "nearest" });
      } }, value);
  }
  function limitEditor(id) {
    return openLimitEditor === id ? shelfLimitRow(id, SECTION_LIMITS[id].label) : null;
  }
  function fixedLimitRow(id) {
    return h("div", { role: "listitem" }, h("div", { class: "t3x-so-item t3x-so-fixed" },
      h("span", { class: "t3x-so-name", text: SECTION_LIMITS[id].label }), limitButton(id)), limitEditor(id));
  }
  function sectionOrderControl(grouped) {
    const orderKey = grouped ? "sectionOrder" : "ungroupedOrder";
    const order = grouped ? settings.sectionOrder : ungroupedOrder(settings);
    const defaults = grouped ? SECTION_ORDER_DEFAULT : UNGROUPED_DEFAULT;
    const isDef = defaults.every((id, i) => order[i] === id);
    const moveRow = (id, idx, delta) => {
      const next = order.slice();
      const dest = idx + delta;
      next.splice(dest, 0, ...next.splice(idx, 1));
      const moveUp = delta < 0 ? dest > 0 : dest === order.length - 1;
      change({ [orderKey]: next }, { focusOverride: (moveUp ? "sec-up-" : "sec-down-") + id });
    };
    return h("div", { class: "t3x-set t3x-so-box" },
      h("div", { class: "t3x-so-head" },
        h("span", { class: "t3x-set-label", text: "Section order & limits" }),
        h("button", {
          type: "button",
          class: "t3x-so-reset",
          "data-focus": "sec-order-reset",
          disabled: isDef,
          title: "Restore default section order",
          onclick: () => change({ [orderKey]: defaults }, { focusOverride: "sw-resultGroups" }),
        }, "Reset order"),
      ),
      h("div", { class: "t3x-note t3x-so-note", text: "Choose a limit beside each section. Drag or use ↑ ↓ to reorder. Pinned stays first." }),
      h("div", { class: "t3x-so-list", role: "list", "aria-label": "Sidebar section order" },
        fixedLimitRow("pinned"),
        order.map((id, idx) => {
          const meta = SECTION_LIMITS[id];
          const row = h("div", {
            class: "t3x-so-item",
            draggable: "true",
            "data-sec-id": id,
            ondragstart: (e) => {
              rgDragId = id;
              row.classList.add("t3x-so-dragging");
              try { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", id); } catch {}
            },
            ondragend: () => {
              rgDragId = null;
              row.classList.remove("t3x-so-dragging");
              row.parentElement?.querySelectorAll(".t3x-so-over").forEach((n) => n.classList.remove("t3x-so-over"));
            },
            ondragover: (e) => {
              if (!rgDragId || rgDragId === id) return;
              e.preventDefault();
              row.classList.add("t3x-so-over");
            },
            ondragleave: () => row.classList.remove("t3x-so-over"),
            ondrop: (e) => {
              e.preventDefault();
              row.classList.remove("t3x-so-over");
              const from = rgDragId || (e.dataTransfer?.getData?.("text/plain") || "");
              rgDragId = null;
              if (!order.includes(from) || from === id) return;
              const next = order.slice();
              next.splice(idx, 0, ...next.splice(order.indexOf(from), 1));
              change({ [orderKey]: next });
            },
          },
            h("span", { class: "t3x-so-grip", "aria-hidden": "true", text: "⠿" }),
            h("span", { class: "t3x-so-dot", "data-sec-dot": id, "aria-hidden": "true" }),
            h("span", { class: "t3x-so-name", text: meta.label }),
            limitButton(id),
            h("span", { class: "t3x-so-btns" },
              h("button", {
                type: "button",
                class: "t3x-so-mv",
                "data-focus": `sec-up-${id}`,
                disabled: idx === 0,
                "aria-label": `Move ${meta.label} up`,
                title: `Move ${meta.label} up`,
                onclick: (e) => { e.stopPropagation(); moveRow(id, idx, -1); },
              }, "↑"),
              h("button", {
                type: "button",
                class: "t3x-so-mv",
                "data-focus": `sec-down-${id}`,
                disabled: idx === order.length - 1,
                "aria-label": `Move ${meta.label} down`,
                title: `Move ${meta.label} down`,
                onclick: (e) => { e.stopPropagation(); moveRow(id, idx, 1); },
              }, "↓"),
            ),
          );
          return h("div", { role: "listitem" }, row, limitEditor(id),
            id === "active" && settings.foldOlder ? fixedLimitRow("older") : null);
        }),
      ),
      h("div", { class: "t3x-note t3x-note-flush", text: "Groups stay together. Open and focused threads stay visible. Settled filters loaded threads." }),
    );
  }
  function panelBody() {
    if (!catalog) loadCatalog();
    const list = findFitList();
    const grouped = settings.resultGroups && (!list || list.hasAttribute("data-t3x-rg-active") || !activeRows(list).length);
    return [
      h("header", { class: "t3x-pop-head" }, h("strong", { text: "✦ Add-ons" }),
        h("span", { class: "t3x-muted", text: lastState && !lastState.transportFailedAt ? "This Mac · service running" : "service not answering" })),
      checkBox(),
      h("button", {type:"button",class:"t3x-font-entry","data-focus":"open-fonts",onclick:e=>openFontWorkspace(e.currentTarget)},h("span",{text:"Fonts…"}),h("span",{class:"t3x-muted",text:fontsCustomized()?`${fontsCustomized()} customized`:"All T3 default"})),
      settings.fontPicker ? h("button", { type: "button", class: "t3x-btn t3x-font-pick-entry", "data-focus": "pick-font", onclick: () => startFontPick() }, "Pick a font from the screen") : null,
      fontPickList(),
      paused ? h("div", { class: "t3x-warn", text: "Add-ons paused after repeated errors. Press Shift-Cmd-R to retry." }) : null,
      h("details", { class: "t3x-more", open: settings.settingsOpen, ontoggle: (e) => { if (e.currentTarget.open !== settings.settingsOpen) { settings = readSettings(JSON.stringify({ ...settings, settingsOpen: e.currentTarget.open })); saveSettings(); } } },
      h("summary", { "data-focus": "more" }, h("span", { text: "Settings" })),
      h("section", {}, h("h3", { text: "Usage" }),
        sw(addonSettingLabel("usageHeader"), "usageHeader", where("header", "Shows small usage meters at the top right. Click for details.")),
        sw(addonSettingLabel("usageComposer"), "usageComposer", where("composer")),
        sw(addonSettingLabel("usageSidebar"), "usageSidebar", where("bars")),
        settings.usageSidebar ? sw(addonSettingLabel("usageSidebarShort"), "usageSidebarShort", `Tighter spacing while the window is under ${SHORT_WINDOW} px tall.`) : null,
        visibleLabs(currentViews()).some((v) => v.id === "agclaude") ? h("div", { class: "t3x-set" }, h("div", { class: "t3x-set-label", text: "Claude AG" }),
          h("div", { class: "t3x-radios", role: "radiogroup", "aria-label": "Claude AG" },
            CLAUDE_AG.map(([value, label]) => radio("claudeAg", value, settings.claudeAg, label, (v) => change({ claudeAg: v })))),
          h("div", { class: "t3x-note", text: "Claude and GPT in Antigravity. The line appears under Gemini once you\u2019ve used some. Only Full row adds it to the header and composer." })) : null,
        sw(addonSettingLabel("burnTells"), "burnTells", "Antigravity threads (Gemini and Claude AG) aren't measured. Estimated API cost equivalent; not your subscription charge.")),
      h("section", {}, h("h3", { text: "Handover" }),
        sw(addonSettingLabel("handoverButton"), "handoverButton", toolGates(lastState).handover ? "Adds a request to your message. You decide when to send it." : "needs the handover tool"),
        sw(addonSettingLabel("chainPill"), "chainPill", toolGates(lastState).handover ? "Shows a badge for threads with a handover record. It never starts a handover." : "needs the handover tool")),
      h("section", {}, h("h3", { text: "Sidebar" }),
        sw(addonSettingLabel("needsYou"), "needsYou", "Shows a red Needs you pill on threads whose latest reply footer lists open items for you."),
        sw("Thread settle states", "settleStates", "Shows Read first and Don't settle. Keep a reply open or mark it done."),
        sw("Closed group previews", "groupPreviews", "Show up to two threads that need attention, plus status counts. Click a name to open it."),
        sw("Result status groups", "resultGroups", "Groups open threads by status. Turn off to use Active and Older instead."),
        sw("Auto-fit sections", "fitSections", "Fits sections set to Auto into the remaining space. Manual limits take priority. All shows every loaded row."),
        sectionOrderControl(grouped),
        sw(addonSettingLabel("compactThreads"), "compactThreads", "Puts the project icon beside the title. Hover for the project and branch."),
        nativeTitles ? h("div", { class: "t3x-note t3x-note-flush", text: "Choose one or two title lines in T3 Settings → Appearance → Sidebar thread rows." })
          : sw(addonSettingLabel("oneRowTitles"), "oneRowTitles", "Long titles end in \u2026 but keep a trailing number like (2). Off: titles wrap only as needed, "
          + (settings.compactThreads ? "up to the lines picked below." : "in full (pick a limit with compact threads on).")),
        !nativeTitles && settings.compactThreads && !settings.oneRowTitles ? h("div", { class: "t3x-set" }, h("div", { class: "t3x-set-label t3x-indent-label", text: "Lines at most" }),
          h("div", { class: "t3x-radios", role: "radiogroup", "aria-label": "Lines at most" },
            TITLE_LINES.map((n) => radio("titleLines", n, settings.titleLines, n === "unlimited" ? "No limit" : `${n} lines`, (v) => change({ titleLines: v }))))) : null,
        sw("Pinned label and line", "pinnedLabel", "A small \u201cPinned\u201d label above pinned threads and a line below them."),
        sw("Gaps by time", "timeGaps", "A small gap between threads last active 25+ min apart, instead of lines between rows."),
        grouped ? null : sw(addonSettingLabel("foldOlder"), "foldOlder", (settings.olderAfter === "auto"
          ? "Auto: threads idle well past your newest few (by gaps in activity) fold under one \u201cOlder\u201d header."
          : `Threads last active more than ${OLDER_AFTER.find(([v]) => v === settings.olderAfter)[3]} ago fold under one \u201c${olderTitle(settings.olderAfter)}\u201d header. Auto groups by gaps in activity instead.`)
          + " The open thread and rows showing a status (Working, Done\u2026) stay out."),
        !grouped && settings.foldOlder ? h("div", { class: "t3x-set" }, h("div", { class: "t3x-set-label t3x-indent-label", text: "Older than" }),
          h("div", { class: "t3x-radios", role: "radiogroup", "aria-label": "Older than" },
            OLDER_AFTER.map(([value, , label]) => radio("olderAfter", value, settings.olderAfter, label, (v) => change({ olderAfter: v }))))) : null,
        settings.compactThreads ? null : [
          sw("Tighter rows", "tighter"),
          sw("Model icon beside the title", "inlineIcon", "Only on rows whose last line held nothing else."),
          sw("Project name in full", "projectFull", "Wraps instead of ending in \u2026; the status stays on the right."),
        ],
        sw("Stronger section headers", "workingHeader", "Working in blue with tinted threads, Snoozed in amber, Settled with a firm grey line."),
        sw("Christmas hats on snoozed threads", "snoozedHat", "A crooked Santa hat with holly on each snoozed thread's icon; keeps the project icon visible."),
        sw("Checkmarks on settled threads", "settledDone", "A green done section with solid checkmarks and a soft sage tint; hover reveals the project icon with a corner check."),
        sw("Last message time on all threads", "showLastMessageTime", "Even in Settled, 2h means the last message was two hours ago. Hover over the row for exact times. Without local data, T3 keeps its own time."),
        sw("Double-click to fit titles", "fitTitles", "Double-click the left sidebar edge to show full thread titles. Double-click again for the narrowest width.", D.documentElement.dataset.t3SidebarMode === "native"),
        sw("Auto-hide in narrow windows", "narrowAutoHide", "T3's own behaviour: under 768 px wide, the sidebar hides and opens over the chat. Off: it stays beside the chat, narrowed to keep 640 px for the chat."),
        h("div", { class: "t3x-set" }, h("div", { class: "t3x-set-label", text: addonSettingLabel("marker") }),
          h("div", { class: "t3x-radios", role: "radiogroup", "aria-label": addonSettingLabel("marker") },
            radio("marker", "bar", settings.marker, "Bar + bold", (v) => change({ marker: v })),
            radio("marker", "outline", settings.marker, "Outline", (v) => change({ marker: v })),
            radio("marker", "off", settings.marker, "Off", (v) => change({ marker: v }))))),
      h("section", {}, h("h3", { text: "Replies" }),
        h("details", { class: "t3x-made-more t3x-old-lists", open: pop?.el.querySelector(".t3x-old-lists")?.open },
          h("summary", { "data-focus": "old-lists", text: "Older reply lists" }),
          h("div", { class: "t3x-note t3x-note-flush", text: "These settings only affect older footers with lists. Current replies use Status, Needs you and Meta." }),
          h("div", { class: "t3x-set" }, h("div", { class: "t3x-set-label", text: "Footer team list" }),
            h("div", { class: "t3x-radios t3x-col t3x-indent", role: "radiogroup", "aria-label": "Footer team list" },
              FOOTER_TEAM.map(([value, label]) => radio("footerTeam", value, settings.footerTeam, label, (v) => change({ footerTeam: v }))))),
          h("div", { class: "t3x-set" }, h("div", { class: "t3x-set-label", text: "Footer Made so far list" }),
            h("div", { class: "t3x-radios t3x-col t3x-indent", role: "radiogroup", "aria-label": "Footer Made so far list" },
              FOOTER_MADE_MODES.map(([value, label]) => radio("footerMade", value, settings.footerMade, label, (v) => change({ footerMade: v }))))),
          h("div", { class: "t3x-set" }, h("div", { class: "t3x-set-label", text: "Grouping" }),
            h("div", { class: "t3x-radios t3x-indent", role: "radiogroup", "aria-label": "Made so far grouping" },
              FOOTER_MADE_GROUPS.map(([value, label]) => radio("footerMadeGroup", value, settings.footerMadeGroup, label, (v) => change({ footerMadeGroup: v }))))),
          h("div", { class: "t3x-set" }, h("div", { class: "t3x-set-label", text: "Type badges" }),
            h("div", { class: "t3x-radios t3x-indent", role: "radiogroup", "aria-label": "Made so far type badges" },
              FOOTER_MADE_BADGES.map(([value, label]) => radio("footerMadeBadges", value, settings.footerMadeBadges, label, (v) => change({ footerMadeBadges: v })))))),
        h("details", { class: "t3x-made-more", open: settings.footerMadeMoreOpen, ontoggle: (e) => { if (e.currentTarget.open !== settings.footerMadeMoreOpen) { settings = readSettings(JSON.stringify({ ...settings, footerMadeMoreOpen: e.currentTarget.open })); saveSettings(); } } },
          h("summary", {}, h("span", { text: "Display & mini-viewer" })),
          h("div", { class: "t3x-set" }, h("div", { class: "t3x-set-label", text: "Floating mini-viewer" }),
            h("div", { class: "t3x-radios t3x-col t3x-indent", role: "radiogroup", "aria-label": "Made so far floating mini-viewer" },
              FOOTER_MADE_PREVIEWS.map(([value, label]) => radio("footerMadePreview", value, settings.footerMadePreview, label, (v) => change({ footerMadePreview: v }))))),
          sw("Also enable on all reply links", "footerMadePreviewAll", "Opt-in: hover Float button and ⌥-click on links outside Made so far too."))),
      h("section", {}, h("h3", { text: "Thread details" }),
        sw("Float over the chat", "detailsFloat", settings.chatAutoSize
          ? "Turn on to use the padlock and Auto-hide."
          : "The docked card sits over the chat instead of pushing the text left. Off: T3’s own layout."),
        h("div", { class: "t3x-set" }, h("div", { class: "t3x-set-label", text: "When open" }),
          h("div", { class: "t3x-radios", role: "radiogroup", "aria-label": "Thread details when open" },
            [["locked", "Locked"], ["auto", "Auto-hide"]].map(([value, label]) => {
              const r = radio("detailsMode", value, settings.detailsMode, label, (v) => change({ detailsMode: v }));
              r.disabled = !settings.detailsFloat; // greyed while the card doesn't float; the saved choice stays
              return r;
            }))),
        h("div", { class: "t3x-note t3x-note-flush", text: settings.chatAutoSize
          ? "Locked keeps details beside the chat. Auto-hide shows them over the chat when you hover over the details button or press ↓ on it."
          : "Locked: the card stays over the top-right of the chat. Auto-hide: it tucks away and shows while you point at the lined-paper button, the padlock or the card, or press ↓ on the lined-paper button." }),
        sw("Auto-size chat between panels", "chatAutoSize", "Messages, charts and the reply box change width together. Locked details count as a panel."),
        settings.chatAutoSize ? h("div", { class: "t3x-set" },
          h("div", { class: "t3x-set-label t3x-indent-label", text: "Maximum width" }),
          h("div", { class: "t3x-radios t3x-width-limits", role: "radiogroup", "aria-label": "Maximum chat width" },
            CHAT_WIDTH_LIMITS.map(([value, label]) => radio("chatWidthLimit", value, settings.chatWidthLimit, label, (v) => change({ chatWidthLimit: v })))),
          h("div", { class: "t3x-note", text: "Follow T3 uses your chat width setting. Always full uses all available space." })) : null,
        sw("Center chat when locked", "detailsCenter", settings.chatAutoSize
          ? "Auto-size already centers the chat. Turn it off to use this setting."
          : "Move messages and the reply box into the space between the sidebar and the card without narrowing them.",
          settings.chatAutoSize || !settings.detailsFloat || settings.detailsMode !== "locked")),
      h("section", {}, h("h3", { text: "Popups" }),
        sw("Move popups out of the way", "popMove", "Drag a popup by its top bar (⠿); it reopens there. Double-click the bar, or press Home on ⠿, to put it back. Fonts stops dimming the screen and gets a Small card button.")),
      h("section", {}, h("h3", { text: "Fonts on screen" }),
        sw("Pick from screen", "fontPicker", "Hover any text to see which Fonts area controls it; click it to change that font."),
        settings.fontPicker ? [
          sw("Change it beside the text", "fontPickDock", "A picked area opens as a small Fonts card next to the text, without dimming the screen. Off: the full Fonts window opens."),
          sw("Shift labels everything", "fontPickLabels", "While picking, hold Shift to label every Fonts area on screen."),
        ] : null,
        sw("Show on screen", "fontShowOnScreen", "In Fonts, outline every place an area applies.")),
      h("footer", { class: "t3x-pop-foot" },
        h("button", { type: "button", class: "t3x-btn", "data-focus": "reset", onclick: () => change(null) }, "Reset defaults"),
        h("span", { class: "t3x-muted" }, "Remove everything: see ", h("code", { text: "t3-extras/README.md" })))),
    ];
  }
  panelBody.label = "Add-ons";
  function openPanel(btn) {
    openLimitEditor = null;
    openPopover(btn, "panel", panelBody, { width: 360 });
  }
  function patchTouchesFonts(patch) {
    if (patch === null) return true;
    for (const k of Object.keys(patch)) {
      if (k.startsWith("font") || k === "printOnly" || k === "showPartly" || k === "showHidden" || k === "hiddenFonts") return true;
    }
    return false;
  }
  function change(patch, opts = {}) {
    const before = settings;
    const wasTeam = settings.footerTeam;
    const prevSnoozed = settings.snoozedRule, prevSettled = settings.settledRule, prevFit = settings.fitSections, prevRg = settings.resultGroups;
    settings = patch === null ? readSettings("{}") : readSettings(JSON.stringify({ ...settings, ...patch }));
    resetChangedSectionLimits(before);
    if (patch === null) openLimitEditor = null;
    if (patch === null || prevFit !== settings.fitSections || prevRg !== settings.resultGroups) {
      resetFitExpandState();
      clearFitHeightCache();
      if (patch === null) {
        rgWorkingOpen = true;
        try { localStorage.removeItem(WORKING_FALLBACK_OPEN_KEY); } catch {}
      }
    } else if (patch && (patchTouchesFonts(patch) || ["groupPreviews", "compactThreads", "oneRowTitles", "titleLines", "tighter", "inlineIcon", "projectFull", "timeGaps", "workingHeader", "needsYou", "settleStates", "resultGroups", "sectionOrder", "ungroupedOrder", "resultGroupOpen", "snoozedHat", "settledDone", "showLastMessageTime"].some((k) => Object.prototype.hasOwnProperty.call(patch, k)))) {
      clearFitHeightCache();
    }
    if (patch === null || !shelfRuleEqual(prevSnoozed, settings.snoozedRule)) {
      shelfExpandedAll.snoozed = false;
      fitExpanded.snoozed = false;
      fitTookShelf.snoozed = false;
    }
    if (patch === null || !shelfRuleEqual(prevSettled, settings.settledRule)) {
      shelfExpandedAll.settled = false;
      fitExpanded.settled = false;
      fitTookShelf.settled = false;
      shelfPendingNativeMoreFocus = false;
      clearShelfNativeMorePending();
    }
    pruneSizeBack();
    if (settings.footerTeam === "always-show" && wasTeam !== "always-show") {
      try {
        footerPass(D, "always-show", footerSeen);
      } catch (e) {
        noteError("footer", e);
      }
    }
    saveSettings();
    applyRootAttrs();
    try { enhanceMadeLists(D, { group: settings.footerMadeGroup, ownAttr: OWN }); } catch {}
    if (settings.footerMadePreview !== "hover-alt") hideMadeFloat();
    if (patchTouchesFonts(patch)) applyFonts();
    if (settings.burnTells) fetchBurn();
    else burnData = null;
    if (settings.needsYou) fetchNeeds();
    else needsData = null;
    if (settings.settleStates || settings.resultGroups) fetchSettle();
    else settleData = null;
    if (needsMessageTimes(settings)) fetchThreadTimes();
    else threadTimesData = null;
    render({ user: true });
    // Rebuilding the panel throws away an open font menu. The pill has already updated that row; the
    // menu's blur applies the rebuild once it has closed.
    if (pop?.kind === "panel" && !fontSelectOpen()) {
      if (opts.deferFill) panelRebuildPending = true;
      else {
        panelRebuildPending = false;
        suppressShelfCommit = true;
        try { fillPopover(opts.focusOverride, Boolean(opts.preferForward)); } finally { suppressShelfCommit = false; }
      }
    }
    if (pop && patch && Object.prototype.hasOwnProperty.call(patch, "popMove")) place();
    if (patch && Object.prototype.hasOwnProperty.call(patch, "narrowAutoHide")) refreshNarrowSidebar(D, reactFiber);
    syncFontWorkspace();
  }
  // One row per font you picked (areas that follow it listed beside it). Clicking a name opens Fonts there.
  function openFontsAt(id, trigger) {
    if (fontWorkspace) return selectFontArea(id);
    fontNav.role = id; fontNav.editor = true; fontNav.returns.length = 0;
    openFontWorkspace(trigger);
  }
  // ---------- Find fonts on screen: one inspector ----------
  // Hover names the Fonts area that controls the text under the pointer; holding Shift labels every
  // area on screen; a click opens Fonts on that area, docked beside the text so changes show live;
  // "Show on screen" outlines where an area applies. Ownership is read from the live CSS: the add-on's
  // own <html> attributes are switched for a synchronous probe and restored before any frame paints.
  // An area is named only when switching that one area on (the others as they are) gives the text its face.
  const AREA_TARGETS = Object.fromEntries(FONT_AREAS.map((a) => [a.id, (a.targets || []).map(([k]) => k)]));
  const ALIAS_ROLE = Object.fromEntries(FONT_ROLES.map((r) => [r.alias, r.id]));
  const PROBE_ATTRS = [...FONT_ROLES.map((r) => r.attr), ...TARGETS.map((t) => `data-t3x-ft-${t}`)];
  const PICK_EVENTS = ["pointerdown", "mousedown", "pointerup", "mouseup", "click", "dblclick", "auxclick", "contextmenu"];
  const roleAttrs = (id) => [ROLE[id].attr, ...AREA_TARGETS[id].map((t) => `data-t3x-ft-${t}`)];
  const roleOfFamily = (family) => ALIAS_ROLE[String(family).split(",")[0].trim().replace(/^["']|["']$/g, "")] ?? null;
  /** The area whose face each element shows, per state: null = as now, else {add, drop} attributes.
   *  Inside an inspector session transitions stay off throughout, so restoring can settle lazily. */
  function probeAreas(states, els) {
    const root = D.documentElement, session = root.hasAttribute("data-t3x-probing"), saved = PROBE_ATTRS.map((a) => [a, root.getAttribute(a)]);
    const put = () => { for (const [a, v] of saved) if (root.getAttribute(a) !== v) (v === null ? root.removeAttribute(a) : root.setAttribute(a, v)); };
    const read = () => els.map((el) => (el.isConnected ? roleOfFamily(getComputedStyle(el).fontFamily) : null));
    const out = [];
    try {
      for (const st of states) {
        put();
        if (st && !session && !root.hasAttribute("data-t3x-probing")) root.setAttribute("data-t3x-probing", "");
        for (const a of st?.drop || []) root.removeAttribute(a);
        for (const a of st?.add || []) if (!root.hasAttribute(a)) root.setAttribute(a, "");
        out.push(read());
      }
    } finally {
      put();
      if (!session && root.hasAttribute("data-t3x-probing")) { read(); root.removeAttribute("data-t3x-probing"); } // settle with transitions off
    }
    return out;
  }
  /** Each element's owning area: { role, active } (active: it shows that area's face now), or null.
   *  `cache` (element → owner) is reused and filled; `thorough: false` leaves rare cases uncached. */
  function areaOwners(els, { cache = null, thorough = true } = {}) {
    const res = els.map((el) => (cache?.has(el) ? cache.get(el) : undefined));
    const todo = els.flatMap((_, i) => (res[i] === undefined ? [i] : [])), sub = todo.map((i) => els[i]);
    if (!sub.length) return res;
    const [now] = probeAreas([null], sub), rest = sub.flatMap((_, k) => (now[k] ? [] : [k])); // as now: no restyle
    const all = sub.map(() => null);
    if (rest.length) probeAreas([{ add: PROBE_ATTRS }], rest.map((k) => sub[k]))[0].forEach((r, n) => { all[rest[n]] = r; });
    let open = [];
    sub.forEach((_, k) => { res[todo[k]] = now[k] ? { role: now[k], active: true } : null; if (!now[k] && all[k]) open.push(k); });
    // With every area on, precedence can differ from one area alone: verify each candidate on its own.
    const settle = (ids) => {
      if (!open.length || !ids.length) return;
      const got = probeAreas(ids.map((id) => ({ add: roleAttrs(id) })), open.map((k) => sub[k]));
      open = open.filter((k, j) => {
        const first = ids.findIndex((id, n) => got[n][j] === id), pref = ids.indexOf(all[k]);
        const n = pref >= 0 && got[pref][j] === all[k] ? pref : first;
        if (n < 0) return true;
        res[todo[k]] = { role: ids[n], active: false };
        return false;
      });
    };
    const tried = [...new Set(open.map((k) => all[k]))];
    settle(tried);
    if (thorough) settle(FONT_ROLES.map((r) => r.id).filter((id) => !tried.includes(id)));
    else for (const k of open) res[todo[k]] = undefined; // a later single lookup checks these fully
    if (cache) todo.forEach((i) => { if (res[i] !== undefined) cache.set(els[i], res[i]); });
    return res.map((r) => r ?? null);
  }
  /** The area's "Applies to" box that covers `el`, if the area has such boxes. */
  function areaTargetOf(el, id) {
    const keys = AREA_TARGETS[id];
    if (!keys.length) return null;
    const others = (t) => keys.filter((k) => k !== t).map((k) => `data-t3x-ft-${k}`);
    const got = probeAreas(keys.map((t) => ({ add: [ROLE[id].attr, `data-t3x-ft-${t}`], drop: others(t) })), [el]);
    const k = got.findIndex(([r]) => r === id);
    return k < 0 ? null : keys[k];
  }
  function textUnder(x, y) {
    const pos = D.caretPositionFromPoint?.(x, y), range = pos ? null : D.caretRangeFromPoint?.(x, y);
    const node = pos ? pos.offsetNode : range?.startContainer, offset = pos ? pos.offset : range?.startOffset ?? 0;
    if (!node || node.nodeType !== 3 || !node.data.trim()) return null;
    const el = node.parentElement;
    if (!el || el.closest(`[${OWN}="pick"], .t3x-font-workspace`)) return null;
    // Caret lookups snap to the nearest text; require the pointer to be on a character.
    const r = D.createRange();
    for (const k of [offset, offset - 1]) {
      if (k < 0 || k >= node.data.length) continue;
      r.setStart(node, k); r.setEnd(node, k + 1);
      for (const q of r.getClientRects()) if (x >= q.left - 1 && x <= q.right + 1 && y >= q.top - 1 && y <= q.bottom + 1) return { el, ch: node.data[k] };
    }
    return null;
  }
  /** What the pointer is on: the element, its outline (largest same-area ancestor, size-capped) and owner. */
  function selectionFor(el, cache) {
    const chain = [];
    for (let n = el; n && n !== D.body && chain.length < 8; n = n.parentElement) chain.push(n);
    const owners = areaOwners(chain, { cache }), owner = owners[0];
    let region = el;
    if (owner) for (let i = 1; i < chain.length && owners[i]?.role === owner.role; i++) {
      const b = chain[i].getBoundingClientRect();
      if (b.height > innerHeight * 0.6 || b.width > innerWidth * 0.9) break;
      region = chain[i];
    }
    return { el, region, owner };
  }
  function visibleTextElements(limit = 1500) {
    const out = new Set(), vw = innerWidth, vh = innerHeight;
    const off = (b) => b.bottom <= 0 || b.top >= vh || b.right <= 0 || b.left >= vw;
    const walker = D.createTreeWalker(D.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, { acceptNode(n) {
      if (n.nodeType === 3) return n.data.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
      if (n.matches(`[${OWN}="pick"], .t3x-font-workspace, script, style, noscript, template`)) return NodeFilter.FILTER_REJECT;
      const b = n.getBoundingClientRect();
      return b.width && b.height && off(b) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
    } });
    for (let n = walker.nextNode(); n && out.size < limit; n = walker.nextNode()) {
      const b = n.parentElement.getBoundingClientRect();
      if (b.width && b.height && !off(b)) out.add(n.parentElement);
    }
    return [...out];
  }
  const clipRect = (b) => { const l = Math.max(0, b.left), t = Math.max(0, b.top), r = Math.min(innerWidth, b.right), btm = Math.min(innerHeight, b.bottom); return r > l && btm > t ? { left: l, top: t, right: r, bottom: btm } : null; };
  const near = (a, b, m) => a.left - m < b.right && b.left - m < a.right && a.top - m < b.bottom && b.top - m < a.bottom;
  /** Same-area elements that touch merge into one outline, so a table or a reply gets one label. */
  function areaClusters(els, owners) {
    const clusters = [];
    els.forEach((el, i) => {
      const o = owners[i], b = o && clipRect(el.getBoundingClientRect());
      if (!b) return;
      let c = clusters.find((c) => c.owner.role === o.role && near(c.rect, b, 12));
      if (!c) clusters.push((c = { owner: o, el, rect: { ...b } }));
      else Object.assign(c.rect, { left: Math.min(c.rect.left, b.left), top: Math.min(c.rect.top, b.top), right: Math.max(c.rect.right, b.right), bottom: Math.max(c.rect.bottom, b.bottom) });
    });
    return clusters;
  }
  const placeBox = (node, b, pad = 2) => Object.assign(node.style, { left: `${b.left - pad}px`, top: `${b.top - pad}px`, width: `${b.right - b.left + 2 * pad}px`, height: `${b.bottom - b.top + 2 * pad}px` });

  /** Frames swallow pointer and key events, so while inspecting each visible frame gets an owned cover. */
  function shieldFrames(s) {
    for (const cover of s.shields?.keys() ?? []) cover.remove(); // keys are our covers; values are T3's frames
    s.shields = new Map();
    for (const frame of D.querySelectorAll("iframe")) {
      const b = clipRect(frame.getBoundingClientRect());
      if (!b || frame.closest(`[${OWN}]`)) continue;
      const cover = h("div", { class: "t3x-pick-shield" });
      placeBox(cover, b, 0);
      s.shields.set(cover, frame);
      s.layer.prepend(cover);
    }
    if (D.activeElement?.tagName === "IFRAME") D.activeElement.blur(); // Esc must reach the picker
  }
  const frameOwner = (frame) => (isVizFrame(frame) ? { role: "viz", active: D.documentElement.hasAttribute(ROLE.viz.attr) } : null);
  const vizFrameClusters = () => [...D.querySelectorAll("iframe")].filter(isVizFrame).flatMap((frame) => { const rect = clipRect(frame.getBoundingClientRect()); return rect ? [{ owner: frameOwner(frame), el: frame, rect }] : []; });
  let inspector = null;
  function endInspector() {
    const s = inspector;
    if (!s) return;
    inspector = null;
    for (const [type, fn] of s.listeners) W.removeEventListener(type, fn, true);
    cancelAnimationFrame(s.raf);
    clearTimeout(s.timer);
    s.layer.remove();
    D.documentElement.removeAttribute("data-t3x-picking");
    D.documentElement.removeAttribute("data-t3x-probing");
    s.onEnd?.();
  }
  function beginInspector(onEnd) {
    endInspector();
    const s = { layer: h("div", { [OWN]: "pick", class: "t3x-pick" }), listeners: [], raf: 0, timer: 0, onEnd };
    s.on = (type, fn) => { const g = guarded(`pick-${type}`, fn); W.addEventListener(type, g, true); s.listeners.push([type, g]); };
    s.bar = (text, button) => {
      const bar = h("div", { class: "t3x-pick-bar", "data-pick-ui": "" }, grip("this bar"), h("span", { text }), h("button", { type: "button", class: "t3x-btn", onclick: () => endInspector() }, button));
      movable(bar, () => ({ kind: "pickbar", reset: () => { bar.removeAttribute("data-t3x-moved"); for (const k of ["left", "right", "top", "bottom"]) bar.style.removeProperty(k); }, done: () => pinBar(bar, settings.popSpots.pickbar) }), ".t3x-pick-bar");
      const spot = settings.popMove && settings.popSpots.pickbar;
      if (spot) queueMicrotask(() => { if (bar.isConnected) { bar.setAttribute("data-t3x-moved", ""); pinBar(bar, spot); } }); // once the caller has placed it
      // Its text changes ("Reading this screen's fonts…", then the hint): pinned by its spot's own edges, it grows
      // away from them, and a size change re-checks that it still fits.
      new ResizeObserver(guarded("pick-bar-size", () => {
        const sp = settings.popMove && settings.popSpots.pickbar;
        if (sp && bar.isConnected && bar.hasAttribute("data-t3x-moved") && !bar.hasAttribute("data-t3x-dragging")) pinBar(bar, sp);
      })).observe(bar);
      return bar;
    };
    s.on("resize", () => { // a moved bar stays in reach when the window shrinks
      const spot = settings.popMove && settings.popSpots.pickbar;
      if (spot) for (const bar of s.layer.querySelectorAll(".t3x-pick-bar[data-t3x-moved]")) pinBar(bar, spot);
    });
    D.body.append(s.layer);
    D.documentElement.setAttribute("data-t3x-probing", ""); // transitions off while probing (see probeAreas)
    inspector = s;
    return s;
  }
  function areaLine(sel) {
    if (!sel.owner) return [sel.digit ? "Digits 0–9 keep T3's font" : "Not one of the Fonts areas", "Code, controls and some app text keep T3's font; change it in T3's settings."];
    const { role, active } = sel.owner, bits = [fontSummary(role)];
    if (!active && D.documentElement.hasAttribute(ROLE[role].attr)) bits.push("not applied here: one of its Applies to boxes is off");
    if (sel.digit) bits.push("digits 0–9 keep T3's font");
    bits.push("click to change");
    return [fontArea(role).label, bits.join(" · ")];
  }
  function drawPick(s) {
    const sel = s.labels ? null : s.sel, b = sel && clipRect(sel.region.getBoundingClientRect()); // labels replace the hover tag
    s.box.hidden = s.tag.hidden = !b;
    if (!b) return;
    placeBox(s.box, b);
    const [name, detail] = areaLine(sel);
    s.tag.replaceChildren(h("strong", { text: name }), h("span", { text: detail }));
    const w = s.tag.offsetWidth, ht = s.tag.offsetHeight;
    const top = b.bottom + 8 + ht <= innerHeight - 8 ? b.bottom + 8 : Math.max(8, b.top - 8 - ht);
    Object.assign(s.tag.style, { left: `${Math.min(Math.max(8, b.left), innerWidth - w - 8)}px`, top: `${top}px` });
  }
  // Which areas show a face right now; a font finishing its load mid-session changes it.
  const probeSignature = () => PROBE_ATTRS.filter((a) => D.documentElement.hasAttribute(a)).join(" ");
  function freshOwners(s) {
    const sig = probeSignature();
    if (s.sig !== sig) { s.sig = sig; s.owners.clear(); }
    return s.owners;
  }
  function hoverAt(s, fresh = false) {
    if (s.x === undefined) return;
    const hit = textUnder(s.x, s.y);
    let sel = null;
    if (hit) {
      sel = { ...selectionFor(hit.el, fresh ? null : freshOwners(s)), digit: /[0-9]/.test(hit.ch) }; // a click re-reads its text
    } else {
      const under = D.elementFromPoint(s.x, s.y), frame = s.shields?.get(under) ?? (under?.tagName === "IFRAME" ? under : null);
      if (frame) sel = { el: frame, region: frame, owner: frameOwner(frame) };
    }
    s.sel = sel;
    drawPick(s);
  }
  function showLabels(s) {
    s.labels?.remove();
    s.labels = h("div", { class: "t3x-pick-labels" });
    const els = visibleTextElements(), placed = [];
    for (const c of [...areaClusters(els, areaOwners(els, { cache: freshOwners(s), thorough: false })), ...vizFrameClusters()]) {
      const outline = h("div", { class: "t3x-pick-area" });
      placeBox(outline, c.rect, 1);
      s.labels.append(outline);
      if (placed.length >= 40 || c.rect.bottom - c.rect.top < 8) continue;
      const text = fontArea(c.owner.role).label, w = text.length * 6.6 + 14, ht = 18;
      let spot = null;
      for (const dy of [-ht - 2, 0, ht, 2 * ht]) {
        const r = { left: Math.min(Math.max(2, c.rect.left), innerWidth - w - 2), top: Math.max(2, c.rect.top + dy) };
        r.right = r.left + w; r.bottom = r.top + ht;
        if (!placed.some((p) => near(p, r, 1))) { spot = r; break; }
      }
      if (!spot) continue;
      placed.push(spot);
      const label = h("button", { type: "button", class: "t3x-pick-label", "data-pick-ui": "", onclick: () => pickChosen({ el: c.el, region: c.el, rect: c.rect, owner: c.el.tagName === "IFRAME" ? frameOwner(c.el) : areaOwners([c.el])[0] }) }, text); // re-read: a font may have loaded since
      Object.assign(label.style, { left: `${spot.left}px`, top: `${spot.top}px` });
      s.labels.append(label);
    }
    s.layer.insertBefore(s.labels, s.box);
    s.hint.textContent = "Click a label or text to change its font · Esc to stop";
    drawPick(s);
  }
  function hideLabels(s) {
    if (!s.labels) return;
    s.labels.remove();
    s.labels = null;
    s.hint.textContent = s.hintText;
    drawPick(s);
  }
  function startFontPick() {
    if (!settings.fontPicker || disposed) return;
    closePopover();
    closeFontWorkspace(false);
    const s = beginInspector();
    s.owners = new Map(); // element → owner, read once per screen so hovering stays instant
    D.documentElement.setAttribute("data-t3x-picking", "");
    s.box = h("div", { class: "t3x-pick-box", hidden: true });
    s.tag = h("div", { class: "t3x-pick-tag", role: "status", "aria-live": "polite", hidden: true });
    s.hintText = `Click text to change its font${settings.fontPickLabels ? " · hold Shift to label everything" : ""} · Esc to stop`;
    const bar = s.bar(s.hintText, "Stop");
    s.hint = bar.querySelector(":scope > span"); // the text, not the ⠿ before it
    s.layer.append(s.box, s.tag, bar);
    shieldFrames(s);
    // Read the visible screen (text and its nearby containers) once, after the bar has painted.
    const prefetch = () => {
      if (inspector !== s) return;
      const els = new Set();
      for (const el of visibleTextElements()) for (let n = el, d = 0; n && n !== D.body && d < 4; n = n.parentElement, d++) els.add(n);
      areaOwners([...els], { cache: freshOwners(s), thorough: false });
      s.hint.textContent = s.labels ? s.hint.textContent : s.hintText;
      schedule(); // show the tag for wherever the pointer already is
    };
    s.hint.textContent = "Reading this screen's fonts…";
    s.raf = requestAnimationFrame(() => { s.raf = 0; s.timer = setTimeout(guarded("pick-read", prefetch), 0); });
    const schedule = () => { if (!s.raf) s.raf = requestAnimationFrame(() => { s.raf = 0; if (inspector === s) hoverAt(s); }); };
    s.on("pointermove", (e) => { s.x = e.clientX; s.y = e.clientY; schedule(); });
    const moved = () => {
      shieldFrames(s);
      schedule();
      clearTimeout(s.timer);
      s.timer = setTimeout(guarded("pick-read", () => { prefetch(); if (inspector === s && s.labels) showLabels(s); }), 200);
    };
    s.on("scroll", moved);
    s.on("resize", moved);
    for (const type of PICK_EVENTS) s.on(type, (e) => {
      if (e.target?.closest?.("[data-pick-ui]")) return;
      // Picking never reaches T3: no navigation, selection or focus change.
      e.preventDefault();
      e.stopImmediatePropagation();
      if (type === "click" && e.button === 0) { s.x = e.clientX; s.y = e.clientY; hoverAt(s, true); pickChosen(s.sel); }
    });
    s.on("keydown", (e) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); endInspector(); }
      else if (e.key === "Shift" && settings.fontPickLabels && !s.labels) showLabels(s);
    });
    s.on("keyup", (e) => { if (e.key === "Shift") hideLabels(s); });
    s.on("blur", () => hideLabels(s));
  }
  function pickNoteFor(sel) {
    const { role } = sel.owner, notes = [];
    const target = areaTargetOf(sel.el, role);
    if (target && !settings.fontTargets[target]) notes.push(`The text you picked is under “${fontArea(role).targets.find(([k]) => k === target)[1]}”, which is off. Tick it under Applies to.`);
    if (sel.digit) notes.push("Digits 0–9 always keep T3's font.");
    return notes.join(" ");
  }
  function pickChosen(sel) {
    if (!sel?.owner) return; // the tag already says it isn't a Fonts area; keep picking
    // Dock beside the block the text sits in (a picked link keeps its paragraph in view).
    let block = sel.region;
    while (block.parentElement && block.parentElement !== D.body && getComputedStyle(block).display.startsWith("inline")) block = block.parentElement;
    const rect = sel.rect || block.getBoundingClientRect(), id = sel.owner.role, note = pickNoteFor(sel);
    endInspector();
    if (settings.fontPickDock) {
      fontNav.role = id; fontNav.editor = true; fontNav.returns.length = 0;
      openFontWorkspace(null, { dock: rect, dockAnchor: sel.rect ? null : block, note });
    } else {
      openFontsAt(id);
      if (fontWorkspace && note) { fontWorkspace.pickNote.textContent = note; fontWorkspace.pickNote.hidden = false; }
    }
  }
  function positionDock(el, rect) {
    const m = 12, w = el.offsetWidth, ht = el.offsetHeight, vw = innerWidth, vh = innerHeight;
    if (!rect) { // the picked text is gone: keep the card where it is, inside the window
      const b = el.getBoundingClientRect();
      return Object.assign(el.style, { left: `${Math.max(m, Math.min(b.left, vw - w - m))}px`, top: `${Math.max(m, Math.min(b.top, vh - ht - m))}px` });
    }
    let left = rect.right + m + w <= vw - m ? rect.right + m : rect.left - m - w >= m ? rect.left - m - w : null, top;
    if (left !== null) top = Math.min(Math.max(m, rect.top), vh - ht - m);
    else {
      left = Math.min(Math.max(m, rect.left), vw - w - m);
      top = rect.bottom + m + ht <= vh - m ? rect.bottom + m : rect.top - m - ht;
    }
    Object.assign(el.style, { left: `${Math.max(m, left)}px`, top: `${Math.max(m, top)}px` });
  }
  function undockFonts() {
    const ui = fontWorkspace;
    if (!ui || ui.el.dataset.mode !== "dock") return;
    ui.el.close();
    delete ui.el.dataset.mode;
    ui.el.removeAttribute("data-t3x-moved");
    ui.el.style.removeProperty("left");
    ui.el.style.removeProperty("top");
    ui.el.setAttribute("aria-labelledby", "t3x-fonts-title");
    ui.el.showModal();
    placeBigSaved(ui.el);
    syncFontWorkspace();
    ui.title.focus({ preventScroll: true });
  }
  const keepCardIn = (el) => { const b = el.getBoundingClientRect(); moveBox(el, b.left, b.top, null, 12); };
  /** The full Fonts window at its saved spot, if it has one (else centred, as ever). */
  function placeBigSaved(el) {
    const spot = settings.popMove && settings.popSpots.fonts;
    if (!spot) { el.removeAttribute("data-t3x-moved"); el.style.removeProperty("left"); el.style.removeProperty("top"); return; }
    el.setAttribute("data-t3x-moved", "");
    moveBox(el, ...spotXY(el, spot), BIG_KEEP);
  }
  /** "Small card": the full window becomes the card for the area being edited, placed clear of that area's text. */
  function shrinkFonts() {
    const ui = fontWorkspace;
    if (!ui || ui.el.dataset.mode === "dock" || !settings.popMove) return;
    rememberFontScroll();
    fontNav.editor = true;
    ui.el.close();
    ui.el.dataset.mode = "dock";
    ui.el.removeAttribute("data-t3x-moved");
    ui.el.setAttribute("aria-labelledby", "t3x-font-editor-title");
    ui.dockAnchor = null; ui.dockPicked = null;
    beginDock(ui);
    ui.el.show();
    syncFontWorkspace();
    placeCard(ui.el);
    ui.title.focus({ preventScroll: true });
  }
  /** Every visible place the area applies (or would, once it has a font), as merged outlines. */
  function areaRects(id) {
    const els = visibleTextElements(), [fam] = probeAreas([{ add: roleAttrs(id) }], els);
    return [...areaClusters(els, fam.map((r) => (r === id ? { role: id } : null))), ...(id === "viz" ? vizFrameClusters() : [])];
  }
  /** The Fonts card: at the spot the user dragged it to; else (or when that spot would cover text just picked)
   *  where it covers none of the area's text, or the least of it, beside the picked text when there is some. */
  function placeCard(el, picked = null) {
    const docked = fontWorkspace?.el === el && el.dataset.mode === "dock";
    const finish = () => { if (docked) { fontWorkspace.dockPlaced = true; fitDock(fontWorkspace); } };
    if (!settings.popMove) { positionDock(el, picked); finish(); return; }
    const m = 12, spot = settings.popSpots.card;
    // Dock spacing S5: a saved spot stays his. Fitting may cap this dock; it does not write the spot back.
    if (spot && docked) { finish(); return; }
    if (spot) { moveBox(el, ...spotXY(el, spot), null, m); return; }
    const avoid = areaRects(fontNav.role).slice(0, 120).map((c) => c.rect);
    const at = clearSpot(el.offsetWidth, el.offsetHeight, avoid, { vw: innerWidth, vh: innerHeight, m, keep: picked && { left: picked.left, top: picked.top, right: picked.right, bottom: picked.bottom } });
    moveBox(el, at.left, at.top, null, m);
    finish();
  }
  /** Outline every visible place an area applies (or would, once it has a font). */
  function showAreaOnScreen(id) {
    if (!settings.fontShowOnScreen || disposed) return;
    const ui = fontWorkspace, modal = !!ui && ui.el.dataset.mode !== "dock";
    if (modal) ui.el.close(); // step aside; it comes back when this ends
    const s = beginInspector(() => { if (modal && fontWorkspace === ui && !disposed) { ui.el.showModal(); ui.showBtn.focus({ preventScroll: true }); } });
    const draw = () => {
      s.layer.replaceChildren();
      const clusters = areaRects(id);
      for (const c of clusters.slice(0, 80)) { const box = h("div", { class: "t3x-pick-box t3x-pick-shown" }); placeBox(box, c.rect); s.layer.append(box); }
      const label = fontArea(id).label;
      shieldFrames(s);
      s.layer.append(s.bar(clusters.length ? `${label}: outlined where it applies on this screen · click or Esc to go back` : `${label} isn't on this screen right now · click or Esc to go back`, "Back"));
    };
    draw();
    for (const type of PICK_EVENTS) s.on(type, (e) => {
      if (e.target?.closest?.("[data-pick-ui]")) return;
      if (ui && !modal && ui.el.contains(e.target)) { if (type === "pointerdown") endInspector(); return; }
      e.preventDefault();
      e.stopImmediatePropagation();
      if (type === "click") endInspector();
    });
    s.on("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); endInspector(); } });
    const moved = () => { clearTimeout(s.timer); s.timer = setTimeout(guarded("pick-show", () => { if (inspector === s) draw(); }), 120); };
    s.on("scroll", moved);
    s.on("resize", moved);
  }
  if (W.__T3X_CHECK_TEST__) Object.assign(W.__T3X_CHECK_TEST__, { read:checkRead, wake:checkWake, cancel:checkCancel, ui:checkUI, seen:checkSeen, broken:checkBroken, features, change, openPanel, ready:checkVersionReady, buildWhy:checkBuildWhy, mainSeen:() => ({rt:checkMainRT(lastState?.t3MainJs), dom:checkMainDom(lastState?.t3MainJs)}), diag:() => ({...checkDiag, pending: checkPair !== null, unsent: checkUnsent.size}), snapshot:() => ({version:checkVersion, results:checkResults}) });
  if (W.__T3X_PICK_TEST__) Object.assign(W.__T3X_PICK_TEST__, { areaOwners, roleAttrs, roleOfFamily, startFontPick, showAreaOnScreen, endInspector, openFontsAt, openPanel, active: () => inspector, workspace: () => fontWorkspace });
  function stepAreaFont(id, dir) {
    const r = ROLE[id], cur = settings[r.key].family;
    const next = fontNeighbor(catalog, settings, cur, dir, nativeAvailable, id);
    if (next && next !== cur) change({ [r.key]: { family: next, size: null } });
  }
  const listAnd = (names) => names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  /** The optional "use this font for similar areas too" offer for an area with its own font, or null. */
  function similarOffer(id) {
    if (!ROLE[id] || settings.fontSources[id] !== "own" || settings[ROLE[id].key].family === "off") return null;
    if (similarUndo && !Object.keys(similarUndo.prev).every((a) => settings.fontSources[a] === `link:${similarUndo.id}`)) similarUndo = null;
    const undo = similarUndo?.id === id, areas = similarFontAreas(settings.fontSources, id);
    if (!areas.length && !undo) return null;
    const names = listAnd(areas.map(areaTitle)), owned = areas.filter((a) => settings.fontSources[a] === "own").map(areaTitle);
    const font = settings[ROLE[id].key].family;
    return { areas, undo,
      text: areas.length ? `Also use ${font} for ${names}?${owned.length ? ` ${listAnd(owned)} ${owned.length > 1 ? "lose their" : "loses its"} own pick until you undo or change it.` : ""}` : `${listAnd(Object.keys(similarUndo.prev).map(areaTitle))} now follow${Object.keys(similarUndo.prev).length > 1 ? "" : "s"} ${areaTitle(id)}.`,
    };
  }
  /** Point the rest of id's group at it. Each area keeps its own stored font, so Undo restores it. */
  function applySimilar(id) {
    const offer = similarOffer(id);
    if (!offer?.areas.length) return;
    const before = offer.undo ? { ...similarUndo.prev } : {}, next = { ...settings.fontSources };
    for (const a of offer.areas) { if (!(a in before)) before[a] = next[a]; next[a] = `link:${id}`; }
    similarUndo = { id, prev: before };
    change({ fontSources: next });
  }
  function undoSimilar() {
    if (!similarUndo) return;
    const { prev } = similarUndo;
    similarUndo = null;
    change({ fontSources: { ...settings.fontSources, ...prev } });
  }
  function fontStripGroups() {
    const terminal = resolveFontGraph(settings.fontSources), groups = new Map();
    for (const a of FONT_AREAS) {
      const t = terminal[a.id];
      if (!t || !ROLE[t] || settings[ROLE[t].key].family === "off") continue;
      if (!groups.has(t)) groups.set(t, []);
      if (t !== a.id) groups.get(t).push(a.id);
    }
    return [...groups].map(([id, followers]) => ({ id, followers }));
  }
  const areaTitle = (id) => FONT_ROLE_BY_ID[id]?.title ?? fontArea(id)?.label ?? id;
  // ---------- "About this font": the card, the panel, the docked card (13 Nov 2026, design S′) ----------
  // Record strings are set as text, never HTML. Usage is worked out here, from each area's effective font.

  /** Areas using a family, in the ✦ panel's order (each own font, then the areas that follow it), with sizes,
   *  named as the place showing them names areas (6B): the ✦ panel's titles ("panel"), else the Fonts window's labels. */
  function usageOf(name, names = "fonts") {
    const f = catalog?.find((x) => x.name === name);
    if (!f) return [];
    const out = [];
    for (const { id, followers } of fontStripGroups()) {
      const pick = settings[ROLE[id].key];
      if (pick.family !== name) continue;
      for (const a of [id, ...followers]) {
        if (f.source === "t3" && a === "viz") continue; // Visualizations can't use T3's own fonts
        if (activePick(a).family === name) out.push({ label: names === "panel" ? areaTitle(a) : fontArea(a)?.label ?? a, size: f.source === "t3" ? null : sizeOf(f, pick) });
      }
    }
    return out;
  }
  const T3_FONT_VARS = Object.freeze({ "T3 interface font": ["--font-sans"], "T3 composer font": ["--font-composer", "--font-sans"], "T3 code font": ["--font-mono"] });
  function t3FontNow(name) {
    const cs = getComputedStyle(D.documentElement);
    for (const v of T3_FONT_VARS[name] ?? []) { const x = cs.getPropertyValue(v).trim(); if (x) return firstFamily(x); }
    return null;
  }
  /** The words for one family (fontAbout); null while its details are loading; { kind: "failed" } when they
   *  couldn't load (no records, records for another list, or an unusable record): the panel says so, cards don't
   *  show; { kind: "norecord" } when the records loaded but this family has none (7A): the panel says that instead.
   *  names: whose area names the usage line uses ("panel" for the ✦ card; else the Fonts window's). */
  function aboutModelFor(name, { hidden = false, names = "fonts", areaId = null } = {}) {
    const f = catalog?.find((x) => x.name === name);
    if (!f || !catalog) return null;
    const native = f.source === "mac" ? nativeAvailable(f.name) : true;
    if (f.source !== "t3" && native && !aboutRecords) { loadAbout(); return aboutStatus === "failed" ? { kind: "failed", name, userHidden: fontUserHidden(f, settings) } : null; } // loadAbout retries at most once a minute
    const rec = aboutRecords?.get(name) ?? null;
    const id = areaId || fontNav.role;
    const areaSize = id && f.source !== "t3" && ROLE[id] ? sizeOf(f, activePick(id)) : (Number.isInteger(f.size) ? f.size : null); // the size the area draws at, also when it follows another area (Fable gate, 14 Nov 2026)
    const areaLabel = id ? (fontArea(id)?.label ?? areaTitle(id)) : "";
    const m = fontAbout(f, rec, {
      median: catalog.xRatioMedian, usage: usageOf(name, names), hidden: hidden && !fontVisible(f, settings), native,
      now: f.source === "t3" ? t3FontNow(f.name) : null, areaSize, areaLabel, uiWidth: catalog.uiWidth, userHidden: fontUserHidden(f, settings),
    });
    if (!m && !rec && aboutStatus === "ready") return { kind: "norecord", name, userHidden: fontUserHidden(f, settings) }; // "ready": the records are this list's
    return m ?? { kind: "failed", name, userHidden: fontUserHidden(f, settings) };
  }
  /** "loaded", "loading" or "failed": a font kind shows once its name face has loaded; T3's own fonts and
   *  missing Mac fonts load nothing. */
  function aboutFace(m) {
    if (m.kind !== "font") return m.kind === "failed" || m.kind === "norecord" ? "failed" : "loaded";
    const st = nameFaces.get(m.name)?.state;
    if (st === "loaded" || st === "failed") return st;
    queueFontName(m.name, true);
    const now = nameFaces.get(m.name)?.state;
    if (now === "loaded" || now === "failed") return now;
    nameFaceWaiters.add(m.name);
    return "loading";
  }
  const aboutFaceCss = (m) => m.nameCss ?? (m.kind === "missing" ? "var(--font-sans)" : `"${nameAlias(m.name)}",var(--font-sans)`);
  /** The card's lines (also the pane swap's): name, strip, sentence, two traits, Background, Technical, usage.
   *  Only elements (a spread null would print "null" in the pane swap). */
  function aboutCardBody(m) {
    const name = h("div", { class: "t3x-fcard-name", text: m.name });
    name.style.fontFamily = aboutFaceCss(m);
    const hidden = m.hiddenLine ? h("p", { class: "t3x-fcard-hidden", text: m.hiddenLine }) : null;
    if (m.kind !== "font") return [name, h("p", { class: "t3x-fcard-desc", text: m.sentence }), hidden].filter(Boolean); // T3's own and missing Mac fonts: the sentence only
    const strip = h("div", { class: "t3x-fcard-strip", text: m.strip });
    strip.style.fontFamily = aboutFaceCss(m);
    return [name, strip, h("p", { class: "t3x-fcard-desc", text: m.desc }), m.card.length ? h("ul", {}, m.card.map((x) => h("li", { text: x }))) : null,
      h("p", { class: "t3x-fcard-line t3x-fcard-bg", text: m.background }), h("p", { class: "t3x-fcard-line t3x-fcard-tech", text: m.technical }),
      m.screen ? h("p", { class: "t3x-fcard-line t3x-fcard-score", text: m.screen.cardLine }) : null,
      h("p", { class: "t3x-fcard-use", text: m.usage }), hidden].filter(Boolean);
  }
  /** 10G′ (14 Nov 2026): fit the pane swap's lines to its box, whole lines only, by priority. Must show: the name,
   *  letter strip, sentence, usage and any trait that warns how the font draws in T3 (in its place among the traits);
   *  when those don't fit, the letter strip goes first (every font), then no swap. Then all traits; then Technical
   *  whole, else its first sentence; then the score; then Background. If the score does not fit with Background
   *  hidden, the score goes and Background shows when it fits. Technical is never shortened to admit the score.
   *  The full hover card keeps its drawn order. The "Hidden by…" line comes last (2C, 14 Nov 2026): only when the
   *  strip, all traits, Technical whole and Background show, and it still fits. On T3's own fonts it goes before
   *  the swap does. False: nothing fits whole, so no swap. */
  function applySwapState(swap, m, st) {
    const hidden = swap.querySelector(".t3x-fcard-hidden");
    const score = swap.querySelector(".t3x-fcard-score");
    const strip = swap.querySelector(".t3x-fcard-strip");
    const ul = swap.querySelector("ul");
    const lis = ul ? [...ul.children] : [];
    const bg = swap.querySelector(".t3x-fcard-bg");
    const tech = swap.querySelector(".t3x-fcard-tech");
    const warn = new Set(lis.filter((_, i) => m.cardWarn?.includes(i)));
    if (strip) strip.hidden = !st.strip;
    if (ul) {
      ul.hidden = st.traits !== "all" && !warn.size;
      for (const li of lis) li.hidden = st.traits !== "all" && !warn.has(li);
    }
    if (tech) {
      tech.hidden = st.tech === "off";
      tech.textContent = st.tech === "first" ? m.technicalFirst : m.technical;
    }
    if (bg) bg.hidden = !st.bg;
    if (score) score.hidden = !st.score;
    if (hidden) hidden.hidden = !st.hidden;
  }
  function fitSwapLines(swap, m) {
    const fits = () => swap.scrollHeight <= swap.clientHeight + 0.5;
    const hidden = swap.querySelector(".t3x-fcard-hidden");
    const score = swap.querySelector(".t3x-fcard-score");
    if (m.kind !== "font") {
      if (score) score.hidden = true;
      if (hidden && !fits()) hidden.hidden = true;
      return fits();
    }
    // Gap G4 (Andy, 14 Nov 2026 7:16 PM)
    const kept = fitSwapKeep(
      { traits: !!swap.querySelector("ul"), score: !!score, hidden: !!hidden, ordinary: (m.card?.length ?? 0) > (m.cardWarn?.length ?? 0) },
      (st) => { applySwapState(swap, m, st); return fits(); },
    );
    // A rejected try leaves that line painted; the returned state is the one that fits.
    if (kept) applySwapState(swap, m, kept);
    return !!kept;
  }
  const aboutCardEl = (m) => h("div", { [OWN]: "font-card", class: "t3x-fcard" }, aboutCardBody(m));
  /** Hide / Unhide at the foot of an About panel Andy can hide, including a failed or no-details panel. */
  function aboutFoot(m) {
    if (!m?.name) return null;
    const f = catalog?.find((x) => x.name === m.name);
    const native = f?.source === "mac" ? nativeAvailable(f.name) : true;
    const copy = hideFootCopy(f, settings, native);
    // Gap G5 (Andy, 14 Nov 2026 7:16 PM)
    if (!copy) return null;
    return h("p", { class: "t3x-fabout-foot" },
      h("button", { type: "button", class: "t3x-btn t3x-fabout-hide", "data-focus": "about-hide", onclick: () => setFontHidden(m.name, !settings.hiddenFonts.includes(m.name)) }, copy.button),
      h("span", { class: "t3x-fabout-hidenote", text: copy.note }));
  }
  function scoreSection(screen) {
    if (!screen) return null;
    return h("div", { class: "t3x-fabout-sec t3x-fabout-score" },
      h("h4", {}, FONT_TEXT.scoreHead, h("span", { class: "t3x-fabout-exp", text: FONT_TEXT.scoreExp })),
      h("p", {}, h("span", { class: "t3x-fabout-score-num", text: String(screen.score) }), ` · ${screen.band}`),
      h("p", { class: "t3x-fabout-cond", text: screen.conditions }),
      screen.hardNote ? h("p", { class: "t3x-fabout-hardnote", text: screen.hardNote }) : null,
      h("details", { class: "t3x-fabout-method" }, h("summary", { text: "How it's measured" }), h("p", { text: screen.method })));
  }
  function storySourceLine(sources) {
    if (!sources?.text) return null;
    const p = h("p", { class: "t3x-fabout-sources" });
    let i = 0;
    for (const link of sources.links || []) {
      if (link.start > i) p.append(D.createTextNode(sources.text.slice(i, link.start)));
      const a = h("a", { href: link.url, target: "_blank", rel: "noopener noreferrer", text: link.text });
      a.addEventListener("click", (e) => { if (!String(link.url).startsWith("https://")) e.preventDefault(); });
      p.append(a);
      i = link.start + link.text.length;
    }
    if (i < sources.text.length) p.append(D.createTextNode(sources.text.slice(i)));
    return p;
  }
  function storySection(story) {
    // Gap G3 (Andy, 14 Nov 2026 7:16 PM)
    if (!story?.rows?.length && !story?.sources?.text) return null;
    return h("div", { class: "t3x-fabout-story" },
      h("h4", { text: FONT_TEXT.storyHead }),
      story.rows?.length ? h("dl", {}, story.rows.flatMap((r) => [h("dt", { text: r.row }), h("dd", { text: r.text })])) : null,
      storySourceLine(story.sources));
  }
  function widthDd(width) {
    const dd = h("dd");
    dd.append(h("span", { class: "t3x-fabout-wline", text: width.intro }));
    for (const line of width.lines) dd.append(h("span", { class: "t3x-fabout-wline", text: line }));
    return dd;
  }
  /** The panel's text: title (unless the docked card's summary stands in), name and strip, sentence, then
   *  What sets it apart | Using it here; Background | Technical. T3's own fonts and missing Mac fonts: their sentence. */
  function aboutPanelBody(m, { title = true, desc = true } = {}) {
    const name = h("span", { class: "t3x-fabout-name", text: m.name });
    name.style.fontFamily = aboutFaceCss(m);
    const head = h("div", { class: "t3x-fabout-head" }, name);
    const out = [title ? h("div", { class: "t3x-fabout-title", text: FONT_TEXT.panelTitle }) : null, head];
    // T3's own fonts: their sentence and where you use them; a Mac font not on this Mac: its sentence. Neither gets Hide.
    // Gap G7 (Andy, 14 Nov 2026 7:16 PM)
    if (m.kind !== "font") return [...out, h("p", { class: "t3x-fabout-desc", text: m.sentence }), m.kind === "t3" ? h("p", { class: "t3x-fabout-use", text: m.usage }) : null];
    const strip = h("span", { class: "t3x-fabout-strip", text: m.strip });
    strip.style.fontFamily = aboutFaceCss(m);
    head.append(strip);
    const sec = (t, ...kids) => h("div", { class: "t3x-fabout-sec" }, h("h4", { text: t }), ...kids);
    const background = sec(FONT_TEXT.backgroundHead, h("p", { text: m.panel.background }));
    if (m.screen) background.append(scoreSection(m.screen));
    const technical = sec(FONT_TEXT.technicalHead, h("dl", {}, m.panel.rows.flatMap(([k, v]) => [h("dt", { text: k }), v && v.intro ? widthDd(v) : h("dd", { text: v })])));
    return [...out, desc ? h("p", { class: "t3x-fabout-desc", text: m.desc }) : null, h("div", { class: "t3x-fabout-grid" },
      sec(FONT_TEXT.apartHead, h("ul", {}, m.apart.map((x) => h("li", { text: x })))),
      sec(FONT_TEXT.usingHead, h("p", { text: m.panel.using })),
      background, technical, storySection(m.story)), aboutFoot(m)];
  }

  /** S1′: while the font menu is open, the highlighted option's card sits in the area list's viewport (left and
   *  top 6 px in, at most 300 px wide); first after 250 ms of rest, then swapped at once; when it would not fit,
   *  that viewport shows the font instead until the menu closes. Pointer hover highlights an option; the
   *  keyboard highlights the option it focuses. Nothing here commits a choice or takes focus. */
  function fontMenuHover(ui) {
    const st = { highlight: null, timer: 0, live: false, card: null, swap: null, swapped: false, watch: 0, keyed: false };
    let menuBox = null; // the open menu's rectangle (5a C), found once per opening
    let supported = null;
    const canShow = () => {
      if (supported === null) try { supported = CSS.supports("appearance", "base-select") && (D.createElement("select").matches(":open"), true); } catch { supported = false; }
      return supported;
    };
    const hide = () => { clearTimeout(st.timer); st.timer = 0; st.card?.remove(); st.card = null; };
    const end = () => {
      hide();
      menuBox = null;
      st.swap?.remove();
      st.swap = null;
      st.swapped = false;
      st.highlight = null;
      st.live = false;
      clearInterval(st.watch);
      st.watch = 0;
      if (ui.listening) { W.removeEventListener("resize", onMove); ui.index.removeEventListener("scroll", onMove); D.fonts.removeEventListener?.("loadingdone", onMove); ui.listening = false; }
    };
    const onMove = () => { if (st.card || st.swap || st.live) render(); };
    const watch = () => {
      if (!st.watch) st.watch = setInterval(guarded("font-card-watch", () => { if (!fontSelectOpen() || fontWorkspace !== ui) end(); }), 100);
      if (!ui.listening) { W.addEventListener("resize", onMove); ui.index.addEventListener("scroll", onMove, { passive: true }); D.fonts.addEventListener?.("loadingdone", onMove); ui.listening = true; }
    };
    const box = (el, r, nav) => Object.assign(el.style, { left: `${r.left - nav.left}px`, top: `${r.top - nav.top}px` });
    function render() {
      if (disposed || fontWorkspace !== ui || ui.el.dataset.mode === "dock" || !canShow() || !fontSelectOpen()) return end();
      const name = st.highlight;
      if (!st.live || !name) return st.swapped ? null : hide();
      const vp = ui.index.getClientRects().length ? ui.index.getBoundingClientRect() : null;
      const m = vp ? aboutModelFor(name, { hidden: true }) : null;
      const face = m ? aboutFace(m) : "failed";
      if (!m || face !== "loaded") { // waits for its face; failed: nothing. A swapped pane drops the last font's lines.
        if (!st.swapped) { st.card?.remove(); st.card = null; }
        else st.swap?.replaceChildren(swapHead());
        return;
      }
      const nav = ui.navigation.getBoundingClientRect(), width = Math.min(300, vp.width - 12);
      if (!st.swapped) {
        if (width < 120) return hide();
        const card = aboutCardEl(m);
        card.classList.add("t3x-fcard-pane");
        card.style.width = `${width}px`;
        box(card, { left: vp.left + 6, top: vp.top + 6 }, nav);
        st.card?.remove();
        ui.navigation.append(card);
        st.card = card;
        if (card.offsetHeight <= vp.bottom - 6 - (vp.top + 6)) return;
        hide();
        st.swapped = true; // for the rest of this menu opening
      }
      const swap = st.swap ?? h("div", { [OWN]: "font-swap", class: "t3x-fswap" });
      swap.replaceChildren(swapHead(), ...aboutCardBody(m));
      box(swap, vp, nav);
      Object.assign(swap.style, { width: `${vp.width}px`, height: `${vp.height}px`, display: "" });
      if (!st.swap) { ui.navigation.append(swap); st.swap = swap; }
      if (!fitSwapLines(swap, m)) swap.style.display = "none"; // 10G′: not even the must-show lines fit whole: no swap
    }
    const swapHead = () => h("div", { class: "t3x-fswap-area", text: FONT_TEXT.paneSwapHead(fontArea(fontNav.role)?.label ?? "") });
    function markHot(name) {
      for (const o of ui.family.querySelectorAll("option")) o.classList.toggle("t3x-font-hot", !!name && o.value === name);
    }
    function highlight(name) {
      if (name === st.highlight) return;
      st.highlight = name;
      markHot(name || ui.family.value);
      if (!name) { clearTimeout(st.timer); st.timer = 0; st.live = false; return st.swapped ? null : hide(); }
      watch();
      queueFontName(name, true);
      if (st.live) return render(); // swapped at once
      clearTimeout(st.timer);
      st.timer = setTimeout(guarded("font-card", () => { st.timer = 0; st.live = true; render(); }), 250);
    }
    const optionOf = (t) => { const o = t?.closest?.("option"); return o && ui.family.contains(o) && !o.disabled ? o : null; };
    // 5a C (14 Nov 2026): headings and gaps inside the open menu keep the card until the next option takes over;
    // only leaving the menu hides it. The menu's padding and the closed button both report the select itself as
    // the target, so there the menu's rectangle decides. The menu is a pseudo-element: its size comes from its
    // computed style, its place from hit-testing a column through the highlighted option (once per opening, kept
    // while the button and window stay put). Where the menu covers the button, the point is in the menu.
    function menuRect() {
      const btn = ui.family.getBoundingClientRect(), key = `${btn.left},${btn.top},${btn.width},${innerWidth},${innerHeight}`;
      if (menuBox?.key === key) return menuBox.r;
      menuBox = { key, r: null };
      const cs = getComputedStyle(ui.family, "::picker(select)"), px = (v) => parseFloat(v) || 0;
      const edge = (side) => px(cs[`padding${side}`]) + px(cs[`border${side}Width`]), outer = cs.boxSizing === "border-box" ? 0 : 1;
      const W = px(cs.width) + outer * (edge("Left") + edge("Right")), H = px(cs.height) + outer * (edge("Top") + edge("Bottom"));
      const inFamily = (x, y) => { const el = D.elementFromPoint(x, y); return !!el && (el === ui.family || ui.family.contains(el)); };
      const opts = [...ui.family.querySelectorAll("option")], first = opts.find((o) => o.value === st.highlight);
      for (const o of first ? [first, ...opts] : opts) {
        const r = o.getBoundingClientRect(), x = r.left + Math.min(12, r.width / 2), y = r.top + r.height / 2;
        if (!(W > 0 && H > 0 && r.width > 0) || D.elementFromPoint(x, y) !== o && !o.contains(D.elementFromPoint(x, y))) continue;
        let top = y, bot = y; // the column's run of menu (or button) points, galloping out from the option
        for (let step = 8; step >= 1; step >>= 1) { while (top - step >= 0 && inFamily(x, top - step)) top -= step; while (bot + step < innerHeight && inFamily(x, bot + step)) bot += step; }
        const run = bot + 1 - top, buttonFirst = btn.top + btn.height / 2 < (top + bot) / 2;
        const t = run <= H + 2 ? top : buttonFirst ? bot + 1 - H : top; // a longer run includes the button, next to the menu
        const left = r.left - edge("Left");
        menuBox.r = { left, right: left + W, top: t, bottom: Math.min(t + H, bot + 1) };
        break;
      }
      return menuBox.r;
    }
    const inMenu = (e) => {
      if (e.target !== ui.family) return ui.family.contains(e.target);
      // The select reports itself only for its closed button and its open menu: off the button, the point is in
      // the menu (its border and padding included; Sol, 14 Nov 2026). On the button, the menu's rectangle decides,
      // widened by the 1 px its sampled edges can miss.
      const r = ui.family.getBoundingClientRect();
      if (!(e.clientX >= r.left && e.clientX < r.right && e.clientY >= r.top && e.clientY < r.bottom)) return true;
      const m = menuRect();
      return !!m && e.clientX >= m.left - 1 && e.clientX < m.right + 1 && e.clientY >= m.top - 1 && e.clientY < m.bottom + 1;
    };
    const onPointer = (e) => {
      if (!fontSelectOpen()) return;
      const o = optionOf(e.target);
      if (o) highlight(o.value);
      else if (!st.live) highlight(null); // no card yet: the first still needs 250 ms of rest on an option
      else if (!inMenu(e)) highlight(null);
    };
    ui.family.addEventListener("pointerdown", () => { st.keyed = false; }, true);
    ui.family.addEventListener("keydown", () => { st.keyed = true; if (fontSelectOpen()) watch(); }, true);
    ui.family.addEventListener("pointerover", guarded("font-card-over", onPointer));
    ui.family.addEventListener("pointermove", guarded("font-card-move", (e) => { if (st.highlight && !optionOf(e.target)) onPointer(e); }));
    ui.family.addEventListener("pointerout", guarded("font-card-out", (e) => { if (!e.relatedTarget || !ui.family.contains(e.relatedTarget)) highlight(null); }));
    ui.family.addEventListener("focusin", guarded("font-card-focus", (e) => {
      const o = optionOf(e.target);
      if (o && st.keyed && fontSelectOpen()) highlight(o.value);
      else if (!o) end(); // focus back on the select: the menu closed
    }));
    ui.family.addEventListener("change", () => end());
    return { render, end, state: () => ({ highlight: st.highlight, card: !!st.card, swapped: st.swapped }) };
  }

  /** S3′: resting the pointer 600 ms on a "Your fonts" name shows the card 12 px beside the ✦ panel, level with
   *  the row (or slid up to fit, 1B), only where it fits whole inside the window and covers neither the panel nor
   *  that row's text. 11C: the name's own tooltip is held back from pointer-enter, and comes back once the card
   *  is ruled out or the pointer leaves, so it shows only where no card can. */
  function rowTipBack() {
    if (rowCard.btn && rowCard.tip !== null && !rowCard.btn.hasAttribute("title")) rowCard.btn.title = rowCard.tip;
    rowCard.btn = null;
    rowCard.tip = null;
  }
  function rowCardHide() {
    clearTimeout(rowCard.timer);
    rowCard.timer = 0;
    rowCard.el?.remove();
    rowCard.el = null;
    rowCard.pending = null;
    rowTipBack();
  }
  function rowCardStart(id, btn) {
    rowCardHide();
    if (btn.hasAttribute("title")) { rowCard.btn = btn; rowCard.tip = btn.title; btn.removeAttribute("title"); }
    const ready = loadAbout(); // records arrive while the pointer rests
    rowCard.timer = setTimeout(guarded("row-card", () => {
      rowCard.timer = 0;
      if (aboutRecords) return showRowCard(id, btn);
      rowCard.pending = { id, btn };
      ready.then(() => { const p = rowCard.pending; if (p?.btn === btn) { if (btn.matches(":hover")) showRowCard(id, btn); else rowTipBack(); } });
    }), 600);
  }
  function showRowCard(id, btn) {
    rowCard.pending = null;
    const none = () => { rowTipBack(); return null; }; // ruled out: the name's tooltip comes back
    if (disposed || !btn.isConnected || pop?.kind !== "panel" || !pop.el.contains(btn)) return none();
    const name = settings[ROLE[id].key].family, m = aboutModelFor(name, { hidden: true, names: "panel", areaId: id });
    if (!m) return none();
    const face = aboutFace(m);
    if (face === "failed") return none();
    if (face !== "loaded") { rowCard.pending = { id, btn }; return; } // shown when its face loads, if the pointer is still there
    const card = aboutCardEl(m);
    card.classList.add("t3x-fcard-float");
    card.style.visibility = "hidden";
    D.body.append(card);
    const size = { w: card.offsetWidth, h: card.offsetHeight }, row = (btn.closest(".t3x-fs-row") ?? btn).getBoundingClientRect();
    const followers = fontStripGroups().find((g) => g.id === id)?.followers ?? [];
    const avoid = [id, ...followers].flatMap((a) => areaRects(a).map((c) => c.rect));
    const at = besideSpot(size, pop.el.getBoundingClientRect(), row.top, avoid, { vw: innerWidth, vh: innerHeight });
    if (!at) { card.remove(); return none(); }
    Object.assign(card.style, { left: `${at.left}px`, top: `${at.top}px`, visibility: "" });
    rowCard.el = card;
  }
  listen(D.fonts, "loadingdone", () => { const p = rowCard.pending; if (p && p.btn.matches(":hover")) showRowCard(p.id, p.btn); });

  /** The ✦ panel's "Your fonts": each picked font's name in its own face, with Previous/Next. */
  function fontPickList() {
    const groups = fontStripGroups();
    if (!groups.length) return null;
    const lists = new Map(groups.map(({ id }) => [id, catalog ? fontOptions(catalog, settings, settings[ROLE[id].key].family, nativeAvailable, id).flatMap((g) => g.options) : []]));
    const posCh = Math.max(0, ...[...lists.values()].map((e) => 2 * String(e.length).length + 4));
    return h("section", { class: "t3x-fs", "aria-label": "Your fonts" }, h("h3", { text: "Your fonts" }), groups.map(({ id, followers }) => {
      const pick = settings[ROLE[id].key], f = catalog?.find((x) => x.name === pick.family);
      const entries = lists.get(id);
      const at = entries.findIndex((o) => o.name === pick.family);
      const t3 = f?.source === "t3" && id !== "viz";
      // The face stays registered under the alias until a new size's face loads, so a size-only
      // change keeps showing it (at the old size) rather than flashing the fallback font.
      const faceKey = roleFaces[id]?.key;
      const loaded = faceKey != null && faceKey.slice(0, faceKey.lastIndexOf("|")) === pick.family;
      const label = areaTitle(id), also = followers.map(areaTitle);
      const arrow = (dir) => h("button", { type: "button", class: "t3x-fs-step", "data-focus": `fs-${dir < 0 ? "prev" : "next"}-${id}`, "aria-label": `${dir < 0 ? "Previous" : "Next"} font for ${label}`, title: `${dir < 0 ? "Previous" : "Next"} font`, disabled: !catalog || !f ? true : null, onclick: () => stepAreaFont(id, dir) }, dir < 0 ? "‹" : "›");
      const name = h("button", {
        type: "button", class: "t3x-fs-name", "data-focus": `fs-name-${id}`,
        title: `${label}${also.length ? ` (also ${also.join(", ")})` : ""}: ${pick.family}${f && f.source !== "t3" ? ` · ${sizeOf(f, pick)}%` : ""}. Click to edit in Fonts; ← → try the previous or next font.`,
        onclick: (e) => { rowCardHide(); openFontsAt(id, e.currentTarget); },
        onkeydown: (e) => { if (e.key === "ArrowLeft" || e.key === "ArrowRight") { e.preventDefault(); stepAreaFont(id, e.key === "ArrowLeft" ? -1 : 1); } },
        // "About this font" beside the panel after 600 ms of rest (pointer only; focus shows nothing).
        onpointerenter: (e) => rowCardStart(id, e.currentTarget),
        onpointerleave: () => rowCardHide(),
      }, pick.family);
      name.style.fontFamily = t3 ? f.css : loaded ? `"${ROLE[id].alias}",var(--font-sans)` : "var(--font-sans)";
      const offer = similarOffer(id);
      const you = Boolean(f && fontUserHidden(f, settings));
      const hideWord = you ? "Unhide" : "Hide";
      const hideName = you ? `Unhide ${pick.family}` : `Hide ${pick.family} from every font list (Show hidden brings it back)`;
      const hideBtn = pick.family !== "off" ? h("button", {
        type: "button", class: "t3x-fs-hide", "data-focus": `fs-hide-${id}`, title: hideName, "aria-label": hideName,
        onclick: (e) => {
          if (e.currentTarget.closest(".t3x-fs-row")?.classList.contains("t3x-fs-hide-off")) return;
          const hiding = !settings.hiddenFonts.includes(pick.family);
          if (hiding) hideStayId = id;
          else if (hideStayId === id) hideStayId = null;
          setFontHidden(pick.family, hiding);
        },
      }, hideWord) : null;
      const hideSlot = hideBtn ? h("span", { class: "t3x-fs-hide-slot" }, h("span", { class: "t3x-fs-hide t3x-fs-hide-sizer", "aria-hidden": "true", text: "Unhide" }), hideBtn) : null;
      const similar = offer && h("button", {
        type: "button", class: "t3x-fs-similar", "data-focus": `fs-similar-${id}`, title: offer.text,
        "aria-label": offer.areas.length ? `${offer.text} Applies now; Undo appears here.` : `Undo: ${offer.text}`,
        onclick: () => offer.areas.length ? applySimilar(id) : undoSimilar(),
      }, offer.areas.length ? "Use for similar" : "Undo");
      // − n% +: the same size as Fonts' Size, on the source area, so areas that follow it change too.
      // T3's own fonts take T3's size, so they have neither the buttons nor Default.
      // The widest label a row can show holds the Default slot's width in every row.
      const dot = () => h("i", { "aria-hidden": "true" });
      const defSizer = () => h("span", { class: "t3x-fs-def t3x-fs-def-sizer", "aria-hidden": "true" }, dot(), `Default · back to ${SIZE_MAX}%`);
      // A row with no size (T3's own fonts) still reserves the same room on line 3, unseen, so its
      // place in the list wraps exactly where the other rows' does.
      let sizeLine = h("span", { class: "t3x-fs-sizeline t3x-fs-ghost", "aria-hidden": "true" },
        h("span", { class: "t3x-fs-size" }, h("span", { class: "t3x-fs-sz" }), h("span", { class: "t3x-fs-size-val", text: "100%" }), h("span", { class: "t3x-fs-sz" })),
        h("span", { class: "t3x-fs-defslot" }, defSizer()));
      if (f && f.source !== "t3") {
        const n = sizeOf(f, pick), def = defaultSizeOf(f), back = sizeBackFor(id);
        // The size drawn is the loaded face's: a new size keeps the old face until its own has loaded, and a cold
        // load draws T3's font uncapped, so "drawn at 150%" is said only while the loaded face is capped.
        const shown = loaded ? Number(faceKey.slice(faceKey.lastIndexOf("|") + 1)) : 0, capped = shown > NAME_CAP && n > NAME_CAP;
        const step = (d) => {
          const cur = settings[ROLE[id].key], cf = catalog?.find((x) => x.name === cur.family);
          sizeBack.delete(id);
          change({ [ROLE[id].key]: { family: cur.family, size: clamp(sizeOf(cf, cur) + d, SIZE_MIN, SIZE_MAX) } });
        };
        const sizeBtn = (d) => h("button", {
          type: "button", class: "t3x-fs-sz", "data-focus": `${d < 0 ? "minus" : "plus"}-${id}`,
          "aria-label": `${d < 0 ? "Smaller" : "Larger"} font for ${label}, now ${n}%`,
          title: `${d < 0 ? "Smaller" : "Larger"} (${n}% → ${clamp(n + d, SIZE_MIN, SIZE_MAX)}%)`,
          disabled: (d < 0 ? n <= SIZE_MIN : n >= SIZE_MAX) ? true : null, onclick: () => step(d),
        }, d < 0 ? "−" : "+");
        const size = h("span", { class: "t3x-fs-size", role: "group", "aria-label": `Size for ${label}` }, sizeBtn(-5),
          h("span", { class: "t3x-fs-size-val", text: `${n}%`, title: `Size ${n}%, default ${def}%. The Default control on this row sets it.${capped ? ` ${FONT_TEXT.sizeCapNote(NAME_CAP, n)}` : ""}` }),
          sizeBtn(5));
        // Default, both ways. A ring: the size differs, click for the default. A dot: this is the default,
        // and when a size was left behind the same control goes back to it.
        const def2 = n !== def
          ? h("button", { type: "button", class: "t3x-fs-def", "data-focus": `fs-def-${id}`, "aria-label": `Use the default size for ${label}, ${def}%`, title: `Use the default size, ${def}%`, onclick: () => toggleDefaultSize(id) }, dot(), `Default ${def}%`)
          : back !== null
            ? h("button", { type: "button", class: "t3x-fs-def t3x-fs-def-on", "data-focus": `fs-def-${id}`, "aria-label": `${label} is at its default size, ${def}%. Back to ${back}%`, title: `Back to ${back}%`, onclick: () => toggleDefaultSize(id) }, dot(), `Default · back to ${back}%`)
            : h("span", { class: "t3x-fs-def t3x-fs-def-on", title: `${def}% is this font's default size` }, dot(), "Default");
        // Size and Default stay together; the slot is always as wide as the widest label, so line 3 wraps
        // (or not) the same way in every row, and a click on Default never moves anything.
        sizeLine = h("span", { class: "t3x-fs-sizeline" }, size, h("span", { class: "t3x-fs-defslot" }, defSizer(), def2));
        // Past NAME_CAP the name stops growing: its line keeps its height, so − and + stay under the pointer.
        if (shown > NAME_CAP) name.style.fontSize = `${Math.round(2000 * NAME_CAP / shown) / 100}px`;
        if (capped) name.title = `${pick.family}. Shown at ${NAME_CAP}% here; the app uses ${n}%. Click to edit in Fonts; ← → try the previous or next font.`;
      }
      const pos = at >= 0 ? h("span", you ? { class: "t3x-fs-pos", "data-you": "1", title: FONT_TEXT.hiddenByYou, "aria-label": FONT_TEXT.hiddenByYou, text: FONT_TEXT.hiddenByYou } : { class: "t3x-fs-pos", text: `${at + 1} of ${entries.length}` }) : null;
      if (pos) pos.style.minWidth = `${posCh}ch`;
      // Three fixed lines: the area and its action; the font; its size, Default and place in the list.
      const row = h("div", { class: you && hideStayId === id ? "t3x-fs-row t3x-fs-hide-stay" : "t3x-fs-row" },
        h("div", { class: "t3x-fs-head" },
          h("span", { class: "t3x-fs-lead" }, h("span", { class: "t3x-fs-label", text: label }), also.length ? h("span", { class: "t3x-fs-also", text: `+\u00a0${also.join(", ")}` }) : null),
          hideSlot, similar),
        h("div", { class: "t3x-fs-pick" }, arrow(-1), name, arrow(1)),
        h("div", { class: "t3x-fs-meta" }, sizeLine, pos));
      const releaseStay = () => {
        if (hideStayId !== id) return;
        queueMicrotask(() => {
          if (hideStayId !== id || !row.isConnected) return;
          if (!row.matches(":hover") && !row.contains(D.activeElement)) { hideStayId = null; row.classList.remove("t3x-fs-hide-stay"); }
        });
      };
      row.addEventListener("pointerleave", releaseStay);
      row.addEventListener("focusout", releaseStay);
      return row;
    }));
  }

  listen(W, "storage", (e) => {
    if (e.key === SETTINGS_KEY) {
      checkCancel("options");
      const prevSnoozed = settings.snoozedRule, prevSettled = settings.settledRule, prevFit = settings.fitSections, prevRg = settings.resultGroups;
      const before = settings;
      settings = readSettings(e.newValue);
      resetChangedSectionLimits(before);
      if (prevFit !== settings.fitSections || prevRg !== settings.resultGroups) resetFitExpandState();
      clearFitHeightCache();
      if ((settings.settleStates || settings.resultGroups) && !settleData) fetchSettle();
      if (needsMessageTimes(settings) && !threadTimesData) fetchThreadTimes();
      if (!shelfRuleEqual(prevSnoozed, settings.snoozedRule)) {
        shelfExpandedAll.snoozed = false;
        fitExpanded.snoozed = false;
        fitTookShelf.snoozed = false;
      }
      if (!shelfRuleEqual(prevSettled, settings.settledRule)) {
        shelfExpandedAll.settled = false;
        fitExpanded.settled = false;
        fitTookShelf.settled = false;
        shelfPendingNativeMoreFocus = false;
        clearShelfNativeMorePending();
      }
      checkVersionReady.then(() => checkWake(true));
      pruneSizeBack();
      applyRootAttrs();
      try { enhanceMadeLists(D, { group: settings.footerMadeGroup, ownAttr: OWN }); } catch {}
      if (settings.footerMadePreview !== "hover-alt") hideMadeFloat();
      applyFonts();
      if (pop?.kind === "panel" && !panelPointerDown) {
        suppressShelfCommit = true;
        try { fillPopover(); } finally { suppressShelfCommit = false; }
      } else if (pop?.kind === "panel") {
        panelRebuildPending = true;
      }
      syncFontWorkspace();
      render({ user: true });
    }
  });

  // ---------- thread details: float over the chat, Locked / Auto-hide (Andy, 24 Nov 2026, design v3) ----------
  // While "Float over the chat" is on and T3 docks its thread details card, extras.css gives the chat its
  // full lane back and makes the card opaque. A padlock beside the lined-paper button switches the one
  // global mode. Locked: the card shows whenever T3 has it open. Auto-hide: it tucks away (inert) and
  // shows while the pointer rests on the padlock or the lined-paper button (after DETAILS_HOVER_MS), at
  // once on keyboard focus there, and stays while the pointer is on the card or in the corridor between
  // (worked out from the pointer position, never a layer over the chat), while keyboard focus is in the card or
  // one of its menus is open; it tucks DETAILS_TUCK_MS after all of those end. T3's own click, Enter and
  // Space on the lined-paper button are never intercepted. Every handler does nothing unless exactly one
  // docked card and one lined-paper button are found (split panes and T3's narrow-window popover: T3 as is).
  const DETAILS_TOGGLE = 'button[aria-label="Toggle thread details panel"]';
  const DETAILS_TOGGLE_IN_ROW = `[data-panel-layout-controls] > [data-thread-panel-toggle] > ${DETAILS_TOGGLE}`;
  const DETAILS_ASIDE = '[data-chat-canvas] > [data-thread-details-panel="inline"]';
  const DETAILS_REL = `[data-thread-details-panel], [data-thread-panel-toggle], [data-panel-layout-controls], [data-chat-canvas], ${DETAILS_TOGGLE}`;
  const DETAILS_MENU_OPEN = '[aria-haspopup][aria-expanded="true"]'; // a menu opened from the card (its popup may be portaled)
  const DETAILS_FOCUSABLE = 'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
  const DETAILS_EDITABLE = 'input, textarea, select, [contenteditable=""], [contenteditable="true"]';
  const DETAILS_DESC = "Press Down Arrow to move into the thread details card.";
  const DETAILS_HOVER_MS = 120;
  const DETAILS_TUCK_MS = 500;
  const DETAILS_OPEN_MS = 1500; // how long a click's "opened" mark waits for T3 to dock the card
  const det = {
    on: false, active: false, mode: null, aside: null, toggle: null, lock: null, shown: false,
    pt: null, revealTimer: 0, tuckTimer: 0, suppressHover: false, suppressFocus: false,
    openedAt: 0, lastPressed: null, lastHref: "", inerted: null, described: null, lockFocused: false, obs: null,
  };
  const detailsAuto = () => det.active && settings.detailsMode === "auto";
  function detailsStop(id) {
    if (!id) return 0;
    clearTimeout(id);
    timers.delete(id);
    return 0;
  }
  function detailsClearTimers() {
    det.revealTimer = detailsStop(det.revealTimer);
    det.tuckTimer = detailsStop(det.tuckTimer);
  }
  function detailsResolve() {
    const asides = [...D.querySelectorAll(DETAILS_ASIDE)];
    const toggles = [...D.querySelectorAll(DETAILS_TOGGLE_IN_ROW)];
    if (asides.length > 1 || toggles.length > 1) return { aside: null, toggle: toggles.length === 1 ? toggles[0] : null, why: "ambiguous" };
    return { aside: asides[0] ?? null, toggle: toggles[0] ?? null, why: asides.length && toggles.length ? "on" : "missing" };
  }
  const detailsLockSvg = (closed) => s("svg", { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": 2, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" },
    s("rect", { x: 4, y: 11, width: 16, height: 10, rx: 2 }), s("path", { d: closed ? "M8 11V7a4 4 0 0 1 8 0v4" : "M8 11V7a4 4 0 0 1 7.5-2" }));
  /** The padlock: one node for the page's life, updated in place, so keyboard focus survives a mode change. */
  function detailsLock() {
    det.lock ??= h("button", { type: "button", class: "t3x-details-lock", [OWN]: "details-lock", "aria-label": "Keep thread details visible",
      onclick: () => change({ detailsMode: settings.detailsMode === "auto" ? "locked" : "auto" }) });
    return det.lock;
  }
  function detailsApply() {
    const H = D.documentElement;
    const auto = detailsAuto();
    const attr = (name, on) => (on ? (H.hasAttribute(name) || H.setAttribute(name, "")) : H.hasAttribute(name) && H.removeAttribute(name));
    attr("data-t3x-details-docked", det.active);
    attr("data-t3x-details-center", det.active && det.lastPressed && !auto && (settings.detailsCenter || settings.chatAutoSize));
    attr("data-t3x-details-shown", auto && det.shown);
    // Tucked = inert. Only an inert this feature added is ever taken off again.
    const wantInert = auto && !det.shown ? det.aside : null;
    if (det.inerted && det.inerted !== wantInert) {
      det.inerted.inert = false;
      det.inerted = null;
    }
    if (wantInert && !wantInert.inert) {
      wantInert.inert = true;
      det.inerted = wantInert;
    }
    if (det.described && det.described !== (det.active ? det.toggle : null)) {
      det.described.removeAttribute("aria-description");
      det.described = null;
    }
    if (!det.active) {
      det.lockFocused = false; // we took the padlock out: a later mount must not pull focus back to it
      if (det.lock?.isConnected) det.lock.remove();
      return;
    }
    if (det.toggle.getAttribute("aria-description") !== DETAILS_DESC) det.toggle.setAttribute("aria-description", DETAILS_DESC);
    det.described = det.toggle;
    const lock = detailsLock();
    const locked = settings.detailsMode !== "auto";
    if (lock._t3xLocked !== locked) {
      lock._t3xLocked = locked;
      lock.setAttribute("aria-pressed", String(locked));
      lock.title = locked ? "Thread details: locked open (click to auto-hide)" : "Thread details: auto-hide (click to lock open)";
      lock.replaceChildren(detailsLockSvg(locked));
    }
    const span = det.toggle.parentElement;
    if (lock.parentElement !== span.parentElement || lock.nextElementSibling !== span) {
      const refocus = det.lockFocused && (D.activeElement === lock || D.activeElement === D.body || !D.activeElement);
      span.parentElement.insertBefore(lock, span);
      if (refocus) lock.focus({ preventScroll: true });
    }
  }
  function detailsSetShown(v) {
    det.shown = v;
    detailsApply();
  }
  function detailsZones() {
    if (!det.pt || !det.active) return { onButtons: false, onCard: false, inCorridor: false };
    const { x, y } = det.pt;
    const t = det.toggle.getBoundingClientRect();
    const l = det.lock?.isConnected ? det.lock.getBoundingClientRect() : t;
    const buttons = { left: Math.min(t.left, l.left), right: Math.max(t.right, l.right), top: Math.min(t.top, l.top), bottom: Math.max(t.bottom, l.bottom) };
    const card = det.aside.getBoundingClientRect();
    return { onButtons: inRect(buttons, x, y), onCard: inRect(card, x, y), inCorridor: inRect(detailsCorridor(buttons, card), x, y) };
  }
  /** Auto-hide's one decision: show now, start or keep the hover delay, or start the tuck. */
  function detailsEvaluate(due = null) {
    if (disposed || !detailsAuto()) {
      detailsClearTimers();
      return;
    }
    const z = detailsZones();
    // Escape's hover suppression ends once the pointer is off the buttons (and off a shown card and its corridor).
    if (!(z.onButtons || (det.shown && (z.onCard || z.inCorridor)))) det.suppressHover = false;
    const ae = D.activeElement;
    const focusInCard = Boolean(ae && det.aside.contains(ae));
    if (!(ae === det.lock || ae === det.toggle || focusInCard)) det.suppressFocus = false;
    const pressed = det.toggle.getAttribute("aria-pressed") === "true";
    // Keyboard focus only (v2 item 6): T3 itself puts focus in the card when a click opens it, and that
    // must not hold a card open after the pointer leaves.
    const focusKeep = !det.suppressFocus && (focusInCard || ae === det.lock || ae === det.toggle) && ae.matches(":focus-visible");
    const menuOpen = Boolean(det.aside.querySelector(DETAILS_MENU_OPEN));
    const hover = pressed && !det.suppressHover && (z.onButtons || (det.shown && (z.onCard || z.inCorridor)));
    if (pressed && (focusKeep || menuOpen)) {
      detailsClearTimers();
      if (!det.shown) detailsSetShown(true);
      return;
    }
    if (hover) {
      det.tuckTimer = detailsStop(det.tuckTimer);
      if (det.shown) return;
      if (due === "reveal") return detailsSetShown(true);
      det.revealTimer ||= later(DETAILS_HOVER_MS, () => {
        det.revealTimer = 0;
        detailsEvaluate("reveal");
      });
      return;
    }
    det.revealTimer = detailsStop(det.revealTimer);
    if (!det.shown) return;
    if (due === "tuck") return detailsSetShown(false);
    det.tuckTimer ||= later(DETAILS_TUCK_MS, () => {
      det.tuckTimer = 0;
      detailsEvaluate("tuck");
    });
  }
  function detailsSync() {
    if (disposed) return;
    detailsConnect(Boolean(settings.detailsFloat));
    // Paused after repeated add-on errors: T3's own layout, nothing stale left behind.
    const r = det.on && !paused ? detailsResolve() : { aside: null, toggle: null, why: paused ? "paused" : "off" };
    status.details = r.why;
    const now = performance.now();
    const pressed = r.toggle?.getAttribute("aria-pressed") === "true";
    const href = location.href;
    if (!pressed || now - det.openedAt > DETAILS_OPEN_MS) det.openedAt = 0;
    // Opened without a click on the button (a shortcut or a command) on the same thread: show it too.
    if (pressed && det.lastPressed === false && href === det.lastHref && !det.openedAt) det.openedAt = now;
    det.lastPressed = r.toggle ? pressed : null;
    det.lastHref = href;
    const aside = r.why === "on" ? r.aside : null;
    if (aside !== det.aside) {
      // T3 replaced or removed the card (a thread switch, a close): its timers go with it. A card T3
      // docks just after the button opened it starts shown; any other starts tucked in Auto-hide.
      detailsClearTimers();
      det.aside = aside;
      det.shown = Boolean(aside && det.openedAt);
      if (aside) det.openedAt = 0;
    }
    det.toggle = r.why === "on" ? r.toggle : null;
    det.active = Boolean(det.on && det.aside && det.toggle);
    if (det.mode !== settings.detailsMode) {
      // Switching to Auto-hide from a shown card keeps it shown until the pointer and focus leave.
      if (settings.detailsMode === "auto" && det.mode) det.shown = true;
      det.mode = settings.detailsMode;
      det.suppressHover = det.suppressFocus = false;
    }
    if (!det.active) {
      detailsClearTimers();
      det.suppressHover = det.suppressFocus = false;
    }
    detailsApply();
    detailsEvaluate();
  }
  function detailsRecords(records) {
    if (disposed) return;
    if (paused) {
      if (det.active) detailsSync();
      return;
    }
    for (const r of records) {
      if (r.type === "attributes") {
        if (!isOwned(r.target)) return detailsSync();
        continue;
      }
      // Any change in the header row (a new neighbour, the padlock taken out) re-checks the padlock's place.
      if (det.active && r.target === det.lock?.parentElement) return detailsSync();
      if (det.active && r.removedNodes.length && [...r.removedNodes].includes(det.lock)) return detailsSync();
      for (const n of [...r.addedNodes, ...r.removedNodes]) {
        if (n.nodeType !== 1 || isOwned(n)) continue;
        if (n.matches(DETAILS_REL) || n.querySelector(DETAILS_REL)) return detailsSync();
      }
    }
  }
  const onDetailsPointer = guarded("details-pointer", (e) => {
    if (e.type === "pointerout") {
      if (e.relatedTarget) return;
      det.pt = null; // left the window
    } else det.pt = { x: e.clientX, y: e.clientY };
    if (detailsAuto()) detailsEvaluate();
  });
  const onDetailsFocus = guarded("details-focus", (e) => {
    if (e.type === "focusin") det.lockFocused = Boolean(det.lock) && e.target === det.lock;
    else {
      if (det.lock && e.target === det.lock) queueMicrotask(() => { if (det.lock.isConnected && D.activeElement !== det.lock) det.lockFocused = false; });
      // Moving between the padlock, the button and the card hasn't left: the focusin that follows decides.
      const to = e.relatedTarget;
      if (to && (to === det.lock || to === det.toggle || det.aside?.contains(to))) return;
    }
    if (detailsAuto()) queueMicrotask(guarded("details-focus", () => detailsEvaluate()));
  });
  // Reads T3's pressed state before T3 handles the click; never stops or changes the click.
  const onDetailsClick = guarded("details-click", (e) => {
    const t = e.target?.closest?.(DETAILS_TOGGLE_IN_ROW);
    if (!t) return;
    if (t.getAttribute("aria-pressed") === "true") {
      // Closing: cancel any pending reveal; a parked pointer has nothing to bring back.
      det.openedAt = 0;
      if (det.active) detailsClearTimers();
    } else {
      // Opening: the card T3 docks next starts shown, Auto-hide included.
      det.openedAt = performance.now();
      det.suppressHover = false;
      det.suppressFocus = false;
    }
  });
  const onDetailsKey = guarded("details-key", (e) => {
    if (!det.active || e.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (e.key === "ArrowDown" && e.target === det.toggle) {
      e.preventDefault();
      det.suppressHover = false;
      det.suppressFocus = false;
      detailsClearTimers();
      detailsSetShown(true); // the shown attribute and the inert removal land before focus() needs them
      const into = [...det.aside.querySelectorAll(DETAILS_FOCUSABLE)].find((el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility === "visible") ?? det.aside;
      into.focus();
      return;
    }
    if (e.key !== "Escape") return;
    const ae = D.activeElement;
    const inCard = Boolean(ae && det.aside.contains(ae));
    if (!(inCard || ae === det.toggle || ae === det.lock)) return;
    if (det.aside.querySelector(DETAILS_MENU_OPEN)) return; // a card menu handles it first
    if (inCard && ae.matches?.(DETAILS_EDITABLE)) return;
    if (ae !== det.toggle) det.toggle.focus();
    if (settings.detailsMode !== "auto") return; // Locked: only focus moves
    det.suppressFocus = true;
    det.suppressHover = detailsZones().onButtons; // once tucked, only the buttons could bring it back
    detailsClearTimers();
    detailsSetShown(false);
  });
  const DETAILS_LISTENERS = [["pointermove", onDetailsPointer, { capture: true, passive: true }], ["pointerout", onDetailsPointer, { capture: true, passive: true }],
    ["focusin", onDetailsFocus, true], ["focusout", onDetailsFocus, true], ["click", onDetailsClick, true], ["keydown", onDetailsKey, true]];
  /** The observer and listeners run only while "Float over the chat" is on. */
  function detailsConnect(on) {
    if (on === det.on) return;
    det.on = on;
    if (on) {
      det.obs = new MutationObserver(guarded("details-observer", detailsRecords));
      det.obs.observe(D.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["aria-pressed", "aria-expanded", "data-thread-details-panel"] });
      for (const [type, fn, opts] of DETAILS_LISTENERS) D.addEventListener(type, fn, opts);
    } else {
      det.obs?.disconnect();
      det.obs = null;
      det.lockFocused = false;
      for (const [type, fn, opts] of DETAILS_LISTENERS) D.removeEventListener(type, fn, opts);
      det.pt = null;
      det.suppressHover = det.suppressFocus = false;
    }
  }
  cleanups.push(() => {
    detailsConnect(false);
    detailsClearTimers();
    if (det.inerted) det.inerted.inert = false;
    det.described?.removeAttribute("aria-description");
    det.lock?.remove();
    for (const a of ["data-t3x-details-float", "data-t3x-details-mode", "data-t3x-details-docked", "data-t3x-details-shown", "data-t3x-details-center", "data-t3x-chat-fit"]) D.documentElement.removeAttribute(a);
  });
  // ---------- observer, polling, diag ----------

  const isOwned = (n) => {
    const el = n && (n.nodeType === 1 ? n : n.parentElement);
    return Boolean(el && el.closest?.(`[${OWN}]`));
  };
  let scheduled = false;
  let lastRun = 0;
  const run = guarded("observer", () => {
    rafId = 0;
    if (disposed) return;
    scheduled = false;
    lastRun = performance.now();
    checkRoute();
    ensure();
    checkUI();
  });
  const rowText = (n) => Boolean(n?.parentElement?.closest('[data-testid="sidebar-row-card"], [data-testid="sidebar-row-slim"]'));
  const footerText = (n) => Boolean(
    n?.parentElement?.matches?.(".chat-markdown, .chat-markdown > p:has(> sub)") ||
    n?.parentElement?.closest?.("[data-markdown-details-summary], [data-markdown-details] > summary")
  );
  const footerNodeRelevant = (n) => n?.nodeType === 1 && !isOwned(n) && (
    Boolean(n.matches?.(".chat-markdown, [data-markdown-details], sub, p")) ||
    Boolean(n.querySelector?.(".chat-markdown, [data-markdown-details], sub"))
  );
  observer = new MutationObserver((records) => {
    if (paused || disposed) return;
    let footerDirty = false;
    let shouldSchedule = false;
    for (const r of records) {
      if (isOwned(r.target)) continue;
      if (r.type === "attributes") {
        if (r.target.nodeType === 1 && r.target.closest?.(".chat-markdown")) {
          if (r.attributeName !== "class" || r.target.matches?.(".chat-markdown, .chat-markdown > div")) {
            footerDirty = true;
            shouldSchedule = true;
          }
        }
        continue;
      }
      if (r.type === "characterData") {
        const isFooter = footerText(r.target);
        if (isFooter) footerDirty = true;
        if (!rowText(r.target) && !isFooter) continue; // sidebar rows' text + footer mixed-sub / fold summaries
        shouldSchedule = true;
        continue;
      }
      const nodes = [...r.addedNodes, ...r.removedNodes];
      // A native redraw can remove just ✦. Restore it through the usual throttled,
      // bounded mount pass. Ignore our own moves when the button is still attached.
      if (nodes.length && nodes.every(isOwned)) {
        const panel = features.panel.node;
        if (!panel || panel.isConnected || !nodes.includes(panel)) continue;
      }
      shouldSchedule = true;
      if (!footerDirty) {
        const targetEl = r.target.nodeType === 1 ? r.target : r.target.parentElement;
        if (targetEl?.closest?.(".chat-markdown") || nodes.some(footerNodeRelevant)) footerDirty = true;
      }
    }
    // Classify footer folds and closing <sub> lines synchronously in the observer microtask before first paint,
    // even if the debounced full pass is already scheduled.
    if (footerDirty) {
      try { markFooterMixedSubs(D); } catch (e) { noteError("footer", e); }
    }
    if (!shouldSchedule || scheduled) return;
    scheduled = true;
    later(Math.max(0, 250 - (performance.now() - lastRun)), () => {
      if (!disposed) rafId = requestAnimationFrame(run);
    });
  });
  observer.observe(D.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["itemprop", "class", "data-markdown-details", "data-markdown-details-summary"] });
  cleanups.push(() => observer.disconnect());
  // React writes data-markdown-details-open a tick after the click. Re-read then, so a stored
  // choice is confirmed and an in-flight click is not repeated.
  const madeAttrObserver = new MutationObserver((records) => {
    for (const r of records) {
      if (r.attributeName !== "data-markdown-details-open" || !r.target) continue;
      let made = false;
      try {
        made = r.target.matches(FOOTER_MADE);
      } catch {
        made = true;
      }
      if (made) {
        rerunMade();
        return;
      }
    }
  });
  madeAttrObserver.observe(D.body, { subtree: true, attributes: true, attributeFilter: ["data-markdown-details-open"] });
  cleanups.push(() => madeAttrObserver.disconnect());

  const shelfAttrObserver = new MutationObserver((records) => {
    if (paused || disposed) return;
    for (const r of records) {
      const t = r.target;
      if (!t || t.nodeType !== 1 || isOwned(t)) continue;
      if ((r.attributeName === "aria-expanded" && t.matches?.(previewSelector)) ||
          (r.attributeName === "data-sidebar-row" && (groupPreviews.has(t) || t.matches?.(previewSelector)))) {
        render();
        return;
      }
      if (r.attributeName === "aria-expanded" && t.matches?.('[data-testid="sidebar-working-shelf-toggle"], [data-testid="sidebar-snoozed-shelf-toggle"], [data-testid="sidebar-settled-shelf-toggle"]')) {
        if (t.getAttribute("data-testid") === "sidebar-working-shelf-toggle") {
          try { syncResultGroups(); } catch (e) { noteError("resultGroups", e); }
        }
        scheduleShelfSync({ user: true });
        scheduleFitSync({ user: true });
        return;
      }
      if (r.attributeName === "aria-current" && t.closest?.("li[data-thread-item]")) {
        scheduleShelfSync();
        scheduleFitSync();
        return;
      }
    }
  });
  shelfAttrObserver.observe(D.body, { subtree: true, attributes: true, attributeFilter: ["aria-expanded", "aria-current", "data-sidebar-row"] });
  cleanups.push(() => shelfAttrObserver.disconnect());

  // Theme changes: recompute the marker colour (attributes on <html> only, cheap).
  const themeObserver = new MutationObserver(guarded("theme", () => later(50, updateMarkColor)));
  themeObserver.observe(D.documentElement, { attributes: true, attributeFilter: ["class", "data-theme-id", "data-theme-selected", "style"] });
  cleanups.push(() => themeObserver.disconnect());

  let checkRouteHash = location.hash;
  const routeTick = () => {
    // A member can change without changing the header's winning icon.
    if (!D.hidden && groupPreviews.size && !paused && !disposed) syncGroupPreviews();
    if (checkRouteHash !== location.hash) { checkRouteHash = location.hash; checkCancel("hash"); checkVersionReady.then(() => checkWake(true)); }
    if (checkRoute()) { render(); later(800, () => { fetchSettle(); fetchThreadTimes(); }); }
  };
  every(1000, routeTick); // TanStack's pushState doesn't fire hashchange
  listen(W, "hashchange", routeTick);
  every(POLL_MS, () => {
    if (D.visibilityState === "visible") fetchState(); // T3's cache is read right after each answer
  });
  every(30e3, () => {
    if (D.visibilityState === "visible") fetchBurn();
  });
  every(15e3, () => {
    if (D.visibilityState === "visible") {
      fetchNeeds();
      fetchThreadTimes();
    }
  });
  every(10e3, () => {
    if (D.visibilityState === "visible") {
      const current = isLocalThread() && settleData?.threads?.[route.threadId];
      fetchSettle(Boolean(current && (current.state === "working" || current.holdKind === "awaiting-reply")));
    } else if (Date.now() - lastViewReport >= 60e3) fetchSettle();
  });
  cleanups.push(closeReadingView);
  listen(W, "pagehide", closeReadingView);
  listen(W, "pageshow", () => {
    if (viewClosed) { viewClosed = false; enteredAt = Date.now(); fetchSettle(true); }
  });
  // Only report transitions, not individual keystrokes. Allow T3 to flush its draft store.
  listen(D, "input", e => {
    const editor = e.target?.closest?.('[data-testid="composer-editor"]');
    if (!editor || !isLocalThread()) return;
    const hasText = Boolean(editor.textContent?.trim());
    if (hasText === composerHasText) return;
    composerHasText = hasText;
    if (hasText) fetchSettle(true);
    else later(750, () => fetchSettle(true));
  }, true);
  listen(W, "storage", e => { if (e.key === "t3code:composer-drafts:v1") fetchSettle(); });
  listen(W, "focus", () => { enteredAt = Date.now(); fetchBurn(); fetchNeeds(); fetchSettle(); fetchThreadTimes(); checkCancel("focus"); fetchState().then(() => {checkWake(); checkSeen();}); });
  listen(W, "blur", () => checkCancel("focus"));
  listen(D, "visibilitychange", () => { checkCancel("focus"); if (D.visibilityState === "visible") checkWake(); });
  // A pair begun while fonts were loading can never be read; start again once they finish.
  listen(D.fonts, "loadingdone", () => { if (checkPair !== null && !checkPairFonts) checkCancel("fonts"); checkVersionReady.then(() => checkWake()); });
  every(30e3, () => render({ fromClockTick: true })); // ages, time-limit shelves, and "stale" marks move on even without new data
  listen(D, "visibilitychange", () => {
    if (D.visibilityState === "visible") {
      fetchState();
      fetchBurn();
      fetchNeeds();
      fetchSettle();
      fetchThreadTimes();
    }
  });

  // Opt-in debug counts (localStorage "t3x:diag" = "1"), plus one check-in the first time each new
  // version of the add-ons loads, so an install can be confirmed. Never titles, message text, ids,
  // account details or font choices: counts, flags and fixed words only.
  const report = () => {
    if (disposed) return;
    const vs = currentViews();
    const p = new URLSearchParams({ v: "r2", route: route.kind, local: String(isLocalThread()), chain: String(Boolean(lastState?.handover?.chain)) });
    for (const [k, v] of Object.entries(status)) p.set(`f.${k}`, v);
    const cards = [...D.querySelectorAll('[data-testid="sidebar-row-card"]')];
    p.set("cards", String(cards.length));
    p.set("cardsInline", String(cards.filter((c) => getComputedStyle(c.querySelector(":scope > div.relative") ?? c).display === "grid").length));
    p.set("cardH", cards.slice(0, 6).map((c) => c.offsetHeight).join("|"));
    const cur = D.querySelector('[data-testid^="sidebar-row-"][aria-current="page"]');
    p.set("marker", !cur ? "norow" : getComputedStyle(cur, "::after").content !== "none" ? "bar" : getComputedStyle(cur).outlineStyle !== "none" ? "outline" : "none");
    const curTitle = cur?.querySelector(TITLE_SEL);
    p.set("curW", curTitle ? getComputedStyle(curTitle).fontWeight : "none");
    p.set("editor", String(Boolean(composerEditor())));
    p.set("usageAgeS", lastState?.usage?.fetchedAt ? String(Math.round((Date.now() - lastState.usage.fetchedAt) / 1000)) : "none");
    p.set("t3cache", t3.state);
    p.set("labs", String(compactLabs(vs).length));
    p.set("labsFresh", String(compactLabs(vs).filter((v) => !v.stale).length));
    p.set("labsT3", String(compactLabs(vs).filter((v) => v.source === "t3").length));
    p.set("hist", histBroken() ? "broken" : histCount === null ? "none" : String(Math.min(histCount, 999999)));
    const bt = Object.values(burnData?.threads ?? {}).filter((e) => e && BURN_TIERS.has(e.tier));
    p.set("burnN", String(bt.length));
    p.set("burnHot", String(bt.filter((e) => ["warm", "hot", "blazing"].includes(e.tier)).length));
    p.set("burnEmber", String(bt.filter((e) => e.tier === "burst").length));
    p.set("burnRows", String(burnCounts.rows));
    p.set("needsN", String(Object.keys(needsData?.threads ?? {}).length));
    p.set("needsRows", String(needsCounts.rows));
    p.set("needsHdrs", String(needsCounts.hdrs));
    p.set("needsErr", needsCounts.err);
    p.set("needsBudget", String(needsCounts.budget));
    p.set("fh", String(D.documentElement.hasAttribute("data-t3x-fh")));
    p.set("fb", String(D.documentElement.hasAttribute("data-t3x-fb")));
    p.set("fm", String(D.documentElement.hasAttribute("data-t3x-fm")));
    // Font chain, flags only: is the face loaded and in the document, does the CSS name it, does it render.
    const faceState = (role) => roleFaces[role]?.face ? roleFaces[role].face.status : "none";
    const cssNames = (sel, alias) => { const el = D.querySelector(sel); return !el ? "none" : String(getComputedStyle(el).fontFamily.split(",")[0].trim().replace(/^["']|["']$/g, "") === alias); };
    const renders = (alias) => { try { const c = D.createElement("canvas").getContext("2d"), t = "Handwriting mmmWWW iii"; c.font = "32px monospace"; const a = c.measureText(t).width; c.font = `32px "${alias}", monospace`; return String(Math.abs(c.measureText(t).width - a) > 0.5); } catch { return "false"; } };
    p.set("fmFace", faceState("main"));
    p.set("fmSet", String(Boolean(roleFaces.main?.face && D.fonts.has(roleFaces.main.face))));
    p.set("fmCss", cssNames('[data-message-role="assistant"] .chat-markdown p', "T3X Main"));
    p.set("fmDraw", renders("T3X Main"));
    p.set("ftReplies", String(D.documentElement.hasAttribute("data-t3x-ft-replies")));
    p.set("fc", String(D.documentElement.hasAttribute("data-t3x-fc")));
    p.set("fcFace", faceState("composer"));
    p.set("fcCss", cssNames('[data-testid="composer-editor"]', "T3X Composer"));
    p.set("fcDraw", renders("T3X Composer"));
    p.set("fq", String(D.documentElement.hasAttribute("data-t3x-fquestions")));
    p.set("fqCss", cssNames('[data-slot="collapsible"]:has(> [data-pending-user-input-toggle]) > [data-slot="collapsible-panel"] .chat-markdown p', "T3X Questions"));
    p.set("fqOpt", cssNames('[data-slot="collapsible"]:has(> [data-pending-user-input-toggle]) > [data-slot="collapsible-panel"] button[aria-pressed] > div > span', "T3X Questions"));
    p.set("fr", String(D.documentElement.hasAttribute("data-t3x-fr")));
    p.set("frCss", cssNames('.cursor-auto.ms-7.max-h-96.select-text .chat-markdown p', "T3X Reasoning"));
    p.set("faces", String([...D.fonts].filter((f) => f.family.replace(/^["']|["']$/g, "").startsWith("T3X ")).length));
    p.set("fontsReady", D.fonts.status);
    p.set("owned", String(D.querySelectorAll(`[${OWN}]`).length));
    p.set("errors", String(errors.length));
    p.set("paused", String(paused));
    // Break check, flags only: the first failing build condition, where the main script was seen,
    // how many resource entries exist (all, and on the page's own scheme and host), the pairs and the last /screen status.
    const mainName = lastState?.t3MainJs, entries = performance.getEntriesByType("resource");
    const own = (e) => { try { const u = new URL(e.name); return u.protocol === location.protocol && u.host === location.host; } catch { return false; } };
    p.set("bc", checkBuildWhy());
    p.set("bcRT", String(checkMainRT(mainName)));
    p.set("bcDom", String(checkMainDom(mainName)));
    p.set("bcRTn", String(Math.min(entries.length, 999999)));
    p.set("bcRTapp", String(Math.min(entries.filter(own).length, 999999)));
    p.set("bcFocus", String(D.hasFocus()));
    p.set("bcPending", String(checkPair !== null));
    for (const [k, v] of [["bcStarted", checkDiag.started], ["bcPairs", checkDiag.pairs], ["bcCancelled", checkDiag.cancelled], ["bcRead", checkDiag.read], ["bcAgree", checkDiag.agree], ["bcSent", checkDiag.sent]]) p.set(k, String(Math.min(v, 999999)));
    p.set("bcStop", checkDiag.stop);
    p.set("bcSend", checkDiag.send);
    fetch(`${BASE}diag?${p}`, { cache: "no-store" }).catch(() => {});
  };
  if (safeGet("t3x:diag") === "1") {
    later(8000, report);
    every(5 * 60e3, report);
  } else {
    fetch(`${BASE}version`, { cache: "no-store" })
      .then((r) => (r.ok ? r.text() : null))
      .then((v) => {
        if (disposed || !v || safeGet("t3x:reported-version") === v) return;
        try {
          localStorage.setItem("t3x:reported-version", v);
        } catch {}
        later(8000, report);
      }, () => {});
  }
  try {
    localStorage.removeItem("t3x:dev-until"); // the build-time 20 s reload aid is gone
  } catch {}

  W.t3xTeardown = () => {
    footerControlsActive = false;
    suppressShelfCommit = true;
    teardownVisualization();
    disposed = true;
    routeToken++; // any response still on its way belongs to a torn-down copy
    inflight = null;
    for (const c of requests) c.abort();
    requests.clear();
    for (const stop of [...t3Pending]) stop(); // abort T3 reads in flight, close their connections
    if (rafId && typeof cancelAnimationFrame === "function") cancelAnimationFrame(rafId);
    for (const fn of cleanups.splice(0)) {
      try {
        fn();
      } catch {}
    }
    for (const id of timers) {
      clearTimeout(id);
      clearInterval(id);
    }
    timers.clear();
    closePopover();
    endInspector();
    closeFontWorkspace(false);
    closeFontPreviews();
    if (needsTipEl) { needsTipEl.remove(); needsTipEl = null; }
    needsTipOwner = null;
    if (settleTipEl) { settleTipEl.remove(); settleTipEl = null; }
    settleTipOwner = null;
    settleTipShowTimer = 0;
    savingReadHolds.clear();
    pendingErrTimer = 0;
    if (readErrorToast) { readErrorToast.remove(); readErrorToast = null; }
    if (typeof clearNeedsRow === "function") for (const [li, entry] of [...needsNodes.entries()]) clearNeedsRow(li, entry);
    else needsNodes.clear();
    if (typeof clearSettleRow === "function") for (const [li, entry] of [...settleNodes.entries()]) clearSettleRow(li, entry);
    else settleNodes.clear();
    if (typeof clearLastMsgRow === "function") for (const [li, entry] of [...lastMsgNodes.entries()]) clearLastMsgRow(li, entry);
    else lastMsgNodes.clear();
    if (typeof setHeaderPill === "function") for (const btn of D.querySelectorAll("[data-t3x-needs-hdr]")) setHeaderPill(btn, 0, new Set(), {});
    for (const f of Object.values(features)) f.node?.remove();
    D.querySelectorAll(`[${OWN}]`).forEach((n) => n.remove());
    for (const a of ROOT_ATTRS) D.documentElement.removeAttribute(a);
    for (const el of D.querySelectorAll("[data-t3x-usage-page]")) el.removeAttribute("data-t3x-usage-page");
    for (const el of D.querySelectorAll("[data-t3x-shelf-folded]")) el.removeAttribute("data-t3x-shelf-folded");
    for (const el of D.querySelectorAll("[data-t3x-settled-folded]")) el.removeAttribute("data-t3x-settled-folded");
    for (const el of D.querySelectorAll("[data-t3x-fit-folded]")) el.removeAttribute("data-t3x-fit-folded");
    for (const el of D.querySelectorAll("[data-t3x-fit-shelf]")) el.removeAttribute("data-t3x-fit-shelf");
    for (const el of D.querySelectorAll("[data-t3x-fit-hide-settled-more]")) el.removeAttribute("data-t3x-fit-hide-settled-more");
    for (const el of D.querySelectorAll("[data-t3x-showing]")) el.removeAttribute("data-t3x-showing");
    clearResultGroupsDom();
    for (const el of D.querySelectorAll("[data-t3x-older]")) el.removeAttribute("data-t3x-older");
    for (const el of D.querySelectorAll("[data-t3x-tailnet]")) el.removeAttribute("data-t3x-tailnet");
    for (const el of D.querySelectorAll("[data-t3x-clock]")) el.removeAttribute("data-t3x-clock");
    D.documentElement.removeAttribute("data-t3x-footer-managed");
    for (const el of D.querySelectorAll("[data-t3x-footer-made-fold]")) el.removeAttribute("data-t3x-footer-made-fold");
    for (const el of D.querySelectorAll("[data-t3x-footer-team-fold]")) el.removeAttribute("data-t3x-footer-team-fold");
    for (const el of D.querySelectorAll("[data-t3x-footer-sub]")) el.removeAttribute("data-t3x-footer-sub");
    for (const el of D.querySelectorAll("table")) madeDayCache.delete(el);
    for (const el of D.querySelectorAll('[data-t3x-title="1"]')) { el.removeAttribute("title"); el.removeAttribute("data-t3x-title"); }
    for (const el of D.querySelectorAll(".t3x-made-hover")) el.classList.remove("t3x-made-hover");
    for (const role of Object.keys(ROLE)) {
      D.documentElement.removeAttribute(ROLE[role].attr);
      dropRoleFaces(role);
    }
    delete W.t3xTeardown;
  };

  const unwrapMatchMedia = wrapMatchMedia(W, () => !disposed && !settings.narrowAutoHide);
  cleanups.push(() => {
    unwrapMatchMedia();
    refreshNarrowSidebar(D, reactFiber); // back to T3's own layout
  });
  // T3 may already have drawn the pop-over layout before this file arrived.
  if (!settings.narrowAutoHide && W.matchMedia?.t3xNative?.call(W, NARROW_SIDEBAR_QUERY).matches) refreshNarrowSidebar(D, reactFiber);
  applyRootAttrs();
  syncMacApp();
  applyFonts();
  syncUsageMarker();
  updateMarkColor();
  writeDyn();
  ensure();
  fetchState();
  fetchBurn();
  fetchNeeds();
  fetchSettle();
  fetchThreadTimes();
})();
