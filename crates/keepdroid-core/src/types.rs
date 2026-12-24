//! Core domain types and branded primitives shared across CLI and Desktop.

use std::collections::BTreeMap;
use std::fmt;
use std::path::PathBuf;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use unicode_normalization::UnicodeNormalization;

use crate::error::{CoreError, CoreResult};
use crate::i18n::Locale;

/// Reserved metadata directory placed inside a backup root for app lists, APKs,
/// and lossless case-collision mappings.
pub const META_DIR_NAME: &str = "_keepdroid_meta";

/// Reserved quarantine directory placed inside a backup root for mirror mode.
pub const REMOVED_DIR_NAME: &str = "_keepdroid_removed";

/// File name inside [`META_DIR_NAME`] storing case-collision path mappings.
pub const CASE_COLLISIONS_FILE: &str = "case-collisions.json";

/// File name inside [`META_DIR_NAME`] storing third-party package metadata.
pub const INSTALLED_APPS_FILE: &str = "installed-apps.json";

/// Validated ADB device serial (USB serial, emulator ID, or wireless `host:port`).
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct DeviceSerial(String);

impl DeviceSerial {
    /// Parses and validates a device serial at a system boundary.
    pub fn parse(raw: impl Into<String>) -> CoreResult<Self> {
        let input = raw.into();
        let trimmed = input.trim();
        if trimmed.is_empty() {
            return Err(CoreError::InvalidDeviceSerial {
                input,
                reason: "serial cannot be empty".to_string(),
            });
        }
        if trimmed.chars().any(char::is_whitespace) || trimmed.contains('\0') {
            return Err(CoreError::InvalidDeviceSerial {
                input,
                reason: "serial cannot contain whitespace or NUL characters".to_string(),
            });
        }
        Ok(Self(trimmed.to_string()))
    }

    /// Returns the validated serial string.
    pub fn as_str(&self) -> &str {
        &self.0
    }

    /// Infers whether this serial represents a wireless TCP/IP connection.
    pub fn connection_kind(&self) -> DeviceConnectionKind {
        if self.0.starts_with("emulator-") {
            DeviceConnectionKind::Emulator
        } else if self.0.contains(':') || self.0.contains("._adb-tls-connect._tcp") {
            DeviceConnectionKind::WirelessTcp
        } else {
            DeviceConnectionKind::Usb
        }
    }
}

impl fmt::Display for DeviceSerial {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

/// Validated absolute POSIX path on an Android device.
///
/// Separate from host [`PathBuf`] so Android paths and host filesystem paths
/// cannot be swapped by mistake.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct RemotePath(String);

impl RemotePath {
    /// Parses and normalizes an absolute POSIX path on Android.
    pub fn parse(raw: impl AsRef<str>) -> CoreResult<Self> {
        let input = raw.as_ref();
        if input.is_empty() || !input.starts_with('/') {
            return Err(CoreError::InvalidRemotePath {
                input: input.to_string(),
                reason: "remote path must start with '/'".to_string(),
            });
        }
        if input.contains('\0') {
            return Err(CoreError::InvalidRemotePath {
                input: input.to_string(),
                reason: "remote path cannot contain NUL bytes".to_string(),
            });
        }

        let mut parts: Vec<&str> = Vec::new();
        for segment in input.split('/') {
            if segment.is_empty() || segment == "." {
                continue;
            }
            if segment == ".." {
                parts.pop();
            } else {
                parts.push(segment);
            }
        }

        if parts.is_empty() {
            Ok(Self("/".to_string()))
        } else {
            Ok(Self(format!("/{}", parts.join("/"))))
        }
    }

    /// Returns the root path `/`.
    pub fn root() -> Self {
        Self("/".to_string())
    }

    /// Returns the normalized POSIX string representation.
    pub fn as_str(&self) -> &str {
        &self.0
    }

    /// Returns `true` if this path is the filesystem root `/`.
    pub fn is_root(&self) -> bool {
        self.0 == "/"
    }

    /// Joins a single relative segment or relative POSIX sub-path onto this path.
    pub fn join(&self, child: &str) -> CoreResult<Self> {
        let trimmed = child.trim_start_matches('/');
        if trimmed.is_empty() {
            return Ok(self.clone());
        }
        if self.is_root() {
            Self::parse(format!("/{trimmed}"))
        } else {
            Self::parse(format!("{}/{trimmed}", self.0))
        }
    }

