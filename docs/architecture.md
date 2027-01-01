# Ydopen 架构与工具箱工作流设计

本文定义 **Ydopen** 的整体系统架构、统一命名规范、全自动设备接入状态机、三端版本协同策略、Agent 集权设计、备份与母盘派生镜像库模型，以及桌面工具箱的模块边界与安全红线。

---

## 0. 统一命名与路径规范

| 位置 | 约定 |
| --- | --- |
| 项目 / 桌面 App 显示名 | `Ydopen`（Bundle / App ID：`dev.ydopen.desktop`） |
| 统一小写标识（slug） | `ydopen` |
| 电脑端唯一家目录 | `YDOPEN_HOME`（默认 `~/.ydopen`，Electron `userData` 也收口其内，不污染系统 `Application Support`） |
| 开发 / 临时试验家目录 | `.envrc` / `source scripts/dev-env.sh` 自动注入 `YDOPEN_HOME=<repo>/.dev/home`；临时测试用 `YDOPEN_HOME=.local/try/<名字>` |
| 设备端唯一可写目录 | `/userdisk/ydopen/`（`bin/`、`config/`、`logs/`、`stage/`；另按需管理原厂桌面硬编码路径 `/userdata/.disable_app_whitelist_clean`） |
| 设备端内存运行目录 | `/run/ydopen/`（PID、内存保底运行配置与临时文件，重启自动清空） |
| 设备端 Rust 后台服务 | `ydopen-agent`（仅监听 `127.0.0.1:19461`；热更新路径 `/userdisk/ydopen/bin/ydopen-agent`，只读槽保底路径 `/usr/bin/ydopen-agent`） |
| 只读槽唯一自启与标识文件 | `/etc/init.d/S98ydopen-agent`、`/etc/ydopen-release` |
| 词典笔端配套 miniapp | `Ydopen`（打包产物 `ydopen-miniapp.amr`） |

---

## 1. 背景：从「四阶段原型」转向「日常工具箱」

早期四阶段原型（`阶段 1 ADB root 接入 → 阶段 2 分区备份 → 阶段 3 A/B 硬持久化 → 阶段 4 控制台`）完成了底层技术链路的实机闭环验证，但在日常使用与长期维护中暴露出四个结构性问题：

1. **一次性向导占据主界面**：一级导航直接按初始化流水线排列。设备早已硬化后，每次打开软件依然默认落回「ADB root 接入」，75% 的一级菜单在日常使用中无需再点，且大量底层工程术语（`--misc=other`、`P=15 / tries=3`、`YDOPEN_HOME`）裸露在前台。
2. **硬化后缺乏高频实用工具**：“修好了路但没跑车”——底层 `ydopen-agent` 与 OpenSSH 已就绪，但日常真正高频使用的第三方 `.amr` 应用管理、文件传输、亮屏截图、日志查看、SSH 免密公钥注入等工具箱能力尚未展开。
3. **基于活动槽叠补丁存在历史包袱**：早期实现直接拷贝**当前正在运行的活动槽**再打幂等补丁。为了兼容“在已魔改槽上二次刷机或恢复原厂默认状态”，不得不编写复杂的补丁回溯逻辑（如 `.orig` 备份与跨槽提取还原），长期演进容易出现“旧补丁叠新补丁”的脏状态。
4. **只读槽脚本与 Agent 职责割裂**：早期在只读分区同时维护了 `/etc/init.d/S98ydopen-sshd`、`/etc/ydopen/sshd_config.fallback` 与 Rust `ydopen-agent` 内部的 SSH 管理代码（两处重复维护同一套密钥生成、配置校验与回退逻辑），导致调整服务启动细节仍与重刷只读系统槽绑定。

### 核心架构原则

1. **连接层自动感知，主界面以日常工具为中心**：插上 USB 后后台自动完成通道探测、版本匹配与 ADB root / `ydopen-adbd` root 状态分流；日常打开直接进入设备概览与工具面板。
2. **一切魔改皆从「原厂全量备份（黄金母盘）」纯净派生，魔改产物本身也是本地备份镜像**：彻底废除活动槽叠补丁；刷机统一为“从本地镜像库任选一份镜像（任意魔改版或原厂母盘）刷入闲置槽”，并支持不切槽同步覆盖另一侧备用槽。
3. **Agent 全面集权，只读槽退化为极简「引导跳板（Trampoline）」**：既然只读区已内置 `/usr/bin/ydopen-agent` 保底，所有开机服务拉起（含 OpenSSH 与 USB ADB 救援保底）全部收归 `ydopen-agent` 统一接管，最大限度斩断功能迭代与重刷系统分区的绑定。
4. **三端同仓锁步内置 + `/userdisk` 秒级热同步**：桌面端安装包直接内置配套编译的 `ydopen-agent`、`ydopen-miniapp.amr` 与 `mkfs.erofs`（合计 `< 900 KB`），既保证 100% 离线可用、规避国内拉取 GitHub Release 的网络故障，又彻底解除通信接口“只增不删改”的历史兼容枷锁。

---

## 2. USB 接入与设备识别状态机

主机端 `adb` 自动就绪（`$YDOPEN_HOME/tools/`，macOS 自动启用 `ADB_LIBUSB=1`）后，检测到 USB 设备接入即按以下状态机在后台自动识别与分流。对于尚未完成持久化的原厂设备，如需进行底层全量备份与系统刷写，要求用户自行通过合法途径取得设备端原厂 **ADB root（`uid=0`）** 权限，桌面端会自动感知并在权限就绪后立即接管。

