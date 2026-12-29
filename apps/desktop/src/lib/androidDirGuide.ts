import type { DevicePackageHint, Locale } from "../types/keepdroid";

export type DirectoryTagTone = "personal" | "ecosystem" | "muted" | "cache";

export interface DirectoryTip {
  /** Concise 2-4 character category badge shown in transfer queues and tags. */
  tag: string;
  /** Visual tone for subtle badge styling. */
  tone: DirectoryTagTone;
  /** Short scannable inline hint displayed right beside the directory name. */
  short: string;
  /** Fuller explanation shown in the hover tooltip. */
  detail: string;
  /** True for Linux virtual kernel pseudo-filesystems auto-guarded during full-root scans. */
  isVirtualKernel?: boolean;
}

interface BilingualTip {
  zhTag: string;
  enTag: string;
  tone: DirectoryTagTone;
  zhShort: string;
  zhDetail: string;
  enShort: string;
  enDetail: string;
  isVirtualKernel?: boolean;
}

/**
 * Curated Android root (`/`) partition and mount guide, authored directly from AOSP and Linux
 * filesystem conventions under KeepDroid's MIT/Apache-2.0 dual license.
 */
const ROOT_DIR_GUIDE: Record<string, BilingualTip> = {
  "/storage": {
    zhTag: "用户存储",
    enTag: "Storage",
    tone: "personal",
    zhShort: "用户存储总入口",
    zhDetail: "包含手机内置存储 (emulated/0)、应用双开空间和外置 SD 卡，是日常备份的核心目录。",
    enShort: "User storage root",
    enDetail: "Contains internal user storage (emulated/0), secondary/dual-app profiles, and external SD cards.",
  },
  "/sdcard": {
    zhTag: "存储链接",
    enTag: "Symlink",
    tone: "cache",
    zhShort: "内置存储快捷链接",
    zhDetail: "指向 /storage/emulated/0 的软链接；备份根目录时会自动去重，不会重复拷贝。",
    enShort: "Internal storage link",
    enDetail: "Symlink to /storage/emulated/0. Automatically deduplicated during root backups.",
  },
  "/data": {
    zhTag: "系统私有",
    enTag: "Private",
    tone: "ecosystem",
    zhShort: "应用与系统私有数据",
    zhDetail: "存放应用数据库、账号配置与加密分区；未 Root 设备上由系统锁定，无法直接读取。",
    enShort: "Private app & system data",
    enDetail: "Stores private app databases and system state. Restricted by Android SELinux without Root.",
  },
  "/data_mirror": {
    zhTag: "系统镜像",
    enTag: "Mirror",
    tone: "ecosystem",
    zhShort: "私有数据挂载镜像",
    zhDetail: "Android 11+ 用于隔离应用数据视图的内核绑定挂载目录，未 Root 不可读。",
    enShort: "Data mount mirror",
    enDetail: "Android 11+ isolated bind-mount mirror for app data; restricted without Root.",
  },
  "/system": {
    zhTag: "系统分区",
    enTag: "System",
    tone: "ecosystem",
    zhShort: "Android 系统核心",
    zhDetail: "只读系统分区，存放 Android 操作系统框架、系统应用与运行库。",
    enShort: "Android OS core",
    enDetail: "Read-only partition holding Android framework, system apps, and core libraries.",
  },
  "/system_ext": {
    zhTag: "系统扩展",
    enTag: "SysExt",
    tone: "ecosystem",
    zhShort: "系统扩展组件",
    zhDetail: "厂商或 AOSP 扩展的系统框架与模块（只读分区）。",
    enShort: "System extensions",
    enDetail: "Read-only partition for extended system framework modules.",
  },
  "/vendor": {
    zhTag: "硬件驱动",
    enTag: "Vendor",
    tone: "ecosystem",
    zhShort: "硬件驱动与底层固件",
    zhDetail: "芯片平台驱动、HAL 接口与机型硬件适配组件（只读分区）。",
    enShort: "Hardware drivers & HAL",
    enDetail: "Read-only SoC drivers, vendor HALs, and hardware libraries.",
  },
  "/product": {
    zhTag: "机型组件",
    enTag: "Product",
    tone: "ecosystem",
    zhShort: "机型定制与预装组件",
    zhDetail: "面向具体机型的系统预装应用与配置资源（只读分区）。",
    enShort: "Product apps & overlays",
    enDetail: "Device-specific bundled apps, overlays, and product resources (read-only).",
  },
  "/odm": {
    zhTag: "ODM 分区",
    enTag: "ODM",
    tone: "ecosystem",
    zhShort: "ODM 硬件定制配置",
    zhDetail: "代工厂或具体硬件变体的底层配置与驱动（只读）。",
    enShort: "ODM hardware config",
    enDetail: "Original design manufacturer board-specific configs and drivers.",
  },
  "/oem": {
    zhTag: "厂商配置",
    enTag: "OEM",
    tone: "ecosystem",
    zhShort: "厂商 / 运营商配置",
    zhDetail: "运营商或品牌定制的参数配置目录（只读）。",
    enShort: "OEM / carrier config",
    enDetail: "Carrier or OEM preset configuration partition.",
  },
  "/apex": {
    zhTag: "系统模块",
    enTag: "APEX",
    tone: "ecosystem",
    zhShort: "模块化系统更新包",
    zhDetail: "Android Mainline 独立升级的系统组件挂载区（如编解码器、网络栈、ART）。",
    enShort: "Mainline APEX modules",
    enDetail: "Mounted Android Project Mainline system modules (ART, media, networking).",
  },
  "/etc": {
    zhTag: "系统配置",
    enTag: "Config",
    tone: "ecosystem",
    zhShort: "系统全局配置文件",
    zhDetail: "通常链接至 /system/etc，存放 hosts、权限清单与网络参数。",
    enShort: "System config files",
    enDetail: "Usually links to /system/etc; stores hosts, permissions, and system configs.",
  },
  "/bin": {
    zhTag: "系统命令",
    enTag: "Binaries",
    tone: "ecosystem",
    zhShort: "系统命令行工具",
    zhDetail: "指向 /system/bin，存放 shell、toybox 等基础系统可执行程序。",
    enShort: "System CLI binaries",
    enDetail: "Links to /system/bin containing shell and toybox utilities.",
  },
  "/proc": {
    zhTag: "虚拟内核",
    enTag: "Virtual",
    tone: "cache",
    zhShort: "内核运行态（虚拟）",
    zhDetail: "Linux 内核在内存中实时生成的进程与硬件状态，并非磁盘文件；备份时自动跳过以防卡死。",
    enShort: "Kernel runtime (virtual)",
    enDetail: "Virtual procfs exposing live kernel/process state; automatically skipped during backups.",
    isVirtualKernel: true,
  },
  "/sys": {
    zhTag: "虚拟内核",
    enTag: "Virtual",
    tone: "cache",
    zhShort: "硬件设备树（虚拟）",
    zhDetail: "Linux 内核 sysfs 硬件控制接口，并非真实文件；备份时自动跳过。",
    enShort: "Kernel sysfs (virtual)",
    enDetail: "Virtual sysfs hardware interface; automatically skipped during backups.",
    isVirtualKernel: true,
  },
  "/dev": {
    zhTag: "虚拟内核",
    enTag: "Virtual",
    tone: "cache",
    zhShort: "硬件设备节点（虚拟）",
    zhDetail: "屏幕、传感器、块设备等内核节点文件，并非用户数据；备份时自动跳过。",
    enShort: "Device nodes (virtual)",
    enDetail: "Virtual kernel device nodes; automatically skipped during backups.",
    isVirtualKernel: true,
  },
  "/d": {
    zhTag: "虚拟内核",
    enTag: "Virtual",
    tone: "cache",
    zhShort: "内核调试接口（虚拟）",
    zhDetail: "DebugFS 调试挂载链接，仅用于内核排障，不含用户文件。",
    enShort: "Kernel debugfs (virtual)",
    enDetail: "Kernel DebugFS link for low-level diagnostics; no user files.",
    isVirtualKernel: true,
  },
  "/config": {
    zhTag: "虚拟内核",
    enTag: "Virtual",
    tone: "cache",
    zhShort: "内核动态配置（虚拟）",
    zhDetail: "Linux ConfigFS 虚拟挂载点，用于 USB 复合设备等内核参数。",
    enShort: "Kernel configfs (virtual)",
    enDetail: "Virtual kernel ConfigFS interface (e.g., USB gadget configuration).",
    isVirtualKernel: true,
  },
  "/acct": {
    zhTag: "虚拟内核",
    enTag: "Virtual",
    tone: "cache",
    zhShort: "进程资源计费（虚拟）",
    zhDetail: "内核 cgroup 进程 CPU/资源统计虚拟目录。",
    enShort: "Process accounting (virtual)",
    enDetail: "Virtual cgroup accounting hierarchy.",
    isVirtualKernel: true,
  },
  "/mnt": {
    zhTag: "挂载点",
    enTag: "Mounts",
    tone: "ecosystem",
    zhShort: "系统临时挂载点",
    zhDetail: "包含外部存储和运行期绑定视图；重复挂载在备份时自动去重。",
    enShort: "System mount points",
    enDetail: "Runtime and external mount views; duplicate bind mounts are deduplicated automatically.",
  },
  "/cache": {
    zhTag: "系统缓存",
    enTag: "Cache",
    tone: "cache",
    zhShort: "系统升级与恢复缓存",
    zhDetail: "OTA 更新与 Recovery 缓存分区，未 Root 设备由系统限制读取。",
    enShort: "OTA & recovery cache",
    enDetail: "OTA update and recovery cache partition; restricted by Android without Root.",
  },
  "/metadata": {
    zhTag: "加密元数据",
    enTag: "Metadata",
    tone: "ecosystem",
    zhShort: "分区加密与升级元数据",
    zhDetail: "存放文件级加密密钥元数据与 A/B 升级状态，由系统严格锁定。",
    enShort: "Encryption & OTA metadata",
    enDetail: "Stores FBE encryption and update metadata; strictly locked by Android.",
  },
  "/efs": {
    zhTag: "基带校准",
    enTag: "Baseband",
    tone: "ecosystem",
    zhShort: "基带与 IMEI 校准区",
    zhDetail: "存放基带、Wi-Fi MAC 和设备序列号等敏感分区，非 Root 不可读。",
    enShort: "Baseband & IMEI calibration",
    enDetail: "Sensitive baseband/IMEI calibration partition; restricted without Root.",
  },
  "/persist": {
    zhTag: "校准分区",
    enTag: "Persist",
    tone: "ecosystem",
    zhShort: "传感器与设备校准区",
    zhDetail: "存放摄像头、指纹、蓝牙等出厂校准参数，未 Root 不可读。",
    enShort: "Factory sensor calibration",
    enDetail: "Factory calibration data for sensors and radios; restricted without Root.",
  },
  "/linkerconfig": {
    zhTag: "系统运行",
    enTag: "Linker",
    tone: "ecosystem",
    zhShort: "动态链接器命名空间",
    zhDetail: "开机时动态生成的共享库加载规则，无用户数据。",
    enShort: "Linker namespaces",
    enDetail: "Boot-generated dynamic linker namespace configuration.",
  },
  "/debug_ramdisk": {
    zhTag: "引导盘",
    enTag: "Ramdisk",
    tone: "cache",
    zhShort: "启动调试内存盘",
    zhDetail: "Android 早期引导阶段挂载的临时内存目录。",
    enShort: "Boot debug ramdisk",
    enDetail: "Temporary ramdisk mounted during early boot.",
  },
  "/postinstall": {
    zhTag: "OTA 挂载",
    enTag: "OTA",
    tone: "cache",
    zhShort: "OTA 后置脚本挂载点",
    zhDetail: "无缝系统更新完成前用于执行后置脚本的空挂载目录。",
    enShort: "OTA postinstall mount",
    enDetail: "Mount point used during A/B seamless OTA updates.",
  },
  "/second_stage_resources": {
    zhTag: "引导资源",
    enTag: "Boot",
    tone: "ecosystem",
    zhShort: "二阶段启动资源",
    zhDetail: "系统引导第二阶段使用的只读启动资源。",
    enShort: "Second-stage boot resources",
    enDetail: "Read-only resources used during second-stage Android init.",
  },
  "/lost+found": {
    zhTag: "碎片回收",
    enTag: "Recovery",
    tone: "cache",
    zhShort: "文件系统碎片回收区",
    zhDetail: "ext4 文件系统修复时回收的孤立文件块目录，仅限 Root 读取。",
    enShort: "Filesystem recovery scraps",
    enDetail: "Orphaned blocks recovered by fsck; root-only.",
  },
  "/mi_ext": {
    zhTag: "小米扩展",
    enTag: "MIUI Ext",
    tone: "ecosystem",
    zhShort: "小米系统定制扩展",
    zhDetail: "MIUI / HyperOS 机型扩展配置与资源分区（只读）。",
    enShort: "Xiaomi ROM extensions",
    enDetail: "MIUI / HyperOS device customization partition (read-only).",
  },
  "/cust": {
    zhTag: "区域定制",
    enTag: "Cust",
    tone: "ecosystem",
    zhShort: "厂商区域定制分区",
    zhDetail: "存放地区化预置配置与主题资源（只读）。",
    enShort: "Regional ROM customization",
    enDetail: "Vendor regional configuration and preset assets (read-only).",
  },
  "/firmware": {
    zhTag: "底层固件",
    enTag: "Firmware",
    tone: "ecosystem",
    zhShort: "基带与协处理器固件",
    zhDetail: "调制解调器、Wi-Fi 和音频 DSP 固件镜像（只读）。",
    enShort: "Modem & DSP firmware",
    enDetail: "Read-only radio, modem, and coprocessor firmware images.",
  },
  "/bt_firmware": {
    zhTag: "蓝牙固件",
    enTag: "BT FW",
    tone: "ecosystem",
    zhShort: "蓝牙芯片固件",
    zhDetail: "蓝牙模块底层固件镜像（只读）。",
    enShort: "Bluetooth firmware",
    enDetail: "Read-only Bluetooth controller firmware.",
  },
  "/dsp": {
    zhTag: "DSP 固件",
    enTag: "DSP",
    tone: "ecosystem",
    zhShort: "数字信号处理器固件",
    zhDetail: "高通 Hexagon DSP 音频/影像加速固件（只读）。",
    enShort: "DSP firmware",
    enDetail: "Read-only Hexagon DSP libraries and firmware.",
  },
  "/tmp": {
    zhTag: "临时目录",
    enTag: "Temp",
    tone: "cache",
    zhShort: "临时文件目录",
    zhDetail: "系统或脚本运行期使用的临时缓存区，重启后清空。",
    enShort: "Temporary files",
    enDetail: "Transient scratch directory cleared across reboots.",
  },
  "/storage/emulated": {
    zhTag: "用户存储",
    enTag: "Storage",
    tone: "personal",
    zhShort: "多用户内置存储",
    zhDetail: "按用户 ID 区分主空间 (0) 与双开/分身空间 (如 999)。",
    enShort: "Multi-user internal storage",
    enDetail: "Separates primary user storage (0) from work or dual-app profiles (e.g., 999).",
  },
  "/storage/emulated/0": {
    zhTag: "主存储",
    enTag: "Primary",
    tone: "personal",
    zhShort: "主用户内置存储",
    zhDetail: "日常使用的手机主存储空间，包含相册、下载、文档和 Android/data。",
    enShort: "Primary user storage",
    enDetail: "Main internal storage holding photos, downloads, documents, and Android/data.",
  },
  "/storage/self": {
    zhTag: "存储别名",
    enTag: "Alias",
    tone: "cache",
    zhShort: "当前进程存储视图",
    zhDetail: "系统为当前进程映射的存储别名，备份时自动去重。",
    enShort: "Process storage alias",
    enDetail: "Runtime alias for the active user storage; deduplicated automatically.",
  },
};

