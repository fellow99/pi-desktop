// TC-U006..TC-U010：插件配置存储（未知 key / 类型校验 / password 隔离 / 体积上限 / 串行队列）
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pluginHost from "../dist/index.js";

const { createConfigStore, CONFIG_FILE_MAX_BYTES } = pluginHost;

const FIELDS = [
  { key: "greeting", type: "string", label: "Greeting" },
  { key: "count", type: "number", label: "Count" },
  { key: "loud", type: "boolean", label: "Loud" },
  { key: "mode", type: "select", label: "Mode", options: [{ value: "a", label: "A" }] },
  { key: "token", type: "password", label: "Token" },
];

async function makeStore(pluginId = "demo-plugin") {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "pi-plugin-config-"));
  const warnings = [];
  const store = createConfigStore({ root, pluginId, fields: FIELDS, onWarn: (message) => warnings.push(message) });
  const dir = path.join(root, "plugins", pluginId);
  return { root, store, warnings, dir };
}

async function readJson(filePath) {
  return JSON.parse(await fs.readFile(filePath, "utf8"));
}

test("写入 / 读取：非密钥字段往返，config.json 形状正确", async () => {
  const { store, dir } = await makeStore();
  await store.set({ greeting: "hi", count: 3, loud: true, mode: "a" });

  assert.deepEqual(await store.load(), { greeting: "hi", count: 3, loud: true, mode: "a" });

  const stored = await readJson(path.join(dir, "config.json"));
  assert.equal(stored.schemaVersion, 1);
  assert.equal(typeof stored.updatedAt, "string");
  assert.deepEqual(stored.values, { greeting: "hi", count: 3, loud: true, mode: "a" });
});

test("set 为合并语义（partial update），不会清掉未提交的键", async () => {
  const { store } = await makeStore();
  await store.set({ greeting: "hi", count: 1 });
  await store.set({ loud: false });
  assert.deepEqual(await store.load(), { greeting: "hi", count: 1, loud: false });
});

test("TC-U006 未知 key 丢弃 + WARN，其余保留", async () => {
  const { store, warnings } = await makeStore();
  await store.set({ greeting: "hi", unknownKey: "dropped" });
  const values = await store.load();
  assert.deepEqual(values, { greeting: "hi" });
  assert.ok(warnings.some((message) => message.includes("config_unknown_key: unknownKey")));
});

test("TC-U007 类型不符 → 抛 config_type_mismatch（不做隐式转换）", async () => {
  const { store } = await makeStore();
  await assert.rejects(() => store.set({ count: "42" }), /config_type_mismatch: count/);
  await assert.rejects(() => store.set({ loud: "true" }), /config_type_mismatch: loud/);
  await assert.rejects(() => store.set({ greeting: 1 }), /config_type_mismatch: greeting/);
  await assert.rejects(() => store.set({ token: 123 }), /config_type_mismatch: token/);
  await assert.rejects(() => store.set({ count: Number.NaN }), /config_type_mismatch: count/);
  await assert.rejects(() => store.set({ count: Number.POSITIVE_INFINITY }), /config_type_mismatch: count/);
  // 拒写后未留下任何配置
  assert.deepEqual(await store.load(), {});
});

test("TC-U008 password 落 secrets.json；load() 不回显；maskedView 只给 hasValue", async () => {
  const { store, dir } = await makeStore();
  await store.set({ greeting: "hi", token: "s3cr3t" });

  const config = await readJson(path.join(dir, "config.json"));
  const secrets = await readJson(path.join(dir, "secrets.json"));
  assert.equal(config.values.token, undefined);
  assert.deepEqual(config.values, { greeting: "hi" });
  assert.deepEqual(secrets.values, { token: "s3cr3t" });

  assert.deepEqual(await store.load(), { greeting: "hi" });
  assert.equal(await store.secret("token"), "s3cr3t");
  assert.equal(await store.secret("missing"), undefined);

  const masked = await store.maskedView();
  assert.deepEqual(masked.token, { hasValue: true });
  assert.equal(JSON.stringify(masked).includes("s3cr3t"), false);
  assert.equal(masked.greeting, "hi");

  if (process.platform !== "win32") {
    for (const file of ["config.json", "secrets.json"]) {
      const info = await fs.stat(path.join(dir, file));
      assert.equal(info.mode & 0o777, 0o600, `${file} 应为 0600`);
    }
  }
});

test("password 无值时 maskedView 不出现该键", async () => {
  const { store } = await makeStore();
  await store.set({ greeting: "hi" });
  const masked = await store.maskedView();
  assert.equal("token" in masked, false);
});

test("TC-U009 配置超过 512 KiB → 抛 config_too_large 且不落盘", async () => {
  const { store, dir } = await makeStore();
  await store.set({ greeting: "ok" });
  const huge = "x".repeat(CONFIG_FILE_MAX_BYTES + 1024);
  await assert.rejects(() => store.set({ greeting: huge }), /config_too_large/);
  assert.deepEqual(await store.load(), { greeting: "ok" });
  const files = await fs.readdir(dir);
  assert.deepEqual(files.filter((name) => name.endsWith(".tmp")), []);
});

test("TC-U010 并发两次 set() → 串行队列，JSON 完整且后一次生效", async () => {
  const { store, dir } = await makeStore();
  await Promise.all([store.set({ greeting: "first", count: 1 }), store.set({ greeting: "second", loud: true })]);
  const stored = await readJson(path.join(dir, "config.json"));
  assert.equal(stored.values.greeting, "second");
  assert.equal(stored.values.count, 1);
  assert.equal(stored.values.loud, true);
  assert.deepEqual(await store.load(), { greeting: "second", count: 1, loud: true });

  const files = await fs.readdir(dir);
  assert.deepEqual(files.filter((name) => name.endsWith(".tmp")), []);
});

test("损坏的 config.json 按「无配置」处理并告警（不抛错）", async () => {
  const { store, dir, warnings } = await makeStore();
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, "config.json"), "{ broken", "utf8");
  assert.deepEqual(await store.load(), {});
  assert.ok(warnings.some((message) => message.includes("config_corrupt")));
});

test("磁盘上的历史值：未声明 key / 错误类型被忽略并告警", async () => {
  const { store, dir, warnings } = await makeStore();
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(
    path.join(dir, "config.json"),
    JSON.stringify({
      schemaVersion: 1,
      updatedAt: new Date().toISOString(),
      values: { greeting: "hi", legacyKey: "x", count: "not-a-number", token: "leaked" },
    }),
    "utf8",
  );
  assert.deepEqual(await store.load(), { greeting: "hi" });
  assert.ok(warnings.some((message) => message.includes("config_unknown_key: legacyKey")));
  assert.ok(warnings.some((message) => message.includes("config_type_mismatch: count")));
  // password 值即使被手写进 config.json 也不会出现在 load()
  assert.equal(JSON.stringify(await store.load()).includes("leaked"), false);
});
