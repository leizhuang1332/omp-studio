# IdeaGit 开发计划

状态：`architecture.md` 和 `adrs/` 已于 2026-12-10 确认。进度：M0 到 M7 已完成。

依据：`constraints.md`（约束和已做的裁决）、`architecture.md`（边界）、`adrs/`（决策）。本文件和这三份都是 fork 自有文件。

## 目标

在 omp-studio 里新增停靠面板 IdeaGit，复刻 IntelliJ IDEA Git 工具窗口的核心功能：

- 左栏：本地分支、远程分支、标签的树，高亮当前检出的分支。
- 中栏：所有分支的提交日志，带 DAG 提交图；顶部是五类过滤器（分支、用户、日期、关键字、路径）。
- 右栏：选中提交的说明、变更文件树、Diff；另有「更改」页做暂存和提交。
- 写操作十组，另有 blame / annotate。

点标签栏的「+」，在「工作区与版本」里选 IdeaGit，它就加到当前标签栏，主要是底部面板。

## 布局

底部面板高度有限。IdeaGit 声明最小高度，并这样排：

- 工具栏在顶部：刷新、Fetch、Pull、Push、更多操作。
- 三栏并排。分支树可折叠；宽度不足时右栏收起，用按钮切换。
- 标签组可以全屏，也可以拖到右栏或浮窗。这两项是上游停靠已有的能力。

## 新建文件

### 桌面端 `apps/desktop/src/`

| 文件 | 职责 |
|---|---|
| `idea-git-shared.ts` | 桥契约：通道名、`IdeaGitApi`、请求与响应类型。只有常量和类型 |
| `idea-git-process.ts` | 唯一执行 git 的地方：固定参数、只读子命令白名单、超时、编码、浅克隆识别 |
| `idea-git-ipc.ts` | Main 侧私有 IPC：输入校验、首次请求时启动 worker、转发。不依赖 Electron，由 `main.ts` 的引导通道动态加载 |
| `idea-git-worker.ts` | worker 入口：接收请求，分发给引擎模块 |
| `idea-git-refs.ts` | HEAD、分支、标签、远程、工作树 |
| `idea-git-log.ts` | 分页读取提交：编号、父提交、说明、作者、时间、引用装饰 |
| `idea-git-graph.ts` | 把提交排成泳道。纯函数 |
| `idea-git-details.ts` | 提交说明、变更文件、Diff |
| `idea-git-blame.ts` | 逐行归属 |
| `idea-git-filter.ts` | 五类过滤器的求值 |
| `idea-git-index.ts` | 磁盘索引：位置 `stateRoot/idea-git/`，读写和失效 |
| `apps/desktop/test/idea-git-*.test.ts` | 上面每个模块的测试 |

### 渲染层 `apps/renderer/src/`

| 文件 | 职责 |
|---|---|
| `ideaGit/IdeaGitMount.tsx` | 注册面板内容，内容懒加载 |
| `ideaGit/IdeaGitPanel.tsx` | 面板外壳：工具栏、三栏、空状态、预览与真实的切换 |
| `ideaGit/useIdeaGitRepository.ts` | 仓库读取：预览读演示数据，真实读私有桥；另读上游的工作区读模型（未提交的更改、版本号、进行中的操作）；订阅上游的仓库变化通知 |
| `ideaGit/branches/*` | 分支树 |
| `ideaGit/log/*` | 提交列表（虚拟滚动）、提交图绘制、分页缓存 |
| `ideaGit/details/*` | 提交说明、变更文件树、Diff 视图 |
| `ideaGit/changes/*` | 暂存、未暂存、提交说明和提交 |
| `ideaGit/filters/*` | 过滤栏和过滤状态 |
| `ideaGit/actions/*` | 操作对话框。`gitExecute.ts` 是唯一调用 `git.execute` 的文件 |
| `ideaGit/blame/BlameView.tsx` | blame 视图 |
| `ideaGit/ideaGit.css` | 样式，只用现有 token |
| `ideaGit/**/*.test.ts(x)` | 界面测试 |
| `preview/ideaGitPreview.ts` | 预览演示数据 |

## 接缝

共十二个上游文件，全部带 `[fork-seam]` 标记，并登记到 `doc/fork-seams.md`。

| 文件 | 改动 | 近 400 次提交改动次数 |
|---|---|---|
| `apps/renderer/src/i18n/locales/zh.ts`、`en.ts` | `forkExt.ideaGit` 段 | 各 104 |
| `apps/renderer/src/workbench/WorkbenchCanvas.tsx` | import 和 `<IdeaGitMount>` 各一行 | 72 |
| `apps/desktop/src/main.ts` | 引导通道一处注册，处理函数里才动态加载模块 | 68 |
| `apps/renderer/src/vite-env.d.ts` | `ompStudioIdeaGit` 的类型声明 | 41 |
| `apps/desktop/src/preload.ts` | import 桥契约，暴露冻结对象 | 21 |
| `apps/renderer/src/dock/model.ts` | 默认布局的 `hidden` 里加一项。改已有行 | 16 |
| `apps/renderer/src/dock/types.ts` | `PANEL_IDS` 加 `"idea-git"`。改已有行 | 15 |
| `apps/renderer/src/panels/registry.ts` | `WORKBENCH_PANELS` 加一行：标题、图标、最小高度 | 9 |
| `scripts/check.mjs` | `arch` 步骤之后挂 `ci/arch-check.mjs` | 9 |
| `apps/renderer/src/dock/toolGroups.ts` | `workspace` 分组里加 `"idea-git"`。改已有行 | 6 |
| `apps/renderer/src/dock/windowTint.ts` | `PANEL_TINTS` 加一行 | 5 |