/**
 * Curated Android shared storage (`/storage/emulated/0/...`) guide covering AOSP standard
 * `Environment.DIRECTORY_*` folders, OEM ROM folders, and common app-created directories.
 */
const USER_STORAGE_GUIDE: Record<string, BilingualTip> = {
  // --- AOSP standard user media & document directories ---
  dcim: {
    zhTag: "相机相册",
    enTag: "Camera",
    tone: "personal",
    zhShort: "相机照片、视频与截屏",
    zhDetail: "Android 标准数码影像目录 (Environment.DIRECTORY_DCIM)，存放相机照片、视频与系统截屏。",
    enShort: "Camera photos & screenshots",
    enDetail: "Android standard DCIM folder (Environment.DIRECTORY_DCIM) for camera photos, videos, and screenshots.",
  },
  "dcim/camera": {
    zhTag: "相机原图",
    enTag: "Camera",
    tone: "personal",
    zhShort: "相机照片与视频",
    zhDetail: "系统相机默认保存的照片与录像目录。",
    enShort: "Camera roll",
    enDetail: "Default folder for photos and videos captured by the Camera app.",
  },
  "dcim/screenshots": {
    zhTag: "系统截屏",
    enTag: "Screenshots",
    tone: "personal",
    zhShort: "系统截屏图片",
    zhDetail: "系统截屏默认保存目录。",
    enShort: "Screenshots",
    enDetail: "Default folder for device screenshots.",
  },
  "dcim/screenrecorder": {
    zhTag: "屏幕录制",
    enTag: "ScreenRec",
    tone: "personal",
    zhShort: "系统录屏视频",
    zhDetail: "系统内置录屏工具生成的视频目录。",
    enShort: "Screen recordings",
    enDetail: "Videos captured by the built-in screen recorder.",
  },
  pictures: {
    zhTag: "相册图片",
    enTag: "Pictures",
    tone: "personal",
    zhShort: "应用保存的图片目录",
    zhDetail: "Android 标准图片目录 (Environment.DIRECTORY_PICTURES)，存放应用保存到相册的图片。",
    enShort: "Standard pictures folder",
    enDetail: "Android standard pictures folder (Environment.DIRECTORY_PICTURES) for images saved by apps.",
  },
  "pictures/weixin": {
    zhTag: "微信图片",
    enTag: "WeChat",
    tone: "personal",
    zhShort: "微信保存到相册的图片",
    zhDetail: "微信中手动保存图片到系统相册的输出目录。",
    enShort: "WeChat saved photos",
    enDetail: "Photos manually saved to the gallery from WeChat.",
  },
  "pictures/screenshots": {
    zhTag: "系统截屏",
    enTag: "Screenshots",
    tone: "personal",
    zhShort: "系统截屏图片",
    zhDetail: "Android 标准截屏输出目录。",
    enShort: "Screenshots",
    enDetail: "Standard Android screenshot output folder.",
  },
  movies: {
    zhTag: "视频影片",
    enTag: "Videos",
    tone: "personal",
    zhShort: "本地视频与录屏",
    zhDetail: "Android 标准视频目录 (Environment.DIRECTORY_MOVIES)，存放本地视频与录屏文件。",
    enShort: "Standard videos folder",
    enDetail: "Android standard video folder (Environment.DIRECTORY_MOVIES).",
  },
  download: {
    zhTag: "下载文件",
    enTag: "Downloads",
    tone: "personal",
    zhShort: "浏览器与应用下载目录",
    zhDetail: "Android 标准下载目录 (Environment.DIRECTORY_DOWNLOADS)，存放浏览器与应用下载的文件。",
    enShort: "Standard downloads folder",
    enDetail: "Android standard downloads folder (Environment.DIRECTORY_DOWNLOADS).",
  },
  documents: {
    zhTag: "个人文档",
    enTag: "Documents",
    tone: "personal",
    zhShort: "本地文档与导出目录",
    zhDetail: "Android 标准文档目录 (Environment.DIRECTORY_DOCUMENTS)，存放本地文档与应用导出的文件。",
    enShort: "Standard documents folder",
    enDetail: "Android standard documents folder (Environment.DIRECTORY_DOCUMENTS).",
  },
  music: {
    zhTag: "本地音乐",
    enTag: "Music",
    tone: "personal",
    zhShort: "本地音乐与音频目录",
    zhDetail: "Android 标准音乐目录 (Environment.DIRECTORY_MUSIC)，存放本地音乐与音频文件。",
    enShort: "Standard music folder",
    enDetail: "Android standard music folder (Environment.DIRECTORY_MUSIC).",
  },
  recordings: {
    zhTag: "录音文件",
    enTag: "Recordings",
    tone: "personal",
    zhShort: "系统录音目录",
    zhDetail: "Android 12+ 标准录音目录 (Environment.DIRECTORY_RECORDINGS)，存放系统录音音频。",
    enShort: "Standard recordings folder",
    enDetail: "Android 12+ standard recordings folder (Environment.DIRECTORY_RECORDINGS).",
  },
  alarms: {
    zhTag: "闹钟铃声",
    enTag: "Alarms",
    tone: "muted",
    zhShort: "Android 预建目录",
    zhDetail: "Android 原厂自动创建的标准公共目录 (Environment.DIRECTORY_ALARMS)，用于存放自定义闹钟音频。",
    enShort: "Android standard folder",
    enDetail: "AOSP standard public folder (Environment.DIRECTORY_ALARMS) for custom alarm tones.",
  },
  ringtones: {
    zhTag: "来电铃声",
    enTag: "Ringtones",
    tone: "muted",
    zhShort: "Android 预建目录",
    zhDetail: "Android 原厂自动创建的标准公共目录 (Environment.DIRECTORY_RINGTONES)，用于存放自定义来电铃声。",
    enShort: "Android standard folder",
    enDetail: "AOSP standard public folder (Environment.DIRECTORY_RINGTONES) for custom ringtones.",
  },
  notifications: {
    zhTag: "提示音效",
    enTag: "Tones",
    tone: "muted",
    zhShort: "Android 预建目录",
    zhDetail: "Android 原厂自动创建的标准公共目录 (Environment.DIRECTORY_NOTIFICATIONS)，用于存放自定义通知提示音。",
    enShort: "Android standard folder",
    enDetail: "AOSP standard public folder (Environment.DIRECTORY_NOTIFICATIONS) for custom notification sounds.",
  },
  audiobooks: {
    zhTag: "有声书",
    enTag: "Audiobooks",
    tone: "muted",
    zhShort: "Android 10+ 预建目录",
    zhDetail: "Android 10+ 原厂自动创建的标准公共目录 (Environment.DIRECTORY_AUDIOBOOKS)，供支持分区存储的应用存放有声书音频。",
    enShort: "Android 10+ standard folder",
    enDetail: "AOSP standard public folder (Environment.DIRECTORY_AUDIOBOOKS) introduced in Android 10 for audiobook files.",
  },
  podcasts: {
    zhTag: "播客节目",
    enTag: "Podcasts",
    tone: "muted",
    zhShort: "Android 预建目录",
    zhDetail: "Android 原厂自动创建的标准公共目录 (Environment.DIRECTORY_PODCASTS)，用于存放播客音频文件。",
    enShort: "Android standard folder",
    enDetail: "AOSP standard public folder (Environment.DIRECTORY_PODCASTS) for podcast audio files.",
  },

  // --- Android app external sandbox ---
  android: {
    zhTag: "应用数据",
    enTag: "App Data",
    tone: "ecosystem",
    zhShort: "应用数据、扩展包与媒体",
    zhDetail: "Android 外部应用存储根目录，包含 Android/data（应用外部数据）、Android/obb（扩展数据包）与 Android/media（共享媒体）。",
    enShort: "App data, OBB & media",
    enDetail: "Android external app storage root containing Android/data, Android/obb, and Android/media.",
  },
  "android/data": {
    zhTag: "应用数据",
    enTag: "App Data",
    tone: "ecosystem",
    zhShort: "应用外部数据目录",
    zhDetail: "按应用包名存放各应用的外部文件与缓存（files / cache）；KeepDroid 不会静默跳过此目录。",
    enShort: "App external data",
    enDetail: "Stores per-package external app files and caches (files / cache). Explicitly included by KeepDroid.",
  },
  "android/obb": {
    zhTag: "扩展数据包",
    enTag: "OBB Packs",
    tone: "ecosystem",
    zhShort: "应用扩展数据包 (.obb)",
    zhDetail: "按应用包名存放应用扩展资源包 (.obb)。",
    enShort: "App expansion packs (.obb)",
    enDetail: "Stores per-package expansion resource files (.obb).",
  },
  "android/media": {
    zhTag: "应用媒体",
    enTag: "App Media",
    tone: "ecosystem",
    zhShort: "应用共享媒体目录",
    zhDetail: "Android 11+ 按应用包名存放共享媒体文件的标准目录。",
    enShort: "Shared app media",
    enDetail: "Android 11+ standard directory for per-package shared media files.",
  },

  // --- OEM / ROM specific folders ---
  miui: {
    zhTag: "小米系统",
    enTag: "MIUI",
    tone: "ecosystem",
    zhShort: "小米系统数据目录",
    zhDetail: "MIUI / HyperOS 系统目录，用于存放录音、本地备份、相册与主题等数据。",
    enShort: "MIUI system folder",
    enDetail: "Xiaomi MIUI / HyperOS system folder for recordings, local backups, gallery, and themes.",
  },
  "miui/sound_recorder": {
    zhTag: "小米录音",
    enTag: "MIUI Rec",
    tone: "personal",
    zhShort: "小米录音机与通话录音",
    zhDetail: "MIUI / HyperOS 系统录音机与通话录音默认目录。",
    enShort: "MIUI voice & call recordings",
    enDetail: "Default folder for Xiaomi voice recorder and call recordings.",
  },
  "miui/backup": {
    zhTag: "小米备份",
    enTag: "MIUI Bak",
    tone: "ecosystem",
    zhShort: "小米本地系统备份",
    zhDetail: "MIUI / HyperOS 本地备份功能生成的备份包目录。",
    enShort: "MIUI local backups",
    enDetail: "Local backup archives created by Xiaomi Backup.",
  },
  coloros: {
    zhTag: "OPPO 系统",
    enTag: "ColorOS",
    tone: "ecosystem",
    zhShort: "ColorOS 系统目录",
    zhDetail: "OPPO / 一加 ColorOS 在用户存储根目录创建的系统目录。",
    enShort: "ColorOS system folder",
    enDetail: "OPPO / OnePlus ColorOS system directory at user storage root.",
  },
  heytap: {
    zhTag: "欢太服务",
    enTag: "HeyTap",
    tone: "ecosystem",
    zhShort: "欢太服务目录",
    zhDetail: "OPPO / 一加欢太服务在用户存储根目录创建的数据目录。",
    enShort: "HeyTap services folder",
    enDetail: "OPPO / OnePlus HeyTap services directory at user storage root.",
  },
  huawei: {
    zhTag: "华为系统",
    enTag: "Huawei",
    tone: "ecosystem",
    zhShort: "华为系统目录",
    zhDetail: "华为 EMUI / HarmonyOS 在用户存储根目录创建的系统目录。",
    enShort: "Huawei system folder",
    enDetail: "Huawei EMUI / HarmonyOS system directory at user storage root.",
  },
  honor: {
    zhTag: "荣耀系统",
    enTag: "Honor",
    tone: "ecosystem",
    zhShort: "荣耀系统目录",
    zhDetail: "荣耀 MagicOS 在用户存储根目录创建的系统目录。",
    enShort: "Honor system folder",
    enDetail: "Honor MagicOS system directory at user storage root.",
  },
  sounds: {
    zhTag: "系统录音",
    enTag: "Recordings",
    tone: "personal",
    zhShort: "华为 / 荣耀系统录音",
    zhDetail: "华为、荣耀机型系统录音机与通话录音的默认存放目录。",
    enShort: "OEM voice recordings",
    enDetail: "Default voice and call recording directory on Huawei / Honor devices.",
  },
  samsung: {
    zhTag: "三星系统",
    enTag: "Samsung",
    tone: "ecosystem",
    zhShort: "三星系统目录",
    zhDetail: "三星 One UI 在用户存储根目录创建的系统目录。",
    enShort: "Samsung One UI folder",
    enDetail: "Samsung One UI system directory at user storage root.",
  },
  backup: {
    zhTag: "本地备份",
    enTag: "Backups",
    tone: "ecosystem",
    zhShort: "系统或工具本地备份",
    zhDetail: "手机厂商系统备份或第三方备份工具生成的归档目录。",
    enShort: "Local device backups",
    enDetail: "Local backup archives created by OEM or third-party backup tools.",
  },
  twrp: {
    zhTag: "Recovery",
    enTag: "TWRP",
    tone: "ecosystem",
    zhShort: "TWRP 恢复模式备份与配置",
    zhDetail: "第三方 Recovery (TWRP) 的整机备份与主题配置目录。",
    enShort: "TWRP recovery backups",
    enDetail: "TWRP custom recovery Nandroid backups and settings.",
  },
  swiftbackup: {
    zhTag: "应用备份",
    enTag: "Backup",
    tone: "ecosystem",
    zhShort: "Swift Backup 本地备份包",
    zhDetail: "Swift Backup 备份的应用安装包与数据压缩包。",
    enShort: "Swift Backup archives",
    enDetail: "Local app/data backup archives created by Swift Backup.",
  },

  // --- Common third-party & Chinese app folders ---
  tencent: {
    zhTag: "腾讯应用",
    enTag: "Tencent",
    tone: "ecosystem",
    zhShort: "腾讯系应用共享目录",
    zhDetail: "腾讯系应用在存储根目录创建的文件目录（如旧版 MicroMsg / QQfile_recv 等）。",
    enShort: "Tencent shared folder",
    enDetail: "Storage-root folder created by Tencent apps (e.g., legacy MicroMsg / QQfile_recv).",
  },
  baidunetdisk: {
    zhTag: "百度网盘",
    enTag: "BaiduDisk",
    tone: "ecosystem",
    zhShort: "百度网盘本地目录",
    zhDetail: "百度网盘在存储根目录创建的下载与数据目录。",
    enShort: "Baidu Netdisk folder",
    enDetail: "Local download and data folder created by Baidu Netdisk.",
  },
  quark: {
    zhTag: "夸克",
    enTag: "Quark",
    tone: "ecosystem",
    zhShort: "夸克本地目录",
    zhDetail: "夸克在存储根目录创建的下载与数据目录。",
    enShort: "Quark folder",
    enDetail: "Local download and data folder created by Quark.",
  },
  ucdownloads: {
    zhTag: "UC 下载",
    enTag: "UC",
    tone: "ecosystem",
    zhShort: "UC 浏览器下载目录",
    zhDetail: "UC 浏览器在存储根目录创建的下载目录。",
    enShort: "UC Browser downloads",
    enDetail: "Download folder created by UC Browser.",
  },
  dingtalk: {
    zhTag: "钉钉",
    enTag: "DingTalk",
    tone: "ecosystem",
    zhShort: "钉钉本地目录",
    zhDetail: "钉钉在存储根目录创建的文件目录。",
    enShort: "DingTalk folder",
    enDetail: "Local folder created by DingTalk.",
  },
  feishu: {
    zhTag: "飞书",
    enTag: "Feishu",
    tone: "ecosystem",
    zhShort: "飞书本地目录",
    zhDetail: "飞书在存储根目录创建的文件目录。",
    enShort: "Feishu / Lark folder",
    enDetail: "Local folder created by Feishu / Lark.",
  },
  netease: {
    zhTag: "网易云",
    enTag: "NetEase",
    tone: "ecosystem",
    zhShort: "网易云音乐目录",
    zhDetail: "网易云音乐在存储根目录创建的数据目录。",
    enShort: "NetEase Music folder",
    enDetail: "Storage-root folder created by NetEase Cloud Music.",
  },
  qqmusic: {
    zhTag: "QQ 音乐",
    enTag: "QQMusic",
    tone: "ecosystem",
    zhShort: "QQ 音乐目录",
    zhDetail: "QQ 音乐在存储根目录创建的数据目录。",
    enShort: "QQ Music folder",
    enDetail: "Storage-root folder created by QQ Music.",
  },
  kugou: {
    zhTag: "酷狗音乐",
    enTag: "KuGou",
    tone: "ecosystem",
    zhShort: "酷狗音乐目录",
    zhDetail: "酷狗音乐在存储根目录创建的数据目录。",
    enShort: "KuGou Music folder",
    enDetail: "Storage-root folder created by KuGou Music.",
  },
  amap: {
    zhTag: "高德地图",
    enTag: "AMap",
    tone: "ecosystem",
    zhShort: "高德地图目录",
    zhDetail: "高德地图在存储根目录创建的数据目录。",
    enShort: "AMap folder",
    enDetail: "Storage-root folder created by AMap.",
  },
  autonavi: {
    zhTag: "高德地图",
    enTag: "AMap",
    tone: "ecosystem",
    zhShort: "高德地图目录",
    zhDetail: "高德地图在存储根目录创建的数据目录。",
    enShort: "AMap folder",
    enDetail: "Storage-root folder created by AMap.",
  },
  baidumap: {
    zhTag: "百度地图",
    enTag: "BaiduMap",
    tone: "ecosystem",
    zhShort: "百度地图目录",
    zhDetail: "百度地图在存储根目录创建的数据目录。",
    enShort: "Baidu Map folder",
    enDetail: "Storage-root folder created by Baidu Map.",
  },
  whatsapp: {
    zhTag: "WhatsApp",
    enTag: "WhatsApp",
    tone: "ecosystem",
    zhShort: "WhatsApp 聊天媒体与备份",
    zhDetail: "WhatsApp 聊天收发的图片、语音、视频和本地加密备份库。",
    enShort: "WhatsApp media & backups",
    enDetail: "WhatsApp chat media and local encrypted backup databases.",
  },
  telegram: {
    zhTag: "Telegram",
    enTag: "Telegram",
    tone: "ecosystem",
    zhShort: "Telegram 下载与媒体缓存",
    zhDetail: "Telegram 聊天保存的图片、视频、文档与媒体缓存。",
    enShort: "Telegram media & files",
    enDetail: "Saved media, documents, and caches from Telegram.",
  },
  obsidian: {
    zhTag: "笔记库",
    enTag: "Obsidian",
    tone: "personal",
    zhShort: "Obsidian 本地 Markdown 笔记库",
    zhDetail: "Obsidian 本地 Markdown 笔记库目录。",
    enShort: "Obsidian vaults",
    enDetail: "Local Obsidian Markdown vault directory.",
  },
  ankidroid: {
    zhTag: "记忆卡片",
    enTag: "AnkiDroid",
    tone: "personal",
    zhShort: "AnkiDroid 牌组与媒体库",
    zhDetail: "AnkiDroid 离线闪卡数据库、排期进度与音频图片资源。",
    enShort: "AnkiDroid decks & media",
    enDetail: "AnkiDroid flashcard collection, scheduling data, and media.",
  },
  rime: {
    zhTag: "输入法",
    enTag: "Rime",
    tone: "ecosystem",
    zhShort: "同文 / Rime 输入法词库与方案",
    zhDetail: "Rime 输入法用户词典、方案配置与同步记录。",
    enShort: "Rime IME schemas & dicts",
    enDetail: "Rime input method dictionaries, schemas, and user sync data.",
  },

  // --- Hidden caches & diagnostic logs ---
  ".xldownload": {
    zhTag: "迅雷缓存",
    enTag: "XL Cache",
    tone: "cache",
    zhShort: "迅雷下载引擎隐藏目录",
    zhDetail: "迅雷下载 SDK 或下载加速模块生成的隐藏缓存与任务索引目录。",
    enShort: "Xunlei download engine cache",
    enDetail: "Hidden download engine cache created by Xunlei SDK.",
  },
  ".thumbnails": {
    zhTag: "缩略图",
    enTag: "Thumbnails",
    tone: "cache",
    zhShort: "系统相册缩略图缓存",
    zhDetail: "Android 媒体库自动生成的图片/视频预览缩略图目录，删除后由系统重建。",
    enShort: "Gallery thumbnail cache",
    enDetail: "Auto-generated Android MediaStore preview thumbnails; rebuilt automatically if removed.",
  },
  ".trash": {
    zhTag: "回收站",
    enTag: "Trash",
    tone: "cache",
    zhShort: "系统或文件管理器回收站",
    zhDetail: "近期删除但尚未彻底清空的回收文件目录。",
    enShort: "Trash bin",
    enDetail: "Recently deleted files awaiting permanent purge.",
  },
  ramdump: {
    zhTag: "崩溃日志",
    enTag: "Crash Logs",
    tone: "cache",
    zhShort: "系统崩溃转储日志",
    zhDetail: "系统或调制解调器异常时转储的内核/底层调试日志目录。",
    enShort: "Crash dump logs",
    enDetail: "Kernel and modem diagnostic crash dump log directory.",
  },
  bugreports: {
    zhTag: "诊断报告",
    enTag: "Bugreports",
    tone: "cache",
    zhShort: "系统诊断报告目录",
    zhDetail: "通过开发者选项或 adb bugreport 生成的系统排障日志压缩包目录。",
    enShort: "Diagnostic bugreports",
    enDetail: "System diagnostic zip archives generated by developer options or adb bugreport.",
  },
  mtklog: {
    zhTag: "调试日志",
    enTag: "Logs",
    tone: "cache",
    zhShort: "联发科平台调试日志",
    zhDetail: "MediaTek 芯片平台调试工具生成的系统日志目录。",
    enShort: "MediaTek debug logs",
    enDetail: "Diagnostic log directory created on MediaTek devices.",
  },
  diag_logs: {
    zhTag: "调试日志",
    enTag: "Logs",
    tone: "cache",
    zhShort: "高通平台诊断日志",
    zhDetail: "Qualcomm 芯片平台调制解调器与底层诊断日志目录。",
    enShort: "Qualcomm diagnostic logs",
    enDetail: "Low-level Qualcomm modem and platform diagnostic log directory.",
  },
};

