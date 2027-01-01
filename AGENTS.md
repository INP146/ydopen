# Ydopen

面向有道词典笔（当前实机适配：有道 X8 `YDPX8-1 CHN PLUS` / OS `4.61.0`、`4.61.2`）的开源底层基建与日常工具箱：桌面端为 Electron + TypeScript + React（附共用同一后端的 `ydopen` CLI），设备端为静态 ARMv7 Rust 后台服务 `ydopen-agent` 与 Falcon / QuickJS 配套应用 `ydopen-miniapp.amr`。面向使用者的快速上手见 `README.md`。

功能边界与设计决定分散在 `docs/` 下的各份文档：整体架构、三端版本协同与四阶段重构路线见 `docs/architecture.md`，实机硬件底座、分区表与协议细节见 `docs/overview.md`，词典笔端应用宿主与打包见 `docs/falcon-miniapp.md`，发布与数据迁移规范见 `docs/release.md`、`docs/data-versioning.md`，已知缺口和暂缓的改进见 `docs/TODO.md`。

> **当前代码所处阶段**：四阶段工具箱重构与后续原厂应用数据管理、悬浮实机同屏、主题与演示脱敏扩展均已落地（里程碑与模块边界见 `docs/architecture.md`）；发版前剩余缺口见 `docs/TODO.md`。

## 结构

