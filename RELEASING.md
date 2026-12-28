# Releasing KeepDroid

This document covers the maintainer workflow for shipping signed and notarized **macOS** releases (and standalone CLI artifacts).

## Recommended: Local Signed & Notarized macOS Release

Building locally keeps your Apple **Developer ID Application** private key inside your macOS Keychain (never exported to CI).

### One-Time Keychain Setup

1. Ensure a valid **Developer ID Application** certificate is installed in Keychain (`security find-identity -v -p codesigning`).
2. Store an Apple notarization profile in Keychain (reusable across projects under the same Apple Developer Team):

   ```sh
   xcrun notarytool store-credentials "keepdroid-notary" \
     --apple-id "<your-apple-id>" \
     --team-id "<your-team-id>" \
     --password "<app-specific-password>"
   ```

3. Optional (to build a **Universal** Apple Silicon + Intel `.dmg` and both CLI targets):

   ```sh
   rustup target add aarch64-apple-darwin x86_64-apple-darwin
   ```

### Cut & Upload a Release

1. Update versions consistently across `Cargo.toml`, `apps/desktop/package.json`, `apps/desktop/src-tauri/tauri.conf.json`, and `CHANGELOG.md`, then verify all local checks pass (`cargo fmt`, `cargo clippy`, `cargo test --workspace`, `pnpm typecheck && pnpm lint && pnpm build`).
2. Build, Developer ID sign, notarize, staple, and checksum all macOS artifacts:

   ```sh
   APPLE_NOTARY_PROFILE="<your-keychain-profile>" ./scripts/release-macos.sh 0.1.0
   ```

3. Tag and create a **Draft** GitHub Release for final review:

   ```sh
   git tag -a v0.1.0 -m "KeepDroid v0.1.0"
   git push origin main v0.1.0
   gh release create v0.1.0 dist-release/v0.1.0/* \
     --draft --title "KeepDroid v0.1.0" --generate-notes
   ```

---

## Optional: GitHub Actions CI Release (`.github/workflows/release.yml`)

`.github/workflows/release.yml` is configured for manual `workflow_dispatch` by default. If you later prefer fully automated tag-driven CI releases, configure the repository secrets below under **Settings → Secrets and variables → Actions** on `geeknull/keepdroid` and uncomment the `push.tags` trigger in `.github/workflows/release.yml`:

### Required for macOS Code Signing

| Secret | Description |
| --- | --- |
| `APPLE_CERTIFICATE` | Base64-encoded `.p12` export of your **Developer ID Application** certificate and private key (`base64 -i cert.p12 \| pbcopy`). |
| `APPLE_CERTIFICATE_PASSWORD` | Password set when exporting the `.p12` file. |
| `APPLE_SIGNING_IDENTITY` | Exact certificate common name from `security find-identity -v -p codesigning` (e.g. `Developer ID Application: <Name> (<TeamID>)`). |

### Required for macOS Notarization (choose one method)

**Option A — App Store Connect API Key (recommended for CI):**

| Secret | Description |
| --- | --- |
| `APPLE_API_KEY` | App Store Connect API Key ID. |
| `APPLE_API_ISSUER` | App Store Connect Issuer ID (UUID). |
| `APPLE_API_KEY_P8` | Raw contents of the downloaded `AuthKey_<KEY_ID>.p8` private key file. |

**Option B — Apple ID + App-Specific Password:**

| Secret | Description |
| --- | --- |
| `APPLE_ID` | Apple Developer account email address. |
| `APPLE_PASSWORD` | App-specific password generated at `appleid.apple.com`. |
| `APPLE_TEAM_ID` | 10-character Apple Developer Team ID. |

## Cutting a Release

1. Update versions consistently across:
   - `Cargo.toml` (`[workspace.package].version`)
   - `apps/desktop/package.json` (`version`)
   - `apps/desktop/src-tauri/tauri.conf.json` (`version`)
   - `CHANGELOG.md` (move entries under `[Unreleased]` to `[X.Y.Z] - YYYY-MM-DD`)
2. Run all verification checks locally:

   ```sh
   cargo fmt --all -- --check
   cargo clippy --workspace --all-targets -- -D warnings
   cargo test --workspace
   RUSTDOCFLAGS="-D warnings" cargo doc --workspace --no-deps
   cd apps/desktop && pnpm typecheck && pnpm lint && pnpm build
   ```

3. Commit the release bump, tag it using semantic versioning (`vX.Y.Z`), and push:

   ```sh
   git tag v0.1.0
   git push origin main --tags
   ```

4. The **Release** workflow (`.github/workflows/release.yml`) automatically:
   - Builds, signs, and notarizes the macOS desktop app (`.dmg` for Apple Silicon `aarch64-apple-darwin` and Intel `x86_64-apple-darwin`) via Tauri v2.
   - Builds and signs the standalone `keepdroid` CLI archives for `aarch64-apple-darwin` and `x86_64-apple-darwin` plus `SHA256SUMS.txt`.
   - Creates a **Draft** GitHub Release with all artifacts attached for final review before publishing.

## Local Signed & Notarized macOS Build

To test or cut a signed macOS `.dmg` locally from Keychain credentials:

```sh
cd apps/desktop
APPLE_SIGNING_IDENTITY="Developer ID Application: <Name> (<TeamID>)" \
  pnpm tauri build --bundles dmg
```

Verify signature and Gatekeeper acceptance:

```sh
codesign --verify --deep --strict --verbose=2 target/release/bundle/macos/KeepDroid.app
spctl -a -vvv -t exec target/release/bundle/macos/KeepDroid.app
```
