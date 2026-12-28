//! Thin Tauri v2 command host delegating all operations to `keepdroid-core`.

#![deny(rustdoc::broken_intra_doc_links)]

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;

use keepdroid_core::adb::backend::DeviceBackend;
use keepdroid_core::adb::discovery::{discover_adb, inspect_adb_status};
use keepdroid_core::adb::installer::{
    import_adb_artifact, install_platform_tools, resolve_download_urls, DownloadSourceInfo,
    InstallOutcome,
};
use keepdroid_core::adb::AdbCliBackend;
use keepdroid_core::apps::{export_apps, list_installed_apps};
use keepdroid_core::backup::run_backup;
use keepdroid_core::config::{ConfigStore, DownloadChannel, KeepDroidConfig};
use keepdroid_core::events::{CallbackEventSink, CoreEvent};
use keepdroid_core::files::{
    create_folder, delete_entry, download_path, download_path_with_progress, list_directory,
    preview_file, rename_entry, search_entries, upload_path,
};
use keepdroid_core::history::HistoryStore;
use keepdroid_core::i18n::Locale;
use keepdroid_core::scanner::{discover_user_storage_roots, resolve_online_device, scan_device};
use keepdroid_core::verify::run_and_record_verification;
use keepdroid_core::{
    AdbStatus, AppExportSummary, BackupRequest, CancelToken, DeviceInfo, DeviceSerial, FilePreview,
    InstalledApp, RemoteDirEntry, RemotePath, RunId, RunRecord, ScanReport, ScanScope,
    StorageRootKind, VerifyRequest,
};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};

/// Event channel emitted from `keepdroid-core` to the Desktop frontend.
pub const CORE_EVENT_NAME: &str = "keepdroid://event";

struct ActiveOperation {
    id: u64,
    label: String,
    token: CancelToken,
}

/// Shared Tauri state enforcing single-active-operation exclusivity and safe cancellation.
#[derive(Default)]
pub struct AppState {
    next_op_id: AtomicU64,
    active: Mutex<Option<ActiveOperation>>,
}

/// RAII guard that releases an active operation slot only for its own operation ID.
struct OperationGuard<'a> {
    state: &'a AppState,
    id: u64,
    token: CancelToken,
}

impl OperationGuard<'_> {
    fn token(&self) -> CancelToken {
        self.token.clone()
    }
}

impl Drop for OperationGuard<'_> {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.state.active.lock() {
            if guard.as_ref().is_some_and(|op| op.id == self.id) {
                *guard = None;
            }
        }
    }
}

impl AppState {
    fn try_acquire(&self, label: &str, locale: Locale) -> Result<OperationGuard<'_>, String> {
        let mut guard = self
            .active
            .lock()
            .map_err(|_| "failed to lock active operation state".to_string())?;
        if let Some(existing) = guard.as_ref() {
            return Err(match locale {
                Locale::ZhCn => format!(
                    "当前已有任务正在运行（{}），请等待完成或先取消当前任务。",
                    existing.label
                ),
                Locale::EnUs => format!(
                    "Another operation is already running ({}). Wait for it to finish or cancel it first.",
                    existing.label
                ),
            });
        }
        let id = self.next_op_id.fetch_add(1, Ordering::Relaxed) + 1;
        let token = CancelToken::new();
        *guard = Some(ActiveOperation {
            id,
            label: label.to_string(),
            token: token.clone(),
        });
        Ok(OperationGuard {
            state: self,
            id,
            token,
        })
    }

    fn cancel_current(&self) -> bool {
        if let Ok(guard) = self.active.lock() {
            if let Some(op) = guard.as_ref() {
                op.token.cancel();
                return true;
            }
        }
        false
    }
}

/// Lightweight storage-root descriptor for Files view quick-jump buttons.
#[derive(Clone, Debug, Serialize)]
pub struct QuickStorageRoot {
    /// Canonical remote path.
    pub path: RemotePath,
    /// Root classification.
    pub kind: StorageRootKind,
    /// Display label.
    pub label: String,
}

/// Entry returned when browsing the host Mac filesystem in the right-hand dual pane.
#[derive(Clone, Debug, Serialize)]
pub struct LocalDirEntry {
    /// Entry basename.
    pub name: String,
    /// Full host filesystem path.
    pub path: String,
    /// `true` for directories.
    pub is_dir: bool,
    /// File size in bytes (`0` for directories).
    pub size_bytes: u64,
    /// Modification timestamp as Unix epoch seconds.
    pub mtime_secs: i64,
    /// `true` when this folder looks like a KeepDroid backup archive (`storage/` or `_keepdroid_meta/`).
    pub is_archive: bool,
}

/// Mounted external disk shortcut exposed in the local pane on macOS.
#[derive(Clone, Debug, Serialize)]
pub struct LocalVolumeShortcut {
    /// Volume display name.
    pub name: String,
    /// Full mount path (e.g. `/Volumes/BackupSSD`).
    pub path: String,
}

/// Single selected phone item queued for batch copy to the host Mac.
#[derive(Clone, Debug, Deserialize)]
pub struct BatchDownloadItem {
    /// Full remote POSIX path on the phone.
    pub remote_path: String,
    /// Basename to write inside the destination folder.
    pub name: String,
    /// `true` when the remote entry is a directory.
    pub is_dir: bool,
    /// Known size in bytes (`0` for directories until pre-scanned).
    pub size_bytes: u64,
}

/// Summary returned when a cancellable batch copy or upload finishes.
#[derive(Clone, Debug, Serialize)]
pub struct BatchTransferSummary {
    /// Completed file/folder count.
    pub completed_files: u64,
    /// Total planned file/folder count.
    pub total_files: u64,
    /// Total bytes transferred.
    pub bytes_transferred: u64,
    /// Non-fatal error lines encountered (if any).
    pub warnings: Vec<String>,
}

/// Lightweight on-device package descriptor queried via `pm list packages -f` so
/// `Android/data/<pkg>` folders can identify installed apps, system APKs, and uninstalled remnants.
#[derive(Clone, Debug, Serialize)]
pub struct DevicePackageHint {
    /// Android package identifier (e.g., `com.miui.carlink`).
    pub package_name: String,
    /// `true` when installed as a third-party user app (`pm list packages -3`).
    pub is_third_party: bool,
    /// Non-generic APK or folder name extracted from the APK path (e.g., `CarWith`).
    pub apk_hint: Option<String>,
}

