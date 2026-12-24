# KeepDroid — Design & Architecture Specification

> **One-line positioning:** A fast, verifiable, ADB-powered Android full-storage backup & companion file manager for macOS (and cross-platform), built with a single shared Rust core powering both a zero-dependency **CLI** (`keepdroid`) and a lightweight **Tauri v2 Desktop App** (`KeepDroid`).

---

## 1. Problem Statement & Real-World Motivation

Existing Android-to-macOS solutions leave a clear gap for full file-level backup and archival:
- **MTP GUI tools** (e.g., Android File Transfer, OpenMTP, SwiftMTP): Unstable on tens of thousands of files, lack incremental resume/diff verification, and suffer from vendor-specific timestamp quirks.
- **Existing ADB GUI tools** (e.g., DroidDock): Hard-code pruning of `*/Android/data` and `*/Android/obb` (silently skipping high-value user data such as 30+ GiB Xiaomi SoundRecorder recordings in `/sdcard/Android/data/com.android.soundrecorder`), run per-file `adb pull` (slow on massive small-file trees), and persist no transfer history or verification ledger.
- **Existing ADB CLI sync tools** (e.g., `better-adb-sync`): Good for incremental sync, but pull one file per process (slower for initial 30,000+ small-file dumps), require manual `--exclude` tuning for locked system caches, and do not generate an independent byte-exact verification report.
- **Termux + `rsync`**: Cannot read `/sdcard/Android/data` on unrooted Android 11+ devices due to Scoped Storage (`ext_data_rw` is accessible to ADB `shell`, not ordinary apps).

**Real-world benchmark observed on Xiaomi HyperOS (USB 3.x):**
- Directory-level `adb pull -a` stream pulled **26,881 files / 34.01 GiB** (`/sdcard/Android/data`) in **3m 27s** (~252 MB/s on `com.android.soundrecorder`, ~1 min for ~24,000 small files), automatically isolating only 144 locked `com.miui.gallery` widget cache files (26.9 MiB).

---

## 2. Core Design Decisions (Locked)

### 2.1 Product Scope (Full Feature Set — No Artificial V1/V2 Split)
1. **Primary Focus — One-Way Safe Backup & Verification (Read-only on phone)**
   - **Transparent Best-Effort Scanning & Backup Scope**:
     - Default quick preset covers all user storage under `/storage` (`/storage/emulated/0`, multi-user / dual-app profiles like `/storage/emulated/999`, and external SD / USB `/storage/<UUID>`), AND also supports **full-root (`/`) best-effort scan & backup** (or picking any readable outer directories under `/`).
     - **Philosophy**: Scan and copy as much as is readable; **never silently hide or drop directories**. Whenever any path returns `Permission denied` or other read errors (e.g., `/data` on unrooted devices or locked app caches), skip gracefully without aborting and record every inaccessible path + reason explicitly in the audit report.
     - **Technical Loop/Hang Safety Only (Explicit & Logged)**: Automatically guard only against physical infinite loops / hangs — (a) virtual kernel filesystems (`/proc`, `/sys`, `/dev`, `procfs`/`sysfs`/`devtmpfs`) that block or yield infinite streams, and (b) duplicate bind-mounts / symlinks (e.g., `/sdcard`, `/storage/self/primary`, `/mnt/user/0/primary` all pointing to `/storage/emulated/0`) so the same 400GB is not copied multiple times. All exclusions/deduplications are explicitly logged in the report.
   - **No Silent Pruning**: Includes `/sdcard/Android/data` and `/sdcard/Android/obb` by default, with clear visibility and user control.
   - **High-Value Hints & Pre-Backup Checklist**:
     - Highlights known user-data gems inside `Android/data` (e.g., `com.android.soundrecorder`, `com.miui.notes`, `com.mi.earphone/files/AudioRecordData`, etc.).
     - Detects vendor local backup folders (e.g., `/sdcard/MIUI/backup/AllBackup`) and reminds users about non-root private `/data/data` boundaries (WeChat/QQ/SMS/Contacts/Notes DB).
   - **App Inventory & APK Export**: Optional export of installed third-party packages (`installed-apps.json`) and optional `.apk` pulling via `pm path`.
   - **Three Backup Modes**:
     1. **New Archive Snapshot** (fresh dated folder e.g. `device-YYYY-MM-DD/`): Clean point-in-time archive; naturally matches phone 1:1 without touching previous backups.
     2. **Incremental Append-Only** (existing target folder): Copies new/changed/missing files; **never deletes** files on computer (safest against accidental phone deletion; also acts as automatic resume after interruptions).
     3. **Exact Mirror (Phone as Source of Truth)** *(applicable only when syncing into an existing directory)*: Same as incremental, plus handles extra files deleted on phone — defaults to moving extras into a safe quarantine folder `_keepdroid_removed/<timestamp>/` (with explicit confirmation before permanent deletion).
   - **Fast & Resilient Transfer Engine**:
     - Uses directory-level `adb pull -a` persistent streams for empty/new subtrees (maximizing throughput on large small-file trees while preserving `mtime`).
     - Automatic recursive fallback: if a directory `adb pull` exits non-zero (e.g., locked cache files returning `Permission denied`), descends into that directory alone to pull all readable items and logs exact unreadable paths without aborting the backup.
     - File-level skip on resume/incremental runs when destination exists with matching exact byte size (and optional timestamp/checksum comparison).
   - **Independent Verification & Audit Ledger**:
     - **Default (Fast-Strict)**: Independent post-transfer scan comparing phone vs. local file count, exact byte sizes (with Unicode NFC normalization for macOS APFS compatibility), missing files, extra files, and size mismatches.
     - **Optional (Paranoid `--checksum`)**: SHA-256 / MD5 digest verification for critical subsets or full runs.
     - **Shared Persistent History**: Every run (whether triggered by CLI or Desktop) writes structured metadata, logs, and verification reports to `~/.keepdroid/history/<run-id>/`, viewable in both CLI and Desktop.