不改的文件：`apps/renderer/src/git/**`、`packages/**`。

三处改已有行都是单行字面量，没有只插入的办法：`PANEL_IDS`、默认布局的 `hidden`、`workspace` 分组的面板数组。

## 里程碑

顺序是 M0 到 M8。M4 可以和 M3 调换，M7 可以提前到 M5 之后。

### M0 门禁和登记

- 新建 `ci/arch-check.mjs`，实现 `architecture.md` 的 8 条禁止项。在 `scripts/check.mjs` 的 `arch` 步骤之后挂一行。
- `doc/fork-seams.md` 加「IdeaGit」一节：接缝表、自有文件、依赖的上游符号、约定。更新「同步上游后」的测试命令。
- 验收：`npm run check -- --only arch` 通过。临时放一个违规（例如在 `ideaGit/` 里 import `../git/` 下的文件）时检查失败，撤掉后恢复通过。

### M1 面板骨架

- 渲染层的八处接缝：`dock/types.ts`、`dock/model.ts`、`dock/toolGroups.ts`、`dock/windowTint.ts`、`panels/registry.ts`、`workbench/WorkbenchCanvas.tsx`、`zh.ts`、`en.ts`。
- `IdeaGitMount.tsx`、`IdeaGitPanel.tsx`、`ideaGit.css`、`preview/ideaGitPreview.ts`。面板先只有空状态和预览数据。
- 验收：点「+」在「工作区与版本」里看到 IdeaGit，选中后底部出现标签。关掉后能从「视图」菜单重开，回到底部。拖到右栏正常。预览模式不报错。

### M2 桥和分支树

- `idea-git-shared.ts`、`idea-git-ipc.ts`、`idea-git-worker.ts`、`idea-git-process.ts`、`idea-git-refs.ts`。
- 三处接缝：`vite-env.d.ts`、`preload.ts`、`main.ts`。`scripts/check.mjs` 的接缝在 M0。
- `useIdeaGitRepository.ts`、`branches/*`。
- 验收：打开面板显示分支、远程分支、标签，当前分支高亮。切换工作区后跟着变。面板没打开时没有 worker 线程。在上游 Git 面板里切分支后，分支树自动更新。

### M3 提交日志和提交图

- 第一步：用 REA 重新导出 IDEA 的 `LinearBekGraphBuilder` 和它的输入类型的伪码，作为移植依据。之前那次分析的状态已经清空。
- `idea-git-log.ts`、`idea-git-graph.ts`。HEAD 和引用的摘要没有单独成文件，在 `idea-git-refs.ts` 读出的 `fingerprint` 里。
- 读取照 IDEA 的 `GitLogProvider` 分两步：`readAllHashes` 先读全部提交的提交号、时间、父提交，图一次排完，往前翻页只是往后加行；`readMetadata` 只读显示出来的那些行的说明，引擎线程按提交号留着。只按已加载的提交排图不行：往前翻页时上面几行的连线和颜色会变，639 个提交的仓库里从 400 行翻到 600 行时有 107 行变了。
- 颜色照 `GraphColorGetterByHead`、`GraphColorManagerImpl`、`DefaultColorGenerator`：泳道的头提交上有引用，就是引用名字的 Java 哈希；没有引用是 0，用默认色；不是头提交所在的泳道是泳道号。
- `log/*`：虚拟列表、提交图绘制、分页。指纹变了就按已取到的数量重读；对上游 `git.repository.changed` 的订阅在 `useIdeaGitRepository.ts`。
- 验收：滚动到底自动加载更早的提交。在含合并、孤立分支、标签的测试仓库上，每行的连线和父提交关系一致。提交、切分支、外部工具提交之后，列表自动更新。

### M4 提交详情和 Diff

- `idea-git-details.ts`、`details/*`。
- 验收：选中提交显示完整说明、作者、时间。变更文件按目录成树。点文件显示 Diff。上千个文件的提交滚动不卡。

### M5 过滤器和索引

- `idea-git-filter.ts`、`idea-git-index.ts`、`filters/*`。
- 验收：五类过滤器可以组合。输入关键字时旧请求被取消，不堆积 git 进程。第二次打开同一仓库更快。提交被改写后索引失效并重建。浅克隆有提示。

