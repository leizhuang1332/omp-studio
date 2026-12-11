# 约束清单（constraints.md）

适用范围：IdeaGit 组件的架构决策。IdeaGit 是新增的停靠面板，复刻 IntelliJ IDEA Git 工具窗口的核心功能。
标记：【人】= 用户在 2026-12-10 的约束表单中提供；【仓】= 从本仓库查证，出处见括号。

## 一、用户提供的约束

| 项 | 约束 | 来源 |
|---|---|---|
| 使用者与规模 | 只有本人使用（个人 fork） | 【人】 |
| 维护者 | 只有本人；fork 自有提交全部来自一人 | 【人】+【仓】`git log --format=%an` |
| 生命周期 | 长期存在，需要长期跟踪上游 | 【人】 |
| 变更频率与方向 | 功能基本定型，主要精力放在跟上游；不预设持续扩张 | 【人】 |
| 第一版范围 | 所有分支的提交日志与分支、标签面板；DAG 提交图；提交详情、变更文件树与 Diff；分支、用户、日期、关键字、路径五类过滤器；写操作十组：分支（切换、新建、重命名、删除）、同步（fetch、pull、push）、标签（创建、删除）、历史操作（merge、rebase、cherry-pick、revert、reset）、检出到提交、贮藏、进行中操作（继续、中止）、远程管理、工作树管理、暂存与提交（暂存、取消暂存、丢弃、提交）；blame / annotate | 【人】 |
| 部署形态 | 只需本机仓库（桌面版） | 【人】 |
| 一致性要求 | 最终一致：手动刷新，加仓库变化后自动刷新 | 【人】 |
| 性能代价 | 允许在用户目录建缓存索引，换取大仓库下的速度 | 【人】 |
| 故障容忍 | IdeaGit 坏了只能影响它自己：不能拖慢应用启动，不能影响对话和其他面板 | 【人】 |
| 与上游 Git 面板的关系 | 并存：独立的新面板，不改上游 Git 面板的代码 | 【人】 |
| 明确不做 | SSH 远程工作区；独立 Web Host；秒级实时；与 Composer 联动；替代上游 Git 面板 | 【人】 |
| 暂不排除 | Issue / PR / MR 集成；submodule 与多工作树合并显示 | 【人】 |
| 面板分类 | 工具面板分类落在「工作区与版本」，为此改上游 `dock/toolGroups.ts` 的一行。取代先前「落其他」的裁决 | 【人】 |
| 面板形态 | IdeaGit 是停靠面板：点标签栏的「+」可以把它加进来，主要是加到底部面板；可以拖到其他区域 | 【人】 |

## 二、仓库查证的约束

| 项 | 事实 | 出处 |
|---|---|---|
| 技术栈 | Electron + React + TypeScript + Vite；npm workspaces（`packages/*`、`apps/*`）；Node 22 以上 | `package.json` |
| fork 同步方式 | `origin` 是 fork；上游 `the-snowpear/omp-studio` 通过 Sync fork 以合并提交并入（如 `d9ae0207`） | `git remote -v`、`git log` |
| 上游速度 | 2026-08 至 2026-12-10 每月提交数：42、89、94、323、91 | `git log --date=format:%Y-%m` |
| fork 接缝约定 | 自有代码放新文件；上游文件只插入、不改已有行，并带 `[fork-seam]` 标记；在 `doc/fork-seams.md` 登记；文案放词典 `forkExt` 段；fork 测试不进核心名单；上游实现同类能力时删除 fork 文件 | `doc/fork-seams.md` |
| 架构门禁 | 依赖方向、electron / react 边界、校验只留一处等规则在 `scripts/architecture.test.mjs`；唯一检查入口 `scripts/check.mjs` | `AGENTS.md`「验证」 |
| 预览模式 | 新面板必须同时接预览 fixture 与真实数据；演示数据不得进 Host、client-contract、transport | `AGENTS.md`「预览模式与 Mock 数据」 |
| 国际化与界面规则 | 新文案同时提供中英文；动效数值取自 `styles/motion.css` 与 `motion.ts`；单选用 `AppSelect` | `AGENTS.md` |
| 面板注册 | 工具元数据在 `panels/registry.ts`；id 在 `dock/types.ts` 的 `PANEL_IDS`；内容由 `<PanelRegistration panels={{…}}>` 挂载；分类在 `dock/toolGroups.ts`，未登记的落「其他」 | `doc/dock-panel-guidelines.md`「当前实现」、`apps/renderer/src/git/GitWorkbenchPanels.tsx` |
| 上游已有 Git 能力 | `git.log.list` 只读 HEAD 的线性历史（`--topo-order`，带 incoming / outgoing 标记）；提交图是泳道图，不是多分支 DAG；已有 diff、分支、提交变更的读模型和写操作 | `apps/desktop/src/git-service.ts:866`、`apps/renderer/src/git/gitGraphLayout.ts` |
| 进程执行 | 上游不依赖 git 库，通过 `HostProcessRunner` 执行 git 命令行 | `apps/desktop/src/git-process.ts` |
| 可复用的前端依赖 | `@tanstack/react-virtual`、`@xyflow/react` 已在渲染层依赖里 | `apps/renderer/package.json` |
| 私有桥先例 | 仓库池用 Main 私有桥：`preload.ts` 暴露冻结对象，`main.ts` 注册，`repo-pool-ipc.ts` 不依赖 Electron，数据不进 client-contract | `doc/fork-seams.md`「仓库池与批量克隆」 |
| 热点文件 | 近 400 次提交的改动次数：`i18n/locales/zh.ts` 与 `en.ts` 各 104、`host-client-api/src/facade.ts` 75、`workbench/WorkbenchCanvas.tsx` 72、`desktop/src/main.ts` 68、`client-contract/src/operations.ts` 65、`package.json` 63、`package-lock.json` 55、`renderer/src/vite-env.d.ts` 41、`scripts/core-suites.mjs` 36、`preview/fixtures.ts` 28、`desktop/src/preload.ts` 21、`dock/types.ts` 15 | `git log -400 --name-only` |
| 低频文件 | 同上口径：`desktop/src/git-log.ts` 1、`git/GitWorkbenchPanels.tsx` 2、`dock/windowTint.ts` 5、`host-client-api/src/facade/workspace.ts` 5、`dock/toolGroups.ts` 6、`panels/registry.ts` 9、`client-contract/src/git.ts` 9、`scripts/check.mjs` 9、`desktop/src/git-service.ts` 11 | 同上 |
| 停靠面板的接缝 | 新增面板要动六个上游文件。`dock/types.ts` 的 `PANEL_IDS`、`dock/model.ts` 默认布局的 `hidden`、`dock/toolGroups.ts` 的 `workspace` 分组都是单行字面量，只能改已有行；`dock/windowTint.ts` 的 `PANEL_TINTS`、`panels/registry.ts`、`workbench/WorkbenchCanvas.tsx` 是插入。两条上游测试约束它：`toolGroups.test.ts:15-19` 要求每个面板 id 都登记在分组表里；`model.test.ts:5-10`（核心名单）要求每个面板 id 都出现在默认布局里 | `dock/types.ts:4`、`dock/model.ts:33`、`dock/toolGroups.ts:29`、`dock/windowTint.ts:7`、`scripts/core-suites.mjs:94` |
| 写操作清单 | 上游 `git.execute` 支持 36 种操作；不支持交互式 rebase、从提交还原指定文件、cherry-pick 不提交、一次推送全部标签；每个 Host 只有一个 `GitWriteQueue` | `packages/client-contract/src/git.ts:197-234`、`apps/desktop/src/host-factory.ts:566` |
| 当前仓库路径 | 面板拿到的 `WorkspaceRecord` 自带 `root`；上游界面发写操作用 `client.command("git.execute", { workspaceId, operation })` | `packages/client-contract/src/read-models.ts:306`、`apps/renderer/src/git/useWorkbenchBranches.ts:117` |
| 仓库变化通知 | 上游有 `git.repository.changed` 事件，来源分 command、external、collaboration、workspace；Host 用 `fs.watch` 监视 `.git` 的 HEAD 与 refs，400 毫秒防抖；对这个工作区做过一次读或写之后才开始监视 | `lifecycle.ts:246`、`git.ts:319`、`git-service.ts:448-503、532-543` |
| 唯一检查入口 | 只有 `scripts/check.mjs` 一个入口；架构规则在 `scripts/architecture.test.mjs`，是 `arch` 组里的一步 | `AGENTS.md`「验证」、`scripts/check.mjs:300-303` |

