// 安装注册表：`<configRoot>/plugins.json`（{schemaVersion, contract, entries[]}），原子写
import { readFile } from "node:fs/promises";
import { writeJsonAtomic } from "./config-store";
import type { PluginRuntime } from "./manifest";
import { assertSafePluginId, isErrnoException, pluginRegistryPath } from "./paths";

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

export const REGISTRY_SCHEMA_VERSION = 1;
export const REGISTRY_CONTRACT = 1;
/** 注册表允许比单插件配置更大，但仍设上限防爆 */
export const REGISTRY_FILE_MAX_BYTES = 4 * 1024 * 1024;

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecordLike(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const RUNTIMES: readonly PluginRuntime[] = ["auto", "inprocess", "isolated"];

function validateRecord(value: unknown, warn: (message: string) => void): PluginRecord | null {
  if (!isRecordLike(value)) {
    warn("registry_invalid_entry: 条目不是对象（已丢弃）");
    return null;
  }
  const id = value["id"];
  const name = value["name"];
  const source = value["source"];
  const version = value["version"];
  const enabled = value["enabled"];
  const runtime = value["runtime"];
  const installedAt = value["installedAt"];
  const manifestHash = value["manifestHash"];
  if (
    typeof id !== "string" ||
    typeof name !== "string" ||
    typeof source !== "string" ||
    typeof version !== "string" ||
    typeof enabled !== "boolean" ||
    typeof installedAt !== "string" ||
    typeof manifestHash !== "string"
  ) {
    warn("registry_invalid_entry: 字段缺失或类型不符（已丢弃）");
    return null;
  }
  try {
    assertSafePluginId(id);
  } catch (error) {
    warn(`registry_invalid_entry: ${describeError(error)}（已丢弃）`);
    return null;
  }
  const runtimeValue = RUNTIMES.find((candidate) => candidate === runtime);
  if (!runtimeValue) {
    warn(`registry_invalid_entry: ${id} runtime 非法（已丢弃）`);
    return null;
  }
  return {
    id,
    name,
    source,
    version,
    enabled,
    runtime: runtimeValue,
    installedAt,
    manifestHash,
  };
}

function copyRecord(record: PluginRecord): PluginRecord {
  return { ...record };
}

export function createPluginRegistry(root: string, options: PluginRegistryOptions = {}): PluginRegistry {
  const filePath = pluginRegistryPath(root);
  const warn = options.onWarn ?? (() => undefined);
  let tail: Promise<void> = Promise.resolve();

  function serialize<T>(task: () => Promise<T>): Promise<T> {
    const run = tail.then(task, task);
    tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async function readEntries(): Promise<PluginRecord[]> {
    let text: string;
    try {
      text = await readFile(filePath, "utf8");
    } catch (error) {
      if (isErrnoException(error) && error.code === "ENOENT") return [];
      throw new Error(`registry_read_failed: ${filePath}: ${describeError(error)}`);
    }
    if (Buffer.byteLength(text, "utf8") > REGISTRY_FILE_MAX_BYTES) {
      throw new Error(`registry_too_large: ${filePath} 超过 ${REGISTRY_FILE_MAX_BYTES} bytes`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      warn(`registry_corrupt: ${filePath}: ${describeError(error)}（按空注册表处理）`);
      return [];
    }
    if (!isRecordLike(parsed)) {
      warn(`registry_corrupt: ${filePath}: 顶层不是对象（按空注册表处理）`);
      return [];
    }
    const entries = parsed["entries"];
    if (!Array.isArray(entries)) {
      warn(`registry_corrupt: ${filePath}: entries 不是数组（按空注册表处理）`);
      return [];
    }
    const output: PluginRecord[] = [];
    for (const entry of entries) {
      const record = validateRecord(entry, warn);
      if (record) output.push(record);
    }
    return output;
  }

  async function writeEntries(entries: PluginRecord[]): Promise<void> {
    await writeJsonAtomic(
      filePath,
      { schemaVersion: REGISTRY_SCHEMA_VERSION, contract: REGISTRY_CONTRACT, entries },
      REGISTRY_FILE_MAX_BYTES,
    );
  }

  return {
    list(): Promise<PluginRecord[]> {
      return serialize(async () => (await readEntries()).map(copyRecord));
    },

    get(id: string): Promise<PluginRecord | undefined> {
      return serialize(async () => {
        const found = (await readEntries()).find((record) => record.id === id);
        return found ? copyRecord(found) : undefined;
      });
    },

    upsert(record: PluginRecord): Promise<void> {
      return serialize(async () => {
        const validated = validateRecord(record, (message) => {
          throw new Error(`registry_invalid_record: ${message}`);
        });
        if (!validated) throw new Error("registry_invalid_record");
        const entries = await readEntries();
        const index = entries.findIndex((entry) => entry.id === validated.id);
        if (index >= 0) entries[index] = validated;
        else entries.push(validated);
        await writeEntries(entries);
      });
    },

    remove(id: string): Promise<void> {
      return serialize(async () => {
        const entries = await readEntries();
        const next = entries.filter((entry) => entry.id !== id);
        if (next.length === entries.length) return;
        await writeEntries(next);
      });
    },

    setEnabled(id: string, enabled: boolean): Promise<void> {
      return serialize(async () => {
        const entries = await readEntries();
        const target = entries.find((entry) => entry.id === id);
        if (!target) throw new Error(`plugin_not_found: ${id}`);
        if (target.enabled === enabled) return;
        target.enabled = enabled;
        await writeEntries(entries);
      });
    },
  };
}
