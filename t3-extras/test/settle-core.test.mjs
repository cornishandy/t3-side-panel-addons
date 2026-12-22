import test from "node:test";
import assert from "node:assert/strict";
import { applyGroupSettleGate, KEEP_OPEN_RE, parseReplyFooter, classifyThreadState, sanitizeReadHoldInput } from "../settle-core.mjs";
import { parseNeedsFooter } from "../needs-core.mjs";

test("parseReplyFooter parses lean 3-line footers for all 3 statuses and Needs you items", () => {
  const green = `Done — refreshed the playlist.\n\n---\n- **Status:** \`🟢 Done\`\n- **Needs you:** none\n- **Meta:** Written by Gemini 4 Neon high · Made: none`;
  assert.deepEqual(parseReplyFooter(green), {
    format: "lean", verdict: "green", reason: null, needsItems: [], needsCount: 0,
  });

  // Real-world edge case: "none (optional note...)" must NOT falsely trigger Needs you!
  const greenParen = `Done.\n\n---\n- **Status:** \`🟢 Safe to settle\`\n- **Needs you:** none (open http://127.0.0.1:8004/justwatch.html whenever you'd like)\n- **Meta:** Written by Gemini 4 Neon high`;
  assert.equal(parseReplyFooter(greenParen).needsCount, 0);
  assert.equal(parseNeedsFooter(greenParen).kind, "clear");

  const readFirst = `Here are the 3 benchmark findings.\n\n---\n- **Status:** \`📖 Read first\` — Benchmark comparison and new toggles\n- **Needs you:** none\n- **Meta:** Written by Gemini 4 Neon xhigh`;
  const r = parseReplyFooter(readFirst);
  assert.equal(r.format, "lean");
  assert.equal(r.verdict, "read");
  assert.equal(r.reason, "Benchmark comparison and new toggles");
  assert.equal(r.needsCount, 0);

  const red = `Paused for your approval.\n\n---\n- **Status:** \`🔴 Don't settle yet\` — Waiting on push OK\n- **Needs you:** 1. Approve public GitHub push; 2. Pick Hat A or B\n- **Meta:** Written by Gemini 4 Neon xhigh`;
  const d = parseReplyFooter(red);
  assert.equal(d.format, "lean");
  assert.equal(d.verdict, "red");
  assert.equal(d.reason, "Waiting on push OK");
  assert.equal(d.needsCount, 2);
  assert.deepEqual(d.needsItems, ["1. Approve public GitHub push", "2. Pick Hat A or B"]);

  // Also verify needs-core.mjs parseNeedsFooter understands lean footers!
  const needsParsed = parseNeedsFooter(red);
  assert.equal(needsParsed.kind, "items");
  assert.equal(needsParsed.n, 2);
  assert.equal(parseNeedsFooter(green).kind, "clear");
  assert.equal(parseNeedsFooter(readFirst).kind, "clear");
});

test("parseReplyFooter parses legacy 3-column markdown tables and ignores fenced examples", () => {
  const body = "Example:\n```md\n---\n- **Status:** `🟢 Safe to settle`\n```\n\nActual reply.\n\n---\n\n| <span itemprop=\"settle-no\">🔴 Don't settle yet</span> | PR check running | 1 of 2 done |\n|---|---|--:|\n| Running | Wait for CI | Codex |\n";
  const res = parseReplyFooter(body);
  assert.equal(res.format, "table");
  assert.equal(res.verdict, "red");
  assert.equal(res.reason, "PR check running");
  assert.equal(res.needsCount, 0);

  const noFooter = "Just a plain message with no horizontal rule at all.";
  assert.equal(parseReplyFooter(noFooter).verdict, null);

  // Legacy single-row itemprop fallback (no --- HR)
  const legacyNoHr = 'Summary done.\n| <span itemprop="settle-no">🔴 Don\'t settle yet</span> \\| paused for 1 \\|   \\|';
  assert.equal(parseReplyFooter(legacyNoHr).verdict, "red");
});

test("historical verdicts use the same departure, exact reply and hold checks as Done", () => {
  const historical = [
    "- **Status:** `🟢 Safe to settle`\n- **Needs you:** none",
    "Status: Safe to settle — Complete",
    "Status: 🟢 Safe to settle (done)",
    "Status: Safe to settle — all checks passed.",
    'Status: <span itemprop="settle-yes">All done</span>',
    "Status: Wrapped up",
    "Status: 🟢 Wrapped up",
    '| <span itemprop="settle-yes">All set</span> | | |',
    "Status: 🟢 Safe to settle — no open items",
    "| Safe to settle | | |\n|---|---|---|",
    '| <span itemprop="settle-yes">🟢 Wrapped up</span> | | |\n|---|---|---|',
    "Status: 🟢 Done",
  ];
  const facts = { lastMsgRole: "assistant", lastReplyId: "latest", lastReplyAtMs: 1000 };
  for (const body of historical) {
    const footer = parseReplyFooter("Answer.\n\n---\n" + body);
    assert.equal(footer.verdict, "green", body);
    const left = { ...facts, footer, leftReplyId: "latest" };
    assert.equal(classifyThreadState(left).autoSettleAllowed, true, body);
    assert.equal(classifyThreadState(left).state, "read", body);
    for (const block of [{ leftReplyId: "older" }, { hasDraft: true }, { activeView: true }, { pinned: true }]) {
      assert.equal(classifyThreadState({ ...left, ...block }).autoSettleAllowed, false, body);
    }
    assert.equal(classifyThreadState(left, { replyId: "latest", mode: "keep" }).autoSettleAllowed, false);
  }
  const ask = parseReplyFooter("Answer.\n\n---\nStatus: 🟢 Safe to settle\nNeeds you: 1. Choose a date");
  assert.equal(classifyThreadState({ ...facts, footer: ask, leftReplyId: "latest" }).state, "needs");
  assert.equal(parseReplyFooter('| <span itemprop="settle-yes">🟢 Safe to settle</span> | | |').verdict, "green");
});

test("table qualifications fail closed and request labels must be complete", () => {
  for (const qualifier of ["Subject to approval", "Provided tests pass", "2 of 3", "No, still blocked"]) {
    const body = "---\n| Safe to settle | " + qualifier + " | |\n|---|---|---|";
    assert.notEqual(parseReplyFooter(body).verdict, "green", body);
    assert.equal(parseNeedsFooter(body).kind, "none", body);
  }
  for (const title of ["Done", "Do not settle yet — waiting", "Wrapped up"]) {
    for (const ask of ["No-cost plan approval", "No, approve the other option", "0.5% fee approval"]) {
      const body = "---\n| " + title + " | | |\n|---|---|---|\n| Needs you | " + ask + " | |";
      assert.deepEqual(parseNeedsFooter(body).topics, [ask]);
      assert.deepEqual(parseReplyFooter(body).needsItems, [ask]);
    }
  }
});

