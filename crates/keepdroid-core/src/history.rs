//! Shared per-run history store under `~/.keepdroid/history/<run-id>/`.
//!
//! Each run owns its own immutable directory (`manifest.json`, `report.md`, `events.jsonl`)
//! so CLI and Desktop never contend on a shared mutable index file.

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

use crate::config::ConfigStore;
use crate::error::{CoreError, CoreResult};
use crate::events::CoreEvent;
use crate::i18n::{format_bytes, Locale};
use crate::types::{ExclusionReason, LiveChangeKind, RunId, RunRecord, VerificationStatus};

/// Per-run ledger store shared between CLI and Desktop.
#[derive(Clone, Debug)]
pub struct HistoryStore {
    root_dir: PathBuf,
}

impl HistoryStore {
    /// Opens the history store configured inside `config_store`.
    pub fn from_config_store(config_store: &ConfigStore) -> Self {
        Self {
            root_dir: config_store.history_dir(),
        }
    }

    /// Opens a history store at an explicit directory path.
    pub fn open_at(root_dir: impl Into<PathBuf>) -> Self {
        Self {
            root_dir: root_dir.into(),
        }
    }

    /// Returns the directory containing all `<run-id>/` subdirectories.
    pub fn root_dir(&self) -> &Path {
        &self.root_dir
    }

    /// Returns the directory path for a specific run.
    pub fn run_dir(&self, run_id: &RunId) -> PathBuf {
        self.root_dir.join(run_id.as_str())
    }

    /// Atomically writes `manifest.json` and renders `report.md` for `record`.
    pub fn save_run(&self, record: &RunRecord, locale: Locale) -> CoreResult<PathBuf> {
        let dir = self.run_dir(&record.run_id);
        fs::create_dir_all(&dir)?;

        let manifest_path = dir.join("manifest.json");
        let tmp_path = dir.join(format!("manifest.{}.tmp", uuid::Uuid::new_v4().simple()));
        let json = serde_json::to_string_pretty(record).map_err(|err| CoreError::HistoryError {
            detail: format!("failed to serialize run manifest: {err}"),
        })?;
        fs::write(&tmp_path, json)?;
        fs::rename(&tmp_path, &manifest_path)?;

        let report_path = dir.join("report.md");
        let report_tmp = dir.join(format!("report.{}.tmp", uuid::Uuid::new_v4().simple()));
        let md = render_markdown_report(record, locale);
        fs::write(&report_tmp, md)?;
        fs::rename(&report_tmp, &report_path)?;

        Ok(dir)
    }

    /// Appends a single structured [`CoreEvent`] JSON line to `events.jsonl`.
    pub fn append_event(&self, run_id: &RunId, event: &CoreEvent) -> CoreResult<()> {
        let dir = self.run_dir(run_id);
        fs::create_dir_all(&dir)?;
        let log_path = dir.join("events.jsonl");
        let mut file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(log_path)?;
        let line = serde_json::to_string(event).map_err(|err| CoreError::HistoryError {
            detail: format!("failed to serialize event: {err}"),
        })?;
        writeln!(file, "{line}")?;
        Ok(())
    }

    /// Loads all valid run manifests sorted newest-first.
    pub fn list_runs(&self) -> CoreResult<Vec<RunRecord>> {
        if !self.root_dir.exists() {
            return Ok(Vec::new());
        }
        let mut records = Vec::new();
        for entry in fs::read_dir(&self.root_dir)? {
            let entry = entry?;
            if !entry.file_type()?.is_dir() {
                continue;
            }
            let manifest_path = entry.path().join("manifest.json");
            if !manifest_path.is_file() {
                continue;
            }
            if let Ok(raw) = fs::read_to_string(&manifest_path) {
                if let Ok(record) = serde_json::from_str::<RunRecord>(&raw) {
                    records.push(record);
                }
            }
        }
        records.sort_by_key(|r| std::cmp::Reverse(r.started_at));
        Ok(records)
    }

