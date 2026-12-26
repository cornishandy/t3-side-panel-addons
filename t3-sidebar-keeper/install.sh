#!/bin/bash
# Installs (or updates) the T3 sidebar keeper:
#   ~/.local/share/t3-sidebar-keeper/keeper.mjs, vendor/acorn
#   ~/Library/LaunchAgents/com.cornishandy.t3-sidebar-keeper.plist
# The job runs the discovered node directly, so that exact binary needs App
# Management (System Settings > Privacy & Security > App Management). A node
# update can switch that off; the keeper then posts a notification.
# T3X_NODE, when set, is that binary (absolute path, not resolved). Without it,
# an update keeps the binary the existing install recorded in node-path, so a
# different node first on PATH cannot silently move the job off the binary
# that holds App Management.
# Usage: install.sh            install or update
#        install.sh --uninstall
#        install.sh --rollback CODE_BACKUP (code only; the last two are kept)
#
# Tests set T3_KEEPER_INSTALL_ROOT so nothing here touches the real home or
# the real launchd. T3_KEEPER_INSTALL_FAIL_AT injects a failure at
# stage, validate, quiesce, replace, plist or bootstrap.
set -euo pipefail

SRC="$(cd "$(dirname "$0")" && pwd)"
LABEL="com.cornishandy.t3-sidebar-keeper"
DOMAIN="gui/$(id -u)"
FAIL_AT="${T3_KEEPER_INSTALL_FAIL_AT:-}"
REAL_HOME="$HOME"

node_version_ok() {
  "$1" -e 'const [ma, mi] = process.versions.node.split(".").map(Number); process.exit((ma === 22 && mi >= 16) || ma >= 24 ? 0 : 1)'
}

if [[ -n "${T3_KEEPER_INSTALL_ROOT:-}" ]]; then
  ROOT="$T3_KEEPER_INSTALL_ROOT"
  HOME_DIR="$ROOT/.local/share/t3-sidebar-keeper"
  LAUNCH_DIR="$ROOT/Library/LaunchAgents"
  LAUNCHCTL_LOG="$ROOT/launchctl.log"
  launchctl() { printf '%s\n' "$*" >> "$LAUNCHCTL_LOG"; return 0; }
else
  HOME_DIR="$HOME/.local/share/t3-sidebar-keeper"
  LAUNCH_DIR="$HOME/Library/LaunchAgents"
fi
PLIST="$LAUNCH_DIR/$LABEL.plist"