test("an uncertain header cannot clear a previous request", () => {
  for (const title of ["Safe to settle once approved", "Safe to settle?", "Wrapped up — if confirmed"]) {
    assert.equal(parseNeedsFooter("---\nStatus: " + title).kind, "none", title);
    assert.equal(parseNeedsFooter("---\n| " + title + " | | |\n|---|---|---|").kind, "none", title);
  }
});

test("explicit empty requests stay clear in old tables and the group preview", () => {
  for (const label of ["Done", "🟢 Safe to settle", "Wrapped up"]) {
    for (const empty of ["none", "**None.**", "none yet", "—", "no open items"]) {
      const text = "---\n| " + label + " | | |\n|---|---|---|\n| Needs you | " + empty + " | |";
      const footer = parseReplyFooter(text);
      assert.equal(parseNeedsFooter(text).kind, "clear", text);
      assert.equal(classifyThreadState({ lastMsgRole: "assistant", lastReplyId: "r", leftReplyId: "r",
        footer }).autoSettleAllowed, true, text);
    }
  }
});

test("negative and speculative references never authorize settlement", () => {
  for (const status of ["Not safe to settle", "Not yet safe to settle", "Is it safe to settle?",
    "It may be safe to settle", "Safe to settle?", "Safe to settle once approved", "Done — but not safe to settle", "Not wrapped up", "📖 Read first — safe to settle later",
    "Safe to settle: No, still blocked", "Safe to settle — only after approval",
    "Safe to settle — only if approved", "Safe to settle — complete once merged",
    "Safe to settle — blocked", "Safe to settle — checks failed", "Safe to settle — done, if approved",
    '<span itemprop="settle-yes">Blocked</span>', '<span title="settle-yes">All set</span>',
    'Safe to settle — if approved', 'Safe to settle: no', 'Safe to settle — not yet',
    '<span itemprop="settle-yes">Safe to settle once approved</span>',
    '<span itemprop="settle-yes">Not safe to settle</span>']) {
    const footer = parseReplyFooter("Answer.\n\n---\nStatus: " + status + "\nNeeds you: none");
    assert.notEqual(footer.verdict, "green", status);
    assert.equal(classifyThreadState({ footer, lastMsgRole: "assistant", lastReplyId: "r", leftReplyId: "r" }).autoSettleAllowed, false, status);
  }
});

test("line wrapping and adjacent columns cannot detach a condition from a verdict", () => {
  for (const block of [
    "Status: Safe to settle\n— only after approval",
    "Status: Safe to settle\n  once approved\nNeeds you: none",
    "Status: Safe to settle\n- only if approved\nMeta: update",
    "Status: Read first\nStatus: Done",
    "Status: 🔴 Don't settle yet\nStatus: Done",
    "| Safe to settle | No, still blocked | |\n|---|---|---|",
    "| Safe to settle | Only after approval | |\n|---|---|---|",
    '| <span itemprop="settle-yes">Safe to settle</span> | checks failed | |',
  ]) {
    const footer = parseReplyFooter("---\n" + block);
    assert.notEqual(footer.verdict, "green", block);
    assert.equal(classifyThreadState({ footer, lastMsgRole: "assistant", lastReplyId: "r", leftReplyId: "r" }).autoSettleAllowed, false, block);
  }
  for (const block of ["Status: Done\nNeeds you: none\nMeta: reply\nCould do: Review",
    "| Safe to settle | No open items | |\n|---|---|---|", "| Wrapped up | All checks passed | |\n|---|---|---|"]) {
    assert.equal(parseReplyFooter("---\n" + block).verdict, "green", block);
  }
});

test("wrapped requests protect both Done and departure, including emoji before a number", () => {
  for (const status of ["🟢 Done", "Safe to settle", "Wrapped up", "🔴 Don't settle yet", "Read first"]) {
    for (const value of ["  🔴 1. Approve the push", "Approve the push", "  Approve the\n  push"]) {
      const body = "---\n- **Status:** " + status + "\n- **Needs you:**\n" + value + "\n- **Meta:** ok";
      const footer = parseReplyFooter(body), preview = parseNeedsFooter(body);
      assert.equal(footer.needsCount, 1, body);
      assert.equal(preview.n, 1, body);
      assert.match(preview.topics[0], /Approve the push/);
      const facts = { lastMsgRole: "assistant", lastReplyId: "r", leftReplyId: "r", footer, explicitDone: true };
      assert.equal(classifyThreadState(facts).autoSettleAllowed, false);
      assert.equal(classifyThreadState(facts, { mode: "done", replyId: "r" }).manualDoneReady, false);
    }
  }
  assert.equal(parseNeedsFooter("---\nStatus: Done\nNeeds you:\n  none\nMeta: ok").kind, "clear");
});

test("unresolved requests survive uncertain verdicts and historical table headings", () => {
  for (const block of [
    "Status: Safe to settle once approved\nNeeds you: 1. Approve",
    "Status: 🟢 Done — pushed\nNeeds you: 1. Approve",
    "Status: Waiting\n**Needs you**: 1. Approve",
    "| 🔴 Don’t settle yet — waiting | | |\n|---|---|---|\n| Needs you | 1. Approve | |",
    "| Read first — summary | Needs you: 1. Approve | |\n|---|---|---|",
    "| Done — pushed | | |\n|---|---|---|\n| Needs you | 1. Approve | |",
    "Status: Safe to settle?\nNeeds you: 1. Approve",
    "Status: Safe to settle — only after approval\nNeeds you: 1. Approve",
    "| Wrapped up | **Needs you:** 1. Approve | |\n|---|---|---|",
    "| Wrapped up — pushed | Needs you: 1. Approve | |\n|---|---|---|",
    "| Safe to settle | Summary · **Needs you:** 1. Approve | |\n|---|---|---|",
    "Status: Done\nNeeds you: none\nMeta: summary · **Needs you:** 1. Approve",
    "| Safe to settle — complete | | Needs you: 1. Approve |\n|---|---|---|",
    "| Safe to settle once approved | | |\n|---|---|---|\n| Needs you | 1. Approve | |",
  ]) {
    const text = "Answer.\n\n---\n" + block;
    const footer = parseReplyFooter(text);
    assert.deepEqual(footer.needsItems, ["1. Approve"], block);
    assert.deepEqual(parseNeedsFooter(text), { kind: "items", n: 1, topics: ["1. Approve"], more: 0 }, block);
    const facts = { footer, lastMsgRole: "assistant", lastReplyId: "r", leftReplyId: "r", explicitDone: true };
    const state = classifyThreadState(facts, { replyId: "r", mode: "done" });
    assert.equal(state.state, "needs", block);
    assert.equal(state.manualDoneReady, false, block);
    assert.equal(state.autoSettleAllowed, false, block);
  }
});

