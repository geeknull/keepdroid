//! Pure backup planning, host filesystem mapping, case-collision resolution, and mirror safety checks.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};
use walkdir::WalkDir;

use crate::types::{
    BackupMode, CaseCollisionRecord, IncrementalCompareMode, NormalizedRelPath, RemoteFileEntry,
    RemotePath, RemoteTreeManifest, META_DIR_NAME, REMOVED_DIR_NAME,
};

/// Metadata about an existing local file on the host disk.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalFileEntry {
    /// NFC-normalized relative path inside the backup root.
    pub rel_path: NormalizedRelPath,
    /// Full path on host disk.
    pub host_path: PathBuf,
    /// Exact byte size on host disk.
    pub size_bytes: u64,
    /// Modification timestamp as Unix epoch seconds.
    pub mtime_secs: i64,
}

/// Complete local directory snapshot excluding host metadata noise and KeepDroid reserved directories.
#[derive(Clone, Debug, Default)]
pub struct LocalTreeIndex {
    /// Indexed files keyed by NFC-normalized relative path (after reverse-mapping case collisions).
    pub files: BTreeMap<NormalizedRelPath, LocalFileEntry>,
    /// Existing local directories (relative POSIX paths).
    pub existing_dirs: BTreeSet<String>,
}

/// Planned directory-level fast stream pull (only used when target directory does not exist on host).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FastDirPullAction {
    /// Remote directory to pull via `adb pull -a`.
    pub remote_dir: RemotePath,
    /// Non-existent local directory path to receive the stream.
    pub local_dir: PathBuf,
    /// Total planned files inside this subtree.
    pub file_count: u64,
    /// Total planned bytes inside this subtree.
    pub total_bytes: u64,
    /// Every file expected to land inside `local_dir` so silent `adb pull` omissions can be healed.
    pub expected_files: Vec<FilePullAction>,
}

/// Planned single-file pull action.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FilePullAction {
    /// Source file on the Android device.
    pub remote: RemoteFileEntry,
    /// Destination host file path (already disambiguated for case collisions when needed).
    pub local_path: PathBuf,
    /// Relative path inside backup directory.
    pub local_rel_path: String,
    /// Whether checksum verification is needed before deciding to skip an existing same-size file.
    pub requires_checksum_check: bool,
}

/// Planned extra host file eligible for quarantine or deletion under [`BackupMode::ExactMirror`].
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MirrorExtraAction {
    /// Relative path inside the backup directory.
    pub relative_path: String,
    /// Full host path.
    pub host_path: PathBuf,
    /// File size in bytes.
    pub size_bytes: u64,
}

/// Deterministic, side-effect-free execution plan produced before any transfer begins.
#[derive(Clone, Debug, Default)]
pub struct BackupPlan {
    /// Subtrees eligible for fast directory-level `adb pull -a` streaming.
    pub fast_dir_pulls: Vec<FastDirPullAction>,
    /// Individual files to pull (or checksum-compare first when `requires_checksum_check` is true).
    pub file_pulls: Vec<FilePullAction>,
    /// Count of existing local files skipped as unchanged.
    pub skipped_unchanged_files: u64,
    /// Bytes of existing local files skipped as unchanged.
    pub skipped_unchanged_bytes: u64,
    /// Lossless case-collision records to persist in `_keepdroid_meta/case-collisions.json`.
    pub case_collisions: Vec<CaseCollisionRecord>,
    /// Extra host files to quarantine or delete in [`BackupMode::ExactMirror`].
    pub mirror_extras: Vec<MirrorExtraAction>,
    /// Remote prefixes blocked from mirror pruning because their remote scan was incomplete.
    pub protected_unreadable_prefixes: Vec<RemotePath>,
}

/// Returns `true` for OS-generated host metadata noise ignored only when absent from the device.
pub fn is_host_metadata_noise(file_name: &str) -> bool {
    matches!(file_name, ".DS_Store" | "Thumbs.db" | "desktop.ini") || file_name.starts_with("._")
}

/// Returns `true` when the basename of `rel_path` matches OS-generated host metadata noise.
pub fn is_host_metadata_noise_path(rel_path: &str) -> bool {
    let file_name = rel_path.rsplit('/').next().unwrap_or(rel_path);
    is_host_metadata_noise(file_name)
}

/// Returns `true` if a relative path resides inside KeepDroid's reserved metadata or quarantine dirs.
pub fn is_reserved_keepdroid_path(rel_path: &str) -> bool {
    let trimmed = rel_path.trim_start_matches('/');
    trimmed == META_DIR_NAME
        || trimmed.starts_with(&format!("{META_DIR_NAME}/"))
        || trimmed == REMOVED_DIR_NAME
        || trimmed.starts_with(&format!("{REMOVED_DIR_NAME}/"))
}

