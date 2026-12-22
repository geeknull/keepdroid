import type { DevicePackageHint, Locale } from "../types/droidark";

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
 * filesystem conventions under DroidArk's MIT/Apache-2.0 dual license.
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
    zhDetail: "指向 /storage/emulated/0 的软链接；全盘备份时会自动去重，不会重复拷贝。",
    enShort: "Internal storage link",
    enDetail: "Symlink to /storage/emulated/0. Automatically deduplicated during full-root backups.",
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
    zhDetail: "存放操作系统框架、系统应用与运行库（只读分区，一般无需日常备份）。",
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
    zhDetail: "OTA 更新包与 Recovery 临时缓存目录，未 Root 通常无权访问。",
    enShort: "OTA & recovery cache",
    enDetail: "Temporary OTA update and recovery cache partition; restricted without Root.",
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
    zhDetail: "磁盘异常修复时回收的孤立文件块，通常为空且仅限 Root 读取。",
    enShort: "Filesystem recovery scraps",
    enDetail: "Orphaned blocks recovered by fsck; normally empty and root-only.",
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
    zhShort: "相机照片与截图（建议备份）",
    zhDetail: "Android 标准数码影像目录 (DCIM)，存放相机原图、视频与系统截屏，是最核心的个人影像资产。",
    enShort: "Camera photos & screenshots",
    enDetail: "Standard Android DCIM folder for original camera photos, videos, and screenshots.",
  },
  "dcim/camera": {
    zhTag: "相机原图",
    enTag: "Camera",
    tone: "personal",
    zhShort: "相机原图与视频",
    zhDetail: "系统相机默认保存的照片与录像文件。",
    enShort: "Camera roll",
    enDetail: "Default folder for photos and videos captured by the Camera app.",
  },
  "dcim/screenshots": {
    zhTag: "系统截屏",
    enTag: "Screenshots",
    tone: "personal",
    zhShort: "系统截屏图片",
    zhDetail: "手机屏幕截图保存位置。",
    enShort: "Screenshots",
    enDetail: "Saved device screenshots.",
  },
  "dcim/screenrecorder": {
    zhTag: "屏幕录制",
    enTag: "ScreenRec",
    tone: "personal",
    zhShort: "系统录屏视频",
    zhDetail: "系统内置录屏工具生成的视频文件。",
    enShort: "Screen recordings",
    enDetail: "Videos captured by the built-in screen recorder.",
  },
  pictures: {
    zhTag: "相册图片",
    enTag: "Pictures",
    tone: "personal",
    zhShort: "相册与应用保存的图片",
    zhDetail: "微信、浏览器、修图软件和社交应用保存到相册的图片与表情图。",
    enShort: "App-saved images",
    enDetail: "Images saved from messaging apps, browsers, and photo editors.",
  },
  "pictures/weixin": {
    zhTag: "微信图片",
    enTag: "WeChat",
    tone: "personal",
    zhShort: "微信保存到相册的图片",
    zhDetail: "在微信聊天或朋友圈手动点击“保存图片”后的输出目录。",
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
    zhShort: "视频与录屏文件",
    zhDetail: "屏幕录制、视频剪辑导出和保存的本地影片。",
    enShort: "Videos & screen recordings",
    enDetail: "Screen recordings, exported video edits, and saved clips.",
  },
  download: {
    zhTag: "下载文件",
    enTag: "Downloads",
    tone: "personal",
    zhShort: "浏览器与应用下载",
    zhDetail: "浏览器、微信/QQ 和各类应用下载的安装包、文档与压缩包。",
    enShort: "Downloads",
    enDetail: "Files, APKs, archives, and documents downloaded by browsers and apps.",
  },
  documents: {
    zhTag: "个人文档",
    enTag: "Documents",
    tone: "personal",
    zhShort: "文档与办公文件",
    zhDetail: "PDF、Word/Excel、电子书以及应用导出的备份或账单文件。",
    enShort: "Documents & exports",
    enDetail: "PDFs, office files, notes, and app exports.",
  },
  music: {
    zhTag: "本地音乐",
    enTag: "Music",
    tone: "personal",
    zhShort: "本地音乐与音频",
    zhDetail: "本地音乐文件及音乐播放器下载曲目。",
    enShort: "Local music & audio",
    enDetail: "Local music tracks and audio files.",
  },
  recordings: {
    zhTag: "录音文件",
    enTag: "Recordings",
    tone: "personal",
    zhShort: "系统录音与通话录音",
    zhDetail: "Android 12+ 标准录音机和语音备忘录保存位置。",
    enShort: "Voice & call recordings",
    enDetail: "Standard folder for voice recorder memos and call recordings.",
  },
  alarms: {
    zhTag: "闹钟铃声",
    enTag: "Alarms",
    tone: "muted",
    zhShort: "系统预建（常为空）",
    zhDetail: "Android 原厂系统预建的标准公共目录 (Environment.DIRECTORY_ALARMS)，用于存放自定义闹钟音频；未手动添加时通常为空。",
    enShort: "Android default (often empty)",
    enDetail: "Pre-created AOSP standard folder (Environment.DIRECTORY_ALARMS) for custom alarm tones; usually empty if unused.",
  },
  ringtones: {
    zhTag: "来电铃声",
    enTag: "Ringtones",
    tone: "muted",
    zhShort: "系统预建（常为空）",
    zhDetail: "Android 原厂系统预建的标准公共目录 (Environment.DIRECTORY_RINGTONES)，用于存放自定义来电铃声；未手动添加时通常为空。",
    enShort: "Android default (often empty)",
    enDetail: "Pre-created AOSP standard folder (Environment.DIRECTORY_RINGTONES) for custom ringtones; usually empty if unused.",
  },
  notifications: {
    zhTag: "提示音效",
    enTag: "Tones",
    tone: "muted",
    zhShort: "系统预建（常为空）",
    zhDetail: "Android 原厂系统预建的标准公共目录 (Environment.DIRECTORY_NOTIFICATIONS)，用于存放短信与应用自定义提示音；未用到时通常为空。",
    enShort: "Android default (often empty)",
    enDetail: "Pre-created AOSP standard folder (Environment.DIRECTORY_NOTIFICATIONS) for custom notification sounds; usually empty if unused.",
  },
  audiobooks: {
    zhTag: "有声书",
    enTag: "Audiobooks",
    tone: "muted",
    zhShort: "系统预建（常为空）",
    zhDetail: "Android 10+ 原厂系统预建的标准公共目录 (Environment.DIRECTORY_AUDIOBOOKS)，供支持分区存储的有声书应用存放音频；国内多数听书软件使用私有缓存，因此此处通常为空。",
    enShort: "Android 10+ default (often empty)",
    enDetail: "Pre-created AOSP standard folder (Environment.DIRECTORY_AUDIOBOOKS) introduced in Android 10 for public audiobook files; usually empty if unused.",
  },
  podcasts: {
    zhTag: "播客节目",
    enTag: "Podcasts",
    tone: "muted",
    zhShort: "系统预建（常为空）",
    zhDetail: "Android 原厂系统预建的标准公共目录 (Environment.DIRECTORY_PODCASTS)，供播客应用存放离线音频节目；未用到时通常为空。",
    enShort: "Android default (often empty)",
    enDetail: "Pre-created AOSP standard folder (Environment.DIRECTORY_PODCASTS) for offline podcast episodes; usually empty if unused.",
  },

  // --- Android app external sandbox ---
  android: {
    zhTag: "应用数据",
    enTag: "App Data",
    tone: "ecosystem",
    zhShort: "应用数据、游戏包与媒体",
    zhDetail: "包含 Android/data（微信/应用聊天与附件）、Android/obb（大型游戏包）和 Android/media。",
    enShort: "App data, OBB & media",
    enDetail: "Contains Android/data (app caches & chat attachments), Android/obb (game packs), and Android/media.",
  },
  "android/data": {
    zhTag: "应用数据",
    enTag: "App Data",
    tone: "ecosystem",
    zhShort: "应用外部数据与聊天附件",
    zhDetail: "存放微信/QQ 聊天图片文件及各应用外部数据；DroidArk 不会静默跳过此目录。",
    enShort: "App external data & attachments",
    enDetail: "Stores external app data and messaging attachments. Included explicitly by DroidArk.",
  },
  "android/obb": {
    zhTag: "游戏数据包",
    enTag: "Game OBB",
    tone: "ecosystem",
    zhShort: "大型游戏数据包",
    zhDetail: "大型 3D 游戏下载的扩展资源包 (.obb)。",
    enShort: "Large game OBB packs",
    enDetail: "Expansion resource packs (.obb) for large Android games.",
  },
  "android/media": {
    zhTag: "应用媒体",
    enTag: "App Media",
    tone: "ecosystem",
    zhShort: "应用公开媒体目录",
    zhDetail: "Android 11+ 聊天与创作类应用存放共享媒体文件的标准目录（如 WhatsApp/微信媒体）。",
    enShort: "Shared app media",
    enDetail: "Android 11+ standard folder for shared media created by apps.",
  },

  // --- OEM / ROM specific folders ---
  miui: {
    zhTag: "小米系统",
    enTag: "MIUI",
    tone: "ecosystem",
    zhShort: "小米录音、相册与系统备份",
    zhDetail: "MIUI / HyperOS 存放通话录音、录音机、云相册缓存、主题和本地备份的目录。",
    enShort: "MIUI recordings & backups",
    enDetail: "Xiaomi MIUI / HyperOS recordings, gallery cache, themes, and local backups.",
  },
  "miui/sound_recorder": {
    zhTag: "小米录音",
    enTag: "MIUI Rec",
    tone: "personal",
    zhShort: "小米录音机与通话录音",
    zhDetail: "MIUI / HyperOS 系统录音机和自动通话录音目录（重要个人数据）。",
    enShort: "MIUI voice & call recordings",
    enDetail: "Xiaomi voice recorder and automatic call recordings.",
  },
  "miui/backup": {
    zhTag: "小米备份",
    enTag: "MIUI Bak",
    tone: "ecosystem",
    zhShort: "小米本地系统备份",
    zhDetail: "MIUI / HyperOS 系统“本地备份”功能生成的整机备份包。",
    enShort: "MIUI local backups",
    enDetail: "Local system backup packages created by Xiaomi Backup.",
  },
  coloros: {
    zhTag: "OPPO 系统",
    enTag: "ColorOS",
    tone: "ecosystem",
    zhShort: "OPPO / 一加系统资源与备份",
    zhDetail: "ColorOS 存放系统备份、主题、壁纸与运行日志的目录。",
    enShort: "ColorOS system assets",
    enDetail: "OPPO / OnePlus ColorOS backups, themes, and system assets.",
  },
  heytap: {
    zhTag: "欢太服务",
    enTag: "HeyTap",
    tone: "ecosystem",
    zhShort: "OPPO / 一加欢太云与主题",
    zhDetail: "欢太云服务、浏览器与系统组件产生的本地文件目录。",
    enShort: "HeyTap cloud & services",
    enDetail: "OPPO / OnePlus HeyTap cloud, browser, and theme assets.",
  },
  huawei: {
    zhTag: "华为系统",
    enTag: "Huawei",
    tone: "ecosystem",
    zhShort: "华为系统备份与主题",
    zhDetail: "EMUI / HarmonyOS 存放系统本地备份、主题与系统服务资源的目录。",
    enShort: "Huawei system assets",
    enDetail: "Huawei EMUI / HarmonyOS local backups and system assets.",
  },
  honor: {
    zhTag: "荣耀系统",
    enTag: "Honor",
    tone: "ecosystem",
    zhShort: "荣耀 MagicOS 系统资源与备份",
    zhDetail: "荣耀系统本地备份、录音与主题配置目录。",
    enShort: "Honor system assets",
    enDetail: "Honor MagicOS local backups and system assets.",
  },
  sounds: {
    zhTag: "系统录音",
    enTag: "Recordings",
    tone: "personal",
    zhShort: "华为 / 荣耀系统录音",
    zhDetail: "华为、荣耀等机型系统录音机与通话录音的默认存放目录。",
    enShort: "OEM voice recordings",
    enDetail: "Default voice and call recording directory on Huawei/Honor devices.",
  },
  samsung: {
    zhTag: "三星系统",
    enTag: "Samsung",
    tone: "ecosystem",
    zhShort: "三星 One UI 系统目录",
    zhDetail: "三星系统应用、剪贴板或 Smart Switch 相关数据目录。",
    enShort: "Samsung One UI folder",
    enDetail: "Samsung system apps and One UI data folder.",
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
    zhShort: "微信 / QQ 公开文件目录",
    zhDetail: "腾讯系应用存放下载文件、收发文档与旧版 MicroMsg / QQfile_recv 的目录。",
    enShort: "WeChat / QQ shared files",
    enDetail: "Shared downloads, received files, and legacy data from Tencent apps.",
  },
  baidunetdisk: {
    zhTag: "百度网盘",
    enTag: "BaiduDisk",
    tone: "ecosystem",
    zhShort: "百度网盘离线下载目录",
    zhDetail: "通过百度网盘客户端下载到本地手机的文件。",
    enShort: "Baidu Netdisk downloads",
    enDetail: "Files downloaded locally via Baidu Netdisk.",
  },
  quark: {
    zhTag: "夸克网盘",
    enTag: "Quark",
    tone: "ecosystem",
    zhShort: "夸克浏览器与网盘下载",
    zhDetail: "夸克浏览器及夸克网盘下载的文件与缓存。",
    enShort: "Quark downloads",
    enDetail: "Files and caches saved by Quark Browser / Cloud Drive.",
  },
  ucdownloads: {
    zhTag: "UC 下载",
    enTag: "UC",
    tone: "ecosystem",
    zhShort: "UC 浏览器下载目录",
    zhDetail: "UC 浏览器保存的离线网页、视频和下载文件。",
    enShort: "UC Browser downloads",
    enDetail: "Files downloaded via UC Browser.",
  },
  dingtalk: {
    zhTag: "钉钉文件",
    enTag: "DingTalk",
    tone: "ecosystem",
    zhShort: "钉钉下载与办公附件",
    zhDetail: "钉钉聊天中接收或下载到本地的办公文档与媒体。",
    enShort: "DingTalk files",
    enDetail: "Work documents and attachments downloaded from DingTalk.",
  },
  feishu: {
    zhTag: "飞书文件",
    enTag: "Feishu",
    tone: "ecosystem",
    zhShort: "飞书下载与云文档导出",
    zhDetail: "飞书应用保存到本地的聊天附件与文档。",
    enShort: "Feishu / Lark files",
    enDetail: "Local attachments and exports saved from Feishu / Lark.",
  },
  netease: {
    zhTag: "网易云",
    enTag: "NetEase",
    tone: "ecosystem",
    zhShort: "网易云音乐缓存与下载",
    zhDetail: "网易云音乐下载的无损曲目、歌词及试听缓存。",
    enShort: "NetEase Cloud Music",
    enDetail: "Downloaded tracks, lyrics, and caches from NetEase Cloud Music.",
  },
  qqmusic: {
    zhTag: "QQ 音乐",
    enTag: "QQMusic",
    tone: "ecosystem",
    zhShort: "QQ 音乐下载曲目与歌词",
    zhDetail: "QQ 音乐客户端下载的音频文件与缓存。",
    enShort: "QQ Music downloads",
    enDetail: "Audio downloads and caches from QQ Music.",
  },
  kugou: {
    zhTag: "酷狗音乐",
    enTag: "KuGou",
    tone: "ecosystem",
    zhShort: "酷狗音乐下载与缓存",
    zhDetail: "酷狗音乐下载的歌曲、MV 与歌词缓存。",
    enShort: "KuGou Music",
    enDetail: "Songs and caches from KuGou Music.",
  },
  amap: {
    zhTag: "高德地图",
    enTag: "AMap",
    tone: "ecosystem",
    zhShort: "高德地图离线包与语音",
    zhDetail: "高德地图离线地图包、导航语音包与轨迹缓存。",
    enShort: "AMap offline data",
    enDetail: "Offline maps, voice packs, and caches for AMap.",
  },
  autonavi: {
    zhTag: "高德地图",
    enTag: "AMap",
    tone: "ecosystem",
    zhShort: "高德地图导航数据目录",
    zhDetail: "高德地图离线地图、导航语音包与运行缓存。",
    enShort: "AMap navigation data",
    enDetail: "AMap offline navigation maps and voice assets.",
  },
  baidumap: {
    zhTag: "百度地图",
    enTag: "BaiduMap",
    tone: "ecosystem",
    zhShort: "百度地图离线包与缓存",
    zhDetail: "百度地图离线城市包与瓦片缓存。",
    enShort: "Baidu Map offline data",
    enDetail: "Offline map packages and tile caches for Baidu Map.",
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
    zhDetail: "Obsidian 知识库与 Markdown 笔记文件（建议备份）。",
    enShort: "Obsidian vaults",
    enDetail: "Local Obsidian Markdown knowledge vaults.",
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
    zhShort: "迅雷下载引擎隐藏缓存",
    zhDetail: "迅雷下载 SDK 或系统下载加速模块生成的隐藏缓存与任务索引目录（通常无需备份）。",
    enShort: "Xunlei download engine cache",
    enDetail: "Hidden download acceleration cache created by Xunlei SDK (normally safe to skip).",
  },
  ".thumbnails": {
    zhTag: "缩略图",
    enTag: "Thumbnails",
    tone: "cache",
    zhShort: "图库缩略图缓存（无需备份）",
    zhDetail: "系统相册自动生成的预览缩略图，可随时重建，无需备份。",
    enShort: "Gallery thumbnail cache",
    enDetail: "Auto-generated image/video thumbnails; recreated automatically by Android.",
  },
  ".trash": {
    zhTag: "回收站",
    enTag: "Trash",
    tone: "cache",
    zhShort: "系统或文件管理器回收站",
    zhDetail: "近期删除但尚未彻底清空的临时回收文件。",
    enShort: "Trash bin",
    enDetail: "Recently deleted files awaiting permanent purge.",
  },
  ramdump: {
    zhTag: "崩溃日志",
    enTag: "Crash Logs",
    tone: "cache",
    zhShort: "系统崩溃日志（无需备份）",
    zhDetail: "芯片或系统异常时转储的内核/调制解调器调试日志，通常可直接忽略。",
    enShort: "Crash logs (skip backup)",
    enDetail: "Diagnostic crash dump logs; normally safe to skip.",
  },
  bugreports: {
    zhTag: "诊断报告",
    enTag: "Bugreports",
    tone: "cache",
    zhShort: "系统诊断报告（无需备份）",
    zhDetail: "开发者选项生成的系统排障日志压缩包。",
    enShort: "Diagnostic bugreports",
    enDetail: "Developer diagnostic zip archives.",
  },
  mtklog: {
    zhTag: "调试日志",
    enTag: "Logs",
    tone: "cache",
    zhShort: "联发科平台调试日志（无需备份）",
    zhDetail: "MediaTek 芯片调试日志目录，占用空间较大且不含个人数据。",
    enShort: "MediaTek debug logs",
    enDetail: "Diagnostic logs generated on MediaTek devices; safe to skip.",
  },
  diag_logs: {
    zhTag: "调试日志",
    enTag: "Logs",
    tone: "cache",
    zhShort: "高通基带诊断日志（无需备份）",
    zhDetail: "Qualcomm 调制解调器与底层诊断日志，不含用户数据。",
    enShort: "Qualcomm diagnostic logs",
    enDetail: "Low-level Qualcomm diagnostic logs; no personal user data.",
  },
};