test("old table markup cannot hide an ask or outweigh a newer reply section", () => {
  const marker = '<span itemprop="settle-yes">🟢 Safe to settle</span>';
  const header = "| " + marker + " | **Needs you:** 1. Check | |";
  assert.equal(parseReplyFooter(header).needsCount, 1);
  for (const example of ["<pre>\n---\nStatus: Done\n</pre>", "<!--\n---\nStatus: Done\n-->",
    "    | " + marker + " | | |", "| " + marker + " | | |\nStill waiting.", "| `" + marker + "` | | |"]) {
    assert.equal(parseReplyFooter(example).verdict, null, example);
  }
  assert.equal(parseNeedsFooter(header).n, 1);
  for (const example of ["    " + header, "<pre>\n" + header + "\n</pre>", "- Example\n\n  " + header, "<details>\n" + header + "\n</details>"]) {
    assert.equal(parseNeedsFooter(example).kind, "none", example);
    assert.equal(parseReplyFooter(example).verdict, null, example);
  }
  assert.equal(parseNeedsFooter("---\n" + header).n, 1);
  assert.equal(parseNeedsFooter("---\n" + header + "\n|---|---|---|").n, 1);
  assert.equal(parseReplyFooter("| " + marker + " \\| Finished \\| \\|").verdict, "green");
  assert.equal(parseReplyFooter("| " + marker + " \\| Needs you: 1. Review \\| \\|").needsCount, 1);
  for (const [other, verdict] of [['<span itemprop="settle-no">Blocked</span>', "red"], ["🔴 Waiting", "red"], ["Don’t settle yet", "red"], ["📖 Read first", "read"]]) {
    const row = "| " + marker + " | " + other + " | |";
    assert.equal(parseReplyFooter(row).verdict, verdict, row);
    assert.equal(parseReplyFooter("---\n" + row + "\n|---|---|---|").verdict, verdict, row);
  }
  assert.equal(parseReplyFooter("Answer.\n\n---\n" + header + "\n|---|---|---|").needsCount, 1);
  assert.equal(parseReplyFooter(header + "\n\n---\nStill checking.").verdict, null);
  assert.equal(parseReplyFooter("| Notes | " + marker + " | |").verdict, null);
  assert.equal(parseReplyFooter('| <span itemprop="settle-yes">Not safe to settle</span> | | |').verdict, "red");
});

test("classifyThreadState guarantees zero false positives and enforces unread + glance-proof protections", () => {
  const tReply = 1_700_000_000_000;
  const baseFacts = {
    pinned: false,
    snoozed: false,
    settled: false,
    settledOverride: null,
    autoSettleDisabled: false,
    activeRun: false,
    activeChildRun: false,
    pendingRequestCount: 0,
    latestRunStatus: "completed",
    lastMsgRole: "assistant",
    lastReplyId: "msg-1",
    lastReplyAtMs: tReply,
    lastHumanVisitAtMs: tReply - 60_000, // NOT opened since reply!
    keepOpenAsked: false,
    footer: { format: "lean", verdict: "green", reason: null, needsItems: [], needsCount: 0 },
  };

  // 1. Hard unread gate: even a green footer stays Read first until Andy opens it!
  const unreadGreen = classifyThreadState(baseFacts, null);
  assert.equal(unreadGreen.state, "read");
  assert.equal(unreadGreen.unread, true);
  assert.equal(unreadGreen.autoSettleAllowed, false);

  // 2. Opening a finished reply alone does not confirm departure.
  const openedGreen = classifyThreadState({ ...baseFacts, lastHumanVisitAtMs: tReply + 15_000 }, null);
  assert.equal(openedGreen.state, "read");
  assert.equal(openedGreen.unread, false);
  assert.equal(openedGreen.onLeave, true);
  const current = classifyThreadState({...baseFacts, lastHumanVisitAtMs:tReply + 15_000, activeView:true});
  assert.equal(current.state,"read");
  assert.equal(current.autoSettleAllowed,false);
  assert.equal(current.onLeave,true);
  assert.equal(openedGreen.autoSettleAllowed, false, "a visit is not proof of leaving after reading");
  const left = classifyThreadState({...baseFacts,leftReplyId:"msg-1"});
  assert.equal(left.autoSettleAllowed,true);
  assert.equal(left.state,"read");
  assert.equal(classifyThreadState({...baseFacts,leftReplyId:"old"}).autoSettleAllowed,false);

  // 3. Glance-proof protection: Read first stays protected EVEN AFTER Andy clicks into it!
  const glancedReadFirst = classifyThreadState({
    ...baseFacts,
    lastHumanVisitAtMs: tReply + 10_000,
    footer: { format: "lean", verdict: "read", reason: "New toggles added", needsItems: [], needsCount: 0 },
  }, null);
  assert.equal(glancedReadFirst.state, "read");
  assert.equal(glancedReadFirst.unread, false);
  assert.equal(glancedReadFirst.autoSettleAllowed, false);

  // 4. Explicit "Keep to read" protects even an opened green thread!
  const keptGreen = classifyThreadState(
    { ...baseFacts, lastHumanVisitAtMs: tReply + 15_000 },
    { mode: "keep", replyId: "msg-1", at: tReply + 20_000 },
  );
  assert.equal(keptGreen.state, "read");
  assert.equal(keptGreen.holdMode, "keep");
  assert.equal(keptGreen.autoSettleAllowed, false);

  // 5. Explicit "Done reading" on THIS reply permits settlement but stays visible until T3 settles.
  const doneRead = classifyThreadState(
    {
      ...baseFacts,
      lastHumanVisitAtMs: tReply + 10_000,
      footer: { format: "lean", verdict: "read", reason: "Takeaways", needsItems: [], needsCount: 0 },
    },
    { mode: "done", replyId: "msg-1", at: tReply + 30_000 },
  );
  assert.equal(doneRead.state, "read");
  assert.equal(doneRead.autoSettleAllowed, true);

  // 6. Newer reply invalidates old Done/Keep hold!
  const newerReply = classifyThreadState(
    { ...baseFacts, lastReplyId: "msg-2", lastReplyAtMs: tReply + 60_000, lastHumanVisitAtMs: tReply + 30_000 },
    { mode: "done", replyId: "msg-1", at: tReply + 30_000 },
  );
  assert.equal(newerReply.state, "read");
  assert.equal(newerReply.unread, true);
  assert.equal(newerReply.autoSettleAllowed, false);

  // 7. Manually unsettled thread (settledOverride === 'active') stays Read first even if unpinned!
  const rescued = classifyThreadState(
    { ...baseFacts, lastHumanVisitAtMs: tReply + 20_000, settledOverride: "active" },
    null,
  );
  assert.equal(rescued.state, "read");
  assert.equal(rescued.autoSettleAllowed, false);

  // 8. Pinned threads stay open.
  const pinnedGreen = classifyThreadState(
    { ...baseFacts, pinned: true, lastHumanVisitAtMs: tReply + 20_000 },
    null,
  );
  assert.equal(pinnedGreen.state, "hold");
  assert.equal(pinnedGreen.autoSettleAllowed, false);

  // 9. Needs you beats everything (even activeRun waiting on a pending card!)
  const waitingCard = classifyThreadState(
    { ...baseFacts, activeRun: true, pendingRequestCount: 1 },
    null,
  );
  assert.equal(waitingCard.state, "needs");
  assert.equal(waitingCard.autoSettleAllowed, false);

  // 10. Active run with no card -> none (Working shelf owns it)
  const working = classifyThreadState({ ...baseFacts, activeRun: true }, null);
  assert.equal(working.state, "working");
  assert.equal(working.workingKind, "running");
  assert.equal(working.autoSettleAllowed, false);

  const waitingOnHelpers = classifyThreadState({ ...baseFacts, activeChildRun: true, activeChildCount: 2 }, null);
  assert.equal(waitingOnHelpers.state, "working");
  assert.equal(waitingOnHelpers.workingKind, "waiting");
  assert.equal(waitingOnHelpers.reason, "Waiting on 2 running helpers");
  assert.equal(waitingOnHelpers.autoSettleAllowed, false);

  // "none yet (...)" and "none for now" are zero asks, never false red "1" Needs you!
  const noneYetFooter = parseReplyFooter(
    "Update.\n\n---\n**Status:** 🔴 Don't settle yet — builders running\n**Needs you:** none yet (visual previews arrive after the last 2 finish)\n**Meta:** ok",
  );
  assert.equal(noneYetFooter.needsCount, 0);
  assert.deepEqual(noneYetFooter.needsItems, []);
  assert.equal(noneYetFooter.verdict, "red");
  const waitingNotNeeds = classifyThreadState({
    ...baseFacts,
    activeChildRun: true,
    activeChildCount: 2,
    footer: noneYetFooter,
  }, null);
  assert.equal(waitingNotNeeds.state, "working");
  assert.equal(waitingNotNeeds.workingKind, "waiting");
  assert.equal(waitingNotNeeds.autoSettleAllowed, false);
  assert.equal(working.autoSettleAllowed, false);

  // 11. Red footer / failed run / keep-open -> Don't settle (hold)
  const red = classifyThreadState(
    { ...baseFacts, lastHumanVisitAtMs: tReply + 20_000, footer: { format: "lean", verdict: "red", reason: "Check running", needsItems: [], needsCount: 0 } },
    null,
  );
  assert.equal(red.state, "hold");
  assert.equal(red.reason, "Check running");
  assert.equal(red.autoSettleAllowed, false);

  const failed = classifyThreadState({ ...baseFacts, lastHumanVisitAtMs: tReply + 20_000, latestRunStatus: "failed" }, null);
  assert.equal(failed.state, "hold");
  assert.equal(failed.autoSettleAllowed, false);

  // 12. Finished movie companions/podcasts can settle without a visit (even unread or flagged read-first),
  //     while still honoring Needs you, red/failed/running holds, and explicit Keep to read!
  const finishedMovieUnread = classifyThreadState({ ...baseFacts, movieCompanionFinish: true }, null);
  assert.equal(finishedMovieUnread.state, "none");
  assert.equal(finishedMovieUnread.autoSettleAllowed, true);

  const finishedMovieReadFooter = classifyThreadState({
    ...baseFacts,
    movieCompanionFinish: true,
    footer: { format: "lean", verdict: "read", reason: "Companion & podcast live", needsItems: [], needsCount: 0 },
  }, null);
  assert.equal(finishedMovieReadFooter.state, "none");
  assert.equal(finishedMovieReadFooter.autoSettleAllowed, true);

  const finishedMovieKept = classifyThreadState(
    { ...baseFacts, movieCompanionFinish: true },
    { mode: "keep", replyId: "msg-1", at: tReply + 5_000 },
  );
  assert.equal(finishedMovieKept.state, "read");
  assert.equal(finishedMovieKept.autoSettleAllowed, false);

  const finishedMovieNeeds = classifyThreadState(
    { ...baseFacts, movieCompanionFinish: true, pendingRequestCount: 1 },
    null,
  );
  assert.equal(finishedMovieNeeds.state, "needs");
  assert.equal(finishedMovieNeeds.autoSettleAllowed, false);

  const finishedMovieRed = classifyThreadState({
    ...baseFacts,
    movieCompanionFinish: true,
    footer: { format: "lean", verdict: "red", reason: "Publish failed", needsItems: [], needsCount: 0 },
  }, null);
  assert.equal(finishedMovieRed.state, "hold");
  assert.equal(finishedMovieRed.autoSettleAllowed, false);
});

