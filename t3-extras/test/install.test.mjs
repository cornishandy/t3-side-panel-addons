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

function run(root, extra = {}, checkout = src, args = []) {
  return spawnSync("/bin/bash", [path.join(checkout, "install.sh"), ...args], {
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
  assert.doesNotMatch(result.stdout + result.stderr, /App Management/, "only the keeper needs App Management");
  assert.doesNotMatch(result.stdout + result.stderr, /Loaded com\.cornishandy\.t3-extras on/);
  const home = path.join(root, ".local/share/t3-extras");
  assert.equal(fs.statSync(home).mode & 0o777, 0o700);
  assert.equal(fs.existsSync(path.join(home, "sql-worker-host.mjs")), true);
  for (const retired of ["grouping.mjs", "grouping-core.mjs", "grouping-sql-worker.mjs"]) {
    assert.equal(fs.existsSync(path.join(home, retired)), false, `${retired} is retired`);
  }
  assert.deepEqual(fs.readdirSync(path.join(home, "public")).filter((n) => n.startsWith(".stage-")), []);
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
  const pubBefore = ["extras.js", "extras.css", "extras.sig"].map((n) => fs.readFileSync(path.join(home, "public", n)));
  fs.writeFileSync(path.join(home, "loader-key.json"), `${JSON.stringify({ spki: "AAAA" })}\n`, { mode: 0o600 });
  const refused = run(root, { T3X_NODE: link });
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /do not match/);
  assert.equal(fs.readFileSync(path.join(home, "signing-key.pem")).equals(pem), true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, "loader-key.json"), "utf8")).spki, "AAAA");
  assert.deepEqual(["extras.js", "extras.css", "extras.sig"].map((n) => fs.readFileSync(path.join(home, "public", n))), pubBefore, "failed sign leaves live public bundle untouched");
  assert.deepEqual(fs.readdirSync(path.join(home, "public")).filter((n) => n.startsWith(".stage-")), []);
});

