//! Four-tier automatic discovery and validation for the `adb` executable.

use std::path::{Path, PathBuf};
use std::process::Command;

use crate::config::{ConfigStore, KeepDroidConfig};
use crate::error::{CoreError, CoreResult};
use crate::types::AdbStatus;

/// Platform-specific `adb` executable file name.
pub fn adb_binary_name() -> &'static str {
    if cfg!(windows) {
        "adb.exe"
    } else {
        "adb"
    }
}

/// Validates that `path` points to a runnable `adb` executable and returns its version headline.
pub fn validate_adb_binary(path: &Path) -> CoreResult<String> {
    if !path.is_file() {
        return Err(CoreError::InvalidAdbBinary {
            path: path.to_path_buf(),
            reason: "file does not exist".to_string(),
        });
    }

    let output =
        Command::new(path)
            .arg("version")
            .output()
            .map_err(|err| CoreError::InvalidAdbBinary {
                path: path.to_path_buf(),
                reason: format!("failed to execute: {err}"),
            })?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(CoreError::InvalidAdbBinary {
            path: path.to_path_buf(),
            reason: if stderr.is_empty() {
                format!("exited with status {:?}", output.status.code())
            } else {
                stderr
            },
        });
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    let headline = stdout
        .lines()
        .find(|line| !line.trim().is_empty())
        .unwrap_or("Android Debug Bridge")
        .trim()
        .to_string();

    if !headline.to_lowercase().contains("android debug bridge")
        && !stdout.to_lowercase().contains("version")
    {
        return Err(CoreError::InvalidAdbBinary {
            path: path.to_path_buf(),
            reason: format!("unexpected version output: `{headline}`"),
        });
    }

    Ok(headline)
}

/// Discovers the highest-priority working `adb` executable using the four-tier lookup order:
/// 1. User-configured path (`config.json`)
/// 2. App-managed directory (`~/.keepdroid/tools/platform-tools/adb`)
/// 3. System `PATH`
/// 4. Common platform SDK and package-manager locations
pub fn inspect_adb_status(store: &ConfigStore, config: &KeepDroidConfig) -> AdbStatus {
    let mut diagnostic: Option<String> = None;

    if let Some(configured) = &config.adb_path {
        match validate_adb_binary(configured) {
            Ok(version) => {
                return AdbStatus {
                    available: true,
                    path: Some(configured.clone()),
                    source: Some("config".to_string()),
                    version: Some(version),
                    diagnostic: None,
                };
            }
            Err(err) => {
                diagnostic = Some(err.to_string());
            }
        }
    }

    let managed = store
        .tools_dir()
        .join("platform-tools")
        .join(adb_binary_name());
    if let Ok(version) = validate_adb_binary(&managed) {
        return AdbStatus {
            available: true,
            path: Some(managed),
            source: Some("managed".to_string()),
            version: Some(version),
            diagnostic,
        };
    }

    if let Some(path_hit) = find_in_path() {
        if let Ok(version) = validate_adb_binary(&path_hit) {
            return AdbStatus {
                available: true,
                path: Some(path_hit),
                source: Some("path".to_string()),
                version: Some(version),
                diagnostic,
            };
        }
    }

    for candidate in common_adb_locations() {
        if let Ok(version) = validate_adb_binary(&candidate) {
            return AdbStatus {
                available: true,
                path: Some(candidate),
                source: Some("common".to_string()),
                version: Some(version),
                diagnostic,
            };
        }
    }

    AdbStatus {
        available: false,
        path: None,
        source: None,
        version: None,
        diagnostic,
    }
}

/// Resolves a working `adb` executable path or returns [`CoreError::AdbNotFound`].
pub fn discover_adb(store: &ConfigStore, config: &KeepDroidConfig) -> CoreResult<PathBuf> {
    let status = inspect_adb_status(store, config);
    status.path.ok_or(CoreError::AdbNotFound)
}

fn find_in_path() -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    let bin = adb_binary_name();
    for dir in std::env::split_paths(&path_var) {
        let candidate = dir.join(bin);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

fn common_adb_locations() -> Vec<PathBuf> {
    let mut locations = Vec::new();
    let bin = adb_binary_name();

    if let Some(home) = dirs::home_dir() {
        locations.push(
            home.join("Library")
                .join("Android")
                .join("sdk")
                .join("platform-tools")
                .join(bin),
        );
        locations.push(
            home.join("Android")
                .join("Sdk")
                .join("platform-tools")
                .join(bin),
        );
    }

    if cfg!(target_os = "macos") {
        locations.push(PathBuf::from("/opt/homebrew/bin/adb"));
        locations.push(PathBuf::from("/usr/local/bin/adb"));
    } else if cfg!(target_os = "linux") {
        locations.push(PathBuf::from("/usr/bin/adb"));
        locations.push(PathBuf::from("/usr/local/bin/adb"));
    } else if cfg!(windows) {
        if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
            locations.push(
                PathBuf::from(local_app_data)
                    .join("Android")
                    .join("Sdk")
                    .join("platform-tools")
                    .join(bin),
            );
        }
    }

    locations
}
