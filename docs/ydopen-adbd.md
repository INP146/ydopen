# 开源独立 `ydopen-adbd` 架构设计

本文记录面向有道 X8（`4.61.1+` 及后续官方固件）的开源静态 ARMv7 `ydopen-adbd` 替代方案设计，用于彻底解除已硬化设备对原厂 `/usr/bin/adbd` 版本差异的依赖。

> **状态说明**：静态 ARMv7 `ydopen-adbd` 构建工具链、纯 C99 RSA-2048 验签、主机 `$YDOPEN_HOME/adb/` 密钥收口、设备端 `usb.rs` 三级回退接管、热更新与只读保底打入、以及桌面端「连接与授权」ADB 公钥管理面板均已落地并在真机 FunctionFS 上验证通过（RSA 授权/拒绝、`adb shell`、`adb forward` 与 10 MiB 往返传输校验通过）；`4.61.1` / `4.61.2` 原厂 `adbd` 变更实测结论见 [docs/firmware-compatibility.md](firmware-compatibility.md)。

---

## 1. 背景与动机

- 在 `4.61.0 → 4.61.1` 等官方固件更新中，原厂更新了 `/usr/bin/adbd` 的实现，依赖原厂 `adbd` 行为的维护通道会随版本演进而产生兼容风险。
- 词典笔的 USB ADB 底层采用标准 Linux ConfigFS + FunctionFS（`/dev/usb-ffs/adb`），与常规嵌入式 Linux / Buildroot 设备一致。
- 与其跟随原厂每次固件更新去追私有 `adbd` 变更，不如在已硬化设备上直接由 `ydopen-agent` 拉起一份**开源、静态编译的 ARMv7 `ydopen-adbd`**，实现：
  1. 跨版本免疫：未来升至 `4.61.2`、`4.62.x` 及更高官方版本，只要内核继续提供 FunctionFS，ADB 能力永久可用；
  2. 更合规、更安全：去掉二进制硬补丁，直接支持标准 Android ADB RSA 公钥认证；
  3. 完整兼容 Google `platform-tools`（`adb shell`、`adb push/pull`、`adb forward`）。

---

## 2. 核心架构决定

### 2.1 为什么采用独立进程，而不是合进 `ydopen-agent`

| 维度 | 独立进程 `ydopen-adbd`（推荐） | 合入 `ydopen-agent`（Rust 内置） |
| --- | --- | --- |
| **协议兼容性** | 复用成熟开源 C 版 `adbd`，FunctionFS、`SYNC` 大文件传输（1.3 GB 镜像）、`adb forward`、PTY 终端行为与官方 `platform-tools` 开箱兼容 | 需自研或引入不成熟实现，大文件吞吐、拔插重连状态机与 PTY 边界坑极多 |
| **故障隔离** | `ydopen-adbd` 仅处理 USB/ADB；若 USB 层阻塞或异常崩溃，`ydopen-agent` 可直接 `kill` 重拉，**不波及 OpenSSH 与 `127.0.0.1:19461` 控制面** | USB fd 阻塞或协议异常可能直接拖垮核心守护进程 |
| **构建与分发** | 同仓静态编译约 200~300 KB，完全复用现有的「只读保底 + `/userdisk` 热更新」机制 | 仅少一个二进制，收益远小于协议与稳定性风险 |

结论：**`ydopen-agent` 继续做唯一大管家，负责 ConfigFS 重配、公钥管理与子进程守护；`ydopen-adbd` 作为独立子进程专注处理 ADB 协议**。

### 2.2 文件布局：只读保底 + `/userdisk` 热更新 + 不覆盖原厂

延续 `ydopen-agent` 的双份策略，**绝不覆盖原厂 `/usr/bin/adbd`**：

1. **只读根分区保底**（随 `ModRecipe` `recipeRev = 1` 写入）：
   - `/usr/bin/ydopen-adbd`（`0755`，静态 ARMv7 ELF）；
   - `/etc/ydopen/adb_keys`（必选，`0644`，拿不到公钥时中止制作；派生魔改镜像时将 `$YDOPEN_HOME/adb/adbkey.pub` 写入一份只读保底，供 `/userdisk` 清空救援使用）。
2. **可写数据分区热更新**：
   - `/userdisk/ydopen/bin/ydopen-adbd`（随桌面端连接时与 `ydopen-agent` 一同按版本热更新，无需重刷系统槽）；
   - `/userdisk/ydopen/config/adb/adb_keys`（运行期可动态增删的已授权主机 RSA 公钥列表）。
3. **启动优先级与回退链**（由 `apps/device/agent/src/usb.rs` 控制）：
   - 优先 `/userdisk/ydopen/bin/ydopen-adbd` → 不存在或不可执行时回退 `/usr/bin/ydopen-adbd` → 极端老配方槽位（`recipeRev = 1` 且 `/userdisk` 被清空）最后兜底原厂 `/usr/bin/adbd`。

---

## 3. 安全模型与认证门禁

