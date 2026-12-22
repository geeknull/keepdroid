//! Behavior-focused integration tests for `droidark-core` using `FakeDeviceBackend`
//! and real temporary host directories.

use std::fs::{self, File};
use std::io::Write;
use std::path::Path;

use droidark_core::adb::backend::{DeviceBackend, FakeDeviceBackend, MountEntry};
use droidark_core::adb::cli_backend::{
    parse_adb_devices_output, parse_shell_stderr_skips, parse_stat_scan_output, shell_escape,
};
use droidark_core::adb::installer::{extract_platform_tools_zip, resolve_download_urls};
use droidark_core::adb::mount::{parse_mountinfo, plan_mount_dedup};
use droidark_core::backup::run_backup;
use droidark_core::config::{ConfigStore, DownloadChannel, DroidArkConfig};
use droidark_core::files::{
    create_folder, delete_entry, download_path, list_directory, preview_file, rename_entry,
    search_entries, upload_path, MAX_TEXT_PREVIEW_BYTES,
};
use droidark_core::history::HistoryStore;
use droidark_core::planner::{build_backup_plan, index_local_backup_dir, resolve_local_paths};
use droidark_core::scanner::{resolve_online_device, scan_device};
use droidark_core::verify::{
    reconcile_verification, reconcile_verification_with_baseline, run_and_record_verification,
    run_verification,
};
use droidark_core::{
    BackupMode, BackupRequest, CancelToken, ChecksumAlgorithm, CoreError, DeviceConnectionKind,
    DeviceInfo, DeviceSerial, DeviceState, ExclusionReason, FilePreview, IncrementalCompareMode,
    InstalledApp, LiveChangeKind, Locale, MirrorExtraPolicy, NormalizedRelPath, NullEventSink,
    RemoteFileEntry, RemotePath, RemoteTreeManifest, RunStatus, ScanScope, SkipReason,
    StorageHintKind, StorageRootKind, VerificationStatus, VerifyLevel, VerifyRequest,
    CASE_COLLISIONS_FILE, INSTALLED_APPS_FILE, META_DIR_NAME, REMOVED_DIR_NAME,
};
use tempfile::tempdir;
use unicode_normalization::UnicodeNormalization;

fn sample_device() -> DeviceInfo {
    DeviceInfo {
        serial: DeviceSerial::parse("TESTDEV001").unwrap(),
        state: DeviceState::Online,
        connection: DeviceConnectionKind::Usb,
        model: Some("TestPhone Pro".to_string()),
        product: Some("test_phone".to_string()),
        device: Some("testdev".to_string()),
        android_version: Some("15".to_string()),
        transport_id: Some("1".to_string()),
    }
}

fn build_rich_fake_phone() -> FakeDeviceBackend {
    let fake = FakeDeviceBackend::new();
    fake.add_device(sample_device());

    // Realistic Android mounts: /storage on tmpfs MUST NOT be pruned; /proc, /sys, /dev,
    // /storage/self, /mnt/runtime/*, and duplicate bind mounts MUST be pruned & logged.
    for mount in [
        MountEntry {
            dev_id: "0:4".into(),
            mount_root: "/".into(),
            mount_point: RemotePath::parse("/proc").unwrap(),
            fstype: "proc".into(),
            source: "proc".into(),
        },
        MountEntry {
            dev_id: "0:18".into(),
            mount_root: "/".into(),
            mount_point: RemotePath::parse("/sys").unwrap(),
            fstype: "sysfs".into(),
            source: "sysfs".into(),
        },
        MountEntry {
            dev_id: "0:19".into(),
            mount_root: "/".into(),
            mount_point: RemotePath::parse("/storage").unwrap(),
            fstype: "tmpfs".into(),
            source: "tmpfs".into(),
        },
        MountEntry {
            dev_id: "0:55".into(),
            mount_root: "/0".into(),
            mount_point: RemotePath::parse("/storage/emulated/0").unwrap(),
            fstype: "fuse".into(),
            source: "/dev/fuse".into(),
        },
        MountEntry {
            dev_id: "0:55".into(),
            mount_root: "/0".into(),
            mount_point: RemotePath::parse("/mnt/runtime/full/emulated/0").unwrap(),
            fstype: "fuse".into(),
            source: "/dev/fuse".into(),
        },
        MountEntry {
            dev_id: "0:55".into(),
            mount_root: "/0".into(),
            mount_point: RemotePath::parse("/custom_bind/storage0").unwrap(),
            fstype: "fuse".into(),
            source: "/dev/fuse".into(),
        },
    ] {
        fake.add_mount(mount);
    }

    // Virtual kernel dirs + duplicate mount targets + symlinks
    fake.add_file("/proc/cpuinfo", b"infinite".to_vec(), 1_700_000_000, true);
    fake.add_file("/sys/power/state", b"mem".to_vec(), 1_700_000_000, true);
    fake.add_file("/dev/zero", b"zero".to_vec(), 1_700_000_000, true);
    fake.add_symlink("/sdcard", "/storage/self/primary");
    fake.add_symlink("/storage/emulated/0/loop_link", "/storage/emulated/0");
    fake.add_file(
        "/custom_bind/storage0/dup.txt",
        b"duplicate".to_vec(),
        1_700_000_000,
        true,
    );

    // Outer `/` readable directory + unreadable `/data/data`
    fake.add_file(
        "/etc/hosts",
        b"127.0.0.1 localhost\n".to_vec(),
        1_700_000_100,
        true,
    );
    fake.add_dir("/data/data", false);
    fake.add_file(
        "/data/data/secret.db",
        b"private".to_vec(),
        1_700_000_100,
        false,
    );

    // Primary storage (/storage/emulated/0), including Android/data gems, locked gallery cache,
    // vendor backup folder, and special filenames (colons, spaces, quotes, Chinese).
    fake.add_file(
        "/storage/emulated/0/DCIM/Camera/IMG_001.jpg",
        b"jpeg-bytes-001".to_vec(),
        1_700_000_200,
        true,
    );
    fake.add_file(
        "/storage/emulated/0/DCIM/Camera/IMG_002.jpg",
        b"jpeg-bytes-002-extra".to_vec(),
        1_700_000_201,
        true,
    );
    fake.add_file(
        "/storage/emulated/0/Android/data/com.android.soundrecorder/files/会议录音 2026-02-28 16:14:30.m4a",
        b"important-voice-recording-data".to_vec(),
        1_700_000_300,
        true,
    );
    fake.add_file(
        "/storage/emulated/0/Android/data/com.miui.gallery/cache/widget_lock.bin",
        b"locked-widget".to_vec(),
        1_700_000_301,
        false, // Readable dir, locked file: triggers fast-stream fallback + recursive isolation!
    );
    fake.add_file(
        "/storage/emulated/0/Android/obb/com.example.game/main.1.obb",
        b"game-obb-payload".to_vec(),
        1_700_000_302,
        true,
    );
    fake.add_file(
        "/storage/emulated/0/MIUI/backup/AllBackup/20260228/notes.bak",
        b"vendor-notes-backup".to_vec(),
        1_700_000_303,
        true,
    );

    // Multi-user / dual-app storage (/storage/emulated/999) and external SD card
    fake.add_file(
        "/storage/emulated/999/Documents/dual_app_doc.txt",
        b"dual-app-content".to_vec(),
        1_700_000_400,
        true,
    );
    fake.add_file(
        "/storage/ABCD-1234/Music/track's \"1\".flac",
        b"external-sd-audio".to_vec(),
        1_700_000_500,
        true,
    );

    fake.add_app(InstalledApp {
        package_name: "com.example.notes".to_string(),
        apk_paths: vec![
            RemotePath::parse("/data/app/com.example.notes/base.apk").unwrap(),
            RemotePath::parse("/data/app/com.example.notes/split_arm64.apk").unwrap(),
        ],
        version_name: Some("2.1.0".to_string()),
        version_code: Some("201".to_string()),
    });
    fake.add_file(
        "/data/app/com.example.notes/base.apk",
        b"PK-base-apk".to_vec(),
        1_700_000_600,
        true,
    );
    fake.add_file(
        "/data/app/com.example.notes/split_arm64.apk",
        b"PK-split-apk".to_vec(),
        1_700_000_601,
        true,
    );

    fake
}

