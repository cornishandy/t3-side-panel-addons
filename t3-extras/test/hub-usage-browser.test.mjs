// Exercise the installed script's normal fetch, navigation, resize and popover entry points.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile, readdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const min = 60_000;
const at = (d, h, m = 0, s = 0) => new Date(2026, 10, d, h, m, s).getTime();
const stamp = at(25, 14, 2, 44), week = at(26, 7), sunday = at(29, 15, 59, 59);
function reading(role, usedPct, resetsAt, projection) {
  const long = role === "long";
  return { id: long ? "cwk" : "c5h", role, kind: long ? "weekly" : "session", label: long ? "Week" : "5-hour",
    name: long ? "week" : "5-hour", usedPct, leftPct: 100 - usedPct, resetsAt, lengthSec: long ? 7 * 86400 : 18000,
    fetchedAt: stamp, live: true, projection, projectionAt: stamp, projectionUsed: usedPct };
}
function state(mode = "live") {
  const offline = mode === "offline";
  const a = { id: "ultra", label: "Ultra", direct: true, disabled: false, status: "active", unavailable: false, cooling: false,
    cooldownUntil: null, fableCooling: false, fableCooldownUntil: null, source: "usage-api", ageMin: 0,
    dataAt: stamp, usageAgeMin: 0, usageDataAt: stamp, hasRoomField: true, room: false, hasFableRoomField: true, fableRoom: false,
    fableResetsAt: sunday, windows: [reading("long", 100, sunday, 105)], scoped: [{ model: "Fable", usedPct: 71, resetsAt: sunday }] };
  const peer = { ...a, id: "ultra-2", label: "Ultra 2", direct: false, room: true, fableRoom: true, source: "headers",
    windows: [reading("long", 7, week, 7), reading("short", 34, at(25, 18), 162.579)],
    scoped: [{ model: "Fable", usedPct: 8, resetsAt: week }], fableResetsAt: week };
  if (mode === "stale" || mode === "stale-limit") {
    peer.ageMin = peer.usageAgeMin = 45;
    peer.dataAt = peer.usageDataAt = stamp - 45 * min;
  }
  if (mode === "limit" || mode === "stale-limit") {
    peer.windows[0] = reading("long", 100, week, 105);
    peer.room = peer.fableRoom = false;
  }
  if (mode === "fable-limit" || mode === "stale-fable-limit" || mode === "stale-limit") {
    peer.scoped[0].usedPct = 100;
    peer.fableRoom = false;
    peer.ageMin = mode === "stale-limit" ? 45 : 1;
    peer.usageAgeMin = mode === "fable-limit" ? 1 : 45;
    peer.dataAt = stamp - peer.ageMin * min;
    peer.usageDataAt = stamp - peer.usageAgeMin * min;
  }
  if (mode === "disabled") Object.assign(peer, { disabled: true, status: "disabled", room: false, fableRoom: false });
  if (mode === "ceiling") {
    peer.usageAgeMin = 31;
    peer.usageDataAt = stamp - 31 * min;
    peer.scoped[0].usedPct = 96;
  }
  if (mode === "cooling") {
    peer.cooling = true;
    peer.cooldownUntil = at(25, 16);
    peer.room = peer.fableRoom = false;
  }
  if (mode === "unknown") peer.room = null;
  const claudeHub = { checkedAt: stamp, ageMin: peer.ageMin, room: null, fableRoom: null, offline,
    accounts: offline ? [] : [a, peer], roster: offline ? [a, peer].map(({ id, label, direct }) => ({ id, label, direct })) : [] };
  const base = { colour: "#d97757", source: "lab-usage", live: true, hasMeter: true, fetchedAt: stamp };
  const lu = { ...base, id: "claude", name: "Claude", windows: a.windows, verdict: { tier: "T0", tierName: "T0 normal (Ultra 2 has room)",
    today: { spent: 51.2, share: 5.7 }, stops: ["hold"], hubPool: true, hubWithRoom: ["Ultra 2"], hubWithRoomUnmatched: false,
    scoped: [], fableStop: 90 } };
  const second = { ...base, id: "claude-ultra-2", name: "Claude Ultra 2", shortName: "Ultra 2", carrierAt: stamp, hubAccount: true,
    fetchedAt: peer.dataAt, usageFetchedAt: peer.usageDataAt, hub: { ...peer, offline }, windows: peer.windows, verdict: { scoped: peer.scoped, fableStop: null } };
  if (offline) Object.assign(second, { live: false, hubOffline: true, hasMeter: false, showUnknown: true, noMeter: "hub offline", fetchedAt: null,
    usageFetchedAt: null, windows: [], hub: { id: peer.id, label: peer.label, direct: false, offline: true }, verdict: null });
  const codex = { ...base, id: "codex", name: "Codex", windows: [reading("long", mode === "narrow" ? 95 : 3, sunday, null)], verdict: null };
  return { localEnvironmentId: "local-env", claudeRoute: "hub", claudeRouteFor: null, claudeRouteEnv: null,
    tools: { labUsage: true, handover: false }, claudeInstances: { known: true, anyEnabled: true, hasDirectEnabled: true, allHub: false },
    usage: { fetchedAt: stamp, claudeHub, labs: [lu, second, codex] } };
}