/// Probes whether the host volume containing `dir` is case-insensitive (default on macOS APFS).
pub fn detect_volume_case_insensitive(dir: &Path) -> bool {
    let probe_root = if dir.exists() {
        dir.to_path_buf()
    } else if let Some(parent) = dir.parent().filter(|p| p.exists()) {
        parent.to_path_buf()
    } else {
        return cfg!(any(target_os = "macos", windows));
    };

    let nonce = &uuid::Uuid::new_v4().simple().to_string()[..8];
    let lower = probe_root.join(format!(".keepdroid_case_probe_{nonce}_a"));
    let upper = probe_root.join(format!(".keepdroid_case_probe_{nonce}_A"));

    if std::fs::write(&lower, b"probe").is_err() {
        return cfg!(any(target_os = "macos", windows));
    }
    let insensitive = upper.exists();
    let _ = std::fs::remove_file(&lower);
    insensitive
}

/// Walks an existing host backup directory and builds an NFC-normalized index,
/// resolving any recorded lossless case-collision paths back to their canonical remote paths.
pub fn index_local_backup_dir(
    local_root: &Path,
    existing_collisions: &[CaseCollisionRecord],
) -> LocalTreeIndex {
    let mut index = LocalTreeIndex::default();
    if !local_root.exists() {
        return index;
    }

    let mut local_to_remote: BTreeMap<NormalizedRelPath, NormalizedRelPath> = BTreeMap::new();
    for rec in existing_collisions {
        local_to_remote.insert(
            NormalizedRelPath::from_raw(&rec.local_relative_path),
            rec.remote_path.to_normalized_rel(),
        );
    }

    for entry in WalkDir::new(local_root).into_iter().filter_map(Result::ok) {
        let Ok(rel) = entry.path().strip_prefix(local_root) else {
            continue;
        };
        if rel.as_os_str().is_empty() {
            continue;
        }
        let rel_str = rel.to_string_lossy().replace('\\', "/");
        if is_reserved_keepdroid_path(&rel_str) {
            continue;
        }

        if entry.file_type().is_dir() {
            index.existing_dirs.insert(rel_str);
            continue;
        }

        if !entry.file_type().is_file() {
            continue;
        }

        // Retain `._*` and `.DS_Store` files in the local index because Android apps often unpack
        // macOS-authored zip bundles onto the device; host-only OS noise is filtered later only
        // when evaluating local-only extras in `plan_mirror_extras` and `reconcile_verification`.
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        let mtime_secs = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);

        let raw_norm = NormalizedRelPath::from_raw(&rel_str);
        let canonical_key = local_to_remote.get(&raw_norm).cloned().unwrap_or(raw_norm);

        index.files.insert(
            canonical_key.clone(),
            LocalFileEntry {
                rel_path: canonical_key,
                host_path: entry.path().to_path_buf(),
                size_bytes: meta.len(),
                mtime_secs,
            },
        );
    }

    index
}

/// Resolves deterministic lossless local relative paths for every remote file,
/// disambiguating case collisions when `case_insensitive_host` is `true` and sanitizing
/// Windows-illegal characters only when `sanitize_windows_chars` is `true`.
pub fn resolve_local_paths(
    files: &[RemoteFileEntry],
    case_insensitive_host: bool,
    sanitize_windows_chars: bool,
) -> (BTreeMap<RemotePath, String>, Vec<CaseCollisionRecord>) {
    let mut ordered: Vec<&RemoteFileEntry> = files.iter().collect();
    ordered.sort_by(|a, b| a.path.cmp(&b.path));

    let mut path_map: BTreeMap<RemotePath, String> = BTreeMap::new();
    let mut collisions: Vec<CaseCollisionRecord> = Vec::new();
    let mut occupied_folded: BTreeMap<String, RemotePath> = BTreeMap::new();

    for file in ordered {
        let mut candidate = file.path.strip_leading_slash().to_string();
        if sanitize_windows_chars {
            candidate = sanitize_windows_rel_path(&candidate);
        }

        if case_insensitive_host {
            let folded = NormalizedRelPath::from_raw(&candidate).case_folded_key();
            if let Some(primary) = occupied_folded.get(&folded) {
                let disambiguated = disambiguate_collision_path(&candidate, file.path.as_str());
                collisions.push(CaseCollisionRecord {
                    remote_path: file.path.clone(),
                    local_relative_path: disambiguated.clone(),
                    collided_with: primary.clone(),
                });
                occupied_folded.insert(
                    NormalizedRelPath::from_raw(&disambiguated).case_folded_key(),
                    file.path.clone(),
                );
                path_map.insert(file.path.clone(), disambiguated);
                continue;
            }
            occupied_folded.insert(folded, file.path.clone());
        }

        path_map.insert(file.path.clone(), candidate);
    }

    (path_map, collisions)
}

