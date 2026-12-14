/**
 * Pure core for unified 4-state sidebar thread settle status & auto-settle protection.
 * Zero I/O, deterministic, fail-closed:
 *   1. `needs`  ("Needs you")    — open card/approval or footer Needs you items -> auto-settle NEVER
 *   2. `hold`   ("Don't settle") — red footer, failed/child run, keep-open, no verdict -> auto-settle NEVER
 *   3. `read`   ("Read first")   — done, but agent flagged read-first, unread since reply,
 *                                  protected via Keep to read, or manually unsettled -> auto-settle NEVER
 *   4. `settle` ("Can settle")   — green footer, zero blockers, opened after reply (or marked Done)
 *                                  -> auto-settle ALLOWED (when not pinned/snoozed/disabled)
 *   5. `none`                    — active run (Working shelf), Snoozed, Settled, or empty thread
 *
 * Parses BOTH the Zero-Cruft lean 3-line footer (`- **Status:**` / `- **Needs you:**`)
 * and legacy 3-column markdown tables (`itemprop="settle-yes|no"`).
 */

const SAFE_ID_RE = /^[A-Za-z0-9:%._-]{1,200}$/;
const SAFE_REPLY_ID_RE = /^[A-Za-z0-9:%._-]{1,240}$/;

export const KEEP_OPEN_RE = /\b(?:keep|leave)\s+(?:(?:this|the)\s+thread|this|it)\s+(?:open|unsettled|active)\b|\b(?:don['’]?t|do\s+not)\s+(?:auto[- ]?)?settle\s+(?:(?:this|the)\s+thread|this|it)\b|(?:^|[.!?\n]\s*)(?:please\s+)?(?:(?:don['’]?t|do\s+not)\s+(?:auto[- ]?)?settle|(?:keep|leave)\s+(?:open|unsettled))(?:\s+please)?(?=[.!\n]|$)/i;

function stripInlineMarkup(s) {
  return String(s ?? "")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[*_`~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanShort(s, max = 76) {
  const out = stripInlineMarkup(s).replace(/^[\s—–:-]+/, "").trim();
  if (!out) return null;
  return out.length > max ? `${out.slice(0, max - 1).trimEnd()}…` : out;
}

function isNoneValue(raw) {
  const s = stripInlineMarkup(raw).toLowerCase().replace(/[.!]+$/, "").trim();
  return !s || /^(?:(?:none|nothing|n\/a|na|nil|no(?:\s+(?:open\s+)?(?:items?|asks?|action\s+needed))?|zero|0)(?:\s+(?:yet|for\s+now|right\s+now|so\s+far|currently|at\s+(?:this\s+point|the\s+moment)|pending|needed|required|open))?|not\s+yet|-+|—+|–+)(?:$|\s*[—–\-:(,.!])/.test(s);
}

function parseFenceOpen(line) {
  const m = /^ {0,3}(`{3,}|~{3,})/.exec(line);
  if (!m) return null;
  const ch = m[1][0];
  if (ch === "`" && line.slice(m[0].length).includes("`")) return null;
  return { ch, len: m[1].length };
}

function isFenceClose(line, fence) {
  const m = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
  return Boolean(m && m[1][0] === fence.ch && m[1].length >= fence.len);
}

