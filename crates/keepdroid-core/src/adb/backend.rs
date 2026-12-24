//! Device backend abstraction and in-memory fake implementation for deterministic tests.

use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;
use std::sync::{Arc, RwLock};

use async_trait::async_trait;
use md5::Digest as Md5Digest;
use sha2::Sha256;

use crate::cancel::CancelToken;
use crate::error::{CoreError, CoreResult};
use crate::types::{
    ChecksumAlgorithm, DeviceInfo, DeviceSerial, ExcludedPath, ExclusionReason, InstalledApp,
    RemoteDirEntry, RemoteEntryKind, RemoteFileEntry, RemotePath, RemoteTreeManifest, SkipReason,
    SkippedEntry,
};

/// Parsed mount point from `/proc/self/mountinfo` or `/proc/mounts`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MountEntry {
    /// Backing block or FUSE device major:minor identifier.
    pub dev_id: String,
    /// Root path within the mounted filesystem.
    pub mount_root: String,
    /// Mount point path on Android.
    pub mount_point: RemotePath,
    /// Mounted filesystem type (e.g., `"ext4"`, `"fuse"`, `"tmpfs"`, `"proc"`).
    pub fstype: String,
    /// Mount source string.
    pub source: String,
}

/// Direct directory listing returned by [`DeviceBackend::list_dir`].
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct DirListing {
    /// Immediate child entries inside the requested directory.
    pub entries: Vec<RemoteDirEntry>,
    /// Non-fatal child read errors reported while listing this directory.
    pub skipped: Vec<SkippedEntry>,
}

/// Streaming progress update emitted during an `adb pull` invocation.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TransferProgressTick {
    /// Current item or status line reported by ADB or observed on disk.
    pub item: String,
    /// Percent complete when reported by `adb pull` (0..=100).
    pub percent: Option<u8>,
    /// Live bytes written to the destination during this stream, when measurable.
    pub bytes_transferred: Option<u64>,
    /// Live files written to the destination during this stream, when measurable.
    pub files_transferred: Option<u64>,
}

/// Outcome of a directory-level or file-level pull invocation.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PullOutcome {
    /// `true` when `adb pull` exited 0.
    pub succeeded: bool,
    /// Captured stderr/stdout diagnostics when `succeeded` is `false`.
    pub error_output: String,
    /// Classified skip reason when the pull failed.
    pub skip_reason: Option<SkipReason>,
}

/// Semantic device boundary hiding raw ADB process execution, shell escaping, and `toybox` quirks.
#[async_trait]
pub trait DeviceBackend: Send + Sync {
    /// Lists all connected wired, wireless, and emulator devices.
    async fn list_devices(&self, cancel: &CancelToken) -> CoreResult<Vec<DeviceInfo>>;

    /// Pairs a wireless debugging device (`adb pair host:port code`).
    async fn pair_wireless(
        &self,
        endpoint: &str,
        pairing_code: &str,
        cancel: &CancelToken,
    ) -> CoreResult<String>;

    /// Connects to a wireless ADB endpoint (`adb connect host:port`).
    async fn connect_wireless(&self, endpoint: &str, cancel: &CancelToken) -> CoreResult<String>;

    /// Disconnects a wireless ADB endpoint (`adb disconnect host:port`).
    async fn disconnect_wireless(&self, endpoint: &str, cancel: &CancelToken)
        -> CoreResult<String>;

    /// Reads the device's active mount table (`/proc/self/mountinfo` with `/proc/mounts` fallback).
    async fn read_mounts(
        &self,
        serial: &DeviceSerial,
        cancel: &CancelToken,
    ) -> CoreResult<Vec<MountEntry>>;

    /// Lists direct children of `path` without recursing or following symlinks.
    async fn list_dir(
        &self,
        serial: &DeviceSerial,
        path: &RemotePath,
        cancel: &CancelToken,
    ) -> CoreResult<DirListing>;

