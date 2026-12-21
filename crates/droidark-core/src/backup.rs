//! Backup orchestration engine supporting Snapshot, Incremental Append, and Exact Mirror modes.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Instant;

use chrono::Utc;

use crate::adb::backend::DeviceBackend;
use crate::apps::export_apps;
use crate::cancel::CancelToken;
use crate::error::{CoreError, CoreResult};
use crate::events::{CoreEvent, EventSink, LogLevel};
use crate::history::HistoryStore;
use crate::planner::{build_backup_plan, detect_volume_case_insensitive, index_local_backup_dir};
use crate::scanner::{dedup_excluded, dedup_skipped, scan_device};
use crate::types::{
    BackupMode, BackupRequest, BackupSummary, DeviceInfo, IncrementalCompareMode,
    MirrorExtraPolicy, QuarantinedEntry, RemoteEntryKind, RemotePath, RunId, RunKind, RunRecord,
    RunStatus, SkipReason, SkippedEntry, VerificationStatus, VerifyRequest, CASE_COLLISIONS_FILE,
    META_DIR_NAME, REMOVED_DIR_NAME,
};
use crate::verify::{hash_local_file, load_case_collisions, run_verification};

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
                let date = Utc::now().format("%Y-%m-%d");
                format!("{device_slug}-{date}")
            });
            let mut candidate = dest_root.join(&name);
            if candidate.exists() {
                let ts = Utc::now().format("%H%M%S");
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
            let has_warnings = !summary.skipped.is_empty()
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

    let detailed = scan_device(
        backend,
        device,
        &request.scope,
        request.locale,
        cancel,
        &sink_adapter,
    )
    .await?;

    emit(CoreEvent::StageChanged {
        run_id: Some(run_id.clone()),
        stage: "planning".to_string(),
        message: request
            .locale
            .pick(
                "Computing transfer plan and collision checks",
                "正在规划传输策略与大小写冲突检测",
            )
            .to_string(),
        timestamp: Utc::now(),
    });

    let existing_collisions = load_case_collisions(dest_dir);
    let local_index = index_local_backup_dir(dest_dir, &existing_collisions);
    let case_insensitive_host = detect_volume_case_insensitive(dest_dir);

    let plan = build_backup_plan(
        &detailed.manifest,
        &local_index,
        dest_dir,
        &request.mode,
        request.incremental_mode,
        case_insensitive_host,
    );

    if !plan.case_collisions.is_empty() {
        let meta_dir = dest_dir.join(META_DIR_NAME);
        fs::create_dir_all(&meta_dir)?;
        let map_file = meta_dir.join(CASE_COLLISIONS_FILE);
        let serialized = serde_json::to_string_pretty(&plan.case_collisions).map_err(|err| {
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
                plan.case_collisions.len(),
                META_DIR_NAME,
                CASE_COLLISIONS_FILE
            ),
            timestamp: Utc::now(),
        });
    }

    // Pre-compute checksums in one batch for same-size existing files under Checksum incremental mode.
    let mut skip_by_checksum: BTreeSet<RemotePath> = BTreeSet::new();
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
                        }
                    }
                }
            }
        }
    }

    emit(CoreEvent::StageChanged {
        run_id: Some(run_id.clone()),
        stage: "transferring".to_string(),
        message: request
            .locale
            .pick("Transferring files from device", "正在从设备拉取文件")
            .to_string(),
        timestamp: Utc::now(),
    });

    let planned_total_files: u64 = plan
        .fast_dir_pulls
        .iter()
        .map(|d| d.file_count)
        .sum::<u64>()
        + plan
            .file_pulls
            .iter()
            .filter(|f| !skip_by_checksum.contains(&f.remote.path))
            .count() as u64;
    let planned_total_bytes: u64 = plan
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

    let completed_files = AtomicU64::new(0);
    let completed_bytes = AtomicU64::new(0);
    let mut fast_dir_streams = 0u64;
    let mut isolated_error_dirs = 0u64;
    let mut all_skipped = detailed.manifest.skipped.clone();

    // 1. Execute fast directory-level streams with automatic recursive per-child error isolation.
    for dir_action in &plan.fast_dir_pulls {
        cancel.check()?;
        let base_files = completed_files.load(Ordering::Relaxed);
        let base_bytes = completed_bytes.load(Ordering::Relaxed);
        emit(CoreEvent::TransferProgress {
            run_id: Some(run_id.clone()),
            current_item: dir_action.remote_dir.to_string(),
            completed_files: base_files,
            total_files: planned_total_files,
            completed_bytes: base_bytes,
            total_bytes: planned_total_bytes,
        });

        let run_id_clone = run_id.clone();
        let dir_total_bytes = dir_action.total_bytes;
        let dir_total_files = dir_action.file_count;
        let outcome = backend
            .pull_dir_stream(
                &device.serial,
                &dir_action.remote_dir,
                &dir_action.local_dir,
                cancel,
                &|tick| {
                    let in_flight_bytes = tick
                        .bytes_transferred
                        .or_else(|| {
                            tick.percent
                                .map(|p| dir_total_bytes.saturating_mul(u64::from(p)) / 100)
                        })
                        .unwrap_or(0)
                        .min(dir_total_bytes);
                    let in_flight_files = tick
                        .files_transferred
                        .or_else(|| {
                            tick.percent
                                .map(|p| dir_total_files.saturating_mul(u64::from(p)) / 100)
                        })
                        .unwrap_or(0)
                        .min(dir_total_files);
                    emit(CoreEvent::TransferProgress {
                        run_id: Some(run_id_clone.clone()),
                        current_item: tick.item,
                        completed_files: base_files.saturating_add(in_flight_files),
                        total_files: planned_total_files,
                        completed_bytes: base_bytes.saturating_add(in_flight_bytes),
                        total_bytes: planned_total_bytes,
                    });
                },
            )
            .await?;

        if outcome.succeeded {
            fast_dir_streams += 1;
            completed_files.fetch_add(dir_action.file_count, Ordering::Relaxed);
            completed_bytes.fetch_add(dir_action.total_bytes, Ordering::Relaxed);
            emit(CoreEvent::TransferProgress {
                run_id: Some(run_id.clone()),
                current_item: dir_action.remote_dir.to_string(),
                completed_files: completed_files.load(Ordering::Relaxed),
                total_files: planned_total_files,
                completed_bytes: completed_bytes.load(Ordering::Relaxed),
                total_bytes: planned_total_bytes,
            });
        } else {
            // Directory stream failed (e.g., locked cache file returned Permission denied).
            // Isolate only this directory recursively so all readable siblings still copy cleanly.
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
            let iso = pull_dir_with_isolation(
                backend,
                &device.serial,
                &dir_action.remote_dir,
                &dir_action.local_dir,
                run_id,
                &completed_files,
                &completed_bytes,
                planned_total_files,
                planned_total_bytes,
                cancel,
                emit,
            )
            .await?;
            isolated_error_dirs += iso.nested_isolated_dirs;
            fast_dir_streams += iso.nested_fast_streams;
            all_skipped.extend(iso.skipped);
        }
    }

    // 2. Execute individual file pulls for incremental deltas, root files, or collision dirs.
    let mut extra_checksum_skipped_files = 0u64;
    let mut extra_checksum_skipped_bytes = 0u64;

    for action in &plan.file_pulls {
        cancel.check()?;
        if skip_by_checksum.contains(&action.remote.path) {
            extra_checksum_skipped_files += 1;
            extra_checksum_skipped_bytes += action.remote.size_bytes;
            continue;
        }

        let base_f = completed_files.load(Ordering::Relaxed);
        let base_b = completed_bytes.load(Ordering::Relaxed);
        emit(CoreEvent::TransferProgress {
            run_id: Some(run_id.clone()),
            current_item: action.remote.path.to_string(),
            completed_files: base_f,
            total_files: planned_total_files,
            completed_bytes: base_b,
            total_bytes: planned_total_bytes,
        });

        let outcome = pull_file_with_live_progress(
            backend,
            &device.serial,
            &action.remote.path,
            &action.local_path,
            action.remote.size_bytes,
            run_id,
            base_f,
            base_b,
            planned_total_files,
            planned_total_bytes,
            cancel,
            emit,
        )
        .await?;
        if outcome.succeeded {
            let done_f = completed_files.fetch_add(1, Ordering::Relaxed) + 1;
            let done_b = completed_bytes.fetch_add(action.remote.size_bytes, Ordering::Relaxed)
                + action.remote.size_bytes;
            emit(CoreEvent::TransferProgress {
                run_id: Some(run_id.clone()),
                current_item: action.remote.path.to_string(),
                completed_files: done_f,
                total_files: planned_total_files,
                completed_bytes: done_b,
                total_bytes: planned_total_bytes,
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
            emit(CoreEvent::ItemSkipped {
                run_id: Some(run_id.clone()),
                path: skipped.path.clone(),
                reason,
                detail: skipped.detail.clone(),
            });
            all_skipped.push(skipped);
        }
    }

    // 3. Mirror mode extra-file quarantine or explicit permanent deletion.
    let mut mirror_actions: Vec<QuarantinedEntry> = Vec::new();
    if let BackupMode::ExactMirror { extra_policy, .. } = &request.mode {
        if !plan.mirror_extras.is_empty() {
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
            for extra in &plan.mirror_extras {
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

    let all_skipped = dedup_skipped(all_skipped);
    let summary = BackupSummary {
        destination: dest_dir.to_path_buf(),
        mode: request.mode.clone(),
        scope: request.scope.clone(),
        incremental_mode: request.incremental_mode,
        files_copied: completed_files.load(Ordering::Relaxed),
        bytes_copied: completed_bytes.load(Ordering::Relaxed),
        files_skipped_unchanged: plan.skipped_unchanged_files + extra_checksum_skipped_files,
        bytes_skipped_unchanged: plan.skipped_unchanged_bytes + extra_checksum_skipped_bytes,
        fast_dir_streams,
        isolated_error_dirs,
        excluded: dedup_excluded(detailed.manifest.excluded),
        skipped: all_skipped.clone(),
        case_collisions: plan.case_collisions,
        mirror_actions,
        protected_unreadable_prefixes: plan.protected_unreadable_prefixes,
        hints: detailed.report.hints,
        app_export,
        duration_ms: transfer_start.elapsed().as_millis() as u64,
    };

    // 5. Optional independent post-backup verification.
    let verification = if request.verify_after_backup {
        let verify_req = VerifyRequest {
            serial: device.serial.clone(),
            local_dir: dest_dir.to_path_buf(),
            scope: Some(request.scope.clone()),
            level: request.verify_level,
            known_skipped: all_skipped,
            locale: request.locale,
        };
        Some(run_verification(backend, device, &verify_req, cancel, &sink_adapter).await?)
    } else {
        None
    };

    Ok((summary, verification))
}

struct IsolationOutcome {
    nested_fast_streams: u64,
    nested_isolated_dirs: u64,
    skipped: Vec<SkippedEntry>,
}

#[allow(clippy::too_many_arguments)]
fn pull_dir_with_isolation<'a, F>(
    backend: &'a dyn DeviceBackend,
    serial: &'a crate::types::DeviceSerial,
    remote_dir: &'a RemotePath,
    local_dir: &'a Path,
    run_id: &'a RunId,
    completed_files: &'a AtomicU64,
    completed_bytes: &'a AtomicU64,
    total_files: u64,
    total_bytes: u64,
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

        let listing = match backend.list_dir(serial, remote_dir, cancel).await {
            Ok(l) => l,
            Err(CoreError::PermissionDenied { detail, .. }) => {
                let entry = SkippedEntry {
                    path: remote_dir.clone(),
                    reason: SkipReason::PermissionDenied,
                    detail: Some(detail),
                };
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
                out.skipped.push(entry);
                return Ok(out);
            }
        };

        let already_skipped: BTreeSet<RemotePath> =
            listing.skipped.iter().map(|s| s.path.clone()).collect();
        out.skipped.extend(listing.skipped);
        fs::create_dir_all(local_dir)?;

        for child in listing.entries {
            cancel.check()?;
            if child.accessible == Some(false) && already_skipped.contains(&child.path) {
                continue;
            }
            let child_local = local_dir.join(&child.name);
            match child.kind {
                RemoteEntryKind::File => {
                    let outcome = backend
                        .pull_file(serial, &child.path, &child_local, cancel)
                        .await?;
                    if outcome.succeeded {
                        let done_f = completed_files.fetch_add(1, Ordering::Relaxed) + 1;
                        let done_b = completed_bytes.fetch_add(child.size_bytes, Ordering::Relaxed)
                            + child.size_bytes;
                        emit(CoreEvent::TransferProgress {
                            run_id: Some(run_id.clone()),
                            current_item: child.path.to_string(),
                            completed_files: done_f,
                            total_files,
                            completed_bytes: done_b,
                            total_bytes,
                        });
                    } else {
                        let reason = outcome.skip_reason.unwrap_or(SkipReason::PermissionDenied);
                        let skipped = SkippedEntry {
                            path: child.path.clone(),
                            reason: reason.clone(),
                            detail: Some(outcome.error_output),
                        };
                        emit(CoreEvent::ItemSkipped {
                            run_id: Some(run_id.clone()),
                            path: skipped.path.clone(),
                            reason,
                            detail: skipped.detail.clone(),
                        });
                        out.skipped.push(skipped);
                    }
                }
                RemoteEntryKind::Directory => {
                    // Try fast stream on the child directory first if it does not exist locally.
                    let can_try_stream = !child_local.exists();
                    if can_try_stream {
                        let stream_res = backend
                            .pull_dir_stream(serial, &child.path, &child_local, cancel, &|_| {})
                            .await?;
                        if stream_res.succeeded {
                            out.nested_fast_streams += 1;
                            let (pulled_f, pulled_b) = count_local_files(&child_local);
                            completed_files.fetch_add(pulled_f, Ordering::Relaxed);
                            completed_bytes.fetch_add(pulled_b, Ordering::Relaxed);
                            continue;
                        }
                    }
                    out.nested_isolated_dirs += 1;
                    let nested = pull_dir_with_isolation(
                        backend,
                        serial,
                        &child.path,
                        &child_local,
                        run_id,
                        completed_files,
                        completed_bytes,
                        total_files,
                        total_bytes,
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

fn count_local_files(dir: &Path) -> (u64, u64) {
    let mut files = 0u64;
    let mut bytes = 0u64;
    for entry in walkdir::WalkDir::new(dir)
        .into_iter()
        .filter_map(Result::ok)
    {
        if entry.file_type().is_file() {
            files += 1;
            bytes += entry.metadata().map(|m| m.len()).unwrap_or(0);
        }
    }
    (files, bytes)
}

#[allow(clippy::too_many_arguments)]
async fn pull_file_with_live_progress<F>(
    backend: &dyn DeviceBackend,
    serial: &crate::types::DeviceSerial,
    remote_path: &RemotePath,
    local_path: &Path,
    expected_bytes: u64,
    run_id: &RunId,
    base_files: u64,
    base_bytes: u64,
    total_files: u64,
    total_bytes: u64,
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
                    emit(CoreEvent::TransferProgress {
                        run_id: Some(run_id.clone()),
                        current_item: remote_path.to_string(),
                        completed_files: base_files,
                        total_files,
                        completed_bytes: base_bytes.saturating_add(current_len),
                        total_bytes,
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
