#!/usr/bin/env node
/**
 * ① prepare-next.mjs — 构建 pi-web 生产产物（module 012-building-workflow）
 *
 * 用法：
 *   node scripts/prepare-next.mjs [--source <pi-web 目录>] [--no-install] [--force-install] [--skip-build]
 *
 * 纪律：
 *   - **只读源码、只写构建产物**：除 `patches/<tag>/` 的**构建期幂等补丁**（阶段 1b）外，
 *     不修改 `../pi-web` 的任何源码文件；补丁在构建成功后由 `finally` 自动回退。
 *   - `npm ci` 与 `next build` 是上游既有的两个步骤，本脚本只负责调用与校验。
 *   - 裁剪（删除非目标平台的 prebuilds / `.next/cache`）**不在这里做**：
 *     必须在 `collect-pi.mjs` 产出的**副本**上做（🔶 沿用 pi-desktop-hos 的修正结论：
 *     直接删源目录会让 Next 在启动时尝试联网补下载）。
 *   - 预览密钥轮换同样在副本上做（见 collect-pi.mjs），避免污染源码目录。
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { applyAll, revertAll } from './patches.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO_PARENT = resolve(ROOT, '..');
const LOG = '[pi-desktop][prepare-next]';

function parseArgs(argv) {
  const args = { source: join(REPO_PARENT, 'pi-web'), install: true, forceInstall: false, build: true };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--source') args.source = resolve(argv[++i]);
    else if (arg === '--no-install') args.install = false;
    else if (arg === '--force-install') args.forceInstall = true;
    else if (arg === '--skip-build') args.build = false;
    else if (arg === '--help' || arg === '-h') {
      console.log('用法：node scripts/prepare-next.mjs [--source <pi-web 目录>] [--no-install] [--force-install] [--skip-build]');
      process.exit(0);
    } else {
      console.error(`未知参数：${arg}`);
      process.exit(2);
    }
  }
  return args;
}

/** Windows 上 .cmd 需要 shell；其它平台直接 spawn（并对含空格的参数加引号）。 */
function run(command, commandArgs, options = {}) {
  const useShell = process.platform === 'win32';
  const quoted = useShell
    ? commandArgs.map((value) => (/[\s"]/.test(value) ? `"${String(value).replace(/"/g, '\\"')}"` : value))
    : commandArgs;
  console.log(`\n$ ${command} ${quoted.join(' ')}${options.cwd ? `   (cwd=${options.cwd})` : ''}`);
  const result = spawnSync(command, quoted, { stdio: 'inherit', shell: useShell, ...options, cwd: options.cwd });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`命令失败（exit=${result.status}）：${command} ${quoted.join(' ')}`);
  }
}

function dirSizeBytes(dir) {
  let bytes = 0;
  let files = 0;
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop();
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile()) {
        files += 1;
        try {
          bytes += statSync(full).size;
        } catch {
          /* 忽略瞬时消失的文件 */
        }
      }
    }
  }
  return { bytes, files };
}