#[tokio::test]
async fn multi_storage_and_full_root_scan_deduplicate_mounts_and_preserve_android_data() {
    let fake = build_rich_fake_phone();
    let cancel = CancelToken::new();
    let device = resolve_online_device(&fake, None, &cancel).await.unwrap();

    // 1. AllUserStorage discovers primary (0), secondary (999), and external (ABCD-1234).
    let storage_scan = scan_device(
        &fake,
        &device,
        &ScanScope::AllUserStorage,
        Locale::EnUs,
        &cancel,
        &NullEventSink,
    )
    .await
    .unwrap();

    let kinds: Vec<StorageRootKind> = storage_scan.report.roots.iter().map(|r| r.kind).collect();
    assert_eq!(
        kinds,
        vec![
            StorageRootKind::PrimaryEmulated,
            StorageRootKind::SecondaryUserEmulated,
            StorageRootKind::ExternalRemovable,
        ]
    );
    assert!(storage_scan
        .manifest
        .files
        .iter()
        .any(|f| f.path.as_str().contains("com.android.soundrecorder")));
    assert!(storage_scan
        .manifest
        .files
        .iter()
        .any(|f| f.path.as_str().contains("Android/obb/com.example.game")));
    assert!(storage_scan
        .report
        .hints
        .iter()
        .any(|h| h.kind == StorageHintKind::HighValueAndroidData));
    assert!(storage_scan
        .report
        .hints
        .iter()
        .any(|h| h.kind == StorageHintKind::VendorLocalBackup));
    assert!(storage_scan
        .report
        .hints
        .iter()
        .any(|h| h.kind == StorageHintKind::NonRootPrivateDataBoundary));

    // Symlink loop must be recorded in excluded and never followed.
    assert!(storage_scan.report.excluded.iter().any(|e| {
        e.path.as_str() == "/storage/emulated/0/loop_link"
            && matches!(e.reason, ExclusionReason::SymlinkAlias { .. })
    }));

    // 2. FullRoot `/` scan includes outer `/etc/hosts`, logs `/data/data` as permission-denied skip,
    // guards `/proc`, `/sys`, `/dev`, and deduplicates `/custom_bind/storage0` and `/sdcard`.
    let root_scan = scan_device(
        &fake,
        &device,
        &ScanScope::FullRoot,
        Locale::ZhCn,
        &cancel,
        &NullEventSink,
    )
    .await
    .unwrap();

    assert!(root_scan
        .manifest
        .files
        .iter()
        .any(|f| f.path.as_str() == "/etc/hosts"));
    assert!(!root_scan
        .manifest
        .files
        .iter()
        .any(|f| f.path.as_str().starts_with("/proc")
            || f.path.as_str().starts_with("/sys")
            || f.path.as_str().starts_with("/dev")
            || f.path.as_str().starts_with("/custom_bind/storage0")));
    assert!(root_scan
        .report
        .skipped
        .iter()
        .any(|s| s.path.as_str() == "/data/data" && s.reason == SkipReason::PermissionDenied));
    assert!(root_scan.report.excluded.iter().any(|e| {
        e.path.as_str() == "/proc" && matches!(e.reason, ExclusionReason::VirtualKernelFs { .. })
    }));
    assert!(root_scan.report.excluded.iter().any(|e| {
        e.path.as_str() == "/custom_bind/storage0"
            && matches!(e.reason, ExclusionReason::DuplicateMount { .. })
    }));
    assert!(root_scan.report.excluded.iter().any(|e| {
        e.path.as_str() == "/sdcard" && matches!(e.reason, ExclusionReason::SymlinkAlias { .. })
    }));
}

#[tokio::test]
async fn snapshot_backup_isolates_locked_cache_verifies_and_persists_shared_history() {
    let fake = build_rich_fake_phone();
    let cancel = CancelToken::new();
    let device = resolve_online_device(&fake, None, &cancel).await.unwrap();

    let tmp = tempdir().unwrap();
    let backup_root = tmp.path().join("backups");
    let history = HistoryStore::open_at(tmp.path().join("history"));

    let req = BackupRequest {
        serial: device.serial.clone(),
        scope: ScanScope::AllUserStorage,
        mode: BackupMode::NewSnapshot {
            dest_root: backup_root,
            folder_name: Some("snap-01".to_string()),
        },
        incremental_mode: IncrementalCompareMode::default(),
        verify_after_backup: true,
        verify_level: VerifyLevel::Checksum {
            algorithm: ChecksumAlgorithm::Sha256,
        },
        export_app_inventory: true,
        export_apks: true,
        locale: Locale::ZhCn,
    };

    let record = run_backup(
        &fake,
        &history,
        &device,
        &req,
        "cli",
        &cancel,
        &NullEventSink,
    )
    .await
    .unwrap();

    // Locked gallery widget cache was isolated and logged without aborting the backup.
    assert_eq!(record.status, RunStatus::CompletedWithWarnings);
    let summary = record.backup.as_ref().unwrap();
    assert!(summary.isolated_error_dirs >= 1);
    assert!(summary.skipped.iter().any(|s| {
        s.path.as_str().ends_with("widget_lock.bin") && s.reason == SkipReason::PermissionDenied
    }));

    // Readable high-value recording, OBB, dual-app file, and external SD file were copied.
    let dest = &record.destination;
    assert!(dest
        .join("storage/emulated/0/Android/data/com.android.soundrecorder/files/会议录音 2026-02-28 16:14:30.m4a")
        .is_file());
    assert!(dest
        .join("storage/emulated/0/Android/obb/com.example.game/main.1.obb")
        .is_file());
    assert!(dest
        .join("storage/emulated/999/Documents/dual_app_doc.txt")
        .is_file());
    assert!(dest
        .join("storage/ABCD-1234/Music/track's \"1\".flac")
        .is_file());

    // App inventory and both split APKs exported into `_droidark_meta/`.
    assert!(dest.join(META_DIR_NAME).join(INSTALLED_APPS_FILE).is_file());
    assert!(dest
        .join(META_DIR_NAME)
        .join("apks/com.example.notes/base.apk")
        .is_file());
    assert!(dest
        .join(META_DIR_NAME)
        .join("apks/com.example.notes/split_arm64.apk")
        .is_file());

    // Independent SHA-256 verification passed with logged skips.
    let ver = record.verification.as_ref().unwrap();
    assert_eq!(ver.status, VerificationStatus::PassedWithSkipped);
    assert!(ver.missing_on_local.is_empty());
    assert!(ver.size_mismatches.is_empty());
    assert!(ver.checksum_mismatches.is_empty());
    assert_eq!(ver.matched_files, 7);

    // Shared history ledger loads cleanly and renders dynamically in both locales.
    let loaded_runs = history.list_runs().unwrap();
    assert_eq!(loaded_runs.len(), 1);
    assert_eq!(loaded_runs[0].run_id, record.run_id);
    let md_zh = history
        .load_report_markdown(&record.run_id, Locale::ZhCn)
        .unwrap();
    assert!(md_zh.contains("DroidArk 备份与校验审计报告"));
    assert!(md_zh.contains("widget_lock.bin"));
    let md_en = history
        .load_report_markdown(&record.run_id, Locale::EnUs)
        .unwrap();
    assert!(md_en.contains("DroidArk Audit Report"));
    assert!(md_en.contains("widget_lock.bin"));
}

