//! Typed streaming progress and log events shared by CLI and Tauri Desktop.

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

use crate::types::{RemotePath, RunId, SkipReason};

/// Log severity attached to structured event messages.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LogLevel {
    /// Standard progress milestone.
    Info,
    /// Non-fatal issue such as a skipped cache file or case collision.
    Warn,
    /// Error that stopped an operation or verification check.
    Error,
}

/// Streaming event emitted by `droidark-core` during scans, backups, verification, and downloads.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum CoreEvent {
    /// Major pipeline stage transition.
    StageChanged {
        /// Associated run identifier, when part of a persisted run.
        run_id: Option<RunId>,
        /// Machine-readable stage name (`"scanning"`, `"planning"`, `"transferring"`, `"mirroring"`, `"verifying"`, `"downloading_adb"`).
        stage: String,
        /// Human-readable status line.
        message: String,
        /// UTC timestamp.
        timestamp: DateTime<Utc>,
    },
    /// Incremental scan counters.
    ScanProgress {
        /// Current remote directory being inspected.
        current_path: RemotePath,
        /// Files discovered so far.
        files_discovered: u64,
        /// Bytes discovered so far.
        bytes_discovered: u64,
    },
    /// Backup or download transfer progress.
    TransferProgress {
        /// Associated run identifier, when available.
        run_id: Option<RunId>,
        /// Active file or directory path being transferred.
        current_item: String,
        /// Completed item count.
        completed_files: u64,
        /// Planned item count (`0` when indeterminate).
        total_files: u64,
        /// Completed byte count.
        completed_bytes: u64,
        /// Planned byte count (`0` when indeterminate).
        total_bytes: u64,
    },
    /// Non-fatal skipped path recorded transparently during scan or transfer.
    ItemSkipped {
        /// Associated run identifier, when available.
        run_id: Option<RunId>,
        /// Remote path that was skipped.
        path: RemotePath,
        /// Structured reason.
        reason: SkipReason,
        /// Raw diagnostic detail if any.
        detail: Option<String>,
    },
    /// Structured log line for CLI stderr and Desktop activity drawer.
    Log {
        /// Associated run identifier, when available.
        run_id: Option<RunId>,
        /// Severity level.
        level: LogLevel,
        /// Log message.
        message: String,
        /// UTC timestamp.
        timestamp: DateTime<Utc>,
    },
}

/// Receiver trait for streaming [`CoreEvent`] notifications.
pub trait EventSink: Send + Sync {
    /// Delivers a single event to the observer.
    fn emit(&self, event: CoreEvent);
}

/// No-op event sink used in tests or silent invocations.
#[derive(Clone, Copy, Debug, Default)]
pub struct NullEventSink;

impl EventSink for NullEventSink {
    fn emit(&self, _event: CoreEvent) {}
}

/// Closure-backed [`EventSink`] for CLI renderers and Tauri event bridges.
pub struct CallbackEventSink<F>(F);

impl<F> CallbackEventSink<F>
where
    F: Fn(CoreEvent) + Send + Sync,
{
    /// Wraps a thread-safe closure as an [`EventSink`].
    pub fn new(callback: F) -> Self {
        Self(callback)
    }
}

impl<F> EventSink for CallbackEventSink<F>
where
    F: Fn(CoreEvent) + Send + Sync,
{
    fn emit(&self, event: CoreEvent) {
        (self.0)(event);
    }
}
