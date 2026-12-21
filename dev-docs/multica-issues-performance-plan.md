# Multica 工单面板性能优化开发计划

状态：已实施（2026-12-17），P1–P4 完成；3.4 长期项本期不做。待手测确认体感
范围：`multica-issues` Dock 面板的读模型加载、切换项目/状态、打开详情与写后刷新的延迟
不包含：链路 A 页面嵌入、认领 worker（链路 C2）、Renderer 直连 Multica HTTP、协议/Bridge/overlay 改动

## 1. 现状与实测

### 1.1 调用链

```
MulticaIssuesPanel.tsx (Renderer)
  → client.query / client.command (IPC)
  → Host facade → multica-service.ts
      → 读 <profile>/multica/settings.json + ~/.multica/config.json
      → multica-cli.ts: 每次 spawn 一个全新的 multica 可执行文件
          → Go CLI 自行连 Multica 服务端 HTTP
      → 等进程退出、解析 JSON
  → 返回 Renderer setState
```

所有读操作都是"一次查询 = 一个新 CLI 进程"，服务层与 Renderer 均无缓存、无并发合并、无进程取消。

### 1.2 本机单次 CLI 实测（2026-12-17，`--output json`，workspace `ff93eb52-…`）

| 调用 | 耗时 |
| --- | --- |
| `issue list --limit 50` | ~1960 ms |
| `issue comment list <id> --roots-only --summary --compact` | ~1300 ms |
| `squad list` | ~1200 ms |
| `project list` | ~204 ms |
| `workspace list` | ~193 ms |
| `agent list` | ~219 ms |
| `runtime list` | ~246 ms |
| `issue get <id>` | ~212 ms |
| `issue runs <id>` | ~269 ms |

`issue list` 与 `squad list`、`issue comment list` 是主要慢点；其余约 200ms 中还包括 Windows 进程创建、Go CLI 启动与重新建立连接。

### 1.3 当前交互时间线

首次打开面板：

```
loadOverview()（并行）
  ├─ multica.status.get      → 串行 2 个 CLI：version → user profile get
  ├─ multica.settings.get    → 本地文件
  └─ multica.workspaces.list → CLI ~200ms
      ↓ 全部完成才进入下一步
loadContext()（并行 4 个 CLI）
  ├─ project list ~200ms
  ├─ agent list   ~220ms
  ├─ squad list   ~1200ms   ← 最慢
  └─ member list
      ↓ 等 4 个全部完成
loadIssues() → issue list ~1960ms
```

合计约 3.5s+ 才出现列表；并且 [MulticaIssuesPanel.tsx](../apps/renderer/src/multica/MulticaIssuesPanel.tsx) 的列表 effect 依赖包含 `issues === undefined`，首次 `setIssues` 后该布尔值变化会再触发一次 `issue list`，即首次挂载实际发两遍列表查询（约多 2s 的加载态与结果替换）。

切换项目 / 状态：

- 触发新的 `multica.issues.list`，直接等 `issue list` ~2s；搜索为空时 debounce 为 0ms。
- 旧请求不会终止，只靠 generation 丢弃结果；快速连续切换会叠多个 CLI 进程。

打开任务详情：

- 并行 3 个 CLI：`issue get`（~0.2s）、`issues.comments.list`（~1.3s）、`issues.runs`（~0.27s）。
- 代码用 `Promise.all` 后一次性 `setIssue/setComments/setRuns`，因此 `issue get` 早已返回，详情仍被最慢的评论拖到 ~1.3s 才渲染；`runs` 对首屏详情非必需却也每次都查。

写操作后刷新：

- status/assign/metadata/label：service 内 `issue get`，随后面板再 `issue get` + `issues.comments.list` + `issues.list`，一次写入后最多 5 个 CLI 调用。
- comment.add：写 CLI 后，面板再 `issues.get` + `issues.comments.list` + `issues.list`。
- create：写 CLI 后 `issue get`，面板再 `issues.list` + `openIssue`（又 3 个 CLI）。

### 1.4 根因归纳