    /// Fast shallow directory listing for backup error isolation that skips per-child
    /// accessibility (`[ -r ] && [ -x ]`) and symlink-target shell probes.
    async fn list_dir_shallow(
        &self,
        serial: &DeviceSerial,
        path: &RemotePath,
        cancel: &CancelToken,
    ) -> CoreResult<DirListing> {
        self.list_dir(serial, path, cancel).await
    }

    /// Scans a remote subtree, pruning `prune_paths`, recording symlinks without following them,
    /// and capturing unreadable paths instead of aborting.
    async fn scan_tree(
        &self,
        serial: &DeviceSerial,
        root: &RemotePath,
        prune_paths: &[RemotePath],
        cancel: &CancelToken,
    ) -> CoreResult<RemoteTreeManifest>;

    /// Streaming variant of [`DeviceBackend::scan_tree`] that invokes `on_progress` periodically
    /// with `(files_discovered, bytes_discovered, latest_path)` while scanning large directories.
    async fn scan_tree_with_progress(
        &self,
        serial: &DeviceSerial,
        root: &RemotePath,
        prune_paths: &[RemotePath],
        cancel: &CancelToken,
        on_progress: &(dyn Fn(u64, u64, RemotePath) + Send + Sync),
    ) -> CoreResult<RemoteTreeManifest> {
        let manifest = self.scan_tree(serial, root, prune_paths, cancel).await?;
        let total_bytes: u64 = manifest.files.iter().map(|f| f.size_bytes).sum();
        on_progress(manifest.files.len() as u64, total_bytes, root.clone());
        Ok(manifest)
    }

    /// Pulls a remote directory tree in one persistent stream into a not-yet-existing `local_dir`.
    async fn pull_dir_stream(
        &self,
        serial: &DeviceSerial,
        remote_dir: &RemotePath,
        local_dir: &Path,
        cancel: &CancelToken,
        on_tick: &(dyn Fn(TransferProgressTick) + Send + Sync),
    ) -> CoreResult<PullOutcome>;

    /// Pulls a single remote file into `local_file` (creating parent directories as needed).
    async fn pull_file(
        &self,
        serial: &DeviceSerial,
        remote_file: &RemotePath,
        local_file: &Path,
        cancel: &CancelToken,
    ) -> CoreResult<PullOutcome>;

    /// Uploads a host file or directory to `remote_dest`.
    async fn push_path(
        &self,
        serial: &DeviceSerial,
        local_path: &Path,
        remote_dest: &RemotePath,
        cancel: &CancelToken,
    ) -> CoreResult<()>;

    /// Uploads a host file or directory to `remote_dest` while emitting streaming progress ticks.
    async fn push_path_with_progress(
        &self,
        serial: &DeviceSerial,
        local_path: &Path,
        remote_dest: &RemotePath,
        cancel: &CancelToken,
        _on_tick: &(dyn Fn(TransferProgressTick) + Send + Sync),
    ) -> CoreResult<()> {
        self.push_path(serial, local_path, remote_dest, cancel)
            .await
    }

    /// Creates a directory (and missing parents) on the device.
    async fn mkdir(
        &self,
        serial: &DeviceSerial,
        remote_dir: &RemotePath,
        cancel: &CancelToken,
    ) -> CoreResult<()>;

    /// Renames or moves a file or directory on the device.
    async fn rename(
        &self,
        serial: &DeviceSerial,
        from: &RemotePath,
        to: &RemotePath,
        cancel: &CancelToken,
    ) -> CoreResult<()>;

    /// Deletes a file or directory on the device (used only by the companion file manager).
    async fn remove(
        &self,
        serial: &DeviceSerial,
        target: &RemotePath,
        cancel: &CancelToken,
    ) -> CoreResult<()>;

    /// Computes cryptographic digests on the device for a batch of remote file paths.
    async fn compute_checksums(
        &self,
        serial: &DeviceSerial,
        paths: &[RemotePath],
        algorithm: ChecksumAlgorithm,
        cancel: &CancelToken,
    ) -> CoreResult<BTreeMap<RemotePath, String>>;

