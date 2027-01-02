# patches/ — 上游补丁集

> 原则：**补丁是结论，不是快捷方式**。每一条都必须写明「触发条件 / 实施时机 / 替代方案」，
> 并占用全局唯一编号（编号只增不改、不复用）。
> 当前上游基线：`pi-web` tag **`v0.27.0`**（commit `5b5b6ff0`）· `pi` tag **`v1.12.0`**。


## 0.0 v0.27.0 rebase 记录（2027-01-01）

| 项 | 内容 |
|---|---|
| 上游基线 | `pi-web` tag **`v0.27.0`**（`5b5b6ff0`）· `pi` tag **`v1.12.0`**（`145f6b3a1f`） |
| 生成方式 | 独立 detached worktree @ `v0.27.0`；补丁文本干净应用，按新基线重生成并手工补入 `fr.ts` 七键 → commit → `git diff` 导出 `patches/v0.27.0/<同名>.patch`；UTF-8 / LF |
| 上游变更（v0.26.1→v0.27.0） | 177 提交 / 528 文件：手机远程访问增强、长会话/多任务性能优化、通知增强、远程桌面插件、复制会话到其他项目、项目移动关联新路径、失败重试、法语界面（新增 `lib/i18n/messages/fr.ts`）、双会话 cookie（#2476）、目录选择器键盘导航（#2597）等 |
| 冲突与处置 | `0001-plugin-platform` 文本干净应用；上游新增法语包 `fr.ts`，补丁新增的 7 个 `plugins.*` 键同步补入 `fr.ts`（否则 `registry.test.mjs` 与 `next build` 失败） |
| 验证 | pristine v0.27.0 worktree 顺序 apply 全绿（1/1）；反序 reverse 后 `git status --porcelain` 为空；i18n 七语言包键集/占位符一致；`tsc --noEmit` 通过 |

## 0.0 v0.26.1 rebase 记录（2026-12-28）

| 项 | 内容 |
|---|---|
| 上游基线 | `pi-web` tag **`v0.26.1`**（`5e5d582f`）· `pi` tag **`v1.12.0`**（`145f6b3a1f`） |
| 生成方式 | 独立 detached worktree @ `v0.26.1`；`v0.25.0` 补丁逐条 `git apply --reject` → 冲突 hunk 手工重放 → 逐条 commit → `git diff HEAD~1 HEAD > patches/v0.26.1/<同名>.patch`；UTF-8 / LF |
| 上游变更（v0.25.0→v0.26.1） | 63 提交 / 250 文件：安卓应用与手机远程访问（beta，#2361）、升级 pi 1.12.0（#2337）、粘贴文件附件（#2314）、Markdown 预览引用（#2354）、系统提示词面板（#2279）、隐藏文件夹排最后（#2318）、移动端 Back 分层关闭（#2278）、会话导出改进程内（#2311）、CLI 启动不写安装目录（#2381）、终端跟随应用主题（#2375）等 UI/性能/安全修复 |
| 冲突与处置 | `SettingsPanel.tsx`（plugin-platform）上下文冲突：上游 #2278 新增 `dropPageEntries` import 并改 `usePhoneSettingsLevel` 返回值（移除 `atEntryLevel`）；手工重放保留上游 #2278 语义与本工程插件设置分区语义 |
| 验证 | pristine v0.26.1 worktree 顺序 apply 全绿（1/1）；反序 reverse 后 `git status --porcelain` 为空 |

## 0.0 v0.25.0 rebase 记录（2026-12-25）

