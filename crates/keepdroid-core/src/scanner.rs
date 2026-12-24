//! Best-effort Android storage and full-root (`/`) scanner with mount deduplication and high-value hints.

use std::collections::{BTreeMap, BTreeSet};

use chrono::Utc;

use crate::adb::backend::DeviceBackend;
use crate::adb::mount::plan_mount_dedup;
use crate::cancel::CancelToken;
use crate::error::{CoreError, CoreResult};
use crate::events::{CoreEvent, EventSink};
use crate::i18n::{format_bytes, Locale};
use crate::types::{
    DeviceInfo, DeviceSerial, DeviceState, ExcludedPath, FolderSummary, RemoteEntryKind,
    RemotePath, RemoteTreeManifest, ScanReport, ScanScope, SkippedEntry, StorageHint,
    StorageHintKind, StorageRoot, StorageRootKind,
};

/// Known high-value user-data directories inside `Android/data` that competing tools silently drop.
const HIGH_VALUE_ANDROID_DATA_GEMS: &[(&str, &str, &str)] = &[
    (
        "Android/data/com.android.soundrecorder",
        "Voice recordings (Android/Xiaomi SoundRecorder)",
        "系统录音文件（SoundRecorder）",
    ),
    (
        "Android/data/com.miui.notes",
        "Xiaomi Notes local media & attachments",
        "小米笔记本地附件",
    ),
    (
        "Android/data/com.mi.earphone/files/AudioRecordData",
        "Xiaomi earphone audio recordings",
        "小米耳机录音数据",
    ),
    (
        "Android/data/com.tencent.mm/MicroMsg",
        "WeChat external media & received files",
        "微信外部缓存图片与接收文件",
    ),
    (
        "Android/data/com.tencent.mobileqq/Tencent",
        "QQ external received files & media",
        "QQ 外部接收文件与媒体",
    ),
    (
        "Android/data/org.telegram.messenger/files",
        "Telegram downloaded media & documents",
        "Telegram 已下载媒体与文档",
    ),
];

/// Known vendor local backup folders worth highlighting before wiping or migrating a phone.
const VENDOR_BACKUP_FOLDERS: &[(&str, &str, &str)] = &[
    (
        "MIUI/backup/AllBackup",
        "MIUI / HyperOS local full backup archive",
        "MIUI / HyperOS 本地完整备份目录",
    ),
    (
        "Huawei/Backup",
        "Huawei local backup archive",
        "华为本地备份目录",
    ),
    (
        "Backup",
        "Vendor local backup directory",
        "厂商本地备份目录",
    ),
    (
        "SmartSwitch",
        "Samsung Smart Switch local backup",
        "三星 Smart Switch 本地备份目录",
    ),
];

/// Resolves an online target device from an optional caller-supplied serial.
pub async fn resolve_online_device(
    backend: &dyn DeviceBackend,
    requested: Option<&DeviceSerial>,
    cancel: &CancelToken,
) -> CoreResult<DeviceInfo> {
    let devices = backend.list_devices(cancel).await?;

    if let Some(serial) = requested {
        let found = devices
            .into_iter()
            .find(|d| d.serial == *serial)
            .ok_or_else(|| CoreError::DeviceNotFound {
                serial: serial.to_string(),
            })?;
        return match found.state {
            DeviceState::Online => Ok(found),
            DeviceState::Unauthorized => Err(CoreError::DeviceUnauthorized {
                serial: found.serial.to_string(),
            }),
            DeviceState::Offline => Err(CoreError::DeviceOffline {
                serial: found.serial.to_string(),
            }),
            _ => Err(CoreError::DeviceNotFound {
                serial: format!("{} ({:?})", found.serial, found.state),
            }),
        };
    }

    let online: Vec<DeviceInfo> = devices
        .iter()
        .filter(|d| d.state == DeviceState::Online)
        .cloned()
        .collect();

    match online.len() {
        1 => Ok(online.into_iter().next().expect("length checked")),
        0 => {
            if let Some(unauth) = devices
                .into_iter()
                .find(|d| d.state == DeviceState::Unauthorized)
            {
                Err(CoreError::DeviceUnauthorized {
                    serial: unauth.serial.to_string(),
                })
            } else {
                Err(CoreError::DeviceNotFound {
                    serial: "<auto>".to_string(),
                })
            }
        }
        count => Err(CoreError::MultipleDevices { count }),
    }
}

