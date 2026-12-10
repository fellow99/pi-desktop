// 插件 UI 模块契约（给插件 UI 实现引用；宿主不执行 UI 代码，pi-web 在沙箱 iframe 里加载）

/** UI 模块收到的上下文（由 pi-web 的 PluginTab 注入） */
export interface PluginUiApi {
  readonly pluginId: string;
  /** 调用插件 Node 侧 `host.events.on("ui:<method>", …)` 处理器 */
  invoke<T = unknown>(method: string, params?: unknown): Promise<T>;
  /** 订阅宿主广播事件（`tick` / `config.changed` / 自定义频道） */
  on(channel: string, handler: (data: unknown) => void): () => void;
  emit(channel: string, data?: unknown): void;
  /** 应用主题变量（18 个 CSS 变量，随 data-theme 变化重推） */
  readonly theme: Record<string, string>;
  readonly locale: string;
  close(): void;
}

export interface PluginUiHandle {
  dispose(): void;
}

/** UI 模块默认导出签名：`export default function mount(el, ctx) { … }` */
export type PluginUiMount = (element: HTMLElement, api: PluginUiApi) => PluginUiHandle | void;

/** UI invoke 转发的频道前缀约定：UI `invoke("greet")` → 插件 `events.on("ui:greet")` */
export const PLUGIN_UI_INVOKE_CHANNEL_PREFIX = "ui:";

/** UI 模块供给上限（FR-014-033） */
export const PLUGIN_UI_MAX_MODULE_BYTES = 2 * 1024 * 1024;

/** UI 模块允许的扩展名（.ts/.mts 由 pi-web 侧 stripTypeScriptTypes 处理） */
export const PLUGIN_UI_EXTENSIONS: readonly string[] = [".js", ".mjs", ".ts", ".mts"];

/** 沙箱 iframe 的主题变量白名单（与 pi-web `PluginTab` 的主题推送同源，随 data-theme 变化重推） */
export const PLUGIN_UI_THEME_VARIABLES: readonly string[] = [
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
