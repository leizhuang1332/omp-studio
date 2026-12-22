# Multica 集成设计

状态：链路 A 与链路 B（status / 读模型 / 写操作 / 设置 / Dock 面板）已实现；链路 C2 认领 worker 未实现
日期：2026-12-15（实现记录 2026-12-17）
范围：链路 A（页面嵌入）、链路 B（omp-studio 控制 Multica）、链路 C2（omp-studio 认领 Multica 任务）

CLI 实测与本文早期假设的差异：`issue list` 不支持 `search` / `sort` / `direction`（搜索走 `issue search`）；`workspace list` 不返回角色；`issue get` 不返回子任务与订阅者。实现按 CLI 实际输出取值，缺字段保持可选或空，不猜默认值。`claim.*` 未进入契约，等认领 worker 一起落地。

## 1. 目标

1. 在 OMP Studio 内查看和编辑 Multica 服务页面。
2. 用本机 `multica` CLI 让 OMP Studio 读写 Multica 的 workspace、project、issue、comment、metadata 等。
3. 让 Multica 的任务可以由 OMP Studio 认领并在本机会话中执行，执行结果回写到 issue。

不在本次范围：

- 让 Multica 直接启动 OMP Studio 桌面进程。
- 在 Renderer 内直连 Multica 私有 HTTP API。
- 自建 Multica 服务端或修改 Multica 后端。

## 2. 已确认的事实基线

- 本机 CLI：`multica release-3071f668`，配置位于 `~/.multica/config.json`，已登录账号、workspace `ff93eb52-cabe-4ce8-b240-b156e5c8f1e8`。
- 服务端：`https://multica-backend-inner.yunlu-tech.cn`，Web 端 `https://multica-inner.yunlu-tech.cn`。
- Web 端响应头含 `X-Frame-Options: SAMEORIGIN`，因此 iframe 方案不可行；`WebContentsView` 不受该限制。
- Web 登录方式包含邮箱、Feishu、GitHub、Google；Feishu 在嵌入式浏览器中的登录回跳已由用户实测可行。
- Multica daemon 已把 `omp` 识别为 provider，并注册 `provider=omp` 的 runtime。Multica 原生执行 OMP 时不经过 OMP Studio 窗口。
- 本机 CLI 的 `issue`、`agent`、`project`、`runtime`、`comment`、`metadata` 等命令均支持 `--output json`，没有 watch/stream 子命令。
- OMP Studio 已有托管浏览器（`WebContentsView`）、持久浏览空间、全局 Dock 面板注册、Host 进程执行器（`gh` 集成）和后台会话启动先例。

## 3. 总体架构

三条链路共用两个边界：

- **进程边界**：所有 Multica 交互都通过 `multica` CLI 子进程，位于 Electron Main 进程（`apps/desktop`）。Renderer 只发语义 query/command。
- **凭据边界**：CLI token 始终留在 `~/.multica/config.json`，不进入 Renderer、不写入日志、不拼进 URL。

```
Renderer
  ├─ Multica 页面面板 ── managed browser (WebContentsView) ── Multica Web
  └─ Multica 工单面板 ── client-contract query/command
                              │
                        Host facade (host-client-api)
                              │
                    apps/desktop/src/multica-service.ts
                              │  spawn argv, 无 shell
                        multica CLI ── Multica Server

认领 Worker (apps/desktop/src/multica-claim-worker.ts)
  ├─ MulticaCli（同上）
  └─ DesktopRuntimeSessionPort.openContextSession
        └─ controller.invoke(core.prompt / core.steer / core.abort)
```

## 4. 链路 A：页面嵌入

### 4.1 形态

新增左侧导航「工作台」组的全局页面 `multica`，与「工作台 · 对话」「工作台 · 无限画布」并列；页面内容复用 `ManagedBrowserPane` 与托管浏览器，不新写 webview。

- 路由：`Route = "multica"`，从 `NavRail` 的 workbench 组进入，打开后占据页头以下的整个内容区。
- 浏览器会话 ID：固定常量 `MULTICA_BROWSER_SESSION = "multica"`。托管浏览器的 store 以 `sessionId` 为键，任意字符串均可；该 ID 不代表 Runtime 会话。
- 浏览空间：固定 ID `multica`，名称 `Multica`，与聊天网页隔离 Cookie 和站点存储。首次打开时确保存在。
- URL：`multica.appUrl.get` 依次读取 `MULTICA_APP_URL`、`~/.multica/config.json` 的 `app_url`、`~/.multica/desktop.json` 的 `appUrl`；都没有时页面显示说明，不猜测地址。
- 页面首次挂载时，如果该 session 没有页面，打开解析出的 URL；已有页面则直接显示，保留登录态、滚动位置和导航状态。
- 页面提供刷新、地址栏、在系统浏览器打开；现有工具栏能力直接复用。