#[tokio::test]
async fn incremental_append_fast_and_checksum_modes_and_mirror_quarantine_safety() {
    let fake = FakeDeviceBackend::new();
    fake.add_device(sample_device());
    fake.add_file(
        "/storage/emulated/0/Docs/same_size.txt",
        b"AAAA".to_vec(),
        1_700_000_100,
        true,
    );
    fake.add_file(
        "/storage/emulated/0/Docs/keep.txt",
        b"keep-me".to_vec(),
        1_700_000_100,
        true,
    );
    fake.add_file(
        "/storage/emulated/0/Docs/to_delete.txt",
        b"will-be-deleted-on-phone".to_vec(),
        1_700_000_100,
        true,
    );
    fake.add_file(
        "/storage/emulated/0/Protected/important.txt",
        b"must-survive-unreadable-scan".to_vec(),
        1_700_000_100,
        true,
    );

    let cancel = CancelToken::new();
    let device = resolve_online_device(&fake, None, &cancel).await.unwrap();
    let tmp = tempdir().unwrap();
    let target_dir = tmp.path().join("sync-target");
    let history = HistoryStore::open_at(tmp.path().join("history"));

    // Mirror mode MUST fail when target directory does not exist yet.
    let bad_mirror_req = BackupRequest {
        serial: device.serial.clone(),
        scope: ScanScope::AllUserStorage,
        mode: BackupMode::ExactMirror {
            target_dir: target_dir.clone(),
            extra_policy: MirrorExtraPolicy::Quarantine,
        },
        incremental_mode: IncrementalCompareMode::default(),
        verify_after_backup: false,
        verify_level: VerifyLevel::FastStrict,
        export_app_inventory: false,
        export_apks: false,
        locale: Locale::EnUs,
    };
    let err = run_backup(
        &fake,
        &history,
        &device,
        &bad_mirror_req,
        "cli",
        &cancel,
        &NullEventSink,
    )
    .await
    .unwrap_err();
    assert!(matches!(err, CoreError::InvalidTargetDirectory { .. }));

    // Initial append populates target_dir.
    let append_req = BackupRequest {
        serial: device.serial.clone(),
        scope: ScanScope::AllUserStorage,
        mode: BackupMode::IncrementalAppend {
            target_dir: target_dir.clone(),
        },
        incremental_mode: IncrementalCompareMode::Fast {
            mtime_tolerance_secs: 2,
        },
        verify_after_backup: true,
        verify_level: VerifyLevel::FastStrict,
        export_app_inventory: false,
        export_apks: false,
        locale: Locale::EnUs,
    };
    let first = run_backup(
        &fake,
        &history,
        &device,
        &append_req,
        "cli",
        &cancel,
        &NullEventSink,
    )
    .await
    .unwrap();
    assert_eq!(first.status, RunStatus::Completed);

    // Add host OS metadata noise (.DS_Store) and simulate:
    // 1. In-place same-size edit on phone with same mtime (`AAAA` -> `BBBB`).
    // 2. Deleting `to_delete.txt` on phone.
    // 3. `/storage/emulated/0/Protected` temporarily becoming unreadable (PermissionDenied).
    fs::write(target_dir.join("storage/emulated/0/.DS_Store"), b"finder").unwrap();
    fake.add_file(
        "/storage/emulated/0/Docs/same_size.txt",
        b"BBBB".to_vec(),
        1_700_000_100, // identical mtime and size!
        true,
    );
    fake.delete_node("/storage/emulated/0/Docs/to_delete.txt");
    fake.add_dir("/storage/emulated/0/Protected", false);

    // Fast incremental append skips `same_size.txt` (identical size & mtime) and never deletes local extras.
    let second_fast = run_backup(
        &fake,
        &history,
        &device,
        &append_req,
        "cli",
        &cancel,
        &NullEventSink,
    )
    .await
    .unwrap();
    assert_eq!(
        fs::read(target_dir.join("storage/emulated/0/Docs/same_size.txt")).unwrap(),
        b"AAAA"
    );
    assert!(target_dir
        .join("storage/emulated/0/Docs/to_delete.txt")
        .is_file());
    assert!(second_fast.backup.as_ref().unwrap().files_skipped_unchanged >= 2);

    // Strict Checksum incremental + ExactMirror (Quarantine):
    // - Detects and updates `same_size.txt` to `BBBB`
    // - Moves `to_delete.txt` into `_droidark_removed/<run-id>/...` (NOT hard deleted)
    // - Ignores `.DS_Store`
    // - PROTECTS `Protected/important.txt` because `/storage/emulated/0/Protected` was unreadable!
    let mirror_checksum_req = BackupRequest {
        serial: device.serial.clone(),
        scope: ScanScope::AllUserStorage,
        mode: BackupMode::ExactMirror {
            target_dir: target_dir.clone(),
            extra_policy: MirrorExtraPolicy::Quarantine,
        },
        incremental_mode: IncrementalCompareMode::Checksum {
            algorithm: ChecksumAlgorithm::Sha256,
        },
        verify_after_backup: true,
        verify_level: VerifyLevel::Checksum {
            algorithm: ChecksumAlgorithm::Sha256,
        },
        export_app_inventory: false,
        export_apks: false,
        locale: Locale::EnUs,
    };
    let third = run_backup(
        &fake,
        &history,
        &device,
        &mirror_checksum_req,
        "desktop",
        &cancel,
        &NullEventSink,
    )
    .await
    .unwrap();

    assert_eq!(
        fs::read(target_dir.join("storage/emulated/0/Docs/same_size.txt")).unwrap(),
        b"BBBB"
    );
    assert!(!target_dir
        .join("storage/emulated/0/Docs/to_delete.txt")
        .exists());
    let quarantined = target_dir
        .join(REMOVED_DIR_NAME)
        .join(third.run_id.as_str())
        .join("storage/emulated/0/Docs/to_delete.txt");
    assert!(quarantined.is_file());
    // Protected file MUST NOT be quarantined when its remote parent failed to scan!
    assert!(target_dir
        .join("storage/emulated/0/Protected/important.txt")
        .is_file());
    assert!(target_dir.join("storage/emulated/0/.DS_Store").is_file());
}

