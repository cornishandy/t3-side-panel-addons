// Keep the visible status separate from permission to settle.
// Both lean replies and historical table footers are supported.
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

export function isNoneValue(raw) {
  const s = stripInlineMarkup(raw).toLowerCase().replace(/[.!]+$/, "").trim();
  return !s || /^(?:(?:none|nothing|n\/a|na|nil|no(?:\s+(?:open\s+)?(?:items?|asks?|action\s+needed))?|zero|0)(?:\s+(?:yet|for\s+now|right\s+now|so\s+far|currently|at\s+(?:this\s+point|the\s+moment)|pending|needed|required|open))?|not\s+yet|-+|—+|–+)(?:\s+\(.*\))?$/.test(s);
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
  let rawEnd = null;
  let inParagraph = false;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trimEnd();
    if (fence) {
      if (isFenceClose(trimmed, fence)) fence = null;
      continue;
    }
    if (rawEnd) {
      if (rawEnd.test(raw)) rawEnd = null;
      continue;
    }
    const rawOpen = /^ {0,3}<(pre|script|style|textarea)(?:[\s>]|$)/i.exec(raw);
    if (rawOpen || /^ {0,3}<!--/.test(raw)) {
      const end = rawOpen ? new RegExp("</" + rawOpen[1] + "\\s*>", "i") : /-->/;
      if (!end.test(raw)) rawEnd = end;
      inParagraph = false;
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

// Free-form text after a legacy label can reverse its meaning. Only known
// completion notes are affirmative. Other wording still retains any asks.
const COMPLETION_NOTE = /^(?:done|finished|completed?|wrapped(?: up)?|deployed|shipped|fixed|resolved|(?:all )?(?:checks|tests) passed|no (?:open |pending )?(?:items|issues|asks|changes|blockers)|all set|all done|nothing pending|no action needed)[.!]?$/i;

function classifyStatusText(raw) {
  const s = String(raw ?? "");
  const plain = stripInlineMarkup(s);
  if (
    /itemprop\s*=\s*["'][^"']*\bsettle-no\b/i.test(s)
    || /🔴/.test(s)
    || /\bdon['’]?t\s+settle(?:\s+yet)?\b/i.test(plain)
    || /\bdo\s+not\s+settle\b/i.test(plain)
    || /\b(?:not(?:\s+(?:yet|quite))?|isn['’]?t|never|no longer)\s+(?:(?:safe|ready) to settle|wrapped up|done)\b/i.test(plain)
    || /\bunsafe to settle\b|\b(?:can['’]?t|cannot|shouldn['’]?t|should not|must not) settle\b/i.test(plain)
    || /^(?:🟢\s*)?safe to settle\s*[—–·:(-]\s*no(?:[.!?,;—–)-]|$|\s+[—–-])/i.test(plain)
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
  // Historical green text is a complete verdict. Mentions, questions and
  // contingent instructions must never become permission to settle on leave.
  const legacy = /^(?:🟢\s*)?safe to settle(?:[.!]?|(?:\s*[—–·:]|\s+-\s+)\s*(.+)|\s*\(([^()]+)\)[.!]?)$/i.exec(plain);
  const note = (legacy?.[1] || legacy?.[2] || "").trim();
  const affirmative = /^(?:🟢\s*)?(?:done|wrapped up)[.!]?$/i.test(plain);
  const tagged = /<[\w:-]+\s+[^>]*\bitemprop\s*=\s*["'][^"']*\bsettle-yes\b/i.test(s)
    && /^(?:🟢\s*)?(?:all set|all done)[.!]?$/i.test(plain);
  if (affirmative || tagged || (legacy && (!note || COMPLETION_NOTE.test(note)))) {
    return { verdict: "green", reason: cleanShort(note) };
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
 *   - **Status:** `🟢 Done` | `📖 Read first` — <note> | `🔴 Don't settle yet` — <reason>
 *   - **Needs you:** <numbered asks> | none
 *   - **Meta:** ...
 */
export function parseLeanFooterLines(lines, startIdx) {
  const statuses = [];
  const needsParts = [];
  let current = null;

  for (let i = startIdx; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (!trimmed) {
      if (needsParts.length && current === "needs you") current = null;
      continue;
    }
    // Match optional bullet (`- `, `* `, `• `) + optional bold `**Label:**`
    const field = /^(?:[-*•]\s+)?(?:\*\*|__)?(Status|Needs\s+you|Meta|Could\s+do)(?:\*\*|__)?\s*:\s*(?:\*\*|__)?(.*)$/i.exec(trimmed);
    if (field) {
      current = field[1].toLowerCase().replace(/\s+/g, " ");
      const val = field[2].trim();
      if (current === "status") statuses.push(val);
      if (current === "needs you" && val) needsParts.push(val);
      if (current === "meta") needsParts.push(...inlineNeeds([val]));
      continue;
    }
    if (current === "status") {
      // Markdown soft wraps are still part of this verdict. A condition on
      // the next line must not turn its first line into a complete approval.
      statuses[statuses.length - 1] += " " + trimmed;
    } else if (current === "needs you") {
      // A label may end the line. The next line is its value even when
      // Markdown renders a soft wrap, a plain sentence or a leading emoji.
      if (!needsParts.length || /^(?:[-*•]\s+|(?:🔴\s*)?\d+[.)]\s+)/.test(trimmed)) {
        needsParts.push(trimmed.replace(/^[-*•]\s+/, ""));
      } else if (/^\s/.test(raw)) {
        needsParts[needsParts.length - 1] += " " + trimmed;
      }
    } else if (!statuses.length) {
      break;
    }
  }

  if (!statuses.length) return null;
  const parsed = statuses.map(classifyStatusText);
  const st = parsed.find(s => s.verdict === "red") ?? parsed.find(s => s.verdict === "read")
    ?? parsed.find(s => !s.verdict) ?? parsed[0];
  const items = [];
  for (const part of needsParts) {
    for (const item of splitNeedsList(part)) items.push(item);
  }
  if (!st.verdict && !items.length) return null;
  return {
    format: "lean",
    verdict: st.verdict,
    reason: st.reason,
    needsItems: items,
    needsCount: items.length,
  };
}

export function tableStatus(header) {
  const status = classifyStatusText(header[0]);
  // An explicit hold in another column still protects a finished reply.
  if (status.verdict !== "green") return status;
  const cells = header.slice(1);
  const other = cells.map(classifyStatusText);
  const hold = other.find(s => s.verdict === "red") ?? other.find(s => s.verdict === "read");
  if (hold) return hold;
  for (const cell of cells) {
    const note = stripInlineMarkup(cell).replace(/^[—–:\s-]+/, "");
    // Summary cells may contain the rest of the verdict. Only a complete
    // positive, an empty ask, or conventional table metadata is unambiguous.
    if (!note || COMPLETION_NOTE.test(note) || /^(?:summary|info|meta|steps|status)$/i.test(note)) continue;
    if (/^needs you\s*:/i.test(note) && isNoneValue(note.slice(note.indexOf(":") + 1))) continue;
    if (/^(\d+)\s*(?:of|\/)\s*\1(?: done| complete)?$/i.test(note)) continue;
    return { verdict: null, reason: null };
  }
  return status;
}

export function inlineNeeds(cells) {
  return cells.flatMap(cell => {
    const match = /(?:^|[·•;]\s*)needs you\s*:\s*(.+)$/i.exec(stripInlineMarkup(cell));
    return match ? splitNeedsList(match[1]) : [];
  });
}

function parseTableFooterLines(lines, startIdx) {
  if (startIdx + 1 >= lines.length) return null;
  const header = splitTableRow(lines[startIdx]);
  const sep = splitTableRow(lines[startIdx + 1]);
  if (!header || !sep || header.length < 3 || !isSeparatorRow(sep) || header.length !== sep.length) return null;
  const st = tableStatus(header);
  if (!st.verdict && !/\b(?:safe to settle|settle-yes|done|wrapped up)\b/i.test(header[0])) return null;
  const col2Reason = cleanShort(header[1]);

  const items = inlineNeeds(header.slice(1));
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
  if (!st.verdict && !items.length) return null;
  return {
    format: "table",
    verdict: st.verdict,
    reason: st.reason || col2Reason,
    needsItems: items,
    needsCount: items.length,
  };
}

export function parseLegacyItempropTail(lines) {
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
    // Without a divider, only the final top-level table can be a footer.
    // Never take a nested example or an older table above a newer paragraph.
    if (!tail[i].startsWith("|")) return null;
    const line = tail[i].trim();
    if (/itemprop\s*=\s*["'][^"']*\bsettle-(?:yes|no|read)\b/i.test(line)) {
      // Some old single-row footers escaped all column separators.
      const header = splitTableRow(line) ?? splitTableRow(line.replace(/\\\|/g, "|")) ?? [line.slice(1).trim()];
      const cell = header[0];
      const markup = cell.replace(/<!--.*?-->|`[^`]*`/g, "");
      if (!/<[\w:-]+\s+[^>]*\bitemprop\s*=\s*["'][^"']*\bsettle-(?:yes|no|read)\b/i.test(markup)) continue;
      const st = tableStatus(header);
      const items = inlineNeeds(header.slice(1));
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
      if (!st.verdict && !items.length) return null;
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
    if (idx < lines.length && !/^(?: {4}| {0,3}\t)/.test(lines[idx])) {
      const parsed = parseLeanFooterLines(lines, idx) || parseTableFooterLines(lines, idx);
      if (parsed) return parsed;
    }
  }
  return parseLegacyItempropTail(lines.slice(lastHr + 1)) || empty;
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
  if (action !== "clear" && !replyId) return null;
  return { threadId, action, replyId };
}

/**
 * Classify a reply and apply reading protections before the group check.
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
    manualDoneReady: false,
    isSubagent: Boolean(f.isSubagent),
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
  // /needs can be a minute behind, so its asks count only while the reply they came from is still the latest.
  const overrideN = lastMsgRole === "assistant" && lastReplyId && needsOverride?.replyId === lastReplyId
    ? Number(needsOverride.n) || 0 : 0;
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
  const leftRead = Boolean(lastReplyId && f.leftReplyId === lastReplyId);
  const unread = !visitedAfterReply && !leftRead;

  // Does Andy's explicit Keep/Done override apply to THIS exact reply?
  const exactReplyMatch = Boolean(hold?.replyId && lastReplyId && hold.replyId === lastReplyId);
  const activeHoldMode = exactReplyMatch ? hold.mode : null;
  if (f.protectedWork) return { ...base, state: "hold", reason: "Still waiting on work" };
  if (pinned) return { ...base, state: "hold", unread, reason: "Pinned" };
  if (f.hasDraft || f.activeElsewhere) {
    return { ...base, state: "read", unread, reason: f.hasDraft ? "Unsent draft" : "Still open" };
  }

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

  // A visit changes unread metadata, never the verdict. A missing verdict
  // always requires an explicit decision on this reply, even after a visit.
  if (!footer.verdict && activeHoldMode !== "done") {
    return { ...base, state: lastReplyId ? "read" : "hold", unread,
      holdKind: "no-verdict", reason: "No settle verdict in reply" };
  }

  // Finished movie companions/podcasts deliver to the published site/feed, so they are settle-able
  // immediately without waiting for Andy to open the thread (still protected on needs, hold, or Keep).
  const companionSettleReady = Boolean(
    movieCompanionFinish
    && settledOverride !== "active"
    && (footer.verdict === "green" || footer.verdict === "read")
  );

  if (activeHoldMode !== "done" && !companionSettleReady) {
    if (footer.verdict === "read") {
      return { ...base, state: "read", unread, reason: footer.reason || "Read before settling" };
    }
    if (settledOverride === "active") {
      return { ...base, state: "read", unread, reason: "Unsettled by you — stays until done" };
    }
  }

  // A manual reopen is a native veto. Only a new, exact Done click can override it.
  const finished = footer.verdict === "green" || activeHoldMode === "done" || companionSettleReady;
  const clear = Boolean(lastReplyId && lastMsgRole === "assistant" && finished && !pinned && !f.isSubagent);
  const manualDoneReady = clear && activeHoldMode === "done" && f.explicitDone === true;
  const autoSettleAllowed = clear && !settledOverride && !f.activeView &&
    (leftRead || activeHoldMode === "done" || companionSettleReady);
  const onLeave = clear && !settledOverride && !companionSettleReady && activeHoldMode !== "done";
  // Permission to settle is not confirmation. Keep the row and its retry
  // control in place until T3 actually removes it from the open list.
  const reading = !f.isSubagent && (!companionSettleReady || activeHoldMode === "done");
  return {
    ...base,
    state: reading ? "read" : "none",
    unread: reading && activeHoldMode !== "done" && unread,
    holdMode: activeHoldMode,
    autoSettleAllowed,
    manualDoneReady,
    onLeave,
    reason: activeHoldMode === "done" ? "Marked read. Still open."
      : unread && reading ? "Not opened since latest reply" : "Finished",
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
          !f.activeView && !f.activeElsewhere && !f.hasDraft && !f.protectedWork
          && !f.activeRun
          && !f.activeChildRun
          && !(Number(f.pendingRequestCount) > 0)
          && f.latestRunStatus !== "failed"
          && f.latestRunStatus !== "interrupted"
          && !f.pinned
          && !f.snoozed
        );
      }
      return out[tid]?.autoSettleAllowed === true || out[tid]?.manualDoneReady === true;
    };
    const blockingCount = tids.reduce((n, tid) => n + (memberReady(tid) ? 0 : 1), 0);
    if (blockingCount === 0) continue;
    for (const tid of tids) {
      const cls = out[tid];
      if (!cls || !(cls.autoSettleAllowed || cls.manualDoneReady)) continue;
      cls.manualDoneReady = false;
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
