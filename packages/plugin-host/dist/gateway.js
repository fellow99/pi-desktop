"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.GATEWAY_SHUTDOWN_TIMEOUT_MS = exports.GATEWAY_READY_TIMEOUT_MS = exports.GATEWAY_REQUEST_TIMEOUT_MS = exports.GATEWAY_PROTOCOL_VERSION = void 0;
exports.filterByPermissions = filterByPermissions;
exports.resolveRuntimeMode = resolveRuntimeMode;
exports.encodeGatewayMessage = encodeGatewayMessage;
exports.decodeGatewayMessage = decodeGatewayMessage;
exports.adaptGatewayProcess = adaptGatewayProcess;
exports.createFallbackSpawn = createFallbackSpawn;
exports.resolveIsolatedSpawn = resolveIsolatedSpawn;
exports.loadPluginModule = loadPluginModule;
exports.createInProcessGateway = createInProcessGateway;
exports.selectTransport = selectTransport;
exports.renderWorkerSource = renderWorkerSource;
exports.createIsolatedGateway = createIsolatedGateway;
// 网关：进程内（inprocess） + 独立进程（isolated，JSON-RPC over IPC），权限过滤
const node_child_process_1 = require("node:child_process");
const promises_1 = require("node:fs/promises");
const node_path_1 = require("node:path");
const node_url_1 = require("node:url");
const logger_1 = require("./logger");
const manifest_1 = require("./manifest");
exports.GATEWAY_PROTOCOL_VERSION = 1;
exports.GATEWAY_REQUEST_TIMEOUT_MS = 30_000;
exports.GATEWAY_READY_TIMEOUT_MS = 10_000;
exports.GATEWAY_SHUTDOWN_TIMEOUT_MS = 1_500;
/** method 前缀 → 权限映射（顺序有意义：更具体的前缀在前） */
const METHOD_PERMISSION_RULES = [
    { prefix: "native.dialog", permission: "native.dialog" },
    { prefix: "native.notify", permission: "native.notification" },
    { prefix: "native.clipboard", permission: "native.clipboard" },
    { prefix: "native.shell", permission: "native.shell-open" },
    { prefix: "native.window", permission: "native.window" },
    { prefix: "piweb.", permission: "piweb.api" },
    { prefix: "agentdir.write", permission: "agentdir.write" },
    { prefix: "agentdir.read", permission: "agentdir.read" },
    { prefix: "fs.write", permission: "fs.write" },
    { prefix: "fs.read", permission: "fs.read" },
    { prefix: "net.", permission: "net.outbound" },
    { prefix: "spawn.", permission: "spawn.node" },
    { prefix: "config.", permission: "config.own" },
];
/** 日志与事件总线恒允许（不构成壳能力面） */
const ALWAYS_ALLOWED_PREFIXES = ["log.", "events."];
/**
 * 按 manifest `permissions` 过滤网关 method。
 * 未知 method 一律拒绝；未申报权限 → 拒绝并给出原因（isolated 下硬拒）。
 */
function filterByPermissions(method, permissions) {
    const normalized = method.trim();
    if (normalized === "")
        return { allowed: false, reason: "permission_denied: empty method" };
    if (ALWAYS_ALLOWED_PREFIXES.some((prefix) => normalized.startsWith(prefix)))
        return { allowed: true };
    const rule = METHOD_PERMISSION_RULES.find((candidate) => normalized.startsWith(candidate.prefix));
    if (!rule)
        return { allowed: false, reason: `permission_denied: unknown capability "${normalized}"` };
    if (permissions.includes(rule.permission))
        return { allowed: true };
    return { allowed: false, reason: `permission_denied: "${normalized}" requires "${rule.permission}"` };
}
/**
 * 运行模式裁决：
 * - `inprocess` 恒进程内
 * - `isolated` 在无隔离能力端降级为 inprocess + 警告
 * - `auto`（默认）支持则 isolated，否则 inprocess（无需警告）
 */
function resolveRuntimeMode(requested, supportsIsolated) {
    if (requested === "inprocess")
        return { mode: "inprocess", warning: null };
    if (requested === "isolated") {
        return supportsIsolated
            ? { mode: "isolated", warning: null }
            : {
                mode: "inprocess",
                warning: 'runtime_downgraded: 声明 "isolated" 但本端不支持独立进程，已降级为 inprocess',
            };
    }
    return supportsIsolated ? { mode: "isolated", warning: null } : { mode: "inprocess", warning: null };
}
// ---------------------------------------------------------------------------
// 协议编解码（JSON-RPC 形状：{id,method,params} / {id,result} / {id,error} / {channel,data}）
// ---------------------------------------------------------------------------
function encodeGatewayMessage(message) {
    switch (message.kind) {
        case "invoke": {
            const payload = { id: message.id, method: message.method };
            if (message.params !== undefined)
                payload["params"] = message.params;
            return JSON.stringify(payload);
        }
        case "response":
            return JSON.stringify({ id: message.id, result: message.result === undefined ? null : message.result });
        case "error":
            return JSON.stringify({ id: message.id, error: { code: message.error.code, message: message.error.message } });
        case "event":
            return JSON.stringify({ type: "event", channel: message.channel, data: message.data === undefined ? null : message.data });
        case "control": {
            const payload = { type: message.type };
            if (message.level !== undefined)
                payload["level"] = message.level;
            if (message.message !== undefined)
                payload["message"] = message.message;
            if (message.reason !== undefined)
                payload["reason"] = message.reason;
            if (message.data !== undefined)
                payload["data"] = message.data;
            return JSON.stringify(payload);
        }
    }
}
function matchControlType(value) {
    const candidates = ["ready", "shutdown", "log", "error", "ping"];
    return candidates.find((candidate) => candidate === value) ?? null;
}
/**
 * 解码一条网关消息（接受对象或 JSON 字符串）。
 * 返回 null 表示消息不可识别（调用方负责记录告警）。
 */
