# 对话小地图换皮（原型 A 档，只换皮）设计与验证

状态：已实施（2026-12-20，分支 `minimap-reskin`）。决策见 `adrs/009-conversation-minimap-skin.md`，接缝与依赖登记在 `doc/fork-seams.md` 的「对话小地图换皮」一节。读者是 fork 维护者和后续改这块的 agent。

## 1. 目标

把对话左侧的小地图换成图2 的样子（原型 `tmp/minimap-tiers-prototype.html` 的 A 档），只换皮，不删任何功能：

- 轨道透明，没有面板底色、右边框和竖向参考线。
- 圆点改成左对齐的灰色短横线，只有错误保留红色。
- 视口指示保留，从覆盖整个轨道的灰块改成贴轨道右缘的细线，仍然可拖、仍可用键盘滚动。
- 底部工具保留（筛选、回到最新），改成不显眼的样式。
- 悬停卡是「标题 + 摘要」，不带 `#01 · 类型` 前缀。

圆点的映射、测量、折叠、点击跳转、滚轮转发都不变，仍是上游的。

同一天做过 C 档（fork 重写的密排大纲轨）和 B 档（换皮并去掉视口灰块与工具），用户都要求整体撤销。A 档不重写：上游组件原样渲染，fork 只加一层皮。

## 2. 约束

- fork 接缝约定见 `doc/fork-seams.md`：fork 自有代码放新文件，上游文件只插入，每处接缝带 `[fork-seam]` 并登记。
- 小地图在流式热路径上，上游为它修过三次性能问题（`4219c648`、`baa43af5`、`3e4eaf9e`）。换皮不碰这条路径。
- 动效时长和曲线只用 token；新文案中英同交；预览与真实两套数据走同一组件。

## 3. 设计

```
ConversationPane.tsx（只改一行 import）
  └─ minimapSkin/ConversationMinimapSkin.tsx   导出同名 ConversationMinimap
       ├─ <span class="ms-scope" />            不显示的标记节点，只给样式表当作用域
       ├─ <UpstreamMinimap {...props} />       上游组件，原样渲染
       └─ <MinimapHoverCard>                   悬停卡
minimapSkin/minimapSkin.css                    皮肤与卡片的样式
```

### 3.1 皮肤：限定作用域的样式覆盖

上游 DOM 一个节点都不改。覆盖规则全部以 `:root .convo-wrap:has(> .ms-scope)` 开头：

- 作用域：标记节点不在时（回退开关关闭），这些规则一条都不命中，回到上游原样。
- 优先级：比上游的 `.mm-mark.user`、`.mm-mark.active` 和 `background.css` 的 `:root[data-backdrop="on"] .minimap` 都高，不依赖样式表的加载顺序。
- 轨道：背景和右边框透明。参考线 `.mm-rail` 不画。
- 圆点：2px 高、左缘 6px 的横线，默认 12px 宽，用户消息和压缩分隔 20px，错误 20px 红色，悬停和当前项 24px。
- 视口指示：`.mm-viewport` 的位置和高度仍由上游内联写入，fork 只把画法改成贴右缘的 3px 细线；淡色的全程线画在 `.minimap-track::before` 上，下端到上游给底部工具预留的 52px 为止。细线的命中区用伪元素撑到 15px。
- 底部工具：位置和按钮不变，平时无边框无底色，悬停才浮出来。
- 圆点最宽 24px（右缘 30px），细线从 31px 起，两者在轨道里不重叠。

### 3.2 悬停卡

- 在上游小地图的根节点上监听 `mouseover` / `mouseout` / `focusin` / `focusout` / `keydown`，不改上游的 JSX。上游自己的悬停卡仍会挂出来，由样式表隐藏。
- 文字取上游导出的 `deriveMinimapMarks`：多行时第一行当标题、其余当摘要；只有一行时整段当摘要，免得同一句出现两遍。
- 圆点清单只在悬停时才向上游要，平时不跟着流式再算一遍。
- 离开圆点 250ms 后收起，期间可以移进卡片；Esc 收起。

### 3.3 回退开关

`localStorage` 的 `omp.fork.minimapSkin` 设为 `off`：只有上游组件，与换皮之前完全相同。

## 4. 接缝与上游文件

| 上游文件 | 改动 |
|---|---|
| `apps/renderer/src/conversation/ConversationPane.tsx` | 改 1 行 import，带 `[fork-seam]` 标记 |
| `apps/renderer/src/i18n/locales/zh.ts`、`en.ts` | 在 fork 自有的 `forkExt` 段开头各插入 4 行 |
| `doc/feature-index.md` | 在小地图那行后面插入 1 行 |

上游的 `ConversationMinimap.tsx`、`styles/workbench.css`、`layout/useReadingColumn.ts` 不改。fork 文件全在 `apps/renderer/src/conversation/minimapSkin/`。

## 5. 验证记录（2026-12-20）

**命令。** `node scripts/check.mjs --only renderer`、`--only arch`、`npm run check:motion`、`apps/renderer` 下 `npx tsc -b` 全部通过。`apps/renderer` 下 `npx vitest run src/conversation src/App.dockRegion.test.tsx src/App.contextStrip.test.tsx src/workbench src/layout src/i18n src/conversationWorkspace` 共 101 个文件 1026 例通过，其中 `src/conversation/minimapSkin` 是 2 个文件 14 例。

**真实页面。** 在 Vite dev server 的 `preview-app-harness.html` 里用 Chrome 驱动：

- 计算样式：轨道背景和右边框透明；参考线不画；圆点是 2px 高的左对齐横线（12 / 20 / 24px 宽），用户消息和当前项更深，其余类型灰阶；视口条是贴右缘的 3px 细线，位置和高度仍由上游写入；底部两个按钮无边框无底色。
- 辅助技术树里视口条（`scrollbar`）、筛选按钮、回到最新按钮都在，Tab 停靠点是一个圆点加视口条，与上游一致。
- 真实指针：拖动视口细线把 `scrollTop` 从 565 拖到 3873；细线正中和它右侧 5px 都命中视口条；点筛选打开菜单，「仅显示错误与关键节点」生效，再切回全部；点回到最新滚到底；点圆点跳转；悬停圆点出 fork 卡片（无回合序号），上游卡片被隐藏。
- 回退开关设为 `off`：标记节点不在，轨道底色、参考线、全宽灰块、白色工具按钮、8px 圆点都回到上游原样。
- 窄列（对话区 632px）：上游隐藏小地图，原生滚动条回来。
- 深色主题、玻璃背景（`data-backdrop="on"`）下轨道仍透明，颜色都来自 token。
- 语言：`?lang=en` 下卡片是英文；同一已挂载页面 `zh → en → zh` 由单测覆盖。预览模式下卡片带「演示」，`marks=off` 时不带（单测覆盖）。
- 控制台无报错。

**没有验证的。** 真实 Electron 窗口里的手感、macOS 与 Linux。没有另跑性能门禁：换皮不在测量路径上，新增的只有悬停时的监听。

## 6. 留意的点

- 圆点间距小于 24px 时命中区互相重叠、下面一个胜出。这是上游原有的行为，换皮没有动。
- 当前块高亮偶尔为空（比如滚到顶部附近）。这是上游的行为：它按全部圆点算最近的那个，被折叠掉的圆点没有节点可高亮。回退开关关掉后同样如此。
