//! Android mount-table parsing and duplicate bind-mount / virtual kernel FS planning.

use std::collections::{BTreeMap, BTreeSet};

use crate::adb::backend::MountEntry;
use crate::types::{ExcludedPath, ExclusionReason, RemotePath, ScanScope};

/// Kernel pseudo-filesystems that hang, block, or yield infinite virtual streams.
///
/// `tmpfs` is intentionally NOT in this list because Android mounts `/storage`
/// and `/mnt` on `tmpfs` containers that hold real user storage volumes underneath.
const VIRTUAL_KERNEL_FS_TYPES: &[&str] = &[
    "proc",
    "sysfs",
    "devtmpfs",
    "devpts",
    "debugfs",
    "tracefs",
    "securityfs",
    "selinuxfs",
    "cgroup",
    "cgroup2",
    "pstore",
    "bpf",
    "configfs",
    "fusectl",
    "binfmt_misc",
    "mqueue",
    "hugetlbfs",
    "binder",
    "functionfs",
    "pstorefs",
    "autofs",
];

/// Well-known virtual kernel mount points guarded even if `/proc/self/mountinfo` is truncated.
const VIRTUAL_KERNEL_PATHS: &[(&str, &str)] = &[
    ("/proc", "proc"),
    ("/sys", "sysfs"),
    ("/dev", "devtmpfs"),
    ("/acct", "cgroup"),
    ("/config", "configfs"),
];

/// Android shadow bind-mount prefixes that mirror `/storage/emulated/*` or `/storage/<UUID>`.
const ANDROID_SHADOW_MOUNT_PREFIXES: &[&str] = &[
    "/storage/self",
    "/mnt/runtime",
    "/mnt/pass_through",
    "/mnt/user",
    "/mnt/installer",
    "/mnt/androidwritable",
];

/// Deterministic output of mount deduplication and virtual-FS exclusion planning.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct MountPlan {
    /// Canonical remote paths to prune during traversal.
    pub prune_paths: Vec<RemotePath>,
    /// Transparent audit entries explaining every excluded mount or virtual filesystem.
    pub excluded: Vec<ExcludedPath>,
}

/// Parses Linux/Android `/proc/self/mountinfo` lines into structured [`MountEntry`] values.
///
/// Format per `proc(5)`:
/// `mount_id parent_id major:minor root mount_point options [optional_fields...] - fstype source super_opts`
pub fn parse_mountinfo(content: &str) -> Vec<MountEntry> {
    let mut entries = Vec::new();
    for line in content.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let Some((left, right)) = line.split_once(" - ") else {
            continue;
        };
        let left_fields: Vec<&str> = left.split_whitespace().collect();
        let right_fields: Vec<&str> = right.split_whitespace().collect();
        if left_fields.len() < 5 || right_fields.len() < 2 {
            continue;
        }

        let dev_id = left_fields[2].to_string();
        let mount_root = unescape_mount_path(left_fields[3]);
        let mount_point_raw = unescape_mount_path(left_fields[4]);
        let fstype = right_fields[0].to_string();
        let source = unescape_mount_path(right_fields[1]);

        if let Ok(mount_point) = RemotePath::parse(&mount_point_raw) {
            entries.push(MountEntry {
                dev_id,
                mount_root,
                mount_point,
                fstype,
                source,
            });
        }
    }
    entries
}

/// Fallback parser for `/proc/mounts` when `/proc/self/mountinfo` is unavailable.
pub fn parse_proc_mounts(content: &str) -> Vec<MountEntry> {
    let mut entries = Vec::new();
    for line in content.lines() {
        let fields: Vec<&str> = line.split_whitespace().collect();
        if fields.len() < 3 {
            continue;
        }
        let source = unescape_mount_path(fields[0]);
        let mount_point_raw = unescape_mount_path(fields[1]);
        let fstype = fields[2].to_string();
        if let Ok(mount_point) = RemotePath::parse(&mount_point_raw) {
            entries.push(MountEntry {
                dev_id: format!("source:{source}"),
                mount_root: "/".to_string(),
                mount_point,
                fstype,
                source,
            });
        }
    }
    entries
}

