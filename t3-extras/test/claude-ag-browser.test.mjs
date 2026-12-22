// Claude AG's three sizes in the real sidebar, header, composer, popup and Settings panel.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile, readdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const NOW = new Date(2026, 11, 22, 12, 20).getTime();
const win = (id, role, usedPct, resetsAt) => ({
  id, role, kind: role === "long" ? "weekly" : "session", label: id, usedPct, resetsAt,
  lengthSec: role === "long" ? 7 * 86400 : 18000, fetchedAt: NOW - MIN, live: true, projection: null, projectionAt: null, projectionUsed: null,
});
/** Invented readings. ag: [week used, 5-hour used], or null for an account with no shared limits. */
function state(ag = [0, 0], { gemini = true } = {}) {
  const lab = (id, name, colour, source, windows) => ({ id, name, colour, source, live: true, hasMeter: true, fetchedAt: NOW - MIN, verdict: null, windows });
  const labs = [
    lab("claude", "Claude", "#d97757", "lab-usage", [win("cwk", "long", 24, NOW + 5 * DAY)]),
    lab("codex", "Codex", "#2fa37a", "lab-usage", [win("xwk", "long", 35, NOW + 4 * DAY)]),
  ];
  if (gemini) labs.push(lab("gemini", "Gemini", "#5b8def", "antigravity-usage", [win("gwk", "long", 41, NOW + 4 * DAY), win("g5h", "short", 8, NOW + 2 * HOUR)]));
  if (ag) {
    const unused = !ag[0] && !ag[1]; // Antigravity gives an untouched limit no reset time
    labs.push(lab("agclaude", "Claude AG", "#b8664c", "antigravity-usage",
      [win("awk", "long", ag[0], unused ? null : NOW + 3 * DAY), win("a5h", "short", ag[1], unused ? null : NOW + 3 * HOUR)]));
  }
  return { localEnvironmentId: "local-env", claudeRoute: "hub", claudeInstances: { known: true, anyEnabled: true },
    tools: { labUsage: true, handover: false, antigravityUsage: true, grokUsage: false },
    usage: { fetchedAt: NOW - MIN, antigravityFetchedAt: NOW - MIN, claudeHub: null, labs } };
}
const page = (settings) => `<!doctype html><html lang="en"><meta charset="utf-8"><link rel="stylesheet" href="/extras.css"><style>
*,::before,::after{box-sizing:border-box}
:root{--font-sans:-apple-system,BlinkMacSystemFont,system-ui,sans-serif;--foreground:#242424;--background:#fff;--popover:#fff;--popover-foreground:#242424;--muted-foreground:#555;--warning:#975100;--border:#bbb}
html.dark{--foreground:#fff;--background:#171717;--popover:#171717;--popover-foreground:#fff;--muted-foreground:#aaa;--warning:#ffba56;--border:#555}
body{margin:0;background:var(--background);color:var(--foreground)}aside{width:240px;padding-top:600px}</style>
<div data-workspace-titlebar-controls><div></div></div><div data-chat-composer-actions="right"></div>
<aside data-slot="sidebar-footer"><ul data-slot="sidebar-menu"><li>Settings</li></ul></aside>
<script>window.fixture=${JSON.stringify(state())};Date.now=()=>${NOW};localStorage.setItem("t3x:settings:v1",${JSON.stringify(JSON.stringify(settings))});
window.fetch=async(i)=>new URL(i,location.href).pathname==="/state"?Response.json(structuredClone(fixture)):Response.json({samples:[],threads:{},ok:false})</script>
<script src="/extras.js"></script></html>`;

