/** 四端平台标识：desktop/hos 走 Electron，ark/android 走进程内 Node */
export type PlatformKind = "desktop" | "ark" | "android";
export interface ResolveConfigRootOptions {
    platform: PlatformKind;
    /** 用户主目录（desktop/hos 用） */
    home: string;
    /** 应用私有目录（ark/android 的 filesDir） */
    filesDir?: string;
    /** 环境变量表（默认 process.env，便于测试注入） */
    env?: Record<string, string | undefined>;
}
/**
 * 解析壳私有配置根。
 * - `PI_DESKTOP_CONFIG_ROOT` 优先（测试与运维逃生口）
 * - desktop → `<home>/.pi-desktop`
 * - ark / android → `<filesDir>/pi-desktop`
 */
export declare function resolveConfigRoot(options: ResolveConfigRootOptions): string;
/** Node 的 ErrnoException 判定（避免各处 as 断言） */
export declare function isErrnoException(error: unknown): error is NodeJS.ErrnoException;
/** 插件 id 只来自 npm 名派生，禁止任何路径分隔符（防目录穿越） */
export declare function assertSafePluginId(pluginId: string): string;
/** target 是否落在 root 内（含 root 自身）；两侧都应先 resolve/realpath */
export declare function isPathInside(root: string, target: string): boolean;
/** `<root>/plugins.json` 安装注册表 */
export declare function pluginRegistryPath(root: string): string;
/** `<root>/plugins-install/` 插件代码安装根（与 pi 的发现路径完全隔离） */
export declare function pluginsInstallDir(root: string): string;
/** `<root>/plugins-install/<id>` 单插件安装目录 */
export declare function pluginInstallDir(root: string, pluginId: string): string;
/** `<root>/plugins/<id>/` 插件配置与数据目录（卸载默认保留） */
export declare function pluginConfigDir(root: string, pluginId: string): string;
/** `<root>/plugins/<id>/data/` 插件自有数据目录（fs.* 钉在此处） */
export declare function pluginDataDir(root: string, pluginId: string): string;
/** `<root>/plugins-logs/<id>.log` 插件日志（按大小轮转） */
export declare function pluginLogPath(root: string, pluginId: string): string;
/** `<root>/plugins-runtime/` isolated 模式生成的 worker 运行时脚本 */
export declare function pluginRuntimeDir(root: string): string;
