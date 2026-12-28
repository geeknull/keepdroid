<div align="center">

<img src="assets/keepdroid-logo.svg" width="84" height="84" alt="KeepDroid logo" />

# KeepDroid

**Fast, verifiable Android full-storage backups and companion file management over ADB — powered by a single Rust core.**

[![CI](https://github.com/geeknull/keepdroid/actions/workflows/ci.yml/badge.svg)](https://github.com/geeknull/keepdroid/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/geeknull/keepdroid?display_name=tag)](https://github.com/geeknull/keepdroid/releases/latest)
[![Platform](https://img.shields.io/badge/platform-macOS%20(Universal)%20%7C%20Linux%20(exp.)%20%7C%20Windows%20(exp.)-informational)](#installation)
[![License](https://img.shields.io/badge/license-MIT%20OR%20Apache--2.0-blue)](LICENSE-APACHE)
[![Rust](https://img.shields.io/badge/rust-1.85%2B-orange)](Cargo.toml)

**English** · [简体中文](README.zh-CN.md)

[Download (macOS)](https://github.com/geeknull/keepdroid/releases/latest) · [Quick Start](#quick-start) · [How It Works](#how-it-works) · [FAQ](#faq) · [Roadmap](#roadmap)

</div>

---

KeepDroid is an open-source, ADB-powered Android full-storage backup tool and companion file manager. One shared Rust engine (`keepdroid-core`) powers both a lightweight **Tauri v2 desktop app** (`KeepDroid`) and a zero-dependency **CLI** (`keepdroid`).

> [!NOTE]
> **Platform status**: **macOS (Apple Silicon & Intel)** is the primary, first-class platform with Developer ID signed and Apple-notarized releases. **Linux** and **Windows** are currently experimental (build from source; bug reports and PRs welcome).

## Why KeepDroid

- **Zero silent skips**: Includes `/storage/emulated/0/Android/data` and `Android/obb` by default — preserving voice recordings and app data that other ADB GUI tools silently ignore.
- **Transparent best-effort coverage**: Covers every user storage root under `/storage` (primary `emulated/0`, dual-app / secondary users such as `emulated/999`, and external SD/USB volumes) as well as full-root `/` scans. Unreadable paths are skipped gracefully and logged in the audit report instead of aborting the backup.
- **Loop & duplication guards only**: Automatically skips virtual kernel filesystems (`/proc`, `/sys`, `/dev`, `selinuxfs`, `debugfs`, etc.), deduplicates duplicate Android bind mounts via `/proc/self/mountinfo` (`/storage/self`, `/mnt/runtime/*`, `/mnt/pass_through/*`, `/mnt/user/*`), and never follows symlinks — with every exclusion recorded.
- **High-throughput pulls with automatic error isolation**: Streams new subtrees with directory-level `adb pull -a` for maximum speed, falling back to per-child isolation only inside directories that fail on locked files.
- **Independent verification & shared history**: Re-scans phone and host independently after transfer with Unicode NFC normalization (for macOS APFS), lossless case-collision mapping, host noise filtering (`.DS_Store`, `Thumbs.db`), and optional SHA-256 or MD5 checksums. CLI and Desktop share `~/.keepdroid/history/<run-id>/`.
- **Wired USB & Wireless ADB with guided setup**: Works over USB and Android 11+ wireless ADB (`pair` / `connect`), auto-detects existing `adb` binaries, and includes guided `platform-tools` installation with official global (`dl.google.com`) and China-accessible (`googledownloads.cn` with `mirrors.cloud.tencent.com` fallback) channels, HTTP/SOCKS5 proxy support, and local ZIP/binary import.

## Comparison

| Capability | MTP GUI tools | Existing ADB GUI tools | `better-adb-sync` | **KeepDroid** |
| --- | --- | --- | --- | --- |
| Copies `/sdcard/Android/data` on unrooted Android 11+ | ⚠️ Limited / unstable | ❌ Often hard-pruned | ⚠️ Manual setup | ✅ Included by default |
| Best-effort `/` scan with logged mount dedup | ❌ No | ❌ No | ❌ No | ✅ Yes |
| Directory-stream `adb pull -a` + recursive error isolation | ❌ No | ❌ No | ⚠️ Per-file pull | ✅ Yes |
| Safe mirror quarantine (`_keepdroid_removed/`) | ❌ No | ❌ No | ❌ Hard delete flag | ✅ Default safe quarantine |
| Independent NFC-normalized + optional checksum verifier | ❌ No | ❌ No | ❌ No | ✅ Yes |
| Shared CLI + Desktop history ledger | ❌ No | ❌ No | ❌ No | ✅ Yes |
| Companion file manager (storage + `/` browsing) | ⚠️ Partial | ✅ Yes | ❌ No | ✅ Yes |

## How It Works

```mermaid
flowchart LR
  A["1. Discover & Scan (/storage or /)"] --> B["2. Stream Pull + Error Isolation"]
  B --> C["3. Independent Verify (NFC + Hash)"]
  C --> D["4. Shared Audit Ledger (~/.keepdroid/history/)"]
```

## Installation

### Download Prebuilt Releases (macOS · Signed & Notarized)

Download the latest release from [GitHub Releases](https://github.com/geeknull/keepdroid/releases/latest):

- **Desktop App (Universal — Apple Silicon & Intel)**: `KeepDroid_<version>_universal.dmg` — open the DMG and drag **KeepDroid** to Applications.
- **Standalone CLI**: `keepdroid-<version>-aarch64-apple-darwin.tar.gz` (Apple Silicon) or `keepdroid-<version>-x86_64-apple-darwin.tar.gz` (Intel).

Verify downloaded archives against the published checksums:

```sh
shasum -a 256 -c SHA256SUMS.txt
```

### Build from Source

#### Prerequisites

- Rust 1.85+ (with `cargo`, `rustfmt`, and `clippy`)
- Node.js 22+ and `pnpm` (for the desktop app)
- Android `adb` (or install it with `keepdroid adb install`)
- *Linux (experimental)*: `libwebkit2gtk-4.1-dev`, `libappindicator3-dev`, `librsvg2-dev`, `patchelf`

#### Build the CLI

```sh
cargo build --release -p keepdroid-cli
./target/release/keepdroid --help
```

#### Run or Bundle the Desktop App

```sh
cd apps/desktop
pnpm install
pnpm tauri dev      # Development mode
pnpm tauri build    # Production bundle
```

## Quick Start

### 1. Enable ADB on Your Android Phone

- **USB (recommended for 100 GB+ archives)**: Open **Settings → About phone**, tap **Build number** 7 times, then enable **Settings → Developer options → USB debugging** and trust your Mac when prompted.
- **Wireless (Android 11+)**: Enable **Developer options → Wireless debugging**, then pair using the IP/port and 6-digit pairing code shown on your phone.

### 2. Using the Desktop App (macOS)

1. Open **KeepDroid** from Applications (if `adb` is not installed yet, follow the one-click setup banner).
2. Connect your phone via USB or click the **Wireless ADB** button in the top bar.
3. Choose your backup scope (**All user data** or **Full root `/`**), target folder on your Mac, and mode (**New Archive**, **Add & Update**, or **Mirror Sync**).
4. Start the backup, monitor live folder progress and throughput, and review the byte-exact audit report in **History**.

### 3. Using the CLI

1. Check ADB status or install `platform-tools` automatically:

```sh
keepdroid adb status
keepdroid adb install                # Global official channel (default)
# keepdroid adb install --channel china   # Mainland China mirror fallback
```

2. List connected wired and wireless devices (or pair over Wi-Fi):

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

4. Run a new archive snapshot, incremental resume/update, or safe mirror sync:

```sh
# Fresh dated archive snapshot (fast-strict verification enabled by default)
keepdroid backup --mode snapshot --scope storage --dest ./backups

# Incremental resume/update (fast size + mtime tolerance, or strict --diff checksum)
keepdroid backup --mode append --scope storage --dest ./backups/device-YYYY-MM-DD --diff fast
keepdroid backup --mode append --scope storage --dest ./backups/device-YYYY-MM-DD --diff checksum

# Mirror mode into an existing directory (quarantines host extras under _keepdroid_removed/<run-id>/)
keepdroid backup --mode mirror --scope storage --dest ./backups/device-YYYY-MM-DD
```

5. Run standalone verification or inspect shared run history:

```sh
keepdroid verify --local ./backups/device-YYYY-MM-DD --checksum
keepdroid history list
keepdroid history report <run-id>
```

6. Use companion file management or switch CLI language:

```sh
keepdroid --lang zh-CN --help
keepdroid files ls /storage/emulated/0
keepdroid files ls /
```

## Backup Directory Layout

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
    └── desktop/          # Tauri v2 + React + TypeScript thin desktop shell over keepdroid-core
```

See [DESIGN.md](DESIGN.md) for the full architecture specification.

## FAQ

**Why can KeepDroid read `/sdcard/Android/data` without root while Android apps cannot?**
Android Scoped Storage blocks ordinary apps from reading other apps' `Android/data` folders, while the `adb shell` user holds `ext_data_rw` permissions on standard Android 11+ builds.

**Why are some files under `/data` or vendor gallery caches still skipped?**
Non-root ADB cannot read private `/data/data` app databases (such as WhatsApp, WeChat, SMS, or system SQLite databases) or certain locked cache files. KeepDroid skips each unreadable path without interrupting the transfer and logs the path and reason in the audit report.

**What happens when Android has two filenames that differ only by letter case on macOS APFS?**
KeepDroid detects case collisions on case-insensitive host volumes before transfer, keeps the lexicographically first name verbatim, saves colliding siblings with a deterministic short hash suffix, records the mapping in `_keepdroid_meta/case-collisions.json`, and resolves that mapping during verification.

## Roadmap

- Per-device concurrent transfers in Desktop (tracked in [TODO.md](TODO.md))
- Pre-backup destination disk-space warning and custom path exclusion rules
- Homebrew Cask / Formula distribution for macOS
- First-class packaging and CI coverage for Linux and Windows

## Contributing & Security

- Contributions are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md) for local setup, architecture rules, and PR checks.
- Please review our [Code of Conduct](CODE_OF_CONDUCT.md) before participating.
- To report a security vulnerability privately, see [SECURITY.md](SECURITY.md).
- Maintainer release and macOS signing/notarization steps are documented in [RELEASING.md](RELEASING.md).

## License

KeepDroid is dual-licensed under either:

- [MIT License](LICENSE-MIT)
- [Apache License, Version 2.0](LICENSE-APACHE)

at your option. Unless you explicitly state otherwise, any contribution intentionally submitted for inclusion in KeepDroid by you, as defined in the Apache-2.0 license, shall be dual licensed as above, without any additional terms or conditions.