test("removes retired grouping modules, skips restart on public-only edits, replaces server.log symlinks, and --uninstall cleans up", () => {
  const root = fs.mkdtempSync(path.join(scratch, "smart-"));
  const checkout = path.join(root, "src-copy");
  fs.cpSync(src, checkout, { recursive: true, filter: (file) => !["test", "tools", "task-output"].includes(path.basename(file)) });
  const home = path.join(root, ".local/share/t3-extras");
  const plist = path.join(root, "Library/LaunchAgents/com.cornishandy.t3-extras.plist");
  const restartLog = path.join(root, "restarts.log");
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, "grouping.mjs"), "// old\n");
  const target = path.join(root, "symlink-target.txt");
  fs.writeFileSync(target, "keep\n", { mode: 0o644 });
  fs.symlinkSync(target, path.join(home, "server.log"));

  const first = run(root, { T3X_EXTRAS_RESTART_LOG: restartLog }, checkout);
  assert.equal(first.status, 0, first.stderr);
  assert.equal(fs.existsSync(path.join(home, "grouping.mjs")), false, "retired grouping.mjs deleted on upgrade");
  assert.equal(fs.lstatSync(path.join(home, "server.log")).isSymbolicLink(), false);
  assert.equal(fs.lstatSync(path.join(home, "server.log")).mode & 0o777, 0o600);
  assert.equal(fs.readFileSync(target, "utf8"), "keep\n");

  // Public-only change should not trigger a LaunchAgent restart.
  fs.appendFileSync(path.join(checkout, "public/extras.css"), "\n/* harmless test comment */\n");
  const pubOnly = run(root, { T3X_EXTRAS_RESTART_LOG: restartLog }, checkout);
  assert.equal(pubOnly.status, 0, pubOnly.stderr);

  // Backend .mjs change should trigger a restart.
  fs.appendFileSync(path.join(checkout, "lib.mjs"), "\n// harmless backend change\n");
  const backend = run(root, { T3X_EXTRAS_RESTART_LOG: restartLog }, checkout);
  assert.equal(backend.status, 0, backend.stderr);

  assert.deepEqual(fs.readFileSync(restartLog, "utf8").trim().split("\n"), ["restart", "hot-reload", "restart"]);

  // Verify immutable release dir + active.json pointer exist and match signed bundle.
  const active = JSON.parse(fs.readFileSync(path.join(home, "public/active.json"), "utf8"));
  assert.match(active.dir, /^releases\/[a-f0-9]+-[a-f0-9]{8}$/);
  for (const name of ["extras.js", "extras.css", "extras.sig"]) {
    assert.equal(
      fs.readFileSync(path.join(home, "public", active.dir, name)).equals(fs.readFileSync(path.join(home, "public", name))),
      true,
      `active release ${name} matches top-level mirror`,
    );
  }

  // Interrupted install after backend copy leaves .restart-needed so the retry forces restart, not hot-reload.
  const savedLoaderKey = fs.readFileSync(path.join(home, "loader-key.json"));
  fs.appendFileSync(path.join(checkout, "lib.mjs"), "\n// backend change before failed sign\n");
  fs.writeFileSync(path.join(home, "loader-key.json"), `${JSON.stringify({ spki: "BROKEN" })}\n`, { mode: 0o600 });
  const failedAfterCopy = run(root, { T3X_EXTRAS_RESTART_LOG: restartLog }, checkout);
  assert.notEqual(failedAfterCopy.status, 0);
  assert.equal(fs.existsSync(path.join(home, ".restart-needed")), true, ".restart-needed persists when signing fails after backend copy");
  fs.writeFileSync(path.join(home, "loader-key.json"), savedLoaderKey, { mode: 0o600 });
  const retry = run(root, { T3X_EXTRAS_RESTART_LOG: restartLog }, checkout);
  assert.equal(retry.status, 0, retry.stderr);
  assert.equal(fs.existsSync(path.join(home, ".restart-needed")), false, ".restart-needed cleared after successful retry");
  assert.deepEqual(fs.readFileSync(restartLog, "utf8").trim().split("\n"), ["restart", "hot-reload", "restart", "restart"]);

  // Post-flip top-level mirror failure (e.g. EISDIR/ENOSPC on public/extras.css after active.json flips)
  // must preserve the published immutable release so the signed bundle never tears!
  fs.appendFileSync(path.join(checkout, "public/extras.js"), "\n/* v-mirror-fail */\n");
  fs.rmSync(path.join(home, "public/extras.css"), { force: true });
  fs.mkdirSync(path.join(home, "public/extras.css"));
  const mirrorFail = run(root, { T3X_EXTRAS_RESTART_LOG: restartLog }, checkout);
  assert.notEqual(mirrorFail.status, 0, "mirror write failure exits non-zero");
  const activeAfterFail = JSON.parse(fs.readFileSync(path.join(home, "public/active.json"), "utf8"));
  const relPath = path.join(home, "public", activeAfterFail.dir);
  assert.equal(fs.existsSync(relPath), true, "published immutable release preserved after post-flip mirror error");
  const relJs = fs.readFileSync(path.join(relPath, "extras.js"));
  const relCss = fs.readFileSync(path.join(relPath, "extras.css"));
  const relSig = fs.readFileSync(path.join(relPath, "extras.sig"), "utf8").trim();
  const relVer = payloadVersion(relJs, relCss);
  const relKey = crypto.createPrivateKey(fs.readFileSync(path.join(home, "signing-key.pem"), "utf8"));
  assert.equal(relVer, activeAfterFail.version);
  assert.equal(relJs.toString("utf8").includes("/* v-mirror-fail */"), true);
  assert.equal(crypto.verify("sha256", signedBytes(relVer, relCss, relJs), { key: relKey, dsaEncoding: "ieee-p1363" }, Buffer.from(relSig, "base64")), true, "active release signature remains 100% valid despite failed top-level mirror");
  fs.rmSync(path.join(home, "public/extras.css"), { recursive: true, force: true });

  const removed = run(root, {}, checkout, ["--uninstall"]);
  assert.equal(removed.status, 0, removed.stderr);
  assert.equal(fs.existsSync(home), false);
  assert.equal(fs.existsSync(plist), false);
});

