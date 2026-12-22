//! Independent post-transfer and standalone verification with Unicode NFC normalization
//! and optional SHA-256 / MD5 cryptographic digest comparison.

use std::collections::{BTreeMap, BTreeSet};
use std::fs::File;
use std::io::Read;
use std::path::Path;
use std::time::Instant;

use chrono::Utc;
use md5::Digest as Md5Digest;
use sha2::Sha256;

use crate::adb::backend::DeviceBackend;
use crate::cancel::CancelToken;
use crate::error::{CoreError, CoreResult};
use crate::events::{CoreEvent, EventSink};
use crate::history::HistoryStore;
use crate::planner::{
    index_local_backup_dir, is_host_metadata_noise_path, is_reserved_droidark_path, LocalTreeIndex,
};
use crate::scanner::{dedup_excluded, dedup_skipped, scan_device};
use crate::types::{
    CaseCollisionRecord, ChecksumAlgorithm, ChecksumMismatch, DeviceInfo, LiveChangeKind,
    LiveDeviceChange, MtimeDrift, NormalizedRelPath, RemoteFileEntry, RemotePath,
    RemoteTreeManifest, RunId, RunKind, RunRecord, RunStatus, ScanScope, SizeMismatch,
    SkippedEntry, VerificationReport, VerificationStatus, VerifyLevel, VerifyRequest,
    CASE_COLLISIONS_FILE, META_DIR_NAME,
};

