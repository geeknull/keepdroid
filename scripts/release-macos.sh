#!/usr/bin/env bash
# Local signed & notarized macOS release builder for KeepDroid (Desktop DMG + CLI).
#
# Never hardcodes signing identities, Team IDs, or credentials.
#
# Usage:
#   APPLE_NOTARY_PROFILE="<keychain-profile>" ./scripts/release-macos.sh [version]
#
# Optional environment variables:
#   APPLE_SIGNING_IDENTITY  Developer ID Application identity (auto-detected from Keychain if omitted)
#   APPLE_NOTARY_PROFILE    notarytool Keychain profile name for Apple notarization
#   KEEPDROID_MACOS_TARGETS Space-separated Rust targets (default: auto universal if x86_64 installed, else host)
#   SKIP_NOTARIZE           Set to 1 to sign without notarizing (local testing only)

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$ROOT_DIR"

VERSION="${1:-$(awk -F'"' '/^version = /{print $2; exit}' Cargo.toml)}"
OUT_DIR="$ROOT_DIR/dist-release/v${VERSION}"
rm -rf "$OUT_DIR"
mkdir -p "$OUT_DIR"

# Resolve Developer ID Application signing identity from env or local Keychain.
SIGNING_IDENTITY="${APPLE_SIGNING_IDENTITY:-}"
if [[ -z "$SIGNING_IDENTITY" ]]; then
  SIGNING_IDENTITY="$(security find-identity -v -p codesigning | grep 'Developer ID Application:' | head -n 1 | awk -F'"' '{print $2}' || true)"
fi
if [[ -z "$SIGNING_IDENTITY" ]]; then
  echo "error: no valid 'Developer ID Application' certificate found in Keychain (set APPLE_SIGNING_IDENTITY)." >&2
  exit 1
fi
echo "==> Signing identity: $SIGNING_IDENTITY"

# Determine macOS Rust targets.
INSTALLED_TARGETS="$(rustup target list --installed)"
if [[ -n "${KEEPDROID_MACOS_TARGETS:-}" ]]; then
  read -r -a CLI_TARGETS <<< "$KEEPDROID_MACOS_TARGETS"
elif grep -qx "aarch64-apple-darwin" <<< "$INSTALLED_TARGETS" && grep -qx "x86_64-apple-darwin" <<< "$INSTALLED_TARGETS"; then
  CLI_TARGETS=("aarch64-apple-darwin" "x86_64-apple-darwin")
else
  CLI_TARGETS=("$(rustc -vV | awk '/^host:/{print $2}')")
fi

if [[ "${#CLI_TARGETS[@]}" -eq 2 ]]; then
  TAURI_TARGET="universal-apple-darwin"
else
  TAURI_TARGET="${CLI_TARGETS[0]}"
fi

echo "==> Version: v${VERSION}"
echo "==> Desktop target: ${TAURI_TARGET}"
echo "==> CLI targets: ${CLI_TARGETS[*]}"

# Build signed Desktop .app + .dmg via Tauri v2.
echo "==> Building signed KeepDroid Desktop (${TAURI_TARGET})..."
(
  cd "$ROOT_DIR/apps/desktop"
  pnpm install --frozen-lockfile
  APPLE_SIGNING_IDENTITY="$SIGNING_IDENTITY" \
    pnpm tauri build --target "$TAURI_TARGET" --bundles app,dmg
)