// A narrow sidebar keeps the urgent reset and the same scale in both densities.
function fitClock() {
  const host = document.querySelector("aside");
  const values = [];
  for (const width of [226, 160, 145]) {
    host.style.width = width + "px";
    const row = host.querySelectorAll(".t3x-bar")[2];
    const time = row.querySelector(".t3x-long-reset time");
    values.push([row.querySelector(".t3x-main-left").innerText, time.innerText, time.title,
      time.getBoundingClientRect().width > 0, row.querySelector(".t3x-rail").clientWidth >= 32, row.scrollWidth <= row.clientWidth + 1]);
  }
  return values;
}

// Only the loopback service is substituted. The HTML provides the same three host anchors as T3.
function page(initial) {
  return '<html lang="en"><meta charset="utf-8"><link rel="stylesheet" href="/extras.css"><style>' +
    ':root{--font-sans:system-ui;--foreground:#242424;--background:white;--popover:white;--popover-foreground:#242424;--muted-foreground:#555;--warning:#975100;--border:#bbb}' +
    'html.dark{--foreground:white;--background:#171717;--popover:#171717;--popover-foreground:white;--muted-foreground:#aaa;--warning:#ffba56;--border:#555}' +
    'body{background:var(--background);color:var(--foreground);font-family:system-ui}[data-slot=sidebar-footer]{width:226px}button{box-sizing:border-box}</style>' +
    '<div data-workspace-titlebar-controls><div></div></div><aside data-slot="sidebar-footer"></aside><div data-chat-composer-actions="right"></div>' +
    '<script>window.fixture=' + JSON.stringify(initial) + ';Date.now=()=>'+stamp+';window.sent=[];' +
    'window.fetch=async(input)=>{const u=new URL(input,location.href);if(u.pathname==="/state"){sent.push(u.search);' +
    'const st=structuredClone(fixture);const env=u.searchParams.get("env"),thread=u.searchParams.get("thread");' +
    'if(env==="local-env"){Object.assign(st,{claudeRoute:"direct",claudeRouteFor:thread,claudeRouteEnv:env});if(window.holdLocal)await new Promise(r=>window.releaseLocal=r)}' +
    'return Response.json(st)} return Response.json({samples:[],threads:{},ok:false})};</script><script src="/extras.js"></script></html>';
}

