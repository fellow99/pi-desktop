"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.UI_MODULE_CACHE_MAX_ENTRIES = exports.PLUGIN_EVENT_MAX_BYTES = exports.FS_READ_MAX_BYTES = exports.UI_MODULE_EXTENSIONS = exports.UI_MODULE_MAX_BYTES = void 0;
exports.createUiModuleCache = createUiModuleCache;
exports.uiModuleVersion = uiModuleVersion;
exports.realpathIfExists = realpathIfExists;
exports.realpathNearestExisting = realpathNearestExisting;
exports.resolveWithinRoot = resolveWithinRoot;
exports.createPluginHost = createPluginHost;
// PluginHost：装配 manifest 校验、配置存储、注册表、安装器、网关与日志（契约 v1）
const node_crypto_1 = require("node:crypto");
const promises_1 = require("node:fs/promises");
const node_path_1 = require("node:path");
const config_store_1 = require("./config-store");
const gateway_1 = require("./gateway");
const installer_1 = require("./installer");
const logger_1 = require("./logger");
const manifest_1 = require("./manifest");
const paths_1 = require("./paths");
const registry_1 = require("./registry");
/** UI 模块供给上限（契约 FR-014-033） */
exports.UI_MODULE_MAX_BYTES = 2 * 1024 * 1024;
/** UI 模块扩展名白名单（.ts/.mts 由 pi-web 侧 stripTypeScriptTypes 处理） */
exports.UI_MODULE_EXTENSIONS = [".js", ".mjs", ".ts", ".mts"];
/** fs.read 单次读取上限（防把配置目录当数据库） */
exports.FS_READ_MAX_BYTES = 1024 * 1024;
/** 事件总线单条事件上限：`{plugin, channel, data}` 序列化后 64 KiB，超过降级为 payload_too_large */
exports.PLUGIN_EVENT_MAX_BYTES = 64 * 1024;
/** UI 模块进程内缓存条目上限（超过按最旧淘汰） */
exports.UI_MODULE_CACHE_MAX_ENTRIES = 32;
/**
 * UI 模块的进程内缓存（`realpath` 为键，`mtimeMs + size` 判失效）。
 * 条目数超过 `maxEntries` 时淘汰 `mtimeMs` 最旧的条目（同 mtimeMs 按插入先后）。
 */
function createUiModuleCache(maxEntries = exports.UI_MODULE_CACHE_MAX_ENTRIES) {
    const entries = new Map();
    return {
        get size() {
            return entries.size;
        },
        get(key) {
            return entries.get(key);
        },
        set(key, entry) {
            entries.delete(key);
            entries.set(key, entry);
            while (entries.size > Math.max(1, maxEntries)) {
                let oldestKey = null;
                let oldestMtimeMs = Number.POSITIVE_INFINITY;
                for (const [candidateKey, candidate] of entries) {
                    if (candidate.mtimeMs < oldestMtimeMs) {
                        oldestMtimeMs = candidate.mtimeMs;
                        oldestKey = candidateKey;
                    }
                }
                if (oldestKey === null)
                    return;
                entries.delete(oldestKey);
            }
        },
        clear() {
            entries.clear();
        },
    };
}
/** `sha256(code)` 前 12 位（调用方放到响应头 / ETag） */
function uiModuleVersion(code) {
    return (0, node_crypto_1.createHash)("sha256").update(code, "utf8").digest("hex").slice(0, 12);
}
function requireRecord(params, method) {
    if (!(0, manifest_1.isRecord)(params))
        throw new Error(`invalid_params: ${method} 需要对象参数`);
    return params;
}
function readString(record, key, method) {
    const value = record[key];
    if (typeof value !== "string" || value === "")
        throw new Error(`invalid_params: ${method}.${key}`);
    return value;
}
function readLogLevel(value) {
    return value === "debug" || value === "info" || value === "warn" || value === "error" ? value : "info";
}
/** spawn.node 输出缓冲上限（与网关侧一致：超出保留尾部） */
const SPAWN_OUTPUT_MAX_BYTES = 1024 * 1024;
/** 向插件侧投递事件（isolated：转发 worker；inprocess：本地总线直投） */
function emitToPlugin(state, channel, data) {
    state.gateway?.emit(channel, data);
}
/** realpath，目标不存在（含符号链接断层）时返回 null（host 与 pi-web 共用口径） */
async function realpathIfExists(target) {
    try {
        return await (0, promises_1.realpath)(target);
    }
    catch (error) {
        if ((0, paths_1.isErrnoException)(error) && typeof error.code === "string") {
            if (error.code === "ENOENT" || error.code === "ENOTDIR" || error.code === "ELOOP")
                return null;
        }
        throw new Error(`path_realpath_failed: ${target}: ${(0, logger_1.describeError)(error)}`);
    }
}
/** 目标不存在时回溯到最近的已存在祖先的 realpath，再拼回剩余（不存在的）路径 */
async function realpathNearestExisting(target) {
    let current = target;
    for (;;) {
        const resolved = await realpathIfExists(current);
        if (resolved !== null) {
            if (current === target)
                return resolved;
            return (0, node_path_1.join)(resolved, (0, node_path_1.relative)(current, target));
        }
        const parent = (0, node_path_1.dirname)(current);
        if (parent === current)
            return target;
        current = parent;
    }
}
/**
 * 把相对路径钉在 root 内：`resolve()` 后**存在则再走 `realpath()`**（与 readUiModule 同口径），
 * 防符号链接逃逸；目标尚不存在时以最近已存在祖先的 realpath 为准。
 * 越界抛 `path_escapes_root: <label>`（label 用调用方的方法名，便于定位）。
 */