/// Discovers all canonical user storage volumes under `/storage`
/// (e.g., `/storage/emulated/0`, `/storage/emulated/999`, `/storage/<UUID>`).
pub async fn discover_user_storage_roots(
    backend: &dyn DeviceBackend,
    serial: &DeviceSerial,
    cancel: &CancelToken,
) -> CoreResult<Vec<(RemotePath, StorageRootKind, String)>> {
    let mut roots: Vec<(RemotePath, StorageRootKind, String)> = Vec::new();
    let storage_root = RemotePath::parse("/storage").expect("static path");

    if let Ok(listing) = backend.list_dir(serial, &storage_root, cancel).await {
        for entry in listing.entries {
            if entry.kind != RemoteEntryKind::Directory {
                continue;
            }
            if entry.name == "self" {
                continue;
            }
            if entry.name == "emulated" {
                if let Ok(emu_listing) = backend.list_dir(serial, &entry.path, cancel).await {
                    for user_dir in emu_listing.entries {
                        if user_dir.kind != RemoteEntryKind::Directory {
                            continue;
                        }
                        if user_dir.name == "0" {
                            roots.push((
                                user_dir.path,
                                StorageRootKind::PrimaryEmulated,
                                "emulated/0".to_string(),
                            ));
                        } else if user_dir.name.chars().all(|c| c.is_ascii_digit()) {
                            roots.push((
                                user_dir.path,
                                StorageRootKind::SecondaryUserEmulated,
                                format!("emulated/{}", user_dir.name),
                            ));
                        }
                    }
                }
            } else {
                roots.push((entry.path, StorageRootKind::ExternalRemovable, entry.name));
            }
        }
    }

    // Fallback: if `/storage/emulated` listing itself was blocked by SELinux on a strict ROM,
    // probe `/storage/emulated/0` directly (which `adb shell` can always read via `ext_data_rw`).
    let primary_path = RemotePath::parse("/storage/emulated/0").expect("static path");
    if !roots.iter().any(|(p, _, _)| *p == primary_path)
        && backend
            .list_dir(serial, &primary_path, cancel)
            .await
            .is_ok()
    {
        roots.insert(
            0,
            (
                primary_path,
                StorageRootKind::PrimaryEmulated,
                "emulated/0".to_string(),
            ),
        );
    }

    // Sort primary storage first, then secondary users, then external volumes.
    roots.sort_by_key(|(path, kind, _)| {
        let rank = match kind {
            StorageRootKind::PrimaryEmulated => 0,
            StorageRootKind::SecondaryUserEmulated => 1,
            StorageRootKind::ExternalRemovable => 2,
            StorageRootKind::RootFilesystem => 3,
            StorageRootKind::CustomDirectory => 4,
        };
        (rank, path.clone())
    });

    Ok(roots)
}

/// Result bundle combining the user-facing [`ScanReport`] with the complete file manifest
/// needed by backup planning and verification.
#[derive(Clone, Debug)]
pub struct DetailedScan {
    /// Summary report suitable for CLI output, Desktop UI, and audit logs.
    pub report: ScanReport,
    /// Full flat manifest across all scanned roots.
    pub manifest: RemoteTreeManifest,
}

