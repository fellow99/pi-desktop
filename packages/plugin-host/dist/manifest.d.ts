/** 宿主支持的契约版本 */
export declare const SUPPORTED_CONTRACT = 1;
export type PluginSlot = "panel" | "settings";
export type PluginRuntime = "auto" | "inprocess" | "isolated";
export type Permission = "native.dialog" | "native.notification" | "native.clipboard" | "native.shell-open" | "native.window" | "piweb.api" | "agentdir.read" | "agentdir.write" | "fs.read" | "fs.write" | "net.outbound" | "config.own" | "spawn.node";
export type FieldType = "string" | "number" | "boolean" | "select" | "password";
export interface PluginField {
    key: string;
    type: FieldType;
    label: string;
    placeholder?: string;
    default?: string | number | boolean;
    options?: Array<{
        value: string;
        label: string;
    }>;
    description?: string;
}
export interface PluginSettingsSpec {
    title: string;
    fields: PluginField[];
}
export interface ResolvedManifest {
    /** 由 npm name 派生：'@foo/bar' -> 'foo__bar'；'bar' -> 'bar' */
    id: string;
    /** package.json name */
    name: string;
    /** package.json version */
    version: string;
    /** 包根绝对路径 */
    root: string;
    contract: 1;
    /** node 入口绝对路径（无则 null） */
    node: string | null;
    /** UI 模块绝对路径（无则 null） */
    ui: string | null;
    settings: PluginSettingsSpec | null;
    slots: PluginSlot[];
    permissions: Permission[];
    runtime: PluginRuntime;
    description: string | null;
}
export declare const PLUGIN_SLOTS: readonly PluginSlot[];
export declare const PLUGIN_RUNTIMES: readonly PluginRuntime[];
export declare const FIELD_TYPES: readonly FieldType[];
export declare const PLUGIN_PERMISSIONS: readonly Permission[];
/** 结构查询辅助：unknown → Record<string, unknown> */
export declare function isRecord(value: unknown): value is Record<string, unknown>;
/** 把未知值渲染成可读文本（用于错误信息；不可序列化时不抛错） */
export declare function describeValue(value: unknown): string;
/** '@foo/bar' -> 'foo__bar'；'bar' -> 'bar' */
export declare function derivePluginId(packageName: string): string;
/**
 * 校验 `PiDesktop` 原始对象（不含 package.json 的 name/version/路径解析）。
 * 返回 null 表示合法；否则返回可读错误（错误串必含字段名）。
 */
export declare function validateManifest(value: unknown): string | null;
export type ResolveManifestResult = {
    ok: true;
    manifest: ResolvedManifest;
    warnings: string[];
} | {
    ok: false;
    reason: string;
};
/**
 * 解析插件包根下的 package.json 文本。
 * - 无 `PiDesktop` 键 / contract 缺失 → `not-a-pi-desktop-plugin`（不抛错）
 * - contract 非 1 → `unsupported-contract: <n>`（不抛错）
 * - 未知 permission → 忽略并收集到 `warnings`
 * - `config.own` 始终补入 `permissions`（读写的只是插件自己的配置；不产生 warning）
 */
export declare function resolveManifest(root: string, pkgJsonText: string): ResolveManifestResult;
