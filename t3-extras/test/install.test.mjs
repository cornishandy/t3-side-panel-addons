// Installs only under T3X_EXTRAS_INSTALL_ROOT. No launchd, no port 8793, no font download.
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { payloadVersion, signedBytes } from "../payload.mjs";

const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "t3x-extras-install-"));
process.on("exit", () => fs.rmSync(scratch, { recursive: true, force: true }));

function run(root, extra = {}, checkout = src) {
  return spawnSync("/bin/bash", [path.join(checkout, "install.sh")], {
    encoding: "utf8",
    timeout: 60000,
    env: { ...process.env, HOME: root, T3X_EXTRAS_INSTALL_ROOT: root, T3X_NODE: process.execPath, ...extra },
  });
}

test("a test-root install signs the served files and keeps the given node path", () => {
  const root = fs.mkdtempSync(path.join(scratch, "ok-"));
  const link = path.join(root, ".nvm", "node");
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.symlinkSync(fs.realpathSync(process.execPath), link);
  const result = run(root, { T3X_NODE: link });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Installed under the test root/);
  assert.match(result.stderr, /version manager/);
  assert.doesNotMatch(result.stdout + result.stderr, /Loaded com\.cornishandy\.t3-extras on/);
  const home = path.join(root, ".local/share/t3-extras");
  assert.equal(fs.statSync(home).mode & 0o777, 0o700);
  assert.equal(fs.statSync(path.join(home, "signing-key.pem")).mode & 0o777, 0o600);
  assert.equal(fs.lstatSync(path.join(home, "signing-key.pem")).isSymbolicLink(), false);
  const spki = JSON.parse(fs.readFileSync(path.join(home, "loader-key.json"), "utf8")).spki;
  const js = fs.readFileSync(path.join(home, "public/extras.js"));
  const css = fs.readFileSync(path.join(home, "public/extras.css"));
  const version = payloadVersion(js, css);
  const sig = fs.readFileSync(path.join(home, "public/extras.sig"), "utf8").trim();
  const key = crypto.createPrivateKey(fs.readFileSync(path.join(home, "signing-key.pem"), "utf8"));
  assert.equal(crypto.verify("sha256", signedBytes(version, css, js), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(sig, "base64")), true);
  assert.equal(crypto.createPublicKey(key).export({ type: "spki", format: "der" }).toString("base64"), spki);
  const plist = JSON.parse(spawnSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", path.join(root, "Library/LaunchAgents/com.cornishandy.t3-extras.plist")], { encoding: "utf8" }).stdout);
  assert.equal(plist.ProgramArguments[0], link);
  assert.equal(plist.EnvironmentVariables.PATH.split(":")[0], path.dirname(link));
  assert.equal(fs.existsSync(path.join(home, "public/grouping.js")), false);

  fs.rmSync(path.join(home, "loader-key.json"));
  const recovered = run(root, { T3X_NODE: link });
  assert.equal(recovered.status, 0, recovered.stderr);
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, "loader-key.json"), "utf8")).spki, spki);

  const pem = fs.readFileSync(path.join(home, "signing-key.pem"));
  fs.writeFileSync(path.join(home, "loader-key.json"), `${JSON.stringify({ spki: "AAAA" })}\n`, { mode: 0o600 });
  const refused = run(root, { T3X_NODE: link });
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /do not match/);
  assert.equal(fs.readFileSync(path.join(home, "signing-key.pem")).equals(pem), true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, "loader-key.json"), "utf8")).spki, "AAAA");
});

test("refuses to silently downgrade a newer fonts.json listVersion unless T3X_ALLOW_DOWNGRADE=1", () => {
  const root = fs.mkdtempSync(path.join(scratch, "downgrade-"));
  const home = path.join(root, ".local/share/t3-extras");
  fs.mkdirSync(path.join(home, "fonts"), { recursive: true });
  const higher = { listVersion: Number(manifest.listVersion || 0) + 1, files: [], families: [] };
  fs.writeFileSync(path.join(home, "fonts.json"), `${JSON.stringify(higher)}\n`);
  fs.writeFileSync(path.join(home, "fonts", "newer-font.woff2"), "keep");
  const blocked = run(root);
  assert.notEqual(blocked.status, 0);
  assert.match(blocked.stderr, /downgrade/);
  assert.equal(fs.existsSync(path.join(home, "fonts", "newer-font.woff2")), true, "blocked install leaves existing font files untouched");
  const forced = run(root, { T3X_ALLOW_DOWNGRADE: "1" });
  assert.equal(forced.status, 0, forced.stderr);
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, "fonts.json"), "utf8")).listVersion, manifest.listVersion);
});

