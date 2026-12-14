import test from "node:test";
import assert from "node:assert/strict";
import { applyGroupSettleGate, KEEP_OPEN_RE, parseReplyFooter, classifyThreadState, sanitizeReadHoldInput } from "../settle-core.mjs";
import { parseNeedsFooter } from "../needs-core.mjs";

test("parseReplyFooter parses lean 3-line footers for all 3 statuses and Needs you items", () => {
  const green = `Done — refreshed the playlist.\n\n---\n- **Status:** \`🟢 Safe to settle\`\n- **Needs you:** none\n- **Meta:** Written by Gemini 4 Neon high · Made: none`;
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

  // 2. Opened after reply + green footer -> Can settle & auto-settle allowed!
  const openedGreen = classifyThreadState({ ...baseFacts, lastHumanVisitAtMs: tReply + 15_000 }, null);
  assert.equal(openedGreen.state, "settle");
  assert.equal(openedGreen.unread, false);
  assert.equal(openedGreen.autoSettleAllowed, true);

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

  // 5. Explicit "Done reading" on THIS reply clears Read first -> Can settle!
  const doneRead = classifyThreadState(
    {
      ...baseFacts,
      lastHumanVisitAtMs: tReply + 10_000,
      footer: { format: "lean", verdict: "read", reason: "Takeaways", needsItems: [], needsCount: 0 },
    },
    { mode: "done", replyId: "msg-1", at: tReply + 30_000 },
  );
  assert.equal(doneRead.state, "settle");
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

  // 8. Pinned green opened thread shows Can settle, but autoSettleAllowed is strictly false!
  const pinnedGreen = classifyThreadState(
    { ...baseFacts, pinned: true, lastHumanVisitAtMs: tReply + 20_000 },
    null,
  );
  assert.equal(pinnedGreen.state, "settle");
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

  // 12. Finished movie companions/podcasts go straight to Can settle (even unread or flagged read-first),
  //     while still honoring Needs you, red/failed/running holds, and explicit Keep to read!
  const finishedMovieUnread = classifyThreadState({ ...baseFacts, movieCompanionFinish: true }, null);
  assert.equal(finishedMovieUnread.state, "settle");
  assert.equal(finishedMovieUnread.autoSettleAllowed, true);

  const finishedMovieReadFooter = classifyThreadState({
    ...baseFacts,
    movieCompanionFinish: true,
    footer: { format: "lean", verdict: "read", reason: "Companion & podcast live", needsItems: [], needsCount: 0 },
  }, null);
  assert.equal(finishedMovieReadFooter.state, "settle");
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
    t2: { ...readyFact("g1"), lastHumanVisitAtMs: tReply - 5_000 },
    solo: readyFact(null),
  };
  const prelimMixed = Object.fromEntries(Object.entries(factsMixed).map(([k, f]) => [k, classifyThreadState(f, null)]));
  const gatedMixed = applyGroupSettleGate(prelimMixed, factsMixed);
  assert.equal(gatedMixed.t1.state, "settle");
  assert.equal(gatedMixed.t1.autoSettleAllowed, false, "ready sub-thread blocked while sibling isn't settle-able");
  assert.equal(gatedMixed.t1.groupBlocked, true);
  assert.equal(gatedMixed.t2.state, "read");
  assert.equal(gatedMixed.t2.autoSettleAllowed, false);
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

  // Exact matching replyId Done hold -> transitions cleanly to Safe to settle!
  const doneExact = classifyThreadState(footerless, { mode: "done", replyId: "reply-1", at: tReply + 5_000 });
  assert.equal(doneExact.state, "settle");
  assert.equal(doneExact.unread, false);
  assert.equal(doneExact.holdMode, "done");
  assert.equal(doneExact.autoSettleAllowed, true);

  // Opened footer-less with exact matching Done hold -> also Safe to settle (not hold!)
  const doneOpened = classifyThreadState(
    { ...footerless, lastHumanVisitAtMs: tReply + 10_000 },
    { mode: "done", replyId: "reply-1", at: tReply + 12_000 },
  );
  assert.equal(doneOpened.state, "settle");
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