type PackageLocation = "data" | "obb" | "media" | "root";

interface KnownAppPackage {
  zhName: string;
  enName: string;
  /**
   * Only populated for universally verified high-value app storage buckets.
   * All other packages derive strictly factual location descriptions from the Android path.
   */
  verifiedNote?: Partial<Record<PackageLocation, { zh: string; en: string }>>;
}

/**
 * Curated reverse-DNS Android package name dictionary used at storage root
 * (e.g. `/storage/emulated/0/com.xiaomi.bluetooth`) and inside `Android/data`, `Android/obb`,
 * and `Android/media`. Stores verified app names without guessing unverified per-app contents.
 */
const KNOWN_APP_PACKAGES: Record<string, KnownAppPackage> = {
  "com.tencent.mm": {
    zhName: "微信",
    enName: "WeChat",
    verifiedNote: {
      data: {
        zh: "微信外部数据（含 MicroMsg 聊天媒体与接收文件）",
        en: "WeChat external data (MicroMsg chat media & received files)",
      },
    },
  },
  "com.tencent.mobileqq": {
    zhName: "QQ",
    enName: "QQ",
    verifiedNote: {
      data: {
        zh: "QQ 外部数据（含接收文件与聊天媒体）",
        en: "QQ external data (received files & chat media)",
      },
    },
  },
  "com.tencent.tim": { zhName: "TIM", enName: "TIM" },
  "com.eg.android.alipaygphone": { zhName: "支付宝", enName: "Alipay" },
  "com.taobao.taobao": { zhName: "淘宝", enName: "Taobao" },
  "com.ss.android.ugc.aweme": { zhName: "抖音", enName: "Douyin" },
  "com.smile.gifmaker": { zhName: "快手", enName: "Kuaishou" },
  "com.xingin.xhs": { zhName: "小红书", enName: "Xiaohongshu" },
  "tv.danmaku.bili": { zhName: "哔哩哔哩", enName: "Bilibili" },
  "com.zhihu.android": { zhName: "知乎", enName: "Zhihu" },
  "com.sina.weibo": { zhName: "微博", enName: "Weibo" },
  "com.baidu.netdisk": { zhName: "百度网盘", enName: "Baidu Netdisk" },
  "com.quark.browser": { zhName: "夸克", enName: "Quark" },
  "com.ss.android.lark": { zhName: "飞书", enName: "Feishu" },
  "com.alibaba.android.rimet": { zhName: "钉钉", enName: "DingTalk" },
  "com.netease.cloudmusic": { zhName: "网易云音乐", enName: "NetEase Music" },
  "com.tencent.qqmusic": { zhName: "QQ 音乐", enName: "QQ Music" },
  "com.autonavi.minimap": { zhName: "高德地图", enName: "AMap" },
  "com.xiaomi.bluetooth": { zhName: "小米蓝牙", enName: "Xiaomi BT" },
  "com.milink.service": { zhName: "小米互联", enName: "MiLink" },
  "com.android.soundrecorder": { zhName: "系统录音机", enName: "Recorder" },
  "org.telegram.messenger": {
    zhName: "Telegram",
    enName: "Telegram",
    verifiedNote: {
      data: {
        zh: "Telegram 聊天媒体与下载目录",
        en: "Telegram chat media & downloads",
      },
    },
  },
  "com.whatsapp": {
    zhName: "WhatsApp",
    enName: "WhatsApp",
    verifiedNote: {
      media: {
        zh: "WhatsApp 聊天媒体与本地备份目录",
        en: "WhatsApp chat media & local backups",
      },
    },
  },
  // --- AOSP & system core apps ---
  "com.android.browser": { zhName: "系统浏览器", enName: "Browser" },
  "com.android.calendar": { zhName: "系统日历", enName: "Calendar" },
  "com.android.camera": { zhName: "系统相机", enName: "Camera" },
  "com.android.contacts": { zhName: "通讯录", enName: "Contacts" },
  "com.android.deskclock": { zhName: "时钟闹钟", enName: "Clock" },
  "com.android.mms": { zhName: "短信", enName: "Messages" },
  "com.android.quicksearchbox": { zhName: "全局搜索", enName: "Search" },
  "com.android.thememanager": { zhName: "个性主题", enName: "Themes" },
  "com.android.fileexplorer": { zhName: "文件管理", enName: "File Manager" },
  "com.android.providers.downloads": { zhName: "下载管理", enName: "Downloads" },
  "com.android.gallery3d": { zhName: "系统图库", enName: "Gallery" },
  "com.android.vending": { zhName: "Play 商店", enName: "Play Store" },
  "com.android.chrome": { zhName: "Chrome", enName: "Chrome" },
  // --- Xiaomi / MIUI / HyperOS apps & services ---
  "com.miui.gallery": { zhName: "小米相册", enName: "Mi Gallery" },
  "com.miui.notes": { zhName: "小米笔记", enName: "Mi Notes" },
  "com.miui.video": { zhName: "小米视频", enName: "Mi Video" },
  "com.miui.player": { zhName: "小米音乐", enName: "Mi Music" },
  "com.miui.cloudservice": { zhName: "小米云服务", enName: "Xiaomi Cloud" },
  "com.miui.carlink": { zhName: "小米 CarWith", enName: "Mi CarWith" },
  "com.miui.bugreport": { zhName: "用户反馈", enName: "Feedback" },
  "com.miui.securitycenter": { zhName: "手机管家", enName: "Security" },
  "com.miui.weather2": { zhName: "小米天气", enName: "Mi Weather" },
  "com.miui.calculator": { zhName: "小米计算器", enName: "Calculator" },
  "com.miui.screenrecorder": { zhName: "屏幕录制", enName: "Recorder" },
  "com.miui.compass": { zhName: "指南针", enName: "Compass" },
  "com.miui.home": { zhName: "小米桌面", enName: "Mi Launcher" },
  "com.miui.hybrid": { zhName: "快应用", enName: "Quick Apps" },
  "com.miui.virtualsim": { zhName: "全球上网", enName: "Mi Roaming" },
  "com.mi.health": { zhName: "小米运动健康", enName: "Mi Fitness" },
  "com.mfashiongallery.emag": { zhName: "小米画报", enName: "Mi Wallpaper" },
  "com.duokan.reader": { zhName: "多看阅读", enName: "Duokan" },
  "com.duokan.phone.remotecontroller": { zhName: "万能遥控", enName: "Mi Remote" },
  "com.xiaomi.market": { zhName: "小米应用商店", enName: "GetApps" },
  "com.xiaomi.shop": { zhName: "小米商城", enName: "Mi Store" },
  "com.xiaomi.youpin": { zhName: "小米有品", enName: "Youpin" },
  "com.xiaomi.mibrain.speech": { zhName: "小爱同学", enName: "XiaoAi" },
  "com.mipay.wallet": { zhName: "小米钱包", enName: "Mi Wallet" },
  "com.baidu.input_mi": { zhName: "百度输入法", enName: "Baidu IME" },
  "com.iflytek.inputmethod.miui": { zhName: "讯飞输入法", enName: "iFlytek IME" },
  // --- Telecom, productivity, travel, shopping, entertainment, games ---
  "com.greenpoint.android.mc10086.activity": { zhName: "中国移动", enName: "China Mobile" },
  "com.sinovatech.unicom.ui": { zhName: "中国联通", enName: "China Unicom" },
  "com.ct.client": { zhName: "中国电信", enName: "China Telecom" },
  "cn.wps.moffice_eng": { zhName: "WPS Office", enName: "WPS Office" },
  "cn.wps.moffice_eng.xiaomi.lite": { zhName: "WPS 查看器", enName: "WPS Lite" },
  "com.tencent.wework": { zhName: "企业微信", enName: "WeCom" },
  "com.tencent.wemeet.app": { zhName: "腾讯会议", enName: "VooV Meeting" },
  "com.tencent.mtt": { zhName: "QQ 浏览器", enName: "QQ Browser" },
  "com.ucmobile": { zhName: "UC 浏览器", enName: "UC Browser" },
  "mark.via": { zhName: "Via 浏览器", enName: "Via Browser" },
  "me.ele": { zhName: "饿了么", enName: "Ele.me" },
  "com.sankuai.meituan": { zhName: "美团", enName: "Meituan" },
  "com.dianping.v1": { zhName: "大众点评", enName: "Dianping" },
  "com.jingdong.app.mall": { zhName: "京东", enName: "JD.com" },
  "com.xunmeng.pinduoduo": { zhName: "拼多多", enName: "Pinduoduo" },
  "com.taobao.idlefish": { zhName: "闲鱼", enName: "IdleFish" },
  "com.qunar": { zhName: "去哪儿旅行", enName: "Qunar" },
  "ctrip.android.view": { zhName: "携程旅行", enName: "Trip.com" },
  "com.sdu.didi.psnger": { zhName: "滴滴出行", enName: "DiDi" },
  "com.baidu.baidumap": { zhName: "百度地图", enName: "Baidu Map" },
  "com.tencent.map": { zhName: "腾讯地图", enName: "Tencent Map" },
  "com.qiyi.video": { zhName: "爱奇艺", enName: "iQIYI" },
  "com.youku.phone": { zhName: "优酷", enName: "Youku" },
  "com.tencent.qqlive": { zhName: "腾讯视频", enName: "Tencent Video" },
  "com.hunantv.imgo.activity": { zhName: "芒果TV", enName: "MangoTV" },
  "com.kugou.android": { zhName: "酷狗音乐", enName: "KuGou Music" },
  "com.ximalaya.ting.android": { zhName: "喜马拉雅", enName: "Himalaya" },
  "com.tencent.weread": { zhName: "微信读书", enName: "WeRead" },
  "com.dragon.read": { zhName: "番茄小说", enName: "Tomato Novel" },
  "com.eastmoney.android.berlin": { zhName: "东方财富", enName: "EastMoney" },
  "com.mihoyo.yuanshen": { zhName: "原神", enName: "Genshin" },
  "com.tencent.tmgp.sgame": { zhName: "王者荣耀", enName: "Honor of Kings" },
  "com.tencent.tmgp.pubgmhd": { zhName: "和平精英", enName: "Peacekeeper" },
  "com.google.android.youtube": { zhName: "YouTube", enName: "YouTube" },
  "com.spotify.music": { zhName: "Spotify", enName: "Spotify" },
  "com.netflix.mediaclient": { zhName: "Netflix", enName: "Netflix" },
  "com.twitter.android": { zhName: "X / Twitter", enName: "X" },
  "com.instagram.android": { zhName: "Instagram", enName: "Instagram" },
};