| 项 | 内容 |
|---|---|
| 上游基线 | `pi-web` tag **`v0.25.0`**（`167d493f`）· `pi` tag **`v1.11.0`**（`968e93846b`，与上轮相同） |
| 生成方式 | 独立 detached worktree @ `v0.25.0`；`v0.24.1` 补丁 `git apply --reject` → 冲突 hunk 手工重放 → 逐条 commit → `git diff HEAD~1 HEAD > patches/v0.25.0/<同名>.patch`；UTF-8 / LF |
| 上游变更（v0.24.1→v0.25.0） | 51 提交 / 206 文件 / +6596 −1006：预览密钥双清单轮换且失败中止启动（`0f36ef55`）、Android Back 用 `CloseWatcher` 关闭抽屉/右面板/Settings 子级/目录选择器（`#2229`）、打包启动器登录自启动/菜单检查更新（`#2275`/`#2231`）、i18n 懒加载（`#2216`）及大量 UI/性能修复 |
| 冲突与处置 | `components/SettingsPanel.tsx` **2 处上下文冲突**：上游新增 `useBackToClose` import 与 `usePhoneSettingsLevel.atEntryLevel`；手工重放保留上游新增并补回补丁的 `useSyncExternalStore` import 与 `sectionRequiresProjectSection`/`NO_PLUGIN_SECTIONS` 定义；其余文件（`AppShell.tsx`、`i18n` 六语等）带 offset 干净应用 |
| 验证 | pristine v0.25.0 worktree 顺序 `git apply --check` + `git apply` 全绿（1/1）；反序 `git apply --reverse` 后 `git status --porcelain` 为空 |

## 0.0 v0.24.1 rebase 记录（2026-12-24）

| 项 | 内容 |
|---|---|
| 上游基线 | `pi-web` tag **`v0.24.1`**（`216256170b`，`Release v0.24.1`）· `pi` tag **`v1.11.0`**（`968e93846b`） |
| 生成方式 | 独立 detached worktree `git worktree add --detach .tmp/wt-0241 v0.24.1`；`v0.23.0` 补丁 `git apply`（零 reject）→ `git commit` → `git diff HEAD^ HEAD > patches/v0.24.1/<同名>.patch`；全目录 **UTF-8 / LF** |
| 上游变更（v0.23.0→v0.24.1） | 197 文件 / 45 提交：升级 pi 1.11.0（新模型 + `@` 菜单路径不带 `@`，#2202）、通知开关 Settings ‧ General（#2171）、顶栏面板 Esc/点外关闭（#2205）、工具卡片统一默认折叠（`8a119efe`，v0.24.1）、子 agent 命令环境/worktree 隔离（#2175/#2176）、终端不再继承 PORT（#2191）、`AppShell.tsx` +140 / `SettingsPanel.tsx` +40 / i18n 四包各 +15 |
| 冲突与处置 | **零冲突**：全部 hunk 在 v0.24.1 上下文下干净落位（AppShell/SettingsPanel/i18n 插入点行号顺移，语义逐字不变）；`TabBar.tsx`、`lib/plugin-registry.ts`、`lib/settings-navigation.ts` 等补丁所有权文件上游零改动 |
| 验证 | ① pristine v0.24.1 worktree `git apply --check` + `git apply` 全绿；② 反序 `git apply --reverse` 后 `git status --porcelain` 为空；③ i18n 键集校验：补丁新增 `plugins.{applied,apply,applying,hide,loading,secretSet,show}` 七键 ⊆ en / zh-CN / zh-TW / ko / ru / ar 六包 |

## 0.1 P301-1 已撤销（2026-12）

> **`P301-1` 已撤销**（`301-sync-daemon` 模块已整体铲除（规格 + 源码 + preload 桥 + npm 依赖），
> 因此 `P301-1`（pi-web 设置对话框「中枢服务」分区）随之废止，`v0.17.0`–`v0.21.0` 五个目录下的
> `0001-sync-daemon-settings-tab.patch` 全部删除。按「编号只增不改、不复用」纪律，`P301-1` 留空不再分配。

**补丁机制保留**：`patches/<tag>/` 目录约定、`scripts/patches.mjs`（apply/revert/status）、
`prepare-next` 阶段 1b 的幂等应用 → 往返 SHA-256 校验 → 构建后回退，全部保留备用——
[插件机制](../../docs/014-插件机制.md) 的 pi-web UI 槽位（设置分区注册表化 / 右面板标签）将复用同一套纪律。
`findPatches()` 对不存在的 `patches/<tag>/` 目录返回空列表，`prepare-next` 会打印「无补丁」并继续构建。现役补丁见 §0 的 `P014-1`。

