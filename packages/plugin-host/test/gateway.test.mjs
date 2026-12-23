// TC-U004 / TC-U012 / TC-U013 / TC-I001..TC-I005：网关（权限过滤 / 协议编解码 / 双模式）与宿主集成
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pluginHost from "../dist/index.js";

const {
  createFallbackSpawn,
  createInProcessGateway,
  createIsolatedGateway,
  createPluginHost,
  decodeGatewayMessage,
  encodeGatewayMessage,
  filterByPermissions,
  resolveRuntimeMode,
} = pluginHost;

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXAMPLE_PLUGIN = path.join(HERE, "..", "examples", "hello-plugin");
const HELLO_ID = "fellow99__pi-desktop-plugin-hello";

async function makeTempDir(prefix) {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

async function waitFor(predicate, timeoutMs = 8000, intervalMs = 20) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error("waitFor timeout");
}

function makeManifest(overrides = {}) {
  return {
    id: "iso-demo",
    name: "iso-demo",
    version: "0.0.1",
    root: overrides.root ?? os.tmpdir(),
    contract: 1,
    node: overrides.node ?? null,
    ui: null,
    settings: null,
    slots: [],
    permissions: [],
    runtime: "isolated",
    description: null,
    ...overrides,
  };
}

function makeHandlers(calls = []) {
  return {
    async handle(method, params) {
      calls.push({ method, params });
      switch (method) {
        case "config.get":
          return { greeting: "hi" };
        case "config.set":
          return null;
        case "config.secret":
          return "s3cr3t";
        case "native.dialog.open":
          return { canceled: true };
        case "log.write":
          return null;
        default:
          throw new Error(`unknown_method: ${method}`);
      }
    },
  };
}

test("TC-U012 filterByPermissions：未申报的能力被拒绝，log/events 恒允许", () => {
  assert.deepEqual(filterByPermissions("native.dialog.open", []), {
    allowed: false,
    reason: 'permission_denied: "native.dialog.open" requires "native.dialog"',
  });
  assert.deepEqual(filterByPermissions("native.dialog.open", ["native.dialog"]), { allowed: true });
  assert.deepEqual(filterByPermissions("native.notify", ["native.notification"]), { allowed: true });
  assert.deepEqual(filterByPermissions("native.clipboard.write", ["native.clipboard"]), { allowed: true });
  assert.deepEqual(filterByPermissions("native.shell.openPath", ["native.shell-open"]), { allowed: true });
  assert.deepEqual(filterByPermissions("native.window.state", ["native.window"]), { allowed: true });
  assert.deepEqual(filterByPermissions("piweb.fetch", ["piweb.api"]), { allowed: true });
  assert.deepEqual(filterByPermissions("agentdir.read", ["agentdir.read"]), { allowed: true });
  assert.deepEqual(filterByPermissions("agentdir.write", ["agentdir.read"]), {
    allowed: false,
    reason: 'permission_denied: "agentdir.write" requires "agentdir.write"',
  });
  assert.deepEqual(filterByPermissions("fs.read", ["fs.read"]), { allowed: true });
  assert.deepEqual(filterByPermissions("fs.write", ["fs.read"]), {
    allowed: false,
    reason: 'permission_denied: "fs.write" requires "fs.write"',
  });
  assert.deepEqual(filterByPermissions("net.fetch", ["net.outbound"]), { allowed: true });
  assert.deepEqual(filterByPermissions("config.get", ["config.own"]), { allowed: true });
  assert.deepEqual(filterByPermissions("log.write", []), { allowed: true });
  assert.deepEqual(filterByPermissions("events.emit", []), { allowed: true });

  const unknown = filterByPermissions("danger.zone", ["native.dialog"]);
  assert.equal(unknown.allowed, false);
  assert.match(unknown.reason, /unknown capability/);
  assert.equal(filterByPermissions("", []).allowed, false);
});