    /// Returns the parent directory, or `None` for `/`.
    pub fn parent(&self) -> Option<Self> {
        if self.is_root() {
            return None;
        }
        match self.0.rsplit_once('/') {
            Some(("", _)) => Some(Self::root()),
            Some((prefix, _)) => Some(Self(prefix.to_string())),
            None => None,
        }
    }

    /// Returns the final path component, or `"/"` for the root.
    pub fn file_name(&self) -> &str {
        if self.is_root() {
            return "/";
        }
        self.0.rsplit('/').next().unwrap_or(&self.0)
    }

    /// Returns `true` if `self` is equal to `prefix` or nested under `prefix`.
    pub fn starts_with_path(&self, prefix: &RemotePath) -> bool {
        if prefix.is_root() {
            return true;
        }
        self.0 == prefix.0
            || self
                .0
                .strip_prefix(&prefix.0)
                .is_some_and(|rest| rest.starts_with('/'))
    }

    /// Strips the leading `/` so the remote path maps cleanly under a host backup root.
    pub fn strip_leading_slash(&self) -> &str {
        self.0.trim_start_matches('/')
    }

    /// Converts this remote path into an NFC-normalized relative key for diff and verification maps.
    pub fn to_normalized_rel(&self) -> NormalizedRelPath {
        NormalizedRelPath::from_raw(self.strip_leading_slash())
    }
}

impl fmt::Display for RemotePath {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

/// Unicode NFC-normalized relative POSIX path used as the canonical comparison key.
///
/// macOS APFS can return NFD-decomposed filenames for characters that Android
/// stores in NFC. Normalizing both sides at the boundary prevents false missing/extra mismatches.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct NormalizedRelPath(String);

impl NormalizedRelPath {
    /// Normalizes a relative path into forward-slash Unicode NFC form.
    pub fn from_raw(raw: &str) -> Self {
        let normalized = raw
            .replace('\\', "/")
            .trim_start_matches('/')
            .nfc()
            .collect::<String>();
        Self(normalized)
    }

    /// Returns the NFC-normalized relative path string.
    pub fn as_str(&self) -> &str {
        &self.0
    }

    /// Returns the lowercased Unicode key used to detect case-insensitive collisions.
    pub fn case_folded_key(&self) -> String {
        self.0.to_lowercase()
    }
}

impl fmt::Display for NormalizedRelPath {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

/// Unique, filesystem-safe identifier for a backup or verification run.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct RunId(String);

impl RunId {
    /// Generates a sortable timestamp-prefixed run identifier.
    pub fn generate() -> Self {
        let ts = Utc::now().format("%Y%m%d-%H%M%S");
        let short = &uuid::Uuid::new_v4().simple().to_string()[..6];
        Self(format!("{ts}-{short}"))
    }

    /// Validates an existing run identifier from disk or CLI input.
    pub fn parse(raw: impl Into<String>) -> CoreResult<Self> {
        let input = raw.into();
        if input.is_empty()
            || input.contains('/')
            || input.contains('\\')
            || input.contains("..")
            || !input
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        {
            return Err(CoreError::InvalidArgument {
                detail: format!("invalid run id: `{input}`"),
            });
        }
        Ok(Self(input))
    }

    /// Returns the underlying run ID string.
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl fmt::Display for RunId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

/// How an Android device is connected to ADB.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DeviceConnectionKind {
    /// Wired USB connection.
    Usb,
    /// Wireless ADB TCP/IP connection (`adb pair` / `adb connect`).
    WirelessTcp,
    /// Local Android emulator instance.
    Emulator,
}

/// Device readiness reported by `adb devices -l`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DeviceState {
    /// Ready for shell and transfer commands.
    Online,
    /// Waiting for RSA debugging confirmation on the Android screen.
    Unauthorized,
    /// Detected by ADB daemon but currently unreachable.
    Offline,
    /// Booted into recovery mode.
    Recovery,
    /// Any other ADB transport state.
    Other(String),
}

/// Connected Android device metadata.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DeviceInfo {
    /// Device serial or wireless endpoint.
    pub serial: DeviceSerial,
    /// Connection state.
    pub state: DeviceState,
    /// Physical or network transport type.
    pub connection: DeviceConnectionKind,
    /// Marketing or hardware model name when available.
    pub model: Option<String>,
    /// Build product name when available.
    pub product: Option<String>,
    /// Hardware device code name when available.
    pub device: Option<String>,
    /// Android OS release string (e.g., `"15"`), populated for online devices.
    pub android_version: Option<String>,
    /// ADB transport identifier when reported.
    pub transport_id: Option<String>,
}

/// Category of a discovered storage root on Android.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StorageRootKind {
    /// Primary internal shared storage (`/storage/emulated/0`).
    PrimaryEmulated,
    /// Secondary user, work profile, or vendor dual-app profile (e.g. `/storage/emulated/999`).
    SecondaryUserEmulated,
    /// External SD card or USB OTG storage (`/storage/<UUID>`).
    ExternalRemovable,
    /// Full Android root filesystem (`/`).
    RootFilesystem,
    /// Explicit user-selected directory.
    CustomDirectory,
}

