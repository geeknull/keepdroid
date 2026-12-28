//! Single-binary bilingual CLI entry point for KeepDroid (`keepdroid`).

#![forbid(unsafe_code)]
#![deny(rustdoc::broken_intra_doc_links)]

mod cli;

use std::path::PathBuf;
use std::process::ExitCode;
use std::str::FromStr;
use std::sync::Mutex;

use clap::ArgMatches;
use indicatif::{ProgressBar, ProgressStyle};
use keepdroid_core::adb::backend::DeviceBackend;
use keepdroid_core::adb::discovery::{discover_adb, inspect_adb_status};
use keepdroid_core::adb::installer::{
    import_adb_artifact, install_platform_tools, resolve_download_urls,
};
use keepdroid_core::adb::AdbCliBackend;
use keepdroid_core::apps::{export_apps, list_installed_apps};
use keepdroid_core::backup::run_backup;
use keepdroid_core::config::{ConfigStore, DownloadChannel, KeepDroidConfig};
use keepdroid_core::events::{CallbackEventSink, CoreEvent, EventSink};
use keepdroid_core::files::{
    create_folder, delete_entry, download_path, list_directory, rename_entry, search_entries,
    upload_path,
};
use keepdroid_core::history::HistoryStore;
use keepdroid_core::i18n::{format_bytes, Locale};
use keepdroid_core::scanner::{resolve_online_device, scan_device};
use keepdroid_core::verify::run_and_record_verification;
use keepdroid_core::{
    BackupMode, BackupRequest, CancelToken, ChecksumAlgorithm, CoreError, CoreResult,
    DeviceConnectionKind, DeviceSerial, ExclusionReason, IncrementalCompareMode, MirrorExtraPolicy,
    RemoteEntryKind, RemotePath, RunId, ScanScope, VerificationStatus, VerifyLevel, VerifyRequest,
};

#[tokio::main]
async fn main() -> ExitCode {
    let store = match ConfigStore::open_default() {
        Ok(s) => s,
        Err(err) => {
            eprintln!("error: {err}");
            return ExitCode::FAILURE;
        }
    };
    let config = store.load().unwrap_or_default();
    let locale = pre_detect_locale(&config);

    let cmd = cli::build_command(locale);
    let matches = cmd.get_matches();

    let effective_locale = matches
        .get_one::<String>("lang")
        .and_then(|s| Locale::from_str(s).ok())
        .unwrap_or(locale);
    let json_output = matches.get_flag("json");

    let cancel = CancelToken::new();
    let cancel_for_signal = cancel.clone();
    tokio::spawn(async move {
        if tokio::signal::ctrl_c().await.is_ok() {
            cancel_for_signal.cancel();
        }
    });

    match dispatch(
        &store,
        &config,
        effective_locale,
        json_output,
        &matches,
        &cancel,
    )
    .await
    {
        Ok(code) => code,
        Err(CoreError::AdbNotFound) => {
            print_adb_missing_guidance(effective_locale);
            ExitCode::FAILURE
        }
        Err(CoreError::Cancelled) => {
            eprintln!(
                "{}",
                effective_locale.pick("Cancelled by user.", "已取消操作。")
            );
            ExitCode::from(130)
        }
        Err(err) => {
            eprintln!("{}: {err}", effective_locale.pick("error", "错误"));
            ExitCode::FAILURE
        }
    }
}

fn pre_detect_locale(config: &KeepDroidConfig) -> Locale {
    let args: Vec<String> = std::env::args().collect();
    for (idx, arg) in args.iter().enumerate() {
        if let Some(val) = arg.strip_prefix("--lang=") {
            if let Ok(loc) = Locale::from_str(val) {
                return loc;
            }
        } else if arg == "--lang" {
            if let Some(val) = args.get(idx + 1) {
                if let Ok(loc) = Locale::from_str(val) {
                    return loc;
                }
            }
        }
    }
    config.locale
}

async fn dispatch(
    store: &ConfigStore,
    config: &KeepDroidConfig,
    locale: Locale,
    json: bool,
    matches: &ArgMatches,
    cancel: &CancelToken,
) -> CoreResult<ExitCode> {
    let history = HistoryStore::from_config_store(store);

    match matches.subcommand() {
        Some(("adb", sub)) => handle_adb(store, config, locale, json, sub, cancel).await,
        Some(("history", sub)) => handle_history(&history, locale, json, sub),
        Some(("devices", sub)) => {
            let backend = open_backend(store, config)?;
            handle_devices(&backend, locale, json, sub, cancel).await
        }
        Some(("scan", sub)) => {
            let backend = open_backend(store, config)?;
            handle_scan(&backend, locale, json, sub, cancel).await
        }
        Some(("backup", sub)) => {
            let backend = open_backend(store, config)?;
            handle_backup(&backend, &history, locale, json, sub, cancel).await
        }
        Some(("verify", sub)) => {
            let backend = open_backend(store, config)?;
            handle_verify(&backend, &history, locale, json, sub, cancel).await
        }
        Some(("apps", sub)) => {
            let backend = open_backend(store, config)?;
            handle_apps(&backend, locale, json, sub, cancel).await
        }
        Some(("files", sub)) => {
            let backend = open_backend(store, config)?;
            handle_files(&backend, locale, json, sub, cancel).await
        }
        _ => Ok(ExitCode::FAILURE),
    }
}