function decodeGatewayMessage(raw) {
    let value = raw;
    if (typeof raw === "string") {
        try {
            value = JSON.parse(raw);
        }
        catch (error) {
            return null;
        }
    }
    if (!(0, manifest_1.isRecord)(value))
        return null;
    const controlType = matchControlType(value["type"]);
    if (controlType) {
        const control = { kind: "control", type: controlType };
        const level = value["level"];
        if (logger_1.LOG_LEVELS.some((candidate) => candidate === level))
            control.level = level;
        if (typeof value["message"] === "string")
            control.message = value["message"];
        if (typeof value["reason"] === "string")
            control.reason = value["reason"];
        if ("data" in value)
            control.data = value["data"];
        return control;
    }
    if (value["type"] === "event") {
        const channel = value["channel"];
        if (typeof channel !== "string")
            return null;
        return { kind: "event", channel, data: value["data"] };
    }
    const id = value["id"];
    if (typeof id === "number" && Number.isInteger(id)) {
        const method = value["method"];
        if (typeof method === "string") {
            return "params" in value
                ? { kind: "invoke", id, method, params: value["params"] }
                : { kind: "invoke", id, method };
        }
        const error = value["error"];
        if ((0, manifest_1.isRecord)(error)) {
            const code = typeof error["code"] === "string" ? error["code"] : "gateway_error";
            const message = typeof error["message"] === "string" ? error["message"] : "gateway error";
            return { kind: "error", id, error: { code, message } };
        }
        if ("result" in value)
            return { kind: "response", id, result: value["result"] };
        return null;
    }
    const channel = value["channel"];
    if (typeof channel === "string")
        return { kind: "event", channel, data: value["data"] };
    return null;
}
function hasFunction(value, key) {
    return (0, manifest_1.isRecord)(value) && typeof value[key] === "function";
}
function isUtilityProcessLike(value) {
    return hasFunction(value, "postMessage") && hasFunction(value, "on") && hasFunction(value, "kill");
}
function isForkedChildLike(value) {
    return hasFunction(value, "send") && hasFunction(value, "on") && hasFunction(value, "kill");
}
function isStreamLike(value) {
    return hasFunction(value, "on");
}
function chunkToText(chunk) {
    if (typeof chunk === "string")
        return chunk;
    if (Buffer.isBuffer(chunk))
        return chunk.toString("utf8");
    return String(chunk);
}
function drainStream(stream, streamName, options) {
    if (!isStreamLike(stream))
        return;
    stream.on("data", (chunk) => {
        options.onOutput?.(streamName, chunkToText(chunk));
    });
}
/** 把 `utilityProcess.fork()` 或 `child_process.fork()` 的返回值适配成统一接口 */
function adaptGatewayProcess(raw, options = {}) {
    if (isUtilityProcessLike(raw)) {
        drainStream((0, manifest_1.isRecord)(raw) ? raw["stdout"] : undefined, "stdout", options);
        drainStream((0, manifest_1.isRecord)(raw) ? raw["stderr"] : undefined, "stderr", options);
        return {
            pid: typeof raw.pid === "number" ? raw.pid : null,
            post: (message) => {
                raw.postMessage(message);
            },
            onMessage: (handler) => {
                raw.on("message", handler);
            },
            onExit: (handler) => {
                raw.on("exit", (code) => handler(typeof code === "number" ? code : null, null));
            },
            kill: () => {
                raw.kill();
            },
        };
    }
    if (isForkedChildLike(raw)) {
        drainStream((0, manifest_1.isRecord)(raw) ? raw["stdout"] : undefined, "stdout", options);
        drainStream((0, manifest_1.isRecord)(raw) ? raw["stderr"] : undefined, "stderr", options);
        return {
            pid: typeof raw.pid === "number" ? raw.pid : null,
            post: (message) => {
                raw.send(message, (error) => {
                    if (error)
                        options.onOutput?.("stderr", `gateway_send_failed: ${(0, logger_1.describeError)(error)}\n`);
                });
            },
            onMessage: (handler) => {
                raw.on("message", handler);
            },
            onExit: (handler) => {
                raw.on("exit", (code, signal) => handler(code, signal));
            },
            kill: () => {
                raw.kill();
            },
        };
    }
    throw new Error("isolated_spawn_invalid: spawn 返回的对象既不是 utilityProcess 也不是 ChildProcess");
}
/** 退路：以 `ELECTRON_RUN_AS_NODE` 启动本进程可执行文件的子进程（Electron 下即 node 模式） */
function createFallbackSpawn() {
    return (scriptPath) => (0, node_child_process_1.fork)(scriptPath, [], {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
        execPath: process.execPath,
        stdio: ["ignore", "pipe", "pipe", "ipc"],
        windowsHide: true,
    });
}
/** 从 electron 模块里取 `utilityProcess.fork`（非 Electron 端返回 null） */
function pickUtilityProcessFork(moduleValue) {
    const candidates = [moduleValue];
    if ((0, manifest_1.isRecord)(moduleValue) && (0, manifest_1.isRecord)(moduleValue["default"]))
        candidates.push(moduleValue["default"]);
    for (const candidate of candidates) {
        if (!(0, manifest_1.isRecord)(candidate))
            continue;
        const utility = candidate["utilityProcess"];
        if (!(0, manifest_1.isRecord)(utility))
            continue;
        const forkFn = utility["fork"];
        if (typeof forkFn !== "function")
            continue;
        return (scriptPath) => {
            const result = Reflect.apply(forkFn, utility, [scriptPath]);
            return result;
        };
    }
    return null;
}
/**
 * 惰性加载 electron 模块：优先原生 `import("electron")`（Electron ESM 主进程），
 * 退到 `require("electron")`（Electron CJS 主进程）。两次失败都不抛错（走子进程退路）。
 */