#[test]
fn unicode_nfc_normalization_and_lossless_case_collision_resolution() {
    // 1. APFS NFD local filename matches Android NFC remote filename.
    let tmp = tempdir().unwrap();
    let local_root = tmp.path();
    let nfc_name = "café.txt";
    let nfd_name: String = nfc_name.nfd().collect();
    assert_ne!(nfc_name.as_bytes(), nfd_name.as_bytes());

    let dir = local_root.join("storage/emulated/0/Notes");
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join(&nfd_name), b"bonjour").unwrap();
    fs::write(dir.join(".DS_Store"), b"noise").unwrap();
    fs::write(dir.join("Thumbs.db"), b"noise").unwrap();

    let remote_manifest = droidark_core::RemoteTreeManifest {
        files: vec![RemoteFileEntry {
            path: RemotePath::parse(format!("/storage/emulated/0/Notes/{nfc_name}")).unwrap(),
            size_bytes: 7,
            mtime_secs: 1_700_000_000,
        }],
        directories: vec![RemotePath::parse("/storage/emulated/0/Notes").unwrap()],
        excluded: Vec::new(),
        skipped: Vec::new(),
    };
    let local_index = index_local_backup_dir(local_root, &[]);
    let report = reconcile_verification(
        &remote_manifest,
        &local_index,
        local_root,
        &ScanScope::AllUserStorage,
        VerifyLevel::FastStrict,
        &[],
        Vec::new(),
        None,
        None,
        5,
    );
    assert_eq!(report.status, VerificationStatus::Passed);
    assert_eq!(report.matched_files, 1);
    assert!(report.missing_on_local.is_empty());
    assert!(report.extra_on_local.is_empty());

    // 2. Case-insensitive host collision: Photo.jpg and photo.jpg both preserved losslessly.
    let colliding_files = vec![
        RemoteFileEntry {
            path: RemotePath::parse("/storage/emulated/0/DCIM/Photo.jpg").unwrap(),
            size_bytes: 10,
            mtime_secs: 1_700_000_000,
        },
        RemoteFileEntry {
            path: RemotePath::parse("/storage/emulated/0/DCIM/photo.jpg").unwrap(),
            size_bytes: 20,
            mtime_secs: 1_700_000_000,
        },
    ];

    let (map, collisions) = resolve_local_paths(&colliding_files, true, false);
    assert_eq!(collisions.len(), 1);
    let p_upper = map[&colliding_files[0].path].clone();
    let p_lower = map[&colliding_files[1].path].clone();
    assert_eq!(p_upper, "storage/emulated/0/DCIM/Photo.jpg");
    assert!(p_lower.contains("__droidark_case_"));
    assert!(p_lower.ends_with(".jpg"));

    // Write both files and verify the reverse-mapped local index matches both remote files cleanly.
    let case_root = tmp.path().join("case-backup");
    fs::create_dir_all(case_root.join("storage/emulated/0/DCIM")).unwrap();
    fs::write(case_root.join(&p_upper), vec![1u8; 10]).unwrap();
    fs::write(case_root.join(&p_lower), vec![2u8; 20]).unwrap();
    fs::create_dir_all(case_root.join(META_DIR_NAME)).unwrap();
    fs::write(
        case_root.join(META_DIR_NAME).join(CASE_COLLISIONS_FILE),
        serde_json::to_string_pretty(&collisions).unwrap(),
    )
    .unwrap();

    let case_manifest = droidark_core::RemoteTreeManifest {
        files: colliding_files,
        directories: vec![RemotePath::parse("/storage/emulated/0/DCIM").unwrap()],
        excluded: Vec::new(),
        skipped: Vec::new(),
    };
    let plan = build_backup_plan(
        &case_manifest,
        &index_local_backup_dir(&case_root, &collisions),
        &case_root,
        &BackupMode::IncrementalAppend {
            target_dir: case_root.clone(),
        },
        IncrementalCompareMode::SizeOnly,
        true,
    );
    assert_eq!(plan.skipped_unchanged_files, 2);

    let case_ver = reconcile_verification(
        &case_manifest,
        &index_local_backup_dir(&case_root, &collisions),
        &case_root,
        &ScanScope::AllUserStorage,
        VerifyLevel::FastStrict,
        &[],
        collisions,
        None,
        None,
        3,
    );
    assert_eq!(case_ver.status, VerificationStatus::Passed);
    assert_eq!(case_ver.matched_files, 2);
}