- `apps/desktop/`：Electron 全栈桌面应用（`@ydopen/desktop` workspace）。测试文件 `*.test.ts` 放在被测文件旁边。
  - `electron/`：主进程后端与无头 CLI（类型检查走 `tsconfig.main.json`，Node 环境、无 DOM）。
    - `paths.ts`：电脑端唯一路径事实来源，从 `YDOPEN_HOME`（默认 `~/.ydopen`）算出配置、ADB/SSH 托管密钥（`adb/`、`ssh/`）、工具、备份（`backups/`）、派生镜像库（`images/`）、在线取包（`ota-packages/`）、日志与 `electron/`（`userData`）目录。
    - `main.ts`：Electron 主进程入口与 IPC 注册；未打包运行时强制要求已设置 `YDOPEN_HOME`，在 `app.whenReady()` 前把 `userData` 收口到 `$YDOPEN_HOME/electron`，并负责自定义媒体协议（`ydopen-photo://`、`ydopen-audio://` 及其本地缓存）、独立悬浮实机模拟器窗口管理与 `nativeTheme` 主题同步。`preload.ts`：向渲染进程暴露类型安全的 `window.ydopen`。
    - `cli.ts`：`ydopen` 命令行入口（`npm run ydopen -- <子命令>`），直接调用 `DesktopBackend`，供无头自动化验证与脚本使用。
    - `desktopBackend.ts`：桌面端业务编排门面，串联 ADB 工具准备、设备选择、ADB root / `ydopen-adbd` 维护通道校验、分区备份、闲置槽刷写/恢复、Agent 控制与配套 miniapp 管理。
    - `configStore.ts`：原子读写 `$YDOPEN_HOME/config.json`（临时文件 + `rename`，字段边界见 `docs/data-versioning.md`）。
    - `adbProvisioner.ts` + `platformTools.lock.json`：按锁定的三平台 URL 与 SHA-256 自动下载校验 Google `platform-tools` 到 `$YDOPEN_HOME/tools/`；macOS 默认注入 `ADB_LIBUSB=1`。
    - `adbClient.ts`：封装 `adb` 调用，处理词典笔旧版 `adbd` 的 PTY 退出码回传标记、`stdin` 保活防 `SIGHUP`，并在执行远端 shell 前经过 `partitionSafety.ts` 检查。
    - `deviceProbe.ts`：免 root `adb pull` 前置身份探路（`/Version`、`/proc/device-tree/model`、`/etc/ydopen-release`）、接入状态分类 `classifyDeviceConnectionMode`（区分原厂 ADB root 与 `ydopen-adbd` root 维护通道），以及 root 态探测 `/proc/cmdline` 分区布局、EROFS superblock 实际镜像长度与 `misc` 分区的 A/B 槽启动状态。
    - `partitionSafety.ts`：刷机安全红线的代码级门禁（禁止危险 shell 命令、只允许写入经校验的对侧闲置系统槽）。
    - `backupService.ts`：支持任意时刻自选范围导出（12 个引导/参数分区、活动/对侧系统槽 EROFS、`userdata.tar.gz` 快照与可选 `fsfreeze` 原始镜像），双侧 SHA-256 核对生成 `backup-manifest.json`，并对原厂全量母盘实施防删保护。
    - `otaDownloadService.ts`：在线取包的电脑端下载（强制 HTTPS 与证书校验、域名确认、断点续传、大小 / MD5 / 包头版本核对），下载后交给 `otaUpgradeService.ts` 走与本地导入相同的离线核验。
    - `hardPersistenceService.ts`：从原厂全量母盘纯净派生魔改系统镜像落盘 `$YDOPEN_HOME/images/<id>/`（`system.erofs` + `image-manifest.json`），以及任选镜像（魔改版或原厂母盘）刷入闲置槽（清页缓存物理回读 SHA-256 校验，支持「切槽重启」与「仅同步备用槽不切槽」两种模式）与 `ydopen-agent` 秒级热更新。`modRecipe.ts`：`cv1813-x8-gen1` 极简只读配方定义、母盘硬件/OS 版本范围与文件结构锚点自检、`/etc/ydopen-release` 解析。`initTemplates.ts`：打入只读槽的唯一开机跳板 `S98ydopen-agent`（含秒崩回退检测）与 `/etc/ydopen-release` 模板。`sha512Crypt.ts`：主机侧纯 Node 计算 glibc `$6$` root 密码哈希（明文密码不过 ADB）。
    - `deviceBinaries.ts`：定位并校验 `mkfs.erofs` 与 `ydopen-agent`（核对 32-bit ARM ELF 头，兼容 `tsx`、编译后 `out/main` 与打包后 `process.resourcesPath`）。
    - `agentClient.ts`：通过 `adb forward` 或本地转发端口（`forLocalPort`，用于无线 SSH 隧道）访问设备 `127.0.0.1:19461` 的 `ydopen-agent` HTTP 接口。`sshTunnelService.ts`：托管 `$YDOPEN_HOME/ssh/tunnel_ed25519` 专用 Ed25519 密钥、固定设备主机公钥防 MITM，并基于纯 JS `ssh2` 建立 OpenSSH 本地端口转发隧道。`wirelessDiscovery.ts`：被动监听局域网 UDP `19462` 发现信标并按固定主机公钥自动匹配已配对设备与最新 IP。
    - `miniappService.ts`：定位校验内置 `ydopen-miniapp.amr` 与任意本地 `.amr` 包（核对 ZIP 头），经 Agent 或 `miniapp_cli` 安装、亮屏启动、列表枚举与卸载。`miniappBuilder.ts`：单一事实来源的 QuickJS `2020-07-05` 字节码编译、往返 `inspect` 校验与确定性 `.amr` 打包器（由构建脚本与桌面端「开发者快编直推」共用）。`screenDelivery.ts`：主进程到渲染画布的实时同屏降采样预览帧背压调度器（最多一帧在途、一帧待发，清晰帧与增量帧直通并清理旧预览）。`fileManagerService.ts`：`/userdisk` 沙盒路径校验、流式上传下载计划与 ADB 回退目录浏览。`photoAlbumService.ts`：词典笔相册、AI 拍照与扫描抓拍三类图库的递归扫描、拍摄时间解析、路径安全门禁与防重名导入规划。`wordbookService.ts`：基于 `node:sqlite` 的生词本与查词历史解析、多格式导出（CSV / Markdown / Anki）、批量导入解析与 SQLite 原子事务 SQL 构造。`classNoteService.ts`：课堂笔记 `classnote.db` 解析（时间轴逐字稿、AI 摘要、重点打点、本地/云端原始录音）与 Markdown / TXT / SRT 导出。`reciterService.ts`：背单词 `reciter.db` 解析（在学词书进度、掌握状态分布、每日打卡聚合）。`stockConfigService.ts`：设备 Wi-Fi 配置（`wpa_supplicant.conf`）、家长管控场景开关（`parentcontrol.db`）与白名单缓存清理定义。`toolboxUtils.ts`：本机 `~/.ssh/*.pub` 扫描解析、PNG IHDR 尺寸校验与本机终端 SSH 安全拉起。
  - `shared/`：主进程与渲染进程共用的纯类型与常量（两边都引用，不依赖 Node 或 DOM）：`ipc.ts`（IPC 接口契约、版本常量、快照结构与有道定制 `misc` 固化判定 `isAbActiveSlotConfirmed`）、`partitions.ts`（前置备份分区列表、A/B 槽名映射与禁写分区集合）、`logParser.ts`（多源设备日志词法着色与关键字高亮切分）、`screenPreview.ts`（降采样预览帧 `140×468` BGRA 旋正与放大算法）。
  - `src/`：React 渲染进程（类型检查走 `tsconfig.renderer.json`，有 DOM、无 Node，基于 Tailwind CSS v4 + `shadcn/ui` / Radix UI + `lucide-react` + `sonner`）：
    - 入口与窗口：`main.tsx`、`App.tsx`（主壳层、自动 USB 接入触发与全局状态）、`SimulatorApp.tsx`（独立透明无边框悬浮实机模拟器窗口）、`navigation.ts`、`api.ts`、`styles.css`、`index.html`。
    - `modules/`：工具箱各一级功能模块（日常工作台、原厂应用、底层与系统，完整模块清单与职责唯一维护在 `docs/architecture.md` 第 6 节）。
    - `components/`：顶栏、侧边栏、设备遥测、实机边框、日志视图及 `components/ui/` 基础组件；`assets/stock-icons/`：原厂应用侧边栏图标；`lib/`：主题、演示脱敏与通用样式工具。
  - `resources/`：同仓构建生成的设备端与主机编译内置产物（已被 git 忽略，由 `npm run build:assets` 生成，打包时进 `extraResources`）：`device-bin/`（`mkfs.erofs`、`ydopen-agent`）、`miniapp/`（`ydopen-miniapp.amr`）、`quickjs/`（主机预编译 `ydopen-qjs` 与 `quickjs_tool.c`）。
  - 配置：`electron.vite.config.ts`（主进程/preload/渲染进程构建到 `out/`）、`electron-builder.json`（三平台安装包输出到 `dist/desktop/`）、`vitest.config.ts`。
