# 原厂 OTA 机制与离线平滑升级工作流设计

本文记录基于有道 X8（`YDPX8-1 CHN PLUS`）实机固件调研得到的原厂 OTA 架构与包格式，并定义 Ydopen 面向开源合规与防脆演进的**「官方固件离线核验与平滑升级」**工作流设计方案。

> **状态说明**：离线核验、主机侧 `ydopen-hpatchz` 合成新版原厂母盘、闲置槽 `boot_<inactive>` 受控同步门禁、CLI（`ydopen ota inspect / synthesize`）与桌面端「系统与备份」升级面板均已落地；可选的「设备查版本 + 电脑下载」在线取包只完成了电脑端下载与核验，笔端查版本尚未实现（原厂 `start_dl` 会直接刷写闲置槽，不可用于取包，见第 1.2 节）。各官方版本的实测兼容性矩阵与逐版本文件变更详见 [docs/firmware-compatibility.md](firmware-compatibility.md)，原厂底座与 A/B 槽安全红线详见 [docs/overview.md](overview.md) 与 [docs/architecture.md](architecture.md)。

---

## 1. 原厂 OTA 机制速查

### 1.1 组件分层与启动链

原厂 OTA 由「开机入口脚本 + 常驻控制服务 + 下载刷写器 + `misc` 账本工具」协作完成：

| 路径 | 类型 | 职责 |
| --- | --- | --- |
| `/etc/init.d/S50launcher` | Shell | 开机调用 `guardian_run /usr/bin/runOtaMgr` 拉起常驻守护（Ydopen 通过重命名 `runOtaMgr` 为 `runOtaMgr.orig` 使其静默跳过） |
| `/usr/bin/runOtaMgr` | Shell | 清理旧进程、复制证书与日志配置到 `/var/`，随后前台执行 `/usr/bin/ota_mgr` |
| `/usr/bin/ota_mgr` | ELF | 常驻 OTA 控制器：监听 `ubus`（`yd_ota_mgr.control`），广播状态事件（`yd_ota_mgr.status`），持久化状态到 `/userdata/cfg/ota_shm_data`，空闲时自退 |
| `/usr/bin/ota_download` | ELF | 实际解包与刷写执行器（由 `ota_mgr` 以 `ab_update` 模式拉起），支持分段校验、全量写入与差分补丁应用；由 `start_dl` 自动触发，见第 1.2 节 |
| `/usr/bin/update_engine` | ELF | `misc` 分区 A/B 账本与版本元数据管理（`--misc=display` / `--misc=other` / `--misc=now` 等） |
| `/usr/bin/check_ota_space` / `check_ota_version` | Shell | 下载/解包前的空间与基线版本校验辅助脚本 |
| `/usr/bin/recovery_other_system` | Shell | 用当前活动槽覆写对侧闲置槽的同步脚本（**Ydopen 安全红线永久禁止调用**） |
| `/usr/bin/ota_hal_test` | ELF | 原厂无参数集成测试工具（**会自动连跑 `init → chk_ver → start_dl → start_inst`，严禁直接运行**） |
| `/usr/lib/libydhal_ota.so` / `libyd_img.so` | 共享库 | `ubus` 控制消息封装与 `ydimg` / `rkimg` 固件包头解析 |

另注：`/etc/init.d/S01panel` 在检测到低电量且未插电强制关机前，会执行 `update_engine --misc=now`，防止低电关机误扣试启动次数。

### 1.2 控制面：`start_dl` 会自动刷写，不是「仅下载」

设备内置标准 OpenWrt `/usr/bin/ubus` 与 `ubusd`。控制事件为 `yd_ota_mgr.control`，状态回调为 `yd_ota_mgr.status`，消息体为 JSON，例如 `ubus send yd_ota_mgr.control '{"action":"chk_ver"}'`。以下结论来自 `4.61.0` 的 `ota_mgr`，其中 `init` / `chk_ver`（无更新分支）已实机验证，其余为反汇编静态分析，未在真机触发：

