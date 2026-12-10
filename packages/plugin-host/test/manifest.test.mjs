// TC-U001..TC-U005 / TC-U014(manifest 侧)：manifest 解析与校验
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import pluginHost from "../dist/index.js";

const { resolveManifest, validateManifest, derivePluginId, filterByPermissions, SUPPORTED_CONTRACT } = pluginHost;

const ROOT = path.resolve(process.cwd(), "test-fixtures", "demo-plugin");

function pkgJson(piDesktop, extra = {}) {
  const pkg = { name: "@foo/bar", version: "1.2.3", ...extra };
  if (piDesktop !== undefined) pkg.PiDesktop = piDesktop;
  return JSON.stringify(pkg, null, 2);
}

test("SUPPORTED_CONTRACT 为 1", () => {
  assert.equal(SUPPORTED_CONTRACT, 1);
});

test("TC-U001 缺少 PiDesktop / contract 记为非本工程插件（不抛错）", () => {
  const noMarker = resolveManifest(ROOT, pkgJson(undefined));
  assert.equal(noMarker.ok, false);
  assert.equal(noMarker.reason, "not-a-pi-desktop-plugin");

  const noContract = resolveManifest(ROOT, pkgJson({ slots: ["panel"] }));
  assert.equal(noContract.ok, false);
  assert.equal(noContract.reason, "not-a-pi-desktop-plugin");

  const notObject = resolveManifest(ROOT, pkgJson("bogus"));
  assert.equal(notObject.ok, false);
  assert.equal(notObject.reason, "not-a-pi-desktop-plugin");

  const badJson = resolveManifest(ROOT, "{ not json");
  assert.equal(badJson.ok, false);
  assert.match(badJson.reason, /^invalid-package-json:/);
});

test("TC-U002 contract: 2 → unsupported-contract: 2（不抛错）", () => {
  const result = resolveManifest(ROOT, pkgJson({ contract: 2, slots: [] }));
  assert.equal(result.ok, false);
  assert.equal(result.reason, "unsupported-contract: 2");
});

test("TC-U003 slots 含未知值 → 校验失败且错误含字段名", () => {
  const result = resolveManifest(ROOT, pkgJson({ contract: 1, slots: ["panel", "bogus"] }));
  assert.equal(result.ok, false);
  assert.match(result.reason, /slots/);
  assert.match(result.reason, /bogus/);
});

test("TC-U005 settings.fields 缺 key / type → 校验失败", () => {
  const missingKey = resolveManifest(
    ROOT,
    pkgJson({ contract: 1, settings: { title: "T", fields: [{ type: "string", label: "L" }] } }),
  );
  assert.equal(missingKey.ok, false);
  assert.match(missingKey.reason, /settings\.fields\[0\]\.key/);

  const missingType = resolveManifest(
    ROOT,
    pkgJson({ contract: 1, settings: { title: "T", fields: [{ key: "k", label: "L" }] } }),
  );
  assert.equal(missingType.ok, false);
  assert.match(missingType.reason, /settings\.fields\[0\]\.type/);

  const missingLabel = resolveManifest(
    ROOT,
    pkgJson({ contract: 1, settings: { title: "T", fields: [{ key: "k", type: "string" }] } }),
  );
  assert.equal(missingLabel.ok, false);
  assert.match(missingLabel.reason, /settings\.fields\[0\]\.label/);

  const selectWithoutOptions = resolveManifest(
    ROOT,
    pkgJson({ contract: 1, settings: { title: "T", fields: [{ key: "k", type: "select", label: "L" }] } }),
  );
  assert.equal(selectWithoutOptions.ok, false);
  assert.match(selectWithoutOptions.reason, /settings\.fields\[0\]\.options/);

  const duplicateKeys = resolveManifest(
    ROOT,
    pkgJson({
      contract: 1,
      settings: {
        title: "T",
        fields: [
          { key: "k", type: "string", label: "L" },
          { key: "k", type: "boolean", label: "L2" },
        ],
      },
    }),
  );
  assert.equal(duplicateKeys.ok, false);
  assert.match(duplicateKeys.reason, /duplicate-field-key/);
});

test("settings 缺 title 或 fields 非数组 → 校验失败", () => {
  const noTitle = resolveManifest(ROOT, pkgJson({ contract: 1, settings: { fields: [] } }));
  assert.equal(noTitle.ok, false);
  assert.match(noTitle.reason, /settings\.title/);

  const noFields = resolveManifest(ROOT, pkgJson({ contract: 1, settings: { title: "T" } }));
  assert.equal(noFields.ok, false);
  assert.match(noFields.reason, /settings\.fields/);
});

test("node / ui 路径必须落在插件根内", () => {
  const escapedNode = resolveManifest(ROOT, pkgJson({ contract: 1, node: "../evil.js" }));
  assert.equal(escapedNode.ok, false);
  assert.equal(escapedNode.reason, "path-escapes-root: node");

  const escapedUi = resolveManifest(ROOT, pkgJson({ contract: 1, ui: "../../outside.js" }));
  assert.equal(escapedUi.ok, false);
  assert.equal(escapedUi.reason, "path-escapes-root: ui");

  const absoluteOutside = resolveManifest(ROOT, pkgJson({ contract: 1, node: path.join(ROOT, "..", "x.js") }));
  assert.equal(absoluteOutside.ok, false);
  assert.equal(absoluteOutside.reason, "path-escapes-root: node");
});