async function withPage(settings, run) {
  const files = Object.fromEntries(await Promise.all(["js", "css"].map(async (e) => ["/extras." + e, await readFile(new URL("../public/extras." + e, import.meta.url))])));
  const server = createServer((req, res) => {
    const type = req.url.endsWith(".js") ? "text/javascript" : req.url.endsWith(".css") ? "text/css" : "text/html";
    res.writeHead(200, { "Content-Type": type + "; charset=utf-8" }).end(files[req.url] ?? page(settings));
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const root = path.join(os.homedir(), ".t3/tools/chrome-headless-shell/mac-arm64");
  const versions = process.env.CHROME_BIN ? [] : (await readdir(root)).filter((s) => /^\d+(\.\d+)+$/.test(s)).sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
  const profile = await mkdtemp(path.join(os.tmpdir(), "claude-ag-browser-"));
  const chrome = spawn(process.env.CHROME_BIN || path.join(root, versions[0], "chrome-headless-shell"), ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage",
    "--disable-background-networking", "--remote-debugging-pipe", "--user-data-dir=" + profile, "about:blank"], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
  const exited = once(chrome, "exit"), pending = new Map();
  let id = 0, buffer = "", sessionId;
  chrome.stdio[4].setEncoding("utf8").on("data", (chunk) => {
    buffer += chunk;
    for (let end; (end = buffer.indexOf("\0")) >= 0;) {
      const msg = JSON.parse(buffer.slice(0, end)), p = pending.get(msg.id);
      buffer = buffer.slice(end + 1);
      if (p) { pending.delete(msg.id); if (msg.error) p.reject(Error(msg.error.message)); else p.resolve(msg.result); }
    }
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    pending.set(++id, { resolve, reject });
    chrome.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + "\0");
  });
  try {
    const { targetId } = await send("Target.createTarget", { url: "about:blank" });
    ({ sessionId } = await send("Target.attachToTarget", { targetId, flatten: true }));
    const ev = async (expression) => {
      const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    };
    const wait = async (expression) => {
      for (let i = 0; i < 160; i++) { if (await ev(expression)) return; await delay(25); }
      throw Error("Timed out: " + expression);
    };
    const size = (height) => send("Emulation.setDeviceMetricsOverride", { width: 1000, height, deviceScaleFactor: 1, mobile: false });
    await size(960);
    await send("Page.navigate", { url: `http://127.0.0.1:${server.address().port}/#/local-env/thread-one` });
    await wait('document.querySelectorAll(".t3x-bar").length>=3');
    /** New readings through the add-on's own refresh; `done` is what the page shows once they are in. */
    const show = async (fixture, done) => { await ev(`window.fixture=${JSON.stringify(fixture)};window.dispatchEvent(new Event("focus"));void 0`); await wait(done); };
    await run({ ev, wait, size, show, look: () => ev(`(${look})()`) });
  } finally {
    chrome.kill();
    await exited;
    await rm(profile, { recursive: true, force: true, maxRetries: 3 });
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
}

/** Runs in the page: T3's saved Antigravity reading, in the cache the add-ons read. */
function seedAntigravity(checkedAt, resetsAt) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("t3code:connection-runtime", 1);
    open.onupgradeneeded = () => {
      const w = (id, kind, windowDurationMins, usedPercent) => ({ id, kind, windowDurationMins, usedPercent, resetsAt: new Date(resetsAt).toISOString() });
      open.result.createObjectStore("server-config").put({ schemaVersion: 1, environmentId: "local-env", config: { providers: [{ driver: "antigravity", instanceId: "antigravity",
        usageLimits: { checkedAt: new Date(checkedAt).toISOString(), windows: [w("gemini-weekly", "weekly", 10080), w("3p-weekly", "weekly", 10080, 20), w("3p-5h", "session", 300, 93)] } }] } }, "local-env");
    };
    open.onerror = () => reject(open.error);
    open.onsuccess = () => { open.result.close(); resolve(); };
  });
}

