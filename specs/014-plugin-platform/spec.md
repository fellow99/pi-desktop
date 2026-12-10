# 014 — 插件机制（plugin-platform）· pi-desktop 落点

> **需求编号:** 014-plugin-platform · **端:** Electron（Windows / macOS / Linux）
> **权威规格:** 父工程 [`../../../specs/014-plugin-platform/spec.md`](../../../specs/014-plugin-platform/spec.md)
> **设计:** 父工程 [`../../../docs/014-插件机制.md`](../../../docs/014-插件机制.md)
> **Status:** Implemented（P1）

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
| UI | pi-web 补丁 `P014-1`（`patches/v0.21.0/0001-plugin-platform.patch`） |
| 依赖 | `@fellow99/pi-desktop-plugin-host`（`file:packages/plugin-host`） |
| 配置根 | `~/.pi-desktop/`（`plugins.json`、`plugins/<id>/`、`plugins-logs/`） |

## 2. 本端特有需求

- **FR-014-D01** 桌面端 MUST 支持 `isolated` 模式（权限硬拒），`inprocess` 亦可选。
- **FR-014-D02** 宿主 MUST 与 pi-web 同进程（Next 路由直调宿主），MUST NOT 引入端口/协议。
- **FR-014-D03** 插件宿主失败 MUST NOT 影响主窗口与会话功能。
- **FR-014-D04** 退出 MUST 无残留插件子进程。

## 3. 验证状态

| 项 | 状态 |
|---|---|
| `tsc --noEmit` | ✅ |
| 补丁 P014-1 apply → 往返 → `next build` → 回退 | ✅ |
| 单元测试（宿主包） | ✅ |
| 功能测试（Windows x64 本机） | ✅ 80/80（单元 56 + 集成 18 + UI 6）；证据 `logs/20261210-1/`（`logs/` 被 .gitignore 忽略，本地留存） |
| 打包态（asar 内宿主 + `ELECTRON_RUN_AS_NODE`） | ⬜ 需独立机器（本会话自身即 pi-desktop） |