### 4.2 需要新增的托管浏览器动作

`packages/studio-protocol/src/contracts/managed-browser.ts` 的命令联合增加：

```ts
| { action: "space-ensure"; spaceId: string; name: string }
```

`apps/desktop/src/managed-browser-store.ts` 增加幂等的 `ensureSpace(spaceId, name)`：同 ID 已存在则不重复创建，名称不同则以本次为准。`apps/desktop/src/managed-browser.ts` 的命令分支调用它。

不新增第二套浏览器开关，也不改变现有 `space-create`。

### 4.3 登录

- 登录发生在嵌入式页面内，Cookie 写入 `multica` 空间，跨重启保留。
- 不把 CLI token 注入页面，不尝试免登录。
- Feishu/GitHub 的 OAuth 窗口走现有 `setWindowOpenHandler` 的 https 放行；若某提供商在 Electron 中无法回跳，面板显示“在系统浏览器登录”的说明，并允许把地址交给系统浏览器，但该路径不共享 Cookie，因此作为降级而不是主路径。

### 4.4 预览模式

预览开时渲染本地静态演示页（`MulticaPagePreview`），不访问网络、不创建浏览页面，带「演示」标记；`marks === false` 时不显示标记。预览关时只使用真实托管页面，没有页面就显示空态。页面标题、空态、错误文案按中英文提供。

### 4.5 桌面本地桥接

Multica 网页端只在检测到 `window.desktopAPI.pickDirectory` 时启用桌面功能，并通过 `window.daemonAPI.getStatus` / `onStatusChange` 识别本机 daemon。OMP Studio 只给 `sessionId = "multica"` 且 `spaceId = "multica"` 的托管页面注入专用 preload（`apps/desktop/src/multica-bridge-preload.ts`，由 `scripts/preload-bundle.mjs` 生成 `dist/multica-bridge-preload.cjs`），其他页面仍无 preload。

暴露的方法只有四个，均经固定 IPC channel 交给 Main：

- `desktopAPI.pickDirectory`：系统目录选择框。
- `desktopAPI.validateLocalDirectory`：绝对路径、目录、可读可写校验，返回码与 Multica Desktop 一致。
- `daemonAPI.getStatus` / `onStatusChange`：读取本机 `~/.multica/daemon.port` 对应 daemon 的 `http://127.0.0.1:<port>/health`，映射 `daemon_id` / `device_name`；preload 每 5 秒轮询一次，仅在订阅存在时运行。

Main 只接受属于 Multica 页面且发送帧 origin 等于当前配置的 Multica app origin（设置覆盖 → 环境变量 → `config.json` → `desktop.json`）的调用。不暴露 `ipcRenderer`、文件系统或 OMP 主桥；不改变登录方式（仍为网页 Cookie），不复制 Desktop 的 daemon 管理、更新器或 token 同步。

### 4.6 失败与边界

- URL 不是 http/https：面板拒绝打开并提示设置。
- 页面加载失败、崩溃：沿用托管浏览器现有错误页与重载。
- 关闭面板只隐藏工具，不销毁页面；完整退出应用后页面位置、URL、空间保留，符合 `docs/browser.md` 的现有语义。
- 面板不自动把控制权交给 Agent；用户在现有工具栏显式切换。
- 本地目录、daemon 识别依赖 Multica 网页端的 `desktopAPI` / `daemonAPI` 契约；网页端改名或改变返回值时需同步调整 preload 与 Main 桥接层。

## 5. 链路 B：OMP Studio 控制 Multica

### 5.1 分层落点

