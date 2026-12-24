//! Production ADB CLI backend wrapping child processes with cooperative cancellation.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant, SystemTime};

use async_trait::async_trait;
use tokio::io::AsyncReadExt;
use tokio::process::Command;

use crate::adb::backend::{
    DeviceBackend, DirListing, MountEntry, PullOutcome, TransferProgressTick,
};
use crate::adb::mount::{parse_mountinfo, parse_proc_mounts};
use crate::cancel::CancelToken;
use crate::error::{CoreError, CoreResult};
use crate::types::{
    ChecksumAlgorithm, DeviceInfo, DeviceSerial, DeviceState, ExcludedPath, ExclusionReason,
    InstalledApp, RemoteDirEntry, RemoteEntryKind, RemoteFileEntry, RemotePath, RemoteTreeManifest,
    SkipReason, SkippedEntry,
};

/// Maximum number of paths passed to a single `xargs` batch to stay safely below Android `ARG_MAX`.
const XARGS_BATCH_SIZE: usize = 128;

/// Default watchdog timeout for an `adb pull` process that produces neither stdout activity nor
/// any local disk byte/file/mtime progress. Exceeding this kills the wedged `adb` child cleanly
/// so the backup engine can isolate and continue rather than hanging indefinitely.
const DEFAULT_PULL_STALL_TIMEOUT: Duration = Duration::from_secs(120);

/// Production [`DeviceBackend`] driving the host `adb` binary over USB and Wireless TCP.
#[derive(Clone, Debug)]
pub struct AdbCliBackend {
    adb_path: PathBuf,
    pull_stall_timeout: Duration,
}

impl AdbCliBackend {
    /// Creates a new backend bound to a validated `adb` executable path.
    pub fn new(adb_path: PathBuf) -> Self {
        Self {
            adb_path,
            pull_stall_timeout: DEFAULT_PULL_STALL_TIMEOUT,
        }
    }

    /// Overrides the `adb pull` stall watchdog timeout (primarily for deterministic tests).
    pub fn with_pull_stall_timeout(mut self, timeout: Duration) -> Self {
        self.pull_stall_timeout = timeout;
        self
    }

    /// Returns the configured `adb` executable path.
    pub fn adb_path(&self) -> &Path {
        &self.adb_path
    }

    async fn run_adb(&self, args: &[String], cancel: &CancelToken) -> CoreResult<CommandResult> {
        cancel.check()?;
        let mut child = Command::new(&self.adb_path)
            .args(args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .map_err(|err| CoreError::AdbCommandFailed {
                command: format!("adb {}", args.first().map(String::as_str).unwrap_or("")),
                exit_code: None,
                stderr: err.to_string(),
            })?;

        let mut stdout_pipe = child.stdout.take();
        let mut stderr_pipe = child.stderr.take();

        let stdout_task = tokio::spawn(async move {
            let mut buf = Vec::new();
            if let Some(ref mut r) = stdout_pipe {
                let _ = r.read_to_end(&mut buf).await;
            }
            buf
        });
        let stderr_task = tokio::spawn(async move {
            let mut buf = Vec::new();
            if let Some(ref mut r) = stderr_pipe {
                let _ = r.read_to_end(&mut buf).await;
            }
            buf
        });

        let status = tokio::select! {
            _ = cancel.cancelled() => {
                let _ = child.kill().await;
                let _ = child.wait().await;
                stdout_task.abort();
                stderr_task.abort();
                return Err(CoreError::Cancelled);
            }
            wait_res = child.wait() => wait_res?,
        };

        let stdout = stdout_task.await.unwrap_or_default();
        let stderr = stderr_task.await.unwrap_or_default();

        Ok(CommandResult {
            exit_code: status.code(),
            success: status.success(),
            stdout,
            stderr,
        })
    }

    async fn run_shell(
        &self,
        serial: &DeviceSerial,
        script: &str,
        cancel: &CancelToken,
    ) -> CoreResult<CommandResult> {
        let args = vec![
            "-s".to_string(),
            serial.as_str().to_string(),
            "shell".to_string(),
            script.to_string(),
        ];
        self.run_adb(&args, cancel).await
    }

    async fn read_symlink_targets(
        &self,
        serial: &DeviceSerial,
        links: &[RemotePath],
        cancel: &CancelToken,
    ) -> BTreeMap<RemotePath, String> {
        let mut out = BTreeMap::new();
        for chunk in links.chunks(64) {
            if cancel.is_cancelled() {
                break;
            }
            let escaped: Vec<String> = chunk.iter().map(|p| shell_escape(p.as_str())).collect();
            let script = format!(
                "for p in {}; do t=$(readlink \"$p\" 2>/dev/null); printf '%s\\t%s\\n' \"$p\" \"$t\"; done",
                escaped.join(" ")
            );
            if let Ok(res) = self.run_shell(serial, &script, cancel).await {
                let text = String::from_utf8_lossy(&res.stdout);
                for line in text.lines() {
                    if let Some((raw_p, raw_t)) = line.split_once('\t') {
                        if let Ok(p) = RemotePath::parse(raw_p) {
                            if !raw_t.is_empty() {
                                out.insert(p, raw_t.to_string());
                            }
                        }
                    }
                }
            }
        }
        out
    }

    /// Probes real directory read/traverse accessibility (`[ -r "$p" ] && [ -x "$p" ]`) under the
    /// active ADB shell user, capturing both Unix DAC and SELinux denials in one batched call.
    async fn check_dir_accessibility(
        &self,
        serial: &DeviceSerial,
        dirs: &[RemotePath],
        cancel: &CancelToken,
    ) -> BTreeMap<RemotePath, bool> {
        let mut out = BTreeMap::new();
        for chunk in dirs.chunks(64) {
            if cancel.is_cancelled() {
                break;
            }
            let escaped: Vec<String> = chunk.iter().map(|p| shell_escape(p.as_str())).collect();
            let script = format!(
                "for p in {}; do if [ -r \"$p\" ] && [ -x \"$p\" ]; then printf '1\\t%s\\n' \"$p\"; else printf '0\\t%s\\n' \"$p\"; fi; done",
                escaped.join(" ")
            );
            if let Ok(res) = self.run_shell(serial, &script, cancel).await {
                let text = String::from_utf8_lossy(&res.stdout);
                for line in text.lines() {
                    if let Some((flag, raw_p)) = line.split_once('\t') {
                        if let Ok(p) = RemotePath::parse(raw_p) {
                            out.insert(p, flag == "1");
                        }
                    }
                }
            }
        }
        out
    }

    async fn list_dir_inner(
        &self,
        serial: &DeviceSerial,
        path: &RemotePath,
        probe_metadata: bool,
        cancel: &CancelToken,
    ) -> CoreResult<DirListing> {
        let escaped = shell_escape(path.as_str());
        // Pipe NUL-delimited entries to chunked `stat` so directories with thousands of entries
        // never trip Android ARG_MAX limits.
        let script = format!(
            "find {escaped} -mindepth 1 -maxdepth 1 -print0 | xargs -0 -n {XARGS_BATCH_SIZE} stat -c '%A|%F|%s|%Y|%n'"
        );
        let res = self.run_shell(serial, &script, cancel).await?;
        let stdout = String::from_utf8_lossy(&res.stdout);
        let stderr = String::from_utf8_lossy(&res.stderr);

        let mut entries = parse_stat_dir_entries(&stdout);
        let skipped = parse_shell_stderr_skips(&stderr);

        if entries.is_empty() && !res.success {
            let lower = stderr.to_lowercase();
            if lower.contains("permission denied") || lower.contains("operation not permitted") {
                return Err(CoreError::PermissionDenied {
                    path: path.to_string(),
                    detail: stderr.trim().to_string(),
                });
            }
            if lower.contains("no such file or directory") {
                return Err(CoreError::InvalidRemotePath {
                    input: path.to_string(),
                    reason: "directory does not exist".to_string(),
                });
            }
        }

        // Surface direct-child entries whose `stat` failed due to SELinux/DAC denial as explicit
        // inaccessible entries instead of silently dropping them from the directory listing.
        let mut seen_paths: BTreeSet<RemotePath> = entries.iter().map(|e| e.path.clone()).collect();
        for skip in &skipped {
            if skip.path.parent().as_ref() == Some(path) && seen_paths.insert(skip.path.clone()) {
                let name = skip.path.file_name().to_string();
                let looks_like_file = name == "init"
                    || name.ends_with(".rc")
                    || name.ends_with(".prop")
                    || name.ends_with(".img")
                    || name.ends_with(".conf");
                entries.push(RemoteDirEntry {
                    name,
                    path: skip.path.clone(),
                    kind: if looks_like_file {
                        RemoteEntryKind::File
                    } else {
                        RemoteEntryKind::Directory
                    },
                    size_bytes: 0,
                    mtime_secs: 0,
                    permissions: None,
                    symlink_target: None,
                    accessible: Some(false),
                });
            }
        }

        if probe_metadata {
            let dir_paths: Vec<RemotePath> = entries
                .iter()
                .filter(|e| e.kind == RemoteEntryKind::Directory && e.accessible.is_none())
                .map(|e| e.path.clone())
                .collect();
            if !dir_paths.is_empty() {
                let access_map = self
                    .check_dir_accessibility(serial, &dir_paths, cancel)
                    .await;
                for entry in &mut entries {
                    if let Some(&can_access) = access_map.get(&entry.path) {
                        entry.accessible = Some(can_access);
                    }
                }
            }

            let symlink_paths: Vec<RemotePath> = entries
                .iter()
                .filter(|e| e.kind == RemoteEntryKind::Symlink)
                .map(|e| e.path.clone())
                .collect();
            if !symlink_paths.is_empty() {
                let targets = self
                    .read_symlink_targets(serial, &symlink_paths, cancel)
                    .await;
                for entry in &mut entries {
                    if let Some(target) = targets.get(&entry.path) {
                        entry.symlink_target = Some(target.clone());
                    }
                }
            }
        }

        entries.sort_by(|a, b| {
            let a_dir = a.kind == RemoteEntryKind::Directory;
            let b_dir = b.kind == RemoteEntryKind::Directory;
            b_dir
                .cmp(&a_dir)
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
        });

        Ok(DirListing { entries, skipped })
    }
}

struct CommandResult {
    exit_code: Option<i32>,
    success: bool,
    stdout: Vec<u8>,
    stderr: Vec<u8>,
}

/// Quotes an arbitrary POSIX string safely for Android `/system/bin/sh` execution.
///
/// Wraps in single quotes and replaces embedded `'` with `'\''`, neutralizing spaces,
/// colons, quotes, `$`, backticks, glob wildcards, and Unicode characters.
pub fn shell_escape(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len() + 2);
    out.push('\'');
    for ch in raw.chars() {
        if ch == '\'' {
            out.push_str("'\\''");
        } else {
            out.push(ch);
        }
    }
    out.push('\'');
    out
}

