"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.DEFAULT_LOG_MAX_BYTES = exports.LOG_LEVELS = void 0;
exports.describeError = describeError;
exports.redactSecrets = redactSecrets;
exports.createPluginLogger = createPluginLogger;
// 插件日志（脱敏 + 按大小轮转），落 `<configRoot>/plugins-logs/<id>.log`
const promises_1 = require("node:fs/promises");
const node_path_1 = require("node:path");
const paths_1 = require("./paths");
exports.LOG_LEVELS = ["debug", "info", "warn", "error"];
exports.DEFAULT_LOG_MAX_BYTES = 512 * 1024;
/** 统一的错误描述（避免各处 `String(error)` 丢信息） */
function describeError(error) {
    if (error instanceof Error)
        return error.message;
    if (typeof error === "string")
        return error;
    try {
        return JSON.stringify(error) ?? String(error);
    }
    catch (stringifyError) {
        return `[unserializable error: ${stringifyError instanceof Error ? stringifyError.message : "unknown"}]`;
    }
}
const BEARER_PATTERN = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi;
const SECRET_KEY_PATTERN = /("?(?:token|password|passwd|secret|api[-_]?key|apikey|authorization|credential)"?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;}]+)/gi;
const PREFIXED_KEY_PATTERN = /\b(sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{8,}|xox[baprs]-[A-Za-z0-9-]{8,})\b/g;
const PRIVATE_KEY_BLOCK_PATTERN = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g;
/** 日志脱敏：token / password / secret / api key / Bearer / 常见前缀密钥 / PEM 私钥块 */
function redactSecrets(text) {
    return text
        .replace(PRIVATE_KEY_BLOCK_PATTERN, "-----BEGIN PRIVATE KEY-----***-----END PRIVATE KEY-----")
        .replace(BEARER_PATTERN, (_match, scheme) => `${scheme} ***`)
        .replace(SECRET_KEY_PATTERN, (_match, prefix) => `${prefix}***`)
        .replace(PREFIXED_KEY_PATTERN, "***");
}
function formatData(data) {
    if (data === undefined)
        return "";
    if (typeof data === "string")
        return ` ${data}`;
    try {
        return ` ${JSON.stringify(data)}`;
    }
    catch (error) {
        return ` [unserializable data: ${describeError(error)}]`;
    }
}
function createPluginLogger(options) {
    const filePath = (0, paths_1.pluginLogPath)(options.root, options.pluginId);
    const maxBytes = options.maxBytes ?? exports.DEFAULT_LOG_MAX_BYTES;
    const warn = options.onWarn ?? (() => undefined);
    let tail = Promise.resolve();
    async function rotateIfNeeded(nextBytes) {
        let currentSize = 0;
        try {
            const stats = await (0, promises_1.stat)(filePath);
            currentSize = stats.size;
        }
        catch (error) {
            if (isMissingFile(error))
                return;
            throw new Error(`log_stat_failed: ${filePath}: ${describeError(error)}`);
        }
        if (currentSize + nextBytes <= maxBytes)
            return;
        const rotated = `${filePath}.1`;
        try {
            await (0, promises_1.rm)(rotated, { force: true });
            await (0, promises_1.rename)(filePath, rotated);
        }
        catch (error) {
            warn(`log_rotate_failed: ${filePath}: ${describeError(error)}`);
        }
    }
    async function writeLine(line) {
        await (0, promises_1.mkdir)((0, node_path_1.dirname)(filePath), { recursive: true });
        const bytes = Buffer.byteLength(line, "utf8");
        await rotateIfNeeded(bytes);
        await (0, promises_1.appendFile)(filePath, line, { encoding: "utf8", mode: 0o600 });
    }
    return {
        path: filePath,
        write(level, message, data) {
            const line = `${new Date().toISOString()} ${level.toUpperCase()} ${redactSecrets(message)}${redactSecrets(formatData(data))}\n`;
            const run = tail.then(() => writeLine(line), () => writeLine(line));
            tail = run.catch((error) => {
                warn(`log_write_failed: ${filePath}: ${describeError(error)}`);
            });
            return tail;
        },
    };
}
function isMissingFile(error) {
    return (0, paths_1.isErrnoException)(error) && error.code === "ENOENT";
}
