# @fellow99/pi-desktop-plugin-host

Pi Desktop 插件宿主（**契约 v1**）——四端共用：Electron 桌面（`pi-desktop`）、Electron-on-HarmonyOS（`pi-desktop-hos`）、
HarmonyOS ArkWeb（`pi-desktop-ark`）、Android WebView（`pi-desktop-android`）。

- **纯 CommonJS 产物**（`dist/*.js`，无 `"type": "module"`），`tsc` 目标 ES2022；Electron 主进程与 ark/android 的
  node 引导脚本可直接 `require()`。
- **零运行时依赖**：只用 `node:` 内置模块。
- 职责：manifest 解析与校验、配置/密钥存储、安装注册表、安装器（npm/git/local）、双模式网关、插件日志（脱敏 + 轮转）。

---

## 1. 契约概览

插件 = 一个 npm 包（或 git 仓库 / 本地目录），`package.json` 顶层含 `PiDesktop` 标记：

```jsonc
{
  "name": "@foo/bar",
  "version": "1.0.0",
  "type": "module",
  "PiDesktop": {
    "contract": 1,                        // 必填；只接管 === 1 的包，其它值按「非本工程插件」忽略 + WARN
    "node": "./dist/node.js",             // Node 入口（ESM/CJS 均可），必须落在包根内
    "ui": "./ui.js",                      // 面板 UI 模块（自包含单文件），必须在包根内
    "slots": ["panel", "settings"],       // 只允许 panel / settings
    "settings": {                          // 声明式设置分区
      "title": "My Plugin",
      "fields": [
        { "key": "endpoint", "type": "string", "label": "Endpoint", "placeholder": "https://…" },
        { "key": "enabled", "type": "boolean", "label": "Enable", "default": false },
        { "key": "mode", "type": "select", "label": "Mode", "options": [{ "value": "a", "label": "A" }] },
        { "key": "token", "type": "password", "label": "Token" }
      ]
    },
    "permissions": ["config.own", "native.notification"],
    "runtime": "auto"                      // auto（默认）| inprocess | isolated
  }
}
```

插件 id 由 npm 名派生：`@foo/bar` → `foo__bar`，`bar` → `bar`。

`ResolvedManifest`（`resolveManifest(root, pkgJsonText)` 的 ok 分支）：

```ts
{ ok: true; manifest: ResolvedManifest; warnings: string[] } | { ok: false; reason: string }
```

- 无 `PiDesktop` / `contract` 缺失 → `{ ok: false, reason: "not-a-pi-desktop-plugin" }`（**不抛错**）
- `contract !== 1` → `{ ok: false, reason: "unsupported-contract: 2" }`
- `node` / `ui` 路径逃出包根 → `{ ok: false, reason: "path-escapes-root: node" }`
- 未知 `permissions` 项 → 忽略并进入 `warnings`（`unknown-permission: secrets.read`）
- `validateManifest(value)`：null = 合法，否则返回可读错误（错误串必含字段名，如 `missing-field: settings.fields[0].key`）

---

## 2. 用法

宿主侧（壳的 Node 层 / Electron 主进程）：