| 动作 | 实际行为 |
| --- | --- |
| `init` | 初始化服务状态，回执 `status: "0"` |
| `chk_ver` | 由 `ota_mgr` 自行携带设备身份向官方服务查询更新，不写分区。有更新时把目标版本、包地址、大小、整包 MD5、分段 MD5 与服务端完整响应写入 `/userdata/cfg/ota_shm_data` |
| `start_dl` | **会刷写闲置槽**：下载满约 10 MB（或下完全部分段）后解出 `/tmp/install.img`，挂载到 `/tmp/install_ota` 并立即执行其中的 `ota_download ab_update`，中间没有确认步骤 |
| `can_dl` / `pause_dl` | 取消 / 暂停下载 |
| `get_dl_prog` / `get_inst_prog` / `get_pkg_status` | 查询下载、安装进度与包状态 |
| `start_inst` | 空操作（分发表中没有对应处理） |

- **`chk_ver` 回执的 `status`**：`2` 有新版本，`0` 无新版本，`-1` 一般错误，`-3` 为 `dmgr_check_version` 返回值小于 `-500` 的错误。无新版本时 `version_name` 为当前版本，`ota_shm_data` 中可能仍留有**上一次**更新的地址，因此只能在本次回执为 `2` 时读取。
- **原厂进程会参与**：实测 `ota_mgr` 上线后会收到其他原厂进程发来的 `get_pkg_status`（发送方未确认，`miniapp`、`SoundPlayer`、`SoundRecord` 均加载了 `libydhal_ota.so`）；有新版本时它们是否会自行发送 `start_dl` 尚未确认，必须按会发送处理。
- **证书校验会降级**：`ota_mgr` 首次 TLS 校验失败后会跳过校验继续连接，因此返回的地址与 MD5 不能视为可信来源。
- **退出行为**：空闲约 5 分钟自动退出；响应 `SIGINT` / `SIGUSR1` / `SIGUSR2` 正常退出。

### 1.3 固件包格式（`ydimg`）与差分刷写原理

1. **封装格式（`ydimg`）**：
   - 偏移 `0x00` 起为 `136` 字节主包头（偏移 `0x04` 处为 4 字节魔数 `YDIH`，包含总长度、目标版本、基线版本与分区目录表偏移）；
   - 分区目录表（魔数 `YDII`，长 `0xf84` 字节）记录若干命名条目，每个条目长 `136` 字节，包含分区名、文件名、包内偏移、数据长度与校验和；
   - 典型条目包括：`package-file`、`bootloader`（`fip.bin`）、`parameter`（`partition_emmc.xml`）、`install`（`install.img`，内含安装工具链）、`boot`（`boot.emmc` FIT 内核镜像）、`system`（`rootfs.img`）、`2nd`（`yoc.bin` 协处理器固件）。
2. **增量差分机制（`HDIFF19` / HDiffPatch）**：
   - 小版本更新中，`system` 条目为 `HDIFF19&&crc32` 差分补丁，体积通常仅数 MB；
   - 实机与原厂母盘对照确认：**差分补丁头部声明的 `oldDataSize` 与该基线版本 EROFS superblock 计算出的精确镜像字节数完全一致**（而非整块 2.5 GB 分区大小）；
   - 原厂在线刷写是以**当前活动槽裸分区**作为基准应用 `hpatchz` 写入对侧闲置槽——这也是魔改后的活动槽无法直接跑原厂差分 OTA 的根本原因，但反过来意味着：**在电脑端用纯净的原厂母盘 `system.erofs` + 差分补丁，可以离线合成出字节级完全一致的新版纯净原厂 `system.erofs`**。

---

## 2. 合规与开源边界

为确保项目在开源合规、隐私保护与工程安全上清晰克制，升级工作流严格遵守以下四条边界：

