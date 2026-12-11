"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.PLUGIN_PERMISSIONS = exports.FIELD_TYPES = exports.PLUGIN_RUNTIMES = exports.PLUGIN_SLOTS = exports.SUPPORTED_CONTRACT = void 0;
exports.isRecord = isRecord;
exports.describeValue = describeValue;
exports.derivePluginId = derivePluginId;
exports.validateManifest = validateManifest;
exports.resolveManifest = resolveManifest;
// 插件 manifest（package.json 顶层 `PiDesktop` 键）解析与校验 · 契约 v1
const node_path_1 = require("node:path");
const paths_1 = require("./paths");
/** 宿主支持的契约版本 */
exports.SUPPORTED_CONTRACT = 1;
exports.PLUGIN_SLOTS = ["panel", "settings"];
exports.PLUGIN_RUNTIMES = ["auto", "inprocess", "isolated"];
exports.FIELD_TYPES = ["string", "number", "boolean", "select", "password"];
exports.PLUGIN_PERMISSIONS = [
    "native.dialog",
    "native.notification",
    "native.clipboard",
    "native.shell-open",
    "native.window",
    "piweb.api",
    "agentdir.read",
    "agentdir.write",
    "fs.read",
    "fs.write",
    "net.outbound",
    "config.own",
    "spawn.node",
];
/** 结构查询辅助：unknown → Record<string, unknown> */
function isRecord(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
/** 把未知值渲染成可读文本（用于错误信息；不可序列化时不抛错） */
function describeValue(value) {
    if (typeof value === "string")
        return value;
    try {
        const text = JSON.stringify(value);
        return text === undefined ? typeof value : text;
    }
    catch (error) {
        return `[unserializable ${typeof value}: ${error instanceof Error ? error.message : "unknown"}]`;
    }
}
/** '@foo/bar' -> 'foo__bar'；'bar' -> 'bar' */
function derivePluginId(packageName) {
    const trimmed = packageName.trim();
    const withoutScope = trimmed.startsWith("@") ? trimmed.slice(1) : trimmed;
    return withoutScope.replace(/\//g, "__");
}
function isSlot(value) {
    return exports.PLUGIN_SLOTS.some((candidate) => candidate === value);
}
function matchRuntime(value) {
    return exports.PLUGIN_RUNTIMES.find((candidate) => candidate === value) ?? null;
}
function matchFieldType(value) {
    return exports.FIELD_TYPES.find((candidate) => candidate === value) ?? null;
}
function matchPermission(value) {
    return exports.PLUGIN_PERMISSIONS.find((candidate) => candidate === value) ?? null;
}
function validateField(value, index) {
    const scope = `settings.fields[${index}]`;
    if (!isRecord(value))
        return `invalid-field: ${scope}`;
    const key = value["key"];
    if (typeof key !== "string" || key.trim() === "")
        return `missing-field: ${scope}.key`;
    const rawType = value["type"];
    if (rawType === undefined)
        return `missing-field: ${scope}.type`;
    const type = matchFieldType(rawType);
    if (!type)
        return `invalid-field: ${scope}.type`;
    const label = value["label"];
    if (typeof label !== "string" || label.trim() === "")
        return `missing-field: ${scope}.label`;
    if (type === "select") {
        const options = value["options"];
        if (!Array.isArray(options) || options.length === 0)
            return `missing-field: ${scope}.options`;
        for (let optionIndex = 0; optionIndex < options.length; optionIndex += 1) {
            const option = options[optionIndex];
            if (!isRecord(option) || typeof option["value"] !== "string" || typeof option["label"] !== "string") {
                return `invalid-field: ${scope}.options[${optionIndex}]`;
            }
        }
    }
    const defaultValue = value["default"];
    if (defaultValue !== undefined) {
        const mismatch = type === "number"
            ? !(typeof defaultValue === "number" && Number.isFinite(defaultValue))
            : type === "boolean"
                ? typeof defaultValue !== "boolean"
                : typeof defaultValue !== "string";
        if (mismatch)
            return `invalid-field: ${scope}.default`;
    }
    for (const extraKey of ["placeholder", "description"]) {
        const extraValue = value[extraKey];
        if (extraValue !== undefined && typeof extraValue !== "string") {
            return `invalid-field: ${scope}.${extraKey}`;
        }
    }
    return null;
}
/**
 * 校验 `PiDesktop` 原始对象（不含 package.json 的 name/version/路径解析）。
 * 返回 null 表示合法；否则返回可读错误（错误串必含字段名）。
 */
function validateManifest(value) {
    if (!isRecord(value))
        return "manifest_must_be_object";
    const contract = value["contract"];
    if (contract === undefined)
        return "missing-field: contract";
    if (contract !== exports.SUPPORTED_CONTRACT)
        return `unsupported-contract: ${describeValue(contract)}`;
    const runtime = value["runtime"];
    if (runtime !== undefined && !matchRuntime(runtime))
        return "invalid-field: runtime";
    for (const pathKey of ["node", "ui"]) {
        const pathValue = value[pathKey];
        if (pathValue !== undefined && (typeof pathValue !== "string" || pathValue.trim() === "")) {
            return `invalid-field: ${pathKey}`;
        }
    }
    const slots = value["slots"];
    if (slots !== undefined) {
        if (!Array.isArray(slots))
            return "invalid-field: slots";
        for (const slot of slots) {
            if (!isSlot(slot))
                return `invalid-field: slots (unknown slot: ${describeValue(slot)})`;
        }
    }
    const permissions = value["permissions"];
    if (permissions !== undefined && !Array.isArray(permissions))
        return "invalid-field: permissions";
    const settings = value["settings"];
    if (settings !== undefined) {
        if (!isRecord(settings))
            return "invalid-field: settings";
        const title = settings["title"];
        if (typeof title !== "string" || title.trim() === "")
            return "missing-field: settings.title";
        const fields = settings["fields"];
        if (!Array.isArray(fields))
            return "missing-field: settings.fields";
        const seenKeys = new Set();
        for (let index = 0; index < fields.length; index += 1) {
            const failure = validateField(fields[index], index);
            if (failure)
                return failure;
            const field = fields[index];
            const key = isRecord(field) ? field["key"] : undefined;
            if (typeof key === "string") {
                if (seenKeys.has(key))
                    return `duplicate-field-key: settings.fields[${index}].key`;
                seenKeys.add(key);
            }
        }
    }
    const description = value["description"];
    if (description !== undefined && typeof description !== "string")
        return "invalid-field: description";
    return null;
}
function resolveManifestPath(root, value, field) {
    if (value === undefined)
        return { ok: true, path: null, reason: null };
    if (typeof value !== "string" || value.trim() === "") {
        return { ok: false, path: null, reason: `invalid-field: ${field}` };
    }
    const absolute = (0, node_path_1.resolve)(root, value);
    if (!(0, paths_1.isPathInside)(root, absolute)) {
        return { ok: false, path: null, reason: `path-escapes-root: ${field}` };
    }
    return { ok: true, path: absolute, reason: null };
}
function normalizeField(value) {
    const record = isRecord(value) ? value : {};
    const type = matchFieldType(record["type"]) ?? "string";
    const field = {
        key: typeof record["key"] === "string" ? record["key"] : "",
        type,
        label: typeof record["label"] === "string" ? record["label"] : "",
    };
    if (typeof record["placeholder"] === "string")
        field.placeholder = record["placeholder"];
    if (typeof record["description"] === "string")
        field.description = record["description"];
    const defaultValue = record["default"];
    if (typeof defaultValue === "string" || typeof defaultValue === "number" || typeof defaultValue === "boolean") {
        field.default = defaultValue;
    }
    const rawOptions = record["options"];
    if (Array.isArray(rawOptions)) {
        const options = [];
        for (const rawOption of rawOptions) {
            if (!isRecord(rawOption))
                continue;
            const optionValue = rawOption["value"];
            const optionLabel = rawOption["label"];
            if (typeof optionValue === "string" && typeof optionLabel === "string") {
                options.push({ value: optionValue, label: optionLabel });
            }
        }
        field.options = options;
    }
    return field;
}
/**
 * 解析插件包根下的 package.json 文本。
 * - 无 `PiDesktop` 键 / contract 缺失 → `not-a-pi-desktop-plugin`（不抛错）
 * - contract 非 1 → `unsupported-contract: <n>`（不抛错）
 * - 未知 permission → 忽略并收集到 `warnings`
 * - `config.own` 始终补入 `permissions`（读写的只是插件自己的配置；不产生 warning）
 */
function resolveManifest(root, pkgJsonText) {
    let parsed;
    try {
        parsed = JSON.parse(pkgJsonText);
    }
    catch (error) {
        return { ok: false, reason: `invalid-package-json: ${error instanceof Error ? error.message : String(error)}` };
    }
    if (!isRecord(parsed))
        return { ok: false, reason: "invalid-package-json: 顶层不是对象" };
    const raw = parsed["PiDesktop"];
    if (raw === undefined || !isRecord(raw))
        return { ok: false, reason: "not-a-pi-desktop-plugin" };
    const contract = raw["contract"];
    if (contract === undefined)
        return { ok: false, reason: "not-a-pi-desktop-plugin" };
    if (contract !== exports.SUPPORTED_CONTRACT)
        return { ok: false, reason: `unsupported-contract: ${describeValue(contract)}` };
    const validation = validateManifest(raw);
    if (validation !== null)
        return { ok: false, reason: validation };
    const name = parsed["name"];
    if (typeof name !== "string" || name.trim() === "")
        return { ok: false, reason: "missing-field: name" };
    const version = parsed["version"];
    if (typeof version !== "string" || version.trim() === "")
        return { ok: false, reason: "missing-field: version" };
    const absoluteRoot = (0, node_path_1.resolve)(root);
    const nodePath = resolveManifestPath(absoluteRoot, raw["node"], "node");
    if (!nodePath.ok)
        return { ok: false, reason: nodePath.reason ?? "invalid-field: node" };
    const uiPath = resolveManifestPath(absoluteRoot, raw["ui"], "ui");
    if (!uiPath.ok)
        return { ok: false, reason: uiPath.reason ?? "invalid-field: ui" };
    const warnings = [];
    const permissions = [];
    const rawPermissions = raw["permissions"];
    if (Array.isArray(rawPermissions)) {
        for (const entry of rawPermissions) {
            const matched = matchPermission(entry);
            if (matched) {
                if (!permissions.includes(matched))
                    permissions.push(matched);
            }
            else {
                warnings.push(`unknown-permission: ${describeValue(entry)}`);
            }
        }
    }
    // config.own 恒授予：它读写的是插件**自己的**配置（不涉及其他插件/宿主数据），
    // 未申报也补上，且不进 warnings（实现与文档对齐，避免默认权限不可用）。
    if (!permissions.includes("config.own"))
        permissions.push("config.own");
    const slots = [];
    const rawSlots = raw["slots"];
    if (Array.isArray(rawSlots)) {
        for (const entry of rawSlots) {
            if (isSlot(entry) && !slots.includes(entry))
                slots.push(entry);
        }
    }
    const rawSettings = raw["settings"];
    let settings = null;
    if (isRecord(rawSettings)) {
        const rawFields = rawSettings["fields"];
        const fields = Array.isArray(rawFields) ? rawFields.map(normalizeField) : [];
        settings = {
            title: typeof rawSettings["title"] === "string" ? rawSettings["title"] : "",
            fields,
        };
    }
    const runtime = matchRuntime(raw["runtime"]) ?? "auto";
    const description = typeof raw["description"] === "string"
        ? raw["description"]
        : typeof parsed["description"] === "string"
            ? parsed["description"]
            : null;
    const manifest = {
        id: derivePluginId(name),
        name,
        version,
        root: absoluteRoot,
        contract: exports.SUPPORTED_CONTRACT,
        node: nodePath.path,
        ui: uiPath.path,
        settings,
        slots,
        permissions,
        runtime,
        description,
    };
    return { ok: true, manifest, warnings };
}
