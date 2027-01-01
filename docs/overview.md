# 有道 X8 底层与整条链路速查

适用实机：**有道 X8（`YDPX8-1 CHN PLUS`），OS 4.61.0**。其他型号或固件版本需重新核对二进制指纹、分区表与开机脚本。

## 1. 全景链路

```text
[1. 硬件与底座]  算能 Cvitek CV1813 · 64GB eMMC · Buildroot Linux (ARMv7)
                 A/B 双系统槽位(EROFS 只读) + /userdata 与 /userdisk (ext4 可写) · 无签名锁/无 dm-verity
      │
      ▼
[2. USB ADB root]  设备端具备 ADB root (uid=0) 权限 → 桌面端自动识别并探测分区与 misc 槽位
      │
      ├──▶ [3A. 运行时挂载对照(早期原型弃用)]  可写分区脚本 + mount -o bind 临时覆盖 /etc/shadow 并启动内置 /usr/sbin/sshd
      │
      ├──▶ [3B. 硬持久化(Ydopen 正式路线)]  从原厂母盘派生 EROFS 刷入闲置槽 + misc 试启动（失败自动回退，详见 docs/architecture.md）
      │
      ├──▶ [4. 词典笔界面 App]  JS → 主机 QuickJS(2020-07-05) 编字节码 → .amr 包 → miniapp_cli 安装
      │
      └──▶ [5. 原生后台 & 通信]  ARMv7 静态程序(Rust ydopen-agent) 跑在 /userdisk/ydopen/bin（只读槽 /usr/bin 保底）
               ├── miniapp 通过内置 import('http') 调本机 127.0.0.1:19461
               ├── 有线走 ADB / adb forward（当前正式版 Agent 仅监听回环端口）
               └── 无线走局域网 OpenSSH（桌面端免插线 SSH 隧道接入方案见 docs/wireless-ssh-tunnel.md）
```

---

## 2. 硬件与系统底座（和普通 Linux 服务器的 3 个核心差异）

这台设备**不是 Android**（不能装 APK），而是一台基于 **算能 / 晶视 Cvitek CV1813**（`cvitek,cv181x`，板号 `Y18_CV1813_V0`）的嵌入式 Linux 设备：主核为 ARM Cortex-A53（运行 32 位 ARMv7 hard-float Linux `5.10.4`，glibc `2.33`），带一颗 RISC-V 协处理器小核，存储为 **64 GB eMMC**（`/dev/mmcblk0`）。

从普通 Linux 服务器（如 Ubuntu VPS）的视角来看，它只有 **3 个不同点**：

### 差异 1：硬盘分成“只读系统镜像 + 可写数据盘”
- **系统盘（挂载为 `/`）**：采用 **EROFS** 只读打包镜像格式（类似直接把 `.iso` 镜像挂成 `/`）。防意外断电写坏系统，哪怕是 `root` 也不能直接修改 `/etc/` 或 `/usr/bin/`。
- **数据盘（`/userdata` 约 250 MB、`/userdisk` 约 52 GB）**：标准 `ext4` 可读写分区，重启保留；`/tmp`、`/run`、`/var` 为内存 `tmpfs`，重启清空。
- **修改 `/` 的两种方式**：
  1. **临时贴盖法**：不动只读 `/`，每次开机跑脚本用 `mount -o bind` 拿新文件“盖住” `/etc/shadow` 等目标文件。
  2. **重做镜像法**：把系统分区拷到电脑解包修改，重新 `mkfs.erofs` 打包后再整块写回分区。

### 差异 2：全链路未开数字签名与读盘校验锁
手机等严防设备通常会设两道锁阻止重做系统镜像，经实机逐层核对，**本机两道锁均未开启**：
1. **引导层无签名锁**：独立引导区 `mmcblk0boot0` 中的 Cvitek FIP 头（`CVBL01`）安全配置与公钥区（`0x10..0x90`）全为 `0x00`，未启用芯片级 Secure Boot；引导程序 `U-Boot`（配置明文存于 `ENV` 分区）未编入 RSA 验签逻辑，`boot` 内核镜像尾部仅有普通 `sha256` 完整性哈希，无 `signature` 签名节点。
2. **内核无 `dm-verity` 读盘校验**：内核按启动参数直接裸挂系统分区（如 `root=/dev/mmcblk0p13`）为 `/`，未经过 `dm-verity` 加密哈希树校验。

