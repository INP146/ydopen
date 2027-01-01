# 发布

> **当前状态**：Ydopen 尚未发布首个公开版本（仓库尚无 `v*` tag）。首次发版前按本文建立发布脚本（`scripts/release.ts`）与 `.github/workflows/`，参考实现见本机 `~/Projects/project-template/.local/examples/` 或 `~/Projects/x-follower/scripts/release.ts`。

发布物是三平台桌面端安装包（`dist/desktop/`，由 `electron-builder` 打包，内含同仓编译的静态 ARMv7 `ydopen-agent`、`mkfs.erofs` 与 `ydopen-miniapp.amr`）及 `SHA256SUMS`，发布在 GitHub Releases。

## 版本号与三个变更维度

- **软件版本号只有一个事实来源**：`apps/desktop/package.json` 的 `version`（采用 SemVer，tag 为 `v<版本>`；首次发版前建好发布脚本时统一收口到这里，`apps/desktop/shared/ipc.ts` 的版本常量、`apps/device/agent/Cargo.toml` 与 `scripts/build-miniapp.ts` 生成的 `manifest.json` 由构建/发布脚本同步或固定，不手改多处）。
- **与软件版本号正交的两个内部演进标识**（设计见 `docs/architecture.md` 第 3.2 节）：
  - `protocolEpoch`（整数）：桌面端与 `ydopen-agent` HTTP 通信契约代数；变更后通过 USB 1 秒热更新 `/userdisk/ydopen/bin/ydopen-agent` 对齐，**无需重刷只读系统槽**。
  - `recipeId` + `recipeRev`（如 `cv1813-x8-gen1` / `1`）：只读根分区 `/` 极简引导跳板配方的修订号；**只有只读槽补丁本身改变时才递增**，桌面端 UI 更新或 Agent 业务迭代时保持不变，避免误催用户重刷 1.3 GB 系统槽。
- **开发期间版本号停在上一个已发布版本**（首次发布前停在初始版本），到准备发布时才根据实际改动由 `prepare` 更新。看起来“没更新”的版本号是有意的，不要去“修正”。

## 通用约定

- **脚本负责准备和校验，人负责提交、打 tag、推送。** 发布脚本提供下面四个子命令，并且从不自动提交、打 tag 或推送：

  | 命令 | 作用 |
  |---|---|
  | `prepare <版本> [--dry-run]` | 校验新版本号高于上一版、工作区与迁移链状态合法，起草 `docs/releases/v<版本>.md`（可由本机 AI CLI 起草，配置放不提交的 `.env`），起草成功后才更新版本号与迁移链。`--dry-run` 只列出将要修改的文件。 |
  | `check [tag] [--require-notes]` | 核对版本号、内置设备端产物架构/哈希、数据迁移链与夹具一致性；传入 tag 时要求与版本号一致；`--require-notes` 要求发布说明章节完整且已删掉全部 `RELEASE_TODO` 审阅标记。 |
  | `build` | 先确保同仓编译出最新的 `mkfs.erofs`、`ydopen-agent` 与 `ydopen-miniapp.amr`（核对 ELF 头与确定性 `.amr`），再构建桌面端发布包并生成 `SHA256SUMS`。 |
  | `post-release [tag]` | 在已打好的 tag 提交上运行：生成并冻结该版本的 `$YDOPEN_HOME` 测试夹具，开启下一版开发占位 `next`。 |

- **发布说明**放在 `docs/releases/<tag>.md`，同时用作 GitHub Release 正文；草稿顶部带 `RELEASE_TODO` 审阅标记，人审阅并删掉标记前 `check --require-notes` 不通过。发布说明需写明本次是否涉及 `recipeRev` 只读配方变更（绝大多数版本应明确说明“无需重刷系统槽，连接 USB 一键热更新 Agent 即可”）。
- **CI 分两条**：
  - `validate`：在 PR 和推送 `main` 时运行类型检查、全部桌面端单测、Linux 容器内 `ydopen-agent` 单测与 `supervisor` 集成测试、miniapp 字节码往返校验与 `release check`。
  - `publish`：推送 `v*.*.*` tag 时触发，不重跑测试，只确认该提交在 `main` 上的 `validate` 已通过且 `check <tag> --require-notes` 通过，再构建发布物、生成 `SHA256SUMS` 并创建 GitHub Release（已存在的 Release 不覆盖）。因此 tag 必须打在已推送到 `main` 的提交上。
- **已推送的 tag 不移动、不删除。** 校验或构建失败，或发布后发现问题，修好后用下一个版本号重新发布；失败的 tag 照常保留说明并做 `post-release` 收尾。

## 发版前的手动检查

自动化测试无法替代真机 USB 链路与 eMMC 分区交互，改到相关模块时发版前需在实机（有道 X8）走一遍：

- [ ] **macOS USB 接入与自动识别**：在未手动注入额外环境变量的安装包环境下接入词典笔，确认 `ADB_LIBUSB=1` 生效、设备稳定识别不崩。
- [ ] **原厂母盘备份与校验**：对备份目录执行完整 SHA-256 校验通过。
- [ ] **派生镜像刷写与切槽自动固化**（仅在动了刷机、EROFS 打包或 `ModRecipe` 时必测）：刷入对侧闲置槽 → 物理回读 SHA-256 一致 → `--misc=other` 重启进原厂桌面后 `misc` 自动固化且 `ydopen-agent` 在线。
- [ ] **Agent 秒级热更新不断无线 SSH**：保持一条活跃的局域网 `ssh root@<词典笔IP>` 会话，经桌面端执行 USB 热更新 `ydopen-agent`，确认 `/health` 已切到新进程而已有 SSH 会话不断开、19461 端口无句柄占用报错。
- [ ] **词典笔端配套 Miniapp**：安装/覆盖安装 `ydopen-miniapp.amr` 并触发亮屏启动，笔端 `936×280` 界面正常显示且能读取本机 `127.0.0.1:19461` 状态。

测试被跳过不等于通过。看测试输出时，要确认 Linux 容器内的 `tests/supervisor.rs`（6 个进程守护集成用例）确实跑了，而不是只看 macOS 宿主机上的 `running 0 tests`。

## 日常发版（发布脚本就位后）

```sh
npm run release -- prepare X.Y.Z --dry-run
npm run release -- prepare X.Y.Z
# 审阅 docs/releases/vX.Y.Z.md，删掉全部 RELEASE_TODO
npm run release -- check --require-notes
npm run build:assets && npm run check
git add -A && git commit -m "Release vX.Y.Z"
git push origin main
# 等 main 上的 validate 成功
git tag -a vX.Y.Z -m "vX.Y.Z"
git push origin vX.Y.Z
# Actions 成功后，在 tag 上收尾
npm run release -- post-release vX.Y.Z
git add -A && git commit -m "Open development after vX.Y.Z" && git push origin main
```

## 失败与重跑

- 偶发的环境或网络问题：直接在 GitHub Actions 重跑失败的 job，已创建的 Release 不会被覆盖。
- 代码、版本号或发布说明有错：修好以后，用下一个版本号重新 `prepare`。
