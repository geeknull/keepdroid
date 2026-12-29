//! Guided Android `platform-tools` downloader, safe ZIP extractor, and manual importer.

use std::fs::{self, File};
use std::io::{self, Write};
use std::path::{Component, Path, PathBuf};
use std::time::Duration;

use chrono::Utc;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use zip::ZipArchive;

use crate::adb::discovery::{adb_binary_name, validate_adb_binary};
use crate::cancel::CancelToken;
use crate::config::{ConfigStore, DownloadChannel};
use crate::error::{CoreError, CoreResult};
use crate::events::{CoreEvent, EventSink, LogLevel};
use crate::i18n::Locale;

const GLOBAL_BASE: &str = "https://dl.google.com/android/repository";
const CHINA_OFFICIAL_CDN_BASE: &str = "https://googledownloads.cn/android/repository";
const CHINA_TENCENT_MIRROR_BASE: &str = "https://mirrors.cloud.tencent.com/AndroidSDK";

/// Metadata describing a candidate `platform-tools` download mirror.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DownloadSourceInfo {
    /// Human-readable source label.
    pub label: String,
    /// Full archive URL.
    pub url: String,
}

/// Result returned after installing or importing `adb`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct InstallOutcome {
    /// Installed `adb` binary path.
    pub adb_path: PathBuf,
    /// Verified `adb version` headline.
    pub version: String,
    /// URL or local file path that supplied the binary.
    pub source: String,
}

/// Returns the platform-specific `platform-tools` archive filename.
pub fn platform_tools_archive_name() -> &'static str {
    if cfg!(target_os = "macos") {
        "platform-tools-latest-darwin.zip"
    } else if cfg!(windows) {
        "platform-tools-latest-windows.zip"
    } else {
        "platform-tools-latest-linux.zip"
    }
}

/// Resolves ordered download candidate URLs for the requested channel and locale.
pub fn resolve_download_urls(channel: &DownloadChannel, locale: Locale) -> Vec<DownloadSourceInfo> {
    let archive = platform_tools_archive_name();
    let global_official = DownloadSourceInfo {
        label: locale
            .pick(
                "Google Global Official (dl.google.com)",
                "Google 全球官方源 (dl.google.com)",
            )
            .to_string(),
        url: format!("{GLOBAL_BASE}/{archive}"),
    };
    let china_cdn = DownloadSourceInfo {
        label: locale
            .pick(
                "Google China Official CDN (googledownloads.cn)",
                "Google 官方大陆直连 (googledownloads.cn)",
            )
            .to_string(),
        url: format!("{CHINA_OFFICIAL_CDN_BASE}/{archive}"),
    };
    let tencent_mirror = DownloadSourceInfo {
        label: locale
            .pick(
                "Tencent Cloud Open-Source Mirror",
                "腾讯云开源镜像 (mirrors.cloud.tencent.com)",
            )
            .to_string(),
        url: format!("{CHINA_TENCENT_MIRROR_BASE}/{archive}"),
    };

    match channel {
        DownloadChannel::CustomUrl { url } => vec![DownloadSourceInfo {
            label: locale.pick("Custom URL", "自定义地址").to_string(),
            url: url.trim().to_string(),
        }],
        DownloadChannel::GlobalOfficial => vec![global_official],
        DownloadChannel::ChinaFast => vec![china_cdn, tencent_mirror, global_official],
        DownloadChannel::Auto => {
            if locale.is_zh() {
                vec![global_official, china_cdn, tencent_mirror]
            } else {
                vec![global_official, china_cdn]
            }
        }
    }
}