- `apps/device/agent/`：设备端静态 ARMv7 Rust 后台服务（`armv7-unknown-linux-musleabihf`，仅监听 `127.0.0.1:19461`）。
  - `src/main.rs`：CLI 参数校验、4 线程 `tiny_http` 路由分发（`/debug/screen/stream` 独立推流线程、`/debug/screen/input` 低延迟输入与 `/health` 走无锁快车道，`/ota/check` 用独立锁与线程，其余管理/文件/子进程路由经 `ADMIN_ROUTE_LOCK` 串行化）、首次启动双通道初始化（绑定端口前执行 USB ADB 与 OpenSSH 对账拉起）及 `2s` 后台期望状态对账循环。`src/paths.rs`：设备端唯一路径事实来源（`/userdisk/ydopen/`、`/run/ydopen/` 等）。`src/logging.rs`：带本地时间戳与级别的单次系统调用原子日志输出。`src/http_util.rs`：JSON/二进制响应构造、URL 百分号解码及 JSON 请求体与 query 回退解析。
  - `src/system.rs`：`/health`（含 `protocolEpoch` / `runningFrom` / 配方版本）、系统与 A/B 状态（含对侧备用槽 EROFS superblock 指纹缓存与只读挂载探测）、槽位固化/回退与延迟重启。`src/ssh.rs`：OpenSSH 主机密钥与配置生成（含 `AllowTcpForwarding local` 与主机公钥原文上报）、`/proc` 监听主进程与会话子进程识别、内置内存保底 `sshd_config` 回退与启停对账。`src/ssh_keys.rs`：`/userdisk/ydopen/config/ssh/authorized_keys` 免密公钥与受限无线隧道公钥（`restrict,port-forwarding,permitopen="127.0.0.1:19461",command="/bin/false"`）去重添加与删除。`src/beacon.rs`：OpenSSH 在线时每约 14 秒发送局域网 UDP `19462` 发现信标（仅含公开 SSH 端口与主机公钥，兼顾 DHCP 发现与 Wi-Fi/ARP 唤醒保活）。
  - `src/miniapp.rs`：`miniapp_cli` 输出校验、`.amr` 安装、亮屏启动、卸载、已装应用枚举及自制应用防清退标记（`/userdata/.disable_app_whitelist_clean`）对账。`src/debug.rs`：亮屏 `936×280` 截图、设备日志尾部按行读取以及受管日志（`ydopen-agent.log` / `sshd.log`）原地截断自动轮转与清空。`src/screen.rs`：`/dev/fb0` 双缓冲直读、按行反向写入 `270°` 旋正、2D 脏矩形差分与 `YDS2` LZ4 长连接主动推流，以及 16 字节 ARM32 `evdev` 多点触控/实体按键注入（含超时自动抬笔保护）。`src/files.rs`：`/userdisk`（及高级模式全盘只读/数据分区可写）目录浏览、流式上传下载与重命名/删除（禁止触碰 `/dev` 与特殊设备节点）。
  - `src/ota.rs`：在线取包的笔端查版本（临时拉起原厂 `ota_mgr`，只发 `init` / `chk_ver`，占住安装器路径并还原现场；严禁发送会自动刷写闲置槽的 `start_dl`，见 `docs/ota-upgrade.md` 第 1.2 节）。
  - `src/services/`：服务管理器。`mod.rs` 定义内置服务共用的 `Service` 接口（启停、对账、查询）、服务列表与操作分发，三项内置服务的实现分别在 `ssh.rs`、`usb.rs`、`miniapp.rs`；`store.rs` 存取开机自启与运行期期望状态；`custom/` 守护用户自定义服务（`mod.rs` 状态机与接口、`definition.rs` 定义校验与存取、`process.rs` 进程启动与接管、`boot_guard.rs` 开机保护），运行在独立线程，不得阻塞 SSH 与 USB ADB 的恢复（格式与语义见 `docs/system-services.md` 第 3 至 5 节）。
  - `src/supervisor.rs`：极简单线程父进程守护（`fork` 不 `exec`，保持 `/proc/<pid>/exe` 与进程名不变；worker 崩溃按 `1s..60s` 指数退避重启，`SIGTERM` 双进程同步退出，父进程被 `SIGKILL` 时子进程经 `PR_SET_PDEATHSIG` 跟着退出防占端口）。
  - `src/proc.rs`：外部命令限时执行扩展 `CommandTimeoutExt` 与守护子进程句柄隔离 `CommandDaemonExt`（强制子进程 `exec` 前对 `fd >= 3` 设置 `FD_CLOEXEC`，防 `sshd` 等继承 `19461` 监听套接字；防 `miniapp_cli`、`update_engine` 等挂起卡死串行化的管理路由锁，子进程退出后最多等 `500ms` 排空管道）。
  - `src/usb.rs`：设备端原生 Linux ConfigFS USB Gadget 幂等重配（`mtp` / `mtp_adb`）、自研 `ydopen-adbd` 守护拉起与 RSA-2048 授权公钥对账。
  - `tests/`：真实二进制集成测试，`supervisor.rs` 覆盖崩溃恢复与信号退出，`services.rs` 覆盖服务接口、期望状态持久化与来源检查，`custom_services.rs` 用真实进程覆盖自定义服务的启停、崩溃重启、Agent 重启后接管与开机保护，`common/` 为共用启动辅助（`#![cfg(target_os = "linux")]`，只在 Linux 构建容器内运行）。
