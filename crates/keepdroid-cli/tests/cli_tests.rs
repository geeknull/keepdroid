//! CLI integration tests verifying bilingual help, config persistence, and shared history commands.

use std::collections::BTreeMap;
use std::process::Command;

use chrono::Utc;
use keepdroid_core::config::KEEPDROID_HOME_ENV;
use keepdroid_core::history::HistoryStore;
use keepdroid_core::{DeviceSerial, Locale, RunId, RunKind, RunRecord, RunStatus};
use tempfile::tempdir;

fn keepdroid_bin() -> &'static str {
    env!("CARGO_BIN_EXE_keepdroid")
}

#[test]
fn bilingual_help_switches_cleanly_between_english_and_chinese() {
    let en = Command::new(keepdroid_bin())
        .args(["--lang", "en-US", "--help"])
        .output()
        .unwrap();
    assert!(en.status.success());
    let en_out = String::from_utf8_lossy(&en.stdout);
    assert!(en_out.contains("ADB Android full-storage backup"));
    assert!(en_out.contains("backup"));
    assert!(en_out.contains("verify"));
    assert!(en_out.contains("files"));

    let zh = Command::new(keepdroid_bin())
        .args(["--lang", "zh-CN", "--help"])
        .output()
        .unwrap();
    assert!(zh.status.success());
    let zh_out = String::from_utf8_lossy(&zh.stdout);
    assert!(zh_out.contains("Android ADB 全存储备份工具"));
    assert!(zh_out.contains("示例"));
}

#[test]
fn config_and_history_subcommands_work_in_isolated_home() {
    let tmp = tempdir().unwrap();
    let home = tmp.path();

    // Update config via CLI
    let cfg_res = Command::new(keepdroid_bin())
        .env(KEEPDROID_HOME_ENV, home)
        .args([
            "adb",
            "config",
            "--set-lang",
            "zh-CN",
            "--channel",
            "china",
            "--proxy",
            "http://127.0.0.1:7890",
        ])
        .output()
        .unwrap();
    assert!(cfg_res.status.success());
    let cfg_json = String::from_utf8_lossy(&cfg_res.stdout);
    assert!(cfg_json.contains("zh-CN"));
    assert!(cfg_json.contains("china_fast"));
    assert!(cfg_json.contains("127.0.0.1:7890"));

    // Seed a history run and read it via CLI `history list` / `show` / `report`
    let history = HistoryStore::open_at(home.join("history"));
    let run_id = RunId::parse("20261221-010203-abcdef").unwrap();
    let record = RunRecord {
        run_id: run_id.clone(),
        kind: RunKind::Backup,
        status: RunStatus::Completed,
        source: "desktop".to_string(),
        device_serial: DeviceSerial::parse("UNITTEST01").unwrap(),
        device_model: Some("TestPhone".to_string()),
        destination: home.join("snap"),
        started_at: Utc::now(),
        finished_at: Some(Utc::now()),
        backup: None,
        verification: None,
        error_message: None,
        metadata: BTreeMap::new(),
    };
    history.save_run(&record, Locale::ZhCn).unwrap();

    let list_res = Command::new(keepdroid_bin())
        .env(KEEPDROID_HOME_ENV, home)
        .args(["history", "list"])
        .output()
        .unwrap();
    assert!(list_res.status.success());
    assert!(String::from_utf8_lossy(&list_res.stdout).contains("20261221-010203-abcdef"));

    let report_res = Command::new(keepdroid_bin())
        .env(KEEPDROID_HOME_ENV, home)
        .args(["history", "report", "20261221-010203-abcdef"])
        .output()
        .unwrap();
    assert!(report_res.status.success());
    assert!(String::from_utf8_lossy(&report_res.stdout).contains("KeepDroid 备份与校验审计报告"));
}
