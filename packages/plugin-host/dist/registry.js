"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.REGISTRY_FILE_MAX_BYTES = exports.REGISTRY_CONTRACT = exports.REGISTRY_SCHEMA_VERSION = void 0;
exports.createPluginRegistry = createPluginRegistry;
// 安装注册表：`<configRoot>/plugins.json`（{schemaVersion, contract, entries[]}），原子写
const promises_1 = require("node:fs/promises");
const config_store_1 = require("./config-store");
const paths_1 = require("./paths");
exports.REGISTRY_SCHEMA_VERSION = 1;
exports.REGISTRY_CONTRACT = 1;
/** 注册表允许比单插件配置更大，但仍设上限防爆 */
exports.REGISTRY_FILE_MAX_BYTES = 4 * 1024 * 1024;
function describeError(error) {
    return error instanceof Error ? error.message : String(error);
}
function isRecordLike(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
const RUNTIMES = ["auto", "inprocess", "isolated"];
function validateRecord(value, warn) {
    if (!isRecordLike(value)) {
        warn("registry_invalid_entry: 条目不是对象（已丢弃）");
        return null;
    }
    const id = value["id"];
    const name = value["name"];
    const source = value["source"];
    const version = value["version"];
    const enabled = value["enabled"];
    const runtime = value["runtime"];
    const installedAt = value["installedAt"];
    const manifestHash = value["manifestHash"];
    if (typeof id !== "string" ||
        typeof name !== "string" ||
        typeof source !== "string" ||
        typeof version !== "string" ||
        typeof enabled !== "boolean" ||
        typeof installedAt !== "string" ||
        typeof manifestHash !== "string") {
        warn("registry_invalid_entry: 字段缺失或类型不符（已丢弃）");
        return null;
    }
    try {
        (0, paths_1.assertSafePluginId)(id);
    }
    catch (error) {
        warn(`registry_invalid_entry: ${describeError(error)}（已丢弃）`);
        return null;
    }
    const runtimeValue = RUNTIMES.find((candidate) => candidate === runtime);
    if (!runtimeValue) {
        warn(`registry_invalid_entry: ${id} runtime 非法（已丢弃）`);
        return null;
    }
    return {
        id,
        name,
        source,
        version,
        enabled,
        runtime: runtimeValue,
        installedAt,
        manifestHash,
    };
}
function copyRecord(record) {
    return { ...record };
}
function createPluginRegistry(root, options = {}) {
    const filePath = (0, paths_1.pluginRegistryPath)(root);
    const warn = options.onWarn ?? (() => undefined);
    let tail = Promise.resolve();
    function serialize(task) {
        const run = tail.then(task, task);
        tail = run.then(() => undefined, () => undefined);
        return run;
    }
    async function readEntries() {
        let text;
        try {
            text = await (0, promises_1.readFile)(filePath, "utf8");
        }
        catch (error) {
            if ((0, paths_1.isErrnoException)(error) && error.code === "ENOENT")
                return [];
            throw new Error(`registry_read_failed: ${filePath}: ${describeError(error)}`);
        }
        if (Buffer.byteLength(text, "utf8") > exports.REGISTRY_FILE_MAX_BYTES) {
            throw new Error(`registry_too_large: ${filePath} 超过 ${exports.REGISTRY_FILE_MAX_BYTES} bytes`);
        }
        let parsed;
        try {
            parsed = JSON.parse(text);
        }
        catch (error) {
            warn(`registry_corrupt: ${filePath}: ${describeError(error)}（按空注册表处理）`);
            return [];
        }
        if (!isRecordLike(parsed)) {
            warn(`registry_corrupt: ${filePath}: 顶层不是对象（按空注册表处理）`);
            return [];
        }
        const entries = parsed["entries"];
        if (!Array.isArray(entries)) {
            warn(`registry_corrupt: ${filePath}: entries 不是数组（按空注册表处理）`);
            return [];
        }
        const output = [];
        for (const entry of entries) {
            const record = validateRecord(entry, warn);
            if (record)
                output.push(record);
        }
        return output;
    }
    async function writeEntries(entries) {
        await (0, config_store_1.writeJsonAtomic)(filePath, { schemaVersion: exports.REGISTRY_SCHEMA_VERSION, contract: exports.REGISTRY_CONTRACT, entries }, exports.REGISTRY_FILE_MAX_BYTES);
    }
    return {
        list() {
            return serialize(async () => (await readEntries()).map(copyRecord));
        },
        get(id) {
            return serialize(async () => {
                const found = (await readEntries()).find((record) => record.id === id);
                return found ? copyRecord(found) : undefined;
            });
        },
        upsert(record) {
            return serialize(async () => {
                const validated = validateRecord(record, (message) => {
                    throw new Error(`registry_invalid_record: ${message}`);
                });
                if (!validated)
                    throw new Error("registry_invalid_record");
                const entries = await readEntries();
                const index = entries.findIndex((entry) => entry.id === validated.id);
                if (index >= 0)
                    entries[index] = validated;
                else
                    entries.push(validated);
                await writeEntries(entries);
            });
        },
        remove(id) {
            return serialize(async () => {
                const entries = await readEntries();
                const next = entries.filter((entry) => entry.id !== id);
                if (next.length === entries.length)
                    return;
                await writeEntries(next);
            });
        },
        setEnabled(id, enabled) {
            return serialize(async () => {
                const entries = await readEntries();
                const target = entries.find((entry) => entry.id === id);
                if (!target)
                    throw new Error(`plugin_not_found: ${id}`);
                if (target.enabled === enabled)
                    return;
                target.enabled = enabled;
                await writeEntries(entries);
            });
        },
    };
}
