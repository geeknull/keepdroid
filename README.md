<p align="left">
  <img src="assets/keepdroid-logo.svg" width="68" height="68" alt="KeepDroid" />
</p>

# KeepDroid

[简体中文](README.zh-CN.md)

KeepDroid is a fast, verifiable, ADB-powered Android full-storage backup tool and companion file manager designed primarily for **macOS** (with experimental Linux and Windows support). One shared Rust engine (`keepdroid-core`) powers both a single-binary CLI (`keepdroid`) and a lightweight Tauri v2 desktop app (`KeepDroid`).

> **Platform status**: **macOS (Apple Silicon & Intel)** is the primary, first-class target with signed and notarized releases. **Linux** and **Windows** are currently experimental (build from source; bug reports and PRs welcome).

## Why KeepDroid

- **No silent pruning**: Includes `/storage/emulated/0/Android/data` and `Android/obb` by default. Existing ADB GUI tools skip these directories silently and miss high-value data such as system voice recordings.
- **Transparent best-effort coverage**: Supports both all user storage under `/storage` (primary `emulated/0`, dual-app or secondary users such as `emulated/999`, and external SD/USB volumes) and full-root `/` best-effort scans. Unreadable paths return a logged skip entry instead of aborting the run.
- **Physical loop and duplication guards only**: Prunes virtual kernel filesystems (`/proc`, `/sys`, `/dev`, `selinuxfs`, `debugfs`, and related pseudo-filesystems), deduplicates duplicate Android bind mounts (`/storage/self`, `/mnt/runtime/*`, `/mnt/pass_through/*`, `/mnt/user/*`), and never follows symlinks. Every exclusion is recorded in the audit report.
- **Fast streaming pulls with recursive isolation**: Pulls new subtrees through directory-level `adb pull -a` streams and falls back to per-child isolation only inside directories that fail on locked files.
- **Independent verification and shared ledger**: Verifies every backup by re-scanning phone and host independently with Unicode NFC normalization, case-collision tracking, host noise filtering (`.DS_Store`, `Thumbs.db`), and optional SHA-256 or MD5 checksums. CLI and Desktop share `~/.keepdroid/history/<run-id>/`.
- **Wired and wireless ADB with global/China setup**: Works over USB and Android 11+ wireless ADB (`pair` / `connect`), detects existing `adb` binaries automatically, and includes guided `platform-tools` download via official global (`dl.google.com`) or China-accessible (`googledownloads.cn` with `mirrors.cloud.tencent.com` fallback) channels, proxy support, and local ZIP/binary import.

## Comparison

| Capability | MTP GUI tools | Existing ADB GUI tools | `better-adb-sync` | KeepDroid |
| --- | --- | --- | --- | --- |
| Copies `/sdcard/Android/data` on unrooted Android 11+ | Limited / unstable | Often hard-pruned | Manual setup | Included by default |
| Best-effort `/` scan with logged mount dedup | No | No | No | Yes |
| Directory-stream `adb pull -a` + recursive error isolation | No | No | Per-file pull | Yes |
| Mirror quarantine (`_keepdroid_removed/`) | No | No | Hard delete flag | Default safe quarantine |
| Independent NFC-normalized + optional checksum verifier | No | No | No | Yes |
| Shared CLI + Desktop history ledger | No | No | No | Yes |
| Companion file manager (storage + `/` browsing) | Partial | Yes | No | Yes |

## Installation

### Download Prebuilt Releases (macOS)

