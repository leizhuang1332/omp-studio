# IdeaGit 架构边界

状态：已确认（2026-12-10）。依据 `constraints.md` 冻结；决策背景见 `adrs/`；由 `ci/arch-check.mjs` 检查，挂在 `scripts/check.mjs` 的 `arch` 步骤之后。

适用范围只有 IdeaGit。它是 fork 自有的停靠面板，上游其余部分的边界仍以 `scripts/architecture.test.mjs` 为准。

## 分层

| 层 | 位置 | 职责 |
|---|---|---|
| 界面 | `apps/renderer/src/ideaGit/**` | 面板、分支树、提交列表与提交图、详情、过滤器、操作对话框。经桥读数据，经上游 `git.execute` 写 |
| 桥契约 | `apps/desktop/src/idea-git-shared.ts` | 通道名、请求与响应类型。只有常量和类型 |
| 引导与 IPC | `apps/desktop/src/idea-git-ipc.ts` | 固定通道的注册、转发、输入校验。不依赖 Electron |
| 引擎 | `apps/desktop/src/idea-git-*.ts`，运行在 worker 线程 | git 读取、解析、排图、过滤、磁盘索引。只执行只读子命令 |
| 接缝 | 上游文件里带 `[fork-seam]` 的行 | 清单见 `doc/fork-seams.md` 的「IdeaGit」一节 |

## 依赖方向（只允许谁指向谁）

- 界面 → 桥契约（仅类型）、上游通用界面组件、`client.command`（上游写入口）、`client.query`（`git.repository.get`）与 `client.subscribe`。
- `apps/desktop/src/preload.ts` → 桥契约。
- `apps/desktop/src/main.ts` → 引导与 IPC，且只在引导通道的处理函数里动态加载。
- 引导与 IPC → 引擎。引擎 → `apps/desktop/src/git-process.ts` 的 `HostProcessRunner`。
- 上游其他代码和 `packages/**` 不指向任何 IdeaGit 文件。

## 禁止项（全部由 `ci/arch-check.mjs` 检查）

1. `apps/renderer/src/ideaGit/**` 不得 import `apps/renderer/src/git/**`。
2. `apps/renderer/src/ideaGit/**` 不得 import `electron`、`node:*` 或 Node 内置模块。
3. `apps/desktop/src/idea-git-*.ts` 不得 import `electron`、`main.ts`、`git-service.ts`、`host-factory.ts`。
4. IdeaGit 的桌面文件里，进程启动（`HostProcessRunner`、`child_process`）只能出现在 `idea-git-process.ts`；它导出的 `READ_ONLY_SUBCOMMANDS` 必须是下文「只读子命令」的子集。
5. `packages/**` 不得出现 `idea-git`、`IdeaGit`。
6. 接缝白名单之外的文件不得出现 `idea-git`、`IdeaGit`。
7. IdeaGit 在 `dock/toolGroups.ts` 里只登记在 `workspace` 分组，不得出现在其他分组。
8. 命令名 `git.execute` 在 IdeaGit 里只能出现在 `apps/renderer/src/ideaGit/actions/gitExecute.ts`。

接缝白名单（第 6 条用）：

- `apps/renderer/src/`：`dock/types.ts`、`dock/model.ts`、`dock/toolGroups.ts`、`dock/windowTint.ts`、`panels/registry.ts`、`workbench/WorkbenchCanvas.tsx`、`i18n/locales/zh.ts`、`i18n/locales/en.ts`、`vite-env.d.ts`
- `apps/desktop/src/`：`preload.ts`、`main.ts`
- `scripts/check.mjs`、`doc/fork-seams.md`

## 只读子命令

`blame`、`cat-file`、`describe`、`diff`、`diff-tree`、`for-each-ref`、`log`、`ls-files`、`ls-tree`、`merge-base`、`name-rev`、`reflog`、`rev-list`、`rev-parse`、`show`、`status`、`config`（只带 `--get`）。

所有命令固定带 `-c core.quotepath=false`、`--encoding=UTF-8`、`--no-color`、`--no-ext-diff`，环境变量 `GIT_OPTIONAL_LOCKS=0`；路径参数一律按字面量匹配。