    /// Lists installed third-party packages along with APK paths (`pm list packages -3` + `pm path`).
    async fn list_third_party_apps(
        &self,
        serial: &DeviceSerial,
        cancel: &CancelToken,
    ) -> CoreResult<Vec<InstalledApp>>;

    /// Reads file bytes up to `max_bytes` for safe companion file preview.
    async fn read_file_bytes(
        &self,
        serial: &DeviceSerial,
        remote_file: &RemotePath,
        max_bytes: u64,
        cancel: &CancelToken,
    ) -> CoreResult<Vec<u8>>;
}

/// Node in an in-memory Android filesystem simulated by [`FakeDeviceBackend`].
#[derive(Clone, Debug)]
pub enum FakeFsNode {
    /// Regular file with content bytes, mtime, and readability flag.
    File {
        /// File payload bytes.
        bytes: Vec<u8>,
        /// Unix modification timestamp in seconds.
        mtime_secs: i64,
        /// When `false`, reading or pulling this file fails with `PermissionDenied`.
        readable: bool,
    },
    /// Directory with readability flag.
    Dir {
        /// Unix modification timestamp in seconds.
        mtime_secs: i64,
        /// When `false`, listing or scanning inside this directory returns `PermissionDenied`.
        readable: bool,
    },
    /// Symbolic link pointing to a target path string.
    Symlink {
        /// Target string (may be relative or absolute).
        target: String,
        /// Unix modification timestamp in seconds.
        mtime_secs: i64,
    },
}

#[derive(Default)]
struct FakeState {
    devices: Vec<DeviceInfo>,
    mounts: Vec<MountEntry>,
    nodes: BTreeMap<RemotePath, FakeFsNode>,
    apps: Vec<InstalledApp>,
    wireless_log: Vec<String>,
    /// Files silently omitted by `pull_dir_stream` despite exit code 0 (simulates Android 13
    /// `adbd` SELinux sync-protocol omission during directory pulls).
    silent_dir_pull_omissions: BTreeSet<RemotePath>,
    /// Files readable via `shell stat` (`scan_tree`) yet denied when `adbd` pulls them directly.
    adbd_pull_denied: BTreeSet<RemotePath>,
}

/// Deterministic, in-memory [`DeviceBackend`] for unit and edge-case integration tests.
///
/// Simulates multi-storage volumes, bind mounts, symlinks, locked app caches (`PermissionDenied`),
/// directory pull failures requiring recursive isolation, and wireless ADB operations.
#[derive(Clone, Default)]
pub struct FakeDeviceBackend {
    state: Arc<RwLock<FakeState>>,
}

impl FakeDeviceBackend {
    /// Creates an empty fake backend with `/` pre-populated as a readable directory.
    pub fn new() -> Self {
        let backend = Self::default();
        backend.add_dir("/", true);
        backend
    }

    /// Registers a simulated device.
    pub fn add_device(&self, device: DeviceInfo) {
        self.state.write().expect("lock").devices.push(device);
    }

    /// Registers a simulated mount table entry.
    pub fn add_mount(&self, entry: MountEntry) {
        self.state.write().expect("lock").mounts.push(entry);
    }

    /// Registers a simulated third-party app entry.
    pub fn add_app(&self, app: InstalledApp) {
        self.state.write().expect("lock").apps.push(app);
    }

    /// Adds a directory and creates readable missing ancestor directories automatically.
    pub fn add_dir(&self, raw_path: &str, readable: bool) {
        let path = RemotePath::parse(raw_path).expect("valid test remote path");
        let mut guard = self.state.write().expect("lock");
        ensure_parent_dirs(&mut guard.nodes, &path);
        guard.nodes.insert(
            path,
            FakeFsNode::Dir {
                mtime_secs: 1_700_000_000,
                readable,
            },
        );
    }

    /// Adds a regular file with explicit content, mtime, and readability.
    pub fn add_file(&self, raw_path: &str, bytes: Vec<u8>, mtime_secs: i64, readable: bool) {
        let path = RemotePath::parse(raw_path).expect("valid test remote path");
        let mut guard = self.state.write().expect("lock");
        ensure_parent_dirs(&mut guard.nodes, &path);
        guard.nodes.insert(
            path,
            FakeFsNode::File {
                bytes,
                mtime_secs,
                readable,
            },
        );
    }

