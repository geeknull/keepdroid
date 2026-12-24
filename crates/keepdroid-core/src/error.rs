//! Typed error definitions for `keepdroid-core`.

use std::path::PathBuf;

use thiserror::Error;

/// Convenience result alias for all `keepdroid-core` operations.
pub type CoreResult<T> = Result<T, CoreError>;

/// Domain error returned by `keepdroid-core` operations.
#[derive(Debug, Error)]
pub enum CoreError {
    /// No working `adb` executable could be located.
    #[error("adb binary not found; configure a path, install platform-tools, or add adb to PATH")]
    AdbNotFound,

    /// An `adb` executable path failed validation (`adb version`).
    #[error("invalid adb binary at {path}: {reason}")]
    InvalidAdbBinary {
        /// Path tested for `adb`.
        path: PathBuf,
        /// Failure detail returned by validation.
        reason: String,
    },

    /// An external `adb` process exited with a non-zero status.
    #[error("adb command `{command}` failed (exit {exit_code:?}): {stderr}")]
    AdbCommandFailed {
        /// Redacted command invocation summary.
        command: String,
        /// Process exit code, when available.
        exit_code: Option<i32>,
        /// Captured standard error output.
        stderr: String,
    },

    /// Requested device serial was not found in `adb devices`.
    #[error("android device not found: {serial}")]
    DeviceNotFound {
        /// Requested device serial or placeholder when auto-selecting.
        serial: String,
    },

    /// Multiple online devices are connected and no serial was specified.
    #[error("multiple android devices connected ({count}); specify a device serial")]
    MultipleDevices {
        /// Number of online devices detected.
        count: usize,
    },

    /// Device is connected but has not authorized USB or wireless debugging.
    #[error("android device {serial} is unauthorized; accept the debugging prompt on the phone")]
    DeviceUnauthorized {
        /// Unauthorized device serial.
        serial: String,
    },

    /// Device went offline or disconnected mid-operation.
    #[error("android device {serial} is offline")]
    DeviceOffline {
        /// Offline device serial.
        serial: String,
    },

    /// Invalid device serial syntax at an external boundary.
    #[error("invalid device serial `{input}`: {reason}")]
    InvalidDeviceSerial {
        /// Raw caller input.
        input: String,
        /// Validation failure explanation.
        reason: String,
    },

    /// Invalid remote Android POSIX path at an external boundary.
    #[error("invalid remote path `{input}`: {reason}")]
    InvalidRemotePath {
        /// Raw caller input.
        input: String,
        /// Validation failure explanation.
        reason: String,
    },

    /// Backup target directory violated a mode precondition.
    #[error("invalid target directory {path}: {reason}")]
    InvalidTargetDirectory {
        /// Target path on the host.
        path: PathBuf,
        /// Reason the directory cannot be used for this mode.
        reason: String,
    },

    /// Remote path or local target denied read/write access.
    #[error("permission denied for {path}: {detail}")]
    PermissionDenied {
        /// Remote or local path that rejected access.
        path: String,
        /// Underlying OS or ADB detail.
        detail: String,
    },

    /// Operation was stopped via [`crate::CancelToken`].
    #[error("operation cancelled by user")]
    Cancelled,

    /// Network download of Android `platform-tools` failed across all tried URLs.
    #[error("failed to download platform-tools: {detail}")]
    DownloadFailed {
        /// Consolidated error details from each attempted URL.
        detail: String,
    },

    /// Archive extraction rejected an unsafe or malformed ZIP archive.
    #[error("unsafe or malformed archive: {detail}")]
    ArchiveSecurityError {
        /// Description of the rejected entry or archive failure.
        detail: String,
    },

    /// Configuration file could not be read, parsed, or saved.
    #[error("configuration error: {detail}")]
    ConfigError {
        /// Failure details.
        detail: String,
    },

    /// Run history ledger could not be read, parsed, or persisted.
    #[error("history storage error: {detail}")]
    HistoryError {
        /// Failure details.
        detail: String,
    },

    /// Requested history run identifier does not exist.
    #[error("history run not found: {run_id}")]
    RunNotFound {
        /// Missing run identifier.
        run_id: String,
    },

    /// Invalid argument passed to a core service.
    #[error("invalid argument: {detail}")]
    InvalidArgument {
        /// Explanation of the invalid input.
        detail: String,
    },

    /// Underlying host filesystem I/O failure.
    #[error("host I/O error: {0}")]
    Io(#[from] std::io::Error),
}