- `apps/device/miniapp/`：词典笔端配套 Falcon 应用源码（`src/app.js`、`src/index.js`、`src/api.js`、`src/format.js`、`src/ui.js`、`src/views-system.js`、`src/views-tools.js`，运行于 `936×280` QuickJS `2020-07-05` 宿主，经内置 `http` 模块调 `127.0.0.1:19461`，提供系统概览/电源、系统服务列表、应用管理与设备日志四页控制台）。
- `toolchains/`：可复现构建工具链：`armv7-musl/Dockerfile`（固定 SHA-256 的 Rust `1.96.0` 交叉编译镜像）、`armv7-musl/Dockerfile.mkfs-erofs`（Alpine 静态编译 `erofs-utils 1.7.1` 并校验无动态 `INTERP`）、`quickjs/quickjs_tool.c`（QuickJS `2020-07-05` 字节码编译与往返校验辅助程序）。
- `scripts/`：`dev-env.sh`（将 `YDOPEN_HOME` 设为 `<repo>/.dev/home`）与 `.envrc`（direnv 自动加载）、`check-env.mjs`（`dev`/`preview`/`ydopen` 前置检查 Node `>= 22` 与 `YDOPEN_HOME`）、`build-device-bins.sh`（Docker 构建 `mkfs.erofs` 与 `ydopen-agent` 并跑容器内 `cargo test`）、`build-miniapp.ts`（下载校验 QuickJS `2020-07-05`、编译主机字节码工具、生成确定性 `.amr` 包）。
- `.githooks/`：轻量 Git 钩子（`pre-commit` 在提交代码但未附带任何文档改动时打印按目录映射的提示，不阻断提交；执行 `npm run setup:hooks` 或 `git config core.hooksPath .githooks` 启用）。
- `.dev/`：本机开发环境目录（已被 git 忽略）：`.dev/home/` 为开发态 `YDOPEN_HOME`（含真机导出的备份与配置），`.dev/tools/` 缓存主机编译的 `ydopen-qjs`。
- `.local/`：只留在本机的文件（已被 git 忽略）：隔离试验用的临时家目录（`.local/try/<名字>`）、临时脚本、调试输出、实机截图与探索记录，不提交。

## 构建与测试

```sh
# 1. 每个新 shell 先激活开发环境（装了 direnv 执行一次 direnv allow 后进目录自动生效）：
#    将 YDOPEN_HOME 设为 <repo>/.dev/home；未设置时 dev / preview / ydopen 会直接报错退出，防误碰 ~/.ydopen
source scripts/dev-env.sh

# 2. 构建设备端静态 ARMv7 二进制（需 Docker，内含完整 Linux cargo test）与配套 miniapp（需 clang/cc）
npm run build:assets
# 单独构建其中一项：
npm run build:device
npm run build:miniapp

# 3. 启动 Electron 桌面端开发模式
npm run dev

# 用全新临时家目录做隔离试验（不碰 .dev/home 里的真机备份与配置）
YDOPEN_HOME=.local/try/smoke npm run dev

# 无头 CLI 调用同一套 DesktopBackend（无需弹窗即可验证后端逻辑）
npm run ydopen -- status

# 构建桌面端编译产物（apps/desktop/out/）
npm run build

# 桌面端完整校验（TypeScript 类型检查 + 全部 Vitest 单元测试）
npm run check

# 快速迭代：只跑单个测试文件或本机 Rust 单元测试
npx --workspace @ydopen/desktop vitest run electron/hardPersistenceService.test.ts
cargo test --manifest-path apps/device/agent/Cargo.toml
```