```mermaid
flowchart TD
    A["USB 设备接入 (adb state = device)"] --> B["尝试通过 adb forward 请求 127.0.0.1:19461/health"]
    B -- "连通 (Agent 在线)" --> C["agent-online：直接进入工具箱日常工作台"]
    C --> C1["比对运行中 Agent / Miniapp 版本与桌面端内置版本<br/>若版本不一致或运行于 rootfs 保底版 → 提示/一键秒级热更至 /userdisk"]

    B -- "Agent 不可达" --> D["免鉴权 adb pull 探测系统身份<br/>拉取 /Version、/proc/device-tree/model 与 /etc/ydopen-release"]
    D --> E{"检查当前 adb shell id<br/>是否已具备 uid=0 (root)?"}

    E -- "已是 uid=0 (root)" --> F{"是否存在 /etc/ydopen-release?"}
    F -- "已硬化系统 (ydopen-adbd root)" --> G["hardened-agent-offline：进入维护模式并置顶「Agent 异常修复」横幅<br/>支持查看日志、一键热拉起 Agent，并与刷写台共用底层 root 通道"]
    F -- "原厂系统 (原厂 ADB root)" --> H["stock-root-ready：探测分区表、EROFS 超级块与 misc 状态<br/>首页引导前往【系统与备份】先建全量原厂母盘备份再刷入魔改镜像"]

    E -- "非 root" --> I{"硬件型号与 OS 版本是否匹配<br/>当前适配配方（或已有 /etc/ydopen-release）?"}
    I -- "超出适配范围" --> J["unsupported-firmware：进入只读设备信息页<br/>提示当前硬件或系统版本暂未适配"]
    I -- "已适配原厂系统" --> K["stock-needs-root：提示需用户自行通过合法途径获取原厂 ADB root<br/>轻量轮询 + 窗口聚焦自动刷新，检测到 uid=0 后秒切 stock-root-ready"]
    I -- "已硬化但 Agent 与 ydopen-adbd 均离线" --> L["hardened-needs-root：提示等待获取 ADB root 权限<br/>轻量轮询 + 窗口聚焦自动刷新，就绪后自动接管修复"]
```

### 关键细节约定

1. **区分两种 `uid=0` ADB 维护通道，底层业务逻辑完全共用**：
   - **原厂 ADB root（`stock-root-ready`）**：运行原厂系统（无 `/etc/ydopen-release`）且用户已通过合法途径获得 `adb shell` `uid=0(root)` 权限的状态，主要用于首次全量原厂母盘备份与系统初始化刷写。
   - **`ydopen-adbd` root（`hardened-agent-offline`）**：已完成持久化硬化（存在 `/etc/ydopen-release`），但 `ydopen-agent` 临时停止或异常离线时，由设备端自研 `ydopen-adbd`（RSA-2048 公钥认证）直接提供的 `uid=0(root)` 维护通道。
   - **业务逻辑共用**：两者在底层均统一通过同一套 `adb shell`（`uid=0`）权限门禁，**共用全量/自选分区备份、派生镜像打包、A/B 刷写台、槽位固化/回退等全部底层业务代码与界面**，仅在状态徽章与顶部引导横幅中明确区分当前是「原厂 ADB root」还是「`ydopen-adbd` 维护模式」。
2. **等待态轻量自动接管**：当设备处于 `stock-needs-root` 或 `hardened-needs-root` 时，桌面端前台按约 2–3 秒间隔执行轻量状态刷新，并在应用窗口重新获得焦点时立即复检；用户在外部取得 ADB root 权限后切回 Ydopen，界面自动切换至就绪状态，无需手动点击刷新。
3. **免鉴权 `adb pull` 前置探路**：`adb pull`（`sync:` 协议）无需 `adb shell` root 即可只读拉取 `/Version`、`/proc/device-tree/model` 与 `/etc/ydopen-release`，因此在用户尚未获取 ADB root 之前即可零副作用判定硬件型号、系统版本与硬化状态。
4. **不在原厂 `/Version` 文件上直接改版本号字符串**：
   - 原厂词典宿主、在线查词/OCR/发音云端接口以及 Falcon miniapp 的 `meta.otaVersion` 校验可能会读取 `/Version`（如 `Version: 4.61.0`）上报服务端或按纯数字版本号解析；篡改 `/Version` 存在触发云端接口报错或破坏兼容性的风险。
   - **标准做法**：保持 `/Version` 原文一字不改；以只读根目录下的 **`/etc/ydopen-release`** 作为唯一硬化身份标识文件（同样支持免 root `adb pull` 秒读）。在 Ydopen 桌面端与笔端配套 Miniapp 界面中，将两者合并展示为直观的组合状态（例如 `OS 4.61.0 · Ydopen 魔改 (cv1813-x8-gen1 r1)`）。

---

## 3. 三端版本协同、通信契约与分发策略

Ydopen 由三个运行在不同环境的组件构成：**桌面端（`Desktop App`）**、**设备后台（`ydopen-agent`）** 与 **词典笔桌面配套应用（`ydopen-miniapp.amr`）**，辅以同仓锁步构建的设备端镜像打包器 **`mkfs.erofs`**（静态 ARMv7 `erofs-utils`）与主机侧离线辅助工具（QuickJS `2020-07-05` 字节码编译器 **`ydopen-qjs`** 与 HDiffPatch 差分合成器 **`ydopen-hpatchz`**，用于本地离线合成新版原厂母盘，详见 [docs/ota-upgrade.md](ota-upgrade.md)）。

### 3.1 为什么采用「同仓锁步内置」而非「云端 Release 独立拉取」

实测三项设备端产物体积总和不足 **900 KB**（`mkfs.erofs` ~226 KB、`ydopen-agent` ~650 KB、`ydopen-miniapp.amr` ~33 KB），不到 Electron 安装包体积的 1%，且三者同处一个 Monorepo 开发：

