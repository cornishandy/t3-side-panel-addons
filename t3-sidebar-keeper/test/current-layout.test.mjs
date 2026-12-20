import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { serverArchive } from "./server-archive.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "keeper-layout-"));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
process.env.T3_KEEPER_HOME = tmp;
process.env.T3_SIDEBAR_DIR = tmp;
process.env.T3X_LOADER_KEY = path.join(tmp, "no-loader");
const K = await import("../keeper.mjs");

const scaled = [
  'var key=`chat_thread_sidebar_width`,initial=256,em=13,$min=208;',
  'function low(c,f){return Math.max($min,em*f,Math.ceil(c))}',
  'function high(w,l=$min){return Math.max(l,Math.floor(w)-640)}',
  'function clamp(w,l,h){return Math.min(h,Math.max(l,w))}',
  'function load(w){return w===null?initial:Math.max($min,w)}',
].join("");

test("scaled sidebar keeps control space, font scaling, chat reserve and both stored widths", () => {
  const { text } = K.unitMinWidth(scaled);
  assert.equal(Buffer.byteLength(scaled), Buffer.byteLength(text));
  const box = vm.createContext({});
  vm.runInContext(text, box);
  assert.equal(box.low(100, 16), 140);
  assert.equal(box.low(100, 20), 160);
  assert.equal(box.low(171.5, 16), 172);
  assert.equal(box.low(257.5, 16), 258, "window controls may exceed even the old fixed floor");
  assert.equal(box.low(177.5, 16), 178);
  assert.match(K.unitMinWidth(text).detail, /140px.*measured title bar controls/);
  assert.equal(box.high(900.5), 260);
  assert.equal(box.high(770), 140);
  assert.equal(box.clamp(270, 160, 260), 260);
  assert.equal(box.load(null), 256);
  assert.equal(box.load(133), 140);
  assert.equal(box.load(175), 175);
  assert.equal(K.unitMinWidth(text).state, "already");
  const native = K.unitMinWidth(text, { sidebarMode: "native" });
  assert.equal(native.text, scaled.replace("chat_thread_", "chat_native_"));
  assert.equal(K.unitMinWidth(native.text, { sidebarMode: "native" }).state, "already");
  assert.equal(K.unitMinWidth(native.text).text, text);
});

test("scaled sidebar rejects duplicate, partial, shadowed and unrelated width patterns", () => {
  for (const src of [scaled + scaled, JSON.stringify(scaled),
    scaled.replace("208", "140"), scaled.replace("13", "8 "), scaled.replace("em*f", "em*c"),
    scaled.replace("ceil(c)", "ceil(f)"), scaled.replace("640", "630"), scaled.replace("l=$min", "l=initial"),
    scaled.replace("load(w)", "load($min)").replace("w===", "$min===").replace("$min,w)", "$min,$min)"),
    scaled.replace("256", "257"), scaled.replace("null?initial", "null?em")]) {
    assert.throws(() => K.unitMinWidth(src));
  }
});

const titleBar = 'function getWindowTitleBarOptions(dark, platform){if(platform==="darwin")return {titleBarStyle:"hiddenInset"};return {}}';
const spread = '...getWindowTitleBarOptions(shouldUseDarkColors, environment.platform)';
const main = 'electronWindow.create({...environment.platform === "darwin" ? { disableAutoHideCursor: true } : {},title:environment.displayName,' + spread + ',webPreferences:{}});';
const popout = 'let popup={overrideBrowserWindowOptions:{width:THREAD_POPOUT_SIZE.width,' + spread + '}};';

test("only a recognized Mac main window accepts first mouse, including with a shared helper", () => {
  const result = K.unitFirstClick(titleBar + main + popout);
  assert.equal(result.state, "patched");
  assert.equal(K.unitFirstClick(result.text).state, "already");
  assert.ok(result.text.startsWith(titleBar) && result.text.endsWith(popout));
  for (const platform of ["darwin", "win32"]) {
    const box = { environment: { platform }, shouldUseDarkColors: false, THREAD_POPOUT_SIZE: { width: 400 } };
    box.electronWindow = { create: opts => { box.opts = opts; } };
    const popup = vm.runInNewContext(result.text + "popup.overrideBrowserWindowOptions", box);
    assert.equal(box.opts.acceptFirstMouse, platform === "darwin" ? true : undefined);
    assert.equal(popup.acceptFirstMouse, undefined);
  }
  for (const src of [popout, main + popout + main, main + popout.replace("THREAD_POPOUT_SIZE", "OTHER"),
    main.replace("disableAutoHideCursor", "renamed") + popout, main + popout.replace("width:", "acceptFirstMouse:false,width:")]) {
    assert.throws(() => K.unitFirstClick(titleBar + src));
  }
});