/// Storage root entry discovered on the connected device.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct StorageRoot {
    /// Canonical remote path of this root.
    pub path: RemotePath,
    /// Root classification.
    pub kind: StorageRootKind,
    /// Human-readable label (e.g. `"emulated/0"` or external volume UUID).
    pub label: String,
    /// Total regular file count discovered under this root.
    pub file_count: u64,
    /// Total bytes across discovered regular files under this root.
    pub total_bytes: u64,
    /// Whether this root was readable by ADB shell.
    pub readable: bool,
}

/// Requested scan or backup scope on the Android device.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ScanScope {
    /// Quick preset covering all discovered user storage volumes under `/storage`.
    AllUserStorage,
    /// Best-effort full-root scan starting from `/`, guarding virtual FS and duplicate mounts.
    FullRoot,
    /// Explicit remote directories chosen by the user.
    CustomPaths {
        /// One or more absolute remote directories to include.
        paths: Vec<RemotePath>,
    },
}

/// Explicit, logged reason why a path was intentionally excluded from traversal.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ExclusionReason {
    /// Virtual kernel pseudo-filesystem (e.g., `proc`, `sysfs`, `devtmpfs`) that hangs or streams infinitely.
    VirtualKernelFs {
        /// Mounted filesystem type reported by `/proc/self/mountinfo` or well-known guard.
        fstype: String,
    },
    /// Duplicate bind mount or FUSE view pointing to already-covered storage.
    DuplicateMount {
        /// Canonical path kept in the scan instead of this alias.
        canonical: RemotePath,
    },
    /// Symbolic link recorded rather than traversed to prevent loops and duplication.
    SymlinkAlias {
        /// Link target string returned by the device, if readable.
        target: Option<String>,
    },
}

/// Record of an explicitly excluded path for audit transparency.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExcludedPath {
    /// Remote path that was excluded.
    pub path: RemotePath,
    /// Structured reason for the exclusion.
    pub reason: ExclusionReason,
}

/// Explicit reason why a readable-intent path was skipped during scan or transfer.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SkipReason {
    /// Android DAC/SELinux or locked app cache denied access.
    PermissionDenied,
    /// File disappeared between scan and transfer.
    DisappearedDuringTransfer,
    /// Host filesystem rejected the filename.
    HostFilenameUnsupported {
        /// Host error detail.
        detail: String,
    },
    /// Uncategorized I/O or ADB transfer error on this specific entry.
    IoError {
        /// Underlying failure message.
        detail: String,
    },
}

/// Record of an unreadable or failed path skipped gracefully without aborting.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SkippedEntry {
    /// Remote path that could not be read or copied.
    pub path: RemotePath,
    /// Structured skip reason.
    pub reason: SkipReason,
    /// Raw stderr/error snippet when available.
    pub detail: Option<String>,
}

/// Returns `true` when `raw` points to a user-storage volume or a file/folder inside one
/// (e.g., `/storage/emulated/0/...`, `/storage/emulated/999/...`, `/storage/<UUID>/...`).
///
/// Wrapper directories such as `/storage`, `/storage/emulated`, and `/storage/self` are NOT
/// user-storage content paths because Android 11+ intentionally marks `/storage/emulated`
/// execute-only (`--x`) for non-root shells.
pub fn is_user_storage_content_path(raw: &str) -> bool {
    let p = raw.trim_end_matches('/');
    let Some(rest) = p.strip_prefix("/storage/") else {
        return false;
    };
    !(rest.is_empty() || rest == "emulated" || rest == "self" || rest.starts_with("self/"))
}

