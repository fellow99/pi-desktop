// I5（事件 64 KiB 上限）/ I8（UI 模块 mtime 缓存）/ Minor（UI-only 状态、路径 symlink 逃逸）
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pluginHost from "../dist/index.js";

const {
  createPluginHost,
  createUiModuleCache,
  PLUGIN_EVENT_MAX_BYTES,
  resolveWithinRoot,
  uiModuleVersion,
  UI_MODULE_CACHE_MAX_ENTRIES,
} = pluginHost;

async function makeTempDir(prefix) {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

function sha12(text) {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex").slice(0, 12);
}

async function writePackage(dir, pkg) {
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, "package.json"), JSON.stringify(pkg, null, 2), "utf8");
}

function makeHost(home, warnings, overrides = {}) {
  return createPluginHost({
    platform: "desktop",
    home,
    agentDir: path.join(home, "agent"),
    piWebBaseUrl: "http://127.0.0.1:9",
    supportsIsolated: false,
    native: {},
    onWarn: (message) => warnings.push(message),
    ...overrides,
  });
}

test("I5 事件总线：单条事件 > 64 KiB → 降级 payload_too_large，不抛错、不丢订阅者", async () => {
  assert.equal(PLUGIN_EVENT_MAX_BYTES, 64 * 1024);
  const home = await makeTempDir("pi-host-event-cap-");
  const pluginDir = await makeTempDir("pi-event-plugin-");
  const warnings = [];
  await writePackage(pluginDir, {
    name: "event-plugin",
    version: "0.0.1",
    type: "module",
    PiDesktop: { contract: 1, node: "./node.js" },
  });
  await fs.writeFile(
    path.join(pluginDir, "node.js"),
    `export default function (host) {
       host.events.on("ui:huge", () => { host.events.emit("huge", { blob: "x".repeat(70000) }); return { ok: true }; });
       host.events.on("ui:small", () => { host.events.emit("small", { n: 1 }); return { ok: true }; });
       host.events.on("ui:circular", () => { const loop = {}; loop.self = loop; host.events.emit("circular", loop); return { ok: true }; });
     }
    `,
    "utf8",
  );

  const host = makeHost(home, warnings);
  try {
    await host.start();
    await host.install(pluginDir);
    const seenA = [];
    const seenB = [];
    host.onEvent((event) => seenA.push(event));
    host.onEvent((event) => seenB.push(event));

    assert.deepEqual(await host.invoke("event-plugin", "huge"), { ok: true });
    // 两个订阅者都收到（不丢订阅者），且拿到的都是降级事件
    assert.equal(seenA.length, 1);
    assert.equal(seenB.length, 1);
    assert.deepEqual(seenA[0], {
      plugin: "event-plugin",
      channel: "huge",
      data: null,
      error: "payload_too_large",
    });
    assert.deepEqual(seenB[0], seenA[0]);
    assert.ok(warnings.some((message) => message.includes("plugin_event_payload_too_large")));

    // 未超限事件原样投递
    assert.deepEqual(await host.invoke("event-plugin", "small"), { ok: true });
    assert.deepEqual(seenA[1], { plugin: "event-plugin", channel: "small", data: { n: 1 } });
    assert.equal(seenA[1].error, undefined);

    // 不可序列化（循环引用）也不抛错，降级为 payload_unserializable
    assert.deepEqual(await host.invoke("event-plugin", "circular"), { ok: true });
    assert.equal(seenA[2].channel, "circular");
    assert.equal(seenA[2].data, null);
    assert.equal(seenA[2].error, "payload_unserializable");
    assert.equal(seenB.length, 3);
  } finally {
    await host.stop();
    await fs.rm(home, { recursive: true, force: true });
    await fs.rm(pluginDir, { recursive: true, force: true });
  }
});

