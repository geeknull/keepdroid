//! Localized `clap` command definition for the `keepdroid` CLI.

use clap::{Arg, ArgAction, Command};
use keepdroid_core::Locale;

/// Builds the full bilingual `clap::Command` hierarchy for `locale`.
pub fn build_command(locale: Locale) -> Command {
    let p = |en: &'static str, zh: &'static str| locale.pick(en, zh);

    Command::new("keepdroid")
        .version(env!("CARGO_PKG_VERSION"))
        .about(p(
            "Fast, verifiable ADB Android full-storage backup & companion file manager",
            "高速、可独立对账的 Android ADB 全存储备份工具与伴生文件管理器",
        ))
        .after_long_help(p(
            "Examples:\n  \
             keepdroid devices\n  \
             keepdroid scan --scope storage\n  \
             keepdroid scan --scope root\n  \
             keepdroid backup --mode snapshot --scope storage --dest ./backups\n  \
             keepdroid backup --mode append --scope storage --dest ./backups/phone --diff checksum\n  \
             keepdroid backup --mode mirror --scope storage --dest ./backups/phone\n  \
             keepdroid verify --local ./backups/phone --checksum\n  \
             keepdroid history list\n  \
             keepdroid files ls /storage/emulated/0",
            "示例：\n  \
             keepdroid devices\n  \
             keepdroid scan --scope storage\n  \
             keepdroid scan --scope root\n  \
             keepdroid backup --mode snapshot --scope storage --dest ./backups\n  \
             keepdroid backup --mode append --scope storage --dest ./backups/phone --diff checksum\n  \
             keepdroid backup --mode mirror --scope storage --dest ./backups/phone\n  \
             keepdroid verify --local ./backups/phone --checksum\n  \
             keepdroid history list\n  \
             keepdroid files ls /storage/emulated/0",
        ))
        .subcommand_required(true)
        .arg_required_else_help(true)
        .arg(
            Arg::new("lang")
                .long("lang")
                .global(true)
                .value_name("LOCALE")
                .help(p(
                    "Display language override: en-US or zh-CN",
                    "覆盖显示语言：en-US 或 zh-CN",
                )),
        )
        .arg(
            Arg::new("json")
                .long("json")
                .global(true)
                .action(ArgAction::SetTrue)
                .help(p("Output structured JSON", "输出结构化 JSON")),
        )
        .subcommand(build_devices_cmd(locale))
        .subcommand(build_scan_cmd(locale))
        .subcommand(build_backup_cmd(locale))
        .subcommand(build_verify_cmd(locale))
        .subcommand(build_history_cmd(locale))
        .subcommand(build_apps_cmd(locale))
        .subcommand(build_files_cmd(locale))
        .subcommand(build_adb_cmd(locale))
}

fn serial_arg(locale: Locale) -> Arg {
    Arg::new("serial")
        .short('s')
        .long("serial")
        .value_name("SERIAL")
        .help(locale.pick(
            "Target device serial (auto-selected when one online device is attached)",
            "目标设备序列号（仅连接一台在线设备时自动选择）",
        ))
}

fn build_devices_cmd(locale: Locale) -> Command {
    let p = |en: &'static str, zh: &'static str| locale.pick(en, zh);
    Command::new("devices")
        .about(p(
            "List wired USB and wireless ADB devices or manage wireless pairing",
            "列出有线 USB 与无线 ADB 设备，或管理无线调试配对连接",
        ))
        .subcommand(
            Command::new("wireless")
                .about(p(
                    "Pair, connect, or disconnect Android 11+ wireless ADB devices",
                    "配对、连接或断开 Android 11+ 无线调试设备",
                ))
                .subcommand_required(true)
                .subcommand(
                    Command::new("pair")
                        .about(p(
                            "Pair a device using its wireless debugging IP:port and 6-digit code",
                            "使用无线调试 IP:端口 与六位配对码完成配对",
                        ))
                        .arg(
                            Arg::new("endpoint")
                                .required(true)
                                .value_name("HOST:PORT")
                                .help(p("Pairing address shown on device", "手机显示的配对地址")),
                        )
                        .arg(
                            Arg::new("code")
                                .required(true)
                                .value_name("CODE")
                                .help(p("6-digit wireless pairing code", "6 位无线配对码")),
                        ),
                )
                .subcommand(
                    Command::new("connect")
                        .about(p(
                            "Connect to a wireless ADB endpoint (host:port)",
                            "连接无线 ADB 端点（host:port）",
                        ))
                        .arg(
                            Arg::new("endpoint")
                                .required(true)
                                .value_name("HOST:PORT")
                                .help(p("Wireless debugging connect address", "无线调试连接地址")),
                        ),
                )
                .subcommand(
                    Command::new("disconnect")
                        .about(p(
                            "Disconnect a wireless ADB endpoint (or all when omitted)",
                            "断开无线 ADB 连接（省略地址时断开全部）",
                        ))
                        .arg(
                            Arg::new("endpoint")
                                .value_name("HOST:PORT")
                                .help(p("Optional endpoint to disconnect", "可选要断开的地址")),
                        ),
                ),
        )
}