- **非特殊情况不碰 `.dev/home` 的数据**：里面存着从真机导出的 1.3 GB 原厂全量备份和设备关联配置。日常功能试验、冒烟验证一律用临时家目录 `YDOPEN_HOME=.local/try/<名字>`，测完即删。
- **注意 Linux 专属测试不要漏跑**：本机 macOS 直接跑 `cargo test` 只会执行 `ydopen-agent` 的单元测试，`apps/device/agent/tests/` 下的集成测试（`#![cfg(target_os = "linux")]`）在 macOS 下会显示 `running 0 tests`。改了 `apps/device/agent/` 后必须跑 `npm run build:device` 在 Linux 容器里跑通进程守护集成测试（不要在 Linux 宿主机直接裸跑该二进制，它会读写 `/userdisk` 和 `/tmp`）。
- **测试和文档里一律使用合成数据**：设备序列号（USB Serial / `CPU Serial`）、Wi-Fi IP、密码与哈希均现编合成，绝不从真机、本机配置、原厂固件私有密码哈希或实机日志中复制真实值进仓库。

## 约定

- 用中文回答用户以及注释。
- 文档跟着代码走，且**同一份事实只在一处详细维护**，其余文档仅作索引链接：
  - 桌面端模块清单、顶栏/悬浮同屏交互与 `$YDOPEN_HOME` 目录树 → `docs/architecture.md`
  - 持久化存储字段、设备端配置格式与迁移规范 → `docs/data-versioning.md`
  - 版本号散落点、发布脚本与 CI 规范 → `docs/release.md`
  - 硬件底座、分区表、ADB 协议细节与实机文件对照 → `docs/overview.md`
  - 原厂 OTA 机制与离线升级工作流设计 → `docs/ota-upgrade.md`
  - 官方固件版本兼容性矩阵与逐版本变更审计 → `docs/firmware-compatibility.md`
  - 局域网无线 OpenSSH 隧道与 UDP 发现设计 → `docs/wireless-ssh-tunnel.md`
  - 服务管理器（内置与自定义服务）与连接授权的划分 → `docs/system-services.md`
  - Falcon / QuickJS 原生接口与踩坑清单 → `docs/falcon-miniapp.md`
  - 补上 `docs/TODO.md` 里的某个缺口后删掉对应条目；不另写“交接/现状”汇总文档。
- 测试按改动范围分级，提交前（或一组改动收尾时）跑一次完整测试：
  - 只改桌面端主进程或共用定义（`apps/desktop/electron/`、`apps/desktop/shared/`）：跑对应 `vitest run electron/<模块>.test.ts`，改了 `shared/` 再跑 `npm run typecheck`
  - 只改桌面端渲染层（`apps/desktop/src/`）：`npm run typecheck` + `npm run build`
  - 改 `apps/device/agent/` 或 `toolchains/armv7-musl/`：快速迭代跑 `cargo test --manifest-path apps/device/agent/Cargo.toml`，收尾必须跑 `npm run build:device`（跑通 Linux 容器内 `supervisor` 集成测试并更新内置 ARMv7 ELF）
  - 改 `apps/device/miniapp/`、`scripts/build-miniapp.ts` 或 `toolchains/quickjs/`：`npm run build:miniapp`（含字节码 `inspect` 往返校验）+ `npx --workspace @ydopen/desktop vitest run electron/miniappService.test.ts`
  - 收尾或提交前：`npm run check`（凡涉及设备端或打包产物的改动，再跑 `npm run build:assets`）
- 可以直接做、不用先问：在 `.local/try/<名字>` 下建临时家目录跑测试或 CLI，构建桌面端与设备端产物（`build`、`build:assets`），连接真机时做无副作用的只读状态查询（`npm run ydopen -- status`、`adb devices`）。
- 必须由用户决定：任何会改动真机状态的动作（刷写闲置系统槽、切槽重启 `--misc=other`、固化/回退 `misc`、热更新真机 `ydopen-agent`、安装/卸载真机 miniapp、改真机 SSH/USB 配置），改动或清理 `.dev/home/backups/` 里的真机备份，定版本号、打 tag、发布、提交和推送。

## 平台与运行环境

