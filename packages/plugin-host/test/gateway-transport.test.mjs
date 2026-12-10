// C1：isolated 模式 worker 侧传输探测（Electron utilityProcess 只有 process.parentPort）
import test from "node:test";
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import pluginHost from "../dist/index.js";

const { createIsolatedGateway, renderWorkerSource, selectTransport } = pluginHost;

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PARENT_PORT_BOOTSTRAP = path.join(HERE, "fixtures", "parent-port-bootstrap.mjs");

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

function makeManifest(node, root) {
  return {
    id: "iso-parent-port",
    name: "iso-parent-port",
    version: "0.0.1",
    root,
    contract: 1,
    node,
    ui: null,
    settings: null,
    slots: [],
    permissions: [],
    runtime: "isolated",
    description: null,
  };
}

function makeFakeParentPort() {
  const posted = [];
  const registered = [];
  return {
    posted,
    registered,
    parentPort: {
      postMessage(message) {
        posted.push(message);
      },
      on(event, listener) {
        registered.push({ event, listener });
      },
    },
  };
}

test("C1 selectTransport：只有 parentPort 时选 parentPort，并按 e.data 解包", () => {
  const fake = makeFakeParentPort();
  const transport = selectTransport({ parentPort: fake.parentPort });
  assert.equal(transport.kind, "parentPort");

  transport.post({ id: 1, method: "config.get" });
  assert.deepEqual(fake.posted, [{ id: 1, method: "config.get" }]);

  const received = [];
  transport.onMessage((message) => received.push(message));
  assert.equal(fake.registered.length, 1);
  assert.equal(fake.registered[0].event, "message");

  // Electron 的 message 事件是 MessageEvent：载荷在 e.data
  fake.registered[0].listener({ data: '{"id":1,"result":null}' });
  // 非包装形状原样透传
  fake.registered[0].listener("plain");
  assert.deepEqual(received, ['{"id":1,"result":null}', "plain"]);

  // parentPort 存在但缺 postMessage → 回退不到 process.send 时抛错
  assert.throws(() => selectTransport({ parentPort: { on() {} } }), /gateway_transport_unavailable/);
});

test("C1 selectTransport：只有 process.send 时走 child_process 退路（connected:false 静默丢）", () => {
  const posted = [];
  const registered = [];
  const fakeProcess = {
    connected: true,
    send(message, callback) {
      posted.push(message);
      if (typeof callback === "function") callback(null);
    },
    on(event, listener) {
      registered.push({ event, listener });
    },
  };
  const transport = selectTransport(fakeProcess);
  assert.equal(transport.kind, "processSend");

  transport.post({ type: "ready" });
  assert.deepEqual(posted, [{ type: "ready" }]);

  const received = [];
  transport.onMessage((message) => received.push(message));
  assert.equal(registered.length, 1);
  assert.equal(registered[0].event, "message");
  registered[0].listener({ id: 7, result: 1 });
  assert.deepEqual(received, [{ id: 7, result: 1 }]);

  // IPC 已断开 → 不再写（与旧行为一致），且不抛错
  const disconnected = selectTransport({ connected: false, send: (message) => posted.push(message), on() {} });
  disconnected.post({ type: "ready" });
  assert.deepEqual(posted, [{ type: "ready" }]);
});

test("C1 selectTransport：既无 parentPort 也无 process.send → 抛 gateway_transport_unavailable", () => {
  for (const input of [{}, null, undefined, 42, "process"]) {
    assert.throws(() => selectTransport(input), /gateway_transport_unavailable/);
  }
});

test("C1 生成的 worker 脚本：发送/接收共用同一探测结果，不再直连 process.send", () => {
  const source = renderWorkerSource({
    protocolVersion: 1,
    pluginId: "iso-parent-port",
    entryUrl: "file:///tmp/plugin.mjs",
    requestTimeoutMs: 30_000,
    shutdownTimeoutMs: 1_500,
    manifest: makeManifest("/tmp/plugin.mjs", "/tmp"),
  });
  assert.match(source, /process\.parentPort/);
  assert.match(source, /transport\.post\(message\)/);
  assert.match(source, /transport\.onMessage\(onParentMessage\)/);
  assert.doesNotMatch(source, /process\.on\("message"/);
  // 生成的脚本仍是合法 JS（CommonJS 产物里内联的是纯 ESM worker 源码）
  assert.doesNotThrow(() => new vm.Script(source));
});

test("C1 isolated：子进程只有 process.parentPort 时 ready + invoke 往返成功", async () => {
  const dir = await makeTempDir("pi-gateway-parent-port-");
  const entry = path.join(dir, "plugin.mjs");
  await fs.writeFile(
    entry,
    `export default function (host) {
       host.events.on("ui:echo", (params) => ({ viaParentPort: params }));
       host.events.emit("hello", { ok: true });
     }
    `,
    "utf8",
  );

  const events = [];
  const warnings = [];
  const gateway = createIsolatedGateway({
    pluginId: "iso-parent-port",
    manifest: makeManifest(entry, dir),
    entryPath: entry,
    workerScriptPath: path.join(dir, "runtime", "iso-parent-port.worker.mjs"),
    // 用 bootstrap 注入假 parentPort，并摘掉 process.send（等同 Electron utilityProcess）
    spawn: (scriptPath) =>
      fork(PARENT_PORT_BOOTSTRAP, [scriptPath], {
        stdio: ["ignore", "pipe", "pipe", "ipc"],
        windowsHide: true,
      }),
    handlers: {
      async handle(method) {
        if (method === "config.get") return { greeting: "hi" };
        throw new Error(`unknown_method: ${method}`);
      },
    },
    permissions: ["config.own"],
    onEvent: (channel, data) => events.push({ channel, data }),
    onLog: () => undefined,
    onWarn: (message) => warnings.push(message),
    readyTimeoutMs: 15_000,
  });

  try {
    await gateway.start();
    assert.equal(gateway.running, true);
    assert.deepEqual(await gateway.invoke("echo", { a: 1 }), { viaParentPort: { a: 1 } });
    await waitFor(() => events.some((event) => event.channel === "hello"));
    assert.deepEqual(events.find((event) => event.channel === "hello").data, { ok: true });
    assert.deepEqual(warnings, []);
  } finally {
    await gateway.stop();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
