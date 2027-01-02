"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.parsePluginSource = parsePluginSource;
exports.buildCommandInvocation = buildCommandInvocation;
exports.runCommandDefault = runCommandDefault;
exports.readPluginPackageJson = readPluginPackageJson;
exports.resolveInstallRoot = resolveInstallRoot;
exports.installPlugin = installPlugin;
exports.removePluginInstall = removePluginInstall;
exports.uninstallPlugin = uninstallPlugin;
// 安装器：npm / git / 本地目录三种源 + 卸载（默认保留配置，`purge` 显式删除）
const node_child_process_1 = require("node:child_process");
const node_crypto_1 = require("node:crypto");
const promises_1 = require("node:fs/promises");
const node_path_1 = require("node:path");
const manifest_1 = require("./manifest");
const paths_1 = require("./paths");
function describeError(error) {
    return error instanceof Error ? error.message : String(error);
}
function isErrnoException(error) {
    return error instanceof Error && "code" in error;
}
/** 解析 `npm:<spec>` / `git:<url>[@ref]` / 本地路径（含 `file:` 前缀） */
function parsePluginSource(source) {
    const raw = source.trim();
    if (raw === "")
        throw new Error("invalid-plugin-source: 空字符串");
    if (raw.startsWith("npm:")) {
        const spec = raw.slice("npm:".length).trim();
        if (spec === "")
            throw new Error("invalid-plugin-source: npm: 后缺少包名");
        const parsed = parseNpmSpec(spec);
        return { kind: "npm", raw, target: parsed.name, version: parsed.version, ref: null };
    }
    if (raw.startsWith("git:")) {
        const remainder = raw.slice("git:".length).trim();
        if (remainder === "")
            throw new Error("invalid-plugin-source: git: 后缺少仓库地址");
        const parsed = parseGitSpec(remainder);
        return { kind: "git", raw, target: parsed.url, version: null, ref: parsed.ref };
    }
    const localPath = raw.startsWith("file:") ? raw.slice("file:".length).trim() : raw;
    if (localPath === "")
        throw new Error("invalid-plugin-source: file: 后缺少路径");
    return { kind: "local", raw, target: localPath, version: null, ref: null };
}
function parseNpmSpec(spec) {
    if (spec.startsWith("@")) {
        const slash = spec.indexOf("/");
        if (slash <= 1)
            throw new Error(`invalid-plugin-source: 无法识别 scoped 包名 ${spec}`);
        const at = spec.indexOf("@", slash);
        if (at < 0)
            return { name: spec, version: null };
        return { name: spec.slice(0, at), version: spec.slice(at + 1) || null };
    }
    const at = spec.indexOf("@");
    if (at <= 0)
        return { name: spec, version: null };
    return { name: spec.slice(0, at), version: spec.slice(at + 1) || null };
}
function parseGitSpec(specifier) {
    const hashIndex = specifier.indexOf("#");
    if (hashIndex > 0) {
        const ref = specifier.slice(hashIndex + 1).trim();
        return { url: specifier.slice(0, hashIndex), ref: ref === "" ? null : ref };
    }
    const lastSlash = Math.max(specifier.lastIndexOf("/"), specifier.lastIndexOf(":"));
    const at = specifier.lastIndexOf("@");
    if (at > lastSlash) {
        const ref = specifier.slice(at + 1).trim();
        return { url: specifier.slice(0, at), ref: ref === "" ? null : ref };
    }
    return { url: specifier, ref: null };
}
/**
 * 引用 Windows cmd.exe 命令行参数：仅对含空白或 cmd 元字符的参数加双引号。
 * 不用 shell:true——Node 会直接 join args，含空格路径会被拆成多个参数。
 */
