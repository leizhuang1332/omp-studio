# Fork 接缝清单

本仓库是 [the-snowpear/omp-studio](https://github.com/the-snowpear/omp-studio) 的 fork，需要长期同步上游。约定：

- fork 自有代码一律放在新文件里，按功能命名，与所属功能放在同一目录。
- 上游文件只做插入，不改已有行。每处插入带 `[fork-seam]` 标记，`git grep "fork-seam"` 可以列出全部接缝。
- 新增 fork 功能时，在本文件登记它的接缝和依赖的上游符号。

## 同步上游后

1. 合并上游。冲突只应出现在下列接缝处，保留双方内容即可。
2. 跑受影响范围的检查。类型错误会指出被上游改名的依赖：
   - `node scripts/check.mjs --only desktop`
   - `node scripts/check.mjs --only renderer`
3. 跑 fork 自己的测试。它们不在 `scripts/core-suites.mjs` 的核心名单里：
   - desktop 构建完成后：`node --test apps/desktop/dist/test/git-clone-into.test.js apps/desktop/dist/test/repo-pool-store.test.js apps/desktop/dist/test/repo-pool-ipc.test.js`
   - 在 `apps/renderer` 下：`npx vitest run src/sidebar/cloneIntoProject.test.ts src/sidebar/CloneIntoDialog.test.tsx src/sidebar/ExplorerCloneInto.test.tsx src/sidebar/RepoPicker.test.tsx src/settings/RepoPoolSettingsPane.test.tsx`
4. 上游实现了同类能力时，删除对应的 fork 文件和接缝，改用上游实现。

## Explorer「克隆到此处」

把远程仓库克隆到当前项目选中的目录下（没选中目录 = 项目根），不注册成新项目。

可选 From / To 分支：From 是检出的分支（留空 = 仓库默认分支），对应 `clone --branch`；To 非空时先过 `git check-ref-format --branch`，克隆后 `branch --show-current` 不等于 To 就 `switch -c To`，To 与当前分支同名（含 To === From）时不新建也不切换。设计与取舍见 `dev-docs/clone-into-from-to-branches.md`。

### 接缝

| 文件 | 锚点 | 内容 |
|---|---|---|
| `packages/client-contract/src/git.ts` | `GitOperation` 里 `clone` 成员之后 | `cloneInto` 成员 |
| `packages/client-contract/src/git.ts` | `GitOperationResult` 的 `url` 之后 | `path?: string` |
| `apps/desktop/src/git-service.ts` | `./git-log.js` 的 import 之后 | import `cloneIntoDirectory` |
| `apps/desktop/src/git-service.ts` | `execute()` 里 `workspaceId` 检查之后、`init` 分支之前 | 分发到 `cloneIntoDirectory` 并注入依赖 |
| `apps/renderer/src/i18n/locales/zh.ts` | `github` 段之后、`modelAdaptation` 段之前 | `forkExt` 段 |
| `apps/renderer/src/i18n/locales/en.ts` | 同上 | `forkExt` 段 |
| `apps/renderer/src/sidebar/AppSidebar.tsx` | `./WorkspaceTree` 的 import 之后 | import `ExplorerCloneInto` |
| `apps/renderer/src/sidebar/AppSidebar.tsx` | 工具栏「新建文件夹」和「搜索」之间 | `<ExplorerCloneInto … />` |

### fork 自有文件

| 文件 | 职责 |
|---|---|
| `apps/desktop/src/git-clone-into.ts` | Host 实现：校验、解析目标目录、执行 `git clone` 与 From / To 分支步骤 |
| `apps/desktop/test/git-clone-into.test.ts` | Host 测试 |
| `apps/renderer/src/sidebar/ExplorerCloneInto.tsx` | 工具栏按钮与流程状态 |
| `apps/renderer/src/sidebar/CloneIntoDialog.tsx` | 对话框 |
| `apps/renderer/src/sidebar/cloneInto.css` | 对话框内部样式 |
| `apps/renderer/src/sidebar/cloneIntoProject.ts` | 发命令、等回执、取消 |
| `apps/renderer/src/test/gitClientDouble.ts` | 测试用的 Git 命令客户端替身 |
| `apps/renderer/src/sidebar/{cloneIntoProject,CloneIntoDialog,ExplorerCloneInto}.test.*` | 界面测试 |

### 依赖的上游符号

接缝之外还依赖下面这些。除样式类和词典键外，改名都会被类型检查发现。

- **Host**：`git-service.ts` 通过接缝注入的 `#git`、`assertRemoteUrl`、`assertRef`、`sanitizeDirectoryName`、`normalizeRelativePath`、`registry`；`@omp-studio/studio-host` 的 `relativeWorkspacePath`；`git-process.ts` 的进程选项名。
- **界面**：`AppSidebar.tsx` 里的 `client`、`chrome.selectedProject`、`selectedDirectoryPath`、`newEntryBusy`、`setFileRefreshToken`、`setPreviewFileMessage`；`fileBrowser/fileBrowserLinks.ts` 的 `revealWorkspaceFile`；`hostError.ts` 的 `waitReceipt`、`hostErrorMessage`；`dock/SurfaceContext.tsx` 的 `useSurfaceDocument`；`preview/PreviewContext.tsx` 的 `usePreviewMode`；`workspaces/ExecutionTargets.tsx` 的 `useExecutionTarget`。
- **样式（不会报错，只会掉样式）**：`styles/workbench.css` 里的 `create-project-*`、`create-branch-sub`、`create-branch-hint`。
- **词典**：`forkExt.cloneInto.*`，以及上游已有的 `common.cancel`、`common.close`、`common.demo`。

### 约定

- fork 的文案都放词典的 `forkExt` 段，不要散进上游各段。
- 全局的「克隆 Git 仓库」（应用菜单、首页）仍用上游的 `clone` 操作，语义是选父目录并注册成新项目，与本功能无关。

## 克隆时弹出登录框

上游对所有 git 命令都设 `GCM_INTERACTIVE=never`，远程要认证而本机没有缓存凭据时只能报错。桌面应用启动的 Host 里，`git clone` 改为 `GCM_INTERACTIVE=auto`：凭据管理器可以直接弹登录框。终端提示仍然关闭（`GIT_TERMINAL_PROMPT=0`）。

- 覆盖上游的「克隆 Git 仓库」和 Explorer「克隆到此处」两条克隆路径，其他 git 命令保持非交互。
- 远程 Host、独立 Web Host 没有这个开关，行为不变。
- 用户取消登录框时，仍是上游的「Git authentication is required」提示。
- 上游「克隆 Git 仓库」的总超时是 2 分钟（`NETWORK_TIMEOUT`），登录耗时也算在内；「克隆到此处」是 10 分钟。
- GitLab 用明文 `http://` 时，凭据管理器默认直接拒绝（`Unencrypted HTTP is not recommended for GitLab`），走不到弹窗。要在那台机器上放开该 host：`git config --global credential.http://<host>.allowUnsafeRemotes true`。

### 接缝

| 文件 | 锚点 | 内容 |
|---|---|---|
| `apps/desktop/src/main.ts` | `createSharedDesktopHostFactory` 的启动参数里 `packaged` 之后 | `cloneCredentialPrompt: true` |
| `apps/desktop/src/web/client.ts` | `SharedHostLaunch` 的 `packaged` 之后 | `cloneCredentialPrompt?: boolean` |
| `apps/desktop/src/host-factory.ts` | `ProductionHostOptions` 的 `revealDirectory` 之后 | `cloneCredentialPrompt?: boolean` |
| `apps/desktop/src/host-factory.ts` | `gitProcessRunner` 创建之后 | 打开 runner 的同名开关 |
| `apps/desktop/src/git-process.ts` | `HostProcessRunner` 的 `#listeners` 之后 | `cloneCredentialPrompt = false` 开关 |
| `apps/desktop/src/git-process.ts` | `run()` 的环境变量里 `GCM_INTERACTIVE: "never"` 之后 | `git clone` 时换成 `auto` |

### 依赖的上游符号

- `web/daemon.ts` 的 `startSharedHost` 把启动参数原样展开进 `createProductionHostFactory`。
- `HostProcessRunner.run` 的 `options.command` / `options.args`，以及 `createProductionHostFactory` 里的 `gitProcessRunner`。

## 预览启动器显示主窗口

`scripts/preview.mjs` 原来用 `windowsHide: true` 启动 Electron。Node 的这个选项会让 Windows 把该进程第一次 `ShowWindow` 当成 `SW_HIDE`：应用记录了 `window-show`，窗口却是隐藏的（Electron 43.8.8 和 45.6.2 都复现）。只对桌面进程关掉它，Vite dev server 和构建命令保持原样。

### 接缝

| 文件 | 锚点 | 内容 |
|---|---|---|
| `scripts/preview.mjs` | 启动桌面进程的 `start(electronExecutable, …)` 里 `env` 之前 | `windowsHide: false` |

## 仓库池与批量克隆

「克隆到此处」可以从仓库池多选仓库，最多 3 个并发克隆；仓库池条目先用 `git ls-remote` 探测 SSH，不通回退 HTTP。仓库池文件是 `stateRoot/repos.yaml`，格式即导入 / 导出格式，在设置「仓库池」里管理。设计见 `dev-docs/repo-pool-and-batch-clone.md`。

### 接缝

| 文件 | 锚点 | 内容 |
|---|---|---|
| `apps/desktop/src/preload.ts` | `createPerfProfileApi` 的 import 之后 | import `REPO_POOL_CHANNELS`、`RepoPoolApi` |
| `apps/desktop/src/preload.ts` | `exposeInMainWorld("ompStudioRemote", …)` 之后 | 冻结对象 `ompStudioRepoPool`（固定通道，不暴露通用 invoke） |
| `apps/desktop/src/main.ts` | `registerRemoteIpc` 的 import 之后 | import `RepoPoolStore`、`registerRepoPoolIpc` |
| `apps/desktop/src/main.ts` | `registerRemoteIpc({ … })` 之后 | 注册仓库池 IPC：文件在 `stateRoot/repos.yaml`，注入打开 / 另存为对话框与文件读写 |
| `apps/desktop/src/main.ts` | `remoteIpc.dispose()` 之后 | `repoPoolIpc.dispose()` |
| `apps/renderer/src/vite-env.d.ts` | `ompStudioRemote` 声明之后 | `ompStudioRepoPool` 的类型声明 |
| `packages/client-contract/src/git.ts` | `GitOperationResult` 的 `path` 之后 | `via?: "ssh" \| "http"` |
| `apps/renderer/src/pageIntents.ts` | `SettingsGroupId`、`SETTINGS_GROUPS` | 追加 `"repoPool"`（改已有行） |
| `apps/renderer/src/settings/catalog.ts` | 「工具与终端」之后 | `["repoPool", "branch", "仓库池", "Repository pool"]` |
| `apps/renderer/src/SettingsPage.tsx` | `MemoryCredentialPane` 的 import 之后 | import `RepoPoolSettingsPane` |
| `apps/renderer/src/SettingsPage.tsx` | `legacyGroupContent`、`groupContent` 两个 switch 末尾 | `case "repoPool"` |
| `apps/renderer/src/SettingsPage.tsx` | 「运行设置保存到」那一行 | 仓库池组不显示该选择器（改已有行） |
| `apps/renderer/src/sidebar/AppSidebar.tsx` | `ExplorerCloneInto` 的 import 之后 | import `REPO_POOL_SETTINGS_EVENT` |
| `apps/renderer/src/sidebar/AppSidebar.tsx` | `AppSidebar` 签名之后 | 监听该窗口事件并 `onRoute("settings")`：文件面板里拿不到导航回调 |
| `apps/renderer/src/i18n/locales/{zh,en}.ts` | `forkExt.cloneInto` 之后 | `forkExt.repoPool` 段；`cloneInto` 段追加选择器与批量文案 |

`cloneInto` 的 `url?`、`repository?`、`skipSsh?` 落在它自己那行 fork 成员上，不新增接缝。依赖：`apps/desktop/package.json` 显式声明 `yaml`，锁文件由 `npm install --package-lock-only` 生成。

### fork 自有文件

| 文件 | 职责 |
|---|---|
| `apps/desktop/src/repo-pool-shared.ts` | 私有桥契约：通道、条目类型、`RepoPoolApi` |
| `apps/desktop/src/repo-pool-store.ts` | 存储：`repos.yaml` 读写、唯一一处校验、按 id 合并导入；文件损坏时先备份 `.bak`，再由导入恢复 |
| `apps/desktop/src/repo-pool-ipc.ts` | IPC 注册；对话框与文件读写由 `main.ts` 注入，模块不依赖 Electron |
| `apps/desktop/test/repo-pool-{store,ipc}.test.ts` | Host 测试 |
| `apps/renderer/src/repoPool/useRepoPoolEntries.ts` | 只读入口：预览读 fixture，真实读桥并在变更后重读 |
| `apps/renderer/src/repoPool/settingsIntent.ts` | 「管理仓库池…」：写设置意图并发窗口事件，由侧栏接缝导航 |
| `apps/renderer/src/preview/repoPoolPreview.ts` | 预览演示数据 |
| `apps/renderer/src/settings/RepoPoolSettingsPane.tsx`、`repoPool.css` | 设置页「仓库池」 |
| `apps/renderer/src/sidebar/RepoPicker.tsx` | 克隆弹窗的仓库选择器（左栏列表、右栏已选） |
| `apps/renderer/src/sidebar/{RepoPicker,CloneIntoDialog,ExplorerCloneInto,cloneIntoProject}.test.*`、`settings/RepoPoolSettingsPane.test.tsx` | 界面测试 |

### 依赖的上游符号

- **Host**：`main.ts` 里的 `desktopPaths().stateRoot`、`isTrustedSender`、`dialog`、`BrowserWindow`；`preload.ts` 的 `subscribeChannel`、`contextBridge`。
- **界面**：`pageIntents.ts` 的 `SettingsGroupId`；`settings/catalog.ts` 的 `SETTINGS_GROUPS`；`SettingsPage.tsx` 的两个内容 switch；`AppSidebar.tsx` 的 `onRoute`；`hostError.ts` 的 `hostErrorMessage`；`preview/PreviewContext.tsx` 的 `usePreviewMode`。
- **样式**：`SettingRow.tsx` 的 `SettingSection`、`workspaces/StatusBits.tsx` 的 `Callout`。
- **词典**：`forkExt.repoPool.*`、`forkExt.cloneInto.*`。

### 约定

- 仓库池数据只走 Main 私有桥，不进 client-contract；克隆时把仓库的名称和地址放进 `cloneInto` 操作。
- 校验只在 `repo-pool-store.ts`，设置页不预检。
- 批量克隆由渲染层调度，每个仓库一个命令、一个 requestId；并发上限是 `ExplorerCloneInto.tsx` 里的常量。
- 改了 preload：发布前跑 `npm run test:tooling` 与 `npm run check -- --production`。
