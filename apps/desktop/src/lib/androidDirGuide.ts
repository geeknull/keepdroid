import type { Locale } from "../types/droidark";

export interface DirectoryTip {
  /** Short scannable inline hint displayed right beside the directory name. */
  short: string;
  /** Fuller explanation shown in the hover tooltip. */
  detail: string;
  /** True for Linux virtual kernel pseudo-filesystems auto-guarded during full-root scans. */
  isVirtualKernel?: boolean;
}

interface BilingualTip {
  zhShort: string;
  zhDetail: string;
  enShort: string;
  enDetail: string;
  isVirtualKernel?: boolean;
}

const ROOT_DIR_GUIDE: Record<string, BilingualTip> = {
  "/storage": {
    zhShort: "用户存储总入口",
    zhDetail: "包含手机内置存储 (emulated/0)、应用双开空间和外置 SD 卡，是日常备份的核心目录。",
    enShort: "User storage root",
    enDetail: "Contains internal user storage (emulated/0), secondary/dual-app profiles, and external SD cards.",
  },
  "/sdcard": {
    zhShort: "内置存储快捷链接",
    zhDetail: "指向 /storage/emulated/0 的软链接；全盘备份时会自动去重，不会重复拷贝。",
    enShort: "Internal storage link",
    enDetail: "Symlink to /storage/emulated/0. Automatically deduplicated during full-root backups.",
  },
  "/data": {
    zhShort: "应用与系统私有数据",
    zhDetail: "存放应用数据库、账号配置与加密分区；未 Root 设备上由系统锁定，无法直接读取。",
    enShort: "Private app & system data",
    enDetail: "Stores private app databases and system state. Restricted by Android SELinux without Root.",
  },
  "/data_mirror": {
    zhShort: "私有数据挂载镜像",
    zhDetail: "Android 11+ 用于隔离应用数据视图的内核绑定挂载目录，未 Root 不可读。",
    enShort: "Data mount mirror",
    enDetail: "Android 11+ isolated bind-mount mirror for app data; restricted without Root.",
  },
  "/system": {
    zhShort: "Android 系统核心",
    zhDetail: "存放操作系统框架、系统应用与运行库（只读分区，一般无需日常备份）。",
    enShort: "Android OS core",
    enDetail: "Read-only partition holding Android framework, system apps, and core libraries.",
  },
  "/system_ext": {
    zhShort: "系统扩展组件",
    zhDetail: "厂商或 AOSP 扩展的系统框架与模块（只读分区）。",
    enShort: "System extensions",
    enDetail: "Read-only partition for extended system framework modules.",
  },
  "/vendor": {
    zhShort: "硬件驱动与底层固件",
    zhDetail: "芯片平台驱动、HAL 接口与机型硬件适配组件（只读分区）。",
    enShort: "Hardware drivers & HAL",
    enDetail: "Read-only SoC drivers, vendor HALs, and hardware libraries.",
  },
  "/product": {
    zhShort: "机型定制与预装组件",
    zhDetail: "面向具体机型的系统预装应用与配置资源（只读分区）。",
    enShort: "Product apps & overlays",
    enDetail: "Device-specific bundled apps, overlays, and product resources (read-only).",
  },
  "/odm": {
    zhShort: "ODM 硬件定制配置",
    zhDetail: "代工厂或具体硬件变体的底层配置与驱动（只读）。",
    enShort: "ODM hardware config",
    enDetail: "Original design manufacturer board-specific configs and drivers.",
  },
  "/oem": {
    zhShort: "厂商 / 运营商配置",
    zhDetail: "运营商或品牌定制的参数配置目录（只读）。",
    enShort: "OEM / carrier config",
    enDetail: "Carrier or OEM preset configuration partition.",
  },
  "/apex": {
    zhShort: "模块化系统更新包",
    zhDetail: "Android Mainline 独立升级的系统组件挂载区（如编解码器、网络栈、ART）。",
    enShort: "Mainline APEX modules",
    enDetail: "Mounted Android Project Mainline system modules (ART, media, networking).",
  },
  "/etc": {
    zhShort: "系统全局配置文件",
    zhDetail: "通常链接至 /system/etc，存放 hosts、权限清单与网络参数。",
    enShort: "System config files",
    enDetail: "Usually links to /system/etc; stores hosts, permissions, and system configs.",
  },
  "/bin": {
    zhShort: "系统命令行工具",
    zhDetail: "指向 /system/bin，存放 shell、toybox 等基础系统可执行程序。",
    enShort: "System CLI binaries",
    enDetail: "Links to /system/bin containing shell and toybox utilities.",
  },
  "/proc": {
    zhShort: "内核运行态（虚拟）",
    zhDetail: "Linux 内核在内存中实时生成的进程与硬件状态，并非磁盘文件；备份时自动跳过以防卡死。",
    enShort: "Kernel runtime (virtual)",
    enDetail: "Virtual procfs exposing live kernel/process state; automatically skipped during backups.",
    isVirtualKernel: true,
  },
  "/sys": {
    zhShort: "硬件设备树（虚拟）",
    zhDetail: "Linux 内核 sysfs 硬件控制接口，并非真实文件；备份时自动跳过。",
    enShort: "Kernel sysfs (virtual)",
    enDetail: "Virtual sysfs hardware interface; automatically skipped during backups.",
    isVirtualKernel: true,
  },
  "/dev": {
    zhShort: "硬件设备节点（虚拟）",
    zhDetail: "屏幕、传感器、块设备等内核节点文件，并非用户数据；备份时自动跳过。",
    enShort: "Device nodes (virtual)",
    enDetail: "Virtual kernel device nodes; automatically skipped during backups.",
    isVirtualKernel: true,
  },
  "/d": {
    zhShort: "内核调试接口（虚拟）",
    zhDetail: "DebugFS 调试挂载链接，仅用于内核排障，不含用户文件。",
    enShort: "Kernel debugfs (virtual)",
    enDetail: "Kernel DebugFS link for low-level diagnostics; no user files.",
    isVirtualKernel: true,
  },
  "/config": {
    zhShort: "内核动态配置（虚拟）",
    zhDetail: "Linux ConfigFS 虚拟挂载点，用于 USB 复合设备等内核参数。",
    enShort: "Kernel configfs (virtual)",
    enDetail: "Virtual kernel ConfigFS interface (e.g., USB gadget configuration).",
    isVirtualKernel: true,
  },
  "/acct": {
    zhShort: "进程资源计费（虚拟）",
    zhDetail: "内核 cgroup 进程 CPU/资源统计虚拟目录。",
    enShort: "Process accounting (virtual)",
    enDetail: "Virtual cgroup accounting hierarchy.",
    isVirtualKernel: true,
  },
  "/mnt": {
    zhShort: "系统临时挂载点",
    zhDetail: "包含外部存储和运行期绑定视图；重复挂载在备份时自动去重。",
    enShort: "System mount points",
    enDetail: "Runtime and external mount views; duplicate bind mounts are deduplicated automatically.",
  },
  "/cache": {
    zhShort: "系统升级与恢复缓存",
    zhDetail: "OTA 更新包与 Recovery 临时缓存目录，未 Root 通常无权访问。",
    enShort: "OTA & recovery cache",
    enDetail: "Temporary OTA update and recovery cache partition; restricted without Root.",
  },
  "/metadata": {
    zhShort: "分区加密与升级元数据",
    zhDetail: "存放文件级加密密钥元数据与 A/B 升级状态，由系统严格锁定。",
    enShort: "Encryption & OTA metadata",
    enDetail: "Stores FBE encryption and update metadata; strictly locked by Android.",
  },
  "/efs": {
    zhShort: "基带与 IMEI 校准区",
    zhDetail: "存放基带、Wi-Fi MAC 和设备序列号等敏感分区，非 Root 不可读。",
    enShort: "Baseband & IMEI calibration",
    enDetail: "Sensitive baseband/IMEI calibration partition; restricted without Root.",
  },
  "/persist": {
    zhShort: "传感器与设备校准区",
    zhDetail: "存放摄像头、指纹、蓝牙等出厂校准参数，未 Root 不可读。",
    enShort: "Factory sensor calibration",
    enDetail: "Factory calibration data for sensors and radios; restricted without Root.",
  },
  "/linkerconfig": {
    zhShort: "动态链接器命名空间",
    zhDetail: "开机时动态生成的共享库加载规则，无用户数据。",
    enShort: "Linker namespaces",
    enDetail: "Boot-generated dynamic linker namespace configuration.",
  },
  "/debug_ramdisk": {
    zhShort: "启动调试内存盘",
    zhDetail: "Android 早期引导阶段挂载的临时内存目录。",
    enShort: "Boot debug ramdisk",
    enDetail: "Temporary ramdisk mounted during early boot.",
  },
  "/postinstall": {
    zhShort: "OTA 后置脚本挂载点",
    zhDetail: "无缝系统更新完成前用于执行后置脚本的空挂载目录。",
    enShort: "OTA postinstall mount",
    enDetail: "Mount point used during A/B seamless OTA updates.",
  },
  "/second_stage_resources": {
    zhShort: "二阶段启动资源",
    zhDetail: "系统引导第二阶段使用的只读启动资源。",
    enShort: "Second-stage boot resources",
    enDetail: "Read-only resources used during second-stage Android init.",
  },
  "/lost+found": {
    zhShort: "文件系统碎片回收区",
    zhDetail: "磁盘异常修复时回收的孤立文件块，通常为空且仅限 Root 读取。",
    enShort: "Filesystem recovery scraps",
    enDetail: "Orphaned blocks recovered by fsck; normally empty and root-only.",
  },
  "/mi_ext": {
    zhShort: "小米系统定制扩展",
    zhDetail: "MIUI / HyperOS 机型扩展配置与资源分区（只读）。",
    enShort: "Xiaomi ROM extensions",
    enDetail: "MIUI / HyperOS device customization partition (read-only).",
  },
  "/cust": {
    zhShort: "厂商区域定制分区",
    zhDetail: "存放地区化预置配置与主题资源（只读）。",
    enShort: "Regional ROM customization",
    enDetail: "Vendor regional configuration and preset assets (read-only).",
  },
  "/firmware": {
    zhShort: "基带与协处理器固件",
    zhDetail: "调制解调器、Wi-Fi 和音频 DSP 固件镜像（只读）。",
    enShort: "Modem & DSP firmware",
    enDetail: "Read-only radio, modem, and coprocessor firmware images.",
  },
  "/bt_firmware": {
    zhShort: "蓝牙芯片固件",
    zhDetail: "蓝牙模块底层固件镜像（只读）。",
    enShort: "Bluetooth firmware",
    enDetail: "Read-only Bluetooth controller firmware.",
  },
  "/dsp": {
    zhShort: "数字信号处理器固件",
    zhDetail: "高通 Hexagon DSP 音频/影像加速固件（只读）。",
    enShort: "DSP firmware",
    enDetail: "Read-only Hexagon DSP libraries and firmware.",
  },
  "/tmp": {
    zhShort: "临时文件目录",
    zhDetail: "系统或脚本运行期使用的临时缓存区，重启后清空。",
    enShort: "Temporary files",
    enDetail: "Transient scratch directory cleared across reboots.",
  },
  "/storage/emulated": {
    zhShort: "多用户内置存储",
    zhDetail: "按用户 ID 区分主空间 (0) 与双开/分身空间 (如 999)。",
    enShort: "Multi-user internal storage",
    enDetail: "Separates primary user storage (0) from work or dual-app profiles (e.g., 999).",
  },
  "/storage/emulated/0": {
    zhShort: "主用户内置存储",
    zhDetail: "日常使用的手机主存储空间，包含相册、下载、文档和 Android/data。",
    enShort: "Primary user storage",
    enDetail: "Main internal storage holding photos, downloads, documents, and Android/data.",
  },
  "/storage/self": {
    zhShort: "当前进程存储视图",
    zhDetail: "系统为当前进程映射的存储别名，备份时自动去重。",
    enShort: "Process storage alias",
    enDetail: "Runtime alias for the active user storage; deduplicated automatically.",
  },
};