fn build_scan_cmd(locale: Locale) -> Command {
    let p = |en: &'static str, zh: &'static str| locale.pick(en, zh);
    Command::new("scan")
        .about(p(
            "Scan user storage volumes (/storage) or full-root (/) with mount deduplication",
            "扫描全部用户存储区（/storage）或根目录（/），透明展示去重与高价值目录",
        ))
        .arg(serial_arg(locale))
        .arg(
            Arg::new("scope")
                .long("scope")
                .default_value("storage")
                .value_parser(["storage", "root", "custom"])
                .help(p(
                    "Scan scope: storage (all /storage volumes), root (best-effort /), or custom",
                    "扫描范围：storage（全部用户存储区）、root（从 / 尽最大努力）或 custom",
                )),
        )
        .arg(
            Arg::new("path")
                .long("path")
                .value_name("REMOTE_PATH")
                .action(ArgAction::Append)
                .help(p(
                    "Remote Android path to scan (required when --scope custom)",
                    "指定要扫描的手机路径（--scope custom 时必填，可重复传入）",
                )),
        )
}

fn build_backup_cmd(locale: Locale) -> Command {
    let p = |en: &'static str, zh: &'static str| locale.pick(en, zh);
    Command::new("backup")
        .about(p(
            "Back up Android storage safely (read-only on phone) with independent verification",
            "安全只读备份 Android 存储（支持快照、增量追加、镜像隔离与独立对账）",
        ))
        .arg(serial_arg(locale))
        .arg(
            Arg::new("mode")
                .long("mode")
                .default_value("snapshot")
                .value_parser(["snapshot", "append", "mirror"])
                .help(p(
                    "Backup mode: snapshot (new dated folder), append (resume/no host deletes), mirror (existing dir only)",
                    "备份模式：snapshot（新建归档）、append（增量追加不删旧文件）、mirror（仅复用已有目录）",
                )),
        )
        .arg(
            Arg::new("scope")
                .long("scope")
                .default_value("storage")
                .value_parser(["storage", "root", "custom"])
                .help(p(
                    "Backup scope: storage, root (/ best-effort), or custom",
                    "备份范围：storage（全部用户存储区）、root（/ 全盘尽最大努力）或 custom",
                )),
        )
        .arg(
            Arg::new("path")
                .long("path")
                .value_name("REMOTE_PATH")
                .action(ArgAction::Append)
                .help(p(
                    "Remote Android directory to back up (when --scope custom)",
                    "指定备份的手机目录（--scope custom 时使用，可重复）",
                )),
        )
        .arg(
            Arg::new("dest")
                .short('d')
                .long("dest")
                .required(true)
                .value_name("DIR")
                .help(p(
                    "Host destination root (snapshot) or target backup folder (append/mirror)",
                    "本机目标父目录（snapshot）或复用目录（append/mirror）",
                )),
        )
        .arg(
            Arg::new("name")
                .long("name")
                .value_name("FOLDER_NAME")
                .help(p(
                    "Custom snapshot subfolder name (snapshot mode only)",
                    "自定义快照子目录名（仅 snapshot 模式有效）",
                )),
        )
        .arg(
            Arg::new("diff")
                .long("diff")
                .default_value("fast")
                .value_parser(["fast", "size-only", "checksum"])
                .help(p(
                    "Incremental diff rule: fast (size + mtime tolerance), size-only, or checksum",
                    "增量比对模式：fast（大小 + 时间容差）、size-only（仅字节数）或 checksum（哈希严格模式）",
                )),
        )
        .arg(
            Arg::new("mtime-tolerance")
                .long("mtime-tolerance")
                .default_value("2")
                .value_name("SECS")
                .help(p(
                    "Allowed mtime drift in seconds for --diff fast",
                    "--diff fast 允许的修改时间误差秒数",
                )),
        )
        .arg(
            Arg::new("checksum-algo")
                .long("checksum-algo")
                .default_value("sha256")
                .value_parser(["sha256", "md5"])
                .help(p("Digest algorithm: sha256 or md5", "校验哈希算法：sha256 或 md5")),
        )
        .arg(
            Arg::new("delete")
                .long("delete")
                .action(ArgAction::SetTrue)
                .help(p(
                    "Mirror mode only: permanently delete extra host files instead of quarantining in _keepdroid_removed/",
                    "仅 mirror 模式：永久删除本机多余文件（默认安全移入 _keepdroid_removed/ 隔离区）",
                )),
        )
        .arg(
            Arg::new("include-apps")
                .long("include-apps")
                .action(ArgAction::SetTrue)
                .help(p(
                    "Export third-party package inventory into _keepdroid_meta/installed-apps.json",
                    "导出第三方应用清单到 _keepdroid_meta/installed-apps.json",
                )),
        )
        .arg(
            Arg::new("export-apks")
                .long("export-apks")
                .action(ArgAction::SetTrue)
                .help(p(
                    "Also pull third-party APKs into _keepdroid_meta/apks/",
                    "同时拉取第三方应用 APK 到 _keepdroid_meta/apks/",
                )),
        )
        .arg(
            Arg::new("no-verify")
                .long("no-verify")
                .action(ArgAction::SetTrue)
                .help(p(
                    "Skip automatic independent post-backup verification",
                    "跳过备份后的自动独立校验",
                )),
        )
        .arg(
            Arg::new("verify-checksum")
                .long("verify-checksum")
                .action(ArgAction::SetTrue)
                .help(p(
                    "Use cryptographic checksum comparison during post-backup verification",
                    "备份后独立校验启用加密哈希比对",
                )),
        )
}

