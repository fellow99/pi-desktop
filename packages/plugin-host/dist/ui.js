"use strict";
// 插件 UI 模块契约（给插件 UI 实现引用；宿主不执行 UI 代码，pi-web 在沙箱 iframe 里加载）
Object.defineProperty(exports, "__esModule", { value: true });
exports.PLUGIN_UI_THEME_VARIABLES = exports.PLUGIN_UI_EXTENSIONS = exports.PLUGIN_UI_MAX_MODULE_BYTES = exports.PLUGIN_UI_INVOKE_CHANNEL_PREFIX = void 0;
/** UI invoke 转发的频道前缀约定：UI `invoke("greet")` → 插件 `events.on("ui:greet")` */
exports.PLUGIN_UI_INVOKE_CHANNEL_PREFIX = "ui:";
/** UI 模块供给上限（FR-014-033） */
exports.PLUGIN_UI_MAX_MODULE_BYTES = 2 * 1024 * 1024;
/** UI 模块允许的扩展名（.ts/.mts 由 pi-web 侧 stripTypeScriptTypes 处理） */
exports.PLUGIN_UI_EXTENSIONS = [".js", ".mjs", ".ts", ".mts"];
/** 沙箱 iframe 的主题变量白名单（与 pi-web `PluginTab` 的主题推送同源，随 data-theme 变化重推） */
exports.PLUGIN_UI_THEME_VARIABLES = [
    "--bg",
    "--bg-panel",
    "--bg-hover",
    "--bg-selected",
    "--border",
    "--text",
    "--text-muted",
    "--text-dim",
    "--accent",
    "--user-bg",
    "--tool-bg",
    "--danger",
    "--warning",
    "--success",
    "--font-mono",
];