- **90% 演进天然耦合**：新增文件管理、截图、日志、应用管理等功能时，均为「Agent 新增/调整接口 + 桌面端新增界面」同步交付。
- **彻底摆脱“只增不删改”协议包袱**：每次桌面端发版均内置当前同仓编译匹配的 `ydopen-agent` 与 `ydopen-miniapp.amr`。一旦某次更新重构或删改了 HTTP 通信字段，新版桌面端连接词典笔时直接用本地内置的新版 `ydopen-agent` 花 **1 秒钟 USB 推送至 `/userdisk/ydopen/bin/ydopen-agent` 热重启替换**，即可瞬间对齐协议，无需长期背负多代历史接口兼容代码。
- **100% 离线可靠**：完全不依赖用户本地网络访问 GitHub Releases，杜绝首次初始化或更新组件时因下载超时卡死，也消除了多组件跨版本排列组合的排障成本。

### 3.2 三个完全独立的变更维度

为避免“桌面端发一个纯 UI 修复 hotfix 就误催用户重刷 1.3 GB 系统分区”，变更维度严格拆为三层：

| 维度 | 标识字段 | 何时递增 / 变更 | 变更后的设备端动作 |
| --- | --- | --- | --- |
| **1. 桌面与运行时组件版本** | 软件版本号（如 `0.2.1`）+ 内部整数 `protocolEpoch` | 桌面端 UI 更新、Agent 业务功能新增/通信协议重构、配套 Miniapp 更新 | **免重刷系统槽**：USB 连接后 1 秒热更新 `/userdisk/ydopen/bin/ydopen-agent` 及覆盖安装配套 `.amr` |
| **2. 只读魔改配方修订号** | `recipeId`（分支 Case）+ `recipeRev`（整数 `1, 2...`） | **仅当只读 `/` 分区内的引导跳板补丁本身发生变化时** `recipeRev` 才 `+1`；桌面端 UI hotfix 或 Agent 业务迭代时**保持不变** | 桌面端温和提示“有新版底层只读配方可用，可按需从原厂母盘生成新魔改镜像并刷入” |
| **3. 本地手动覆盖（逃生口）** | `custom / local-dev` | 本地开发编译调试，或极少数需要单文件紧急投递补丁的场景 | 应用管理页直接拖入任意 `.amr` 安装；系统高级页支持选本地 `ydopen-agent` 文件直接热替换 |

### 3.3 `GET /health` 自报家门结构

`ydopen-agent` 在 `127.0.0.1:19461/health` 返回自身版本、通信协议代数、运行来源与底层只读槽配方信息，供桌面端和笔端 Miniapp 判断同步时机：

```json
{
  "ok": true,
  "service": "ydopen-agent",
  "version": "0.1.0",
  "protocolEpoch": 3,
  "runningFrom": "userdisk",
  "recipeId": "cv1813-x8-gen1",
  "recipeRev": 1,
  "pid": 1234,
  "uptimeSec": 3600
}
```

- 当 `runningFrom === "rootfs-fallback"`（说明 `/userdisk` 曾被清空或热更二进制损坏，当前正由只读槽 `/usr/bin/ydopen-agent` 兜底运行），或 `version` / `protocolEpoch` 与桌面端内置版本不一致时，桌面端立即提示（或一键执行）将内置最新 Agent 同步至 `/userdisk/ydopen/bin/ydopen-agent`。

---

## 4. Agent 全面集权与极简只读配方（Trampoline 化）

### 4.1 核心原则：只读槽不放业务逻辑

既然只读分区已内置 `/usr/bin/ydopen-agent` 作为保底二进制，原本独立放在 `/etc/init.d/S98ydopen-sshd` 与 `/etc/ydopen/sshd_config.fallback` 的 OpenSSH 自启和救援逻辑全部收归 `ydopen-agent` 内部统一接管。

收口后，**魔改配方（`ModRecipe`，当前 `cv1813-x8-gen1` `recipeRev = 1`）对只读根文件系统 `/` 的修改压缩到极致（7 项必选）**：

1. **`/etc/shadow`**：写入主机侧计算的 glibc SHA-512（`$6$`）`root` 密码哈希（`0600`）；
2. **`/usr/bin/runOtaMgr` → `/usr/bin/runOtaMgr.orig`**：重命名屏蔽原厂后台静默 OTA（使 `S50launcher` 直接跳过 `guardian_run`，零残留进程）；
3. **`/usr/bin/recovery_other_system` → 空桩（原脚本保留为 `.orig`）**：阻止跨槽首次启动后原厂 `update_engine` 在后台静默用当前活动槽覆写对侧保底槽（返回 `0` 避免原厂重试，保留原脚本于 `/usr/bin/recovery_other_system.orig`）；
4. **`/usr/bin/ydopen-agent` + `/etc/init.d/S98ydopen-agent`**：内置只读保底版 Agent（`0755`）与唯一开机自启跳板脚本（`0755`）；
5. **`/usr/bin/ydopen-adbd`**：内置只读保底版开源静态 ARMv7 `ydopen-adbd`（`0755`，不覆盖原厂 `/usr/bin/adbd`，详见 [docs/ydopen-adbd.md](ydopen-adbd.md)）；
6. **`/etc/ydopen-release`**：静态魔改元数据文件（`0644`，记录母盘 `osVersion`、`baseBackupId`、`recipeId`、`recipeRev`、`bakedAgentVersion`、`builtAt`）；
7. **`/etc/ydopen/adb_keys`**：将主机 `$YDOPEN_HOME/adb/adbkey.pub` 写入只读保底 ADB 公钥（`0644`），供 `/userdisk` 清空时救援认证；拿不到有效公钥时中止制作。