function describePackageLocation(
  location: PackageLocation,
  locale: Locale,
): { short: string; full: string } {
  if (locale === "zh-CN") {
    switch (location) {
      case "data":
        return { short: "外部数据", full: "应用外部数据目录（files / cache）" };
      case "obb":
        return { short: "扩展包 (.obb)", full: "应用扩展数据包目录 (.obb)" };
      case "media":
        return { short: "共享媒体", full: "应用共享媒体目录" };
      case "root":
        return { short: "应用目录", full: "应用在存储根目录创建的目录" };
    }
  }
  switch (location) {
    case "data":
      return { short: "External data", full: "App external data folder (files / cache)" };
    case "obb":
      return { short: "OBB pack", full: "App expansion pack folder (.obb)" };
    case "media":
      return { short: "Shared media", full: "App shared media folder" };
    case "root":
      return { short: "App folder", full: "Folder created at storage root by this app" };
  }
}

function pickLocale(tip: BilingualTip, locale: Locale): DirectoryTip {
  return locale === "zh-CN"
    ? {
        tag: tip.zhTag,
        tone: tip.tone,
        short: tip.zhShort,
        detail: tip.zhDetail,
        isVirtualKernel: tip.isVirtualKernel,
      }
    : {
        tag: tip.enTag,
        tone: tip.tone,
        short: tip.enShort,
        detail: tip.enDetail,
        isVirtualKernel: tip.isVirtualKernel,
      };
}

