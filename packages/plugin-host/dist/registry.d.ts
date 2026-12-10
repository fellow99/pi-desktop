import type { PluginRuntime } from "./manifest";
export interface PluginRecord {
    id: string;
    name: string;
    /** 安装源：`npm:<spec>` / `git:<url>[@ref]` / 本地绝对路径 */
    source: string;
    version: string;
    enabled: boolean;
    runtime: PluginRuntime;
    installedAt: string;
    manifestHash: string;
}
export interface PluginRegistry {
    list(): Promise<PluginRecord[]>;
    get(id: string): Promise<PluginRecord | undefined>;
    /** 按 id 覆盖或新增 */
    upsert(record: PluginRecord): Promise<void>;
    remove(id: string): Promise<void>;
    setEnabled(id: string, enabled: boolean): Promise<void>;
}
export interface PluginRegistryOptions {
    onWarn?: (message: string) => void;
}
export declare const REGISTRY_SCHEMA_VERSION = 1;
export declare const REGISTRY_CONTRACT = 1;
/** 注册表允许比单插件配置更大，但仍设上限防爆 */
export declare const REGISTRY_FILE_MAX_BYTES: number;
export declare function createPluginRegistry(root: string, options?: PluginRegistryOptions): PluginRegistry;