| # | 根因 | 影响 |
| --- | --- | --- |
| 1 | 每次查询新起 CLI 进程并重新走网络，无 Host 缓存 | 切回项目、重复打开详情、写后刷新全部重付 ~0.2–2s |
| 2 | 列表 effect 依赖 `issues === undefined` | 首次挂载重复 `issue list` 一次 |
| 3 | 详情三查询 `Promise.all` 后统一渲染 | 详情被 `comments` 1.3s 阻塞 |
| 4 | 首屏分段串行：status → context → issues，context 中 `squads` 1.2s | 首屏 3.5s+ |
| 5 | `runs` 随详情必查；`members/squads/agents` 在首屏必查 | 首屏多 3–4 个进程，`squads` 最慢 |
| 6 | 无并发合并、无取消、筛选无统一 debounce | 快速切换叠加进程，浪费 CPU 与网络 |
| 7 | 写后刷新重复调用同一批只读查询 | 提交后等待更长 |
| 8 | `status` 内 `version` 与 `user profile get` 串行 | 首屏额外串行一轮 CLI |

## 2. 优化目标（验收口径）

在真实 Host + 本机 CLI 环境下（数据量同当前 workspace）：

| 场景 | 现状 | 目标 |
| --- | --- | --- |
| 首次打开面板到列表出现 | 3.5s+（重复列表查询） | ≤ 1.5s（不阻塞等待 squads/members/status profile） |
| 首次打开到详情可读 | 1.3s+ | ≤ 0.4s（先渲染 `issue get`） |
| 切换项目 / 状态（首次） | ~2s | 保留上一次列表并显示加载态，≤ 2s 完成首次；同条件 30s 内重切 ≤ 50ms |
| 再次打开同一任务 | ~1.3s | ≤ 50ms（缓存命中） |
| 写操作后的刷新 | 4–5 个 CLI | 不再重复 `issue get`，列表/详情各至多 1 次查询 |
| 连续快速切换筛选 | 叠加多个进程 | 150–250ms debounce，90% 场景只发最后一次 |

不引入后台轮询，不改变预览 fixture 只读语义，不改 CLI 调用协议。

2026-12-21 修订：工单详情在存在执行中的运行且面板可见时轮询 `issue runs`，每 25 秒一次。间隔刚好超过 Host 的 20s 读缓存，所以每次读取都真正到达 CLI，多个窗口共用一次；运行结束、页面或面板隐藏即停。触发运行的写操作之后，另以 3 秒间隔至多看 5 次，等 daemon 领取。列表和其他表面仍然按需，不轮询。原因和改动见 `multica-project-link-claim-plan.md` 12.6。

## 3. 方案设计

分三层，由收益从高到低；三层互相独立可单独评审。

### 3.1 Layer 1：Host 读缓存与并发合并（主要收益）

位置：`apps/desktop/src/multica-service.ts`，职责仍留在 Host，Renderer 与契约不感知缓存。

设计：

1. **内存 TTL 缓存**
   - 新增内部类 `MulticaReadCache`（同文件或 `multica-cache.ts`），Map 存 `{ value, expiresAt }`，注入 `now()` 与可配置 TTL，便于测试。
   - key = 查询名 + 归一化后的参数（workspaceId/issueId/筛选条件；`metadata` 对象按键排序后序列化）。
   - 条目有界（建议 64 条）并做简单 LRU 淘汰；单条结果不深拷贝（Host 与 Renderer 之间本来就经过 IPC/序列化；同进程返回只读对象，实现内不再修改）。
   - 只缓存成功结果；错误立即抛出且不写入缓存。
   - 建议 TTL：
     | 数据 | TTL |
     | --- | --- |
     | `workspaces` / `projects` | 60s |
     | `agents` / `squads` / `members` / `runtimes` | 5min |
     | `issues.list`（按筛选 key） | 20s |
     | `issues.get`（按 issueId） | 20s |
     | `issues.comments.list`（按 issueId + threadId） | 20s |
     | `issues.runs` | 20s |
     | `status` | 30s（可单独开关） |
   - 配置文件读取（settings / `~/.multica/config.json`）在 service 内缓存，`setSettings` 后失效；文件读取本身开销小，属于顺带整理，不是主要收益。

2. **in-flight 合并**
   - 同一 key 已有进行中的 Promise 时复用，不重复 spawn；settle 后移除。
   - 覆盖首次挂载重复调用、双击、两个组件同时请求同一列表等。