function lookupPackageTip(
  pkgName: string,
  location: PackageLocation,
  locale: Locale,
  devicePackages?: ReadonlyMap<string, DevicePackageHint>,
): DirectoryTip | null {
  const pkgLower = pkgName.toLowerCase();
  const livePkg = devicePackages?.get(pkgLower);
  const hasDeviceIndex = Boolean(devicePackages && devicePackages.size > 0);
  const isUninstalled = hasDeviceIndex && !livePkg;
  const isInsideBucket = location !== "root";
  const known = KNOWN_APP_PACKAGES[pkgLower];
  const loc = describePackageLocation(location, locale);

  if (known) {
    const verified = known.verifiedNote?.[location];
    const fullDesc = verified ? (locale === "zh-CN" ? verified.zh : verified.en) : loc.full;
    if (locale === "zh-CN") {
      // Inside `Android/data|obb|media`, the breadcrumb already states the bucket; keep inline
      // text only for verified high-value notes or uninstalled remnants (full text stays in tooltip).
      const inlineShort = verified
        ? `${verified.zh}${isUninstalled ? "（当前未安装）" : ""}`
        : isUninstalled
          ? "当前未安装，可能为残留"
          : isInsideBucket
            ? ""
            : loc.short;
      const verifiedState = livePkg
        ? "，已从当前设备确认安装"
        : isUninstalled
          ? "；当前手机未安装该应用，可能为卸载残留"
          : "";
      return {
        tag: isUninstalled ? `${known.zhName} · 残留` : known.zhName,
        tone: isUninstalled ? "cache" : "ecosystem",
        short: inlineShort,
        detail: `${known.zhName} (${pkgName})：${fullDesc}${verifiedState}。`,
      };
    }
    const inlineShort = verified
      ? `${verified.en}${isUninstalled ? " (uninstalled)" : ""}`
      : isUninstalled
        ? "Not installed (likely leftover)"
        : isInsideBucket
          ? ""
          : loc.short;
    const verifiedState = livePkg
      ? " (verified installed on device)"
      : isUninstalled
        ? ". Not currently installed on this phone (likely leftover)"
        : "";
    return {
      tag: isUninstalled ? `${known.enName} · Leftover` : known.enName,
      tone: isUninstalled ? "cache" : "ecosystem",
      short: inlineShort,
      detail: `${known.enName} (${pkgName}): ${fullDesc}${verifiedState}.`,
    };
  }

  if (livePkg) {
    const apkHint = livePkg.apk_hint;
    if (locale === "zh-CN") {
      const kindShort = livePkg.is_third_party ? "第三方应用" : "系统组件";
      const kindFull = livePkg.is_third_party ? "已安装第三方应用" : "已安装系统组件";
      const inlineShort = isInsideBucket
        ? apkHint
          ? kindShort
          : ""
        : apkHint
          ? `${kindShort} · ${loc.short}`
          : loc.short;
      return {
        tag: apkHint ?? (livePkg.is_third_party ? "已安装应用" : "系统组件"),
        tone: "ecosystem",
        short: inlineShort,
        detail: `已从当前手机包管理器识别：${pkgName}（${kindFull}${apkHint ? `，APK: ${apkHint}` : ""}），位于${loc.full}。`,
      };
    }
    const kindShort = livePkg.is_third_party ? "User app" : "System app";
    const kindFull = livePkg.is_third_party ? "Installed user app" : "Installed system app";
    const inlineShort = isInsideBucket
      ? apkHint
        ? kindShort
        : ""
      : apkHint
        ? `${kindShort} · ${loc.short}`
        : loc.short;
    return {
      tag: apkHint ?? (livePkg.is_third_party ? "Installed App" : "System App"),
      tone: "ecosystem",
      short: inlineShort,
      detail: `Matched on connected device via PackageManager: ${pkgName} (${kindFull}${apkHint ? `, APK: ${apkHint}` : ""}) in ${loc.full}.`,
    };
  }

  if (/^(com|org|net|cn|io|tv|me|app|ctrip|mark)\.[a-z0-9_]+(?:\.[a-z0-9_]+)*$/.test(pkgLower)) {
    if (isUninstalled) {
      return locale === "zh-CN"
        ? {
            tag: "卸载残留",
            tone: "cache",
            short: "当前未安装，可能为残留",
            detail: `包名 ${pkgName} 不在当前手机已安装应用列表中，位于${loc.full}，可能是此前卸载应用留下的残留目录。`,
          }
        : {
            tag: "Leftover",
            tone: "cache",
            short: "Not installed (likely leftover)",
            detail: `Package ${pkgName} is not currently installed on this phone (${loc.full}) and may be a leftover folder.`,
          };
    }
    const fallbackTag =
      locale === "zh-CN"
        ? location === "obb"
          ? "扩展包"
          : location === "media"
            ? "应用媒体"
            : location === "data"
              ? "应用数据"
              : "应用目录"
        : location === "obb"
          ? "OBB Pack"
          : location === "media"
            ? "App Media"
            : location === "data"
              ? "App Data"
              : "App Folder";
    return locale === "zh-CN"
      ? {
          tag: fallbackTag,
          tone: "ecosystem",
          short: isInsideBucket ? "" : loc.short,
          detail: `应用包名 ${pkgName} 的${loc.full}。`,
        }
      : {
          tag: fallbackTag,
          tone: "ecosystem",
          short: isInsideBucket ? "" : loc.short,
          detail: `${loc.full} for package ${pkgName}.`,
        };
  }
  return null;
}