test("I8 readUiModuleMeta：mtime+size 命中缓存，内容变化后失效并换 version", async () => {
  const home = await makeTempDir("pi-host-ui-cache-");
  const pluginDir = await makeTempDir("pi-ui-cache-plugin-");
  const warnings = [];
  const uiSource = "export default function mount(){ return 1; }\n";
  await writePackage(pluginDir, {
    name: "ui-cache-plugin",
    version: "0.0.1",
    type: "module",
    PiDesktop: { contract: 1, ui: "./ui.js" },
  });
  const uiPath = path.join(pluginDir, "ui.js");
  await fs.writeFile(uiPath, uiSource, "utf8");

  const host = makeHost(home, warnings);
  try {
    await host.start();
    await host.install(pluginDir);

    const first = await host.readUiModuleMeta("ui-cache-plugin");
    assert.equal(first.code, uiSource);
    assert.equal(first.version, sha12(uiSource));
    assert.equal(uiModuleVersion(uiSource), first.version);

    // 缓存命中：同一内容得到同一 version
    const second = await host.readUiModuleMeta("ui-cache-plugin");
    assert.deepEqual(second, first);
    assert.equal(await host.readUiModule("ui-cache-plugin"), uiSource);

    // 只改 mtime（内容不变）→ 重新读取，version 仍然是内容哈希
    const later = new Date(Date.now() + 5000);
    await fs.utimes(uiPath, later, later);
    const third = await host.readUiModuleMeta("ui-cache-plugin");
    assert.equal(third.version, first.version);
    assert.equal(third.code, uiSource);

    // 内容变化 → version 变化
    const nextSource = "export default function mount(){ return 22; }\n";
    await fs.writeFile(uiPath, nextSource, "utf8");
    const fourth = await host.readUiModuleMeta("ui-cache-plugin");
    assert.notEqual(fourth.version, first.version);
    assert.equal(fourth.version, sha12(nextSource));
    assert.equal(await host.readUiModule("ui-cache-plugin"), nextSource);
  } finally {
    await host.stop();
    await fs.rm(home, { recursive: true, force: true });
    await fs.rm(pluginDir, { recursive: true, force: true });
  }
});

test("I8 createUiModuleCache：超过 32 条按 mtimeMs 最旧淘汰", () => {
  assert.equal(UI_MODULE_CACHE_MAX_ENTRIES, 32);
  const limit = createUiModuleCache(UI_MODULE_CACHE_MAX_ENTRIES);
  for (let index = 0; index < UI_MODULE_CACHE_MAX_ENTRIES; index += 1) {
    limit.set(`k${index}`, { code: `c${index}`, version: `v${index}`, mtimeMs: 1000 + index, size: index });
  }
  assert.equal(limit.size, 32);
  limit.set("k32", { code: "c32", version: "v32", mtimeMs: 5000, size: 32 });
  assert.equal(limit.size, 32);
  // 最旧（mtimeMs 最小）的 k0 被淘汰，新条目与其余条目保留
  assert.equal(limit.get("k0"), undefined);
  assert.equal(limit.get("k1").version, "v1");
  assert.equal(limit.get("k32").version, "v32");

  // 小容量与淘汰顺序：更旧的 mtimeMs 先走，即便它是后插入的
  const tiny = createUiModuleCache(2);
  tiny.set("new", { code: "n", version: "n", mtimeMs: 900, size: 1 });
  tiny.set("older", { code: "o", version: "o", mtimeMs: 10, size: 1 });
  tiny.set("oldest", { code: "z", version: "z", mtimeMs: 1, size: 1 });
  assert.equal(tiny.size, 2);
  assert.equal(tiny.get("oldest"), undefined);
  tiny.clear();
  assert.equal(tiny.size, 0);
});

test("Minor：只有 ui、没有 node 的插件 status=stopped（不判 error），invoke 报 plugin_not_running", async () => {
  const home = await makeTempDir("pi-host-ui-only-");
  const pluginDir = await makeTempDir("pi-ui-only-plugin-");
  const warnings = [];
  await writePackage(pluginDir, {
    name: "ui-only-plugin",
    version: "0.0.1",
    type: "module",
    PiDesktop: { contract: 1, ui: "./ui.js" },
  });
  await fs.writeFile(path.join(pluginDir, "ui.js"), "export default function mount() {}\n", "utf8");

  const host = makeHost(home, warnings);
  try {
    await host.start();
    await host.install(pluginDir);
    const view = (await host.list()).find((entry) => entry.id === "ui-only-plugin");
    assert.equal(view.status, "stopped");
    assert.equal(view.enabled, true);
    assert.match(view.error, /manifest_missing_node_entry/);
    assert.equal(warnings.some((message) => message.includes("manifest_missing_node_entry")), false);
    await assert.rejects(() => host.invoke("ui-only-plugin", "echo"), /plugin_not_running|plugin_not_found/);
    // UI 模块仍可正常供给
    assert.match(await host.readUiModule("ui-only-plugin"), /export default function mount/);
  } finally {
    await host.stop();
    await fs.rm(home, { recursive: true, force: true });
    await fs.rm(pluginDir, { recursive: true, force: true });
  }
});

