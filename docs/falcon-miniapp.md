# Falcon miniapp 开发速查

适用实机：**有道 X8（OS 4.61.0）**。Ydopen 正式配套应用源码在 [apps/device/miniapp/](../apps/device/miniapp/)，打包脚本为 [scripts/build-miniapp.ts](../scripts/build-miniapp.ts)（主机 C 辅助工具在 [toolchains/quickjs/](../toolchains/quickjs/)，编译与打包核心在 [apps/desktop/electron/miniappBuilder.ts](../apps/desktop/electron/miniappBuilder.ts)）。

## 1. 运行环境

- **单宿主进程**：桌面、词典、扫描和自制应用都运行在 `/usr/bin/miniapp` 宿主内，不是独立 Linux 进程。
- **框架与引擎**：Falcon `1.6.3`（`apiVersion = 1`）+ **QuickJS `2020-07-05`**（`bigNum = false`）。
- **不是浏览器 / Node.js**：无 DOM、无完整 CSS、无 npm 运行时；原生模块由宿主按名字注入。
- **屏幕尺寸**：页面逻辑尺寸为横屏 **`936 × 280`**（底层物理屏幕为 `280 × 936`，输入坐标存在旋转关系）。

---

## 2. `.amr` 应用包格式

`.amr` 本质上是 **ZIP 包**，最小结构如下：

```text
app.amr
├── manifest.json   # 应用元数据、桌面入口与成员校验
├── app.js.bin      # 应用入口（QuickJS 字节码，不是源码）
├── index.js.bin    # 页面入口（多模块拆分时其余 *.js.bin 同级平铺于包根目录）
└── app_icon.png    # 桌面图标（X8 原生桌面图标尺寸为 120×120 RGBA PNG）
```

`manifest.json` 关键字段：

| 字段 | 说明 |
| --- | --- |
| `appid` | 应用唯一标识（例如系统桌面 `8080222437664451`，Ydopen 配套应用使用 `8009000000000002`） |
| `appName` / `version` / `icon` | 显示名、版本、图标文件名 |
| `quickjs` | `{"version": "20200705", "bigNum": false}` |
| `meta.otaVersion` | 固件版本元数据（本机 `4.61.0`） |
| `props.supportUnInstall` | 设为 `true` 允许卸载 |
| `props.addDesktop` / `props.Icons` | 桌面显示开关与主题图标映射（启用 `y02_1_platform` / `y18_platform` / `y08_platform` 与 `theme-y02-1` 已实机显示图标） |
| `cert` | 各成员文件的 `{size, md5}` 校验表 |

---

## 3. 最小代码结构

### App 入口（`app.js`）

继承 `$falcon.App`，设置 `meta`（含 `pages: { index: 'index.js' }`、`isSingleJsBundle: false`），并注册 `$falcon.__AppClazz` 与 `$falcon.__loadModuleDefault`。完整示例见 [apps/device/miniapp/src/app.js](../apps/device/miniapp/src/app.js)。

### Page 与组件（`index.js`）

采用类似 Vue 的 `data()` / `methods` / `render(h)` 写法，已验证元素有 `div`、`text`、`scroller`，退出页面调用 `this.$page.finish()`：

```js
const component = {
  data() { return { message: 'Hello X8' }; },
  render(h) {
    return h('div', {
      style: { width: '936px', height: '280px', justifyContent: 'center', alignItems: 'center' }
    }, [
      h('text', { style: { fontSize: '28px', color: '#d9e5ee' } }, [this.message])
    ]);
  }
};

class MainPage extends $falcon.Page {
  onLoad(options) { super.onLoad(options); this.setRootComponent(component); }
  onShow() { super.onShow(); }
  onHide() { super.onHide(); }
  onUnload() { super.onUnload(); }
}
export default MainPage;
```

> 离开前台（`onHide`）不一定立刻销毁组件，按键订阅、定时器、请求等资源应在 `onHide` 和 `onUnload` 中及时释放。

---

## 4. 已验证的原生 JS 模块

