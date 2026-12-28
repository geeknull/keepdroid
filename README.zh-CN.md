<div align="center">

<img src="assets/keepdroid-logo.svg" width="84" height="84" alt="KeepDroid logo" />

# KeepDroid

**基于 ADB、支持独立字节对账的 Android 全存储备份工具与伴生文件管理器——单一 Rust 核心驱动桌面端与 CLI。**

[![CI](https://github.com/geeknull/keepdroid/actions/workflows/ci.yml/badge.svg)](https://github.com/geeknull/keepdroid/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/geeknull/keepdroid?display_name=tag)](https://github.com/geeknull/keepdroid/releases/latest)
[![Platform](https://img.shields.io/badge/platform-macOS%20(Universal)%20%7C%20Linux%20(exp.)%20%7C%20Windows%20(exp.)-informational)](#安装与构建)
[![License](https://img.shields.io/badge/license-MIT%20OR%20Apache--2.0-blue)](LICENSE-APACHE)
[![Rust](https://img.shields.io/badge/rust-1.85%2B-orange)](Cargo.toml)

[English](README.md) · **简体中文**

[下载安装包（macOS）](https://github.com/geeknull/keepdroid/releases/latest) · [快速上手](#快速上手) · [工作流程](#工作流程) · [常见问题](#常见问题) · [路线图](#路线图)

</div>

---

KeepDroid 是一款开源的 Android 全存储备份工具与伴生文件管理器。同一套共享 Rust 核心库（`keepdroid-core`）同时驱动轻量 **Tauri v2 桌面端**（`KeepDroid`）与零依赖单二进制 **CLI**（`keepdroid`）。

> [!NOTE]
> **平台支持状态**：**macOS（Apple Silicon 与 Intel 通用）** 为一等主力支持平台，提供经过 Developer ID 签名与 Apple 公证的官方安装包；**Linux** 与 **Windows** 当前为实验性支持（可自行源码构建，欢迎反馈问题与提交 PR）。

## 为什么做 KeepDroid

- **绝不暗箱跳过目录**：默认包含 `/storage/emulated/0/Android/data` 与 `Android/obb`，不会像部分现有 ADB 图形工具那样硬编码过滤掉系统录音机等高价值用户数据。
- **尽最大努力透明覆盖**：既支持一键覆盖 `/storage` 下全部用户存储区（主存储 `emulated/0`、双开/多用户 `emulated/999`、外置 SD/USB），也支持从 `/` 根目录出发的尽最大努力全盘扫描与拷贝。遇到任何无权限或读取错误自动绕过不中断，并将路径与原因完整写入审计报告。
- **仅对物理死循环与重复挂载做有记录防护**：自动跳过虚拟内核文件系统（`/proc`、`/sys`、`/dev`、`selinuxfs`、`debugfs` 等），通过 `/proc/self/mountinfo` 对 Android 重复绑定挂载（`/storage/self`、`/mnt/runtime/*`、`/mnt/pass_through/*`、`/mnt/user/*`）去重，遍历绝不跟随符号链接，所有排除项均明文入账。
- **目录流高速拉取与单层错误隔离**：新目录树走 `adb pull -a` 目录级持续流最大化吞吐，仅当某目录因锁死缓存返回非零退出码时降级进入该目录单层隔离可读项。
- **独立字节对账与共享历史账本**：备份完成后独立重扫手机与本机，内置 Unicode NFC 归一化（适配 macOS APFS）、大小写不敏感卷无损冲突映射、主机噪声过滤（`.DS_Store`、`Thumbs.db`）及可选 SHA-256/MD5 校验。CLI 与桌面端共用 `~/.keepdroid/history/<run-id>/`。
- **有线 + 无线 ADB 与国内外友好安装引导**：同时支持 USB 有线和 Android 11+ 无线调试（`pair` / `connect`），支持四级自动探测已有 `adb`，缺失时提供全球官方源（`dl.google.com`）、中国大陆直连通道（`googledownloads.cn` 自动回退腾讯云镜像 `mirrors.cloud.tencent.com`）、HTTP/SOCKS5 代理及本地 ZIP/二进制手动导入。

## 方案对比

| 能力 | MTP 图形工具 | 现有 ADB 图形工具 | `better-adb-sync` | **KeepDroid** |
| --- | --- | --- | --- | --- |
| 非 Root Android 11+ 拷贝 `/sdcard/Android/data` | ⚠️ 不稳定或受限 | ❌ 常被硬编码跳过 | ⚠️ 需手动配置 | ✅ 默认完整包含 |
| `/` 根目录尽最大努力扫描与挂载去重记账 | ❌ 不支持 | ❌ 不支持 | ❌ 不支持 | ✅ 支持 |
| 目录流 `adb pull -a` + 遇错递归隔离 | ❌ 不支持 | ❌ 不支持 | ⚠️ 单文件拉取 | ✅ 支持 |
| 镜像模式安全隔离区（`_keepdroid_removed/`） | ❌ 不支持 | ❌ 不支持 | ❌ 直接删除开关 | ✅ 默认安全隔离 |
| 独立 NFC 归一化 + 可选哈希对账报告 | ❌ 不支持 | ❌ 不支持 | ❌ 不支持 | ✅ 支持 |
| CLI 与桌面端共享持久化历史账本 | ❌ 不支持 | ❌ 不支持 | ❌ 不支持 | ✅ 支持 |
| 伴生手机文件管理（主存储与 `/` 外层浏览） | ⚠️ 部分支持 | ✅ 支持 | ❌ 不支持 | ✅ 支持 |

## 工作流程

```mermaid
flowchart LR
  A["1. 存储发现与扫描（/storage 或 /）"] --> B["2. 目录流拉取 + 遇错隔离"]
  B --> C["3. 独立对账（NFC + 可选哈希）"]
  C --> D["4. 共享审计账本（~/.keepdroid/history/）"]
```

## 安装与构建

### 下载预编译发布包（macOS · 官方签名与 Apple 公证）

前往 [GitHub Releases](https://github.com/geeknull/keepdroid/releases/latest) 直接下载最新版本：

- **桌面端安装包（Universal 通用版，兼容 Apple Silicon 与 Intel）**：`KeepDroid_<version>_universal.dmg` — 打开后拖入“应用程序”即可使用。
- **独立 CLI 二进制**：`keepdroid-<version>-aarch64-apple-darwin.tar.gz`（Apple Silicon）或 `keepdroid-<version>-x86_64-apple-darwin.tar.gz`（Intel）。

使用官方校验文件验证下载完整性：

```sh
shasum -a 256 -c SHA256SUMS.txt
```

### 从源码构建

#### 环境依赖

- Rust 1.85+（含 `cargo`、`rustfmt`、`clippy`）
- Node.js 22+ 与 `pnpm`（用于桌面端）
- Android `adb`（也可直接通过 `keepdroid adb install` 安装）
- *Linux（实验性）*：`libwebkit2gtk-4.1-dev`、`libappindicator3-dev`、`librsvg2-dev`、`patchelf`

#### 构建单二进制 CLI

```sh
cargo build --release -p keepdroid-cli
./target/release/keepdroid --help
```

#### 运行或打包桌面端

```sh
cd apps/desktop
pnpm install
pnpm tauri dev      # 开发模式
pnpm tauri build    # 生产打包
```

## 快速上手

### 1. 在 Android 手机开启 ADB 调试

- **USB 有线（100 GB+ 全量归档推荐）**：打开 **设置 → 关于手机**，连续点击版本号 7 次开启开发者选项，然后在 **开发者选项** 中打开 **USB 调试**，连接电脑后点击“允许”。
- **无线调试（Android 11+）**：开启 **开发者选项 → 无线调试**，使用页面显示的配对地址与 6 位配对码完成连接。

### 2. 使用桌面端（macOS 推荐）

1. 打开 **KeepDroid**（如本机尚未安装 `adb`，点击顶部引导横幅即可一键下载或导入）。
2. 插上 USB 数据线，或点击顶栏 **无线 ADB** 图标配对连接。
3. 选择备份范围（**全部用户数据** 或 **根目录 `/` 全盘**）、本机保存路径及备份模式（**新建归档快照** / **增量追加更新** / **镜像同步**）。
4. 开始备份，实时查看分目录队列与速率，完成后在 **历史记录** 中审阅逐字节对账报告。

### 3. 使用 CLI

1. 检测或引导安装 `adb`：

```sh
keepdroid adb status
keepdroid adb install --channel china   # 中国大陆推荐通道（国际网络可直接运行 keepdroid adb install）
```

2. 查看已连接的有线/无线设备，或发起无线调试配对与连接：

```sh
keepdroid devices
keepdroid devices wireless pair 192.168.1.20:37123 123456
keepdroid devices wireless connect 192.168.1.20:41234
```

3. 扫描全部用户存储区或 `/` 全盘：

```sh
keepdroid scan --scope storage
keepdroid scan --scope root
```

4. 执行新建归档快照、增量追加或安全镜像同步：

```sh
# 新建日期归档快照（默认开启独立快速精确校验）
keepdroid backup --mode snapshot --scope storage --dest ./backups

# 增量追加与断点续传（快速模式：大小 + 2秒时间戳容差；严格模式：哈希比对）
keepdroid backup --mode append --scope storage --dest ./backups/device-YYYY-MM-DD --diff fast
keepdroid backup --mode append --scope storage --dest ./backups/device-YYYY-MM-DD --diff checksum

# 镜像模式复用已有目录（多余本机文件默认移入 _keepdroid_removed/<run-id>/，不静默硬删）
keepdroid backup --mode mirror --scope storage --dest ./backups/device-YYYY-MM-DD
```

5. 独立校验与查看历史审计记录：

```sh
keepdroid verify --local ./backups/device-YYYY-MM-DD --checksum
keepdroid history list
keepdroid history report <run-id>
```

6. 伴生文件管理与 CLI 双语切换：

```sh
keepdroid --lang zh-CN --help
keepdroid files ls /storage/emulated/0
keepdroid files ls /
```

## 备份目录结构

本机备份目录按去掉前导 `/` 的手机路径落盘，保证多存储区与 `/` 顶层目录不发生同名冲突：

```text
<backup-dir>/
├── storage/
│   ├── emulated/0/...
│   ├── emulated/999/...
│   └── <SD-UUID>/...
├── _keepdroid_meta/
│   ├── installed-apps.json
│   ├── case-collisions.json
│   └── apks/
└── _keepdroid_removed/
    └── <run-id>/...
```

持久化运行账本独立存放在 `~/.keepdroid/history/<run-id>/`（含 `manifest.json`、`report.md`、`events.jsonl`），不污染备份数据目录。可通过环境变量 `KEEPDROID_HOME` 重定向存储位置。

## 仓库架构

```text
keepdroid/
├── Cargo.toml
├── crates/
│   ├── keepdroid-core/   # 共享引擎：ADB 后端、挂载去重、规划器、备份、校验、文件管理、应用、历史
│   └── keepdroid-cli/    # 基于 keepdroid-core 的双语单二进制 CLI
└── apps/
    └── desktop/          # 基于 keepdroid-core 的 Tauri v2 + React + TypeScript 薄壳桌面端
```

详细设计见 [DESIGN.md](DESIGN.md)。

## 常见问题

**为什么非 Root 情况下 KeepDroid 可以读取 `/sdcard/Android/data`，而手机上的普通 App 不行？**
Android 11+ 分区存储限制了普通应用跨目录访问 `Android/data`，而 `adb shell` 进程默认持有 `ext_data_rw` 权限，因此可通过 ADB 合法读取。

**为什么 `/data` 或部分相册缓存仍会出现在跳过列表里？**
非 Root 的 ADB 无法访问 `/data/data` 下的应用私有数据库（如微信、WhatsApp、短信、系统便签数据库）以及部分被系统锁定的缓存文件。KeepDroid 会绕过这些路径确保其余数据完整备份，并把所有不可读项逐条记录到报告中。

**macOS APFS 默认大小写不敏感，手机同目录出现 `Photo.jpg` 与 `photo.jpg` 怎么办？**
KeepDroid 会在传输前主动检测本地卷的大小写特性，对冲突文件保留字典序第一项原名，其余项使用确定性短哈希后缀无损落盘并将映射写入 `_keepdroid_meta/case-collisions.json`，校验阶段读取该映射表完成精确核对，避免静默覆盖。

## 路线图

- 桌面端多设备并发传输（按设备序列号隔离锁，详见 [TODO.md](TODO.md)）
- 备份前目标磁盘剩余空间预警与自定义目录排除规则
- macOS Homebrew Cask / Formula 分发支持
- Linux 与 Windows 桌面端一等打包与完整 CI 覆盖

## 参与贡献与安全反馈

- 欢迎提交 Issue 与 PR，开发环境与检查要求详见 [CONTRIBUTING.md](CONTRIBUTING.md)。
- 参与社区交流请遵守 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)。
- 如发现安全漏洞，请勿直接提公开 Issue，参见 [SECURITY.md](SECURITY.md) 进行私密上报。
- 维护者发版与 macOS 签名公证流程见 [RELEASING.md](RELEASING.md)。

## 开源协议

本项目采用 [MIT](LICENSE-MIT) 或 [Apache-2.0](LICENSE-APACHE) 双协议授权，可任选其一使用。除非明确说明，你向 KeepDroid 提交的任何贡献（按 Apache-2.0 协议定义）均按上述双协议授权，不附加额外条款。