/// Downloads and extracts Android `platform-tools` into `~/.keepdroid/tools/platform-tools/`.
pub async fn install_platform_tools(
    store: &ConfigStore,
    channel: &DownloadChannel,
    proxy_url: Option<&str>,
    locale: Locale,
    cancel: &CancelToken,
    sink: &dyn EventSink,
) -> CoreResult<InstallOutcome> {
    let candidates = resolve_download_urls(channel, locale);
    if candidates.is_empty() || candidates[0].url.is_empty() {
        return Err(CoreError::DownloadFailed {
            detail: "no valid download URL configured".to_string(),
        });
    }

    // Keep connect timeout short so unreachable global endpoints fail over quickly to regional mirrors.
    let mut builder = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(5))
        .read_timeout(Duration::from_secs(60))
        .user_agent("KeepDroid/0.1");

    if let Some(proxy_raw) = proxy_url.map(str::trim).filter(|s| !s.is_empty()) {
        let proxy = reqwest::Proxy::all(proxy_raw).map_err(|err| CoreError::DownloadFailed {
            detail: format!("invalid proxy `{proxy_raw}`: {err}"),
        })?;
        builder = builder.proxy(proxy);
    }

    let client = builder.build().map_err(|err| CoreError::DownloadFailed {
        detail: format!("failed to initialize HTTP client: {err}"),
    })?;

    fs::create_dir_all(store.tools_dir())?;
    let mut errors: Vec<String> = Vec::new();

    for source in candidates {
        cancel.check()?;
        sink.emit(CoreEvent::StageChanged {
            run_id: None,
            stage: "downloading_adb".to_string(),
            message: format!("Downloading platform-tools from {}", source.label),
            timestamp: Utc::now(),
        });

        let tmp_zip = store.tools_dir().join(format!(
            "download-{}.zip.part",
            uuid::Uuid::new_v4().simple()
        ));

        match download_to_file(&client, &source.url, &tmp_zip, cancel, sink).await {
            Ok(()) => {
                let outcome = extract_platform_tools_zip(&tmp_zip, &store.tools_dir(), &source.url);
                let _ = fs::remove_file(&tmp_zip);
                return outcome;
            }
            Err(CoreError::Cancelled) => {
                let _ = fs::remove_file(&tmp_zip);
                return Err(CoreError::Cancelled);
            }
            Err(err) => {
                let _ = fs::remove_file(&tmp_zip);
                let msg = format!("{} ({}): {err}", source.label, source.url);
                sink.emit(CoreEvent::Log {
                    run_id: None,
                    level: LogLevel::Warn,
                    message: msg.clone(),
                    timestamp: Utc::now(),
                });
                errors.push(msg);
            }
        }
    }

    Err(CoreError::DownloadFailed {
        detail: errors.join("; "),
    })
}

/// Imports either a locally downloaded `platform-tools*.zip` archive or an existing `adb` executable.
pub fn import_adb_artifact(
    store: &ConfigStore,
    artifact_path: &Path,
) -> CoreResult<InstallOutcome> {
    if !artifact_path.is_file() {
        return Err(CoreError::InvalidArgument {
            detail: format!("file does not exist: {}", artifact_path.display()),
        });
    }

    let is_zip = artifact_path
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("zip"));

    if is_zip {
        fs::create_dir_all(store.tools_dir())?;
        return extract_platform_tools_zip(
            artifact_path,
            &store.tools_dir(),
            &artifact_path.display().to_string(),
        );
    }

    let version = validate_adb_binary(artifact_path)?;
    Ok(InstallOutcome {
        adb_path: artifact_path.to_path_buf(),
        version,
        source: artifact_path.display().to_string(),
    })
}