/** Runs in the page: everything the glance places draw and say. */
function look() {
  const box = (e) => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map((n) => Math.round(n * 100) / 100); };
  const bars = document.querySelector(".t3x-bars"), rows = [...bars.querySelectorAll(".t3x-bar")];
  const gemini = rows.find((r) => r.querySelector(".t3x-lab-name").textContent === "Gemini");
  const line = bars.querySelector(".t3x-under");
  return {
    names: rows.map((r) => r.querySelector(".t3x-lab-name").textContent),
    layout: [box(bars), ...rows.flatMap((r) => [box(r), box(r.querySelector(".t3x-rail"))])],
    numbers: rows.map((r) => r.querySelector(".t3x-main-left").textContent),
    line: line && { left: line.style.getPropertyValue("--t3x-left"), box: box(line), inGemini: gemini.contains(line), row: box(gemini), rail: box(line.parentElement),
      pace: box(line.parentElement.querySelector(".t3x-pace")), opacity: getComputedStyle(line).opacity },
    cap: Boolean(line?.querySelector(".t3x-model-end")), chipTip: document.querySelector(".t3x-meters").title,
    tip: gemini?.title, said: bars.getAttribute("aria-label"),
    glyphs: document.querySelectorAll(".t3x-glyph").length, header: document.querySelector(".t3x-hdr-usage").getAttribute("aria-label"),
    headerTips: [...document.querySelectorAll(".t3x-glyph")].map((g) => g.title).join("\n"), chip: document.querySelector(".t3x-meter-text").textContent,
  };
}
const LINE = '!!document.querySelector(".t3x-under")', NO_LINE = '!document.querySelector(".t3x-under")';
const said = (text) => `document.querySelector(".t3x-bars").getAttribute("aria-label").includes(${JSON.stringify(text)})`;

test("thin line (default): no trace while unused; once used it hangs under Gemini and nothing else moves", { timeout: 40_000 }, () => withPage({}, async ({ ev, wait, size, show, look }) => {
  for (const [theme, height, width] of [["light", 960, 240], ["dark", 960, 240], ["dark", 700, 240], ["dark", 960, 160], ["light", 700, 340]]) {
    const where = `${theme} ${height} ${width}`;
    await ev(`document.documentElement.classList.toggle("dark",${theme === "dark"});document.querySelector("aside").style.width="${width}px";void 0`);
    await size(height);
    await wait(`document.querySelector(".t3x-bars").classList.contains("t3x-bars-c")===${height < 800}`);

    await show(state(null), NO_LINE + `&&!(${said("Claude AG")})`);
    const without = await look();
    await show(state([0, 0]), said("Claude AG Week 100% left"));
    const unused = await look();
    assert.deepEqual(unused.names, ["Claude", "Codex", "Gemini"], where);
    assert.deepEqual([unused.layout, unused.numbers, unused.line], [without.layout, without.numbers, null], `${where}: unused Claude AG takes no room at all`);

    await show(state([38, 22]), LINE);
    const used = await look();
    assert.deepEqual([used.names, used.layout, used.numbers], [without.names, without.layout, without.numbers], `${where}: the line moves nothing`);
    assert.equal(used.line.left, "62%");
    assert.equal(used.line.inGemini, true);
    const { box, rail, row, pace } = used.line;
    assert.deepEqual([box[0], box[2], box[3]], [rail[0], rail[2], 2], `${where}: as long as Gemini's bar, 2 px tall`);
    assert.equal(box[1], rail[1] + rail[3] + 1, `${where}: one pixel under it`);
    assert.ok(box[1] + box[3] <= row[1] + row[3] + 0.01, `${where}: inside Gemini's row`);
    assert.ok(pace[1] + pace[3] <= rail[1] + rail[3] + 0.01, `${where}: Gemini's pace mark never crosses the line`);
    assert.equal(used.line.opacity, "1", "faded is kept for old readings");
  }
}));