| 层 | 文件 | 职责 |
|---|---|---|
| 凭据与进程 | 新增 `apps/desktop/src/multica-cli.ts` | 解析可执行文件、拼 argv、执行、JSON 解析、错误映射、脱敏 |
| Host 服务 | 新增 `apps/desktop/src/multica-service.ts` | 读模型、写操作、设置持久化、认领 worker 组装 |
| 契约 | 新增 `packages/client-contract/src/multica.ts`，并在 `operations.ts` 注册 | query/command 输入输出类型 |
| 服务端口 | `packages/host-client-api/src/services.ts` 新增 `HostMulticaService` | facade 依赖的接口 |
| facade | 新增 `packages/host-client-api/src/facade/multica.ts`，在 `facade.ts` 的 domain 列表注册 | query/command 分发 |
| 组装 | `apps/desktop/src/host-factory.ts` | 创建服务并注入 facade |
| UI | 新增 `apps/renderer/src/multica/*` | 工单面板、设置、认领入口 |
| 预览 | 新增 `apps/renderer/src/preview/multicaPreview.ts` | 演示 fixture |

不修改 Studio Bridge、不修改 overlay。Multica 是 Host 自有服务，和 `gh` 集成同级。

### 5.2 CLI 执行器

- 可执行文件解析顺序：设置 `multica.cliPath` → 环境变量 `MULTICA_CLI_PATH` → PATH 上的 `multica`。
- 只使用 `spawn(command, argv)`，不经过 shell。所有正文通过文件传入。
- 统一附加 `--output json`；需要指定 workspace 时附 `--workspace-id`。
- 工作目录：固定为 Host 私有目录 `<profile>/multica/work/`，用于 `--content-file` / `--description-file`。这样不会把临时文件写进用户工作区，也满足 CLI 只接受当前目录内文件的限制。正文文件在命令结束后删除。
- 错误映射：
  - 可执行文件缺失（ENOENT）→ `CAPABILITY_UNAVAILABLE`，文案提示安装或设置路径。
  - 非零退出码 → `INVALID_ARGUMENT`，消息取 stderr 最后一小段，并脱敏。
  - 401 / `invalid token` → `CAPABILITY_UNAVAILABLE`，文案提示在终端执行 `multica login`。
  - JSON 解析失败 → `INTERNAL_ERROR`，保留 4 KiB 输出尾部。
  - 超时 → `OUTCOME_UNKNOWN`，写操作不自动重试。
- 超时：读 20 秒，写 60 秒，附件上传 120 秒。
- 脱敏：在现有 `safeTail` 规则上增加 `mul_[A-Za-z0-9]+`，防止 token 进入错误消息。
- `OperationProgress.domain` 联合增加 `"multica"`，只用于长写操作（建单、评论）的阶段提示。

### 5.3 读模型

`multica.status.get`（`EmptyInput`）返回：

```ts
interface MulticaStatusReadModel {
  readonly installed: boolean;
  readonly version?: string;
  readonly serverUrl?: string;
  readonly appUrl?: string;
  readonly workspaceId?: string;
  readonly user?: { readonly id: string; readonly name: string };
  readonly error?: string;
}
```

其余读模型：

- `MulticaWorkspace`：id、name、角色。
- `MulticaProject`：id、name、key、issue 计数。
- `MulticaIssueSummary`：id、identifier、number、title、status、priority、projectId、assigneeId、assigneeType、updatedAt、labels、metadata。
- `MulticaIssuePage`：items、total、hasMore、nextOffset。
- `MulticaIssueDetail`：summary 字段 + description + 父任务、子任务摘要、properties、subscribers、linked PR。
- `MulticaComment`：id、parentId、author、body、createdAt、resolved、replyCount。
- `MulticaCommentPage`：items、nextCursor、droppedResolvedCount。
- `MulticaAgent` / `MulticaSquad` / `MulticaMember` / `MulticaRuntime`：选择 assignee 与执行器所需的最小字段。

对应 query：

```ts
"multica.workspaces.list": EmptyInput;
"multica.projects.list": { workspaceId?: string };
"multica.issues.list": MulticaIssueListInput;
"multica.issues.get": { issueId: string };
"multica.issues.comments.list": MulticaCommentListInput;
"multica.agents.list": EmptyInput;
"multica.squads.list": EmptyInput;
"multica.members.list": EmptyInput;
"multica.runtimes.list": EmptyInput;
"multica.issues.runs": { issueId: string };
"multica.settings.get": EmptyInput;
```

`MulticaIssueListInput` 字段对应 CLI 参数：`workspaceId?`、`status?`、`assigneeId?`、`projectId?`、`priority?`、`metadata?: Record<string,string>`、`search?`、`sort?`、`direction?`、`limit?`、`offset?`。

