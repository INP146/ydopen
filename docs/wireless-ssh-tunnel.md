# 局域网无线连接与 OpenSSH 隧道架构设计

本文定义 Ydopen 桌面端在不插 USB 数据线时连接设备端 `ydopen-agent` 的无线通信架构、安全模型、第一版（MVP）落地范围与后续演进方向。

> **状态说明**：第一版（MVP）及局域网 UDP 发现信标均已落地（设备端 `AllowTcpForwarding local`、`hostKeyPublic`、受限 `permitopen` + `command="/bin/false"` 公钥与每 14 秒 UDP `19462` 发现/ARP 保活信标，桌面端 `$YDOPEN_HOME/ssh/` 托管 Ed25519 密钥、`ssh2` 本地端口转发隧道、UDP 自动发现、USB 一键配对、无线连接/断开、日常工具箱复用与无线态刷机门禁）。本方案取代早期“在 `ydopen-agent` 内嵌 TLS / HTTPS 并监听 `0.0.0.0`”的设想，设备端 `ydopen-agent` 继续保持**仅监听回环地址 `127.0.0.1:19461`**。

---

## 1. 架构取舍：为什么用 OpenSSH 隧道而非自建 TLS

早期曾评估在 `ydopen-agent` 中引入 `rustls` 与自签证书监听局域网网卡。结合当前架构（`ydopen-agent` 已统一接管 OpenSSH 主机密钥、守护进程与公钥列表，且桌面端已通过本地回环转发端口访问 Agent），改用 **OpenSSH 本地端口转发隧道** 在安全性、体积与工程复杂度上全面占优：

| 维度 | OpenSSH 本地端口转发隧道（采用） | `ydopen-agent` 内嵌 TLS + 自建配对（放弃） |
| --- | --- | --- |
| **设备端网络攻击面** | `ydopen-agent` 继续只监听 `127.0.0.1:19461`，**零新增局域网监听端口** | 需将 root 级 HTTP 控制面暴露至 `0.0.0.0` |
| **加密与鉴权协议** | 复用成熟 OpenSSH（Ed25519 双向公钥 + 加密信道），无需自研配对协议、证书签发与续期 | 需自行设计并长期维护配对码、双向证书固定、Token 吊销与错误处理 |
| **设备端二进制与内存** | **零新增依赖与体积**（复用系统内置 `/usr/sbin/sshd`） | 静态 Rust 增重约 400 KB+ 及额外常驻内存 |
| **桌面端上层业务复用** | 与 `adb forward` 一样产出 `127.0.0.1:<localPort>`，上层 HTTP / 流式传输与同屏代码零协议分叉 | 需维护 HTTP（USB）与 HTTPS（无线）两套客户端、证书校验与鉴权头 |
| **权限最小化** | 专用隧道公钥可通过 `authorized_keys` 选项锁死在 `permitopen="127.0.0.1:19461"`，无法开 shell | 鉴权边界需在 Agent 路由层自行实现与审计 |

---

## 2. 总体通信模型与传输层抽象

有线与无线在传输层完全对称，都只负责把桌面端一个本机随机回环端口映射至词典笔的 `127.0.0.1:19461`：

```mermaid
flowchart LR
    UI["桌面端工具箱 UI<br/>(概览 / 文件 / 应用 / 原厂应用 / 日志 / 同屏)"] --> BACKEND["DesktopBackend"]
    BACKEND --> CLIENT["AgentClient<br/>(统一请求 http://127.0.0.1:&lt;localPort&gt;)"]

    CLIENT --> T1["有线传输：AdbForwardTunnel<br/>adb forward tcp:&lt;port&gt; tcp:19461"]
    CLIENT --> T2["无线传输：SshForwardTunnel<br/>SSH -L 127.0.0.1:&lt;port&gt;:127.0.0.1:19461"]

    T1 -- "USB (ADB)" --> AGENT["词典笔 127.0.0.1:19461<br/>ydopen-agent（仅监听回环）"]
    T2 -- "Wi-Fi (TCP 22, OpenSSH 加密)" --> SSHD["词典笔 /usr/sbin/sshd<br/>(AllowTcpForwarding local)"]
    SSHD -- "本机回环转发" --> AGENT
```