### M6 写操作

- `actions/*`：十组操作，全部经 `gitExecute.ts` 调上游 `git.execute`。破坏性操作二次确认，带预期版本。
- `changes/*`：暂存、取消暂存、丢弃、提交（可 amend）。
- 验收：每组操作在本机仓库上执行成功，上游 Git 面板和 IdeaGit 同时更新。操作失败时显示上游返回的错误。进行中的 merge 或 rebase 能继续、能中止。

### M7 blame / annotate

- `idea-git-blame.ts`、`blame/BlameView.tsx`。
- 验收：文件显示逐行的作者、时间、提交。点一行跳到对应提交。

### M8 收尾

- 用一个大仓库验证首屏、滚动、过滤的响应。
- 在 `doc/fork-seams.md` 写明缓存目录的位置和清理方法。
- 演练一次同步上游：合并、处理接缝冲突、跑检查和 fork 测试，把步骤固化进 `doc/fork-seams.md`。

实测（2026-12-11，git/git 的克隆，86,610 个提交，Windows，走真实的私有 IPC 和引擎线程）：

| 场景 | 耗时 |
|---|---|
| 首屏：分支和标签、前 50 个提交 | 0.37 秒 + 0.91 秒 |
| 往后翻到 500 个 / 5000 个 | 0.10 秒 / 0.59 秒 |
| 第一次按关键字过滤（要把全部说明读齐） | 1.1 秒；之后再改关键字 0.09 到 0.15 秒 |
| 按作者、日期、分支过滤 | 0.08 到 0.17 秒 |
| 按路径过滤 | 第一次 0.78 秒（问 git）；同一个路径再过滤 0.07 秒 |
| 再次打开后第一次按关键字过滤（读磁盘索引） | 0.33 秒 |
| 选中提交的详情、差异、7853 行文件的逐行归属 | 0.52 秒、0.06 秒、0.92 秒 |

查出来并修掉的：

- 过滤后的连线照 IDEA 的规则（所有路径都走）时，git/git 按 `fix` 过滤后一个提交平均连出 396 条线，画前 200 行要 8 秒多。改成有界的连法（`adrs/006`）后是 0.02 秒。
- 磁盘索引原来在首屏读，大仓库上首屏反而慢 0.36 秒。改成第一次用过滤器时才读。
- 面板被放进右侧栏、或从侧栏图标弹出来时（很窄、高度不固定）：提交日志一栏宽度是 0，而且一次画出全部的行。改成窄的时候上下排、仍然占满高度。
- 过滤后泳道太多，会把提交号和说明挤出面板。提交图现在最多画到文字放得下为止。
- 换了工作区以后，上一个仓库里选中的提交还留在右栏，详情报 `bad object`。现在换仓库就清掉。

还没解决的：往后翻到一万行以上，每翻一页都把已经取到的行重新传一遍（两万行时引擎 2.1 秒、数据 132 MB）。记在 `adrs/006` 的「需要重新审视」里。

## 每个里程碑结束前的检查

- 动了桌面端：`npm run check -- --only desktop`，然后 `node --test apps/desktop/dist/test/idea-git-*.test.js`。
- 动了渲染层：`npm run check -- --only renderer`，然后在 `apps/renderer` 下 `npx vitest run src/ideaGit`。
- 每次都跑：`npm run check -- --only arch`，里面包含 `ci/arch-check.mjs`。
- 改了 `preload.ts`：先跑 `node --test scripts/preload-bundle.test.mjs`，它会重新生成 `apps/desktop/dist/preload.cjs`；不加这一步，开发预览用的还是旧的 preload。发布前加跑 `npm run test:tooling` 和 `npm run check -- --production`。
- 界面：启动应用，点「+」打开 IdeaGit 走一遍。预览模式也走一遍。

## 风险与应对

| 风险 | 应对 |
|---|---|
| `WorkbenchCanvas.tsx` 的接缝冲突 | 只插两行。冲突时保留双方内容 |
| 三处改已有行冲突：`PANEL_IDS`、默认布局的 `hidden`、`workspace` 分组 | 同一次合并里上游也加了面板时，两边都留 |
| 上游改名 IdeaGit 依赖的符号 | 同步后跑桌面端和渲染层的检查。类型错误会指出位置 |
| 上游删除 `git.repository.changed` | 退回手动刷新，或在私有桥里加 `.git` 监视 |
| 底部面板太矮 | 最小高度加全屏按钮。可以拖成浮窗 |
| 大仓库首次建索引慢 | 在 worker 里做，显示进度，可以取消 |

## 不在本计划里

- 交互式 rebase 相关操作、从提交还原指定文件、cherry-pick 不提交、推送全部标签：上游 `git.execute` 不支持。
- 初始化仓库、克隆：走上游已有的入口。
- SSH 远程工作区、独立 Web Host、秒级实时、与 Composer 联动、替代上游 Git 面板。
- submodule 合并显示、Issue / PR / MR 集成：暂不排除，第一版不做。