1. **仓库内零厂商私有凭据与零私有云端协议**
   - 源码中不硬编码、不提取、不实现第三方 FOTA 云端接口域名、产品密钥、签名算法或官方固件下载直链；
   - 不托管、不中转、不二次分发任何官方固件文件；
   - 单元测试全部使用代码动态生成的最小合成 `ydimg` 与 `HDIFF19` 夹具，不引用真机序列号或真实固件片段。
2. **固件来源由用户与设备自身闭环**
   - Ydopen 定位为**「离线固件包核验与安全升级助手」**，桌面端不自行查询更新，也不实现厂商云端协议；
   - 仅支持两类输入：
     - **本地导入 `.img`（核心主干）**：由用户自行准备官方更新包（支持按版本顺序多选连续增量包）；
     - **设备查版本 + 电脑下载（可选，进度见第 4.3 节）**：仅在用户显式触发时，由词典笔自身的 `/usr/bin/ota_mgr` 执行 `init → chk_ver`，桌面端在用户确认后下载**当次返回**的地址。绝不发送 `start_dl`；
   - 包地址只用于当次下载，不写入仓库、日志或 `backup-manifest.json`，也不提供分享或转发入口。
3. **离线核验先行，Fail-Closed 安全拦截**
   - 离线拆包、安全审计与新母盘合成全程仅读写电脑端 `$YDOPEN_HOME`，零设备副作用；
   - 任何格式异常、安全启动位变更、签名引入、分区表变化或版本链断裂，一律在离线阶段直接红灯拦截并给出明确报告，绝不盲猜硬刷。
4. **守死物理变砖红线**
   - 永远拒绝写入双槽共用的引导与参数分区（`mmcblk0boot0/1`、`2nd`、`PARAM`、`ENV`、`uboot`、`recovery`、`trust_a/b`）以及当前正在运行的活动槽（`boot_<active>`、`rootfs_<active>`）；
   - 刷机与切槽重启均需用户显式确认，始终保留完整可回退的稳定活动槽。

---

## 3. 工作流架构与分层防脆设计

将易变的「拿包方式」与稳固的「离线核验 / 合成 / 派生 / 双槽刷机」彻底解耦，复用现有母盘与 `ModRecipe` 模型：

```mermaid
flowchart LR
    subgraph S1["可选拿包层（可降级，不影响主干）"]
        A1["导入本地官方 .img 包<br/>(支持多跳增量链)"]
        A2["设备原厂 ota_mgr 查版本<br/>+ 电脑下载当次地址<br/>(绝不发送 start_dl)"]
    end

    subgraph S2["离线核验与母盘合成主干（纯主机侧）"]
        B1["ydimgParser<br/>流式拆包 + 安全门禁审计"]
        B2["ydopen-hpatchz<br/>基于本地原厂母盘离线合成<br/>新版纯净 system.erofs"]
        B3["落盘为新原厂母盘备份<br/>($YDOPEN_HOME/backups/<新版本>)<br/>原母盘一字不改"]
    end

    subgraph S3["复用现有硬持久化与 A/B 刷机台"]
        C1["ModRecipe 版本与锚点自检<br/>派生新版魔改镜像"]
        C2["刷入当前闲置槽<br/>rootfs_<inactive> (+ 可选 boot_<inactive>)<br/>清缓存物理回读 SHA-256"]
        C3["--misc=other 重启试启动<br/>进桌面自动固化 → 同步备用槽"]
    end

    A1 --> B1
    A2 --> B1
    B1 --> B2 --> B3 --> C1 --> C2 --> C3
```

### 3.1 为什么不脆（容错与降级策略）