评论读取固定两种模式：

- 列表摘要：`--roots-only --summary --compact`。
- 展开单线程：`--thread <id> --tail 30 --compact`。

不让 UI 默认拉取完整评论树。

### 5.4 写操作

写操作统一走一个 command `multica.execute`，输入是判别联合，结果：

```ts
interface MulticaOperationResult {
  readonly operation: MulticaOperation["kind"];
  readonly message: string;
  readonly issue?: MulticaIssueSummary;
  readonly url?: string;
}
```

操作集合：

- `issue.create`：标题、描述、project、priority、status、assignee、parent。
- `issue.update`：标题、描述、priority、日期、parent。
- `issue.status`：状态 + `noStart`（默认 true）。
- `issue.assign`：assignee 或取消指派 + `noStart`（默认 true）。
- `issue.comment.add`：正文文件、可选 parent。
- `issue.metadata.set` / `issue.metadata.delete`。
- `issue.label.add` / `issue.label.remove`。
- `claim.start` / `claim.stop` / `claim.auto`：转发给认领 worker。

约束：

- 所有状态和指派写操作默认附加 `--no-start`。OMP Studio 不是 Multica runtime，不应触发 Multica 侧的额外 agent run。需要触发时由用户显式关闭该默认值，并在 UI 写明后果。
- 正文一律先写文件再 `--content-file` / `--description-file`，不使用内联参数。
- 重复 issue 不自动重试；把 CLI 的重复错误原样呈现，用户确认后再决定是否 `--allow-duplicate`。
- 写操作只做一次输入校验，位置在 CLI 参数组装处；Renderer 不预检业务规则。

### 5.5 Renderer 面板

链路 A 的全局页面已占 `multica` 路由。链路 B 的工单界面另用固定 Dock 面板 `multica-issues`（内部面板，不作为页面入口）：

- `multica-issues`：左侧 project/issue 列表，右侧详情、评论、状态、指派、metadata。
- `multica` 页面：第 4 节的 Web 页面。

面板数据通过 `client.query` 获取，写操作通过 `client.command`。禁止在 Renderer 里 `fetch` Multica。

交互：

- 列表刷新按需触发，不轮询；打开面板、切换 issue、提交写操作后刷新相关 query。唯一的例外是工单详情：有执行中的运行且面板可见时，每 25 秒重读一次 `multica.issues.runs`（不带 `refresh`，经 Host 的 20s 读缓存，多个窗口共用一次 CLI）；运行结束、页面或面板隐藏即停，运行结束的那一轮同时重读评论与工单。
- 搜索使用 `multica.issues.list` 的 `search`，输入防抖，保留上一次结果并显示加载态。
- 状态、优先级、指派使用服务端返回的枚举；未知值原样显示，不猜测。
- 认领按钮在预览模式下对 fixture issue 禁用，并显示“演示数据不能认领”；真实模式才可用。

### 5.6 设置

新增 Host 设置文件 `<profile>/multica/settings.json`，通过 `multica.settings.get` / `multica.settings.set` 读写：

```ts
interface MulticaSettings {
  readonly appUrl?: string;
  readonly cliPath?: string;
  readonly workspaceId?: string;
  readonly autoClaim: boolean;
  readonly claimAgentId?: string;
  readonly claimWorkspacePath?: string;
  readonly claimApprovalMode: ApprovalMode;
  readonly claimMaxConcurrent: number;
  readonly claimPollSeconds: number;
  readonly claimTimeoutMinutes: number;
}
```

写入使用临时文件 + rename，避免半写。设置面板放在 Multica 工单面板的“设置”入口，不塞进 Runtime 设置注册表。

## 6. 链路 C2：认领 Multica 任务

> 修订（2026-12-20）：人工认领已经实现，做法和下文不同，改成人在环内。认领后在前台新开一条对话，任务简报放进输入框，用户发送才开始；交付由用户在检查清单里确认后再写回。同时新增「项目关联」，任务和本地项目的对应靠它，不再用 `claimWorkspacePath` 一个全局路径。差异表、落点和验证计划见 [`dev-docs/multica-project-link-claim-plan.md`](../dev-docs/multica-project-link-claim-plan.md) 第 1.1 节。下文保留为自动认领（P5）的设计，`claim*` 设置字段留给它，第一期不读不写。

### 6.1 结论