### 核心抽象边界

- 将当前 `apps/desktop/electron/agentClient.ts` 中的 `UsbAgentClient` 与 `DesktopBackend.cachedAgentTunnel` 拆为两层：
  1. **隧道层（`AgentTunnel`）**：只负责建立、保活、探活与关闭 `127.0.0.1:<localPort> → 设备 127.0.0.1:19461` 的转发通道，携带连接模式标识（`transport: 'usb' | 'wireless'`）；
  2. **协议客户端层（`AgentClient`）**：只依赖 `baseUrl`（`http://127.0.0.1:<localPort>`），不感知底层是 ADB 还是 SSH，使文件管理、应用管理、相册、词本、课堂笔记、背单词、设备配置、日志与实时同屏天然兼容无线模式。

---

## 3. 安全模型与零手工配对

无线连接遵循与 `$YDOPEN_HOME/adb/` 相同的**家目录收口 + 双向公钥固定 + 最小权限**原则，不污染用户 `~/.ssh/`，也不依赖用户密码登录：

1. **桌面端托管专用隧道密钥（`$YDOPEN_HOME/ssh/`）**
   - 由 `paths.ts` 统一派生 `$YDOPEN_HOME/ssh/tunnel_ed25519`（`0600`）与 `tunnel_ed25519.pub`；
   - 仅用于桌面端自动建立 Agent 转发隧道，与用户日常终端 SSH 用的 `~/.ssh/*.pub` 互相隔离。
2. **USB 连接时静默自动配对（无需手工抄密码）**
   - 当设备通过 USB 接入且 `ydopen-agent` 在线时，桌面端可一键（或按用户授权自动）完成无线配对：
     - 将 `$YDOPEN_HOME/ssh/tunnel_ed25519.pub` 写入设备 `/userdisk/ydopen/config/ssh/authorized_keys`，并附带 OpenSSH 最小权限选项：
       ```text
       restrict,port-forwarding,permitopen="127.0.0.1:19461",command="/bin/false" ssh-ed25519 AAAA... ydopen-tunnel@<host-id>
       ```
       这些选项只挡住直接打开 shell 和转发其他端口。`ydopen-agent` 的接口具备 root 能力（例如可以上传文件覆盖 `authorized_keys`），所以该私钥泄露等同于 root 凭据泄露，应立即从设备的 `authorized_keys` 中移除对应公钥（见 [system-services.md](system-services.md) 第 7 节）。
     - 通过已信任的 USB 通道读取设备当前的 OpenSSH 主机公钥原文（`ssh_host_ed25519_key.pub`）与指纹、设备唯一标识及当前 `wifiIps`，落盘至本地 `$YDOPEN_HOME/config.json`。
3. **严格主机公钥校验（防局域网 MITM）**
   - 无线建连时必须使用 USB 配对阶段固定的设备主机公钥做严格比对，**绝不做盲目跳过校验（`StrictHostKeyChecking=no`）**；
   - 若局域网中出现 IP 被其他设备占用或主机密钥不匹配，立刻中止连接并向用户明确告警（提示确认 IP 或重插 USB 刷新配对）。
4. **设备端 `sshd_config` 显式约束**
   - 在 `apps/device/agent/src/ssh.rs` 生成默认 `sshd_config` 与内置内存保底配置时，显式写入 `AllowTcpForwarding local`（仅允许本地端口转发，不开放反向远程转发）。

---

## 4. 无线模式的功能边界与安全门禁

无线通道定位为**日常工具箱免插线入口**，严禁触碰物理变砖红线或依赖 ADB 的底层维护链路：