3. **写后失效**
   - `execute` 成功（或 CLI 已明确返回结果）后：
     - `issue.create`：失效该 workspace 全部 `issues.list` key；写入新 issue 到详情缓存可选。
     - `issue.update` / `issue.status` / `issue.assign` / `issue.metadata.*` / `issue.label.*`：失效 `issues.get:<id>`、该 workspace 的 `issues.list:*`；`issue.assign` 不影响评论；无需失效 comments/runs（但 metadata 改动不影响列表筛选？列表含 metadata 字段，故失效列表）。
     - `issue.comment.add`：失效 `issues.comments.list:<issueId>:*`、`issues.get:<issueId>`。
     - `setSettings`：CLI 路径/workspace/appUrl 可能变化，清空全部缓存。
   - 失效按前缀匹配 key，简单可靠。

4. **强制刷新通道**
   - 契约读输入增加可选 `refresh?: boolean`（`issues.list`、`issues.get`、`issues.comments.list`、`issues.runs`；或统一放 `MulticaIssueListInput` 与各 get 输入）。`refresh: true` 跳过缓存读取但仍合并进行中的同 key 请求？为简单：跳过缓存、正常回写缓存、不复用旧 in-flight（或复用也可，差异很小；建议跳过旧结果直接发起新请求）。
   - 面板刷新按钮与"重新打开同一任务"的区别：打开任务默认走缓存；刷新按钮传 `refresh: true`。
   - 不新增独立 command；不改 CLI 协议。

5. **缓存写路径的返回**
   - `execute` 目前内部会在写后 `issue get` 刷新；保留，但把结果回写到详情缓存，并让 Renderer 不再重复 `issue get`。
   - `issue.comment.add` 可仍返回 comment 基本信息（当前只返回 message）；若不想多一次 `issue get`，可让 Renderer 只刷新 comments 与该 issue 详情缓存；建议 comment.add 后 service 不额外 `issue get`，由面板触发一次 `issues.get`（命中缓存？已失效则一次 CLI）。或者 service 直接 `issue get` 并返回 issue，二者取一，计划取"service 返回刷新后的 issue"，统一所有写操作。

### 3.2 Layer 2：Renderer 交互与加载编排

位置：`apps/renderer/src/multica/MulticaIssuesPanel.tsx`。

1. **消除重复列表请求**
   - 移除列表 effect 的 `issues === undefined` 依赖；用 ref 判断是否保留旧结果，或 `loadIssues` 内自行读取当前状态。
   - 依赖收敛为 `[visible, preview, status, workspaceId, projectId, statusFilter, search]`。

2. **统一 debounce 与加载态**
   - 项目、状态、搜索任何变化统一 200ms debounce（不再只在搜索非空时 300ms、搜索为空时 0ms）。
   - 保留旧结果并显示"正在更新"，首次无数据才显示全屏 loading。
   - 用 generation 丢弃过期结果（已有）；可选：Host in-flight 合并已能减少重复进程，Renderer 不再自行发取消。

3. **首屏拆分**
   - `loadOverview`：只等 `settings`、`workspaces`、`status` 三者；不再等 context。`loadContext` 拆为：
     - 先取 `projects`（列表筛选需要）。
     - `agents` / `members` / `squads` 延迟到首次展开指派下拉时加载（或首屏完成后空闲时预取）；加载失败不阻塞列表。
   - 列表在 workspace 确定后立即请求，不等 status 的 user profile。
   - `status` 在 Host 内将 `version` 与 `user profile get` 改为并行；面板头部先显示 workspace/version，profile 回来再补用户名。

4. **详情两段加载**
   - 点击 issue：立即 `issues.get` 并 `setIssue` + 显示详情骨架；评论与执行记录不阻塞。
   - `comments`：详情渲染后异步加载（或当右侧详情挂载后同一 tick 发起，不参与 `Promise.all`）。
   - `runs`：默认不查；打开"执行记录"折叠区/点击加载时查一次。
   - 切换 issue 时若存在缓存由 Host 直接返回；若没有，旧详情不清空可加淡化/骨架，避免闪空。

5. **写后刷新最小化**
   - `execute` 结果已带刷新后的 `issue`：面板直接 `setIssue`，不再调用 `issues.get`。
   - 写操作后只刷新受影响的查询：列表（若 status/assign/metadata/create 影响列表项）、评论（仅 comment.add 时）。
   - 创建成功后不再额外 `openIssue` 三查询：直接用返回的 issue 展示详情，评论/执行记录按需加载（新 issue 可视为空）。
   - 与 3.1 的缓存失效配合：例如 `issues.list` 失效后，面板刷新会真正发起一次 CLI，随后回写缓存。