除此之外，OpenSSH 配置生成、主机密钥管理、保底 `sshd_config`、USB ADB 开机常开、`ydopen-adbd` 与 RSA-2048 公钥认证调度等一切可演进逻辑**全部在 `ydopen-agent`（Rust）内实现**。一旦双槽刷入 `recipeRev = 1` 跳板，后续几乎所有功能升级均无需重刷只读系统槽。

### 4.2 母系统版本框定机制（`supportedStock`）

每个 `ModRecipe` 显式声明其兼容的原厂母盘范围，并在制作镜像时做双重校验：

1. **型号与版本号范围匹配**：例如 `recipeId = "cv1813-x8-gen1"` 框定指定 `hardwareModels`（如 `cvitek,cv181x` / X8 系列）及已验证的原厂 `osVersion` 范围（如 `4.60.x ~ 4.61.x`）。
2. **母盘文件结构锚点自检**：挂载原厂母盘 `system.erofs` 后，自动检查关键系统锚点是否完好（`/etc/init.d/rcS`、`/etc/shadow`、`/usr/sbin/sshd`、`/usr/bin/ssh-keygen`、`/usr/bin/runOtaMgr`、`/usr/bin/update_engine` 等）。
   - 若原厂发布小幅更新，确认锚点兼容后直接扩大该配方的版本范围（或增加轻量条件兼容）；
   - 若原厂大版本更改了 init 机制或核心目录布局，则新增独立配方分支（如 `cv1813-x8-gen2`），绝不破坏已稳定运行的旧配方代码。

### 4.3 集权后的两条救援与稳定性硬约束

1. **`S98ydopen-agent` 秒崩自动回退只读保底版**
   - 不能仅靠 `ydopen-agent --version` 判断二进制可用（参数解析成功不代表主服务不会在启动瞬间崩溃）。
   - `S98ydopen-agent` 启动 `/userdisk/ydopen/bin/ydopen-agent` 后，等待约 1～2 秒复核守护进程存活；若 `/userdisk` 未挂载、二进制缺失、校验失败或启动后秒退，**立即自动回退拉起只读区的 `/usr/bin/ydopen-agent`**。
2. **Agent 首次启动双通道救援保底 + 运行期期望态持续对账守护 + `sshd` 句柄隔离**
   - OpenSSH、USB ADB（`ydopen-adbd` 公钥认证）与自制 miniapp 防清退保护（`app-guard`，维护原厂桌面豁免标记 `/userdata/.disable_app_whitelist_clean`）三项系统服务以 `/userdisk/ydopen/config/services.json`（持久化系统服务 `enabled`）与 `/run/ydopen/services-runtime.json`（当前运行开关 `active`）为唯一事实来源，开机自启与当前运行互不影响（语义见 [docs/system-services.md](system-services.md) 第 3.4 节）。
   - `ydopen-agent` 的守护子进程在开机首次启动（`first_start == true`）且**尚未绑定 `127.0.0.1:19461` 监听套接字之前**立即完成首次对账：若 `/userdisk` 异常不可读，默认强制开启 USB ADB 与内存保底 OpenSSH（将内置 `sshd_config` 与主机密钥写入 `/run/ydopen/` 拉起 `/usr/sbin/sshd`）；随后后台每 `2s` 持续对账（原生操作 ConfigFS 重配 USB Gadget，并在 `sshd` 被原厂 `sshd_service` 的 `killall sshd` 误杀时自动自愈拉起）。
   - **句柄与进程组隔离**：确保 `/usr/sbin/sshd` 与 `adbd` 独立后台守护运行且不继承 `19461` 监听 FD（`CLOEXEC`）。日常通过桌面端热更新重启 `ydopen-agent` 时，**已建立的无线 SSH 会话不会断开，也不会阻塞新 Agent 重新绑定 `19461` 端口**。

---

## 5. 统一「备份与镜像中心」工作流

将“分区备份”、“制作魔改系统”与“A/B 槽刷机”收敛为一套完全自洽的本地快照与镜像库模型。

```mermaid
flowchart LR
    DEV["词典笔实机分区"] -- "任意时刻创建备份<br/>(首次初始化强制全量)" --> STOCK["原厂全量母盘备份<br/>(Golden Stock Backup)"]
    DEV -- "日常自选范围备份<br/>(含 userdata.tar.gz)" --> DAILY["日常分区 / 数据备份"]

    STOCK -- "选定母盘 + 当前 ModRecipe<br/>(借设备内核打包后拉回电脑落盘)" --> MOD1["魔改系统镜像 #1<br/>(例如 r1 · 默认配置)"]
    STOCK -- "配方修订或更换密码配置<br/>(始终从纯净母盘重新派生)" --> MOD2["魔改系统镜像 #2<br/>(例如 r2 · 新配置)"]

    STOCK -. "选择刷回原厂" .-> FLASH["刷入设备当前闲置槽<br/>(dd + 清缓存物理回读 SHA-256)"]
    MOD1 -. "选择刷入" .-> FLASH
    MOD2 -. "选择刷入" .-> FLASH

    FLASH --> MODE{"用户选择刷后动作"}
    MODE -- "刷入并切换系统" --> REBOOT["update_engine --misc=other 重启<br/>进原厂桌面自动 --misc=now 固化"]
    MODE -- "仅同步至备用槽 (热备双保险)" --> STAY["不切槽、不重启<br/>对侧槽原地成为 1:1 热备兜底槽"]
```

### 5.1 任意时间自选备份（含 `userdata`）与首次初始化强制门禁