/// Scans the requested scope on an Android device using best-effort transparent traversal.
pub async fn scan_device(
    backend: &dyn DeviceBackend,
    device: &DeviceInfo,
    scope: &ScanScope,
    locale: Locale,
    cancel: &CancelToken,
    sink: &dyn EventSink,
) -> CoreResult<DetailedScan> {
    sink.emit(CoreEvent::StageChanged {
        run_id: None,
        stage: "scanning".to_string(),
        message: locale
            .pick(
                "Discovering storage volumes and mount layout",
                "正在探测设备存储区与挂载布局",
            )
            .to_string(),
        timestamp: Utc::now(),
    });

    let mounts = backend
        .read_mounts(&device.serial, cancel)
        .await
        .unwrap_or_default();
    let user_roots = discover_user_storage_roots(backend, &device.serial, cancel).await?;
    let canonical_storage_paths: Vec<RemotePath> =
        user_roots.iter().map(|(p, _, _)| p.clone()).collect();

    let mount_plan = plan_mount_dedup(&mounts, scope, &canonical_storage_paths);

    let targets: Vec<(RemotePath, StorageRootKind, String)> = match scope {
        ScanScope::AllUserStorage => user_roots.clone(),
        ScanScope::FullRoot => {
            // On Android 11+, `/storage/emulated` is execute-only (`--x`) for `shell`, so `find /`
            // receives Permission denied on `/storage/emulated` and never descends into
            // `/storage/emulated/0`, even though `shell` can traverse `/storage/emulated/0`
            // directly. Scan `/` plus every discovered user storage root and deduplicate cleanly.
            let mut list = vec![(
                RemotePath::root(),
                StorageRootKind::RootFilesystem,
                "/".to_string(),
            )];
            list.extend(user_roots.clone());
            list
        }
        ScanScope::CustomPaths { paths } => {
            if paths.is_empty() {
                return Err(CoreError::InvalidArgument {
                    detail: "custom scan scope requires at least one remote path".to_string(),
                });
            }
            paths
                .iter()
                .map(|p| {
                    (
                        p.clone(),
                        StorageRootKind::CustomDirectory,
                        p.as_str().to_string(),
                    )
                })
                .collect()
        }
    };

    let mut combined = RemoteTreeManifest {
        excluded: mount_plan.excluded.clone(),
        ..RemoteTreeManifest::default()
    };
    let mut seen_files: BTreeSet<RemotePath> = BTreeSet::new();
    let mut seen_dirs: BTreeSet<RemotePath> = BTreeSet::new();
    let mut seen_excluded: BTreeSet<RemotePath> =
        combined.excluded.iter().map(|e| e.path.clone()).collect();
    let mut seen_skipped: BTreeSet<RemotePath> = BTreeSet::new();
    let mut root_summaries: Vec<StorageRoot> = Vec::new();

    for (root_path, kind, label) in &targets {
        cancel.check()?;
        sink.emit(CoreEvent::ScanProgress {
            current_path: root_path.clone(),
            files_discovered: combined.files.len() as u64,
            bytes_discovered: combined.files.iter().map(|f| f.size_bytes).sum(),
        });

        let part = backend
            .scan_tree(&device.serial, root_path, &mount_plan.prune_paths, cancel)
            .await?;

        let mut root_files = 0u64;
        let mut root_bytes = 0u64;
        for f in part.files {
            if seen_files.insert(f.path.clone()) {
                root_files += 1;
                root_bytes += f.size_bytes;
                combined.files.push(f);
            }
        }
        for d in part.directories {
            if seen_dirs.insert(d.clone()) {
                combined.directories.push(d);
            }
        }
        for ex in part.excluded {
            if seen_excluded.insert(ex.path.clone()) {
                combined.excluded.push(ex);
            }
        }
        for sk in part.skipped {
            if seen_skipped.insert(sk.path.clone()) {
                sink.emit(CoreEvent::ItemSkipped {
                    run_id: None,
                    path: sk.path.clone(),
                    reason: sk.reason.clone(),
                    detail: sk.detail.clone(),
                });
                combined.skipped.push(sk);
            }
        }

        let readable = !combined.skipped.iter().any(|s| s.path == *root_path);
        root_summaries.push(StorageRoot {
            path: root_path.clone(),
            kind: *kind,
            label: label.clone(),
            file_count: root_files,
            total_bytes: root_bytes,
            readable,
        });
    }

    // For FullRoot scans, ensure `/` reflects the full combined count and each user storage
    // volume appears once with its accurate per-volume file/byte breakdown.
    if matches!(scope, ScanScope::FullRoot) {
        let grand_files = combined.files.len() as u64;
        let grand_bytes: u64 = combined.files.iter().map(|f| f.size_bytes).sum();
        if let Some(root_entry) = root_summaries.iter_mut().find(|r| r.path.is_root()) {
            root_entry.file_count = grand_files;
            root_entry.total_bytes = grand_bytes;
        }
        for (u_path, u_kind, u_label) in &user_roots {
            let (u_files, u_bytes) = combined
                .files
                .iter()
                .filter(|f| f.path.starts_with_path(u_path))
                .fold((0u64, 0u64), |(c, b), f| (c + 1, b + f.size_bytes));
            let readable = !combined.skipped.iter().any(|s| s.path == *u_path);
            if let Some(existing) = root_summaries.iter_mut().find(|r| r.path == *u_path) {
                existing.file_count = u_files;
                existing.total_bytes = u_bytes;
                existing.readable = readable;
            } else {
                root_summaries.push(StorageRoot {
                    path: u_path.clone(),
                    kind: *u_kind,
                    label: u_label.clone(),
                    file_count: u_files,
                    total_bytes: u_bytes,
                    readable,
                });
            }
        }
    }

    combined.files.sort_by(|a, b| a.path.cmp(&b.path));
    combined.directories.sort();
    combined.excluded.sort_by(|a, b| a.path.cmp(&b.path));
    combined.skipped.sort_by(|a, b| a.path.cmp(&b.path));

    let folders = summarize_top_level_folders(&combined, &targets, scope);
    let hints = detect_storage_hints(&combined, &canonical_storage_paths, locale);
    let total_files = combined.files.len() as u64;
    let total_bytes = combined.files.iter().map(|f| f.size_bytes).sum();

    let report = ScanReport {
        device_serial: device.serial.clone(),
        device_model: device.model.clone(),
        scope: scope.clone(),
        roots: root_summaries,
        folders,
        excluded: combined.excluded.clone(),
        skipped: combined.skipped.clone(),
        hints,
        total_files,
        total_bytes,
        scanned_at: Utc::now(),
    };

    Ok(DetailedScan {
        report,
        manifest: combined,
    })
}