6. **设置保存**
   - 保存后清 Host 缓存（service 侧已做）；面板若 workspace 改变则重新加载 context + list；CLI 路径变化后 `status` 重新查询（refresh）。

7. **工作区切换（补充）**
   - 工作区下拉改为选中即写入 `multica.settings.set`（不再等"保存设置"），失败回滚到原工作区。
   - 切换时清空选中 issue/评论/执行记录与项目筛选，避免短暂显示上一个工作区的数据。
   - Host 的 `setSettings` 不再无条件清空缓存：只有 `cliPath` 变化才全清；仅 `workspaceId`/`appUrl` 变化只失效 `status`，按工作区 keyed 的 projects/issues/详情缓存保留。`agents/squads/members/runtimes` 查询新增可选 `workspaceId`，按工作区缓存并随切换传入。
   - 首屏列表出现后 600ms 空闲时，顺序预热其他工作区的 `projects.list` 与默认 `issues.list`（limit 50），切换到已预热工作区走缓存近乎即时；预热失败不提示，切换时正常重试。

### 3.3 Layer 3：Host 服务与 CLI 调用小优化

1. `status()`：`version` 与 `user profile get` 并行；失败互不阻塞，仍返回已解析的部分事实。
2. `execute` 写操作统一返回刷新后的 issue（见 3.1.5），减少面板二次查询。
3. `context()` 的文件读取结果做短缓存（settings 已有内存缓存；`readMulticaLocalConfig` 可在 service 内缓存 30s，`setSettings` 失效）。
4. 保持只读命令超时 20s、写 60s；不因为缓存缩短或改变超时语义。
5. 本期不引入 CLI 常驻进程或直连 HTTP；CLI 仍是唯一出口。长期方向见 3.4。

### 3.4 Layer 4：长期方向——消除每次 CLI 冷启动（本期不做，需单独决策）

Layer 1 的 Host 结果缓存解决"同一读结果重复付冷启动"，但首次查询、缓存过期、不同筛选组合仍需起新 `multica` 进程。当前每次调用固定成本包括：进程创建、Go 二进制启动、读取配置、重新建立 TLS 连接；`issue list` 另加服务端 ~1.7s。长期若要继续压缩，只有下列几条路，均有明确代价：

| 方案 | 做法 | 收益 | 代价 / 阻塞 |
| --- | --- | --- | --- |
| A. CLI 增加批量/常驻读模式 | 向上游 Multica CLI 提需求：一次进程处理多条只读命令，或提供本地只读 socket | 保留 CLI 唯一出口与凭据边界，消掉进程/TLS 冷启动 | 依赖外部 CLI 版本；现有 CLI 没有 batch/daemon 读子命令 |
| B. Host 直连 Multica HTTP | Host 直接读 `~/.multica/config.json` 的 token，复用连接池调服务端 API | 彻底消掉 CLI 进程；可分页/并发/长连接 | 破坏当前"token 只留在 CLI 配置、Host 只调 CLI"的边界；服务端 API 无版本契约，字段/鉴权变化风险高；需重新实现错误映射与 401 处理；属于设计变更而非纯优化 |
| C. Host 内常驻 CLI 适配进程 | 写一个本地长驻包装进程，内部缓存结果并批量调用 CLI | 可做 stale-while-revalidate、后台刷新、事件推送 | 仍无法避免底层每次 HTTP 的新 CLI 进程（CLI 无长连接模式），多一层进程与生命周期管理，收益主要是实现 A/B 的过渡 |
| D. Stale-while-revalidate + 增量失效 | 缓存过期时先返回旧值并后台刷新，完成后推送变更事件给 Renderer | 感知延迟接近 0，且仍可收敛外部修改 | 需要新契约字段/事件（或在面板加订阅），增加一致性解释成本；本期不做 |
| E. 降低单次 payload / 分页 | `issue list` 默认 limit 降到 20–30，滚动加载；详情字段裁剪 | 服务端耗时可能下降 | 取决于服务端是否按 limit 优化；需实测；会改变列表交互 |

