#!/bin/bash
# build-desktop-installer.sh -- macOS port of build-desktop-installer.ps1
# (desktop-default-update batch, 2026-12-23; author ruling: tailnet devices
#  default to the desktop form -- "see if we can install one on the Mac").
#
# Stages the engine jar + a jlink runtime into src-tauri/bundle/ and builds
# the macOS app bundle + dmg via the Tauri CLI (overrides the tauri.conf.json
# bundle targets ["nsis"] with --bundles app,dmg on the CLI; the Windows NSIS
# flow and tauri.conf.json are untouched).
#
# Usage:
#   bash desktop/packaging/build-desktop-installer.sh \
#        --jar <path>/stand-assembly-<ver>.jar \
#        [--skip-runtime-stage] [--bundles "app dmg"]
#
# Requirements (macOS): bash 3.2, node+npm, rustup/cargo (~/.cargo/bin on PATH
# or in env), Xcode command line tools (xcode-select -p), a JDK >= 21 with
# jlink (Temurin 21 recommended for payload parity with the Windows runtime;
# the system Temurin 23 also works). First build downloads ~400 crates from
# crates.io and takes 10-25 min on Apple Silicon.
#
# Signing: no developer certificate is used; the app is ad-hoc signed (required
# on Apple Silicon). A dmg copied via browser/Finder gets a quarantine xattr --
# clear it once before first launch:
#   xattr -dr com.apple.quarantine "/Applications/Stand Desktop.app"
#
# ASCII only (macOS bash 3.2 multibyte quirks; same discipline as the .ps1).
set -euo pipefail

JAR_PATH=""
SKIP_RUNTIME=0
BUNDLES="app dmg"

while [ $# -gt 0 ]; do
  case "$1" in
    --jar) shift; JAR_PATH="${1:-}" ;;
    --skip-runtime-stage) SKIP_RUNTIME=1 ;;
    --bundles) shift; BUNDLES="${1:-app dmg}" ;;
    -h|--help) grep -E '^#' "$0" | sed 's/^# \{0,1\}//' | head -30; exit 0 ;;
    *) echo "ERROR: unknown arg: $1" >&2; exit 64 ;;
  esac
  shift
done

log() { printf '[build-desktop] %s\n' "$*"; }
die() { printf '[build-desktop] ERROR: %s\n' "$*" >&2; exit 1; }

DESKTOP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
BUNDLE="$DESKTOP_DIR/src-tauri/bundle"
ENGINE_DIR="$BUNDLE/engine"
RUNTIME_DIR="$BUNDLE/runtime"

# 1) stage the engine jar (read-only copy; sidecar sha256, same format as ps1)
[ -n "$JAR_PATH" ] || die "--jar <stand-assembly-*.jar> is required"
[ -f "$JAR_PATH" ] || die "jar not found: $JAR_PATH"
JAR_NAME="$(basename "$JAR_PATH")"
case "$JAR_NAME" in
  stand-assembly-*.jar) ;;
  *) die "jar must be named stand-assembly-*.jar (got: $JAR_NAME)" ;;
esac
mkdir -p "$ENGINE_DIR"
rm -f "$ENGINE_DIR"/stand-assembly-*.jar "$ENGINE_DIR"/stand-assembly-*.jar.sha256
cp "$JAR_PATH" "$ENGINE_DIR/$JAR_NAME"
JAR_SHA="$(shasum -a 256 "$ENGINE_DIR/$JAR_NAME" | awk '{print $1}')"
printf '%s  %s\n' "$JAR_SHA" "$JAR_NAME" > "$ENGINE_DIR/$JAR_NAME.sha256"
log "staged engine jar: $JAR_NAME sha256: $JAR_SHA"

# 2) stage the jlink runtime (same frozen module list as the ps1)
if [ -x "$RUNTIME_DIR/bin/java" ]; then
  log "runtime already staged: $RUNTIME_DIR"
