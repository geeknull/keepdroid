//! Bilingual (`zh-CN` and `en-US`) localization helpers for core reports and hints.

use std::fmt;
use std::str::FromStr;

use serde::{Deserialize, Serialize};

/// Supported display languages across CLI, reports, and Desktop UI.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum Locale {
    /// English (United States).
    #[serde(rename = "en-US")]
    #[default]
    EnUs,
    /// Simplified Chinese.
    #[serde(rename = "zh-CN")]
    ZhCn,
}

impl Locale {
    /// Returns the BCP-47 tag (`"en-US"` or `"zh-CN"`).
    pub fn code(self) -> &'static str {
        match self {
            Self::EnUs => "en-US",
            Self::ZhCn => "zh-CN",
        }
    }

    /// Detects locale from standard `LC_ALL` / `LANG` environment variables.
    pub fn detect_from_env() -> Self {
        let raw = std::env::var("LC_ALL")
            .ok()
            .filter(|v| !v.is_empty())
            .or_else(|| std::env::var("LANG").ok())
            .unwrap_or_default()
            .to_lowercase();

        if raw.starts_with("zh") {
            Self::ZhCn
        } else {
            Self::EnUs
        }
    }

    /// Returns `true` when the active locale is Simplified Chinese.
    pub fn is_zh(self) -> bool {
        matches!(self, Self::ZhCn)
    }

    /// Picks between an English and Simplified Chinese string literal.
    pub fn pick<'a>(self, en: &'a str, zh: &'a str) -> &'a str {
        match self {
            Self::EnUs => en,
            Self::ZhCn => zh,
        }
    }
}

impl fmt::Display for Locale {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.code())
    }
}

impl FromStr for Locale {
    type Err = String;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim().to_lowercase().as_str() {
            "en" | "en-us" | "en_us" | "english" => Ok(Self::EnUs),
            "zh" | "zh-cn" | "zh_cn" | "zh-hans" | "chinese" => Ok(Self::ZhCn),
            other => Err(format!(
                "unsupported locale `{other}`; expected `en-US`, `en`, `zh-CN`, or `zh`"
            )),
        }
    }
}

/// Formats a byte count into a readable binary-prefixed size string (e.g., `"34.01 GiB"`).
pub fn format_bytes(bytes: u64) -> String {
    const KIB: f64 = 1024.0;
    const MIB: f64 = KIB * 1024.0;
    const GIB: f64 = MIB * 1024.0;
    const TIB: f64 = GIB * 1024.0;

    let b = bytes as f64;
    if b >= TIB {
        format!("{:.2} TiB", b / TIB)
    } else if b >= GIB {
        format!("{:.2} GiB", b / GIB)
    } else if b >= MIB {
        format!("{:.2} MiB", b / MIB)
    } else if b >= KIB {
        format!("{:.1} KiB", b / KIB)
    } else {
        format!("{bytes} B")
    }
}
