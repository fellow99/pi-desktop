import type { LogLevel } from "./logger";
import type { Permission, PluginRuntime, ResolvedManifest } from "./manifest";
export declare const GATEWAY_PROTOCOL_VERSION = 1;
export declare const GATEWAY_REQUEST_TIMEOUT_MS = 30000;
export declare const GATEWAY_READY_TIMEOUT_MS = 10000;
export declare const GATEWAY_SHUTDOWN_TIMEOUT_MS = 1500;
export type GatewayMode = "inprocess" | "isolated";
export interface GatewayRequest {
    id: number;
    method: string;
    params?: unknown;
}
export type GatewayResponse = {
    id: number;
    result?: unknown;
} | {
    id: number;
    error: {
        code: string;
        message: string;
    };
};
export interface GatewayHostHandlers {
    handle(method: string, params: unknown): Promise<unknown>;
}
/** 壳的原生能力适配层（四端各自注入；方法可选，缺失时网关报 capability_unavailable） */
export interface NativeBridge {
    showOpenDialog?(options?: unknown): Promise<unknown>;
    notify?(title: string, body: string): void;
    writeClipboard?(text: string): void;
    openExternal?(url: string): void;
    openPath?(path: string): Promise<void>;
}
/** 插件侧看到的原生能力（isolated 下全部经网关代理） */
export interface PluginNativeApi {
    showOpenDialog?(options?: unknown): Promise<unknown>;
    notify?(title: string, body: string): void | Promise<void>;
    writeClipboard?(text: string): void | Promise<void>;
    openExternal?(url: string): void | Promise<void>;
    openPath?(path: string): void | Promise<void>;
}
export interface PluginConfigApi {
    get(): Promise<Record<string, unknown>>;
    set(values: Record<string, unknown>): Promise<void>;
    secret(key: string): Promise<string | undefined>;
}
export interface PluginEventsApi {
    on(channel: string, handler: (data: unknown) => void): () => void;
    emit(channel: string, data?: unknown): void;
}
export interface PluginPiwebApi {
    fetch(path: string, init?: RequestInit): Promise<Response>;
}
/** spawn.node 的选项（v1：仅 argv 数组，无 shell） */
export interface SpawnNodeOptions {
    env?: Record<string, string | undefined>;
    cwd?: string;
}
/** 壳注入的 spawn 执行器返回的进程句柄（宿主侧包装后交给插件） */
export interface SpawnedProcessLike {
    readonly pid: number;
    onOutput(handler: (chunk: string) => void): void;
    onExit(handler: (info: {
        code: number | null;
        signal: string | null;
    }) => void): void;
    kill(signal?: NodeJS.Signals): void;
}
/** 壳注入的 spawn 执行器（Electron 主进程用 utilityProcess 包装；测试可注入 child_process 版） */
export type SpawnNodeExecutor = (args: string[], opts?: SpawnNodeOptions) => Promise<SpawnedProcessLike>;
/** 插件侧看到的被拉起进程句柄（跨模式代理） */
export interface PluginSpawnedProcess {
    readonly pid: number;
    output(): Promise<string>;
    kill(): Promise<void>;
    onExit(handler: (info: {
        code: number | null;
        signal: string | null;
    }) => void): () => void;
}
export interface PluginSpawnApi {
    node(args: string[], opts?: SpawnNodeOptions): Promise<PluginSpawnedProcess>;
}
/** 插件 Node 入口收到的 host 对象（两种运行模式逐字相同） */
export interface PluginHostAPI {
    readonly manifest: ResolvedManifest;
    readonly log: (level: LogLevel, message: string, data?: unknown) => void;
    readonly config: PluginConfigApi;
    readonly events: PluginEventsApi;
    readonly native: PluginNativeApi;
    readonly piweb: PluginPiwebApi;
    /** 内嵌 pi-web 同源基址（如 http://127.0.0.1:<port>；只读启动期常量，非能力调用，无权限门槛） */
    readonly piwebBaseUrl: string;
    readonly spawn: PluginSpawnApi;
    readonly onShutdown: (handler: () => void | Promise<void>) => void;
}
export type GatewayControlType = "ready" | "shutdown" | "log" | "error" | "ping";
export interface GatewayControlMessage {
    kind: "control";
    type: GatewayControlType;
    level?: LogLevel;
    message?: string;
    data?: unknown;
    reason?: string;
}
/** 网关消息（编解码后的逻辑视图） */
export type GatewayMessage = {
    kind: "invoke";
    id: number;
    method: string;
    params?: unknown;
} | {
    kind: "response";
    id: number;
    result?: unknown;
} | {
    kind: "error";
    id: number;
    error: {
        code: string;
        message: string;
    };
} | {
    kind: "event";
    channel: string;
    data: unknown;
} | GatewayControlMessage;
/**
 * 按 manifest `permissions` 过滤网关 method。
 * 未知 method 一律拒绝；未申报权限 → 拒绝并给出原因（isolated 下硬拒）。
 */
export declare function filterByPermissions(method: string, permissions: readonly Permission[]): {
    allowed: true;
} | {
    allowed: false;
    reason: string;
};
/**
 * 运行模式裁决：
 * - `inprocess` 恒进程内
 * - `isolated` 在无隔离能力端降级为 inprocess + 警告
 * - `auto`（默认）支持则 isolated，否则 inprocess（无需警告）
 */