fn open_backend(store: &ConfigStore, config: &KeepDroidConfig) -> CoreResult<AdbCliBackend> {
    let path = discover_adb(store, config)?;
    Ok(AdbCliBackend::new(path))
}

fn parse_optional_serial(sub: &ArgMatches) -> CoreResult<Option<DeviceSerial>> {
    sub.get_one::<String>("serial")
        .map(DeviceSerial::parse)
        .transpose()
}

fn parse_scope(
    scope_str: &str,
    paths: Option<clap::parser::ValuesRef<'_, String>>,
) -> CoreResult<ScanScope> {
    match scope_str {
        "storage" => Ok(ScanScope::AllUserStorage),
        "root" => Ok(ScanScope::FullRoot),
        "custom" => {
            let parsed: CoreResult<Vec<RemotePath>> =
                paths.into_iter().flatten().map(RemotePath::parse).collect();
            let list = parsed?;
            if list.is_empty() {
                return Err(CoreError::InvalidArgument {
                    detail: "--scope custom requires at least one --path <REMOTE_PATH>".to_string(),
                });
            }
            Ok(ScanScope::CustomPaths { paths: list })
        }
        other => Err(CoreError::InvalidArgument {
            detail: format!("unknown scope: {other}"),
        }),
    }
}

fn parse_checksum_algo(raw: &str) -> ChecksumAlgorithm {
    match raw {
        "md5" => ChecksumAlgorithm::Md5,
        _ => ChecksumAlgorithm::Sha256,
    }
}

fn make_progress_sink(json: bool) -> Box<dyn EventSink> {
    if json {
        return Box::new(keepdroid_core::NullEventSink);
    }
    let bar = Mutex::new(None::<ProgressBar>);
    Box::new(CallbackEventSink::new(move |event| match event {
        CoreEvent::StageChanged { message, .. } => {
            if let Ok(mut guard) = bar.lock() {
                if let Some(pb) = guard.take() {
                    pb.finish_and_clear();
                }
            }
            eprintln!("==> {message}");
        }
        CoreEvent::TransferProgress {
            current_item,
            completed_files,
            total_files,
            completed_bytes,
            total_bytes,
            ..
        } => {
            if let Ok(mut guard) = bar.lock() {
                let pb = guard.get_or_insert_with(|| {
                    let pb = if total_bytes > 0 {
                        ProgressBar::new(total_bytes)
                    } else {
                        ProgressBar::new_spinner()
                    };
                    let style = if total_bytes > 0 {
                        ProgressStyle::with_template(
                            "{spinner:.green} [{bar:28.cyan/blue}] {bytes}/{total_bytes} {msg}",
                        )
                    } else {
                        ProgressStyle::with_template("{spinner:.green} {msg}")
                    };
                    if let Ok(st) = style {
                        pb.set_style(st);
                    }
                    pb
                });
                if total_bytes > 0 {
                    pb.set_length(total_bytes);
                    pb.set_position(completed_bytes.min(total_bytes));
                }
                let file_note = if total_files > 0 {
                    format!("({completed_files}/{total_files}) {current_item}")
                } else {
                    current_item
                };
                pb.set_message(file_note);
            }
        }
        CoreEvent::ItemSkipped { path, reason, .. } => {
            if let Ok(guard) = bar.lock() {
                if let Some(pb) = guard.as_ref() {
                    pb.println(format!("  [skip] {path} ({reason:?})"));
                    return;
                }
            }
            eprintln!("  [skip] {path} ({reason:?})");
        }
        CoreEvent::Log { level, message, .. } => {
            if let Ok(guard) = bar.lock() {
                if let Some(pb) = guard.as_ref() {
                    pb.println(format!("  [{level:?}] {message}"));
                    return;
                }
            }
            eprintln!("  [{level:?}] {message}");
        }
        CoreEvent::ScanProgress { .. }
        | CoreEvent::QueueItemUpdated { .. }
        | CoreEvent::DestinationResolved { .. } => {}
    }))
}