test("thin line: follows the lower limit, stays silent when low, and leaves the header and composer alone", { timeout: 30_000 }, () => withPage({}, async ({ show, look }) => {
  await show(state([38, 22]), LINE);
  const used = await look();
  assert.match(used.chipTip, /^Most constrained measured lab right now\. Gemini/, "62% left is not lower than Gemini's 59%");
  for (const [ag, left] of [[[20, 93], "7%"], [[91, 80], "9%"], [[100, 60], "0%"]]) {
    await show(state(ag), `document.querySelector(".t3x-under")?.style.getPropertyValue("--t3x-left")===${JSON.stringify(left)}`); // redraws on Claude AG's numbers alone
    const now = await look();
    assert.deepEqual([now.names, now.layout, now.numbers], [used.names, used.layout, used.numbers], `${left}: no taller row, no warning text`);
    assert.match(now.tip, new RegExp(`Thin line: Claude AG's lower limit \\(week ${100 - ag[0]}% left, resets [^;]+; 5-hour ${100 - ag[1]}% left, resets`));
    assert.match(now.said, new RegExp(`Gemini Week 59% left[^;]*; Claude AG Week ${100 - ag[0]}% left, 5-hour ${100 - ag[1]}% left`));
    assert.equal(now.glyphs, 3);
    assert.doesNotMatch(now.header + now.headerTips + now.chip, /Claude AG/);
    assert.match(now.chip, /^Gemini 59%/);
    assert.match(now.chipTip, /^Most constrained measured lab right now, leaving out Claude AG\. Gemini/, "the chip never overclaims");
    assert.equal(now.cap, left === "0%", "only a used-up line has the end cap");
  }
}));

test("the line and its end cap change the moment the whole percent does", { timeout: 20_000 }, () => withPage({}, async ({ show }) => {
  await show(state([0.49, 0]), said("Claude AG Week 100% left") + "&&" + NO_LINE);
  await show(state([0.51, 0]), LINE); // both round to 99.5 in the shared redraw key
  await show(state([0.49, 0]), said("Claude AG Week 100% left") + "&&" + NO_LINE);
  const cap = '!!document.querySelector(".t3x-under .t3x-model-end")';
  await show(state([99.49, 0]), said("Claude AG Week 1% left") + `&&!(${cap})`);
  await show(state([99.51, 0]), said("Claude AG Week 0% left") + `&&${cap}`); // and both of these to 0.5
  await show(state([99.49, 0]), said("Claude AG Week 1% left") + `&&!(${cap})`);
}));

test("old readings: the row fades once, or the line alone when only Claude AG is old", { timeout: 20_000 }, () => withPage({}, async ({ ev, show }) => {
  const faded = 'getComputedStyle(document.querySelector(".t3x-under")).opacity+" "+getComputedStyle(document.querySelector(".t3x-under").closest(".t3x-bar")).opacity';
  for (const [old, want] of [[["gemini", "agclaude"], "1 0.55"], [["agclaude"], "0.55 1"], [[], "1 1"]]) {
    const st = state([38, 22]);
    for (const l of st.usage.labs) if (old.includes(l.id)) l.fetchedAt = NOW - 5 * HOUR;
    await show(st, `document.querySelector(".t3x-under")&&(${faded})===${JSON.stringify(want)}`);
    const tip = await ev('document.querySelector(".t3x-under").closest(".t3x-bar").title');
    assert.equal(/; stale\)/.test(tip), old.includes("agclaude"), "the tooltip says so too");
  }
}));