#[tokio::test]
async fn companion_file_manager_and_standalone_verify_work_end_to_end() {
    let fake = build_rich_fake_phone();
    let cancel = CancelToken::new();
    let device = resolve_online_device(&fake, None, &cancel).await.unwrap();
    let tmp = tempdir().unwrap();

    // Browse `/` outer directory and primary storage.
    let root_list = list_directory(&fake, &device.serial, &RemotePath::root(), &cancel)
        .await
        .unwrap();
    assert!(root_list.entries.iter().any(|e| e.name == "etc"));

    // Create folder, upload file, rename, search, preview, download, delete.
    let folder = RemotePath::parse("/storage/emulated/0/WorkDrop").unwrap();
    create_folder(&fake, &device.serial, &folder, &cancel)
        .await
        .unwrap();

    let local_src = tmp.path().join("hello.json");
    fs::write(&local_src, br#"{"ok":true}"#).unwrap();
    let remote_file = folder.join("hello.json").unwrap();
    upload_path(&fake, &device.serial, &local_src, &remote_file, &cancel)
        .await
        .unwrap();

    let renamed = folder.join("renamed.json").unwrap();
    rename_entry(&fake, &device.serial, &remote_file, &renamed, &cancel)
        .await
        .unwrap();

    let hits = search_entries(
        &fake,
        &device.serial,
        &RemotePath::parse("/storage/emulated/0").unwrap(),
        "renamed",
        20,
        &cancel,
    )
    .await
    .unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].path, renamed);

    // Inline text preview works within size cap and rejects oversized files cleanly.
    let preview = preview_file(&fake, &device.serial, &renamed, 11, &cancel)
        .await
        .unwrap();
    assert!(matches!(preview, FilePreview::Text { ref content, .. } if content.contains("true")));

    let oversized = preview_file(
        &fake,
        &device.serial,
        &renamed,
        MAX_TEXT_PREVIEW_BYTES + 1,
        &cancel,
    )
    .await
    .unwrap();
    assert!(matches!(oversized, FilePreview::TooLarge { .. }));

    let dl_dest = tmp.path().join("downloaded.json");
    download_path(&fake, &device.serial, &renamed, &dl_dest, false, &cancel)
        .await
        .unwrap();
    assert_eq!(fs::read(&dl_dest).unwrap(), br#"{"ok":true}"#);

    delete_entry(&fake, &device.serial, &folder, &cancel)
        .await
        .unwrap();

    // Standalone verify persists a Verify run record into shared history.
    let local_verify_dir = tmp.path().join("verify-local");
    fs::create_dir_all(local_verify_dir.join("etc")).unwrap();
    fs::write(local_verify_dir.join("etc/hosts"), b"127.0.0.1 localhost\n").unwrap();
    let history = HistoryStore::open_at(tmp.path().join("history"));
    let verify_req = VerifyRequest {
        serial: device.serial.clone(),
        local_dir: local_verify_dir.clone(),
        scope: None, // Automatically inferred as `/etc` from local dir layout!
        level: VerifyLevel::FastStrict,
        known_skipped: Vec::new(),
        locale: Locale::EnUs,
    };
    let rec = run_and_record_verification(
        &fake,
        &history,
        &device,
        &verify_req,
        "cli",
        &cancel,
        &NullEventSink,
    )
    .await
    .unwrap();
    assert_eq!(rec.status, RunStatus::Completed);
    assert_eq!(
        rec.verification.as_ref().unwrap().status,
        VerificationStatus::Passed
    );

    // Also test direct verification failure detection when local file is corrupted.
    fs::write(local_verify_dir.join("etc/hosts"), b"corrupted").unwrap();
    let bad_report = run_verification(&fake, &device, &verify_req, &cancel, &NullEventSink)
        .await
        .unwrap();
    assert_eq!(bad_report.status, VerificationStatus::Failed);
    assert_eq!(bad_report.size_mismatches.len(), 1);
}

#[tokio::test]
async fn wireless_adb_parsers_china_mirrors_config_and_zip_slip_guard() {
    // 1. Wireless ADB command delegation on backend.
    let fake = FakeDeviceBackend::new();
    let cancel = CancelToken::new();
    let pair_msg = fake
        .pair_wireless("192.168.1.50:37123", "482910", &cancel)
        .await
        .unwrap();
    assert!(pair_msg.contains("paired"));
    let conn_msg = fake
        .connect_wireless("192.168.1.50:42555", &cancel)
        .await
        .unwrap();
    assert!(conn_msg.contains("connected"));
    assert_eq!(fake.wireless_history().len(), 2);

    // 2. `adb devices -l` parsing across USB, Wireless TCP, Emulator, and Unauthorized states.
    let sample_devices_out = "\
List of devices attached
ABC1234567             device usb:1-1 product:coral model:Pixel_8 device:shiba transport_id:2
192.168.1.50:42555     device product:houji model:Xiaomi_14 device:houji transport_id:4
emulator-5554          device product:sdk_gphone64_arm64 model:sdk_gphone64_arm64 device:emu64a transport_id:1
UNAUTH999              unauthorized transport_id:5
";
    let parsed = parse_adb_devices_output(sample_devices_out);
    assert_eq!(parsed.len(), 4);
    assert_eq!(parsed[0].connection, DeviceConnectionKind::Usb);
    assert_eq!(parsed[0].model.as_deref(), Some("Pixel 8"));
    assert_eq!(parsed[1].connection, DeviceConnectionKind::WirelessTcp);
    assert_eq!(parsed[2].connection, DeviceConnectionKind::Emulator);
    assert_eq!(parsed[3].state, DeviceState::Unauthorized);

    // 3. Shell escaping and `stat` / `find` parser with colons, quotes, pipes, and stderr skips.
    assert_eq!(
        shell_escape("/sdcard/it's 16:14:30|a$b.m4a"),
        "'/sdcard/it'\\''s 16:14:30|a$b.m4a'"
    );
    let stat_out = "\
regular file|42|1700000000|/storage/emulated/0/Audio/2026-02-28 16:14:30|pipe.m4a
regular empty file|0|1700000001|/storage/emulated/0/.nomedia
directory|4096|1700000002|/storage/emulated/0/Audio
symbolic link|15|1700000003|/sdcard
";
    let (files, dirs, symlinks) = parse_stat_scan_output(stat_out);
    assert_eq!(files.len(), 2);
    assert_eq!(
        files[0].path.as_str(),
        "/storage/emulated/0/Audio/2026-02-28 16:14:30|pipe.m4a"
    );
    assert_eq!(dirs.len(), 1);
    assert_eq!(symlinks.len(), 1);

    let skips = parse_shell_stderr_skips(
        "find: '/data/system': Permission denied\nstat: /data/misc: Permission denied\nstat: Needs 1 argument\n",
    );
    assert_eq!(skips.len(), 2);
    assert_eq!(skips[0].path.as_str(), "/data/system");
    assert_eq!(skips[1].path.as_str(), "/data/misc");

    // 4. Mountinfo parser + China mirror channel resolution.
    let mountinfo = "12 1 0:4 / /proc rw,relatime - proc proc rw\n\
                     34 1 0:50 / /storage rw,nosuid - tmpfs tmpfs rw\n\
                     35 34 0:51 /0 /storage/emulated/0 rw - fuse /dev/fuse rw\n\
                     36 34 0:51 /0 /mnt/user/0/emulated/0 rw - fuse /dev/fuse rw\n";
    let parsed_mounts = parse_mountinfo(mountinfo);
    assert_eq!(parsed_mounts.len(), 4);
    let plan = plan_mount_dedup(
        &parsed_mounts,
        &ScanScope::FullRoot,
        &[RemotePath::parse("/storage/emulated/0").unwrap()],
    );
    assert!(!plan
        .prune_paths
        .iter()
        .any(|p| p.as_str() == "/storage" || p.as_str() == "/storage/emulated/0"));
    assert!(plan.prune_paths.iter().any(|p| p.as_str() == "/proc"));
    assert!(plan.prune_paths.iter().any(|p| p.as_str() == "/mnt/user"));

    let zh_auto_urls = resolve_download_urls(&DownloadChannel::Auto, Locale::ZhCn);
    assert!(zh_auto_urls[0].url.contains("dl.google.com"));
    assert!(zh_auto_urls[1].url.contains("googledownloads.cn"));
    assert!(zh_auto_urls[2].url.contains("mirrors.cloud.tencent.com"));

    let zh_china_urls = resolve_download_urls(&DownloadChannel::ChinaFast, Locale::ZhCn);
    assert!(zh_china_urls[0].url.contains("googledownloads.cn"));
    assert!(zh_china_urls[1].url.contains("mirrors.cloud.tencent.com"));
    assert!(zh_china_urls[2].url.contains("dl.google.com"));

    let en_urls = resolve_download_urls(&DownloadChannel::GlobalOfficial, Locale::EnUs);
    assert!(en_urls[0].url.contains("dl.google.com"));

    // 5. Atomic ConfigStore round-trip.
    let tmp = tempdir().unwrap();
    let cfg_store = ConfigStore::open_at(tmp.path().join("home"));
    let cfg = DroidArkConfig {
        locale: Locale::ZhCn,
        proxy_url: Some("http://127.0.0.1:7890".to_string()),
        ..DroidArkConfig::default()
    };
    cfg_store.save(&cfg).unwrap();
    let reloaded = cfg_store.load().unwrap();
    assert_eq!(reloaded, cfg);

    // 6. Zip Slip traversal archive is strictly rejected by `extract_platform_tools_zip`.
    let bad_zip_path = tmp.path().join("evil.zip");
    create_zip_with_entry(&bad_zip_path, "../escape.sh", b"#!/bin/sh\necho nope\n");
    let zip_err =
        extract_platform_tools_zip(&bad_zip_path, &tmp.path().join("tools"), "test").unwrap_err();
    assert!(matches!(zip_err, CoreError::ArchiveSecurityError { .. }));

    // 7. NormalizedRelPath boundary check.
    assert_eq!(
        NormalizedRelPath::from_raw("\\storage\\emulated\\0\\a.txt").as_str(),
        "storage/emulated/0/a.txt"
    );
}

