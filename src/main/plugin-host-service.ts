/**
 * 插件宿主接线（module 014-plugin-platform / desktop 端）。
 *
 * 职责只有三件：
 *   1. 用桌面环境参数创建 `@fellow99/pi-desktop-plugin-host` 的宿主；
 *   2. 把它挂到 versioned global 注册表（`Symbol.for("@fellow99/pi-desktop/plugin-host/v1")`），
 *      供同进程的 pi-web `app/api/platform-plugins/**` 路由直接取用（进程内直调，无端口/协议）；
 *   3. 原生能力桥：Electron 的 dialog / Notification / shell / clipboard 只在主进程可用，
 *      插件（尤其 isolated 模式下的子进程）经网关请求到宿主，再由这里执行。
 *
 * 纪律：
 *   - 启动失败只记日志，绝不阻塞主流程（FR-014-010）；
 *   - 与 pi-web 就绪后的 boot 序解耦：拿到 server URL 才启动（插件要回调 `/api/*`）；
 *   - 纳入退出链（FR-014-014），先 stop 宿主再关服务端。
 */

import { Notification, clipboard, dialog, shell, utilityProcess } from 'electron';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { createPluginHost, type PluginHost, type PluginHostRegistry } from '@fellow99/pi-desktop-plugin-host';
import { describeError, logInfo, logWarn } from './logger';

const REGISTRY_SYMBOL = Symbol.for('@fellow99/pi-desktop/plugin-host/v1');

export type PluginHostRuntimeOptions = {
  /** 内嵌 pi-web 源（`http://127.0.0.1:<port>`）。 */
  piWebBaseUrl: string;
  /** pi 数据目录（插件只读访问）。 */
  agentDir: string;
};

let host: PluginHost | null = null;
let starting: Promise<void> | null = null;

/**
 * isolated 模式的子进程拉起：用 Electron 的 `utilityProcess`（Electron 43 / 37 都有）。
 * 若不可用（例如未来某端裁剪），返回 null 让宿主退回 `RUN_AS_NODE` fork 或 inprocess。
 */
function isolatedSpawn(scriptPath: string): unknown {
  return utilityProcess.fork(scriptPath, [], { stdio: 'pipe' });
}

/**
 * 桌面原生能力桥。每个方法的权限由宿主按 manifest `permissions` 过滤后才到达这里；
 * 这里只做「执行」，不再做权限判断。
 */
const nativeBridge = {
  async showOpenDialog(options?: unknown): Promise<unknown> {
    const properties = (options ?? {}) as { directory?: boolean; multiple?: boolean };
    const result = await dialog.showOpenDialog({
      properties: properties.multiple
        ? ['openFile', 'multiSelections']
        : properties.directory
          ? ['openDirectory']
          : ['openFile'],
    });
    return { canceled: result.canceled, paths: result.filePaths };
  },
  notify(title: string, body: string): void {
    if (!Notification.isSupported()) return;
    new Notification({ title, body }).show();
  },
  writeClipboard(text: string): void {
    clipboard.writeText(text);
  },
  openExternal(url: string): void {
    void shell.openExternal(url).catch((err: unknown) => {
      logWarn(`[plugin-host] 打开外部链接失败：${describeError(err)}`);
    });
  },
  async openPath(path: string): Promise<void> {
    const error = await shell.openPath(path);
    if (error) throw new Error(error);
  },
};

/** 启动宿主（幂等）。失败只记日志并返回，不抛给 boot 链。 */
export function startPluginHost(options: PluginHostRuntimeOptions): Promise<void> {
  if (starting) return starting;
  starting = (async () => {
    try {
      const created = createPluginHost({
        platform: 'desktop',
        home: homedir(),
        agentDir: options.agentDir,
        piWebBaseUrl: options.piWebBaseUrl,
        // 桌面端支持独立进程：权限在网关处可硬拒（FR-014-021/024）。
        supportsIsolated: true,
        native: nativeBridge,
        isolatedSpawn,
        onWarn: (message: string) => logWarn(`[plugin-host] ${message}`),
      });
      await created.start();
      host = created;
      const registry: PluginHostRegistry = { version: 1, host: created };
      (globalThis as Record<PropertyKey, unknown>)[REGISTRY_SYMBOL] = registry;
      const plugins = await created.list().catch(() => []);
      logInfo(
        `[plugin-host] 插件宿主已就绪：${plugins.length} 个插件`
          + `（${plugins.filter((item) => item.enabled).length} 个启用）`
          + `｜配置根 ${join(homedir(), '.pi-desktop')}`,
      );
    } catch (err) {
      logWarn(`[plugin-host] 宿主启动失败（不阻塞主流程）：${describeError(err)}`);
    } finally {
      starting = null;
    }
  })();
  return starting;
}

/** 停止宿主（退出链调用；幂等）。 */
export async function stopPluginHost(): Promise<void> {
  const current = host;
  if (!current) return;
  host = null;
  try {
    (globalThis as Record<PropertyKey, unknown>)[REGISTRY_SYMBOL] = undefined;
  } catch (err) {
    logWarn(`[plugin-host] 清理全局注册表失败：${describeError(err)}`);
  }
  try {
    await current.stop();
    logInfo('[plugin-host] 插件宿主已停止');
  } catch (err) {
    logWarn(`[plugin-host] 停止宿主失败（继续退出）：${describeError(err)}`);
  }
}

/** 宿主是否在运行（退出链 needCleanup 判定用）。 */
export function isPluginHostActive(): boolean {
  return host !== null;
}