Multica 不能直接拉起 OMP Studio。可行且可控的方式是 OMP Studio 主动认领：

- 人工认领（P4）：用户在 Multica 面板点“认领”。
- 自动认领（P5，可选）：Host 轮询符合条件的新任务。

两者都只通过 CLI 和 issue metadata 交互，不需要 Multica agent runtime 绑定本机。

### 6.2 执行者标记

使用 metadata 而不是 assignee 作为认领协议，避免和 Multica 自己的 agent run 抢执行：

- `executor=omp-studio`：表示该 issue 由 OMP Studio 执行。
- `omp_studio_claim=<deviceId>:<sessionId>:<ISO time>`：当前认领租约。
- `omp_studio_workspace=<workspaceId>`：执行会话所在的工作区。

metadata 在 Multica 网页不展示，所以人工认领另在工单下留一条可见评论（`[omp-studio-claim]` 标记，写明执行者、本地项目与 `executor=omp-studio`）；解除绑定留言 `[omp-studio-release]`，改派给人留言 `[omp-studio-reassign]`。评论不含 mention，不会触发 Agent 运行。

自动认领过滤条件：`status=todo` 且 `metadata.executor=omp-studio` 且无其他设备的有效租约。

如果用户坚持把 issue 指派给 Multica agent，必须满足下面之一，否则 OMP Studio 拒绝认领并说明原因：

- 该 agent 的 runtime 不在本机（daemon 不会领取）。
- Multica daemon 已停止。
- 该 issue 没有活跃 run（认领前用 `multica issue runs` 检查）。

这是本设计最重要的数据一致性约束。

### 6.3 状态机

```
idle
  → claiming     写 metadata、issue.status in_progress --no-start
  → running      openContextSession + core.prompt
  → in_review    turn 正常结束，评论摘要，status in_review --no-start
  → blocked      turn 失败/超时/会话丢失，评论原因，status blocked --no-start
  → released     用户取消，core.abort，清理 metadata，status todo --no-start
```

每一步都写 `<profile>/multica/claims.json`（临时文件 + rename）。记录：issueId、sessionId、workspaceId、phase、startedAt、lastCommentId、summary、error。

应用重启后：

- 有本地会话文件且 phase=running：标记 `stale`，面板显示“会话已中断”，提供“恢复会话”与“释放认领”。
- 没有会话文件：标记 `lost`，允许释放并回写 blocked 或 todo。
- 不做自动恢复，避免在用户不知情时继续写代码。

### 6.4 会话与提示词

认领执行流程：

1. 解析工作区：设置中的 `claimWorkspacePath`，必须是已注册的 workspace；未设置时要求用户在选择器里选，不默认当前目录。
2. `runtimeSession.openContextSession({workspaceId, cwd}, {kind:"fresh"})`，不切换到前台。
3. 设置 approval mode：`controller.invoke({kind:"permissions.mode.set", mode, persist:false})`。
4. 发送任务提示：`core.prompt`，正文由固定模板 + issue 内容组成：

```
You are executing Multica issue <identifier>: <title>.

<description>

Workspace: <cwd>
Do not change the issue status yourself. Finish by summarizing what you changed and what remains.
```

5. 订阅 `onPublication` 与 `onInteractionEvent` 跟踪 turn 结束、错误和待审批。
6. turn 结束：取最后一条 assistant 文本，截断 8000 字，写评论，然后 `in_review`。
7. 失败或超时：`core.abort`，写失败评论，`blocked`。

不在提示词里伪造 Multica 上下文之外的系统提示；不覆盖用户配置的模型与系统提示。

### 6.5 审批

- 默认 `claimApprovalMode = "write"`，写文件自动批准，其他仍询问。
- 有待审批时，认领卡片显示“等待审批”，点击打开该会话；用户在现有交互面板完成审批。
- 可选 `"yolo"` 用于完全无人值守，必须在设置里显示风险说明。
- Worker 不自动回答审批，不伪造批准。

### 6.6 并发与去重

- 同一 issue 只允许一个认领；以 metadata 租约为准，本地 claims.json 只是缓存。
- `claimMaxConcurrent` 默认 1；超过上限的任务保持 todo。
- 认领前二次读取 issue；如果状态已不是 todo，退出。
- 自动认领轮询间隔默认 15 秒，失败指数退避到 5 分钟；应用退出即停止。
- 自动认领必须在设置中显式开启，默认关闭。

