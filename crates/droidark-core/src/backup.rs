//! Backup orchestration engine supporting Snapshot, Incremental Append, and Exact Mirror modes
//! with concurrent scan-while-transfer streaming and silent-omission self-healing.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Instant;

use chrono::{Local, Utc};
use tokio::sync::mpsc;

use crate::adb::backend::DeviceBackend;
use crate::adb::mount::plan_mount_dedup;
use crate::apps::export_apps;
use crate::cancel::CancelToken;
use crate::error::{CoreError, CoreResult};
use crate::events::{CoreEvent, EventSink, LogLevel};
use crate::history::HistoryStore;
use crate::planner::{
    build_backup_plan, detect_volume_case_insensitive, index_local_backup_dir, plan_mirror_extras,
    BackupPlan,
};
use crate::scanner::{
    dedup_excluded, dedup_skipped, detect_storage_hints, discover_user_storage_roots,
};
use crate::types::{
    BackupMode, BackupRequest, BackupSummary, CaseCollisionRecord, DeviceInfo, ExcludedPath,
    ExclusionReason, IncrementalCompareMode, MirrorExtraPolicy, QuarantinedEntry, RemoteEntryKind,
    RemoteFileEntry, RemotePath, RemoteTreeManifest, RunId, RunKind, RunRecord, RunStatus,
    ScanScope, SkipReason, SkippedEntry, VerificationStatus, VerifyRequest, CASE_COLLISIONS_FILE,
    META_DIR_NAME, REMOVED_DIR_NAME,
};
use crate::verify::{hash_local_file, load_case_collisions, run_post_backup_verification};

/// Resolves and validates the concrete host destination path for a [`BackupMode`].
pub fn resolve_backup_destination(mode: &BackupMode, device: &DeviceInfo) -> CoreResult<PathBuf> {
    match mode {
        BackupMode::NewSnapshot {
            dest_root,
            folder_name,
        } => {
            let name = folder_name.clone().unwrap_or_else(|| {
                let device_slug =
                    sanitize_slug(device.model.as_deref().unwrap_or(device.serial.as_str()));
                let date = Local::now().format("%Y-%m-%d");
                format!("{device_slug}-{date}")
            });
            let mut candidate = dest_root.join(&name);
            if candidate.exists() {
                let ts = Local::now().format("%H%M%S");
                candidate = dest_root.join(format!("{name}-{ts}"));
            }
            Ok(candidate)
        }
        BackupMode::IncrementalAppend { target_dir } => Ok(target_dir.clone()),
        BackupMode::ExactMirror { target_dir, .. } => {
            if !target_dir.is_dir() {
                return Err(CoreError::InvalidTargetDirectory {
                    path: target_dir.clone(),
                    reason: "mirror mode only applies when syncing into an existing directory"
                        .to_string(),
                });
            }
            Ok(target_dir.clone())
        }
    }
}

/// Executes a full backup run, optional app export, mirror quarantine/deletion, optional
/// independent verification, and persists the shared run ledger to [`HistoryStore`].
pub async fn run_backup(
    backend: &dyn DeviceBackend,
    history: &HistoryStore,
    device: &DeviceInfo,
    request: &BackupRequest,
    source: &str,
    cancel: &CancelToken,
    sink: &dyn EventSink,
) -> CoreResult<RunRecord> {
    let run_id = RunId::generate();
    let started_at = Utc::now();
    let transfer_start = Instant::now();
    let dest_dir = resolve_backup_destination(&request.mode, device)?;
    fs::create_dir_all(&dest_dir)?;

    let emit_and_log = |event: CoreEvent| {
        let _ = history.append_event(&run_id, &event);
        sink.emit(event);
    };

    let mut record = RunRecord {
        run_id: run_id.clone(),
        kind: RunKind::Backup,
        status: RunStatus::Running,
        source: source.to_string(),
        device_serial: device.serial.clone(),
        device_model: device.model.clone(),
        destination: dest_dir.clone(),
        started_at,
        finished_at: None,
        backup: None,
        verification: None,
        error_message: None,
        metadata: BTreeMap::new(),
    };
    history.save_run(&record, request.locale)?;
    emit_and_log(CoreEvent::DestinationResolved {
        run_id: Some(run_id.clone()),
        destination: dest_dir.to_string_lossy().to_string(),
    });

    let execution = execute_backup_inner(
        backend,
        device,
        request,
        &run_id,
        &dest_dir,
        transfer_start,
        cancel,
        &emit_and_log,
    )
    .await;

    match execution {
        Ok((summary, verification)) => {
            let has_unexpected_skips = summary.skipped.iter().any(|s| !s.is_expected_system_skip());
            let has_warnings = has_unexpected_skips
                || !summary.case_collisions.is_empty()
                || verification
                    .as_ref()
                    .is_some_and(|v| v.status == VerificationStatus::PassedWithSkipped);
            let verify_failed = verification
                .as_ref()
                .is_some_and(|v| v.status == VerificationStatus::Failed);

            record.status = if verify_failed {
                RunStatus::Failed
            } else if has_warnings {
                RunStatus::CompletedWithWarnings
            } else {
                RunStatus::Completed
            };
            record.backup = Some(summary);
            record.verification = verification;
            record.finished_at = Some(Utc::now());
            history.save_run(&record, request.locale)?;
            Ok(record)
        }
        Err(CoreError::Cancelled) => {
            record.status = RunStatus::Cancelled;
            record.finished_at = Some(Utc::now());
            let _ = history.save_run(&record, request.locale);
            Err(CoreError::Cancelled)
        }
        Err(err) => {
            record.status = RunStatus::Failed;
            record.error_message = Some(err.to_string());
            record.finished_at = Some(Utc::now());
            let _ = history.save_run(&record, request.locale);
            Err(err)
        }
    }
}

enum WorkUnitKind {
    Subtree(RemotePath),
    DirectFiles(Vec<RemoteFileEntry>),
}

struct WorkUnit {
    id: String,
    label: String,
    kind: WorkUnitKind,
}

struct ScannedUnit {
    id: String,
    label: String,
    plan: BackupPlan,
    skip_by_checksum: BTreeSet<RemotePath>,
    transfer_files: u64,
    transfer_bytes: u64,
    skipped_unchanged_files: u64,
    skipped_unchanged_bytes: u64,
    scan_skips: u64,
}

struct SharedProgress {
    planned_files: AtomicU64,
    planned_bytes: AtomicU64,
    completed_files: AtomicU64,
    completed_bytes: AtomicU64,
    skipped_unchanged_files: AtomicU64,
    skipped_unchanged_bytes: AtomicU64,
    scanning_done: AtomicBool,
}

impl SharedProgress {
    fn new() -> Self {
        Self {
            planned_files: AtomicU64::new(0),
            planned_bytes: AtomicU64::new(0),
            completed_files: AtomicU64::new(0),
            completed_bytes: AtomicU64::new(0),
            skipped_unchanged_files: AtomicU64::new(0),
            skipped_unchanged_bytes: AtomicU64::new(0),
            scanning_done: AtomicBool::new(false),
        }
    }

    fn emit_global<F>(&self, run_id: &RunId, current_item: String, emit: &F)
    where
        F: Fn(CoreEvent) + Send + Sync,
    {
        self.emit_global_with_in_flight(run_id, current_item, 0, 0, emit);
    }

    fn emit_global_with_in_flight<F>(
        &self,
        run_id: &RunId,
        current_item: String,
        in_flight_files: u64,
        in_flight_bytes: u64,
        emit: &F,
    ) where
        F: Fn(CoreEvent) + Send + Sync,
    {
        let done_f = self
            .completed_files
            .load(Ordering::Relaxed)
            .saturating_add(in_flight_files);
        let done_b = self
            .completed_bytes
            .load(Ordering::Relaxed)
            .saturating_add(in_flight_bytes);
        let total_f = self.planned_files.load(Ordering::Relaxed).max(done_f);
        let total_b = self.planned_bytes.load(Ordering::Relaxed).max(done_b);
        emit(CoreEvent::TransferProgress {
            run_id: Some(run_id.clone()),
            current_item,
            completed_files: done_f,
            total_files: total_f,
            completed_bytes: done_b,
            total_bytes: total_b,
            scanning_active: !self.scanning_done.load(Ordering::SeqCst),
            skipped_unchanged_files: self.skipped_unchanged_files.load(Ordering::Relaxed),
            skipped_unchanged_bytes: self.skipped_unchanged_bytes.load(Ordering::Relaxed),
        });
    }
}