discover_node() {
  local c
  if [[ -n "${T3X_NODE:-}" ]]; then
    printf '%s\n' "$T3X_NODE"
    return
  fi
  c="$(head -n 1 "$HOME_DIR/node-path" 2>/dev/null || true)"
  if [[ -n "$c" ]]; then
    if [[ "$c" == /* && -x "$c" ]] && node_version_ok "$c" >/dev/null 2>&1; then
      echo "Keeping the Node binary this install already uses: $c (set T3X_NODE to change it)" >&2
      printf '%s\n' "$c"
      return
    fi
    echo "warning: the Node binary this install used is missing or no longer suitable: $c. Choosing another; grant App Management to the one printed below." >&2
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
      echo "warning: node is managed by a version manager and can move; App Management is tied to this exact path: $1" >&2
      ;;
  esac
}

write0600() {
  local dest="$1"
  local tmp
  tmp="$(mktemp "${dest}.tmp.XXXXXX")"
  cat > "$tmp"
  chmod 600 "$tmp"
  mv -f "$tmp" "$dest"
  chmod 600 "$dest"
}

if [[ "${1:-}" == "--uninstall" ]]; then
  launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
  rm -f "$PLIST"
  echo "Uninstalled the job. Kept $HOME_DIR (backups, log); T3 stays patched until its next update."
  echo "The app stays patched until: node $HOME_DIR/keeper.mjs --restore"
  exit 0
fi

if ! NODE="$(discover_node)"; then
  echo "need Node 22.16+ or 24+ (set T3X_NODE, or install node on PATH, or use Homebrew)" >&2
  exit 1
fi

for v in "$REAL_HOME" "$NODE" "${T3_KEEPER_INSTALL_ROOT:-}"; do
  if [[ -n "$v" && "$v" == *[\&\<\>\"\']* ]]; then echo "path needs XML escaping, refusing: $v" >&2; exit 1; fi
done
if [[ "$NODE" != /* || ! -x "$NODE" ]]; then
  echo "node must be an absolute executable path: $NODE" >&2
  exit 1
fi
if ! node_version_ok "$NODE"; then
  echo "need Node 22.16+ or 24+ at $NODE" >&2
  exit 1
fi
warn_version_manager "$NODE"
NODE_BIN_DIR="$(dirname "$NODE")"
if [[ "$NODE_BIN_DIR" == "/usr/bin" || "$NODE_BIN_DIR" == "/bin" ]]; then
  NODE_PATH_ENV="/usr/bin:/bin:/usr/sbin:/sbin"
else
  NODE_PATH_ENV="$NODE_BIN_DIR:/usr/bin:/bin:/usr/sbin:/sbin"
fi

STAGE="$(mktemp -d "${T3_KEEPER_STAGE_PARENT:-/tmp}/t3-keeper-stage.XXXXXX")"
trap 'rm -rf "$STAGE"' EXIT

die() { echo "$1" >&2; exit 1; }

# Keep the existing check frequency on upgrades. Only carry a typed,
# positive interval from this job. Never import other plist settings.
CHECK_INTERVAL=30
if [[ -f "$PLIST" && ! -L "$PLIST" ]] &&
   [[ "$(/usr/bin/plutil -extract Label raw -o - "$PLIST" 2>/dev/null || true)" == "$LABEL" ]]; then
  saved_interval="$(/usr/bin/plutil -extract StartInterval raw -expect integer -o - "$PLIST" 2>/dev/null || true)"
  if [[ "$saved_interval" =~ ^[1-9][0-9]*$ ]]; then CHECK_INTERVAL="$saved_interval"; fi
fi

write_plist() {
  local dest="$1"
  cat > "$dest" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>$LABEL</string>
	<key>ProgramArguments</key>
	<array>
		<string>$NODE</string>
		<string>$HOME_DIR/keeper.mjs</string>
		<string>--auto</string>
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
	<key>StartInterval</key>
	<integer>$CHECK_INTERVAL</integer>
	<key>WatchPaths</key>
	<array>
		<string>$REAL_HOME/.t3/userdata/server-runtime.json</string>
		<!-- The T3 Sidebar app's Apply: start a pass now instead of at the next scheduled check.
		     Only the app writes this file; the keeper only reads it, so no pass retriggers itself. -->
		<string>$REAL_HOME/Library/Application Support/T3 Sidebar/request.json</string>
	</array>
	<!-- Standard, not Background / Nice / LowPriorityIO: under load that throttling kept the job in
	     xpcproxy for 4+ minutes after T3 started (26 Oct 2026). A run with nothing to do takes ~0.15 s. -->
	<key>ProcessType</key>
	<string>Standard</string>
	<key>StandardOutPath</key>
	<string>$HOME_DIR/keeper.log</string>
	<key>StandardErrorPath</key>
	<string>$HOME_DIR/keeper.log</string>
</dict>
</plist>
PLIST
}

stage_tree() {
  mkdir -p "$STAGE/vendor/acorn"
  install -m 700 "$SRC/keeper.mjs" "$STAGE/keeper.mjs"
  install -m 600 "$SRC/vendor/acorn/acorn.mjs" "$SRC/vendor/acorn/LICENSE" "$SRC/vendor/acorn/VERSION.txt" "$STAGE/vendor/acorn/"
  write0600 "$STAGE/node-path" <<EOF
$NODE
EOF
  write_plist "$STAGE/agent.plist"
}

validate_tree() {
  "$NODE" --check "$STAGE/keeper.mjs"
  plutil -lint "$STAGE/agent.plist" >/dev/null
}

if [[ "${1:-}" == "--rollback" ]]; then
  BACKUP="${2:-}"
  "$NODE" -e 'const fs=require("fs"),p=require("path");const [h,b]=process.argv.slice(1);if(!b||p.dirname(p.resolve(b))!==p.join(p.resolve(h),"install-rollback")||!fs.statSync(b).isDirectory())process.exit(1)' "$HOME_DIR" "$BACKUP" || die "rollback must name a retained code backup inside $HOME_DIR/install-rollback"
  cp -R "$BACKUP/." "$STAGE/"
  if [[ -f "$STAGE/old.plist" ]]; then mv "$STAGE/old.plist" "$STAGE/agent.plist"; plutil -lint "$STAGE/agent.plist" >/dev/null; fi
  if [[ -f "$STAGE/keeper.mjs" ]]; then "$NODE" --check "$STAGE/keeper.mjs"; fi
  "$NODE" "$SRC/install-transaction.mjs" "$HOME_DIR" "$STAGE" "$PLIST" "$DOMAIN" rollback
  echo "Restored the retained code; saved settings were kept."
  exit 0
fi

stage_tree
if [[ "$FAIL_AT" == "stage" ]]; then die "injected failure at stage"; fi
validate_tree
if [[ "$FAIL_AT" == "validate" ]]; then die "injected failure at validate"; fi

"$NODE" "$SRC/install-transaction.mjs" "$HOME_DIR" "$STAGE" "$PLIST" "$DOMAIN"
echo "Loaded $LABEL (checks every $CHECK_INTERVAL s and whenever T3's server starts)."
echo "App Management: grant it to this exact node binary (System Settings > Privacy & Security > App Management):"
echo "  $NODE"
echo "Install t3-extras before this keeper so the add-ons loader can be signed."