/// Returns `true` when `raw` resides inside an Android app external data or OBB directory
/// (`/storage/emulated/<user>/Android/data/...`, `.../Android/obb/...`, or
/// `/storage/<UUID>/Android/data/...`).
///
/// Apps on non-root Android frequently create private `0600`/`0700` or app-group-only files
/// (such as widget caches and MMKV stores) inside `Android/data` that the kernel denies to ADB.
pub fn is_android_app_data_path(raw: &str) -> bool {
    let p = raw.trim_end_matches('/');
    let Some(rest) = p.strip_prefix("/storage/") else {
        return false;
    };
    let after_root = if let Some(after_emulated) = rest.strip_prefix("emulated/") {
        let Some((_, tail)) = after_emulated.split_once('/') else {
            return false;
        };
        tail
    } else if rest.starts_with("self/") || rest == "self" || rest == "emulated" {
        return false;
    } else {
        let Some((_, tail)) = rest.split_once('/') else {
            return false;
        };
        tail
    };
    after_root == "Android/data"
        || after_root.starts_with("Android/data/")
        || after_root == "Android/obb"
        || after_root.starts_with("Android/obb/")
}

impl SkippedEntry {
    /// Returns `true` when this skip is an expected non-root Android system permission boundary
    /// outside user storage (such as `/data`, `/cache`, `/apex`, `/system/bin/*`, or the
    /// execute-only `/storage/emulated` wrapper).
    ///
    /// Used to separate system-area skips (`预期跳过`) from user-storage restricted skips (`受限跳过`)
    /// in audit views and filter pills.
    pub fn is_expected_system_skip(&self) -> bool {
        matches!(self.reason, SkipReason::PermissionDenied)
            && !is_user_storage_content_path(self.path.as_str())
    }

    /// Returns `true` when this skip is an expected non-root kernel/app permission boundary
    /// (either outside user storage OR an app-private `PermissionDenied` inside `Android/data`
    /// or `Android/obb`). These are surfaced transparently in the skip ledger without downgrading
    /// an otherwise clean backup from green (`Completed` / `Passed`) to amber warning.
    pub fn is_expected_non_root_boundary(&self) -> bool {
        matches!(self.reason, SkipReason::PermissionDenied)
            && (!is_user_storage_content_path(self.path.as_str())
                || is_android_app_data_path(self.path.as_str()))
    }

    /// Returns `true` when this skip should escalate the overall backup/verification status to a
    /// warning: any non-permission error (`IoError`, unsupported filename, vanished file) or any
    /// `PermissionDenied` inside personal user folders outside `Android/data` and `Android/obb`.
    pub fn is_warning_worthy(&self) -> bool {
        !self.is_expected_non_root_boundary()
    }
}

/// File entry kind on the Android device.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RemoteEntryKind {
    /// Regular file.
    File,
    /// Directory.
    Directory,
    /// Symbolic link.
    Symlink,
    /// Special device, FIFO, or socket node.
    Other,
}

/// Single entry returned by companion file-manager directory listing.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct RemoteDirEntry {
    /// Entry basename.
    pub name: String,
    /// Full remote POSIX path.
    pub path: RemotePath,
    /// Entry kind.
    pub kind: RemoteEntryKind,
    /// File size in bytes (`0` for directories unless known).
    pub size_bytes: u64,
    /// Modification timestamp as Unix epoch seconds.
    pub mtime_secs: i64,
    /// POSIX permission string when available (e.g., `"drwxrwx---"`).
    pub permissions: Option<String>,
    /// Target path when `kind` is [`RemoteEntryKind::Symlink`].
    pub symlink_target: Option<String>,
    /// Whether the active ADB shell user can read/traverse this directory (`None` for non-directories or unchecked).
    #[serde(default)]
    pub accessible: Option<bool>,
}

/// Metadata for a regular file discovered on the Android device.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct RemoteFileEntry {
    /// Full remote POSIX path on the device.
    pub path: RemotePath,
    /// Exact file size in bytes.
    pub size_bytes: u64,
    /// Modification timestamp as Unix epoch seconds.
    pub mtime_secs: i64,
}

/// Complete manifest returned by scanning one or more remote roots.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct RemoteTreeManifest {
    /// All discovered regular files keyed by their remote path.
    pub files: Vec<RemoteFileEntry>,
    /// All discovered readable directories (including empty directories).
    pub directories: Vec<RemotePath>,
    /// Explicitly excluded paths (virtual FS, duplicate mounts, symlinks).
    pub excluded: Vec<ExcludedPath>,
    /// Paths that returned permission denied or read errors during traversal.
    pub skipped: Vec<SkippedEntry>,
}

/// Top-level folder summary presented in CLI and Desktop scan results.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct FolderSummary {
    /// Full remote path of the folder.
    pub path: RemotePath,
    /// Display name relative to its storage root or `/`.
    pub name: String,
    /// Number of regular files inside this folder subtree.
    pub file_count: u64,
    /// Total bytes across files inside this folder subtree.
    pub total_bytes: u64,
    /// Whether this folder sits under user storage (pre-checked by default in Desktop `/` view).
    pub is_user_storage: bool,
    /// Whether the folder is readable.
    pub readable: bool,
}