1. **随时可建备份（支持自由勾选范围）**：
   - **引导与前置关键分区（12 个，约 120 MB）**：`mmcblk0boot0`、`2nd`、`PARAM`、`pic`、`ENV`、`misc`、`uboot`、`trust_a`、`trust_b`、`boot_a`、`boot_b`、`recovery`（裸块精确拉取 + 设备端与主机端双侧 SHA-256 校验）；
   - **系统槽镜像（约 1.21 GiB）**：可勾选当前活动系统槽（或对侧闲置槽），读取 EROFS superblock 有效长度（`blocks × 4096`）精确导出；
   - **用户数据分区（`userdata`，256 MB `ext4`）**：由于开机状态下 `/userdata` 处于实时读写挂载，标准勾选采用 **`sync` 后保留完整 Linux 属主/权限的 `userdata.tar.gz` 文件级快照**（附 SHA-256，体积小且支持安全在线还原），高级选项可额外提供 `fsfreeze` 冻结后的裸块镜像导出；
   - *注：52 GB `/userdisk` 用户大盘不纳入系统分区备份勾选，由工具箱「文件管理」按目录按需导入导出。*
2. **首次初始化强制全量备份门禁**：
   - 对真原厂设备执行首次魔改制作或刷机前，本地库中**必须**存在至少一份与该设备匹配且通过 SHA-256 校验的**原厂全量备份**（包含全部 12 个前置分区 + 未魔改的原厂 `system.erofs`，默认推荐同时勾上 `userdata`）。该备份被标记为受保护的**「原厂母盘（Golden Stock）」**，防止误删。

### 5.2 从原厂母盘纯净派生「魔改系统镜像」

一切魔改系统镜像**严禁从已魔改的活动槽二次拷贝制作**，一律以本地「原厂母盘」中的纯净 `system.erofs` 为唯一输入：

1. 用户在桌面端选择一份「原厂母盘」，填写配置（如 `root` 密码、镜像备注标签）；
2. 为在 macOS / Windows 上 100% 保留 Linux `uid=0`、权限位与软链接语义，桌面端将母盘 `system.erofs` 与内置 `mkfs.erofs`、`ydopen-agent` 推送至已连接词典笔的 `/userdisk/ydopen/stage/` 临时工作区；
3. 在设备端 `mount -t erofs -o loop,ro` 挂载母盘 → 拷贝并执行母盘锚点自检 → 打入当前 `ModRecipe` 极简补丁 → 执行 `mkfs.erofs` 打包并做回环挂载与 `--version` 自检；
4. **拉回电脑本地镜像库永久落盘**：将生成好的新 `.erofs` 镜像拉回电脑 `$YDOPEN_HOME/images/<image-id>/system.erofs`（随即清理设备 `/userdisk/ydopen/stage/`），写入 `image-manifest.json`（记录母盘 ID、原厂 `osVersion`、`recipeId`、`recipeRev`、内置保底 `bakedAgentVersion`、生成的桌面端版本 `createdByDesktopVersion`、创建时间与 SHA-256）。
5. **一次制作，多次直刷**：镜像落盘后即为独立可复用的“魔改系统备份包”——无论是刷入当前闲置槽，还是稍后同步覆盖另一侧备用槽，均直接推送该现成 `.erofs` 刷写，**无需再次解包打包**。

### 5.3 自由选包刷机、自动固化与双槽热备覆盖

1. **安全红线门禁（代码层硬约束）**：
   - 永远拒绝写入 `mmcblk0boot0/1`、`2nd`、`PARAM`、`ENV`、`uboot`、`recovery` 等引导分区，永远拒绝写入**当前正在运行的活动系统槽**；
   - 写入对侧闲置槽前，强制校验当前活动槽已在 `misc` 中处于已固化稳定状态（防止在尚未确认的试启动槽上覆写唯一回退槽）；
   - 绝不调用 `recovery_other_system` 或 `update_engine --misc=check`；
   - 每次 `dd` 写完闲置槽后，强制 `echo 3 >/proc/sys/vm/drop_caches` 清空页缓存并从物理块设备回读全量字节核对 SHA-256。
2. **切槽重启与自动固化（免人工点击 `--misc=now`）**：
   - 当用户选择「刷入闲置槽并切换过去」时，校验通过后下发 `update_engine --misc=other` 并触发重启；
   - 实机验证确认：有道原厂主程序在开机动画结束进入桌面（`close_logo`）时会自动执行 `/usr/bin/update_engine --misc=now` 完成 `misc` 账本固化（若内核或主界面损坏未能进桌面，U-Boot 扣满 3 次试启动后自动回退原稳定槽）；
   - 词典笔重启重连后，桌面端检测到**「槽位已切换 + `misc` 已自动固化 + `ydopen-agent` 在线」**即自动完成验收；主界面移除无需人工干预的 `--misc=now` 按钮，并彻底移除会触发原厂 `recovery_other_system` 后台静默覆写槽位的 `--misc=clear` 按钮。
3. **双槽热备同步（首次初始化强烈推荐，刷完不切槽）**：
   - 首次切入魔改槽自动验收通过后，界面醒目引导用户执行**「将本次镜像同步覆盖至另一侧备用槽」**（日常也可随时手动选择任意已验证镜像刷入备用槽并选“仅写入备用槽，不切换”）；
   - 桌面端直接将本地现成的同一份 `.erofs` 镜像写入对侧闲置槽并完成物理回读 SHA-256 校验，**完成后不执行 `--misc=other`、不切槽、不重启**；
   - 至此 A/B 双槽均拥有一致的禁 OTA、已知密码与保底 Agent 环境——即便日后某一槽意外回退，回退槽也是安全可控的硬化槽，彻底杜绝回退至原厂槽后被联网自动 OTA 覆盖的风险；而需要恢复出厂时，随时从镜像库选择「原厂母盘」刷入即可。