以下 rebase 记录为历史留档（对应已删除的补丁），保留以便追溯当时的补丁面与冲突处理方式。

## 0.0 v0.22.2 rebase 记录（2026-12-12）

| 项 | 内容 |
|---|---|
| 上游基线 | `pi-web` tag **`v0.22.2`**（`a2d252698c34400704c9bc3bb624ee6025475ed2`，annotated tag，`Release v0.22.2`）· `pi` tag **`v1.10.0`**（`23b38e60d`） |
| 生成方式 | 独立 detached worktree `git worktree add --detach ../.tmp/wt-0222 v0.22.2`；`git apply --reject` → 失败 hunk 手工重放（仅两处 import 插入）→ `git add` → `git commit` → `git diff HEAD^ HEAD > patches/v0.22.2/<同名>.patch`；全目录 **UTF-8 / LF** |
| 上游变更（v0.22.0→v0.22.2） | 94 文件：首屏面板按需加载（`components/AppShell.tsx` 懒加载重面板）、i18n 新增 `ru` 与 `zh-TW` codemode 键、`session-catalog-helpers` 加 fork 来源链接、`agent-event-connection` 断线补读、`rpc-manager` codemode 侧边传播；依赖 next 16.4.6→16.5.1 / react 19.2.4→19.3.1 / tailwind 4.2.2→4.3.5、pi 1.9.1→1.10.0 |
| 冲突与处置 | **2 处上下文漂移手工重放**：`components/AppShell.tsx`（上游懒加载重构 import 区）与 `components/SettingsPanel.tsx`（import 区顺移）——均为 import 插入重放，语义逐字不变；`TabBar.tsx`、4 语言包、`lib/{plugin-registry,plugin-host-bridge,settings-navigation}.ts`、新增 API/组件文件全部干净 |
| 验证 | ① pristine v0.22.2 worktree `git apply --check` + `git apply` 全绿；② 反序 `git apply --reverse` 后 `git status --porcelain` 为空；③ i18n 键集校验：补丁新增 `plugins.{applied,apply,applying,hide,loading,secretSet,show}` 七键 ⊆ en / zh-CN / zh-TW / ko 四包 |

## 0.0 v0.22.0 rebase 记录（2026-12-10）

| 项 | 内容 |
|---|---|
| 上游基线 | `pi-web` tag **`v0.22.0`**（`50ce24a34544d593df951b905930d95175e9096c`，annotated tag `843212309219f3bb670360a3a3d1f38f22ff3de9`，`Release v0.22.0`）· `pi` tag **`v1.9.0`**（`1a6ac0bd5f435e21e35f1f9314ac24765664820d`） |
| 生成方式 | 独立 detached worktree `git worktree add --detach ../.tmp/wt-022 v0.22.0`；逐条 `git apply` → `git add` → `git commit` → `git diff HEAD^ HEAD > patches/v0.22.0/<同名>.patch`；**未经 PowerShell 重定向**，全目录 **UTF-8 / LF** |
| 上游变更（v0.21.0→v0.22.0） | 181 文件（含扩展页脚/页眉、`stop_subagent`、`@` 菜单显式路径、终端多开、samplingParams 编辑等；`isHomeRelative` 自 `lib/directory-browser.ts` 抽出） |
| 冲突与处置 | 本仓 1 条**无冲突**：上游本轮未触及本补丁所有权文件（`/api/platform-plugins/**`、`components/{PluginTab,PluginSettingsSection,TabBar,SettingsPanel}.tsx`、`lib/{plugin-registry,plugin-host-bridge,settings-navigation}.ts` 全部零改动；`components/AppShell.tsx` +32/−8 但 `pi-back` hunk 上下文完整）→ 按新基线重生成，hunk 行号随上游 i18n 四包新增键顺移，**语义逐字不变** |
| 验证 | ① pristine v0.22.0 上按文件名排序**依次** `git apply --check` + `git apply` 全绿（1/1）；② 反序 `git apply --reverse` 后 `git status --porcelain` 为空；③ i18n 键集校验：`Object.keys(enMessages)` ⊆ `en` / `zh-CN` / `zh-TW` / `ko` 各语言包键集 |

