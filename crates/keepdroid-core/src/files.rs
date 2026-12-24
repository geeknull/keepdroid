//! Companion phone file manager isolated from the read-only backup pipeline.

use std::path::Path;

use base64::Engine;

use crate::adb::backend::{DeviceBackend, DirListing};
use crate::cancel::CancelToken;
use crate::error::{CoreError, CoreResult};
use crate::types::{DeviceSerial, FilePreview, RemoteDirEntry, RemoteEntryKind, RemotePath};

/// Maximum inline preview size for text/JSON/code files (2 MiB).
pub const MAX_TEXT_PREVIEW_BYTES: u64 = 2 * 1024 * 1024;

/// Maximum inline preview size for images, audio, and video (32 MiB).
pub const MAX_MEDIA_PREVIEW_BYTES: u64 = 32 * 1024 * 1024;

/// Lists direct entries in any readable directory on the Android device (including `/`).
pub async fn list_directory(
    backend: &dyn DeviceBackend,
    serial: &DeviceSerial,
    dir: &RemotePath,
    cancel: &CancelToken,
) -> CoreResult<DirListing> {
    backend.list_dir(serial, dir, cancel).await
}

/// Searches filenames case-insensitively beneath `root` (bounded best-effort scan).
pub async fn search_entries(
    backend: &dyn DeviceBackend,
    serial: &DeviceSerial,
    root: &RemotePath,
    query: &str,
    max_results: usize,
    cancel: &CancelToken,
) -> CoreResult<Vec<RemoteDirEntry>> {
    let needle = query.trim().to_lowercase();
    if needle.is_empty() {
        return Ok(Vec::new());
    }

    let prune_paths = if root.is_root() {
        vec![
            RemotePath::parse("/proc").expect("static path"),
            RemotePath::parse("/sys").expect("static path"),
            RemotePath::parse("/dev").expect("static path"),
            RemotePath::parse("/storage/self").expect("static path"),
            RemotePath::parse("/mnt/runtime").expect("static path"),
            RemotePath::parse("/mnt/pass_through").expect("static path"),
            RemotePath::parse("/mnt/user").expect("static path"),
        ]
    } else {
        Vec::new()
    };

    let manifest = backend
        .scan_tree(serial, root, &prune_paths, cancel)
        .await?;

    let mut matches = Vec::new();
    for dir in manifest.directories {
        if dir == *root {
            continue;
        }
        let name = dir.file_name();
        if name.to_lowercase().contains(&needle) {
            matches.push(RemoteDirEntry {
                name: name.to_string(),
                path: dir,
                kind: RemoteEntryKind::Directory,
                size_bytes: 0,
                mtime_secs: 0,
                permissions: None,
                symlink_target: None,
                accessible: Some(true),
            });
            if matches.len() >= max_results {
                return Ok(matches);
            }
        }
    }

    for file in manifest.files {
        let name = file.path.file_name();
        if name.to_lowercase().contains(&needle) {
            matches.push(RemoteDirEntry {
                name: name.to_string(),
                path: file.path,
                kind: RemoteEntryKind::File,
                size_bytes: file.size_bytes,
                mtime_secs: file.mtime_secs,
                permissions: None,
                symlink_target: None,
                accessible: Some(true),
            });
            if matches.len() >= max_results {
                return Ok(matches);
            }
        }
    }

    Ok(matches)
}

/// Downloads a remote file or directory to a local host path.
pub async fn download_path(
    backend: &dyn DeviceBackend,
    serial: &DeviceSerial,
    remote: &RemotePath,
    local_dest: &Path,
    is_dir: bool,
    cancel: &CancelToken,
) -> CoreResult<()> {
    download_path_with_progress(backend, serial, remote, local_dest, is_dir, cancel, &|_| {}).await
}

/// Downloads a remote file or directory to a local host path while forwarding streaming ticks.
pub async fn download_path_with_progress(
    backend: &dyn DeviceBackend,
    serial: &DeviceSerial,
    remote: &RemotePath,
    local_dest: &Path,
    is_dir: bool,
    cancel: &CancelToken,
    on_tick: &(dyn Fn(crate::adb::backend::TransferProgressTick) + Send + Sync),
) -> CoreResult<()> {
    let outcome = if is_dir {
        backend
            .pull_dir_stream(serial, remote, local_dest, cancel, on_tick)
            .await?
    } else {
        backend
            .pull_file(serial, remote, local_dest, cancel)
            .await?
    };

    if !outcome.succeeded {
        return Err(CoreError::AdbCommandFailed {
            command: format!("adb pull {remote}"),
            exit_code: None,
            stderr: outcome.error_output,
        });
    }
    Ok(())
}

/// Uploads a host file or directory to a remote Android path.
pub async fn upload_path(
    backend: &dyn DeviceBackend,
    serial: &DeviceSerial,
    local_src: &Path,
    remote_dest: &RemotePath,
    cancel: &CancelToken,
) -> CoreResult<()> {
    if !local_src.exists() {
        return Err(CoreError::InvalidArgument {
            detail: format!("local source does not exist: {}", local_src.display()),
        });
    }
    backend
        .push_path(serial, local_src, remote_dest, cancel)
        .await
}