### 差异 3：A/B 双系统槽位与 `misc` 自动回退防变砖
为支持后台无缝升级，闪存内建有 **A / B 两套对等系统槽位**（出厂镜像一致），由 `U-Boot` 读取 `misc` 分区开头的 `AB0` 账本决定启动哪一槽：
- `misc` 账本记录 A、B 两槽的 **优先级（priority）**、**剩余试启动次数（tries_remaining）** 与 **是否已成功启动（successful_boot）**。
- 若保留当前正常工作的槽位（如 B 槽）一字不改，仅将定制镜像写入闲置的 A 槽并在 `misc` 中设为试启动：A 槽启动成功即可永久固化；万一 A 槽镜像损坏开不了机，试启动次数耗尽后 **`U-Boot` 会自动回退启动完好的原厂 B 槽**。

### eMMC 分区表速查

| 分区设备 | 分区名 | 大小 | 用途 |
| --- | --- | --- | --- |
| `/dev/mmcblk0boot0` | `fip` / `fip_bak` | 1 MB + 1 MB | 一级引导 + `U-Boot`（**严禁随意写入，写坏需进芯片 USB 烧录救砖**） |
| `/dev/mmcblk0p1` ~ `p3` | `2nd` / `PARAM` / `pic` | 2 MB / 64 KB / 4 MB | 次级参数与开机画面 |
| `/dev/mmcblk0p4` | `ENV` | 128 KB | `U-Boot` 明文环境变量（`bootcmd=cvi_update \|\| cvi_uboot_dl \|\| run emmcboot`） |
| `/dev/mmcblk0p5` | `misc` | 4 MB | A/B 槽位选择与试启动计数账本（`\0AB0` 结构） |
| `/dev/mmcblk0p6` | `uboot` | 4 MB | `U-Boot` 分区 |
| `/dev/mmcblk0p7` / `p8` | `trust_a` / `trust_b` | 各 4 MB | A / B 槽底层固件 |
| `/dev/mmcblk0p9` / `p10` | `boot_a` / `boot_b` | 各 16 MB | A / B 槽 FIT 内核与设备树镜像（无签名节点） |
| `/dev/mmcblk0p11` | `recovery` | 64 MB | 独立恢复系统 |
| `/dev/mmcblk0p12` / `p13` | `system_a` / `system_b` | 各 2.5 GB | A / B 槽 EROFS 只读根文件系统（实际镜像约 1.3 GB，无 `dm-verity`） |
| `/dev/mmcblk0p14` | `userdata` | 256 MB | `ext4` 可写系统与配置数据分区 |
| `/dev/mmcblk0p15` | `userdisk` | ~52 GB | `ext4` 可写大容量用户分区 |

---

## 3. USB ADB 连接与协议坑位

对应实现：[apps/desktop/electron/adbClient.ts](../apps/desktop/electron/adbClient.ts)、[apps/desktop/electron/deviceProbe.ts](../apps/desktop/electron/deviceProbe.ts)。

1. **前置权限要求**：
   - 未硬化的原厂设备如需进行全量分区备份与系统初始化刷写，使用前需由用户**自行通过合法途径取得当前 USB 会话的 `adb shell`（`uid=0`）权限**（本项目不内置提权逻辑）。
   - 已完成硬化的设备日常通过 `ydopen-agent`（`127.0.0.1:19461`）通信；若 `ydopen-agent` 临时离线，则自动切入由设备端 `ydopen-adbd`（RSA-2048 公钥认证）提供的 **`ydopen-adbd` root** 维护通道，并与原厂 ADB root 共用同一套底层备份/刷写台逻辑。