else
  if [ "$SKIP_RUNTIME" = "1" ]; then
    die "--skip-runtime-stage given but no runtime present at $RUNTIME_DIR"
  fi
  JLINK=""
  if [ -n "${JAVA_HOME:-}" ] && [ -x "$JAVA_HOME/bin/jlink" ]; then
    JLINK="$JAVA_HOME/bin/jlink"
  elif [ -x /usr/libexec/java_home ]; then
    JH="$(/usr/libexec/java_home 2>/dev/null || true)"
    [ -n "$JH" ] && [ -x "$JH/bin/jlink" ] && JLINK="$JH/bin/jlink" || true
  fi
  [ -n "$JLINK" ] || JLINK="/usr/bin/jlink"
  [ -x "$JLINK" ] || die "no jlink found (set JAVA_HOME to a JDK >= 21)"
  MODS="java.base,java.desktop,java.logging,java.management,java.naming,java.net.http,java.sql,jdk.crypto.ec,jdk.unsupported"
  log "staging runtime via $JLINK (modules: $MODS)"
  "$JLINK" --add-modules "$MODS" --strip-debug --no-man-pages --no-header-files \
    --compress zip-6 --output "$RUNTIME_DIR" || die "jlink failed"
  log "staged runtime: $RUNTIME_DIR"
fi

# 3) build via the Tauri CLI (npm devDependency of desktop/package.json)
APP_OUT="$DESKTOP_DIR/src-tauri/target/release/bundle/macos"
DMG_OUT="$DESKTOP_DIR/src-tauri/target/release/bundle/dmg"
command -v npm >/dev/null 2>&1 || die "npm not found on PATH"
if [ ! -d "$DESKTOP_DIR/node_modules/@tauri-apps/cli" ]; then
  log "npm install (desktop/ devDependencies, first run only)"
  (cd "$DESKTOP_DIR" && npm install --no-audit --no-fund) || die "npm install failed"
fi
if ! command -v cargo >/dev/null 2>&1; then
  [ -x "$HOME/.cargo/bin/cargo" ] && export PATH="$HOME/.cargo/bin:$PATH" \
    || die "cargo not found (install rustup: https://rustup.rs)"
fi
log "building tauri app + dmg (bundles: $BUNDLES) -- first build downloads many crates"
if (cd "$DESKTOP_DIR" && npm run tauri build -- --bundles $BUNDLES); then
  :
else
  # The dmg leg drives a Finder AppleScript for the drag-to-Applications
  # layout; over an ssh (non-GUI) session that AppleEvent times out (-1712,
  # hit 2026-12-23 on Mashiros-MacBook-Pro). When the .app itself was
  # produced, fall back to a plain hdiutil dmg (no AppleScript involved).
  if [ -d "$APP_OUT/Stand Desktop.app" ]; then
    log "dmg bundling failed (Finder AppleEvent timeout is the known ssh case) -- fallback: plain hdiutil dmg"
    mkdir -p "$DMG_OUT"
    VER="$(defaults read "$APP_OUT/Stand Desktop.app/Contents/Info.plist" CFBundleShortVersionString 2>/dev/null || printf '0.1.0')"
    case "$(uname -m)" in arm64) A=aarch64 ;; *) A=x64 ;; esac
    hdiutil create -volname "Stand Desktop" -srcfolder "$APP_OUT/Stand Desktop.app" \
      -ov -format UDZO -o "$DMG_OUT/Stand Desktop_${VER}_${A}.dmg" || die "hdiutil dmg fallback failed"
    log "fallback dmg created: $DMG_OUT/Stand Desktop_${VER}_${A}.dmg"
  else
    die "tauri build failed (no app bundle produced)"
  fi
fi

# 4) report artifacts + digests
APP_OUT="$DESKTOP_DIR/src-tauri/target/release/bundle/macos"
DMG_OUT="$DESKTOP_DIR/src-tauri/target/release/bundle/dmg"
log "---- artifacts ----"
ls -d "$APP_OUT"/*.app 2>/dev/null || log "(no .app listed)"
for f in "$APP_OUT"/*.app; do
  [ -e "$f" ] || continue
  log "app: $f"
done
for f in "$DMG_OUT"/*.dmg; do
  [ -e "$f" ] || continue
  log "dmg: $f"
  log "dmg size: $(wc -c < "$f" | tr -d ' ')  sha256: $(shasum -a 256 "$f" | awk '{print $1}')"
done
log "engine jar: $JAR_NAME sha256: $JAR_SHA"