/// Category of pre-backup hint surfaced to the user.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StorageHintKind {
    /// High-value user data found inside `Android/data`.
    HighValueAndroidData,
    /// Vendor local backup folder (such as MIUI `AllBackup`).
    VendorLocalBackup,
    /// Non-root boundary reminder about private `/data/data` app databases.
    NonRootPrivateDataBoundary,
}

/// Actionable hint shown in scan results and audit reports.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct StorageHint {
    /// Hint classification.
    pub kind: StorageHintKind,
    /// Related remote path, when specific to a folder.
    pub path: Option<RemotePath>,
    /// Short identifier for localized display.
    pub code: String,
    /// Localized summary string.
    pub message: String,
    /// File count inside the highlighted path when known.
    pub file_count: Option<u64>,
    /// Total bytes inside the highlighted path when known.
    pub total_bytes: Option<u64>,
}

/// Complete output of a device scan.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ScanReport {
    /// Scanned device serial.
    pub device_serial: DeviceSerial,
    /// Scanned device model if known.
    pub device_model: Option<String>,
    /// Requested scan scope.
    pub scope: ScanScope,
    /// Discovered storage roots included in the scan.
    pub roots: Vec<StorageRoot>,
    /// Top-level folder breakdown for selection and visibility.
    pub folders: Vec<FolderSummary>,
    /// Explicitly excluded paths (virtual FS, duplicate bind mounts, symlinks).
    pub excluded: Vec<ExcludedPath>,
    /// Unreadable paths encountered during best-effort scan.
    pub skipped: Vec<SkippedEntry>,
    /// High-value user data hints and non-root reminders.
    pub hints: Vec<StorageHint>,
    /// Total discovered regular files.
    pub total_files: u64,
    /// Total bytes across discovered regular files.
    pub total_bytes: u64,
    /// Timestamp when the scan finished.
    pub scanned_at: DateTime<Utc>,
}

/// Policy for handling extra host files in [`BackupMode::ExactMirror`].
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MirrorExtraPolicy {
    /// Move extra host files into `<target>/_keepdroid_removed/<run-id>/` (safe default).
    #[default]
    Quarantine,
    /// Permanently delete extra host files (requires explicit `--delete` or UI confirmation).
    PermanentDelete,
}

/// Backup mode encoded so mirror pruning is unrepresentable on new snapshots or append runs.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum BackupMode {
    /// Creates a fresh dated archive folder under `dest_root`.
    NewSnapshot {
        /// Parent directory where the new snapshot folder will be created.
        dest_root: PathBuf,
        /// Optional explicit snapshot folder name (defaults to `<device>-YYYY-MM-DD`).
        folder_name: Option<String>,
    },
    /// Copies new/changed/missing files into `target_dir` and never removes host files.
    IncrementalAppend {
        /// Existing or target local backup directory.
        target_dir: PathBuf,
    },
    /// Synchronizes an existing `target_dir` to match the phone according to `extra_policy`.
    ExactMirror {
        /// Existing local backup directory (must already exist on disk).
        target_dir: PathBuf,
        /// How to handle local files absent from the phone.
        extra_policy: MirrorExtraPolicy,
    },
}

/// Cryptographic digest algorithm supported for checksum comparison and verification.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChecksumAlgorithm {
    /// SHA-256 (default).
    #[default]
    Sha256,
    /// MD5.
    Md5,
}

impl ChecksumAlgorithm {
    /// Returns the Android `toybox` command name for this algorithm.
    pub fn remote_command(self) -> &'static str {
        match self {
            Self::Sha256 => "sha256sum",
            Self::Md5 => "md5sum",
        }
    }
}

/// Comparison rule used to decide whether an existing local file can be skipped during incremental backup.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum IncrementalCompareMode {
    /// Fast mode: skip when exact byte size matches and `|remote_mtime - local_mtime| <= tolerance`.
    Fast {
        /// Allowed timestamp drift in seconds (default 2s for FAT32/exFAT/vendor granularity).
        mtime_tolerance_secs: u64,
    },
    /// Skip whenever exact byte size matches (ignores timestamp drift).
    SizeOnly,
    /// Strict mode: skip only when byte size and cryptographic digest match.
    Checksum {
        /// Hash algorithm used on phone and host.
        algorithm: ChecksumAlgorithm,
    },
}

impl Default for IncrementalCompareMode {
    fn default() -> Self {
        Self::Fast {
            mtime_tolerance_secs: 2,
        }
    }
}