2. **macOS 的 `ADB_LIBUSB=1`**：macOS 下 ADB 默认走 Apple 原生 IOKit USB 后端，连词典笔时会崩溃；设置环境变量 `ADB_LIBUSB=1` 切换到 libusb 后端即可稳定连接（纯主机端兼容开关，与设备认证无关）。
3. **免鉴权 `adb pull` 前置只读探路**：`adb pull`（`sync:` 文件拉取协议）无需 `adb shell` root 即可只读读取 `/Version`、`/proc/device-tree/model` 与 `/etc/ydopen-release`，用于在等待 ADB root 期间零副作用识别设备型号、系统版本与硬化状态。
4. **实机旧版 `adbd` 协议坑位（开发必看）**：
   - 不支持 `shell_v2` 协议：`adb exec-out` 直接报 `error: closed`（退出码 255），`adb shell -T` 报 `error: device only supports allocating a pty`；二进制文件与块设备（如 `/dev/mmcblk0boot0`、`/dev/mmcblk0p1..11`）必须走 `adb pull` / `adb push`（`sync:` 协议，纯二进制无换行污染）。
   - 不回传远端命令退出码：`adb shell 'false'` 在主机端退出码依然为 `0`，必须在远端脚本末尾打印退出码标记并在主机端解析。
   - 主机 `stdin` 立即 `EOF` 会触发远端 PTY `SIGHUP`：若以 `stdin=/dev/null` 调用无输出的 `adb shell 'dd ... 2>/dev/null'`，`adbd` 会在命令尚未写完前挂断 PTY 导致产出 0 字节文件；主机侧执行 `adb shell` 时应保持 `stdin` 管道打开直至子进程退出。

---

## 4. 运行时 `bind mount` 软持久化原理备查（已弃用）

> Ydopen 正式版**不使用**以下软持久化方案，不触碰原厂产测钩子 `/userdisk/skip_re/`，也不对只读文件做运行时 `mount -o bind`，而是采用 A/B 闲置槽 EROFS 硬持久化并将可写文件统一收口至 `/userdisk/ydopen/`（详见 [docs/architecture.md](architecture.md)）。

1. **Buildroot 启动顺序**：
   - 系统开机按顺序执行 `/etc/init.d/S*`（原厂镜像中包含产测钩子 `/etc/init.d/S99_run_test_scripts`）。
2. **运行时覆盖与内置 OpenSSH 原理**：
   - 早期原型曾验证过在 `/run/` 生成替换过 root `$6$` SHA-512 哈希的临时文件并通过 `mount -o bind` 覆盖挂载到只读的 `/etc/shadow`。
   - 固件本身内置了 `/usr/sbin/sshd` 和 `/usr/bin/ssh-keygen`（默认未启用），生成主机密钥与 `sshd_config` 后即可拉起 `sshd`，在同一 Wi-Fi 下直接 `ssh root@词典笔IP`。

---

## 5. 两条持久化路线与 OTA 升级策略

设备后台常驻 OTA 守护进程：`/usr/bin/guardian_run /usr/bin/runOtaMgr` → `/usr/bin/ota_mgr`（日志位于 `/userdata/applog/ota.log`，底层刷写工具为 `/usr/bin/update_engine`）。

| 路线 | 原理与特点 | 风险边界 |
| --- | --- | --- |
| **软方案（可写钩子 + `bind mount`，早期验证后弃用）** | 不改系统分区，依赖原厂可写脚本钩子与运行时 `mount -o bind` | **零刷机风险**，删除可写脚本重启即恢复出厂；但官方 OTA 升级切换系统槽后若移除开机钩子即会失效，且运行时依赖 `mount -o bind` |
| **硬方案（Ydopen 正式采用）** | 先备份原厂母盘，再派生 EROFS 直接内置 root/保底 Agent、屏蔽 `runOtaMgr`，刷入**非活动槽**并通过 `misc` 试启动 | 服务跳板真正固化在系统盘 `/` 中，不依赖原厂产测钩子；**红线：绝不修改 `mmcblk0boot0` 与当前活动槽**，靠 `U-Boot` 的 A/B 计数机制保底防砖 |

### 能否做到官方更新后仍保留权限？

- **官方自动静默更新后无法自动保留**：A/B 升级会把全新原厂镜像刷进闲置槽并切换过去，未打入 `S98ydopen-agent` 跳板的新槽启动后不会自动拉起定制后台服务。
- **不建议改共用 `ENV` 分区（如强加 `init=`）**：`ENV` 为 A/B 两槽共用，写错会导致双槽同时无法开机（A/B 回退失效），且大版本更新仍可能覆盖 `ENV` 或 `U-Boot`。
- **可行且稳妥的升级策略（Magisk 思路）**：
  1. 平时屏蔽后台 `ota_mgr`，防止静默升级；
  2. 需要升级官方新版本时，先将新版本固件写入闲置槽（**先不重启**），在当前老槽的 `root` 环境下确认新固件未引入安全启动/烧熔丝，再解包新槽 EROFS 打入 root/SSH 补丁并重刷回新槽，最后重启切换；
  3. 万一新槽启动失败，老槽完好保留可自动回退。