    /// Adds a symbolic link node.
    pub fn add_symlink(&self, raw_path: &str, target: impl Into<String>) {
        let path = RemotePath::parse(raw_path).expect("valid test remote path");
        let mut guard = self.state.write().expect("lock");
        ensure_parent_dirs(&mut guard.nodes, &path);
        guard.nodes.insert(
            path,
            FakeFsNode::Symlink {
                target: target.into(),
                mtime_secs: 1_700_000_000,
            },
        );
    }

    /// Removes a path and its descendants from the simulated device filesystem.
    pub fn delete_node(&self, raw_path: &str) {
        let path = RemotePath::parse(raw_path).expect("valid test remote path");
        let mut guard = self.state.write().expect("lock");
        let to_remove: Vec<RemotePath> = guard
            .nodes
            .keys()
            .filter(|k| k.starts_with_path(&path))
            .cloned()
            .collect();
        for key in to_remove {
            guard.nodes.remove(&key);
        }
    }

    /// Marks a remote path to be silently omitted during `pull_dir_stream` despite exit code 0.
    /// When `also_deny_direct_pull` is `true`, direct `pull_file` also returns `PermissionDenied`
    /// (modeling Android 13 `shell` vs `adbd` SELinux domain differences).
    pub fn add_silent_dir_pull_omission(&self, raw_path: &str, also_deny_direct_pull: bool) {
        let path = RemotePath::parse(raw_path).expect("valid test remote path");
        let mut guard = self.state.write().expect("lock");
        guard.silent_dir_pull_omissions.insert(path.clone());
        if also_deny_direct_pull {
            guard.adbd_pull_denied.insert(path);
        }
    }

    /// Returns wireless pairing/connect commands recorded on this fake backend.
    pub fn wireless_history(&self) -> Vec<String> {
        self.state.read().expect("lock").wireless_log.clone()
    }
}

fn ensure_parent_dirs(nodes: &mut BTreeMap<RemotePath, FakeFsNode>, path: &RemotePath) {
    let mut current = path.parent();
    while let Some(dir) = current {
        nodes.entry(dir.clone()).or_insert(FakeFsNode::Dir {
            mtime_secs: 1_700_000_000,
            readable: true,
        });
        current = dir.parent();
    }
}

fn has_unreadable_ancestor(
    nodes: &BTreeMap<RemotePath, FakeFsNode>,
    path: &RemotePath,
    stop_at: &RemotePath,
) -> Option<RemotePath> {
    let mut ancestors = Vec::new();
    let mut cur = path.parent();
    while let Some(dir) = cur {
        if !dir.starts_with_path(stop_at) {
            break;
        }
        ancestors.push(dir.clone());
        if dir == *stop_at {
            break;
        }
        cur = dir.parent();
    }
    ancestors.reverse();
    for anc in ancestors {
        if let Some(FakeFsNode::Dir {
            readable: false, ..
        }) = nodes.get(&anc)
        {
            return Some(anc);
        }
    }
    None
}

#[async_trait]
impl DeviceBackend for FakeDeviceBackend {
    async fn list_devices(&self, cancel: &CancelToken) -> CoreResult<Vec<DeviceInfo>> {
        cancel.check()?;
        Ok(self.state.read().expect("lock").devices.clone())
    }

    async fn pair_wireless(
        &self,
        endpoint: &str,
        pairing_code: &str,
        cancel: &CancelToken,
    ) -> CoreResult<String> {
        cancel.check()?;
        if endpoint.trim().is_empty() || pairing_code.trim().is_empty() {
            return Err(CoreError::InvalidArgument {
                detail: "wireless endpoint and pairing code are required".to_string(),
            });
        }
        let msg = format!("Successfully paired to {endpoint}");
        self.state
            .write()
            .expect("lock")
            .wireless_log
            .push(format!("pair:{endpoint}:{pairing_code}"));
        Ok(msg)
    }