test("refuses the pre-6171 footer lookup before replacing a working signed bundle", () => {
  const root = fs.mkdtempSync(path.join(scratch, "footer-"));
  const first = run(root);
  assert.equal(first.status, 0, first.stderr);
  const live = path.join(root, ".local/share/t3-extras/public");
  const bundle = () => ["extras.js", "extras.css", "extras.sig"].map(name => fs.readFileSync(path.join(live, name)));
  const before = bundle();
  const stale = path.join(root, "stale");
  fs.cpSync(src, stale, { recursive: true, filter: file => !["test", "tools"].includes(path.basename(file)) });
  const file = path.join(stale, "public/extras.js");
  const old = `find: () => single('[data-slot="sidebar-footer"] > ul[data-slot="sidebar-menu"]')`;
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("find: () => single(FOOTER_MENU)", old));
  const blocked = run(root, {}, stale);
  assert.notEqual(blocked.status, 0);
  assert.match(blocked.stderr, /Add-ons button/);
  assert.deepEqual(bundle(), before);
});

// Install rehearsal for list 5 (6 Dec 2026): an EMPTY test root and a populated T3X_FONTS_DIR (plain test mode skips
// the font copy, so it would prove nothing). After install.sh's own cleanup step, every installed font and licence
// is exactly fonts.json's list, each matching its sha256, every Google family resolves its font and licence, and
// the twelve new list-5 cuts load in T3's headless Chromium from the rehearsal root. Never touches the live install.
const fontsDir = process.env.T3X_FONTS_DIR;
const manifest = JSON.parse(fs.readFileSync(path.join(src, "fonts.json"), "utf8"));
const complete = Boolean(fontsDir) && manifest.files.every((f) => fs.existsSync(path.join(fontsDir, f.file)));
const sha = (p) => crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");