/// Builds a deterministic [`BackupPlan`] from the scanned remote manifest, local directory index,
/// backup mode, incremental comparison policy, and host filesystem traits.
pub fn build_backup_plan(
    manifest: &RemoteTreeManifest,
    local: &LocalTreeIndex,
    dest_dir: &Path,
    mode: &BackupMode,
    incremental_mode: IncrementalCompareMode,
    case_insensitive_host: bool,
) -> BackupPlan {
    let (local_rel_map, case_collisions) =
        resolve_local_paths(&manifest.files, case_insensitive_host, cfg!(windows));

    let colliding_dirs: BTreeSet<RemotePath> = case_collisions
        .iter()
        .filter_map(|c| c.remote_path.parent())
        .collect();

    // Collect directories that contain excluded mounts/symlinks, skipped entries, or case collisions
    // so fast directory streaming never copies excluded mounts or triggers silent case overwrites.
    let mut unsafe_for_fast_stream: BTreeSet<RemotePath> = BTreeSet::new();
    for path in manifest
        .excluded
        .iter()
        .map(|e| &e.path)
        .chain(manifest.skipped.iter().map(|s| &s.path))
        .chain(colliding_dirs.iter())
    {
        mark_self_and_ancestors(&mut unsafe_for_fast_stream, path);
    }

    // Group files by their parent directory to identify brand-new clean subtrees eligible for
    // fast directory-level `adb pull -a` streaming.
    let mut plan = BackupPlan {
        case_collisions,
        ..BackupPlan::default()
    };

    // Identify top-most candidate directories that do NOT exist locally and have no unsafe descendants.
    let mut dir_stats: BTreeMap<RemotePath, (u64, u64)> = BTreeMap::new();
    for f in &manifest.files {
        let mut cur = f.path.parent();
        while let Some(d) = cur {
            let entry = dir_stats.entry(d.clone()).or_insert((0, 0));
            entry.0 += 1;
            entry.1 += f.size_bytes;
            if d.is_root() {
                break;
            }
            cur = d.parent();
        }
    }

    // Only directories explicitly present in `manifest.directories` (i.e. inside the scanned
    // subtree) may be streamed as a whole; never promote to an unscanned ancestor such as
    // `/system` or `/storage` when the user only requested a nested subfolder.
    let scanned_dirs: BTreeSet<&RemotePath> = manifest.directories.iter().collect();

    let mut candidate_dirs: Vec<RemotePath> = dir_stats
        .iter()
        .filter(|(dir, (count, _))| {
            // Require at least 2 files to make directory streaming worthwhile and never stream `/`.
            !dir.is_root()
                && *count >= 2
                && scanned_dirs.contains(*dir)
                && !unsafe_for_fast_stream.contains(*dir)
                && !local.existing_dirs.contains(dir.strip_leading_slash())
                && !dest_dir.join(dir.strip_leading_slash()).exists()
        })
        .map(|(dir, _)| dir.clone())
        .collect();

    // Sort shortest paths first so we pick the highest safe ancestor directory for streaming.
    candidate_dirs.sort_by_key(|p| (p.as_str().matches('/').count(), p.clone()));

    let mut chosen_fast_dirs: Vec<RemotePath> = Vec::new();
    for dir in candidate_dirs {
        if chosen_fast_dirs
            .iter()
            .any(|ancestor| dir.starts_with_path(ancestor))
        {
            continue;
        }
        let (file_count, total_bytes) = dir_stats[&dir];
        let local_dir = dest_dir.join(dir.strip_leading_slash());
        plan.fast_dir_pulls.push(FastDirPullAction {
            remote_dir: dir.clone(),
            local_dir,
            file_count,
            total_bytes,
            expected_files: Vec::new(),
        });
        chosen_fast_dirs.push(dir);
    }

    // Attach expected files to each fast directory stream, and plan remaining files individually.
    for file in &manifest.files {
        let local_rel = local_rel_map
            .get(&file.path)
            .cloned()
            .unwrap_or_else(|| file.path.strip_leading_slash().to_string());
        let local_path = dest_dir.join(&local_rel);

        if let Some(fast_idx) = chosen_fast_dirs
            .iter()
            .position(|dir| file.path.starts_with_path(dir))
        {
            plan.fast_dir_pulls[fast_idx]
                .expected_files
                .push(FilePullAction {
                    remote: file.clone(),
                    local_path,
                    local_rel_path: local_rel,
                    requires_checksum_check: false,
                });
            continue;
        }

        let norm_key = file.path.to_normalized_rel();

        if let Some(existing) = local.files.get(&norm_key) {
            match incremental_mode {
                IncrementalCompareMode::SizeOnly => {
                    if existing.size_bytes == file.size_bytes {
                        plan.skipped_unchanged_files += 1;
                        plan.skipped_unchanged_bytes += file.size_bytes;
                        continue;
                    }
                }
                IncrementalCompareMode::Fast {
                    mtime_tolerance_secs,
                } => {
                    let drift = (existing.mtime_secs - file.mtime_secs).unsigned_abs();
                    if existing.size_bytes == file.size_bytes && drift <= mtime_tolerance_secs {
                        plan.skipped_unchanged_files += 1;
                        plan.skipped_unchanged_bytes += file.size_bytes;
                        continue;
                    }
                }
                IncrementalCompareMode::Checksum { .. } => {
                    if existing.size_bytes == file.size_bytes {
                        plan.file_pulls.push(FilePullAction {
                            remote: file.clone(),
                            local_path,
                            local_rel_path: local_rel,
                            requires_checksum_check: true,
                        });
                        continue;
                    }
                }
            }
        }

        plan.file_pulls.push(FilePullAction {
            remote: file.clone(),
            local_path,
            local_rel_path: local_rel,
            requires_checksum_check: false,
        });
    }

    // Mirror extras calculation is strictly gated on BackupMode::ExactMirror and protects
    // any local file living beneath an unreadable remote prefix from accidental quarantine/deletion.
    if matches!(mode, BackupMode::ExactMirror { .. }) {
        let (extras, protected) = plan_mirror_extras(manifest, local);
        plan.mirror_extras = extras;
        plan.protected_unreadable_prefixes = protected;
    }

    plan
}

