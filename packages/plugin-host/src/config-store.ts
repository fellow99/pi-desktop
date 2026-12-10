// 插件配置存储：`config.json`（非密钥） + `secrets.json`（password 字段），0600 + 原子写 + 串行队列
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isErrnoException, pluginConfigDir } from "./paths";
import { isRecord, type PluginField } from "./manifest";

export const CONFIG_SCHEMA_VERSION = 1;
/** 单文件 JSON 上限：超过即拒写（防把配置当数据库） */
export const CONFIG_FILE_MAX_BYTES = 512 * 1024;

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
  maskedView(): Promise<Record<string, { hasValue: true } | unknown>>;
}

interface StoredFileShape {
  schemaVersion: number;
  updatedAt: string;
  values: Record<string, unknown>;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 原子写 JSON：临时文件 + rename，0600；体积超限抛 `config_too_large`。
 * registry.ts 复用本函数（同一套写入纪律）。
 */
export async function writeJsonAtomic(filePath: string, value: unknown, maxBytes: number = CONFIG_FILE_MAX_BYTES): Promise<void> {
  const text = `${JSON.stringify(value, null, 2)}\n`;
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes > maxBytes) {
    throw new Error(`config_too_large: ${filePath}: ${bytes} bytes > ${maxBytes} bytes`);
  }
  await mkdir(dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    await writeFile(tempPath, text, { encoding: "utf8", mode: 0o600 });
    await rename(tempPath, filePath);
  } catch (error) {
    try {
      await rm(tempPath, { force: true });
    } catch (cleanupError) {
      throw new Error(`config_write_failed: ${describeError(error)}（临时文件清理失败：${describeError(cleanupError)}）`);
    }
    throw error instanceof Error ? error : new Error(`config_write_failed: ${describeError(error)}`);
  }
}

interface ValidatedValues {
  config: Record<string, unknown>;
  secrets: Record<string, unknown>;
}

/** 按 fields 校验写入值：类型不符即抛 `config_type_mismatch: <key>`；未知 key 丢弃 + warn */
function validateValues(
  fields: readonly PluginField[],
  values: Record<string, unknown>,
  warn: (message: string) => void,
): ValidatedValues {
  const byKey = new Map<string, PluginField>();
  for (const field of fields) byKey.set(field.key, field);
  const config: Record<string, unknown> = {};
  const secrets: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(values)) {
    const field = byKey.get(key);
    if (!field) {
      warn(`config_unknown_key: ${key}（已丢弃）`);
      continue;
    }
    if (field.type === "password") {
      if (typeof value !== "string") throw new Error(`config_type_mismatch: ${key}`);
      secrets[key] = value;
      continue;
    }
    switch (field.type) {
      case "string":
      case "select":
        if (typeof value !== "string") throw new Error(`config_type_mismatch: ${key}`);
        config[key] = value;
        break;
      case "number":
        if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`config_type_mismatch: ${key}`);
        config[key] = value;
        break;
      case "boolean":
        if (typeof value !== "boolean") throw new Error(`config_type_mismatch: ${key}`);
        config[key] = value;
        break;
    }
  }
  return { config, secrets };
}

function assertStoredValue(key: string, value: unknown, field: PluginField): void {
  const matches =
    field.type === "number"
      ? typeof value === "number" && Number.isFinite(value)
      : field.type === "boolean"
        ? typeof value === "boolean"
        : typeof value === "string";
  if (!matches) throw new Error(`config_type_mismatch: ${key}`);
}

/** 过滤磁盘历史值：只保留声明的非 password key，并且类型必须仍然合法 */
function sanitizeConfig(
  values: Record<string, unknown>,
  fields: readonly PluginField[],
  warn: (message: string) => void,
): Record<string, unknown> {
  const byKey = new Map<string, PluginField>();
  for (const field of fields) byKey.set(field.key, field);
  const output: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(values)) {
    const field = byKey.get(key);
    if (!field) {
      warn(`config_unknown_key: ${key}（已忽略）`);
      continue;
    }
    if (field.type === "password") continue;
    try {
      assertStoredValue(key, value, field);
      output[key] = value;
    } catch (error) {
      warn(`config_invalid_stored_value: ${describeError(error)}（已忽略）`);
    }
  }
  return output;
}