---

## 6. 设备自带 vs 我们写入的文件对照

### 设备自带

| 路径 | 作用 |
| --- | --- |
| `/usr/bin/adbd` | 原厂 ADB 守护进程 |
| `/usr/sbin/sshd`、`/usr/bin/ssh-keygen` | 固件内置 OpenSSH（默认未启用） |
| `/usr/bin/miniapp`、`/usr/bin/miniapp_cli` | Falcon miniapp 运行宿主与管理命令行 |
| `/usr/bin/runOtaMgr`、`/usr/bin/ota_mgr`、`/usr/bin/update_engine` | 原厂 OTA 检查、下载与 A/B 槽刷写服务 |
| `/etc/shadow`、`/etc/passwd` | 原厂账户文件（只读） |
| `/etc/init.d/S99_run_test_scripts` | 原厂预置开机脚本（检查 `/userdisk/skip_re/`，Ydopen 不触碰） |
| `/etc/miniapp/`、`/oem/secondary/etc/miniapp/` | Falcon 框架字节码、预置包与原生 JSAPI |
| `/proc/cpuinfo` | 内核虚拟文件，提供 `CPU Serial` |
| `/userdata/`、`/userdisk/` | 设备原有可写数据分区 |

### Ydopen 正式版写入路径（完整契约见 `docs/architecture.md` 第 4 节）

| 路径 | 用途 | 重启后 |
| --- | --- | --- |
| `/etc/init.d/S98ydopen-agent`、`/usr/bin/ydopen-agent`、`/usr/bin/ydopen-adbd`、`/etc/ydopen-release` | 烘入派生只读系统槽的极简开机跳板、只读保底 Agent、只读保底 `ydopen-adbd` 与配方元数据（及可选 `runOtaMgr.orig`） | 保留（随该系统槽固化） |
| `/userdisk/ydopen/` | 可热更 `bin/ydopen-agent`、服务与 SSH 配置（`config/`）、受管日志（`logs/`）及刷机/装包暂存目录（`stage/`） | 保留 |
| `/userdata/.disable_app_whitelist_clean` | 原厂桌面预留的自制应用防清退豁免标记，由 `appWhitelistGuard` 服务按开关状态创建或移除 | 保留 |
| `/run/ydopen/` | 运行期期望状态（`services-runtime.json`）、PID、保底内存 `sshd_config` 等 | 消失（开机重建） |
| `/userdisk/secondary/miniapp/data/mini_app/pkg/<appid>/` | 调用 `miniapp_cli install` 安装配套或自制 `.amr` 应用时由宿主安装器写入 | 保留（可卸载） |

---

## 7. 原生程序与网络通信实测数据

如果需要在设备上运行独立后台服务，已实机验证以下能力（交叉编译环境见 [toolchains/armv7-musl/Dockerfile](../toolchains/armv7-musl/Dockerfile)）：

- **静态 Rust 二进制实测**（`armv7-unknown-linux-musleabihf`，单线程，连续 200 次新建连接请求）：
  - **纯 HTTP**：二进制约 `392 KB`，峰值 RSS 约 `412 KiB`，单次中位耗时约 `10 ms`，空闲 CPU 增量 `0`。
- **已验证可通的三条路径**：
  1. **设备内（miniapp → 原生进程）**：Falcon 内置 `await import('http')`，可直接请求 `127.0.0.1`（返回 `{body, headers, status}`），不经 shell 或临时文件。
  2. **有线（电脑 → 设备）**：`adb forward tcp:<本地端口> tcp:<设备端口>` 访问设备 `127.0.0.1`。
  3. **无线（电脑 → 设备）**：经设备局域网 OpenSSH 隧道（`AllowTcpForwarding local`）转发访问设备 `127.0.0.1`（详见 [docs/wireless-ssh-tunnel.md](wireless-ssh-tunnel.md)），并已验证局域网 mDNS / DNS-SD 广播（macOS `dns-sd -B` 可直接发现）。