必须避免开源 `adbd` 变成“任何陌生电脑插 USB 即拿 root”的裸奔状态：

1. **默认启用标准 ADB RSA 公钥认证（`ADB_AUTH`）且密钥收口至 `$YDOPEN_HOME`**
   - **不要求用户自装 `adb`，不污染 `~/.android/`**：桌面端由 `paths.ts` 派生 `$YDOPEN_HOME/adb/` 目录，并在调起内置 `platform-tools` 时注入 `ANDROID_USER_HOME=$YDOPEN_HOME/adb`（同时备选考虑 `ADB_VENDOR_KEYS` / 独立 `ANDROID_ADB_SERVER_PORT` 以避免与用户本机已有 `5037` 全局 `adb server` 串键），自动生成并持久化桌面端专属的 `$YDOPEN_HOME/adb/adbkey` 与 `adbkey.pub`；
   - `ydopen-adbd` 启动时读取合并公钥列表（`/userdisk/ydopen/config/adb/adb_keys` + 只读保底 `/etc/ydopen/adb_keys`）；桌面端配对或开启 USB ADB 时，自动将 `$YDOPEN_HOME/adb/adbkey.pub` 写入设备公钥列表；
   - **与 SSH 公钥管理保持对称**：SSH 是给用户自己的外部终端用的，因此「连接与授权」提供可选扫描本机 `~/.ssh/*.pub` 一键注入；同理，若用户还想在系统终端用自己另装的外部 `adb` 连词典笔，也可在「连接与授权」提供**可选扫描并导入 `~/.android/adbkey.pub`**（或手动粘贴公钥）到 `/userdisk/ydopen/config/adb/adb_keys`，但不作为 YDOpen 正常运行的前置依赖；
   - 已授权电脑插线即可无缝免密使用 `adb shell` / `adb push` / `adb forward`，未授权电脑会被 `adbd` 拒绝（`unauthorized`）。
2. **与现有 `services.json` 开关的关系**：
   - `usb-adb` 服务控制是否将 ConfigFS 切换为 `mtp_adb` 并拉起 `ydopen-adbd`（始终执行 RSA-2048 公钥认证）；停止时彻底不运行 `ydopen-adbd`，切回纯 `mtp`。
3. **句柄与进程组隔离**：
   - `ydopen-agent` 拉起 `ydopen-adbd` 必须复用 `CommandDaemonExt`（对 `fd >= 3` 设置 `FD_CLOEXEC`），确保 `ydopen-adbd` 绝不继承 `127.0.0.1:19461` 监听套接字，也不受 `ydopen-agent` 热更新重启牵连。

---

## 4. 构建工具链与验证清单

### 4.1 静态交叉编译（`toolchains/armv7-musl/Dockerfile.adbd`）

- 在 `toolchains/armv7-musl/` 新增 `Dockerfile.adbd`，固定上游开源 `android-tools`（Apache-2.0）精简 `adbd` 源码版本号与 SHA-256；
- 使用 musl ARMv7 工具链静态链接（编译后核对 `readelf -l` 无 `INTERP` 段、且为 32-bit ARM ELF）；
- 产出落盘至 `apps/desktop/resources/device-bin/ydopen-adbd`（纳入 `npm run build:device` 与 `electron-builder` 的 `extraResources`）。

### 4.2 分阶段验证步骤

1. **阶段 1（构建与真机临时隔离验证，不刷分区）**：
   - 编译 `ydopen-adbd`，推至当前 `4.61.0` 真机 `/tmp/ydopen-adbd`，临时停掉原厂 `adbd` 并在 `/dev/usb-ffs/adb` 上拉起 `ydopen-adbd`；
   - 实测验证：`adb devices`（含 RSA 公钥授权与未授权拒绝）、`adb shell`（PTY 退出码与交互）、`adb forward`（访问 `127.0.0.1:19461`）、`adb push/pull` 大文件吞吐与 SHA-256、USB 拔插重连。
2. **阶段 2（接入 `ydopen-agent` `usb.rs` 与热更新链路）**：
   - 在 `usb.rs` 实现 `ydopen-adbd` 优先启动、进程识别、公钥列表管理 HTTP 接口与回退逻辑；
   - 在主机侧 `paths.ts` / `adbProvisioner.ts` 将 ADB 密钥收口至 `$YDOPEN_HOME/adb/`，桌面端连接后同步推送 `ydopen-adbd` 至 `/userdisk/ydopen/bin/` 并自动同步 `$YDOPEN_HOME/adb/adbkey.pub`（另在 UI 提供可选导入本机 `~/.android/adbkey.pub`）。
3. **阶段 3（只读保底打入 `ModRecipe`）**：
   - 在 `hardPersistenceService.ts` / `modRecipe.ts` 派生镜像时同步打入 `/usr/bin/ydopen-adbd` 与 `/etc/ydopen/adb_keys`，并补齐单测与 `4.61.2` 实机全链路验收。