/**
 * Returns a curated purpose tip and short semantic badge for well-known Android root (`/`)
 * partitions, user-storage directories, and `Android/data` / `Android/obb` / `Android/media`
 * app package folders.
 */
export function getAndroidDirectoryTip(
  remotePath: string,
  entryName: string,
  locale: Locale,
  devicePackages?: ReadonlyMap<string, DevicePackageHint>,
): DirectoryTip | null {
  const normalized = remotePath.replace(/\/+$/, "") || "/";

  const exactRoot = ROOT_DIR_GUIDE[normalized];
  if (exactRoot) {
    return pickLocale(exactRoot, locale);
  }

  // Root-level Android boot init binary and `.rc` startup scripts (e.g. `/init`, `/init.environ.rc`).
  if (normalized === "/init" || /^\/init\.[^/]+\.rc$/.test(normalized)) {
    return locale === "zh-CN"
      ? {
          tag: "启动引导",
          tone: "ecosystem",
          short: "系统启动引导配置",
          detail: "Android 开机初始化脚本或引导程序，由系统 SELinux 保护，不含用户数据。",
        }
      : {
          tag: "Boot Init",
          tone: "ecosystem",
          short: "Android boot init script",
          detail: "Android early boot init script or binary protected by SELinux; contains no user data.",
        };
  }

  // Match paths inside `/storage/emulated/<userId>/<rel>` or `/storage/<uuid>/<rel>`.
  const userMatch = /^\/storage\/(?:emulated\/\d+|[^/]+)\/(.+)$/.exec(normalized);
  const relGroup = userMatch?.[1];
  if (relGroup) {
    const relLower = relGroup.toLowerCase();
    const exactUser = USER_STORAGE_GUIDE[relLower];
    if (exactUser) {
      return pickLocale(exactUser, locale);
    }

    // Recognize app package directories inside `Android/data/<pkg>`, `Android/obb/<pkg>`, `Android/media/<pkg>`.
    const sandboxPkgMatch = /^android\/(data|obb|media)\/([^/]+)$/.exec(relLower);
    const bucket = sandboxPkgMatch?.[1];
    if (sandboxPkgMatch?.[2] && (bucket === "data" || bucket === "obb" || bucket === "media")) {
      const pkgTip = lookupPackageTip(entryName, bucket, locale, devicePackages);
      if (pkgTip) {
        return pkgTip;
      }
    }

    // Recognize top-level reverse-DNS app folders (e.g. `com.xiaomi.bluetooth`, `com.milink.service`).
    if (!relLower.includes("/")) {
      const rootPkgTip = lookupPackageTip(entryName, "root", locale, devicePackages);
      if (rootPkgTip) {
        return rootPkgTip;
      }
    }

    // Recognize unknown dot-prefixed hidden directories at storage root without assuming contents.
    if (!relLower.includes("/") && entryName.startsWith(".")) {
      return locale === "zh-CN"
        ? {
            tag: "隐藏目录",
            tone: "cache",
            short: "点号开头的隐藏目录",
            detail: "以点号开头的隐藏目录，具体用途取决于创建它的应用或系统组件。",
          }
        : {
            tag: "Hidden Dir",
            tone: "cache",
            short: "Dot-prefixed hidden folder",
            detail: "Dot-prefixed hidden directory; its contents depend on the app or system component that created it.",
          };
    }
  }

  // Match `/storage/emulated/<otherUid>` dual-app / work profiles.
  const dualUserMatch = /^\/storage\/emulated\/(\d+)$/.exec(normalized);
  if (dualUserMatch && dualUserMatch[1] !== "0") {
    const uid = dualUserMatch[1];
    return locale === "zh-CN"
      ? {
          tag: `双开(${uid})`,
          tone: "ecosystem",
          short: `双开 / 多用户存储 (${uid})`,
          detail: `Android 多用户或应用双开空间（用户 ID ${uid}），默认随“备份用户数据”一并包含。`,
        }
      : {
          tag: `Profile ${uid}`,
          tone: "ecosystem",
          short: `Dual-app / profile (${uid})`,
          detail: `Secondary Android user or dual-app storage profile (UID ${uid}), included in User Data backups.`,
        };
  }

  return null;
}

