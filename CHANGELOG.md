# Changelog

All notable changes to KeepDroid are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.0] - 2026-12-29

### Added

- Shared Rust engine `keepdroid-core` with typed `thiserror` error modeling, cooperative `adb` child-process cancellation, and streaming progress events.
- Best-effort storage discovery across `/storage` (primary, multi-user/dual-app, external SD/USB) and full-root `/` with explicit virtual kernel filesystem guards, `/proc/self/mountinfo` bind-mount deduplication, and symlink-loop protection.
- Three backup modes (`snapshot`, `append`, `mirror` with `_keepdroid_removed/<run-id>/` quarantine), fast directory-level `adb pull -a` streaming with automatic per-directory error isolation, and dual incremental comparison modes (fast path + size + mtime tolerance, size-only, and SHA-256/MD5 checksum).
- Lossless case-collision disambiguation for case-insensitive host volumes (such as macOS APFS) recorded in `_keepdroid_meta/case-collisions.json`.
- Independent post-transfer verifier with Unicode NFC normalization, host noise filtering (`.DS_Store`, `Thumbs.db`), and optional SHA-256/MD5 digest verification.
- Shared per-run history ledger under `~/.keepdroid/history/<run-id>/` readable by both CLI and Desktop.
- Standalone bilingual CLI (`keepdroid`) covering `devices`, `scan`, `backup`, `verify`, `history`, `apps`, `files`, and `adb` (including wired USB and wireless ADB pairing/connection plus official global and China-accessible `platform-tools` download channels).
- Lightweight Tauri v2 + React + TypeScript desktop app (`KeepDroid`) with Simplified Chinese / English localization, light/dark themes, color skins, dual-pane Workbench, History, and Settings / ADB setup views.
- Hardened Tauri v2 Content Security Policy, SHA-pinned CI workflows, Dependabot updates, and tag-driven signed/notarized macOS release automation.