### 6.7 评论与 steer

- P4 只写完成/失败评论，不处理运行中的评论。
- P5 可以增加 steer：记录本机发出的评论 ID，只对不在该集合中、创建时间晚于认领时间的人类评论调用 `core.steer`。无法可靠区分作者时宁可不 steer。
- 任何评论写入都不使用 `mention://agent` 或 `mention://squad`，避免触发额外 agent run。

### 6.8 与 Multica daemon 的关系

- 推荐：issue 用 metadata 标记执行者，指派保持人类，daemon 不参与。
- 若用户同时启用 daemon 与 omp provider：OMP Studio 在认领前检查活跃 run，有则拒绝；面板显示“Multica 运行时正在执行此任务”。
- 上一条自 2026-12-21 起已实现：详情头显示正在执行的 Agent 与已运行时长；认领前除重读任务外再读一次运行，有活跃运行就拒绝认领；指派给 Agent 且运行在执行时，认领条写明正在执行、「派给」禁用、「改派给我」需要确认。记录见 `dev-docs/multica-project-link-claim-plan.md` 12.6。
- 不调用 `cancel-task` 去抢任务；这是破坏性操作，只在用户明确确认后由用户在 Multica 页面执行。

## 7. 跨链路约定

- 所有 issue 标识使用 CLI 返回的 `id`（UUID）；`identifier`（如 `JTCN-2`）只用于显示和 PR 关联。
- 时间统一使用 CLI 返回的 RFC3339 字符串，不在前端重算时区。
- 状态、优先级等枚举来自 CLI；未知值按字符串透传显示。
- 页面面板与工单面板共享 `workspaceId` 设置，但页面登录态与 CLI 登录态彼此独立，不互相推导。

## 8. 国际化、预览与可访问性

- 所有新增文案同时提供中文和英文：面板标题、空态、加载/失败、设置项、认领状态、审批提示、禁用原因、placeholder、tooltip、ARIA。
- Renderer 从 `useI18n()` 读取语言，helper 显式传 `resolvedLanguage`；字典变更运行 `i18n.test.ts`。
- 验收：同一已挂载页面执行 `zh → en → zh`，不重启、不丢草稿、不重置列表选择。
- 预览模式：
  - 工单 panel 用 `preview/multicaPreview.ts` fixture，打开“演示”标记；fixture 只读，认领与写操作禁用并给出原因。
  - Web 页面 panel 两种模式都加载真实页面，不做 fixture。
- 不使用 `dangerouslySetInnerHTML` 渲染 issue/comment 正文；复用现有 Markdown 渲染的转义路径。
- 键盘：列表与详情遵循现有 Dock 面板焦点规则；认领确认使用现有对话框组件。

## 9. 验证计划

按 `scripts/check.mjs` 切片执行：

- 纯契约与 Host：`npm run check -- --only studio-host`（或对应 desktop 切片）。
- Renderer：`npm run check -- --only renderer`。
- 涉及协议类型：`npm run check -- --fast` 先过类型与架构。

测试只覆盖真实行为：

- `multica-cli`：ENOENT、401、非零退出、JSON 解析失败、token 脱敏、正文文件路径在私有 cwd。
- 工单面板：真实数据渲染、fixture 禁用写操作、中英文切换、错误态。
- 认领 worker：状态机迁移、租约去重、活跃 run 拒绝、超时与释放、重启后 stale 处理。
- 不新增校验器测试，不为内部结构写快照测试。

手工验收：

1. 页面面板首次登录 Feishu，重启应用后仍是登录态。
2. 同一页面在中英文间切换。
3. 新建 issue、评论、改状态、指派，回到 Multica Web 确认一致。
4. 认领一个任务，观察会话创建、执行、评论和状态回写。
5. 在认领运行中打开该会话，完成一次审批。
6. 同时运行 Multica daemon，确认认领被拒绝并给出原因。

## 10. 分阶段交付

- P1：全局页面 + 空间隔离 + URL 解析（链路 A）。
- P2：`multica.status` + issue 只读列表/详情/评论（链路 B 读）。
- P3：写操作：建单、评论、状态、指派、metadata。
- P4：人工认领与状态回写（C2）。
- P5：自动认领、steer、审批提示、失败恢复增强。

P1、P2 可并行；P4 依赖 P2/P3 与并发会话能力。

## 11. 风险与未决问题