fn build_verify_cmd(locale: Locale) -> Command {
    let p = |en: &'static str, zh: &'static str| locale.pick(en, zh);
    Command::new("verify")
        .about(p(
            "Independently verify a host backup folder against the connected device",
            "独立重扫手机与本机目录，执行 NFC 归一化字节对账或哈希校验",
        ))
        .arg(serial_arg(locale))
        .arg(
            Arg::new("local")
                .short('l')
                .long("local")
                .required(true)
                .value_name("DIR")
                .help(p(
                    "Local backup directory to verify",
                    "待校验的本机备份目录",
                )),
        )
        .arg(
            Arg::new("scope")
                .long("scope")
                .default_value("auto")
                .value_parser(["auto", "storage", "root", "custom"])
                .help(p(
                    "Scope to verify: auto (infer from local layout), storage, root, or custom",
                    "校验范围：auto（从本机目录自动推断）、storage、root 或 custom",
                )),
        )
        .arg(
            Arg::new("path")
                .long("path")
                .value_name("REMOTE_PATH")
                .action(ArgAction::Append)
                .help(p(
                    "Remote Android path when --scope custom",
                    "--scope custom 时指定手机路径",
                )),
        )
        .arg(
            Arg::new("checksum")
                .long("checksum")
                .action(ArgAction::SetTrue)
                .help(p(
                    "Verify SHA-256 or MD5 digests in addition to exact byte sizes",
                    "除精确字节数外额外验证 SHA-256 或 MD5 哈希",
                )),
        )
        .arg(
            Arg::new("checksum-algo")
                .long("checksum-algo")
                .default_value("sha256")
                .value_parser(["sha256", "md5"])
                .help(p(
                    "Digest algorithm: sha256 or md5",
                    "校验哈希算法：sha256 或 md5",
                )),
        )
}

