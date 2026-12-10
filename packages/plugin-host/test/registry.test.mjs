// TC-U011 / TC-U014：注册表增删改（原子写）+ 卸载 purge 语义 + 配置根四端解析
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pluginHost from "../dist/index.js";

const {
  createPluginRegistry,
  createConfigStore,
  installPlugin,
  parsePluginSource,
  resolveConfigRoot,
  uninstallPlugin,
} = pluginHost;

function makeRecord(overrides = {}) {
  return {
    id: "demo",
    name: "demo",
    source: "npm:demo@1.0.0",
    version: "1.0.0",
    enabled: true,
    runtime: "auto",
    installedAt: new Date().toISOString(),
    manifestHash: "deadbeef",
    ...overrides,
  };
}

async function makeRoot() {
  return fs.mkdtemp(path.join(os.tmpdir(), "pi-plugin-registry-"));
}

test("注册表：空 → upsert → get → list → remove", async () => {
  const root = await makeRoot();
  const registry = createPluginRegistry(root);
  assert.deepEqual(await registry.list(), []);

  await registry.upsert(makeRecord());
  const found = await registry.get("demo");
  assert.equal(found.id, "demo");
  assert.equal(found.installedAt.length > 0, true);

  await registry.upsert(makeRecord({ version: "1.1.0", enabled: false }));
  const list = await registry.list();
  assert.equal(list.length, 1);
  assert.equal(list[0].version, "1.1.0");
  assert.equal(list[0].enabled, false);

  const stored = JSON.parse(await fs.readFile(path.join(root, "plugins.json"), "utf8"));
  assert.equal(stored.schemaVersion, 1);
  assert.equal(stored.contract, 1);
  assert.equal(stored.entries.length, 1);

  await registry.remove("demo");
  assert.deepEqual(await registry.list(), []);
  await registry.remove("demo"); // 幂等
});

test("注册表：setEnabled 与未知 id 报 plugin_not_found", async () => {
  const root = await makeRoot();
  const registry = createPluginRegistry(root);
  await registry.upsert(makeRecord());
  await registry.setEnabled("demo", false);
  assert.equal((await registry.get("demo")).enabled, false);
  await assert.rejects(() => registry.setEnabled("nope", true), /plugin_not_found: nope/);
});

test("注册表：原子写不留临时文件，损坏文件按空注册表处理", async () => {
  const root = await makeRoot();
  const warnings = [];
  const registry = createPluginRegistry(root, { onWarn: (message) => warnings.push(message) });
  await registry.upsert(makeRecord());
  const files = await fs.readdir(root);
  assert.deepEqual(files.filter((name) => name.endsWith(".tmp")), []);

  await fs.writeFile(path.join(root, "plugins.json"), "{ broken", "utf8");
  assert.deepEqual(await registry.list(), []);
  assert.ok(warnings.some((message) => message.includes("registry_corrupt")));
});

test("注册表：非法记录被拒（id 不能含路径分隔符）", async () => {
  const root = await makeRoot();
  const registry = createPluginRegistry(root);
  await assert.rejects(() => registry.upsert(makeRecord({ id: "../evil" })), /registry_invalid_record/);
});

async function makeLocalPlugin(name = "demo-plugin") {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pi-plugin-src-"));
  await fs.writeFile(
    path.join(dir, "package.json"),
    JSON.stringify(
      {
        name,
        version: "0.1.0",
        PiDesktop: {
          contract: 1,
          node: "./node.js",
          slots: ["panel"],
          settings: { title: "Demo", fields: [{ key: "greeting", type: "string", label: "Greeting" }] },
          permissions: ["config.own"],
        },
      },
      null,
      2,
    ),
    "utf8",
  );
  await fs.writeFile(path.join(dir, "node.js"), "export default function (host) { host.log('info', 'ok'); }\n", "utf8");
  return dir;
}

test("TC-U011 卸载：默认保留配置；purge 删除；本地源目录永不删除", async () => {
  const root = await makeRoot();
  const sourceDir = await makeLocalPlugin("demo-plugin");
  const installerOptions = { root, platform: "desktop", supportsIsolated: false };

  const installed = await installPlugin(installerOptions, sourceDir);
  assert.equal(installed.record.id, "demo-plugin");
  assert.equal(installed.record.version, "0.1.0");
  assert.equal(installed.record.source, sourceDir);
  assert.equal(installed.installRoot, sourceDir);
  assert.equal(installed.record.manifestHash.length, 64);

  const registry = createPluginRegistry(root);
  await registry.upsert(installed.record);

  // 造一份配置（密码字段无关，用非密钥字段验证保留/清除）
  const store = createConfigStore({
    root,
    pluginId: "demo-plugin",
    fields: [{ key: "greeting", type: "string", label: "Greeting" }],
  });
  await store.set({ greeting: "kept" });
  const configDir = path.join(root, "plugins", "demo-plugin");
  await fs.stat(configDir);

  await uninstallPlugin(installerOptions, installed.record);
  await fs.stat(configDir); // 默认保留
  await fs.stat(sourceDir); // 本地源目录必须保留
  assert.deepEqual(await store.load(), { greeting: "kept" });

  // 重新装一次，然后 purge
  const reinstalled = await installPlugin(installerOptions, sourceDir);
  await uninstallPlugin(installerOptions, reinstalled.record, { purge: true });
  await assert.rejects(() => fs.stat(configDir), /ENOENT/);
  await fs.stat(sourceDir);
  await registry.remove("demo-plugin");
  assert.deepEqual(await registry.list(), []);
});