/**
 * Curated reverse-DNS Android package name dictionary used both at storage root
 * (e.g. `/storage/emulated/0/com.xiaomi.bluetooth`) and inside `Android/data/<pkg>` / `Android/obb/<pkg>`.
 */
const KNOWN_APP_PACKAGES: Record<string, { zhName: string; enName: string; zhNote: string; enNote: string }> = {
  "com.tencent.mm": {
    zhName: "微信",
    enName: "WeChat",
    zhNote: "微信聊天图片、文件缓存与小程序数据",
    enNote: "WeChat chat media, downloads, and mini-program caches",
  },
  "com.tencent.mobileqq": {
    zhName: "QQ",
    enName: "QQ",
    zhNote: "QQ 聊天图片、接收文件与运行缓存",
    enNote: "QQ chat attachments, received files, and caches",
  },
  "com.tencent.tim": {
    zhName: "TIM",
    enName: "TIM",
    zhNote: "TIM 办公聊天附件与缓存",
    enNote: "TIM work chat files and caches",
  },
  "com.eg.android.alipaygphone": {
    zhName: "支付宝",
    enName: "Alipay",
    zhNote: "支付宝小程序缓存、资源包与日志",
    enNote: "Alipay mini-program assets, caches, and logs",
  },
  "com.taobao.taobao": {
    zhName: "淘宝",
    enName: "Taobao",
    zhNote: "淘宝图片缓存、直播资源与日志",
    enNote: "Taobao image caches and resource bundles",
  },
  "com.ss.android.ugc.aweme": {
    zhName: "抖音",
    enName: "Douyin",
    zhNote: "抖音短视频缓存、草稿素材与滤镜包",
    enNote: "Douyin video caches, drafts, and effect packs",
  },
  "com.smile.gifmaker": {
    zhName: "快手",
    enName: "Kuaishou",
    zhNote: "快手视频缓存、特效素材与编辑工程",
    enNote: "Kuaishou media caches, effect resources, and editing drafts",
  },
  "com.xingin.xhs": {
    zhName: "小红书",
    enName: "Xiaohongshu",
    zhNote: "小红书笔记图片缓存、滤镜资源与草稿",
    enNote: "Xiaohongshu note caches, filter packs, and drafts",
  },
  "tv.danmaku.bili": {
    zhName: "哔哩哔哩",
    enName: "Bilibili",
    zhNote: "B 站离线缓存视频、弹幕与封面缓存",
    enNote: "Bilibili offline downloaded videos and media caches",
  },
  "com.zhihu.android": {
    zhName: "知乎",
    enName: "Zhihu",
    zhNote: "知乎离线内容与图片缓存",
    enNote: "Zhihu offline content and image caches",
  },
  "com.sina.weibo": {
    zhName: "微博",
    enName: "Weibo",
    zhNote: "微博图片视频缓存与日志",
    enNote: "Weibo media caches and logs",
  },
  "com.baidu.netdisk": {
    zhName: "百度网盘",
    enName: "Baidu Netdisk",
    zhNote: "百度网盘传输临时文件与缓存",
    enNote: "Baidu Netdisk transfer caches and offline data",
  },
  "com.quark.browser": {
    zhName: "夸克",
    enName: "Quark",
    zhNote: "夸克浏览器与网盘缓存资源",
    enNote: "Quark browser and cloud drive cache assets",
  },
  "com.ss.android.lark": {
    zhName: "飞书",
    enName: "Feishu / Lark",
    zhNote: "飞书文档缓存与聊天媒体资源",
    enNote: "Feishu / Lark document caches and chat attachments",
  },
  "com.alibaba.android.rimet": {
    zhName: "钉钉",
    enName: "DingTalk",
    zhNote: "钉钉工作文件与聊天媒体缓存",
    enNote: "DingTalk work attachments and chat caches",
  },
  "com.netease.cloudmusic": {
    zhName: "网易云音乐",
    enName: "NetEase Music",
    zhNote: "网易云音乐歌曲缓存、歌词与播客",
    enNote: "NetEase Cloud Music audio caches and lyrics",
  },
  "com.tencent.qqmusic": {
    zhName: "QQ 音乐",
    enName: "QQ Music",
    zhNote: "QQ 音乐音频缓存与歌词文件",
    enNote: "QQ Music song caches and lyrics",
  },
  "com.autonavi.minimap": {
    zhName: "高德地图",
    enName: "AMap",
    zhNote: "高德地图离线地图与语音导航包",
    enNote: "AMap offline maps and navigation voice packs",
  },
  "com.xiaomi.bluetooth": {
    zhName: "小米蓝牙",
    enName: "Xiaomi BT",
    zhNote: "小米蓝牙配件弹窗资源、配置与连接日志",
    enNote: "Xiaomi Bluetooth accessory popup assets, configs, and logs",
  },
  "com.milink.service": {
    zhName: "小米互联",
    enName: "MiLink",
    zhNote: "小米妙享 / 投屏 / 跨屏协同服务的运行配置与缓存",
    enNote: "Xiaomi MiLink casting and cross-device collaboration service cache",
  },
  "com.android.soundrecorder": {
    zhName: "系统录音机",
    enName: "Recorder",
    zhNote: "系统录音机保存的录音文件与转写缓存",
    enNote: "System voice recorder audio files and transcript cache",
  },
  "org.telegram.messenger": {
    zhName: "Telegram",
    enName: "Telegram",
    zhNote: "Telegram 聊天媒体与下载缓存",
    enNote: "Telegram chat media and download cache",
  },
  "com.whatsapp": {
    zhName: "WhatsApp",
    enName: "WhatsApp",
    zhNote: "WhatsApp 聊天媒体与本地备份",
    enNote: "WhatsApp chat media and local backups",
  },
  // --- AOSP & system core apps ---
  "com.android.browser": {
    zhName: "系统浏览器",
    enName: "Browser",
    zhNote: "系统内置浏览器缓存、书签与下载记录",
    enNote: "Built-in browser caches, bookmarks, and downloads",
  },
  "com.android.calendar": {
    zhName: "系统日历",
    enName: "Calendar",
    zhNote: "系统日历行程缓存与本地附件",
    enNote: "System calendar caches and local attachments",
  },
  "com.android.camera": {
    zhName: "系统相机",
    enName: "Camera",
    zhNote: "系统相机滤镜、水印资源与运行缓存",
    enNote: "System camera filter packs, watermarks, and cache",
  },
  "com.android.contacts": {
    zhName: "通讯录",
    enName: "Contacts",
    zhNote: "系统联系人头像缓存与名片导出临时文件",
    enNote: "Contacts avatar cache and exported vCard files",
  },
  "com.android.deskclock": {
    zhName: "时钟闹钟",
    enName: "Clock",
    zhNote: "时钟、闹钟铃声与计时器资源缓存",
    enNote: "Clock, alarm sound assets, and timer caches",
  },
  "com.android.mms": {
    zhName: "短信",
    enName: "Messages",
    zhNote: "短信、彩信图片附件与卡片资源缓存",
    enNote: "SMS/MMS attachments and rich-message caches",
  },
  "com.android.quicksearchbox": {
    zhName: "全局搜索",
    enName: "Search",
    zhNote: "系统桌面全局搜索索引与热词缓存",
    enNote: "System global search index and cache",
  },
  "com.android.thememanager": {
    zhName: "个性主题",
    enName: "Themes",
    zhNote: "系统主题商店下载的壁纸、图标与字体资源",
    enNote: "Downloaded themes, wallpapers, icons, and fonts",
  },
  "com.android.fileexplorer": {
    zhName: "文件管理",
    enName: "File Manager",
    zhNote: "系统文件管理器缓存、回收站索引与缩略图",
    enNote: "System file manager cache and thumbnails",
  },
  "com.android.providers.downloads": {
    zhName: "下载管理",
    enName: "Downloads",
    zhNote: "系统下载服务临时任务缓存",
    enNote: "System download manager temporary cache",
  },
  "com.android.gallery3d": {
    zhName: "系统图库",
    enName: "Gallery",
    zhNote: "系统图库缩略图与编辑缓存",
    enNote: "System gallery thumbnails and editor cache",
  },
  "com.android.vending": {
    zhName: "Play 商店",
    enName: "Play Store",
    zhNote: "Google Play 商店应用图标与下载缓存",
    enNote: "Google Play Store metadata and download caches",
  },
  "com.android.chrome": {
    zhName: "Chrome",
    enName: "Chrome",
    zhNote: "Chrome 浏览器下载、离线网页与缓存",
    enNote: "Chrome browser downloads, offline pages, and cache",
  },
  // --- Xiaomi / MIUI / HyperOS apps & services ---
  "com.miui.gallery": {
    zhName: "小米相册",
    enName: "Mi Gallery",
    zhNote: "小米相册云同步缩略图、魔法消除与剪辑资源",
    enNote: "Xiaomi Gallery thumbnails, editor assets, and cloud cache",
  },
  "com.miui.notes": {
    zhName: "小米笔记",
    enName: "Mi Notes",
    zhNote: "小米笔记图片、思维导图与语音附件缓存",
    enNote: "Xiaomi Notes images, mind maps, and voice attachments",
  },
  "com.miui.video": {
    zhName: "小米视频",
    enName: "Mi Video",
    zhNote: "小米视频播放器缩略图、字幕与离线缓存",
    enNote: "Xiaomi Video thumbnails, subtitles, and caches",
  },
  "com.miui.player": {
    zhName: "小米音乐",
    enName: "Mi Music",
    zhNote: "小米音乐播放缓存、歌词与专辑封面",
    enNote: "Xiaomi Music audio caches, lyrics, and cover art",
  },
  "com.miui.cloudservice": {
    zhName: "小米云服务",
    enName: "Xiaomi Cloud",
    zhNote: "小米云同步状态缓存与云盘临时文件",
    enNote: "Xiaomi Cloud sync caches and temporary files",
  },
  "com.miui.carlink": {
    zhName: "小米 CarWith",
    enName: "Mi CarWith",
    zhNote: "小米车联投屏导航组件配置与运行日志",
    enNote: "Xiaomi CarWith car connectivity config and logs",
  },
  "com.miui.bugreport": {
    zhName: "用户反馈",
    enName: "Feedback",
    zhNote: "小米系统问题反馈日志与截图缓存",
    enNote: "MIUI feedback reports and diagnostic log bundles",
  },
  "com.miui.securitycenter": {
    zhName: "手机管家",
    enName: "Security",
    zhNote: "小米手机管家病毒库、清理规则与加速缓存",
    enNote: "MIUI Security rules, virus definitions, and cache",
  },
  "com.miui.weather2": {
    zhName: "小米天气",
    enName: "Mi Weather",
    zhNote: "小米天气动态背景资源与城市预报缓存",
    enNote: "Xiaomi Weather background assets and forecast cache",
  },
  "com.miui.calculator": {
    zhName: "小米计算器",
    enName: "Calculator",
    zhNote: "小米计算器汇率数据与配置缓存",
    enNote: "Xiaomi Calculator exchange rates and settings cache",
  },
  "com.miui.screenrecorder": {
    zhName: "屏幕录制",
    enName: "Recorder",
    zhNote: "小米录屏工具临时缓存与配置",
    enNote: "Xiaomi Screen Recorder temporary cache and config",
  },
  "com.miui.compass": {
    zhName: "指南针",
    enName: "Compass",
    zhNote: "系统指南针校准与临时日志",
    enNote: "System Compass calibration and cache",
  },
  "com.miui.home": {
    zhName: "小米桌面",
    enName: "Mi Launcher",
    zhNote: "系统桌面布局备份、图标缓存与小部件数据",
    enNote: "MIUI Launcher layout cache and widget assets",
  },
  "com.miui.hybrid": {
    zhName: "快应用",
    enName: "Quick Apps",
    zhNote: "小米快应用服务框架缓存与子包数据",
    enNote: "MIUI Quick Apps runtime packages and caches",
  },
  "com.miui.virtualsim": {
    zhName: "全球上网",
    enName: "Mi Roaming",
    zhNote: "小米全球上网虚拟 SIM 配置与缓存",
    enNote: "Xiaomi Global Roaming eSIM cache",
  },
  "com.mi.health": {
    zhName: "小米运动健康",
    enName: "Mi Fitness",
    zhNote: "小米穿戴手表表盘资源、运动轨迹与健康缓存",
    enNote: "Mi Fitness watch faces, workout tracks, and health caches",
  },
  "com.mfashiongallery.emag": {
    zhName: "小米画报",
    enName: "Mi Wallpaper",
    zhNote: "锁屏画报自动下载的高清壁纸与资讯缓存",
    enNote: "MIUI Lockscreen Wallpaper Carousel cached images",
  },
  "com.duokan.reader": {
    zhName: "多看阅读",
    enName: "Duokan",
    zhNote: "多看阅读电子书文件、字体与阅读笔记缓存",
    enNote: "Duokan e-books, fonts, and reading caches",
  },
  "com.duokan.phone.remotecontroller": {
    zhName: "万能遥控",
    enName: "Mi Remote",
    zhNote: "小米红外万能遥控家电码库与配置缓存",
    enNote: "Mi Remote IR appliance codebooks and settings",
  },
  "com.xiaomi.market": {
    zhName: "小米应用商店",
    enName: "GetApps",
    zhNote: "小米应用商店安装包缓存与图标资源",
    enNote: "Xiaomi App Store APK caches and icons",
  },
  "com.xiaomi.shop": {
    zhName: "小米商城",
    enName: "Mi Store",
    zhNote: "小米商城商品图片与活动页面缓存",
    enNote: "Xiaomi Store image and page caches",
  },
  "com.xiaomi.youpin": {
    zhName: "小米有品",
    enName: "Youpin",
    zhNote: "小米有品电商图片与页面缓存",
    enNote: "Xiaomi Youpin shopping caches",
  },
  "com.xiaomi.mibrain.speech": {
    zhName: "小爱同学",
    enName: "XiaoAi",
    zhNote: "小爱语音助手离线语音包与唤醒缓存",
    enNote: "XiaoAi voice assistant offline packs and cache",
  },
  "com.mipay.wallet": {
    zhName: "小米钱包",
    enName: "Mi Wallet",
    zhNote: "小米钱包交通卡卡面、门禁卡资源与缓存",
    enNote: "Xiaomi Wallet transit card assets and cache",
  },
  "com.baidu.input_mi": {
    zhName: "百度输入法",
    enName: "Baidu IME",
    zhNote: "百度输入法小米版词库、皮肤与语音缓存",
    enNote: "Baidu IME Xiaomi Edition dictionaries and skins",
  },
  "com.iflytek.inputmethod.miui": {
    zhName: "讯飞输入法",
    enName: "iFlytek IME",
    zhNote: "讯飞输入法小米版词库、皮肤与语音模型",
    enNote: "iFlytek IME Xiaomi Edition dictionaries and voice packs",
  },
  // --- Telecom, productivity, travel, shopping, entertainment, games ---
  "com.greenpoint.android.mc10086.activity": {
    zhName: "中国移动",
    enName: "China Mobile",
    zhNote: "中国移动 App 页面缓存、话费账单图片与日志",
    enNote: "China Mobile client caches and logs",
  },
  "com.sinovatech.unicom.ui": {
    zhName: "中国联通",
    enName: "China Unicom",
    zhNote: "中国联通 App 资源与页面缓存",
    enNote: "China Unicom client assets and caches",
  },
  "com.ct.client": {
    zhName: "中国电信",
    enName: "China Telecom",
    zhNote: "中国电信 App 资源与页面缓存",
    enNote: "China Telecom client assets and caches",
  },
  "cn.wps.moffice_eng": {
    zhName: "WPS Office",
    enName: "WPS Office",
    zhNote: "WPS 办公文档缓存、字体包与云文档临时文件",
    enNote: "WPS Office document caches, fonts, and temp files",
  },
  "cn.wps.moffice_eng.xiaomi.lite": {
    zhName: "WPS 查看器",
    enName: "WPS Lite",
    zhNote: "小米内置 WPS 文档查看器缓存与字体资源",
    enNote: "Xiaomi bundled WPS document viewer cache",
  },
  "com.tencent.wework": {
    zhName: "企业微信",
    enName: "WeCom",
    zhNote: "企业微信工作文档、聊天图片与附件缓存",
    enNote: "WeCom work files, chat images, and attachments",
  },
  "com.tencent.wemeet.app": {
    zhName: "腾讯会议",
    enName: "VooV Meeting",
    zhNote: "腾讯会议虚拟背景、会议日志与录制缓存",
    enNote: "Tencent Meeting backgrounds, logs, and caches",
  },
  "com.tencent.mtt": {
    zhName: "QQ 浏览器",
    enName: "QQ Browser",
    zhNote: "QQ 浏览器下载文件、小说缓存与网页资源",
    enNote: "QQ Browser downloads, e-book caches, and web assets",
  },
  "com.ucmobile": {
    zhName: "UC 浏览器",
    enName: "UC Browser",
    zhNote: "UC 浏览器网页缓存、网盘临时文件与视频缓存",
    enNote: "UC Browser web, cloud drive, and video caches",
  },
  "mark.via": {
    zhName: "Via 浏览器",
    enName: "Via Browser",
    zhNote: "Via 浏览器规则配置、书签备份与缓存",
    enNote: "Via Browser settings, adblock rules, and caches",
  },
  "me.ele": {
    zhName: "饿了么",
    enName: "Ele.me",
    zhNote: "饿了么商家图片与页面缓存",
    enNote: "Ele.me food delivery image and page caches",
  },
  "com.sankuai.meituan": {
    zhName: "美团",
    enName: "Meituan",
    zhNote: "美团图文缓存、小程序与定位日志",
    enNote: "Meituan media caches and mini-program assets",
  },
  "com.dianping.v1": {
    zhName: "大众点评",
    enName: "Dianping",
    zhNote: "大众点评门店图片缓存与日志",
    enNote: "Dianping review photo caches and logs",
  },
  "com.jingdong.app.mall": {
    zhName: "京东",
    enName: "JD.com",
    zhNote: "京东商品图片缓存与活动资源包",
    enNote: "JD.com product image caches and web bundles",
  },
  "com.xunmeng.pinduoduo": {
    zhName: "拼多多",
    enName: "Pinduoduo",
    zhNote: "拼多多商品图、直播缓存与热更新包",
    enNote: "Pinduoduo shopping image and live caches",
  },
  "com.taobao.idlefish": {
    zhName: "闲鱼",
    enName: "IdleFish",
    zhNote: "闲鱼宝贝图片与聊天媒体缓存",
    enNote: "IdleFish marketplace media caches",
  },
  "com.qunar": {
    zhName: "去哪儿旅行",
    enName: "Qunar",
    zhNote: "去哪儿机票酒店页面与图片缓存",
    enNote: "Qunar travel page and image caches",
  },
  "ctrip.android.view": {
    zhName: "携程旅行",
    enName: "Trip.com",
    zhNote: "携程行程页面缓存与离线攻略",
    enNote: "Ctrip / Trip.com travel caches and guides",
  },
  "com.sdu.didi.psnger": {
    zhName: "滴滴出行",
    enName: "DiDi",
    zhNote: "滴滴出行地图瓦片与日志缓存",
    enNote: "DiDi ride-hailing map tiles and logs",
  },
  "com.baidu.baidumap": {
    zhName: "百度地图",
    enName: "Baidu Map",
    zhNote: "百度地图离线城市包、语音包与瓦片缓存",
    enNote: "Baidu Map offline packages and voice assets",
  },
  "com.tencent.map": {
    zhName: "腾讯地图",
    enName: "Tencent Map",
    zhNote: "腾讯地图离线数据与导航缓存",
    enNote: "Tencent Map offline data and navigation cache",
  },
  "com.qiyi.video": {
    zhName: "爱奇艺",
    enName: "iQIYI",
    zhNote: "爱奇艺离线缓存剧集、封面与播放日志",
    enNote: "iQIYI offline videos and playback caches",
  },
  "com.youku.phone": {
    zhName: "优酷",
    enName: "Youku",
    zhNote: "优酷离线视频与封面缓存",
    enNote: "Youku offline videos and image caches",
  },
  "com.tencent.qqlive": {
    zhName: "腾讯视频",
    enName: "Tencent Video",
    zhNote: "腾讯视频离线下载剧集、弹幕与缓存",
    enNote: "Tencent Video offline downloads and caches",
  },
  "com.hunantv.imgo.activity": {
    zhName: "芒果TV",
    enName: "MangoTV",
    zhNote: "芒果TV 离线节目与播放缓存",
    enNote: "MangoTV offline shows and caches",
  },
  "com.kugou.android": {
    zhName: "酷狗音乐",
    enName: "KuGou Music",
    zhNote: "酷狗音乐缓存曲目、歌词与音效包",
    enNote: "KuGou Music audio caches and lyrics",
  },
  "com.ximalaya.ting.android": {
    zhName: "喜马拉雅",
    enName: "Himalaya",
    zhNote: "喜马拉雅下载的有声书与播客音频缓存",
    enNote: "Himalaya downloaded audiobooks and podcasts",
  },
  "com.tencent.weread": {
    zhName: "微信读书",
    enName: "WeRead",
    zhNote: "微信读书离线书籍、字体与封面缓存",
    enNote: "WeRead offline books, fonts, and caches",
  },
  "com.dragon.read": {
    zhName: "番茄小说",
    enName: "Tomato Novel",
    zhNote: "番茄免费小说离线章节与听书缓存",
    enNote: "Tomato Novel offline chapters and audio cache",
  },
  "com.eastmoney.android.berlin": {
    zhName: "东方财富",
    enName: "EastMoney",
    zhNote: "东方财富行情数据缓存与研报临时文件",
    enNote: "EastMoney financial market data and caches",
  },
  "com.mihoyo.yuanshen": {
    zhName: "原神",
    enName: "Genshin",
    zhNote: "原神大型游戏资源包与语音包",
    enNote: "Genshin Impact game resource and voice packs",
  },
  "com.tencent.tmgp.sgame": {
    zhName: "王者荣耀",
    enName: "Honor of Kings",
    zhNote: "王者荣耀游戏资源包、回放与皮肤缓存",
    enNote: "Honor of Kings game assets and replay caches",
  },
  "com.tencent.tmgp.pubgmhd": {
    zhName: "和平精英",
    enName: "Peacekeeper",
    zhNote: "和平精英地图扩展包与资源缓存",
    enNote: "Peacekeeper Elite map packs and game caches",
  },
  "com.google.android.youtube": {
    zhName: "YouTube",
    enName: "YouTube",
    zhNote: "YouTube 离线视频与缩略图缓存",
    enNote: "YouTube offline videos and thumbnail caches",
  },
  "com.spotify.music": {
    zhName: "Spotify",
    enName: "Spotify",
    zhNote: "Spotify 离线音乐与播客缓存",
    enNote: "Spotify offline music and podcast caches",
  },
  "com.netflix.mediaclient": {
    zhName: "Netflix",
    enName: "Netflix",
    zhNote: "Netflix 离线剧集与封面缓存",
    enNote: "Netflix offline episodes and cover caches",
  },
  "com.twitter.android": {
    zhName: "X / Twitter",
    enName: "X",
    zhNote: "X (Twitter) 图片视频缓存与草稿",
    enNote: "X (Twitter) media caches and drafts",
  },
  "com.instagram.android": {
    zhName: "Instagram",
    enName: "Instagram",
    zhNote: "Instagram 图片、Reels 缓存与草稿",
    enNote: "Instagram photo, Reels, and draft caches",
  },
};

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
  location: "root" | "sandbox",
  locale: Locale,
  devicePackages?: ReadonlyMap<string, DevicePackageHint>,
): DirectoryTip | null {
  const pkgLower = pkgName.toLowerCase();
  const livePkg = devicePackages?.get(pkgLower);
  const hasDeviceIndex = Boolean(devicePackages && devicePackages.size > 0);
  const isUninstalled = hasDeviceIndex && !livePkg;
  const known = KNOWN_APP_PACKAGES[pkgLower];

  if (known) {
    if (locale === "zh-CN") {
      const statusSuffix = isUninstalled ? "（当前未安装，可能为残留）" : "";
      return {
        tag: isUninstalled ? `${known.zhName} · 残留` : known.zhName,
        tone: isUninstalled ? "cache" : "ecosystem",
        short: `${known.zhNote}${statusSuffix}`,
        detail:
          location === "sandbox"
            ? `${known.zhName} (${pkgName}) 的应用外部数据目录：${known.zhNote}${statusSuffix}。`
            : `${known.zhName} (${pkgName}) 在存储根目录创建的目录：${known.zhNote}${statusSuffix}。`,
      };
    }
    const statusSuffix = isUninstalled ? " (uninstalled remnant)" : "";
    return {
      tag: isUninstalled ? `${known.enName} · Leftover` : known.enName,
      tone: isUninstalled ? "cache" : "ecosystem",
      short: `${known.enNote}${statusSuffix}`,
      detail:
        location === "sandbox"
          ? `External app data for ${known.enName} (${pkgName}): ${known.enNote}${statusSuffix}.`
          : `Storage-root folder created by ${known.enName} (${pkgName}): ${known.enNote}${statusSuffix}.`,
    };
  }

  if (livePkg) {
    const apkHint = livePkg.apk_hint;
    if (locale === "zh-CN") {
      const kindText = livePkg.is_third_party ? "已安装第三方应用" : "已安装系统组件";
      return {
        tag: apkHint ?? (livePkg.is_third_party ? "已安装应用" : "系统组件"),
        tone: "ecosystem",
        short: apkHint ? `${kindText} · ${apkHint}` : `${kindText}外部数据`,
        detail: `已从当前手机包管理器识别：${pkgName}（${kindText}${apkHint ? `，APK: ${apkHint}` : ""}）。`,
      };
    }
    const kindText = livePkg.is_third_party ? "Installed user app" : "Installed system app";
    return {
      tag: apkHint ?? (livePkg.is_third_party ? "Installed App" : "System App"),
      tone: "ecosystem",
      short: apkHint ? `${kindText} · ${apkHint}` : `${kindText} external data`,
      detail: `Matched on connected device via PackageManager: ${pkgName} (${kindText}${apkHint ? `, APK: ${apkHint}` : ""}).`,
    };
  }

  if (/^(com|org|net|cn|io|tv|me|app|ctrip|mark)\.[a-z0-9_]+(?:\.[a-z0-9_]+)*$/.test(pkgLower)) {
    if (isUninstalled) {
      return locale === "zh-CN"
        ? {
            tag: "卸载残留",
            tone: "cache",
            short: "当前手机未安装此包名，可能为卸载残留",
            detail: `包名 ${pkgName} 不在当前手机已安装应用列表中，可能是此前卸载应用留下的残留目录。`,
          }
        : {
            tag: "Leftover",
            tone: "cache",
            short: "Package not installed on device (likely remnant)",
            detail: `Package ${pkgName} is not currently installed on this phone and may be a leftover folder.`,
          };
    }
    return locale === "zh-CN"
      ? {
          tag: location === "sandbox" ? "应用数据" : "应用配置",
          tone: "ecosystem",
          short: location === "sandbox" ? "第三方应用外部数据" : "应用配置 / 缓存目录",
          detail:
            location === "sandbox"
              ? `应用包名 ${pkgName} 的外部沙盒数据与缓存目录。`
              : `由包名 ${pkgName} 在存储根目录创建的独立配置或缓存目录。`,
        }
      : {
          tag: location === "sandbox" ? "App Data" : "App Config",
          tone: "ecosystem",
          short: location === "sandbox" ? "App external data" : "App config / cache folder",
          detail:
            location === "sandbox"
              ? `External sandbox data and cache directory for package ${pkgName}.`
              : `Folder created at storage root by package ${pkgName} for app config or cache.`,
        };
  }
  return null;
}