/// Loads `<local_dir>/_droidark_meta/case-collisions.json` if present.
pub fn load_case_collisions(local_dir: &Path) -> Vec<CaseCollisionRecord> {
    let path = local_dir.join(META_DIR_NAME).join(CASE_COLLISIONS_FILE);
    let Ok(raw) = std::fs::read_to_string(path) else {
        return Vec::new();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

/// Computes a streaming SHA-256 or MD5 hex digest for a local file on the host.
pub fn hash_local_file(path: &Path, algorithm: ChecksumAlgorithm) -> CoreResult<String> {
    let mut file = File::open(path)?;
    let mut buf = [0u8; 64 * 1024];

    match algorithm {
        ChecksumAlgorithm::Sha256 => {
            let mut hasher = Sha256::new();
            loop {
                let n = file.read(&mut buf)?;
                if n == 0 {
                    break;
                }
                hasher.update(&buf[..n]);
            }
            Ok(hex::encode(hasher.finalize()))
        }
        ChecksumAlgorithm::Md5 => {
            let mut hasher = md5::Md5::new();
            loop {
                let n = file.read(&mut buf)?;
                if n == 0 {
                    break;
                }
                hasher.update(&buf[..n]);
            }
            Ok(hex::encode(hasher.finalize()))
        }
    }
}

/// Infers the verification [`ScanScope`] from the top-level mirrored directory structure
/// inside `local_dir` (e.g., `<local>/storage/emulated/0` -> `CustomPaths(["/storage/emulated/0"])`).
pub fn infer_scope_from_local_dir(local_dir: &Path) -> CoreResult<ScanScope> {
    if !local_dir.is_dir() {
        return Err(CoreError::InvalidTargetDirectory {
            path: local_dir.to_path_buf(),
            reason: "local backup directory does not exist".to_string(),
        });
    }

    let mut roots: Vec<RemotePath> = Vec::new();
    for entry in std::fs::read_dir(local_dir)? {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().to_string();
        if !entry.file_type()?.is_dir()
            || is_reserved_droidark_path(&name)
            || crate::planner::is_host_metadata_noise(&name)
        {
            continue;
        }
        if name == "storage" {
            let storage_dir = entry.path();
            for child in std::fs::read_dir(&storage_dir)? {
                let child = child?;
                let child_name = child.file_name().to_string_lossy().to_string();
                if !child.file_type()?.is_dir() {
                    continue;
                }
                if child_name == "emulated" {
                    for uid_entry in std::fs::read_dir(child.path())? {
                        let uid_entry = uid_entry?;
                        if uid_entry.file_type()?.is_dir() {
                            let uid = uid_entry.file_name().to_string_lossy().to_string();
                            roots.push(RemotePath::parse(format!("/storage/emulated/{uid}"))?);
                        }
                    }
                } else {
                    roots.push(RemotePath::parse(format!("/storage/{child_name}"))?);
                }
            }
        } else {
            roots.push(RemotePath::parse(format!("/{name}"))?);
        }
    }

    roots.sort();
    roots.dedup();

    if roots.is_empty() {
        Ok(ScanScope::AllUserStorage)
    } else {
        Ok(ScanScope::CustomPaths { paths: roots })
    }
}

/// Pure reconciliation comparing an independent remote manifest against an indexed host directory.
#[allow(clippy::too_many_arguments)]
pub fn reconcile_verification(
    remote: &RemoteTreeManifest,
    local: &LocalTreeIndex,
    local_dir: &Path,
    scope: &ScanScope,
    level: VerifyLevel,
    known_skipped: &[SkippedEntry],
    resolved_case_collisions: Vec<CaseCollisionRecord>,
    remote_checksums: Option<&BTreeMap<RemotePath, String>>,
    local_checksums: Option<&BTreeMap<NormalizedRelPath, String>>,
    duration_ms: u64,
) -> VerificationReport {
    reconcile_verification_with_baseline(
        remote,
        local,
        local_dir,
        scope,
        level,
        known_skipped,
        resolved_case_collisions,
        remote_checksums,
        local_checksums,
        None,
        duration_ms,
    )
}

/// Three-way reconciliation comparing an independent post-backup remote manifest (`T2`) against
/// both the host disk (`Local`) and an optional copy-time scan manifest (`T1`).
///
/// When `copy_baseline` is provided (post-backup verification), files proven to have changed on
/// the live Android device after copy-time scanning (modified after intact copy, newly created
/// after scan, or removed on-device after intact copy) are recorded in
/// [`VerificationReport::changed_during_backup`] rather than triggering a false failure.
#[allow(clippy::too_many_arguments)]
pub fn reconcile_verification_with_baseline(
    remote: &RemoteTreeManifest,
    local: &LocalTreeIndex,
    local_dir: &Path,
    scope: &ScanScope,
    level: VerifyLevel,
    known_skipped: &[SkippedEntry],
    resolved_case_collisions: Vec<CaseCollisionRecord>,
    remote_checksums: Option<&BTreeMap<RemotePath, String>>,
    local_checksums: Option<&BTreeMap<NormalizedRelPath, String>>,
    copy_baseline: Option<&[RemoteFileEntry]>,
    duration_ms: u64,
) -> VerificationReport {
    let mut all_skipped = remote.skipped.clone();
    all_skipped.extend(known_skipped.iter().cloned());
    let all_skipped = dedup_skipped(all_skipped);

    let known_skipped_set: BTreeSet<NormalizedRelPath> = all_skipped
        .iter()
        .map(|s| s.path.to_normalized_rel())
        .collect();

    let baseline_map: Option<BTreeMap<NormalizedRelPath, (u64, i64)>> =
        copy_baseline.map(|files| {
            files
                .iter()
                .map(|f| (f.path.to_normalized_rel(), (f.size_bytes, f.mtime_secs)))
                .collect()
        });

    let mut remote_map: BTreeMap<NormalizedRelPath, (&RemotePath, u64, i64)> = BTreeMap::new();
    let mut remote_bytes = 0u64;
    for f in &remote.files {
        let key = f.path.to_normalized_rel();
        // Exclude files already confirmed unreadable at transfer time so they count as
        // logged device-side skips rather than unexpected transfer omissions.
        if known_skipped_set.contains(&key) {
            continue;
        }
        remote_bytes += f.size_bytes;
        remote_map.insert(key, (&f.path, f.size_bytes, f.mtime_secs));
    }

    let mut local_files = 0u64;
    let mut local_bytes = 0u64;
    for (norm_rel, entry) in &local.files {
        if !remote_map.contains_key(norm_rel) && is_host_metadata_noise_path(norm_rel.as_str()) {
            continue;
        }
        local_files += 1;
        local_bytes += entry.size_bytes;
    }

    let mut matched_files = 0u64;
    let mut matched_bytes = 0u64;
    let mut missing_on_local = Vec::new();
    let mut size_mismatches = Vec::new();
    let mut checksum_mismatches = Vec::new();
    let mut mtime_drifts = Vec::new();
    let mut changed_during_backup = Vec::new();

    for (norm_rel, (remote_path, r_size, r_mtime)) in &remote_map {
        let Some(local_entry) = local.files.get(norm_rel) else {
            if let Some(base) = &baseline_map {
                if !base.contains_key(norm_rel) {
                    changed_during_backup.push(LiveDeviceChange {
                        relative_path: norm_rel.clone(),
                        kind: LiveChangeKind::CreatedAfterCopy,
                        copy_time_size: None,
                        local_size: None,
                        verify_time_size: Some(*r_size),
                    });
                    continue;
                }
            }
            missing_on_local.push(norm_rel.clone());
            continue;
        };

        if local_entry.size_bytes != *r_size {
            if let Some((t1_size, _t1_mtime)) = baseline_map.as_ref().and_then(|b| b.get(norm_rel))
            {
                let copied_intact_then_changed = local_entry.size_bytes == *t1_size;
                let monotonic_live_growth =
                    local_entry.size_bytes > *t1_size && *r_size > local_entry.size_bytes;
                if copied_intact_then_changed || monotonic_live_growth {
                    changed_during_backup.push(LiveDeviceChange {
                        relative_path: norm_rel.clone(),
                        kind: LiveChangeKind::ModifiedAfterCopy,
                        copy_time_size: Some(*t1_size),
                        local_size: Some(local_entry.size_bytes),
                        verify_time_size: Some(*r_size),
                    });
                    continue;
                }
            }
            size_mismatches.push(SizeMismatch {
                relative_path: norm_rel.clone(),
                remote_size: *r_size,
                local_size: local_entry.size_bytes,
            });
            continue;
        }

        if let VerifyLevel::Checksum { algorithm } = level {
            let r_hash = remote_checksums.and_then(|m| m.get(*remote_path));
            let l_hash = local_checksums.and_then(|m| m.get(norm_rel));
            if let (Some(rh), Some(lh)) = (r_hash, l_hash) {
                if rh != lh {
                    if let Some((t1_size, t1_mtime)) =
                        baseline_map.as_ref().and_then(|b| b.get(norm_rel))
                    {
                        if local_entry.size_bytes == *t1_size && *r_mtime > *t1_mtime {
                            changed_during_backup.push(LiveDeviceChange {
                                relative_path: norm_rel.clone(),
                                kind: LiveChangeKind::ModifiedAfterCopy,
                                copy_time_size: Some(*t1_size),
                                local_size: Some(local_entry.size_bytes),
                                verify_time_size: Some(*r_size),
                            });
                            continue;
                        }
                    }
                    checksum_mismatches.push(ChecksumMismatch {
                        relative_path: norm_rel.clone(),
                        algorithm,
                        remote_digest: rh.clone(),
                        local_digest: lh.clone(),
                    });
                    continue;
                }
            }
        }

        matched_files += 1;
        matched_bytes += *r_size;

        if (local_entry.mtime_secs - *r_mtime).unsigned_abs() > 2 {
            mtime_drifts.push(MtimeDrift {
                relative_path: norm_rel.clone(),
                remote_mtime_secs: *r_mtime,
                local_mtime_secs: local_entry.mtime_secs,
            });
        }
    }

    let mut extra_on_local = Vec::new();
    for (norm_rel, local_entry) in &local.files {
        if !remote_map.contains_key(norm_rel) && !is_host_metadata_noise_path(norm_rel.as_str()) {
            if let Some((t1_size, _)) = baseline_map.as_ref().and_then(|b| b.get(norm_rel)) {
                if local_entry.size_bytes == *t1_size {
                    changed_during_backup.push(LiveDeviceChange {
                        relative_path: norm_rel.clone(),
                        kind: LiveChangeKind::RemovedAfterCopy,
                        copy_time_size: Some(*t1_size),
                        local_size: Some(local_entry.size_bytes),
                        verify_time_size: None,
                    });
                    continue;
                }
            }
            extra_on_local.push(norm_rel.clone());
        }
    }

    let has_unexpected_skips = all_skipped.iter().any(|s| !s.is_expected_system_skip());

    let status = if !missing_on_local.is_empty()
        || !size_mismatches.is_empty()
        || !checksum_mismatches.is_empty()
    {
        VerificationStatus::Failed
    } else if has_unexpected_skips {
        VerificationStatus::PassedWithSkipped
    } else {
        VerificationStatus::Passed
    };

    VerificationReport {
        status,
        level,
        local_dir: local_dir.to_path_buf(),
        scope: scope.clone(),
        remote_files: remote_map.len() as u64,
        remote_bytes,
        local_files,
        local_bytes,
        matched_files,
        matched_bytes,
        missing_on_local,
        extra_on_local,
        size_mismatches,
        checksum_mismatches,
        mtime_drifts,
        changed_during_backup,
        skipped_on_device: all_skipped,
        excluded: dedup_excluded(remote.excluded.clone()),
        resolved_case_collisions,
        duration_ms,
        verified_at: Utc::now(),
    }
}

/// Executes an independent verification scan of `request.local_dir` against the live Android device.
pub async fn run_verification(
    backend: &dyn DeviceBackend,
    device: &DeviceInfo,
    request: &VerifyRequest,
    cancel: &CancelToken,
    sink: &dyn EventSink,
) -> CoreResult<VerificationReport> {
    run_verification_inner(backend, device, request, None, cancel, sink).await
}

/// Executes independent post-backup verification using the backup run's copy-time file list (`T1`)
/// to distinguish expected live device mutations from genuine transfer omissions or corruption.
pub async fn run_post_backup_verification(
    backend: &dyn DeviceBackend,
    device: &DeviceInfo,
    request: &VerifyRequest,
    copy_baseline: &[RemoteFileEntry],
    cancel: &CancelToken,
    sink: &dyn EventSink,
) -> CoreResult<VerificationReport> {
    run_verification_inner(backend, device, request, Some(copy_baseline), cancel, sink).await
}

async fn run_verification_inner(
    backend: &dyn DeviceBackend,
    device: &DeviceInfo,
    request: &VerifyRequest,
    copy_baseline: Option<&[RemoteFileEntry]>,
    cancel: &CancelToken,
    sink: &dyn EventSink,
) -> CoreResult<VerificationReport> {
    let start = Instant::now();
    let scope = match &request.scope {
        Some(s) => s.clone(),
        None => infer_scope_from_local_dir(&request.local_dir)?,
    };

    sink.emit(CoreEvent::StageChanged {
        run_id: None,
        stage: "verifying".to_string(),
        message: request
            .locale
            .pick(
                "Running independent verification scan on phone and host",
                "正在独立重扫手机与本机执行字节对账",
            )
            .to_string(),
        timestamp: Utc::now(),
    });

    let detailed = scan_device(backend, device, &scope, request.locale, cancel, sink).await?;
    let collisions = load_case_collisions(&request.local_dir);
    let local_index = index_local_backup_dir(&request.local_dir, &collisions);

    let (remote_checksums, local_checksums) = match request.level {
        VerifyLevel::FastStrict => (None, None),
        VerifyLevel::Checksum { algorithm } => {
            let mut remote_to_hash = Vec::new();
            let mut local_hashes = BTreeMap::new();
            for f in &detailed.manifest.files {
                cancel.check()?;
                let norm = f.path.to_normalized_rel();
                if let Some(le) = local_index.files.get(&norm) {
                    if le.size_bytes == f.size_bytes {
                        remote_to_hash.push(f.path.clone());
                        let digest = hash_local_file(&le.host_path, algorithm)?;
                        local_hashes.insert(norm, digest);
                    }
                }
            }
            let r_hashes = backend
                .compute_checksums(&device.serial, &remote_to_hash, algorithm, cancel)
                .await?;
            (Some(r_hashes), Some(local_hashes))
        }
    };

    let report = reconcile_verification_with_baseline(
        &detailed.manifest,
        &local_index,
        &request.local_dir,
        &scope,
        request.level,
        &request.known_skipped,
        collisions,
        remote_checksums.as_ref(),
        local_checksums.as_ref(),
        copy_baseline,
        start.elapsed().as_millis() as u64,
    );

    Ok(report)
}

/// Runs standalone verification and persists the resulting audit ledger in [`HistoryStore`].
pub async fn run_and_record_verification(
    backend: &dyn DeviceBackend,
    history: &HistoryStore,
    device: &DeviceInfo,
    request: &VerifyRequest,
    source: &str,
    cancel: &CancelToken,
    sink: &dyn EventSink,
) -> CoreResult<RunRecord> {
    let run_id = RunId::generate();
    let started_at = Utc::now();

    let report = run_verification(backend, device, request, cancel, sink).await?;
    let status = match report.status {
        VerificationStatus::Passed => {
            if report.extra_on_local.is_empty() {
                RunStatus::Completed
            } else {
                RunStatus::CompletedWithWarnings
            }
        }
        VerificationStatus::PassedWithSkipped => RunStatus::CompletedWithWarnings,
        VerificationStatus::Failed => RunStatus::Failed,
    };

    let record = RunRecord {
        run_id,
        kind: RunKind::Verify,
        status,
        source: source.to_string(),
        device_serial: device.serial.clone(),
        device_model: device.model.clone(),
        destination: request.local_dir.clone(),
        started_at,
        finished_at: Some(Utc::now()),
        backup: None,
        verification: Some(report),
        error_message: None,
        metadata: BTreeMap::new(),
    };

    history.save_run(&record, request.locale)?;
    Ok(record)
}