function splitTableRow(line) {
  const trimmed = line.trim();
  if (!trimmed.includes("|")) return null;
  let core = trimmed;
  if (core.startsWith("|")) core = core.slice(1);
  if (core.endsWith("|") && !core.endsWith("\\|")) core = core.slice(0, -1);
  const cells = [];
  let cur = "";
  let inCode = false;
  for (let i = 0; i < core.length; i++) {
    const ch = core[i];
    if (ch === "\\" && !inCode && i + 1 < core.length && core[i + 1] === "|") {
      cur += "|";
      i++;
      continue;
    }
    if (ch === "`") inCode = !inCode;
    if (ch === "|" && !inCode) {
      cells.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells.length >= 2 ? cells : null;
}

function isSeparatorRow(cells) {
  return Boolean(cells && cells.length >= 3 && cells.every((c) => /^:?-{1,}:?$/.test(c.trim())));
}

/**
 * Find the index of the last top-level horizontal rule (`---`, `***`, `___`) outside fenced code,
 * raw HTML blocks, HTML comments, and `<details>` folds. Returns -1 if none.
 */
export function findLastTopLevelHr(lines) {
  let lastHr = -1;
  let fence = null;
  let detailsDepth = 0;
  let inParagraph = false;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trimEnd();
    if (fence) {
      if (isFenceClose(trimmed, fence)) fence = null;
      continue;
    }
    if (!trimmed.trim()) {
      inParagraph = false;
      continue;
    }
    const opened = parseFenceOpen(raw);
    if (opened) {
      fence = opened;
      inParagraph = false;
      continue;
    }
    if (/^ {0,3}<details(?:\s|>|$)/i.test(raw)) {
      detailsDepth++;
      if (/<\/details\s*>/i.test(raw)) detailsDepth = Math.max(0, detailsDepth - 1);
      inParagraph = false;
      continue;
    }
    if (detailsDepth > 0) {
      if (/<\/details\s*>/i.test(raw)) detailsDepth = Math.max(0, detailsDepth - 1);
      continue;
    }
    // CommonMark Setext H2 underline right after paragraph text is NOT an HR
    if (inParagraph && /^ {0,3}(?:=+|-+)[ \t]*$/.test(trimmed)) {
      inParagraph = false;
      continue;
    }
    if (/^ {0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/.test(trimmed)) {
      lastHr = i;
      inParagraph = false;
      continue;
    }
    if (/^ {0,3}(?:#{1,6}(?:\s|$)|>|\s*[-*+]\s|\s*\d+[.)]\s)/.test(raw)) {
      inParagraph = false;
      continue;
    }
    inParagraph = true;
  }
  return lastHr;
}

function classifyStatusText(raw) {
  const s = String(raw ?? "");
  const plain = stripInlineMarkup(s);
  if (
    /itemprop\s*=\s*["'][^"']*\bsettle-no\b/i.test(s)
    || /🔴/.test(s)
    || /\bdon['’]?t\s+settle(?:\s+yet)?\b/i.test(plain)
    || /\bdo\s+not\s+settle\b/i.test(plain)
    || /\bnot\s+wrapped\s+up\b/i.test(plain)
  ) {
    const m = /(?:don['’]?t\s+settle(?:\s+yet)?|do\s+not\s+settle|not\s+wrapped\s+up)\s*(?:[—–:]|\s-\s)\s*(.+)$/i.exec(plain);
    return { verdict: "red", reason: m ? cleanShort(m[1]) : null };
  }
  if (
    /itemprop\s*=\s*["'][^"']*\bsettle-read\b/i.test(s)
    || /📖/.test(s)
    || /\bread\s+first\b/i.test(plain)
    || /\bsettle\s+(?:but|after)\s+read/i.test(plain)
  ) {
    const m = /(?:read\s+first|settle\s+(?:but|after)\s+reading)\s*(?:[—–:]|\s-\s)\s*(.+)$/i.exec(plain);
    return { verdict: "read", reason: m ? cleanShort(m[1]) : null };
  }
  if (
    /itemprop\s*=\s*["'][^"']*\bsettle-yes\b/i.test(s)
    || /🟢/.test(s)
    || /\bsafe\s+to\s+settle\b/i.test(plain)
    || /^wrapped\s+up[.!]?$/i.test(plain)
  ) {
    const m = /(?:safe\s+to\s+settle|wrapped\s+up)\s*(?:[—–:]|\s-\s)\s*(.+)$/i.exec(plain);
    return { verdict: "green", reason: m ? cleanShort(m[1]) : null };
  }
  return { verdict: null, reason: null };
}

function splitNeedsList(raw) {
  if (isNoneValue(raw)) return [];
  const plain = stripInlineMarkup(raw);
  if (isNoneValue(plain)) return [];
  // Check for numbered items like "1. Approve push · 2. Pick layout" or "1. Foo; 2. Bar"
  const numbered = [...plain.matchAll(/(?:^|[;\n·•|]\s*|\s+)(\d+)\.\s+(.+?)(?=(?:\s*(?:[;\n·•|]\s*|\s+)\d+\.\s)|$)/g)];
  if (numbered.length >= 1) {
    return numbered.map((m) => cleanShort(`${m[1]}. ${m[2]}`, 72)).filter(Boolean);
  }
  // Single plain non-empty ask
  const one = cleanShort(plain, 72);
  return one ? [one] : [];
}

/**
 * Parse the lean 3-line footer starting after the last top-level `---`:
 *   - **Status:** `🟢 Safe to settle` | `📖 Read first` — <note> | `🔴 Don't settle yet` — <reason>
 *   - **Needs you:** <numbered asks> | none
 *   - **Meta:** ...
 */
export function parseLeanFooterLines(lines, startIdx) {
  let statusLine = null;
  let needsParts = [];
  let inNeeds = false;
  let foundStatus = false;

  for (let i = startIdx; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (!trimmed) {
      if (foundStatus && needsParts.length) inNeeds = false;
      continue;
    }
    // Match optional bullet (`- `, `* `, `• `) + optional bold `**Label:**`
    const field = /^(?:[-*•]\s+)?(?:\*\*|__)?(Status|Needs\s+you|Meta)(?:\*\*|__)?\s*:\s*(?:\*\*|__)?(.*)$/i.exec(trimmed);
    if (field) {
      const key = field[1].toLowerCase().replace(/\s+/g, " ");
      const val = field[2].trim();
      if (key === "status") {
        statusLine = val;
        foundStatus = true;
        inNeeds = false;
      } else if (key === "needs you") {
        inNeeds = true;
        if (val) needsParts.push(val);
      } else {
        inNeeds = false;
      }
      continue;
    }
    // Continuation indented bullets / numbered lines right under `Needs you:`
    if (inNeeds && /^(?:\s*[-*•]\s+|\s*\d+[.)]\s+)/.test(raw)) {
      needsParts.push(trimmed.replace(/^[-*•]\s+/, ""));
      continue;
    }
    // Stop if we hit a totally unrelated block before seeing Status
    if (!foundStatus) break;
    inNeeds = false;
  }

  if (!foundStatus || statusLine === null) return null;
  const st = classifyStatusText(statusLine);
  if (!st.verdict) return null;

  const items = [];
  for (const part of needsParts) {
    for (const item of splitNeedsList(part)) items.push(item);
  }
  return {
    format: "lean",
    verdict: st.verdict,
    reason: st.reason,
    needsItems: items,
    needsCount: items.length,
  };
}

function parseTableFooterLines(lines, startIdx) {
  if (startIdx + 1 >= lines.length) return null;
  const header = splitTableRow(lines[startIdx]);
  const sep = splitTableRow(lines[startIdx + 1]);
  if (!header || !sep || header.length < 3 || !isSeparatorRow(sep) || header.length !== sep.length) return null;
  const st = classifyStatusText(header[0]);
  if (!st.verdict) return null;
  const col2Reason = cleanShort(header[1]);

  const items = [];
  let inNeeds = false;
  for (let i = startIdx + 2; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || !line.includes("|")) break;
    const cells = splitTableRow(line);
    if (!cells) break;
    const lab = stripInlineMarkup(cells[0]).toLowerCase();
    if (lab) inNeeds = lab === "needs you";
    if (inNeeds) {
      const cell = cells[1] ?? "";
      const multi = [...cell.matchAll(/(?:^|<br\s*\/?>|\n)\s*\*\*(\d+)\.\s*([^*<]+?)\*\*/gi)];
      if (multi.length > 1) {
        for (const m of multi) {
          const t = cleanShort(`${m[1]}. ${m[2]}`, 72);
          if (t) items.push(t);
        }
      } else if (!isNoneValue(cell)) {
        const t = cleanShort(cell, 72);
        if (t) items.push(t);
      }
    }
  }
  return {
    format: "table",
    verdict: st.verdict,
    reason: st.reason || col2Reason,
    needsItems: items,
    needsCount: items.length,
  };
}

function parseLegacyItempropTail(lines) {
  let fence = null;
  let detailsDepth = 0;
  const topLines = [];
  for (const raw of lines) {
    const trimmed = raw.trimEnd();
    if (fence) {
      if (isFenceClose(trimmed, fence)) fence = null;
      continue;
    }
    const opened = parseFenceOpen(raw);
    if (opened) {
      fence = opened;
      continue;
    }
    if (/^ {0,3}<details(?:\s|>|$)/i.test(raw)) {
      detailsDepth++;
      if (/<\/details\s*>/i.test(raw)) detailsDepth = Math.max(0, detailsDepth - 1);
      continue;
    }
    if (detailsDepth > 0) {
      if (/<\/details\s*>/i.test(raw)) detailsDepth = Math.max(0, detailsDepth - 1);
      continue;
    }
    topLines.push(raw);
  }
  const tail = topLines.filter((ln) => ln.trim()).slice(-25);
  for (let i = tail.length - 1; i >= 0; i--) {
    const line = tail[i].trim();
    if (line.startsWith("|") && /itemprop\s*=\s*["'][^"']*\bsettle-(?:yes|no|read)\b/i.test(line)) {
      const st = classifyStatusText(line);
      if (!st.verdict) continue;
      const items = [];
      let inNeeds = false;
      for (let k = i + 1; k < tail.length; k++) {
        const rowLine = tail[k].trim();
        if (!rowLine.startsWith("|")) break;
        const cells = splitTableRow(rowLine);
        if (!cells || isSeparatorRow(cells)) continue;
        const lab = stripInlineMarkup(cells[0]).toLowerCase();
        if (lab) inNeeds = lab === "needs you";
        if (inNeeds && !isNoneValue(cells[1] ?? "")) {
          const t = cleanShort(cells[1], 72);
          if (t) items.push(t);
        }
      }
      return {
        format: "table",
        verdict: st.verdict,
        reason: st.reason,
        needsItems: items,
        needsCount: items.length,
      };
    }
  }
  return null;
}

/**
 * Parse a reply's footer (lean 3-line OR legacy 3-column table) strictly after the last top-level `---`,
 * with a safe fallback for legacy single-row `| <span itemprop="settle-...">` footers that omitted `---`.
 * Never guesses a verdict when no valid footer is present.
 */
export function parseReplyFooter(text) {
  const empty = { format: "none", verdict: null, reason: null, needsItems: [], needsCount: 0 };
  if (typeof text !== "string" || !text.trim()) return empty;
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const lastHr = findLastTopLevelHr(lines);
  if (lastHr >= 0) {
    let idx = lastHr + 1;
    while (idx < lines.length && !lines[idx].trim()) idx++;
    if (idx < lines.length) {
      const parsed = parseLeanFooterLines(lines, idx) || parseTableFooterLines(lines, idx);
      if (parsed) return parsed;
    }
  }
  return parseLegacyItempropTail(lines) || empty;
}

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype", "toString", "valueOf"]);

export function sanitizeReadHoldInput(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const threadId = typeof raw.threadId === "string" ? raw.threadId.trim() : "";
  const action = typeof raw.action === "string" ? raw.action.trim() : "";
  const replyId = raw.replyId == null || raw.replyId === "" ? null : (typeof raw.replyId === "string" ? raw.replyId.trim() : false);
  if (!SAFE_ID_RE.test(threadId) || FORBIDDEN_KEYS.has(threadId)) return null;
  if (!["keep", "done", "clear"].includes(action)) return null;
  if (replyId === false || (replyId !== null && !SAFE_REPLY_ID_RE.test(replyId))) return null;
  return { threadId, action, replyId };
}

/**
 * Single Source of Truth 4-state classifier shared by the T3 sidebar and auto-settlers.
 * Fail-closed on every ambiguity: autoSettleAllowed is true ONLY when every safety invariant holds.
 */
export function classifyThreadState(facts, hold = null) {
  const f = facts || {};
  const pinned = Boolean(f.pinned);
  const snoozed = Boolean(f.snoozed);
  const settled = Boolean(f.settled);
  const activeRun = Boolean(f.activeRun);
  const activeChildRun = Boolean(f.activeChildRun);
  const pendingRequests = Number(f.pendingRequestCount) || 0;
  const autoSettleDisabled = Boolean(f.autoSettleDisabled);
  const settledOverride = f.settledOverride ?? null;
  const latestRunStatus = f.latestRunStatus ?? null;
  const lastMsgRole = f.lastMsgRole ?? null;
  const lastReplyId = f.lastReplyId ?? null;
  const lastReplyAtMs = Number.isFinite(f.lastReplyAtMs) ? f.lastReplyAtMs : null;
  const lastHumanVisitAtMs = Number.isFinite(f.lastHumanVisitAtMs) ? f.lastHumanVisitAtMs : null;
  const keepOpenAsked = Boolean(f.keepOpenAsked);
  const movieCompanionFinish = Boolean(f.movieCompanionFinish);
  const footer = f.footer || { format: "none", verdict: null, reason: null, needsItems: [], needsCount: 0 };
  const needsOverride = f.needsOverride || null;

  const base = {
    state: "none",
    reason: null,
    unread: false,
    autoSettleAllowed: false,
    replyId: lastReplyId,
    replyAt: lastReplyAtMs,
    lastHumanVisitAt: lastHumanVisitAtMs,
    holdMode: null,
    pinned,
    groupId: typeof f.groupId === "string" && f.groupId ? f.groupId : null,
    n: 0,
    topics: [],
    more: 0,
  };

  if (settled) return { ...base, reason: "Already settled" };
  if (snoozed) return { ...base, reason: "Snoozed" };

  // Priority 1: Needs you (even if a run is paused in 'waiting' on a live card!)
  const footerNeedsN = lastMsgRole === "assistant" ? (Number(footer.needsCount) || 0) : 0;
  const overrideN = Number(needsOverride?.n) || 0;
  if (pendingRequests > 0 || overrideN > 0 || footerNeedsN > 0) {
    const topics = overrideN > 0
      ? (needsOverride.topics || []).slice(0, 5)
      : footerNeedsN > 0
        ? (footer.needsItems || []).slice(0, 5)
        : ["Question or approval waiting"];
    const totalN = Math.max(pendingRequests, overrideN, footerNeedsN);
    return {
      ...base,
      state: "needs",
      reason: topics[0] || "Waiting on your answer",
      n: totalN,
      topics,
      more: Math.max(0, totalN - topics.length),
    };
  }

  // Active work (running now OR waiting on running helpers, with no open asks):
  // T3's native Working shelf rows are skipped on the client; grouped/active rows get a quiet blue Working/Waiting cue.
  const activeChildCount = Math.max(activeChildRun ? 1 : 0, Number(f.activeChildCount) || 0);
  if (activeRun) {
    return { ...base, state: "working", workingKind: "running", reason: "Running right now" };
  }
  if (activeChildRun) {
    return {
      ...base,
      state: "working",
      workingKind: "waiting",
      activeChildCount,
      reason: activeChildCount === 1 ? "Waiting on 1 running helper" : `Waiting on ${activeChildCount} running helpers`,
    };
  }

  // Brand-new or empty thread with no messages yet
  if (!lastMsgRole) return base;

  // Priority 2: Work still open / blocked ("Don't settle")
  if (latestRunStatus === "failed" || latestRunStatus === "interrupted") {
    return {
      ...base,
      state: "hold",
      holdKind: latestRunStatus,
      reason: latestRunStatus === "failed" ? "Last run failed" : "Last run interrupted",
    };
  }
  if (lastMsgRole === "user") {
    return { ...base, state: "hold", holdKind: "awaiting-reply", reason: "Waiting for a reply" };
  }
  if (footer.verdict === "red") {
    return { ...base, state: "hold", holdKind: "red-footer", reason: footer.reason || "Work not finished yet" };
  }
  if (keepOpenAsked) {
    return { ...base, state: "hold", holdKind: "keep-open", reason: "You asked to keep this open" };
  }
  if (autoSettleDisabled) {
    return { ...base, state: "hold", holdKind: "auto-settle-off", reason: "Auto-settle turned off" };
  }

  // Real human visit strictly AFTER the latest assistant reply (2s tolerance avoids same-tick race)
  const visitedAfterReply = Boolean(
    lastHumanVisitAtMs !== null
    && lastReplyAtMs !== null
    && lastHumanVisitAtMs > lastReplyAtMs + 2000
  );
  const unread = !visitedAfterReply;

  // Does Andy's explicit Keep/Done override apply to THIS exact reply?
  const exactReplyMatch = Boolean(hold?.replyId && lastReplyId && hold.replyId === lastReplyId);
  const holdMatches = Boolean(
    hold
    && (hold.mode === "keep" || hold.mode === "done")
    && (!hold.replyId || !lastReplyId || hold.replyId === lastReplyId)
  );
  const activeHoldMode = holdMatches ? hold.mode : null;

  // Priority 3 (explicit Keep always wins, even on footer-less replies):
  if (activeHoldMode === "keep") {
    return {
      ...base,
      state: "read",
      unread,
      holdMode: "keep",
      reason: "Protected by you — stays until done",
    };
  }

  // Missing/unparseable footer: fail-closed unless Andy explicitly marked THIS exact reply Done reading!
  // Require a non-empty exact replyId match so a stale or replyId-less hold can never dismiss future replies.
  const footerlessDone = Boolean(activeHoldMode === "done" && exactReplyMatch);
  if (!footer.verdict && !footerlessDone) {
    if (unread) {
      return { ...base, state: "read", unread: true, reason: "Not opened since latest reply" };
    }
    return { ...base, state: "hold", holdKind: "no-verdict", reason: "No settle verdict in reply" };
  }

  // Finished movie companions/podcasts deliver to the published site/feed, so they are settle-able
  // immediately without waiting for Andy to open the thread (still protected on needs, hold, or Keep).
  const companionSettleReady = Boolean(
    movieCompanionFinish
    && settledOverride !== "active"
    && (footer.verdict === "green" || footer.verdict === "read")
  );

  // If Andy explicitly clicked "Done reading" on this exact reply, or a movie companion finished, skip read-first gates -> Can settle!
  if (activeHoldMode !== "done" && !companionSettleReady) {
    if (unread) {
      return {
        ...base,
        state: "read",
        unread: true,
        reason: footer.verdict === "read"
          ? (footer.reason || "Unread takeaway — read first")
          : "Not opened since latest reply",
      };
    }
    if (footer.verdict === "read") {
      return {
        ...base,
        state: "read",
        unread: false,
        reason: footer.reason || "Agent flagged: read before settling",
      };
    }
    if (settledOverride === "active") {
      return {
        ...base,
        state: "read",
        unread: false,
        reason: "Unsettled by you — stays until done",
      };
    }
  }

  // Priority 4: Can settle (done AND opened/cleared, or finished movie companion, zero blockers!)
  const autoSettleAllowed = Boolean(
    !pinned
    && !snoozed
    && !settled
    && !autoSettleDisabled
    && (settledOverride !== "active" || activeHoldMode === "done")
    && (footer.verdict === "green" || activeHoldMode === "done" || companionSettleReady)
  );
  return {
    ...base,
    state: "settle",
    unread: false,
    holdMode: activeHoldMode,
    autoSettleAllowed,
    reason: pinned
      ? (companionSettleReady ? "Movie companion finished · pinned (won't auto-settle)" : "Done & opened · pinned (won't auto-settle)")
      : activeHoldMode === "done"
        ? "Marked done reading · ready to settle"
        : companionSettleReady
          ? "Movie companion finished · ready to settle"
          : "Opened & ready · safe to auto-settle",
  };
}

/**
 * All-or-nothing auto-settle gate for T3 Code thread groups:
 * Never auto-settle any thread in a T3 thread group until EVERY unsettled thread in that group
 * is allowed to auto-settle. Returns a new map of threadId -> classified state.
 */
export function applyGroupSettleGate(classifiedById, factsById = {}) {
  const out = {};
  const byGroup = new Map();
  for (const [tid, cls] of Object.entries(classifiedById || {})) {
    const copy = { ...cls };
    out[tid] = copy;
    const f = factsById[tid];
    const gid = copy.groupId || (typeof f?.groupId === "string" && f.groupId ? f.groupId : null);
    if (!gid || f?.settled) continue;
    let list = byGroup.get(gid);
    if (!list) {
      list = [];
      byGroup.set(gid, list);
    }
    list.push(tid);
  }
  for (const tids of byGroup.values()) {
    if (tids.length < 2) continue;
    const memberReady = (tid) => {
      const f = factsById[tid];
      if (f?.isSubagent) {
        // A delegated subagent blocks the group while running, pending, failed/interrupted, or pinned/snoozed,
        // but once cleanly completed it does not permanently block the finished group.
        return Boolean(
          !f.activeRun
          && !f.activeChildRun
          && !(Number(f.pendingRequestCount) > 0)
          && f.latestRunStatus !== "failed"
          && f.latestRunStatus !== "interrupted"
          && !f.pinned
          && !f.snoozed
        );
      }
      return out[tid]?.autoSettleAllowed === true;
    };
    const blockingCount = tids.reduce((n, tid) => n + (memberReady(tid) ? 0 : 1), 0);
    if (blockingCount === 0) continue;
    for (const tid of tids) {
      const cls = out[tid];
      if (!cls || !cls.autoSettleAllowed) continue;
      cls.autoSettleAllowed = false;
      cls.groupBlocked = true;
      cls.groupBlockingCount = blockingCount;
      cls.reason = blockingCount === 1
        ? "Ready, waiting on 1 other thread in this group"
        : `Ready, waiting on ${blockingCount} other threads in this group`;
    }
  }
  return out;
}