async fn handle_devices(
    backend: &dyn DeviceBackend,
    locale: Locale,
    json: bool,
    sub: &ArgMatches,
    cancel: &CancelToken,
) -> CoreResult<ExitCode> {
    if let Some(("wireless", wsub)) = sub.subcommand() {
        let output = match wsub.subcommand() {
            Some(("pair", args)) => {
                let ep = args.get_one::<String>("endpoint").expect("required");
                let code = args.get_one::<String>("code").expect("required");
                backend.pair_wireless(ep, code, cancel).await?
            }
            Some(("connect", args)) => {
                let ep = args.get_one::<String>("endpoint").expect("required");
                backend.connect_wireless(ep, cancel).await?
            }
            Some(("disconnect", args)) => {
                let ep = args
                    .get_one::<String>("endpoint")
                    .map(String::as_str)
                    .unwrap_or("");
                backend.disconnect_wireless(ep, cancel).await?
            }
            _ => return Ok(ExitCode::FAILURE),
        };
        if json {
            println!("{}", serde_json::json!({ "output": output }));
        } else {
            println!("{output}");
        }
        return Ok(ExitCode::SUCCESS);
    }

    let devices = backend.list_devices(cancel).await?;
    if json {
        println!("{}", serde_json::to_string_pretty(&devices).unwrap());
        return Ok(ExitCode::SUCCESS);
    }

    if devices.is_empty() {
        println!(
            "{}",
            locale.pick(
                "No Android devices detected. Connect via USB debugging or run `keepdroid devices wireless connect <host:port>`.",
                "未检测到已连接的 Android 设备。请连接 USB 调试或运行 `keepdroid devices wireless connect <host:port>`。"
            )
        );
        return Ok(ExitCode::SUCCESS);
    }

    println!(
        "{:<24} {:<12} {:<10} {:<22} {}",
        locale.pick("SERIAL", "序列号"),
        locale.pick("STATE", "状态"),
        locale.pick("CONN", "连接方式"),
        locale.pick("MODEL", "型号"),
        locale.pick("ANDROID", "系统版本"),
    );
    for d in &devices {
        let conn = match d.connection {
            DeviceConnectionKind::Usb => "usb",
            DeviceConnectionKind::WirelessTcp => "wireless",
            DeviceConnectionKind::Emulator => "emulator",
        };
        println!(
            "{:<24} {:<12} {:<10} {:<22} {}",
            d.serial,
            format!("{:?}", d.state).to_lowercase(),
            conn,
            d.model.as_deref().unwrap_or("-"),
            d.android_version.as_deref().unwrap_or("-"),
        );
    }

    Ok(ExitCode::SUCCESS)
}

async fn handle_scan(
    backend: &dyn DeviceBackend,
    locale: Locale,
    json: bool,
    sub: &ArgMatches,
    cancel: &CancelToken,
) -> CoreResult<ExitCode> {
    let serial = parse_optional_serial(sub)?;
    let device = resolve_online_device(backend, serial.as_ref(), cancel).await?;
    let scope = parse_scope(
        sub.get_one::<String>("scope").expect("default"),
        sub.get_many::<String>("path"),
    )?;
    let sink = make_progress_sink(json);
    let detailed = scan_device(backend, &device, &scope, locale, cancel, sink.as_ref()).await?;

    if json {
        println!(
            "{}",
            serde_json::to_string_pretty(&detailed.report).unwrap()
        );
        return Ok(ExitCode::SUCCESS);
    }

    let r = &detailed.report;
    println!(
        "{}: {} ({})",
        locale.pick("Device", "设备"),
        r.device_serial,
        r.device_model.as_deref().unwrap_or("-")
    );
    println!(
        "{}: {} {} ({})",
        locale.pick("Total readable", "可读总计"),
        r.total_files,
        locale.pick("files", "个文件"),
        format_bytes(r.total_bytes)
    );

    println!("\n{}:", locale.pick("Storage roots", "发现存储区"));
    for root in &r.roots {
        println!(
            "  - {} [{}] ({:?}): {} {}, {}",
            root.path,
            root.label,
            root.kind,
            root.file_count,
            locale.pick("files", "个文件"),
            format_bytes(root.total_bytes)
        );
    }

    if !r.folders.is_empty() {
        println!("\n{}:", locale.pick("Top folders", "顶层目录统计"));
        for f in r.folders.iter().take(25) {
            let status = if f.readable { "" } else { " [unreadable]" };
            println!(
                "  - {:<36} {:>8}  {:>10}{status}",
                f.path,
                f.file_count,
                format_bytes(f.total_bytes)
            );
        }
    }

    if !r.hints.is_empty() {
        println!(
            "\n{}:",
            locale.pick("Hints & checklist", "高价值目录与备份提示")
        );
        for h in &r.hints {
            println!("  * {}", h.message);
        }
    }

    if !r.excluded.is_empty() {
        println!(
            "\n{} ({}):",
            locale.pick(
                "Explicit exclusions (virtual FS, bind mounts, symlinks)",
                "显式排除与去重项"
            ),
            r.excluded.len()
        );
        for ex in r.excluded.iter().take(20) {
            let why = match &ex.reason {
                ExclusionReason::VirtualKernelFs { fstype } => format!("virtual fs: {fstype}"),
                ExclusionReason::DuplicateMount { canonical } => {
                    format!("duplicate mount of {canonical}")
                }
                ExclusionReason::SymlinkAlias { target } => {
                    format!("symlink -> {}", target.as_deref().unwrap_or("<unknown>"))
                }
            };
            println!("  - {} ({why})", ex.path);
        }
        if r.excluded.len() > 20 {
            println!("  ... +{} more", r.excluded.len() - 20);
        }
    }

    if !r.skipped.is_empty() {
        println!(
            "\n{} ({}):",
            locale.pick("Skipped unreadable paths", "无权限跳过路径"),
            r.skipped.len()
        );
        for sk in r.skipped.iter().take(20) {
            println!("  - {} ({:?})", sk.path, sk.reason);
        }
        if r.skipped.len() > 20 {
            println!("  ... +{} more", r.skipped.len() - 20);
        }
    }

    Ok(ExitCode::SUCCESS)
}