- **拿包层与主干彻底解耦**：`ota_mgr` + `ubus` 控制协议未来可能随厂商大版本调整。执行前先探测 `/usr/bin/ota_mgr`、`/usr/bin/ubus` 及 `init` 回执结构；若协议变更则提示用户改用「本地导入 `.img`」入口，绝不阻塞主升级流程。
- **包解析按名称查找、兼容全量与差分**：`ydimgParser` 不硬编码分区条目序号，按条目名动态匹配 `system`/`rootfs`、`boot`、`bootloader`、`parameter`，同时支持全量 EROFS 与 `HDIFF19` 差分补丁。
- **配方版本化与锚点门禁**：合成出的新版纯净母盘必须通过 `ModRecipe` 的硬件/OS 版本范围检查与根文件系统关键锚点自检（`/etc/init.d/rcS`、`/etc/shadow`、`/usr/sbin/sshd`、`/usr/bin/runOtaMgr`、`/usr/bin/update_engine`、`/usr/bin/adbd`）；若未来大版本破坏了现有锚点，通过新增配方分支（如 `cv1813-x8-gen2`）独立适配，绝不破坏既有稳定逻辑。

---

## 4. 模块划分与关键实现细节

### 4.1 主机侧工具链：`ydopen-hpatchz`
- 参照 `toolchains/quickjs/` 的做法，新增 `scripts/build-hpatchz.ts`（并接入 `npm run build:assets`），锁定上游 HDiffPatch 确切源码版本与 SHA-256 校验值；
- 编译零外部依赖的主机侧单文件可执行程序 `ydopen-hpatchz` 落盘至 `apps/desktop/resources/hpatchz/`，打包时随 `extraResources` 分发；
- 离线合成在主机端执行（1.3 GB 镜像仅需数秒），不占用词典笔内存，也不要求合成阶段连接设备。

### 4.2 离线拆包与安全门禁：`apps/desktop/electron/ydimgParser.ts`
- 流式读取 `YDIH` / `YDII` 头部与条目清单，解析 `HDIFF19` 补丁头中的 `oldDataSize` / `newDataSize`；
- `auditOtaPackage` 强制核验五项红线并输出结构化报告：
  1. **版本链连续性**：多包按序校验 `pkg[i].baseVersion === prevVersion`；
  2. **引导安全位**：读取 `fip.bin` 确认 `CVBL01` 魔数且安全配置/公钥区（`0x10..0x90`）全为 `0x00`（未开启 Secure Boot）；
  3. **内核 FIT 验签位**：解析 `boot.emmc` 的 FDT 字符串表，确认不含 `signature` 签名节点，且未引入 `dm-verity`；
  4. **分区表一致性**：检查 `partition_emmc.xml` 中 A/B 分区布局未发生破坏性变化；
  5. **补丁基准匹配**：确认 `HDIFF19.oldDataSize === 源母盘 system.erofs 字节数`。

### 4.3 离线母盘合成与在线取包：`apps/desktop/electron/otaUpgradeService.ts`
- **多跳离线合成**：
  1. 校验源原厂母盘必须为已通过 SHA-256 校验的 `golden-stock`；
  2. 依次调用 `ydopen-hpatchz` 对 `system.erofs` 应用差分补丁（或校验全量载荷），每跳均核对输出文件长度与 EROFS superblock（`magic = 0xe0f5e1e2`、`blocks × blockSize === 文件长度`）；
  3. 结果落盘为一份全新的原厂母盘备份目录（`$YDOPEN_HOME/backups/stock-<targetVersion>-ota-<timestamp>/`），包含纯净新版 `rootfs.erofs`、最新提取的 `boot.emmc`（如有）及完整 `backup-manifest.json`（附 `otaSource` 溯源字段，原母盘一字不改）。
