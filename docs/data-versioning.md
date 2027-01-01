# 数据版本与迁移

> **适用范围**：Ydopen 在电脑端 `$YDOPEN_HOME`（默认 `~/.ydopen`）和词典笔端 `/userdisk/ydopen/` 均会留下持久化用户数据。首个公开版本发布之后，所有持久化存储格式的变化都按本文处理。

## 数据分类（Ydopen 具体边界）

1. **源数据（丢了无法找回，只能无损保留或由迁移步骤转换格式）**
   - **`$YDOPEN_HOME/backups/<备份目录>/`**：从真机导出的原厂全量母盘（12 个前置引导/参数分区 + 原厂 `system.erofs`）、由离线 OTA 升级工作流合成的新版原厂全量母盘（清单内附可选 `otaSource` 溯源元数据，记录基线母盘、升级包链与是否含更新 `boot` 镜像）与日常 `userdata.tar.gz` 快照及 `backup-manifest.json`。设备一旦双槽都刷入魔改镜像，本地备份就是**唯一的原厂分区来源**，任何版本升级都严禁改写或删除备份镜像字节，清单格式升级必须向后兼容旧版 `backup-manifest.json`。
   - **`$YDOPEN_HOME/config.json` 与托管密钥（`adb/`、`ssh/`）**：用户设备选择（`selectedSerial`）、自定义 ADB 路径（`customAdbPath`）、黄金母盘关联（`verifiedBackupDir`）、默认备份目录（`defaultBackupParentDir`）、外观主题偏好（`themeMode`）、已配对无线设备列表（`wirelessDevices`，含固定主机公钥与最近 IP），以及桌面端托管的 ADB RSA 密钥（`adb/`）与无线隧道专用 Ed25519 密钥（`ssh/tunnel_ed25519*`，若丢失需通过 USB 重新配对）。
   - **设备端 `/userdisk/ydopen/config/`**：词典笔上的 `services.json`（全部系统服务的开机自启开关）、`services.d/<id>.json`（用户自定义服务的定义）、`services-boot.json`（开机保护记录，丢失无影响）、`ssh/authorized_keys`、SSH 主机密钥（变了会导致用户电脑 `known_hosts` 报警）及 `usb/`（含 `ydopen-adbd` 授权公钥）配置。
2. **派生数据（可从源数据或内置资源重新生成，不做复杂格式迁移，必要时直接重建或热替换）**
   - **`$YDOPEN_HOME/images/<镜像目录>/`**：由「原厂全量母盘 + `ModRecipe`」纯净派生的魔改 `system.erofs` 与 `image-manifest.json`（配方升级时从原厂母盘重新派生新镜像即可）。
   - **`$YDOPEN_HOME/ota-packages/`**：在线取包下载的官方更新包（`<版本>-<MD5>.img`）与未完成的 `.part` 续传文件，合成完成后即可删除（桌面端「备份与镜像」弹层可查看和删除）；目录即唯一来源，不另存索引，包地址不落盘。
   - **`$YDOPEN_HOME/tools/platform-tools/`** 与 **`$YDOPEN_HOME/electron/`**：按 `platformTools.lock.json` 下载的主机 `adb`，以及 Electron `userData`、相册/录音磁盘缓存（`photo-cache/`、`audio-cache/`）与可重建的纯界面 `localStorage` 偏好（如演示脱敏模式、已关闭的备用槽同步提示）。
   - **设备端 `/userdisk/ydopen/bin/ydopen-agent` 与配套 miniapp**：桌面端升级后连接 USB 1 秒推送内置新版覆盖即可（由 `/health` 的 `version` / `protocolEpoch` 驱动，见 `docs/architecture.md` 第 3.3 节）。

## 基本原则

1. **电脑端 `$YDOPEN_HOME` 整份数据只有一个版本**，即最后一次迁移到的桌面端应用版本，不给每个 JSON 文件各定一套独立演进的版本链。
2. **只在相邻的已发布版本之间迁移。** 每对相邻已发布版本之间恰好有一个迁移步骤，数据格式没有变化也写空步骤；跨多版本升级依次执行，不写跨版本捷径。
3. **步骤是纯函数**：输入上一版冻结的快照结构，输出下一版快照结构，不引用会继续变化的现行业务代码。
4. **版本发布后，它的快照和步骤立即冻结**，不再修改、不再删除；开发中的那一步用占位名 `next` 命名，可随意调整，`prepare` 发版时定为正式版本号，`post-release` 开启新的 `next`。
5. **不允许带着数据降级。** `$YDOPEN_HOME` 记录的数据版本比当前桌面端版本更新时，拒绝启动并提示安装新版本，防止旧代码写坏新结构。
6. **存下来的枚举与可选字段要容忍未知值。** 遇到不认识的字段或枚举取值时安全回退默认值，不能让整个配置或备份库列表解码崩溃。
7. **配置键名集中定义**，一旦随公开版本发布就不再挪作他用。
8. **落盘必须原子可恢复**：所有配置与清单写入一律先写同目录 `.tmp-<pid>-<timestamp>` 临时文件再 `rename` 原子替换（与现行 `configStore.ts` 一致）；备份与镜像制作在全部文件写完且 SHA-256 核对通过后，最后一步才写 `*-manifest.json`。

## 设备端格式的兼容边界

设备端不跑桌面端的迁移链，靠两条简洁规则保证跨版本平滑演进：

- **`/etc/ydopen-release`（只读槽键值文本）**：采用行级 `key=value` 纯文本，解析器忽略未知键、缺失的新键按默认值处理，使新版 `ydopen-agent` 与桌面端总能读懂早期配方刷出的只读槽。
- **`/userdisk/ydopen/config/`**：系统服务的开机自启开关统一存于带 `schema` 字段的 `/userdisk/ydopen/config/services.json`（字段与默认值见 [system-services.md](system-services.md) 第 3.3 节；运行期临时状态存于 `/run/ydopen/services-runtime.json`，重启自动清空），SSH 配置为标准 OpenSSH `sshd_config` 与 `authorized_keys`；`ydopen-agent` 读取失败或遇到配置损坏时，一律回退救援安全默认值与内存 `/run/ydopen/` 内置保底配置，绝不因旧配置格式异常而导致 SSH/USB 失联。

## 兜底检查（首次公开发版前落地）

- 每个已发布版本在 `post-release` 时冻结一份合成的 `$YDOPEN_HOME` 测试夹具（含 `config.json`、`backup-manifest.json`、`image-manifest.json` 与最小合成镜像头，不含真实设备序列号或大体积固件）；每次 `npm run check` 都把所有历史夹具迁移到当前版本并核对可读性。
- 发布脚本的 `check` 核对迁移链、步骤、冻结快照、夹具与 git tag 完全一致。
