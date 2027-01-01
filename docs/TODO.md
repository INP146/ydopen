# 暂缓的改进与已知缺口

这里记录两类事：已经想清楚、但现在还不值得做的改进；已知还没做或没验证的地方。做掉一项就删掉一项。

## 已知缺口

- **发布脚本、版本号单一来源与 CI 尚未建立**：仓库还没有发过首个版本（无 `v*` tag），目前还没有 `.github/workflows/` 与发布脚本（`prepare / check / build / post-release`），多处版本号尚未统一收口（具体散落位置见 `docs/release.md`），而且新克隆仓库若未先执行 `npm run build:assets`，`apps/desktop/resources/` 为空要到运行时才报错。首次公开发版前按 `docs/release.md` 收口单一版本号来源、补齐构建产物前置校验与 `validate` / `publish` 两条 CI。
- **`$YDOPEN_HOME` 持久化数据尚无版本迁移链与夹具测试**：`config.json` 目前是无版本号的平面 JSON，备份与派生镜像库分别持久化于 `backup-manifest.json` 与 `images/<id>/image-manifest.json`。在首个公开版本发布前按 `docs/data-versioning.md` 定好首版存储结构、相邻版本迁移链与夹具核对测试。
- **跨平台桌面端与更多固件版本尚未实测**：目前仅在 macOS arm64 主机 + 有道 X8（`YDPX8-1 CHN PLUS` / OS `4.61.0`）真机上走通全链路。Linux x64、Windows x64 的 `platform-tools` 自动拉取、Electron 安装包运行，以及 X8 其他固件版本或其他词典笔型号尚未实测；每验证一项就更新支持范围说明。

## 实时同屏性能实验

以相同画质和手势对照，区分设备编码、到帧间隔和操作反馈；同时检查静止后恢复的画面与完整关键帧一致。不以降低预览分辨率换帧率。

- **滑动位移预测**：X8 桌面横滑已对比位移 XOR 残差与相同列复用：前者增加 CPU 开销，后者能减小数据量但快滑时计算收益有限。下一步验证纵向长文滚动，并计入重建和丢帧恢复成本。仅在单核设备上净收益明显时引入帧间依赖；验证误预测、方向切换和重连后不会残留旧像素。
- **帧缓冲只读映射**：对比 `mmap` 与 `read` 的 CPU 时间、尾延迟和撕裂情况，核对双缓冲偏移、行填充与映射长度，不假定映射一定更快。
- **压缩策略**：对照固定 LZ4 与按画面特征选择的编码，合计设备计算、USB 传输和电脑解码成本，覆盖文字、彩图和动画。

## 暂缓的改进

### Falcon 原生查词与扫描笔头 JSAPI 端到端验证与封装

**内容**：在自制 Falcon miniapp 中实测并封装从原厂字节码观察到的 `lookup_word`（`LookupWord`）与 `ocrStartChanged` / `ocrResultChanged` / `ocrStopChanged` 扫描事件（线索见 `docs/falcon-miniapp.md` 第 4 节），整理出参数结构与生命周期注意事项。

**好处**：第三方或自制词典笔应用可以直接调用笔头硬件抬起扫描与离线词库查词能力，而不只是做系统控制面板。

**为什么暂缓**：虽然「开发者快编直推」与设备日志查看器现已落地，但目前尚未开始开发依赖扫描笔头或离线词库查词的自制应用，提前逆向并维护未经业务验证的封装收益有限。

**什么时候做**（满足其一）：
- 开始编写需要调用笔头扫描或离线词库的自制阅读、查词类 miniapp 时。

**做法提示**：写一个最小探测 miniapp，通过 `console.warn` 把模块导出结构与扫描回调载荷打印到 `/userdata/applog/DictPen_*.log`，实测确认后补进 `docs/falcon-miniapp.md` 第 4 节。

### 官方新固件升级链后续收口与开源 `ydopen-adbd`

核心离线升级链路（主机侧 `ydopen-hpatchz` 工具链、`ydimg` 安全门禁、离线母盘合成、闲置槽 `boot_<inactive>` 写入门禁、CLI 与桌面端「系统与备份」面板）已落地，详见 [docs/ota-upgrade.md](ota-upgrade.md) 与 [docs/firmware-compatibility.md](firmware-compatibility.md)。后续待办按优先级排列：

1. **可选：设备端受控拉包适配层（`ota_mgr` + `ubus`）**
   - **目标**：按 [docs/ota-upgrade.md](ota-upgrade.md) 第 3.2 节在后端与「系统与备份」面板增加可选入口——临时拉起原厂 `ota_mgr` 走 `ubus` 仅执行 `init → chk_ver → start_dl`（严禁调用 `start_inst` 或 `ota_hal_test`），下载完成后立刻终止进程、拉回 `/userdisk/update_ota.img` 并删除设备端临时文件，接回离线核验流水线；若上游接口变更则 fail-closed 提示改用手动导入。
2. **`4.61.1` / `4.61.2` 实机升级验收**
   - 保留 A 槽 `4.61.0` 作退路，将新版派生镜像（已自动包含只读保底 `/usr/bin/ydopen-adbd` 与 `/etc/ydopen/adb_keys`）刷入闲置 B 槽验证启动、Agent、OpenSSH、同屏、防清退与切回 A 槽回滚，并更新 [docs/firmware-compatibility.md](firmware-compatibility.md) 中的实机验证状态。