fn build_history_cmd(locale: Locale) -> Command {
    let p = |en: &'static str, zh: &'static str| locale.pick(en, zh);
    Command::new("history")
        .about(p(
            "Inspect shared backup and verification history stored in ~/.keepdroid/history",
            "查看 CLI 与桌面端共享的备份与校验历史账本（~/.keepdroid/history）",
        ))
        .subcommand_required(true)
        .subcommand(Command::new("list").about(p("List recorded runs", "列出历史运行记录")))
        .subcommand(
            Command::new("show")
                .about(p("Show summary for a specific run", "查看某次运行摘要"))
                .arg(
                    Arg::new("run_id")
                        .required(true)
                        .value_name("RUN_ID")
                        .help(p("Run identifier", "运行编号")),
                ),
        )
        .subcommand(
            Command::new("report")
                .about(p(
                    "Print the full Markdown audit report for a run",
                    "打印某次运行的完整 Markdown 审计报告",
                ))
                .arg(
                    Arg::new("run_id")
                        .required(true)
                        .value_name("RUN_ID")
                        .help(p("Run identifier", "运行编号")),
                ),
        )
        .subcommand(
            Command::new("delete")
                .about(p("Delete a run record from history", "删除一条历史记录"))
                .arg(
                    Arg::new("run_id")
                        .required(true)
                        .value_name("RUN_ID")
                        .help(p("Run identifier", "运行编号")),
                ),
        )
}

fn build_apps_cmd(locale: Locale) -> Command {
    let p = |en: &'static str, zh: &'static str| locale.pick(en, zh);
    Command::new("apps")
        .about(p(
            "List installed third-party apps and export app inventory or APKs",
            "列出已安装第三方应用，并支持导出清单与 APK 文件",
        ))
        .subcommand_required(true)
        .subcommand(
            Command::new("list")
                .about(p("List installed third-party packages", "列出第三方安装包"))
                .arg(serial_arg(locale)),
        )
        .subcommand(
            Command::new("export")
                .about(p(
                    "Export installed-apps.json and optionally pull APKs",
                    "导出 installed-apps.json 并可选拉取 APK",
                ))
                .arg(serial_arg(locale))
                .arg(
                    Arg::new("dest")
                        .short('d')
                        .long("dest")
                        .required(true)
                        .value_name("DIR")
                        .help(p(
                            "Backup directory to store _keepdroid_meta/",
                            "保存 _keepdroid_meta/ 的目标目录",
                        )),
                )
                .arg(
                    Arg::new("apks")
                        .long("apks")
                        .action(ArgAction::SetTrue)
                        .help(p("Also pull APK files", "同时拉取 APK 文件")),
                ),
        )
}

fn build_files_cmd(locale: Locale) -> Command {
    let p = |en: &'static str, zh: &'static str| locale.pick(en, zh);
    Command::new("files")
        .about(p(
            "Companion phone file manager (browse /storage or /, pull, push, mkdir, mv, rm)",
            "伴生手机文件管理（支持浏览 /storage 与 /，下载、上传、建目录、重命名与删除）",
        ))
        .subcommand_required(true)
        .subcommand(
            Command::new("ls")
                .about(p("List entries in a remote directory", "列出手机目录内容"))
                .arg(serial_arg(locale))
                .arg(
                    Arg::new("path")
                        .default_value("/storage/emulated/0")
                        .value_name("REMOTE_PATH")
                        .help(p(
                            "Remote directory path (default /storage/emulated/0)",
                            "远程目录路径（默认 /storage/emulated/0）",
                        )),
                ),
        )
        .subcommand(
            Command::new("search")
                .about(p(
                    "Search filenames under a remote directory",
                    "在手机目录下按名称搜索文件",
                ))
                .arg(serial_arg(locale))
                .arg(Arg::new("query").required(true).value_name("QUERY"))
                .arg(
                    Arg::new("root")
                        .long("root")
                        .default_value("/storage/emulated/0")
                        .value_name("REMOTE_PATH"),
                )
                .arg(
                    Arg::new("limit")
                        .long("limit")
                        .default_value("100")
                        .value_name("COUNT"),
                ),
        )
        .subcommand(
            Command::new("pull")
                .about(p(
                    "Download a remote file or directory to host",
                    "从手机下载文件或目录到本机",
                ))
                .arg(serial_arg(locale))
                .arg(Arg::new("remote").required(true).value_name("REMOTE_PATH"))
                .arg(Arg::new("local").required(true).value_name("LOCAL_PATH"))
                .arg(
                    Arg::new("dir")
                        .long("dir")
                        .action(ArgAction::SetTrue)
                        .help(p("Download as a directory stream", "按目录流下载")),
                ),
        )
        .subcommand(
            Command::new("push")
                .about(p(
                    "Upload a host file or directory to phone",
                    "从本机上传文件或目录到手机",
                ))
                .arg(serial_arg(locale))
                .arg(Arg::new("local").required(true).value_name("LOCAL_PATH"))
                .arg(Arg::new("remote").required(true).value_name("REMOTE_PATH")),
        )
        .subcommand(
            Command::new("mkdir")
                .about(p("Create a directory on the phone", "在手机上创建目录"))
                .arg(serial_arg(locale))
                .arg(Arg::new("remote").required(true).value_name("REMOTE_PATH")),
        )
        .subcommand(
            Command::new("mv")
                .about(p(
                    "Rename or move a remote file or directory",
                    "重命名或移动手机文件/目录",
                ))
                .arg(serial_arg(locale))
                .arg(Arg::new("from").required(true).value_name("SRC"))
                .arg(Arg::new("to").required(true).value_name("DEST")),
        )
        .subcommand(
            Command::new("rm")
                .about(p(
                    "Delete a remote file or directory (requires --yes)",
                    "删除手机文件或目录（需传 --yes 确认）",
                ))
                .arg(serial_arg(locale))
                .arg(Arg::new("remote").required(true).value_name("REMOTE_PATH"))
                .arg(
                    Arg::new("yes")
                        .long("yes")
                        .action(ArgAction::SetTrue)
                        .required(true)
                        .help(p("Confirm deletion on device", "确认删除设备端目标")),
                ),
        )
}