2. **Secondary Companion — Common Phone File Management**
   - Cleanly separated from the Backup workflow in Desktop UI (and accessible via CLI subcommands):
     - Browse phone directories (including `/storage` roots and optionally `/`), search/filter, view size & date.
     - Copy/download to Mac, upload from Mac to phone, rename, create folder, delete (with confirmation), and preview common media/text files.

3. **ADB Discovery & China/Global-Friendly Setup**
   - **ADB Connection Modes**: Supports both **USB wired ADB** (recommended for 100GB+ full archives) and **Wireless ADB** (Android 11+ Wireless Debugging via `adb pair` / `adb connect` or already-connected TCP devices in `adb devices`), sharing the exact same core commands and permissions.
   - **Auto-Detection Order**:
     1. User-configured path (`~/.keepdroid/config.json`)
     2. App-managed directory (`~/.keepdroid/tools/platform-tools/adb`)
     3. System `PATH`
     4. Common macOS/Windows/Linux locations (`~/Library/Android/sdk/platform-tools/adb`, `/opt/homebrew/bin/adb`, `/usr/local/bin/adb`, `%LOCALAPPDATA%\Android\Sdk\platform-tools\adb.exe`, etc.)
   - **Guided Setup When ADB Is Missing (zh-CN & en-US aware)**:
     - **Automatic Download** with configurable source:
       - Global default: Official Google `platform-tools` download URL.
       - China-friendly mode: Domestic accessible mirror / CDN fallback + HTTP/SOCKS5 proxy support + clear timeout/error reporting (never hangs silently).
     - **Manual Import Fallback**: User can point to an existing `adb` binary or drop a manually downloaded `platform-tools*.zip` into KeepDroid for automatic extraction, verification (`adb version`), and installation into `~/.keepdroid/tools/`.

4. **Internationalization (i18n)**
   - Full **Chinese (简体中文)** and **English** support across both Desktop UI and CLI output/help/reports.
   - Feature parity across languages; China-network download mirror / proxy hints automatically surfaced when locale is `zh-CN` (and selectable in Settings for all locales).

---

## 3. Technical Stack & Workspace Layout

- **Core & CLI**: Rust (Cargo Workspace, minimal dependencies, single static/native binary for `keepdroid`).
- **Desktop**: Tauri v2 + React + TypeScript + Vite (thin UI shell over `keepdroid-core` via Tauri commands & streaming events).
- **Target Platforms**: macOS (Apple Silicon & Intel) first-class; cross-platform architecture ready for Windows & Linux.

