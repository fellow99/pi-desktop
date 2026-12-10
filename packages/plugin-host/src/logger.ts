// 插件日志（脱敏 + 按大小轮转），落 `<configRoot>/plugins-logs/<id>.log`
import { appendFile, mkdir, rename, rm, stat } from "node:fs/promises";
import { dirname } from "node:path";
import { isErrnoException, pluginLogPath } from "./paths";

export type LogLevel = "debug" | "info" | "warn" | "error";

export const LOG_LEVELS: readonly LogLevel[] = ["debug", "info", "warn", "error"];
export const DEFAULT_LOG_MAX_BYTES = 512 * 1024;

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
export function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error) ?? String(error);
  } catch (stringifyError) {
    return `[unserializable error: ${stringifyError instanceof Error ? stringifyError.message : "unknown"}]`;
  }
}

const BEARER_PATTERN = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi;
const SECRET_KEY_PATTERN =
  /("?(?:token|password|passwd|secret|api[-_]?key|apikey|authorization|credential)"?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;}]+)/gi;
const PREFIXED_KEY_PATTERN = /\b(sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{8,}|xox[baprs]-[A-Za-z0-9-]{8,})\b/g;
const PRIVATE_KEY_BLOCK_PATTERN = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g;

/** 日志脱敏：token / password / secret / api key / Bearer / 常见前缀密钥 / PEM 私钥块 */
export function redactSecrets(text: string): string {
  return text
    .replace(PRIVATE_KEY_BLOCK_PATTERN, "-----BEGIN PRIVATE KEY-----***-----END PRIVATE KEY-----")
    .replace(BEARER_PATTERN, (_match: string, scheme: string) => `${scheme} ***`)
    .replace(SECRET_KEY_PATTERN, (_match: string, prefix: string) => `${prefix}***`)
    .replace(PREFIXED_KEY_PATTERN, "***");
}

function formatData(data: unknown): string {
  if (data === undefined) return "";
  if (typeof data === "string") return ` ${data}`;
  try {
    return ` ${JSON.stringify(data)}`;
  } catch (error) {
    return ` [unserializable data: ${describeError(error)}]`;
  }
}

export function createPluginLogger(options: PluginLoggerOptions): PluginLogger {
  const filePath = pluginLogPath(options.root, options.pluginId);
  const maxBytes = options.maxBytes ?? DEFAULT_LOG_MAX_BYTES;
  const warn = options.onWarn ?? (() => undefined);
  let tail: Promise<void> = Promise.resolve();

  async function rotateIfNeeded(nextBytes: number): Promise<void> {
    let currentSize = 0;
    try {
      const stats = await stat(filePath);
      currentSize = stats.size;
    } catch (error) {
      if (isMissingFile(error)) return;
      throw new Error(`log_stat_failed: ${filePath}: ${describeError(error)}`);
    }
    if (currentSize + nextBytes <= maxBytes) return;
    const rotated = `${filePath}.1`;
    try {
      await rm(rotated, { force: true });
      await rename(filePath, rotated);
    } catch (error) {
      warn(`log_rotate_failed: ${filePath}: ${describeError(error)}`);
    }
  }

  async function writeLine(line: string): Promise<void> {
    await mkdir(dirname(filePath), { recursive: true });
    const bytes = Buffer.byteLength(line, "utf8");
    await rotateIfNeeded(bytes);
    await appendFile(filePath, line, { encoding: "utf8", mode: 0o600 });
  }

  return {
    path: filePath,
    write(level: LogLevel, message: string, data?: unknown): Promise<void> {
      const line = `${new Date().toISOString()} ${level.toUpperCase()} ${redactSecrets(message)}${redactSecrets(
        formatData(data),
      )}\n`;
      const run = tail.then(
        () => writeLine(line),
        () => writeLine(line),
      );
      tail = run.catch((error: unknown) => {
        warn(`log_write_failed: ${filePath}: ${describeError(error)}`);
      });
      return tail;
    },
  };
}

function isMissingFile(error: unknown): boolean {
  return isErrnoException(error) && error.code === "ENOENT";
}
