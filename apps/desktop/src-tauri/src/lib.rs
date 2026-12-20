//! Thin Tauri v2 command host delegating all operations to `droidark-core`.

use std::path::PathBuf;
use std::sync::Mutex;

use droidark_core::adb::backend::DeviceBackend;
use droidark_core::adb::discovery::{discover_adb, inspect_adb_status};
use droidark_core::adb::installer::{
    import_adb_artifact, install_platform_tools, resolve_download_urls, DownloadSourceInfo,
    InstallOutcome,
};
use droidark_core::adb::AdbCliBackend;
use droidark_core::apps::{export_apps, list_installed_apps};
use droidark_core::backup::run_backup;
use droidark_core::config::{ConfigStore, DownloadChannel, DroidArkConfig};
use droidark_core::events::CallbackEventSink;
use droidark_core::files::{
    create_folder, delete_entry, download_path, list_directory, preview_file, rename_entry,
    search_entries, upload_path,
};
use droidark_core::history::HistoryStore;
use droidark_core::i18n::Locale;
use droidark_core::scanner::{discover_user_storage_roots, resolve_online_device, scan_device};
use droidark_core::verify::run_and_record_verification;
use droidark_core::{
    AdbStatus, AppExportSummary, BackupRequest, CancelToken, DeviceInfo, DeviceSerial, FilePreview,
    InstalledApp, RemoteDirEntry, RemotePath, RunId, RunRecord, ScanReport, ScanScope,
    StorageRootKind, VerifyRequest,
};
use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

/// Event channel emitted from `droidark-core` to the Desktop frontend.
pub const CORE_EVENT_NAME: &str = "droidark://event";

/// Shared Tauri state holding the cancellation token for the currently active long operation.
#[derive(Default)]
pub struct AppState {
    active_cancel: Mutex<Option<CancelToken>>,
}

impl AppState {
    fn register_token(&self) -> CancelToken {
        let token = CancelToken::new();
        if let Ok(mut guard) = self.active_cancel.lock() {
            *guard = Some(token.clone());
        }
        token
    }

    fn clear_token(&self) {
        if let Ok(mut guard) = self.active_cancel.lock() {
            *guard = None;
        }
    }

    fn cancel_current(&self) -> bool {
        if let Ok(guard) = self.active_cancel.lock() {
            if let Some(token) = guard.as_ref() {
                token.cancel();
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
fn get_config() -> Result<DroidArkConfig, String> {
    let store = open_store()?;
    store.load().map_err(|e| e.to_string())
}

#[tauri::command]
fn save_config(config: DroidArkConfig) -> Result<DroidArkConfig, String> {
    let store = open_store()?;
    store.save(&config).map_err(|e| e.to_string())?;
    Ok(config)
}

#[tauri::command]
fn get_adb_status() -> Result<AdbStatus, String> {
    let store = open_store()?;
    let config = store.load().map_err(|e| e.to_string())?;
    Ok(inspect_adb_status(&store, &config))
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
    let token = state.register_token();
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
    state.clear_token();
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
    let token = state.register_token();
    let app_clone = app.clone();
    let sink = CallbackEventSink::new(move |event| {
        let _ = app_clone.emit(CORE_EVENT_NAME, &event);
    });

    let result = async {
        let device = resolve_online_device(&backend, Some(&parsed_serial), &token).await?;
        let detailed = scan_device(&backend, &device, &scope, locale, &token, &sink).await?;
        Ok::<ScanReport, droidark_core::CoreError>(detailed.report)
    }
    .await;

    state.clear_token();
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
    let token = state.register_token();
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

    state.clear_token();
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
    let token = state.register_token();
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

    state.clear_token();
    result.map_err(|e| e.to_string())
}

#[tauri::command]
fn list_history_cmd() -> Result<Vec<RunRecord>, String> {
    let store = open_store()?;
    HistoryStore::from_config_store(&store)
        .list_runs()
        .map_err(|e| e.to_string())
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

/// Launches the Tauri v2 desktop application.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState::default())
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
            export_apps_cmd,
            files_storage_roots,
            files_list_dir,
            files_search,
            files_download,
            files_upload,
            files_mkdir,
            files_rename,
            files_delete,
            files_preview,
        ])
        .run(tauri::generate_context!())
        .expect("error while running DroidArk desktop application");
}