    /// Loads a single run manifest by [`RunId`].
    pub fn load_run(&self, run_id: &RunId) -> CoreResult<RunRecord> {
        let manifest_path = self.run_dir(run_id).join("manifest.json");
        if !manifest_path.is_file() {
            return Err(CoreError::RunNotFound {
                run_id: run_id.to_string(),
            });
        }
        let raw = fs::read_to_string(&manifest_path)?;
        serde_json::from_str(&raw).map_err(|err| CoreError::HistoryError {
            detail: format!("failed to parse {}: {err}", manifest_path.display()),
        })
    }

    /// Renders the Markdown audit report for a run in the requested `locale` from `manifest.json`.
    ///
    /// Disk `report.md` is still written on [`Self::save_run`] for standalone viewing, while
    /// rendering from the structured manifest guarantees live CLI `--lang` and Desktop language
    /// switches always show the report in the active locale.
    pub fn load_report_markdown(&self, run_id: &RunId, locale: Locale) -> CoreResult<String> {
        let record = self.load_run(run_id)?;
        Ok(render_markdown_report(&record, locale))
    }

    /// Marks any leftover `Running` records owned by `source` (e.g. `"desktop"`) as `Cancelled`.
    ///
    /// Called once on Desktop startup before any new operation starts so a previous crash or
    /// force-quit never leaves permanently spinning `running` rows in History.
    pub fn mark_interrupted_runs_cancelled(
        &self,
        source: &str,
        locale: Locale,
    ) -> CoreResult<usize> {
        if !self.root_dir.exists() {
            return Ok(0);
        }
        let mut fixed = 0usize;
        for mut record in self.list_runs()? {
            if record.source == source && record.status == crate::types::RunStatus::Running {
                record.status = crate::types::RunStatus::Cancelled;
                record.finished_at = Some(chrono::Utc::now());
                if record.error_message.is_none() {
                    record.error_message = Some(
                        locale
                            .pick(
                                "Interrupted when the application closed",
                                "应用退出时任务被中断",
                            )
                            .to_string(),
                    );
                }
                self.save_run(&record, locale)?;
                fixed += 1;
            }
        }
        Ok(fixed)
    }

    /// Deletes a single run directory from history.
    pub fn delete_run(&self, run_id: &RunId) -> CoreResult<()> {
        let dir = self.run_dir(run_id);
        if !dir.exists() {
            return Err(CoreError::RunNotFound {
                run_id: run_id.to_string(),
            });
        }
        fs::remove_dir_all(dir)?;
        Ok(())
    }
}

