// PluginHost：装配 manifest 校验、配置存储、注册表、安装器、网关与日志（契约 v1）
import { createHash } from "node:crypto";
import { mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { dirname, extname, join, relative, resolve } from "node:path";
import { createConfigStore, type PluginConfigStore } from "./config-store";
import {
  createInProcessGateway,
  createIsolatedGateway,
  resolveIsolatedSpawn,
  resolveRuntimeMode,
  type GatewayHostHandlers,
  type GatewayMode,
  type IsolatedSpawn,
  type NativeBridge,
  type PluginGateway,
  type SpawnNodeExecutor,
  type SpawnNodeOptions,
  type SpawnedProcessLike,
} from "./gateway";
import {
  installPlugin,
  readPluginPackageJson,
  resolveInstallRoot,
  uninstallPlugin,
  type InstallerOptions,
} from "./installer";
import { createPluginLogger, describeError, type LogLevel, type PluginLogger } from "./logger";
import {
  describeValue,
  isRecord,
  resolveManifest,
  type Permission,
  type PluginRuntime,
  type PluginSettingsSpec,
  type PluginSlot,
  type ResolvedManifest,
} from "./manifest";
import { isErrnoException, isPathInside, pluginDataDir, pluginRuntimeDir, resolveConfigRoot, type PlatformKind } from "./paths";
import { createPluginRegistry, type PluginRecord, type PluginRegistry } from "./registry";

/** UI 模块供给上限（契约 FR-014-033） */
export const UI_MODULE_MAX_BYTES = 2 * 1024 * 1024;
/** UI 模块扩展名白名单（.ts/.mts 由 pi-web 侧 stripTypeScriptTypes 处理） */
export const UI_MODULE_EXTENSIONS: readonly string[] = [".js", ".mjs", ".ts", ".mts"];
/** fs.read 单次读取上限（防把配置目录当数据库） */
export const FS_READ_MAX_BYTES = 1024 * 1024;
/** 事件总线单条事件上限：`{plugin, channel, data}` 序列化后 64 KiB，超过降级为 payload_too_large */
export const PLUGIN_EVENT_MAX_BYTES = 64 * 1024;
/** UI 模块进程内缓存条目上限（超过按最旧淘汰） */
export const UI_MODULE_CACHE_MAX_ENTRIES = 32;

/** UI 模块缓存条目（键为 realpath；mtimeMs + size 判失效，version 供响应用） */
export interface UiModuleCacheEntry {
  code: string;
  version: string;
  mtimeMs: number;
  size: number;
}

export interface UiModuleCache {
  readonly size: number;
  get(key: string): UiModuleCacheEntry | undefined;
  set(key: string, entry: UiModuleCacheEntry): void;
  clear(): void;
}

/**
 * UI 模块的进程内缓存（`realpath` 为键，`mtimeMs + size` 判失效）。
 * 条目数超过 `maxEntries` 时淘汰 `mtimeMs` 最旧的条目（同 mtimeMs 按插入先后）。
 */
export function createUiModuleCache(maxEntries: number = UI_MODULE_CACHE_MAX_ENTRIES): UiModuleCache {
  const entries = new Map<string, UiModuleCacheEntry>();
  return {
    get size(): number {
      return entries.size;
    },
    get(key: string): UiModuleCacheEntry | undefined {
      return entries.get(key);
    },
    set(key: string, entry: UiModuleCacheEntry): void {
      entries.delete(key);
      entries.set(key, entry);
      while (entries.size > Math.max(1, maxEntries)) {
        let oldestKey: string | null = null;
        let oldestMtimeMs = Number.POSITIVE_INFINITY;
        for (const [candidateKey, candidate] of entries) {
          if (candidate.mtimeMs < oldestMtimeMs) {
            oldestMtimeMs = candidate.mtimeMs;
            oldestKey = candidateKey;
          }
        }
        if (oldestKey === null) return;
        entries.delete(oldestKey);
      }
    },
    clear(): void {
      entries.clear();
    },
  };
}

/** `sha256(code)` 前 12 位（调用方放到响应头 / ETag） */
export function uiModuleVersion(code: string): string {
  return createHash("sha256").update(code, "utf8").digest("hex").slice(0, 12);
}

export type PluginStatus = "running" | "stopped" | "error";

export interface PluginListView {
  id: string;
  name: string;
  version: string;
  description: string | null;
  slots: PluginSlot[];
  settings: PluginSettingsSpec | null;
  /** manifest 声明的运行模式 */
  runtime: PluginRuntime;
  /** 实际生效模式（isolated 不可用端会降级为 inprocess） */
  mode: GatewayMode;
  /** 权限清单：给 UI 做安装/启用的知情展示 */
  permissions: Permission[];
  enabled: boolean;
  status: PluginStatus;
  error?: string;
}

export interface PluginHostEvent {
  plugin: string;
  channel: string;
  data: unknown;
  /** 事件被降级投递时的原因（payload_too_large / payload_unserializable） */
  error?: string;
}

export interface CreatePluginHostOptions {
  platform: PlatformKind;
  home: string;
  filesDir?: string;
  /** pi 数据目录（插件只读） */
  agentDir: string;
  /** 内嵌 pi-web 源（piweb.fetch 的同源基址） */
  piWebBaseUrl: string;
  /** 本端是否具备独立进程能力（Electron utilityProcess / fork 退路） */
  supportsIsolated: boolean;
  native: NativeBridge;
  /** 可选：注入 isolated spawn（Electron 主进程推荐注入 utilityProcess.fork 包装） */
  isolatedSpawn?: (scriptPath: string) => unknown;
  /** 可选：注入 spawn 执行器（Electron 端用 utilityProcess 包装；ark/android 不注入 → spawn.node 报 capability_unavailable） */
  spawnNode?: SpawnNodeExecutor;
  onWarn?: (message: string) => void;
}

export interface PluginHostConfigApi {
  get(pluginId: string): Promise<Record<string, unknown>>;
  set(pluginId: string, values: Record<string, unknown>): Promise<void>;
  masked(pluginId: string): Promise<Record<string, unknown>>;
}

/**
 * versioned global 注册表条目（`Symbol.for("@fellow99/pi-desktop/plugin-host/v1")`）。
 * 壳把宿主挂到 globalThis，同进程的 pi-web 路由（`/api/platform-plugins/**`）直接取用，无端口/协议。
 */
export interface PluginHostRegistry {
  version: 1;
  host: PluginHost;
}

export interface PluginHost {
  start(): Promise<void>;
  stop(): Promise<void>;
  list(): Promise<PluginListView[]>;
  invoke(pluginId: string, method: string, params?: unknown): Promise<unknown>;
  config: PluginHostConfigApi;
  onEvent(listener: (event: PluginHostEvent) => void): () => void;
  /** 返回插件 UI 模块源码（root 约束 + 2 MiB + 扩展名白名单） */
  readUiModule(pluginId: string): Promise<string>;
  /** 返回插件 UI 模块源码与版本号（version = sha256(code).slice(0,12)，供响应头使用） */
  readUiModuleMeta(pluginId: string): Promise<{ code: string; version: string }>;
  install(source: string): Promise<{ id: string; version: string }>;
  uninstall(id: string, opts?: { purge?: boolean }): Promise<void>;
  setEnabled(id: string, enabled: boolean): Promise<void>;
}

interface PluginState {
  record: PluginRecord;
  manifest: ResolvedManifest | null;
  manifestError: string | null;
  mode: GatewayMode;
  gateway: PluginGateway | null;
  /** spawn.node 拉起的进程（pid → 句柄 + 输出缓冲）；插件停用时全部 kill */
  spawned: Map<number, { proc: SpawnedProcessLike; buffer: string }>;
  logger: PluginLogger;
  config: PluginConfigStore;
  status: PluginStatus;
  error: string | null;
}

function requireRecord(params: unknown, method: string): Record<string, unknown> {
  if (!isRecord(params)) throw new Error(`invalid_params: ${method} 需要对象参数`);
  return params;
}

function readString(record: Record<string, unknown>, key: string, method: string): string {
  const value = record[key];
  if (typeof value !== "string" || value === "") throw new Error(`invalid_params: ${method}.${key}`);
  return value;
}

function readLogLevel(value: unknown): LogLevel {
  return value === "debug" || value === "info" || value === "warn" || value === "error" ? value : "info";
}

/** spawn.node 输出缓冲上限（与网关侧一致：超出保留尾部） */
const SPAWN_OUTPUT_MAX_BYTES = 1024 * 1024;

/** 向插件侧投递事件（isolated：转发 worker；inprocess：本地总线直投） */
function emitToPlugin(state: PluginState, channel: string, data: unknown): void {
  state.gateway?.emit(channel, data);
}

/** realpath，目标不存在（含符号链接断层）时返回 null（host 与 pi-web 共用口径） */
export async function realpathIfExists(target: string): Promise<string | null> {
  try {
    return await realpath(target);
  } catch (error) {
    if (isErrnoException(error) && typeof error.code === "string") {
      if (error.code === "ENOENT" || error.code === "ENOTDIR" || error.code === "ELOOP") return null;
    }
    throw new Error(`path_realpath_failed: ${target}: ${describeError(error)}`);
  }
}

/** 目标不存在时回溯到最近的已存在祖先的 realpath，再拼回剩余（不存在的）路径 */
export async function realpathNearestExisting(target: string): Promise<string> {
  let current = target;
  for (;;) {
    const resolved = await realpathIfExists(current);
    if (resolved !== null) {
      if (current === target) return resolved;
      return join(resolved, relative(current, target));
    }
    const parent = dirname(current);
    if (parent === current) return target;
    current = parent;
  }
}

/**
 * 把相对路径钉在 root 内：`resolve()` 后**存在则再走 `realpath()`**（与 readUiModule 同口径），
 * 防符号链接逃逸；目标尚不存在时以最近已存在祖先的 realpath 为准。
 * 越界抛 `path_escapes_root: <label>`（label 用调用方的方法名，便于定位）。
 */
export async function resolveWithinRoot(baseDir: string, relativePath: string, label: string): Promise<string> {
  const absoluteBase = resolve(baseDir);
  const absolute = resolve(absoluteBase, relativePath);
  if (!isPathInside(absoluteBase, absolute)) throw new Error(`path_escapes_root: ${label}`);
  const realBase = await realpathNearestExisting(absoluteBase);
  const realTarget = await realpathNearestExisting(absolute);
  if (!isPathInside(realBase, realTarget)) throw new Error(`path_escapes_root: ${label}`);
  return absolute;
}

export function createPluginHost(options: CreatePluginHostOptions): PluginHost {
  const root = resolveConfigRoot({ platform: options.platform, home: options.home, filesDir: options.filesDir });
  /** 宿主级告警出口（默认静默，调用方应注入日志） */
  const warn = (message: string): void => {
    options.onWarn?.(message);
  };
  const registry: PluginRegistry = createPluginRegistry(root, { onWarn: warn });
  const states = new Map<string, PluginState>();
  const listeners = new Set<(event: PluginHostEvent) => void>();
  /** UI 模块缓存（realpath → 代码 + mtimeMs/size + version） */
  const uiModuleCache = createUiModuleCache(UI_MODULE_CACHE_MAX_ENTRIES);
  let isolatedSpawnPromise: Promise<IsolatedSpawn> | null = null;
  let started = false;

  /** 事件序列化后的 UTF-8 字节数；不可序列化（如循环引用）时返回 null */
  function measureEventBytes(event: PluginHostEvent): number | null {
    let serialized: string;
    try {
      serialized = JSON.stringify(event);
    } catch (error) {
      warn(`plugin_event_payload_unserializable: ${event.plugin}/${event.channel}: ${describeError(error)}`);
      return null;
    }
    return Buffer.byteLength(serialized, "utf8");
  }

  /**
   * 插件 → 宿主事件分发。
   * 单条事件序列化后超过 `PLUGIN_EVENT_MAX_BYTES`（64 KiB）时**不抛错**：改投
   * `{plugin, channel, data: null, error: "payload_too_large"}` 并记一条告警，订阅者不丢。
   * 背压不在本层做（SSE 侧的背压由 pi-web 路由负责，本层只做大小上限）。
   */
  function broadcast(event: PluginHostEvent): void {
    let delivered: PluginHostEvent = event;
    const bytes = measureEventBytes(event);
    if (bytes === null) {
      delivered = { plugin: event.plugin, channel: event.channel, data: null, error: "payload_unserializable" };
    } else if (bytes > PLUGIN_EVENT_MAX_BYTES) {
      warn(
        `plugin_event_payload_too_large: ${event.plugin}/${event.channel} ${bytes} bytes > ${PLUGIN_EVENT_MAX_BYTES}（已改投 data:null error:payload_too_large）`,
      );
      delivered = { plugin: event.plugin, channel: event.channel, data: null, error: "payload_too_large" };
    }
    for (const listener of Array.from(listeners)) {
      try {
        listener(delivered);
      } catch (error) {
        warn(`event_listener_error: ${describeError(error)}`);
      }
    }
  }

  /** 未完成的日志写入（stop 时等完，避免退出后仍有写入重建 plugins-logs 目录） */
  const pendingLogWrites = new Set<Promise<void>>();

  function trackLogWrite(promise: Promise<void>): void {
    pendingLogWrites.add(promise);
    void promise.then(
      () => {
        pendingLogWrites.delete(promise);
      },
      () => {
        pendingLogWrites.delete(promise);
      },
    );
  }

  async function flushLogWrites(): Promise<void> {
    if (pendingLogWrites.size === 0) return;
    await Promise.allSettled(Array.from(pendingLogWrites));
  }

  function getIsolatedSpawn(): Promise<IsolatedSpawn> {
    if (!isolatedSpawnPromise) isolatedSpawnPromise = resolveIsolatedSpawn(options.isolatedSpawn, warn);
    return isolatedSpawnPromise;
  }

  function installerOptions(): InstallerOptions {
    return {
      root,
      platform: options.platform,
      supportsIsolated: options.supportsIsolated,
      onWarn: warn,
      onLog: (message) => warn(`installer: ${message}`),
    };
  }

  async function loadState(record: PluginRecord): Promise<PluginState> {
    const installRoot = resolveInstallRoot(root, record);
    let manifest: ResolvedManifest | null = null;
    let manifestError: string | null = null;
    try {
      const pkgJsonText = await readPluginPackageJson(installRoot);
      const resolved = resolveManifest(installRoot, pkgJsonText);
      if (resolved.ok) {
        manifest = resolved.manifest;
        for (const warning of resolved.warnings) warn(`plugin ${record.id}: ${warning}`);
      } else {
        manifestError = resolved.reason;
      }
    } catch (error) {
      manifestError = describeError(error);
    }

    const fields = manifest?.settings?.fields ?? [];
    const config = createConfigStore({
      root,
      pluginId: record.id,
      fields,
      onWarn: (message) => warn(`plugin ${record.id}: ${message}`),
    });
    const logger = createPluginLogger({ root, pluginId: record.id, onWarn: warn });
    const runtime = resolveRuntimeMode(manifest?.runtime ?? record.runtime, options.supportsIsolated);
    if (runtime.warning) warn(`plugin ${record.id}: ${runtime.warning}`);

    const state: PluginState = {
      record,
      manifest,
      manifestError,
      mode: runtime.mode,
      gateway: null,
      spawned: new Map(),
      logger,
      config,
      status: "stopped",
      error: manifestError,
    };
    if (manifestError) {
      state.status = "error";
      warn(`plugin ${record.id}: manifest 不可用：${manifestError}`);
    }
    return state;
  }

  async function ensureState(record: PluginRecord): Promise<PluginState> {
    const existing = states.get(record.id);
    if (existing) return existing;
    const state = await loadState(record);
    states.set(record.id, state);
    return state;
  }

  async function startPlugin(state: PluginState): Promise<void> {
    if (!state.record.enabled) {
      state.status = "stopped";
      return;
    }
    const manifest = state.manifest;
    if (!manifest) {
      state.status = "error";
      return;
    }
    if (!manifest.node) {
      // UI-only 插件（只声明 ui、没有 node）是合法的：不加载 Node 侧，状态 stopped（不是 error）。
      // 只有 node 加载/启动失败才记 error。
      if (manifest.ui) {
        state.status = "stopped";
        state.error = "manifest_missing_node_entry: 只有 UI 模块，未加载 Node 侧";
        return;
      }
      state.status = "error";
      state.error = "manifest_missing_node_entry: 声明了插件但 PiDesktop.node 缺失";
      warn(`plugin ${state.record.id}: ${state.error}`);
      return;
    }
    if (state.gateway) return;

    const handlers: GatewayHostHandlers = {
      handle: (method: string, params: unknown) => handleCapability(state, method, params),
    };
    const common = {
      pluginId: state.record.id,
      piwebBaseUrl: options.piWebBaseUrl,
      manifest,
      entryPath: manifest.node,
      handlers,
      permissions: manifest.permissions,
      spawnNode: options.spawnNode,
      onEvent: (channel: string, data: unknown) => {
        broadcast({ plugin: state.record.id, channel, data });
      },
      onLog: (level: LogLevel, message: string, data?: unknown) => {
        trackLogWrite(state.logger.write(level, message, data));
      },
      onWarn: (message: string) => warn(`plugin ${state.record.id}: ${message}`),
    };

    const gateway: PluginGateway =
      state.mode === "isolated"
        ? createIsolatedGateway({
            ...common,
            workerScriptPath: join(pluginRuntimeDir(root), `${state.record.id}.worker.mjs`),
            spawn: await getIsolatedSpawn(),
          })
        : createInProcessGateway(common);

    try {
      await gateway.start();
      state.gateway = gateway;
      state.status = "running";
      state.error = null;
    } catch (error) {
      state.status = "error";
      state.error = describeError(error);
      warn(`plugin ${state.record.id}: 启动失败：${state.error}`);
    }
  }

  async function stopPlugin(state: PluginState): Promise<void> {
    const gateway = state.gateway;
    state.gateway = null;
    // 插件停用：kill 其 spawn.node 拉起的全部进程（无残留子进程，FR-014-014 同口径）
    for (const entry of Array.from(state.spawned.values())) {
      try {
        entry.proc.kill();
      } catch (error) {
        warn(`plugin ${state.record.id}: spawn kill 失败：${describeError(error)}`);
      }
    }
    state.spawned.clear();
    if (gateway) {
      try {
        await gateway.stop();
      } catch (error) {
        warn(`plugin ${state.record.id}: 停止失败：${describeError(error)}`);
      }
    }
    state.status = state.manifestError ? "error" : "stopped";
  }

  async function requireState(pluginId: string): Promise<PluginState> {
    const existing = states.get(pluginId);
    if (existing) return existing;
    const record = await registry.get(pluginId);
    if (!record) throw new Error(`plugin_not_found: ${pluginId}`);
    return ensureState(record);
  }

  async function applyConfigSet(state: PluginState, values: Record<string, unknown>): Promise<void> {
    await state.config.set(values);
    const snapshot = await state.config.load();
    state.gateway?.emit("config.changed", snapshot);
    broadcast({ plugin: state.record.id, channel: "config.changed", data: snapshot });
  }

  function pluginDataRoot(state: PluginState): string {
    return pluginDataDir(root, state.record.id);
  }

  async function resolvePluginPath(state: PluginState, relativePath: unknown, method: string): Promise<string> {
    if (typeof relativePath !== "string" || relativePath.trim() === "") {
      throw new Error(`invalid_params: ${method}.path`);
    }
    return resolveWithinRoot(pluginDataRoot(state), relativePath, method);
  }

  async function readTextWithin(baseDir: string, relativePath: unknown, method: string): Promise<string> {
    if (typeof relativePath !== "string" || relativePath.trim() === "") {
      throw new Error(`invalid_params: ${method}.path`);
    }
    const absolute = await resolveWithinRoot(baseDir, relativePath, method);
    let info;
    try {
      info = await stat(absolute);
    } catch (error) {
      throw new Error(`read_failed: ${absolute}: ${describeError(error)}`);
    }
    if (!info.isFile()) throw new Error(`read_failed: ${absolute} 不是文件`);
    if (info.size > FS_READ_MAX_BYTES) throw new Error(`payload_too_large: ${absolute} 超过 ${FS_READ_MAX_BYTES} bytes`);
    return readFile(absolute, "utf8");
  }

  function resolvePiwebUrl(path: unknown): string {
    if (typeof path !== "string" || path.trim() === "") throw new Error("invalid_params: piweb.fetch.path");
    const base = options.piWebBaseUrl.replace(/\/+$/, "");
    if (path.startsWith("http://") || path.startsWith("https://")) {
      if (!path.startsWith(base)) {
        throw new Error(`invalid_params: piweb.fetch 只允许访问内嵌 pi-web（${base}）`);
      }
      return path;
    }
    if (!path.startsWith("/")) throw new Error('invalid_params: piweb.fetch.path 必须以 "/" 开头');
    return `${base}${path}`;
  }

  async function piwebFetch(params: unknown): Promise<{ status: number; headers: Record<string, string>; body: string }> {
    const record = requireRecord(params, "piweb.fetch");
    const target = resolvePiwebUrl(record["path"]);
    const rawInit = isRecord(record["init"]) ? record["init"] : {};
    const init: RequestInit = {};
    if (typeof rawInit["method"] === "string") init.method = rawInit["method"];
    if (typeof rawInit["body"] === "string") init.body = rawInit["body"];
    if (isRecord(rawInit["headers"])) {
      const headers: Record<string, string> = {};
      for (const [key, value] of Object.entries(rawInit["headers"])) {
        if (typeof value === "string") headers[key] = value;
      }
      init.headers = headers;
    }
    const response = await fetch(target, init);
    const headers: Record<string, string> = {};
    response.headers.forEach((value, key) => {
      headers[key] = value;
    });
    return { status: response.status, headers, body: await response.text() };
  }

  async function handleCapability(state: PluginState, method: string, params: unknown): Promise<unknown> {
    switch (method) {
      case "config.get":
        return state.config.load();

      case "config.set": {
        const values = requireRecord(params, method);
        await applyConfigSet(state, values);
        return null;
      }

      case "config.secret": {
        const record = requireRecord(params, method);
        const key = readString(record, "key", method);
        return (await state.config.secret(key)) ?? null;
      }

      case "log.write": {
        const record = requireRecord(params, method);
        const level = readLogLevel(record["level"]);
        const message = typeof record["message"] === "string" ? record["message"] : describeValue(record["message"]);
        await state.logger.write(level, message, record["data"]);
        return null;
      }

      case "native.dialog.open": {
        const bridge = options.native.showOpenDialog;
        if (typeof bridge !== "function") throw new Error("capability_unavailable: native.dialog（宿主未注入 showOpenDialog）");
        return bridge.call(options.native, params);
      }

      case "native.notify": {
        const record = requireRecord(params, method);
        const bridge = options.native.notify;
        if (typeof bridge !== "function") throw new Error("capability_unavailable: native.notification（宿主未注入 notify）");
        bridge.call(options.native, readString(record, "title", method), typeof record["body"] === "string" ? record["body"] : "");
        return null;
      }

      case "native.clipboard.write": {
        const record = requireRecord(params, method);
        const bridge = options.native.writeClipboard;
        if (typeof bridge !== "function") throw new Error("capability_unavailable: native.clipboard（宿主未注入 writeClipboard）");
        bridge.call(options.native, readString(record, "text", method));
        return null;
      }

      case "native.shell.open": {
        const record = requireRecord(params, method);
        const bridge = options.native.openExternal;
        if (typeof bridge !== "function") throw new Error("capability_unavailable: native.shell-open（宿主未注入 openExternal）");
        bridge.call(options.native, readString(record, "url", method));
        return null;
      }

      case "native.shell.openPath": {
        const record = requireRecord(params, method);
        const bridge = options.native.openPath;
        if (typeof bridge !== "function") throw new Error("capability_unavailable: native.shell-open（宿主未注入 openPath）");
        await bridge.call(options.native, readString(record, "path", method));
        return null;
      }

      case "native.window.state":
        return { platform: options.platform, supportsIsolated: options.supportsIsolated };

      case "piweb.fetch":
        return piwebFetch(params);

      case "agentdir.read": {
        const record = requireRecord(params, method);
        if (options.agentDir.trim() === "") throw new Error("capability_unavailable: agentdir.read（未配置 agentDir）");
        return readTextWithin(options.agentDir, record["path"], method);
      }

      case "agentdir.write":
        throw new Error("capability_unavailable: agentdir.write（v1 只开放只读）");

      case "fs.read": {
        const record = requireRecord(params, method);
        return readFile(await resolvePluginPath(state, record["path"], method), "utf8");
      }

      case "fs.write": {
        const record = requireRecord(params, method);
        const absolute = await resolvePluginPath(state, record["path"], method);
        const contents = record["contents"];
        if (typeof contents !== "string") throw new Error("invalid_params: fs.write.contents");
        await mkdir(dirname(absolute), { recursive: true });
        await writeFile(absolute, contents, { encoding: "utf8", mode: 0o600 });
        return null;
      }

      case "net.outbound":
        throw new Error("capability_unavailable: net.outbound（v1 不代发请求，插件可自行出网）");

      case "spawn.node": {
        const record = requireRecord(params, method);
        const executor = options.spawnNode;
        if (typeof executor !== "function") {
          throw new Error("capability_unavailable: spawn.node（宿主未注入 spawn 执行器）");
        }
        const args = record["args"];
        if (!Array.isArray(args) || args.some((item) => typeof item !== "string")) {
          throw new Error("invalid_params: spawn.node.args 必须是字符串数组（无 shell）");
        }
        const opts = isRecord(record["opts"]) ? (record["opts"] as SpawnNodeOptions) : undefined;
        const proc = await executor(args, opts);
        const entry = { proc, buffer: "" };
        proc.onOutput((chunk: string) => {
          entry.buffer += chunk;
          if (entry.buffer.length > SPAWN_OUTPUT_MAX_BYTES) {
            entry.buffer = entry.buffer.slice(-SPAWN_OUTPUT_MAX_BYTES);
          }
        });
        state.spawned.set(proc.pid, entry);
        proc.onExit((info) => {
          state.spawned.delete(proc.pid);
          emitToPlugin(state, "spawn:exit", { pid: proc.pid, code: info.code, signal: info.signal });
        });
        return { pid: proc.pid };
      }

      case "spawn.output": {
        const record = requireRecord(params, method);
        const pid = typeof record["pid"] === "number" ? record["pid"] : -1;
        const entry = state.spawned.get(pid);
        if (!entry) throw new Error(`spawn_not_found: pid ${pid}`);
        return entry.buffer;
      }

      case "spawn.kill": {
        const record = requireRecord(params, method);
        const pid = typeof record["pid"] === "number" ? record["pid"] : -1;
        const entry = state.spawned.get(pid);
        if (!entry) throw new Error(`spawn_not_found: pid ${pid}`);
        entry.proc.kill();
        return null;
      }

      default:
        throw new Error(`unknown_method: ${method}`);
    }
  }

  async function buildListView(record: PluginRecord): Promise<PluginListView> {
    const state = await ensureState(record);
    const view: PluginListView = {
      id: record.id,
      name: record.name,
      version: record.version,
      description: state.manifest?.description ?? null,
      slots: state.manifest?.slots ?? [],
      settings: state.manifest?.settings ?? null,
      runtime: state.manifest?.runtime ?? record.runtime,
      mode: state.mode,
      permissions: state.manifest?.permissions ?? [],
      enabled: record.enabled,
      status: state.status,
    };
    if (state.error) view.error = state.error;
    return view;
  }

  /**
   * 读取 UI 模块源码并给出缓存版本（version 供调用方写 ETag / Cache-Control）。
   * 缓存键为 `realpath`，命中条件为 `mtimeMs + size` 均一致（上限仍为 2 MiB）。
   */
  async function loadUiModule(pluginId: string): Promise<{ code: string; version: string }> {
    const state = await requireState(pluginId);
    const manifest = state.manifest;
    if (!manifest) throw new Error(`ui_module_not_found: ${pluginId}（manifest 不可用）`);
    const uiPath = manifest.ui;
    if (!uiPath) throw new Error(`ui_module_not_found: ${pluginId}`);
    const extension = extname(uiPath).toLowerCase();
    if (!UI_MODULE_EXTENSIONS.includes(extension)) {
      throw new Error(`ui_module_extension_denied: ${pluginId} ${extension || "(none)"}`);
    }
    const realRoot = await realpath(manifest.root);
    let realTarget: string;
    try {
      realTarget = await realpath(uiPath);
    } catch (error) {
      throw new Error(`ui_module_not_found: ${pluginId}: ${describeError(error)}`);
    }
    if (!isPathInside(realRoot, realTarget)) throw new Error(`ui_module_escapes_root: ${pluginId}`);
    const info = await stat(realTarget);
    if (!info.isFile()) throw new Error(`ui_module_not_a_file: ${pluginId}`);
    if (info.size > UI_MODULE_MAX_BYTES) {
      throw new Error(`ui_module_too_large: ${pluginId}: ${info.size} bytes > ${UI_MODULE_MAX_BYTES}`);
    }
    const cached = uiModuleCache.get(realTarget);
    if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) {
      return { code: cached.code, version: cached.version };
    }
    const code = await readFile(realTarget, "utf8");
    const entry: UiModuleCacheEntry = {
      code,
      version: uiModuleVersion(code),
      mtimeMs: info.mtimeMs,
      size: info.size,
    };
    uiModuleCache.set(realTarget, entry);
    return { code: entry.code, version: entry.version };
  }

  return {
    async start(): Promise<void> {
      if (started) return;
      started = true;
      try {
        await mkdir(root, { recursive: true });
      } catch (error) {
        throw new Error(`plugin_host_start_failed: ${root}: ${describeError(error)}`);
      }
      const records = await registry.list();
      for (const record of records) {
        const state = await ensureState(record);
        if (!record.enabled) {
          state.status = state.manifestError ? "error" : "stopped";
          continue;
        }
        await startPlugin(state);
      }
    },

    async stop(): Promise<void> {
      for (const state of Array.from(states.values())) {
        await stopPlugin(state);
      }
      // 日志写入是异步串行的：等完再返回，避免调用方删除配置根时写入重建 plugins-logs
      await flushLogWrites();
      started = false;
    },

    async list(): Promise<PluginListView[]> {
      const records = await registry.list();
      const views: PluginListView[] = [];
      for (const record of records) views.push(await buildListView(record));
      return views;
    },

    async invoke(pluginId: string, method: string, params?: unknown): Promise<unknown> {
      const state = states.get(pluginId);
      if (!state || !state.record.enabled) throw new Error(`plugin_not_found: ${pluginId}`);
      if (!state.gateway || state.status !== "running") {
        if (state.status === "error") {
          throw new Error(`plugin_failed: ${pluginId}: ${state.error ?? "unknown"}`);
        }
        throw new Error(`plugin_not_running: ${pluginId}`);
      }
      /*
       * `events.emit` 是面板 → 宿主的定向能力（契约 §5.3 的 `ctx.emit`）：面板在自己的沙箱
       * iframe 里没有网络，无从直连事件总线，因此由宿主代它广播。它与 `ui.<method>` 走的是
       * **相反**方向 —— `ui.*` 是宿主调插件 UI，这个是把 UI 的 emit 转成总线事件（插件 Node 侧
       * 的 `host.events.on` 与其它面板都能收到）。参数形状固定，避免面板伪造任意能力调用。
       */
      if (method === "events.emit") {
        const payload = params !== null && typeof params === "object" ? (params as { channel?: unknown; data?: unknown }) : {};
        const channel = typeof payload.channel === "string" ? payload.channel.trim() : "";
        if (channel.length === 0 || channel.length > 200) throw new Error("invalid_channel: events.emit");
        const envelope = { channel, data: payload.data ?? null };
        // 走与插件 Node 侧 emit 同一条路径：gateway 派发给插件自己的监听器 + broadcast 给 UI/SSE。
        await state.gateway.emit(channel, envelope.data);
        broadcast({ plugin: pluginId, channel, data: envelope.data });
        return { ok: true };
      }
      return state.gateway.invoke(method, params);
    },

    config: {
      async get(pluginId: string): Promise<Record<string, unknown>> {
        const state = await requireState(pluginId);
        return state.config.load();
      },
      async set(pluginId: string, values: Record<string, unknown>): Promise<void> {
        const state = await requireState(pluginId);
        await applyConfigSet(state, values);
      },
      async masked(pluginId: string): Promise<Record<string, unknown>> {
        const state = await requireState(pluginId);
        const view = await state.config.maskedView();
        return { ...view };
      },
    },

    /**
     * 订阅插件事件（event → SSE 的背压由 pi-web 路由侧负责，宿主只保证：
     * 单条事件 > 64 KiB 降级为 payload_too_large、不抛错、不丢订阅者）。
     * 监听器回调在 broadcast 内逐个 try/catch，单个监听器抛错不影响其他订阅者。
     */
    onEvent(listener: (event: PluginHostEvent) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    async readUiModule(pluginId: string): Promise<string> {
      return (await loadUiModule(pluginId)).code;
    },

    async readUiModuleMeta(pluginId: string): Promise<{ code: string; version: string }> {
      return loadUiModule(pluginId);
    },

    async install(source: string): Promise<{ id: string; version: string }> {
      const installed = await installPlugin(installerOptions(), source);
      const previous = states.get(installed.record.id);
      if (previous) {
        await stopPlugin(previous);
        states.delete(installed.record.id);
      }
      await registry.upsert(installed.record);
      const state = await loadState(installed.record);
      states.set(installed.record.id, state);
      await startPlugin(state);
      return { id: installed.record.id, version: installed.record.version };
    },

    async uninstall(id: string, uninstallOptions?: { purge?: boolean }): Promise<void> {
      const record = await registry.get(id);
      if (!record) throw new Error(`plugin_not_found: ${id}`);
      const state = states.get(id);
      if (state) {
        await stopPlugin(state);
        states.delete(id);
      }
      await uninstallPlugin(installerOptions(), record, { purge: uninstallOptions?.purge === true });
      await registry.remove(id);
    },

    async setEnabled(id: string, enabled: boolean): Promise<void> {
      await registry.setEnabled(id, enabled);
      const record = await registry.get(id);
      if (!record) throw new Error(`plugin_not_found: ${id}`);
      const state = await ensureState(record);
      state.record = record;
      if (!enabled) {
        await stopPlugin(state);
        state.status = state.manifestError ? "error" : "stopped";
        return;
      }
      await startPlugin(state);
    },
  };
}
