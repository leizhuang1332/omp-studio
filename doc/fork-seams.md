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
   - desktop 构建完成后：`node --test apps/desktop/dist/test/git-clone-into.test.js`
   - 在 `apps/renderer` 下：`npx vitest run src/sidebar/cloneIntoProject.test.ts src/sidebar/CloneIntoDialog.test.tsx src/sidebar/ExplorerCloneInto.test.tsx`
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