- **电脑端路径只在一处算**：对外只有 `YDOPEN_HOME`，所有子路径只从 `apps/desktop/electron/paths.ts` 得出（含 Electron `userData` → `$YDOPEN_HOME/electron`），开发态和打包后走同一条代码路径，不加“开发态特例分支”，也不污染系统 `Application Support`。不要绕开 `npm run` 直接裸跑 `tsx apps/desktop/electron/cli.ts`，以免跳过 `scripts/check-env.mjs` 误读写 `~/.ydopen`。
- **设备端路径严格收口**：只读根分区 `/` 只放极简开机跳板、只读保底 `/usr/bin/ydopen-agent` 与 `/etc/ydopen-release`（及只读保底 `/usr/bin/ydopen-adbd`、`/etc/ydopen/adb_keys` 与可选 `runOtaMgr.orig`，见 `docs/architecture.md` 第 4.1 节）；所有 Ydopen 自身的可写二进制、配置、日志与打包临时目录统一放在 `/userdisk/ydopen/`，内存态放在 `/run/ydopen/`（原厂宿主硬编码的防清退豁免标记 `/userdata/.disable_app_whitelist_clean` 由 `app-guard` 服务按开关状态创建或移除）。不触碰原厂产测钩子 `/userdisk/skip_re/`，日常控制也不对只读文件做 `mount -o bind`。
- **三端同仓锁步内置**：`mkfs.erofs`、`ydopen-agent` 与 `ydopen-miniapp.amr`（合计 `< 900 KB`）随桌面端同仓构建打入安装包，保证 100% 离线可用，并通过 1 秒热更新 `/userdisk/ydopen/bin/ydopen-agent` 对齐协议，不背跨多代历史 HTTP 接口的兼容包袱（变更维度划分见 `docs/architecture.md` 第 3.2 节）。
- **依赖版本与安装脚本白名单**：`package.json` 依赖写确切版本号（不带 `^` / `~`）；主进程运行期需要的放 `dependencies`，其余放 `devDependencies`；带生命周期脚本的 npm 包必须在根 `package.json` 的 `allowScripts` 中显式声明。

## 流程

- **一次改动的收尾顺序**：先跑与改动范围对应的测试（动了设备端则同步重编 `build:assets`），需要真机验证的向用户说明并经同意后验证，最后在用户要求时提交。测试失败或部分跳过就如实报告，不要含糊。
- **提交**：
  - 一个提交只做一件事，相关的文档、测试和代码放在同一个提交里。
  - 提交说明用英文祈使句，写行为上的变化，不写改了哪些文件（仓库早期用过 `feat(...):` 前缀，后续统一采用直接描述行为变化的英文祈使句，如 `Keep Stage 4 strictly bind-mount-free`）。
  - 用户没要求时不提交，不推送。
  - 小修复、小优化直接提交到 `main`；较大的功能或重构（如 `docs/architecture.md` 第 8 节的各阶段）另开分支，**分支内部同样按原子职责拆分为一串独立可编译的小提交**（不要把整个分支攒成一个单提交大包袱），完成后以非快进合并提交（`--no-ff` / `gh pr merge --merge`）合入。
- **大改动分步做**：先说明取舍，再一次只动一块（例如工具箱四阶段重构按阶段逐个落地），每一步都独立编译并通过完整测试，跑通再做下一步，不要攒成一个大提交。
- **依赖与外部工具链**：
  - 外部二进制与源码包一律固定确切版本并记录 SHA-256 校验值：Google `platform-tools` 锁在 `apps/desktop/electron/platformTools.lock.json`；QuickJS `2020-07-05` 源码锁在 `apps/desktop/electron/miniappBuilder.ts`；Rust 交叉编译基础镜像与 `erofs-utils` 版本锁在 `toolchains/armv7-musl/Dockerfile*`。
  - 升级工具链后，除跑通单测外，还要核对产出的 ELF 架构头 / QuickJS 字节码往返 `inspect` 校验。
- **发布**：流程见 `docs/release.md`。AI 可以准备和校验，但不定版本号、不打 tag、不推送；推送 tag 前要确认完整测试已经跑完并且通过。后续实现发布脚本、CI 与数据迁移链时，参考本机 `~/Projects/project-template/.local/examples/` 或 `~/Projects/x-follower/scripts/release.ts` 的结构改写。

## 不可逆的东西（必读）

- **真机引导链与当前活动系统槽（物理变砖红线）**：
  - 动任何分区读写、EROFS 打包、刷机或 `misc` 槽位控制代码前，先读 `docs/overview.md` 第 2、5 节与 `docs/architecture.md` 第 4、5 节。
  - 硬约束：永远拒绝写入 `mmcblk0boot0/1`、`2nd`、`PARAM`、`ENV`、`uboot`、`recovery` 等引导/参数分区以及**当前正在运行的活动系统槽**；永远拒绝调用 `recovery_other_system`、`update_engine --misc=check` 或向用户暴露 `--misc=clear`（会触发原厂后台把活动槽静默覆写到保底槽）；写入对侧闲置槽前必须校验当前活动槽已在 `misc` 中固化（`assertActiveSlotConfirmedForInactiveFlash`），`dd` 写完后必须 `echo 3 >/proc/sys/vm/drop_caches` 清缓存并从物理块设备全量回读校验 SHA-256；首次魔改前本地必须存在通过 SHA-256 校验的原厂全量备份。
  - 兜底：`apps/desktop/electron/partitionSafety.ts` 在 `AdbClient.shell` 入口拦截高危命令并在刷写前校验目标分区，由 `partitionSafety.test.ts` 与 `hardPersistenceService.test.ts` 自动把关。