/// Computes which mount points must be pruned for a given [`ScanScope`] so scans never hang
/// on virtual kernel filesystems or copy the same storage twice through Android bind mounts.
pub fn plan_mount_dedup(
    mounts: &[MountEntry],
    scope: &ScanScope,
    canonical_storage_roots: &[RemotePath],
) -> MountPlan {
    let mut excluded_map: BTreeMap<RemotePath, ExclusionReason> = BTreeMap::new();
    let default_primary = canonical_storage_roots
        .first()
        .cloned()
        .unwrap_or_else(|| RemotePath::parse("/storage/emulated/0").expect("static path"));

    // 1. Always guard virtual kernel filesystems inside full-root or matching custom scopes.
    for (raw_path, fstype) in VIRTUAL_KERNEL_PATHS {
        let path = RemotePath::parse(raw_path).expect("static virtual path");
        if scope_covers_path(scope, &path) {
            excluded_map.insert(
                path,
                ExclusionReason::VirtualKernelFs {
                    fstype: (*fstype).to_string(),
                },
            );
        }
    }

    for entry in mounts {
        if !scope_covers_path(scope, &entry.mount_point) {
            continue;
        }
        if is_virtual_kernel_fstype(&entry.fstype) {
            excluded_map
                .entry(entry.mount_point.clone())
                .or_insert_with(|| ExclusionReason::VirtualKernelFs {
                    fstype: entry.fstype.clone(),
                });
        }
    }

    // 2. Guard known Android shadow views of user storage (/storage/self, /mnt/runtime/*, etc.).
    for prefix_raw in ANDROID_SHADOW_MOUNT_PREFIXES {
        let prefix = RemotePath::parse(prefix_raw).expect("static shadow mount prefix");
        if scope_covers_path(scope, &prefix) {
            excluded_map
                .entry(prefix)
                .or_insert_with(|| ExclusionReason::DuplicateMount {
                    canonical: default_primary.clone(),
                });
        }
    }

    // 3. Guard /data/media duplicate when /storage/emulated/* is already covered in FullRoot
    // (on rooted/userdebug builds /data/media/0 is the exact backing tree for /storage/emulated/0).
    if matches!(scope, ScanScope::FullRoot) {
        let data_media = RemotePath::parse("/data/media").expect("static path");
        if !canonical_storage_roots.is_empty() {
            excluded_map
                .entry(data_media)
                .or_insert_with(|| ExclusionReason::DuplicateMount {
                    canonical: default_primary.clone(),
                });
        }
    }

    // 4. Detect any additional duplicate bind mounts sharing identical (dev_id, mount_root).
    let mut seen_backing: BTreeMap<(String, String), RemotePath> = BTreeMap::new();
    let mut ordered_mounts: Vec<&MountEntry> = mounts
        .iter()
        .filter(|m| !m.mount_point.is_root())
        .filter(|m| !is_virtual_kernel_fstype(&m.fstype))
        .filter(|m| m.fstype != "tmpfs")
        .collect();

    // Prefer canonical `/storage/...` mount points as the primary owner before `/mnt/...`.
    ordered_mounts.sort_by_key(|m| (mount_priority(&m.mount_point), m.mount_point.clone()));

    for entry in ordered_mounts {
        if !scope_covers_path(scope, &entry.mount_point) {
            continue;
        }
        if excluded_map
            .keys()
            .any(|p| entry.mount_point.starts_with_path(p))
        {
            continue;
        }

        let key = (entry.dev_id.clone(), entry.mount_root.clone());
        if let Some(canonical) = seen_backing.get(&key) {
            if canonical != &entry.mount_point && !entry.mount_point.starts_with_path(canonical) {
                excluded_map.insert(
                    entry.mount_point.clone(),
                    ExclusionReason::DuplicateMount {
                        canonical: canonical.clone(),
                    },
                );
            }
        } else {
            seen_backing.insert(key, entry.mount_point.clone());
        }
    }

    // Drop child exclusions that are already covered by an excluded ancestor so find -prune stays compact.
    let mut compact_prunes: BTreeSet<RemotePath> = BTreeSet::new();
    let mut excluded = Vec::new();
    for (path, reason) in excluded_map {
        let covered_by_ancestor = compact_prunes
            .iter()
            .any(|ancestor| path != *ancestor && path.starts_with_path(ancestor));
        if !covered_by_ancestor {
            compact_prunes.insert(path.clone());
            excluded.push(ExcludedPath { path, reason });
        }
    }

    MountPlan {
        prune_paths: compact_prunes.into_iter().collect(),
        excluded,
    }
}

fn is_virtual_kernel_fstype(fstype: &str) -> bool {
    VIRTUAL_KERNEL_FS_TYPES.contains(&fstype)
}

fn mount_priority(path: &RemotePath) -> u8 {
    let s = path.as_str();
    if s.starts_with("/storage/emulated/") {
        0
    } else if s.starts_with("/storage/") && !s.starts_with("/storage/self") {
        1
    } else if s.starts_with("/mnt/") {
        3
    } else {
        2
    }
}

fn scope_covers_path(scope: &ScanScope, path: &RemotePath) -> bool {
    match scope {
        ScanScope::FullRoot => true,
        ScanScope::AllUserStorage => {
            let storage = RemotePath::parse("/storage").expect("static path");
            path.starts_with_path(&storage)
        }
        ScanScope::CustomPaths { paths } => paths
            .iter()
            .any(|root| path.starts_with_path(root) && path != root),
    }
}

fn unescape_mount_path(raw: &str) -> String {
    raw.replace("\\040", " ")
        .replace("\\011", "\t")
        .replace("\\012", "\n")
        .replace("\\134", "\\")
}