```text
keepdroid/
├── Cargo.toml                      # Cargo workspace root
├── DESIGN.md                       # This specification
├── crates/
│   ├── keepdroid-core/              # Shared engine (pure Rust, zero UI coupling)
│   │   └── src/
│   │       ├── lib.rs
│   │       ├── config.rs           # ~/.keepdroid/config.json, locale, ADB path, proxy/mirrors
│   │       ├── adb/                # ADB discovery, downloader/extractor, device listing, shell/pull wrappers
│   │       ├── scanner.rs          # /storage discovery (emulated/0, 999, external), folder sizing, high-value hints
│   │       ├── backup.rs           # Snapshot / Append / Mirror engine, dir-stream pull + recursive error isolation
│   │       ├── verify.rs           # Independent NFC-normalized byte-exact & optional checksum verifier
│   │       ├── apps.rs             # Installed package inventory & optional APK puller
│   │       ├── files.rs            # Companion file-manager ops (ls, pull, push, mkdir, mv, rm, preview)
│   │       ├── history.rs          # Persistent run ledger & JSON/Markdown report storage (~/.keepdroid/history/)
│   │       └── events.rs           # Typed progress/log events shared by CLI renderer & Tauri emitter
│   └── keepdroid-cli/               # Standalone CLI binary (`keepdroid`)
│       └── src/main.rs             # Commands: devices, scan, backup, verify, history, apps, files, adb
└── apps/
    └── desktop/                    # Tauri v2 + React + TypeScript (`KeepDroid`)
        ├── src-tauri/              # Thin Tauri v2 host wrapping keepdroid-core
        └── src/
            ├── views/
            │   ├── BackupView      # Device header, storage scan, mode & directory selection, live progress/log
            │   ├── HistoryView     # Persistent backup history & byte-exact verification audit reports
            │   ├── FilesView       # Companion phone file manager
            │   └── SettingsView    # Language (中文/EN), ADB setup/mirror/proxy, verification defaults
            └── i18n/               # zh-CN & en-US translations
```

---

## 4. Key Implementation Invariants & Edge Cases

1. **Unicode Normalization**: Always normalize paths to NFC when comparing Android (UTF-8 NFC) against macOS APFS (which may return NFD for certain characters).
2. **Large File Count `stat` Execution**: Avoid `find -exec stat {} +` hitting Android `ARG_MAX` limits (use chunked `find ... -print0 | xargs -0 -n 200 stat -c "%s|%Y|%n"` or safe streaming).
3. **Special Filenames**: Handle colons (`:`), spaces, quotes, and non-ASCII characters (e.g., Xiaomi `com.mi.earphone/files/AudioRecordData/2026-02-28 16:14:30.m4a`) via proper shell escaping and clean fallback handling on Windows/macOS.
4. **Ignore Host Metadata Noise**: Filter `.DS_Store` (macOS) and `Thumbs.db` (Windows) when comparing local files against phone files during verification.
5. **Safe Deletion in Mirror Mode**: Never hard-delete extra local files silently; default to quarantine (`_keepdroid_removed/<run-id>/`) or require explicit `--delete` / UI confirmation.
6. **Non-Blocking ADB & Clean Cancellation**: Track child `adb` processes so user cancellation cleanly terminates active pulls without leaving orphaned processes.

---

## 5. Day-One Open-Source Engineering Standards

KeepDroid is built to be public, open-source, and contributor-ready from the very first commit:

1. **Repository Hygiene & Documentation**:
   - Bilingual top-level docs: English `README.md` (primary) + `README.zh-CN.md` (linked cleanly from top), plus `LICENSE` (confirm MIT vs. Apache-2.0 / dual MIT-Apache-2.0 before first commit), `CONTRIBUTING.md`, `SECURITY.md`, and `CHANGELOG.md`.
   - GitHub automation from day one: `.github/workflows/ci.yml` enforcing `cargo fmt --check`, `cargo clippy --workspace --all-targets -- -D warnings`, `cargo test --workspace`, and desktop frontend typecheck/lint/build; plus clean Issue & PR templates.
2. **Code Quality & Documentation Style**:
   - **Rust**: Idiomatic module boundaries, typed library errors (`thiserror` in `keepdroid-core`), clean CLI ergonomics (`clap` + clear `--help` examples), `///` rustdoc comments on all public APIs/modules, and concise "why, not what" comments strictly for non-obvious system invariants (zero redundant filler comments).
   - **TypeScript / React**: `strict: true`, zero `any`, clean i18n key structure, accessible UI components.
   - **Commits**: Conventional Commits (`feat:`, `fix:`, `docs:`, `chore:`, `ci:`) in small, verifiable, reviewable units.
3. **Zero Personal / Machine Leaks**:
   - Never hardcode local usernames, host absolute paths, personal backup directories, device serials, or private credentials anywhere in tracked code, tests, fixtures, docs, or commit messages.

---

## 6. Development & Verification Plan

1. Verify local toolchain (`rustc` / `cargo` with `clippy` & `rustfmt`, `node` & `pnpm`, `adb`, platform build tools).
2. Scaffold Cargo workspace (`keepdroid-core`, `keepdroid-cli`) + Tauri v2 app (`apps/desktop` using `pnpm` and local `@tauri-apps/cli`) + CI & OSS scaffolding.
3. Build and test `keepdroid-core` + `keepdroid-cli` thoroughly with unit tests, Mock ADB edge-case tests, and end-to-end Android Emulator verification.
4. Build `KeepDroid` Desktop UI (bilingual zh-CN / en-US, ADB setup wizard, Backup / History / Files / Settings views) and verify live against the Android Emulator.