    async fn connect_wireless(&self, endpoint: &str, cancel: &CancelToken) -> CoreResult<String> {
        cancel.check()?;
        if endpoint.trim().is_empty() {
            return Err(CoreError::InvalidArgument {
                detail: "wireless endpoint is required".to_string(),
            });
        }
        let msg = format!("connected to {endpoint}");
        self.state
            .write()
            .expect("lock")
            .wireless_log
            .push(format!("connect:{endpoint}"));
        Ok(msg)
    }

    async fn disconnect_wireless(
        &self,
        endpoint: &str,
        cancel: &CancelToken,
    ) -> CoreResult<String> {
        cancel.check()?;
        let msg = format!("disconnected {endpoint}");
        self.state
            .write()
            .expect("lock")
            .wireless_log
            .push(format!("disconnect:{endpoint}"));
        Ok(msg)
    }

    async fn read_mounts(
        &self,
        _serial: &DeviceSerial,
        cancel: &CancelToken,
    ) -> CoreResult<Vec<MountEntry>> {
        cancel.check()?;
        Ok(self.state.read().expect("lock").mounts.clone())
    }

    async fn list_dir(
        &self,
        _serial: &DeviceSerial,
        path: &RemotePath,
        cancel: &CancelToken,
    ) -> CoreResult<DirListing> {
        cancel.check()?;
        let guard = self.state.read().expect("lock");
        match guard.nodes.get(path) {
            Some(FakeFsNode::Dir {
                readable: false, ..
            }) => {
                return Err(CoreError::PermissionDenied {
                    path: path.to_string(),
                    detail: "Permission denied".to_string(),
                });
            }
            Some(FakeFsNode::Dir { readable: true, .. }) => {}
            _ => {
                return Err(CoreError::InvalidRemotePath {
                    input: path.to_string(),
                    reason: "directory does not exist".to_string(),
                });
            }
        }

        let mut entries = Vec::new();
        for (node_path, node) in &guard.nodes {
            if node_path == path {
                continue;
            }
            if node_path.parent().as_ref() != Some(path) {
                continue;
            }
            let entry = match node {
                FakeFsNode::File {
                    bytes,
                    mtime_secs,
                    readable,
                } => RemoteDirEntry {
                    name: node_path.file_name().to_string(),
                    path: node_path.clone(),
                    kind: RemoteEntryKind::File,
                    size_bytes: bytes.len() as u64,
                    mtime_secs: *mtime_secs,
                    permissions: Some(if *readable {
                        "-rw-rw----".to_string()
                    } else {
                        "----------".to_string()
                    }),
                    symlink_target: None,
                    accessible: Some(*readable),
                },
                FakeFsNode::Dir {
                    mtime_secs,
                    readable,
                } => RemoteDirEntry {
                    name: node_path.file_name().to_string(),
                    path: node_path.clone(),
                    kind: RemoteEntryKind::Directory,
                    size_bytes: 0,
                    mtime_secs: *mtime_secs,
                    permissions: Some(if *readable {
                        "drwxrwx---".to_string()
                    } else {
                        "d---------".to_string()
                    }),
                    symlink_target: None,
                    accessible: Some(*readable),
                },
                FakeFsNode::Symlink { target, mtime_secs } => RemoteDirEntry {
                    name: node_path.file_name().to_string(),
                    path: node_path.clone(),
                    kind: RemoteEntryKind::Symlink,
                    size_bytes: 0,
                    mtime_secs: *mtime_secs,
                    permissions: Some("lrwxrwxrwx".to_string()),
                    symlink_target: Some(target.clone()),
                    accessible: None,
                },
            };
            entries.push(entry);
        }

        Ok(DirListing {
            entries,
            skipped: Vec::new(),
        })
    }