fn build_adb_cmd(locale: Locale) -> Command {
    let p = |en: &'static str, zh: &'static str| locale.pick(en, zh);
    Command::new("adb")
        .about(p(
            "Inspect, download, import, or configure the host adb executable",
            "探测、自动下载（支持中国大陆直连源与代理）、手动导入或配置本机 adb",
        ))
        .subcommand_required(true)
        .subcommand(Command::new("status").about(p("Check ADB availability and active discovery tier", "检查 ADB 可用状态与探测来源")))
        .subcommand(
            Command::new("install")
                .about(p(
                    "Download and install Android platform-tools into ~/.keepdroid/tools/",
                    "自动下载并安装 Android platform-tools 到 ~/.keepdroid/tools/",
                ))
                .arg(
                    Arg::new("channel")
                        .long("channel")
                        .default_value("auto")
                        .value_parser(["auto", "global", "china", "custom"])
                        .help(p(
                            "Download source: auto, global (dl.google.com), china (googledownloads.cn + Tencent Cloud), or custom",
                            "下载通道：auto、global（Google 国际）、china（googledownloads.cn + 腾讯云镜像）或 custom",
                        )),
                )
                .arg(
                    Arg::new("url")
                        .long("url")
                        .value_name("URL")
                        .help(p("Explicit ZIP URL when --channel custom", "--channel custom 时指定 ZIP 地址")),
                )
                .arg(
                    Arg::new("proxy")
                        .long("proxy")
                        .value_name("PROXY_URL")
                        .help(p("Optional HTTP/HTTPS/SOCKS5 proxy URL", "可选 HTTP/HTTPS/SOCKS5 代理地址")),
                ),
        )
        .subcommand(
            Command::new("import")
                .about(p(
                    "Import a local platform-tools*.zip archive or existing adb binary",
                    "手动导入本地 platform-tools*.zip 或已有 adb 可执行文件",
                ))
                .arg(Arg::new("path").required(true).value_name("PATH")),
        )
        .subcommand(
            Command::new("config")
                .about(p("View or update ~/.keepdroid/config.json", "查看或更新 ~/.keepdroid/config.json"))
                .arg(Arg::new("set-lang").long("set-lang").value_name("LOCALE"))
                .arg(Arg::new("adb-path").long("adb-path").value_name("PATH"))
                .arg(
                    Arg::new("clear-adb-path")
                        .long("clear-adb-path")
                        .action(ArgAction::SetTrue),
                )
                .arg(Arg::new("proxy").long("proxy").value_name("PROXY_URL"))
                .arg(
                    Arg::new("clear-proxy")
                        .long("clear-proxy")
                        .action(ArgAction::SetTrue),
                )
                .arg(
                    Arg::new("channel")
                        .long("channel")
                        .value_parser(["auto", "global", "china", "custom"]),
                )
                .arg(Arg::new("custom-url").long("custom-url").value_name("URL")),
        )
}