Download the signed and notarized macOS desktop installer (`.dmg`) or the standalone `keepdroid` CLI binary from [GitHub Releases](https://github.com/geeknull/keepdroid/releases).

### Build from Source

#### Prerequisites

- Rust 1.85+ (with `cargo`, `rustfmt`, and `clippy`)
- Node.js 22+ and `pnpm` (for the desktop app)
- Android `adb` (or install it with `keepdroid adb install`)

#### Build the CLI

```sh
cargo build --release -p keepdroid-cli
./target/release/keepdroid --help
```

#### Run the Desktop App

```sh
cd apps/desktop
pnpm install
pnpm tauri dev
```

Build a production desktop bundle:

```sh
cd apps/desktop
pnpm tauri build
```

## Quick start

1. Check ADB status or install `platform-tools` automatically:

```sh
keepdroid adb status
keepdroid adb install --channel china
```

2. List connected wired and wireless Android devices (or pair over Wi-Fi):

```sh
keepdroid devices
keepdroid devices wireless pair 192.168.1.20:37123 123456
keepdroid devices wireless connect 192.168.1.20:41234
```

3. Inspect user storage or run a full-root `/` best-effort scan:

```sh
keepdroid scan --scope storage
keepdroid scan --scope root
```

4. Run a new archive snapshot, an incremental append, or a safe mirror sync:

```sh
# Fresh dated archive snapshot (default fast-strict verification enabled)
keepdroid backup --mode snapshot --scope storage --dest ./backups

# Incremental resume/update (fast size + mtime tolerance, or strict --diff checksum)
keepdroid backup --mode append --scope storage --dest ./backups/device-2026-12-21 --diff fast
keepdroid backup --mode append --scope storage --dest ./backups/device-2026-12-21 --diff checksum

# Mirror mode into an existing directory (moves host extras into _keepdroid_removed/<run-id>/)
keepdroid backup --mode mirror --scope storage --dest ./backups/device-2026-12-21
```

5. Run standalone verification or inspect shared run history:

```sh
keepdroid verify --local ./backups/device-2026-12-21 --checksum
keepdroid history list
keepdroid history report <run-id>
```

6. Use companion file management or switch CLI language:

```sh
keepdroid --lang zh-CN --help
keepdroid files ls /storage/emulated/0
keepdroid files ls /
```

## Backup directory layout

Backup files mirror the remote Android path without the leading slash so multiple storage roots and `/` directories never collide:

```text
<backup-dir>/
├── storage/
│   ├── emulated/0/...
│   ├── emulated/999/...
│   └── <SD-UUID>/...
├── _keepdroid_meta/
│   ├── installed-apps.json
│   ├── case-collisions.json
│   └── apks/
└── _keepdroid_removed/
    └── <run-id>/...
```

Persistent run ledgers live outside the backup payload in `~/.keepdroid/history/<run-id>/` (`manifest.json`, `report.md`, and `events.jsonl`). Override the base data directory with `KEEPDROID_HOME`.

## Architecture

```text
keepdroid/
├── Cargo.toml
├── crates/
│   ├── keepdroid-core/   # Shared engine: ADB backend, mount dedup, planner, backup, verify, files, apps, history
│   └── keepdroid-cli/    # Bilingual single-binary CLI over keepdroid-core
└── apps/
    └── desktop/         # Tauri v2 + React + TypeScript thin desktop shell over keepdroid-core
```

See [DESIGN.md](DESIGN.md) for the full architecture specification.

## FAQ

**Why can KeepDroid read `/sdcard/Android/data` without root while Android apps cannot?**
Android Scoped Storage blocks ordinary apps from reading other apps' `Android/data` folders, while the `adb shell` user holds `ext_data_rw` permissions on standard Android 11+ builds.

**Why are some files under `/data` or vendor gallery caches still skipped?**
Non-root ADB cannot read private `/data/data` app databases (such as WeChat, SMS, or system SQLite databases) or certain locked cache files. KeepDroid skips each unreadable path without interrupting the transfer and writes the path and reason into the audit report.

**What happens when Android has two filenames that differ only by letter case on macOS APFS?**
KeepDroid detects case collisions on case-insensitive host volumes before transfer, keeps the lexicographically first name verbatim, saves colliding siblings with a deterministic short hash suffix, records the mapping in `_keepdroid_meta/case-collisions.json`, and resolves that mapping during verification.

## Contributing & Security

- Contributions are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md) for local setup, architecture rules, and PR checks.
- Please review our [Code of Conduct](CODE_OF_CONDUCT.md) before participating.
- To report a security vulnerability privately, see [SECURITY.md](SECURITY.md).
- Maintainer release and macOS signing/notarization steps are documented in [RELEASING.md](RELEASING.md).

## License

Dual-licensed under [MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE), at your option.