    async fn scan_tree(
        &self,
        _serial: &DeviceSerial,
        root: &RemotePath,
        prune_paths: &[RemotePath],
        cancel: &CancelToken,
    ) -> CoreResult<RemoteTreeManifest> {
        cancel.check()?;
        let guard = self.state.read().expect("lock");
        let mut manifest = RemoteTreeManifest::default();

        match guard.nodes.get(root) {
            Some(FakeFsNode::Dir {
                readable: false, ..
            }) => {
                manifest.skipped.push(SkippedEntry {
                    path: root.clone(),
                    reason: SkipReason::PermissionDenied,
                    detail: Some("Permission denied".to_string()),
                });
                return Ok(manifest);
            }
            None => return Ok(manifest),
            _ => {}
        }

        let mut recorded_unreadable_dirs: BTreeSet<RemotePath> = BTreeSet::new();
        for (path, node) in &guard.nodes {
            if !path.starts_with_path(root) {
                continue;
            }
            if prune_paths.iter().any(|p| path.starts_with_path(p)) {
                continue;
            }
            if let Some(unreadable_anc) = has_unreadable_ancestor(&guard.nodes, path, root) {
                if recorded_unreadable_dirs.insert(unreadable_anc.clone()) {
                    manifest.skipped.push(SkippedEntry {
                        path: unreadable_anc,
                        reason: SkipReason::PermissionDenied,
                        detail: Some("Permission denied".to_string()),
                    });
                }
                continue;
            }

            match node {
                FakeFsNode::Dir { readable: true, .. } => {
                    manifest.directories.push(path.clone());
                }
                FakeFsNode::Dir {
                    readable: false, ..
                } => {
                    if recorded_unreadable_dirs.insert(path.clone()) {
                        manifest.skipped.push(SkippedEntry {
                            path: path.clone(),
                            reason: SkipReason::PermissionDenied,
                            detail: Some("Permission denied".to_string()),
                        });
                    }
                }
                FakeFsNode::Symlink { target, .. } => {
                    manifest.excluded.push(ExcludedPath {
                        path: path.clone(),
                        reason: ExclusionReason::SymlinkAlias {
                            target: Some(target.clone()),
                        },
                    });
                }
                FakeFsNode::File {
                    bytes, mtime_secs, ..
                } => {
                    // Files inside readable dirs are stat-able even if open() later denies read
                    // (matching real locked cache files on Android).
                    manifest.files.push(RemoteFileEntry {
                        path: path.clone(),
                        size_bytes: bytes.len() as u64,
                        mtime_secs: *mtime_secs,
                    });
                }
            }
        }

        Ok(manifest)
    }

    async fn pull_dir_stream(
        &self,
        _serial: &DeviceSerial,
        remote_dir: &RemotePath,
        local_dir: &Path,
        cancel: &CancelToken,
        on_tick: &(dyn Fn(TransferProgressTick) + Send + Sync),
    ) -> CoreResult<PullOutcome> {
        cancel.check()?;
        let guard = self.state.read().expect("lock");
        let mut had_failure: Option<String> = None;

        for (path, node) in &guard.nodes {
            if !path.starts_with_path(remote_dir) || guard.silent_dir_pull_omissions.contains(path)
            {
                continue;
            }
            match node {
                FakeFsNode::Dir {
                    readable: false, ..
                } => {
                    had_failure = Some(format!(
                        "adb: error: failed to stat '{path}': Permission denied"
                    ));
                    break;
                }
                FakeFsNode::File {
                    readable: false, ..
                } => {
                    had_failure = Some(format!(
                        "adb: error: remote open failed: '{path}': Permission denied"
                    ));
                    break;
                }
                _ => {}
            }
        }

        if let Some(err) = had_failure {
            return Ok(PullOutcome {
                succeeded: false,
                error_output: err,
                skip_reason: Some(SkipReason::PermissionDenied),
            });
        }

        std::fs::create_dir_all(local_dir)?;
        let mut cumulative_bytes = 0u64;
        let mut cumulative_files = 0u64;
        for (path, node) in &guard.nodes {
            if !path.starts_with_path(remote_dir)
                || path == remote_dir
                || guard.silent_dir_pull_omissions.contains(path)
            {
                continue;
            }
            let rel = path
                .as_str()
                .strip_prefix(remote_dir.as_str())
                .unwrap_or("")
                .trim_start_matches('/');
            if rel.is_empty() {
                continue;
            }
            let host_target = local_dir.join(rel);
            match node {
                FakeFsNode::Dir { .. } => {
                    std::fs::create_dir_all(&host_target)?;
                }
                FakeFsNode::File {
                    bytes, mtime_secs, ..
                } => {
                    if let Some(parent) = host_target.parent() {
                        std::fs::create_dir_all(parent)?;
                    }
                    let mut f = std::fs::File::create(&host_target)?;
                    std::io::Write::write_all(&mut f, bytes)?;
                    set_host_mtime(&f, *mtime_secs);
                    cumulative_files += 1;
                    cumulative_bytes = cumulative_bytes.saturating_add(bytes.len() as u64);
                    on_tick(TransferProgressTick {
                        item: path.to_string(),
                        percent: None,
                        bytes_transferred: Some(cumulative_bytes),
                        files_transferred: Some(cumulative_files),
                    });
                }
                FakeFsNode::Symlink { .. } => {}
            }
        }

        Ok(PullOutcome {
            succeeded: true,
            error_output: String::new(),
            skip_reason: None,
        })
    }