test("TC-U004 resolveRuntimeMode：isolated 在无隔离能力端降级为 inprocess + 警告", () => {
  const downgraded = resolveRuntimeMode("isolated", false);
  assert.equal(downgraded.mode, "inprocess");
  assert.match(downgraded.warning, /runtime_downgraded/);

  assert.deepEqual(resolveRuntimeMode("isolated", true), { mode: "isolated", warning: null });
  assert.deepEqual(resolveRuntimeMode("inprocess", true), { mode: "inprocess", warning: null });
  assert.deepEqual(resolveRuntimeMode("auto", true), { mode: "isolated", warning: null });
  assert.deepEqual(resolveRuntimeMode("auto", false), { mode: "inprocess", warning: null });
});

test("TC-U013 网关协议编解码：invoke/result/error/event/control 往返一致", () => {
  const messages = [
    { kind: "invoke", id: 1, method: "config.get" },
    { kind: "invoke", id: 2, method: "native.dialog.open", params: { title: "t", detail: [1, 2, 3] } },
    { kind: "response", id: 1, result: { a: 1, b: [true, null] } },
    { kind: "error", id: 2, error: { code: "permission_denied", message: "nope" } },
    { kind: "event", channel: "tick", data: { count: 3 } },
    { kind: "control", type: "ready" },
    { kind: "control", type: "log", level: "warn", message: "hello" },
  ];
  for (const message of messages) {
    const encoded = encodeGatewayMessage(message);
    assert.equal(typeof encoded, "string");
    assert.deepEqual(decodeGatewayMessage(encoded), message);
    // 也接受已经解析好的对象
    assert.deepEqual(decodeGatewayMessage(JSON.parse(encoded)), message);
  }
  assert.equal(decodeGatewayMessage("{ broken"), null);
  assert.equal(decodeGatewayMessage("{}"), null);
  assert.equal(decodeGatewayMessage(42), null);
});