/// Parses `adb devices -l` output into structured [`DeviceInfo`] entries.
pub fn parse_adb_devices_output(stdout: &str) -> Vec<DeviceInfo> {
    let mut devices = Vec::new();
    for line in stdout.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty()
            || trimmed.starts_with("List of devices attached")
            || trimmed.starts_with('*')
        {
            continue;
        }
        let mut parts = trimmed.split_whitespace();
        let Some(raw_serial) = parts.next() else {
            continue;
        };
        let Some(raw_state) = parts.next() else {
            continue;
        };
        let Ok(serial) = DeviceSerial::parse(raw_serial) else {
            continue;
        };

        let state = match raw_state {
            "device" => DeviceState::Online,
            "unauthorized" => DeviceState::Unauthorized,
            "offline" => DeviceState::Offline,
            "recovery" => DeviceState::Recovery,
            other => DeviceState::Other(other.to_string()),
        };

        let mut model = None;
        let mut product = None;
        let mut device = None;
        let mut transport_id = None;

        for token in parts {
            if let Some((key, val)) = token.split_once(':') {
                match key {
                    "model" => model = Some(val.replace('_', " ")),
                    "product" => product = Some(val.to_string()),
                    "device" => device = Some(val.to_string()),
                    "transport_id" => transport_id = Some(val.to_string()),
                    _ => {}
                }
            }
        }

        let connection = serial.connection_kind();
        devices.push(DeviceInfo {
            serial,
            state,
            connection,
            model,
            product,
            device,
            android_version: None,
            transport_id,
        });
    }
    devices
}

/// Classifies an ADB error string into a structured [`SkipReason`].
pub fn classify_adb_error(stderr: &str) -> SkipReason {
    let lower = stderr.to_lowercase();
    if lower.contains("permission denied")
        || lower.contains("operation not permitted")
        || lower.contains("eacces")
        || lower.contains("eperm")
    {
        SkipReason::PermissionDenied
    } else if lower.contains("no such file or directory") || lower.contains("does not exist") {
        SkipReason::DisappearedDuringTransfer
    } else if lower.contains("invalid argument") || lower.contains("illegal byte sequence") {
        SkipReason::HostFilenameUnsupported {
            detail: stderr.trim().to_string(),
        }
    } else {
        SkipReason::IoError {
            detail: stderr.trim().to_string(),
        }
    }
}

/// Extracts `Permission denied` and read-error paths emitted to stderr by Android `find` or `stat`.
pub fn parse_shell_stderr_skips(stderr: &str) -> Vec<SkippedEntry> {
    let mut skips = Vec::new();
    for line in stderr.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty()
            || trimmed.contains("Needs 1 argument")
            || trimmed.contains("missing operand")
        {
            continue;
        }
        let lower = trimmed.to_lowercase();
        let is_skip_error = lower.contains("permission denied")
            || lower.contains("operation not permitted")
            || lower.contains("input/output error")
            || lower.contains("no such file or directory");
        if !is_skip_error {
            continue;
        }

        if let Some(path) = extract_quoted_or_prefixed_path(trimmed) {
            let reason = classify_adb_error(trimmed);
            skips.push(SkippedEntry {
                path,
                reason,
                detail: Some(trimmed.to_string()),
            });
        }
    }
    skips
}

fn extract_quoted_or_prefixed_path(line: &str) -> Option<RemotePath> {
    // Handle `find: '/data/system': Permission denied` or `stat: '/foo': Permission denied`.
    if let Some(start) = line.find('\'') {
        if let Some(end_rel) = line[start + 1..].find('\'') {
            let candidate = &line[start + 1..start + 1 + end_rel];
            if candidate.starts_with('/') {
                return RemotePath::parse(candidate).ok();
            }
        }
    }
    // Handle unquoted toybox output: `find: /data/system: Permission denied`.
    let after_tool = line
        .strip_prefix("find:")
        .or_else(|| line.strip_prefix("stat:"))
        .or_else(|| line.strip_prefix("ls:"))
        .unwrap_or(line)
        .trim();
    if let Some(idx) = after_tool.rfind(':') {
        let candidate = after_tool[..idx].trim();
        if candidate.starts_with('/') {
            return RemotePath::parse(candidate).ok();
        }
    }
    None
}