const USER_STORAGE_GUIDE: Record<string, BilingualTip> = {
  dcim: {
    zhShort: "相机照片与截图（建议备份）",
    zhDetail: "存放相机拍摄的原图、视频以及系统截屏，是最核心的个人影像目录。",
    enShort: "Camera photos & screenshots",
    enDetail: "Original camera photos, videos, and screenshots. High-priority backup target.",
  },
  "dcim/camera": {
    zhShort: "相机原图与视频",
    zhDetail: "系统相机默认保存的照片与录像文件。",
    enShort: "Camera roll",
    enDetail: "Default folder for photos and videos captured by the Camera app.",
  },
  "dcim/screenshots": {
    zhShort: "系统截屏图片",
    zhDetail: "手机屏幕截图保存位置。",
    enShort: "Screenshots",
    enDetail: "Saved device screenshots.",
  },
  pictures: {
    zhShort: "相册与应用保存的图片",
    zhDetail: "微信、浏览器、修图软件和社交应用保存到相册的图片。",
    enShort: "App-saved images",
    enDetail: "Images saved from messaging apps, browsers, and photo editors.",
  },
  movies: {
    zhShort: "视频与录屏文件",
    zhDetail: "屏幕录制、视频剪辑导出和保存的本地影片。",
    enShort: "Videos & screen recordings",
    enDetail: "Screen recordings, exported video edits, and saved clips.",
  },
  download: {
    zhShort: "浏览器与应用下载",
    zhDetail: "浏览器、微信/QQ 和各类应用下载的安装包、文档与压缩包。",
    enShort: "Downloads",
    enDetail: "Files, APKs, archives, and documents downloaded by browsers and apps.",
  },
  documents: {
    zhShort: "文档与办公文件",
    zhDetail: "PDF、Word/Excel、电子书以及应用导出的备份或账单文件。",
    enShort: "Documents & exports",
    enDetail: "PDFs, office files, notes, and app exports.",
  },
  music: {
    zhShort: "本地音乐与音频",
    zhDetail: "本地音乐文件及音乐播放器缓存曲目。",
    enShort: "Local music & audio",
    enDetail: "Local music tracks and audio files.",
  },
  recordings: {
    zhShort: "系统录音与通话录音",
    zhDetail: "Android 12+ 标准录音机和语音备忘录保存位置。",
    enShort: "Voice & call recordings",
    enDetail: "Standard folder for voice recorder memos and call recordings.",
  },
  android: {
    zhShort: "应用数据、游戏包与媒体",
    zhDetail: "包含 Android/data（微信/应用聊天与附件）、Android/obb（大型游戏包）和 Android/media。",
    enShort: "App data, OBB & media",
    enDetail: "Contains Android/data (app caches & chat attachments), Android/obb (game packs), and Android/media.",
  },
  "android/data": {
    zhShort: "应用外部数据与聊天附件",
    zhDetail: "存放微信/QQ 聊天图片文件及各应用外部数据；DroidArk 不会静默跳过此目录。",
    enShort: "App external data & attachments",
    enDetail: "Stores external app data and messaging attachments. Included explicitly by DroidArk.",
  },
  "android/obb": {
    zhShort: "大型游戏数据包",
    zhDetail: "大型 3D 游戏下载的扩展资源包 (.obb)。",
    enShort: "Large game OBB packs",
    enDetail: "Expansion resource packs (.obb) for large Android games.",
  },
  "android/media": {
    zhShort: "应用公开媒体目录",
    zhDetail: "Android 11+ 聊天与创作类应用存放共享媒体文件的标准目录。",
    enShort: "Shared app media",
    enDetail: "Android 11+ standard folder for shared media created by apps.",
  },
  miui: {
    zhShort: "小米录音、相册与系统备份",
    zhDetail: "MIUI / HyperOS 存放通话录音、录音机、云相册缓存、主题和本地备份的目录。",
    enShort: "MIUI recordings & backups",
    enDetail: "Xiaomi MIUI / HyperOS recordings, gallery cache, themes, and local backups.",
  },
  tencent: {
    zhShort: "微信 / QQ 公开文件目录",
    zhDetail: "腾讯系应用存放下载文件、收发文档与旧版缓存的目录。",
    enShort: "WeChat / QQ shared files",
    enDetail: "Shared downloads, received files, and legacy data from Tencent apps.",
  },
  alarms: {
    zhShort: "自定义闹钟铃声",
    zhDetail: "用户手动添加的闹钟音频文件。",
    enShort: "Custom alarm tones",
    enDetail: "User-added alarm sound files.",
  },
  ringtones: {
    zhShort: "自定义来电铃声",
    zhDetail: "用户手动添加的来电铃声音频。",
    enShort: "Custom ringtones",
    enDetail: "User-added phone ringtone files.",
  },
  notifications: {
    zhShort: "自定义通知提示音",
    zhDetail: "短信、应用消息自定义提示音。",
    enShort: "Notification tones",
    enDetail: "Custom notification alert sound files.",
  },
  audiobooks: {
    zhShort: "有声书文件",
    zhDetail: "离线有声读物存放目录。",
    enShort: "Audiobooks",
    enDetail: "Offline audiobook media folder.",
  },
  podcasts: {
    zhShort: "播客离线节目",
    zhDetail: "播客应用下载的离线音频节目。",
    enShort: "Downloaded podcasts",
    enDetail: "Offline podcast episodes.",
  },
  ramdump: {
    zhShort: "系统崩溃日志（无需备份）",
    zhDetail: "芯片或系统异常时转储的调试日志，通常可直接忽略。",
    enShort: "Crash logs (skip backup)",
    enDetail: "Diagnostic crash dump logs; normally safe to skip.",
  },
  bugreports: {
    zhShort: "系统诊断报告（无需备份）",
    zhDetail: "开发者生成的系统排障压缩包。",
    enShort: "Diagnostic bugreports",
    enDetail: "Developer diagnostic zip archives.",
  },
};