| 模块 | 导入方式与已验证用法 | 注意事项 |
| --- | --- | --- |
| `http` | `const { default: http } = await import('http')`<br>`await http.request({ url, method, headers, timeout })` | 返回 `{ body, headers, status }`（实测 `headers` 为空对象）；可直接请求 `127.0.0.1` |
| `fs` | `const { default: fs } = await import('fs')`<br>`await fs.writeFile(absPath, str)` / `await fs.readFile(absPath)` | **必须用可写绝对路径**（如 `/userdisk/...`）；相对路径会报 `ensureParentDir failed` |
| `global` | `const { default: m } = await import('global')`<br>`new m.Global().execShell(cmd)` | 成功返回 `true`，不返回 stdout；原型还枚举到 `startScan`、`translate`、`captureAndSaveToPath`（未实测） |
| `buttonEvent` | `const { default: m } = await import('buttonEvent')`<br>`const b = new m.ButtonEvent(); b.homeButtonPress.on(fn); b.setButtonEventReady(true)` | 回调可收到事件，但**不能拦截系统默认行为**（按 Home 仍会退回桌面）；部分事件名存在原厂拼写差异如 `headButtonRelese` |

另外从原厂 OCR 字节码中观察到 `lookup_word`（`LookupWord`）以及 `ocrStartChanged` / `ocrResultChanged` / `ocrStopChanged` 事件线索，尚未在自制应用中做端到端实测。

---

## 5. 打包、安装与调试

```sh
# 正式构建：自动下载校验 QuickJS 2020-07-05、编译主机工具并打包确定性 .amr（带字节码 inspect 往返校验）
npm run build:miniapp

# 通过无头 CLI 安装 / 卸载配套 miniapp，或查询 / 开关自制应用防清退保护（需已激活 source scripts/dev-env.sh）
npm run ydopen -- install-miniapp
npm run ydopen -- uninstall-miniapp
npm run ydopen -- miniapp-guard status
npm run ydopen -- miniapp-guard enable

# 任意本地 miniapp 源码目录一键编译 .amr 并推送词典笔亮屏调试（桌面端「应用管理 → 开发者快编直推」同源接口）
npm run ydopen -- dev-build-miniapp ./my-falcon-app
# 仅离线编译导出 .amr（不连设备）：
npm run ydopen -- dev-build-miniapp ./my-falcon-app --export ./my-falcon-app.amr --no-push
```

设备端原始命令：

```sh
miniapp_cli install /userdisk/ydopen/stage/ydopen-miniapp.amr    # 成功返回 {"appid":"...","ret":0}
miniapp_cli start 8009000000000002 index                         # 成功返回 {"ret":0}
```

- **宿主日志**：`/userdata/applog/DictPen_*.log`。默认日志级别下 `console.log` 不输出，调试请改用 **`console.warn`**。

---

## 6. 实机踩坑清单

| 现象 | 原因与处理 |
| --- | --- |
| 自制应用联网后被静默卸载 | 原厂桌面（`8080222437664451`）内置 `[AppWhitelistCleaner]`（`cleanUnofficialApps`），联网加载桌面时会请求 `api-overmind.youdao.com/.../appWhitelist` 并调用 `pm.removePackage` 删除所有 `flag` 无系统位（`miniapp_cli install` 装入的应用为 `flag: 16384`）且不在云端白名单内的应用；该逻辑入口会检查原厂预留的 `/userdata/.disable_app_whitelist_clean`，Ydopen 通过 `appWhitelistGuard` 系统服务默认维护该标记文件拦截自动清退（可在桌面端与笔端配套面板的「系统服务」模块随时开关） |
| `miniapp_cli start` 后黑屏 | 页面名**直接传 `index`**，不要按帮助文案传 `--index` |
| 扫描已装应用漏检 | 宿主装包可能落在 `pkg/<appid>/a/` 或 `b/` 子目录下，扫描 `manifest.json` 时 `a/` 和 `b/` 都要检查 |
| 截图全黑 | 设备息屏时截取会全黑，需先亮屏再截图 |
| `$set` 更新数据界面不刷新 | 改为整体替换状态对象 |
| 写文件报 `ensureParentDir failed` | 改用 `/userdisk/` 或 `/userdata/` 下的绝对路径 |
| 日志里出现 `libs/` 不存在的 ERROR | 无内置 `.so` 的纯 JS 应用也会打印该日志，不影响运行 |
| TCP `9307` 端口 | 宿主监听了 `9307` 且有 WebSocket 日志，但 `/json` 无响应，不能当作现成 Chrome DevTools 用 |
