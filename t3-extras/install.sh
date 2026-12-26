#!/bin/bash
# Installs (or updates) the T3 add-ons service:
#   ~/.local/share/t3-extras/ (server.mjs, lib.mjs, history.mjs, sql-worker-host.mjs, burn*.mjs, needs*.mjs, settle*.mjs, thread-times*.mjs, payload.mjs, private-file.mjs, fonts.json, font-about.json, public/, fonts/)
#   (the service keeps its usage history there too: usage-history.jsonl, bounded)
#   ~/Library/LaunchAgents/com.cornishandy.t3-extras.plist  (always on, 127.0.0.1:8793 only)
# Fonts (78 Google fonts + 76 licences: two Bold cuts share their family's) are downloaded once from the pinned URLs in
# fonts.json and must match their sha256. The installer also creates an ECDSA P-256 key and the page token
# (signing-key.pem, loader-key.json) and signs public/extras.sig. The private key stays here; the keeper
# puts the public key and the token in T3's page.
# The loader inside T3 comes from the sidebar keeper (unit "extras"); install this first.
# Usage: install.sh            install or update
#        install.sh --uninstall
#
# Tests set T3X_EXTRAS_INSTALL_ROOT so nothing here touches the real home, launchd, or port 8793.
# T3X_FONTS_DIR, when set, is a local directory of the pinned font files (no network).
# T3X_NODE, when set, is the node binary to use (absolute path, not resolved).
set -euo pipefail

SRC="$(cd "$(dirname "$0")" && pwd)"
LABEL="com.cornishandy.t3-extras"
DOMAIN="gui/$(id -u)"
PORT=8793

if [[ -n "${T3X_EXTRAS_INSTALL_ROOT:-}" ]]; then
  ROOT="$T3X_EXTRAS_INSTALL_ROOT"
  HOME_DIR="$ROOT/.local/share/t3-extras"
  LAUNCH_DIR="$ROOT/Library/LaunchAgents"
  TESTING=1
else
  ROOT=""
  HOME_DIR="$HOME/.local/share/t3-extras"
  LAUNCH_DIR="$HOME/Library/LaunchAgents"
  TESTING=0
fi
PLIST="$LAUNCH_DIR/$LABEL.plist"