test("no Gemini bar: nothing to hang a line on, and nothing claims there is one", { timeout: 20_000 }, () => withPage({}, async ({ ev, wait, show, look }) => {
  await show(state([20, 93], { gemini: false }), 'document.querySelectorAll(".t3x-bar").length===2');
  assert.deepEqual([(await look()).names, (await look()).line], [["Claude", "Codex"], null], "Gemini absent");
  // T3's own saved reading, with a percentage for Claude AG but none for Gemini.
  await ev(`(${seedAntigravity})(${NOW - MIN},${NOW + 3 * DAY})`);
  await show(state(null, { gemini: false }), '!!document.querySelector(".t3x-unavailable")');
  const unread = await ev('(()=>{const r=document.querySelector(".t3x-unavailable").closest(".t3x-bar");return {text:r.innerText,tip:r.title,said:document.querySelector(".t3x-bars").getAttribute("aria-label"),line:!!document.querySelector(".t3x-under")}})()');
  assert.match(unread.text, /^Gemini[\s\S]*unavailable$/);
  assert.equal(unread.line, false);
  assert.match(unread.tip, /Usage unavailable: .* Claude AG: week 80% left, resets [^;]+; 5-hour 7% left/);
  assert.doesNotMatch(unread.tip, /Thin line/);
  assert.match(unread.said, /Gemini — · unavailable[^;]*; Claude AG Week 80% left, 5-hour 7% left/);
}));

test("full row: an ordinary lab again, right after Gemini, in all three places", { timeout: 20_000 }, () => withPage({ claudeAg: "row" }, async ({ show, look }) => {
  await show(state([91, 80]), 'document.querySelectorAll(".t3x-bar").length===4');
  const row = await look();
  assert.deepEqual(row.names, ["Claude", "Codex", "Gemini", "Claude AG"]);
  assert.equal(row.numbers[3], "9% left");
  assert.equal(row.line, null);
  assert.equal(row.glyphs, 4);
  assert.match(row.header, /Gemini[^;]*; Claude AG 9% left/);
  assert.match(row.chip, /^Claude AG 9%/);
  assert.match(row.chipTip, /^Most constrained measured lab right now\. /);
  assert.doesNotMatch(row.tip, /Claude AG/);
}));

test("Settings: each choice applies at once and is kept; the popup lists Claude AG after Gemini in all of them", { timeout: 30_000 }, () => withPage({ settingsOpen: true }, async ({ ev, wait, show, look }) => {
  await show(state([38, 22]), LINE);
  const openPanel = async () => { await ev('document.querySelector(".t3x-star").click()'); await wait('!!document.querySelector(".t3x-more section")'); };
  const radio = (v) => `document.querySelector('[data-focus="r-claudeAg-${v}"]')`;
  await openPanel();
  assert.deepEqual(await ev(`[...${radio("line")}.parentElement.children].map(e=>e.textContent+" "+e.getAttribute("aria-checked"))`), ["Thin line true", "Full row false", "Popup only false"]);
  for (const [v, names, line] of [["row", 4, false], ["off", 3, false], ["line", 3, true]]) {
    await ev(`${radio(v)}.focus();${radio(v)}.click()`);
    const now = await look();
    assert.deepEqual([now.names.length, Boolean(now.line)], [names, line], v);
    assert.equal(/Claude AG/.test(now.said + now.tip), v !== "off", `${v}: spoken and hover text match what is drawn`);
    assert.equal(await ev('JSON.parse(localStorage.getItem("t3x:settings:v1")).claudeAg'), v);
    assert.equal(await ev(`${radio(v)}.getAttribute("aria-checked")+document.activeElement.getAttribute("data-focus")`), `truer-claudeAg-${v}`);
    await ev('document.querySelector(".t3x-bars").click()'); // the usage popup replaces the panel
    const labs = await ev('[...document.querySelectorAll(".t3x-pop .t3x-lab h3")].map(e=>e.childNodes[1]?.textContent)');
    assert.deepEqual(labs.slice(0, 4), ["Claude", "Codex", "Gemini", "Claude AG"], v);
    assert.match(await ev('[...document.querySelectorAll(".t3x-pop .t3x-lab")][3].innerText'), /62% left[\s\S]*5-hour[\s\S]*78% left/);
    await ev('document.querySelector(".t3x-bars").click()');
    await openPanel();
  }
  // An account without these limits is never asked about them.
  await show(state(null), NO_LINE);
  await ev('document.querySelector(".t3x-star").click()');
  await openPanel();
  assert.equal(await ev(`${radio("line")}===null`), true);
}));