async function loadElectronModule(onWarn) {
    const specifier = "electron";
    try {
        return await nativeImporter(specifier);
    }
    catch (importError) {
        onWarn?.(`isolated_spawn: import("electron") 失败（${(0, logger_1.describeError)(importError)}），尝试 require`);
    }
    try {
        return require(specifier);
    }
    catch (requireError) {
        onWarn?.(`isolated_spawn_fallback: electron 模块不可用（${(0, logger_1.describeError)(requireError)}），改用子进程退路`);
        return null;
    }
}
/**
 * 解析 isolated 的 spawn 实现：
 * 1. 调用方注入（Electron 主进程适配层推荐直接注入，免探测）
 * 2. `import("electron")` / `require("electron")` 的 `utilityProcess.fork`
 * 3. `child_process.fork(process.execPath, …, {ELECTRON_RUN_AS_NODE:"1"})`
 */
async function resolveIsolatedSpawn(injected, onWarn) {
    if (injected)
        return injected;
    // 非 Electron 运行时不要加载 electron：npm 包会在缺失二进制时触发下载副作用
    const electronVersion = process.versions.electron;
    if (typeof electronVersion !== "string" || electronVersion === "") {
        onWarn?.("isolated_spawn_fallback: 非 Electron 运行时（process.versions.electron 缺失），改用子进程退路");
        return createFallbackSpawn();
    }
    const electronModule = await loadElectronModule(onWarn);
    if (electronModule === null)
        return createFallbackSpawn();
    const utilityFork = pickUtilityProcessFork(electronModule);
    if (utilityFork)
        return utilityFork;
    onWarn?.("isolated_spawn_fallback: electron.utilityProcess.fork 不可用，改用子进程退路");
    return createFallbackSpawn();
}
/**
 * 说明：tsc 的 commonjs 目标会把 `import()` 降级为 `require()`，而插件入口可能是 ESM
 * （`.mjs` 或 `type: module`）。这里用 `new Function` 保留原生动态 import 语义。
 */
const nativeImporter = new Function("specifier", "return import(specifier);");
function loadPluginModule(entryPath) {
    return nativeImporter((0, node_url_1.pathToFileURL)(entryPath).href);
}
function isPluginEntry(value) {
    return typeof value === "function";
}
function readDefaultExport(moduleValue) {
    return (0, manifest_1.isRecord)(moduleValue) ? moduleValue["default"] : undefined;
}
function normalizeLevel(level) {
    return level ?? "info";
}
function createLocalEventBus(onHandlerError) {
    const listeners = new Map();
    const invokeHandlers = new Map();
    return {
        on(channel, handler) {
            if (typeof handler !== "function")
                throw new TypeError("events.on: handler 必须是函数");
            const key = channel;
            const isInvokeChannel = key.startsWith("ui:");
            if (isInvokeChannel) {
                let set = invokeHandlers.get(key.slice(3));
                if (!set) {
                    set = new Set();
                    invokeHandlers.set(key.slice(3), set);
                }
                const typed = handler;
                set.add(typed);
                return () => {
                    set.delete(typed);
                };
            }
            let set = listeners.get(key);
            if (!set) {
                set = new Set();
                listeners.set(key, set);
            }
            set.add(handler);
            return () => {
                set.delete(handler);
            };
        },
        dispatch(channel, data) {
            const set = listeners.get(channel);
            if (!set)
                return;
            for (const handler of Array.from(set)) {
                try {
                    handler(data);
                }
                catch (error) {
                    onHandlerError(`event_handler_error: ${(0, logger_1.describeError)(error)}`);
                }
            }
        },
        handlersFor(method) {
            const set = invokeHandlers.get(method);
            return set ? Array.from(set) : [];
        },
    };
}
/**
 * 进程内网关：插件与宿主同进程（ark/android 唯一模式，desktop/hos 可选）。
 * 权限在此模式**只告警不强拒**（同进程无法强制，文档已明示）。
 */
