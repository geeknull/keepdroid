//! Shared core engine for KeepDroid.
//!
//! `keepdroid-core` owns ADB discovery and installation, wired and wireless device
//! management, best-effort storage and root (`/`) scanning with mount deduplication,
//! streaming backups with recursive error isolation, independent verification,
//! companion file management, and shared run history persistence.

#![forbid(unsafe_code)]
#![warn(missing_docs)]
#![deny(rustdoc::broken_intra_doc_links)]

pub mod adb;
pub mod apps;
pub mod backup;
pub mod cancel;
pub mod config;
pub mod error;
pub mod events;
pub mod files;
pub mod history;
pub mod i18n;
pub mod planner;
pub mod scanner;
pub mod types;
pub mod verify;

pub use cancel::CancelToken;
pub use config::{ColorSkin, ConfigStore, DownloadChannel, KeepDroidConfig, ThemePreference};
pub use error::{CoreError, CoreResult};
pub use events::{CallbackEventSink, CoreEvent, EventSink, NullEventSink};
pub use i18n::Locale;
pub use types::*;