test("合法 manifest：路径解析为绝对路径、runtime 默认 auto、未知权限进 warnings", () => {
  const result = resolveManifest(
    ROOT,
    pkgJson({
      contract: 1,
      node: "./node.js",
      ui: "./ui.js",
      slots: ["panel", "settings"],
      permissions: ["config.own", "native.dialog", "secrets.read", 42],
      settings: {
        title: "Demo",
        fields: [
          { key: "greeting", type: "string", label: "Greeting", default: "hi" },
          { key: "mode", type: "select", label: "Mode", options: [{ value: "a", label: "A" }] },
          { key: "token", type: "password", label: "Token" },
        ],
      },
    }),
  );
  assert.equal(result.ok, true);
  const { manifest, warnings } = result;
  assert.equal(manifest.id, "foo__bar");
  assert.equal(manifest.name, "@foo/bar");
  assert.equal(manifest.version, "1.2.3");
  assert.equal(manifest.contract, 1);
  assert.equal(manifest.runtime, "auto");
  assert.equal(manifest.node, path.join(ROOT, "node.js"));
  assert.equal(manifest.ui, path.join(ROOT, "ui.js"));
  assert.deepEqual(manifest.slots, ["panel", "settings"]);
  assert.deepEqual(manifest.permissions, ["config.own", "native.dialog"]);
  assert.equal(manifest.settings.title, "Demo");
  assert.equal(manifest.settings.fields.length, 3);
  assert.deepEqual(warnings, ["unknown-permission: secrets.read", "unknown-permission: 42"]);
});

test("runtime 显式声明与非法值", () => {
  const isolated = resolveManifest(ROOT, pkgJson({ contract: 1, runtime: "isolated" }));
  assert.equal(isolated.ok, true);
  assert.equal(isolated.manifest.runtime, "isolated");

  const invalid = resolveManifest(ROOT, pkgJson({ contract: 1, runtime: "sandbox" }));
  assert.equal(invalid.ok, false);
  assert.match(invalid.reason, /runtime/);
});

test("缺少 name / version 时拒绝（id 无法派生）", () => {
  const noName = resolveManifest(ROOT, JSON.stringify({ version: "1.0.0", PiDesktop: { contract: 1 } }));
  assert.equal(noName.ok, false);
  assert.match(noName.reason, /name/);

  const noVersion = resolveManifest(ROOT, JSON.stringify({ name: "x", PiDesktop: { contract: 1 } }));
  assert.equal(noVersion.ok, false);
  assert.match(noVersion.reason, /version/);
});

test("插件 id 派生规则：@foo/bar → foo__bar，bar → bar", () => {
  assert.equal(derivePluginId("@foo/bar"), "foo__bar");
  assert.equal(derivePluginId("bar"), "bar");
  assert.equal(derivePluginId("@scope/nested-name"), "scope__nested-name");
});

test("validateManifest：合法返回 null，非法返回可读错误", () => {
  assert.equal(validateManifest({ contract: 1 }), null);
  assert.equal(validateManifest(null), "manifest_must_be_object");
  assert.equal(validateManifest({ contract: 1, slots: "panel" }), "invalid-field: slots");
  assert.equal(validateManifest({ contract: 1, permissions: "config.own" }), "invalid-field: permissions");
  assert.match(String(validateManifest({ contract: 3 })), /^unsupported-contract: 3$/);
});

test("I12 config.own 默认授予：未申报 permissions 时 config.* 允许、native.dialog 仍拒绝", () => {
  const result = resolveManifest(ROOT, pkgJson({ contract: 1 }));
  assert.equal(result.ok, true);
  assert.deepEqual(result.manifest.permissions, ["config.own"]);
  // 默认补入不产生 warning
  assert.deepEqual(result.warnings, []);

  assert.deepEqual(filterByPermissions("config.get", result.manifest.permissions), { allowed: true });
  assert.deepEqual(filterByPermissions("config.set", result.manifest.permissions), { allowed: true });
  assert.deepEqual(filterByPermissions("native.dialog.open", result.manifest.permissions), {
    allowed: false,
    reason: 'permission_denied: "native.dialog.open" requires "native.dialog"',
  });

  // 显式申报别的权限时 config.own 仍补在最前、顺序稳定
  const declared = resolveManifest(ROOT, pkgJson({ contract: 1, permissions: ["native.notification"] }));
  assert.equal(declared.ok, true);
  assert.deepEqual(declared.manifest.permissions, ["native.notification", "config.own"]);
  assert.deepEqual(filterByPermissions("config.get", declared.manifest.permissions), { allowed: true });

  // 重复申报不会重复补入
  const duplicated = resolveManifest(ROOT, pkgJson({ contract: 1, permissions: ["config.own", "config.own"] }));
  assert.deepEqual(duplicated.manifest.permissions, ["config.own"]);
});
