# IdeaGit 架构边界

状态：已确认（2026-12-10；多仓库部分 2026-12-11）。依据 `constraints.md` 冻结；决策背景见 `adrs/`；由 `ci/arch-check.mjs` 检查，挂在 `scripts/check.mjs` 的 `arch` 步骤之后。多仓库部分见 `adrs/007`、`adrs/008`，对应禁止项 9 到 12。

适用范围只有 IdeaGit。它是 fork 自有的停靠面板，上游其余部分的边界仍以 `scripts/architecture.test.mjs` 为准。

## 分层

| 层 | 位置 | 职责 |
|---|---|---|
| 界面 | `apps/renderer/src/ideaGit/**` | 面板、分支树、提交列表与提交图、详情、过滤器、操作对话框。经桥读数据，经上游 `git.execute` 写 |
| 桥契约 | `apps/desktop/src/idea-git-shared.ts` | 通道名、请求与响应类型。只有常量和类型 |
| 引导与 IPC | `apps/desktop/src/idea-git-ipc.ts` | 固定通道的注册、转发、输入校验。不依赖 Electron |
| 引擎 | `apps/desktop/src/idea-git-*.ts`，运行在 worker 线程 | git 读取、解析、排图、过滤、磁盘索引。只执行只读子命令 |
| 接缝 | 上游文件里带 `[fork-seam]` 的行 | 清单见 `doc/fork-seams.md` 的「IdeaGit」一节 |
| 发现 | `apps/desktop/src/idea-git-repositories.ts`，运行在 worker 线程 | 找出工作区里的仓库和 worktree，按公共目录合并成日志单元 |
| 变更通知 | `apps/desktop/src/idea-git-watch.ts`，运行在 worker 线程 | 每个单元一套磁盘监视，防抖后经专用通道 `changed` 推给面板 |
| 上游接缝 | `adrs/008` 列的四个上游文件 | 写操作和仓库读模型多一个可选的 `repositoryPath` |

## 依赖方向（只允许谁指向谁）

- 界面 → 桥契约（仅类型）、上游通用界面组件、`client.command`（上游写入口）、`client.query`（`git.repository.get`）与 `client.subscribe`。
- `apps/desktop/src/preload.ts` → 桥契约。
- `apps/desktop/src/main.ts` → 引导与 IPC，且只在引导通道的处理函数里动态加载。
- 引导与 IPC → 引擎。引擎 → `apps/desktop/src/git-process.ts` 的 `HostProcessRunner`。
- 上游其他代码和 `packages/**` 不指向任何 IdeaGit 文件。
- 界面 → `client.query`（`git.repository.get`，可带 `repositoryPath`）。带仓库目录的读写只经上游：界面发 `git.execute`、`git.repository.get` 时带 `repositoryPath`，校验只在 `git-service.ts` 的一处。引擎不认 `repositoryPath`，仍然只读。

## 禁止项（全部由 `ci/arch-check.mjs` 检查）

1. `apps/renderer/src/ideaGit/**` 不得 import `apps/renderer/src/git/**`。
2. `apps/renderer/src/ideaGit/**` 不得 import `electron`、`node:*` 或 Node 内置模块。
3. `apps/desktop/src/idea-git-*.ts` 不得 import `electron`、`main.ts`、`git-service.ts`、`host-factory.ts`。
4. IdeaGit 的桌面文件里，进程启动（`HostProcessRunner`、`child_process`）只能出现在 `idea-git-process.ts`；它导出的 `READ_ONLY_SUBCOMMANDS` 必须是下文「只读子命令」的子集。
5. `packages/**` 不得出现 `idea-git`、`IdeaGit`。
6. 接缝白名单之外的文件不得出现 `idea-git`、`IdeaGit`。
7. IdeaGit 在 `dock/toolGroups.ts` 里只登记在 `workspace` 分组，不得出现在其他分组。
8. 命令名 `git.execute` 在 IdeaGit 里只能出现在 `apps/renderer/src/ideaGit/actions/gitExecute.ts`。
9. `repositoryPath` 在 IdeaGit 自有代码之外只能出现在四个上游接缝文件里：`packages/client-contract/src/git.ts`、`packages/client-contract/src/operations.ts`、`packages/host-client-api/src/facade/workspace.ts`、`apps/desktop/src/git-service.ts`。
10. `actions/gitExecute.ts` 里每一处 `client.command("git.execute", {…})` 都必须带 `repositoryPath`。
11. IdeaGit 桌面文件里，磁盘监视 `watch(` 只能出现在 `idea-git-watch.ts`，且该文件里 `.unref()` 的次数不少于 `watch(`；目录读取 `readdir(` 只能出现在 `idea-git-repositories.ts`。其余引擎文件不得从 `node:fs` 引入 `watch`、`readdir`、`opendir`，也不得整包引入 `node:fs`。
12. `apps/desktop/src/git-service.ts` 里 `#identity(…)` 的定义不得出现 `repositoryPath`。

第 9 到 12 条都在生效：字段、调用和文件都已经有了。

接缝白名单（第 6 条用）：

- `apps/renderer/src/`：`dock/types.ts`、`dock/model.ts`、`dock/toolGroups.ts`、`dock/windowTint.ts`、`panels/registry.ts`、`workbench/WorkbenchCanvas.tsx`、`i18n/locales/zh.ts`、`i18n/locales/en.ts`、`vite-env.d.ts`
- `apps/desktop/src/`：`preload.ts`、`main.ts`
- `scripts/check.mjs`、`doc/fork-seams.md`、`doc/feature-index.md`

上游接缝的四个文件不进上面的白名单：它们里面的注释不写 IdeaGit 字样，第 5 条不变。

## 只读子命令

`blame`、`cat-file`、`describe`、`diff`、`diff-tree`、`for-each-ref`、`log`、`ls-files`、`ls-tree`、`merge-base`、`name-rev`、`reflog`、`rev-list`、`rev-parse`、`show`、`status`、`config`（只带 `--get`）。

所有命令固定带 `-c core.quotepath=false`、`--encoding=UTF-8`、`--no-color`、`--no-ext-diff`，环境变量 `GIT_OPTIONAL_LOCKS=0`；路径参数一律按字面量匹配。