/// Renders a bilingual Markdown audit report for a [`RunRecord`].
pub fn render_markdown_report(record: &RunRecord, locale: Locale) -> String {
    let mut out = String::new();
    let title = locale.pick("KeepDroid Audit Report", "KeepDroid 备份与校验审计报告");
    out.push_str(&format!("# {title}\n\n"));

    out.push_str(&format!(
        "- **{}**: `{}`\n",
        locale.pick("Run ID", "运行编号"),
        record.run_id
    ));
    out.push_str(&format!(
        "- **{}**: `{:?}` ({})\n",
        locale.pick("Status", "状态"),
        record.status,
        record.source
    ));
    out.push_str(&format!(
        "- **{}**: `{}`{}\n",
        locale.pick("Device", "设备"),
        record.device_serial,
        record
            .device_model
            .as_deref()
            .map(|m| format!(" ({m})"))
            .unwrap_or_default()
    ));
    out.push_str(&format!(
        "- **{}**: `{}`\n",
        locale.pick("Destination", "目标目录"),
        record.destination.display()
    ));
    out.push_str(&format!(
        "- **{}**: `{}`\n",
        locale.pick("Started", "开始时间"),
        record.started_at.to_rfc3339()
    ));
    if let Some(finished) = record.finished_at {
        out.push_str(&format!(
            "- **{}**: `{}`\n",
            locale.pick("Finished", "完成时间"),
            finished.to_rfc3339()
        ));
    }

    if let Some(err) = &record.error_message {
        out.push_str(&format!(
            "\n## {}\n\n{}\n",
            locale.pick("Error", "错误信息"),
            err
        ));
    }

    if let Some(b) = &record.backup {
        out.push_str(&format!(
            "\n## {}\n\n",
            locale.pick("Backup Summary", "备份摘要")
        ));
        out.push_str(&format!(
            "- **{}**: {} ({})\n",
            locale.pick("Copied", "本次拷贝"),
            b.files_copied,
            format_bytes(b.bytes_copied)
        ));
        out.push_str(&format!(
            "- **{}**: {} ({})\n",
            locale.pick("Skipped (unchanged)", "增量跳过"),
            b.files_skipped_unchanged,
            format_bytes(b.bytes_skipped_unchanged)
        ));
        out.push_str(&format!(
            "- **{}**: {} / {}\n",
            locale.pick(
                "Fast dir streams / Isolated error dirs",
                "高速目录流 / 错误隔离目录"
            ),
            b.fast_dir_streams,
            b.isolated_error_dirs
        ));

        if !b.case_collisions.is_empty() {
            out.push_str(&format!(
                "\n### {} ({})\n\n",
                locale.pick("Case-Insensitive Host Collisions", "大小写不敏感卷冲突映射"),
                b.case_collisions.len()
            ));
            for c in &b.case_collisions {
                out.push_str(&format!(
                    "- `{}` -> `{}` (collided with `{}`)\n",
                    c.remote_path, c.local_relative_path, c.collided_with
                ));
            }
        }

        if !b.mirror_actions.is_empty() {
            out.push_str(&format!(
                "\n### {} ({})\n\n",
                locale.pick("Mirror Actions", "镜像隔离与清理记录"),
                b.mirror_actions.len()
            ));
            for m in &b.mirror_actions {
                let target = m
                    .moved_to
                    .as_ref()
                    .map(|p| p.display().to_string())
                    .unwrap_or_else(|| {
                        locale.pick("permanently deleted", "已永久删除").to_string()
                    });
                out.push_str(&format!(
                    "- `{}` ({}) -> `{}`\n",
                    m.relative_path,
                    format_bytes(m.size_bytes),
                    target
                ));
            }
        }

        if !b.skipped.is_empty() {
            let (expected, unexpected): (Vec<_>, Vec<_>) =
                b.skipped.iter().partition(|s| s.is_expected_system_skip());
            if !unexpected.is_empty() {
                out.push_str(&format!(
                    "\n### {} ({})\n\n",
                    locale.pick(
                        "Unexpected Skipped Paths (Review Recommended)",
                        "需关注的异常跳过清单"
                    ),
                    unexpected.len()
                ));
                for s in &unexpected {
                    out.push_str(&format!("- `{}` ({:?})\n", s.path, s.reason));
                }
            }
            if !expected.is_empty() {
                out.push_str(&format!(
                    "\n### {} ({})\n\n",
                    locale.pick(
                        "Expected System Permission Boundaries (Non-User)",
                        "符合预期的系统权限跳过清单（非用户目录）"
                    ),
                    expected.len()
                ));
                for s in &expected {
                    out.push_str(&format!("- `{}` ({:?})\n", s.path, s.reason));
                }
            }
        }

        if !b.excluded.is_empty() {
            out.push_str(&format!(
                "\n### {} ({})\n\n",
                locale.pick(
                    "Explicitly Excluded Paths (Guards & Deduplication)",
                    "显式排除与去重清单"
                ),
                b.excluded.len()
            ));
            for ex in &b.excluded {
                let why = match &ex.reason {
                    ExclusionReason::VirtualKernelFs { fstype } => {
                        format!("virtual kernel fs: {fstype}")
                    }
                    ExclusionReason::DuplicateMount { canonical } => {
                        format!("duplicate bind mount of {canonical}")
                    }
                    ExclusionReason::SymlinkAlias { target } => {
                        format!("symlink -> {}", target.as_deref().unwrap_or("<unknown>"))
                    }
                };
                out.push_str(&format!("- `{}` ({why})\n", ex.path));
            }
        }
    }

    if let Some(v) = &record.verification {
        let verdict = match v.status {
            VerificationStatus::Passed => locale.pick("PASSED", "通过"),
            VerificationStatus::PassedWithSkipped => locale.pick(
                "PASSED (with logged device skips)",
                "通过（含已记录设备端无权限跳过项）",
            ),
            VerificationStatus::Failed => locale.pick("FAILED", "失败"),
        };
        out.push_str(&format!(
            "\n## {}\n\n",
            locale.pick("Independent Verification", "独立对账校验")
        ));
        out.push_str(&format!(
            "- **{}**: {}\n",
            locale.pick("Verdict", "结论"),
            verdict
        ));
        out.push_str(&format!(
            "- **{}**: {} ({})\n",
            locale.pick("Matched", "精确匹配"),
            v.matched_files,
            format_bytes(v.matched_bytes)
        ));
        out.push_str(&format!(
            "- **{}**: {}\n",
            locale.pick("Missing on host", "本机缺失"),
            v.missing_on_local.len()
        ));
        out.push_str(&format!(
            "- **{}**: {}\n",
            locale.pick("Size mismatches", "大小不一致"),
            v.size_mismatches.len()
        ));
        out.push_str(&format!(
            "- **{}**: {}\n",
            locale.pick("Checksum mismatches", "哈希不一致"),
            v.checksum_mismatches.len()
        ));
        out.push_str(&format!(
            "- **{}**: {}\n",
            locale.pick("Extra on host", "本机多余文件"),
            v.extra_on_local.len()
        ));
        out.push_str(&format!(
            "- **{}**: {}\n",
            locale.pick("Changed on phone after copy", "复制后手机端变动"),
            v.changed_during_backup.len()
        ));
        out.push_str(&format!(
            "- **{}**: {}\n",
            locale.pick("Device-side skips", "设备端无权限跳过"),
            v.skipped_on_device.len()
        ));

        if !v.changed_during_backup.is_empty() {
            out.push_str(&format!(
                "\n### {} ({})\n\n",
                locale.pick(
                    "Changed on Phone After Copy (Not an Error)",
                    "复制后手机端变动（非失败）"
                ),
                v.changed_during_backup.len()
            ));
            for c in &v.changed_during_backup {
                let kind_label = match c.kind {
                    LiveChangeKind::ModifiedAfterCopy => {
                        locale.pick("modified after copy", "复制后更新")
                    }
                    LiveChangeKind::CreatedAfterCopy => {
                        locale.pick("created after scan", "复制后新增")
                    }
                    LiveChangeKind::RemovedAfterCopy => {
                        locale.pick("removed on phone after copy", "复制后手机已清理")
                    }
                };
                let sizes = match (c.copy_time_size, c.verify_time_size) {
                    (Some(before), Some(after)) => format!(" ({before} B -> {after} B)"),
                    (None, Some(after)) => format!(" ({after} B)"),
                    (Some(before), None) => format!(" ({before} B)"),
                    (None, None) => String::new(),
                };
                out.push_str(&format!("- `{}` [{kind_label}]{sizes}\n", c.relative_path));
            }
        }

        if !v.missing_on_local.is_empty() {
            out.push_str(&format!(
                "\n### {}\n\n",
                locale.pick("Missing Files", "缺失文件列表")
            ));
            for m in &v.missing_on_local {
                out.push_str(&format!("- `{m}`\n"));
            }
        }

        if !v.size_mismatches.is_empty() {
            out.push_str(&format!(
                "\n### {}\n\n",
                locale.pick("Size Mismatches", "大小不一致文件")
            ));
            for m in &v.size_mismatches {
                out.push_str(&format!(
                    "- `{}` (device: {} B, local: {} B)\n",
                    m.relative_path, m.remote_size, m.local_size
                ));
            }
        }

        if !v.checksum_mismatches.is_empty() {
            out.push_str(&format!(
                "\n### {}\n\n",
                locale.pick("Checksum Mismatches", "哈希不一致文件")
            ));
            for m in &v.checksum_mismatches {
                out.push_str(&format!(
                    "- `{}` (device: `{}`, local: `{}`)\n",
                    m.relative_path, m.remote_digest, m.local_digest
                ));
            }
        }
    }

    out
}