function quoteWindowsArg(arg) {
    if (arg === "")
        return '""';
    if (!/[\s"&|<>^()]/.test(arg))
        return arg;
    return `"${arg.replace(/"/g, '""')}"`;
}
/**
 * 构造一次命令执行的调用参数。Windows 上 npm 只有 npm.cmd，execFile("npm") 会报
 * `spawn npm ENOENT`；因此经 cmd.exe /d /s /c 执行 npm.cmd（逐参数引用），其它平台保持直接 execFile。
 */
function buildCommandInvocation(command, args, platform = process.platform, comspec = process.env.ComSpec || "cmd.exe") {
    if (platform === "win32" && command === "npm") {
        const line = ["npm.cmd", ...args].map(quoteWindowsArg).join(" ");
        return {
            command: comspec,
            args: ["/d", "/s", "/c", `"${line}"`],
            windowsVerbatimArguments: true,
        };
    }
    return { command, args };
}
/** 默认命令执行器（原生 npm / git，不内嵌运行时） */
function runCommandDefault(command, args, options) {
    const invocation = buildCommandInvocation(command, args);
    return new Promise((resolvePromise, rejectPromise) => {
        (0, node_child_process_1.execFile)(invocation.command, invocation.args, {
            cwd: options.cwd,
            env: process.env,
            maxBuffer: 16 * 1024 * 1024,
            windowsHide: true,
            ...(invocation.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
        }, (error, stdout, stderr) => {
            if (error) {
                const tail = stderr.trim().split("\n").slice(-5).join("\n");
                rejectPromise(new Error(`command_failed: ${command} ${args.join(" ")}: ${error.message}${tail ? `\n${tail}` : ""}`));
                return;
            }
            resolvePromise(stdout);
        });
    });
}
/** 读取插件包根的 package.json 文本（缺失时给可读错误） */
async function readPluginPackageJson(installRoot) {
    const filePath = (0, node_path_1.join)(installRoot, "package.json");
    try {
        return await (0, promises_1.readFile)(filePath, "utf8");
    }
    catch (error) {
        throw new Error(`plugin_package_json_unreadable: ${filePath}: ${describeError(error)}`);
    }
}
/** 解析注册表条目对应的插件代码根（npm → node_modules/<name>；git → 安装目录；本地 → 源目录） */
function resolveInstallRoot(configRoot, record) {
    if (record.source.startsWith("npm:")) {
        return (0, node_path_1.join)((0, paths_1.pluginInstallDir)(configRoot, record.id), "node_modules", record.name);
    }
    if (record.source.startsWith("git:"))
        return (0, paths_1.pluginInstallDir)(configRoot, record.id);
    return (0, node_path_1.resolve)(record.source);
}
function hashManifest(pkgJsonText) {
    return (0, node_crypto_1.createHash)("sha256").update(pkgJsonText, "utf8").digest("hex");
}
/**
 * 安装插件：解析源 → 拉取（npm/git）/ 校验本地目录 → 校验 manifest → 返回待写入注册表的记录。
 * manifest 不合格一律抛 `install_rejected: <reason>`（安装即拒，不留半成品）。
 */
async function installPlugin(options, source) {
    const run = options.runCommand ?? runCommandDefault;
    const warn = options.onWarn ?? (() => undefined);
    const parsed = parsePluginSource(source);
    let installRoot;
    let cleanupOnFailure = null;
    if (parsed.kind === "local") {
        const target = (0, node_path_1.resolve)(parsed.target);
        let targetStats;
        try {
            targetStats = await (0, promises_1.stat)(target);
        }
        catch (error) {
            throw new Error(`install_rejected: 本地路径不可用 ${target}: ${describeError(error)}`);
        }
        if (!targetStats.isDirectory())
            throw new Error(`install_rejected: 本地路径不是目录 ${target}`);
        installRoot = target;
    }
    else if (parsed.kind === "npm") {
        const pluginId = (0, manifest_1.derivePluginId)(parsed.target);
        const targetDir = (0, paths_1.pluginInstallDir)(options.root, pluginId);
        await (0, promises_1.rm)(targetDir, { recursive: true, force: true });
        await (0, promises_1.mkdir)(targetDir, { recursive: true });
        const specifier = parsed.version ? `${parsed.target}@${parsed.version}` : parsed.target;
        options.onLog?.(`installer: npm install ${specifier} -> ${targetDir}`);
        try {
            await run("npm", [
                "install",
                "--prefix",
                targetDir,
                "--no-audit",
                "--no-fund",
                "--omit=dev",
                "--install-strategy=nested",
                specifier,
            ], { cwd: targetDir });
        }
        catch (error) {
            await (0, promises_1.rm)(targetDir, { recursive: true, force: true });
            throw new Error(`install_rejected: npm 安装失败（${describeError(error)}）`);
        }
        installRoot = (0, node_path_1.join)(targetDir, "node_modules", parsed.target);
        cleanupOnFailure = targetDir;
    }
    else {
        await (0, promises_1.mkdir)((0, paths_1.pluginsInstallDir)(options.root), { recursive: true });
        const tempDir = (0, node_path_1.join)((0, paths_1.pluginsInstallDir)(options.root), `.tmp-${process.pid}-${Date.now()}`);
        const args = ["clone", "--depth", "1"];
        if (parsed.ref)
            args.push("--branch", parsed.ref);
        args.push(parsed.target, tempDir);
        options.onLog?.(`installer: git clone ${parsed.target} -> ${tempDir}`);
        try {
            await run("git", args, { cwd: (0, paths_1.pluginsInstallDir)(options.root) });
        }
        catch (error) {
            await (0, promises_1.rm)(tempDir, { recursive: true, force: true });
            throw new Error(`install_rejected: git 克隆失败（${describeError(error)}）`);
        }
        const clonedText = await readPluginPackageJson(tempDir).catch(async (error) => {
            await (0, promises_1.rm)(tempDir, { recursive: true, force: true });
            throw error;
        });
        const clonedResolved = (0, manifest_1.resolveManifest)(tempDir, clonedText);
        if (!clonedResolved.ok) {
            await (0, promises_1.rm)(tempDir, { recursive: true, force: true });
            throw new Error(`install_rejected: ${clonedResolved.reason}`);
        }
        const finalDir = (0, paths_1.pluginInstallDir)(options.root, clonedResolved.manifest.id);
        await (0, promises_1.rm)(finalDir, { recursive: true, force: true });
        await (0, promises_1.rename)(tempDir, finalDir);
        installRoot = finalDir;
        cleanupOnFailure = finalDir;
    }
    try {
        const pkgJsonText = await readPluginPackageJson(installRoot);
        const resolved = (0, manifest_1.resolveManifest)(installRoot, pkgJsonText);
        if (!resolved.ok)
            throw new Error(`install_rejected: ${resolved.reason}`);
        for (const warning of resolved.warnings)
            warn(`install ${resolved.manifest.id}: ${warning}`);
        if (parsed.kind === "npm") {
            const expectedVersion = parsed.version;
            if (expectedVersion) {
                warn(`install ${resolved.manifest.id}: 已安装版本 ${resolved.manifest.version}（请求 ${expectedVersion}）`);
            }
        }
        const record = {
            id: resolved.manifest.id,
            name: resolved.manifest.name,
            source: parsed.kind === "local" ? (0, node_path_1.resolve)(parsed.target) : parsed.raw,
            version: resolved.manifest.version,
            enabled: true,
            runtime: resolved.manifest.runtime,
            installedAt: new Date().toISOString(),
            manifestHash: hashManifest(pkgJsonText),
        };
        if (!options.supportsIsolated && resolved.manifest.runtime === "isolated") {
            warn(`install ${resolved.manifest.id}: 本端不支持 isolated，运行时会降级为 inprocess`);
        }
        return { manifest: resolved.manifest, record, installRoot };
    }
    catch (error) {
        if (cleanupOnFailure)
            await (0, promises_1.rm)(cleanupOnFailure, { recursive: true, force: true });
        throw error instanceof Error ? error : new Error(`install_rejected: ${describeError(error)}`);
    }
}
/** 只删受管安装目录（npm/git）；本地源目录永不删除 */
async function removePluginInstall(options, record) {
    if (!isManagedSource(record.source))
        return;
    const targetDir = (0, paths_1.pluginInstallDir)(options.root, record.id);
    try {
        await (0, promises_1.rm)(targetDir, { recursive: true, force: true });
    }
    catch (error) {
        if (isErrnoException(error) && error.code === "ENOENT")
            return;
        throw new Error(`uninstall_failed: ${targetDir}: ${describeError(error)}`);
    }
}
/** 卸载：删代码；`purge: true` 才删 `<configRoot>/plugins/<id>/`（默认保留配置与数据） */
async function uninstallPlugin(options, record, uninstallOptions = {}) {
    await removePluginInstall(options, record);
    if (uninstallOptions.purge === true) {
        const configDir = (0, paths_1.pluginConfigDir)(options.root, record.id);
        try {
            await (0, promises_1.rm)(configDir, { recursive: true, force: true });
        }
        catch (error) {
            throw new Error(`uninstall_failed: ${configDir}: ${describeError(error)}`);
        }
    }
}
function isManagedSource(source) {
    return source.startsWith("npm:") || source.startsWith("git:");
}