function createInProcessGateway(options) {
    const bus = createLocalEventBus((message) => options.onWarn(`plugin ${options.pluginId}: ${message}`));
    const shutdownHooks = [];
    let running = false;
    async function callHost(method, params) {
        const decision = filterByPermissions(method, options.permissions);
        if (!decision.allowed) {
            options.onWarn(`plugin ${options.pluginId}: ${decision.reason}（inprocess 模式无法强制，仅告警）`);
        }
        return options.handlers.handle(method, params);
    }
    const api = {
        manifest: options.manifest,
        piwebBaseUrl: options.piwebBaseUrl,
        log: (level, message, data) => {
            options.onLog(level, message, data);
        },
        config: {
            async get() {
                const result = await callHost("config.get", undefined);
                return (0, manifest_1.isRecord)(result) ? result : {};
            },
            async set(values) {
                await callHost("config.set", values);
            },
            async secret(key) {
                const result = await callHost("config.secret", { key });
                return typeof result === "string" ? result : undefined;
            },
        },
        events: {
            on: (channel, handler) => bus.on(channel, handler),
            emit: (channel, data) => {
                options.onEvent(channel, data);
            },
        },
        native: {
            showOpenDialog: (dialogOptions) => callHost("native.dialog.open", dialogOptions),
            notify: (title, body) => {
                callHost("native.notify", { title, body }).catch((error) => {
                    options.onWarn(`plugin ${options.pluginId}: native.notify_failed: ${(0, logger_1.describeError)(error)}`);
                });
            },
            writeClipboard: (text) => {
                callHost("native.clipboard.write", { text }).catch((error) => {
                    options.onWarn(`plugin ${options.pluginId}: native.clipboard_write_failed: ${(0, logger_1.describeError)(error)}`);
                });
            },
            openExternal: async (url) => {
                await callHost("native.shell.open", { url });
            },
            openPath: async (path) => {
                await callHost("native.shell.openPath", { path });
            },
        },
        piweb: {
            async fetch(path, init) {
                const payload = await callHost("piweb.fetch", {
                    path,
                    init: { method: init?.method, body: init?.body, headers: init?.headers },
                });
                if (!(0, manifest_1.isRecord)(payload))
                    throw new Error("piweb.fetch: 宿主返回了非法响应");
                const status = typeof payload["status"] === "number" ? payload["status"] : 200;
                const headers = (0, manifest_1.isRecord)(payload["headers"]) ? payload["headers"] : {};
                const body = typeof payload["body"] === "string" ? payload["body"] : "";
                return new Response(body, { status, headers });
            },
        },
        spawn: {
            async node(args, opts) {
                // 与 isolated 同构：经宿主 handleCapability（跟踪输出 / 退出事件 / 停用 kill），
                // 权限过滤与告警口径也随 callHost 统一。
                const payload = await callHost("spawn.node", { args, opts });
                const pid = (0, manifest_1.isRecord)(payload) && typeof payload["pid"] === "number" ? payload["pid"] : 0;
                return {
                    pid,
                    async output() {
                        const out = await callHost("spawn.output", { pid });
                        return typeof out === "string" ? out : "";
                    },
                    async kill() {
                        await callHost("spawn.kill", { pid });
                    },
                    onExit(handler) {
                        return bus.on("spawn:exit", (data) => {
                            if ((0, manifest_1.isRecord)(data) && data["pid"] === pid) {
                                handler({
                                    code: typeof data["code"] === "number" ? data["code"] : null,
                                    signal: typeof data["signal"] === "string" ? data["signal"] : null,
                                });
                            }
                        });
                    },
                };
            },
        },
        onShutdown: (handler) => {
            if (typeof handler === "function")
                shutdownHooks.push(handler);
        },
    };
    return {
        mode: "inprocess",
        get running() {
            return running;
        },
        async start() {
            if (running)
                return;
            let moduleValue;
            try {
                moduleValue = await loadPluginModule(options.entryPath);
            }
            catch (error) {
                throw new Error(`plugin_load_failed: ${options.entryPath}: ${(0, logger_1.describeError)(error)}`);
            }
            const entry = readDefaultExport(moduleValue);
            if (!isPluginEntry(entry)) {
                throw new Error(`plugin_load_failed: 插件入口 default 导出不是函数（${options.entryPath}）`);
            }
            try {
                await entry(api);
            }
            catch (error) {
                throw new Error(`plugin_load_failed: ${options.pluginId}: ${(0, logger_1.describeError)(error)}`);
            }
            running = true;
        },
        async invoke(method, params) {
            if (!running)
                throw new Error(`plugin_not_running: ${options.pluginId}`);
            const handlers = bus.handlersFor(method);
            const handler = handlers[0];
            if (!handler)
                throw new Error(`method_not_found: ${method}`);
            if (handlers.length > 1) {
                options.onWarn(`duplicate_handler: ${options.pluginId} 注册了多个 ui:${method} 处理器，只调用第一个`);
            }
            return handler(params);
        },
        emit(channel, data) {
            bus.dispatch(channel, data);
        },
        async stop() {
            if (!running)
                return;
            running = false;
            const hooks = shutdownHooks.splice(0);
            const run = hooks.reduce((chain, hook) => chain.then(async () => {
                await hook();
            }), Promise.resolve());
            const timeout = new Promise((resolve) => {
                const timer = setTimeout(resolve, exports.GATEWAY_SHUTDOWN_TIMEOUT_MS);
                if (typeof timer.unref === "function")
                    timer.unref();
            });
            try {
                await Promise.race([run, timeout]);
            }
            catch (error) {
                options.onWarn(`plugin ${options.pluginId}: shutdown_error: ${(0, logger_1.describeError)(error)}`);
            }
        },
    };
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
function selectTransport(procLike) {
    const proc = typeof procLike === "object" && procLike !== null ? procLike : {};
    const rawParentPort = proc["parentPort"];
    if (typeof rawParentPort === "object" && rawParentPort !== null) {
        const parentPort = rawParentPort;
        const postMessage = parentPort["postMessage"];
        if (typeof postMessage === "function") {
            return {
                kind: "parentPort",
                post(message) {
                    Reflect.apply(postMessage, parentPort, [message]);
                },
                onMessage(handler) {
                    const on = parentPort["on"];
                    if (typeof on !== "function") {
                        throw new Error("gateway_transport_unavailable: process.parentPort 缺少 on() 事件注册");
                    }
                    Reflect.apply(on, parentPort, [
                        "message",
                        (event) => {
                            // Electron 的 message 事件是 MessageEvent 形状：真实载荷在 e.data
                            const wrapped = typeof event === "object" && event !== null && "data" in event;
                            handler(wrapped ? event["data"] : event);
                        },
                    ]);
                },
            };
        }
    }
    const send = proc["send"];
    if (typeof send === "function") {
        return {
            kind: "processSend",
            post(message) {
                if (proc["connected"] === false)
                    return;
                Reflect.apply(send, proc, [
                    message,
                    (error) => {
                        if (!error)
                            return;
                        const text = error instanceof Error ? error.message : String(error);
                        const stderr = proc["stderr"];
                        if (typeof stderr === "object" && stderr !== null) {
                            const write = stderr["write"];
                            if (typeof write === "function") {
                                Reflect.apply(write, stderr, ["[plugin-host] gateway send failed: " + text + "\n"]);
                            }
                        }
                    },
                ]);
            },
            onMessage(handler) {
                const on = proc["on"];
                if (typeof on !== "function") {
                    throw new Error("gateway_transport_unavailable: process 缺少 on() 事件注册");
                }
                Reflect.apply(on, proc, ["message", (message) => handler(message)]);
            },
        };
    }
    throw new Error("gateway_transport_unavailable: 子进程既无 process.parentPort 也无 process.send");
}
/** worker 运行时脚本主体（内联，避免多一个构建产物；生成到 plugins-runtime/<id>.worker.mjs） */
const WORKER_BODY = String.raw `
const transport = (${String(selectTransport)})(process);
const listeners = new Map();
const invokeHandlers = new Map();
const shutdownHooks = [];
const pending = new Map();
let nextRequestId = 0;
let shuttingDown = false;

function describe(error) {
  if (error instanceof Error) return error.message;
  return String(error);
}

function checkSpawnArgs(args) {
  if (!Array.isArray(args) || args.some((item) => typeof item !== "string")) {
    throw new Error("invalid_params: spawn.node.args 必须是字符串数组（无 shell）");
  }
  return args;
}

function send(message) {
  try {
    transport.post(message);
  } catch (error) {
    process.stderr.write("[plugin-host] gateway send failed: " + describe(error) + "\n");
  }
}

function request(method, params) {
  const id = nextRequestId + 1;
  nextRequestId = id;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error("gateway_timeout: " + method));
    }, BOOT.requestTimeoutMs);
    if (typeof timer.unref === "function") timer.unref();
    pending.set(id, { resolve: resolve, reject: reject, timer: timer });
    send({ id: id, method: method, params: params });
  });
}

function settle(message) {
  const entry = pending.get(message.id);
  if (!entry) return;
  pending.delete(message.id);
  clearTimeout(entry.timer);
  if (message.error) {
    const failure = new Error(message.error.message || message.error.code || "gateway_error");
    failure.code = message.error.code || "gateway_error";
    entry.reject(failure);
    return;
  }
  entry.resolve(message.result);
}

function dispatch(channel, data) {
  const handlers = listeners.get(channel);
  if (!handlers) return;
  for (const handler of Array.from(handlers)) {
    try {
      handler(data);
    } catch (error) {
      send({ type: "log", level: "error", message: "event_handler_error: " + describe(error) });
    }
  }
}

function handleInvoke(message) {
  const handlers = invokeHandlers.get(message.method);
  if (!handlers || handlers.size === 0) {
    send({ id: message.id, error: { code: "method_not_found", message: "method_not_found: " + message.method } });
    return;
  }
  const handler = Array.from(handlers)[0];
  Promise.resolve()
    .then(() => handler(message.params))
    .then((result) => {
      send({ id: message.id, result: result === undefined ? null : result });
    })
    .catch((error) => {
      const code = error && error.code ? String(error.code) : "plugin_error";
      send({ id: message.id, error: { code: code, message: describe(error) } });
    });
}

function runShutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  const hooks = shutdownHooks.slice();
  const timeout = new Promise((resolve) => {
    const timer = setTimeout(resolve, BOOT.shutdownTimeoutMs);
    if (typeof timer.unref === "function") timer.unref();
  });
  const run = hooks
    .reduce((chain, hook) => chain.then(() => hook()), Promise.resolve())
    .catch((error) => {
      send({ type: "log", level: "warn", message: "shutdown_error: " + describe(error) });
    });
  Promise.race([run, timeout]).then(() => {
    process.exit(0);
  });
}

function onParentMessage(raw) {
  let message = raw;
  if (typeof raw === "string") {
    try {
      message = JSON.parse(raw);
    } catch (error) {
      send({ type: "log", level: "warn", message: "gateway_bad_message: " + describe(error) });
      return;
    }
  }
  if (!message || typeof message !== "object") return;
  if (typeof message.id === "number" && (Object.prototype.hasOwnProperty.call(message, "result") || message.error)) {
    settle(message);
    return;
  }
  if (typeof message.id === "number" && typeof message.method === "string") {
    handleInvoke(message);
    return;
  }
  if (message.type === "event" && typeof message.channel === "string") {
    dispatch(message.channel, message.data);
    return;
  }
  if (message.type === "shutdown") {
    runShutdown();
    return;
  }
  if (typeof message.channel === "string") dispatch(message.channel, message.data);
}

function normalizeInit(init) {
  if (!init || typeof init !== "object") return undefined;
  const output = {};
  if (typeof init.method === "string") output.method = init.method;
  if (typeof init.body === "string") output.body = init.body;
  if (init.headers && typeof init.headers === "object") output.headers = Object.assign({}, init.headers);
  return output;
}

const api = {
  manifest: BOOT.manifest,
  piwebBaseUrl: BOOT.piwebBaseUrl,
  log(level, message, data) {
    send({ type: "log", level: String(level), message: String(message), data: data });
  },
  config: {
    get() { return request("config.get"); },
    set(values) { return request("config.set", values); },
    secret(key) { return request("config.secret", { key: String(key) }); }
  },
  events: {
    on(channel, handler) {
      if (typeof handler !== "function") throw new TypeError("events.on: handler 必须是函数");
      const key = String(channel);
      const target = key.startsWith("ui:") ? invokeHandlers : listeners;
      const mapKey = key.startsWith("ui:") ? key.slice(3) : key;
      let handlers = target.get(mapKey);
      if (!handlers) {
        handlers = new Set();
        target.set(mapKey, handlers);
      }
      handlers.add(handler);
      return () => {
        handlers.delete(handler);
      };
    },
    emit(channel, data) { send({ type: "event", channel: String(channel), data: data }); }
  },
  native: {
    showOpenDialog(options) { return request("native.dialog.open", options); },
    notify(title, body) {
      request("native.notify", { title: String(title), body: String(body) }).catch((error) => {
        send({ type: "log", level: "warn", message: "native.notify_failed: " + describe(error) });
      });
    },
    writeClipboard(text) {
      request("native.clipboard.write", { text: String(text) }).catch((error) => {
        send({ type: "log", level: "warn", message: "native.clipboard_write_failed: " + describe(error) });
      });
    },
    openExternal(url) { return request("native.shell.open", { url: String(url) }); },
    openPath(path) { return request("native.shell.openPath", { path: String(path) }); }
  },
  piweb: {
    async fetch(path, init) {
      const payload = await request("piweb.fetch", { path: String(path), init: normalizeInit(init) });
      if (typeof Response === "undefined") throw new Error("piweb.fetch: 当前运行时缺少 Response 全局");
      const body = payload && typeof payload.body === "string" ? payload.body : "";
      const status = payload && typeof payload.status === "number" ? payload.status : 200;
      const headers = payload && payload.headers ? payload.headers : {};
      return new Response(body, { status: status, headers: headers });
    }
  },
  spawn: {
    async node(args, opts) {
      const checked = checkSpawnArgs(args);
      const result = await request("spawn.node", { args: checked, opts: opts });
      const pid = result && typeof result.pid === "number" ? result.pid : 0;
      return {
        pid: pid,
        output() { return request("spawn.output", { pid: pid }); },
        kill() { return request("spawn.kill", { pid: pid }); },
        onExit(handler) {
          return api.events.on("spawn:exit", (data) => {
            if (data && data.pid === pid) handler(data);
          });
        }
      };
    }
  },
  onShutdown(handler) {
    if (typeof handler === "function") shutdownHooks.push(handler);
  }
};

transport.onMessage(onParentMessage);
process.on("disconnect", () => {
  process.exit(0);
});
process.on("uncaughtException", (error) => {
  send({ type: "log", level: "error", message: "uncaught_exception: " + describe(error) });
});
process.on("unhandledRejection", (reason) => {
  send({ type: "log", level: "error", message: "unhandled_rejection: " + describe(reason) });
});

(async function boot() {
  try {
    const module = await import(BOOT.entryUrl);
    const entry = module.default;
    if (typeof entry !== "function") throw new Error("插件入口 default 导出不是函数");
    await entry(api);
    send({ type: "ready" });
  } catch (error) {
    send({ type: "error", message: "plugin_load_failed: " + describe(error) });
    setTimeout(() => {
      process.exit(1);
    }, 100);
  }
})();
`;
function renderWorkerSource(boot) {
    const header = "// 由 @fellow99/pi-desktop-plugin-host 生成：isolated 插件运行时脚本（勿手改）\n";
    return `${header}const BOOT = ${JSON.stringify(boot)};\n${WORKER_BODY}`;
}
function createIsolatedGateway(options) {
    const requestTimeoutMs = options.requestTimeoutMs ?? exports.GATEWAY_REQUEST_TIMEOUT_MS;
    const readyTimeoutMs = options.readyTimeoutMs ?? exports.GATEWAY_READY_TIMEOUT_MS;
    const shutdownTimeoutMs = options.shutdownTimeoutMs ?? exports.GATEWAY_SHUTDOWN_TIMEOUT_MS;
    let child = null;
    let status = "stopped";
    let nextInvokeId = 0;
    const pendingInvokes = new Map();
    const exitWaiters = [];
    let readyResolve = null;
    let readyReject = null;
    function failPending(reason) {
        const pending = Array.from(pendingInvokes.values());
        pendingInvokes.clear();
        for (const entry of pending) {
            clearTimeout(entry.timer);
            entry.reject(new Error(reason));
        }
    }
    function post(message) {
        if (!child)
            throw new Error(`plugin_not_running: ${options.pluginId}`);
        child.post(encodeGatewayMessage(message));
    }
    function handleExit(proc, code, signal) {
        if (child === proc)
            child = null;
        const detail = signal ?? (code === null ? "unknown" : `code ${code}`);
        const wasActive = status === "starting" || status === "running";
        status = "stopped";
        if (wasActive) {
            options.onWarn(`plugin_exited: ${options.pluginId}（${detail}）`);
            readyReject?.(new Error(`plugin_exited: ${options.pluginId}（${detail}）`));
        }
        failPending(`plugin_exited: ${options.pluginId}（${detail}）`);
        for (const waiter of exitWaiters.splice(0))
            waiter();
    }
    async function handleMessage(proc, raw) {
        const message = decodeGatewayMessage(raw);
        if (!message) {
            options.onLog("warn", "gateway_bad_message: 无法解析的网关消息", raw);
            return;
        }
        switch (message.kind) {
            case "control": {
                if (message.type === "ready") {
                    readyResolve?.();
                    return;
                }
                if (message.type === "error") {
                    const failure = new Error(message.message ?? `plugin_load_failed: ${options.pluginId}`);
                    options.onWarn(`plugin ${options.pluginId}: ${failure.message}`);
                    readyReject?.(failure);
                    return;
                }
                if (message.type === "log") {
                    options.onLog(normalizeLevel(message.level), message.message ?? "", message.data);
                }
                return;
            }
            case "event": {
                options.onEvent(message.channel, message.data);
                return;
            }
            case "invoke": {
                const decision = filterByPermissions(message.method, options.permissions);
                if (!decision.allowed) {
                    options.onWarn(`plugin ${options.pluginId}: ${decision.reason}`);
                    proc.post(encodeGatewayMessage({
                        kind: "error",
                        id: message.id,
                        error: { code: "permission_denied", message: decision.reason },
                    }));
                    return;
                }
                try {
                    const result = await options.handlers.handle(message.method, message.params);
                    proc.post(encodeGatewayMessage({
                        kind: "response",
                        id: message.id,
                        result: result === undefined ? null : result,
                    }));
                }
                catch (error) {
                    const failure = error instanceof Error ? error : new Error(String(error));
                    const code = typeof failure === "object" && failure !== null && "code" in failure ? String(failure.code) : "plugin_error";
                    proc.post(encodeGatewayMessage({ kind: "error", id: message.id, error: { code, message: failure.message } }));
                }
                return;
            }
            case "response": {
                const entry = pendingInvokes.get(message.id);
                if (!entry)
                    return;
                pendingInvokes.delete(message.id);
                clearTimeout(entry.timer);
                entry.resolve(message.result);
                return;
            }
            case "error": {
                const entry = pendingInvokes.get(message.id);
                if (!entry)
                    return;
                pendingInvokes.delete(message.id);
                clearTimeout(entry.timer);
                entry.reject(new Error(message.error.message));
                return;
            }
        }
    }
    async function waitForExit(timeoutMs) {
        if (!child)
            return;
        await new Promise((resolve) => {
            const timer = setTimeout(() => {
                const index = exitWaiters.indexOf(waiter);
                if (index >= 0)
                    exitWaiters.splice(index, 1);
                resolve();
            }, timeoutMs);
            if (typeof timer.unref === "function")
                timer.unref();
            const waiter = () => {
                clearTimeout(timer);
                resolve();
            };
            exitWaiters.push(waiter);
        });
    }
    return {
        mode: "isolated",
        get running() {
            return status === "running";
        },
        async start() {
            if (status === "running" || status === "starting")
                return;
            status = "starting";
            const boot = {
                protocolVersion: exports.GATEWAY_PROTOCOL_VERSION,
                pluginId: options.pluginId,
                piwebBaseUrl: options.piwebBaseUrl,
                entryUrl: (0, node_url_1.pathToFileURL)(options.entryPath).href,
                requestTimeoutMs,
                shutdownTimeoutMs,
                manifest: options.manifest,
            };
            try {
                await (0, promises_1.mkdir)((0, node_path_1.dirname)(options.workerScriptPath), { recursive: true });
                await (0, promises_1.writeFile)(options.workerScriptPath, renderWorkerSource(boot), { encoding: "utf8", mode: 0o600 });
            }
            catch (error) {
                status = "stopped";
                throw new Error(`isolated_worker_write_failed: ${(0, logger_1.describeError)(error)}`);
            }
            let raw;
            try {
                raw = options.spawn(options.workerScriptPath);
            }
            catch (error) {
                status = "stopped";
                throw new Error(`isolated_spawn_failed: ${options.pluginId}: ${(0, logger_1.describeError)(error)}`);
            }
            let proc;
            try {
                proc = adaptGatewayProcess(raw, {
                    onOutput: (stream, text) => {
                        options.onLog(stream === "stderr" ? "warn" : "debug", `[${options.pluginId}:${stream}] ${text.trim()}`);
                    },
                });
            }
            catch (error) {
                status = "stopped";
                throw error;
            }
            child = proc;
            const ready = new Promise((resolve, reject) => {
                readyResolve = resolve;
                readyReject = reject;
            });
            proc.onMessage((message) => {
                void handleMessage(proc, message);
            });
            proc.onExit((code, signal) => handleExit(proc, code, signal));
            const timer = setTimeout(() => {
                readyReject?.(new Error(`plugin_start_timeout: ${options.pluginId}`));
            }, readyTimeoutMs);
            if (typeof timer.unref === "function")
                timer.unref();
            try {
                await ready;
            }
            catch (error) {
                clearTimeout(timer);
                readyResolve = null;
                readyReject = null;
                try {
                    proc.kill();
                }
                catch (killError) {
                    options.onWarn(`plugin_kill_failed: ${options.pluginId}: ${(0, logger_1.describeError)(killError)}`);
                }
                child = null;
                status = "stopped";
                throw error instanceof Error ? error : new Error(String(error));
            }
            clearTimeout(timer);
            readyResolve = null;
            readyReject = null;
            status = "running";
        },
        async invoke(method, params) {
            const childProcess = child;
            if (status !== "running" || !childProcess)
                throw new Error(`plugin_not_running: ${options.pluginId}`);
            const id = nextInvokeId + 1;
            nextInvokeId = id;
            const message = params === undefined ? { kind: "invoke", id, method } : { kind: "invoke", id, method, params };
            return new Promise((resolve, reject) => {
                const timer = setTimeout(() => {
                    pendingInvokes.delete(id);
                    reject(new Error(`gateway_timeout: ${method}`));
                }, requestTimeoutMs);
                if (typeof timer.unref === "function")
                    timer.unref();
                pendingInvokes.set(id, { resolve, reject, timer });
                try {
                    childProcess.post(encodeGatewayMessage(message));
                }
                catch (error) {
                    clearTimeout(timer);
                    pendingInvokes.delete(id);
                    reject(new Error(`gateway_send_failed: ${(0, logger_1.describeError)(error)}`));
                }
            });
        },
        emit(channel, data) {
            if (status !== "running" || !child)
                return;
            try {
                post({ kind: "event", channel, data });
            }
            catch (error) {
                options.onWarn(`plugin ${options.pluginId}: gateway_emit_failed: ${(0, logger_1.describeError)(error)}`);
            }
        },
        async stop() {
            const childProcess = child;
            if (!childProcess) {
                status = "stopped";
                return;
            }
            status = "stopping";
            failPending(`plugin_stopped: ${options.pluginId}`);
            try {
                childProcess.post(encodeGatewayMessage({ kind: "control", type: "shutdown" }));
            }
            catch (error) {
                options.onWarn(`plugin ${options.pluginId}: gateway_shutdown_send_failed: ${(0, logger_1.describeError)(error)}`);
            }
            await waitForExit(shutdownTimeoutMs);
            if (child === childProcess) {
                try {
                    childProcess.kill();
                }
                catch (error) {
                    options.onWarn(`plugin ${options.pluginId}: gateway_kill_failed: ${(0, logger_1.describeError)(error)}`);
                }
                child = null;
            }
            status = "stopped";
        },
    };
}
