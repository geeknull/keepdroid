//! Persistent configuration store under `~/.keepdroid/config.json`.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::error::{CoreError, CoreResult};
use crate::i18n::Locale;
use crate::types::{IncrementalCompareMode, VerifyLevel};

/// Environment variable that overrides the default `~/.keepdroid` home directory.
pub const KEEPDROID_HOME_ENV: &str = "KEEPDROID_HOME";

/// Preferred download channel for automatic `platform-tools` installation.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum DownloadChannel {
    /// Picks China-accessible mirrors when locale is `zh-CN` and global official otherwise.
    #[default]
    Auto,
    /// Official Google repository (`dl.google.com`).
    GlobalOfficial,
    /// China-accessible official CDN (`googledownloads.cn`) with Tencent Cloud mirror fallback.
    ChinaFast,
    /// Explicit user-provided ZIP URL.
    CustomUrl {
        /// Full HTTP or HTTPS URL to a `platform-tools` ZIP archive.
        url: String,
    },
}

/// Desktop UI color scheme preference.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ThemePreference {
    /// Follow the host operating system appearance.
    #[default]
    System,
    /// Always use light theme.
    Light,
    /// Always use dark theme.
    Dark,
}

/// Desktop UI color skin preset (combines cleanly with light and dark modes).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ColorSkin {
    /// Android ecosystem emerald green matching the KeepDroid mark.
    #[default]
    Android,
    /// Classic macOS blue accent.
    Blue,
    /// Pure achromatic monochrome grayscale.
    Mono,
}

/// Persistent user configuration shared between CLI and Desktop.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct KeepDroidConfig {
    /// Active UI and CLI language.
    #[serde(default = "Locale::detect_from_env")]
    pub locale: Locale,
    /// Optional explicit path to an `adb` binary (highest discovery priority).
    #[serde(default)]
    pub adb_path: Option<PathBuf>,
    /// Preferred download source when installing Android `platform-tools`.
    #[serde(default)]
    pub download_channel: DownloadChannel,
    /// Optional HTTP, HTTPS, or SOCKS5 proxy URL (e.g., `http://127.0.0.1:7890`).
    #[serde(default)]
    pub proxy_url: Option<String>,
    /// Default incremental comparison rule.
    #[serde(default)]
    pub default_incremental_mode: IncrementalCompareMode,
    /// Default post-backup verification depth.
    #[serde(default)]
    pub default_verify_level: VerifyLevel,
    /// Desktop UI theme.
    #[serde(default)]
    pub theme: ThemePreference,
    /// Desktop UI color skin preset.
    #[serde(default)]
    pub skin: ColorSkin,
    /// Optional default local directory for backups.
    #[serde(default)]
    pub default_backup_dir: Option<PathBuf>,
}

impl Default for KeepDroidConfig {
    fn default() -> Self {
        Self {
            locale: Locale::detect_from_env(),
            adb_path: None,
            download_channel: DownloadChannel::Auto,
            proxy_url: None,
            default_incremental_mode: IncrementalCompareMode::default(),
            default_verify_level: VerifyLevel::default(),
            theme: ThemePreference::System,
            skin: ColorSkin::default(),
            default_backup_dir: None,
        }
    }
}

/// Resolves the KeepDroid data directory (`$KEEPDROID_HOME` or `~/.keepdroid`).
pub fn resolve_data_dir() -> CoreResult<PathBuf> {
    if let Ok(custom) = std::env::var(KEEPDROID_HOME_ENV) {
        let trimmed = custom.trim();
        if !trimmed.is_empty() {
            return Ok(PathBuf::from(trimmed));
        }
    }

    let home = dirs::home_dir().ok_or_else(|| CoreError::ConfigError {
        detail: "unable to determine user home directory".to_string(),
    })?;
    Ok(home.join(".keepdroid"))
}

/// Atomic file-backed store for [`KeepDroidConfig`].
#[derive(Clone, Debug)]
pub struct ConfigStore {
    data_dir: PathBuf,
}

impl ConfigStore {
    /// Opens a config store rooted at the default KeepDroid data directory.
    pub fn open_default() -> CoreResult<Self> {
        Ok(Self {
            data_dir: resolve_data_dir()?,
        })
    }

    /// Opens a config store rooted at an explicit directory (useful for isolated tests).
    pub fn open_at(data_dir: impl Into<PathBuf>) -> Self {
        Self {
            data_dir: data_dir.into(),
        }
    }

    /// Returns the base data directory path.
    pub fn data_dir(&self) -> &Path {
        &self.data_dir
    }

    /// Returns the path to `config.json`.
    pub fn config_path(&self) -> PathBuf {
        self.data_dir.join("config.json")
    }

    /// Returns the app-managed `tools/` directory for downloaded `platform-tools`.
    pub fn tools_dir(&self) -> PathBuf {
        self.data_dir.join("tools")
    }

    /// Returns the `history/` directory storing per-run audit ledgers.
    pub fn history_dir(&self) -> PathBuf {
        self.data_dir.join("history")
    }

    /// Loads `config.json`, returning [`KeepDroidConfig::default`] when the file does not exist yet.
    pub fn load(&self) -> CoreResult<KeepDroidConfig> {
        let path = self.config_path();
        if !path.exists() {
            return Ok(KeepDroidConfig::default());
        }
        let raw = std::fs::read_to_string(&path).map_err(|err| CoreError::ConfigError {
            detail: format!("failed to read {}: {err}", path.display()),
        })?;
        serde_json::from_str(&raw).map_err(|err| CoreError::ConfigError {
            detail: format!("failed to parse {}: {err}", path.display()),
        })
    }

    /// Atomically writes `config.json` via a sibling temporary file and rename.
    pub fn save(&self, config: &KeepDroidConfig) -> CoreResult<()> {
        std::fs::create_dir_all(&self.data_dir)?;
        let path = self.config_path();
        let tmp = self
            .data_dir
            .join(format!("config.{}.tmp", uuid::Uuid::new_v4().simple()));
        let serialized =
            serde_json::to_string_pretty(config).map_err(|err| CoreError::ConfigError {
                detail: format!("failed to serialize config: {err}"),
            })?;
        std::fs::write(&tmp, serialized)?;
        std::fs::rename(&tmp, &path)?;
        Ok(())
    }
}