test("Node font verifier checks sha256, rejects mismatches, and prunes stray files", () => {
  const root = fs.mkdtempSync(path.join(scratch, "fonts-node-"));
  const checkout = path.join(root, "src-copy");
  fs.cpSync(src, checkout, { recursive: true, filter: (file) => !["test", "tools", "task-output"].includes(path.basename(file)) });
  const localFonts = path.join(root, "local-fonts");
  fs.mkdirSync(localFonts, { recursive: true });
  const aBytes = Buffer.from("fake-woff2-a");
  const bBytes = Buffer.from("fake-license-b");
  fs.writeFileSync(path.join(localFonts, "a-latin-400.woff2"), aBytes);
  fs.writeFileSync(path.join(localFonts, "LICENSE-a.txt"), bBytes);
  const miniManifest = {
    listVersion: 99,
    files: [
      { file: "a-latin-400.woff2", url: "https://example.invalid/a.woff2", sha256: sha(path.join(localFonts, "a-latin-400.woff2")) },
      { file: "LICENSE-a.txt", url: "https://example.invalid/LICENSE-a.txt", sha256: sha(path.join(localFonts, "LICENSE-a.txt")) },
    ],
    families: [],
  };
  fs.writeFileSync(path.join(checkout, "fonts.json"), `${JSON.stringify(miniManifest)}\n`);
  const home = path.join(root, ".local/share/t3-extras");
  fs.mkdirSync(path.join(home, "fonts"), { recursive: true });
  fs.writeFileSync(path.join(home, "fonts", "stray.woff2"), "delete-me");

  const ok = run(root, { T3X_FONTS_DIR: localFonts }, checkout);
  assert.equal(ok.status, 0, ok.stderr);
  assert.deepEqual(fs.readdirSync(path.join(home, "fonts")).sort(), ["LICENSE-a.txt", "a-latin-400.woff2"]);
  assert.equal(fs.lstatSync(path.join(home, "fonts", "a-latin-400.woff2")).mode & 0o777, 0o600);

  // Tamper with installed file + bad source sha256 -> refuses install.
  fs.writeFileSync(path.join(home, "fonts", "a-latin-400.woff2"), "corrupt");
  fs.writeFileSync(path.join(localFonts, "a-latin-400.woff2"), "wrong-bytes");
  const bad = run(root, { T3X_FONTS_DIR: localFonts }, checkout);
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /sha256 mismatch/);
});

test("tools/fonts.mjs helpers: numeric Chrome version sort skips .DS_Store and font fallback checks T3X_FONTS_DIR", async () => {
  const { newestChromeVersion, resolveFontFile } = await import("../tools/fonts.mjs");
  assert.equal(newestChromeVersion([".DS_Store", "99.0.4844.51", "141.0.7390.54", "140.0.1", "notes"]), "141.0.7390.54");
  assert.equal(newestChromeVersion([".DS_Store"]), null);
  const d1 = fs.mkdtempSync(path.join(scratch, "f1-"));
  const d2 = fs.mkdtempSync(path.join(scratch, "f2-"));
  const fakeHome = fs.mkdtempSync(path.join(scratch, "fhome-"));
  const d3 = path.join(fakeHome, ".local/share/t3-extras/fonts");
  fs.mkdirSync(d3, { recursive: true });
  fs.writeFileSync(path.join(d1, "only-dl.woff2"), "1");
  fs.writeFileSync(path.join(d2, "from-env.woff2"), "2");
  fs.writeFileSync(path.join(d3, "from-home.woff2"), "3");
  assert.equal(resolveFontFile("only-dl.woff2", d1, { envDir: d2, homeDir: fakeHome }), path.join(d1, "only-dl.woff2"));
  assert.equal(resolveFontFile("from-env.woff2", d1, { envDir: d2, homeDir: fakeHome }), path.join(d2, "from-env.woff2"));
  assert.equal(resolveFontFile("from-home.woff2", d1, { envDir: d2, homeDir: fakeHome }), path.join(d3, "from-home.woff2"));
  assert.throws(() => resolveFontFile("missing.woff2", d1, { envDir: d2, homeDir: fakeHome }), /missing font file/);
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