discover_node() {
  local c
  if [[ -n "${T3X_NODE:-}" ]]; then
    printf '%s\n' "$T3X_NODE"
    return
  fi
  c="$(command -v node 2>/dev/null || true)"
  if [[ -n "$c" && "$c" == /* ]]; then
    printf '%s\n' "$c"
    return
  fi
  for c in /opt/homebrew/bin/node /usr/local/bin/node; do
    if [[ -x "$c" ]]; then
      printf '%s\n' "$c"
      return
    fi
  done
  return 1
}

warn_version_manager() {
  case "$1" in
    */.nvm/*|*/.volta/*|*/.asdf/*|*/.fnm/*|*/fnm/node-versions/*)
      echo "warning: node is managed by a version manager and can move; the LaunchAgent is tied to this exact path: $1" >&2
      ;;
  esac
}

if [[ "${1:-}" == "--uninstall" ]]; then
  if [[ "$TESTING" == "0" ]]; then
    launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
  fi
  rm -f "$PLIST"
  rm -rf "$HOME_DIR"
  echo "Removed the add-ons service and $HOME_DIR. T3 now shows nothing extra after Shift-Cmd-R."
  echo "To also take the loader out of T3: node ~/.local/share/t3-sidebar-keeper/keeper.mjs --disable extras"
  exit 0
fi

if ! NODE="$(discover_node)"; then
  echo "need Node 22.16+ or 24+ (set T3X_NODE, or install node on PATH, or use Homebrew)" >&2
  exit 1
fi

for v in "$HOME" "$NODE" "${T3X_EXTRAS_INSTALL_ROOT:-}" "${T3X_FONTS_DIR:-}"; do
  if [[ -n "$v" && "$v" == *[\&\<\>\"\']* ]]; then echo "path needs XML escaping, refusing: $v" >&2; exit 1; fi
done
if [[ "$NODE" != /* || ! -x "$NODE" ]]; then
  echo "node must be an absolute executable path: $NODE" >&2
  exit 1
fi
if ! "$NODE" "$SRC/node-probe.mjs"; then
  echo "need Node 22.16+ or 24+ that can open sqlite, at $NODE" >&2
  exit 1
fi
warn_version_manager "$NODE"
if [[ "$(uname -m)" != "arm64" ]]; then
  echo "Apple silicon (arm64) only" >&2
  exit 1
fi

NODE_BIN_DIR="$(dirname "$NODE")"
if [[ "$NODE_BIN_DIR" == "/usr/bin" || "$NODE_BIN_DIR" == "/bin" ]]; then
  NODE_PATH_ENV="/usr/bin:/bin:/usr/sbin:/sbin"
else
  NODE_PATH_ENV="$NODE_BIN_DIR:/usr/bin:/bin:/usr/sbin:/sbin"
fi

if [[ -z "${T3X_ALLOW_DOWNGRADE:-}" && -d "$HOME_DIR" ]]; then
  "$NODE" -e '
    const fs = require("node:fs"), path = require("node:path");
    const [homeDir, srcDir] = process.argv.slice(1);
    const reasons = [];
    // A parallel sidebar change once restored this pre-6171 lookup despite matching
    // every module and font version. Catch that exact regression before writing files.
    const js = fs.readFileSync(path.join(srcDir, "public/extras.js"), "utf8");
    if (js.includes(`[data-slot="sidebar-footer"] > ul[data-slot="sidebar-menu"]`)) {
      reasons.push("the old direct-child lookup hides the Add-ons button on wrapped sidebar footers");
    }
    try {
      const live = JSON.parse(fs.readFileSync(path.join(homeDir, "fonts.json"), "utf8"));
      const src = JSON.parse(fs.readFileSync(path.join(srcDir, "fonts.json"), "utf8"));
      const lv = Number(live?.listVersion || 0), sv = Number(src?.listVersion || 0);
      if (lv > sv) reasons.push(`fonts.json listVersion ${sv} < live ${lv}`);
    } catch {}
    if (fs.existsSync(path.join(homeDir, "needs.mjs")) && !fs.existsSync(path.join(srcDir, "needs.mjs"))) {
      reasons.push("needs.mjs is installed live but absent from this checkout");
    }
    if (fs.existsSync(path.join(homeDir, "settle.mjs")) && !fs.existsSync(path.join(srcDir, "settle.mjs"))) {
      reasons.push("settle.mjs is installed live but absent from this checkout");
    }
    if (fs.existsSync(path.join(homeDir, "thread-times.mjs")) && !fs.existsSync(path.join(srcDir, "thread-times.mjs"))) {
      reasons.push("thread-times.mjs is installed live but absent from this checkout");
    }
    if (reasons.length) {
      console.error(`refused: this checkout would downgrade the live install (${reasons.join("; ")}). Install from the active live add-ons branch or set T3X_ALLOW_DOWNGRADE=1.`);
      process.exit(1);
    }
  ' "$HOME_DIR" "$SRC"
fi

BACKEND_MJS=(
  server.mjs lib.mjs history.mjs sql-worker-host.mjs
  burn.mjs burn-core.mjs burn-sql-worker.mjs
  needs.mjs needs-core.mjs needs-sql-worker.mjs
  settle.mjs settle-core.mjs settle-sql-worker.mjs
  thread-times.mjs thread-times-sql-worker.mjs
  payload.mjs private-file.mjs
)

# Preflight syntax check on every shipped JS file before modifying the install directory.
for f in "${BACKEND_MJS[@]}"; do
  "$NODE" --check "$SRC/$f"
done
"$NODE" --check "$SRC/public/extras.js"

mkdir -p "$HOME_DIR/public" "$HOME_DIR/fonts" "$LAUNCH_DIR"
chmod 700 "$HOME_DIR"

TMP="$(mktemp -d "${TMPDIR:-/tmp}/t3x-install.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT

# Fonts: verify existing sha256 hashes in one Node process, fetch/copy only missing or mismatched
# pinned files, verify sha256 before atomic install, and prune any stray files in fonts/.
if [[ "$TESTING" == "1" && -z "${T3X_FONTS_DIR:-}" ]]; then
  echo "test install: skipping font download (set T3X_FONTS_DIR to supply the pinned files)" >&2
fi
"$NODE" - "$SRC/fonts.json" "$HOME_DIR/fonts" "${T3X_FONTS_DIR:-}" "$TESTING" <<'NODE'
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const [manifestPath, destDir, localDir, testingFlag] = process.argv.slice(2);
const skipFetch = testingFlag === "1" && !localDir;
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");
const keep = new Set();

async function syncFonts() {
  const missing = [];
  for (const entry of manifest.files) {
    if (!/^[A-Za-z0-9._-]+$/.test(entry.file)) {
      throw new Error(`bad font file name: ${entry.file}`);
    }
    keep.add(entry.file);
    if (skipFetch) continue;
    const dest = path.join(destDir, entry.file);
    let matched = false;
    try {
      const st = fs.lstatSync(dest);
      if (st.isFile() && !st.isSymbolicLink() && sha256(fs.readFileSync(dest)) === entry.sha256) {
        matched = true;
      }
    } catch {}
    if (!matched) missing.push(entry);
  }

  if (!skipFetch && missing.length) {
    let idx = 0;
    const concurrency = localDir ? 1 : Math.min(6, missing.length);
    const worker = async () => {
      while (idx < missing.length) {
        const { file, url, sha256: want } = missing[idx++];
        let buf;
        if (localDir) {
          const src = path.join(localDir, file);
          if (!fs.existsSync(src)) throw new Error(`missing ${file} in T3X_FONTS_DIR`);
          buf = fs.readFileSync(src);
        } else {
          if (!/^https:\/\//.test(url)) throw new Error(`refusing non-https url for ${file}`);
          const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
          if (!res.ok) throw new Error(`fetch ${file} failed (${res.status})`);
          if (res.url && !/^https:\/\//.test(res.url)) throw new Error(`refusing non-https redirect for ${file}`);
          buf = Buffer.from(await res.arrayBuffer());
        }
        const got = sha256(buf);
        if (got !== want) throw new Error(`sha256 mismatch for ${file} (got ${got}); not installed`);
        const tmp = path.join(destDir, `.${file}.${process.pid}.tmp`);
        try {
          fs.writeFileSync(tmp, buf, { mode: 0o600 });
          fs.chmodSync(tmp, 0o600);
          fs.renameSync(tmp, path.join(destDir, file));
        } catch (err) {
          try { fs.rmSync(tmp, { force: true }); } catch {}
          throw err;
        }
      }
    };
    await Promise.all(Array.from({ length: concurrency }, worker));
  }

  for (const name of fs.readdirSync(destDir)) {
    if (!keep.has(name)) fs.rmSync(path.join(destDir, name), { force: true });
  }
}

syncFonts().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
NODE

RESTART_MARKER="$HOME_DIR/.restart-needed"
BACKEND_CHANGED=0
[[ -f "$RESTART_MARKER" ]] && BACKEND_CHANGED=1
mark_restart_needed() {
  BACKEND_CHANGED=1
  (umask 077; : > "$RESTART_MARKER")
}
install_tracked() {
  local src_file="$1" dest_file="$2"
  if [[ ! -f "$dest_file" ]] || ! cmp -s "$src_file" "$dest_file"; then
    mark_restart_needed
    install -m 600 "$src_file" "$dest_file"
  fi
}

for f in "${BACKEND_MJS[@]}" fonts.json; do
  install_tracked "$SRC/$f" "$HOME_DIR/$f"
done

# Retired grouping backend modules (removed in favor of thread-times /grouping shim).
for retired in grouping.mjs grouping-core.mjs grouping-sql-worker.mjs; do
  if [[ -e "$HOME_DIR/$retired" ]]; then
    mark_restart_needed
    rm -f "$HOME_DIR/$retired"
  fi
done

# "About this font" records: installed when the repo has them (checked prose); without them, no cards.
if [[ -f "$SRC/font-about.json" ]]; then
  install_tracked "$SRC/font-about.json" "$HOME_DIR/font-about.json"
elif [[ -e "$HOME_DIR/font-about.json" ]]; then
  mark_restart_needed
  rm -f "$HOME_DIR/font-about.json"
fi

# Publish public/extras.{js,css,sig} into an immutable release dir and flip public/active.json
# in a single atomic rename so an interruption can never leave a torn signature.
LOADER_KEY_BEFORE=""
[[ -f "$HOME_DIR/loader-key.json" ]] && LOADER_KEY_BEFORE="$(cat "$HOME_DIR/loader-key.json" 2>/dev/null || true)"
SIGNED_VERSION="$("$NODE" --input-type=module - "$SRC" "$HOME_DIR" <<'NODE'
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const [srcDir, homeDir] = process.argv.slice(2);
const { ensureKey, signPayload } = await import(pathToFileURL(path.join(srcDir, "sign.mjs")).href);
const { payloadVersion } = await import(pathToFileURL(path.join(srcDir, "payload.mjs")).href);
const { writeAtomicPrivate } = await import(pathToFileURL(path.join(srcDir, "private-file.mjs")).href);

const pubDir = path.join(homeDir, "public");
const releasesDir = path.join(pubDir, "releases");
fs.mkdirSync(releasesDir, { recursive: true, mode: 0o700 });
const { privateKey } = ensureKey(homeDir);
const js = fs.readFileSync(path.join(srcDir, "public", "extras.js"));
const css = fs.readFileSync(path.join(srcDir, "public", "extras.css"));
const version = payloadVersion(js, css);
const sig = `${signPayload(privateKey, version, css, js)}\n`;
const relName = `${version}-${crypto.randomBytes(4).toString("hex")}`;
const relDir = path.join(releasesDir, relName);
fs.mkdirSync(relDir, { mode: 0o700 });

const writeSyncFile = (dest, data) => {
  const fd = fs.openSync(dest, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600);
  try {
    fs.writeFileSync(fd, data);
    fs.fchmodSync(fd, 0o600);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
};

let committed = false;
try {
  for (const [name, data] of [["extras.js", js], ["extras.css", css], ["extras.sig", sig]]) {
    writeSyncFile(path.join(relDir, name), data);
  }
  // Single atomic pointer flip: server.mjs reads immutable release dir from active.json.
  writeAtomicPrivate(path.join(pubDir, "active.json"), JSON.stringify({ version, dir: `releases/${relName}` }) + "\n");
  committed = true;
  // Keep top-level public/extras.{js,css,sig} mirrored for compatibility and test readers.
  for (const [name, data] of [["extras.js", js], ["extras.css", css], ["extras.sig", sig]]) {
    writeAtomicPrivate(path.join(pubDir, name), data);
  }
  // Prune older releases, keeping the active one plus one previous fallback.
  const entries = fs.readdirSync(releasesDir).filter((n) => n !== relName)
    .map((n) => ({ n, m: fs.statSync(path.join(releasesDir, n)).mtimeMs }))
    .sort((a, b) => b.m - a.m);
  for (const old of entries.slice(1)) {
    fs.rmSync(path.join(releasesDir, old.n), { recursive: true, force: true });
  }
  process.stdout.write(version);
} catch (error) {
  if (!committed) {
    try { fs.rmSync(relDir, { recursive: true, force: true }); } catch {}
  }
  console.error(error.message);
  process.exitCode = 1;
}
NODE
)"
echo "signed extras $SIGNED_VERSION"
LOADER_KEY_AFTER="$(cat "$HOME_DIR/loader-key.json" 2>/dev/null || true)"
if [[ "$LOADER_KEY_BEFORE" != "$LOADER_KEY_AFTER" ]]; then
  mark_restart_needed
fi

# The sidebar view chooser (Group / Sort / Native) is not installed (25 Oct 2026: native list only).
rm -f "$HOME_DIR/public/grouping.js" "$HOME_DIR/public/grouping.css"

cat > "$TMP/agent.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>$LABEL</string>
	<key>ProgramArguments</key>
	<array>
		<string>$NODE</string>
		<string>$HOME_DIR/server.mjs</string>
	</array>
	<key>EnvironmentVariables</key>
	<dict>
		<key>PATH</key>
		<string>$NODE_PATH_ENV</string>
		<key>NODE_OPTIONS</key>
		<string></string>
	</dict>
	<key>RunAtLoad</key>
	<true/>
	<key>KeepAlive</key>
	<true/>
	<key>ThrottleInterval</key>
	<integer>30</integer>
	<!-- No ProcessType Background / Nice: that throttling left node stuck in start-up for minutes. -->
	<key>StandardOutPath</key>
	<string>$HOME_DIR/server.log</string>
	<key>StandardErrorPath</key>
	<string>$HOME_DIR/server.log</string>
</dict>
</plist>
PLIST

plutil -lint "$TMP/agent.plist" >/dev/null
PLIST_CHANGED=0
if [[ ! -f "$PLIST" ]] || ! cmp -s "$TMP/agent.plist" "$PLIST"; then
  PLIST_CHANGED=1
  mark_restart_needed
  PLIST_TMP="${PLIST}.tmp.$$"
  cp "$TMP/agent.plist" "$PLIST_TMP"
  mv -f "$PLIST_TMP" "$PLIST"
fi

chmod 700 "$HOME_DIR"
# launchd opens server.log itself, so make it a regular 0600 file (never a symlink) first.
[[ -L "$HOME_DIR/server.log" ]] && rm -f "$HOME_DIR/server.log"
(umask 077; : >> "$HOME_DIR/server.log")
chmod 600 "$HOME_DIR/server.log"

NEEDS_RESTART=0
if [[ "$BACKEND_CHANGED" == "1" || "$PLIST_CHANGED" == "1" ]]; then
  NEEDS_RESTART=1
fi

if [[ "$TESTING" == "1" ]]; then
  if [[ -n "${T3X_EXTRAS_RESTART_LOG:-}" ]]; then
    if [[ "$NEEDS_RESTART" == "1" ]]; then printf 'restart\n' >> "$T3X_EXTRAS_RESTART_LOG"; else printf 'hot-reload\n' >> "$T3X_EXTRAS_RESTART_LOG"; fi
  fi
  rm -f "$RESTART_MARKER"
  echo "Installed under the test root (no launchd, no port $PORT). Node: $NODE"
  exit 0
fi

# When only public/ changed and the service is already listening, let server.mjs hot-reload (1 s)
# instead of bouncing the LaunchAgent.
if [[ "$NEEDS_RESTART" == "0" ]]; then
  if "$NODE" -e '
    const fs = require("node:fs");
    const [keyFile, port, want] = process.argv.slice(1);
    const { token } = JSON.parse(fs.readFileSync(keyFile, "utf8"));
    (async () => {
      for (let i = 0; i < 6; i++) {
        try {
          const r = await fetch(`http://127.0.0.1:${port}/version?k=${token}`, { signal: AbortSignal.timeout(1500) });
          if (!r.ok) process.exit(1);
          if ((await r.text()).trim() === want) process.exit(0);
        } catch {
          process.exit(1);
        }
        await new Promise((res) => setTimeout(res, 500));
      }
      process.exit(1);
    })();
  ' "$HOME_DIR/loader-key.json" "$PORT" "$SIGNED_VERSION" 2>/dev/null; then
    echo "Updated public add-ons on 127.0.0.1:$PORT without restarting $LABEL (hot-reloaded)."
    exit 0
  fi
fi

launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
# The old copy needs a moment to let go of the port.
for _ in 1 2 3 4 5 6 7 8 9 10; do
  /usr/sbin/lsof -nP -iTCP:$PORT -sTCP:LISTEN >/dev/null 2>&1 || break
  sleep 0.5
done
if /usr/sbin/lsof -nP -iTCP:$PORT -sTCP:LISTEN >/dev/null 2>&1; then
  echo "port $PORT is in use by something else; not starting" >&2; exit 1
fi
launchctl bootstrap "$DOMAIN" "$PLIST"
for _ in 1 2 3 4 5 6 7 8 9 10; do
  # node reads the token itself, so it never appears on a command line
  if "$NODE" -e '
    const { token } = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
    fetch(`http://127.0.0.1:${process.argv[2]}/version?k=${token}`, { signal: AbortSignal.timeout(2000) }).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1));
  ' "$HOME_DIR/loader-key.json" "$PORT" 2>/dev/null; then
    rm -f "$RESTART_MARKER"
    echo "Loaded $LABEL on 127.0.0.1:$PORT (loopback only)."
    exit 0
  fi
  sleep 0.5
done
echo "Loaded $LABEL, but it isn't answering yet; see $HOME_DIR/server.log" >&2
exit 1