---

## 6. 桌面端「工具箱」信息架构与模块设计

彻底废弃左侧 `阶段 1 ~ 阶段 4` 线性向导，改为面向高频日常使用的工具箱导航：

### 6.1 全局顶栏（Topbar）
- 顶部右侧操作区集中承载：按需出现的同步提示胶囊（`Agent 秒级热更`、`配套应用可升级`、`同步备用槽`；当前页面已经显示的提示不再重复）、当前设备标识（USB 单设备展示型号与序列号，多设备下拉切换，无线态展示局域网 IP 与「断开无线」快捷按钮）、实时连接状态徽章（`Agent 在线` / `无线在线` / `ADB root 模式` / `ydopen-adbd 维护模式` / `等待 ADB root` / `未连接` 等）、**一键演示脱敏模式开关（`⌘⇧H` / `Ctrl+Shift+H`，隐藏序列号、IP、Wi-Fi、SSH 公钥/指纹、路径用户名并模糊相册图片）**、**外观主题切换按钮（跟随系统 / 浅色 / 深色，同步 Electron `nativeTheme`）**，以及手动刷新按钮。（开发态 `$YDOPEN_HOME` 路径管理收口在「设置」页。）

### 6.2 左侧三大分组与 13 个一级功能模块

| 分组 | 模块导航 | 核心功能与界面职责 |
| --- | --- | --- |
| **日常工作台** | **1. 设备概览**<br/>*(首页 Dashboard)* | • **实机状态与极简单色遥测**：硬件型号、固件版本（附硬化配方标签）、CPU / 内存 / 负载 / `/userdisk` 遥测条与拟真机身展示台。<br/>• **状态卡片网格**：A/B 系统槽、系统服务、笔端应用、备份与镜像、网络与授权、运行环境六张独立卡片（按各自数据形态排版，宽屏三列、中屏两列、窄屏单列；未连接时只保留后三张，数据判定在 `src/modules/overview/panels.ts`），支持直接复制 IP / 主机指纹和在笔端打开应用，点击卡片标题进入对应模块管理。<br/>• **快捷动作栏**：一键打开独立悬浮实机模拟器、一键亮屏截图、一键拉起本机终端 SSH 或复制命令、在笔端唤醒 Ydopen、重启设备。<br/>• **无线连接与条件引导**：未插 USB 时展示已配对无线设备卡片（支持 UDP 局域网自动发现与手填 IP 一键建隧道，配对管理在「连接与授权」，详见 [docs/wireless-ssh-tunnel.md](wireless-ssh-tunnel.md)）；页面顶部一次只显示一条提示，按紧要程度取舍（`src/modules/overview/notice.ts`）：连接与权限问题、修复或更新 Agent、原厂设备初始化（与「系统与备份」共用 `nextStep.ts` 的判定和文案）、可关闭的同步备用槽提示。 |
| | **2. 应用管理**<br/>*(Falcon Miniapp)* | • **内置配套面板状态栏**：顶部紧凑展示 `Ydopen` 笔端面板安装与版本状态，按是否最新自动排布「升级 / 安装 / 亮屏启动 / 重装 / 卸载」主次。<br/>• **已安装应用工作台**：全高布局、仅表格区内部滚动（表头吸顶），按「配套 → 自装 → 系统预置」排序并支持名称 / App ID 实时搜索与一键复制；通过 `ydopen-appicon://` 协议读取并缓存笔端各应用真实桌面图标；全卡支持拖入本地 `.amr` 浮现接收蒙层安装，或点选本地文件推送。<br/>• **开发者快编直推（弹层）**：通过工具栏「开发者快编」唤起独立弹层，选择本地 miniapp 源码目录 → 调用内置 QuickJS `2020-07-05` 编译字节码并往返校验打包 `.amr` → 推送安装并亮屏预览或离线导出。 |
| | **3. 文件管理**<br/>*(传书与资料)* | • 浏览 `/userdisk`（及高级模式下完整文件系统只读 / 数据分区可写浏览），支持表头排序、单击/多选（`⌘/Shift`、全选与批量导出/压缩/删除）、双击进入目录或打开文本、键盘快捷键（`↑/↓`、`Enter`、`Backspace`/`⌘↑`、`F2`、`Delete`）、行与空白处右键及 `···` 菜单（新建目录/文本文件、复制路径、重命名、递归 `chmod`、`.tar.gz` 压缩与防穿越解压、删除），以及全卡拖拽流式上传。<br/>• **在线文本查看与编辑**：支持常见配置、日志、脚本与代码文件（`≤ 512 KiB`，自动拦截二进制）直接打开 CodeMirror 6 弹层浏览或修改保存（只读分区自动锁定只读预览，支持语法高亮、行号、`⌘F` 查找与 `⌘S` 保存）。 |
| **底层与系统** | **4. 系统服务**<br/>*(Agent 守护服务)* | • 统一服务列表：状态、PID、运行时长、最近错误，以及开机自启、启动、停止、重启。内置 OpenSSH、USB ADB（`ydopen-adbd`）与自制应用防清退三项。<br/>• 自定义服务：添加、编辑、删除与日志查看，以及开机保护触发后的提示与恢复。设计与进度见 [docs/system-services.md](system-services.md)。 |
| | **5. 连接与授权**<br/>*(谁能连上这支笔)* | • **无线配对**：为当前 USB 设备配对或刷新配对，查看与移除本机保存的配对记录。<br/>• **SSH 登录公钥**：扫描本机 `~/.ssh/*.pub` 一键注入或粘贴管理 `authorized_keys`，显示主机指纹与登录命令。<br/>• **ADB 授权公钥**：管理 `ydopen-adbd` 的 RSA-2048 授权公钥。 |
| | **6. 系统与备份**<br/>*(刷机 / 镜像库)* | • **状态区**：A/B 两槽现状，加一条随状态变化的下一步提示（建母盘 / 制作镜像 / 刷写 / 同步备用槽等，判定在 `src/modules/system/nextStep.ts`）。<br/>• **刷写备用槽**：显示当前待刷写镜像（魔改版或原厂母盘，只通过弹层更换；没有派生镜像时不自动选中母盘），提供「写入后切换并重启」与「只写入备用槽」两种模式；刷入经离线升级合成的镜像时，经安全门禁同步更新闲置槽 `boot_<inactive>`。<br/>• **「备份与镜像」**：从状态区右下角的「管理备份与镜像」「新建备份」进入弹层；刷写区更换镜像也用同一个弹层。左侧列表把派生镜像挂在对应原厂母盘下，日常备份与已下载的官方更新包（含未下完的）各自单列；右侧为详情、校验、打开目录与删除。新建备份、制作镜像、升级母盘在同一弹层内切换视图，不叠加表单弹层。升级母盘按「选包 → 核验 → 合成」分步，支持导入本地官方 `.img` 或由词典笔查询后下载，不改写旧母盘（详见 [docs/ota-upgrade.md](ota-upgrade.md)）。<br/>• **长任务**：备份、制作、刷写、下载与合成的进度和结果由 `App` 持有（`useSystemJob.ts`），关闭弹层或切换模块后仍保留。<br/>• **维护（折叠）**：`misc` 启动记录、替换 `ydopen-agent`、手动切槽重启。 |
| | **7. 设置**<br/>*(偏好与环境)* | • 外观主题（跟随系统 / 浅色 / 深色）、默认备份与镜像库存储目录、自定义外部 ADB 路径、`$YDOPEN_HOME` 本地数据目录一键在 Finder/资源管理器中打开、桌面端与内置组件版本信息。 |
| | **8. 设备日志**<br/>*(多源日志查看)* | • 在线分源查看、关键字筛选、词法高亮、导出及清空（仅限受管日志）`/userdisk/ydopen/logs/ydopen-agent.log`、`sshd.log`，以及只读浏览 `/userdata/applog/DictPen_*.log` 与 `ota.log`。 |
| **原厂应用** | **9. 相册** | • 递归扫描词典笔相册、AI 拍照与扫描抓拍三类图库，经主进程 `ydopen-photo://` 自定义协议与本地磁盘缓存加载，支持按拍摄时间查看、批量导出与防重名导入（演示脱敏模式下自动模糊）。 |
| | **10. 词本与历史** | • 基于 `node:sqlite` 解析词典笔生词本与查词历史，支持筛选查看、CSV / Markdown / Anki 多格式导出，以及文本批量解析与 SQLite 原子事务导入。 |
| | **11. 课堂笔记** | • 解析 `classnote.db` 的时间轴逐字稿、AI 摘要、重点打点与原始录音，经 `ydopen-audio://` 协议在线试听（支持本地/云端录音缓存），并支持导出 Markdown / TXT / SRT 字幕。 |
| | **12. 背单词** | • 解析 `reciter.db`，展示在学词书进度、单词掌握状态分布与每日打卡统计，支持词表导出。 |
| | **13. 设备配置** | • 读取并管理设备端 Wi-Fi 配置（`wpa_supplicant.conf`）、家长管控场景开关（`parentcontrol.db`）与白名单缓存空间清理。 |