/// Safely extracts a `platform-tools` ZIP archive with Zip Slip validation and verifies `adb version`.
pub fn extract_platform_tools_zip(
    zip_path: &Path,
    tools_dir: &Path,
    source_label: &str,
) -> CoreResult<InstallOutcome> {
    let file = File::open(zip_path)?;
    let mut archive = ZipArchive::new(file).map_err(|err| CoreError::ArchiveSecurityError {
        detail: format!("failed to open ZIP archive: {err}"),
    })?;

    let staging_dir = tools_dir.join(format!("staging-{}", uuid::Uuid::new_v4().simple()));
    fs::create_dir_all(&staging_dir)?;

    let extract_result = (|| -> CoreResult<()> {
        for index in 0..archive.len() {
            let mut entry =
                archive
                    .by_index(index)
                    .map_err(|err| CoreError::ArchiveSecurityError {
                        detail: format!("failed to read ZIP entry #{index}: {err}"),
                    })?;

            let enclosed =
                entry
                    .enclosed_name()
                    .ok_or_else(|| CoreError::ArchiveSecurityError {
                        detail: format!(
                            "zip slip path traversal rejected: {}",
                            entry
                                .name()
                                .unwrap_or_else(|_| String::from_utf8_lossy(entry.name_raw()))
                        ),
                    })?;

            if enclosed
                .components()
                .any(|c| matches!(c, Component::ParentDir | Component::RootDir))
            {
                return Err(CoreError::ArchiveSecurityError {
                    detail: format!("unsafe archive path rejected: {}", enclosed.display()),
                });
            }

            let out_path = staging_dir.join(enclosed);
            if entry.is_dir() {
                fs::create_dir_all(&out_path)?;
            } else {
                if let Some(parent) = out_path.parent() {
                    fs::create_dir_all(parent)?;
                }
                let mut out_file = File::create(&out_path)?;
                io::copy(&mut entry, &mut out_file)?;

                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let mode = entry.unix_mode().unwrap_or(0o644);
                    let is_bin = out_path
                        .file_name()
                        .and_then(|n| n.to_str())
                        .is_some_and(|n| {
                            matches!(
                                n,
                                "adb"
                                    | "fastboot"
                                    | "mke2fs"
                                    | "make_f2fs"
                                    | "sqlite3"
                                    | "dmtracedump"
                                    | "etc1tool"
                                    | "hprof-conv"
                            )
                        });
                    let final_mode = if is_bin { mode | 0o755 } else { mode };
                    fs::set_permissions(&out_path, fs::Permissions::from_mode(final_mode))?;
                }
            }
        }
        Ok(())
    })();

    if let Err(err) = extract_result {
        let _ = fs::remove_dir_all(&staging_dir);
        return Err(err);
    }

    let extracted_root = if staging_dir.join("platform-tools").is_dir() {
        staging_dir.join("platform-tools")
    } else {
        staging_dir.clone()
    };

    let candidate_adb = extracted_root.join(adb_binary_name());
    let version = match validate_adb_binary(&candidate_adb) {
        Ok(ver) => ver,
        Err(err) => {
            let _ = fs::remove_dir_all(&staging_dir);
            return Err(err);
        }
    };

    let target_dir = tools_dir.join("platform-tools");
    if target_dir.exists() {
        fs::remove_dir_all(&target_dir)?;
    }
    fs::rename(&extracted_root, &target_dir)?;
    let _ = fs::remove_dir_all(&staging_dir);

    let final_adb = target_dir.join(adb_binary_name());
    Ok(InstallOutcome {
        adb_path: final_adb,
        version,
        source: source_label.to_string(),
    })
}

async fn download_to_file(
    client: &reqwest::Client,
    url: &str,
    dest: &Path,
    cancel: &CancelToken,
    sink: &dyn EventSink,
) -> CoreResult<()> {
    let response = client
        .get(url)
        .send()
        .await
        .map_err(|err| CoreError::DownloadFailed {
            detail: err.to_string(),
        })?;

    if !response.status().is_success() {
        return Err(CoreError::DownloadFailed {
            detail: format!("HTTP {}", response.status()),
        });
    }

    let total_bytes = response.content_length().unwrap_or(0);
    let mut file = File::create(dest)?;
    let mut downloaded: u64 = 0;
    let mut stream = response.bytes_stream();

    while let Some(chunk_res) = tokio::select! {
        _ = cancel.cancelled() => return Err(CoreError::Cancelled),
        item = stream.next() => item,
    } {
        let chunk = chunk_res.map_err(|err| CoreError::DownloadFailed {
            detail: format!("stream interrupted: {err}"),
        })?;
        file.write_all(&chunk)?;
        downloaded += chunk.len() as u64;
        sink.emit(CoreEvent::TransferProgress {
            run_id: None,
            current_item: url.to_string(),
            completed_files: 0,
            total_files: 1,
            completed_bytes: downloaded,
            total_bytes,
            scanning_active: false,
            skipped_unchanged_files: 0,
            skipped_unchanged_bytes: 0,
        });
    }

    file.flush()?;
    Ok(())
}