```ts
import { createPluginHost } from "@fellow99/pi-desktop-plugin-host";

const host = createPluginHost({
  platform: "desktop",                     // desktop | ark | android
  home: os.homedir(),                      // desktop/hos
  // filesDir: context.filesDir,           // ark/android 必填
  agentDir: agentDir,                      // pi 数据目录（插件只读）
  piWebBaseUrl: `http://127.0.0.1:${port}`, // 内嵌 pi-web 源（piweb.fetch 同源基址）
  supportsIsolated: true,                  // ark/android 传 false（isolated 自动降级 inprocess）
  native: {
    showOpenDialog: (options) => dialog.showOpenDialog(options),
    notify: (title, body) => new Notification({ title, body }).show(),
    writeClipboard: (text) => clipboard.writeText(text),
    openExternal: (url) => { void shell.openExternal(url); },
    openPath: (p) => shell.openPath(p),
  },
  isolatedSpawn: (scriptPath) => utilityProcess.fork(scriptPath), // 推荐注入；不注入则自动探测
  // spawn.node 执行器（Electron 端推荐注入；ark/android 不注入 → 插件侧报 capability_unavailable）：
  // 拉起独立 Node 子进程用 utilityProcess wrapper，不要再 fork(process.execPath, { ELECTRON_RUN_AS_NODE })
  // —— Electron 28+ 已移除该 env（43.7.9 实测失效，见 README §4 R2 验证结论）。
  spawnNode: async (args, opts) => { /* 返回 { pid, onOutput, onExit, kill } */ },
  onWarn: (message) => log.warn(message),
});