function mb(bytes) {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function verifyArtifacts(source) {
  const required = [
    join(source, '.next', 'BUILD_ID'),
    join(source, '.next', 'required-server-files.json'),
    join(source, '.next', 'server'),
    join(source, 'node_modules', 'next', 'dist', 'server', 'lib', 'start-server.js'),
    join(source, 'node_modules', '@earendil-works', 'pi-coding-agent', 'dist', 'index.js'),
    join(source, 'bin', 'rotate-preview-secrets.js'),
  ];
  const missing = required.filter((path) => !existsSync(path));
  if (missing.length > 0) {
    throw new Error(`pi-web 产物不完整，缺少：\n  - ${missing.join('\n  - ')}`);
  }
  const buildId = readFileSync(join(source, '.next', 'BUILD_ID'), 'utf8').trim();
  console.log(`产物校验通过：BUILD_ID = ${buildId}`);
  return buildId;
}

/**
 * 原生依赖完整性校验（FR-012-027，fail-visible）。
 *
 * 为什么必须有：`node-pty` 的 install 脚本是 `node scripts/prebuild.js || node-gyp rebuild`，
 * 而它只看 `prebuilds/<platform>-<arch>/` **目录是否存在** —— 目录存在但没有 `.node`（本机 2026-10-13
 * 实测到的形态）时它会 `exit 0`，于是 npm 跳过 `node-gyp rebuild`，运行期才在终端上炸：
 * `Failed to load native module: conpty.node … Cannot find module './prebuilds/win32-x64/conpty.node'`（HTTP 500）。
 * 构建期硬失败，把它变成一条能照做的报错。
 */
function verifyNativeDeps(source) {
  const triple = `${process.platform}-${process.arch}`;
  const pkg = 'node-pty';
  const pkgRoot = join(source, 'node_modules', pkg);
  if (!existsSync(pkgRoot)) {
    throw new Error(`原生依赖缺失：${pkgRoot} 不存在（先跑 npm ci）`);
  }
  const releaseDir = join(pkgRoot, 'build', 'Release');
  const releaseNodes = existsSync(releaseDir) ? readdirSync(releaseDir).filter((f) => f.endsWith('.node')) : [];
  const prebuildDir = join(pkgRoot, 'prebuilds', triple);
  const prebuildNodes = existsSync(prebuildDir) ? readdirSync(prebuildDir).filter((f) => f.endsWith('.node')) : [];
  if (releaseNodes.length === 0 && prebuildNodes.length === 0) {
    throw new Error(
      `原生依赖不完整：${pkg} 在 ${triple} 上既没有 build/Release/*.node，也没有 prebuilds/${triple}/*.node`
        + '（上游的 prebuild.js 只看目录是否存在，空目录会被误判为「已预构建」而跳过 node-gyp）。'
        + `修法：删除 ${prebuildDir} 后重跑 \`npm ci\`（上游发布包内含本平台的预构建）；`
        + `或 \`npm_config_build_from_source=true npm rebuild ${pkg}\` 从源码重建（需 C++ 工具链）。`,
    );
  }
  const where = releaseNodes.length > 0
    ? `build/Release（${releaseNodes.join(', ')}）`
    : `prebuilds/${triple}（${prebuildNodes.join(', ')}）`;
  console.log(`[pi-desktop][prepare-next] 原生依赖校验通过：${pkg} ${triple} → ${where}`);
}

/**
 * 安装树是否来自「正确的上游版本」。
 *
 * 为什么需要：`node_modules` 存在就跳过 `npm ci` 的判据只证明「装过」，不证明「装的是当前版本」。
 * 上游 tag 一升（pi-web 0.17.0 → 0.18.0 带 next 16.4.4 → 16.4.6、pi 1.5.2 → 1.6.0），
 * 旧 node_modules 会让整轮「升级」静默落空：构建成功、产物里的依赖仍是上一版。
 *
 * 判据只取 pi-web **精确钉住**的直连依赖（`next`、`@earendil-works/*` 等，spec 无 `^`/`~`）。
 * 为什么不是整棵 lock：安装方式不同，浮动范围包版本必然不同 —— CI 用
 * `pnpm install --lockfile=false`（上游无 pnpm lock），`^5.2.0` 会装到 5.3.0，
 * 与 npm 的 `package-lock.json`（5.2.0）不同**且合法**。精确钉住的包两种方式都落到同一版本。
 */
function installedVersionsStale(source) {
  const pkgPath = join(source, 'package.json');
  if (!existsSync(pkgPath)) return false;
  let pkg;
  try {
    pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  } catch {
    return false;
  }
  const pinned = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  for (const [name, spec] of Object.entries(pinned)) {
    if (typeof spec !== 'string' || !/^\d+\.\d+\.\d+([-+].*)?$/.test(spec)) continue;
    const installedPkg = join(source, 'node_modules', name, 'package.json');
    if (!existsSync(installedPkg)) continue;
    let actual;
    try {
      actual = JSON.parse(readFileSync(installedPkg, 'utf8')).version;
    } catch {
      continue;
    }
    if (actual !== spec) {
      console.log(`${LOG} 安装树与基线不一致：${name} 已装 ${actual}，要求 ${spec} → 重装`);
      return true;
    }
  }
  return false;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const source = args.source;
  console.log('[pi-desktop][prepare-next] 源目录 =', source);

  const pkgPath = join(source, 'package.json');
  if (!existsSync(pkgPath)) {
    throw new Error(`未找到 pi-web（${pkgPath}）。请确认 sibling 布局：<workspace>/pi-web 与本工程平级。`);
  }
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  console.log(`[pi-desktop][prepare-next] pi-web ${pkg.name}@${pkg.version}｜next=${pkg.dependencies?.next ?? '?'}`);

  const nodeModules = join(source, 'node_modules');
  const needInstall = args.forceInstall
    || !existsSync(nodeModules)
    || !existsSync(join(nodeModules, 'next'))
    || installedVersionsStale(source);
  if (args.install && needInstall) {
    run('npm', ['ci'], { cwd: source });
  } else if (args.install) {
    console.log('[pi-desktop][prepare-next] node_modules 已存在，跳过 npm ci（--force-install 可强制重装）');
  } else {
    console.log('[pi-desktop][prepare-next] --no-install：跳过依赖安装');
  }

  // 原生依赖完整性：放在 npm ci 之后、next build 之前 —— 坏安装立刻失败，不浪费一次构建（FR-012-027）。
  verifyNativeDeps(source);

  // 阶段 1b：上游补丁（patches/<pi-web tag>/）。幂等应用，构建后自动回退（D20）。
  let appliedPatches = [];
  try {
    if (args.build) {
      appliedPatches = applyAll(source, `v${pkg.version}`);
    } else {
      console.log('[pi-desktop][prepare-next] --skip-build：跳过上游补丁与 next build');
    }

    if (args.build) {
      run('node', [join('node_modules', 'next', 'dist', 'bin', 'next'), 'build', '--webpack'], { cwd: source });
    }

    const buildId = verifyArtifacts(source);
    const nextStats = dirSizeBytes(join(source, '.next'));
    const nmStats = dirSizeBytes(nodeModules);
    console.log(
      `[pi-desktop][prepare-next] 完成：.next = ${mb(nextStats.bytes)} / ${nextStats.files} 文件｜` +
        `node_modules = ${mb(nmStats.bytes)} / ${nmStats.files} 文件｜BUILD_ID = ${buildId}`,
    );
  } finally {
    if (appliedPatches.length > 0) {
      console.log('[pi-desktop][prepare-next] 回退上游补丁（pi-web 保持 pristine）');
      revertAll(source, appliedPatches);
    }
  }
}

try {
  main();
} catch (error) {
  console.error(`[pi-desktop][prepare-next] 失败：${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