test("Minor：fs.*/agentdir.* 越界判断走 realpath，指向包外的 symlink 被拒", async (t) => {
  const home = await makeTempDir("pi-path-guard-");
  const dataDir = path.join(home, "plugins", "demo", "data");
  const outside = path.join(home, "outside");
  await fs.mkdir(dataDir, { recursive: true });
  await fs.mkdir(outside, { recursive: true });
  await fs.writeFile(path.join(outside, "secret.txt"), "secret", "utf8");

  // 正常路径仍放行
  assert.equal(await resolveWithinRoot(dataDir, "ok/nested.txt", "fs.write"), path.join(dataDir, "ok", "nested.txt"));
  assert.equal(await resolveWithinRoot(outside, "secret.txt", "agentdir.read"), path.join(outside, "secret.txt"));

  // 纯 `..` 越界
  await assert.rejects(() => resolveWithinRoot(dataDir, "../evil.txt", "fs.read"), /path_escapes_root: fs\.read/);

  const linkPath = path.join(dataDir, "escape");
  try {
    await fs.symlink(outside, linkPath, process.platform === "win32" ? "junction" : "dir");
  } catch (error) {
    t.skip(`当前环境无法创建符号链接（${error.code}），已跳过 symlink 断言`);
    return;
  }
  // 已存在的包外文件：realpath 落在 base 外 → 拒绝
  await assert.rejects(() => resolveWithinRoot(dataDir, "escape/secret.txt", "fs.read"), /path_escapes_root: fs\.read/);
  // 尚不存在但会经符号链接目录写入的目标 → 同样拒绝（用最近已存在祖先的 realpath 判断）
  await assert.rejects(() => resolveWithinRoot(dataDir, "escape/new.txt", "fs.write"), /path_escapes_root: fs\.write/);
  // 符号链接自身也不放行
  await assert.rejects(() => resolveWithinRoot(dataDir, "escape", "fs.read"), /path_escapes_root: fs\.read/);
});


/*
 * 面板 → 宿主（契约 §5.3 的 `ctx.emit`）：面板在自己的沙箱 iframe 里没有网络，`ctx.emit` 由宿主
 * 代它广播。这条能力必须真的存在 —— 缺了它 emit 会以 `method_not_found` 静默失效（复审 C5）。
 */
test("events.emit 把面板的 emit 广播成总线事件（插件与订阅者都收到）", async () => {
  const home = await makeTempDir("pi-host-emit-");
  const pluginDir = await makeTempDir("pi-emit-plugin-");
  const warnings = [];
  await writePackage(pluginDir, {
    name: "emit-plugin",
    version: "0.0.1",
    type: "module",
    PiDesktop: { contract: 1, node: "./node.js" },
  });
  await fs.writeFile(
    path.join(pluginDir, "node.js"),
    `export default function (host) {
       host.events.on("panel:ping", (data) => { host.log("info", "plugin saw ping", data); });
     }
    `,
    "utf8",
  );
  const host = makeHost(home, warnings);
  try {
    await host.start();
    await host.install(pluginDir);
    const seen = [];
    host.onEvent((event) => seen.push(event));
    assert.deepEqual(await host.invoke("emit-plugin", "events.emit", { channel: "panel:ping", data: { n: 1 } }), { ok: true });
    const match = seen.find((event) => event.channel === "panel:ping");
    assert.ok(match, `未收到 panel:ping：${JSON.stringify(seen)}`);
    assert.deepEqual(match.data, { n: 1 });
    assert.equal(match.plugin, "emit-plugin");
  } finally {
    await host.stop();
    await fs.rm(home, { recursive: true, force: true });
    await fs.rm(pluginDir, { recursive: true, force: true });
  }
});

test("events.emit 拒绝空/超长 channel", async () => {
  const home = await makeTempDir("pi-host-emit-bad-");
  const pluginDir = await makeTempDir("pi-emit-bad-plugin-");
  const warnings = [];
  await writePackage(pluginDir, {
    name: "emit-bad",
    version: "0.0.1",
    type: "module",
    PiDesktop: { contract: 1, node: "./node.js" },
  });
  await fs.writeFile(path.join(pluginDir, "node.js"), "export default function () {}\n", "utf8");
  const host = makeHost(home, warnings);
  try {
    await host.start();
    await host.install(pluginDir);
    await assert.rejects(() => host.invoke("emit-bad", "events.emit", { channel: "  " }), /invalid_channel/);
    await assert.rejects(() => host.invoke("emit-bad", "events.emit", { channel: "x".repeat(201) }), /invalid_channel/);
  } finally {
    await host.stop();
    await fs.rm(home, { recursive: true, force: true });
    await fs.rm(pluginDir, { recursive: true, force: true });
  }
});