    async fn pull_file(
        &self,
        _serial: &DeviceSerial,
        remote_file: &RemotePath,
        local_file: &Path,
        cancel: &CancelToken,
    ) -> CoreResult<PullOutcome> {
        cancel.check()?;
        let guard = self.state.read().expect("lock");
        if guard.adbd_pull_denied.contains(remote_file) {
            return Ok(PullOutcome {
                succeeded: false,
                error_output: format!(
                    "adb: error: failed to stat remote object '{remote_file}': Permission denied"
                ),
                skip_reason: Some(SkipReason::PermissionDenied),
            });
        }
        match guard.nodes.get(remote_file) {
            Some(FakeFsNode::File {
                bytes,
                mtime_secs,
                readable: true,
            }) => {
                if let Some(parent) = local_file.parent() {
                    std::fs::create_dir_all(parent)?;
                }
                let mut f = std::fs::File::create(local_file)?;
                std::io::Write::write_all(&mut f, bytes)?;
                set_host_mtime(&f, *mtime_secs);
                Ok(PullOutcome {
                    succeeded: true,
                    error_output: String::new(),
                    skip_reason: None,
                })
            }
            Some(FakeFsNode::File {
                readable: false, ..
            }) => Ok(PullOutcome {
                succeeded: false,
                error_output: format!("Permission denied: {remote_file}"),
                skip_reason: Some(SkipReason::PermissionDenied),
            }),
            None => Ok(PullOutcome {
                succeeded: false,
                error_output: format!("No such file: {remote_file}"),
                skip_reason: Some(SkipReason::DisappearedDuringTransfer),
            }),
            _ => Ok(PullOutcome {
                succeeded: false,
                error_output: format!("Not a regular file: {remote_file}"),
                skip_reason: Some(SkipReason::IoError {
                    detail: "not a regular file".to_string(),
                }),
            }),
        }
    }

    async fn push_path(
        &self,
        _serial: &DeviceSerial,
        local_path: &Path,
        remote_dest: &RemotePath,
        cancel: &CancelToken,
    ) -> CoreResult<()> {
        cancel.check()?;
        let bytes = std::fs::read(local_path)?;
        let mut guard = self.state.write().expect("lock");
        ensure_parent_dirs(&mut guard.nodes, remote_dest);
        guard.nodes.insert(
            remote_dest.clone(),
            FakeFsNode::File {
                bytes,
                mtime_secs: chrono::Utc::now().timestamp(),
                readable: true,
            },
        );
        Ok(())
    }

    async fn mkdir(
        &self,
        _serial: &DeviceSerial,
        remote_dir: &RemotePath,
        cancel: &CancelToken,
    ) -> CoreResult<()> {
        cancel.check()?;
        self.add_dir(remote_dir.as_str(), true);
        Ok(())
    }