const titles = {
  "title.mjs": [
    'function titleStyleRules(t){return t?"Follow the user\'s title instructions":"24 characters and 2-4 words"}',
    'function threadTitlePromptSuffix(){return "Title instructions from the user:"}',
    'function sliceWholeGraphemes(t){return g.segment(t)}',
    'function sanitizeThreadTitle(t){return t.length<=120?t:sliceWholeGraphemes(t,117)}',
  ].join("\n"),
  "agent.mjs": 'function subagentThreadTitle(v){let t=v.title||v.ordinal;return t.length<=72?t:g.segment(t)}',
  "server.mjs": 'function threadTitle(v){let t=firstLineTitle(v.title);return t.length<=80?t:g.segment(t)}',
  "guide.mjs": 'const t3CodeOrchestrationSections=()=>[`## T3 Code orchestration`];',
};

test("retirement requires a positive match for each title owner and respects disabled units", () => {
  const run = data => K.inspect(serverArchive(tmp, data));
  const plan = run(titles);
  assert.equal(plan.results.rule.state, "native");
  assert.equal(plan.results.fit.state, "retired");
  assert.equal(plan.results.titleGuide.state, "retired");
  assert.deepEqual(Object.keys(plan.files), []);
  for (const [file, marker, unit] of [["title.mjs", "Follow", "rule"], ["agent.mjs", "72", "fit"],
    ["server.mjs", "firstLineTitle", "fit"], ["guide.mjs", "## T3", "titleGuide"]]) {
    const changed = run({ ...titles, [file]: titles[file].replace(marker, "X") });
    assert.equal(changed.results[unit].state, "failed", unit);
  }
  for (const escaped of ["subagent\\u0054hreadTitle", "subagent\\u{54}hreadTitle"]) {
    const duplicate = run({ ...titles, "duplicate.mjs": "function " + escaped + "(){}" });
    assert.equal(duplicate.results.fit.state, "failed");
  }
  fs.writeFileSync(path.join(tmp, "disabled.json"), JSON.stringify({ disabled: ["rule", "fit", "titleGuide"] }));
  try {
    const off = run(titles);
    for (const name of ["rule", "fit", "titleGuide"]) assert.equal(off.results[name].state, "disabled");
    assert.deepEqual(Object.keys(off.files), []);
  } finally { fs.unlinkSync(path.join(tmp, "disabled.json")); }
});

test("native steering needs the prompt guard, dispatch policy and a compatible queue together", () => {
  const modules = {
    "policy.mjs": "function resolveMessageDispatchIntent(x){return x.supportsActiveSteering}",
    "adapter.mjs": [
      'const label="AcpAdapter.steerWithPrompt";',
      'function* send(){runRuntimeCallbackAtGeneration(gen);if(active&&((yield*read(pending)).size>0||approvals.size>0))return yield*new ProviderAdapterSteerDeclinedError({driver:x})}',
      'const turn="AcpAdapter.steerTurn";',
    ].join("\n"),
    "queue.mjs": [
      'const label="Orchestrator.dispatchQueuedMessagePromoteToSteer";',
      'const blocked="Automatic completion deliveries cannot be promoted to Steer.";',
      'const declined=ProviderAdapterSteerDeclinedError;',
    ].join("\n"),
  };
  const run = files => K.inspect(serverArchive(tmp, files)).results.antigravitySteer.state;
  assert.equal(run(modules), "native");
  for (const [file, marker] of [["policy.mjs", "supportsActiveSteering"], ["adapter.mjs", "approvals.size"],
    ["adapter.mjs", "runRuntimeCallbackAtGeneration"], ["queue.mjs", "Automatic completion"],
    ["queue.mjs", "ProviderAdapterSteerDeclinedError"]]) {
    assert.equal(run({ ...modules, [file]: modules[file].replace(marker, "gone") }), "failed", marker);
  }
  assert.equal(run({ ...modules, "shadow.mjs": modules["adapter.mjs"] }), "failed");
  assert.equal(run({ ...modules, "legacy.mjs": 'const old="AcpAdapterV2.steerWithPrompt";' }), "failed");
});