/// Well-known host quick-jump shortcuts for the local pane.
#[derive(Clone, Debug, Serialize)]
pub struct LocalQuickPaths {
    /// Default directory to open on launch.
    pub default_dir: String,
    /// User home directory.
    pub home: Option<String>,
    /// User Desktop directory.
    pub desktop: Option<String>,
    /// User Documents directory.
    pub documents: Option<String>,
    /// User Downloads directory.
    pub downloads: Option<String>,
    /// Mounted removable or external volumes (macOS `/Volumes`).
    pub volumes: Vec<LocalVolumeShortcut>,
}

/// Snapshot of a local host directory together with volume capacity info.
#[derive(Clone, Debug, Serialize)]
pub struct LocalDirSnapshot {
    /// Sorted visible directory entries.
    pub entries: Vec<LocalDirEntry>,
    /// Available space in bytes on the volume containing this directory.
    pub available_bytes: Option<u64>,
    /// Total capacity in bytes of the volume containing this directory.
    pub total_bytes: Option<u64>,
}

fn open_store() -> Result<ConfigStore, String> {
    ConfigStore::open_default().map_err(|e| e.to_string())
}

fn open_backend() -> Result<AdbCliBackend, String> {
    let store = open_store()?;
    let config = store.load().map_err(|e| e.to_string())?;
    let path = discover_adb(&store, &config).map_err(|e| e.to_string())?;
    Ok(AdbCliBackend::new(path))
}

#[tauri::command]
fn get_config() -> Result<KeepDroidConfig, String> {
    let store = open_store()?;
    store.load().map_err(|e| e.to_string())
}

#[tauri::command]
fn save_config(config: KeepDroidConfig) -> Result<KeepDroidConfig, String> {
    let store = open_store()?;
    store.save(&config).map_err(|e| e.to_string())?;
    Ok(config)
}

