import { type PluginField } from "./manifest";
export declare const CONFIG_SCHEMA_VERSION = 1;
/** 单文件 JSON 上限：超过即拒写（防把配置当数据库） */
export declare const CONFIG_FILE_MAX_BYTES: number;
export interface ConfigStoreOptions {
    root: string;
    pluginId: string;
    fields: PluginField[];
    /** 未知 key / 损坏文件等告警出口（可选） */
    onWarn?: (message: string) => void;
}
export interface PluginConfigStore {
    /** 不含 password 值的配置（仅非密钥字段） */
    load(): Promise<Record<string, unknown>>;
    /** 合并写入（partial update）：串行队列 + 类型校验 + 原子写 */
    set(values: Record<string, unknown>): Promise<void>;
    secret(key: string): Promise<string | undefined>;
    /** password 字段 → `{hasValue: true}`（无值则不出现）；非密钥字段给原值 */
    maskedView(): Promise<Record<string, {
        hasValue: true;
    } | unknown>>;
}
/**
 * 原子写 JSON：临时文件 + rename，0600；体积超限抛 `config_too_large`。
 * registry.ts 复用本函数（同一套写入纪律）。
 */
export declare function writeJsonAtomic(filePath: string, value: unknown, maxBytes?: number): Promise<void>;
export declare function createConfigStore(options: ConfigStoreOptions): PluginConfigStore;