## 三、由上表推出的硬性要求

1. 上游文件只做带 `[fork-seam]` 标记的插入，并在 `doc/fork-seams.md` 登记；确需改已有行的（如往单行数组加一个元素）在登记里注明「改已有行」。本方案有三处：`dock/types.ts` 的 `PANEL_IDS`、`dock/model.ts` 默认布局的 `hidden`、`dock/toolGroups.ts` 的 `workspace` 分组。
2. 接缝优先落在低频文件上；落在热点文件里的每个接缝，方案中都要点名。
3. IdeaGit 的初始化不进应用启动路径；耗时的读取和建索引不在 Electron 主进程里跑。
4. 不改 `apps/renderer/src/git/**` 里上游 Git 面板的代码。
5. 缓存索引是 IdeaGit 私有数据，不进 `client-contract`，不进 `ClientState`。
6. 预览 fixture、文案、动效、选择器遵守 `AGENTS.md` 的现有规则。
7. 写操作只经上游 `git.execute`；IdeaGit 自己的引擎只执行只读的 git 子命令，子命令白名单只有一处。
8. 面板分类落「工作区与版本」；IdeaGit 只登记在 `dock/toolGroups.ts` 的这一个分组里。
9. IdeaGit 默认是关闭的，在默认布局里记为底部面板的隐藏面板，从「视图」菜单重开时回到底部。

## 四、已做的裁决

| 日期 | 裁决 | 来源 |
|---|---|---|
| 2026-12-10 | 选方案 A：私有桥，全部自有。Host 侧新建 `apps/desktop/src/idea-git-*.ts`，渲染层代码放 `apps/renderer/src/ideaGit/`，通过 Main 私有桥通信，不进 `client-contract` 和 facade | 【人】 |
| 2026-12-10 | blame / annotate 纳入范围 | 【人】 |
| 2026-12-10 | 对抗审查的 15 组意见全部判定命中，全部进入修正 | 【人】 |
| 2026-12-10 | 面板挂载点选 `workbench/WorkbenchCanvas.tsx`，接受它是热点文件；`apps/renderer/src/git/**` 完全不动 | 【人】 |
| 2026-12-10 | 写操作调用上游已有的 `git.execute`，不自建写路径；读操作走私有桥 | 【人】 |
| 2026-12-10 | IdeaGit 作为停靠面板出现在「+」菜单里，主要加到底部面板；接受 `dock/types.ts` 的一处改已有行 | 【人】 |
| 2026-12-10 | 写操作范围选全部十组，含远程管理、工作树管理、暂存与提交 | 【人】 |
| 2026-12-10 | 面板分类改为「工作区与版本」，接受 `dock/toolGroups.ts` 的一处改已有行。取代先前「落其他」的裁决 | 【人】 |
| 2026-12-10 | 更正：新增停靠面板要动的上游文件是六个，不是四个。两条上游测试要求面板登记在分组表和默认布局里 | 【仓】 |