#[tauri::command]
async fn get_adb_status() -> Result<AdbStatus, String> {
    tokio::task::spawn_blocking(|| {
        let store = open_store()?;
        let config = store.load().map_err(|e| e.to_string())?;
        Ok(inspect_adb_status(&store, &config))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn get_adb_download_urls(channel: DownloadChannel, locale: Locale) -> Vec<DownloadSourceInfo> {
    resolve_download_urls(&channel, locale)
}

#[tauri::command]
async fn install_adb(
    app: AppHandle,
    state: State<'_, AppState>,
    channel: DownloadChannel,
    proxy_url: Option<String>,
    locale: Locale,
) -> Result<InstallOutcome, String> {
    let store = open_store()?;
    let op = state.try_acquire(locale.pick("ADB install", "安装 ADB"), locale)?;
    let token = op.token();
    let app_clone = app.clone();
    let sink = CallbackEventSink::new(move |event| {
        let _ = app_clone.emit(CORE_EVENT_NAME, &event);
    });
    let res = install_platform_tools(
        &store,
        &channel,
        proxy_url.as_deref(),
        locale,
        &token,
        &sink,
    )
    .await;
    res.map_err(|e| e.to_string())
}

#[tauri::command]
fn import_adb(path: String) -> Result<InstallOutcome, String> {
    let store = open_store()?;
    let artifact = PathBuf::from(&path);
    let outcome = import_adb_artifact(&store, &artifact).map_err(|e| e.to_string())?;
    if outcome.adb_path == artifact {
        let mut config = store.load().unwrap_or_default();
        config.adb_path = Some(outcome.adb_path.clone());
        store.save(&config).map_err(|e| e.to_string())?;
    }
    Ok(outcome)
}

#[tauri::command]
async fn list_devices() -> Result<Vec<DeviceInfo>, String> {
    let backend = open_backend()?;
    let cancel = CancelToken::new();
    backend
        .list_devices(&cancel)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn wireless_pair(endpoint: String, code: String) -> Result<String, String> {
    let backend = open_backend()?;
    let cancel = CancelToken::new();
    backend
        .pair_wireless(&endpoint, &code, &cancel)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn wireless_connect(endpoint: String) -> Result<String, String> {
    let backend = open_backend()?;
    let cancel = CancelToken::new();
    backend
        .connect_wireless(&endpoint, &cancel)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn wireless_disconnect(endpoint: String) -> Result<String, String> {
    let backend = open_backend()?;
    let cancel = CancelToken::new();
    backend
        .disconnect_wireless(&endpoint, &cancel)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn scan_device_cmd(
    app: AppHandle,
    state: State<'_, AppState>,
    serial: String,
    scope: ScanScope,
    locale: Locale,
) -> Result<ScanReport, String> {
    let backend = open_backend()?;
    let parsed_serial = DeviceSerial::parse(serial).map_err(|e| e.to_string())?;
    let op = state.try_acquire(locale.pick("Device scan", "扫描容量"), locale)?;
    let token = op.token();
    let app_clone = app.clone();
    let sink = CallbackEventSink::new(move |event| {
        let _ = app_clone.emit(CORE_EVENT_NAME, &event);
    });

    let result = async {
        let device = resolve_online_device(&backend, Some(&parsed_serial), &token).await?;
        let detailed = scan_device(&backend, &device, &scope, locale, &token, &sink).await?;
        Ok::<ScanReport, keepdroid_core::CoreError>(detailed.report)
    }
    .await;

    result.map_err(|e| e.to_string())
}

#[tauri::command]
async fn start_backup_cmd(
    app: AppHandle,
    state: State<'_, AppState>,
    request: BackupRequest,
) -> Result<RunRecord, String> {
    let store = open_store()?;
    let history = HistoryStore::from_config_store(&store);
    let backend = open_backend()?;
    let op = state.try_acquire(request.locale.pick("Backup", "备份任务"), request.locale)?;
    let token = op.token();
    let app_clone = app.clone();
    let sink = CallbackEventSink::new(move |event| {
        let _ = app_clone.emit(CORE_EVENT_NAME, &event);
    });

    let result = async {
        let device = resolve_online_device(&backend, Some(&request.serial), &token).await?;
        run_backup(
            &backend, &history, &device, &request, "desktop", &token, &sink,
        )
        .await
    }
    .await;

    result.map_err(|e| e.to_string())
}

#[tauri::command]
fn cancel_active_operation(state: State<'_, AppState>) -> bool {
    state.cancel_current()
}

#[tauri::command]
async fn run_verify_cmd(
    app: AppHandle,
    state: State<'_, AppState>,
    request: VerifyRequest,
) -> Result<RunRecord, String> {
    let store = open_store()?;
    let history = HistoryStore::from_config_store(&store);
    let backend = open_backend()?;
    let op = state.try_acquire(
        request.locale.pick("Verification", "校验任务"),
        request.locale,
    )?;
    let token = op.token();
    let app_clone = app.clone();
    let sink = CallbackEventSink::new(move |event| {
        let _ = app_clone.emit(CORE_EVENT_NAME, &event);
    });

    let result = async {
        let device = resolve_online_device(&backend, Some(&request.serial), &token).await?;
        run_and_record_verification(
            &backend, &history, &device, &request, "desktop", &token, &sink,
        )
        .await
    }
    .await;

    result.map_err(|e| e.to_string())
}

#[tauri::command]
async fn list_history_cmd() -> Result<Vec<RunRecord>, String> {
    tokio::task::spawn_blocking(|| {
        let store = open_store()?;
        HistoryStore::from_config_store(&store)
            .list_runs()
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn get_history_report_cmd(run_id: String, locale: Locale) -> Result<String, String> {
    let store = open_store()?;
    let parsed = RunId::parse(run_id).map_err(|e| e.to_string())?;
    HistoryStore::from_config_store(&store)
        .load_report_markdown(&parsed, locale)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn delete_history_run_cmd(run_id: String) -> Result<(), String> {
    let store = open_store()?;
    let parsed = RunId::parse(run_id).map_err(|e| e.to_string())?;
    HistoryStore::from_config_store(&store)
        .delete_run(&parsed)
        .map_err(|e| e.to_string())
}

fn extract_apk_hint(apk_path: &str) -> Option<String> {
    let trimmed = apk_path.trim().trim_end_matches('/');
    let file_name = trimmed.rsplit('/').next()?;
    let stem = file_name.strip_suffix(".apk").unwrap_or(file_name).trim();
    if !stem.is_empty() && !stem.eq_ignore_ascii_case("base") && !stem.starts_with("split_") {
        return Some(stem.to_string());
    }
    // For `/data/app/MIUISoundRecorderTargetSdk30/base.apk`, recover the meaningful parent name
    // while ignoring random Android 11+ `~~hash==` / `<pkg>-<hash>==` directories.
    let parent = trimmed.rsplit('/').nth(1)?;
    if !parent.is_empty()
        && !parent.starts_with("~~")
        && !parent.contains('.')
        && !parent.contains('-')
        && !parent.ends_with("==")
        && !matches!(parent, "app" | "priv-app" | "overlay" | "framework")
    {
        return Some(parent.to_string());
    }
    None
}

#[tauri::command]
async fn list_device_packages(serial: String) -> Result<Vec<DevicePackageHint>, String> {
    let store = open_store()?;
    let config = store.load().map_err(|e| e.to_string())?;
    let adb_path = discover_adb(&store, &config).map_err(|e| e.to_string())?;
    let parsed = DeviceSerial::parse(serial).map_err(|e| e.to_string())?;

    let output = tokio::process::Command::new(&adb_path)
        .args([
            "-s",
            parsed.as_str(),
            "shell",
            "pm list packages -f 2>/dev/null; echo __KEEPDROID_THIRD__; pm list packages -3 2>/dev/null",
        ])
        .output()
        .await
        .map_err(|e| e.to_string())?;

    let stdout = String::from_utf8_lossy(&output.stdout);
    let mut all_entries: Vec<(String, Option<String>)> = Vec::new();
    let mut third_party = std::collections::HashSet::new();
    let mut in_third = false;

    for raw in stdout.lines() {
        let line = raw.trim();
        if line == "__KEEPDROID_THIRD__" {
            in_third = true;
            continue;
        }
        let Some(rest) = line.strip_prefix("package:") else {
            continue;
        };
        if in_third {
            let pkg = rest.trim();
            if !pkg.is_empty() {
                third_party.insert(pkg.to_string());
            }
        } else if let Some((apk_path, pkg)) = rest.rsplit_once('=') {
            let pkg_clean = pkg.trim();
            if !pkg_clean.is_empty() {
                all_entries.push((pkg_clean.to_string(), extract_apk_hint(apk_path)));
            }
        }
    }

    let mut out: Vec<DevicePackageHint> = all_entries
        .into_iter()
        .map(|(package_name, apk_hint)| {
            let is_third_party = third_party.contains(&package_name);
            DevicePackageHint {
                package_name,
                is_third_party,
                apk_hint,
            }
        })
        .collect();
    out.sort_by(|a, b| a.package_name.cmp(&b.package_name));
    out.dedup_by(|a, b| a.package_name == b.package_name);
    Ok(out)
}

#[tauri::command]
async fn list_apps_cmd(serial: String) -> Result<Vec<InstalledApp>, String> {
    let backend = open_backend()?;
    let parsed = DeviceSerial::parse(serial).map_err(|e| e.to_string())?;
    let cancel = CancelToken::new();
    list_installed_apps(&backend, &parsed, &cancel)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn export_apps_cmd(
    serial: String,
    dest: String,
    export_apks: bool,
) -> Result<AppExportSummary, String> {
    let backend = open_backend()?;
    let parsed = DeviceSerial::parse(serial).map_err(|e| e.to_string())?;
    let cancel = CancelToken::new();
    export_apps(
        &backend,
        &parsed,
        &PathBuf::from(dest),
        export_apks,
        &cancel,
    )
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
async fn files_storage_roots(serial: String) -> Result<Vec<QuickStorageRoot>, String> {
    let backend = open_backend()?;
    let parsed = DeviceSerial::parse(serial).map_err(|e| e.to_string())?;
    let cancel = CancelToken::new();
    let roots = discover_user_storage_roots(&backend, &parsed, &cancel)
        .await
        .map_err(|e| e.to_string())?;
    Ok(roots
        .into_iter()
        .map(|(path, kind, label)| QuickStorageRoot { path, kind, label })
        .collect())
}

#[tauri::command]
async fn files_list_dir(serial: String, path: String) -> Result<Vec<RemoteDirEntry>, String> {
    let backend = open_backend()?;
    let parsed_serial = DeviceSerial::parse(serial).map_err(|e| e.to_string())?;
    let remote = RemotePath::parse(path).map_err(|e| e.to_string())?;
    let cancel = CancelToken::new();
    let listing = list_directory(&backend, &parsed_serial, &remote, &cancel)
        .await
        .map_err(|e| e.to_string())?;
    Ok(listing.entries)
}

#[tauri::command]
async fn files_search(
    serial: String,
    root: String,
    query: String,
) -> Result<Vec<RemoteDirEntry>, String> {
    let backend = open_backend()?;
    let parsed_serial = DeviceSerial::parse(serial).map_err(|e| e.to_string())?;
    let remote_root = RemotePath::parse(root).map_err(|e| e.to_string())?;
    let cancel = CancelToken::new();
    search_entries(&backend, &parsed_serial, &remote_root, &query, 150, &cancel)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn files_download(
    serial: String,
    remote: String,
    local_dest: String,
    is_dir: bool,
) -> Result<(), String> {
    let backend = open_backend()?;
    let parsed_serial = DeviceSerial::parse(serial).map_err(|e| e.to_string())?;
    let remote_path = RemotePath::parse(remote).map_err(|e| e.to_string())?;
    let cancel = CancelToken::new();
    download_path(
        &backend,
        &parsed_serial,
        &remote_path,
        &PathBuf::from(local_dest),
        is_dir,
        &cancel,
    )
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
async fn files_upload(
    serial: String,
    local_src: String,
    remote_dest: String,
) -> Result<(), String> {
    let backend = open_backend()?;
    let parsed_serial = DeviceSerial::parse(serial).map_err(|e| e.to_string())?;
    let remote_path = RemotePath::parse(remote_dest).map_err(|e| e.to_string())?;
    let cancel = CancelToken::new();
    upload_path(
        &backend,
        &parsed_serial,
        &PathBuf::from(local_src),
        &remote_path,
        &cancel,
    )
    .await
    .map_err(|e| e.to_string())
}

fn measure_local_path_totals(path: &std::path::Path) -> (u64, u64) {
    let Ok(meta) = std::fs::metadata(path) else {
        return (0, 0);
    };
    if meta.is_file() {
        return (1, meta.len());
    }
    if !meta.is_dir() {
        return (0, 0);
    }
    let mut stack = vec![path.to_path_buf()];
    let mut files = 0u64;
    let mut bytes = 0u64;
    while let Some(dir) = stack.pop() {
        let Ok(read) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in read.flatten() {
            let Ok(m) = entry.metadata() else { continue };
            if m.is_dir() {
                stack.push(entry.path());
            } else if m.is_file() {
                files += 1;
                bytes = bytes.saturating_add(m.len());
            }
        }
    }
    (files.max(1), bytes)
}

#[tauri::command]
async fn files_download_batch(
    app: AppHandle,
    state: State<'_, AppState>,
    serial: String,
    items: Vec<BatchDownloadItem>,
    local_dest_dir: String,
    locale: Locale,
) -> Result<BatchTransferSummary, String> {
    let backend = open_backend()?;
    let parsed_serial = DeviceSerial::parse(serial).map_err(|e| e.to_string())?;
    let op = state.try_acquire(locale.pick("Copy to Mac", "复制到电脑"), locale)?;
    let token = op.token();

    let emit = |event: CoreEvent| {
        let _ = app.emit(CORE_EVENT_NAME, &event);
    };

    let result = async {
        for item in &items {
            emit(CoreEvent::QueueItemUpdated {
                run_id: None,
                item_id: item.remote_path.clone(),
                label: item.name.clone(),
                status: "pending".to_string(),
                completed_files: 0,
                total_files: if item.is_dir { 0 } else { 1 },
                completed_bytes: 0,
                total_bytes: if item.is_dir { 0 } else { item.size_bytes },
                skipped_unchanged_files: 0,
                skipped_unchanged_bytes: 0,
                error_skips: 0,
                current_file: None,
            });
        }

        let planned_files = AtomicU64::new(0);
        let planned_bytes = AtomicU64::new(0);
        let completed_files = AtomicU64::new(0);
        let completed_bytes = AtomicU64::new(0);
        let scanning_done = AtomicBool::new(false);

        let emit_global = |current_item: String, in_flight_f: u64, in_flight_b: u64| {
            let done_f = completed_files
                .load(Ordering::Relaxed)
                .saturating_add(in_flight_f);
            let done_b = completed_bytes
                .load(Ordering::Relaxed)
                .saturating_add(in_flight_b);
            let tot_f = planned_files.load(Ordering::Relaxed).max(done_f);
            let tot_b = planned_bytes.load(Ordering::Relaxed).max(done_b);
            emit(CoreEvent::TransferProgress {
                run_id: None,
                current_item,
                completed_files: done_f,
                total_files: tot_f,
                completed_bytes: done_b,
                total_bytes: tot_b,
                scanning_active: !scanning_done.load(Ordering::SeqCst),
                skipped_unchanged_files: 0,
                skipped_unchanged_bytes: 0,
            });
        };

        struct PlannedDownload {
            remote: RemotePath,
            dest: PathBuf,
            label: String,
            is_dir: bool,
            item_files: u64,
            item_bytes: u64,
            expected_files: Vec<(RemotePath, PathBuf, u64)>,
        }

        let dest_root = PathBuf::from(&local_dest_dir);
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<PlannedDownload>();

        let producer = async {
            let mut disc_f = 0u64;
            let mut disc_b = 0u64;
            for item in &items {
                token.check()?;
                let remote = RemotePath::parse(&item.remote_path)?;
                let dest = dest_root.join(&item.name);

                let (item_files, item_bytes, expected_files) = if item.is_dir {
                    emit(CoreEvent::QueueItemUpdated {
                        run_id: None,
                        item_id: item.remote_path.clone(),
                        label: item.name.clone(),
                        status: "scanning".to_string(),
                        completed_files: 0,
                        total_files: 0,
                        completed_bytes: 0,
                        total_bytes: 0,
                        skipped_unchanged_files: 0,
                        skipped_unchanged_bytes: 0,
                        error_skips: 0,
                        current_file: None,
                    });
                    let base_df = disc_f;
                    let base_db = disc_b;
                    match backend
                        .scan_tree_with_progress(
                            &parsed_serial,
                            &remote,
                            &[],
                            &token,
                            &|f_c, b_c, latest| {
                                emit(CoreEvent::ScanProgress {
                                    current_path: latest.clone(),
                                    files_discovered: base_df.saturating_add(f_c),
                                    bytes_discovered: base_db.saturating_add(b_c),
                                });
                                emit(CoreEvent::QueueItemUpdated {
                                    run_id: None,
                                    item_id: item.remote_path.clone(),
                                    label: item.name.clone(),
                                    status: "scanning".to_string(),
                                    completed_files: 0,
                                    total_files: f_c,
                                    completed_bytes: 0,
                                    total_bytes: b_c,
                                    skipped_unchanged_files: 0,
                                    skipped_unchanged_bytes: 0,
                                    error_skips: 0,
                                    current_file: Some(latest.to_string()),
                                });
                            },
                        )
                        .await
                    {
                        Ok(manifest) => {
                            let f = (manifest.files.len() as u64).max(1);
                            let b: u64 = manifest.files.iter().map(|e| e.size_bytes).sum();
                            let expected = manifest
                                .files
                                .into_iter()
                                .filter_map(|fe| {
                                    let rel = fe
                                        .path
                                        .as_str()
                                        .strip_prefix(remote.as_str())?
                                        .trim_start_matches('/');
                                    if rel.is_empty() {
                                        None
                                    } else {
                                        let target = dest.join(rel);
                                        Some((fe.path, target, fe.size_bytes))
                                    }
                                })
                                .collect();
                            (f, b, expected)
                        }
                        Err(keepdroid_core::CoreError::Cancelled) => {
                            return Err(keepdroid_core::CoreError::Cancelled);
                        }
                        Err(_) => (1, 0, Vec::new()),
                    }
                } else {
                    (1, item.size_bytes, Vec::new())
                };

                disc_f = disc_f.saturating_add(item_files);
                disc_b = disc_b.saturating_add(item_bytes);
                planned_files.fetch_add(item_files, Ordering::Relaxed);
                planned_bytes.fetch_add(item_bytes, Ordering::Relaxed);
                emit_global(item.remote_path.clone(), 0, 0);

                let planned = PlannedDownload {
                    remote,
                    dest,
                    label: item.name.clone(),
                    is_dir: item.is_dir,
                    item_files,
                    item_bytes,
                    expected_files,
                };
                token.check()?;
                if tx.send(planned).is_err() {
                    break;
                }
            }
            scanning_done.store(true, Ordering::SeqCst);
            drop(tx);
            emit_global(String::new(), 0, 0);
            Ok::<(), keepdroid_core::CoreError>(())
        };

        let consumer = async {
            let mut warnings = Vec::new();
            emit(CoreEvent::StageChanged {
                run_id: None,
                stage: "copying".to_string(),
                message: locale
                    .pick("Copying selected items to Mac", "正在将已选项目复制到电脑")
                    .to_string(),
                timestamp: chrono::Utc::now(),
            });

            while let Some(job) = tokio::select! {
                _ = token.cancelled() => return Err(keepdroid_core::CoreError::Cancelled),
                item = rx.recv() => item,
            } {
                token.check()?;
                let item_id = job.remote.to_string();
                emit(CoreEvent::QueueItemUpdated {
                    run_id: None,
                    item_id: item_id.clone(),
                    label: job.label.clone(),
                    status: "transferring".to_string(),
                    completed_files: 0,
                    total_files: job.item_files,
                    completed_bytes: 0,
                    total_bytes: job.item_bytes,
                    skipped_unchanged_files: 0,
                    skipped_unchanged_bytes: 0,
                    error_skips: 0,
                    current_file: Some(item_id.clone()),
                });
                emit_global(item_id.clone(), 0, 0);

                let mut item_skips = 0u64;

                if job.is_dir {
                    download_path_with_progress(
                        &backend,
                        &parsed_serial,
                        &job.remote,
                        &job.dest,
                        true,
                        &token,
                        &|tick| {
                            let in_flight_b = tick
                                .bytes_transferred
                                .or_else(|| {
                                    tick.percent
                                        .map(|p| job.item_bytes.saturating_mul(u64::from(p)) / 100)
                                })
                                .unwrap_or(0)
                                .min(job.item_bytes.max(tick.bytes_transferred.unwrap_or(0)));
                            let in_flight_f = tick
                                .files_transferred
                                .or_else(|| {
                                    tick.percent
                                        .map(|p| job.item_files.saturating_mul(u64::from(p)) / 100)
                                })
                                .unwrap_or(0)
                                .min(job.item_files);
                            emit_global(tick.item.clone(), in_flight_f, in_flight_b);
                            emit(CoreEvent::QueueItemUpdated {
                                run_id: None,
                                item_id: item_id.clone(),
                                label: job.label.clone(),
                                status: "transferring".to_string(),
                                completed_files: in_flight_f,
                                total_files: job.item_files,
                                completed_bytes: in_flight_b,
                                total_bytes: job.item_bytes,
                                skipped_unchanged_files: 0,
                                skipped_unchanged_bytes: 0,
                                error_skips: 0,
                                current_file: Some(tick.item),
                            });
                        },
                    )
                    .await?;

                    // Self-heal any files silently omitted by `adb pull` despite exit 0.
                    for (r_file, l_file, _) in &job.expected_files {
                        if !l_file.is_file() {
                            token.check()?;
                            if let Ok(outcome) = backend
                                .pull_file(&parsed_serial, r_file, l_file, &token)
                                .await
                            {
                                if !outcome.succeeded {
                                    item_skips += 1;
                                    warnings.push(format!("{r_file}: {}", outcome.error_output));
                                }
                            }
                        }
                    }
                } else {
                    let pull_fut = download_path(
                        &backend,
                        &parsed_serial,
                        &job.remote,
                        &job.dest,
                        false,
                        &token,
                    );
                    tokio::pin!(pull_fut);
                    let mut ticker = tokio::time::interval(std::time::Duration::from_millis(350));
                    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
                    ticker.tick().await;
                    let mut last_seen = 0u64;

                    loop {
                        tokio::select! {
                            res = &mut pull_fut => {
                                res?;
                                break;
                            }
                            _ = ticker.tick() => {
                                let cur = std::fs::metadata(&job.dest)
                                    .map(|m| m.len())
                                    .unwrap_or(0)
                                    .min(job.item_bytes.max(1));
                                if cur > last_seen {
                                    last_seen = cur;
                                    emit_global(item_id.clone(), 0, cur);
                                    emit(CoreEvent::QueueItemUpdated {
                                        run_id: None,
                                        item_id: item_id.clone(),
                                        label: job.label.clone(),
                                        status: "transferring".to_string(),
                                        completed_files: 0,
                                        total_files: 1,
                                        completed_bytes: cur,
                                        total_bytes: job.item_bytes,
                                        skipped_unchanged_files: 0,
                                        skipped_unchanged_bytes: 0,
                                        error_skips: 0,
                                        current_file: Some(item_id.clone()),
                                    });
                                }
                            }
                        }
                    }
                }

                let actual_written = if job.item_bytes == 0 {
                    measure_local_path_totals(&job.dest).1
                } else {
                    job.item_bytes
                };
                completed_files.fetch_add(job.item_files, Ordering::Relaxed);
                completed_bytes.fetch_add(actual_written, Ordering::Relaxed);
                emit_global(item_id.clone(), 0, 0);
                emit(CoreEvent::QueueItemUpdated {
                    run_id: None,
                    item_id,
                    label: job.label,
                    status: if item_skips > 0 {
                        "completed_with_skips".to_string()
                    } else {
                        "completed".to_string()
                    },
                    completed_files: job.item_files,
                    total_files: job.item_files,
                    completed_bytes: actual_written,
                    total_bytes: job.item_bytes.max(actual_written),
                    skipped_unchanged_files: 0,
                    skipped_unchanged_bytes: 0,
                    error_skips: item_skips,
                    current_file: None,
                });
            }

            Ok::<Vec<String>, keepdroid_core::CoreError>(warnings)
        };

        let ((), warnings) = tokio::try_join!(producer, consumer)?;

        Ok::<BatchTransferSummary, keepdroid_core::CoreError>(BatchTransferSummary {
            completed_files: completed_files.load(Ordering::Relaxed),
            total_files: planned_files.load(Ordering::Relaxed),
            bytes_transferred: completed_bytes.load(Ordering::Relaxed),
            warnings,
        })
    }
    .await;

    result.map_err(|e| e.to_string())
}

#[tauri::command]
async fn files_upload_batch(
    app: AppHandle,
    state: State<'_, AppState>,
    serial: String,
    local_paths: Vec<String>,
    remote_dest_dir: String,
    locale: Locale,
) -> Result<BatchTransferSummary, String> {
    let backend = open_backend()?;
    let parsed_serial = DeviceSerial::parse(serial).map_err(|e| e.to_string())?;
    let remote_root = RemotePath::parse(&remote_dest_dir).map_err(|e| e.to_string())?;
    let op = state.try_acquire(locale.pick("Upload to Phone", "上传到手机"), locale)?;
    let token = op.token();

    let emit = |event: CoreEvent| {
        let _ = app.emit(CORE_EVENT_NAME, &event);
    };

    let result = async {
        let paths_for_scan: Vec<PathBuf> = local_paths.iter().map(PathBuf::from).collect();
        let scanned = tokio::task::spawn_blocking(move || {
            paths_for_scan
                .into_iter()
                .map(|p| {
                    let (files, bytes) = measure_local_path_totals(&p);
                    (p, files, bytes)
                })
                .collect::<Vec<_>>()
        })
        .await
        .map_err(|e| keepdroid_core::CoreError::Io(std::io::Error::other(e.to_string())))?;

        let total_files: u64 = scanned.iter().map(|(_, f, _)| *f).sum();
        let total_bytes: u64 = scanned.iter().map(|(_, _, b)| *b).sum();

        for (p, f_cnt, b_cnt) in &scanned {
            let id = p.to_string_lossy().to_string();
            let label = p
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| id.clone());
            emit(CoreEvent::QueueItemUpdated {
                run_id: None,
                item_id: id,
                label,
                status: "pending".to_string(),
                completed_files: 0,
                total_files: *f_cnt,
                completed_bytes: 0,
                total_bytes: *b_cnt,
                skipped_unchanged_files: 0,
                skipped_unchanged_bytes: 0,
                error_skips: 0,
                current_file: None,
            });
        }

        emit(CoreEvent::StageChanged {
            run_id: None,
            stage: "uploading".to_string(),
            message: locale
                .pick(
                    "Uploading selected items to phone",
                    "正在将已选项目上传到手机",
                )
                .to_string(),
            timestamp: chrono::Utc::now(),
        });

        let mut completed_files = 0u64;
        let mut completed_bytes = 0u64;

        for (local_path, item_files, item_bytes) in scanned {
            token.check()?;
            let item_id = local_path.to_string_lossy().to_string();
            let name = local_path
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| "item".to_string());
            let dest = remote_root.join(&name)?;

            let base_f = completed_files;
            let base_b = completed_bytes;
            emit(CoreEvent::QueueItemUpdated {
                run_id: None,
                item_id: item_id.clone(),
                label: name.clone(),
                status: "transferring".to_string(),
                completed_files: 0,
                total_files: item_files,
                completed_bytes: 0,
                total_bytes: item_bytes,
                skipped_unchanged_files: 0,
                skipped_unchanged_bytes: 0,
                error_skips: 0,
                current_file: Some(item_id.clone()),
            });
            emit(CoreEvent::TransferProgress {
                run_id: None,
                current_item: item_id.clone(),
                completed_files: base_f,
                total_files,
                completed_bytes: base_b,
                total_bytes,
                scanning_active: false,
                skipped_unchanged_files: 0,
                skipped_unchanged_bytes: 0,
            });

            if !local_path.exists() {
                return Err(keepdroid_core::CoreError::InvalidArgument {
                    detail: format!("local source does not exist: {}", local_path.display()),
                });
            }

            backend
                .push_path_with_progress(&parsed_serial, &local_path, &dest, &token, &|tick| {
                    let in_flight_b = tick
                        .percent
                        .map(|p| item_bytes.saturating_mul(u64::from(p)) / 100)
                        .unwrap_or(0)
                        .min(item_bytes);
                    let in_flight_f = tick
                        .percent
                        .map(|p| item_files.saturating_mul(u64::from(p)) / 100)
                        .unwrap_or(0)
                        .min(item_files);
                    emit(CoreEvent::TransferProgress {
                        run_id: None,
                        current_item: tick.item.clone(),
                        completed_files: base_f.saturating_add(in_flight_f),
                        total_files,
                        completed_bytes: base_b.saturating_add(in_flight_b),
                        total_bytes,
                        scanning_active: false,
                        skipped_unchanged_files: 0,
                        skipped_unchanged_bytes: 0,
                    });
                    emit(CoreEvent::QueueItemUpdated {
                        run_id: None,
                        item_id: item_id.clone(),
                        label: name.clone(),
                        status: "transferring".to_string(),
                        completed_files: in_flight_f,
                        total_files: item_files,
                        completed_bytes: in_flight_b,
                        total_bytes: item_bytes,
                        skipped_unchanged_files: 0,
                        skipped_unchanged_bytes: 0,
                        error_skips: 0,
                        current_file: Some(tick.item),
                    });
                })
                .await?;

            completed_files = completed_files.saturating_add(item_files);
            completed_bytes = completed_bytes.saturating_add(item_bytes);
            emit(CoreEvent::TransferProgress {
                run_id: None,
                current_item: dest.to_string(),
                completed_files,
                total_files,
                completed_bytes,
                total_bytes,
                scanning_active: false,
                skipped_unchanged_files: 0,
                skipped_unchanged_bytes: 0,
            });
            emit(CoreEvent::QueueItemUpdated {
                run_id: None,
                item_id,
                label: name,
                status: "completed".to_string(),
                completed_files: item_files,
                total_files: item_files,
                completed_bytes: item_bytes,
                total_bytes: item_bytes,
                skipped_unchanged_files: 0,
                skipped_unchanged_bytes: 0,
                error_skips: 0,
                current_file: None,
            });
        }

        Ok::<BatchTransferSummary, keepdroid_core::CoreError>(BatchTransferSummary {
            completed_files,
            total_files,
            bytes_transferred: completed_bytes,
            warnings: Vec::new(),
        })
    }
    .await;

    result.map_err(|e| e.to_string())
}

#[tauri::command]
async fn files_mkdir(serial: String, remote_dir: String) -> Result<(), String> {
    let backend = open_backend()?;
    let parsed_serial = DeviceSerial::parse(serial).map_err(|e| e.to_string())?;
    let remote = RemotePath::parse(remote_dir).map_err(|e| e.to_string())?;
    let cancel = CancelToken::new();
    create_folder(&backend, &parsed_serial, &remote, &cancel)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn files_rename(serial: String, from: String, to: String) -> Result<(), String> {
    let backend = open_backend()?;
    let parsed_serial = DeviceSerial::parse(serial).map_err(|e| e.to_string())?;
    let from_path = RemotePath::parse(from).map_err(|e| e.to_string())?;
    let to_path = RemotePath::parse(to).map_err(|e| e.to_string())?;
    let cancel = CancelToken::new();
    rename_entry(&backend, &parsed_serial, &from_path, &to_path, &cancel)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn files_delete(serial: String, target: String) -> Result<(), String> {
    let backend = open_backend()?;
    let parsed_serial = DeviceSerial::parse(serial).map_err(|e| e.to_string())?;
    let remote = RemotePath::parse(target).map_err(|e| e.to_string())?;
    let cancel = CancelToken::new();
    delete_entry(&backend, &parsed_serial, &remote, &cancel)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn files_preview(
    serial: String,
    remote_file: String,
    known_size_bytes: u64,
) -> Result<FilePreview, String> {
    let backend = open_backend()?;
    let parsed_serial = DeviceSerial::parse(serial).map_err(|e| e.to_string())?;
    let remote = RemotePath::parse(remote_file).map_err(|e| e.to_string())?;
    let cancel = CancelToken::new();
    preview_file(&backend, &parsed_serial, &remote, known_size_bytes, &cancel)
        .await
        .map_err(|e| e.to_string())
}

#[cfg(unix)]
#[allow(clippy::unnecessary_cast)]
fn query_volume_space(path: &std::path::Path) -> (Option<u64>, Option<u64>) {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;

    let Ok(c_path) = CString::new(path.as_os_str().as_bytes()) else {
        return (None, None);
    };
    // SAFETY: `libc::statvfs` is a plain C struct of integer fields where all-zeros is a valid
    // initial state, and `c_path.as_ptr()` is a valid NUL-terminated C string for the duration
    // of the call.
    let mut stat: libc::statvfs = unsafe { std::mem::zeroed() };
    let rc = unsafe { libc::statvfs(c_path.as_ptr(), &mut stat) };
    if rc != 0 {
        return (None, None);
    }
    let block_size = if stat.f_frsize > 0 {
        stat.f_frsize as u64
    } else {
        stat.f_bsize as u64
    };
    let available = (stat.f_bavail as u64).saturating_mul(block_size);
    let total = (stat.f_blocks as u64).saturating_mul(block_size);
    (Some(available), Some(total))
}

#[cfg(not(unix))]
fn query_volume_space(_path: &std::path::Path) -> (Option<u64>, Option<u64>) {
    (None, None)
}

#[cfg(target_os = "macos")]
fn discover_external_volumes() -> Vec<LocalVolumeShortcut> {
    const SYSTEM_VOLUMES: &[&str] = &[
        "Recovery",
        "Preboot",
        "VM",
        "Update",
        "Macintosh HD - Data",
        "Macintosh HD",
    ];
    let Ok(read) = std::fs::read_dir("/Volumes") else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in read.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.')
            || name.starts_with("com.apple.")
            || SYSTEM_VOLUMES.iter().any(|s| s.eq_ignore_ascii_case(&name))
        {
            continue;
        }
        let path = entry.path();
        // Skip the root system volume symlink (e.g. `Macintosh HD -> /`).
        if let Ok(link_target) = std::fs::read_link(&path) {
            if link_target == std::path::Path::new("/") {
                continue;
            }
        }
        if path.is_dir() {
            out.push(LocalVolumeShortcut {
                name,
                path: path.to_string_lossy().to_string(),
            });
        }
    }
    out.sort_by_key(|a| a.name.to_lowercase());
    out
}

#[cfg(not(target_os = "macos"))]
fn discover_external_volumes() -> Vec<LocalVolumeShortcut> {
    Vec::new()
}

#[tauri::command]
async fn local_quick_paths() -> Result<LocalQuickPaths, String> {
    tokio::task::spawn_blocking(|| {
        let store = open_store()?;
        let cfg = store.load().unwrap_or_default();
        let home = dirs::home_dir().map(|p| p.to_string_lossy().to_string());
        let desktop = dirs::desktop_dir().map(|p| p.to_string_lossy().to_string());
        let documents = dirs::document_dir().map(|p| p.to_string_lossy().to_string());
        let downloads = dirs::download_dir().map(|p| p.to_string_lossy().to_string());
        let volumes = discover_external_volumes();

        // Default to Desktop (or user-configured backup dir) now that directory reads run off the
        // UI main thread via `spawn_blocking`.
        let default_dir = cfg
            .default_backup_dir
            .filter(|p| p.is_dir())
            .map(|p| p.to_string_lossy().to_string())
            .or_else(|| desktop.clone().filter(|p| PathBuf::from(p).is_dir()))
            .or_else(|| home.clone())
            .or_else(|| documents.clone())
            .unwrap_or_else(|| "/".to_string());

        Ok(LocalQuickPaths {
            default_dir,
            home,
            desktop,
            documents,
            downloads,
            volumes,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn local_list_dir(
    path: String,
    include_hidden: Option<bool>,
) -> Result<LocalDirSnapshot, String> {
    let show_hidden = include_hidden.unwrap_or(false);
    tokio::task::spawn_blocking(move || {
        let dir = PathBuf::from(&path);
        if !dir.is_dir() {
            return Err(format!("directory does not exist: {path}"));
        }
        let (available_bytes, total_bytes) = query_volume_space(&dir);
        let read = std::fs::read_dir(&dir).map_err(|e| e.to_string())?;
        let mut entries = Vec::new();
        for item in read {
            let Ok(entry) = item else { continue };
            let name = entry.file_name().to_string_lossy().to_string();
            if show_hidden {
                // Archive inspection mode retains Android dotfiles (e.g. `.xlDownload`, `.nomedia`)
                // while still hiding KeepDroid metadata and Finder `.DS_Store` noise.
                if keepdroid_core::planner::is_reserved_keepdroid_path(&name)
                    || matches!(name.as_str(), ".DS_Store" | "Thumbs.db" | "desktop.ini")
                {
                    continue;
                }
            } else if name.starts_with('.')
                || keepdroid_core::planner::is_host_metadata_noise(&name)
            {
                continue;
            }
            let Ok(meta) = entry.metadata() else { continue };
            let is_dir = meta.is_dir();
            let full_path = entry.path();
            let is_archive = is_dir
                && (full_path.join(keepdroid_core::META_DIR_NAME).is_dir()
                    || full_path.join("storage").join("emulated").is_dir());
            let mtime_secs = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs() as i64)
                .unwrap_or(0);
            entries.push(LocalDirEntry {
                name,
                path: full_path.to_string_lossy().to_string(),
                is_dir,
                size_bytes: if is_dir { 0 } else { meta.len() },
                mtime_secs,
                is_archive,
            });
        }
        entries.sort_by(|a, b| {
            b.is_dir
                .cmp(&a.is_dir)
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
        });
        Ok(LocalDirSnapshot {
            entries,
            available_bytes,
            total_bytes,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn local_mkdir(path: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let target = PathBuf::from(&path);
        if target.exists() {
            return Err(format!("already exists: {path}"));
        }
        std::fs::create_dir(&target).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn local_rename(from: String, to: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || std::fs::rename(&from, &to).map_err(|e| e.to_string()))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn local_open_in_file_manager(path: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&path)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open")
            .arg(&path)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(windows)]
    {
        std::process::Command::new("explorer")
            .arg(&path)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn copy_text_to_clipboard(text: String) -> Result<(), String> {
    use std::io::Write;
    use std::process::Stdio;

    #[cfg(target_os = "macos")]
    let mut child = std::process::Command::new("pbcopy")
        .stdin(Stdio::piped())
        .spawn()
        .map_err(|e| e.to_string())?;

    #[cfg(windows)]
    let mut child = std::process::Command::new("cmd")
        .args(["/C", "clip"])
        .stdin(Stdio::piped())
        .spawn()
        .map_err(|e| e.to_string())?;

    #[cfg(target_os = "linux")]
    let mut child = std::process::Command::new("wl-copy")
        .stdin(Stdio::piped())
        .spawn()
        .or_else(|_| {
            std::process::Command::new("xclip")
                .args(["-selection", "clipboard"])
                .stdin(Stdio::piped())
                .spawn()
        })
        .map_err(|e| e.to_string())?;

    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(text.as_bytes())
            .map_err(|e| e.to_string())?;
    }
    let status = child.wait().map_err(|e| e.to_string())?;
    if !status.success() {
        return Err("clipboard command exited with non-zero status".to_string());
    }
    Ok(())
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if !(trimmed.starts_with("https://") || trimmed.starts_with("http://")) {
        return Err("only http:// and https:// URLs are allowed".to_string());
    }
    if trimmed.chars().any(|c| {
        c.is_control()
            || c.is_whitespace()
            || matches!(c, '"' | '\'' | '<' | '>' | '`' | '|' | '^' | '%')
    }) {
        return Err("URL contains unsupported characters".to_string());
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(trimmed)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open")
            .arg(trimmed)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(windows)]
    {
        if trimmed.contains('&') {
            return Err("URL contains characters unsafe for Windows shell launch".to_string());
        }
        std::process::Command::new("cmd")
            .args(["/C", "start", "", trimmed])
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Launches the Tauri v2 desktop application.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState::default())
        .setup(|_app| {
            if let Ok(store) = open_store() {
                let locale = store.load().map(|c| c.locale).unwrap_or(Locale::ZhCn);
                let history = HistoryStore::from_config_store(&store);
                let _ = history.mark_interrupted_runs_cancelled("desktop", locale);
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { .. } = event {
                window.state::<AppState>().cancel_current();
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_config,
            save_config,
            get_adb_status,
            get_adb_download_urls,
            install_adb,
            import_adb,
            list_devices,
            wireless_pair,
            wireless_connect,
            wireless_disconnect,
            scan_device_cmd,
            start_backup_cmd,
            cancel_active_operation,
            run_verify_cmd,
            list_history_cmd,
            get_history_report_cmd,
            delete_history_run_cmd,
            list_apps_cmd,
            list_device_packages,
            export_apps_cmd,
            files_storage_roots,
            files_list_dir,
            files_search,
            files_download,
            files_download_batch,
            files_upload,
            files_upload_batch,
            files_mkdir,
            files_rename,
            files_delete,
            files_preview,
            local_quick_paths,
            local_list_dir,
            local_mkdir,
            local_rename,
            local_open_in_file_manager,
            copy_text_to_clipboard,
            open_external_url,
        ])
        .run(tauri::generate_context!())
        .expect("error while running KeepDroid desktop application");
}
