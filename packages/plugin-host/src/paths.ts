// 配置根解析与配置目录布局（契约 v1 · 四端同构）
import { isAbsolute, join, relative, resolve } from "node:path";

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
export function resolveConfigRoot(options: ResolveConfigRootOptions): string {
  const env = options.env ?? process.env;
  const override = env["PI_DESKTOP_CONFIG_ROOT"];
  if (typeof override === "string" && override.trim() !== "") return resolve(override.trim());
  if (options.platform === "desktop") {
    if (options.home.trim() === "") {
      throw new Error('config_root_unresolved: platform "desktop" 需要 home 目录');
    }
    return join(options.home, ".pi-desktop");
  }
  const filesDir = options.filesDir;
  if (typeof filesDir !== "string" || filesDir.trim() === "") {
    throw new Error(`config_root_unresolved: platform "${options.platform}" 需要 filesDir`);
  }
  return join(filesDir, "pi-desktop");
}

/** Node 的 ErrnoException 判定（避免各处 as 断言） */
export function isErrnoException(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}

const PLUGIN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** 插件 id 只来自 npm 名派生，禁止任何路径分隔符（防目录穿越） */
export function assertSafePluginId(pluginId: string): string {
  if (!PLUGIN_ID_PATTERN.test(pluginId)) throw new Error(`invalid_plugin_id: ${pluginId}`);
  return pluginId;
}

/** target 是否落在 root 内（含 root 自身）；两侧都应先 resolve/realpath */
export function isPathInside(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** `<root>/plugins.json` 安装注册表 */
export function pluginRegistryPath(root: string): string {
  return join(root, "plugins.json");
}

/** `<root>/plugins-install/` 插件代码安装根（与 pi 的发现路径完全隔离） */
export function pluginsInstallDir(root: string): string {
  return join(root, "plugins-install");
}

/** `<root>/plugins-install/<id>` 单插件安装目录 */
export function pluginInstallDir(root: string, pluginId: string): string {
  return join(pluginsInstallDir(root), assertSafePluginId(pluginId));
}

/** `<root>/plugins/<id>/` 插件配置与数据目录（卸载默认保留） */
export function pluginConfigDir(root: string, pluginId: string): string {
  return join(root, "plugins", assertSafePluginId(pluginId));
}

/** `<root>/plugins/<id>/data/` 插件自有数据目录（fs.* 钉在此处） */
export function pluginDataDir(root: string, pluginId: string): string {
  return join(pluginConfigDir(root, pluginId), "data");
}

/** `<root>/plugins-logs/<id>.log` 插件日志（按大小轮转） */
export function pluginLogPath(root: string, pluginId: string): string {
  return join(root, "plugins-logs", `${assertSafePluginId(pluginId)}.log`);
}

/** `<root>/plugins-runtime/` isolated 模式生成的 worker 运行时脚本 */
export function pluginRuntimeDir(root: string): string {
  return join(root, "plugins-runtime");
}