#[tokio::test]
async fn streaming_backup_heals_silent_adb_dir_pull_omissions_and_emits_queue_events() {
    let fake = FakeDeviceBackend::new();
    fake.add_device(sample_device());

    // Simulate both real Android 13 SELinux `adb pull` silent-exit-0 omissions:
    // 1. Recoverable subdirectory file (like `/vendor/lib/rfsa/adsp/libdsp.so`): omitted by dir pull,
    //    succeeds when retried via direct `pull_file`.
    fake.add_file(
        "/vendor/lib/rfsa/adsp/libdsp.so",
        b"dsp-blob".to_vec(),
        1_700_000_000,
        true,
    );
    fake.add_file(
        "/vendor/lib/rfsa/adsp/libnn.so",
        b"nn-blob".to_vec(),
        1_700_000_000,
        true,
    );
    fake.add_file(
        "/vendor/lib/rfsa/other.txt",
        b"ok".to_vec(),
        1_700_000_000,
        true,
    );
    fake.add_silent_dir_pull_omission("/vendor/lib/rfsa/adsp/libdsp.so", false);

    // Sibling files OUTSIDE the requested subtrees must NEVER be pulled via ancestor promotion.
    fake.add_file(
        "/system/bin/unrelated_tool",
        b"do-not-pull".to_vec(),
        1_700_000_000,
        true,
    );
    fake.add_file(
        "/vendor/unrelated_blob.bin",
        b"do-not-pull".to_vec(),
        1_700_000_000,
        true,
    );

    // 2. `adbd`-denied file (like `/system/etc/task_profiles/cgroups_28.json`): visible to `shell`,
    //    silently omitted by dir pull, returns PermissionDenied on direct `pull_file`.
    fake.add_file(
        "/system/etc/task_profiles/task_profiles_28.json",
        b"{}".to_vec(),
        1_700_000_000,
        true,
    );
    fake.add_file(
        "/system/etc/task_profiles/cgroups_28.json",
        b"locked".to_vec(),
        1_700_000_000,
        true,
    );
    fake.add_silent_dir_pull_omission("/system/etc/task_profiles/cgroups_28.json", true);

    let cancel = CancelToken::new();
    let device = resolve_online_device(&fake, None, &cancel).await.unwrap();
    let tmp = tempdir().unwrap();
    let history = HistoryStore::open_at(tmp.path().join("history"));

    let recorded_events = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let sink_events = recorded_events.clone();
    let sink = droidark_core::events::CallbackEventSink::new(move |ev| {
        sink_events.lock().unwrap().push(ev);
    });

    let req = BackupRequest {
        serial: device.serial.clone(),
        scope: ScanScope::CustomPaths {
            paths: vec![
                RemotePath::parse("/vendor/lib/rfsa").unwrap(),
                RemotePath::parse("/system/etc/task_profiles").unwrap(),
            ],
        },
        mode: BackupMode::NewSnapshot {
            dest_root: tmp.path().join("out"),
            folder_name: Some("heal-test".to_string()),
        },
        incremental_mode: IncrementalCompareMode::default(),
        verify_after_backup: true,
        verify_level: VerifyLevel::FastStrict,
        export_app_inventory: false,
        export_apks: false,
        locale: Locale::ZhCn,
    };

    let record = run_backup(&fake, &history, &device, &req, "desktop", &cancel, &sink)
        .await
        .unwrap();

    // Recoverable silent omission was automatically healed onto host disk.
    assert!(record
        .destination
        .join("vendor/lib/rfsa/adsp/libdsp.so")
        .is_file());
    assert!(record
        .destination
        .join("vendor/lib/rfsa/adsp/libnn.so")
        .is_file());
    assert!(record
        .destination
        .join("system/etc/task_profiles/task_profiles_28.json")
        .is_file());

    // `adbd`-denied file was NOT copied and WAS transparently logged as PermissionDenied.
    assert!(!record
        .destination
        .join("system/etc/task_profiles/cgroups_28.json")
        .exists());
    // Ancestor-scope escape guard: files outside requested subtrees were NOT pulled.
    assert!(!record
        .destination
        .join("system/bin/unrelated_tool")
        .exists());
    assert!(!record
        .destination
        .join("vendor/unrelated_blob.bin")
        .exists());
    let summary = record.backup.as_ref().unwrap();
    assert_eq!(summary.files_copied, 4);
    assert!(summary.skipped.iter().any(|s| {
        s.path.as_str() == "/system/etc/task_profiles/cgroups_28.json"
            && s.reason == SkipReason::PermissionDenied
    }));

    // Independent verification passes cleanly (green) because the only skipped entry is an
    // expected non-user system permission boundary (`/system/etc/task_profiles/cgroups_28.json`),
    // while still recording it transparently in `skipped_on_device`.
    let ver = record.verification.as_ref().unwrap();
    assert_eq!(ver.status, VerificationStatus::Passed);
    assert!(ver.missing_on_local.is_empty());
    assert_eq!(ver.matched_files, 4);
    assert!(ver
        .skipped_on_device
        .iter()
        .all(droidark_core::SkippedEntry::is_expected_system_skip));
    assert_eq!(record.status, RunStatus::Completed);

    // Queue lifecycle transitions and scan completion lock were emitted.
    let events = recorded_events.lock().unwrap();
    assert!(events.iter().any(|e| matches!(
        e,
        droidark_core::events::CoreEvent::QueueItemUpdated { status, .. } if status == "pending"
    )));
    assert!(events.iter().any(|e| matches!(
        e,
        droidark_core::events::CoreEvent::QueueItemUpdated { status, .. } if status == "completed"
    )));
    assert!(events.iter().any(|e| matches!(
        e,
        droidark_core::events::CoreEvent::TransferProgress {
            scanning_active: false,
            ..
        }
    )));
}