| 类别 | 无线模式（SSH 隧道） | 有线模式（USB ADB） |
| --- | --- | --- |
| **日常工作台**：设备概览、应用管理（含快编直推）、文件管理、悬浮实机同屏与截图 | 可用（同屏延迟/帧率受 Wi-Fi 质量影响） | 可用 |
| **原厂应用**：相册、词本与历史、课堂笔记、背单词、设备配置（Wi-Fi / 家长管控 / 缓存） | 可用 | 可用 |
| **设备日志与服务查看**：多源日志查看/清空、系统服务状态查看、ADB/SSH 公钥管理 | 可用 | 可用 |
| **高风险自断操作**：关闭 OpenSSH 服务、删除当前 Wi-Fi 配置 | 允许但需二次确认并提示将断开当前无线会话 | 可用 |
| **底层与刷机**：首次初始化与原厂 ADB root 接入、分区备份与母盘导出、派生镜像制作、A/B 槽刷写、切槽重启、Agent / `ydopen-adbd` 异常救援 | **禁止**（后端门禁拦截 + 前端置灰提示“请连接 USB 数据线”） | 可用 |

> **说明**：`ydopen-agent` 热更新本身走 HTTP 或文件替换虽理论上可行，但第一版仍限定在有线 USB 模式执行，确保万一热更异常可立即通过 USB / ADB 救援。

---

## 5. 第一版（MVP）已落地范围

第一版聚焦**改动最小、链路最稳、立即可用**的闭环，并同步落地局域网 UDP 发现信标（兼顾 DHCP 换 IP 自动发现与 Wi-Fi/ARP 保活）：

### 5.1 设备端改动（极小）
1. `apps/device/agent/src/ssh.rs`：
   - 默认与保底 `sshd_config` 显式加入 `AllowTcpForwarding local`；
   - `/services/ssh` 补充返回主机公钥原文 `hostKeyPublic`（与已有 `hostKeyFingerprint` 并列），供桌面端在 USB 配对时固定主机身份；提供无 fork 轻量的 `read_beacon_ssh_info()` 给 UDP 信标使用。
2. `apps/device/agent/src/ssh_keys.rs`：
   - 支持写入带 OpenSSH 最小权限选项前缀（`restrict,port-forwarding,permitopen="127.0.0.1:19461",command="/bin/false"`）的公钥行，并在解析、去重、列表展示与删除时正确识别（区分「Ydopen 托管无线隧道密钥」与「用户终端密钥」）。
3. `apps/device/agent/src/beacon.rs`：
   - 仅在 OpenSSH 运行且 `wlan0` 持有 IPv4 地址时，在现有后台守护循环中每约 14 秒向子网定向广播与 `255.255.255.255:19462` 发送极轻量 UDP 信标（仅含 `sshPort`、公开 `hostKeyPublic`、型号与 OS 版本，**零控制接口**），同时刷新无线网卡与局域网 ARP 缓存。

### 5.2 桌面端传输、发现与配对后端
1. **路径与密钥管理**（`paths.ts` + `sshTunnelService.ts`）：
   - 在 `paths.ts` 增加 `sshDir`（`$YDOPEN_HOME/ssh/`），通过 `ssh2` 原生生成并持久化 OpenSSH 格式 Ed25519 密钥对（零外部 `ssh-keygen` 依赖）。
2. **隧道实现选型**：
   - 主进程内嵌纯 JS 的 `ssh2`（固定确切版本号，`allowScripts` 禁用 native 脚本）在本地 `127.0.0.1:0` 建立 TCP 转发监听并按连接 `forwardOut('127.0.0.1', 19461)`：
     - 跨 macOS / Windows / Linux 行为完全一致，不依赖系统 `ssh` 版本、环境变量或 Windows 弹窗抑制；
     - 精确掌握建连超时、主机公钥常量时间比对回调、Keepalive 心跳与断线事件。
3. **局域网 UDP 发现监听**（`wirelessDiscovery.ts`）：
   - 被动监听 UDP `19462`，按固定 `hostKeyPublic` 自动匹配已配对设备并刷新实时 IP（45 秒 TTL 过期清理）。