/// Parses `stat -c '%F|%s|%Y|%n'` stdout lines into files, directories, and symlinks.
///
/// Splits into at most 4 fields from the left so filenames containing `|`, `:`, spaces,
/// or quotes remain intact in the 4th segment.
pub fn parse_stat_scan_output(
    stdout: &str,
) -> (Vec<RemoteFileEntry>, Vec<RemotePath>, Vec<RemotePath>) {
    let mut files = Vec::new();
    let mut dirs = Vec::new();
    let mut symlinks = Vec::new();

    for line in stdout.lines() {
        let mut parts = line.splitn(4, '|');
        let (Some(kind_raw), Some(size_raw), Some(mtime_raw), Some(path_raw)) =
            (parts.next(), parts.next(), parts.next(), parts.next())
        else {
            continue;
        };
        let Ok(size_bytes) = size_raw.trim().parse::<u64>() else {
            continue;
        };
        let Ok(mtime_secs) = mtime_raw.trim().parse::<i64>() else {
            continue;
        };
        let Ok(path) = RemotePath::parse(path_raw) else {
            continue;
        };

        let kind_lower = kind_raw.trim().to_lowercase();
        if kind_lower.starts_with("regular") {
            files.push(RemoteFileEntry {
                path,
                size_bytes,
                mtime_secs,
            });
        } else if kind_lower == "directory" {
            dirs.push(path);
        } else if kind_lower.contains("symbolic link") {
            symlinks.push(path);
        }
    }

    (files, dirs, symlinks)
}

/// Parses `stat -c '%A|%F|%s|%Y|%n'` stdout lines for direct directory listings.
pub fn parse_stat_dir_entries(stdout: &str) -> Vec<RemoteDirEntry> {
    let mut entries = Vec::new();
    for line in stdout.lines() {
        let mut parts = line.splitn(5, '|');
        let (Some(perms), Some(kind_raw), Some(size_raw), Some(mtime_raw), Some(path_raw)) = (
            parts.next(),
            parts.next(),
            parts.next(),
            parts.next(),
            parts.next(),
        ) else {
            continue;
        };
        let Ok(size_bytes) = size_raw.trim().parse::<u64>() else {
            continue;
        };
        let Ok(mtime_secs) = mtime_raw.trim().parse::<i64>() else {
            continue;
        };
        let Ok(path) = RemotePath::parse(path_raw) else {
            continue;
        };

        let kind_lower = kind_raw.trim().to_lowercase();
        let kind = if kind_lower.starts_with("regular") {
            RemoteEntryKind::File
        } else if kind_lower == "directory" {
            RemoteEntryKind::Directory
        } else if kind_lower.contains("symbolic link") {
            RemoteEntryKind::Symlink
        } else {
            RemoteEntryKind::Other
        };

        entries.push(RemoteDirEntry {
            name: path.file_name().to_string(),
            path,
            kind,
            size_bytes: if kind == RemoteEntryKind::File {
                size_bytes
            } else {
                0
            },
            mtime_secs,
            permissions: Some(perms.trim().to_string()),
            symlink_target: None,
            accessible: None,
        });
    }
    entries
}

#[async_trait]
impl DeviceBackend for AdbCliBackend {
    async fn list_devices(&self, cancel: &CancelToken) -> CoreResult<Vec<DeviceInfo>> {
        let res = self
            .run_adb(&["devices".to_string(), "-l".to_string()], cancel)
            .await?;
        if !res.success {
            return Err(CoreError::AdbCommandFailed {
                command: "adb devices -l".to_string(),
                exit_code: res.exit_code,
                stderr: String::from_utf8_lossy(&res.stderr).trim().to_string(),
            });
        }

        let mut devices = parse_adb_devices_output(&String::from_utf8_lossy(&res.stdout));
        for dev in &mut devices {
            if dev.state == DeviceState::Online {
                if let Ok(prop) = self
                    .run_shell(&dev.serial, "getprop ro.build.version.release", cancel)
                    .await
                {
                    let ver = String::from_utf8_lossy(&prop.stdout).trim().to_string();
                    if !ver.is_empty() {
                        dev.android_version = Some(ver);
                    }
                }
            }
        }

        Ok(devices)
    }

    async fn pair_wireless(
        &self,
        endpoint: &str,
        pairing_code: &str,
        cancel: &CancelToken,
    ) -> CoreResult<String> {
        let endpoint = endpoint.trim();
        let code = pairing_code.trim();
        if endpoint.is_empty() || code.is_empty() {
            return Err(CoreError::InvalidArgument {
                detail: "wireless endpoint (host:port) and pairing code are required".to_string(),
            });
        }
        let res = self
            .run_adb(
                &["pair".to_string(), endpoint.to_string(), code.to_string()],
                cancel,
            )
            .await?;
        let combined = format!(
            "{}\n{}",
            String::from_utf8_lossy(&res.stdout).trim(),
            String::from_utf8_lossy(&res.stderr).trim()
        )
        .trim()
        .to_string();

        if !res.success || combined.to_lowercase().contains("failed") {
            return Err(CoreError::AdbCommandFailed {
                command: format!("adb pair {endpoint}"),
                exit_code: res.exit_code,
                stderr: combined,
            });
        }
        Ok(combined)
    }

    async fn connect_wireless(&self, endpoint: &str, cancel: &CancelToken) -> CoreResult<String> {
        let endpoint = endpoint.trim();
        if endpoint.is_empty() {
            return Err(CoreError::InvalidArgument {
                detail: "wireless endpoint (host:port) is required".to_string(),
            });
        }
        let res = self
            .run_adb(&["connect".to_string(), endpoint.to_string()], cancel)
            .await?;
        let combined = format!(
            "{}\n{}",
            String::from_utf8_lossy(&res.stdout).trim(),
            String::from_utf8_lossy(&res.stderr).trim()
        )
        .trim()
        .to_string();

        let lower = combined.to_lowercase();
        if !res.success || lower.contains("failed") || lower.contains("cannot connect") {
            return Err(CoreError::AdbCommandFailed {
                command: format!("adb connect {endpoint}"),
                exit_code: res.exit_code,
                stderr: combined,
            });
        }
        Ok(combined)
    }

    async fn disconnect_wireless(
        &self,
        endpoint: &str,
        cancel: &CancelToken,
    ) -> CoreResult<String> {
        let endpoint = endpoint.trim();
        let mut args = vec!["disconnect".to_string()];
        if !endpoint.is_empty() {
            args.push(endpoint.to_string());
        }
        let res = self.run_adb(&args, cancel).await?;
        let combined = format!(
            "{}\n{}",
            String::from_utf8_lossy(&res.stdout).trim(),
            String::from_utf8_lossy(&res.stderr).trim()
        )
        .trim()
        .to_string();
        if !res.success {
            return Err(CoreError::AdbCommandFailed {
                command: "adb disconnect".to_string(),
                exit_code: res.exit_code,
                stderr: combined,
            });
        }
        Ok(combined)
    }