结论与建议：

- 本期（P1–P4）已把收益最大的部分——Host 结果缓存、in-flight 合并、写后失效、详情/首屏编排——列入实施；它不是"砍掉"，而是从"长期"提升为第一优先。
- 真正的"消除冷启动"需要方案 A 或 B，属于外部依赖或凭据/设计边界变更，不在本次优化范围。建议先从 A 与上游沟通；若上游短期不做，再单独立项评审 B（含 token 读取范围、API 版本策略、失败回退 CLI）。
- 方案 D 可作为 Layer 1 之后的增量：等缓存命中率与 TTL 手测数据出来后再决定是否需要推送式刷新，避免过早增加事件通道。

## 4. 契约与落点

| 文件 | 改动 |
| --- | --- |
| `apps/desktop/src/multica-service.ts`（及可选 `multica-cache.ts`） | 读缓存、in-flight 合并、写后失效、`refresh` 跳过、settings 失效、status 并行、execute 返回刷新 issue |
| `apps/desktop/src/multica-app-url.ts` | 如需 service 内缓存配置，暴露可注入读函数（当前已支持 `readText`），不改行为 |
| `packages/client-contract/src/multica.ts` | 读输入增加可选 `refresh?: boolean`（如采用） |
| `packages/host-client-api/src/services.ts` | `HostMulticaService` 签名若读输入类型变化则同步（通常无需） |
| `apps/renderer/src/multica/MulticaIssuesPanel.tsx` | effect 依赖修正、统一 debounce、首屏拆分、详情两段加载、runs 懒加载、写后最小刷新、刷新按钮传 `refresh` |
| `apps/desktop/test/multica-service.test.ts` / 新增缓存测试 | TTL、命中免 spawn、in-flight 合并、写后失效、refresh 绕过、错误不缓存 |
| `apps/renderer/src/multica/MulticaIssuesPanel.test.tsx` | 挂载只发一次列表、详情 issue.get 先渲染、runs 懒加载、写后不再 issue.get |
| `doc/feature-index.md`（可选） | 如新增 `multica-cache.ts`，在 Multica 工单面板条目补充 |

不修改：Studio Bridge、overlay、接缝补丁、Runtime 协议、`multica` CLI 本身。

## 5. 生命周期与边界

- **预览模式**：仍走 `preview/multicaPreview.ts` 本地 fixture，不经过 Host 缓存；写操作继续禁用并提示只读。
- **多窗口 / 远程 Host**：缓存属于 Host 进程，多窗口共享；远端 Host 同样执行本服务，行为一致。
- **外部修改**：用户直接在 Multica Web 或其他机器改数据时，列表/详情最多陈旧 TTL（20–60s）；点击面板刷新按钮（`refresh: true`）立即绕过。
- **写失败**：CLI 失败或超时不清缓存（没有可靠的新状态）；超时写操作已提示"结果未知，先确认再重试"，缓存保持原值或由用户刷新。
- **Host 关闭**：缓存随 service 实例释放，不落盘，无持久化迁移。
- **缓存容量**：有界 LRU，避免长期运行内存增长；列表 50 条 × 64 条上限需在实现时评估，必要时降到 32 条。
- **i18n**：新增加载/刷新文案同时提供中英文，沿用面板现有 `copy(cn, en)` 与 `resolvedLanguage` 模式；不新增测试字典键（如无共享字典变更）。
- **测试尺度**：只测真实行为（避免重复 spawn、写后失效、详情先渲染、懒加载），不为内部缓存结构写快照测试。

## 6. 风险与取舍

| 风险 | 说明 | 缓解 |
| --- | --- | --- |
| 缓存陈旧 | 外部改动不立即可见 | TTL（列表/详情 20s）+ 写后失效 + 手动 `refresh` |
| 契约变更 | 读输入新增 `refresh?` 需要更新 fixture/testkit | 可选字段，旧调用不变；同步 `packages/testkit/src/fixtures.ts` 输入（无需填） |
| 内存增长 | 列表结果较大 | 有界 LRU + TTL；必要时只缓存最近 10 个列表 key |
| 写后失效过宽 | 一次写清空大量列表缓存 | 按 workspace/issue 前缀精确失效；列表 key 数量本身有限 |
| 旧 Host 不支持 `refresh` | 旧 Host 忽略字段；该字段只是忽略缓存，不引发错误 | 无兼容负担；纯 Studio 自有契约 |
| 首次切项目仍慢 | 第一次必须等 `issue list` ~2s | 上限就是 CLI；后续切换/刷新由缓存与合并改善 |
| 并发不取消 | 真正不同的筛选仍可能并发多个 CLI | debounce 已削减；缓存/in-flight 合并相同请求；后续可评估取消（非本期） |