4. **传输抽象与连接状态机**（`agentClient.ts`、`desktopBackend.ts`、`shared/ipc.ts`）：
   - `UsbAgentClient.forLocalPort()` 与 `requireAgentSession()` 统一承接 `usb` / `wireless` 两种活跃会话；
   - `config.json` 新增 `wirelessDevices` 持久化列表（记录设备标识、型号、最近一次 `wifiIps`、SSH 端口、固定 `hostKeyPublic` / 指纹、上次连接时间，遵循 `docs/data-versioning.md` 原子写入与容错规则）；
   - USB 连接且 Agent 在线时，自动更新已配对设备的最新 `wifiIps`；提供「一键配对无线」动作自动写入受限隧道公钥并固定主机公钥；
   - 未插 USB 时，支持选择已配对设备一键连接（优先使用 UDP 实时发现的 IP，回退上次记住的 IP，也允许手动修改 IP 后连接）；
   - 无线会话期间对依赖 ADB 的后端方法统一在入口处做门禁拦截（返回明确提示错误），防止任何刷机/备份路径在无线态被误调用。

### 5.3 桌面端 UI（克制、不打扰有线主流程）
1. **顶栏状态区分**：连接状态徽章明确区分 `Agent 在线`（USB）与 `无线在线`，无线态提供「断开无线」快捷操作；插上 USB 线后自动保持 USB 优先并接管。
2. **设备概览 / 未连接态入口**：
   - USB 在线时在「无线网络与守护服务」卡片中提供「一键配对无线 / 刷新配对」按钮；
   - 未插 USB 时，首页展示已配对的无线设备卡片（收到 UDP 信标时显示绿色「局域网已发现」徽章与实时 IP，允许编辑 IP、一键「无线连接」或移除配对）。
3. **无线态模块门禁提示**：「系统与备份」等仅限 USB 的操作区在无线模式下统一显示只读提示横幅，不隐藏已有本地备份/镜像库的只读浏览能力。

### 5.4 第一版实机验收清单
- [x] USB 接入后一键完成无线配对：`$YDOPEN_HOME/ssh/tunnel_ed25519` 生成，设备 `authorized_keys` 写入带 `permitopen` 与 `command="/bin/false"` 的受限条目；
- [x] 拔掉 USB 线后点击「无线连接」：通过固定主机公钥校验与本地端口转发连上 `ydopen-agent`，日常工具箱与实时同屏（5GHz 局域网实测表现流畅）可用；
- [x] 无线态安全门禁：在无线模式下前后端均拦截刷机/备份等底层操作并提示插 USB 线；
- [ ] 主机公钥变更拦截：修改本地记录的固定主机公钥后重连，确认明确报错拒绝连接；
- [ ] 无线态下关闭设备 OpenSSH 服务或断掉 Wi-Fi 后，确认桌面端能在心跳超时内准确检测断线并回到未连接状态，无僵尸句柄或端口泄漏。

---

## 6. 未来可做的演进（暂未排期）

以下能力待第一版无线隧道在日常使用中稳定后再按需迭代：

1. **有线 → 无线无感降级**
   - 无线态插上 USB 线目前会在状态刷新时自动升级回有线；后续可在有线日常使用中拔掉数据线时，若设备已配对且局域网可达，自动平滑降级到无线隧道并轻提示，不中断当前浏览页面。
2. **无线专属实时同屏自适应档位**
   - 结合弱网 2.4GHz Wi-Fi 抖动实测数据，按需为无线隧道单独调优同屏采样周期、预览触发阈值或流量节流策略。
3. **多设备无线连接池**
   - 在顶栏设备选择器中统一展示「USB 设备 + 已配对无线设备」并支持多设备快速切换。
4. **笔端 Miniapp 密钥管理与一键吊销**
   - 在词典笔端配套 `Ydopen` miniapp 的「系统服务」页展示已配对的电脑隧道公钥列表，支持在电脑丢失或不再信任时直接从笔端一键撤销。
5. **无 USB 首次配对（可选）**
   - 在已硬化但手头没有数据线的场景下，允许用户通过已知 IP + 一次性密码/笔端 Miniapp 展示的主机指纹确认完成首次无线配对并自动下发受限隧道公钥。
