# Ydopen

面向有道词典笔（当前实机适配：X8 `YDPX8-1 CHN PLUS` / OS 4.61.0 ~ 4.61.2）的开源底层基建与日常桌面/设备工具箱。

> [!IMPORTANT]
> **前置权限声明**：本项目仅提供面向已具备管理权限设备的备份、镜像维护与日常工具箱能力，不包含任何提权或鉴权解锁功能。首次对未初始化的原厂设备执行分区备份或系统部署前，请确保您拥有设备所有权，并**自行通过合法途径取得当前设备的 `adb shell`（`uid=0`）权限**；权限就绪后桌面端会自动识别并接管。

## 核心能力

- **USB 接入、无线隧道与安全刷机**：免鉴权 `adb pull` 前置探路、原厂 ADB root 与 `ydopen-adbd` root 维护通道自动识别、任意范围分区与 `userdata` 备份、原厂母盘纯净派生魔改系统镜像、A/B 闲置槽校验刷写与双槽热备同步；日常工具箱支持经 OpenSSH 本地端口转发隧道与 UDP 局域网自动发现免插线无线连接。
- **日常工作台与悬浮同屏**：设备概览与遥测监控、独立无边框悬浮实机同屏反控、Falcon `.amr` 应用管理与 QuickJS `2020-07-05` 源码快编直推、`/userdisk` 流式文件管理。
- **原厂应用数据管理**：相册（相册 / AI 拍照 / 扫描抓拍）、词本与查词历史（CSV / Markdown / Anki 导出与批量导入）、课堂笔记（逐字稿 / 摘要 / 原始录音与字幕导出）、背单词进度、设备 Wi-Fi / 家长管控与空间清理。
- **系统服务与调试**：OpenSSH 与公钥一键注入、USB ADB（`ydopen-adbd` RSA-2048 公钥认证）常开、自制应用防清退保护、把自己的程序添加为开机自启并自动重启的系统服务、多源设备日志查看器、浅色/深色主题与一键演示隐私脱敏模式（`⌘⇧H` / `Ctrl+Shift+H`）。

## 目录结构

```text
apps/
├── desktop/             # Electron 全栈 TypeScript 桌面应用（主进程后端 + 12 模块 React 工具箱 + 悬浮同屏 + ydopen CLI）
└── device/
    ├── agent/           # 设备端轻量静态 ARMv7 Rust 后台服务（仅监听 127.0.0.1:19461）
    └── miniapp/         # 词典笔端配套 Falcon miniapp（QuickJS 2020-07-05 -> ydopen-miniapp.amr）

toolchains/
├── armv7-musl/          # Rust ARMv7 musl 与静态 mkfs.erofs 交叉编译 Dockerfile
└── quickjs/             # QuickJS 2020-07-05 主机字节码编译工具源码

scripts/
├── dev-env.sh           # 开发环境激活脚本（由 .envrc / direnv 自动加载，设置 YDOPEN_HOME=.dev/home）
├── check-env.mjs        # 开发命令前置检查（防止未设置 YDOPEN_HOME 时误碰 ~/.ydopen）
├── build-device-bins.sh # Docker 交叉编译静态 ARMv7 mkfs.erofs 与 ydopen-agent（含 Linux 集成测试）
└── build-miniapp.ts     # 纯 TypeScript 编译打包词典笔端 ydopen-miniapp.amr

docs/
├── overview.md          # 整条链路速查：系统底座、ADB 连接与协议坑位、开机持久化、文件对照、OTA 风险与网络实测
├── falcon-miniapp.md    # 词典笔端 Falcon / QuickJS 应用开发、原生接口与踩坑速查
├── architecture.md      # 架构与工具箱工作流设计（自动接入、Agent 集权、母盘派生镜像库与桌面模块架构）
├── wireless-ssh-tunnel.md # 局域网无线 OpenSSH 本地端口转发隧道、安全配对与 UDP 发现设计
├── system-services.md   # 服务管理器（内置与自定义服务）与连接授权的设计和实施步骤
├── release.md           # 发布流程、版本号与三端演进维度约定
├── data-versioning.md   # 本机 $YDOPEN_HOME 与设备端持久化数据的兼容与迁移规范
└── TODO.md              # 已知缺口与暂缓的改进
```

## 本地开发与校验

```sh
# 1. 首次进入仓库激活开发环境（装了 direnv 执行一次 direnv allow 即可自动生效；否则手动 source）
source scripts/dev-env.sh

# 2. 构建设备端静态 ARMv7 二进制（需 Docker）与配套 Falcon miniapp（需 clang/cc）
npm run build:assets

# 3. 启动 Electron 桌面端开发模式（状态统一收口在 .dev/home）
npm run dev

# 临时建全新家目录做隔离试验（不碰 .dev/home）
YDOPEN_HOME=.local/try/smoke npm run dev

# 无头 CLI 调用同一套后端
npm run ydopen -- status

# 类型检查 + 单元测试
npm run check
```

## 许可证

本项目采用 [GNU General Public License v3.0 或更新版本（GPL-3.0-or-later）](LICENSE) 开源协议：

```text
Ydopen - Open-source infrastructure and toolbox for Youdao Dictionary Pen
Copyright (C) 2026 INP146

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU General Public License as published by
the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
GNU General Public License for more details.

You should have received a copy of the GNU General Public License
along with this program.  If not, see <https://www.gnu.org/licenses/>.
```

随安装包内置或静态链接的第三方开源组件（`ydopen-adbd`、`mkfs.erofs`、`ydopen-qjs` 等）的来源、修改说明与许可证原文见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
