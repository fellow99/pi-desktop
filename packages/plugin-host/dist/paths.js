"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.resolveConfigRoot = resolveConfigRoot;
exports.isErrnoException = isErrnoException;
exports.assertSafePluginId = assertSafePluginId;
exports.isPathInside = isPathInside;
exports.pluginRegistryPath = pluginRegistryPath;
exports.pluginsInstallDir = pluginsInstallDir;
exports.pluginInstallDir = pluginInstallDir;
exports.pluginConfigDir = pluginConfigDir;
exports.pluginDataDir = pluginDataDir;
exports.pluginLogPath = pluginLogPath;
exports.pluginRuntimeDir = pluginRuntimeDir;
// 配置根解析与配置目录布局（契约 v1 · 四端同构）
const node_path_1 = require("node:path");
/**
 * 解析壳私有配置根。
 * - `PI_DESKTOP_CONFIG_ROOT` 优先（测试与运维逃生口）
 * - desktop → `<home>/.pi-desktop`
 * - ark / android → `<filesDir>/pi-desktop`
 */
function resolveConfigRoot(options) {
    const env = options.env ?? process.env;
    const override = env["PI_DESKTOP_CONFIG_ROOT"];
    if (typeof override === "string" && override.trim() !== "")
        return (0, node_path_1.resolve)(override.trim());
    if (options.platform === "desktop") {
        if (options.home.trim() === "") {
            throw new Error('config_root_unresolved: platform "desktop" 需要 home 目录');
        }
        return (0, node_path_1.join)(options.home, ".pi-desktop");
    }
    const filesDir = options.filesDir;
    if (typeof filesDir !== "string" || filesDir.trim() === "") {
        throw new Error(`config_root_unresolved: platform "${options.platform}" 需要 filesDir`);
    }
    return (0, node_path_1.join)(filesDir, "pi-desktop");
}
/** Node 的 ErrnoException 判定（避免各处 as 断言） */
function isErrnoException(error) {
    return error instanceof Error && "code" in error;
}
const PLUGIN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
/** 插件 id 只来自 npm 名派生，禁止任何路径分隔符（防目录穿越） */
function assertSafePluginId(pluginId) {
    if (!PLUGIN_ID_PATTERN.test(pluginId))
        throw new Error(`invalid_plugin_id: ${pluginId}`);
    return pluginId;
}
/** target 是否落在 root 内（含 root 自身）；两侧都应先 resolve/realpath */
function isPathInside(root, target) {
    const rel = (0, node_path_1.relative)(root, target);
    return rel === "" || (!rel.startsWith("..") && !(0, node_path_1.isAbsolute)(rel));
}
/** `<root>/plugins.json` 安装注册表 */
function pluginRegistryPath(root) {
    return (0, node_path_1.join)(root, "plugins.json");
}
/** `<root>/plugins-install/` 插件代码安装根（与 pi 的发现路径完全隔离） */
function pluginsInstallDir(root) {
    return (0, node_path_1.join)(root, "plugins-install");
}
/** `<root>/plugins-install/<id>` 单插件安装目录 */
function pluginInstallDir(root, pluginId) {
    return (0, node_path_1.join)(pluginsInstallDir(root), assertSafePluginId(pluginId));
}
/** `<root>/plugins/<id>/` 插件配置与数据目录（卸载默认保留） */
function pluginConfigDir(root, pluginId) {
    return (0, node_path_1.join)(root, "plugins", assertSafePluginId(pluginId));
}
/** `<root>/plugins/<id>/data/` 插件自有数据目录（fs.* 钉在此处） */
function pluginDataDir(root, pluginId) {
    return (0, node_path_1.join)(pluginConfigDir(root, pluginId), "data");
}
/** `<root>/plugins-logs/<id>.log` 插件日志（按大小轮转） */
function pluginLogPath(root, pluginId) {
    return (0, node_path_1.join)(root, "plugins-logs", `${assertSafePluginId(pluginId)}.log`);
}
/** `<root>/plugins-runtime/` isolated 模式生成的 worker 运行时脚本 */
function pluginRuntimeDir(root) {
    return (0, node_path_1.join)(root, "plugins-runtime");
}