### 6.3 独立悬浮实机模拟器与实时同屏链路

实时同屏反控以**独立透明无边框悬浮窗口**（`SimulatorApp.tsx` + `YoudaoX8DeviceFrame.tsx`）运行，从主界面「设备概览」等入口唤起，支持窗口置顶、8 方向等比缩放、鼠标左键点击/拖动多点触控注入、Home 与亮息屏实体按键以及单次亮屏截图（复制/保存 PNG）。

- **设备端快车道与协议**：`ydopen-agent` 启用 4 线程 `tiny_http` 路由分发，将 `/debug/screen/stream`（独立推流线程）、`/debug/screen/input`（低延迟 `evdev` 注入）与 `/health` 置于无锁快车道，避免被 `ADMIN_ROUTE_LOCK` 串行化的管理/子进程路由阻塞。
- **自适应预览与背压**：实时同屏通过 `YDS2` 传输 LZ4 压缩的增量矩形。桌面请求 `?quality=adaptive` 时，大范围运动改发物理方向的 140×468 BGRA 全屏预览（flags 位 2，包头仍为逻辑全屏尺寸），主进程仅解压并按预览原尺寸通过 IPC 传递，渲染进程复用画布缓冲区（`shared/screenPreview.ts`）旋正并放大；运动结束后遇到局部变化或静止约 80 ms 即补发原分辨率关键帧，再恢复精确差分。普通请求及独立截图不降采样。桌面主进程（`electron/screenDelivery.ts`）对独立预览帧实行背压：最多一帧在途、一帧待发，画布同步处理返回后由 preload 回执，等待期间只保留最新预览；清晰关键帧和增量帧立即按序通过，并清除待发的旧预览（回执不代表显示器已完成刷新）。
- **采样周期与输入节流**：交互时目标采样周期为 16 ms，静止 1.5 秒后为 75 ms，均扣除本轮采集、编码和写出耗时，输入事件可提前唤醒。面板 FPS 只统计画面更新，设备编码耗时包含采集、差分、旋转与压缩，不含传输和桌面绘制。每批移动点最多均匀保留 4 个（含首尾），减少积压时的回放延迟，按下与抬起仍按序处理。

