# 014 — 插件机制（plugin-platform）· pi-desktop 落点

> **需求编号:** 014-plugin-platform · **端:** Electron（Windows / macOS / Linux）
> **权威规格:** 父工程 [`../../../specs/014-plugin-platform/spec.md`](../../../specs/014-plugin-platform/spec.md)
> **设计:** 父工程 [`../../../docs/014-插件机制.md`](../../../docs/014-插件机制.md)
> **Status:** Implemented（P1 + 第二轮更新：平台插件维护界面 / 面板重开入口 / Windows npm 安装修复）

## 1. 本端职责

在 Electron **主进程**里托管插件宿主，并把 pi-web 的插件槽位渲染出来。

| 面 | 本端落点 |
|---|---|
| 宿主 | `src/main/plugin-host-service.ts` → `createPluginHost({ platform: "desktop", supportsIsolated: true, ... })` |
| 发布 | `globalThis[Symbol.for("@fellow99/pi-desktop/plugin-host/v1")] = { version: 1, host }`，供同进程 Next 路由取用 |
| 启动 | `src/main/index.ts`：pi-web 就绪（`setStage('就绪')`）之后 `startPluginHost()`；失败只记日志 |
| 退出 | `before-quit` 链：`stopPluginHost()` → 服务端关闭 → 通知停止 |
| 原生能力 | `dialog` / `Notification` / `shell` / `clipboard`（主进程持有；isolated 插件经网关代理） |
| 独立进程 | `utilityProcess.fork()`（Electron 43） |
| UI | pi-web 补丁 `P014-1`（当前基线 `patches/v0.27.0/0001-plugin-platform.patch`；三端共用同一份补丁语义） |
| 依赖 | `@fellow99/pi-desktop-plugin-host`（`file:packages/plugin-host`） |
| 配置根 | `~/.pi-desktop/`（`plugins.json`、`plugins/<id>/`、`plugins-logs/`） |

## 2. 本端特有需求

- **FR-014-D01** 桌面端 MUST 支持 `isolated` 模式（权限硬拒），`inprocess` 亦可选。
- **FR-014-D02** 宿主 MUST 与 pi-web 同进程（Next 路由直调宿主），MUST NOT 引入端口/协议。
- **FR-014-D03** 插件宿主失败 MUST NOT 影响主窗口与会话功能。
- **FR-014-D04** 退出 MUST 无残留插件子进程。

## 2.1 第二轮更新（2027-01-02）

- **FR-014-D05** Windows 下插件安装器 MUST 支持 `npm:` 源安装：经 `cmd.exe /d /s /c` 正确引用执行 `npm.cmd`，不得再出现 `spawn npm ENOENT`（`packages/plugin-host/src/installer.ts`）。
- **FR-014-D06** `Settings › 插件` 维护界面 MUST 通过 P014-1 补丁混合展示平台插件（可添加「平台」保存目标、查看/启停/删除平台插件）；右侧面板标签栏 MUST 提供「插件」重开菜单（详见父工程 FR-014-046/047/048/049）。
- **FR-014-D07** 修改后的 P014-1 补丁 MUST 同步到 ark / android 两工程的 `patches/v0.27.0/0000-plugin-platform.patch`（逐字节一致）。

## 3. 验证状态

| 项 | 状态 |
|---|---|
| `tsc --noEmit` | ✅ |
| 补丁 P014-1 apply → 往返 → `next build` → 回退 | ✅ |
| 单元测试（宿主包） | ✅ |
| 功能测试（Windows x64 本机） | ✅ 80/80（单元 56 + 集成 18 + UI 6）；证据 `logs/20261210-1/`（`logs/` 被 .gitignore 忽略，本地留存） |
| 打包态（asar 内宿主 + `ELECTRON_RUN_AS_NODE`） | ⬜ 需独立机器（本会话自身即 pi-desktop） |
| 第二轮更新（2027-01-02）：plugin-host Windows npm 安装修复 | ✅ 单测（64/64）+ Windows 本机与 Windows x64 VM 真实 `npm:` 安装通过（见 `logs/20270102-2-plugin-platform-r2/`） |
| 第二轮更新：P014-1 平台插件维护界面 + 面板重开入口（含图标菜单按钮） | ✅ 补丁往返 + `prepare-next`/`next build` + Windows x64 VM UI 验证通过 |