async fn handle_backup(
    backend: &dyn DeviceBackend,
    history: &HistoryStore,
    locale: Locale,
    json: bool,
    sub: &ArgMatches,
    cancel: &CancelToken,
) -> CoreResult<ExitCode> {
    let serial = parse_optional_serial(sub)?;
    let device = resolve_online_device(backend, serial.as_ref(), cancel).await?;
    let scope = parse_scope(
        sub.get_one::<String>("scope").expect("default"),
        sub.get_many::<String>("path"),
    )?;

    let dest = PathBuf::from(sub.get_one::<String>("dest").expect("required"));
    let mode = match sub.get_one::<String>("mode").expect("default").as_str() {
        "snapshot" => BackupMode::NewSnapshot {
            dest_root: dest,
            folder_name: sub.get_one::<String>("name").cloned(),
        },
        "append" => BackupMode::IncrementalAppend { target_dir: dest },
        "mirror" => BackupMode::ExactMirror {
            target_dir: dest,
            extra_policy: if sub.get_flag("delete") {
                MirrorExtraPolicy::PermanentDelete
            } else {
                MirrorExtraPolicy::Quarantine
            },
        },
        other => {
            return Err(CoreError::InvalidArgument {
                detail: format!("unknown backup mode: {other}"),
            });
        }
    };

    let algo = parse_checksum_algo(sub.get_one::<String>("checksum-algo").expect("default"));
    let mtime_tol: u64 = sub
        .get_one::<String>("mtime-tolerance")
        .expect("default")
        .parse()
        .map_err(|_| CoreError::InvalidArgument {
            detail: "--mtime-tolerance must be a non-negative integer".to_string(),
        })?;

    let incremental_mode = match sub.get_one::<String>("diff").expect("default").as_str() {
        "size-only" => IncrementalCompareMode::SizeOnly,
        "checksum" => IncrementalCompareMode::Checksum { algorithm: algo },
        _ => IncrementalCompareMode::Fast {
            mtime_tolerance_secs: mtime_tol,
        },
    };

    let verify_level = if sub.get_flag("verify-checksum") {
        VerifyLevel::Checksum { algorithm: algo }
    } else {
        VerifyLevel::FastStrict
    };

    let req = BackupRequest {
        serial: device.serial.clone(),
        scope,
        mode,
        incremental_mode,
        verify_after_backup: !sub.get_flag("no-verify"),
        verify_level,
        export_app_inventory: sub.get_flag("include-apps"),
        export_apks: sub.get_flag("export-apks"),
        locale,
    };

    let sink = make_progress_sink(json);
    let record = run_backup(
        backend,
        history,
        &device,
        &req,
        "cli",
        cancel,
        sink.as_ref(),
    )
    .await?;

    if json {
        println!("{}", serde_json::to_string_pretty(&record).unwrap());
    } else {
        print_run_summary(&record, locale);
    }

    if record
        .verification
        .as_ref()
        .is_some_and(|v| v.status == VerificationStatus::Failed)
    {
        Ok(ExitCode::FAILURE)
    } else {
        Ok(ExitCode::SUCCESS)
    }
}