/**
 * Returns a curated purpose tip and short semantic badge for well-known Android root (`/`)
 * partitions, user-storage directories, and `Android/data` / `Android/obb` app package folders.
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
    const sandboxPkgMatch = /^android\/(?:data|obb|media)\/([^/]+)$/.exec(relLower);
    if (sandboxPkgMatch?.[1]) {
      const pkgTip = lookupPackageTip(entryName, "sandbox", locale, devicePackages);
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

    // Recognize hidden dot-prefixed download/cache directories at storage root.
    if (!relLower.includes("/") && entryName.startsWith(".")) {
      return locale === "zh-CN"
        ? {
            tag: "隐藏缓存",
            tone: "cache",
            short: "应用隐藏缓存目录",
            detail: "以点号开头的隐藏目录，通常存放应用索引、缩略图或下载临时缓存。",
          }
        : {
            tag: "Hidden Cache",
            tone: "cache",
            short: "Hidden app cache",
            detail: "Dot-prefixed hidden directory usually storing thumbnails, indexes, or download caches.",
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
          detail: `Android 多用户或应用双开空间（用户 ID ${uid}），默认随“备份全部存储”一并包含。`,
        }
      : {
          tag: `Profile ${uid}`,
          tone: "ecosystem",
          short: `Dual-app / profile (${uid})`,
          detail: `Secondary Android user or dual-app storage profile (UID ${uid}), included in All Storage backups.`,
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