#[allow(clippy::too_many_arguments)]
async fn execute_backup_inner<F>(
    backend: &dyn DeviceBackend,
    device: &DeviceInfo,
    request: &BackupRequest,
    run_id: &RunId,
    dest_dir: &Path,
    transfer_start: Instant,
    cancel: &CancelToken,
    emit: &F,
) -> CoreResult<(BackupSummary, Option<crate::types::VerificationReport>)>
where
    F: Fn(CoreEvent) + Send + Sync,
{
    let sink_adapter = crate::events::CallbackEventSink::new(emit);

    emit(CoreEvent::StageChanged {
        run_id: Some(run_id.clone()),
        stage: "scanning".to_string(),
        message: request
            .locale
            .pick(
                "Discovering storage volumes and top-level folders",
                "正在探测设备存储区与顶层目录",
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
    let mount_plan = plan_mount_dedup(&mounts, &request.scope, &canonical_storage_paths);

    let (work_units, initial_excluded, initial_skipped) = discover_work_units(
        backend,
        device,
        &request.scope,
        &user_roots,
        &mount_plan.prune_paths,
        request.locale,
        cancel,
        run_id,
        emit,
    )
    .await?;

    // Broadcast the full top-level queue immediately so users see every folder before bytes flow.
    for unit in &work_units {
        emit(CoreEvent::QueueItemUpdated {
            run_id: Some(run_id.clone()),
            item_id: unit.id.clone(),
            label: unit.label.clone(),
            status: "pending".to_string(),
            completed_files: 0,
            total_files: 0,
            completed_bytes: 0,
            total_bytes: 0,
            skipped_unchanged_files: 0,
            skipped_unchanged_bytes: 0,
            error_skips: 0,
            current_file: None,
        });
    }

    let existing_collisions = load_case_collisions(dest_dir);
    let local_index = index_local_backup_dir(dest_dir, &existing_collisions);
    let case_insensitive_host = detect_volume_case_insensitive(dest_dir);

    let progress = SharedProgress::new();
    let (tx, mut rx) = mpsc::unbounded_channel::<ScannedUnit>();
    let prune_paths = &mount_plan.prune_paths;
    let plan_mode_for_unit = BackupMode::IncrementalAppend {
        target_dir: dest_dir.to_path_buf(),
    };

    // Producer: scans top-level folders sequentially with live streaming progress and feeds
    // planned work units to the consumer immediately so transfer begins within ~0.2s.
    let producer_fut = async {
        let mut combined_manifest = RemoteTreeManifest {
            excluded: mount_plan.excluded.clone(),
            skipped: initial_skipped,
            ..RemoteTreeManifest::default()
        };
        combined_manifest.excluded.extend(initial_excluded);
        let mut seen_files: BTreeSet<RemotePath> = BTreeSet::new();
        let mut seen_dirs: BTreeSet<RemotePath> = BTreeSet::new();
        let mut seen_excluded: BTreeSet<RemotePath> = combined_manifest
            .excluded
            .iter()
            .map(|e| e.path.clone())
            .collect();
        let mut seen_skipped: BTreeSet<RemotePath> = combined_manifest
            .skipped
            .iter()
            .map(|s| s.path.clone())
            .collect();
        let mut all_case_collisions: Vec<CaseCollisionRecord> = Vec::new();
        let mut total_discovered_files = 0u64;
        let mut total_discovered_bytes = 0u64;

        for unit in &work_units {
            cancel.check()?;
            emit(CoreEvent::QueueItemUpdated {
                run_id: Some(run_id.clone()),
                item_id: unit.id.clone(),
                label: unit.label.clone(),
                status: "scanning".to_string(),
                completed_files: 0,
                total_files: 0,
                completed_bytes: 0,
                total_bytes: 0,
                skipped_unchanged_files: 0,
                skipped_unchanged_bytes: 0,
                error_skips: 0,
                current_file: None,
            });

            let base_disc_files = total_discovered_files;
            let base_disc_bytes = total_discovered_bytes;

            let raw_part = match &unit.kind {
                WorkUnitKind::Subtree(root) => {
                    backend
                        .scan_tree_with_progress(
                            &device.serial,
                            root,
                            prune_paths,
                            cancel,
                            &|f_count, b_count, latest| {
                                emit(CoreEvent::ScanProgress {
                                    current_path: latest.clone(),
                                    files_discovered: base_disc_files.saturating_add(f_count),
                                    bytes_discovered: base_disc_bytes.saturating_add(b_count),
                                });
                                emit(CoreEvent::QueueItemUpdated {
                                    run_id: Some(run_id.clone()),
                                    item_id: unit.id.clone(),
                                    label: unit.label.clone(),
                                    status: "scanning".to_string(),
                                    completed_files: 0,
                                    total_files: f_count,
                                    completed_bytes: 0,
                                    total_bytes: b_count,
                                    skipped_unchanged_files: 0,
                                    skipped_unchanged_bytes: 0,
                                    error_skips: 0,
                                    current_file: Some(latest.to_string()),
                                });
                            },
                        )
                        .await?
                }
                WorkUnitKind::DirectFiles(files) => RemoteTreeManifest {
                    files: files.clone(),
                    directories: Vec::new(),
                    excluded: Vec::new(),
                    skipped: Vec::new(),
                },
            };

            let mut unit_manifest = RemoteTreeManifest::default();
            for f in raw_part.files {
                if seen_files.insert(f.path.clone()) {
                    total_discovered_files += 1;
                    total_discovered_bytes = total_discovered_bytes.saturating_add(f.size_bytes);
                    combined_manifest.files.push(f.clone());
                    unit_manifest.files.push(f);
                }
            }
            for d in raw_part.directories {
                if seen_dirs.insert(d.clone()) {
                    combined_manifest.directories.push(d.clone());
                    unit_manifest.directories.push(d);
                }
            }
            for ex in raw_part.excluded {
                if seen_excluded.insert(ex.path.clone()) {
                    combined_manifest.excluded.push(ex.clone());
                    unit_manifest.excluded.push(ex);
                }
            }
            let mut unit_scan_unexpected_skips = 0u64;
            for sk in raw_part.skipped {
                if seen_skipped.insert(sk.path.clone()) {
                    if !sk.is_expected_system_skip() {
                        unit_scan_unexpected_skips += 1;
                    }
                    emit(CoreEvent::ItemSkipped {
                        run_id: Some(run_id.clone()),
                        path: sk.path.clone(),
                        reason: sk.reason.clone(),
                        detail: sk.detail.clone(),
                    });
                    combined_manifest.skipped.push(sk.clone());
                    unit_manifest.skipped.push(sk);
                }
            }

            let plan = build_backup_plan(
                &unit_manifest,
                &local_index,
                dest_dir,
                &plan_mode_for_unit,
                request.incremental_mode,
                case_insensitive_host,
            );

            if !plan.case_collisions.is_empty() {
                all_case_collisions.extend(plan.case_collisions.clone());
            }

            // Pre-compute checksums in one batch for same-size existing files under Checksum mode.
            let mut skip_by_checksum: BTreeSet<RemotePath> = BTreeSet::new();
            let mut extra_checksum_skipped_files = 0u64;
            let mut extra_checksum_skipped_bytes = 0u64;
            if let IncrementalCompareMode::Checksum { algorithm } = request.incremental_mode {
                let candidates: Vec<_> = plan
                    .file_pulls
                    .iter()
                    .filter(|a| a.requires_checksum_check)
                    .collect();
                if !candidates.is_empty() {
                    let remote_paths: Vec<RemotePath> =
                        candidates.iter().map(|c| c.remote.path.clone()).collect();
                    let remote_hashes = backend
                        .compute_checksums(&device.serial, &remote_paths, algorithm, cancel)
                        .await?;
                    for action in candidates {
                        cancel.check()?;
                        if let Some(r_hash) = remote_hashes.get(&action.remote.path) {
                            if let Ok(l_hash) = hash_local_file(&action.local_path, algorithm) {
                                if r_hash == &l_hash {
                                    skip_by_checksum.insert(action.remote.path.clone());
                                    extra_checksum_skipped_files += 1;
                                    extra_checksum_skipped_bytes = extra_checksum_skipped_bytes
                                        .saturating_add(action.remote.size_bytes);
                                }
                            }
                        }
                    }
                }
            }

            let unit_transfer_files: u64 = plan
                .fast_dir_pulls
                .iter()
                .map(|d| d.file_count)
                .sum::<u64>()
                + plan
                    .file_pulls
                    .iter()
                    .filter(|f| !skip_by_checksum.contains(&f.remote.path))
                    .count() as u64;
            let unit_transfer_bytes: u64 = plan
                .fast_dir_pulls
                .iter()
                .map(|d| d.total_bytes)
                .sum::<u64>()
                + plan
                    .file_pulls
                    .iter()
                    .filter(|f| !skip_by_checksum.contains(&f.remote.path))
                    .map(|f| f.remote.size_bytes)
                    .sum::<u64>();
            let unit_unchanged_files = plan.skipped_unchanged_files + extra_checksum_skipped_files;
            let unit_unchanged_bytes = plan.skipped_unchanged_bytes + extra_checksum_skipped_bytes;

            progress
                .planned_files
                .fetch_add(unit_transfer_files, Ordering::Relaxed);
            progress
                .planned_bytes
                .fetch_add(unit_transfer_bytes, Ordering::Relaxed);
            progress
                .skipped_unchanged_files
                .fetch_add(unit_unchanged_files, Ordering::Relaxed);
            progress
                .skipped_unchanged_bytes
                .fetch_add(unit_unchanged_bytes, Ordering::Relaxed);
            progress.emit_global(run_id, unit.id.clone(), emit);

            // Transition out of `scanning` immediately so buffered units waiting in the channel
            // stop spinning and display their discovered size/file counts as `queued`.
            emit(CoreEvent::QueueItemUpdated {
                run_id: Some(run_id.clone()),
                item_id: unit.id.clone(),
                label: unit.label.clone(),
                status: "queued".to_string(),
                completed_files: 0,
                total_files: unit_transfer_files,
                completed_bytes: 0,
                total_bytes: unit_transfer_bytes,
                skipped_unchanged_files: unit_unchanged_files,
                skipped_unchanged_bytes: unit_unchanged_bytes,
                error_skips: unit_scan_unexpected_skips,
                current_file: None,
            });

            let scanned = ScannedUnit {
                id: unit.id.clone(),
                label: unit.label.clone(),
                plan,
                skip_by_checksum,
                transfer_files: unit_transfer_files,
                transfer_bytes: unit_transfer_bytes,
                skipped_unchanged_files: unit_unchanged_files,
                skipped_unchanged_bytes: unit_unchanged_bytes,
                scan_skips: unit_scan_unexpected_skips,
            };

            cancel.check()?;
            if tx.send(scanned).is_err() {
                break;
            }
        }

        progress.scanning_done.store(true, Ordering::SeqCst);
        drop(tx);
        progress.emit_global(run_id, String::new(), emit);

        Ok::<(RemoteTreeManifest, Vec<CaseCollisionRecord>), CoreError>((
            combined_manifest,
            all_case_collisions,
        ))
    };

    // Consumer: receives scanned folders immediately and streams them to disk while scanning
    // continues on remaining folders.
    let consumer_fut = async {
        let mut fast_dir_streams = 0u64;
        let mut isolated_error_dirs = 0u64;
        let mut transfer_skipped: Vec<SkippedEntry> = Vec::new();
        let mut announced_transfer = false;

        while let Some(unit) = tokio::select! {
            _ = cancel.cancelled() => return Err(CoreError::Cancelled),
            item = rx.recv() => item,
        } {
            cancel.check()?;
            if unit.transfer_files == 0 {
                let status = if unit.skipped_unchanged_files > 0 {
                    "skipped_unchanged"
                } else if unit.scan_skips > 0 {
                    "completed_with_skips"
                } else {
                    "completed"
                };
                emit(CoreEvent::QueueItemUpdated {
                    run_id: Some(run_id.clone()),
                    item_id: unit.id,
                    label: unit.label,
                    status: status.to_string(),
                    completed_files: 0,
                    total_files: 0,
                    completed_bytes: 0,
                    total_bytes: 0,
                    skipped_unchanged_files: unit.skipped_unchanged_files,
                    skipped_unchanged_bytes: unit.skipped_unchanged_bytes,
                    error_skips: unit.scan_skips,
                    current_file: None,
                });
                continue;
            }

            if !announced_transfer {
                announced_transfer = true;
                emit(CoreEvent::StageChanged {
                    run_id: Some(run_id.clone()),
                    stage: "transferring".to_string(),
                    message: request
                        .locale
                        .pick("Transferring files from device", "正在从设备拉取文件")
                        .to_string(),
                    timestamp: Utc::now(),
                });
            }

            let unit_done_files = AtomicU64::new(0);
            let unit_done_bytes = AtomicU64::new(0);
            let unit_error_skips = AtomicU64::new(unit.scan_skips);

            emit(CoreEvent::QueueItemUpdated {
                run_id: Some(run_id.clone()),
                item_id: unit.id.clone(),
                label: unit.label.clone(),
                status: "transferring".to_string(),
                completed_files: 0,
                total_files: unit.transfer_files,
                completed_bytes: 0,
                total_bytes: unit.transfer_bytes,
                skipped_unchanged_files: unit.skipped_unchanged_files,
                skipped_unchanged_bytes: unit.skipped_unchanged_bytes,
                error_skips: unit_error_skips.load(Ordering::Relaxed),
                current_file: Some(unit.id.clone()),
            });

            // 1. Execute fast directory streams with silent-exit-0 self-healing and error isolation.
            for dir_action in &unit.plan.fast_dir_pulls {
                cancel.check()?;
                progress.emit_global(run_id, dir_action.remote_dir.to_string(), emit);

                let unit_base_f = unit_done_files.load(Ordering::Relaxed);
                let unit_base_b = unit_done_bytes.load(Ordering::Relaxed);
                let base_err_skips = unit_error_skips.load(Ordering::Relaxed);
                let dir_total_bytes = dir_action.total_bytes;
                let dir_total_files = dir_action.file_count;

                let outcome = backend
                    .pull_dir_stream(
                        &device.serial,
                        &dir_action.remote_dir,
                        &dir_action.local_dir,
                        cancel,
                        &|tick| {
                            let in_flight_b = tick
                                .bytes_transferred
                                .or_else(|| {
                                    tick.percent
                                        .map(|p| dir_total_bytes.saturating_mul(u64::from(p)) / 100)
                                })
                                .unwrap_or(0)
                                .min(dir_total_bytes);
                            let in_flight_f = tick
                                .files_transferred
                                .or_else(|| {
                                    tick.percent
                                        .map(|p| dir_total_files.saturating_mul(u64::from(p)) / 100)
                                })
                                .unwrap_or(0)
                                .min(dir_total_files);
                            progress.emit_global_with_in_flight(
                                run_id,
                                tick.item.clone(),
                                in_flight_f,
                                in_flight_b,
                                emit,
                            );
                            emit(CoreEvent::QueueItemUpdated {
                                run_id: Some(run_id.clone()),
                                item_id: unit.id.clone(),
                                label: unit.label.clone(),
                                status: "transferring".to_string(),
                                completed_files: unit_base_f.saturating_add(in_flight_f),
                                total_files: unit.transfer_files,
                                completed_bytes: unit_base_b.saturating_add(in_flight_b),
                                total_bytes: unit.transfer_bytes,
                                skipped_unchanged_files: unit.skipped_unchanged_files,
                                skipped_unchanged_bytes: unit.skipped_unchanged_bytes,
                                error_skips: base_err_skips,
                                current_file: Some(tick.item),
                            });
                        },
                    )
                    .await?;

                if outcome.succeeded {
                    fast_dir_streams += 1;
                    // Android `adb pull <dir>` can return exit 0 while silently skipping files or
                    // subdirectories whose SELinux domain differs from `adbd`. Verify every planned
                    // file landed on disk and heal omissions individually.
                    let mut landed_files = 0u64;
                    let mut landed_bytes = 0u64;
                    let mut omitted = Vec::new();
                    for exp in &dir_action.expected_files {
                        if exp.local_path.is_file() {
                            landed_files += 1;
                            landed_bytes = landed_bytes.saturating_add(exp.remote.size_bytes);
                        } else {
                            omitted.push(exp);
                        }
                    }

                    for exp in omitted {
                        cancel.check()?;
                        let retry = backend
                            .pull_file(&device.serial, &exp.remote.path, &exp.local_path, cancel)
                            .await?;
                        if retry.succeeded && exp.local_path.is_file() {
                            landed_files += 1;
                            landed_bytes = landed_bytes.saturating_add(exp.remote.size_bytes);
                        } else {
                            let reason = retry.skip_reason.unwrap_or(SkipReason::PermissionDenied);
                            let skipped = SkippedEntry {
                                path: exp.remote.path.clone(),
                                reason: reason.clone(),
                                detail: Some(retry.error_output),
                            };
                            if !skipped.is_expected_system_skip() {
                                unit_error_skips.fetch_add(1, Ordering::Relaxed);
                            }
                            emit(CoreEvent::ItemSkipped {
                                run_id: Some(run_id.clone()),
                                path: skipped.path.clone(),
                                reason,
                                detail: skipped.detail.clone(),
                            });
                            transfer_skipped.push(skipped);
                        }
                    }

                    progress
                        .completed_files
                        .fetch_add(landed_files, Ordering::Relaxed);
                    progress
                        .completed_bytes
                        .fetch_add(landed_bytes, Ordering::Relaxed);
                    let u_f =
                        unit_done_files.fetch_add(landed_files, Ordering::Relaxed) + landed_files;
                    let u_b =
                        unit_done_bytes.fetch_add(landed_bytes, Ordering::Relaxed) + landed_bytes;

                    progress.emit_global(run_id, dir_action.remote_dir.to_string(), emit);
                    emit(CoreEvent::QueueItemUpdated {
                        run_id: Some(run_id.clone()),
                        item_id: unit.id.clone(),
                        label: unit.label.clone(),
                        status: "transferring".to_string(),
                        completed_files: u_f,
                        total_files: unit.transfer_files,
                        completed_bytes: u_b,
                        total_bytes: unit.transfer_bytes,
                        skipped_unchanged_files: unit.skipped_unchanged_files,
                        skipped_unchanged_bytes: unit.skipped_unchanged_bytes,
                        error_skips: unit_error_skips.load(Ordering::Relaxed),
                        current_file: Some(dir_action.remote_dir.to_string()),
                    });
                } else {
                    isolated_error_dirs += 1;
                    emit(CoreEvent::Log {
                        run_id: Some(run_id.clone()),
                        level: LogLevel::Warn,
                        message: format!(
                            "Directory stream failed on {}; switching to recursive isolation: {}",
                            dir_action.remote_dir, outcome.error_output
                        ),
                        timestamp: Utc::now(),
                    });
                    let expected_refs: Vec<&crate::planner::FilePullAction> =
                        dir_action.expected_files.iter().collect();
                    let iso = pull_dir_with_isolation(
                        backend,
                        &device.serial,
                        &dir_action.remote_dir,
                        &dir_action.local_dir,
                        &expected_refs,
                        run_id,
                        &progress,
                        &unit.id,
                        &unit.label,
                        &unit_done_files,
                        &unit_done_bytes,
                        unit.transfer_files,
                        unit.transfer_bytes,
                        unit.skipped_unchanged_files,
                        unit.skipped_unchanged_bytes,
                        &unit_error_skips,
                        cancel,
                        emit,
                    )
                    .await?;
                    isolated_error_dirs += iso.nested_isolated_dirs;
                    fast_dir_streams += iso.nested_fast_streams;
                    transfer_skipped.extend(iso.skipped);
                }
            }

            // 2. Execute individual file pulls for incremental deltas, root files, or collision dirs.
            for action in &unit.plan.file_pulls {
                cancel.check()?;
                if unit.skip_by_checksum.contains(&action.remote.path) {
                    continue;
                }

                let u_base_f = unit_done_files.load(Ordering::Relaxed);
                let u_base_b = unit_done_bytes.load(Ordering::Relaxed);
                progress.emit_global(run_id, action.remote.path.to_string(), emit);

                let outcome = pull_file_with_live_progress(
                    backend,
                    &device.serial,
                    &action.remote.path,
                    &action.local_path,
                    action.remote.size_bytes,
                    run_id,
                    &progress,
                    &unit.id,
                    &unit.label,
                    u_base_f,
                    u_base_b,
                    unit.transfer_files,
                    unit.transfer_bytes,
                    unit.skipped_unchanged_files,
                    unit.skipped_unchanged_bytes,
                    unit_error_skips.load(Ordering::Relaxed),
                    cancel,
                    emit,
                )
                .await?;

                if outcome.succeeded {
                    progress.completed_files.fetch_add(1, Ordering::Relaxed);
                    progress
                        .completed_bytes
                        .fetch_add(action.remote.size_bytes, Ordering::Relaxed);
                    let u_f = unit_done_files.fetch_add(1, Ordering::Relaxed) + 1;
                    let u_b = unit_done_bytes
                        .fetch_add(action.remote.size_bytes, Ordering::Relaxed)
                        + action.remote.size_bytes;
                    progress.emit_global(run_id, action.remote.path.to_string(), emit);
                    emit(CoreEvent::QueueItemUpdated {
                        run_id: Some(run_id.clone()),
                        item_id: unit.id.clone(),
                        label: unit.label.clone(),
                        status: "transferring".to_string(),
                        completed_files: u_f,
                        total_files: unit.transfer_files,
                        completed_bytes: u_b,
                        total_bytes: unit.transfer_bytes,
                        skipped_unchanged_files: unit.skipped_unchanged_files,
                        skipped_unchanged_bytes: unit.skipped_unchanged_bytes,
                        error_skips: unit_error_skips.load(Ordering::Relaxed),
                        current_file: Some(action.remote.path.to_string()),
                    });
                } else {
                    let reason = outcome.skip_reason.unwrap_or(SkipReason::IoError {
                        detail: outcome.error_output.clone(),
                    });
                    let skipped = SkippedEntry {
                        path: action.remote.path.clone(),
                        reason: reason.clone(),
                        detail: Some(outcome.error_output),
                    };
                    if !skipped.is_expected_system_skip() {
                        unit_error_skips.fetch_add(1, Ordering::Relaxed);
                    }
                    emit(CoreEvent::ItemSkipped {
                        run_id: Some(run_id.clone()),
                        path: skipped.path.clone(),
                        reason,
                        detail: skipped.detail.clone(),
                    });
                    transfer_skipped.push(skipped);
                }
            }

            let final_error_skips = unit_error_skips.load(Ordering::Relaxed);
            let final_status = if final_error_skips > 0 {
                "completed_with_skips"
            } else {
                "completed"
            };
            emit(CoreEvent::QueueItemUpdated {
                run_id: Some(run_id.clone()),
                item_id: unit.id,
                label: unit.label,
                status: final_status.to_string(),
                completed_files: unit_done_files.load(Ordering::Relaxed),
                total_files: unit.transfer_files,
                completed_bytes: unit_done_bytes.load(Ordering::Relaxed),
                total_bytes: unit.transfer_bytes,
                skipped_unchanged_files: unit.skipped_unchanged_files,
                skipped_unchanged_bytes: unit.skipped_unchanged_bytes,
                error_skips: final_error_skips,
                current_file: None,
            });
        }

        Ok::<(u64, u64, Vec<SkippedEntry>), CoreError>((
            fast_dir_streams,
            isolated_error_dirs,
            transfer_skipped,
        ))
    };

    // Use `try_join!` so cancellation or error on either side drops the sibling immediately
    // instead of deadlocking a producer parked on a full bounded `mpsc::channel`.
    let (
        (mut combined_manifest, all_case_collisions),
        (fast_dir_streams, isolated_error_dirs, transfer_skipped),
    ) = tokio::try_join!(producer_fut, consumer_fut)?;

    combined_manifest.skipped.extend(transfer_skipped);
    combined_manifest.skipped = dedup_skipped(combined_manifest.skipped);
    combined_manifest.excluded = dedup_excluded(combined_manifest.excluded);

    if !all_case_collisions.is_empty() {
        let meta_dir = dest_dir.join(META_DIR_NAME);
        fs::create_dir_all(&meta_dir)?;
        let map_file = meta_dir.join(CASE_COLLISIONS_FILE);
        let serialized = serde_json::to_string_pretty(&all_case_collisions).map_err(|err| {
            CoreError::Io(std::io::Error::other(format!(
                "failed to serialize case-collision table: {err}"
            )))
        })?;
        fs::write(map_file, serialized)?;
        emit(CoreEvent::Log {
            run_id: Some(run_id.clone()),
            level: LogLevel::Warn,
            message: format!(
                "Detected {} case-insensitive filename collision(s); mapped losslessly in {}/{}",
                all_case_collisions.len(),
                META_DIR_NAME,
                CASE_COLLISIONS_FILE
            ),
            timestamp: Utc::now(),
        });
    }

    // 3. Mirror mode extra-file quarantine or deletion executes strictly AFTER scanning is 100%
    // complete so no unscanned folder can ever be mistaken for an extra host file.
    let mut mirror_actions: Vec<QuarantinedEntry> = Vec::new();
    let mut protected_unreadable_prefixes: Vec<RemotePath> = Vec::new();
    if let BackupMode::ExactMirror { extra_policy, .. } = &request.mode {
        let (mirror_extras, protected) = plan_mirror_extras(&combined_manifest, &local_index);
        protected_unreadable_prefixes = protected;

        if !mirror_extras.is_empty() {
            emit(CoreEvent::StageChanged {
                run_id: Some(run_id.clone()),
                stage: "mirroring".to_string(),
                message: request
                    .locale
                    .pick(
                        "Reconciling extra host files for mirror mode",
                        "正在处理镜像模式下的本机多余文件",
                    )
                    .to_string(),
                timestamp: Utc::now(),
            });

            let quarantine_root = dest_dir.join(REMOVED_DIR_NAME).join(run_id.as_str());
            for extra in &mirror_extras {
                cancel.check()?;
                match extra_policy {
                    MirrorExtraPolicy::Quarantine => {
                        let target = quarantine_root.join(&extra.relative_path);
                        if let Some(parent) = target.parent() {
                            fs::create_dir_all(parent)?;
                        }
                        fs::rename(&extra.host_path, &target)?;
                        mirror_actions.push(QuarantinedEntry {
                            relative_path: extra.relative_path.clone(),
                            moved_to: Some(target),
                            size_bytes: extra.size_bytes,
                        });
                    }
                    MirrorExtraPolicy::PermanentDelete => {
                        if extra.host_path.exists() {
                            fs::remove_file(&extra.host_path)?;
                        }
                        mirror_actions.push(QuarantinedEntry {
                            relative_path: extra.relative_path.clone(),
                            moved_to: None,
                            size_bytes: extra.size_bytes,
                        });
                    }
                }
            }
        }
    }

    // 4. Optional app inventory and APK export.
    let app_export = if request.export_app_inventory || request.export_apks {
        Some(
            export_apps(
                backend,
                &device.serial,
                dest_dir,
                request.export_apks,
                cancel,
            )
            .await?,
        )
    } else {
        None
    };

    let hints = detect_storage_hints(&combined_manifest, &canonical_storage_paths, request.locale);
    let all_skipped = combined_manifest.skipped.clone();

    let summary = BackupSummary {
        destination: dest_dir.to_path_buf(),
        mode: request.mode.clone(),
        scope: request.scope.clone(),
        incremental_mode: request.incremental_mode,
        files_copied: progress.completed_files.load(Ordering::Relaxed),
        bytes_copied: progress.completed_bytes.load(Ordering::Relaxed),
        files_skipped_unchanged: progress.skipped_unchanged_files.load(Ordering::Relaxed),
        bytes_skipped_unchanged: progress.skipped_unchanged_bytes.load(Ordering::Relaxed),
        fast_dir_streams,
        isolated_error_dirs,
        excluded: combined_manifest.excluded,
        skipped: all_skipped.clone(),
        case_collisions: all_case_collisions,
        mirror_actions,
        protected_unreadable_prefixes,
        hints,
        app_export,
        duration_ms: transfer_start.elapsed().as_millis() as u64,
    };

    // 5. Optional independent post-backup verification (3-way reconciled with copy-time manifest).
    let verification = if request.verify_after_backup {
        let verify_req = VerifyRequest {
            serial: device.serial.clone(),
            local_dir: dest_dir.to_path_buf(),
            scope: Some(request.scope.clone()),
            level: request.verify_level,
            known_skipped: all_skipped,
            locale: request.locale,
        };
        Some(
            run_post_backup_verification(
                backend,
                device,
                &verify_req,
                &combined_manifest.files,
                cancel,
                &sink_adapter,
            )
            .await?,
        )
    } else {
        None
    };

    Ok((summary, verification))
}

#[allow(clippy::too_many_arguments)]
async fn discover_work_units<F>(
    backend: &dyn DeviceBackend,
    device: &DeviceInfo,
    scope: &ScanScope,
    user_roots: &[(RemotePath, crate::types::StorageRootKind, String)],
    prune_paths: &[RemotePath],
    locale: crate::i18n::Locale,
    cancel: &CancelToken,
    run_id: &RunId,
    emit: &F,
) -> CoreResult<(Vec<WorkUnit>, Vec<ExcludedPath>, Vec<SkippedEntry>)>
where
    F: Fn(CoreEvent) + Send + Sync,
{
    let mut units = Vec::new();
    let mut excluded = Vec::new();
    let mut skipped = Vec::new();

    match scope {
        ScanScope::CustomPaths { paths } => {
            if paths.is_empty() {
                return Err(CoreError::InvalidArgument {
                    detail: "custom backup scope requires at least one remote path".to_string(),
                });
            }
            let mut regular_units = Vec::new();
            let mut deferred_android_units = Vec::new();
            for p in paths {
                let label = if p.is_root() {
                    "/".to_string()
                } else {
                    p.file_name().to_string()
                };
                let work = WorkUnit {
                    id: p.to_string(),
                    label: label.clone(),
                    kind: WorkUnitKind::Subtree(p.clone()),
                };
                // Defer top-level `Android` (`Android/data` holds tens of thousands of small
                // files) when the user selects multiple folders so photos and documents finish
                // quickly first.
                if paths.len() > 1 && label.eq_ignore_ascii_case("Android") {
                    deferred_android_units.push(work);
                } else {
                    regular_units.push(work);
                }
            }
            units.extend(regular_units);
            units.extend(deferred_android_units);
        }
        ScanScope::AllUserStorage => {
            expand_user_roots_into_units(
                backend,
                &device.serial,
                user_roots,
                prune_paths,
                locale,
                cancel,
                run_id,
                emit,
                &mut units,
                &mut excluded,
                &mut skipped,
            )
            .await?;
        }
        ScanScope::FullRoot => {
            let storage_root = RemotePath::parse("/storage").expect("static path");
            match backend
                .list_dir(&device.serial, &RemotePath::root(), cancel)
                .await
            {
                Ok(listing) => {
                    for sk in listing.skipped {
                        emit(CoreEvent::ItemSkipped {
                            run_id: Some(run_id.clone()),
                            path: sk.path.clone(),
                            reason: sk.reason.clone(),
                            detail: sk.detail.clone(),
                        });
                        skipped.push(sk);
                    }
                    let mut root_files = Vec::new();
                    let mut root_dirs = Vec::new();
                    for entry in listing.entries {
                        if prune_paths.iter().any(|p| entry.path.starts_with_path(p)) {
                            continue;
                        }
                        if entry.kind == RemoteEntryKind::Symlink {
                            excluded.push(ExcludedPath {
                                path: entry.path,
                                reason: ExclusionReason::SymlinkAlias {
                                    target: entry.symlink_target,
                                },
                            });
                            continue;
                        }
                        if entry.accessible == Some(false) {
                            let sk = SkippedEntry {
                                path: entry.path,
                                reason: SkipReason::PermissionDenied,
                                detail: Some("permission denied".to_string()),
                            };
                            emit(CoreEvent::ItemSkipped {
                                run_id: Some(run_id.clone()),
                                path: sk.path.clone(),
                                reason: sk.reason.clone(),
                                detail: sk.detail.clone(),
                            });
                            skipped.push(sk);
                            continue;
                        }
                        if entry.path == storage_root {
                            expand_user_roots_into_units(
                                backend,
                                &device.serial,
                                user_roots,
                                prune_paths,
                                locale,
                                cancel,
                                run_id,
                                emit,
                                &mut units,
                                &mut excluded,
                                &mut skipped,
                            )
                            .await?;
                        } else if entry.kind == RemoteEntryKind::Directory {
                            root_dirs.push(entry.path);
                        } else if entry.kind == RemoteEntryKind::File {
                            root_files.push(RemoteFileEntry {
                                path: entry.path,
                                size_bytes: entry.size_bytes,
                                mtime_secs: entry.mtime_secs,
                            });
                        }
                    }
                    if !root_files.is_empty() {
                        units.push(WorkUnit {
                            id: "/".to_string(),
                            label: locale.pick("Root files (/)", "根目录文件 (/)").to_string(),
                            kind: WorkUnitKind::DirectFiles(root_files),
                        });
                    }
                    for dir in root_dirs {
                        units.push(WorkUnit {
                            id: dir.to_string(),
                            label: dir.to_string(),
                            kind: WorkUnitKind::Subtree(dir),
                        });
                    }
                }
                Err(_) => {
                    units.push(WorkUnit {
                        id: "/".to_string(),
                        label: "/".to_string(),
                        kind: WorkUnitKind::Subtree(RemotePath::root()),
                    });
                }
            }
        }
    }

    Ok((units, excluded, skipped))
}

#[allow(clippy::too_many_arguments)]
async fn expand_user_roots_into_units<F>(
    backend: &dyn DeviceBackend,
    serial: &crate::types::DeviceSerial,
    user_roots: &[(RemotePath, crate::types::StorageRootKind, String)],
    prune_paths: &[RemotePath],
    locale: crate::i18n::Locale,
    cancel: &CancelToken,
    run_id: &RunId,
    emit: &F,
    units: &mut Vec<WorkUnit>,
    excluded: &mut Vec<ExcludedPath>,
    skipped: &mut Vec<SkippedEntry>,
) -> CoreResult<()>
where
    F: Fn(CoreEvent) + Send + Sync,
{
    let multi_root = user_roots.len() > 1;
    for (root, _, root_label) in user_roots {
        cancel.check()?;
        match backend.list_dir(serial, root, cancel).await {
            Ok(listing) => {
                for sk in listing.skipped {
                    emit(CoreEvent::ItemSkipped {
                        run_id: Some(run_id.clone()),
                        path: sk.path.clone(),
                        reason: sk.reason.clone(),
                        detail: sk.detail.clone(),
                    });
                    skipped.push(sk);
                }

                let mut root_files = Vec::new();
                let mut child_dirs = Vec::new();
                let mut deferred_android: Vec<(String, RemotePath)> = Vec::new();

                for entry in listing.entries {
                    if prune_paths.iter().any(|p| entry.path.starts_with_path(p)) {
                        continue;
                    }
                    match entry.kind {
                        RemoteEntryKind::Directory => {
                            let label = if multi_root {
                                format!("{root_label}/{}", entry.name)
                            } else {
                                entry.name.clone()
                            };
                            // Defer `Android` (`Android/data` often holds 100k+ small files) after
                            // everyday personal folders so photos/docs finish quickly first.
                            if entry.name.eq_ignore_ascii_case("Android") {
                                deferred_android.push((label, entry.path));
                            } else {
                                child_dirs.push((label, entry.path));
                            }
                        }
                        RemoteEntryKind::File => {
                            root_files.push(RemoteFileEntry {
                                path: entry.path,
                                size_bytes: entry.size_bytes,
                                mtime_secs: entry.mtime_secs,
                            });
                        }
                        RemoteEntryKind::Symlink => {
                            excluded.push(ExcludedPath {
                                path: entry.path,
                                reason: ExclusionReason::SymlinkAlias {
                                    target: entry.symlink_target,
                                },
                            });
                        }
                        RemoteEntryKind::Other => {}
                    }
                }

                if !root_files.is_empty() {
                    let label = if multi_root {
                        format!("{root_label} ({})", locale.pick("root files", "根目录文件"))
                    } else {
                        locale
                            .pick("Storage root files", "存储根目录文件")
                            .to_string()
                    };
                    units.push(WorkUnit {
                        id: format!("{root}#files"),
                        label,
                        kind: WorkUnitKind::DirectFiles(root_files),
                    });
                }

                for (label, path) in child_dirs.into_iter().chain(deferred_android) {
                    units.push(WorkUnit {
                        id: path.to_string(),
                        label,
                        kind: WorkUnitKind::Subtree(path),
                    });
                }
            }
            Err(_) => {
                units.push(WorkUnit {
                    id: root.to_string(),
                    label: root_label.clone(),
                    kind: WorkUnitKind::Subtree(root.clone()),
                });
            }
        }
    }
    Ok(())
}

struct IsolationOutcome {
    nested_fast_streams: u64,
    nested_isolated_dirs: u64,
    skipped: Vec<SkippedEntry>,
}

/// Returns `true` if `local_path` already landed cleanly from an aborted parent `adb pull -a`
/// during this run (matching exact byte length and mtime within FAT/exFAT 2-second granularity).
fn file_already_landed_intact(
    local_path: &Path,
    expected_size: u64,
    expected_mtime_secs: i64,
) -> bool {
    let Ok(meta) = fs::metadata(local_path) else {
        return false;
    };
    if !meta.is_file() || meta.len() != expected_size {
        return false;
    }
    if expected_mtime_secs <= 0 {
        return expected_size > 0;
    }
    let Some(local_mtime) = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64)
    else {
        return false;
    };
    (local_mtime - expected_mtime_secs).abs() <= 2
}

#[allow(clippy::too_many_arguments)]
fn pull_dir_with_isolation<'a, F>(
    backend: &'a dyn DeviceBackend,
    serial: &'a crate::types::DeviceSerial,
    remote_dir: &'a RemotePath,
    local_dir: &'a Path,
    expected_files: &'a [&'a crate::planner::FilePullAction],
    run_id: &'a RunId,
    progress: &'a SharedProgress,
    unit_id: &'a str,
    unit_label: &'a str,
    unit_done_files: &'a AtomicU64,
    unit_done_bytes: &'a AtomicU64,
    unit_total_files: u64,
    unit_total_bytes: u64,
    unit_unchanged_files: u64,
    unit_unchanged_bytes: u64,
    unit_error_skips: &'a AtomicU64,
    cancel: &'a CancelToken,
    emit: &'a F,
) -> std::pin::Pin<Box<dyn std::future::Future<Output = CoreResult<IsolationOutcome>> + Send + 'a>>
where
    F: Fn(CoreEvent) + Send + Sync,
{
    Box::pin(async move {
        cancel.check()?;
        let mut out = IsolationOutcome {
            nested_fast_streams: 0,
            nested_isolated_dirs: 0,
            skipped: Vec::new(),
        };

        if expected_files.is_empty() {
            fs::create_dir_all(local_dir)?;
            return Ok(out);
        }

        let listing = match backend.list_dir_shallow(serial, remote_dir, cancel).await {
            Ok(l) => l,
            Err(CoreError::PermissionDenied { detail, .. }) => {
                let entry = SkippedEntry {
                    path: remote_dir.clone(),
                    reason: SkipReason::PermissionDenied,
                    detail: Some(detail),
                };
                if !entry.is_expected_system_skip() {
                    unit_error_skips.fetch_add(1, Ordering::Relaxed);
                }
                emit(CoreEvent::ItemSkipped {
                    run_id: Some(run_id.clone()),
                    path: entry.path.clone(),
                    reason: entry.reason.clone(),
                    detail: entry.detail.clone(),
                });
                out.skipped.push(entry);
                return Ok(out);
            }
            Err(err) => {
                let entry = SkippedEntry {
                    path: remote_dir.clone(),
                    reason: SkipReason::IoError {
                        detail: err.to_string(),
                    },
                    detail: Some(err.to_string()),
                };
                if !entry.is_expected_system_skip() {
                    unit_error_skips.fetch_add(1, Ordering::Relaxed);
                }
                emit(CoreEvent::ItemSkipped {
                    run_id: Some(run_id.clone()),
                    path: entry.path.clone(),
                    reason: entry.reason.clone(),
                    detail: entry.detail.clone(),
                });
                out.skipped.push(entry);
                return Ok(out);
            }
        };

        let already_skipped: BTreeSet<RemotePath> =
            listing.skipped.iter().map(|s| s.path.clone()).collect();
        for sk in &listing.skipped {
            if !sk.is_expected_system_skip() {
                unit_error_skips.fetch_add(1, Ordering::Relaxed);
            }
            emit(CoreEvent::ItemSkipped {
                run_id: Some(run_id.clone()),
                path: sk.path.clone(),
                reason: sk.reason.clone(),
                detail: sk.detail.clone(),
            });
        }
        out.skipped.extend(listing.skipped);
        fs::create_dir_all(local_dir)?;

        // Partition `expected_files` by immediate child segment in O(N) once per directory level
        // so looking up descendants for each child directory is O(1) instead of O(N * M).
        let remote_prefix = remote_dir.as_str();
        let mut expected_by_child: HashMap<&str, Vec<&crate::planner::FilePullAction>> =
            HashMap::new();
        for &exp in expected_files {
            let rel = exp
                .remote
                .path
                .as_str()
                .strip_prefix(remote_prefix)
                .unwrap_or("")
                .trim_start_matches('/');
            if let Some(first_seg) = rel.split('/').next().filter(|s| !s.is_empty()) {
                expected_by_child.entry(first_seg).or_default().push(exp);
            }
        }

        for child in listing.entries {
            cancel.check()?;
            if child.accessible == Some(false) && already_skipped.contains(&child.path) {
                continue;
            }
            let child_local = local_dir.join(&child.name);
            match child.kind {
                RemoteEntryKind::File => {
                    let already_intact = file_already_landed_intact(
                        &child_local,
                        child.size_bytes,
                        child.mtime_secs,
                    );
                    let succeeded = if already_intact {
                        true
                    } else {
                        let u_base_f = unit_done_files.load(Ordering::Relaxed);
                        let u_base_b = unit_done_bytes.load(Ordering::Relaxed);
                        let outcome = pull_file_with_live_progress(
                            backend,
                            serial,
                            &child.path,
                            &child_local,
                            child.size_bytes,
                            run_id,
                            progress,
                            unit_id,
                            unit_label,
                            u_base_f,
                            u_base_b,
                            unit_total_files,
                            unit_total_bytes,
                            unit_unchanged_files,
                            unit_unchanged_bytes,
                            unit_error_skips.load(Ordering::Relaxed),
                            cancel,
                            emit,
                        )
                        .await?;
                        if outcome.succeeded {
                            true
                        } else {
                            let reason =
                                outcome.skip_reason.unwrap_or(SkipReason::PermissionDenied);
                            let skipped = SkippedEntry {
                                path: child.path.clone(),
                                reason: reason.clone(),
                                detail: Some(outcome.error_output),
                            };
                            if !skipped.is_expected_system_skip() {
                                unit_error_skips.fetch_add(1, Ordering::Relaxed);
                            }
                            emit(CoreEvent::ItemSkipped {
                                run_id: Some(run_id.clone()),
                                path: skipped.path.clone(),
                                reason,
                                detail: skipped.detail.clone(),
                            });
                            out.skipped.push(skipped);
                            false
                        }
                    };

                    if succeeded {
                        progress.completed_files.fetch_add(1, Ordering::Relaxed);
                        progress
                            .completed_bytes
                            .fetch_add(child.size_bytes, Ordering::Relaxed);
                        let u_f = unit_done_files.fetch_add(1, Ordering::Relaxed) + 1;
                        let u_b = unit_done_bytes.fetch_add(child.size_bytes, Ordering::Relaxed)
                            + child.size_bytes;
                        progress.emit_global(run_id, child.path.to_string(), emit);
                        emit(CoreEvent::QueueItemUpdated {
                            run_id: Some(run_id.clone()),
                            item_id: unit_id.to_string(),
                            label: unit_label.to_string(),
                            status: "transferring".to_string(),
                            completed_files: u_f,
                            total_files: unit_total_files,
                            completed_bytes: u_b,
                            total_bytes: unit_total_bytes,
                            skipped_unchanged_files: unit_unchanged_files,
                            skipped_unchanged_bytes: unit_unchanged_bytes,
                            error_skips: unit_error_skips.load(Ordering::Relaxed),
                            current_file: Some(child.path.to_string()),
                        });
                    }
                }
                RemoteEntryKind::Directory => {
                    let expected_under = expected_by_child
                        .get(child.name.as_str())
                        .map(Vec::as_slice)
                        .unwrap_or(&[]);

                    // Fast path 0: directory contained zero planned files at scan time (e.g.
                    // thousands of empty UUID cache folders); create locally with zero ADB overhead.
                    if expected_under.is_empty() {
                        fs::create_dir_all(&child_local)?;
                        continue;
                    }

                    // Fast path 1: directory already exists locally from the aborted parent
                    // `adb pull -a` AND every planned file beneath it landed intact; credit
                    // immediately without re-crawling or re-pulling thousands of subdirs.
                    if child_local.exists()
                        && expected_under.iter().all(|exp| {
                            file_already_landed_intact(
                                &exp.local_path,
                                exp.remote.size_bytes,
                                exp.remote.mtime_secs,
                            )
                        })
                    {
                        let landed_f = expected_under.len() as u64;
                        let landed_b: u64 =
                            expected_under.iter().map(|e| e.remote.size_bytes).sum();
                        progress
                            .completed_files
                            .fetch_add(landed_f, Ordering::Relaxed);
                        progress
                            .completed_bytes
                            .fetch_add(landed_b, Ordering::Relaxed);
                        let u_f = unit_done_files.fetch_add(landed_f, Ordering::Relaxed) + landed_f;
                        let u_b = unit_done_bytes.fetch_add(landed_b, Ordering::Relaxed) + landed_b;
                        progress.emit_global(run_id, child.path.to_string(), emit);
                        emit(CoreEvent::QueueItemUpdated {
                            run_id: Some(run_id.clone()),
                            item_id: unit_id.to_string(),
                            label: unit_label.to_string(),
                            status: "transferring".to_string(),
                            completed_files: u_f,
                            total_files: unit_total_files,
                            completed_bytes: u_b,
                            total_bytes: unit_total_bytes,
                            skipped_unchanged_files: unit_unchanged_files,
                            skipped_unchanged_bytes: unit_unchanged_bytes,
                            error_skips: unit_error_skips.load(Ordering::Relaxed),
                            current_file: Some(child.path.to_string()),
                        });
                        continue;
                    }

                    // Fast path 2: uncreated subdirectory streams as one persistent `adb pull -a`
                    // with live in-flight progress forwarded to both global and queue UI events.
                    if !child_local.exists() {
                        let child_total_files = expected_under.len() as u64;
                        let child_total_bytes: u64 =
                            expected_under.iter().map(|e| e.remote.size_bytes).sum();
                        let unit_base_f = unit_done_files.load(Ordering::Relaxed);
                        let unit_base_b = unit_done_bytes.load(Ordering::Relaxed);
                        let base_err_skips = unit_error_skips.load(Ordering::Relaxed);

                        let dir_res = backend
                            .pull_dir_stream(serial, &child.path, &child_local, cancel, &|tick| {
                                let in_flight_b = tick
                                    .bytes_transferred
                                    .or_else(|| {
                                        tick.percent.map(|p| {
                                            child_total_bytes.saturating_mul(u64::from(p)) / 100
                                        })
                                    })
                                    .unwrap_or(0)
                                    .min(child_total_bytes);
                                let in_flight_f = tick
                                    .files_transferred
                                    .or_else(|| {
                                        tick.percent.map(|p| {
                                            child_total_files.saturating_mul(u64::from(p)) / 100
                                        })
                                    })
                                    .unwrap_or(0)
                                    .min(child_total_files);
                                progress.emit_global_with_in_flight(
                                    run_id,
                                    tick.item.clone(),
                                    in_flight_f,
                                    in_flight_b,
                                    emit,
                                );
                                emit(CoreEvent::QueueItemUpdated {
                                    run_id: Some(run_id.clone()),
                                    item_id: unit_id.to_string(),
                                    label: unit_label.to_string(),
                                    status: "transferring".to_string(),
                                    completed_files: unit_base_f.saturating_add(in_flight_f),
                                    total_files: unit_total_files,
                                    completed_bytes: unit_base_b.saturating_add(in_flight_b),
                                    total_bytes: unit_total_bytes,
                                    skipped_unchanged_files: unit_unchanged_files,
                                    skipped_unchanged_bytes: unit_unchanged_bytes,
                                    error_skips: base_err_skips,
                                    current_file: Some(tick.item),
                                });
                            })
                            .await?;
                        if dir_res.succeeded {
                            out.nested_fast_streams += 1;
                            // Self-heal any files silently omitted by `adb pull` despite exit 0
                            // (e.g., subdirectories with distinct SELinux labels like `rfsa/adsp`).
                            let mut landed_f = 0u64;
                            let mut landed_b = 0u64;
                            for &exp in expected_under {
                                if exp.local_path.is_file() {
                                    landed_f += 1;
                                    landed_b = landed_b.saturating_add(exp.remote.size_bytes);
                                } else {
                                    cancel.check()?;
                                    let retry = pull_file_with_live_progress(
                                        backend,
                                        serial,
                                        &exp.remote.path,
                                        &exp.local_path,
                                        exp.remote.size_bytes,
                                        run_id,
                                        progress,
                                        unit_id,
                                        unit_label,
                                        unit_base_f.saturating_add(landed_f),
                                        unit_base_b.saturating_add(landed_b),
                                        unit_total_files,
                                        unit_total_bytes,
                                        unit_unchanged_files,
                                        unit_unchanged_bytes,
                                        unit_error_skips.load(Ordering::Relaxed),
                                        cancel,
                                        emit,
                                    )
                                    .await?;
                                    if retry.succeeded && exp.local_path.is_file() {
                                        landed_f += 1;
                                        landed_b = landed_b.saturating_add(exp.remote.size_bytes);
                                    } else {
                                        let reason = retry
                                            .skip_reason
                                            .unwrap_or(SkipReason::PermissionDenied);
                                        let skipped = SkippedEntry {
                                            path: exp.remote.path.clone(),
                                            reason: reason.clone(),
                                            detail: Some(retry.error_output),
                                        };
                                        if !skipped.is_expected_system_skip() {
                                            unit_error_skips.fetch_add(1, Ordering::Relaxed);
                                        }
                                        emit(CoreEvent::ItemSkipped {
                                            run_id: Some(run_id.clone()),
                                            path: skipped.path.clone(),
                                            reason,
                                            detail: skipped.detail.clone(),
                                        });
                                        out.skipped.push(skipped);
                                    }
                                }
                            }
                            progress
                                .completed_files
                                .fetch_add(landed_f, Ordering::Relaxed);
                            progress
                                .completed_bytes
                                .fetch_add(landed_b, Ordering::Relaxed);
                            let u_f =
                                unit_done_files.fetch_add(landed_f, Ordering::Relaxed) + landed_f;
                            let u_b =
                                unit_done_bytes.fetch_add(landed_b, Ordering::Relaxed) + landed_b;
                            progress.emit_global(run_id, child.path.to_string(), emit);
                            emit(CoreEvent::QueueItemUpdated {
                                run_id: Some(run_id.clone()),
                                item_id: unit_id.to_string(),
                                label: unit_label.to_string(),
                                status: "transferring".to_string(),
                                completed_files: u_f,
                                total_files: unit_total_files,
                                completed_bytes: u_b,
                                total_bytes: unit_total_bytes,
                                skipped_unchanged_files: unit_unchanged_files,
                                skipped_unchanged_bytes: unit_unchanged_bytes,
                                error_skips: unit_error_skips.load(Ordering::Relaxed),
                                current_file: Some(child.path.to_string()),
                            });
                            continue;
                        }
                    }

                    out.nested_isolated_dirs += 1;
                    let nested = pull_dir_with_isolation(
                        backend,
                        serial,
                        &child.path,
                        &child_local,
                        expected_under,
                        run_id,
                        progress,
                        unit_id,
                        unit_label,
                        unit_done_files,
                        unit_done_bytes,
                        unit_total_files,
                        unit_total_bytes,
                        unit_unchanged_files,
                        unit_unchanged_bytes,
                        unit_error_skips,
                        cancel,
                        emit,
                    )
                    .await?;
                    out.nested_fast_streams += nested.nested_fast_streams;
                    out.nested_isolated_dirs += nested.nested_isolated_dirs;
                    out.skipped.extend(nested.skipped);
                }
                RemoteEntryKind::Symlink | RemoteEntryKind::Other => {}
            }
        }

        Ok(out)
    })
}