#[tokio::test]
async fn remote_appledouble_and_ds_store_files_verify_and_reuse_incrementally_while_host_only_noise_is_ignored(
) {
    let fake = FakeDeviceBackend::new();
    let device = sample_device();
    fake.add_device(device.clone());
    // Real files on Android unpacked from macOS-created app resource zips.
    fake.add_file(
        "/storage/emulated/0/Android/data/com.example.app/cache/__MACOSX/._icon.png",
        b"appledouble-bytes".to_vec(),
        1_700_000_000,
        true,
    );
    fake.add_file(
        "/storage/emulated/0/Android/data/com.example.app/cache/.DS_Store",
        b"remote-ds-store".to_vec(),
        1_700_000_001,
        true,
    );
    fake.add_file(
        "/storage/emulated/0/DCIM/photo.jpg",
        b"jpeg-bytes".to_vec(),
        1_700_000_002,
        true,
    );

    let tmp = tempdir().unwrap();
    let history = HistoryStore::open_at(tmp.path().join("home"));
    let target = tmp.path().join("archive");
    let cancel = CancelToken::new();

    let first_req = BackupRequest {
        serial: device.serial.clone(),
        scope: ScanScope::AllUserStorage,
        mode: BackupMode::NewSnapshot {
            dest_root: tmp.path().to_path_buf(),
            folder_name: Some("archive".to_string()),
        },
        incremental_mode: IncrementalCompareMode::default(),
        verify_after_backup: true,
        verify_level: VerifyLevel::FastStrict,
        export_app_inventory: false,
        export_apks: false,
        locale: Locale::EnUs,
    };
    let first = run_backup(
        &fake,
        &history,
        &device,
        &first_req,
        "cli",
        &cancel,
        &NullEventSink,
    )
    .await
    .unwrap();
    assert_eq!(first.status, RunStatus::Completed);
    let first_ver = first.verification.as_ref().unwrap();
    assert_eq!(first_ver.status, VerificationStatus::Passed);
    assert_eq!(first_ver.matched_files, 3);
    assert!(first_ver.missing_on_local.is_empty());
    assert!(first_ver.extra_on_local.is_empty());

    // Drop host-only Finder noise into the archive (not present on Android).
    fs::write(target.join(".DS_Store"), b"finder-root-noise").unwrap();
    fs::write(
        target.join("storage/emulated/0/DCIM/._photo.jpg"),
        b"finder-sidecar",
    )
    .unwrap();

    // Incremental mirror run must reuse all 3 device files (including remote `._icon.png` and
    // remote `.DS_Store`) and must NOT quarantine or flag host-only Finder noise as extra.
    let mirror_req = BackupRequest {
        serial: device.serial.clone(),
        scope: ScanScope::AllUserStorage,
        mode: BackupMode::ExactMirror {
            target_dir: target.clone(),
            extra_policy: MirrorExtraPolicy::Quarantine,
        },
        incremental_mode: IncrementalCompareMode::default(),
        verify_after_backup: true,
        verify_level: VerifyLevel::FastStrict,
        export_app_inventory: false,
        export_apks: false,
        locale: Locale::EnUs,
    };
    let second = run_backup(
        &fake,
        &history,
        &device,
        &mirror_req,
        "cli",
        &cancel,
        &NullEventSink,
    )
    .await
    .unwrap();
    assert_eq!(second.status, RunStatus::Completed);
    let second_backup = second.backup.as_ref().unwrap();
    assert_eq!(second_backup.files_copied, 0);
    assert_eq!(second_backup.files_skipped_unchanged, 3);
    assert!(second_backup.mirror_actions.is_empty());

    let second_ver = second.verification.as_ref().unwrap();
    assert_eq!(second_ver.status, VerificationStatus::Passed);
    assert_eq!(second_ver.remote_files, 3);
    assert_eq!(second_ver.local_files, 3);
    assert_eq!(second_ver.matched_files, 3);
    assert!(second_ver.missing_on_local.is_empty());
    assert!(second_ver.extra_on_local.is_empty());
    assert!(target.join(".DS_Store").is_file());
    assert!(target.join("storage/emulated/0/DCIM/._photo.jpg").is_file());
}

