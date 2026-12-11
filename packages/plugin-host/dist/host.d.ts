import { type GatewayMode, type NativeBridge, type SpawnNodeExecutor } from "./gateway";
import { type Permission, type PluginRuntime, type PluginSettingsSpec, type PluginSlot } from "./manifest";
import { type PlatformKind } from "./paths";
/** UI 模块供给上限（契约 FR-014-033） */
export declare const UI_MODULE_MAX_BYTES: number;
/** UI 模块扩展名白名单（.ts/.mts 由 pi-web 侧 stripTypeScriptTypes 处理） */
export declare const UI_MODULE_EXTENSIONS: readonly string[];
/** fs.read 单次读取上限（防把配置目录当数据库） */
export declare const FS_READ_MAX_BYTES: number;
/** 事件总线单条事件上限：`{plugin, channel, data}` 序列化后 64 KiB，超过降级为 payload_too_large */
export declare const PLUGIN_EVENT_MAX_BYTES: number;
/** UI 模块进程内缓存条目上限（超过按最旧淘汰） */
export declare const UI_MODULE_CACHE_MAX_ENTRIES = 32;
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
export declare function createUiModuleCache(maxEntries?: number): UiModuleCache;
/** `sha256(code)` 前 12 位（调用方放到响应头 / ETag） */
export declare function uiModuleVersion(code: string): string;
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
    readUiModuleMeta(pluginId: string): Promise<{
        code: string;
        version: string;
    }>;
    install(source: string): Promise<{
        id: string;
        version: string;
    }>;
    uninstall(id: string, opts?: {
        purge?: boolean;
    }): Promise<void>;
    setEnabled(id: string, enabled: boolean): Promise<void>;
}
/** realpath，目标不存在（含符号链接断层）时返回 null（host 与 pi-web 共用口径） */
export declare function realpathIfExists(target: string): Promise<string | null>;
/** 目标不存在时回溯到最近的已存在祖先的 realpath，再拼回剩余（不存在的）路径 */
export declare function realpathNearestExisting(target: string): Promise<string>;
/**
 * 把相对路径钉在 root 内：`resolve()` 后**存在则再走 `realpath()`**（与 readUiModule 同口径），
 * 防符号链接逃逸；目标尚不存在时以最近已存在祖先的 realpath 为准。
 * 越界抛 `path_escapes_root: <label>`（label 用调用方的方法名，便于定位）。
 */
export declare function resolveWithinRoot(baseDir: string, relativePath: string, label: string): Promise<string>;
export declare function createPluginHost(options: CreatePluginHostOptions): PluginHost;