## 0.0b v0.21.0 rebase 记录（2026-12-06）

| 项 | 内容 |
|---|---|
| 上游基线 | `pi-web` tag **`v0.21.0`**（`0b010e2df52dfedc249a9b573190c46cd7048efb`，annotated tag `e483da43b795eed115a893e000662cf791de14c3`，`Release v0.21.0`）· `pi` tag **`v1.8.0`**（`867444aa64f64a5dd69efe74a620530fa5fd37ea`） |
| 生成方式 | 独立 detached worktree `git worktree add --detach ../.tmp/wt-021 v0.21.0`；逐条 `git apply --reject`（冲突条目手工重放）→ `git add` → `git commit` → `git diff HEAD^ HEAD > patches/v0.21.0/<同名>.patch`；**未经 PowerShell 重定向**，全目录 **UTF-8 / LF** |
| 上游变更（v0.20.0→v0.21.0） | 373 文件，+28978/−13403 |
| 冲突与处置 | 本仓 **1 条**（`0001`）上下文漂移；四端合计 6/16 条需手工重放 |
| 验证 | ① pristine v0.21.0 上按文件名排序**依次** `git apply --check` + `git apply` 全绿（1/1；后序补丁依赖前序已应用）；② 反序 `git apply --reverse` 后 `git status --porcelain` 为空；③ i18n 键集校验：`Object.keys(enMessages)` ⊆ `en` / `zh-CN` / `zh-TW` / `ko` 各语言包键集 |

### 本轮变更

| 补丁 | 变更 |
|---|---|
| `0001-sync-daemon-settings-tab` | **2 处上下文漂移，手工重放**：① `lib/i18n/messages/en.ts` 上游把消息拆到 `enMessages`（`enLocale` 引用之）且缩进由 4 空格改为 2 空格，本补丁的 sync 键改插到 `enMessages`；② `zh-CN` / `zh-TW` 上游在插入点前新增了 `settings.discardChanges`。**新增的 26 个 `settings.sync*` 键同步补入上游新语言包 `lib/i18n/messages/ko.ts`** —— 0.21.0 把 i18n 收紧为 `MessageKey = keyof typeof enMessages` + `Record<MessageKey, string>`，缺键会致 `next build` 类型检查与 `registry.test.mjs` 失败。`components/SettingsPanel.tsx` 上游新增 dirty 跟踪与 `motion-*` 类（与本补丁区域不重叠，逐一采纳）；`components/SyncConfig.tsx`（本补丁新建）、`lib/settings-navigation.ts` 上游零改动 |

## 0.0c v0.20.0 rebase 记录（2026-12-01）

| 项 | 内容 |
|---|---|
| 上游基线 | `pi-web` tag **`v0.20.0`**（`ef517d7c86c6f2fbc66a901d6ff2f2215f905116`，annotated tag `06b0012e916a188485d5193dc69e2323ca182223`，`Release v0.20.0`）· `pi` tag **`v1.7.0`**（`fb0fe823539f6d04850f6e34748c01f01f212e1f`） |
| 生成方式 | 独立 detached worktree `git worktree add --detach ../.tmp/wt-020 v0.20.0`；逐条 `git apply` → `git add` → `git commit` → `git diff HEAD^ HEAD > patches/v0.20.0/<同名>.patch`；**未经 PowerShell 重定向**，全目录 **UTF-8 / LF** |
| 上游变更（v0.19.0→v0.20.0） | 71 文件，+4089/−988，11 提交 |
| 冲突与处置 | **零冲突**（本仓 1 条；四端合计 16 条）—— 在 pristine v0.20.0 上按文件名排序**依次** `git apply --check` 全绿；仅按新基线重生成 |
| 验证 | ① pristine v0.20.0 上按文件名排序**依次** `git apply --check` + `git apply` 全绿（1/1；后序补丁依赖前序已应用，不可单条孤立校验）；② 反序 `git apply --reverse` 后 `git status --porcelain` 为空 |

