//! Installed third-party app inventory (`installed-apps.json`) and optional split-APK exporter.

use std::fs;
use std::path::Path;

use crate::adb::backend::DeviceBackend;
use crate::cancel::CancelToken;
use crate::error::CoreResult;
use crate::types::{
    AppExportSummary, DeviceSerial, InstalledApp, SkipReason, SkippedEntry, INSTALLED_APPS_FILE,
    META_DIR_NAME,
};

/// Lists installed third-party Android applications with their APK paths.
pub async fn list_installed_apps(
    backend: &dyn DeviceBackend,
    serial: &DeviceSerial,
    cancel: &CancelToken,
) -> CoreResult<Vec<InstalledApp>> {
    backend.list_third_party_apps(serial, cancel).await
}

/// Exports third-party app inventory into `<backup_dir>/_keepdroid_meta/installed-apps.json`
/// and optionally pulls each package's APK files (including split APKs) into
/// `<backup_dir>/_keepdroid_meta/apks/<package>/`.
pub async fn export_apps(
    backend: &dyn DeviceBackend,
    serial: &DeviceSerial,
    backup_dir: &Path,
    export_apks: bool,
    cancel: &CancelToken,
) -> CoreResult<AppExportSummary> {
    let apps = backend.list_third_party_apps(serial, cancel).await?;
    let meta_dir = backup_dir.join(META_DIR_NAME);
    fs::create_dir_all(&meta_dir)?;

    let inventory_file = meta_dir.join(INSTALLED_APPS_FILE);
    let json = serde_json::to_string_pretty(&apps).map_err(|err| {
        crate::error::CoreError::Io(std::io::Error::other(format!(
            "failed to serialize app inventory: {err}"
        )))
    })?;
    fs::write(&inventory_file, json)?;

    let mut summary = AppExportSummary {
        app_count: apps.len(),
        apks_exported: 0,
        skipped: Vec::new(),
        inventory_file: Some(inventory_file),
    };

    if export_apks {
        let apks_root = meta_dir.join("apks");
        fs::create_dir_all(&apks_root)?;
        for app in &apps {
            cancel.check()?;
            let pkg_dir = apks_root.join(&app.package_name);
            for apk_path in &app.apk_paths {
                cancel.check()?;
                let local_apk = pkg_dir.join(apk_path.file_name());
                let outcome = backend
                    .pull_file(serial, apk_path, &local_apk, cancel)
                    .await?;
                if outcome.succeeded {
                    summary.apks_exported += 1;
                } else {
                    summary.skipped.push(SkippedEntry {
                        path: apk_path.clone(),
                        reason: outcome.skip_reason.unwrap_or(SkipReason::PermissionDenied),
                        detail: Some(outcome.error_output),
                    });
                }
            }
        }
    }

    Ok(summary)
}