#[allow(clippy::too_many_arguments)]
async fn pull_file_with_live_progress<F>(
    backend: &dyn DeviceBackend,
    serial: &crate::types::DeviceSerial,
    remote_path: &RemotePath,
    local_path: &Path,
    expected_bytes: u64,
    run_id: &RunId,
    progress: &SharedProgress,
    unit_id: &str,
    unit_label: &str,
    unit_base_files: u64,
    unit_base_bytes: u64,
    unit_total_files: u64,
    unit_total_bytes: u64,
    unit_unchanged_files: u64,
    unit_unchanged_bytes: u64,
    unit_error_skips: u64,
    cancel: &CancelToken,
    emit: &F,
) -> CoreResult<crate::adb::backend::PullOutcome>
where
    F: Fn(CoreEvent) + Send + Sync,
{
    if expected_bytes < 1_048_576 {
        return backend
            .pull_file(serial, remote_path, local_path, cancel)
            .await;
    }

    let pull_fut = backend.pull_file(serial, remote_path, local_path, cancel);
    tokio::pin!(pull_fut);

    let mut ticker = tokio::time::interval(std::time::Duration::from_millis(350));
    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    ticker.tick().await;
    let mut last_seen = 0u64;

    loop {
        tokio::select! {
            res = &mut pull_fut => return res,
            _ = ticker.tick() => {
                let current_len = fs::metadata(local_path).map(|m| m.len()).unwrap_or(0).min(expected_bytes);
                if current_len > last_seen {
                    last_seen = current_len;
                    progress.emit_global_with_in_flight(
                        run_id,
                        remote_path.to_string(),
                        0,
                        current_len,
                        emit,
                    );
                    emit(CoreEvent::QueueItemUpdated {
                        run_id: Some(run_id.clone()),
                        item_id: unit_id.to_string(),
                        label: unit_label.to_string(),
                        status: "transferring".to_string(),
                        completed_files: unit_base_files,
                        total_files: unit_total_files,
                        completed_bytes: unit_base_bytes.saturating_add(current_len),
                        total_bytes: unit_total_bytes,
                        skipped_unchanged_files: unit_unchanged_files,
                        skipped_unchanged_bytes: unit_unchanged_bytes,
                        error_skips: unit_error_skips,
                        current_file: Some(remote_path.to_string()),
                    });
                }
            }
        }
    }
}

fn sanitize_slug(raw: &str) -> String {
    let mut slug: String = raw
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .collect();
    while slug.contains("--") {
        slug = slug.replace("--", "-");
    }
    let trimmed = slug.trim_matches('-');
    if trimmed.is_empty() {
        "android-device".to_string()
    } else {
        trimmed.to_string()
    }
}