test("安装：manifest 不合格（contract=2）→ install_rejected", async () => {
  const root = await makeRoot();
  const dir = await makeLocalPlugin("bad-contract");
  const pkgPath = path.join(dir, "package.json");
  const pkg = JSON.parse(await fs.readFile(pkgPath, "utf8"));
  pkg.PiDesktop.contract = 2;
  await fs.writeFile(pkgPath, JSON.stringify(pkg, null, 2), "utf8");

  await assert.rejects(
    () => installPlugin({ root, platform: "desktop", supportsIsolated: false }, dir),
    /install_rejected: unsupported-contract: 2/,
  );
});

test("安装：本地路径不存在 → install_rejected", async () => {
  const root = await makeRoot();
  await assert.rejects(
    () =>
      installPlugin({ root, platform: "desktop", supportsIsolated: false }, path.join(root, "missing-plugin")),
    /install_rejected/,
  );
});

test("TC-U014 配置根解析：desktop / ark / android / env 覆盖", () => {
  const home = path.join(path.sep, "home", "tester");
  const filesDir = path.join(path.sep, "data", "app", "files");

  assert.equal(resolveConfigRoot({ platform: "desktop", home, env: {} }), path.join(home, ".pi-desktop"));
  assert.equal(resolveConfigRoot({ platform: "ark", home, filesDir, env: {} }), path.join(filesDir, "pi-desktop"));
  assert.equal(resolveConfigRoot({ platform: "android", home, filesDir, env: {} }), path.join(filesDir, "pi-desktop"));

  assert.throws(() => resolveConfigRoot({ platform: "ark", home, env: {} }), /config_root_unresolved/);
  assert.throws(() => resolveConfigRoot({ platform: "android", home, env: {} }), /config_root_unresolved/);

  const override = path.join(path.sep, "tmp", "custom-root");
  assert.equal(
    resolveConfigRoot({ platform: "desktop", home, filesDir, env: { PI_DESKTOP_CONFIG_ROOT: override } }),
    path.resolve(override),
  );
  // 空串视为未设置
  assert.equal(
    resolveConfigRoot({ platform: "desktop", home, env: { PI_DESKTOP_CONFIG_ROOT: "   " } }),
    path.join(home, ".pi-desktop"),
  );
});

test("安装源解析：npm / git（@ref、#ref）/ 本地路径", () => {
  assert.deepEqual(parsePluginSource("npm:@scope/demo@1.2.3"), {
    kind: "npm",
    raw: "npm:@scope/demo@1.2.3",
    target: "@scope/demo",
    version: "1.2.3",
    ref: null,
  });
  assert.deepEqual(parsePluginSource("npm:demo"), {
    kind: "npm",
    raw: "npm:demo",
    target: "demo",
    version: null,
    ref: null,
  });
  assert.deepEqual(parsePluginSource("git:https://github.com/a/b.git@v1"), {
    kind: "git",
    raw: "git:https://github.com/a/b.git@v1",
    target: "https://github.com/a/b.git",
    version: null,
    ref: "v1",
  });
  assert.deepEqual(parsePluginSource("git:https://github.com/a/b.git#main"), {
    kind: "git",
    raw: "git:https://github.com/a/b.git#main",
    target: "https://github.com/a/b.git",
    version: null,
    ref: "main",
  });
  assert.equal(parsePluginSource("git:git@github.com:a/b.git").target, "git@github.com:a/b.git");
  assert.equal(parsePluginSource("file:./local-dir").target, "./local-dir");
  assert.equal(parsePluginSource("./local-dir").kind, "local");
  assert.throws(() => parsePluginSource("  "), /invalid-plugin-source/);
});

test("安装：npm 源（注入命令执行器模拟离线安装）+ 安装目录布局", async () => {
  const root = await makeRoot();
  const seen = [];
  const runCommand = async (command, args) => {
    seen.push({ command, args });
    assert.equal(command, "npm");
    const prefixIndex = args.indexOf("--prefix");
    const targetDir = args[prefixIndex + 1];
    const pkgDir = path.join(targetDir, "node_modules", "@scope", "demo-npm");
    await fs.mkdir(pkgDir, { recursive: true });
    await fs.writeFile(
      path.join(pkgDir, "package.json"),
      JSON.stringify(
        { name: "@scope/demo-npm", version: "2.0.0", type: "module", PiDesktop: { contract: 1, node: "./node.js" } },
        null,
        2,
      ),
      "utf8",
    );
    await fs.writeFile(path.join(pkgDir, "node.js"), "export default () => {};\n", "utf8");
    return "";
  };

  const installed = await installPlugin(
    { root, platform: "desktop", supportsIsolated: false, runCommand },
    "npm:@scope/demo-npm@2.0.0",
  );
  assert.equal(installed.record.id, "scope__demo-npm");
  assert.equal(installed.record.version, "2.0.0");
  assert.equal(installed.record.source, "npm:@scope/demo-npm@2.0.0");
  assert.equal(installed.record.runtime, "auto");
  assert.equal(
    installed.installRoot,
    path.join(root, "plugins-install", "scope__demo-npm", "node_modules", "@scope", "demo-npm"),
  );
  assert.ok(seen[0].args.includes("@scope/demo-npm@2.0.0"));

  // 卸载受管源会删安装目录
  await uninstallPlugin({ root, platform: "desktop", supportsIsolated: false }, installed.record);
  await assert.rejects(() => fs.stat(path.join(root, "plugins-install", "scope__demo-npm")), /ENOENT/);
});