- **硬化设备的双通道救援保底（防失联红线）**：
  - 已刷入魔改镜像的词典笔若因 `/userdisk` 被格式化、热更二进制崩溃或 `sshd_config` 写坏而同时失去 USB ADB 与 OpenSSH，就会无法进门。
  - 硬约束：只读槽必须保留 `/usr/bin/ydopen-agent` 保底；`S98ydopen-agent` 在 `/userdisk` 热更版不可用或秒崩时必须自动回退只读保底版；`ydopen-agent` 开机首次启动必须在绑定监听端口前执行 USB ADB 与 OpenSSH 保底拉起（`/userdisk` 异常时回退内存 `/run/ydopen/` 保底配置），且拉起的 `sshd` 不得继承 `19461` 监听句柄（`CLOEXEC`）。
  - 兜底：`hardPersistenceService.test.ts`（实跑启动脚本验证热更缺失/损坏回退）与 `apps/device/agent/tests/supervisor.rs`（Linux 容器内验证崩溃拉起与信号退出）。
- **本机黄金母盘备份与 `$YDOPEN_HOME` 持久化格式**：
  - 用户导出的原厂全量备份（`backups/<目录>/backup-manifest.json` 与各分区镜像）在设备双槽都刷入魔改后就是唯一的原厂母盘，绝不能覆盖或误删。
  - 改动 `config.json`、`backup-manifest.json`、`image-manifest.json` 或 `$YDOPEN_HOME` 目录结构前先读 `docs/data-versioning.md` 与 `docs/architecture.md` 第 7 节；首个公开版本发布后，所有持久化格式改动必须走相邻版本迁移链并附真实夹具测试。

## 设计原则（教训）

- 不追求最小实现。有成熟架构就直接采用，有可用的开源库就优先评估并使用，不要从头自己实现。动核心机制之前，先查成熟方案的做法，偏离时写明理由。不要因为改动最小，就在不合适的地基上叠功能。
- 遇到与假设不符的平台限制时，先停下复查架构假设是否还站得住，而不是绕过限制继续堆特例。需要较大重构时，先向用户说明取舍再动手。
- 同一件事只留一个事实来源。不能一处算、另一处重算，再靠测试保证两者一致。
- **绝不为尚未公开发布的内容添加迁移、降级兼容或升级引导 UI**：未发版前调整协议、数据结构或实现方案时直接原地替换为最终设计，彻底删净上一轮草稿接口与回退分支，不在具体功能卡片里塞“热更新至某新版”按钮，也不为开发过程中的中间迭代递增 `protocolEpoch`（版本迁移只针对相邻的**已发布**版本，见 `docs/data-versioning.md`）。
- 测试通过不等于设计可靠：只覆盖了样例和少数参数的测试，挡不住结构性隐患。
- **不在已魔改的活动槽上二次叠补丁**：早期从当前运行槽拷贝再打幂等补丁，为了兼容二次刷机和还原原厂配置不得不维护 `.orig` 备份与跨槽提取回溯，演进后容易留下“旧补丁叠新补丁”的脏状态。→ 一切魔改系统镜像一律从本地校验通过的「原厂全量备份（黄金母盘）」纯净派生并落盘复用（见 `docs/architecture.md` 第 1、5.2 节）。
- **只读槽只放极简引导跳板，可演进逻辑全部收归 `ydopen-agent`，日常功能不对只读文件做 `mount -o bind`**：早期在只读槽与 Rust Agent 两处重复维护 SSH 配置与回退逻辑，还尝试运行时 `bind mount` 覆盖只读配置，导致改服务细节仍与重刷 1.3 GB 只读槽绑定。→ 只读槽压缩到极简跳板，服务拉起与救援保底统一归 `ydopen-agent` 接管，通过 `/userdisk` 1 秒热更新演进（见 `docs/architecture.md` 第 4.1 节）。
- **设备硬化且 Agent 在线后，直接走 `root` 态 Agent 控制，不再重复依赖 ADB shell**：优先走 `127.0.0.1:19461` 的 Agent 接口，仅在原厂初始化（原厂 ADB root）或硬化后 Agent 离线（`ydopen-adbd` root 维护模式）时走 `adb shell` 底层通道。
- **守护进程调用任何外部命令都必须限时，并自带崩溃拉起**：`ydopen-agent` 将管理、文件与子进程路由经 `ADMIN_ROUTE_LOCK` 串行化以维持状态对账不变式（仅同屏推流、触控输入与 `/health` 走无锁快车道），任一外部子命令（`miniapp_cli`、`update_engine`）挂起都会锁死整个管理通道。→ 外部命令一律走 `proc.rs` 的 `CommandTimeoutExt`，主进程保留无 `exec` 的 `fork` 守护进程退避重启。

## 已知坑