## 7. 工作分解与估时

| 阶段 | 内容 | 估时 |
| --- | --- | --- |
| P1 | Host 读缓存 + in-flight 合并 + 写后失效 + `refresh` 字段（含测试） | 0.5–1 天 |
| P2 | Renderer effect 依赖修正、统一 debounce、写后最小刷新 | 0.5 天 |
| P3 | 首屏拆分（context 懒加载、status 并行、列表不等 status） | 0.5 天 |
| P4 | 详情两段加载 + runs 懒加载 + 缓存刷新按钮接入 | 0.5 天 |
| P5 | 实测对比、回归、文档更新 | 0.5 天 |

P1 与 P2/P3 可并行；P1 先合入即可覆盖大部分体感。

## 8. 待确认问题（默认值）

| # | 问题 | 默认 | 依据 |
| --- | --- | --- | --- |
| 1 | 缓存 TTL 取值 | 列表/详情/评论/runs 20s；workspaces/projects 60s；agents/squads/members/runtimes 5min；status 30s | 平衡体感与外部改动陈旧窗口 |
| 2 | 读输入是否加 `refresh?: boolean` | 加，面板刷新按钮传 true | 否则手动刷新无法绕过 TTL，只剩重启/等待 |
| 3 | 刷新按钮行为 | 强制绕过缓存并回写缓存；同时刷新详情与评论 | 用户显式操作应见最新数据 |
| 4 | `runs` 加载时机 | 打开"执行记录"区时才查 | 多数打开详情场景不需要 |
| 5 | `members`/`squads`/`agents` 加载时机 | 首次打开指派下拉（或首屏完成后的空闲预取） | `squad list` 1.2s，不应阻塞首屏 |
| 6 | 详情首次渲染是否保留旧详情 | 保留旧内容 + 加载指示，不闪空；加载失败显示错误条 | 避免切换抖动 |
| 7 | 写后列表是否失效全部筛选缓存 | 是（该 workspace 前缀全部失效） | CLI 写后不知道具体影响哪些筛选；筛选组合有限 |
| 8 | 是否引入请求取消 | 本期不做 | 涉及 CLI 进程终止与契约，先靠 debounce + 合并 |
| 9 | 是否缓存 `status` | 30s，设置保存后失效 | status 两个 CLI 串行，缓存收益明确 |

## 9. 验证计划

1. **Host 单测**（`apps/desktop/test/multica-service.test.ts` 或新增）
   - 同参数二次查询只调用 CLI 一次（fake runner 计数）。
   - 并发同 key 查询共享一次 CLI 调用。
   - `refresh: true` 触发新 CLI 调用并更新缓存。
   - 写操作后对应读查询重新调用 CLI；未失效的查询仍命中。
   - 错误结果不缓存。
   - TTL 过期后重新调用（注入 fake now）。
   - `setSettings` 清空缓存。
2. **Renderer 单测**（`MulticaIssuesPanel.test.tsx`）
   - 首次挂载 `multica.issues.list` 只调用一次。
   - 详情：`issues.get` 返回后详情标题立即出现，comments/runs 晚到不阻塞。
   - `issues.runs` 初始不调用，展开执行记录后调用。
   - 写操作（如状态选择）后不再额外调用 `multica.issues.get`。
   - 预览模式仍不调用 Host、写按钮禁用、zh→en→zh 保持选中。
3. **真实 CLI 手测**
   - 按第 2 节场景记录前后耗时（打开面板、切项目、切状态、开详情、二次开同一任务、写状态后刷新）。
   - 确认写后返回 Multica Web 数据一致；手动刷新能拿到外部直接修改的数据。
4. **门禁**
   - `npm run check -- --fast`
   - `npm run check -- --only desktop`
   - `npm run check -- --only renderer`（或对应目标 vitest + 构建）