### 本轮变更

| 补丁 | 变更 |
|---|---|
| `0001-sync-daemon-settings-tab` | 无冲突，按 v0.20.0 重生成（hunk 内容逐字不变，`index` 哈希随上游更新）。上游本轮只改 71 文件，与本补丁同名的只有 `lib/i18n/messages/{en,zh-CN,zh-TW}.ts`（新增 `sidebar.uploadFolder`、`files.rename` 等键，与本补丁的 sync 键**无重叠**）；`components/SettingsPanel.tsx`、`lib/settings-navigation.ts`、`components/SyncConfig.tsx`（本补丁新建）在 v0.19.0→v0.20.0 **零改动** |

## 0.0d v0.19.0 rebase 记录（2026-11-27）

| 项 | 内容 |
|---|---|
| 上游基线 | `pi-web` tag **`v0.19.0`**（`7b77aa1a01a74597280dd5bbc9221195411bddf4`，annotated tag `e5192a7557f73dadea42a76aab785f65597f2197`，`Release v0.19.0`）· `pi` tag **`v1.6.1`**（`ef4a1cfcca62b77ad3558337ff3e1c7f6beeadfe`） |
| 生成方式 | 独立 detached worktree `git worktree add --detach ../.tmp/wt-019 v0.19.0`；逐条 `git apply`（冲突条目手工重放）→ `git add` → `git commit` → `git diff HEAD^ HEAD > patches/v0.19.0/<同名>.patch`；**未经 PowerShell 重定向**，全目录 **UTF-8 / LF** |
| 上游变更（v0.18.0→v0.19.0） | 284 文件，+8976/−2383，44 提交 |
| 冲突与处置 | 见下「本轮变更」 |
| 验证 | ① pristine v0.19.0 上按文件名排序逐条 `git apply --check` + `git apply` 全绿；② 反序 `git apply --reverse` 后 `git status --porcelain` 为空（受影响文件 SHA-256 逐条还原） |

### 本轮变更

| 补丁 | 变更 |
|---|---|
| `0001-sync-daemon-settings-tab` | **1 处上下文冲突**，按 v0.19.0 重放：上游重构给 `components/SettingsPanel.tsx` 新增了 `import { HttpProxyForm } from "./HttpProxyForm"`、`readJsonOrThrow`、`errorMessage`，正好插在 `import { McpConfig }` 与 `import { ConfigButton }` 之间，破坏了本补丁首个 hunk 的导入上下文。处置：`git apply --exclude=components/SettingsPanel.tsx` 应用其余部分后，在 v0.19.0 上手工重放该文件的 6 处插入（导入 / `sync` 图标 / `useState` 惰性初值 / 分区枚举 / `setLastSettingsSection` 守卫 / `sectionHost("sync")`）；语义逐字不变 |

## 0.0e v0.18.0 rebase 记录（2026-11-22）

