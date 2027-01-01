# 官方固件版本兼容性与变更追踪

本文为 Ydopen 面向有道 X8（`YDPX8-1 CHN PLUS` / `Cvitek CV1813`）的**唯一官方固件版本兼容性与逐版本变更记录**。每当核验新的官方固件版本时，均在此登记安全门禁、系统文件差异、Agent 依赖影响与实机验证状态。

> **相关文档索引**：
> - 原厂 OTA 机制与离线合成/升级工作流设计 → [docs/ota-upgrade.md](ota-upgrade.md)
> - 硬件底座、分区表与 A/B 槽位安全红线 → [docs/overview.md](overview.md)
> - `ModRecipe` 配方边界与三端协同 → [docs/architecture.md](architecture.md)
>
> **记录原则**：仅记录客观版本元数据、只读文件结构差异与兼容性结论；绝不写入真实设备序列号、原厂私有密码哈希、云端签名密钥或官方包下载 URL。

---

## 1. 固件版本兼容性总览矩阵

| OS 版本 | 离线母盘合成 | 安全启动 / FIT 核验 | `ModRecipe` 派生 | `ydopen-adbd` 公钥认证 | Agent / OpenSSH / 同屏 / 防清退 | 实机验证状态 |
| --- | --- | --- | --- | --- | --- | --- |
| **`4.61.0`** | 基线母盘 | 未开 Secure Boot / FIT 无签名 | 支持 | 支持 | 全部正常 | 已实机全功能验证 |
| **`4.61.1`** | 支持（`4.61.0 → 4.61.1`） | 未开 Secure Boot / FIT 无签名 | 支持 | 支持 | 离线审计兼容 | 已离线审计（仅作合成中间版本，未单独实机验证） |
| **`4.61.2`** | 支持（`4.61.1 → 4.61.2`） | 未开 Secure Boot / FIT 无签名 | 支持 | 支持 | 全部正常 | 已实机全功能验证 |

> **关键结论**：
> 1. `4.61.0 → 4.61.1` 包含底层系统与守护进程更新；`4.61.1 → 4.61.2` 仅更新上层应用与账号元数据，**`4.61.1` 与 `4.61.2` 在底层兼容性上完全等价**。
> 2. 已在 `4.61.0` 完成硬化的设备，可通过 Ydopen 离线合成并派生新版魔改镜像刷入闲置槽，硬化后统一使用自研 `ydopen-adbd`（RSA-2048 公钥认证），不依赖原厂 `/usr/bin/adbd` 的版本差异。
> 3. `4.61.1+` 均未开启硬件 Secure Boot（`CVBL01` 安全区全零）且离线升级不触碰共享引导分区，**保留对侧 `4.61.0` 槽位时可随时切槽降级回退**。

---

## 2. 逐版本变更与影响分析

### 2.1 `4.61.0`（初始适配基线）

- **硬件与分区**：`Cvitek Cv1813 for Youdao Y18 V0 version`，标准 A/B 双槽（`boot_a`/`boot_b` + `rootfs_a`/`rootfs_b`）与 `misc` 账本。
- **兼容性**：Ydopen 全套功能（全量母盘备份、`cv1813-x8-gen1` 派生、`ydopen-adbd` 公钥认证、`ydopen-agent`、OpenSSH、同屏操控、miniapp 管理与防清退）的实机基线版本。

---

### 2.2 `4.61.0 → 4.61.1`（底层守护进程与系统脚本更新）

- **升级包特征**：
  - 增量 `ydimg` 包（约 17 MB），`system` 为 `HDIFF19&&crc32` 差分补丁（基线 EROFS `1,303,302,144` → `1,303,461,888` 字节）；
  - 包含新版 `boot.emmc`（4,845,396 字节），FIT 结构有效且无 `signature` / `dm-verity`；
  - `fip.bin` 的 `CVBL01` 安全启动配置与公钥区全为 0；`partition_emmc.xml` 保持标准 A/B 布局不变。
- **守护进程变更**：
  - **`/usr/bin/adbd` 更新（`100,604 → 104,712` 字节）**：硬化后的系统统一由 `ydopen-agent` 拉起独立 `ydopen-adbd`（RSA-2048 公钥认证），不依赖原厂 `/usr/bin/adbd`，因此 OpenSSH、`ydopen-agent`、USB ADB 维护通道与所有桌面端功能均不受影响。