/**
 * Returns a concise semantic badge (`tag`, `tone`, and tooltip `detail`) for a transfer queue row.
 */
export function getQueueItemBadge(
  itemId: string,
  label: string,
  locale: Locale,
): { tag: string; tone: DirectoryTagTone; detail: string } | null {
  if (itemId.endsWith("#files")) {
    return locale === "zh-CN"
      ? {
          tag: "根文件",
          tone: "muted",
          detail: "直接位于存储根目录下的零散文件。",
        }
      : {
          tag: "Root Files",
          tone: "muted",
          detail: "Loose files stored directly at the storage root.",
        };
  }

  const tip = getAndroidDirectoryTip(itemId, label.split("/").pop() ?? label, locale);
  if (tip) {
    return {
      tag: tip.tag,
      tone: tip.tone,
      detail: tip.detail,
    };
  }

  if (itemId.startsWith("/storage/")) {
    return locale === "zh-CN"
      ? {
          tag: "用户目录",
          tone: "muted",
          detail: "手机内置存储中的用户或第三方应用目录。",
        }
      : {
          tag: "Folder",
          tone: "muted",
          detail: "User or third-party app directory in internal storage.",
        };
  }

  if (itemId.startsWith("/")) {
    return locale === "zh-CN"
      ? {
          tag: "系统分区",
          tone: "ecosystem",
          detail: "Android 根目录下的系统或硬件只读分区。",
        }
      : {
          tag: "System",
          tone: "ecosystem",
          detail: "System or vendor partition under Android root (/).",
        };
  }

  return null;
}

export function isVirtualKernelPath(remotePath: string): boolean {
  const normalized = remotePath.replace(/\/+$/, "") || "/";
  return Boolean(ROOT_DIR_GUIDE[normalized]?.isVirtualKernel);
}
