# Contributing to KeepDroid

Contributions are welcome across the shared Rust engine (`crates/keepdroid-core`), the CLI (`crates/keepdroid-cli`), the Tauri v2 desktop app (`apps/desktop`), and bilingual documentation.

## Development setup

Install the required toolchains before running checks:

- Rust stable with `rustfmt` and `clippy`
- Node.js 22+ and `pnpm`
- Android `adb` (or an Android emulator for end-to-end verification)

Install desktop frontend dependencies inside `apps/desktop`:

```sh
cd apps/desktop
pnpm install
```

### Local macOS code signing

Unsigned (ad-hoc) macOS builds change their binary hash on every rebuild, which causes macOS to re-prompt for Desktop/Documents folder permissions after each recompile. To keep folder permissions persistent across local rebuilds, sign local builds with an Apple Development or Developer ID Application certificate from your Keychain via Tauri's standard `APPLE_SIGNING_IDENTITY` environment variable (never commit personal signing identities to Git):

```sh
security find-identity -v -p codesigning
cd apps/desktop
APPLE_SIGNING_IDENTITY="Developer ID Application: <Your Name> (<Team ID>)" \
  pnpm tauri build --bundles app
```

For official signed and notarized macOS releases through GitHub Actions, see [RELEASING.md](RELEASING.md).

## Architecture rules

- Keep backup, scanning, mount deduplication, verification, and ADB protocol logic inside `crates/keepdroid-core`.
- Keep `crates/keepdroid-cli` and `apps/desktop/src-tauri` as thin shells over `keepdroid-core`.
- Never silently skip directories such as `/sdcard/Android/data` or `/sdcard/Android/obb`. Every skipped or deduplicated path must be recorded in the audit report.
- Never silently hard-delete host files in mirror mode. Move extras into `_keepdroid_removed/<run-id>/` unless the caller explicitly requests permanent deletion.
- Never commit personal usernames, local absolute paths, private device serials, or real user data.

## Required checks before opening a pull request

Run every check below from the repository root:

```sh
cargo fmt --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
cargo doc --no-deps
cd apps/desktop && pnpm typecheck && pnpm lint && pnpm build
```

## Commit style

Use Conventional Commits with concise, imperative subjects:

- `feat(core): add case-collision mapping during backup planning`
- `fix(adb): guard against zip slip during platform-tools extraction`
- `docs: update mirror quarantine layout in README`
- `ci: add macOS desktop build verification`

## Licensing

By contributing to KeepDroid, you agree that your contributions are dual-licensed under MIT and Apache-2.0 as described in [LICENSE](LICENSE).
