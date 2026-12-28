<div align="center">

<img src="assets/keepdroid-logo.svg" width="84" height="84" alt="KeepDroid logo" />

# KeepDroid

**面向 macOS 的高速、可独立对账 Android 全存储备份与文件管理工具——基于 ADB 与 Rust。**

[![CI](https://github.com/geeknull/keepdroid/actions/workflows/ci.yml/badge.svg)](https://github.com/geeknull/keepdroid/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/geeknull/keepdroid?display_name=tag)](https://github.com/geeknull/keepdroid/releases/latest)
[![Platform](https://img.shields.io/badge/platform-macOS%20(Universal)%20%7C%20Linux%20(exp.)%20%7C%20Windows%20(exp.)-informational)](#安装与构建)
[![License](https://img.shields.io/badge/license-MIT%20OR%20Apache--2.0-blue)](LICENSE-APACHE)
[![Rust](https://img.shields.io/badge/rust-1.85%2B-orange)](Cargo.toml)

[English](README.md) · **简体中文**

[下载安装包（macOS）](https://github.com/geeknull/keepdroid/releases/latest) · [快速上手](#快速上手) · [方案对比](#方案对比) · [底层技术保障](#底层技术保障) · [常见问题](#常见问题)

</div>

<p align="center">
  <img src="assets/screenshot-workbench-zh.png" width="100%" alt="KeepDroid macOS 双栏工作台界面" />
</p>

<details>
  <summary><strong>查看独立字节对账与历史审计报告界面</strong></summary>
  <br />
  <img src="assets/screenshot-history-zh.png" width="100%" alt="KeepDroid 逐字节校验与审计报告界面" />
</details>

---

## 核心特性

- **真正完整的备份（默认包含 `Android/data`）**：免 Root 完整保留系统录音机、聊天媒体等常被 MTP 或其他 ADB 图形工具静默跳过的关键数据。
- **遇到锁死文件绝不中断**：目录级高速流式拉取跑满 USB 带宽，遇到无权限或被占用的缓存文件自动单层隔离并记入报告。
- **结果可验证、不靠猜**：传输完成后独立重扫手机与电脑（逐字节核对 + 可选 SHA-256 哈希），生成清晰的审计对账单。
- **三种安全备份模式**：支持新建日期归档快照、断点增量补齐，以及将多余旧文件移入 `_keepdroid_removed/` 隔离区的安全镜像同步（绝不静默硬删）。
- **桌面双栏界面 + 单二进制 CLI**：同一套 Rust 核心同时驱动轻量 Tauri v2 桌面端与双语命令行，支持有线/无线 ADB 及国内镜像一键安装 `adb`。

> [!NOTE]
> **平台支持状态**：**macOS（Apple Silicon 与 Intel 通用）** 为一等主力平台，提供 Developer ID 官方签名与 Apple 公证安装包；**Linux** 与 **Windows** 当前为实验性支持（可源码构建，欢迎反馈与 PR）。

## 方案对比

| 能力 | MTP 图形工具 | 其他 ADB 图形工具 | `better-adb-sync` | **KeepDroid** |
| --- | --- | --- | --- | --- |
| 非 Root Android 11+ 拷贝 `/sdcard/Android/data` | ⚠️ 不稳定 | ❌ 常被硬编码跳过 | ⚠️ 需手动配置 | ✅ 默认完整包含 |
| `/` 根目录尽最大努力扫描与挂载去重 | ❌ 不支持 | ❌ 不支持 | ❌ 不支持 | ✅ 支持 |
| 目录流 `adb pull -a` + 遇错自动隔离 | ❌ 不支持 | ❌ 不支持 | ⚠️ 单文件拉取 | ✅ 支持 |
| 镜像模式安全隔离区（`_keepdroid_removed/`） | ❌ 不支持 | ❌ 不支持 | ❌ 直接删除开关 | ✅ 默认安全隔离 |
| 传输后独立字节 + SHA-256 对账报告 | ❌ 不支持 | ❌ 不支持 | ❌ 不支持 | ✅ 支持 |
| CLI 与桌面端共享历史审计账本 | ❌ 不支持 | ❌ 不支持 | ❌ 不支持 | ✅ 支持 |
| 双栏伴生手机文件管理 | ⚠️ 部分支持 | ✅ 支持 | ❌ 不支持 | ✅ 支持 |

## 安装与构建

### 下载预编译发布包（macOS · 官方签名与 Apple 公证）

前往 [GitHub Releases](https://github.com/geeknull/keepdroid/releases/latest) 下载最新版本：

- **桌面端安装包（Universal 通用版，兼容 Apple Silicon 与 Intel）**：`KeepDroid_<version>_universal.dmg` — 打开后拖入“应用程序”即可运行。
- **独立 CLI 二进制**：`keepdroid-<version>-aarch64-apple-darwin.tar.gz`（Apple Silicon）或 `keepdroid-<version>-x86_64-apple-darwin.tar.gz`（Intel）。

```sh
# 可选：验证下载包 SHA-256 校验和
shasum -a 256 -c SHA256SUMS.txt
```

### 从源码构建

<details>
<summary>展开源码编译依赖与命令（macOS / 实验性 Linux 与 Windows）</summary>

- Rust 1.85+（含 `cargo`、`rustfmt`、`clippy`）
- Node.js 22+ 与 `pnpm`（用于桌面端）
- *Linux（实验性）*：`libwebkit2gtk-4.1-dev`、`libappindicator3-dev`、`librsvg2-dev`、`patchelf`

```sh
# 构建独立 CLI
cargo build --release -p keepdroid-cli
./target/release/keepdroid --help

# 运行或打包桌面端
cd apps/desktop
pnpm install
pnpm tauri dev      # 开发模式
pnpm tauri build    # 生产打包
```

</details>

## 快速上手

### 1. 在 Android 手机开启 ADB 调试

- **USB 有线（100 GB+ 全量归档推荐）**：打开 **设置 → 关于手机**，连续点击版本号 7 次开启开发者选项，在 **开发者选项** 中打开 **USB 调试** 并在手机弹窗点击“允许”。
- **无线调试（Android 11+）**：开启 **开发者选项 → 无线调试**，使用屏幕上显示的 IP 端口与 6 位配对码连接。

### 2. 桌面端（macOS 推荐）

1. 打开 **KeepDroid**（若未安装 `adb`，点击顶部引导条即可通过国内加速源一键安装）。
2. 插上 USB 数据线，或点击顶栏 **无线连接** 配对手机。
3. 选择备份范围（**用户数据** 或 **根目录 `/`**）、本机保存目录及模式（**新建归档** / **增量补齐** / **完全同步**）。
4. 点击 **备份**，完成后在 **历史记录** 中查看逐字节对账报告。

### 3. CLI 命令行

```sh
# 1. 检测或一键安装 ADB（中国大陆推荐 --channel china，国际网络可省略该参数）
keepdroid adb status
keepdroid adb install --channel china

# 2. 查看有线/无线设备，或通过 Wi-Fi 配对连接
keepdroid devices
keepdroid devices wireless pair 192.168.1.20:37123 123456
keepdroid devices wireless connect 192.168.1.20:41234

# 3. 扫描用户存储区或 / 全盘
keepdroid scan --scope storage
keepdroid scan --scope root

# 4. 执行新建归档快照、增量补齐或安全镜像同步
keepdroid backup --mode snapshot --scope storage --dest ./backups
keepdroid backup --mode append --scope storage --dest ./backups/device-YYYY-MM-DD --diff fast
keepdroid backup --mode mirror --scope storage --dest ./backups/device-YYYY-MM-DD

# 5. 独立哈希校验与历史审计记录
keepdroid verify --local ./backups/device-YYYY-MM-DD --checksum
keepdroid history list
keepdroid history report <run-id>

# 6. 伴生文件管理与语言切换
keepdroid files ls /storage/emulated/0
keepdroid --lang zh-CN --help
```

## 底层技术保障

```mermaid
flowchart LR
  A["1. 存储发现与扫描（/storage 或 /）"] --> B["2. 目录流拉取 + 遇错隔离"]
  B --> C["3. 独立对账（NFC + 可选哈希）"]
  C --> D["4. 共享审计账本（~/.keepdroid/history/）"]
```

- **死循环与重复挂载防护**：自动过滤虚拟内核文件系统（`/proc`、`/sys`、`/dev`、`selinuxfs`、`debugfs`），基于 `/proc/self/mountinfo` 对 Android 重复绑定挂载（`/storage/self`、`/mnt/runtime/*`、`/mnt/pass_through/*`、`/mnt/user/*`）去重，遍历绝不跟随符号链接，所有排除项明文入账。
- **macOS APFS 文件系统适配**：内置路径 Unicode NFC 归一化、自动过滤主机噪声文件（`.DS_Store`、`Thumbs.db`），并通过 `_keepdroid_meta/case-collisions.json` 无损解决大小写不敏感卷的同名冲突。
- **多用户与外置存储无冲突落盘**：完整覆盖主存储（`emulated/0`）、双开/工作空间（`emulated/999`）与外置 SD/USB（`/storage/<UUID>`）：

```text
<backup-dir>/
├── storage/          # 按手机原始路径结构落盘（emulated/0、emulated/999、<SD-UUID> 等）
├── _keepdroid_meta/  # installed-apps.json、case-collisions.json 及可选 apks/
└── _keepdroid_removed/<run-id>/   # 镜像模式下被安全隔离的本机多余文件
```

运行审计账本（`manifest.json`、`report.md`、`events.jsonl`）独立保存在 `~/.keepdroid/history/<run-id>/`（可通过 `KEEPDROID_HOME` 修改）。完整架构说明（`keepdroid-core`、`keepdroid-cli`、`apps/desktop`）详见 [DESIGN.md](DESIGN.md)。

## 常见问题

**为什么非 Root 情况下 KeepDroid 可以读取 `/sdcard/Android/data`，而手机上的普通 App 不行？**
Android 11+ 分区存储限制了普通应用跨目录访问 `Android/data`，而 `adb shell` 进程默认持有 `ext_data_rw` 权限，因此可通过 ADB 合法读取。

**为什么 `/data` 或部分相册缓存仍会出现在跳过列表里？**
非 Root 的 ADB 无法访问 `/data/data` 下的应用私有数据库（如微信、WhatsApp、短信、系统便签数据库）以及部分被系统锁定的缓存文件。KeepDroid 会绕过这些路径确保其余数据完整备份，并把所有不可读项逐条记录到报告中。

**macOS 默认大小写不敏感，手机同目录出现 `Photo.jpg` 与 `photo.jpg` 怎么办？**
KeepDroid 会在传输前检测目标卷大小写特性，保留第一项原名，其余冲突项加确定性短哈希后缀无损保存，并记录在 `_keepdroid_meta/case-collisions.json` 中供校验阶段精确核对。

## 路线图

- 桌面端多设备并发传输（按设备序列号隔离锁，见 [TODO.md](TODO.md)）
- 备份前目标磁盘剩余空间预警与自定义目录排除规则
- macOS Homebrew Cask / Formula 分发支持
- Linux 与 Windows 桌面端正式打包与完整 CI 覆盖

## 参与贡献与安全反馈

- 欢迎提交 Issue 与 PR，详见 [CONTRIBUTING.md](CONTRIBUTING.md) 与 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)。
- 发现安全漏洞请参见 [SECURITY.md](SECURITY.md) 私密上报。
- 维护者发版与 macOS 签名公证流程见 [RELEASING.md](RELEASING.md)。

## 开源协议

本项目采用 [MIT](LICENSE-MIT) 或 [Apache-2.0](LICENSE-APACHE) 双协议授权，可任选其一使用。除非明确说明，你向 KeepDroid 提交的任何贡献（按 Apache-2.0 协议定义）均按上述双协议授权，不附加额外条款。