test("sanitizeReadHoldInput rejects bad thread ids, actions, and reply ids", () => {
  assert.deepEqual(sanitizeReadHoldInput({ threadId: "abc-123:def", action: "keep", replyId: "msg:1" }), {
    threadId: "abc-123:def", action: "keep", replyId: "msg:1",
  });
  assert.equal(sanitizeReadHoldInput({ threadId: "../etc/passwd", action: "keep" }), null);
  assert.equal(sanitizeReadHoldInput({ threadId: "__proto__", action: "keep" }), null);
  assert.equal(sanitizeReadHoldInput({ threadId: "constructor", action: "keep" }), null);
  assert.equal(sanitizeReadHoldInput({ threadId: "prototype", action: "keep" }), null);
  assert.equal(sanitizeReadHoldInput({ threadId: "abc", action: "delete" }), null);
  assert.equal(sanitizeReadHoldInput({ threadId: "abc", action: "keep", replyId: "bad id with space" }), null);
});

test("applyGroupSettleGate blocks auto-settling any member of a T3 thread group until the whole group is settle-able", () => {
  const tReply = 1_700_000_000_000;
  const readyFact = (groupId) => ({
    leftReplyId: "msg-1",
    groupId,
    pinned: false,
    snoozed: false,
    settled: false,
    settledOverride: null,
    autoSettleDisabled: false,
    activeRun: false,
    activeChildRun: false,
    pendingRequestCount: 0,
    latestRunStatus: "completed",
    lastMsgRole: "assistant",
    lastReplyId: "msg-1",
    lastReplyAtMs: tReply,
    lastHumanVisitAtMs: tReply + 15_000,
    keepOpenAsked: false,
    footer: { format: "lean", verdict: "green", reason: null, needsItems: [], needsCount: 0 },
  });

  // Group G1: t1 is ready, t2 is still Read first (unread) -> NEITHER may auto-settle!
  const factsMixed = {
    t1: readyFact("g1"),
    t2: { ...readyFact("g1"), leftReplyId:null },
    solo: readyFact(null),
  };
  const prelimMixed = Object.fromEntries(Object.entries(factsMixed).map(([k, f]) => [k, classifyThreadState(f, null)]));
  const gatedMixed = applyGroupSettleGate(prelimMixed, factsMixed);
  assert.equal(gatedMixed.t1.state, "read");
  assert.equal(gatedMixed.t1.autoSettleAllowed, false, "ready sub-thread blocked while sibling isn't settle-able");
  assert.equal(gatedMixed.t1.groupBlocked, true);
  assert.equal(gatedMixed.t2.state, "read");
  assert.equal(gatedMixed.t2.autoSettleAllowed, false);
  assert.equal(gatedMixed.t2.groupBlocked, undefined, "a skimmed reply never calls itself ready");
  assert.equal(gatedMixed.solo.autoSettleAllowed, true, "ungrouped ready thread stays auto-settleable");

  // Group G2: BOTH members ready + completed grouped subagent -> whole group allowed to auto-settle!
  const factsAllReady = {
    t3: readyFact("g2"),
    t4: readyFact("g2"),
    t4sub: { ...readyFact("g2"), isSubagent: true, activeRun: false, latestRunStatus: "completed" },
  };
  const prelimAllReady = Object.fromEntries(Object.entries(factsAllReady).map(([k, f]) => [k, classifyThreadState(f, null)]));
  const gatedAllReady = applyGroupSettleGate(prelimAllReady, factsAllReady);
  assert.equal(gatedAllReady.t3.autoSettleAllowed, true);
  assert.equal(gatedAllReady.t4.autoSettleAllowed, true);

  // Group G3: BOTH top-level members ready, but a grouped subagent is still running -> ALL blocked!
  const factsRunningSub = {
    t5: readyFact("g3"),
    t6: readyFact("g3"),
    t6sub: { ...readyFact("g3"), isSubagent: true, activeRun: true, latestRunStatus: "running" },
  };
  const prelimRunningSub = Object.fromEntries(Object.entries(factsRunningSub).map(([k, f]) => [k, classifyThreadState(f, null)]));
  const gatedRunningSub = applyGroupSettleGate(prelimRunningSub, factsRunningSub);
  assert.equal(gatedRunningSub.t5.autoSettleAllowed, false, "ready member blocked while grouped subagent is running");
  assert.equal(gatedRunningSub.t5.groupBlocked, true);
  assert.equal(gatedRunningSub.t5.groupBlockingCount, 1);
  assert.equal(gatedRunningSub.t6.autoSettleAllowed, false);
});

