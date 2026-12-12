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
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import type { Readable } from 'node:stream';

import {
  createPluginHost,
  type PluginHost,
  type PluginHostRegistry,
  type SpawnNodeExecutor,
  type SpawnNodeOptions,
  type SpawnedProcessLike,
} from '@fellow99/pi-desktop-plugin-host';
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
 * Electron 的 UtilityProcess 类型只把 'error' 事件声明进了 typings（'exit' / 'spawn' 未声明），
 * 这里声明实际用到的最小面并做类型桥接（不使用 as any，与 host.ts 的既有桥接口径一致）。
 */
interface ForkedUtilityProcess {
  readonly pid: number | undefined;
  readonly stdout: Readable | null;
  readonly stderr: Readable | null;
  on(event: 'exit', listener: (code: number, signal: NodeJS.Signals) => void): void;
  kill(signal?: NodeJS.Signals): void;
}

/**
 * spawn.node 执行器：utilityProcess.fork 一个生成式 wrapper 脚本，wrapper 把 argv
 * 转交给插件指定的入口（args[0] 为入口文件，其余为参数）。
 *
 * 为什么不能 fork(process.execPath, { env: { ELECTRON_RUN_AS_NODE: '1' } })（R2 已验证）：
 * Electron 自 28 起移除了 ELECTRON_RUN_AS_NODE；从主进程 fork 的子进程实测仍带 electron 运行时
 * 特征（43.7.9，2026-12-12 复查），desktop / hos 均不可用。
 *
 * 诊断加固（20261211-需求 §4 应用内秒退开放项）：
 *   - wrapper 走 CJS + 动态 import 形（独立 Electron 实证存活；ESM 顶层 await 形待真机复核）；
 *   - wrapper import 入口前写 stdout marker，父进程据此区分「wrapper 自身失败」与「入口失败」；
 *   - stdout/stderr 实时转发到宿主日志（不依赖退出后拉取，规避瞬退丢缓冲）；
 *   - 子进程 2s 内退出且未见 marker → 主动记 WARN（应用内 450ms 秒退的真机取证通道）。
 *
 * wrapper 落盘于 <configRoot>/plugins-runtime/spawn-<时间戳>.cjs，退出（含 kill）即删。
 */
function createSpawnNodeExecutor(): SpawnNodeExecutor {
  const wrapperDir = join(homedir(), '.pi-desktop', 'plugins-runtime');
  return async (args: string[], opts?: SpawnNodeOptions) => {
    if (args.length === 0 || args.some((item) => typeof item !== 'string')) {
      throw new Error('invalid_params: spawn.node.args 必须是非空字符串数组（无 shell）');
    }
    const entry = args[0];
    const rest = args.slice(1);
    await mkdir(wrapperDir, { recursive: true });
    const wrapperPath = join(wrapperDir, `spawn-${process.pid}-${Date.now()}.cjs`);
    const crashPath = `${wrapperPath}.crash.log`;
    const wrapper = [
      '// Pi Desktop 插件宿主生成：spawn.node wrapper（勿手改）',
      'const { pathToFileURL } = require("node:url");',
      'const fs = require("node:fs");',
      `const crashFile = ${JSON.stringify(crashPath)};`,
      `const entry = ${JSON.stringify(entry)};`,
      `const rest = ${JSON.stringify(rest)};`,
      'process.argv = [process.execPath, entry, ...rest];',
      'const marker = "spawn-wrapper:ready:" + process.pid + "\\n";',
      'try {',
      '  fs.writeSync(1, marker);',
      '} catch { /* marker 失败不阻断启动，仅影响父进程取证 */ }',
      'import(pathToFileURL(entry).href).catch((error) => {',
      '  const text = error instanceof Error ? `${error.name}: ${error.message}` : String(error);',
      '  // sidecar 文件：任何 stdio 都可能拿不到拒绝文本（utilityProcess 实证），必须落盘取证',
      '  try { fs.writeFileSync(crashFile, `import-failed: ${text}\\n`); } catch { /* noop */ }',
      '  try { fs.writeSync(2, `spawn-wrapper:import-failed: ${text}\\n`); } catch { /* noop */ }',
      '  process.exit(1);',
      '});',
      '',
    ].join('\n');
    await writeFile(wrapperPath, wrapper, 'utf8');
    const startedAt = Date.now();
    let markerSeen = false;
    let child: ForkedUtilityProcess;
    try {
      child = utilityProcess.fork(wrapperPath, [], {
        stdio: 'pipe',
        ...(opts?.cwd ? { cwd: opts.cwd } : {}),
        ...(opts?.env ? { env: { ...process.env, ...opts.env } } : {}),
      }) as unknown as ForkedUtilityProcess;
    } catch (err) {
      await rm(wrapperPath).catch(() => undefined);
      throw new Error(`isolated_spawn_failed: ${describeError(err)}`);
    }
    const proc: SpawnedProcessLike = {
      pid: child.pid ?? 0,
      onOutput(handler: (chunk: string) => void) {
        const stdout = child.stdout;
        const stderr = child.stderr;
        const forward = (text: string): void => {
          if (text.startsWith('spawn-wrapper:ready:')) markerSeen = true;
          handler(text);
          // 实时转发宿主日志：应用内瞬退真机取证不再依赖退出后拉取
          logInfo(`[plugin-host] spawn[${child.pid ?? '?'}] ${text.trim().slice(0, 300)}`);
        };
        if (stdout) stdout.on('data', (chunk: Buffer) => forward(chunk.toString('utf8')));
        if (stderr) stderr.on('data', (chunk: Buffer) => forward(chunk.toString('utf8')));
      },
      onExit(handler: (info: { code: number | null; signal: string | null }) => void) {
        child.on('exit', (code, signal) => {
          void Promise.all([rm(wrapperPath), rm(crashPath)]).then(undefined, (err: unknown) => {
            logWarn(`[plugin-host] spawn wrapper 清理失败：${describeError(err)}`);
          });
          const elapsed = Date.now() - startedAt;
          if (elapsed < 2000 && !markerSeen) {
            const crash = existsSync(crashPath) ? readFileSync(crashPath, 'utf8').trim() : '(sidecar 无 crash 记录——非 import 失败，取证需 sidecar/实时日志进一步定位)';
            logWarn(`[plugin-host] spawn[${child.pid ?? '?'}] ${elapsed}ms 内退出（code=${code}）且未见 wrapper ready marker——wrapper 加载失败取证（§4 开放项）crash=${JSON.stringify(crash)}`);
          }
          handler({ code, signal: signal ?? null });
        });
      },
      kill(signal?: NodeJS.Signals) {
        child.kill(signal ?? 'SIGTERM');
      },
    };
    return proc;
  };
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
        spawnNode: createSpawnNodeExecutor(),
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