/// Aggregates discovered files and directories into top-level folder cards for CLI/UI display.
pub fn summarize_top_level_folders(
    manifest: &RemoteTreeManifest,
    targets: &[(RemotePath, StorageRootKind, String)],
    scope: &ScanScope,
) -> Vec<FolderSummary> {
    let mut buckets: BTreeMap<RemotePath, (String, u64, u64, bool, bool)> = BTreeMap::new();
    let storage_prefix = RemotePath::parse("/storage").expect("static path");

    let top_key_for = |path: &RemotePath| -> Option<(RemotePath, String, bool)> {
        if matches!(scope, ScanScope::FullRoot) {
            let trimmed = path.strip_leading_slash();
            let first = trimmed.split('/').next()?;
            if first.is_empty() {
                return None;
            }
            let top = RemotePath::parse(format!("/{first}")).ok()?;
            let is_user = top == storage_prefix;
            return Some((top, format!("/{first}"), is_user));
        }

        for (root, _, root_label) in targets {
            if !path.starts_with_path(root) || path == root {
                continue;
            }
            let rel = path
                .as_str()
                .strip_prefix(root.as_str())
                .unwrap_or("")
                .trim_start_matches('/');
            let first = rel.split('/').next().unwrap_or("");
            if first.is_empty() {
                continue;
            }
            let top = root.join(first).ok()?;
            let display = if targets.len() > 1 {
                format!("{root_label}/{first}")
            } else {
                first.to_string()
            };
            let is_user = top.starts_with_path(&storage_prefix);
            return Some((top, display, is_user));
        }
        None
    };

    for dir in &manifest.directories {
        if let Some((key, name, is_user)) = top_key_for(dir) {
            buckets.entry(key).or_insert((name, 0, 0, is_user, true));
        }
    }

    for file in &manifest.files {
        if let Some((key, name, is_user)) = top_key_for(&file.path) {
            let entry = buckets.entry(key).or_insert((name, 0, 0, is_user, true));
            entry.1 += 1;
            entry.2 += file.size_bytes;
        }
    }

    for sk in &manifest.skipped {
        if let Some((key, name, is_user)) = top_key_for(&sk.path) {
            let is_exact = sk.path == key;
            let entry = buckets.entry(key).or_insert((name, 0, 0, is_user, false));
            if is_exact {
                entry.4 = false;
            }
        }
    }

    let mut out: Vec<FolderSummary> = buckets
        .into_iter()
        .map(
            |(path, (name, file_count, total_bytes, is_user_storage, readable))| FolderSummary {
                path,
                name,
                file_count,
                total_bytes,
                is_user_storage,
                readable,
            },
        )
        .collect();

    out.sort_by(|a, b| {
        b.total_bytes
            .cmp(&a.total_bytes)
            .then_with(|| a.name.cmp(&b.name))
    });
    out
}

