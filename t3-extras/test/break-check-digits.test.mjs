// Break check for the Bold group's digit face (D1, 4 Dec 2026). extras.js draws digits beside Bold-group faces from
// local("System Font Regular"), the name that reaches T3's system font (SF) in Chromium. If a macOS or Chromium update
// renames or blocks it, the add-on fails safe (digits look as they did before list 4), so nothing on screen says so.
// This test says so: it fails, naming the cause, in T3's own headless Chromium. Never attaches to T3.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("..", import.meta.url));
function newestHeadlessChrome() {
  const root = path.join(os.homedir(), ".t3/tools/chrome-headless-shell/mac-arm64");
  const versions = fs.existsSync(root) ? fs.readdirSync(root).filter((v) => /^\d+(\.\d+)+$/.test(v)) : [];
  versions.sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
  return path.join(root, versions[0] ?? "missing", "chrome-headless-shell");
}
const CHROME = process.env.T3X_CHROME || newestHeadlessChrome();
const OUT_ROOT = process.env.T3X_GROUPING_OUT || path.join(SRC, "task-output");
const JS = fs.readFileSync(path.join(SRC, "public/extras.js"), "utf8");

test("the source extras.js uses for Bold-group digits still reaches T3's system font, held at 600 and up", { timeout: 60_000 }, async (t) => {
  // The exact source, range and weight the add-on ships.
  const source = /const DIGIT_SOURCE = '([^']+)';/.exec(JS)?.[1];
  const range = /const DIGIT_RANGE = "([^"]+)";/.exec(JS)?.[1];
  const weight = /const DIGIT_WEIGHT = "([^"]+)";/.exec(JS)?.[1];
  assert.deepEqual([source, range, weight], ['local("System Font Regular")', "U+30-39", "600 1000"]);
  assert.ok(fs.existsSync(CHROME), `headless Chrome missing: ${CHROME}`);
  fs.mkdirSync(path.join(OUT_ROOT, "tmp"), { recursive: true });
  const profile = fs.mkdtempSync(path.join(OUT_ROOT, "tmp", "chprof-"));
  const chrome = spawn(CHROME, ["--headless", "--disable-gpu", `--user-data-dir=${profile}`, "--remote-debugging-port=0", "about:blank"], { stdio: "ignore" });
  let ws;
  t.after(() => { try { ws?.close(); } catch {} chrome.kill("SIGKILL"); fs.rmSync(profile, { recursive: true, force: true }); });
  let url = "";
  for (let i = 0; i < 150 && !url; i++) {
    await new Promise((r) => setTimeout(r, 100));
    try { const [port] = fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n"); url = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((x) => x.type === "page")?.webSocketDebuggerUrl ?? ""; } catch {}
  }
  assert.ok(url, "headless debugger did not start");
  ws = new WebSocket(url);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  let id = 0;
  const pending = new Map();
  ws.addEventListener("message", (e) => { const m = JSON.parse(e.data); if (m.id) { pending.get(m.id)?.(m); pending.delete(m.id); } });
  const ev = (expression) => new Promise((resolve) => { const n = ++id; pending.set(n, (m) => resolve(m.result?.result?.value ?? { error: JSON.stringify(m.result?.exceptionDetails ?? m.error) })); ws.send(JSON.stringify({ id: n, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } })); });
  const r = await ev(`(async () => {
    const face = new FontFace("Digit Check", ${JSON.stringify(source)}, { unicodeRange: ${JSON.stringify(range)}, weight: ${JSON.stringify(weight)} });
    try { await face.load(); } catch (e) { return { loaded: false, why: String(e && e.name) }; }
    document.fonts.add(face);
    const c = document.createElement("canvas").getContext("2d"), w = (font) => { c.font = font; return c.measureText("0123456789").width; };
    return { loaded: true, at400: w('400 40px "Digit Check", monospace'), at800: w('800 40px "Digit Check", monospace'),
      sys400: w("400 40px BlinkMacSystemFont"), sys600: w("600 40px BlinkMacSystemFont"), sys800: w("800 40px BlinkMacSystemFont"), mono: w("400 40px monospace") };
  })()`);
  assert.equal(r.loaded, true, `macOS or Chromium no longer resolves ${source} (${r.why}): Bold-group digits now fall back to T3's regular-weight digits. Find the system font's new local() name (see the build notes in docs/DECISIONS.md, 4 Dec 2026) and update DIGIT_SOURCE in public/extras.js.`);
  assert.ok(Math.abs(r.at400 - r.sys600) < 0.05, `digits at text weight 400 should match T3's system font at 600: ${r.at400} vs ${r.sys600}`);
  assert.ok(Math.abs(r.at800 - r.sys800) < 0.05, `digits at text weight 800 should match T3's system font at 800: ${r.at800} vs ${r.sys800}`);
  assert.ok(Math.abs(r.sys600 - r.sys400) > 0.5 && Math.abs(r.at400 - r.mono) > 0.5, "the measurement can tell the weights and a missing font apart");
});