/// Depth of independent post-backup or standalone verification.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum VerifyLevel {
    /// Default fast-strict mode: independent file set and exact byte-size comparison (NFC normalized).
    #[default]
    FastStrict,
    /// Paranoid mode: fast-strict checks plus SHA-256 or MD5 digest comparison.
    Checksum {
        /// Digest algorithm to verify.
        algorithm: ChecksumAlgorithm,
    },
}

/// Full specification for executing a backup run.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct BackupRequest {
    /// Target device serial.
    pub serial: DeviceSerial,
    /// Requested storage or root scope.
    pub scope: ScanScope,
    /// Snapshot, incremental append, or exact mirror mode.
    pub mode: BackupMode,
    /// Incremental skip comparison rule.
    pub incremental_mode: IncrementalCompareMode,
    /// Whether to run independent verification automatically after transfer.
    pub verify_after_backup: bool,
    /// Verification level when `verify_after_backup` is enabled.
    pub verify_level: VerifyLevel,
    /// Whether to export third-party app inventory (`installed-apps.json`).
    pub export_app_inventory: bool,
    /// Whether to pull third-party APKs into `_keepdroid_meta/apks/`.
    pub export_apks: bool,
    /// Active UI/CLI locale for generated Markdown report.
    pub locale: Locale,
}

/// Lossless mapping record written when two remote files collide on a case-insensitive host volume.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct CaseCollisionRecord {
    /// Original remote path on the Android device.
    pub remote_path: RemotePath,
    /// Disambiguated relative path written inside the host backup directory.
    pub local_relative_path: String,
    /// Primary sibling path that kept the original case verbatim.
    pub collided_with: RemotePath,
}

/// Record of an extra host file quarantined or deleted during [`BackupMode::ExactMirror`].
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct QuarantinedEntry {
    /// Relative path inside the backup root before action.
    pub relative_path: String,
    /// Final quarantine path on host, or `None` when permanently deleted.
    pub moved_to: Option<PathBuf>,
    /// File size in bytes.
    pub size_bytes: u64,
}

/// Metadata for an installed third-party Android application.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct InstalledApp {
    /// Android package identifier (e.g., `com.example.app`).
    pub package_name: String,
    /// APK paths returned by `pm path` (includes split APKs when present).
    pub apk_paths: Vec<RemotePath>,
    /// Version name when retrievable.
    pub version_name: Option<String>,
    /// Version code when retrievable.
    pub version_code: Option<String>,
}

/// Summary of optional app inventory and APK export.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct AppExportSummary {
    /// Number of third-party apps recorded in `installed-apps.json`.
    pub app_count: usize,
    /// Number of APK files successfully copied.
    pub apks_exported: usize,
    /// Apps or APK files that could not be pulled.
    pub skipped: Vec<SkippedEntry>,
    /// Path to `installed-apps.json`, when exported.
    pub inventory_file: Option<PathBuf>,
}

/// Summary produced by the backup engine before or alongside independent verification.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct BackupSummary {
    /// Resolved host backup directory path.
    pub destination: PathBuf,
    /// Backup mode executed.
    pub mode: BackupMode,
    /// Scope backed up.
    pub scope: ScanScope,
    /// Incremental rule used.
    pub incremental_mode: IncrementalCompareMode,
    /// Files copied during this run.
    pub files_copied: u64,
    /// Bytes copied during this run.
    pub bytes_copied: u64,
    /// Existing local files skipped as unchanged.
    pub files_skipped_unchanged: u64,
    /// Bytes skipped as unchanged.
    pub bytes_skipped_unchanged: u64,
    /// Directories copied via fast directory-level `adb pull -a` stream.
    pub fast_dir_streams: u64,
    /// Directories that triggered recursive per-child error isolation.
    pub isolated_error_dirs: u64,
    /// Explicitly excluded paths (virtual FS, duplicate mounts, symlinks).
    pub excluded: Vec<ExcludedPath>,
    /// Unreadable or failed paths skipped gracefully.
    pub skipped: Vec<SkippedEntry>,
    /// Lossless case-collision remappings created on a case-insensitive host volume.
    pub case_collisions: Vec<CaseCollisionRecord>,
    /// Extra host files moved to quarantine or permanently deleted in mirror mode.
    pub mirror_actions: Vec<QuarantinedEntry>,
    /// Remote prefixes blocked from mirror pruning because their remote scan was incomplete.
    pub protected_unreadable_prefixes: Vec<RemotePath>,
    /// High-value hints detected during scan.
    pub hints: Vec<StorageHint>,
    /// Optional app inventory / APK export results.
    pub app_export: Option<AppExportSummary>,
    /// Duration of transfer phase in milliseconds.
    pub duration_ms: u64,
}

