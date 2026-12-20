# 决策：对话小地图换皮不重写上游组件，同名包一层，外观靠限定作用域的样式覆盖

# 背景（引用的约束）：

- 用户在 2026-12-20 选定小地图改版的 A 档（原型 `tmp/minimap-tiers-prototype.html` 的 A 面板，只换皮）：轨道透明，圆点改成左对齐的灰色短横线，去掉参考线，视口指示改成细线，悬停卡改成「标题 + 摘要」。视口指示、底部工具、筛选菜单都保留。
- 用户要求：这次改动触及上游组件，必须留下记录或做小设计，降低以后与上游冲突的概率，并降低解决冲突的难度。
- 同一天先做过 C 档（fork 重写一个密排的大纲轨）和 B 档（换皮并去掉视口灰块与工具），用户都要求整体撤销，两个分支已删除，`main` 没有被改过。
- fork 接缝约定（`doc/fork-seams.md`）：fork 自有代码放新文件；上游文件只插入，不改已有行；每处接缝带 `[fork-seam]` 并登记。
- 小地图 `conversation/ConversationMinimap.tsx` 在流式热路径上，上游为它修过三次性能问题（`4219c648`、`baa43af5`、`3e4eaf9e`）。
- 近 400 次提交的改动次数（`git log --oneline -400 -- <文件> | wc -l`）：`styles/workbench.css` 102，`conversation/ConversationPane.tsx` 44，`conversation/ConversationMinimap.tsx` 21，`layout/useReadingColumn.ts` 7。

# 被放弃的选项及原因：

- 原地改上游的 `ConversationMinimap.tsx` 和 `workbench.css`：两个都是上游文件，上游每修一次小地图就冲突一次；`workbench.css` 是 102 次改动的热文件。
- 重写一个 fork 组件替换上游小地图（已撤销的 C 档做法）：测量、折叠、锚点、跳转全要在 fork 里再写一遍，上游以后的修复继承不到；做 C 时实测出 4 个问题，都是重写带来的。
- 只用样式盖住上游小地图、另挂一套 fork 圆点：上游圆点是对旧外观定位的，再画一套就得知道它的内部位置，等于还是要重写。
- 作用域用「给对话区加一个 data 属性」或「并排挂一个滑块」来标记：前者要 fork 去改上游元素的属性，后者只适用于要加滑块的 B 档。A 档不删不加，用一个不显示的标记节点 `.ms-scope`，纯新增，卸载即消失。
- 把回退做成设置页开关：要在上游的 `LocalSettings.tsx` 再开一处接缝。改用 `localStorage` 的 `omp.fork.minimapSkin`。

# 接受的 trade-off：

- `ConversationPane.tsx` 的 import 是唯一改动的上游行，没有只插入的办法。fork 模块导出同名 `ConversationMinimap`，props 类型取自上游组件；上游增删 props 时类型检查会报出来。
- 皮肤依赖上游小地图的类名和结构（`.mm-mark` 及类型类名、`.mm-rail`、`.minimap-track`、`.mm-viewport`、`.minimap-tools`、`.mm-preview`、`data-mark-id`）。上游改名时类型检查不报错，皮肤会退回上游外观。接缝守护测试守不了这种失效，要靠同步上游后在真实页面看一眼。
- 参考线和上游的悬停卡仍在 DOM 里，只是 `display: none`；上游仍然会给它的悬停卡定位。代价是几次样式写入，换来上游代码一行不改。
- 视口细线只有 3px 宽，靠伪元素把命中区撑到 15px。圆点最宽 24px，细线贴右缘，两者在 36px 的轨道里刚好不重叠；改宽度时要保持这条。
- 圆点间距小于 24px 时命中区互相重叠、下面一个胜出，这是上游原有的行为，换皮没有动它。

# 什么情况下这个决策需要重新审视：

- 上游给小地图提供了主题或外观的扩展点（比如一组 CSS 变量或修饰类）：皮肤改成用那个扩展点，不再覆盖类名。
- 上游做出同款外观：删掉 `conversation/minimapSkin/`、`forkExt.minimapSkin` 段和这一行 import，本决策标为已被上游取代。
- 同步上游时皮肤经常因为上游改类名而失效：把类名依赖收进一个选择器常量，或者改做成 fork 组件。
