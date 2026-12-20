## Why

Explain the user problem or architectural change in two sentences.

## Summary of changes

- List concrete modules, CLI subcommands, or UI views changed.

## Verification

- [ ] `cargo fmt --all -- --check`
- [ ] `cargo clippy --workspace --all-targets -- -D warnings`
- [ ] `cargo test --workspace`
- [ ] `cargo doc --workspace --no-deps`
- [ ] `cd apps/desktop && pnpm typecheck && pnpm lint && pnpm build`
- [ ] Verified no personal paths, usernames, or private device serials appear in the diff
