# AI 协作检查清单

本清单记录 Ydopen 对照项目协作规范的落地状态，供日常迭代与首次公开发版前定期复查。

## 1. 上下文准确：AI 不用猜
**问题**：AI 先在仓库里乱翻，或者按过时的文档行事。
- [x] `AGENTS.md` 有按功能组织的结构索引，每个关键文件或目录都写了“负责什么”（并标明了现行代码与 `docs/architecture.md` 目标架构的落地进度）
- [x] 一个文件只放一个主要职责，文件名就能看出内容（主进程按服务拆在 `apps/desktop/electron/`，渲染层按模块/组件拆在 `apps/desktop/src/`）
- [x] 专题设计放在 `docs/`（`architecture.md`、`overview.md`、`falcon-miniapp.md`、`release.md`、`data-versioning.md`），`AGENTS.md` 只放索引与硬性规则
- [x] 写明了“文档跟代码同一次提交改”，并且没有交接/现状类汇总文档
- [x] `CLAUDE.md` 只写 `@AGENTS.md`，各个 AI 工具读的是同一份

## 2. 写了“为什么”
**问题**：AI 把有意的设计当成 bug 去“修”，或者重新走一遍已经放弃的方案。
- [x] 固定版本、绕开限制的写法、放弃的方案，旁边都写了原因（如 QuickJS `2020-07-05`、同仓锁步内置三端产物、不从活动槽叠补丁、只读槽不做运行时 `bind mount`）
- [x] 有“设计原则（教训）”一节，写法是“发生了什么 → 由此得出的规则”
- [x] 有“已知坑”一节，写现象、实测环境、怎么绕开或怎么排查（旧版 `adbd` 三处协议缺陷、macOS `ADB_LIBUSB=1`、有道定制 `misc` 固化字段、`$6$` 单引号转义、Falcon `a/b` 包目录等）

## 3. 出错有兜底
**问题**：AI 的错误要等用户踩到了才发现。
- [x] 列出了不可逆的东西（真机引导分区与活动系统槽、硬化设备的双通道救援保底、本机黄金母盘备份与 `$YDOPEN_HOME` 存储格式）
- [x] 高危分区与危险命令有自动拦截与单测兜底（`partitionSafety.ts` + `partitionSafety.test.ts` + `hardPersistenceService.test.ts` + Linux 容器内 `tests/supervisor.rs`）
- [ ] 已发布版本的 `$YDOPEN_HOME` 持久化数据留作测试夹具（待首个公开版本发版前连同迁移链落地）

## 4. 知道该跑什么测试
**问题**：每次都跑全量太慢，只跑一部分又会漏。
- [x] 有“改动范围 → 命令”的分级表，明确指出 `tests/supervisor.rs` 只在 Linux 构建容器（`npm run build:device`）中执行，并要求收尾跑完整测试
- [x] 写了快速迭代的办法（单跑某个 `vitest` 文件、本机 `cargo test`）
- [x] 有免开 GUI 窗口自动验证后端的钩子（`npm run ydopen -- <子命令>` 调同一个 `DesktopBackend`，配合 `YDOPEN_HOME=.local/try/<名字>` 隔离家目录）

## 5. 自主边界清楚
**问题**：AI 要么事事都问，要么越权去做。
- [x] 写了“可以直接做、不用问”的事（`.local/try/` 隔离试验、构建、只读查设备状态）
- [x] 写了“必须由用户决定”的事（一切真机写入/刷槽/切槽/重启/热更、动 `.dev/home/backups/` 真机备份、定版本号/打 tag/发布、提交与推送）
- [x] 写了哪些状态“看起来不对，但是有意为之，不要去改”（开发期版本号不动、原厂 `/Version` 不篡改、`--misc=now` 后 `successful_boot` 仍为 `0` 等）

## 6. 结构对 AI 友好
**问题**：改动范围大且模糊，容易漏改，也容易冲突。
- [x] 新建或移动文件由 `tsconfig.*.json` glob 自动纳入，不用手改工程文件列表
- [x] 同一件事只有一个事实来源（电脑端路径只在 `paths.ts` 计算；`YDOPEN_HOME` 未设置时由 `scripts/check-env.mjs` 与 `main.ts` 直接拦住）
- [ ] 版本号与配置键名完全收口为一处（待首次发版前按 `docs/release.md` 统一收口版本号注入）

## 7. 流程可以照着执行
**问题**：提交、升级依赖、发布这些步骤每次都靠临场判断，AI 和人的做法不一致。
- [x] `AGENTS.md` 的“流程”一节写了：一次改动的收尾顺序、提交规范（英文祈使句写行为变化）、大改动分步做、外部工具链固定版本与 SHA-256
- [x] `docs/release.md` 写明了单一版本号事实来源、与 `protocolEpoch` / `recipeRev` 的正交边界及发版手动检查清单
- [ ] 发布脚本（`prepare / check / build / post-release`）与 `RELEASE_TODO` 审阅门禁（首次发版前按 `docs/release.md` 实现）
- [ ] CI 分为 `validate`（PR / `main`）和 `publish`（tag）（首次发版前实现）
- [ ] `$YDOPEN_HOME` 迁移链实现与夹具校验（规范已写入 `docs/data-versioning.md`，首次发版前落地代码）

## 8. 反馈会沉淀
**问题**：同样的纠正要说很多遍。
- [x] 架构演进中踩过的弯路与硬件实测坑位已沉淀进 `AGENTS.md`（设计原则与已知坑）
- [x] `AGENTS.md` 根文件保持索引粒度，长篇硬件参数、架构图与 JSAPI 细节下沉在 `docs/`