async fn handle_verify(
    backend: &dyn DeviceBackend,
    history: &HistoryStore,
    locale: Locale,
    json: bool,
    sub: &ArgMatches,
    cancel: &CancelToken,
) -> CoreResult<ExitCode> {
    let serial = parse_optional_serial(sub)?;
    let device = resolve_online_device(backend, serial.as_ref(), cancel).await?;
    let local_dir = PathBuf::from(sub.get_one::<String>("local").expect("required"));
    let scope_arg = sub.get_one::<String>("scope").expect("default").as_str();
    let scope = if scope_arg == "auto" {
        None
    } else {
        Some(parse_scope(scope_arg, sub.get_many::<String>("path"))?)
    };
    let algo = parse_checksum_algo(sub.get_one::<String>("checksum-algo").expect("default"));
    let level = if sub.get_flag("checksum") {
        VerifyLevel::Checksum { algorithm: algo }
    } else {
        VerifyLevel::FastStrict
    };

    let req = VerifyRequest {
        serial: device.serial.clone(),
        local_dir,
        scope,
        level,
        known_skipped: Vec::new(),
        locale,
    };
    let sink = make_progress_sink(json);
    let record = run_and_record_verification(
        backend,
        history,
        &device,
        &req,
        "cli",
        cancel,
        sink.as_ref(),
    )
    .await?;

    if json {
        println!("{}", serde_json::to_string_pretty(&record).unwrap());
    } else {
        print_run_summary(&record, locale);
    }

    if record
        .verification
        .as_ref()
        .is_some_and(|v| v.status == VerificationStatus::Failed)
    {
        Ok(ExitCode::FAILURE)
    } else {
        Ok(ExitCode::SUCCESS)
    }
}

fn handle_history(
    history: &HistoryStore,
    locale: Locale,
    json: bool,
    sub: &ArgMatches,
) -> CoreResult<ExitCode> {
    match sub.subcommand() {
        Some(("list", _)) => {
            let runs = history.list_runs()?;
            if json {
                println!("{}", serde_json::to_string_pretty(&runs).unwrap());
                return Ok(ExitCode::SUCCESS);
            }
            if runs.is_empty() {
                println!(
                    "{}",
                    locale.pick(
                        "No backup or verification runs recorded yet.",
                        "暂无备份或校验历史记录。"
                    )
                );
                return Ok(ExitCode::SUCCESS);
            }
            println!(
                "{:<24} {:<8} {:<22} {:<16} {}",
                locale.pick("RUN ID", "运行编号"),
                locale.pick("KIND", "类型"),
                locale.pick("STATUS", "状态"),
                locale.pick("DEVICE", "设备"),
                locale.pick("DESTINATION", "目标目录")
            );
            for r in &runs {
                println!(
                    "{:<24} {:<8} {:<22} {:<16} {}",
                    r.run_id,
                    format!("{:?}", r.kind).to_lowercase(),
                    format!("{:?}", r.status),
                    r.device_serial,
                    r.destination.display()
                );
            }
            Ok(ExitCode::SUCCESS)
        }
        Some(("show", args)) => {
            let run_id = RunId::parse(args.get_one::<String>("run_id").expect("required"))?;
            let record = history.load_run(&run_id)?;
            if json {
                println!("{}", serde_json::to_string_pretty(&record).unwrap());
            } else {
                print_run_summary(&record, locale);
            }
            Ok(ExitCode::SUCCESS)
        }
        Some(("report", args)) => {
            let run_id = RunId::parse(args.get_one::<String>("run_id").expect("required"))?;
            let md = history.load_report_markdown(&run_id, locale)?;
            println!("{md}");
            Ok(ExitCode::SUCCESS)
        }
        Some(("delete", args)) => {
            let run_id = RunId::parse(args.get_one::<String>("run_id").expect("required"))?;
            history.delete_run(&run_id)?;
            println!(
                "{}: {run_id}",
                locale.pick("Deleted history run", "已删除历史记录")
            );
            Ok(ExitCode::SUCCESS)
        }
        _ => Ok(ExitCode::FAILURE),
    }
}