/// Request parameters for independent verification.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct VerifyRequest {
    /// Target device serial.
    pub serial: DeviceSerial,
    /// Local backup directory to verify.
    pub local_dir: PathBuf,
    /// Scope to scan on the device. If `None`, inferred from top-level roots present in `local_dir`.
    pub scope: Option<ScanScope>,
    /// Fast-strict byte verification or cryptographic checksum verification.
    pub level: VerifyLevel,
    /// Previously known unreadable paths from an immediately preceding backup run.
    pub known_skipped: Vec<SkippedEntry>,
    /// Active locale for generated reports.
    pub locale: Locale,
}

/// File whose host byte size does not match the device byte size.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SizeMismatch {
    /// Normalized relative path.
    pub relative_path: NormalizedRelPath,
    /// Size on the Android device in bytes.
    pub remote_size: u64,
    /// Size on the local host in bytes.
    pub local_size: u64,
}

/// File whose cryptographic digest differs between phone and host.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChecksumMismatch {
    /// Normalized relative path.
    pub relative_path: NormalizedRelPath,
    /// Algorithm used.
    pub algorithm: ChecksumAlgorithm,
    /// Hex digest reported by Android.
    pub remote_digest: String,
    /// Hex digest computed locally.
    pub local_digest: String,
}

/// Informational record of a file with identical bytes but drifted modification timestamp.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct MtimeDrift {
    /// Normalized relative path.
    pub relative_path: NormalizedRelPath,
    /// Remote Unix timestamp in seconds.
    pub remote_mtime_secs: i64,
    /// Local Unix timestamp in seconds.
    pub local_mtime_secs: i64,
}

/// Kind of live source-side mutation detected on the Android device between copy-time scanning
/// and post-backup independent verification.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LiveChangeKind {
    /// File existed at copy time, was copied intact, and was later modified on the phone.
    ModifiedAfterCopy,
    /// File did not exist during the backup scan and appeared on the phone afterward.
    CreatedAfterCopy,
    /// File existed and was copied intact, then disappeared on the phone before verification.
    RemovedAfterCopy,
}

/// Informational record of a file that changed on the live Android device after copy-time
/// scanning (distinct from real transfer omissions or corruption).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct LiveDeviceChange {
    /// Normalized relative path inside the backup root.
    pub relative_path: NormalizedRelPath,
    /// Classification of the post-copy phone-side change.
    pub kind: LiveChangeKind,
    /// File size on the phone at copy-time scan (`None` when created afterward).
    pub copy_time_size: Option<u64>,
    /// File size stored on the host disk (`None` when created after copy).
    pub local_size: Option<u64>,
    /// File size on the phone at post-backup verification (`None` when removed afterward).
    pub verify_time_size: Option<u64>,
}

/// Overall verification verdict.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VerificationStatus {
    /// All readable files matched byte-for-byte (and by checksum if requested) with zero missing or mismatched files.
    Passed,
    /// All readable files matched, while known unreadable device paths were transparently skipped.
    PassedWithSkipped,
    /// Missing readable files, size mismatches, or checksum mismatches were found.
    Failed,
}

/// Independent audit report produced by [`crate::verify`].
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct VerificationReport {
    /// Overall verdict.
    pub status: VerificationStatus,
    /// Verification level executed.
    pub level: VerifyLevel,
    /// Local directory verified.
    pub local_dir: PathBuf,
    /// Scope verified on device.
    pub scope: ScanScope,
    /// Total readable files found on device.
    pub remote_files: u64,
    /// Total bytes across readable files on device.
    pub remote_bytes: u64,
    /// Total relevant files found locally (excluding host noise and KeepDroid reserved folders).
    pub local_files: u64,
    /// Total bytes across relevant local files.
    pub local_bytes: u64,
    /// Files confirmed byte-exact (and digest-exact if checksum enabled).
    pub matched_files: u64,
    /// Total verified matched bytes.
    pub matched_bytes: u64,
    /// Readable device files missing locally.
    pub missing_on_local: Vec<NormalizedRelPath>,
    /// Extra files present locally that are not on the device.
    pub extra_on_local: Vec<NormalizedRelPath>,
    /// Files present on both sides with different byte lengths.
    pub size_mismatches: Vec<SizeMismatch>,
    /// Files whose digests differed under [`VerifyLevel::Checksum`].
    pub checksum_mismatches: Vec<ChecksumMismatch>,
    /// Informational mtime drifts (`> 2s`) on otherwise byte-exact files.
    pub mtime_drifts: Vec<MtimeDrift>,
    /// Files confirmed to have changed on the live phone after copy-time scanning
    /// (modified, newly created, or cleaned up on-device during the backup window).
    #[serde(default)]
    pub changed_during_backup: Vec<LiveDeviceChange>,
    /// Paths skipped on device due to permissions or read errors.
    pub skipped_on_device: Vec<SkippedEntry>,
    /// Explicitly excluded paths (virtual FS, duplicate mounts, symlinks).
    pub excluded: Vec<ExcludedPath>,
    /// Case-collision mappings resolved during verification.
    pub resolved_case_collisions: Vec<CaseCollisionRecord>,
    /// Duration of verification in milliseconds.
    pub duration_ms: u64,
    /// Timestamp when verification completed.
    pub verified_at: DateTime<Utc>,
}