/// Computes extra host files eligible for quarantine/deletion under [`BackupMode::ExactMirror`],
/// strictly protecting any local path living beneath an unreadable remote prefix.
///
/// Must only be invoked after the complete remote manifest across all roots has finished scanning.
pub fn plan_mirror_extras(
    manifest: &RemoteTreeManifest,
    local: &LocalTreeIndex,
) -> (Vec<MirrorExtraAction>, Vec<RemotePath>) {
    let remote_keys: BTreeSet<NormalizedRelPath> = manifest
        .files
        .iter()
        .map(|f| f.path.to_normalized_rel())
        .collect();

    let unreadable_prefixes: Vec<RemotePath> =
        manifest.skipped.iter().map(|s| s.path.clone()).collect();
    let mut extras = Vec::new();

    for (norm_rel, local_entry) in &local.files {
        if remote_keys.contains(norm_rel) {
            continue;
        }
        if is_host_metadata_noise_path(norm_rel.as_str()) {
            continue;
        }
        let as_remote = RemotePath::parse(format!("/{}", norm_rel.as_str())).ok();
        let is_protected = as_remote.as_ref().is_some_and(|rp| {
            unreadable_prefixes
                .iter()
                .any(|prefix| rp.starts_with_path(prefix))
        });
        if is_protected {
            continue;
        }

        extras.push(MirrorExtraAction {
            relative_path: norm_rel.as_str().to_string(),
            host_path: local_entry.host_path.clone(),
            size_bytes: local_entry.size_bytes,
        });
    }

    (extras, unreadable_prefixes)
}

fn mark_self_and_ancestors(set: &mut BTreeSet<RemotePath>, path: &RemotePath) {
    set.insert(path.clone());
    let mut cur = path.parent();
    while let Some(p) = cur {
        set.insert(p.clone());
        if p.is_root() {
            break;
        }
        cur = p.parent();
    }
}

fn disambiguate_collision_path(rel_path: &str, original_remote: &str) -> String {
    let digest = hex::encode(Sha256::digest(original_remote.as_bytes()));
    let tag = &digest[..8];

    let (parent, file_name) = match rel_path.rsplit_once('/') {
        Some((p, f)) => (Some(p), f),
        None => (None, rel_path),
    };

    let renamed = match file_name.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() => {
            format!("{stem}__keepdroid_case_{tag}.{ext}")
        }
        _ => format!("{file_name}__keepdroid_case_{tag}"),
    };

    match parent {
        Some(p) => format!("{p}/{renamed}"),
        None => renamed,
    }
}

fn sanitize_windows_rel_path(rel_path: &str) -> String {
    rel_path
        .split('/')
        .map(|seg| {
            seg.chars()
                .map(|c| match c {
                    '<' | '>' | ':' | '"' | '|' | '?' | '*' => '_',
                    _ => c,
                })
                .collect::<String>()
        })
        .collect::<Vec<_>>()
        .join("/")
}