test("inprocess 网关：invoke 分发到 ui:<method>，emit 双向可达，stop 调 onShutdown", async () => {
  const dir = await makeTempDir("pi-gateway-inprocess-");
  const entry = path.join(dir, "plugin.mjs");
  await fs.writeFile(
    entry,
    `export default function (host) {
       host.events.on("ui:echo", (params) => ({ echoed: params }));
       host.events.on("custom", (data) => { host.events.emit("echoed", { received: data }); });
       host.events.emit("started", { ok: true });
       host.onShutdown(() => { host.events.emit("shutdown", { ok: true }); });
     }
    `,
    "utf8",
  );
  const events = [];
  const warnings = [];
  const gateway = createInProcessGateway({
    pluginId: "inproc-demo",
    manifest: makeManifest({ id: "inproc-demo", runtime: "inprocess", node: entry, root: dir }),
    piWebBaseUrl: "http://127.0.0.1:9",
    entryPath: entry,
    handlers: makeHandlers(),
    permissions: ["config.own"],
    onEvent: (channel, data) => events.push({ channel, data }),
    onLog: () => undefined,
    onWarn: (message) => warnings.push(message),
  });

  try {
    await gateway.start();
    assert.equal(gateway.running, true);
    await waitFor(() => events.some((event) => event.channel === "started"));

    assert.deepEqual(await gateway.invoke("echo", { nested: { x: 1 } }), { echoed: { nested: { x: 1 } } });
    gateway.emit("custom", { n: 7 });
    await waitFor(() => events.some((event) => event.channel === "echoed"));
    assert.deepEqual(events.find((event) => event.channel === "echoed").data, { received: { n: 7 } });

    await assert.rejects(() => gateway.invoke("missing", undefined), /method_not_found: missing/);

    // 未申报权限在 inprocess 下只告警，不硬拒
    await gateway.start();
    await gateway.stop();
    assert.equal(gateway.running, false);
    assert.ok(events.some((event) => event.channel === "shutdown"));
    assert.deepEqual(warnings, []);
  } finally {
    await gateway.stop();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("inprocess：未申报权限只告警（不阻断 host 能力调用）", async () => {
  const dir = await makeTempDir("pi-gateway-inprocess-warn-");
  const entry = path.join(dir, "plugin.mjs");
  await fs.writeFile(entry, `export default function (host) { host.events.on("ui:open", () => host.native.showOpenDialog({})); }\n`, "utf8");
  const warnings = [];
  const calls = [];
  const gateway = createInProcessGateway({
    pluginId: "inproc-warn",
    manifest: makeManifest({ id: "inproc-warn", runtime: "inprocess", node: entry, root: dir }),
    piWebBaseUrl: "http://127.0.0.1:9",
    entryPath: entry,
    handlers: makeHandlers(calls),
    permissions: [],
    onEvent: () => undefined,
    onLog: () => undefined,
    onWarn: (message) => warnings.push(message),
  });
  try {
    await gateway.start();
    assert.deepEqual(await gateway.invoke("open", undefined), { canceled: true });
    assert.ok(warnings.some((message) => message.includes("permission_denied")));
  } finally {
    await gateway.stop();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("isolated 网关（child_process 退路）：echo / config 往返 + 插件事件", async () => {
  const dir = await makeTempDir("pi-gateway-isolated-");
  const entry = path.join(dir, "plugin.mjs");
  await fs.writeFile(
    entry,
    `export default function (host) {
       host.events.on("ui:echo", (params) => params);
       host.events.on("ui:cfg", () => host.config.get());
       host.events.emit("hello", { ok: true });
     }
    `,
    "utf8",
  );
  const events = [];
  const gateway = createIsolatedGateway({
    pluginId: "iso-demo",
    manifest: makeManifest({ node: entry, root: dir, permissions: ["config.own"] }),
    piWebBaseUrl: "http://127.0.0.1:9",
    entryPath: entry,
    workerScriptPath: path.join(dir, "runtime", "iso-demo.worker.mjs"),
    spawn: createFallbackSpawn(),
    handlers: makeHandlers(),
    permissions: ["config.own"],
    onEvent: (channel, data) => events.push({ channel, data }),
    onLog: () => undefined,
    onWarn: () => undefined,
    readyTimeoutMs: 15_000,
  });

  try {
    await gateway.start();
    assert.equal(gateway.running, true);
    assert.equal(gateway.mode, "isolated");
    assert.deepEqual(await gateway.invoke("echo", { a: 1, nested: { b: [2] } }), { a: 1, nested: { b: [2] } });
    assert.deepEqual(await gateway.invoke("cfg", undefined), { greeting: "hi" });
    await waitFor(() => events.some((event) => event.channel === "hello"));
  } finally {
    await gateway.stop();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("TC-U012 isolated：未申报 native.dialog → permission_denied；申报后可调用", async () => {
  const dir = await makeTempDir("pi-gateway-isolated-perm-");
  const entry = path.join(dir, "plugin.mjs");
  await fs.writeFile(entry, `export default function (host) { host.events.on("ui:ask", () => host.native.showOpenDialog({ title: "x" })); }\n`, "utf8");

  const deniedWarnings = [];
  const denied = createIsolatedGateway({
    pluginId: "iso-denied",
    manifest: makeManifest({ id: "iso-denied", node: entry, root: dir, permissions: [] }),
    piWebBaseUrl: "http://127.0.0.1:9",
    entryPath: entry,
    workerScriptPath: path.join(dir, "runtime", "iso-denied.worker.mjs"),
    spawn: createFallbackSpawn(),
    handlers: makeHandlers(),
    permissions: [],
    onEvent: () => undefined,
    onLog: () => undefined,
    onWarn: (message) => deniedWarnings.push(message),
    readyTimeoutMs: 15_000,
  });

  const allowed = createIsolatedGateway({
    pluginId: "iso-allowed",
    manifest: makeManifest({ id: "iso-allowed", node: entry, root: dir, permissions: ["native.dialog"] }),
    piWebBaseUrl: "http://127.0.0.1:9",
    entryPath: entry,
    workerScriptPath: path.join(dir, "runtime", "iso-allowed.worker.mjs"),
    spawn: createFallbackSpawn(),
    handlers: makeHandlers(),
    permissions: ["native.dialog"],
    onEvent: () => undefined,
    onLog: () => undefined,
    onWarn: () => undefined,
    readyTimeoutMs: 15_000,
  });

  try {
    await denied.start();
    await assert.rejects(() => denied.invoke("ask", undefined), /permission_denied/);
    assert.ok(deniedWarnings.some((message) => message.includes("permission_denied")));

    await allowed.start();
    assert.deepEqual(await allowed.invoke("ask", undefined), { canceled: true });
  } finally {
    await denied.stop();
    await allowed.stop();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("piwebBaseUrl 转发：inprocess 与 isolated 模式下插件均能读到宿主基址（反向需求 G1）", async () => {
  const entrySource = `export default function (host) {
     host.events.on("ui:baseUrl", () => host.piwebBaseUrl);
   }
  `;
  const inprocDir = await makeTempDir("pi-gateway-baseurl-inproc-");
  const inprocEntry = path.join(inprocDir, "plugin.mjs");
  await fs.writeFile(inprocEntry, entrySource, "utf8");

  const inproc = createInProcessGateway({
    pluginId: "baseurl-inproc",
    manifest: makeManifest({ id: "baseurl-inproc", runtime: "inprocess", node: inprocEntry, root: inprocDir }),
    piWebBaseUrl: "http://127.0.0.1:4321",
    entryPath: inprocEntry,
    handlers: makeHandlers(),
    permissions: [],
    onEvent: () => undefined,
    onLog: () => undefined,
    onWarn: () => undefined,
  });
  try {
    await inproc.start();
    assert.deepEqual(await inproc.invoke("baseUrl", undefined), "http://127.0.0.1:4321");
  } finally {
    await inproc.stop();
    await fs.rm(inprocDir, { recursive: true, force: true });
  }

  const isoDir = await makeTempDir("pi-gateway-baseurl-iso-");
  const isoEntry = path.join(isoDir, "plugin.mjs");
  await fs.writeFile(isoEntry, entrySource, "utf8");

  const isolated = createIsolatedGateway({
    pluginId: "baseurl-iso",
    manifest: makeManifest({ id: "baseurl-iso", runtime: "isolated", node: isoEntry, root: isoDir, permissions: [] }),
    piWebBaseUrl: "http://127.0.0.1:4321",
    entryPath: isoEntry,
    workerScriptPath: path.join(isoDir, "runtime", "baseurl-iso.worker.mjs"),
    spawn: createFallbackSpawn(),
    handlers: makeHandlers(),
    permissions: [],
    onEvent: () => undefined,
    onLog: () => undefined,
    onWarn: () => undefined,
    readyTimeoutMs: 15_000,
  });
  try {
    await isolated.start();
    assert.deepEqual(await isolated.invoke("baseUrl", undefined), "http://127.0.0.1:4321");
  } finally {
    await isolated.stop();
    await fs.rm(isoDir, { recursive: true, force: true });
  }
});

test("TC-I001/TC-I002/TC-I004/TC-I008 hello-plugin inprocess：invoke / 事件 / 配置 / 禁用 / UI 模块", async () => {
  const home = await makeTempDir("pi-host-inprocess-");
  const warnings = [];
  const host = createPluginHost({
    platform: "desktop",
    home,
    agentDir: path.join(home, "agent"),
    piWebBaseUrl: "http://127.0.0.1:9",
    supportsIsolated: false,
    native: { notify: () => undefined },
    onWarn: (message) => warnings.push(message),
  });

  try {
    await host.start();
    const installed = await host.install(EXAMPLE_PLUGIN);
    assert.equal(installed.id, HELLO_ID);
    assert.equal(installed.version, "0.1.0");

    const view = (await host.list()).find((entry) => entry.id === HELLO_ID);
    assert.equal(view.mode, "inprocess");
    assert.equal(view.status, "running");
    assert.equal(view.enabled, true);
    assert.deepEqual(view.slots, ["panel", "settings"]);
    assert.deepEqual(view.permissions, ["config.own", "native.notification"]);
    assert.equal(view.settings.title, "Hello");
    assert.equal(view.settings.fields.length, 3);

    // TC-I001 invoke echo 返回同参
    assert.deepEqual(await host.invoke(HELLO_ID, "echo", { a: [1, 2], s: "x" }), { a: [1, 2], s: "x" });

    const greet = await host.invoke(HELLO_ID, "greet", { name: "pi" });
    assert.equal(greet.text, "hello, pi!");
    assert.equal(greet.greeting, "hello");

    // 配置写入 + config.changed 广播 + password 隔离
    const events = [];
    const off = host.onEvent((event) => events.push(event));
    await host.config.set(HELLO_ID, { greeting: "howdy", loud: true, token: "t0ken" });
    assert.ok(events.some((event) => event.channel === "config.changed" && event.plugin === HELLO_ID));
    off();

    assert.deepEqual(await host.config.get(HELLO_ID), { greeting: "howdy", loud: true });
    const masked = await host.config.masked(HELLO_ID);
    assert.deepEqual(masked.token, { hasValue: true });
    assert.equal(JSON.stringify(masked).includes("t0ken"), false);

    const greetLoud = await host.invoke(HELLO_ID, "greet", { name: "pi" });
    assert.equal(greetLoud.text, "HOWDY, PI!");

    const echoedConfig = await host.invoke(HELLO_ID, "config");
    assert.equal(echoedConfig.greeting, "howdy");
    assert.equal(echoedConfig.token, undefined);

    // UI 模块供给
    const uiModule = await host.readUiModule(HELLO_ID);
    assert.match(uiModule, /export default function mount/);

    // TC-I004 禁用 → invoke 立即 plugin_not_found，配置仍可读
    await host.setEnabled(HELLO_ID, false);
    await assert.rejects(() => host.invoke(HELLO_ID, "echo", {}), /plugin_not_found/);
    const disabledView = (await host.list()).find((entry) => entry.id === HELLO_ID);
    assert.equal(disabledView.enabled, false);
    assert.equal(disabledView.status, "stopped");
    assert.deepEqual(await host.config.get(HELLO_ID), { greeting: "howdy", loud: true });

    // 重新启用后热生效
    await host.setEnabled(HELLO_ID, true);
    assert.deepEqual(await host.invoke(HELLO_ID, "echo", { back: true }), { back: true });
  } finally {
    await host.stop();
    await fs.rm(home, { recursive: true, force: true });
  }
});

test("TC-I003 hello-plugin isolated：echo + config.set/get 与 inprocess 一致", async () => {
  const home = await makeTempDir("pi-host-isolated-");
  const warnings = [];
  const host = createPluginHost({
    platform: "desktop",
    home,
    agentDir: path.join(home, "agent"),
    piWebBaseUrl: "http://127.0.0.1:9",
    supportsIsolated: true,
    native: {},
    onWarn: (message) => warnings.push(message),
  });

  try {
    await host.start();
    const installed = await host.install(EXAMPLE_PLUGIN);
    const view = (await host.list()).find((entry) => entry.id === HELLO_ID);
    assert.equal(view.mode, "isolated");
    assert.equal(view.status, "running");

    assert.deepEqual(await host.invoke(HELLO_ID, "echo", { a: 1 }), { a: 1 });

    await host.config.set(HELLO_ID, { greeting: "hey", loud: true });
    assert.deepEqual(await host.config.get(HELLO_ID), { greeting: "hey", loud: true });
    const greet = await host.invoke(HELLO_ID, "greet", { name: "there" });
    assert.equal(greet.text, "HEY, THERE!");
  } finally {
    await host.stop();
    await fs.rm(home, { recursive: true, force: true });
  }
});

test("TC-I005 坏插件（default 导出非函数）：状态 error + 告警，其它插件正常", async () => {
  const home = await makeTempDir("pi-host-bad-");
  const badDir = await makeTempDir("pi-bad-plugin-");
  const warnings = [];
  const host = createPluginHost({
    platform: "desktop",
    home,
    agentDir: path.join(home, "agent"),
    piWebBaseUrl: "http://127.0.0.1:9",
    supportsIsolated: false,
    native: {},
    onWarn: (message) => warnings.push(message),
  });

  await fs.writeFile(
    path.join(badDir, "package.json"),
    JSON.stringify(
      { name: "bad-plugin", version: "0.0.1", type: "module", PiDesktop: { contract: 1, node: "./node.js" } },
      null,
      2,
    ),
    "utf8",
  );
  await fs.writeFile(path.join(badDir, "node.js"), "export default 42;\n", "utf8");

  try {
    await host.start();
    await host.install(EXAMPLE_PLUGIN);
    const installedBad = await host.install(badDir);
    assert.equal(installedBad.id, "bad-plugin");

    const badView = (await host.list()).find((entry) => entry.id === "bad-plugin");
    assert.equal(badView.status, "error");
    assert.match(badView.error, /default 导出不是函数/);
    assert.ok(warnings.some((message) => message.includes("default 导出不是函数")));

    // 好插件不受影响
    const goodView = (await host.list()).find((entry) => entry.id === HELLO_ID);
    assert.equal(goodView.status, "running");
    assert.deepEqual(await host.invoke(HELLO_ID, "echo", { alive: true }), { alive: true });
    await assert.rejects(() => host.invoke("bad-plugin", "echo", {}), /plugin_failed|plugin_not_running/);
  } finally {
    await host.stop();
    await fs.rm(home, { recursive: true, force: true });
    await fs.rm(badDir, { recursive: true, force: true });
  }
});

test("宿主：readUiModule 拒绝越界与非法扩展名；未知插件报 plugin_not_found", async () => {
  const home = await makeTempDir("pi-host-ui-");
  const pluginDir = await makeTempDir("pi-ui-plugin-");
  const host = createPluginHost({
    platform: "android",
    home,
    filesDir: path.join(home, "files"),
    agentDir: path.join(home, "agent"),
    piWebBaseUrl: "http://127.0.0.1:9",
    supportsIsolated: false,
    native: {},
    onWarn: () => undefined,
  });

  await fs.writeFile(
    path.join(pluginDir, "package.json"),
    JSON.stringify(
      {
        name: "ui-plugin",
        version: "0.0.1",
        PiDesktop: { contract: 1, ui: "./ui.txt", runtime: "isolated" },
      },
      null,
      2,
    ),
    "utf8",
  );
  await fs.writeFile(path.join(pluginDir, "ui.txt"), "not a module", "utf8");

  try {
    await host.start();
    await host.install(pluginDir);
    const view = (await host.list()).find((entry) => entry.id === "ui-plugin");
    // mobile 端无 isolated 能力 → 降级 inprocess
    assert.equal(view.mode, "inprocess");
    assert.match(view.error, /manifest_missing_node_entry/);
    await assert.rejects(() => host.readUiModule("ui-plugin"), /ui_module_extension_denied/);
    await assert.rejects(() => host.readUiModule("nope"), /plugin_not_found: nope/);
  } finally {
    await host.stop();
    await fs.rm(home, { recursive: true, force: true });
    await fs.rm(pluginDir, { recursive: true, force: true });
  }
});