/// Kind of persistent run record stored in `~/.keepdroid/history/<run-id>/`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RunKind {
    /// Backup run (optionally accompanied by post-backup verification).
    Backup,
    /// Standalone verification run.
    Verify,
}

/// Lifecycle state of a persisted run record.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RunStatus {
    /// Currently executing.
    Running,
    /// Completed cleanly with zero warnings or skips.
    Completed,
    /// Completed with recorded unreadable skips, case collisions, or extra local files.
    CompletedWithWarnings,
    /// Cancelled cleanly by user request.
    Cancelled,
    /// Failed due to a fatal error or verification failure.
    Failed,
}

/// Persistent run manifest shared between CLI and Desktop.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct RunRecord {
    /// Unique run identifier matching its directory name under `~/.keepdroid/history/`.
    pub run_id: RunId,
    /// Backup or standalone verify.
    pub kind: RunKind,
    /// Final or current lifecycle status.
    pub status: RunStatus,
    /// Source that initiated this run (`"cli"` or `"desktop"`).
    pub source: String,
    /// Device serial targeted by this run.
    pub device_serial: DeviceSerial,
    /// Device model if known.
    pub device_model: Option<String>,
    /// Local backup directory.
    pub destination: PathBuf,
    /// Start timestamp in UTC.
    pub started_at: DateTime<Utc>,
    /// Completion timestamp in UTC.
    pub finished_at: Option<DateTime<Utc>>,
    /// Backup transfer summary, when `kind` is [`RunKind::Backup`].
    pub backup: Option<BackupSummary>,
    /// Independent verification report, when executed.
    pub verification: Option<VerificationReport>,
    /// Fatal error message if `status` is [`RunStatus::Failed`].
    pub error_message: Option<String>,
    /// Extra key-value metadata for forward compatibility.
    #[serde(default)]
    pub metadata: BTreeMap<String, String>,
}

/// Preview payload returned by the companion file manager with strict size limits.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum FilePreview {
    /// UTF-8 text preview (code, JSON, logs, Markdown).
    Text {
        /// Text content decoded safely.
        content: String,
        /// MIME type hint.
        mime: String,
        /// Total remote file size in bytes.
        size_bytes: u64,
    },
    /// Base64 data URI for small images, audio, or video within preview size limits.
    DataUri {
        /// MIME type.
        mime: String,
        /// Complete `data:<mime>;base64,...` string.
        data_uri: String,
        /// Total remote file size in bytes.
        size_bytes: u64,
    },
    /// File exceeded safe inline preview limit; caller should download to host instead.
    TooLarge {
        /// Actual remote file size in bytes.
        size_bytes: u64,
        /// Maximum preview size allowed for this media type.
        limit_bytes: u64,
        /// Detected MIME type.
        mime: String,
    },
    /// Unsupported binary file type for inline preview.
    Unsupported {
        /// Detected MIME type.
        mime: String,
        /// Actual remote file size in bytes.
        size_bytes: u64,
    },
}

/// Status of ADB binary discovery on the host machine.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AdbStatus {
    /// Whether a working `adb` executable was found.
    pub available: bool,
    /// Resolved executable path, when available.
    pub path: Option<PathBuf>,
    /// Discovery tier that resolved this binary (e.g., `"config"`, `"managed"`, `"path"`, `"common"`).
    pub source: Option<String>,
    /// Parsed `adb version` headline, when available.
    pub version: Option<String>,
    /// Diagnostic error if a configured path failed validation.
    pub diagnostic: Option<String>,
}