1. **全局页面与聊天会话模型**：托管浏览器以 `sessionId` 分组，固定 `multica` ID 已在 store 层可行，但工具栏的“接管/归还”是否假定存在 Runtime 会话需要实测；若假定存在，A 阶段改为给页面面板提供独立控制条，不复用聊天控制权切换。
2. **CLI 契约无版本**：Multica CLI 随服务端演进，输出字段可能变化。未知字段忽略；关键字段缺失时显示诚实错误，不猜默认值。
3. **CLI 自动更新**：`multica` 会自更新；版本变化可能改变参数。状态查询里显示版本，出错时提示升级/降级。
4. **daemon 双跑**：即使有租约检查，仍可能在检查与写状态之间被 daemon 抢到。P4 的推荐路径是完全不使用 agent 指派；文档和 UI 都要明确。
5. **后台会话与用户前台会话并发**：`supportsConcurrentSessions` 当前为 true，但资源占用和模型并发限制需要实测。
6. **审批可达性**：后台会话的审批只在用户打开该会话时可见；无人值守场景必须明确选择 `yolo` 或接受任务暂停。
7. **Web 登录方式变化**：若服务端改为强制 SSO 且禁止嵌入窗口，链路 A 需要退回“系统浏览器 + 只读 API 面板”。
8. **自托管地址**：`http://10.66.118.42:3000` 与 https 地址并存；页面面板必须允许 http 本地地址，且不把它当默认公网配置。
9. **Windows PATH**：GUI 进程可能拿不到用户 shell 的 PATH；必须提供 `cliPath` 设置和明确的 ENOENT 文案。

## 12. 文件落点清单

新增：

- `apps/desktop/src/multica-bridge-shared.ts`
- `apps/desktop/src/multica-bridge-local.ts`
- `apps/desktop/src/multica-bridge-ipc.ts`
- `apps/desktop/src/multica-bridge-preload.ts`
- `apps/desktop/src/multica-cli.ts`
- `apps/desktop/src/multica-service.ts`
- `apps/desktop/src/multica-claim-worker.ts`
- `packages/client-contract/src/multica.ts`
- `packages/host-client-api/src/facade/multica.ts`
- `apps/renderer/src/multica/`（面板、hooks、CSS）
- `apps/renderer/src/preview/multicaPreview.ts`
- `apps/desktop/test/multica-*.test.ts`
- `apps/renderer/src/multica/*.test.tsx`

修改：

- `packages/client-contract/src/operations.ts`：注册 query/command 名称与结果。
- `packages/host-client-api/src/services.ts`：`HostMulticaService`。
- `packages/host-client-api/src/facade.ts`：注册 facade 域。
- `apps/desktop/src/host-factory.ts`：创建服务、worker、注入。
- `apps/desktop/src/git-process.ts`：`domain` 联合加 `multica`；脱敏加 `mul_`。
- `packages/client-contract/src/git.ts`：`OperationProgress.domain` 加 `multica`。
- `packages/studio-protocol/src/contracts/managed-browser.ts`：`space-ensure`。
- `apps/desktop/src/managed-browser.ts` / `managed-browser-store.ts`：实现 `space-ensure`。
- `apps/renderer/src/NavRail.tsx`、`apps/renderer/src/SecondaryPage.tsx`、`apps/renderer/src/workbench/shellState.ts`：新增 `multica` 路由。
- `apps/renderer/src/multica/`：全局页面与浏览器面板。
- `apps/renderer/src/dock/DockLauncher.tsx`：工具菜单条目。
- `apps/renderer/src/workbench/WorkbenchCanvas.tsx`：`PanelRegistration` 挂载。
- 中文/英文词典文件与 `docs/README.md`、`doc/feature-index.md`：新增功能入口。

## 13. 架构约束核对

- 只有 `apps/desktop` 依赖 `electron`；Renderer 不新增 Node 内置模块导入。
- 新 query/command 只改契约、facade 分发和实现；不新增边界校验器，不写结果/事件校验器。
- 正文校验只发生在 CLI 参数组装处；Host 不复查 CLI 输出。
- 预览开关仍只有 `apps/renderer/src/preview/mode.ts` 一处定义；Multica 面板不新增第二套开关。
- 不把演示数据写进 Host、client-contract、transport 或 reducer。
- 不改变 Runtime overlay 与接缝补丁；Multica 集成完全位于 Studio 自有代码。