async fn handle_apps(
    backend: &dyn DeviceBackend,
    locale: Locale,
    json: bool,
    sub: &ArgMatches,
    cancel: &CancelToken,
) -> CoreResult<ExitCode> {
    match sub.subcommand() {
        Some(("list", args)) => {
            let serial = parse_optional_serial(args)?;
            let device = resolve_online_device(backend, serial.as_ref(), cancel).await?;
            let apps = list_installed_apps(backend, &device.serial, cancel).await?;
            if json {
                println!("{}", serde_json::to_string_pretty(&apps).unwrap());
            } else {
                println!(
                    "{} ({}):",
                    locale.pick("Installed third-party apps", "已安装第三方应用"),
                    apps.len()
                );
                for app in &apps {
                    println!(
                        "  - {} ({} APK{})",
                        app.package_name,
                        app.apk_paths.len(),
                        if app.apk_paths.len() == 1 { "" } else { "s" }
                    );
                }
            }
            Ok(ExitCode::SUCCESS)
        }
        Some(("export", args)) => {
            let serial = parse_optional_serial(args)?;
            let device = resolve_online_device(backend, serial.as_ref(), cancel).await?;
            let dest = PathBuf::from(args.get_one::<String>("dest").expect("required"));
            let summary = export_apps(
                backend,
                &device.serial,
                &dest,
                args.get_flag("apks"),
                cancel,
            )
            .await?;
            if json {
                println!("{}", serde_json::to_string_pretty(&summary).unwrap());
            } else {
                println!(
                    "{}: {} apps, {} APKs exported, {} skipped",
                    locale.pick("App export completed", "应用导出完成"),
                    summary.app_count,
                    summary.apks_exported,
                    summary.skipped.len()
                );
            }
            Ok(ExitCode::SUCCESS)
        }
        _ => Ok(ExitCode::FAILURE),
    }
}

async fn handle_files(
    backend: &dyn DeviceBackend,
    locale: Locale,
    json: bool,
    sub: &ArgMatches,
    cancel: &CancelToken,
) -> CoreResult<ExitCode> {
    match sub.subcommand() {
        Some(("ls", args)) => {
            let serial = parse_optional_serial(args)?;
            let device = resolve_online_device(backend, serial.as_ref(), cancel).await?;
            let path = RemotePath::parse(args.get_one::<String>("path").expect("default"))?;
            let listing = list_directory(backend, &device.serial, &path, cancel).await?;
            if json {
                println!(
                    "{}",
                    serde_json::to_string_pretty(&listing.entries).unwrap()
                );
            } else {
                println!("{} ({}):", path, listing.entries.len());
                for e in &listing.entries {
                    let tag = match e.kind {
                        RemoteEntryKind::Directory => "DIR ",
                        RemoteEntryKind::File => "FILE",
                        RemoteEntryKind::Symlink => "LINK",
                        RemoteEntryKind::Other => "SPEC",
                    };
                    let extra = e
                        .symlink_target
                        .as_deref()
                        .map(|t| format!(" -> {t}"))
                        .unwrap_or_default();
                    let size_col = if e.kind == RemoteEntryKind::File {
                        format_bytes(e.size_bytes)
                    } else {
                        "-".to_string()
                    };
                    println!(
                        "  [{tag}] {:<10} {:<10} {}{extra}",
                        e.permissions.as_deref().unwrap_or("-"),
                        size_col,
                        e.name
                    );
                }
            }
            Ok(ExitCode::SUCCESS)
        }
        Some(("search", args)) => {
            let serial = parse_optional_serial(args)?;
            let device = resolve_online_device(backend, serial.as_ref(), cancel).await?;
            let query = args.get_one::<String>("query").expect("required");
            let root = RemotePath::parse(args.get_one::<String>("root").expect("default"))?;
            let limit: usize = args
                .get_one::<String>("limit")
                .expect("default")
                .parse()
                .unwrap_or(100);
            let hits = search_entries(backend, &device.serial, &root, query, limit, cancel).await?;
            if json {
                println!("{}", serde_json::to_string_pretty(&hits).unwrap());
            } else {
                println!("{}: {}", locale.pick("Matches", "匹配结果"), hits.len());
                for h in &hits {
                    println!("  - {} ({})", h.path, format_bytes(h.size_bytes));
                }
            }
            Ok(ExitCode::SUCCESS)
        }
        Some(("pull", args)) => {
            let serial = parse_optional_serial(args)?;
            let device = resolve_online_device(backend, serial.as_ref(), cancel).await?;
            let remote = RemotePath::parse(args.get_one::<String>("remote").expect("required"))?;
            let local = PathBuf::from(args.get_one::<String>("local").expect("required"));
            download_path(
                backend,
                &device.serial,
                &remote,
                &local,
                args.get_flag("dir"),
                cancel,
            )
            .await?;
            println!(
                "{}: {} -> {}",
                locale.pick("Downloaded", "已下载"),
                remote,
                local.display()
            );
            Ok(ExitCode::SUCCESS)
        }
        Some(("push", args)) => {
            let serial = parse_optional_serial(args)?;
            let device = resolve_online_device(backend, serial.as_ref(), cancel).await?;
            let local = PathBuf::from(args.get_one::<String>("local").expect("required"));
            let remote = RemotePath::parse(args.get_one::<String>("remote").expect("required"))?;
            upload_path(backend, &device.serial, &local, &remote, cancel).await?;
            println!(
                "{}: {} -> {}",
                locale.pick("Uploaded", "已上传"),
                local.display(),
                remote
            );
            Ok(ExitCode::SUCCESS)
        }
        Some(("mkdir", args)) => {
            let serial = parse_optional_serial(args)?;
            let device = resolve_online_device(backend, serial.as_ref(), cancel).await?;
            let remote = RemotePath::parse(args.get_one::<String>("remote").expect("required"))?;
            create_folder(backend, &device.serial, &remote, cancel).await?;
            println!(
                "{}: {}",
                locale.pick("Created directory", "已创建目录"),
                remote
            );
            Ok(ExitCode::SUCCESS)
        }
        Some(("mv", args)) => {
            let serial = parse_optional_serial(args)?;
            let device = resolve_online_device(backend, serial.as_ref(), cancel).await?;
            let from = RemotePath::parse(args.get_one::<String>("from").expect("required"))?;
            let to = RemotePath::parse(args.get_one::<String>("to").expect("required"))?;
            rename_entry(backend, &device.serial, &from, &to, cancel).await?;
            println!("{}: {} -> {}", locale.pick("Moved", "已移动"), from, to);
            Ok(ExitCode::SUCCESS)
        }
        Some(("rm", args)) => {
            let serial = parse_optional_serial(args)?;
            let device = resolve_online_device(backend, serial.as_ref(), cancel).await?;
            let remote = RemotePath::parse(args.get_one::<String>("remote").expect("required"))?;
            delete_entry(backend, &device.serial, &remote, cancel).await?;
            println!("{}: {}", locale.pick("Deleted", "已删除"), remote);
            Ok(ExitCode::SUCCESS)
        }
        _ => Ok(ExitCode::FAILURE),
    }
}