#[test]
fn three_way_verification_separates_live_phone_changes_from_real_transfer_failures() {
    let tmp = tempdir().unwrap();
    let local_dir = tmp.path();
    let storage_base = local_dir.join("storage/emulated/0");
    fs::create_dir_all(storage_base.join("Android/data/com.miui.weather2/files")).unwrap();
    fs::create_dir_all(storage_base.join("Cache")).unwrap();
    fs::create_dir_all(storage_base.join("DCIM")).unwrap();

    // Copied intact at T1:
    // - stable.jpg (100 B) stays 100 B at T2
    // - push_cdata.data (1600 B at T1 -> copied 1600 B -> phone grew to 1700 B at T2)
    // - transient.tmp (300 B at T1 -> copied 300 B -> phone deleted it before T2)
    fs::write(storage_base.join("DCIM/stable.jpg"), vec![b'a'; 100]).unwrap();
    fs::write(
        storage_base.join("Android/data/com.miui.weather2/files/push_cdata.data"),
        vec![b'w'; 1600],
    )
    .unwrap();
    fs::write(storage_base.join("Cache/transient.tmp"), vec![b't'; 300]).unwrap();

    let copy_baseline = vec![
        RemoteFileEntry {
            path: RemotePath::parse("/storage/emulated/0/DCIM/stable.jpg").unwrap(),
            size_bytes: 100,
            mtime_secs: 1_700_000_000,
        },
        RemoteFileEntry {
            path: RemotePath::parse(
                "/storage/emulated/0/Android/data/com.miui.weather2/files/push_cdata.data",
            )
            .unwrap(),
            size_bytes: 1600,
            mtime_secs: 1_700_000_000,
        },
        RemoteFileEntry {
            path: RemotePath::parse("/storage/emulated/0/Cache/transient.tmp").unwrap(),
            size_bytes: 300,
            mtime_secs: 1_700_000_000,
        },
    ];

    // At T2: push_cdata.data grew to 1700 B, transient.tmp was deleted on phone, and a brand-new
    // file `new_log.txt` (250 B) appeared on phone after the copy-time scan.
    let verify_remote = RemoteTreeManifest {
        files: vec![
            RemoteFileEntry {
                path: RemotePath::parse("/storage/emulated/0/DCIM/stable.jpg").unwrap(),
                size_bytes: 100,
                mtime_secs: 1_700_000_000,
            },
            RemoteFileEntry {
                path: RemotePath::parse(
                    "/storage/emulated/0/Android/data/com.miui.weather2/files/push_cdata.data",
                )
                .unwrap(),
                size_bytes: 1700,
                mtime_secs: 1_700_000_420,
            },
            RemoteFileEntry {
                path: RemotePath::parse("/storage/emulated/0/Cache/new_log.txt").unwrap(),
                size_bytes: 250,
                mtime_secs: 1_700_000_421,
            },
        ],
        ..RemoteTreeManifest::default()
    };

    let local_index = index_local_backup_dir(local_dir, &[]);
    let report = reconcile_verification_with_baseline(
        &verify_remote,
        &local_index,
        local_dir,
        &ScanScope::AllUserStorage,
        VerifyLevel::FastStrict,
        &[],
        Vec::new(),
        None,
        None,
        Some(&copy_baseline),
        12,
    );

    assert_eq!(report.status, VerificationStatus::Passed);
    assert_eq!(report.matched_files, 1);
    assert!(report.missing_on_local.is_empty());
    assert!(report.size_mismatches.is_empty());
    assert!(report.extra_on_local.is_empty());
    assert_eq!(report.changed_during_backup.len(), 3);
    assert!(report.changed_during_backup.iter().any(|c| {
        c.relative_path.as_str().ends_with("push_cdata.data")
            && c.kind == LiveChangeKind::ModifiedAfterCopy
            && c.copy_time_size == Some(1600)
            && c.local_size == Some(1600)
            && c.verify_time_size == Some(1700)
    }));
    assert!(report.changed_during_backup.iter().any(|c| {
        c.relative_path.as_str().ends_with("new_log.txt")
            && c.kind == LiveChangeKind::CreatedAfterCopy
            && c.copy_time_size.is_none()
            && c.verify_time_size == Some(250)
    }));
    assert!(report.changed_during_backup.iter().any(|c| {
        c.relative_path.as_str().ends_with("transient.tmp")
            && c.kind == LiveChangeKind::RemovedAfterCopy
            && c.local_size == Some(300)
            && c.verify_time_size.is_none()
    }));

    // Genuine failures MUST still fail strictly:
    // - `truncated.bin` was 1600 B at T1 and 1700 B at T2, yet only 900 B landed locally.
    // - `dropped.bin` existed at T1 (500 B) and T2 (500 B), yet is missing locally.
    fs::write(storage_base.join("DCIM/truncated.bin"), vec![b'x'; 900]).unwrap();
    let mut bad_baseline = copy_baseline;
    bad_baseline.push(RemoteFileEntry {
        path: RemotePath::parse("/storage/emulated/0/DCIM/truncated.bin").unwrap(),
        size_bytes: 1600,
        mtime_secs: 1_700_000_000,
    });
    bad_baseline.push(RemoteFileEntry {
        path: RemotePath::parse("/storage/emulated/0/DCIM/dropped.bin").unwrap(),
        size_bytes: 500,
        mtime_secs: 1_700_000_000,
    });
    let mut bad_remote = verify_remote;
    bad_remote.files.push(RemoteFileEntry {
        path: RemotePath::parse("/storage/emulated/0/DCIM/truncated.bin").unwrap(),
        size_bytes: 1700,
        mtime_secs: 1_700_000_420,
    });
    bad_remote.files.push(RemoteFileEntry {
        path: RemotePath::parse("/storage/emulated/0/DCIM/dropped.bin").unwrap(),
        size_bytes: 500,
        mtime_secs: 1_700_000_000,
    });

    let bad_local_index = index_local_backup_dir(local_dir, &[]);
    let bad_report = reconcile_verification_with_baseline(
        &bad_remote,
        &bad_local_index,
        local_dir,
        &ScanScope::AllUserStorage,
        VerifyLevel::FastStrict,
        &[],
        Vec::new(),
        None,
        None,
        Some(&bad_baseline),
        12,
    );
    assert_eq!(bad_report.status, VerificationStatus::Failed);
    assert_eq!(bad_report.size_mismatches.len(), 1);
    assert!(bad_report.size_mismatches[0]
        .relative_path
        .as_str()
        .ends_with("truncated.bin"));
    assert_eq!(bad_report.missing_on_local.len(), 1);
    assert!(bad_report.missing_on_local[0]
        .as_str()
        .ends_with("dropped.bin"));
}

#[tokio::test]
async fn cancelling_backup_with_full_channel_exits_promptly_without_deadlock() {
    let fake = FakeDeviceBackend::new();
    fake.add_device(sample_device());
    // Add 14 top-level folders (exceeding `mpsc::channel(6)` capacity) so the producer is parked
    // on `tx.send` when cancellation fires.
    for i in 0..14 {
        let path = format!("/storage/emulated/0/Folder_{i:02}/payload.bin");
        fake.add_file(&path, vec![b'z'; 64], 1_700_000_100 + i, true);
    }

    let cancel = CancelToken::new();
    let device = resolve_online_device(&fake, None, &cancel).await.unwrap();
    let tmp = tempdir().unwrap();
    let history = HistoryStore::open_at(tmp.path().join("history"));

    let cancel_trigger = cancel.clone();
    let sink = droidark_core::CallbackEventSink::new(move |ev| {
        if let droidark_core::CoreEvent::QueueItemUpdated { status, .. } = ev {
            if status == "transferring" {
                cancel_trigger.cancel();
            }
        }
    });

    let req = BackupRequest {
        serial: device.serial.clone(),
        scope: ScanScope::AllUserStorage,
        mode: BackupMode::NewSnapshot {
            dest_root: tmp.path().to_path_buf(),
            folder_name: Some("cancelled-snap".to_string()),
        },
        incremental_mode: IncrementalCompareMode::default(),
        verify_after_backup: true,
        verify_level: VerifyLevel::FastStrict,
        export_app_inventory: false,
        export_apks: false,
        locale: Locale::EnUs,
    };

    let result = tokio::time::timeout(
        std::time::Duration::from_secs(3),
        run_backup(&fake, &history, &device, &req, "desktop", &cancel, &sink),
    )
    .await
    .expect("backup cancellation must not deadlock on a full bounded channel");

    assert!(matches!(result, Err(CoreError::Cancelled)));
    let runs = history.list_runs().unwrap();
    assert_eq!(runs.len(), 1);
    assert_eq!(runs[0].status, RunStatus::Cancelled);
}

fn create_zip_with_entry(zip_path: &Path, entry_name: &str, data: &[u8]) {
    let file = File::create(zip_path).unwrap();
    let mut writer = zip::ZipWriter::new(file);
    let options = zip::write::SimpleFileOptions::default();
    writer.start_file(entry_name, options).unwrap();
    writer.write_all(data).unwrap();
    writer.finish().unwrap();
}