async function resolveWithinRoot(baseDir, relativePath, label) {
    const absoluteBase = (0, node_path_1.resolve)(baseDir);
    const absolute = (0, node_path_1.resolve)(absoluteBase, relativePath);
    if (!(0, paths_1.isPathInside)(absoluteBase, absolute))
        throw new Error(`path_escapes_root: ${label}`);
    const realBase = await realpathNearestExisting(absoluteBase);
    const realTarget = await realpathNearestExisting(absolute);
    if (!(0, paths_1.isPathInside)(realBase, realTarget))
        throw new Error(`path_escapes_root: ${label}`);
    return absolute;
}
function createPluginHost(options) {
    const root = (0, paths_1.resolveConfigRoot)({ platform: options.platform, home: options.home, filesDir: options.filesDir });
    /** 宿主级告警出口（默认静默，调用方应注入日志） */
    const warn = (message) => {
        options.onWarn?.(message);
    };
    const registry = (0, registry_1.createPluginRegistry)(root, { onWarn: warn });
    const states = new Map();
    const listeners = new Set();
    /** UI 模块缓存（realpath → 代码 + mtimeMs/size + version） */
    const uiModuleCache = createUiModuleCache(exports.UI_MODULE_CACHE_MAX_ENTRIES);
    let isolatedSpawnPromise = null;
    let started = false;
    /** 事件序列化后的 UTF-8 字节数；不可序列化（如循环引用）时返回 null */
    function measureEventBytes(event) {
        let serialized;
        try {
            serialized = JSON.stringify(event);
        }
        catch (error) {
            warn(`plugin_event_payload_unserializable: ${event.plugin}/${event.channel}: ${(0, logger_1.describeError)(error)}`);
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
    function broadcast(event) {
        let delivered = event;
        const bytes = measureEventBytes(event);
        if (bytes === null) {
            delivered = { plugin: event.plugin, channel: event.channel, data: null, error: "payload_unserializable" };
        }
        else if (bytes > exports.PLUGIN_EVENT_MAX_BYTES) {
            warn(`plugin_event_payload_too_large: ${event.plugin}/${event.channel} ${bytes} bytes > ${exports.PLUGIN_EVENT_MAX_BYTES}（已改投 data:null error:payload_too_large）`);
            delivered = { plugin: event.plugin, channel: event.channel, data: null, error: "payload_too_large" };
        }
        for (const listener of Array.from(listeners)) {
            try {
                listener(delivered);
            }
            catch (error) {
                warn(`event_listener_error: ${(0, logger_1.describeError)(error)}`);
            }
        }
    }
    /** 未完成的日志写入（stop 时等完，避免退出后仍有写入重建 plugins-logs 目录） */
    const pendingLogWrites = new Set();
    function trackLogWrite(promise) {
        pendingLogWrites.add(promise);
        void promise.then(() => {
            pendingLogWrites.delete(promise);
        }, () => {
            pendingLogWrites.delete(promise);
        });
    }
    async function flushLogWrites() {
        if (pendingLogWrites.size === 0)
            return;
        await Promise.allSettled(Array.from(pendingLogWrites));
    }
    function getIsolatedSpawn() {
        if (!isolatedSpawnPromise)
            isolatedSpawnPromise = (0, gateway_1.resolveIsolatedSpawn)(options.isolatedSpawn, warn);
        return isolatedSpawnPromise;
    }
    function installerOptions() {
        return {
            root,
            platform: options.platform,
            supportsIsolated: options.supportsIsolated,
            onWarn: warn,
            onLog: (message) => warn(`installer: ${message}`),
        };
    }
    async function loadState(record) {
        const installRoot = (0, installer_1.resolveInstallRoot)(root, record);
        let manifest = null;
        let manifestError = null;
        try {
            const pkgJsonText = await (0, installer_1.readPluginPackageJson)(installRoot);
            const resolved = (0, manifest_1.resolveManifest)(installRoot, pkgJsonText);
            if (resolved.ok) {
                manifest = resolved.manifest;
                for (const warning of resolved.warnings)
                    warn(`plugin ${record.id}: ${warning}`);
            }
            else {
                manifestError = resolved.reason;
            }
        }
        catch (error) {
            manifestError = (0, logger_1.describeError)(error);
        }
        const fields = manifest?.settings?.fields ?? [];
        const config = (0, config_store_1.createConfigStore)({
            root,
            pluginId: record.id,
            fields,
            onWarn: (message) => warn(`plugin ${record.id}: ${message}`),
        });
        const logger = (0, logger_1.createPluginLogger)({ root, pluginId: record.id, onWarn: warn });
        const runtime = (0, gateway_1.resolveRuntimeMode)(manifest?.runtime ?? record.runtime, options.supportsIsolated);
        if (runtime.warning)
            warn(`plugin ${record.id}: ${runtime.warning}`);
        const state = {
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
    async function ensureState(record) {
        const existing = states.get(record.id);
        if (existing)
            return existing;
        const state = await loadState(record);
        states.set(record.id, state);
        return state;
    }
    async function startPlugin(state) {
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
        if (state.gateway)
            return;
        const handlers = {
            handle: (method, params) => handleCapability(state, method, params),
        };
        const common = {
            pluginId: state.record.id,
            piwebBaseUrl: options.piWebBaseUrl,
            manifest,
            entryPath: manifest.node,
            handlers,
            permissions: manifest.permissions,
            spawnNode: options.spawnNode,
            onEvent: (channel, data) => {
                broadcast({ plugin: state.record.id, channel, data });
            },
            onLog: (level, message, data) => {
                trackLogWrite(state.logger.write(level, message, data));
            },
            onWarn: (message) => warn(`plugin ${state.record.id}: ${message}`),
        };
        const gateway = state.mode === "isolated"
            ? (0, gateway_1.createIsolatedGateway)({
                ...common,
                workerScriptPath: (0, node_path_1.join)((0, paths_1.pluginRuntimeDir)(root), `${state.record.id}.worker.mjs`),
                spawn: await getIsolatedSpawn(),
            })
            : (0, gateway_1.createInProcessGateway)(common);
        try {
            await gateway.start();
            state.gateway = gateway;
            state.status = "running";
            state.error = null;
        }
        catch (error) {
            state.status = "error";
            state.error = (0, logger_1.describeError)(error);
            warn(`plugin ${state.record.id}: 启动失败：${state.error}`);
        }
    }
    async function stopPlugin(state) {
        const gateway = state.gateway;
        state.gateway = null;
        // 插件停用：kill 其 spawn.node 拉起的全部进程（无残留子进程，FR-014-014 同口径）
        for (const entry of Array.from(state.spawned.values())) {
            try {
                entry.proc.kill();
            }
            catch (error) {
                warn(`plugin ${state.record.id}: spawn kill 失败：${(0, logger_1.describeError)(error)}`);
            }
        }
        state.spawned.clear();
        if (gateway) {
            try {
                await gateway.stop();
            }
            catch (error) {
                warn(`plugin ${state.record.id}: 停止失败：${(0, logger_1.describeError)(error)}`);
            }
        }
        state.status = state.manifestError ? "error" : "stopped";
    }
    async function requireState(pluginId) {
        const existing = states.get(pluginId);
        if (existing)
            return existing;
        const record = await registry.get(pluginId);
        if (!record)
            throw new Error(`plugin_not_found: ${pluginId}`);
        return ensureState(record);
    }
    async function applyConfigSet(state, values) {
        await state.config.set(values);
        const snapshot = await state.config.load();
        state.gateway?.emit("config.changed", snapshot);
        broadcast({ plugin: state.record.id, channel: "config.changed", data: snapshot });
    }
    function pluginDataRoot(state) {
        return (0, paths_1.pluginDataDir)(root, state.record.id);
    }
    async function resolvePluginPath(state, relativePath, method) {
        if (typeof relativePath !== "string" || relativePath.trim() === "") {
            throw new Error(`invalid_params: ${method}.path`);
        }
        return resolveWithinRoot(pluginDataRoot(state), relativePath, method);
    }
    async function readTextWithin(baseDir, relativePath, method) {
        if (typeof relativePath !== "string" || relativePath.trim() === "") {
            throw new Error(`invalid_params: ${method}.path`);
        }
        const absolute = await resolveWithinRoot(baseDir, relativePath, method);
        let info;
        try {
            info = await (0, promises_1.stat)(absolute);
        }
        catch (error) {
            throw new Error(`read_failed: ${absolute}: ${(0, logger_1.describeError)(error)}`);
        }
        if (!info.isFile())
            throw new Error(`read_failed: ${absolute} 不是文件`);
        if (info.size > exports.FS_READ_MAX_BYTES)
            throw new Error(`payload_too_large: ${absolute} 超过 ${exports.FS_READ_MAX_BYTES} bytes`);
        return (0, promises_1.readFile)(absolute, "utf8");
    }
    function resolvePiwebUrl(path) {
        if (typeof path !== "string" || path.trim() === "")
            throw new Error("invalid_params: piweb.fetch.path");
        const base = options.piWebBaseUrl.replace(/\/+$/, "");
        if (path.startsWith("http://") || path.startsWith("https://")) {
            if (!path.startsWith(base)) {
                throw new Error(`invalid_params: piweb.fetch 只允许访问内嵌 pi-web（${base}）`);
            }
            return path;
        }
        if (!path.startsWith("/"))
            throw new Error('invalid_params: piweb.fetch.path 必须以 "/" 开头');
        return `${base}${path}`;
    }
    async function piwebFetch(params) {
        const record = requireRecord(params, "piweb.fetch");
        const target = resolvePiwebUrl(record["path"]);
        const rawInit = (0, manifest_1.isRecord)(record["init"]) ? record["init"] : {};
        const init = {};
        if (typeof rawInit["method"] === "string")
            init.method = rawInit["method"];
        if (typeof rawInit["body"] === "string")
            init.body = rawInit["body"];
        if ((0, manifest_1.isRecord)(rawInit["headers"])) {
            const headers = {};
            for (const [key, value] of Object.entries(rawInit["headers"])) {
                if (typeof value === "string")
                    headers[key] = value;
            }
            init.headers = headers;
        }
        const response = await fetch(target, init);
        const headers = {};
        response.headers.forEach((value, key) => {
            headers[key] = value;
        });
        return { status: response.status, headers, body: await response.text() };
    }
    async function handleCapability(state, method, params) {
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
                const message = typeof record["message"] === "string" ? record["message"] : (0, manifest_1.describeValue)(record["message"]);
                await state.logger.write(level, message, record["data"]);
                return null;
            }
            case "native.dialog.open": {
                const bridge = options.native.showOpenDialog;
                if (typeof bridge !== "function")
                    throw new Error("capability_unavailable: native.dialog（宿主未注入 showOpenDialog）");
                return bridge.call(options.native, params);
            }
            case "native.notify": {
                const record = requireRecord(params, method);
                const bridge = options.native.notify;
                if (typeof bridge !== "function")
                    throw new Error("capability_unavailable: native.notification（宿主未注入 notify）");
                bridge.call(options.native, readString(record, "title", method), typeof record["body"] === "string" ? record["body"] : "");
                return null;
            }
            case "native.clipboard.write": {
                const record = requireRecord(params, method);
                const bridge = options.native.writeClipboard;
                if (typeof bridge !== "function")
                    throw new Error("capability_unavailable: native.clipboard（宿主未注入 writeClipboard）");
                bridge.call(options.native, readString(record, "text", method));
                return null;
            }
            case "native.shell.open": {
                const record = requireRecord(params, method);
                const bridge = options.native.openExternal;
                if (typeof bridge !== "function")
                    throw new Error("capability_unavailable: native.shell-open（宿主未注入 openExternal）");
                bridge.call(options.native, readString(record, "url", method));
                return null;
            }
            case "native.shell.openPath": {
                const record = requireRecord(params, method);
                const bridge = options.native.openPath;
                if (typeof bridge !== "function")
                    throw new Error("capability_unavailable: native.shell-open（宿主未注入 openPath）");
                await bridge.call(options.native, readString(record, "path", method));
                return null;
            }
            case "native.window.state":
                return { platform: options.platform, supportsIsolated: options.supportsIsolated };
            case "piweb.fetch":
                return piwebFetch(params);
            case "agentdir.read": {
                const record = requireRecord(params, method);
                if (options.agentDir.trim() === "")
                    throw new Error("capability_unavailable: agentdir.read（未配置 agentDir）");
                return readTextWithin(options.agentDir, record["path"], method);
            }
            case "agentdir.write":
                throw new Error("capability_unavailable: agentdir.write（v1 只开放只读）");
            case "fs.read": {
                const record = requireRecord(params, method);
                return (0, promises_1.readFile)(await resolvePluginPath(state, record["path"], method), "utf8");
            }
            case "fs.write": {
                const record = requireRecord(params, method);
                const absolute = await resolvePluginPath(state, record["path"], method);
                const contents = record["contents"];
                if (typeof contents !== "string")
                    throw new Error("invalid_params: fs.write.contents");
                await (0, promises_1.mkdir)((0, node_path_1.dirname)(absolute), { recursive: true });
                await (0, promises_1.writeFile)(absolute, contents, { encoding: "utf8", mode: 0o600 });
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
                const opts = (0, manifest_1.isRecord)(record["opts"]) ? record["opts"] : undefined;
                const proc = await executor(args, opts);
                const entry = { proc, buffer: "" };
                proc.onOutput((chunk) => {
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
                if (!entry)
                    throw new Error(`spawn_not_found: pid ${pid}`);
                return entry.buffer;
            }
            case "spawn.kill": {
                const record = requireRecord(params, method);
                const pid = typeof record["pid"] === "number" ? record["pid"] : -1;
                const entry = state.spawned.get(pid);
                if (!entry)
                    throw new Error(`spawn_not_found: pid ${pid}`);
                entry.proc.kill();
                return null;
            }
            default:
                throw new Error(`unknown_method: ${method}`);
        }
    }
    async function buildListView(record) {
        const state = await ensureState(record);
        const view = {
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
        if (state.error)
            view.error = state.error;
        return view;
    }
    /**
     * 读取 UI 模块源码并给出缓存版本（version 供调用方写 ETag / Cache-Control）。
     * 缓存键为 `realpath`，命中条件为 `mtimeMs + size` 均一致（上限仍为 2 MiB）。
     */
    async function loadUiModule(pluginId) {
        const state = await requireState(pluginId);
        const manifest = state.manifest;
        if (!manifest)
            throw new Error(`ui_module_not_found: ${pluginId}（manifest 不可用）`);
        const uiPath = manifest.ui;
        if (!uiPath)
            throw new Error(`ui_module_not_found: ${pluginId}`);
        const extension = (0, node_path_1.extname)(uiPath).toLowerCase();
        if (!exports.UI_MODULE_EXTENSIONS.includes(extension)) {
            throw new Error(`ui_module_extension_denied: ${pluginId} ${extension || "(none)"}`);
        }
        const realRoot = await (0, promises_1.realpath)(manifest.root);
        let realTarget;
        try {
            realTarget = await (0, promises_1.realpath)(uiPath);
        }
        catch (error) {
            throw new Error(`ui_module_not_found: ${pluginId}: ${(0, logger_1.describeError)(error)}`);
        }
        if (!(0, paths_1.isPathInside)(realRoot, realTarget))
            throw new Error(`ui_module_escapes_root: ${pluginId}`);
        const info = await (0, promises_1.stat)(realTarget);
        if (!info.isFile())
            throw new Error(`ui_module_not_a_file: ${pluginId}`);
        if (info.size > exports.UI_MODULE_MAX_BYTES) {
            throw new Error(`ui_module_too_large: ${pluginId}: ${info.size} bytes > ${exports.UI_MODULE_MAX_BYTES}`);
        }
        const cached = uiModuleCache.get(realTarget);
        if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) {
            return { code: cached.code, version: cached.version };
        }
        const code = await (0, promises_1.readFile)(realTarget, "utf8");
        const entry = {
            code,
            version: uiModuleVersion(code),
            mtimeMs: info.mtimeMs,
            size: info.size,
        };
        uiModuleCache.set(realTarget, entry);
        return { code: entry.code, version: entry.version };
    }
    return {
        async start() {
            if (started)
                return;
            started = true;
            try {
                await (0, promises_1.mkdir)(root, { recursive: true });
            }
            catch (error) {
                throw new Error(`plugin_host_start_failed: ${root}: ${(0, logger_1.describeError)(error)}`);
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
        async stop() {
            for (const state of Array.from(states.values())) {
                await stopPlugin(state);
            }
            // 日志写入是异步串行的：等完再返回，避免调用方删除配置根时写入重建 plugins-logs
            await flushLogWrites();
            started = false;
        },
        async list() {
            const records = await registry.list();
            const views = [];
            for (const record of records)
                views.push(await buildListView(record));
            return views;
        },
        async invoke(pluginId, method, params) {
            const state = states.get(pluginId);
            if (!state || !state.record.enabled)
                throw new Error(`plugin_not_found: ${pluginId}`);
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
                const payload = params !== null && typeof params === "object" ? params : {};
                const channel = typeof payload.channel === "string" ? payload.channel.trim() : "";
                if (channel.length === 0 || channel.length > 200)
                    throw new Error("invalid_channel: events.emit");
                const envelope = { channel, data: payload.data ?? null };
                // 走与插件 Node 侧 emit 同一条路径：gateway 派发给插件自己的监听器 + broadcast 给 UI/SSE。
                await state.gateway.emit(channel, envelope.data);
                broadcast({ plugin: pluginId, channel, data: envelope.data });
                return { ok: true };
            }
            return state.gateway.invoke(method, params);
        },
        config: {
            async get(pluginId) {
                const state = await requireState(pluginId);
                return state.config.load();
            },
            async set(pluginId, values) {
                const state = await requireState(pluginId);
                await applyConfigSet(state, values);
            },
            async masked(pluginId) {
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
        onEvent(listener) {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        async readUiModule(pluginId) {
            return (await loadUiModule(pluginId)).code;
        },
        async readUiModuleMeta(pluginId) {
            return loadUiModule(pluginId);
        },
        async install(source) {
            const installed = await (0, installer_1.installPlugin)(installerOptions(), source);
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
        async uninstall(id, uninstallOptions) {
            const record = await registry.get(id);
            if (!record)
                throw new Error(`plugin_not_found: ${id}`);
            const state = states.get(id);
            if (state) {
                await stopPlugin(state);
                states.delete(id);
            }
            await (0, installer_1.uninstallPlugin)(installerOptions(), record, { purge: uninstallOptions?.purge === true });
            await registry.remove(id);
        },
        async setEnabled(id, enabled) {
            await registry.setEnabled(id, enabled);
            const record = await registry.get(id);
            if (!record)
                throw new Error(`plugin_not_found: ${id}`);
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