    async fn read_mounts(
        &self,
        serial: &DeviceSerial,
        cancel: &CancelToken,
    ) -> CoreResult<Vec<MountEntry>> {
        let res = self
            .run_shell(serial, "cat /proc/self/mountinfo 2>/dev/null", cancel)
            .await?;
        let stdout = String::from_utf8_lossy(&res.stdout);
        let parsed = parse_mountinfo(&stdout);
        if !parsed.is_empty() {
            return Ok(parsed);
        }

        let fallback = self
            .run_shell(serial, "cat /proc/mounts 2>/dev/null", cancel)
            .await?;
        Ok(parse_proc_mounts(&String::from_utf8_lossy(
            &fallback.stdout,
        )))
    }

    async fn list_dir(
        &self,
        serial: &DeviceSerial,
        path: &RemotePath,
        cancel: &CancelToken,
    ) -> CoreResult<DirListing> {
        self.list_dir_inner(serial, path, true, cancel).await
    }

    async fn list_dir_shallow(
        &self,
        serial: &DeviceSerial,
        path: &RemotePath,
        cancel: &CancelToken,
    ) -> CoreResult<DirListing> {
        self.list_dir_inner(serial, path, false, cancel).await
    }

    async fn scan_tree(
        &self,
        serial: &DeviceSerial,
        root: &RemotePath,
        prune_paths: &[RemotePath],
        cancel: &CancelToken,
    ) -> CoreResult<RemoteTreeManifest> {
        self.scan_tree_with_progress(serial, root, prune_paths, cancel, &|_, _, _| {})
            .await
    }

    async fn scan_tree_with_progress(
        &self,
        serial: &DeviceSerial,
        root: &RemotePath,
        prune_paths: &[RemotePath],
        cancel: &CancelToken,
        on_progress: &(dyn Fn(u64, u64, RemotePath) + Send + Sync),
    ) -> CoreResult<RemoteTreeManifest> {
        cancel.check()?;
        let escaped_root = shell_escape(root.as_str());
        let relevant_prunes: Vec<&RemotePath> = prune_paths
            .iter()
            .filter(|p| p.starts_with_path(root) && *p != root)
            .collect();

        let find_expr = if relevant_prunes.is_empty() {
            format!("find {escaped_root} -print0")
        } else {
            let clauses: Vec<String> = relevant_prunes
                .iter()
                .map(|p| {
                    let mut raw = p.as_str().to_string();
                    if root.is_root() && !raw.starts_with("//") {
                        // toybox `find /` prints `/proc`, while some variants print `//proc`;
                        // match both forms in -prune so virtual mounts are always pruned.
                        let double = format!("/{raw}");
                        format!(
                            "-path {} -o -path {}",
                            shell_escape(&raw),
                            shell_escape(&double)
                        )
                    } else {
                        raw.shrink_to_fit();
                        format!("-path {}", shell_escape(&raw))
                    }
                })
                .collect();
            format!(
                "find {escaped_root} \\( {} \\) -prune -o -print0",
                clauses.join(" -o ")
            )
        };

        let script = format!("{find_expr} | xargs -0 -n {XARGS_BATCH_SIZE} stat -c '%F|%s|%Y|%n'");
        let mut child = Command::new(&self.adb_path)
            .args(["-s", serial.as_str(), "shell", &script])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .spawn()?;

        let mut stdout_pipe = child.stdout.take();
        let mut stderr_pipe = child.stderr.take();
        let stderr_task = tokio::spawn(async move {
            let mut buf = String::new();
            if let Some(ref mut r) = stderr_pipe {
                let _ = r.read_to_string(&mut buf).await;
            }
            buf
        });

        let mut files = Vec::new();
        let mut directories = Vec::new();
        let mut symlink_paths = Vec::new();
        let mut stdout_skips = Vec::new();
        let mut discovered_bytes = 0u64;
        let mut last_emit = std::time::Instant::now();
        let mut line_buf = Vec::<u8>::new();
        let mut chunk = [0u8; 8192];

        if let Some(ref mut out) = stdout_pipe {
            loop {
                let n = tokio::select! {
                    _ = cancel.cancelled() => {
                        let _ = child.kill().await;
                        let _ = child.wait().await;
                        stderr_task.abort();
                        return Err(CoreError::Cancelled);
                    }
                    res = out.read(&mut chunk) => res?,
                };
                if n == 0 {
                    break;
                }
                for &b in &chunk[..n] {
                    if b == b'\n' {
                        let line = String::from_utf8_lossy(&line_buf);
                        parse_single_scan_line(
                            &line,
                            &mut files,
                            &mut directories,
                            &mut symlink_paths,
                            &mut stdout_skips,
                            &mut discovered_bytes,
                        );
                        line_buf.clear();
                    } else if b != b'\r' {
                        line_buf.push(b);
                    }
                }
                if last_emit.elapsed() >= Duration::from_millis(220) {
                    last_emit = std::time::Instant::now();
                    let latest = files
                        .last()
                        .map(|f| f.path.clone())
                        .or_else(|| directories.last().cloned())
                        .unwrap_or_else(|| root.clone());
                    on_progress(files.len() as u64, discovered_bytes, latest);
                }
            }
        }
        if !line_buf.is_empty() {
            let line = String::from_utf8_lossy(&line_buf);
            parse_single_scan_line(
                &line,
                &mut files,
                &mut directories,
                &mut symlink_paths,
                &mut stdout_skips,
                &mut discovered_bytes,
            );
        }

        let _status = tokio::select! {
            _ = cancel.cancelled() => {
                let _ = child.kill().await;
                let _ = child.wait().await;
                stderr_task.abort();
                return Err(CoreError::Cancelled);
            }
            w = child.wait() => w?,
        };
        let stderr = stderr_task.await.unwrap_or_default();

        on_progress(files.len() as u64, discovered_bytes, root.clone());

        let mut skipped = parse_shell_stderr_skips(&stderr);
        skipped.extend(stdout_skips);

        let targets = if symlink_paths.is_empty() {
            BTreeMap::new()
        } else {
            self.read_symlink_targets(serial, &symlink_paths, cancel)
                .await
        };

        let excluded: Vec<ExcludedPath> = symlink_paths
            .into_iter()
            .map(|p| {
                let target = targets.get(&p).cloned();
                ExcludedPath {
                    path: p,
                    reason: ExclusionReason::SymlinkAlias { target },
                }
            })
            .collect();

        Ok(RemoteTreeManifest {
            files,
            directories,
            excluded,
            skipped,
        })
    }