export declare function resolveRuntimeMode(requested: PluginRuntime, supportsIsolated: boolean): {
    mode: GatewayMode;
    warning: string | null;
};
export declare function encodeGatewayMessage(message: GatewayMessage): string;
/**
 * 解码一条网关消息（接受对象或 JSON 字符串）。
 * 返回 null 表示消息不可识别（调用方负责记录告警）。
 */
export declare function decodeGatewayMessage(raw: unknown): GatewayMessage | null;
export interface GatewayProcess {
    readonly pid: number | null;
    post(message: unknown): void;
    onMessage(handler: (message: unknown) => void): void;
    onExit(handler: (code: number | null, reason: string | null) => void): void;
    kill(): void;
}
export interface AdaptGatewayProcessOptions {
    onOutput?: (stream: "stdout" | "stderr", text: string) => void;
}
/** 把 `utilityProcess.fork()` 或 `child_process.fork()` 的返回值适配成统一接口 */
export declare function adaptGatewayProcess(raw: unknown, options?: AdaptGatewayProcessOptions): GatewayProcess;
export type IsolatedSpawn = (scriptPath: string) => unknown;
/** 退路：以 `ELECTRON_RUN_AS_NODE` 启动本进程可执行文件的子进程（Electron 下即 node 模式） */
export declare function createFallbackSpawn(): IsolatedSpawn;
/**
 * 解析 isolated 的 spawn 实现：
 * 1. 调用方注入（Electron 主进程适配层推荐直接注入，免探测）
 * 2. `import("electron")` / `require("electron")` 的 `utilityProcess.fork`
 * 3. `child_process.fork(process.execPath, …, {ELECTRON_RUN_AS_NODE:"1"})`
 */
export declare function resolveIsolatedSpawn(injected?: IsolatedSpawn, onWarn?: (message: string) => void): Promise<IsolatedSpawn>;
export declare function loadPluginModule(entryPath: string): Promise<unknown>;
export interface GatewayCommonOptions {
    pluginId: string;
    manifest: ResolvedManifest;
    /** 内嵌 pi-web 同源基址（传给插件 host.piwebBaseUrl；isolated 时随 worker 握手注入） */
    piwebBaseUrl: string;
    entryPath: string;
    handlers: GatewayHostHandlers;
    permissions: readonly Permission[];
    /** 插件 -> 宿主广播（宿主再转发给 SSE / 事件监听者） */
    onEvent: (channel: string, data: unknown) => void;
    /** 插件日志（已脱敏前） */
    onLog: (level: LogLevel, message: string, data?: unknown) => void;
    /** 宿主级告警 */
    onWarn: (message: string) => void;
    /** 可选：spawn 执行器（仅 Electron 端注入；缺失时 spawn.node 报 capability_unavailable） */
    spawnNode?: SpawnNodeExecutor;
}
export interface PluginGateway {
    readonly mode: GatewayMode;
    readonly running: boolean;
    start(): Promise<void>;
    /** UI 侧 invoke → 插件 `ui:<method>` 处理器 */
    invoke(method: string, params: unknown): Promise<unknown>;
    /** 宿主 -> 插件事件（如 config.changed） */
    emit(channel: string, data: unknown): void;
    stop(): Promise<void>;
}
export interface InProcessGatewayOptions extends GatewayCommonOptions {
}
/**
 * 进程内网关：插件与宿主同进程（ark/android 唯一模式，desktop/hos 可选）。
 * 权限在此模式**只告警不强拒**（同进程无法强制，文档已明示）。
 */
export declare function createInProcessGateway(options: InProcessGatewayOptions): PluginGateway;
export interface GatewayWorkerBoot {
    protocolVersion: number;
    /** 内嵌 pi-web 同源基址（启动期常量，随握手注入 worker，无需占用网关 method 空间） */
    piwebBaseUrl: string;
    pluginId: string;
    entryUrl: string;
    requestTimeoutMs: number;
    shutdownTimeoutMs: number;
    manifest: ResolvedManifest;
}
export type WorkerTransportKind = "parentPort" | "processSend";
/** worker → 宿主传输通道：同一份探测结果同时用于发送与接收 */
export interface WorkerTransport {
    readonly kind: WorkerTransportKind;
    post(message: unknown): void;
    onMessage(handler: (message: unknown) => void): void;
}
/**
 * 选择 worker 侧的 IPC 传输通道（**发送与接收必须共用本结果**）：
 * - Electron `utilityProcess.fork()` 起的子进程**没有** `process.send`，只有 `process.parentPort`：
 *   `parentPort.postMessage(msg)` 发送 / `parentPort.on("message", (e) => e.data)` 接收。
 * - `child_process.fork()` 起的子进程：`process.send()` 发送 / `process.on("message")` 接收。
 * - 两者都没有 → 抛 `gateway_transport_unavailable`（不静默丢消息）。
 *
 * 注意：本函数会被 `String(selectTransport)` 原样内联进生成的 worker 脚本，因此必须完全自包含
 * （不得引用模块级函数 / 常量）。
 */
export declare function selectTransport(procLike: unknown): WorkerTransport;
export declare function renderWorkerSource(boot: GatewayWorkerBoot): string;
export interface IsolatedGatewayOptions extends GatewayCommonOptions {
    /** worker 脚本落盘路径（`<configRoot>/plugins-runtime/<id>.worker.mjs`） */
    workerScriptPath: string;
    spawn: IsolatedSpawn;
    requestTimeoutMs?: number;
    readyTimeoutMs?: number;
    shutdownTimeoutMs?: number;
}
export declare function createIsolatedGateway(options: IsolatedGatewayOptions): PluginGateway;
