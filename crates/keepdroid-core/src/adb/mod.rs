//! ADB binary discovery, platform-tools installation, mount deduplication, and device backend.

pub mod backend;
pub mod cli_backend;
pub mod discovery;
pub mod installer;
pub mod mount;

pub use backend::{
    DeviceBackend, DirListing, FakeDeviceBackend, FakeFsNode, MountEntry, PullOutcome,
    TransferProgressTick,
};
pub use cli_backend::{shell_escape, AdbCliBackend};
pub use discovery::{discover_adb, inspect_adb_status, validate_adb_binary};
pub use installer::{
    import_adb_artifact, install_platform_tools, resolve_download_urls, DownloadSourceInfo,
    InstallOutcome,
};
pub use mount::{parse_mountinfo, parse_proc_mounts, plan_mount_dedup, MountPlan};