async fn handle_adb(
    store: &ConfigStore,
    config: &KeepDroidConfig,
    locale: Locale,
    json: bool,
    sub: &ArgMatches,
    cancel: &CancelToken,
) -> CoreResult<ExitCode> {
    match sub.subcommand() {
        Some(("status", _)) => {
            let status = inspect_adb_status(store, config);
            if json {
                println!("{}", serde_json::to_string_pretty(&status).unwrap());
                return Ok(ExitCode::SUCCESS);
            }
            if status.available {
                println!(
                    "{}: {} ({})",
                    locale.pick("ADB available", "ADB 可用"),
                    status
                        .path
                        .as_ref()
                        .map(|p| p.display().to_string())
                        .unwrap_or_default(),
                    status.source.as_deref().unwrap_or("-")
                );
                if let Some(ver) = status.version {
                    println!("{}: {ver}", locale.pick("Version", "版本"));
                }
            } else {
                print_adb_missing_guidance(locale);
            }
            Ok(ExitCode::SUCCESS)
        }
        Some(("install", args)) => {
            let channel = parse_channel(
                args.get_one::<String>("channel").expect("default"),
                args.get_one::<String>("url"),
            )?;
            let proxy = args
                .get_one::<String>("proxy")
                .map(String::as_str)
                .or(config.proxy_url.as_deref());
            let sink = make_progress_sink(json);
            let outcome =
                install_platform_tools(store, &channel, proxy, locale, cancel, sink.as_ref())
                    .await?;
            if json {
                println!("{}", serde_json::to_string_pretty(&outcome).unwrap());
            } else {
                println!(
                    "{}: {} ({})",
                    locale.pick("Installed ADB", "已安装 ADB"),
                    outcome.adb_path.display(),
                    outcome.version
                );
            }
            Ok(ExitCode::SUCCESS)
        }
        Some(("import", args)) => {
            let artifact = PathBuf::from(args.get_one::<String>("path").expect("required"));
            let outcome = import_adb_artifact(store, &artifact)?;
            let mut updated = config.clone();
            if outcome.adb_path == artifact {
                updated.adb_path = Some(outcome.adb_path.clone());
                store.save(&updated)?;
            }
            if json {
                println!("{}", serde_json::to_string_pretty(&outcome).unwrap());
            } else {
                println!(
                    "{}: {} ({})",
                    locale.pick("Imported ADB", "已导入 ADB"),
                    outcome.adb_path.display(),
                    outcome.version
                );
            }
            Ok(ExitCode::SUCCESS)
        }
        Some(("config", args)) => {
            let mut updated = config.clone();
            let mut changed = false;

            if let Some(lang_str) = args.get_one::<String>("set-lang") {
                updated.locale = Locale::from_str(lang_str)
                    .map_err(|detail| CoreError::InvalidArgument { detail })?;
                changed = true;
            }
            if let Some(p) = args.get_one::<String>("adb-path") {
                updated.adb_path = Some(PathBuf::from(p));
                changed = true;
            }
            if args.get_flag("clear-adb-path") {
                updated.adb_path = None;
                changed = true;
            }
            if let Some(proxy) = args.get_one::<String>("proxy") {
                updated.proxy_url = Some(proxy.clone());
                changed = true;
            }
            if args.get_flag("clear-proxy") {
                updated.proxy_url = None;
                changed = true;
            }
            if let Some(ch) = args.get_one::<String>("channel") {
                updated.download_channel = parse_channel(ch, args.get_one::<String>("custom-url"))?;
                changed = true;
            }

            if changed {
                store.save(&updated)?;
            }
            println!("{}", serde_json::to_string_pretty(&updated).unwrap());
            Ok(ExitCode::SUCCESS)
        }
        _ => Ok(ExitCode::FAILURE),
    }
}