test("rehearsal: an empty root with the pinned files installs exactly fonts.json's fonts and licences, and the list-5 cuts load", { timeout: 120_000, skip: !complete && "set T3X_FONTS_DIR to a folder holding every pinned file" }, async (t) => {
  const root = fs.mkdtempSync(path.join(scratch, "rehearsal-"));
  assert.deepEqual(fs.readdirSync(root), [], "an empty install root");
  const first = run(root, { T3X_FONTS_DIR: fontsDir });
  assert.equal(first.status, 0, first.stderr);
  const home = path.join(root, ".local/share/t3-extras");
  const installed = () => fs.readdirSync(path.join(home, "fonts")).sort();
  const check = () => {
    assert.deepEqual(installed(), manifest.files.map((f) => f.file).sort(), "exactly the manifest's files");
    for (const f of manifest.files) assert.equal(sha(path.join(home, "fonts", f.file)), f.sha256, f.file);
    for (const fam of manifest.families.filter((x) => x.source === "google")) {
      assert.ok(fs.existsSync(path.join(home, "fonts", fam.file)), `${fam.name}: font`);
      assert.ok(fs.existsSync(path.join(home, "fonts", fam.licence)), `${fam.name}: licence`);
    }
  };
  check();
  assert.equal(installed().length, 154);
  assert.equal(fs.readFileSync(path.join(home, "fonts.json"), "utf8"), fs.readFileSync(path.join(src, "fonts.json"), "utf8"));
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, "font-about.json"), "utf8")).listVersion, manifest.listVersion);
  assert.equal(fs.readFileSync(path.join(home, "font-about.json"), "utf8"), fs.readFileSync(path.join(src, "font-about.json"), "utf8"), "the repo's About records, byte for byte");
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(home, "font-about.json"), "utf8")).records).sort(), manifest.families.map((f) => f.name).sort(), "a record for each of the 83 families");
  // A second run with a stray file: install.sh's cleanup removes it and keeps every pinned file.
  fs.writeFileSync(path.join(home, "fonts", "stray-latin-400.woff2"), "x");
  const second = run(root, { T3X_FONTS_DIR: fontsDir });
  assert.equal(second.status, 0, second.stderr);
  check();

  // The twelve new cuts, loaded from the rehearsal root in T3's headless Chromium.
  const added = manifest.families.filter((f) => f.newIn === 5);
  assert.equal(added.length, 12);
  const versions = fs.readdirSync(path.join(os.homedir(), ".t3/tools/chrome-headless-shell/mac-arm64")).filter((v) => /^\d+(\.\d+)+$/.test(v)).sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
  const chromeBin = path.join(os.homedir(), ".t3/tools/chrome-headless-shell/mac-arm64", versions[0], "chrome-headless-shell");
  const { SAMPLE } = await import("../tools/fonts.mjs"); // the board's sentence
  const http = await import("node:http");
  const { spawn } = await import("node:child_process");
  const srv = http.createServer((req, res) => {
    const name = decodeURIComponent(new URL(req.url, "http://x").pathname.slice(1));
    const file = path.join(home, "fonts", path.basename(name));
    if (name && fs.existsSync(file)) { res.writeHead(200, { "Content-Type": "font/woff2" }); return res.end(fs.readFileSync(file)); }
    res.writeHead(200, { "Content-Type": "text/html" }); res.end("<!doctype html><title>rehearsal</title>");
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const profile = fs.mkdtempSync(path.join(scratch, "chprof-"));
  const chrome = spawn(chromeBin, ["--headless", "--disable-gpu", `--user-data-dir=${profile}`, "--remote-debugging-port=0", "about:blank"], { stdio: "ignore" });
  let ws;
  t.after(() => { try { ws?.close(); } catch {} chrome.kill("SIGKILL"); srv.close(); });
  let wsUrl = "";
  for (let i = 0; i < 150 && !wsUrl; i++) {
    await new Promise((r) => setTimeout(r, 100));
    try { const [port] = fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n"); wsUrl = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((x) => x.type === "page")?.webSocketDebuggerUrl ?? ""; } catch {}
  }
  ws = new WebSocket(wsUrl);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  let id = 0;
  const pending = new Map();
  ws.addEventListener("message", (e) => { const m = JSON.parse(e.data); if (m.id) { pending.get(m.id)?.(m); pending.delete(m.id); } });
  const send = (method, params = {}) => new Promise((resolve) => { const n = ++id; pending.set(n, resolve); ws.send(JSON.stringify({ id: n, method, params })); });
  await send("Page.navigate", { url: `http://127.0.0.1:${srv.address().port}/` });
  await new Promise((r) => setTimeout(r, 300));
  const m = await send("Runtime.evaluate", { awaitPromise: true, returnByValue: true, expression: `(async () => {
    const out = {}, c = document.createElement("canvas").getContext("2d"), S = ${JSON.stringify(SAMPLE)};
    c.font = "40px monospace"; const mono = c.measureText(S).width;
    for (const [name, file] of ${JSON.stringify(added.map((f) => [f.name, f.file]))}) {
      const buf = await (await fetch("/" + encodeURIComponent(file))).arrayBuffer();
      const face = new FontFace("R " + name, buf);
      try { await face.load(); } catch (e) { out[name] = { status: "error " + e.name }; continue; }
      document.fonts.add(face);
      c.font = '40px "R ' + name + '", monospace';
      out[name] = { status: face.status, width: c.measureText(S).width, mono };
    }
    return out; })()` });
  const res = m.result.result.value;
  for (const f of added) {
    assert.equal(res[f.name].status, "loaded", f.name);
    assert.ok(Math.abs(res[f.name].width - res[f.name].mono) > 1, `${f.name} draws in its own face`);
    assert.ok(Math.abs(res[f.name].width - f.width) < 1.5, `${f.name}: ${res[f.name].width} at 40 px, the board measured ${f.width}`);
  }
  if (process.env.T3X_REHEARSAL_REPORT) {
    const files = installed().map((f) => ({ file: f, sha256: sha(path.join(home, "fonts", f)), matches: manifest.files.find((x) => x.file === f)?.sha256 === sha(path.join(home, "fonts", f)) }));
    fs.writeFileSync(process.env.T3X_REHEARSAL_REPORT, `${JSON.stringify({ root: "an empty mkdtemp folder (removed after the run)", installedFonts: files.length, allMatch: files.every((x) => x.matches), strayRemoved: !installed().includes("stray-latin-400.woff2"), addedCuts: res, files }, null, 1)}\n`);
  }
});