/// Creates a remote directory (including missing parents).
pub async fn create_folder(
    backend: &dyn DeviceBackend,
    serial: &DeviceSerial,
    remote_dir: &RemotePath,
    cancel: &CancelToken,
) -> CoreResult<()> {
    backend.mkdir(serial, remote_dir, cancel).await
}

/// Renames or moves a remote file or directory.
pub async fn rename_entry(
    backend: &dyn DeviceBackend,
    serial: &DeviceSerial,
    from: &RemotePath,
    to: &RemotePath,
    cancel: &CancelToken,
) -> CoreResult<()> {
    backend.rename(serial, from, to, cancel).await
}

/// Deletes a remote file or directory after explicit user confirmation.
pub async fn delete_entry(
    backend: &dyn DeviceBackend,
    serial: &DeviceSerial,
    target: &RemotePath,
    cancel: &CancelToken,
) -> CoreResult<()> {
    backend.remove(serial, target, cancel).await
}

/// Loads a size-capped inline preview for text, image, audio, or small video files.
pub async fn preview_file(
    backend: &dyn DeviceBackend,
    serial: &DeviceSerial,
    remote_file: &RemotePath,
    known_size_bytes: u64,
    cancel: &CancelToken,
) -> CoreResult<FilePreview> {
    let (category, mime) = detect_preview_mime(remote_file.file_name());
    match category {
        PreviewCategory::Text => {
            if known_size_bytes > MAX_TEXT_PREVIEW_BYTES {
                return Ok(FilePreview::TooLarge {
                    size_bytes: known_size_bytes,
                    limit_bytes: MAX_TEXT_PREVIEW_BYTES,
                    mime: mime.to_string(),
                });
            }
            let bytes = backend
                .read_file_bytes(serial, remote_file, MAX_TEXT_PREVIEW_BYTES, cancel)
                .await?;
            let content = String::from_utf8_lossy(&bytes).into_owned();
            Ok(FilePreview::Text {
                content,
                mime: mime.to_string(),
                size_bytes: known_size_bytes.max(bytes.len() as u64),
            })
        }
        PreviewCategory::Media => {
            if known_size_bytes > MAX_MEDIA_PREVIEW_BYTES {
                return Ok(FilePreview::TooLarge {
                    size_bytes: known_size_bytes,
                    limit_bytes: MAX_MEDIA_PREVIEW_BYTES,
                    mime: mime.to_string(),
                });
            }
            let bytes = backend
                .read_file_bytes(serial, remote_file, MAX_MEDIA_PREVIEW_BYTES, cancel)
                .await?;
            let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
            Ok(FilePreview::DataUri {
                mime: mime.to_string(),
                data_uri: format!("data:{mime};base64,{encoded}"),
                size_bytes: known_size_bytes.max(bytes.len() as u64),
            })
        }
        PreviewCategory::Unsupported => Ok(FilePreview::Unsupported {
            mime: mime.to_string(),
            size_bytes: known_size_bytes,
        }),
    }
}

enum PreviewCategory {
    Text,
    Media,
    Unsupported,
}

fn detect_preview_mime(file_name: &str) -> (PreviewCategory, &'static str) {
    let ext = file_name
        .rsplit_once('.')
        .map(|(_, e)| e.to_lowercase())
        .unwrap_or_default();

    match ext.as_str() {
        "txt" | "log" | "md" | "markdown" | "ini" | "cfg" | "conf" | "prop" | "csv" | "tsv" => {
            (PreviewCategory::Text, "text/plain")
        }
        "json" | "jsonl" => (PreviewCategory::Text, "application/json"),
        "xml" | "html" | "htm" | "svg" => (PreviewCategory::Text, "text/xml"),
        "yaml" | "yml" | "toml" | "sh" | "rs" | "ts" | "tsx" | "js" | "py" | "kt" | "java" => {
            (PreviewCategory::Text, "text/plain")
        }
        "png" => (PreviewCategory::Media, "image/png"),
        "jpg" | "jpeg" => (PreviewCategory::Media, "image/jpeg"),
        "webp" => (PreviewCategory::Media, "image/webp"),
        "gif" => (PreviewCategory::Media, "image/gif"),
        "bmp" => (PreviewCategory::Media, "image/bmp"),
        "mp3" => (PreviewCategory::Media, "audio/mpeg"),
        "m4a" | "aac" => (PreviewCategory::Media, "audio/mp4"),
        "wav" => (PreviewCategory::Media, "audio/wav"),
        "ogg" => (PreviewCategory::Media, "audio/ogg"),
        "mp4" => (PreviewCategory::Media, "video/mp4"),
        "webm" => (PreviewCategory::Media, "video/webm"),
        _ => (PreviewCategory::Unsupported, "application/octet-stream"),
    }
}
