<div align="center">

<img src="assets/keepdroid-logo.svg" width="84" height="84" alt="KeepDroid logo" />

# KeepDroid

**Fast, verifiable Android full-storage backups and file management for macOS — powered by ADB and Rust.**

[![CI](https://github.com/geeknull/keepdroid/actions/workflows/ci.yml/badge.svg)](https://github.com/geeknull/keepdroid/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/geeknull/keepdroid?display_name=tag)](https://github.com/geeknull/keepdroid/releases/latest)
[![Platform](https://img.shields.io/badge/platform-macOS%20(Universal)%20%7C%20Linux%20(exp.)%20%7C%20Windows%20(exp.)-informational)](#installation)
[![License](https://img.shields.io/badge/license-MIT%20OR%20Apache--2.0-blue)](LICENSE-APACHE)
[![Rust](https://img.shields.io/badge/rust-1.85%2B-orange)](Cargo.toml)

**English** · [简体中文](README.zh-CN.md)

[Download (macOS)](https://github.com/geeknull/keepdroid/releases/latest) · [Why KeepDroid](#why-keepdroid) · [Quick Start](#quick-start) · [Technical Safeguards](#technical-safeguards) · [FAQ](#faq)

</div>

<p align="center">
  <img src="assets/screenshot-workbench-en.png" width="100%" alt="KeepDroid dual-pane macOS workbench" />
</p>

<details>
  <summary><strong>View Independent Verification &amp; Audit Report UI</strong></summary>
  <br />
  <img src="assets/screenshot-history-en.png" width="100%" alt="KeepDroid byte-exact verification and audit report" />
</details>

---

## Why KeepDroid

Android-to-macOS file transfer is not a new category—plenty of mature tools already exist, and they work well for dragging a few photos or documents across. The gap appears when you want to **copy hundreds of gigabytes and tens of thousands of mixed files onto your Mac in one unattended run so you can organize them later**: most tools struggle to finish reliably in a single pass, either stalling mid-way with no clue what hung or leaving you unsure whether folders were quietly skipped.

KeepDroid was built specifically to make **large-scale, full-device archival predictable and trustworthy**. Battle-tested end-to-end on real multi-hundred-gigabyte, tens-of-thousands-of-files device archives, it saturates your USB connection, shows every active folder and skipped path in real time, moves cleanly past locked files without hanging, and verifies every byte afterward.

- **High throughput, even on massive small-file trees**: Pipelines scanning with transfer and uses persistent directory-level `adb pull -a` streams to saturate your USB link without per-file process overhead.
- **No black-box stalls**: Live per-folder queue, rolling speed/ETA, stall watchdog, and automatic isolation of locked system files—so you always see where things stand and transfers never hang mid-run.
- **Complete backups (`Android/data` included)**: Captures voice recordings and app media that MTP and many GUI tools skip by default—no root required.
- **Provably intact**: Independently re-scans phone and Mac after transfer (byte-exact + optional SHA-256) and writes a permanent audit report.
- **Safe modes, GUI + CLI**: Choose dated snapshots, incremental updates, or mirror sync with `_keepdroid_removed/` quarantine—across a native Tauri v2 dual-pane app and a single-binary CLI (USB or Wireless ADB).

> [!NOTE]
> **Platform status**: **macOS (Apple Silicon & Intel)** is the primary, first-class target with Developer ID signed and Apple-notarized releases. **Linux** and **Windows** are currently experimental (build from source; bug reports and PRs welcome).

## Installation

### Download Prebuilt Releases (macOS · Signed & Notarized)

Download the latest release from [GitHub Releases](https://github.com/geeknull/keepdroid/releases/latest):

- **Desktop App (Universal — Apple Silicon & Intel)**: `KeepDroid_<version>_universal.dmg` — open the DMG and drag **KeepDroid** to Applications.
- **Standalone CLI**: `keepdroid-<version>-aarch64-apple-darwin.tar.gz` (Apple Silicon) or `keepdroid-<version>-x86_64-apple-darwin.tar.gz` (Intel).

```sh
# Optional: verify SHA-256 checksums
shasum -a 256 -c SHA256SUMS.txt
```

### Build from Source

<details>
<summary>Prerequisites &amp; build commands (macOS / experimental Linux &amp; Windows)</summary>

- Rust 1.85+ (`cargo`, `rustfmt`, `clippy`)
- Node.js 22+ and `pnpm` (for the desktop app)
- *Linux (experimental)*: `libwebkit2gtk-4.1-dev`, `libappindicator3-dev`, `librsvg2-dev`, `patchelf`

```sh
# Build standalone CLI
cargo build --release -p keepdroid-cli
./target/release/keepdroid --help

# Run or bundle Desktop App
cd apps/desktop
pnpm install
pnpm tauri dev      # Development mode
pnpm tauri build    # Production bundle
```

</details>

## Quick Start

### 1. Enable ADB on Your Android Phone

- **USB (recommended for 100 GB+ archives)**: Open **Settings → About phone**, tap **Build number** 7 times, then enable **Developer options → USB debugging** and trust your Mac when prompted.
- **Wireless (Android 11+)**: Enable **Developer options → Wireless debugging**, then pair with the IP/port and 6-digit code shown on screen.

### 2. Desktop App (macOS)

1. Open **KeepDroid** (if `adb` is missing, click the top setup banner to install `platform-tools` automatically).
2. Connect your phone via USB or click **Wireless** in the toolbar.
3. Pick your scope (**User Data** or **Root `/`**), destination folder on Mac, and mode (**New Archive**, **Add & Update**, or **Mirror Sync**).
4. Click **Back Up** and inspect the byte-exact audit report in **History**.

### 3. CLI

```sh
# 1. Check or install ADB automatically
keepdroid adb status
keepdroid adb install                # Global official channel (use --channel china in mainland China)

# 2. List USB / Wireless devices (or pair over Wi-Fi)
keepdroid devices
keepdroid devices wireless pair 192.168.1.20:37123 123456
keepdroid devices wireless connect 192.168.1.20:41234

# 3. Scan user storage or full root (/)
keepdroid scan --scope storage
keepdroid scan --scope root

# 4. Run snapshot, incremental append, or safe mirror sync
keepdroid backup --mode snapshot --scope storage --dest ./backups
keepdroid backup --mode append --scope storage --dest ./backups/device-YYYY-MM-DD --diff fast
keepdroid backup --mode mirror --scope storage --dest ./backups/device-YYYY-MM-DD

# 5. Standalone checksum verification & shared history
keepdroid verify --local ./backups/device-YYYY-MM-DD --checksum
keepdroid history list
keepdroid history report <run-id>

# 6. Companion file manager & bilingual CLI output
keepdroid files ls /storage/emulated/0
keepdroid --lang zh-CN --help
```

## Technical Safeguards

```mermaid
flowchart LR
  A["1. Discover & Scan (/storage or /)"] --> B["2. Stream Pull + Error Isolation"]
  B --> C["3. Independent Verify (NFC + Hash)"]
  C --> D["4. Shared Audit Ledger (~/.keepdroid/history/)"]
```

- **Loop & duplicate-mount protection**: Prunes virtual kernel filesystems (`/proc`, `/sys`, `/dev`, `selinuxfs`, `debugfs`), deduplicates Android bind mounts via `/proc/self/mountinfo` (`/storage/self`, `/mnt/runtime/*`, `/mnt/pass_through/*`, `/mnt/user/*`), and never follows symlinks — logging every exclusion.
- **macOS APFS fidelity**: Normalizes paths to Unicode NFC, filters host metadata noise (`.DS_Store`, `Thumbs.db`), and resolves case-insensitive filename collisions losslessly via `_keepdroid_meta/case-collisions.json`.
- **Multi-user & external media coverage**: Discovers primary storage (`emulated/0`), dual-app / work profiles (`emulated/999`), and external SD/USB volumes (`/storage/<UUID>`) under a collision-free layout:

```text
<backup-dir>/
├── storage/          # Mirrors remote Android paths (emulated/0, emulated/999, <SD-UUID>, ...)
├── _keepdroid_meta/  # installed-apps.json, case-collisions.json, optional apks/
└── _keepdroid_removed/<run-id>/   # Quarantined host extras in mirror mode
```

Run ledgers (`manifest.json`, `report.md`, `events.jsonl`) are stored separately in `~/.keepdroid/history/<run-id>/` (override with `KEEPDROID_HOME`). For full design details and workspace layout (`keepdroid-core`, `keepdroid-cli`, `apps/desktop`), see [DESIGN.md](DESIGN.md).

## FAQ

**Why can KeepDroid read `/sdcard/Android/data` without root while Android apps cannot?**
Android Scoped Storage blocks ordinary apps from reading other apps' `Android/data` folders, while the `adb shell` user holds `ext_data_rw` permissions on standard Android 11+ builds.

**Why are some files under `/data` or vendor caches still skipped?**
Non-root ADB cannot access private `/data/data` app databases (such as WhatsApp, WeChat, SMS, or system SQLite databases) or certain locked cache files. KeepDroid skips unreadable paths without aborting and logs each path and reason in the audit report.

**What happens when Android has two filenames differing only by case (e.g. `Photo.jpg` and `photo.jpg`) on macOS?**
KeepDroid detects case-insensitive host volumes before transfer, keeps the first filename verbatim, saves colliding siblings with a deterministic hash suffix, records the mapping in `_keepdroid_meta/case-collisions.json`, and verifies against that mapping.

## Roadmap

- Per-device concurrent transfers in Desktop (tracked in [TODO.md](TODO.md))
- Pre-backup destination disk-space warning and custom exclusion rules
- Homebrew Cask / Formula distribution for macOS
- First-class packaging and CI coverage for Linux and Windows

## Contributing & Security

- Contributions are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md) and our [Code of Conduct](CODE_OF_CONDUCT.md).
- Report security vulnerabilities privately via [SECURITY.md](SECURITY.md).
- Maintainer release and macOS signing/notarization steps live in [RELEASING.md](RELEASING.md).

## License

KeepDroid is dual-licensed under either [MIT License](LICENSE-MIT) or [Apache License, Version 2.0](LICENSE-APACHE), at your option. Unless you explicitly state otherwise, any contribution intentionally submitted for inclusion in KeepDroid by you, as defined in the Apache-2.0 license, shall be dual licensed as above, without any additional terms or conditions.