DMG_DIR="$ROOT_DIR/target/${TAURI_TARGET}/release/bundle/dmg"
APP_BUNDLE="$ROOT_DIR/target/${TAURI_TARGET}/release/bundle/macos/KeepDroid.app"
shopt -s nullglob
DMG_FILES=("$DMG_DIR"/*.dmg)
shopt -u nullglob
if [[ "${#DMG_FILES[@]}" -eq 0 ]]; then
  echo "error: no .dmg artifact found in $DMG_DIR" >&2
  exit 1
fi

DMG_SRC="${DMG_FILES[0]}"
DMG_OUT="$OUT_DIR/$(basename "$DMG_SRC")"
cp "$DMG_SRC" "$DMG_OUT"

# Ensure the outer DMG itself is Developer ID signed with a secure timestamp.
codesign --force --timestamp --sign "$SIGNING_IDENTITY" "$DMG_OUT"
codesign --verify --deep --strict --verbose=2 "$APP_BUNDLE"
codesign --verify --strict --verbose=2 "$DMG_OUT"

# Build & sign standalone CLI archives.
for target in "${CLI_TARGETS[@]}"; do
  echo "==> Building and signing keepdroid CLI (${target})..."
  cargo build --release --locked -p keepdroid-cli --target "$target"
  BIN_PATH="$ROOT_DIR/target/${target}/release/keepdroid"
  codesign --force --options runtime --timestamp --sign "$SIGNING_IDENTITY" "$BIN_PATH"
  codesign --verify --strict --verbose=2 "$BIN_PATH"

  STAGE_DIR="$(mktemp -d)"
  PKG_NAME="keepdroid-${VERSION}-${target}"
  mkdir -p "$STAGE_DIR/$PKG_NAME"
  cp "$BIN_PATH" "$STAGE_DIR/$PKG_NAME/keepdroid"
  cp "$ROOT_DIR/README.md" "$ROOT_DIR/LICENSE" "$ROOT_DIR/LICENSE-MIT" "$ROOT_DIR/LICENSE-APACHE" "$STAGE_DIR/$PKG_NAME/"

  ARCHIVE_PATH="$OUT_DIR/${PKG_NAME}.tar.gz"
  tar -czf "$ARCHIVE_PATH" -C "$STAGE_DIR" "$PKG_NAME"
  rm -rf "$STAGE_DIR"
done

notarize_and_assert() {
  local artifact="$1"
  local output
  output="$(xcrun notarytool submit "$artifact" --keychain-profile "$APPLE_NOTARY_PROFILE" --wait 2>&1)"
  echo "$output"
  if ! grep -q "status: Accepted" <<< "$output"; then
    local sub_id
    sub_id="$(awk '/id:/{print $2; exit}' <<< "$output")"
    if [[ -n "$sub_id" ]]; then
      echo "==> Fetching notarization log for submission $sub_id..." >&2
      xcrun notarytool log "$sub_id" --keychain-profile "$APPLE_NOTARY_PROFILE" >&2 || true
    fi
    echo "error: Apple notarization did not accept $artifact" >&2
    exit 1
  fi
}

# Notarize DMG (and CLI binaries) when APPLE_NOTARY_PROFILE is set.
if [[ "${SKIP_NOTARIZE:-0}" != "1" ]]; then
  if [[ -z "${APPLE_NOTARY_PROFILE:-}" ]]; then
    echo "error: APPLE_NOTARY_PROFILE is not set. Provide a notarytool keychain profile or set SKIP_NOTARIZE=1." >&2
    exit 1
  fi

  echo "==> Submitting Desktop DMG to Apple notarization service..."
  notarize_and_assert "$DMG_OUT"
  echo "==> Stapling notarization ticket to DMG..."
  xcrun stapler staple "$DMG_OUT"
  xcrun stapler validate "$DMG_OUT"

  for target in "${CLI_TARGETS[@]}"; do
    echo "==> Notarizing keepdroid CLI (${target})..."
    BIN_PATH="$ROOT_DIR/target/${target}/release/keepdroid"
    TMP_ZIP="$(mktemp -u).zip"
    ditto -c -k --keepParent "$BIN_PATH" "$TMP_ZIP"
    notarize_and_assert "$TMP_ZIP"
    rm -f "$TMP_ZIP"
  done
fi

# Generate checksums.
(
  cd "$OUT_DIR"
  shasum -a 256 -- *.dmg *.tar.gz > SHA256SUMS.txt
  cat SHA256SUMS.txt
)

echo "==> Release artifacts ready in: $OUT_DIR"
ls -lh "$OUT_DIR"
