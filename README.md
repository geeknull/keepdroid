# DroidArk

[简体中文](README.zh-CN.md)

DroidArk is a fast, verifiable, ADB-powered Android full-storage backup tool and companion file manager for macOS, Linux, and Windows. One shared Rust engine (`droidark-core`) powers both a single-binary CLI (`droidark`) and a lightweight Tauri v2 desktop app (`DroidArk`).

## Why DroidArk

- **No silent pruning**: Includes `/storage/emulated/0/Android/data` and `Android/obb` by default. Existing ADB GUI tools skip these directories silently and miss high-value data such as system voice recordings.
- **Transparent best-effort coverage**: Supports both all user storage under `/storage` (primary `emulated/0`, dual-app or secondary users such as `emulated/999`, and external SD/USB volumes) and full-root `/` best-effort scans. Unreadable paths return a logged skip entry instead of aborting the run.
- **Physical loop and duplication guards only**: Prunes virtual kernel filesystems (`/proc`, `/sys`, `/dev`, `selinuxfs`, `debugfs`, and related pseudo-filesystems), deduplicates duplicate Android bind mounts (`/storage/self`, `/mnt/runtime/*`, `/mnt/pass_through/*`, `/mnt/user/*`), and never follows symlinks. Every exclusion is recorded in the audit report.
- **Fast streaming pulls with recursive isolation**: Pulls new subtrees through directory-level `adb pull -a` streams and falls back to per-child isolation only inside directories that fail on locked files.
- **Independent verification and shared ledger**: Verifies every backup by re-scanning phone and host independently with Unicode NFC normalization, case-collision tracking, host noise filtering (`.DS_Store`, `Thumbs.db`), and optional SHA-256 or MD5 checksums. CLI and Desktop share `~/.droidark/history/<run-id>/`.
- **Wired and wireless ADB with global/China setup**: Works over USB and Android 11+ wireless ADB (`pair` / `connect`), detects existing `adb` binaries automatically, and includes guided `platform-tools` download via official global (`dl.google.com`) or China-accessible (`googledownloads.cn` with `mirrors.cloud.tencent.com` fallback) channels, proxy support, and local ZIP/binary import.

## Comparison

| Capability | MTP GUI tools | Existing ADB GUI tools | `better-adb-sync` | DroidArk |
| --- | --- | --- | --- | --- |
| Copies `/sdcard/Android/data` on unrooted Android 11+ | Limited / unstable | Often hard-pruned | Manual setup | Included by default |
| Best-effort `/` scan with logged mount dedup | No | No | No | Yes |
| Directory-stream `adb pull -a` + recursive error isolation | No | No | Per-file pull | Yes |
| Mirror quarantine (`_droidark_removed/`) | No | No | Hard delete flag | Default safe quarantine |
| Independent NFC-normalized + optional checksum verifier | No | No | No | Yes |
| Shared CLI + Desktop history ledger | No | No | No | Yes |
| Companion file manager (storage + `/` browsing) | Partial | Yes | No | Yes |

## Installation

### Prerequisites

- Rust 1.85+ (with `cargo`, `rustfmt`, and `clippy`)
- Node.js 22+ and `pnpm` (for the desktop app)
- Android `adb` (or install it with `droidark adb install`)

### Build the CLI

```sh
cargo build --release -p droidark-cli
./target/release/droidark --help
```

### Run the Desktop App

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
droidark adb status
droidark adb install --channel china
```

2. List connected wired and wireless Android devices (or pair over Wi-Fi):

```sh
droidark devices
droidark devices wireless pair 192.168.1.20:37123 123456
droidark devices wireless connect 192.168.1.20:41234
```

3. Inspect user storage or run a full-root `/` best-effort scan:

```sh
droidark scan --scope storage
droidark scan --scope root
```

4. Run a new archive snapshot, an incremental append, or a safe mirror sync:

```sh
# Fresh dated archive snapshot (default fast-strict verification enabled)
droidark backup --mode snapshot --scope storage --dest ./backups

# Incremental resume/update (fast size + mtime tolerance, or strict --diff checksum)
droidark backup --mode append --scope storage --dest ./backups/device-2026-12-21 --diff fast
droidark backup --mode append --scope storage --dest ./backups/device-2026-12-21 --diff checksum

# Mirror mode into an existing directory (moves host extras into _droidark_removed/<run-id>/)
droidark backup --mode mirror --scope storage --dest ./backups/device-2026-12-21
```

5. Run standalone verification or inspect shared run history:

```sh
droidark verify --local ./backups/device-2026-12-21 --checksum
droidark history list
droidark history report <run-id>
```

6. Use companion file management or switch CLI language:

```sh
droidark --lang zh-CN --help
droidark files ls /storage/emulated/0
droidark files ls /
```

## Backup directory layout

Backup files mirror the remote Android path without the leading slash so multiple storage roots and `/` directories never collide:

```text
<backup-dir>/
├── storage/
│   ├── emulated/0/...
│   ├── emulated/999/...
│   └── <SD-UUID>/...
├── _droidark_meta/
│   ├── installed-apps.json
│   ├── case-collisions.json
│   └── apks/
└── _droidark_removed/
    └── <run-id>/...
```

Persistent run ledgers live outside the backup payload in `~/.droidark/history/<run-id>/` (`manifest.json`, `report.md`, and `events.jsonl`). Override the base data directory with `DROIDARK_HOME`.

## Architecture

```text
droidark/
├── Cargo.toml
├── crates/
│   ├── droidark-core/   # Shared engine: ADB backend, mount dedup, planner, backup, verify, files, apps, history
│   └── droidark-cli/    # Bilingual single-binary CLI over droidark-core
└── apps/
    └── desktop/         # Tauri v2 + React + TypeScript thin desktop shell over droidark-core
```

See [DESIGN.md](DESIGN.md) for the full architecture specification.

## FAQ

**Why can DroidArk read `/sdcard/Android/data` without root while Android apps cannot?**
Android Scoped Storage blocks ordinary apps from reading other apps' `Android/data` folders, while the `adb shell` user holds `ext_data_rw` permissions on standard Android 11+ builds.

**Why are some files under `/data` or vendor gallery caches still skipped?**
Non-root ADB cannot read private `/data/data` app databases (such as WeChat, SMS, or system SQLite databases) or certain locked cache files. DroidArk skips each unreadable path without interrupting the transfer and writes the path and reason into the audit report.

**What happens when Android has two filenames that differ only by letter case on macOS APFS?**
DroidArk detects case collisions on case-insensitive host volumes before transfer, keeps the lexicographically first name verbatim, saves colliding siblings with a deterministic short hash suffix, records the mapping in `_droidark_meta/case-collisions.json`, and resolves that mapping during verification.

## License

Dual-licensed under [MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE), at your option.