function sanitizeSecrets(
  values: Record<string, unknown>,
  fields: readonly PluginField[],
  warn: (message: string) => void,
): Record<string, unknown> {
  const passwordKeys = new Set<string>();
  for (const field of fields) if (field.type === "password") passwordKeys.add(field.key);
  const output: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(values)) {
    if (!passwordKeys.has(key)) {
      warn(`config_unknown_secret: ${key}（已忽略）`);
      continue;
    }
    if (typeof value !== "string") {
      warn(`config_type_mismatch: ${key}（secrets 已忽略）`);
      continue;
    }
    output[key] = value;
  }
  return output;
}

export function createConfigStore(options: ConfigStoreOptions): PluginConfigStore {
  const dir = pluginConfigDir(options.root, options.pluginId);
  const configPath = join(dir, "config.json");
  const secretsPath = join(dir, "secrets.json");
  const warn = options.onWarn ?? (() => undefined);
  const fields = options.fields;
  let tail: Promise<void> = Promise.resolve();

  /** 串行队列：写操作排队执行，避免并发 set 互相覆盖 */
  function serialize<T>(task: () => Promise<T>): Promise<T> {
    const run = tail.then(task, task);
    tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async function readValues(filePath: string): Promise<Record<string, unknown>> {
    let text: string;
    try {
      text = await readFile(filePath, "utf8");
    } catch (error) {
      if (isErrnoException(error) && error.code === "ENOENT") return {};
      throw new Error(`config_read_failed: ${filePath}: ${describeError(error)}`);
    }
    if (Buffer.byteLength(text, "utf8") > CONFIG_FILE_MAX_BYTES) {
      throw new Error(`config_too_large: ${filePath} 超过 ${CONFIG_FILE_MAX_BYTES} bytes`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      warn(`config_corrupt: ${filePath}: ${describeError(error)}（按无配置处理）`);
      return {};
    }
    if (!isRecord(parsed)) {
      warn(`config_corrupt: ${filePath}: 顶层不是对象（按无配置处理）`);
      return {};
    }
    const values = parsed["values"];
    if (values === undefined) return {};
    if (!isRecord(values)) {
      warn(`config_corrupt: ${filePath}: values 不是对象（按无配置处理）`);
      return {};
    }
    return values;
  }

  async function readConfig(): Promise<Record<string, unknown>> {
    return sanitizeConfig(await readValues(configPath), fields, warn);
  }

  async function readSecrets(): Promise<Record<string, unknown>> {
    return sanitizeSecrets(await readValues(secretsPath), fields, warn);
  }

  async function writeStored(filePath: string, values: Record<string, unknown>): Promise<void> {
    const payload: StoredFileShape = {
      schemaVersion: CONFIG_SCHEMA_VERSION,
      updatedAt: new Date().toISOString(),
      values,
    };
    await writeJsonAtomic(filePath, payload, CONFIG_FILE_MAX_BYTES);
  }

  return {
    load(): Promise<Record<string, unknown>> {
      return serialize(readConfig);
    },

    set(values: Record<string, unknown>): Promise<void> {
      return serialize(async () => {
        const incoming = validateValues(fields, values, warn);
        const nextConfig = await readConfig();
        Object.assign(nextConfig, incoming.config);
        const nextSecrets = await readSecrets();
        Object.assign(nextSecrets, incoming.secrets);
        await writeStored(configPath, nextConfig);
        await writeStored(secretsPath, nextSecrets);
      });
    },

    secret(key: string): Promise<string | undefined> {
      return serialize(async () => {
        const secrets = await readSecrets();
        const value = secrets[key];
        return typeof value === "string" ? value : undefined;
      });
    },

    maskedView(): Promise<Record<string, { hasValue: true } | unknown>> {
      return serialize(async () => {
        const view: Record<string, unknown> = { ...(await readConfig()) };
        const secrets = await readSecrets();
        for (const field of fields) {
          if (field.type !== "password") continue;
          const value = secrets[field.key];
          if (typeof value === "string" && value.length > 0) view[field.key] = { hasValue: true };
        }
        return view;
      });
    },
  };
}