await host.start();
await host.install("./local-plugin");        // 或 "npm:@foo/bar@1.0.0" / "git:<url>@v1"
const views = await host.list();             // → GET /api/plugins
await host.invoke("foo__bar", "greet", { name: "pi" });
await host.config.set("foo__bar", { endpoint: "https://…" });
const masked = await host.config.masked("foo__bar");
const code = await host.readUiModule("foo__bar"); // → GET /api/plugins/<id>/ui
const { code: uiCode, version } = await host.readUiModuleMeta("foo__bar"); // version → ETag / Cache-Control
host.onEvent(({ plugin, channel, data }) => sse.broadcast({ plugin, channel, data }));
await host.setEnabled("foo__bar", false);    // 热生效：Node 停止 + 标签/分区消失
await host.uninstall("foo__bar", { purge: false }); // 默认保留配置
await host.stop();                           // 退出链里调用，无残留子进程
```

插件 Node 入口（两种运行模式**逐字相同**）：

```js
export default async function (host) {
  host.events.on("ui:greet", (params) => ({ text: `hi ${params.name}` })); // UI invoke("greet") → 这里
  host.piwebBaseUrl;                                                    // 内嵌 pi-web 基址（壳转发，用于直连 /api/*）
  host.events.on("config.changed", (values) => host.log("info", "config changed", values));
  host.events.emit("tick", { count: 1 });       // → SSE / 面板 ctx.on("tick")
  const values = await host.config.get();        // 不含 password 字段
  const token = await host.config.secret("token"); // 插件可读自己的密钥
  const base = host.piwebBaseUrl;               // 内嵌 pi-web 同源基址（只读常量；HTTP 直连内嵌 pi-web 时使用）
  const child = await host.spawn.node(["run", "--config", cfg], { cwd }); // 拉起独立 Node 子进程（manifest 需声明 spawn.node）
  child.onExit((info) => host.log("info", "child exited", info));
  host.native.showOpenDialog({});               // isolated 下按 manifest permissions 硬过滤
  host.onShutdown(() => { /* 1.5s 后强杀 */ });
}
```

插件 UI 模块（`import("@fellow99/pi-desktop-plugin-host/ui")` 取类型）：

```js
export default function mount(el, ctx) {
  const off = ctx.on("tick", (data) => { /* 刷新 */ });
  ctx.invoke("greet", { name: "pi" }).then((result) => { /* … */ });
  return { dispose() { off(); } };
}
```

---

## 3. 网关方法 → 权限表

`filterByPermissions(method, permissions)`：未申报即拒绝（isolated 下 `permission_denied` 硬拒）。
例外：`config.own` 恒授予 —— manifest 未申报时 `resolveManifest` 也会补入（它只读写插件**自己**的配置），且不产生 warning。

| method 前缀 | 需要的权限 | 宿主方法 |
|---|---|---|
| `native.dialog*` | `native.dialog` | `native.dialog.open` |
| `native.notify*` | `native.notification` | `native.notify` |
| `native.clipboard*` | `native.clipboard` | `native.clipboard.write` |
| `native.shell*` | `native.shell-open` | `native.shell.open` / `native.shell.openPath` |
| `native.window*` | `native.window` | `native.window.state` |
| `piweb.*` | `piweb.api` | `piweb.fetch`（只允许内嵌 pi-web 同源） |
| `agentdir.read*` | `agentdir.read` | `agentdir.read` |
| `agentdir.write*` | `agentdir.write` | v1 返回 `capability_unavailable` |
| `fs.read*` / `fs.write*` | `fs.read` / `fs.write` | 钉在 `<configRoot>/plugins/<id>/data/` |
| `net.*` | `net.outbound` | v1 不代发（插件自行出网） |
| `spawn.*` | `spawn.node` | `spawn.node`（argv 数组拉起独立进程，句柄 `{pid, output(), kill(), onExit()}`；`spawn.output` / `spawn.kill` 按 pid 寻址） |
| `config.*` | `config.own`（**恒授予**） | `config.get` / `config.set` / `config.secret` |
| `log.*` / `events.*` | 恒允许 | `log.write` / 事件总线 |

---

## 4. `inprocess` vs `isolated`（权限强制力不同，必须如实告知用户）

| | `inprocess` | `isolated` |
|---|---|---|
| 支持端 | 四端全部 | desktop / hos（Electron `utilityProcess.fork`；`ELECTRON_RUN_AS_NODE` fork 退路已随 Electron 28 移除，实测失效，见 §4 末尾 R2 结论） |
| 权限强制 | **不强制**：只做申报 / 展示 / 告警（同进程插件可 `require("node:fs")`） | **硬拒**：网关按 manifest `permissions` 过滤，未申报 → `permission_denied` + WARN |
| 崩溃隔离 | 无（插件抛错被宿主 try/catch 包住，死循环会卡住该 Node 线程） | 有（子进程退出 → `plugin_exited` 告警，不影响主进程） |
| 通信 | 直接函数调用 | JSON-RPC over IPC，协议形状 `{id,method,params}` / `{id,result}` / `{id,error}` / `{channel,data}`；传输**探测**：有 `process.parentPort`（Electron `utilityProcess`）就用 `parentPort.postMessage` / `on("message", e => e.data)`，否则用 `process.send` / `process.on("message")`（`child_process.fork` 退路） |
| 插件代码 | 逐字相同（宿主 API 是代理对象） | 逐字相同 |

模式裁决：`runtime` 缺省 `auto` → 支持 isolated 则 isolated，否则 inprocess；显式 `isolated` 在不支持端**降级为 inprocess + WARN**
（`runtime_downgraded: …`）；`list()` 的 `mode` 返回实际生效模式。

> 诚实声明：`inprocess` 下权限声明不可强制执行。安装第三方插件等同执行本机代码（与 pi 扩展同一信任模型）。
>
> **R2 验证结论（ELECTRON_RUN_AS_NODE 退路，2026-12-11 桌面真机 spike，Electron 43.7.9）**：
> `fork/spawn(process.execPath, [script], { env: { ELECTRON_RUN_AS_NODE: '1' } })` **不可用**——
> spawn 出的进程仍带 electron 运行时特征（`process.versions.electron` 存在）。Electron 自 28 起移除该 env
> （22 起弃用），desktop / hos 均受影响。独立 Node 子进程统一走宿主注入的 utilityProcess wrapper
> （`host.spawn.node`）。拉起的子进程是「Electron 味 Node」（无 GUI、不参与单实例锁），对纯 Node 代码
> 是超集可用；依赖纯 Node ABI 原生模块或检查 `process.versions.electron` 的代码需自行适配。

---

## 5. 配置根与文件布局

| 端 | `<configRoot>` |
|---|---|
| desktop / hos | `~/.pi-desktop` |
| ark / android | `<filesDir>/pi-desktop` |
| 测试 / 运维覆盖 | 环境变量 `PI_DESKTOP_CONFIG_ROOT`（优先级最高） |

```
<configRoot>/
├─ plugins.json                 安装注册表 {schemaVersion, contract, entries[]}（0600 / 原子写）
├─ plugins-install/<id>/        插件代码（与 pi 的 agentDir 完全隔离）
├─ plugins/<id>/config.json     非密钥配置 {schemaVersion, updatedAt, values}（0600）
├─ plugins/<id>/secrets.json    password 字段（0600，永不进 config.json / load()）
├─ plugins/<id>/data/           插件数据（fs.* 钉在此处）
├─ plugins-runtime/<id>.worker.mjs  isolated 运行时（每次启动重新生成）
└─ plugins-logs/<id>.log        插件日志（脱敏 + 512 KiB 轮转到 .1）
```

配置写入纪律：

- 单一写入者（宿主）+ 串行队列 + 临时文件 rename 原子写 + `0o600`；
- **`set(values)` 是合并（partial update）**：只覆盖传入的键，未提交的键保留（适配设置表单只提交改动项）；
- 类型严格校验、**不做隐式转换**：`config_type_mismatch: <key>`（number ← string 属于错误）；
- 未知 key 丢弃 + WARN；损坏 JSON 按「无配置」处理 + WARN；
- 单文件 > 512 KiB 拒写（`config_too_large`），大数据走 `data/`；
- `password` 值只写 `secrets.json`；`load()` 永不回显，`maskedView()` 只给 `{hasValue:true}`。

---

## 6. 其它约定

- `readUiModule` / `readUiModuleMeta`：realpath + `root` 前缀校验防逃逸、扩展名白名单 `.js/.mjs/.ts/.mts`、上限 2 MiB；
  按 `realpath + mtimeMs + size` 做进程内缓存（≤32 条，按最旧淘汰），`version = sha256(code).slice(0,12)` 供响应头使用。
- `fs.*` / `agentdir.*` 路径守卫：`resolve()` + **存在则 `realpath()`**（与 `readUiModule` 同口径），符号链接逃逸 → `path_escapes_root`。
- 事件总线：单条 `{plugin, channel, data}` 序列化后 > 64 KiB → 改投 `{plugin, channel, data: null, error: "payload_too_large"}` + WARN（不抛错、不丢订阅者）；
  SSE 背压由 pi-web 路由侧负责。
- UI-only 插件（只声明 `ui`、无 `node`）合法：`status: "stopped"`（不加载 Node 侧，不判 `error`）；只有 node 加载/启动失败才 `status: "error"`。
- 安装源：`npm:<spec>` / `git:<url>[@ref|#ref]` / 本地路径；安装即校验 manifest，不合格 `install_rejected: <reason>`。
  npm/git 源装到 `<configRoot>/plugins-install/<id>/`（npm 为其中的 `node_modules/<name>`）；**本地源原地引用**（不拷贝）。
  卸载默认**保留**配置与数据（`purge: true` 才删 `<configRoot>/plugins/<id>/`），本地源目录永不删除。
- 日志脱敏：`token|password|secret|api_key|authorization` 键值、`Bearer/Basic` 凭据、`sk-*`/`ghp_*`/`xox*-` 前缀密钥、PEM 私钥块。
- 无 `as any` / `@ts-ignore` / `@ts-expect-error` / 空 `catch`；所有错误为可读的 `code: detail` 形式。

---

## 7. 开发

```bash
# 本包自身无运行时依赖；构建用工作区 typescript
D:/pi-workspace/pi-desktop/node_modules/.bin/tsc -p tsconfig.json
node --test test/*.test.mjs
D:/pi-workspace/pi-desktop/node_modules/.bin/tsc --noEmit -p tsconfig.json
```

示例插件：`examples/hello-plugin/`（`PiDesktop` manifest + `node.js` 后端 + `ui.js` 面板，可用于 TC-I001..TC-I003 手工验证）。