    async fn rename(
        &self,
        _serial: &DeviceSerial,
        from: &RemotePath,
        to: &RemotePath,
        cancel: &CancelToken,
    ) -> CoreResult<()> {
        cancel.check()?;
        let mut guard = self.state.write().expect("lock");
        let moved: Vec<(RemotePath, FakeFsNode)> = guard
            .nodes
            .iter()
            .filter(|(k, _)| k.starts_with_path(from))
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
        if moved.is_empty() {
            return Err(CoreError::InvalidRemotePath {
                input: from.to_string(),
                reason: "source path does not exist".to_string(),
            });
        }
        for (old_key, _) in &moved {
            guard.nodes.remove(old_key);
        }
        ensure_parent_dirs(&mut guard.nodes, to);
        for (old_key, node) in moved {
            let suffix = old_key
                .as_str()
                .strip_prefix(from.as_str())
                .unwrap_or("")
                .trim_start_matches('/');
            let new_key = if suffix.is_empty() {
                to.clone()
            } else {
                to.join(suffix)?
            };
            guard.nodes.insert(new_key, node);
        }
        Ok(())
    }

    async fn remove(
        &self,
        _serial: &DeviceSerial,
        target: &RemotePath,
        cancel: &CancelToken,
    ) -> CoreResult<()> {
        cancel.check()?;
        self.delete_node(target.as_str());
        Ok(())
    }

    async fn compute_checksums(
        &self,
        _serial: &DeviceSerial,
        paths: &[RemotePath],
        algorithm: ChecksumAlgorithm,
        cancel: &CancelToken,
    ) -> CoreResult<BTreeMap<RemotePath, String>> {
        cancel.check()?;
        let guard = self.state.read().expect("lock");
        let mut result = BTreeMap::new();
        for path in paths {
            if let Some(FakeFsNode::File {
                bytes,
                readable: true,
                ..
            }) = guard.nodes.get(path)
            {
                let digest = match algorithm {
                    ChecksumAlgorithm::Sha256 => hex::encode(Sha256::digest(bytes)),
                    ChecksumAlgorithm::Md5 => hex::encode(md5::Md5::digest(bytes)),
                };
                result.insert(path.clone(), digest);
            }
        }
        Ok(result)
    }

    async fn list_third_party_apps(
        &self,
        _serial: &DeviceSerial,
        cancel: &CancelToken,
    ) -> CoreResult<Vec<InstalledApp>> {
        cancel.check()?;
        Ok(self.state.read().expect("lock").apps.clone())
    }

    async fn read_file_bytes(
        &self,
        _serial: &DeviceSerial,
        remote_file: &RemotePath,
        max_bytes: u64,
        cancel: &CancelToken,
    ) -> CoreResult<Vec<u8>> {
        cancel.check()?;
        let guard = self.state.read().expect("lock");
        if guard.adbd_pull_denied.contains(remote_file) {
            return Err(CoreError::PermissionDenied {
                path: remote_file.to_string(),
                detail: "Permission denied".to_string(),
            });
        }
        match guard.nodes.get(remote_file) {
            Some(FakeFsNode::File {
                bytes,
                readable: true,
                ..
            }) => {
                let take = (max_bytes as usize).min(bytes.len());
                Ok(bytes[..take].to_vec())
            }
            Some(FakeFsNode::File {
                readable: false, ..
            }) => Err(CoreError::PermissionDenied {
                path: remote_file.to_string(),
                detail: "Permission denied".to_string(),
            }),
            _ => Err(CoreError::InvalidRemotePath {
                input: remote_file.to_string(),
                reason: "file does not exist".to_string(),
            }),
        }
    }
}

fn set_host_mtime(file: &std::fs::File, mtime_secs: i64) {
    if mtime_secs >= 0 {
        let target = std::time::UNIX_EPOCH + std::time::Duration::from_secs(mtime_secs as u64);
        let _ = file.set_modified(target);
    }
}