---

## 7. 电脑端本地家目录（`$YDOPEN_HOME`）结构

保持 `YDOPEN_HOME`（默认 `~/.ydopen`，开发态 `.dev/home`）单一收口不变，在其中区分「实机导出的备份库」与「从原厂母盘派生制作的可刷系统镜像库」：

```text
~/.ydopen/
├── config.json                  # 桌面端偏好与设备关联配置（完整字段与迁移边界见 docs/data-versioning.md）
├── adb/                         # 桌面端托管的专属 ADB RSA 密钥（不污染 ~/.android/）
├── ssh/                         # 桌面端托管的无线隧道专用 Ed25519 密钥（不污染 ~/.ssh/）
├── tools/                       # 自动下载并锁版本校验的主机 platform-tools (adb)与主机辅助工具缓存
├── backups/                     # 从实机导出的备份库（原厂全量母盘 + 日常自选备份）
│   ├── stock-4.61.0-slot_b-20261227-220000/
│   │   ├── backup-manifest.json # kind: "golden-stock" | "custom", 设备型号/OS, 分区列表与 SHA-256
│   │   ├── 01-mmcblk0boot0.img
│   │   ├── ...
│   │   ├── 13-rootfs_b.erofs    # 纯净原厂系统槽母盘镜像
│   │   └── 14-userdata.tar.gz   # 可选勾选的 userdata 快照
│   └── custom-4.61.0-20261228-103000/
│       └── ...
├── images/                      # 基于原厂母盘派生制作的可复用魔改系统镜像库
│   └── mod-4.61.0-gen1-r1-20261227-223000/
│       ├── image-manifest.json  # 记录 baseBackupId, recipeId, recipeRev, bakedAgentVersion, label, sha256
│       └── system.erofs         # 已打包校验完成的 EROFS 镜像，可随时直刷 A 槽或同步 B 槽
├── ota-packages/                # 从官方地址下载并核对过的更新包（.part 为未完成的续传文件），可随时删除重下
├── logs/                        # 桌面端运行与刷机操作详细日志
└── electron/                    # Electron userData（含媒体磁盘缓存与可重建的界面 localStorage）
```

---

## 8. 重构与演进里程碑（均已落地）

以下四阶段核心重构与后续工具箱扩展均已按独立可编译、可单测的步骤完成落地；发版前剩余的发布脚本/CI 与数据迁移链缺口见 [docs/TODO.md](TODO.md)：

- **第一阶段（已完成）· Agent 集权与极简只读配方收口**
  - 在 `ydopen-agent` 中实现开机双通道初始化、内置保底 `sshd_config` 内存回退、监听端口 `CLOEXEC` 隔离及系统服务期望态对账，并在 `/health` 中暴露 `protocolEpoch`、`runningFrom` 与配方元数据；
  - 升级 `S98ydopen-agent` 支持热更版秒崩自动回退 `/usr/bin/ydopen-agent`；
  - 从只读配方中移除 `S98ydopen-sshd` 与 `/etc/ydopen/sshd_config.fallback`，确立 `cv1813-x8-gen1 (r1)` 极简跳板配方与母盘锚点自检。
- **第二阶段（已完成）· USB 接入状态机 + 统一备份与派生镜像库后端**
  - 实现免 root `adb pull` 前置探路、原厂 ADB root 与 `ydopen-adbd` root 分流状态机及等待态自动感知；
  - 扩展 `backupService` 支持任意状态自选范围备份（含 `userdata.tar.gz`）与黄金母盘保护标记；
  - 重构系统镜像构建与刷写服务：从本地原厂母盘派生制作魔改镜像并落盘 `$YDOPEN_HOME/images/`，支持任选镜像（魔改/原厂）刷入闲置槽（「切槽重启自动验收」或「仅同步备用槽不切槽」）。
- **第三阶段（已完成）· 桌面端「工具箱」界面重构与首批高频工具**
  - 用工具箱导航替换早期 4 阶段向导，并拆分为独立模块；
  - 实现桌面端内置 Agent / Miniapp 版本比对与秒级热同步提醒；
  - 落地完整 `.amr` 应用管理器、本机 `~/.ssh/*.pub` 公钥一键注入、亮屏截图与多源设备日志查看器。
- **第四阶段（已完成）· 文件管理器与开发者一键编包直推**
  - 在 `ydopen-agent` 与桌面端补齐 `/userdisk`（及高级模式全盘）目录浏览、流式上传下载与管理接口；
  - 在应用管理页集成选择本地源码目录直接编译 `.amr` 并推送亮屏调试的开发工作流。
- **后续扩展（已完成）· 原厂应用数据管理、悬浮实机同屏与体验完善**
  - 新增原厂应用五大模块：相册、词本与历史、课堂笔记、背单词与设备配置（Wi-Fi / 家长管控 / 缓存清理），配套 `ydopen-photo://` 与 `ydopen-audio://` 本地缓存协议；
  - 将实时同屏升级为独立透明无边框悬浮实机模拟器窗口（`YDS2` LZ4 差分 + 自适应降采样预览 + 主进程背压）；
  - 补齐跟随系统 / 浅色 / 深色主题持久化与一键演示隐私脱敏模式（`⌘⇧H` / `Ctrl+Shift+H`）；
  - 落地局域网无线 OpenSSH 本地端口转发隧道、受限隧道密钥配对与 UDP `19462` 自动发现信标（详见 [docs/wireless-ssh-tunnel.md](wireless-ssh-tunnel.md)）。