test("footer-less replies honor exact-replyId Done & Keep holds and reject stale or null replyIds", () => {
  const tReply = 1_700_000_000_000;
  const footerless = {
    pinned: false,
    snoozed: false,
    settled: false,
    settledOverride: null,
    autoSettleDisabled: false,
    activeRun: false,
    activeChildRun: false,
    pendingRequestCount: 0,
    latestRunStatus: "completed",
    lastMsgRole: "assistant",
    lastReplyId: "reply-1",
    lastReplyAtMs: tReply,
    lastHumanVisitAtMs: tReply - 10_000,
    keepOpenAsked: false,
    footer: { format: null, verdict: null, reason: null, needsItems: [], needsCount: 0 },
  };

  // Unread footer-less with no hold -> Read first
  assert.equal(classifyThreadState(footerless, null).state, "read");

  // Exact matching replyId Done hold -> eligible until T3 confirms settlement.
  const doneExact = classifyThreadState(footerless, { mode: "done", replyId: "reply-1", at: tReply + 5_000 });
  assert.equal(doneExact.state, "read");
  assert.equal(doneExact.unread, false);
  assert.equal(doneExact.holdMode, "done");
  assert.equal(doneExact.autoSettleAllowed, true);

  // Opened footer-less with exact matching Done hold -> also eligible for an explicit retry.
  const doneOpened = classifyThreadState(
    { ...footerless, lastHumanVisitAtMs: tReply + 10_000 },
    { mode: "done", replyId: "reply-1", at: tReply + 12_000 },
  );
  assert.equal(doneOpened.state, "read");
  assert.equal(doneOpened.autoSettleAllowed, true);

  // Stale replyId (newer reply arrived) -> fails closed back to Read first!
  const staleDone = classifyThreadState(
    { ...footerless, lastReplyId: "reply-2" },
    { mode: "done", replyId: "reply-1", at: tReply + 5_000 },
  );
  assert.equal(staleDone.state, "read");
  assert.equal(staleDone.autoSettleAllowed, false);

  // Missing/null replyId on hold -> rejected for footer-less replies!
  const nullIdDone = classifyThreadState(footerless, { mode: "done", replyId: null, at: tReply + 5_000 });
  assert.equal(nullIdDone.state, "read");
  assert.equal(nullIdDone.autoSettleAllowed, false);

  // Explicit Keep on footer-less opened reply -> Read first (protected!)
  const keptOpened = classifyThreadState(
    { ...footerless, lastHumanVisitAtMs: tReply + 10_000 },
    { mode: "keep", replyId: "reply-1", at: tReply + 12_000 },
  );
  assert.equal(keptOpened.state, "read");
  assert.equal(keptOpened.holdMode, "keep");
  assert.equal(keptOpened.autoSettleAllowed, false);
});

test("classifyThreadState sets structured holdKind for every Don't settle reason", () => {
  const tReply = 1_700_000_000_000;
  const base = {
    pinned: false,
    snoozed: false,
    settled: false,
    settledOverride: null,
    autoSettleDisabled: false,
    activeRun: false,
    activeChildRun: false,
    pendingRequestCount: 0,
    latestRunStatus: "completed",
    lastMsgRole: "assistant",
    lastReplyId: "r-1",
    lastReplyAtMs: tReply,
    lastHumanVisitAtMs: tReply + 10_000,
    keepOpenAsked: false,
    footer: { format: "lean", verdict: "green", reason: null, needsItems: [], needsCount: 0 },
  };
  assert.equal(classifyThreadState({ ...base, latestRunStatus: "failed" }).holdKind, "failed");
  assert.equal(classifyThreadState({ ...base, latestRunStatus: "interrupted" }).holdKind, "interrupted");
  assert.equal(classifyThreadState({ ...base, lastMsgRole: "user" }).holdKind, "awaiting-reply");
  assert.equal(classifyThreadState({ ...base, footer: { format: "lean", verdict: "red", reason: "CI running", needsItems: [], needsCount: 0 } }).holdKind, "red-footer");
  assert.equal(classifyThreadState({ ...base, keepOpenAsked: true }).holdKind, "keep-open");
  assert.equal(classifyThreadState({ ...base, autoSettleDisabled: true }).holdKind, "auto-settle-off");
  assert.equal(classifyThreadState({ ...base, footer: { format: "none", verdict: null, reason: null, needsItems: [], needsCount: 0 } }).holdKind, "no-verdict");
});

test("KEEP_OPEN_RE matches explicit keep-open commands without false-positiving on Don't settle category mentions", () => {
  for (const yes of [
    "keep this open",
    "please keep this thread open",
    "leave it unsettled",
    "leave the thread active",
    "don't settle this",
    "don't settle this thread",
    "don't settle it",
    "do not auto-settle this thread",
    "please don't settle",
    "Done for now. Don't settle!",
    "Keep open.",
  ]) {
    assert.equal(KEEP_OPEN_RE.test(yes), true, `should match: ${yes}`);
  }
  for (const no of [
    "if any thread in a group is working, put it in the working category, don't you think? instead of don't settle.",
    "ugh, why did this thread land in don't settle?",
    "why is this thread marked don't settle",
    "Why was it labelled “Don’t settle yet”?",
    "move it out of don't settle",
    "don't settle category should be amber",
    "keep open threads visible at the top",
    "Don't settle yet",
    "Don't settle?",
    "should it not settle automatically?",
  ]) {
    assert.equal(KEEP_OPEN_RE.test(no), false, `must not match: ${no}`);
  }
});