| 项 | 内容 |
|---|---|
| 上游基线 | `pi-web` tag **`v0.18.0`**（`2daa0d131eae6c2fd8c2a80872eee01ea3c7a0a1`，annotated tag `38bb6805`，`Release v0.18.0`）· `pi` tag **`v1.6.0`**（`faac585884ae2c013a6b1400f3e9e77f10b34bac`） |
| 生成方式 | 独立 detached worktree `git worktree add --detach ../.tmp/wt-018 v0.18.0`；逐条 `git apply`（冲突条目手工重放）→ `git add` → `git commit` → `git diff HEAD^ HEAD > patches/v0.18.0/<同名>.patch`；**未经 PowerShell 重定向**，全目录 **UTF-8 / LF** |
| 行尾口径修正 | v0.17.0 目录下 19 条补丁中 15 条为 **CRLF**（`pi-desktop/0001` 与四条 `sync-daemon`/`system-back` 系为 LF）。在 LF 工作树（WSL/Linux）上 `git apply` 对 CRLF 补丁必然失败，只有 Git-for-Windows（`core.autocrlf=true`）能容错。本轮起**统一 LF**，与「UTF-8 / LF」纪律一致，并已在 LF 环境下逐条验证可应用 |
| 上游变更（v0.17.0→v0.18.0） | 127 文件，+4874/−946，34 提交 |
| 冲突与处置 | 见下「本轮变更」 |
| 验证 | ① pristine v0.18.0 上按文件名排序逐条 `git apply --check` + `git apply` 全绿；② 反序 `git apply --reverse` 后 `git status --porcelain` 为空（受影响文件 SHA-256 逐条还原） |

### 本轮变更

| 补丁 | 变更 |
|---|---|
| `0001-sync-daemon-settings-tab` | 无上游冲突，按 v0.18.0 上下文重新生成（触及 `lib/settings-navigation.ts`、`components/SettingsPanel.tsx`、`components/SyncConfig.tsx`、`lib/i18n/messages/*`、`app/api/sync-daemon/route.ts`）。`SettingsPanel.tsx` 在 v0.18.0 新增 `clearStoredDrafts` 相关改动（#1739/#1740 系），与本补丁插入位置不重叠 |

## 0. 已登记补丁

### P014-1 — pi-web 插件平台槽位（面板标签页 + 设置分区注册表化 + `/api/platform-plugins/**`）

| 项 | 内容 |
|---|---|
| 文件 | `patches/v0.27.0/0001-plugin-platform.patch`（UTF-8 / LF） |
| 全局编号 | `P014-1` |
| 打补丁的上游 | `pi-web` tag **`v0.27.0`**（`5b5b6ff0`，`Release v0.27.0`） |
| 触及文件 | 新增 `lib/plugin-registry.ts`、`lib/plugin-host-bridge.ts`、`components/PluginTab.tsx`、`components/PluginSettingsSection.tsx`、`components/PluginPanelsMenu.tsx`（第二轮重开菜单）、`app/api/platform-plugins/{route.ts,events/route.ts,[id]/{invoke,ui,config}/route.ts}`；改 `components/AppShell.tsx`（`panelTabs` 增 `kind:"plugin"` 来源 + 右侧面板「插件」重开入口）、`components/TabBar.tsx`（`Tab.kind` 增 `plugin`）、`components/SettingsPanel.tsx`（分区注册表化）、`components/PluginsConfig.tsx`（第二轮：Settings › 插件混合平台插件、「平台」保存目标、平台详情/启停/删除、引导文案）、`lib/settings-navigation.ts`（`SettingsSection` 放宽为 `内置 \| \`plugin:${string}\``）、`lib/i18n/messages/{en,zh-CN,zh-TW,ko,ru,ar,fr}.ts`（`plugins.*` 基础键 + 第二轮平台插件/引导键） |
| 第二轮更新（2027-01-02） | 同一条 P014-1 补丁扩展：`PluginsConfig.tsx` 整合平台插件维护（FR-014-047/048/049）、`lib/plugin-registry.ts` + `PluginPanelsMenu.tsx` + `AppShell.tsx` 面板重开入口（FR-014-046）；三端副本逐字节同步 |
| **触发条件** | 需求 `014-plugin-platform`：pi-web 无 UI 插件插槽（ADR 0008 明确收窄；CONTRIBUTING 拒收 UI slots beyond a web card）。插件平台需要两个槽：右侧面板标签页与设置分区，且设置分区必须能**按插件动态注册**（不能每个插件打一条补丁） |
| **实施时机** | `scripts/prepare-next.mjs` 阶段 **1b**：`next build` 之前幂等应用，构建成功后 `finally` 自动回退（`../pi-web` 在构建窗口外保持 pristine） |
| **替代方案** | ① 复用 web cards —— 只替换工具卡/命令卡的卡体，无法新增面板标签与设置分区（否决）；② 运行时 DOM 注入 —— 依赖上游 DOM、React 重渲染会丢弃、升级静默失效（否决，301 plan §3.4 同结论）；③ 每插件一条补丁 —— 漂移面随插件数线性增长（否决） |
| **为什么路径是 `/api/platform-plugins/**`** | `/api/plugins/**` 已被 pi-web 自身占用（pi 包管理：`pi install`、Settings › Plugins 列表）。两套概念必须分路径，MUST NOT 复用 |
| **往返校验** | 应用前记录受影响文件 SHA-256 → 应用 → 反向 → 断言逐文件还原 → 再正式应用；冲突即硬失败（绝不 `--3way`） |
| **生成方式** | 独立 detached worktree（第二轮：`git -C ../pi-web worktree add --detach ../.tmp/wt-014-r2 v0.27.0`），在 worktree 内实现并 `tsc --noEmit` / 相关测试通过 → 提交 → `git diff v0.27.0 HEAD` 取补丁（不经 PowerShell 重定向，避免 UTF-16）；三端副本逐字节一致 |
| **回退方式** | `node scripts/patches.mjs revert`（或 `git -C ../pi-web apply --reverse patches/v0.27.0/0001-plugin-platform.patch`） |
| **规格** | 父工程 `specs/014-plugin-platform/{spec,plan,tasks,test-cases}.md`；本工程 `specs/014-plugin-platform/` |
| **设计** | 父工程 `docs/014-插件机制.md` |

