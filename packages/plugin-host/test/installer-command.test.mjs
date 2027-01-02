// TC-U015 / TC-U016：Windows npm 命令构造（cmd.exe 包装 + 引用）与非 Windows 直传
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import pluginHost from "../dist/index.js";

const { buildCommandInvocation } = pluginHost;

test("TC-U015 Windows npm 命令经 cmd.exe /d /s /c 执行并引用含空格参数", () => {
  const invocation = buildCommandInvocation(
    "npm",
    ["install", "--prefix", "C:\\Users\\A B\\.pi-desktop\\plugins-install\\demo", "@scope/pkg@1.0.0"],
    "win32",
    "C:\\Windows\\System32\\cmd.exe",
  );
  assert.equal(invocation.command, "C:\\Windows\\System32\\cmd.exe");
  assert.deepEqual(invocation.args.slice(0, 3), ["/d", "/s", "/c"]);
  assert.equal(invocation.windowsVerbatimArguments, true);
  const line = invocation.args[3];
  assert.match(line, /^"npm\.cmd install --prefix "C:\\Users\\A B\\\.pi-desktop\\plugins-install\\demo" @scope\/pkg@1\.0\.0"$/);
});

test("TC-U016 非 Windows 与 git 命令保持直接 execFile 语义", () => {
  const npm = buildCommandInvocation("npm", ["install", "--prefix", "/tmp/x"], "linux");
  assert.equal(npm.command, "npm");
  assert.deepEqual(npm.args, ["install", "--prefix", "/tmp/x"]);
  assert.equal(npm.windowsVerbatimArguments, undefined);

  const git = buildCommandInvocation("git", ["clone", "https://example.com/a.git"], "win32");
  assert.equal(git.command, "git");
  assert.deepEqual(git.args, ["clone", "https://example.com/a.git"]);
  assert.equal(git.windowsVerbatimArguments, undefined);
});

test("Windows 本机：按构造的命令行可真实调用 npm（无 ENOENT）", { skip: process.platform !== "win32" }, () => {
  const invocation = buildCommandInvocation("npm", ["--version"]);
  const stdout = execFileSync(invocation.command, invocation.args, {
    windowsHide: true,
    windowsVerbatimArguments: invocation.windowsVerbatimArguments === true,
    encoding: "utf8",
    timeout: 30_000,
  });
  assert.match(stdout.trim(), /^\d+\.\d+\.\d+/);
});