async function openChrome() {
  const root = path.join(os.homedir(), ".t3/tools/chrome-headless-shell/mac-arm64");
  const versions = process.env.CHROME_BIN ? [] : (await readdir(root)).filter((s) => /^\d+(\.\d+)+$/.test(s)).sort((a,b) => b.localeCompare(a, "en", { numeric: true }));
  const bin = process.env.CHROME_BIN || path.join(root, versions[0], "chrome-headless-shell");
  const profile = await mkdtemp(path.join(os.tmpdir(), "hub-usage-browser-"));
  const chrome = spawn(bin, ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--disable-background-networking",
    "--remote-debugging-pipe", "--user-data-dir=" + profile, "about:blank"], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
  const exited = once(chrome, "exit");
  const pending = new Map();
  let id = 0, buffer = "", sessionId;
  chrome.stdio[4].setEncoding("utf8");
  chrome.stdio[4].on("data", (chunk) => {
    buffer += chunk;
    for (let end; (end = buffer.indexOf("\0")) >= 0;) {
      const msg = JSON.parse(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
      const p = pending.get(msg.id);
      if (!p) continue;
      pending.delete(msg.id);
      if (msg.error) p.reject(Error(msg.error.message));
      else p.resolve(msg.result);
    }
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const n = ++id;
    pending.set(n, { resolve, reject });
    chrome.stdio[3].write(JSON.stringify({ id: n, method, params, sessionId }) + "\0");
  });
  const close = async () => { chrome.kill(); await exited; await rm(profile, { recursive: true, force: true, maxRetries: 3 }); };
  try {
    const { targetId } = await send("Target.createTarget", { url: "about:blank" });
    ({ sessionId } = await send("Target.attachToTarget", { targetId, flatten: true }));
    const ev = async (expression) => {
      const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    };
    const wait = async (expression) => {
      for (let i = 0; i < 120; i++) {
        if (await ev(expression)) return;
        await delay(25);
      }
      throw Error("Browser condition timed out: " + expression);
    };
    return { send, ev, wait, close };
  } catch (e) { await close(); throw e; }
}

async function withUsageBrowser(run) {
  const [js, css] = await Promise.all(["js", "css"].map((ext) => readFile(new URL("../public/extras." + ext, import.meta.url))));
  const server = createServer((req, res) => {
    const [type, data] = req.url === "/extras.js" ? ["text/javascript", js] : req.url === "/extras.css" ? ["text/css", css] : ["text/html", page(state())];
    res.writeHead(200, { "Content-Type": type + "; charset=utf-8" }).end(data);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  let browser;
  try {
    browser = await openChrome();
    const { send, ev, wait } = browser;
    const size = (height) => send("Emulation.setDeviceMetricsOverride", { width: 1100, height, deviceScaleFactor: 1, mobile: false });
    await size(960);
    await send("Page.navigate", { url: "http://127.0.0.1:" + server.address().port + "/#/remote-env/thread-one" });
    await wait('document.querySelectorAll(".t3x-bar").length===3');
    const refresh = async (fixture, condition) => {
      if (typeof fixture === "string") fixture = state(fixture);
      await ev('window.fixture=' + JSON.stringify(fixture) + ';window.dispatchEvent(new Event("focus"));void 0');
      await wait(condition);
    };
    await run({ ev, wait, size, refresh });
  } finally {
    if (browser) await browser.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

test("real sidebar, header, composer and popover in dark and light, including a delayed direct reply", { timeout: 35_000 },
  () => withUsageBrowser(async ({ ev, wait, size, refresh }) => {
    const rows = 'Array.from(document.querySelectorAll(".t3x-lab-name"), e=>e.textContent)';
    const chip = 'document.querySelector(".t3x-meter-text")';
    const second = 'document.querySelectorAll(".t3x-lab")[1]';
    for (const theme of ["dark", "light"]) {
      await ev('document.documentElement.classList.toggle("dark",' + (theme === "dark") + ')');
      await size(960);
      await wait('!document.querySelector(".t3x-bars").classList.contains("t3x-bars-c")');
      await refresh("live", chip + '.innerText.startsWith("Claude Ultra 2 5h 66%")');
      assert.deepEqual(await ev(rows), ["Claude Ultra", "Claude Ultra 2", "Codex"]);
      assert.equal(await ev('getComputedStyle(document.querySelectorAll(".t3x-glyph-hub")[1]).marginLeft'), "-4px");
      assert.match(await ev('document.querySelector(".t3x-glyph-hub").title'), /Claude Ultra ·/);
      assert.match(await ev('document.querySelectorAll(".t3x-glyph-hub")[1].title'), /Claude Ultra 2 ·/);
      await ev('document.querySelector(".t3x-bars").click()');
      await wait('!!document.querySelector(".t3x-hub-tier")');
      assert.deepEqual(await ev('Array.from(document.querySelector(".t3x-hub-line").parentNode.children,e=>e.className).filter(s=>["t3x-pop-head","t3x-hub-line","t3x-hub-tier","t3x-legend"].includes(s))'),
        ["t3x-pop-head", "t3x-hub-line", "t3x-hub-tier", "t3x-legend"]);
      assert.match(await ev('document.querySelector(".t3x-hub-line").innerText'), /room on Ultra 2 · Fable room on Ultra 2/);
      assert.match(await ev('document.querySelector(".t3x-lab").textContent'), /Limit reached \(100% used\)/);
      assert.match(await ev('document.querySelector(".t3x-lab").textContent'), /today 51.2 of 5.7 points/);
      assert.doesNotMatch(await ev('document.querySelector(".t3x-lab").textContent'), /Fable: estimated|T0 normal/);
      assert.equal(await ev(second + '.querySelector(".t3x-fc").textContent'), "5-hour: estimated to run out Wed 4:04 PM at this pace");
      assert.match(await ev(second + '.innerText'), /Week projection/);
      assert.ok(await ev('!!document.querySelector(".t3x-lab .t3x-b-stop")'));
      assert.equal(await ev(second + '.querySelector(".t3x-b-stop") === null'), true);
      await refresh("stale", chip + '.classList.contains("t3x-dim") && !!document.querySelector(".t3x-row-stale")');
      assert.match(await ev('document.querySelector(".t3x-hub-line").textContent'), /Ultra 2 read 45 min ago/);
      assert.equal(await ev('document.querySelector(".t3x-hub-tier").title'), "T0 normal (Ultra 2 has room)");
      await refresh("ceiling", chip + '.textContent.startsWith("Claude Ultra 2 Fable 4%")');
      assert.ok(await ev(chip + '.classList.contains("t3x-dim")'));
      await refresh("cooling", chip + '.textContent.includes("cooling · until 4:00 PM")');
      assert.equal(await ev(second + '.querySelector(".t3x-hub-warn").textContent'), "cooling until Wed 4:00 PM");
      await refresh("unknown", chip + '.textContent.includes("Codex 97% · Claude hub —")');
      await refresh("offline", second + '.textContent.includes("— · hub offline")');
      await ev('document.querySelector(".t3x-bars").click()');
      await refresh("narrow", chip + '.textContent.startsWith("Codex 5%")');
      await size(680);
      await wait('document.querySelector(".t3x-bars").classList.contains("t3x-bars-c")');
      assert.deepEqual(await ev(rows), ["Ultra", "Ultra 2", "Codex"]);
      assert.match(await ev('document.querySelector(".t3x-bars").getAttribute("aria-label")'), /Claude Ultra 2/);
      // Resize the actual column, including widths where healthy resets give way.
      const fit = await ev("(" + fitClock.toString() + ")()");
      assert.deepEqual(fit, [226, 160, 145].map(width => [width === 226 ? "5% left" : "5%", "Sun 3:59p", "Week resets Sun 3:59 PM", true, true, true]));
      await ev('document.querySelector("aside").style.width="226px"');
    }

    await ev('window.holdLocal=true;location.hash="/local-env/thread-one"');
    await wait('typeof window.releaseLocal==="function"');
    await ev('location.hash="/remote-env/thread-one"');
    await wait('sent.at(-1).includes("env=remote-env")');
    await ev('window.releaseLocal();window.holdLocal=false');
    await delay(60);
    assert.match(await ev(chip + '.textContent'), /^Codex 5%/);
    await ev('location.hash="/local-env/thread-one"');
    await wait(chip + '.textContent.startsWith("Claude Ultra 0%")');
    await ev('location.hash="/remote-env/thread-one"');
    await wait(chip + '.textContent.startsWith("Codex 5%")');
    assert.ok(await ev('sent.some(q=>q.includes("thread=thread-one&env=local-env"))'));
  }));

test("stale exhausted weeks keep the refill sentence with the ordinary muted forecast styling", { timeout: 15_000 },
  () => withUsageBrowser(async ({ ev, wait, refresh }) => {
    const section = 'document.querySelectorAll(".t3x-lab")[1]';
    const headline = section + '.querySelector(".t3x-fc")';
    const style = () => ev('(() => { const line = ' + headline + '; const s = getComputedStyle(line);' +
      'return [s.color, s.opacity, getComputedStyle(line.parentElement).opacity] })()');
    await ev('document.documentElement.style.setProperty("--destructive", "rgb(250, 0, 0)")');
    await ev('document.querySelector(".t3x-bars").click()');
    await wait('!!' + section);
    await refresh("stale", section + '.classList.contains("t3x-stale")');
    const muted = await style();
    assert.equal(muted[0], "rgb(85, 85, 85)");
    const limit = "Week: limit reached; refills Thu 7:00 AM";
    await refresh("limit", headline + '.textContent === ' + JSON.stringify(limit));
    assert.deepEqual(await style(), ["rgb(250, 0, 0)", "1", "1"]);
    await refresh("stale-limit", section + '.classList.contains("t3x-stale")');
    assert.equal(await ev(headline + '.textContent'), limit);
    assert.deepEqual(await style(), muted);
  }));

test("header and sidebar tooltips follow hub status changes with identical quota readings", { timeout: 15_000 },
  () => withUsageBrowser(async ({ ev, wait, refresh }) => {
    const tag = 'document.querySelectorAll(".t3x-lab")[1].querySelector(".t3x-hub-tag").textContent';
    const titles = () => ev('[document.querySelectorAll(".t3x-glyph-hub")[1].title, document.querySelectorAll(".t3x-bar")[1].title]');
    await ev('document.querySelector(".t3x-bars").click()');
    await wait('document.querySelectorAll(".t3x-hub-tag").length >= 2');
    const live = await titles();
    for (const title of live) assert.doesNotMatch(title, /off in hub/);
    await refresh("disabled", tag + ' === "off in hub"');
    for (const title of await titles()) assert.match(title, /off in hub/);
    await refresh("live", tag + ' === "hub"');
    assert.deepEqual(await titles(), live);
  }));

test("Fable's refill keeps its muted or live warning colour according to its own reading", { timeout: 15_000 },
  () => withUsageBrowser(async ({ ev, wait, refresh }) => {
    const section = 'document.querySelectorAll(".t3x-lab")[1]';
    const line = 'Array.from(' + section + '.querySelectorAll(".t3x-fc")).find(e => e.textContent.startsWith("Fable:"))';
    await ev('document.documentElement.style.setProperty("--warning-foreground", "rgb(230, 140, 0)")');
    await ev('document.querySelector(".t3x-bars").click()');
    await wait('!!' + section);
    for (const [mode, condition, kind, color] of [
      ["fable-limit", line, "out", "rgb(230, 140, 0)"],
      ["stale-fable-limit", section + '.querySelector(".t3x-row-stale")', "stale", "rgb(85, 85, 85)"],
      ["stale-limit", section + '.classList.contains("t3x-stale")', "stale", "rgb(85, 85, 85)"],
    ]) {
      await refresh(mode, 'Boolean(' + condition + ')');
      assert.equal(await ev(line + '.textContent'), "Fable: limit reached; refills Thu 7:00 AM");
      assert.equal(await ev(line + '.classList.contains("t3x-fc-' + kind + '")'), true);
      assert.equal(await ev('getComputedStyle(' + line + ').color'), color);
      assert.equal(await ev(section + '.classList.contains("t3x-stale")'), mode === "stale-limit");
    }
  }));

// Seed the direct provider in this test's empty Chrome profile, using the same cache the UI reads.
function seedDirectUsage(checkedAt, resetsAt) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("t3code:connection-runtime", 1);
    open.onupgradeneeded = () => {
      const store = open.result.createObjectStore("server-config");
      const windows = [["seven_day", 50], ["seven_day_fable", 88]].map(([id, usedPercent]) =>
        ({ id, usedPercent, kind: "weekly", windowDurationMins: 7 * 1440, resetsAt: new Date(resetsAt).toISOString() }));
      store.put({ schemaVersion: 1, environmentId: "local-env", config: { providers: [{
        driver: "claudeAgent", instanceId: "claudeAgent", usageLimits: { checkedAt: new Date(checkedAt).toISOString(), windows },
      }] } }, "local-env");
    };
    open.onerror = () => reject(open.error);
    open.onsuccess = () => { open.result.close(); resolve(); };
  });
}

test("stale and offline hub cooldowns leave the direct T3 forecast and composer chip visible", { timeout: 15_000 },
  () => withUsageBrowser(async ({ ev, wait, refresh }) => {
    await ev("(" + seedDirectUsage.toString() + ")(" + (stamp - min) + "," + sunday + ")");
    await ev('location.hash="/local-env/thread-one"');
    await wait('sent.at(-1).includes("env=local-env")');
    await ev('document.querySelector(".t3x-bars").click()');
    const section = 'document.querySelector(".t3x-lab")';
    const warning = section + '.querySelector(".t3x-fable-cool")';
    const chip = 'document.querySelector(".t3x-meter-text").textContent';
    const fixture = state();
    const hub = fixture.usage.claudeHub;
    const [direct] = hub.accounts;
    const codex = fixture.usage.labs.find((l) => l.id === "codex");
    codex.windows = [reading("long", 60, sunday, null)];
    fixture.usage.labs = [codex];
    hub.accounts = [direct];
    Object.assign(direct, { dataAt: stamp - 2 * min, fableCooling: true });
    for (const offline of [false, true]) {
      hub.offline = false;
      hub.checkedAt = stamp;
      direct.fableCooldownUntil = offline ? null : stamp + 2 * 60 * min;
      await refresh(fixture, chip + '.startsWith("Codex 40%") && !!' + warning);
      hub.offline = offline;
      hub.checkedAt = offline ? stamp : stamp - 15 * min;
      await refresh(fixture, chip + '.startsWith("Claude Ultra Fable 12%")');
      assert.equal(await ev(warning + ' === null'), true);
      assert.doesNotMatch(await ev(section + '.textContent'), /Fable cooling/);
      assert.match(await ev(section + '.textContent'), /Fable: estimated to run out/);
    }
  }));