## 1. 补丁纪律（新增补丁时必须遵守）

1. **幂等**：应用前 `git apply --reverse --check <patch>`，成功即视为已应用 → 跳过。
2. **冲突即终止**：绝不 `--3way` 强行合并，绝不覆盖 `../pi` / `../pi-web` 中的用户改动。
3. **不带镜像噪声**：`package-lock.json` 等由 `npm install` 重新生成，不进补丁。
4. **按上游 tag 组织**：`patches/<tag>/`；上游升级时**新建目录**，旧目录保留可追溯。
5. **不得落在既有补丁的连续上下文区间**（`git apply` 默认前后 3 行）。
6. **可往返**：正向应用 → 反向应用后，受影响文件的 SHA-256 必须完全还原。
7. **只在独立 detached worktree 里生成与校验**，不在工作树上直接 diff。
8. **登记三要素**：触发条件 / 实施时机 / 替代方案，并占用全局唯一编号。

## 2. 构建脚本如何消费

```
prepare-next（阶段 1b，next build 之前）
  for patch of patches/<pi-web version>/*.patch（按文件名排序）
    ├─ git apply --reverse --check 命中 → 已应用，skip（幂等）
    ├─ 否则 git apply --check 命中
    │    ├─ 记录受影响文件 SHA-256（新增文件记为 null）
    │    ├─ git apply             （临时应用）
    │    ├─ git apply --reverse   （回退）
    │    ├─ 断言 SHA-256 逐条相等（往返校验）
    │    └─ git apply             （正式应用）
    └─ 两者都失败 → 硬失败中止（绝不 --3way）
  → next build
  → finally: revertAll(本次实际应用的补丁)
```

## 3. dev 态手工迭代

```bash
# 应用补丁（之后可直接在 ../pi-web 跑 npm run dev 看 UI；改完记得回退）
node scripts/patches.mjs apply

# 查状态（clean / applied / conflict）
node scripts/patches.mjs status

# 还原上游树（提交前必须为 clean）
node scripts/patches.mjs revert
```

> 默认构建流程不需要手工 apply/revert；`prepare-next` 会自动成对执行。