- **词典笔旧版 `adbd` 的三个协议缺陷**（有道 X8 / OS `4.61.0`）：
  1. 不支持 `shell_v2`：`adb exec-out` 直接报 `error: closed`（退出码 255），`adb shell -T` 报 `device only supports allocating a pty`；传二进制文件或读写分区块设备必须走 `adb pull` / `adb push`（`sync:` 协议），经 `adb shell` 标准输出传二进制会被 PTY 的 `\r\n` 转换写坏。
  2. 不回传远端退出码：`adb shell 'false'` 在主机侧退出码仍为 `0`；必须走 `adbClient.ts` 的 `wrapRemoteShellCommand` 在末尾打印 `__YDOPEN_EXIT__:<rc>` 再在主机侧解析。
  3. 主机 `stdin` 立即 `EOF` 会触发远端 PTY `SIGHUP`：若以 `stdin=/dev/null` 执行无输出的 `adb shell 'dd ... 2>/dev/null'`，`adbd` 会在写完前挂断 PTY 产出 0 字节文件；调用 `adb shell` 时必须保持 `stdin` 管道打开（`keepStdinOpen: true`）直至子进程结束。
- **macOS 原生 ADB USB 后端连词典笔会崩溃**（macOS + Google `platform-tools` r37.0.1）：Apple IOKit USB 后端不稳定，启动 `adb` 时必须带上环境变量 `ADB_LIBUSB=1`（`adbProvisioner.ts` 的 `buildAdbEnv` 已默认注入）。
- **有道 `update_engine --misc=now` 固化槽位时 `successful_boot` 仍为 `0`**（有道 X8 `rkbootloader.cpp` 定制逻辑）：原厂 `setSlotSucceed()` 写的是 `priority=15, tries_remaining=3, successful_boot=0, last_boot=<当前槽 0|1>`，故意保留 U-Boot 的 3 次试启动看门狗。判断活动槽是否已固化必须用 `shared/ipc.ts` 的 `isAbActiveSlotConfirmed`（综合 `crcValid`、`priority`、`triesRemaining >= 3` 与 `lastBoot === activeIndex`），不能只判断 `successful_boot === 1`。
- **远端 shell 校验含 `$6$` 的 shadow 哈希时，双引号会把 `$6` 当成位置参数展开**（设备端 BusyBox `sh`）：`grep -q "^root:\$6\$"` 多层转义后极易在远端 shell 中被展开为空导致校验误败；匹配固定前缀一律用单引号 + 固定字符串 `grep -Fq 'root:$6$'`。
- **Falcon 宿主与 `miniapp_cli` 的反直觉行为**（有道 X8 Falcon `1.6.3` / QuickJS `2020-07-05`）：
  - 已装应用的 `manifest.json` 可能落在 `/userdisk/secondary/miniapp/data/mini_app/pkg/<appid>/a/` **或 `b/`** 子目录下（宿主装包时内部也会切 a/b 目录），扫描已安装应用时两边都要查。
  - `miniapp_cli start <appid> index` 页面参数必须直接传 `index`，按其 `--help` 提示传 `--index` 会黑屏。
  - `.js.bin` 字节码版本锁死在 QuickJS `2020-07-05`（`bigNum = false`），新版 QuickJS 编出的字节码宿主无法加载。
  - 宿主默认日志级别不输出 `console.log`，调试请用 `console.warn`（日志在 `/userdata/applog/DictPen_*.log`）；内置 `fs` 模块必须传 `/userdisk/...` 等可写绝对路径，传相对路径会报 `ensureParentDir failed`；息屏时截图全黑，截图前先调 `hal-screen on`。
- **`tsx` 直跑与 `electron-vite` 构建产物的目录深度不同**：`npm run ydopen` 直接运行 `apps/desktop/electron/*.ts`，而 Electron 运行 `apps/desktop/out/main/main.js`（多一层 `out/`）。解析 `resources/` 等仓内文件时必须同时兼容两套相对层级（见 `deviceBinaries.ts`、`miniappService.ts`），家目录位置则只认 `YDOPEN_HOME` 环境变量。
- **通过 shell 拉起后台守护进程时，孙进程继承管道会让 `Command::output` 永久等待 EOF**（Linux / Rust）：`apps/device/agent/src/proc.rs` 为此在直接子进程退出后只给 `500ms` 管道排空期（`DRAIN_GRACE`）；此外由 Agent 拉起的 `/usr/sbin/sshd` 必须确保不继承 `127.0.0.1:19461` 监听 FD（`CLOEXEC`），否则热重启 Agent 时会因端口仍被 `sshd` 占用而绑定失败。
- **原厂 `S98usbdevice` 解绑缺陷与 `youdao_set_adb` 误杀 `sshd`**（有道 X8 / OS `4.61.0`）：原厂 `/usr/bin/S98usbdevice stop` 向 ConfigFS `UDC` 写入无效的 `"none"`（导致 `EBUSY` 无法解绑，后续重复 `ln -s` 与 `mount /dev/usb-ffs/adb` 均失败），且原厂「法律监管」ADB 开关底层会调用 `/usr/bin/sshd_service restart` 执行无差别 `killall sshd`；因此 USB 切换由 `usb.rs` 直接操作 ConfigFS（写 `"\n"` 解绑 UDC、复用已有 functionfs 挂载），OpenSSH 与 USB 服务统一由 `ydopen-agent` 后台对账循环按 `services.json` / `services-runtime.json` 持续自愈守护。
