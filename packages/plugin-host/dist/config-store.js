"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.CONFIG_FILE_MAX_BYTES = exports.CONFIG_SCHEMA_VERSION = void 0;
exports.writeJsonAtomic = writeJsonAtomic;
exports.createConfigStore = createConfigStore;
// 插件配置存储：`config.json`（非密钥） + `secrets.json`（password 字段），0600 + 原子写 + 串行队列
const promises_1 = require("node:fs/promises");
const node_path_1 = require("node:path");
const paths_1 = require("./paths");
const manifest_1 = require("./manifest");
exports.CONFIG_SCHEMA_VERSION = 1;
/** 单文件 JSON 上限：超过即拒写（防把配置当数据库） */
exports.CONFIG_FILE_MAX_BYTES = 512 * 1024;
function describeError(error) {
    return error instanceof Error ? error.message : String(error);
}
/**
 * 原子写 JSON：临时文件 + rename，0600；体积超限抛 `config_too_large`。
 * registry.ts 复用本函数（同一套写入纪律）。
 */
async function writeJsonAtomic(filePath, value, maxBytes = exports.CONFIG_FILE_MAX_BYTES) {
    const text = `${JSON.stringify(value, null, 2)}\n`;
    const bytes = Buffer.byteLength(text, "utf8");
    if (bytes > maxBytes) {
        throw new Error(`config_too_large: ${filePath}: ${bytes} bytes > ${maxBytes} bytes`);
    }
    await (0, promises_1.mkdir)((0, node_path_1.dirname)(filePath), { recursive: true });
    const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    try {
        await (0, promises_1.writeFile)(tempPath, text, { encoding: "utf8", mode: 0o600 });
        await (0, promises_1.rename)(tempPath, filePath);
    }
    catch (error) {
        try {
            await (0, promises_1.rm)(tempPath, { force: true });
        }
        catch (cleanupError) {
            throw new Error(`config_write_failed: ${describeError(error)}（临时文件清理失败：${describeError(cleanupError)}）`);
        }
        throw error instanceof Error ? error : new Error(`config_write_failed: ${describeError(error)}`);
    }
}
/** 按 fields 校验写入值：类型不符即抛 `config_type_mismatch: <key>`；未知 key 丢弃 + warn */
function validateValues(fields, values, warn) {
    const byKey = new Map();
    for (const field of fields)
        byKey.set(field.key, field);
    const config = {};
    const secrets = {};
    for (const [key, value] of Object.entries(values)) {
        const field = byKey.get(key);
        if (!field) {
            warn(`config_unknown_key: ${key}（已丢弃）`);
            continue;
        }
        if (field.type === "password") {
            if (typeof value !== "string")
                throw new Error(`config_type_mismatch: ${key}`);
            secrets[key] = value;
            continue;
        }
        switch (field.type) {
            case "string":
            case "select":
                if (typeof value !== "string")
                    throw new Error(`config_type_mismatch: ${key}`);
                config[key] = value;
                break;
            case "number":
                if (typeof value !== "number" || !Number.isFinite(value))
                    throw new Error(`config_type_mismatch: ${key}`);
                config[key] = value;
                break;
            case "boolean":
                if (typeof value !== "boolean")
                    throw new Error(`config_type_mismatch: ${key}`);
                config[key] = value;
                break;
        }
    }
    return { config, secrets };
}
function assertStoredValue(key, value, field) {
    const matches = field.type === "number"
        ? typeof value === "number" && Number.isFinite(value)
        : field.type === "boolean"
            ? typeof value === "boolean"
            : typeof value === "string";
    if (!matches)
        throw new Error(`config_type_mismatch: ${key}`);
}
/** 过滤磁盘历史值：只保留声明的非 password key，并且类型必须仍然合法 */
function sanitizeConfig(values, fields, warn) {
    const byKey = new Map();
    for (const field of fields)
        byKey.set(field.key, field);
    const output = {};
    for (const [key, value] of Object.entries(values)) {
        const field = byKey.get(key);
        if (!field) {
            warn(`config_unknown_key: ${key}（已忽略）`);
            continue;
        }
        if (field.type === "password")
            continue;
        try {
            assertStoredValue(key, value, field);
            output[key] = value;
        }
        catch (error) {
            warn(`config_invalid_stored_value: ${describeError(error)}（已忽略）`);
        }
    }
    return output;
}
function sanitizeSecrets(values, fields, warn) {
    const passwordKeys = new Set();
    for (const field of fields)
        if (field.type === "password")
            passwordKeys.add(field.key);
    const output = {};
    for (const [key, value] of Object.entries(values)) {
        if (!passwordKeys.has(key)) {
            warn(`config_unknown_secret: ${key}（已忽略）`);
            continue;
        }
        if (typeof value !== "string") {
            warn(`config_type_mismatch: ${key}（secrets 已忽略）`);
            continue;
        }
        output[key] = value;
    }
    return output;
}
function createConfigStore(options) {
    const dir = (0, paths_1.pluginConfigDir)(options.root, options.pluginId);
    const configPath = (0, node_path_1.join)(dir, "config.json");
    const secretsPath = (0, node_path_1.join)(dir, "secrets.json");
    const warn = options.onWarn ?? (() => undefined);
    const fields = options.fields;
    let tail = Promise.resolve();
    /** 串行队列：写操作排队执行，避免并发 set 互相覆盖 */
    function serialize(task) {
        const run = tail.then(task, task);
        tail = run.then(() => undefined, () => undefined);
        return run;
    }
    async function readValues(filePath) {
        let text;
        try {
            text = await (0, promises_1.readFile)(filePath, "utf8");
        }
        catch (error) {
            if ((0, paths_1.isErrnoException)(error) && error.code === "ENOENT")
                return {};
            throw new Error(`config_read_failed: ${filePath}: ${describeError(error)}`);
        }
        if (Buffer.byteLength(text, "utf8") > exports.CONFIG_FILE_MAX_BYTES) {
            throw new Error(`config_too_large: ${filePath} 超过 ${exports.CONFIG_FILE_MAX_BYTES} bytes`);
        }
        let parsed;
        try {
            parsed = JSON.parse(text);
        }
        catch (error) {
            warn(`config_corrupt: ${filePath}: ${describeError(error)}（按无配置处理）`);
            return {};
        }
        if (!(0, manifest_1.isRecord)(parsed)) {
            warn(`config_corrupt: ${filePath}: 顶层不是对象（按无配置处理）`);
            return {};
        }
        const values = parsed["values"];
        if (values === undefined)
            return {};
        if (!(0, manifest_1.isRecord)(values)) {
            warn(`config_corrupt: ${filePath}: values 不是对象（按无配置处理）`);
            return {};
        }
        return values;
    }
    async function readConfig() {
        return sanitizeConfig(await readValues(configPath), fields, warn);
    }
    async function readSecrets() {
        return sanitizeSecrets(await readValues(secretsPath), fields, warn);
    }
    async function writeStored(filePath, values) {
        const payload = {
            schemaVersion: exports.CONFIG_SCHEMA_VERSION,
            updatedAt: new Date().toISOString(),
            values,
        };
        await writeJsonAtomic(filePath, payload, exports.CONFIG_FILE_MAX_BYTES);
    }
    return {
        load() {
            return serialize(readConfig);
        },
        set(values) {
            return serialize(async () => {
                const incoming = validateValues(fields, values, warn);
                const nextConfig = await readConfig();
                Object.assign(nextConfig, incoming.config);
                const nextSecrets = await readSecrets();
                Object.assign(nextSecrets, incoming.secrets);
                await writeStored(configPath, nextConfig);
                await writeStored(secretsPath, nextSecrets);
            });
        },
        secret(key) {
            return serialize(async () => {
                const secrets = await readSecrets();
                const value = secrets[key];
                return typeof value === "string" ? value : undefined;
            });
        },
        maskedView() {
            return serialize(async () => {
                const view = { ...(await readConfig()) };
                const secrets = await readSecrets();
                for (const field of fields) {
                    if (field.type !== "password")
                        continue;
                    const value = secrets[field.key];
                    if (typeof value === "string" && value.length > 0)
                        view[field.key] = { hasValue: true };
                }
                return view;
            });
        },
    };
}