    async fn pull_dir_stream(
        &self,
        serial: &DeviceSerial,
        remote_dir: &RemotePath,
        local_dir: &Path,
        cancel: &CancelToken,
        on_tick: &(dyn Fn(TransferProgressTick) + Send + Sync),
    ) -> CoreResult<PullOutcome> {
        cancel.check()?;
        if let Some(parent) = local_dir.parent() {
            std::fs::create_dir_all(parent)?;
        }

        let mut child = Command::new(&self.adb_path)
            .args([
                "-s",
                serial.as_str(),
                "pull",
                "-a",
                remote_dir.as_str(),
                &local_dir.to_string_lossy(),
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .spawn()?;

        let mut stdout_pipe = child.stdout.take();
        let mut stderr_pipe = child.stderr.take();

        let stderr_task = tokio::spawn(async move {
            let mut buf = String::new();
            if let Some(ref mut r) = stderr_pipe {
                let _ = r.read_to_string(&mut buf).await;
            }
            buf
        });

        let mut stdout_accum = String::new();
        let mut line_buf = Vec::<u8>::new();
        let mut read_buf = [0u8; 4096];
        let mut stdout_eof = stdout_pipe.is_none();
        let mut last_percent: Option<u8> = None;
        let mut last_disk_bytes = 0u64;
        let mut last_disk_files = 0u64;
        let mut last_item = remote_dir.to_string();
        let mut last_activity = Instant::now();
        let mut next_probe_at = Instant::now();
        let mut probe = Some(LocalDirProbe::new(local_dir.to_path_buf()));

        let poll_ms = (self.pull_stall_timeout.as_millis() / 4).clamp(50, 350) as u64;
        let mut ticker = tokio::time::interval(Duration::from_millis(poll_ms));
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        // Consume initial immediate tick so first poll happens after one interval.
        ticker.tick().await;

        while !stdout_eof {
            let read_res = if let Some(ref mut out) = stdout_pipe {
                tokio::select! {
                    _ = cancel.cancelled() => {
                        let _ = child.kill().await;
                        let _ = child.wait().await;
                        stderr_task.abort();
                        return Err(CoreError::Cancelled);
                    }
                    _ = ticker.tick() => {
                        if Instant::now() >= next_probe_at {
                            let mut active_probe = probe
                                .take()
                                .unwrap_or_else(|| LocalDirProbe::new(local_dir.to_path_buf()));
                            let probe_res = tokio::select! {
                                _ = cancel.cancelled() => {
                                    let _ = child.kill().await;
                                    let _ = child.wait().await;
                                    stderr_task.abort();
                                    return Err(CoreError::Cancelled);
                                }
                                res = tokio::task::spawn_blocking(move || {
                                    let snap = active_probe.poll();
                                    (active_probe, snap)
                                }) => res,
                            };
                            if let Ok((returned_probe, snap)) = probe_res {
                                probe = Some(returned_probe);
                                if snap.elapsed >= Duration::from_millis(120) {
                                    next_probe_at = Instant::now() + Duration::from_millis(750);
                                }
                                if snap.progressed {
                                    last_activity = Instant::now();
                                }
                                if snap.bytes != last_disk_bytes || snap.files != last_disk_files {
                                    last_disk_bytes = snap.bytes;
                                    last_disk_files = snap.files;
                                    if let Some(rel) = snap.latest_rel {
                                        last_item = format!("{}/{rel}", remote_dir.as_str());
                                    }
                                    on_tick(TransferProgressTick {
                                        item: last_item.clone(),
                                        percent: last_percent,
                                        bytes_transferred: Some(snap.bytes),
                                        files_transferred: Some(snap.files),
                                    });
                                }
                            }
                        }

                        if last_activity.elapsed() >= self.pull_stall_timeout {
                            let _ = child.kill().await;
                            let _ = child.wait().await;
                            stderr_task.abort();
                            let detail = format!(
                                "ADB pull stalled with no data progress for {}s on {}",
                                self.pull_stall_timeout.as_secs(),
                                remote_dir
                            );
                            return Ok(PullOutcome {
                                succeeded: false,
                                error_output: detail.clone(),
                                skip_reason: Some(SkipReason::IoError { detail }),
                            });
                        }
                        continue;
                    }
                    n = out.read(&mut read_buf) => n?,
                }
            } else {
                0
            };

            if read_res == 0 {
                stdout_eof = true;
            } else {
                last_activity = Instant::now();
                for &b in &read_buf[..read_res] {
                    if b == b'\n' || b == b'\r' {
                        if !line_buf.is_empty() {
                            let line = String::from_utf8_lossy(&line_buf).trim().to_string();
                            line_buf.clear();
                            if !line.is_empty() {
                                let percent = parse_adb_pull_percent(&line);
                                if percent.is_some() {
                                    last_percent = percent;
                                }
                                let item = strip_adb_percent_prefix(&line);
                                last_item = item.clone();
                                on_tick(TransferProgressTick {
                                    item,
                                    percent,
                                    bytes_transferred: if last_disk_bytes > 0 {
                                        Some(last_disk_bytes)
                                    } else {
                                        None
                                    },
                                    files_transferred: if last_disk_files > 0 {
                                        Some(last_disk_files)
                                    } else {
                                        None
                                    },
                                });
                                stdout_accum.push_str(&line);
                                stdout_accum.push('\n');
                            }
                        }
                    } else {
                        line_buf.push(b);
                    }
                }
            }
        }
        if !line_buf.is_empty() {
            let line = String::from_utf8_lossy(&line_buf).trim().to_string();
            if !line.is_empty() {
                stdout_accum.push_str(&line);
                stdout_accum.push('\n');
            }
        }

        let status = tokio::select! {
            _ = cancel.cancelled() => {
                let _ = child.kill().await;
                let _ = child.wait().await;
                stderr_task.abort();
                return Err(CoreError::Cancelled);
            }
            _ = tokio::time::sleep(self.pull_stall_timeout) => {
                let _ = child.kill().await;
                let _ = child.wait().await;
                stderr_task.abort();
                let detail = format!(
                    "ADB pull hung while finalizing after {}s on {}",
                    self.pull_stall_timeout.as_secs(),
                    remote_dir
                );
                return Ok(PullOutcome {
                    succeeded: false,
                    error_output: detail.clone(),
                    skip_reason: Some(SkipReason::IoError { detail }),
                });
            }
            w = child.wait() => w?,
        };

        let stderr_text = stderr_task.await.unwrap_or_default();
        if status.success() {
            Ok(PullOutcome {
                succeeded: true,
                error_output: String::new(),
                skip_reason: None,
            })
        } else {
            let combined = if stderr_text.trim().is_empty() {
                stdout_accum.trim().to_string()
            } else {
                stderr_text.trim().to_string()
            };
            let reason = classify_adb_error(&combined);
            Ok(PullOutcome {
                succeeded: false,
                error_output: combined,
                skip_reason: Some(reason),
            })
        }
    }

    async fn pull_file(
        &self,
        serial: &DeviceSerial,
        remote_file: &RemotePath,
        local_file: &Path,
        cancel: &CancelToken,
    ) -> CoreResult<PullOutcome> {
        cancel.check()?;
        if let Some(parent) = local_file.parent() {
            std::fs::create_dir_all(parent)?;
        }

        let mut child = Command::new(&self.adb_path)
            .args([
                "-s",
                serial.as_str(),
                "pull",
                "-a",
                remote_file.as_str(),
                &local_file.to_string_lossy(),
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .map_err(|err| CoreError::AdbCommandFailed {
                command: "adb pull".to_string(),
                exit_code: None,
                stderr: err.to_string(),
            })?;

        let mut stdout_pipe = child.stdout.take();
        let mut stderr_pipe = child.stderr.take();
        let stderr_task = tokio::spawn(async move {
            let mut buf = String::new();
            if let Some(ref mut r) = stderr_pipe {
                let _ = r.read_to_string(&mut buf).await;
            }
            buf
        });

        let mut stdout_accum = Vec::<u8>::new();
        let mut read_buf = [0u8; 4096];
        let mut stdout_eof = stdout_pipe.is_none();
        let mut last_activity = Instant::now();
        let mut last_size = std::fs::metadata(local_file).map(|m| m.len()).unwrap_or(0);
        let mut last_mtime = std::fs::metadata(local_file)
            .ok()
            .and_then(|m| m.modified().ok());

        let poll_ms = (self.pull_stall_timeout.as_millis() / 4).clamp(50, 500) as u64;
        let mut ticker = tokio::time::interval(Duration::from_millis(poll_ms));
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        ticker.tick().await;

        while !stdout_eof {
            let read_res = if let Some(ref mut out) = stdout_pipe {
                tokio::select! {
                    _ = cancel.cancelled() => {
                        let _ = child.kill().await;
                        let _ = child.wait().await;
                        stderr_task.abort();
                        return Err(CoreError::Cancelled);
                    }
                    _ = ticker.tick() => {
                        if let Ok(meta) = std::fs::metadata(local_file) {
                            let len = meta.len();
                            let mtime = meta.modified().ok();
                            if len != last_size || (mtime.is_some() && mtime != last_mtime) {
                                last_size = len;
                                last_mtime = mtime;
                                last_activity = Instant::now();
                            }
                        }
                        if last_activity.elapsed() >= self.pull_stall_timeout {
                            let _ = child.kill().await;
                            let _ = child.wait().await;
                            stderr_task.abort();
                            let detail = format!(
                                "ADB pull stalled with no data progress for {}s on {}",
                                self.pull_stall_timeout.as_secs(),
                                remote_file
                            );
                            return Ok(PullOutcome {
                                succeeded: false,
                                error_output: detail.clone(),
                                skip_reason: Some(SkipReason::IoError { detail }),
                            });
                        }
                        continue;
                    }
                    n = out.read(&mut read_buf) => n?,
                }
            } else {
                0
            };

            if read_res == 0 {
                stdout_eof = true;
            } else {
                last_activity = Instant::now();
                stdout_accum.extend_from_slice(&read_buf[..read_res]);
            }
        }

        let status = tokio::select! {
            _ = cancel.cancelled() => {
                let _ = child.kill().await;
                let _ = child.wait().await;
                stderr_task.abort();
                return Err(CoreError::Cancelled);
            }
            _ = tokio::time::sleep(self.pull_stall_timeout) => {
                let _ = child.kill().await;
                let _ = child.wait().await;
                stderr_task.abort();
                let detail = format!(
                    "ADB pull hung while finalizing after {}s on {}",
                    self.pull_stall_timeout.as_secs(),
                    remote_file
                );
                return Ok(PullOutcome {
                    succeeded: false,
                    error_output: detail.clone(),
                    skip_reason: Some(SkipReason::IoError { detail }),
                });
            }
            w = child.wait() => w?,
        };

        let stderr_text = stderr_task.await.unwrap_or_default();
        if status.success() {
            Ok(PullOutcome {
                succeeded: true,
                error_output: String::new(),
                skip_reason: None,
            })
        } else {
            let stdout = String::from_utf8_lossy(&stdout_accum).trim().to_string();
            let stderr = stderr_text.trim().to_string();
            let combined = if stderr.is_empty() { stdout } else { stderr };
            let reason = classify_adb_error(&combined);
            Ok(PullOutcome {
                succeeded: false,
                error_output: combined,
                skip_reason: Some(reason),
            })
        }
    }

    async fn push_path(
        &self,
        serial: &DeviceSerial,
        local_path: &Path,
        remote_dest: &RemotePath,
        cancel: &CancelToken,
    ) -> CoreResult<()> {
        self.push_path_with_progress(serial, local_path, remote_dest, cancel, &|_| {})
            .await
    }

    async fn push_path_with_progress(
        &self,
        serial: &DeviceSerial,
        local_path: &Path,
        remote_dest: &RemotePath,
        cancel: &CancelToken,
        on_tick: &(dyn Fn(TransferProgressTick) + Send + Sync),
    ) -> CoreResult<()> {
        cancel.check()?;
        let mut child = Command::new(&self.adb_path)
            .args([
                "-s",
                serial.as_str(),
                "push",
                &local_path.to_string_lossy(),
                remote_dest.as_str(),
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .spawn()?;

        let mut stdout_pipe = child.stdout.take();
        let mut stderr_pipe = child.stderr.take();
        let stderr_task = tokio::spawn(async move {
            let mut buf = String::new();
            if let Some(ref mut r) = stderr_pipe {
                let _ = r.read_to_string(&mut buf).await;
            }
            buf
        });

        let mut line_buf = Vec::<u8>::new();
        let mut chunk = [0u8; 4096];
        if let Some(ref mut out) = stdout_pipe {
            loop {
                let n = tokio::select! {
                    _ = cancel.cancelled() => {
                        let _ = child.kill().await;
                        let _ = child.wait().await;
                        stderr_task.abort();
                        return Err(CoreError::Cancelled);
                    }
                    res = out.read(&mut chunk) => res?,
                };
                if n == 0 {
                    break;
                }
                for &b in &chunk[..n] {
                    if b == b'\n' || b == b'\r' {
                        if !line_buf.is_empty() {
                            let line = String::from_utf8_lossy(&line_buf).trim().to_string();
                            line_buf.clear();
                            if !line.is_empty() {
                                let percent = parse_adb_pull_percent(&line);
                                let item = strip_adb_percent_prefix(&line);
                                on_tick(TransferProgressTick {
                                    item,
                                    percent,
                                    bytes_transferred: None,
                                    files_transferred: None,
                                });
                            }
                        }
                    } else {
                        line_buf.push(b);
                    }
                }
            }
        }

        let status = tokio::select! {
            _ = cancel.cancelled() => {
                let _ = child.kill().await;
                let _ = child.wait().await;
                stderr_task.abort();
                return Err(CoreError::Cancelled);
            }
            w = child.wait() => w?,
        };
        let stderr = stderr_task.await.unwrap_or_default();
        if !status.success() {
            return Err(CoreError::AdbCommandFailed {
                command: "adb push".to_string(),
                exit_code: status.code(),
                stderr: stderr.trim().to_string(),
            });
        }
        Ok(())
    }

    async fn mkdir(
        &self,
        serial: &DeviceSerial,
        remote_dir: &RemotePath,
        cancel: &CancelToken,
    ) -> CoreResult<()> {
        let script = format!("mkdir -p {}", shell_escape(remote_dir.as_str()));
        let res = self.run_shell(serial, &script, cancel).await?;
        if !res.success {
            let stderr = String::from_utf8_lossy(&res.stderr).trim().to_string();
            if stderr.to_lowercase().contains("permission denied") {
                return Err(CoreError::PermissionDenied {
                    path: remote_dir.to_string(),
                    detail: stderr,
                });
            }
            return Err(CoreError::AdbCommandFailed {
                command: "adb shell mkdir -p".to_string(),
                exit_code: res.exit_code,
                stderr,
            });
        }
        Ok(())
    }

    async fn rename(
        &self,
        serial: &DeviceSerial,
        from: &RemotePath,
        to: &RemotePath,
        cancel: &CancelToken,
    ) -> CoreResult<()> {
        let script = format!(
            "mv {} {}",
            shell_escape(from.as_str()),
            shell_escape(to.as_str())
        );
        let res = self.run_shell(serial, &script, cancel).await?;
        if !res.success {
            let stderr = String::from_utf8_lossy(&res.stderr).trim().to_string();
            if stderr.to_lowercase().contains("permission denied") {
                return Err(CoreError::PermissionDenied {
                    path: from.to_string(),
                    detail: stderr,
                });
            }
            return Err(CoreError::AdbCommandFailed {
                command: "adb shell mv".to_string(),
                exit_code: res.exit_code,
                stderr,
            });
        }
        Ok(())
    }

    async fn remove(
        &self,
        serial: &DeviceSerial,
        target: &RemotePath,
        cancel: &CancelToken,
    ) -> CoreResult<()> {
        if target.is_root() {
            return Err(CoreError::InvalidArgument {
                detail: "refusing to remove filesystem root '/'".to_string(),
            });
        }
        let script = format!("rm -rf {}", shell_escape(target.as_str()));
        let res = self.run_shell(serial, &script, cancel).await?;
        if !res.success {
            let stderr = String::from_utf8_lossy(&res.stderr).trim().to_string();
            if stderr.to_lowercase().contains("permission denied") {
                return Err(CoreError::PermissionDenied {
                    path: target.to_string(),
                    detail: stderr,
                });
            }
            return Err(CoreError::AdbCommandFailed {
                command: "adb shell rm -rf".to_string(),
                exit_code: res.exit_code,
                stderr,
            });
        }
        Ok(())
    }

    async fn compute_checksums(
        &self,
        serial: &DeviceSerial,
        paths: &[RemotePath],
        algorithm: ChecksumAlgorithm,
        cancel: &CancelToken,
    ) -> CoreResult<BTreeMap<RemotePath, String>> {
        let mut digests = BTreeMap::new();
        let cmd = algorithm.remote_command();

        for chunk in paths.chunks(64) {
            cancel.check()?;
            let escaped: Vec<String> = chunk.iter().map(|p| shell_escape(p.as_str())).collect();
            let script = format!("{cmd} {} 2>/dev/null", escaped.join(" "));
            let res = self.run_shell(serial, &script, cancel).await?;
            let text = String::from_utf8_lossy(&res.stdout);
            for line in text.lines() {
                // Standard sha256sum / md5sum output: `<hex>  <path>` (two spaces or space+asterisk).
                if let Some((hex_part, rest)) = line.split_once(char::is_whitespace) {
                    let path_raw = rest.trim_start_matches([' ', '*']);
                    if !hex_part.is_empty() && path_raw.starts_with('/') {
                        if let Ok(path) = RemotePath::parse(path_raw) {
                            digests.insert(path, hex_part.to_lowercase());
                        }
                    }
                }
            }
        }

        Ok(digests)
    }

    async fn list_third_party_apps(
        &self,
        serial: &DeviceSerial,
        cancel: &CancelToken,
    ) -> CoreResult<Vec<InstalledApp>> {
        let res = self
            .run_shell(serial, "pm list packages -3", cancel)
            .await?;
        if !res.success {
            return Err(CoreError::AdbCommandFailed {
                command: "adb shell pm list packages -3".to_string(),
                exit_code: res.exit_code,
                stderr: String::from_utf8_lossy(&res.stderr).trim().to_string(),
            });
        }

        let mut packages: Vec<String> = String::from_utf8_lossy(&res.stdout)
            .lines()
            .filter_map(|line| line.trim().strip_prefix("package:"))
            .map(str::trim)
            .filter(|p| !p.is_empty())
            .map(ToString::to_string)
            .collect();
        packages.sort();

        let mut apps = Vec::with_capacity(packages.len());
        for pkg in packages {
            cancel.check()?;
            let path_res = self
                .run_shell(serial, &format!("pm path {}", shell_escape(&pkg)), cancel)
                .await?;
            let apk_paths: Vec<RemotePath> = String::from_utf8_lossy(&path_res.stdout)
                .lines()
                .filter_map(|line| line.trim().strip_prefix("package:"))
                .filter_map(|raw| RemotePath::parse(raw.trim()).ok())
                .collect();

            apps.push(InstalledApp {
                package_name: pkg,
                apk_paths,
                version_name: None,
                version_code: None,
            });
        }

        Ok(apps)
    }

    async fn read_file_bytes(
        &self,
        serial: &DeviceSerial,
        remote_file: &RemotePath,
        max_bytes: u64,
        cancel: &CancelToken,
    ) -> CoreResult<Vec<u8>> {
        cancel.check()?;
        let tmp_dir = tempfile::tempdir()?;
        let local_tmp = tmp_dir.path().join("preview.bin");
        let outcome = self
            .pull_file(serial, remote_file, &local_tmp, cancel)
            .await?;
        if !outcome.succeeded {
            return match outcome.skip_reason {
                Some(SkipReason::PermissionDenied) => Err(CoreError::PermissionDenied {
                    path: remote_file.to_string(),
                    detail: outcome.error_output,
                }),
                _ => Err(CoreError::AdbCommandFailed {
                    command: "adb pull (preview)".to_string(),
                    exit_code: None,
                    stderr: outcome.error_output,
                }),
            };
        }
        let mut bytes = std::fs::read(&local_tmp)?;
        if bytes.len() as u64 > max_bytes {
            bytes.truncate(max_bytes as usize);
        }
        Ok(bytes)
    }
}

fn parse_single_scan_line(
    line: &str,
    files: &mut Vec<RemoteFileEntry>,
    dirs: &mut Vec<RemotePath>,
    symlinks: &mut Vec<RemotePath>,
    skips: &mut Vec<SkippedEntry>,
    discovered_bytes: &mut u64,
) {
    let mut parts = line.splitn(4, '|');
    if let (Some(kind_raw), Some(size_raw), Some(mtime_raw), Some(path_raw)) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    {
        if let (Ok(size_bytes), Ok(mtime_secs), Ok(path)) = (
            size_raw.trim().parse::<u64>(),
            mtime_raw.trim().parse::<i64>(),
            RemotePath::parse(path_raw),
        ) {
            let kind_lower = kind_raw.trim().to_lowercase();
            if kind_lower.starts_with("regular") {
                *discovered_bytes = discovered_bytes.saturating_add(size_bytes);
                files.push(RemoteFileEntry {
                    path,
                    size_bytes,
                    mtime_secs,
                });
            } else if kind_lower == "directory" {
                dirs.push(path);
            } else if kind_lower.contains("symbolic link") {
                symlinks.push(path);
            }
            return;
        }
    }
    skips.extend(parse_shell_stderr_skips(line));
}

fn parse_adb_pull_percent(line: &str) -> Option<u8> {
    let start = line.find('[')?;
    let end = line[start + 1..].find('%')?;
    line[start + 1..start + 1 + end].trim().parse::<u8>().ok()
}

fn strip_adb_percent_prefix(line: &str) -> String {
    if let Some(close) = line.find(']') {
        let rest = line[close + 1..].trim();
        if !rest.is_empty() {
            return rest.to_string();
        }
    }
    line.to_string()
}

struct CachedDirEntry {
    dir_mtime: Option<SystemTime>,
    direct_files: u64,
    direct_bytes: u64,
    subdirs: Vec<(PathBuf, Option<SystemTime>)>,
    newest_file: Option<(PathBuf, SystemTime)>,
    last_scanned: Instant,
}

struct ProbeSnapshot {
    bytes: u64,
    files: u64,
    latest_rel: Option<String>,
    progressed: bool,
    elapsed: Duration,
}

/// Stateful incremental disk-write probe for a running `adb pull` directory stream.
///
/// Caches untouched finished subdirectories by `mtime`, checks the currently growing file in O(1),
/// and traverses the most recently modified subdirectories first so live byte progress and stall
/// detection remain accurate even across 10,000+ file directory trees.
struct LocalDirProbe {
    root: PathBuf,
    dir_cache: HashMap<PathBuf, CachedDirEntry>,
    active_file: Option<PathBuf>,
    active_file_len: u64,
    active_file_mtime: Option<SystemTime>,
    active_dir: Option<PathBuf>,
    last_bytes: u64,
    last_files: u64,
    last_newest_mtime: SystemTime,
    last_newest_rel: Option<String>,
}

impl LocalDirProbe {
    fn new(root: PathBuf) -> Self {
        Self {
            root,
            dir_cache: HashMap::new(),
            active_file: None,
            active_file_len: 0,
            active_file_mtime: None,
            active_dir: None,
            last_bytes: 0,
            last_files: 0,
            last_newest_mtime: SystemTime::UNIX_EPOCH,
            last_newest_rel: None,
        }
    }

    fn poll(&mut self) -> ProbeSnapshot {
        let start = Instant::now();
        if !self.root.exists() {
            return ProbeSnapshot {
                bytes: self.last_bytes,
                files: self.last_files,
                latest_rel: self.last_newest_rel.clone(),
                progressed: false,
                elapsed: start.elapsed(),
            };
        }
        if self.root.is_file() {
            let meta = std::fs::metadata(&self.root).ok();
            let bytes = meta.as_ref().map(|m| m.len()).unwrap_or(0);
            let mtime = meta.and_then(|m| m.modified().ok());
            let progressed =
                bytes != self.last_bytes || (mtime.is_some() && mtime != self.active_file_mtime);
            self.last_bytes = bytes;
            self.last_files = 1;
            self.active_file_mtime = mtime;
            let name = self
                .root
                .file_name()
                .map(|n| n.to_string_lossy().to_string());
            self.last_newest_rel = name.clone();
            return ProbeSnapshot {
                bytes,
                files: 1,
                latest_rel: name,
                progressed,
                elapsed: start.elapsed(),
            };
        }

        // O(1) fast check on the active file being appended to (e.g. multi-GB video stream).
        let mut active_delta_bytes = 0u64;
        let mut active_progressed = false;
        if let Some(ref af) = self.active_file {
            if let Ok(meta) = std::fs::metadata(af) {
                if meta.is_file() {
                    let len = meta.len();
                    let mtime = meta.modified().ok();
                    if len > self.active_file_len {
                        active_delta_bytes = len - self.active_file_len;
                        self.active_file_len = len;
                        active_progressed = true;
                    } else if len != self.active_file_len {
                        self.active_file_len = len;
                        active_progressed = true;
                    }
                    if mtime.is_some() && mtime != self.active_file_mtime {
                        self.active_file_mtime = mtime;
                        active_progressed = true;
                    }
                }
            }
        }

        let now_cap = SystemTime::now() + Duration::from_secs(60);
        let deadline = start + Duration::from_millis(200);
        let mut stack = vec![self.root.clone()];
        let mut total_bytes = 0u64;
        let mut total_files = 0u64;
        let mut newest_mtime = SystemTime::UNIX_EPOCH;
        let mut newest_file_path: Option<PathBuf> = None;
        let mut completed_full_walk = true;

        while let Some(dir) = stack.pop() {
            if Instant::now() >= deadline {
                completed_full_walk = false;
                break;
            }
            let dir_mtime = std::fs::metadata(&dir).ok().and_then(|m| m.modified().ok());
            let is_active_dir = self.active_dir.as_ref() == Some(&dir);
            let cache_valid = !is_active_dir
                && self.dir_cache.get(&dir).is_some_and(|cached| {
                    cached.dir_mtime == dir_mtime
                        && cached.last_scanned.elapsed() < Duration::from_secs(3)
                });

            if cache_valid {
                let cached = &self.dir_cache[&dir];
                total_files = total_files.saturating_add(cached.direct_files);
                total_bytes = total_bytes.saturating_add(cached.direct_bytes);
                if let Some((ref fpath, fmtime)) = cached.newest_file {
                    if fmtime >= newest_mtime {
                        newest_mtime = fmtime;
                        newest_file_path = Some(fpath.clone());
                    }
                }
                for (sub, _) in &cached.subdirs {
                    stack.push(sub.clone());
                }
                continue;
            }

            let Ok(read) = std::fs::read_dir(&dir) else {
                continue;
            };
            let mut direct_files = 0u64;
            let mut direct_bytes = 0u64;
            let mut subdirs: Vec<(PathBuf, Option<SystemTime>)> = Vec::new();
            let mut local_newest: Option<(PathBuf, SystemTime)> = None;

            for entry in read.flatten() {
                let Ok(meta) = entry.metadata() else {
                    continue;
                };
                let path = entry.path();
                if meta.is_dir() {
                    subdirs.push((path, meta.modified().ok()));
                } else if meta.is_file() {
                    direct_files += 1;
                    direct_bytes = direct_bytes.saturating_add(meta.len());
                    if let Ok(mtime) = meta.modified() {
                        // Guard against future clock-skew mtimes overshadowing active writes.
                        let effective = if mtime <= now_cap {
                            mtime
                        } else {
                            SystemTime::UNIX_EPOCH
                        };
                        if local_newest
                            .as_ref()
                            .is_none_or(|(_, prev)| effective >= *prev)
                        {
                            local_newest = Some((path.clone(), effective));
                        }
                        if effective >= newest_mtime {
                            newest_mtime = effective;
                            newest_file_path = Some(path);
                        }
                    }
                }
            }

            // Sort ascending by mtime so LIFO `stack.pop()` visits the newest-modified subdir first.
            subdirs.sort_by_key(|(_, mt)| {
                mt.filter(|&t| t <= now_cap)
                    .unwrap_or(SystemTime::UNIX_EPOCH)
            });
            for (sub, _) in &subdirs {
                stack.push(sub.clone());
            }

            total_files = total_files.saturating_add(direct_files);
            total_bytes = total_bytes.saturating_add(direct_bytes);
            self.dir_cache.insert(
                dir,
                CachedDirEntry {
                    dir_mtime,
                    direct_files,
                    direct_bytes,
                    subdirs,
                    newest_file: local_newest,
                    last_scanned: Instant::now(),
                },
            );
        }

        if let Some(ref nf) = newest_file_path {
            if self.active_file.as_ref() != Some(nf) {
                self.active_file = Some(nf.clone());
                self.active_dir = nf.parent().map(Path::to_path_buf);
                if let Ok(meta) = std::fs::metadata(nf) {
                    self.active_file_len = meta.len();
                    self.active_file_mtime = meta.modified().ok();
                }
            }
            if let Ok(rel) = nf.strip_prefix(&self.root) {
                self.last_newest_rel = Some(rel.to_string_lossy().to_string());
            }
        }

        let reported_bytes = if completed_full_walk {
            total_bytes.max(self.last_bytes)
        } else {
            total_bytes.max(self.last_bytes.saturating_add(active_delta_bytes))
        };
        let reported_files = total_files.max(self.last_files);

        let mtime_advanced = newest_mtime > self.last_newest_mtime;
        if mtime_advanced {
            self.last_newest_mtime = newest_mtime;
        }

        let progressed = active_progressed
            || reported_bytes > self.last_bytes
            || reported_files > self.last_files
            || mtime_advanced;

        self.last_bytes = reported_bytes;
        self.last_files = reported_files;

        ProbeSnapshot {
            bytes: reported_bytes,
            files: reported_files,
            latest_rel: self.last_newest_rel.clone(),
            progressed,
            elapsed: start.elapsed(),
        }
    }
}