function pickLocale(tip: BilingualTip, locale: Locale): DirectoryTip {
  return locale === "zh-CN"
    ? {
        short: tip.zhShort,
        detail: tip.zhDetail,
        isVirtualKernel: tip.isVirtualKernel,
      }
    : {
        short: tip.enShort,
        detail: tip.enDetail,
        isVirtualKernel: tip.isVirtualKernel,
      };
}

/**
 * Returns a curated purpose tip for well-known Android root (`/`) and user-storage directories.
 */
export function getAndroidDirectoryTip(
  remotePath: string,
  entryName: string,
  locale: Locale,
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
          short: "系统启动引导配置",
          detail: "Android 开机初始化脚本或引导程序，由系统 SELinux 保护，不含用户数据。",
        }
      : {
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

    // Recognize top-level reverse-DNS app folders (e.g., `com.xiaomi.bluetooth`, `com.milink.service`).
    if (!relLower.includes("/") && /^(com|org|net|cn|io)\.[a-z0-9_]+\.[a-z0-9_.]+$/.test(relLower)) {
      return locale === "zh-CN"
        ? {
            short: "应用配置 / 缓存目录",
            detail: `由包名 ${entryName} 在存储根目录创建的独立配置或缓存目录。`,
          }
        : {
            short: "App config / cache folder",
            detail: `Folder created at storage root by package ${entryName} for app config or cache.`,
          };
    }

    // Recognize hidden dot-prefixed download/cache directories at storage root.
    if (!relLower.includes("/") && entryName.startsWith(".")) {
      return locale === "zh-CN"
        ? {
            short: "应用隐藏缓存目录",
            detail: "以点号开头的隐藏目录，通常存放应用索引、缩略图或下载临时缓存。",
          }
        : {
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
          short: `双开 / 多用户存储 (${uid})`,
          detail: `Android 多用户或应用双开空间（用户 ID ${uid}），默认随“备份全部存储”一并包含。`,
        }
      : {
          short: `Dual-app / profile (${uid})`,
          detail: `Secondary Android user or dual-app storage profile (UID ${uid}), included in All Storage backups.`,
        };
  }

  return null;
}

export function isVirtualKernelPath(remotePath: string): boolean {
  const normalized = remotePath.replace(/\/+$/, "") || "/";
  return Boolean(ROOT_DIR_GUIDE[normalized]?.isVirtualKernel);
}