- **在线取包适配（可选，电脑下载已实现，笔端查版本未实现）**：
  - **笔端查版本（`ydopen-agent`）**：
    1. 确认 `ota_mgr` / `ota_download` 均未运行，且 `/tmp/install.img`、`/tmp/install_ota` 不存在，否则中止；
    2. 备份 `/userdata/cfg/ota_shm_data`，并在 tmpfs 中把 `/tmp/install.img` 占为目录、`/tmp/install_ota` 占为普通文件，使其他原厂进程即便发送 `start_dl` 也无法解包、挂载和执行安装器；
    3. 按 `runOtaMgr` 补齐 `/var/` 证书与日志配置，带 `SLOT` 环境变量限时拉起 `ota_mgr`，只发送 `init` 与 `chk_ver`；
    4. 取得结果、超时或出错后停止自己拉起的进程，确认安装器未运行后再还原状态文件并移除占位与临时文件；Agent 重启后也要完成同样的清理；
    5. 只向桌面端返回版本、说明、地址、大小与 MD5；`ota_mgr` 原始日志含产品密钥，不得落盘或回传。
  - **电脑下载（`otaDownloadService.ts`，已实现，待笔端查版本接入后开放 CLI 与界面入口）**：
    1. 更新信息按不可信输入校验：仅接受 HTTPS 公网域名，拒绝登录凭据、IP 与本机地址；`NODE_TLS_REJECT_UNAUTHORIZED=0` 时拒绝下载；
    2. 下载前展示域名、版本和大小，由用户确认；实际域名须与确认的一致，重定向到其他域名或降级到 HTTP 一律中止；
    3. 以 `Range` 断点续传到 `$YDOPEN_HOME/ota-packages/<版本>-<MD5>.img.part`，核对大小、MD5 与包头版本后再改名，不一致则删除；MD5 只证明下载完整，不代表来源可信；
    4. 下载结果与本地导入走同一条 `auditOtaPackageChain` 核验与合成流水线，不设捷径。
  - **已验证**：`4.61.0` 真机 `init → chk_ver` 无更新分支与现场还原；设备留存的旧包地址可从电脑经证书校验直接分段读取（`206`），包头为 `YDIH` / `YDII`。
  - **待验证**：服务端推送新版本时的 `status: "2"` 分支、新地址的有效期，以及 `4.61.1+` 的 `ota_mgr`（二进制已更新）是否行为一致。

### 4.4 闲置槽 `boot` 受控同步：`partitionSafety.ts` + `hardPersistenceService.ts`
- 在 `apps/desktop/electron/partitionSafety.ts` 新增 `assertWritableInactiveBootSlot`：
  - 严禁写入 `boot_<active>` 与所有共用引导区；
  - 仅当活动槽已在 `misc` 固化、目标分区严格为 `boot_<oppositeSlot>`、镜像长度 ≤ 分区大小且通过 FIT 无签名校验时放行；
- 刷入 OTA 合成母盘派生的新版镜像到闲置槽时，支持同步写入 `boot_<inactive>` 并执行 `drop_caches` 物理回读 SHA-256 校验（也可在高级选项中关闭、仅刷 `system`）。

### 4.5 CLI 与桌面端 UI 入口
- **CLI（`apps/desktop/electron/cli.ts`）**：
  - `ydopen ota inspect <pkg1.img> [pkg2.img...]`：离线解析包头、版本链与安全审计报告；
  - `ydopen ota synthesize --base <backupId> <pkg1.img> [pkg2.img...]`：基于指定原厂母盘离线合成新版原厂母盘。
- **桌面端 UI**：收口在现有「系统与备份」模块内，新增「官方固件离线升级」面板（选基线母盘 → 导入本地 `.img`（或可选的在线取包） → 查看安全核验清单 → 一键离线合成新母盘 → 衔接现有派生镜像与闲置槽刷机台）。

---

## 5. 分阶段实施路线

1. **阶段 1（工具链 + 离线解析与门禁）**：`scripts/build-hpatchz.ts`、`ydimgParser.ts` 及合成夹具单测；
2. **阶段 2（离线母盘合成 + CLI）**：`otaUpgradeService.ts`、`desktopBackend.ts`、`cli.ts` 及单测；
3. **阶段 3（闲置槽 `boot` 门禁 + 刷机台联动）**：`partitionSafety.ts`、`hardPersistenceService.ts` 支持受控同步 `boot_<inactive>` 及单测；
4. **阶段 4（在线取包适配 + 桌面端 UI + 文档收口）**：可选的设备查版本与电脑下载、「系统与备份」升级面板、同步更新 `docs/architecture.md` / `docs/data-versioning.md` 并关闭 `docs/TODO.md` 对应项。