test("an open, missing or stale reading action cannot dismiss the current reply", () => {
  const facts = { lastMsgRole: "assistant", lastReplyId: "current", latestRunStatus:"completed",
    lastReplyAtMs: 10000, lastHumanVisitAtMs: 20000, footer: { verdict: "green" } };
  for (const hold of [null, {mode:"done",replyId:null}, {mode:"done",replyId:"old"}, {mode:"keep",replyId:"current"}]) {
    assert.equal(classifyThreadState({...facts,activeView:true}, hold).autoSettleAllowed, false);
    assert.equal(classifyThreadState({...facts, footer:{ verdict:"read" }}, hold).autoSettleAllowed, false);
  }
  const done = {mode:"done",replyId:"current",at:21000};
  assert.equal(classifyThreadState(facts,done).autoSettleAllowed,true);
  const reopened = {...facts,activeView:true,settledOverride:"active"};
  assert.equal(classifyThreadState(reopened,done).manualDoneReady,false);
  assert.equal(classifyThreadState({...reopened,explicitDone:true},done).manualDoneReady,true);
  for (const key of ["activeElsewhere","hasDraft","pinned","snoozed","protectedWork"]) {
    assert.equal(classifyThreadState({...reopened,explicitDone:true,[key]:true},done).manualDoneReady,false);
  }
  assert.equal(classifyThreadState({...facts,settledOverride:"active"},done).autoSettleAllowed,false);
  for (const extra of [{pinned:true},{pendingRequestCount:1},{activeRun:true},{activeChildRun:true},
                       {latestRunStatus:"failed"},{autoSettleDisabled:true},{asking:{n:1,replyId:"older",topics:["Pick one"]}},{keepOpenAsked:true}]) {
    assert.equal(classifyThreadState({...facts,...extra},done).autoSettleAllowed,false);
  }
});

test("the reply that asked is the one the state names, even when a later reply is the latest", () => {
  const facts = { lastMsgRole: "assistant", lastReplyId: "r2", latestRunStatus: "completed",
    lastReplyAtMs: 10000, lastHumanVisitAtMs: 20000, footer: { verdict: "green" } };
  const asked = classifyThreadState({ ...facts, asking: { replyId: "r1", replyAt: 5000, n: 2, topics: ["Pick a colour", "Pick a size"] } });
  assert.deepEqual([asked.state, asked.replyId, asked.replyAt, asked.n, asked.reason], ["needs", "r1", 5000, 2, "Pick a colour"]);
  assert.equal(asked.autoSettleAllowed || asked.manualDoneReady, false);
  assert.equal(classifyThreadState({ ...facts, asking: null }).state, "read");
  // The latest reply's own footer and a waiting question card stand on their own.
  const own = classifyThreadState({ ...facts, footer: { verdict: null, needsCount: 1, needsItems: ["x"] } });
  assert.deepEqual([own.state, own.replyId, own.n], ["needs", "r2", 1]);
  assert.equal(classifyThreadState({ ...facts, lastMsgRole: "user", pendingRequestCount: 1 }).state, "needs");
  // Settled and snoozed threads aren't looked at here, so /needs keeps speaking for them. A finished one is.
  assert.deepEqual([{ snoozed: true }, { settled: true }, { movieCompanionFinish: true }].map((x) => {
    const { state, n } = classifyThreadState({ ...facts, ...x });
    return [state, n];
  }), [["none", null], ["none", null], ["none", 0]]);
});

test("an ask stays open until the person answers it or a later footer replaces it", async () => {
  const { scanSettleFacts } = await import("../settle-sql-worker.mjs");
  const { DatabaseSync } = await import("node:sqlite");
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const dir = mkdtempSync(tmpdir() + "/open-asks-"), statev2 = dir + "/fixture.sqlite";
  const db = new DatabaseSync(statev2);
  const ASK = "Which one?\n\n---\n\n- **Status:** 🔴 Don't settle yet\n- **Needs you:** 🔴 1. Pick A or B";
  const CLEAR = "Done.\n\n---\n\n- **Status:** 🟢 Done\n- **Needs you:** none";
  // A finished old table with its ask in the fold below it, as a long watch report wrote it.
  const FOLD = "Report.\n\n---\n\n| 🟢 Safe to settle | all good | |\n|---|---|--:|\n| Done | checks | 1 min |\n\n<details><summary>Needs you (1)</summary>\n\n| Needs you | **1. Approve the push** | |\n\n</details>";
  const said = (text, extra = {}) => ["assistant", { text, ...extra }];
  const user = (text, extra = {}, id = "", run = "run") => ["user", { text, createdBy: "user", ...extra }, id, run];
  const agent = (text) => user(text, { createdBy: "agent" });
  const cases = {
    latest: [[said(ASK)], "needs"],
    followUp: [[said(ASK), said("One more thing I noticed.")], "needs"],
    report: [[said(ASK), user("helper finished", { delegatedCompletion: {} }), said("The helper is back.")], "needs"],
    agentNote: [[said(ASK), agent("a scheduled check"), said("Checked, nothing new.")], "needs"],
    compact: [[said(ASK), user("/compact")], "needs"],
    resume: [[said(ASK), user("continue", {}, "limit-resume:1")], "needs"],
    noTurn: [[said(ASK), user("/model opus", {}, "", null)], "needs"],
    farBack: [[said(ASK), ...Array.from({ length: 40 }, (_, i) => said(`Step ${i}`))], "needs"],
    fold: [[said(FOLD)], "needs"],
    answered: [[said(ASK), user("A")], "answered"],
    skill: [[said(ASK), user("/model-review go")], "answered"],
    card: [[said(ASK), user("/compact it is", {}, "async-answer:1")], "answered"],
    answeredThenShort: [[said(ASK), user("A"), said("On it.")], "answered"],
    helper: [[said(ASK), agent("Take A."), said("Taking A.")], "answered"],
    replaced: [[said(ASK), said(CLEAR)], "answered"],
  };
  try {
    db.exec(`
      CREATE TABLE orchestration_v2_projection_threads(thread_id, updated_at, created_at, payload_json, archived_at, deleted_at);
      CREATE TABLE orchestration_v2_projection_messages(thread_id, message_id, role, run_id, created_at, payload_json, streaming);
      CREATE TABLE orchestration_v2_projection_runs(thread_id, ordinal, status, requested_at);
      CREATE TABLE orchestration_v2_projection_runtime_requests(thread_id, status);
      CREATE TABLE orchestration_events(sequence INTEGER PRIMARY KEY, aggregate_kind, stream_id, event_type, occurred_at, payload_json);
    `);
    const addThread = db.prepare("INSERT INTO orchestration_v2_projection_threads VALUES (?,1,1,?,null,null)");
    const addMessage = db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?,?,?,?,?,?,0)");
    for (const [name, [messages]] of Object.entries(cases)) {
      addThread.run(name, JSON.stringify(name === "helper" ? { group: { id: "g" }, lineage: { parentThreadId: "latest", relationshipToParent: "subagent" } } : {}));
      messages.forEach(([role, payload, id = "", run = "run"], i) =>
        addMessage.run(name, id || `${name}-${i}`, role, run, new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString(), JSON.stringify(payload)));
    }
    const { ok, facts } = scanSettleFacts({ statev2 });
    assert.ok(ok);
    for (const [name, [, want]] of Object.entries(cases)) {
      const { state, replyId, autoSettleAllowed } = classifyThreadState({ ...facts[name], lastHumanVisitAtMs: Date.UTC(2027, 0, 1) }, { mode: "done", replyId: facts[name].lastReplyId });
      assert.equal(state === "needs", want === "needs", name);
      if (want === "needs") assert.deepEqual([replyId, autoSettleAllowed], [`${name}-0`, false], `${name} names the reply that asked, and Done can't settle it`);
    }
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});