fn parse_channel(raw: &str, custom_url: Option<&String>) -> CoreResult<DownloadChannel> {
    match raw {
        "auto" => Ok(DownloadChannel::Auto),
        "global" => Ok(DownloadChannel::GlobalOfficial),
        "china" => Ok(DownloadChannel::ChinaFast),
        "custom" => {
            let url = custom_url
                .cloned()
                .filter(|u| !u.trim().is_empty())
                .ok_or_else(|| CoreError::InvalidArgument {
                    detail: "--channel custom requires --url <ZIP_URL>".to_string(),
                })?;
            Ok(DownloadChannel::CustomUrl { url })
        }
        other => Err(CoreError::InvalidArgument {
            detail: format!("unknown download channel: {other}"),
        }),
    }
}

fn print_run_summary(record: &keepdroid_core::RunRecord, locale: Locale) {
    println!(
        "{}: {} ({:?})",
        locale.pick("Run", "运行编号"),
        record.run_id,
        record.status
    );
    println!(
        "{}: {}",
        locale.pick("Destination", "目标目录"),
        record.destination.display()
    );
    if let Some(b) = &record.backup {
        println!(
            "{}: {} {} ({}), {} {}, {} {}, {} {}",
            locale.pick("Backup", "备份结果"),
            b.files_copied,
            locale.pick("copied", "已拷贝"),
            format_bytes(b.bytes_copied),
            b.files_skipped_unchanged,
            locale.pick("unchanged", "增量跳过"),
            b.skipped.len(),
            locale.pick("unreadable skipped", "无权限跳过"),
            b.mirror_actions.len(),
            locale.pick("mirror actions", "镜像隔离项"),
        );
        if !b.case_collisions.is_empty() {
            println!(
                "  {}: {}",
                locale.pick("Case collisions mapped losslessly", "大小写冲突无损映射数"),
                b.case_collisions.len()
            );
        }
    }
    if let Some(v) = &record.verification {
        let live_note = if v.changed_during_backup.is_empty() {
            String::new()
        } else {
            format!(
                ", {} {}",
                v.changed_during_backup.len(),
                locale.pick("changed on phone after copy", "复制后手机端变动")
            )
        };
        println!(
            "{}: {:?} ({}/{} {}, {} {}, {} {}, {} {}, {} {}{live_note})",
            locale.pick("Verification", "独立校验"),
            v.status,
            v.matched_files,
            v.remote_files,
            locale.pick("matched", "匹配"),
            v.missing_on_local.len(),
            locale.pick("missing", "缺失"),
            v.size_mismatches.len(),
            locale.pick("size mismatches", "大小不符"),
            v.checksum_mismatches.len(),
            locale.pick("checksum mismatches", "哈希不符"),
            v.skipped_on_device.len(),
            locale.pick("device skips", "设备端无权限跳过"),
        );
    }
}

fn print_adb_missing_guidance(locale: Locale) {
    let urls = resolve_download_urls(&DownloadChannel::Auto, locale);
    eprintln!(
        "{}",
        locale.pick(
            "ADB executable was not found on this machine.",
            "本机未找到可用的 adb 可执行文件。"
        )
    );
    eprintln!(
        "{}",
        locale.pick(
            "1. Automatic install: `keepdroid adb install` (China network: `keepdroid adb install --channel china`, or add `--proxy http://127.0.0.1:7890`)",
            "1. 自动下载安装：运行 `keepdroid adb install --channel china`（可加 `--proxy http://127.0.0.1:7890`）"
        )
    );
    eprintln!(
        "{}",
        locale.pick(
            "2. Manual import: download platform-tools ZIP and run `keepdroid adb import <path-to-zip-or-adb>`",
            "2. 手动导入兜底：下载 platform-tools 压缩包或指定已有 adb，运行 `keepdroid adb import <文件路径>`"
        )
    );
    if !urls.is_empty() {
        eprintln!(
            "{}",
            locale.pick("Recommended download URLs:", "推荐下载地址：")
        );
        for u in urls {
            eprintln!("   - {}: {}", u.label, u.url);
        }
    }
}
