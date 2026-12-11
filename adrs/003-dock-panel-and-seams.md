# 决策：IdeaGit 注册为停靠面板 idea-git，分类落「工作区与版本」，接缝共十二个上游文件

# 背景（引用 constraints.md 中的约束）：

- 面板形态：点标签栏的「+」可以把它加进来，主要是加到底部面板。
- 面板分类：落「工作区与版本」。
- fork 接缝约定；热点文件与低频文件的改动次数。
- 与上游 Git 面板的关系：`apps/renderer/src/git/**` 完全不动。
- 停靠面板的接缝：两条上游测试要求每个面板 id 都登记在分组表里、都出现在默认布局里。

# 被放弃的选项及原因：

- 分类落「其他」，不改 `dock/toolGroups.ts`：`dock/toolGroups.test.ts:15-19` 要求每个面板 id 都登记在分组表里，这样做会让该测试失败。用户也要求放进「工作区与版本」。
- 挂在 `git/GitWorkbenchPanels.tsx`（改动 2 次，最低频）：它在上游 Git 面板的目录里，用户不接受。
- 不做成停靠面板，自己画一个标签页：要重写上游停靠已有的拖动、布局记忆、全屏，并且必然要改 `DockRegions.tsx`。

# 接受的 trade-off：

十二个上游文件要有接缝，按改动次数从高到低：

| 文件 | 改动 | 近 400 次提交改动次数 |
|---|---|---|
| `apps/renderer/src/i18n/locales/zh.ts`、`en.ts` | `forkExt.ideaGit` 段 | 各 104 |
| `apps/renderer/src/workbench/WorkbenchCanvas.tsx` | import 和挂载各一行 | 72 |
| `apps/desktop/src/main.ts` | 引导通道一处注册，处理函数里才动态加载模块 | 68 |
| `apps/renderer/src/vite-env.d.ts` | 桥的类型声明 | 41 |
| `apps/desktop/src/preload.ts` | import 桥契约，暴露冻结对象 | 21 |
| `apps/renderer/src/dock/model.ts` | 默认布局的 `hidden` 里加一项。改已有行 | 16 |
| `apps/renderer/src/dock/types.ts` | `PANEL_IDS` 加 `"idea-git"`。改已有行 | 15 |
| `apps/renderer/src/panels/registry.ts` | `WORKBENCH_PANELS` 加一行 | 9 |
| `scripts/check.mjs` | `arch` 步骤之后挂 `ci/arch-check.mjs` | 9 |
| `apps/renderer/src/dock/toolGroups.ts` | `workspace` 分组里加 `"idea-git"`。改已有行 | 6 |
| `apps/renderer/src/dock/windowTint.ts` | `PANEL_TINTS` 加一行 | 5 |

- 三处改已有行都是单行字面量，没有只插入的办法：`PANEL_IDS`、默认布局的 `hidden`、`workspace` 分组的面板数组。上游也改这几行时会冲突，保留双方内容即可。
- `main.ts` 的接缝里有一份通道名字面量（启动期不能 import 桥契约），它和 `idea-git-shared.ts` 里的 `IDEA_GIT_CHANNELS.request` 必须一致；这种不一致类型检查发现不了。
- IdeaGit 默认关闭，在默认布局里记为底部面板的隐藏面板。

# 什么情况下这个决策需要重新审视：

- 上游给停靠面板加了不用改这三行字面量的扩展方式。
- 同步上游时这些接缝的冲突频率高到不可接受。
