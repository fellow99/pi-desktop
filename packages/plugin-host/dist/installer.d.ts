import { type ResolvedManifest } from "./manifest";
import { type PlatformKind } from "./paths";
import type { PluginRecord } from "./registry";
export type PluginSourceKind = "npm" | "git" | "local";
export interface PluginSource {
    kind: PluginSourceKind;
    /** 原始 source 字符串（写进注册表） */
    raw: string;
    /** npm 包名 / git url / 本地目录 */
    target: string;
    /** npm 版本（无则 null） */
    version: string | null;
    /** git ref（无则 null） */
    ref: string | null;
}
export type CommandRunner = (command: string, args: string[], options: {
    cwd?: string;
}) => Promise<string>;
export interface InstallerOptions {
    root: string;
    platform: PlatformKind;
    supportsIsolated: boolean;
    onWarn?: (message: string) => void;
    onLog?: (message: string) => void;
    /** 测试注入用（默认走原生 npm / git） */
    runCommand?: CommandRunner;
}
export interface InstalledPlugin {
    manifest: ResolvedManifest;
    record: PluginRecord;
    /** 插件代码根（manifest.root 相同，npm 安装时为 node_modules/<name>） */
    installRoot: string;
}
/** 解析 `npm:<spec>` / `git:<url>[@ref]` / 本地路径（含 `file:` 前缀） */
export declare function parsePluginSource(source: string): PluginSource;
/** 读取插件包根的 package.json 文本（缺失时给可读错误） */
export declare function readPluginPackageJson(installRoot: string): Promise<string>;
/** 解析注册表条目对应的插件代码根（npm → node_modules/<name>；git → 安装目录；本地 → 源目录） */
export declare function resolveInstallRoot(configRoot: string, record: PluginRecord): string;
/**
 * 安装插件：解析源 → 拉取（npm/git）/ 校验本地目录 → 校验 manifest → 返回待写入注册表的记录。
 * manifest 不合格一律抛 `install_rejected: <reason>`（安装即拒，不留半成品）。
 */
export declare function installPlugin(options: InstallerOptions, source: string): Promise<InstalledPlugin>;
/** 只删受管安装目录（npm/git）；本地源目录永不删除 */
export declare function removePluginInstall(options: InstallerOptions, record: PluginRecord): Promise<void>;
/** 卸载：删代码；`purge: true` 才删 `<configRoot>/plugins/<id>/`（默认保留配置与数据） */
export declare function uninstallPlugin(options: InstallerOptions, record: PluginRecord, uninstallOptions?: {
    purge?: boolean;
}): Promise<void>;