- **无破坏性但值得关注的系统变更**：
  - `/etc/init.d/S01systeminit`：优化了检测到 `/userdata/lost+found` 或 `/userdisk/lost+found` 非空时的处理逻辑——从旧版直接 `rm -rf /userdata/miniapp/*` 改为仅删除预置应用注册表以触发重注册，保留应用数据目录（对用户数据更安全）；
  - `/usr/bin/runWpas`：启动 `wpa_supplicant` 前新增 `--config-check` 语法校验与从 `.bak` / 默认配置自动恢复逻辑；配置文件路径仍为 `/userdata/cfg/wpa_supplicant.conf`，桌面端 Wi-Fi 模块兼容；
  - `/etc/init.d/S99input-event-daemon`：新增其它机型（Y16 / Y19 等）分支，X8（`Y18_CV1813_V0`）路径与 `sitronix_ts_drv.ko` 逻辑未变；
  - `/etc/miniapp/resources/presetpkgs/8080222437664451.amr`（原厂桌面）：包体更新，经核验新版 `indexPage-*.js.bin` 仍保留 `AppWhitelistCleaner` 与 `/userdata/.disable_app_whitelist_clean` 豁免标记检查，`appWhitelistGuard` 继续有效；
  - `/usr/bin/update_engine`（`97,584 → 97,592` 字节）、`/usr/bin/mtp-server`、`/usr/bin/ota_mgr`（`63,436 → 71,660` 字节）、`/usr/bin/ota_download`、部分 `hal-*` 与蓝牙/音频/Wi-Fi 组件有常规更新，路径与调用方式不变。
- **字节级未变的核心锚点**：
  - `/etc/init.d/rcS`、`/etc/init.d/S50launcher`、`/usr/bin/S98usbdevice`
  - `/usr/sbin/sshd`、`/usr/bin/ssh-keygen`
  - `/usr/bin/runOtaMgr`、`/usr/bin/miniapp_cli`、`/usr/bin/hal-screen`
  - `/bin/df`、`/sbin/ip`、`/bin/mount`、`/bin/umount`、`/bin/sh`
  - `/etc/shadow` 格式未变（无 `S98ydopen-*` 命名冲突）。

---

### 2.3 `4.61.1 → 4.61.2`（上层应用小更新）

- **升级包特征**：
  - 增量 `ydimg` 包（约 15 MB），`system` 为 `HDIFF19&&crc32` 差分补丁（EROFS `1,303,461,888` → `1,302,433,792` 字节）；
  - 包含 `boot.emmc`，FIT 安全核验通过；`fip.bin` 安全启动位全零；`partition_emmc.xml` 未变。
- **系统文件差异**：
  - 在 `/etc`、`/usr/bin`、`/usr/sbin`、`/sbin` 目录下，与 `4.61.1` 相比**仅**变更了 `/etc/miniapp/resources/local_packages.json` 与 `/etc/shadow`（以及 `/Version`）；
  - 所有底层二进制（`adbd`、`sshd`、`update_engine`、`ota_mgr`、`mtp-server`、`miniapp_cli`、`hal-screen`、`S98usbdevice` 等）均与 `4.61.1` 字节级一致。
- **兼容性结论**：与 `4.61.1` 完全等价。
- **实机验证**：已从 `4.61.0` 母盘经 `4.61.1` 连续两跳离线合成 `4.61.2` 母盘，派生 `cv1813-x8-gen1` 魔改镜像并刷入真机；启动、Agent、OpenSSH、同屏、防清退与切回 `4.61.0` 槽回滚均正常。

---

## 3. 新版本标准化核验清单

后续收到新的官方固件包（如 `4.61.3`、`4.62.0` 等）时，在刷入真机前按以下四步离线完成审计，并将结论回填至第 1、2 节：

1. **安全门禁审计**：
   - 运行 `npm run ydopen -- ota inspect <pkg.img>`（或在桌面端「系统与备份 → 备份与镜像 → 选中母盘 → 升级母盘」执行核验），确认：
     - 版本链路连续、差分基线长度精确一致；
     - `CVBL01` 安全启动位全零；
     - `boot.emmc` FIT 无 `signature` / `dm-verity`；
     - `partition_emmc.xml` 保留标准 A/B 布局。
2. **隔离目录离线合成**：
   - 使用临时 `YDOPEN_HOME=.local/try/audit-<ver>` 合成新版纯净母盘，不触碰 `.dev/home/backups/`。
3. **只读挂载差异审计（不碰真机）**：
   - 在容器内以 `-o loop,ro` 同时挂载上一版与新版 EROFS，逐项核对：
     - `ModRecipe` 锚点：`/etc/shadow`、`/etc/init.d/rcS`、`/usr/sbin/sshd`、`/usr/bin/ssh-keygen`、`/usr/bin/update_engine`、`/usr/bin/adbd`、`/usr/bin/runOtaMgr` 以及 `supportedStock` 版本上限（`CV1813_X8_GEN1_RECIPE` 当前为 `< 4.62.0`）；
     - `ydopen-agent` 依赖项：`/etc/init.d/S50launcher`、`/usr/bin/S98usbdevice`、`/usr/bin/mtp-server`、`/usr/bin/miniapp_cli`、`/usr/bin/hal-screen`、`/etc/init.d/S01systeminit`、`/etc/init.d/S99input-event-daemon`、`/usr/bin/runWpas`；
     - 原厂桌面 `8080222437664451.amr` 是否仍保留 `.disable_app_whitelist_clean` 豁免标记；
     - `/etc`、`/usr/bin`、`/usr/sbin`、`/sbin` 完整 `diff -rq` 清单。
4. **登记文档与受控实机验证**：
   - 更新本文档矩阵与逐版本明细；
   - 经确认后先刷入闲置槽（保留旧版活动槽作退路），验证启动、Agent、OpenSSH、同屏、防清退与槽位回退。