/// Detects high-value `Android/data` gems, vendor local backup archives, and non-root boundaries.
pub fn detect_storage_hints(
    manifest: &RemoteTreeManifest,
    storage_roots: &[RemotePath],
    locale: Locale,
) -> Vec<StorageHint> {
    let mut hints = Vec::new();
    let effective_roots: Vec<RemotePath> = if storage_roots.is_empty() {
        vec![RemotePath::parse("/storage/emulated/0").expect("static path")]
    } else {
        storage_roots.to_vec()
    };

    for root in &effective_roots {
        for (rel, en_label, zh_label) in HIGH_VALUE_ANDROID_DATA_GEMS {
            let Ok(target) = root.join(rel) else {
                continue;
            };
            let (count, bytes) = count_under_prefix(manifest, &target);
            if count > 0 || manifest.directories.iter().any(|d| d == &target) {
                let msg = if locale.is_zh() {
                    format!(
                        "发现高价值 Android/data 目录：{}（{} 个文件，{}），KeepDroid 默认完整包含",
                        zh_label,
                        count,
                        format_bytes(bytes)
                    )
                } else {
                    format!(
                        "High-value Android/data directory detected: {} ({} files, {}); included by default",
                        en_label,
                        count,
                        format_bytes(bytes)
                    )
                };
                hints.push(StorageHint {
                    kind: StorageHintKind::HighValueAndroidData,
                    path: Some(target),
                    code: format!("android_data:{rel}"),
                    message: msg,
                    file_count: Some(count),
                    total_bytes: Some(bytes),
                });
            }
        }

        for (rel, en_label, zh_label) in VENDOR_BACKUP_FOLDERS {
            let Ok(target) = root.join(rel) else {
                continue;
            };
            let (count, bytes) = count_under_prefix(manifest, &target);
            if count > 0 {
                let msg = if locale.is_zh() {
                    format!(
                        "检测到厂商本地备份目录：{}（{} 个文件，{}）",
                        zh_label,
                        count,
                        format_bytes(bytes)
                    )
                } else {
                    format!(
                        "Vendor local backup folder detected: {} ({} files, {})",
                        en_label,
                        count,
                        format_bytes(bytes)
                    )
                };
                hints.push(StorageHint {
                    kind: StorageHintKind::VendorLocalBackup,
                    path: Some(target),
                    code: format!("vendor_backup:{rel}"),
                    message: msg,
                    file_count: Some(count),
                    total_bytes: Some(bytes),
                });
            }
        }
    }

    // Always include a clear, non-alarmist reminder about non-root private `/data/data` boundaries.
    hints.push(StorageHint {
        kind: StorageHintKind::NonRootPrivateDataBoundary,
        path: Some(RemotePath::parse("/data/data").expect("static path")),
        code: "non_root_private_data_boundary".to_string(),
        message: locale
            .pick(
                "Non-root ADB backs up shared storage and Android/data, but cannot read private /data/data app databases (WeChat chat DB, SMS, Contacts, system Notes). Export those via vendor local backup or in-app migration before wiping.",
                "非 Root ADB 可完整备份共享存储与 Android/data，但无法读取 /data/data 下的应用私有数据库（如微信聊天记录库、短信、联系人、系统便签库）。清机前请先通过厂商本地备份或应用内迁移导出。",
            )
            .to_string(),
        file_count: None,
        total_bytes: None,
    });

    hints
}

fn count_under_prefix(manifest: &RemoteTreeManifest, prefix: &RemotePath) -> (u64, u64) {
    manifest
        .files
        .iter()
        .filter(|f| f.path.starts_with_path(prefix))
        .fold((0u64, 0u64), |(c, b), f| (c + 1, b + f.size_bytes))
}

/// Deduplicates excluded path lists while keeping deterministic path ordering.
pub fn dedup_excluded(mut items: Vec<ExcludedPath>) -> Vec<ExcludedPath> {
    items.sort_by(|a, b| a.path.cmp(&b.path));
    items.dedup_by(|a, b| a.path == b.path);
    items
}

/// Deduplicates skipped entry lists while keeping deterministic path ordering.
pub fn dedup_skipped(mut items: Vec<SkippedEntry>) -> Vec<SkippedEntry> {
    items.sort_by(|a, b| a.path.cmp(&b.path));
    items.dedup_by(|a, b| a.path == b.path);
    items
}
