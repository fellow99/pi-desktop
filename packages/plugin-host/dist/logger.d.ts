export type LogLevel = "debug" | "info" | "warn" | "error";
export declare const LOG_LEVELS: readonly LogLevel[];
export declare const DEFAULT_LOG_MAX_BYTES: number;
export interface PluginLoggerOptions {
    root: string;
    pluginId: string;
    /** 单文件上限，超出则轮转到 `<file>.1`（默认 512 KiB） */
    maxBytes?: number;
    /** 日志自身故障只告警，绝不打断调用方 */
    onWarn?: (message: string) => void;
}
export interface PluginLogger {
    readonly path: string;
    write(level: LogLevel, message: string, data?: unknown): Promise<void>;
}
/** 统一的错误描述（避免各处 `String(error)` 丢信息） */
export declare function describeError(error: unknown): string;
/** 日志脱敏：token / password / secret / api key / Bearer / 常见前缀密钥 / PEM 私钥块 */
export declare function redactSecrets(text: string): string;
export declare function createPluginLogger(options: PluginLoggerOptions): PluginLogger;