test("leaving one reply cannot clear a skimmed peer or supersede Keep", async () => {
  const { createSettle } = await import("../settle.mjs");
  const { mkdtempSync, rmSync, readFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const dir = mkdtempSync(tmpdir() + "/t3-reading-");
  let now = 20000;
  const facts = Object.fromEntries(["a","b","reopened"].map(id => [id,{
    lastMsgRole:"assistant",lastReplyId:"msg-"+id,lastReplyAtMs:1000,lastHumanVisitAtMs:12000,
    latestRunStatus:"completed",footer:{verdict:"green"},settledOverride:id==="reopened" ? "active" : null,
    groupId:id==="reopened" ? null : "pair",
  }]));
  const source = `import {parentPort} from "node:worker_threads";
    parentPort.on("message",({id})=>parentPort.postMessage({ok:true,id,facts:${JSON.stringify(facts)}}));`;
  const api = createSettle({statev2:dir, holdsFile:dir+"/holds.json", statusFile:dir+"/view.json",
    now:()=>now, workerUrl:new URL("data:text/javascript," + encodeURIComponent(source))});
  const open = id => api.updateView(new URLSearchParams({tab:"one",active:id}));
  try {
    open("a");
    assert.ok((await api.tick()).ok);
    now+=400; open("b");
    assert.equal(api.confirmLeave("one","a","msg-a"),false);
    now+=2000; open("reopened");
    assert.ok(api.confirmLeave("one","b","msg-b"));
    assert.equal(api.snapshot().threads.b.autoSettleAllowed,false);
    now+=2000; open("a");
    now+=2000; open("reopened");
    assert.ok(api.confirmLeave("one","a","msg-a"));
    assert.equal(api.snapshot().threads.b.autoSettleAllowed,true);
    // Even after leaving a finished group, an in-flight Keep must take priority.
    const lateKeep = api.applyHold({threadId:"a",replyId:"msg-a",action:"keep"},"one");
    assert.ok(lateKeep.ok);
    const disk = () => JSON.parse(readFileSync(dir+"/view.json","utf8"));
    const held = () => JSON.parse(readFileSync(dir+"/holds.json","utf8")).holds;
    assert.equal(held().a.mode,"keep");
    assert.equal(disk().threads.a.leftReplyId,null);
    assert.equal(api.snapshot().threads.b.autoSettleAllowed,false);
    const input = {threadId:"reopened",replyId:"msg-reopened",action:"done"};
    const members = {reopened:input.replyId};
    const done = api.applyHold(input,"one");
    assert.ok(done.thread.manualDoneReady);
    assert.equal(done.thread.autoSettleAllowed,false);
    open("reopened");
    await api.fresh();
    assert.equal(disk().threads.reopened.manualDoneReady,true,"refresh preserves pending gesture");
    assert.equal(disk().threads.reopened.autoSettleAllowed,false);
    const valid = () => api.confirmDone("one",input.threadId,done.thread.holdAt,members);
    assert.ok(valid());
    now++; open("reopened");
    assert.ok(api.applyHold({...input,action:"keep"},"one").ok);
    assert.equal(valid(),false);
    assert.equal(api.applyHold(input,"one").ok,false,"stale Done cannot supersede a fresher Keep");
    api.finishDone(input.threadId,done.thread.holdAt,false);
    const prior = held().reopened;
    assert.equal(prior.mode,"keep","a superseding Keep survives rollback");
    const attempt = api.applyHold({...input,expectedAt:prior.at},"one");
    assert.ok(attempt.thread.manualDoneReady);
    api.finishDone(input.threadId,attempt.thread.holdAt,false);
    assert.deepEqual(held().reopened,prior,"failed Done restores prior Keep exactly");
    assert.equal(disk().threads.reopened.manualDoneReady,false);
    const second = active => api.updateView(new URLSearchParams({tab:"two",active}));
    second("reopened");
    now+=100000;
    open("a");
    assert.ok(disk().activeThreadIds.includes("reopened"),"hidden tab cannot expire in 90 seconds");
    assert.equal(api.applyHold({...input,expectedAt:prior.at},"one").ok,false);
    second("reopened");
    now+=120000; open("a");
    assert.ok(disk().activeThreadIds.includes("reopened"),"heartbeat keeps hidden view protected");
    api.updateView(new URLSearchParams({tab:"two",closed:"1"}));
    assert.deepEqual(disk().activeThreadIds,["a"]);
    const success = api.applyHold({...input,expectedAt:prior.at},"one");
    assert.ok(api.confirmDone("one",input.threadId,success.thread.holdAt,members));
    api.finishDone(input.threadId,success.thread.holdAt,true);
    assert.equal(held().reopened.mode,"done");
    assert.equal(disk().threads.reopened.manualDoneReady,false,"a click is never reusable");
    assert.equal(disk().threads.reopened.autoSettleAllowed,false);
  } finally {
    api.dispose();
    rmSync(dir,{recursive:true,force:true});
  }
});

test("a visit alone never moves a reply or authorizes settlement", () => {
  const base = {lastMsgRole:"assistant", lastReplyId:"m", lastReplyAtMs:1000, latestRunStatus:"completed"};
  for (const verdict of ["green", "read", null]) {
    for (const mode of [null, "keep", "done"]) {
      const hold = mode && {mode, replyId:"m", at:8000};
      for (const activeView of [false, true]) for (const lastHumanVisitAtMs of [null, 5000]) {
        const facts = {...base, footer:{verdict}, activeView, lastHumanVisitAtMs};
        const r = classifyThreadState(facts, hold);
        assert.equal(r.state, "read");
        assert.equal(r.manualDoneReady, false);
        assert.equal(r.autoSettleAllowed, mode === "done" && !activeView);
        assert.equal(Boolean(r.onLeave), !mode && verdict === "green");
        assert.equal(classifyThreadState({...facts, settled:true}, hold).state, "none");
        assert.equal(classifyThreadState({...facts, pinned:true}, hold).state, "hold");
        assert.equal(classifyThreadState({...facts, footer:{verdict:"red"}}, hold).state, "hold");
        assert.equal(classifyThreadState({...facts, activeRun:true}, hold).state, "working");
        assert.equal(classifyThreadState({...facts, pendingRequestCount:1}, hold).state, "needs");
        if (!mode && verdict) {
          const delivered = classifyThreadState({...facts, movieCompanionFinish:true});
          assert.equal(delivered.state, "none");
          assert.equal(delivered.autoSettleAllowed, !activeView);
        }
      }
    }
  }
});

test("saved Done remains retryable off-view after restart and never outranks a newer Keep or reply", async () => {
  const {createSettle} = await import("../settle.mjs");
  const {mkdtempSync, rmSync, writeFileSync} = await import("node:fs");
  const {tmpdir} = await import("node:os");
  const dir = mkdtempSync(tmpdir()+"/saved-done-");
  const holdsFile = dir + "/holds.json";
  const fact = {lastMsgRole:"assistant", lastReplyId:"reply", lastReplyAtMs:1000,
    lastHumanVisitAtMs:5000, latestRunStatus:"completed", footer:{verdict:"green"}};
  const source = `import {parentPort} from "node:worker_threads";
    parentPort.on("message",({id})=>parentPort.postMessage({ok:true,id,facts:{saved:${JSON.stringify(fact)}}}));`;
  writeFileSync(holdsFile, JSON.stringify({holds:{saved:{mode:"done",replyId:"reply",at:7500}}}));
  const api=createSettle({statev2:dir, holdsFile, statusFile:dir+"/view.json",
    workerUrl:new URL("data:text/javascript," + encodeURIComponent(source))});
  const view=(active,extra={})=>api.updateView(new URLSearchParams({tab:"one",active,...extra}));
  const input={threadId:"saved",replyId:"reply",action:"done",expectedAt:7500};
  try {
    view("elsewhere");
    assert.ok((await api.fresh()).ok);
    for (const active of ["elsewhere","saved","elsewhere"]) {
      view(active);
      assert.equal(api.snapshot().threads.saved.state,"read");
    }
    const retry=api.applyHold(input,"one");
    assert.equal(retry.thread.manualDoneReady,true);
    assert.equal(api.applyHold(input,"one").error,"busy");
    view("elsewhere",{draft:"saved"});
    assert.equal(api.confirmDone("one","saved",retry.thread.holdAt,{saved:"reply"}),false);
    api.finishDone("saved",retry.thread.holdAt,false);
    assert.equal(api.snapshot().threads.saved.holdAt,7500);
    assert.equal(api.applyHold(input,"one").error,"draft");
    view("elsewhere");
    assert.equal(api.applyHold({...input,replyId:"outdated"},"one").error,"changed");
    const again=api.applyHold({...input,expectedAt:0},"one");
    assert.ok(again.thread.manualDoneReady);
    assert.ok(api.confirmDone("one","saved",again.thread.holdAt,{saved:"reply"}));
    api.finishDone("saved",again.thread.holdAt,true);
    assert.equal(api.snapshot().threads.saved.manualDoneReady,false);
    assert.ok(api.applyHold({...input,action:"keep"},"one").ok);
    assert.equal(api.applyHold(input,"one").error,"superseded");
    assert.equal(api.snapshot().threads.saved.holdMode,"keep");
  } finally {api.dispose();rmSync(dir,{recursive:true,force:true});}
});

test("bounded history treats missing visits as unread and keeps old instructions and active work", async () => {
  const {scanSettleFacts} = await import("../settle-sql-worker.mjs");
  const {DatabaseSync} = await import("node:sqlite");
  const {mkdtempSync, rmSync} = await import("node:fs");
  const {tmpdir} = await import("node:os");
  const dir=mkdtempSync(tmpdir()+"/reading-scan-"), statev2=dir+"/fixture.sqlite";
  const db=new DatabaseSync(statev2);
  try {
    db.exec(`
      CREATE TABLE orchestration_v2_projection_threads(thread_id, updated_at, created_at, payload_json, archived_at, deleted_at);
      CREATE TABLE orchestration_v2_projection_messages(thread_id, message_id, role, run_id, created_at, payload_json, streaming);
      CREATE TABLE orchestration_v2_projection_runs(thread_id, ordinal, status, requested_at);
      CREATE TABLE orchestration_v2_projection_runtime_requests(thread_id, status);
      CREATE TABLE orchestration_events(sequence INTEGER PRIMARY KEY, aggregate_kind, stream_id, event_type, occurred_at, payload_json);
      CREATE INDEX streams ON orchestration_events(aggregate_kind, stream_id, sequence);
      INSERT INTO orchestration_v2_projection_threads VALUES ('a',1,1,'{}',null,null), ('b',1,1,'{}',null,null),
        ('settled',1,1,'{"settledAt":"today"}',null,null);
      INSERT INTO orchestration_v2_projection_messages VALUES ('a','early','user','r','2026-01-01','{"text":"keep this thread open"}',0);
      INSERT INTO orchestration_events VALUES (1,'thread','a','thread.visit-recorded',null,'{"opens":{"openedAt":100}}');
      WITH RECURSIVE n(i) AS (VALUES (2) UNION ALL SELECT i+1 FROM n WHERE i<1000)
        INSERT INTO orchestration_events SELECT i,'thread','a','message.updated',null,'{}' FROM n;
      INSERT INTO orchestration_events VALUES (1001,'thread','b','thread.visit-recorded',null,'{"opens":{"openedAt":200}}');
      INSERT INTO orchestration_v2_projection_runs VALUES ('b',1,'running','2026-01-01');
    `);
    const msg=db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES ('a',?,'assistant','r','2026-01-02','{}',0)");
    for(let i=0;i<32;i++)msg.run("m"+i);
    const {ok,facts}=scanSettleFacts({statev2});
    assert.ok(ok);
    assert.equal(facts.a.lastHumanVisitAtMs,null);
    assert.equal(facts.a.keepOpenAsked,true);
    assert.equal(facts.b.lastHumanVisitAtMs,200);
    assert.equal(facts.b.activeRun,true);
    assert.equal(facts.settled,undefined);
    db.exec("INSERT INTO orchestration_v2_projection_threads VALUES ('broken',1,1,'{',null,null)");
    assert.equal(scanSettleFacts({statev2}).ok,false);
  } finally {db.close(); rmSync(dir,{recursive:true,force:true});}
});

test("confirmations during an older scan share a new scan instead of the old reply", async () => {
  const {createSettle} = await import("../settle.mjs");
  const source = `import {parentPort} from "node:worker_threads";
    let n=0;
    parentPort.on("message",({id})=>{
      const fact={lastMsgRole:"assistant",lastReplyId:"reply-"+(++n),footer:{verdict:"green"}};
      parentPort.postMessage({ok:true,id,facts:{item:fact}});
    });`;
  const api=createSettle({statev2:import.meta.filename,
    workerUrl:new URL("data:text/javascript," + encodeURIComponent(source))});
  try {
    const replies=await Promise.all([api.tick(),api.fresh(),api.fresh()]);
    assert.deepEqual(replies.map(s=>s.threads.item.replyId),["reply-1","reply-2","reply-2"]);
  } finally { api.dispose(); }
});
