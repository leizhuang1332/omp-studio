# Multica ↔ OMP Studio 双向交互设计

状态：设计稿（未实现）
日期：2026-12-17
范围：链路 E（Studio Control Gateway）、链路 D（Studio MCP Server）、链路 F（Multica runtime 适配器）
前置：[`multica-integration.md`](multica-integration.md)（链路 A 页面嵌入、链路 B CLI 控制、链路 C2 认领）

## 1. 目标

1. Multica 能主动把任务交给 OMP Studio 执行，并在 Studio 里出现可见会话。
2. OMP Studio 能作为 Multica runtime 出现在 workspace 里，而不是只能被 CLI 单向驱动。
3. 保持已有反向能力：Studio 读取/写入 issue、评论、状态（链路 B），以及认领执行（链路 C2）。

不在本次范围：

- 修改 Multica 服务端或自建 Multica。
- 让 Multica 云端直接回调本机 HTTP（服务端没有该能力，见第 3 节）。
- 在 Renderer 里直连 Multica 或 Studio 控制面。

## 2. 已验证事实基线（2026-12-17 本机探针）

### 2.1 Multica runtime 模型

- runtime 由本机 daemon 注册，不是任意服务注册。daemon 按 `protocol_family` 拉起 PATH 上的可执行文件，走 stdio。
- 合法 family：`claude, codebuddy, codex, copilot, opencode, openclaw, hermes, gemini, pi, cursor, kimi, kiro, antigravity, dsh, zcode`。
- 自定义 runtime profile 只有 `--command-name` + `--protocol-family`（family 不可变），另有本机 `set-path` 固定绝对路径。
- `multica runtime profile create` 在当前账号（两个 workspace 的 member）返回 exit 3，被拒；owner/admin 才能创建。
- daemon 启动时扫描 PATH，发现 `pi` 可执行文件会自动注册 `provider=pi` 的 runtime，`launch_header` 为 `pi (json mode)`。**这条不需要 profile 权限。**
- Multica 服务端没有"回调本机任意 URL"的出站 webhook；`autopilot trigger-add --kind webhook` 是入站 URL（外部触发 Multica），不是 Multica 调用本机。
- Agent 支持 `--mcp-config` / `--custom-env`；daemon 会把它们传给 agent CLI（日志字段 `mcp_config`）。

### 2.2 `pi` family 启动契约（探针实测）

daemon 实际执行：

```text
pi -p --mode json --session <session-file>.jsonl "<prompt 整段>"
```

- `pi` 从 PATH 解析；可用自定义 profile 固定绝对路径，但受 2.1 权限限制。
- prompt 通过 argv 传入，stdin 立即关闭。
- cwd 为 daemon 管理的任务目录：`<workspaces_root>/<workspace-slug>/<task-id>/workdir`。
- 环境变量：

```text
MULTICA_AGENT_ID      MULTICA_AGENT_NAME
MULTICA_ISSUE_ID      MULTICA_ISSUE_TITLE
MULTICA_TASK_ID       MULTICA_TASK_SLOT
MULTICA_WORKSPACE_ID  MULTICA_SERVER_URL
MULTICA_DAEMON_PORT   MULTICA_TOKEN
```

- stdout 被 daemon 消费（日志 `draining messages`）；首行是 OMP session header，随后是 OMP `printableEvent` JSONL（`message_start` / `message_end` / `message_update` / `turn_end` / `agent_end` / `tool_*`），实现见上游 `modes/print-mode.ts`。
- 退出码决定任务结果：探针 exit 0 且无输出时，daemon 记为 `status=completed`。
- `--session` 是恢复句柄，路径在 `~/.multica/pi-sessions/`。
- 版本探测执行 `pi --version`，输出用于 runtime 元数据。
- 任务提示词要求 agent 自己用 `multica` CLI 读 issue、回评论；daemon 不解析最终文本生成评论。

### 2.3 OMP Studio 侧

- Studio 桌面 = Electron Host + `omp --mode studio-host` Runtime 进程，通过带 token 的本地 socket 通信（`bridge-server.ts`、`host-composition.ts`）。
- Host 已支持后台会话 `openContextSession({workspaceId, cwd}, intent)`，不需要切前台。
- 语义命令已存在：`session.create`、`conversation.submit`、`interaction.respond`、`session.abort` 等（`packages/client-contract/src/operations.ts`）。
- 已有 loopback HTTP/WS 适配器与配对机制（`packages/transport-web/src/server.ts`、`apps/desktop/src/mobile-access.ts`），但面向浏览器设备配对，不适合机器调用。

## 3. 方案总览

三条新增链路共用一层：**Studio Control Gateway（链路 E）**，是外部进程进入 Studio 的唯一入口。

```text
Multica daemon
  └─ spawn omp-studio-agent (family=pi)        ← 链路 F
        └─ stdio protocol ↔ Gateway HTTP/pipe

Multica agent (任意 runtime, --mcp-config)
  └─ omp-studio-mcp (stdio MCP server)         ← 链路 D
        └─ Gateway

外部脚本 / CI
  └─ Gateway                                    ← 链路 E
```

反向能力保持现有设计：

```text
Studio 认领 worker → multica CLI → Multica      ← 链路 C2（已有设计）
Studio 面板写操作 → multica CLI → Multica       ← 链路 B（已有设计）
```

三条链路不互相依赖；D 和 F 可以各自独立上线。

## 4. 链路 E：Studio Control Gateway

### 4.1 形态与边界

- 位置：`apps/desktop`（Electron Main）内新增 `studio-control-gateway.ts`；只在本机监听，不进入 Renderer。
- 传输：Windows named pipe / Unix domain socket，路径由 Host 私有目录派生（复用 `socket-paths.ts` 的规则）；可选 loopback TCP，默认关闭。
- 认证：启动时生成 32 字节 token，写入 `<profile>/control/token`（`0600`），请求头 `Authorization: Bearer <token>`。token 每次 Host 启动轮换；调用方在启动失败时读取一次。
- 不做设备配对、不复用 `LoopbackWebAdapter` 的 cookie/CSRF 模型；那是人类浏览器路径。
- Gateway 只做转发和生命周期管理，不复制业务规则：所有操作落到现有 facade 语义命令。

### 4.2 API

```text
POST /v1/sessions
  { workspacePath, title?, model?, approvalMode? }
  → { sessionId }

POST /v1/sessions/:id/prompts
  { text, requestId? }
  → { accepted: true }

GET  /v1/sessions/:id
  → { status: "idle" | "running" | "waiting_interaction" | "failed",
      lastError?, pendingInteractions?, workspacePath }

POST /v1/sessions/:id/interactions/:interactionId
  { decision: "approve" | "deny", scope? }

POST /v1/sessions/:id/abort
  → { aborted: true }

GET  /v1/events?since=<cursor>       (SSE)
  → turn.started / turn.finished / interaction.requested /
    tool.started / tool.finished / session.failed
```

- 所有写操作只做一次参数校验，位置在 Gateway 组装 facade 请求处。
- `workspacePath` 必须是绝对路径；不存在或不可读时返回明确错误，不自动创建目录。
- 会话创建走 `openContextSession({ workspaceId, cwd }, { kind: "fresh" })`；工作区未注册时按配置决定：`auto-register` 或拒绝。
- 事件使用单调递增游标，断线重连最多补发最近 N 条（默认 500），超出返回 `resync_required`。

### 4.3 审批策略

Gateway 不代替人做审批，只提供确定行为：

- `approvalMode` 由调用方在创建会话时显式指定，默认取 Host 当前设置。
- 无人值守调用（链路 D/F）必须传 `approvalMode`；未传时 Gateway 拒绝创建会话。
- 推荐值 `write`：写文件自动批准，其余仍询问。询问在无人消费时保持 `waiting_interaction`，由调用方决定批准、拒绝或中止。
- `yolo` 只允许显式配置，并在调用方 UI/日志中标记为高风险。
- Gateway 不自动批准。链路 F 的适配器按自身策略回答（第 6 节）。

### 4.4 生命周期

- Gateway 随 Host 启动，随 Host 退出关闭；不引入第二个常驻服务。
- Host 未运行时调用方收到连接错误；不得自动拉起桌面进程（单实例锁、用户未登录等场景不可靠）。
- 会话在 Gateway 重启后仍可从 catalog 读取，但进行中的 turn 标记为中断。

## 5. 链路 D：Studio MCP Server

### 5.1 形态

新增 `apps/desktop/src/mcp/studio-mcp-server.ts`（或独立小包 `packages/studio-mcp`），stdio MCP server，由 Multica agent 的 `--mcp-config` 拉起。

- 只依赖 Gateway 的 HTTP/pipe 客户端，不直接 import Host 内部模块。
- 每次工具调用读取 `OMP_STUDIO_CONTROL_TOKEN` 与 endpoint 环境变量；未配置时返回可读错误，不猜默认值。
- 日志写 stderr，stdout 只走 MCP 协议。

### 5.2 工具

```text
studio_session_open({ workspacePath, approvalMode, model? })
studio_task_run({ workspacePath, text, approvalMode, timeoutSeconds? })
studio_session_status({ sessionId })
studio_wait_turn({ sessionId, timeoutSeconds? })
studio_session_abort({ sessionId })
studio_interaction_respond({ sessionId, interactionId, decision })
```

- `studio_task_run` = 建会话 + 提交 + 等待 turn 结束，返回最终 assistant 文本与状态；超时返回 `timeout`，不自动中止会话。
- 工具结果只返回结构化的 session 状态和文本，不回传完整 transcript；需要细节时调用方用 `studio_session_status`。

### 5.3 Multica 侧接入

- 由用户在 agent 上挂 MCP：

```bash
multica agent update <agent-id> --mcp-config-file ./mcp.json
```

- 优点：不需要 family 适配、不需要管理员权限、agent 可以跑在 claude/zcode 等任意 runtime。
- 约束：MCP server 在 daemon 所在机器启动，只能调到同机 Studio；agent 任务在等待期间占用 runtime 槽位；不适合作为高频任务派发通道。

## 6. 链路 F：`omp-studio-agent` 适配器

### 6.1 注册方式

两种，按权限选择：

1. **PATH 上的 `pi`（推荐给个人用户）**
   - 把适配器安装为名为 `pi` 的可执行文件（或 `pi.cmd` 包装），daemon 重启后自动注册 `provider=pi` runtime。
   - 不需要 workspace 管理员；影响本机所有 workspace。
   - 必须确认本机没有真实的 `pi` 命令，否则不要采用。
2. **自定义 runtime profile（推荐给团队）**
   - `multica runtime profile create --display-name "OMP Studio (<host>)" --command-name omp-studio-agent --protocol-family pi`，再 `set-path` 固定绝对路径。
   - 需要 workspace owner/admin；每个 workspace 单独创建。

无论哪种，daemon 只在启动时解析可执行文件；升级适配器后需重启 daemon。

### 6.2 进程契约

适配器必须完整复刻 2.2 的调用面：

- argv：`-p --mode json --session <file> <prompt>`。允许附加 `--model`、`--effort` 等由 runtime config 传入的参数，未知参数直接忽略并记日志，不改变行为。
- 版本：`--version` / `-v` 输出单行 `omp/<version>`，不能输出额外文本。
- stdout：只写 JSONL 事件，首行 session header，之后 OMP wire event。至少输出：
  - `message_start` / `message_end`（assistant 文本）
  - `turn_end`
  - `agent_end`（结束时）
  - `tool_*` 可选，用于进度显示
- stderr：诊断日志，daemon 不解析。
- 退出码：`0` 完成；非 `0` 失败。失败前尽量输出一条 `agent_end` 带错误信息。

### 6.3 与 Gateway 的映射

| Multica 输入 | 适配器动作 |
|---|---|
| `cwd` | 作为 `workspacePath`；按配置自动登记或映射到已注册 workspace |
| 环境变量里的 issue/task 元数据 | 拼进 `studio_task_run` 的会话上下文，不写日志 |
| prompt argv | 原样提交给会话 |
| stdout 事件 | Studio 事件 → OMP wire event |
| 退出 | `turn.finished` / `turn.failed` 后按退出码收尾 |
| `--session <file>` | 恢复键：本地映射文件记录 `<session-file> → studioSessionId`；命中且会话仍在时复用，否则新建并更新映射 |

映射文件：`<profile>/multica/adapter-sessions.json`，临时文件 + rename 写入，只存 session 路径与会话 ID，不存 token、不存 prompt。

### 6.4 凭据与 `multica` CLI

- Multica 提示词要求 agent 自己调用 `multica` CLI 回评论和改状态。因此 Studio 会话进程必须拿到：
  - PATH 上的 `multica`；
  - `MULTICA_TOKEN`、`MULTICA_SERVER_URL`、`MULTICA_WORKSPACE_ID`、`MULTICA_ISSUE_ID`。
- 当前 Host 创建会话时没有 per-session 环境变量入口（`openContextSession` 只接收 workspace 与 intent）。需要新增一个受限的会话环境注入：
  - 只允许白名单键（`MULTICA_*`）；
  - 值只保存在内存与进程环境，结束后释放，不写 catalog、不写日志、不进 Renderer；
  - 同机其他会话不可见。
- 在注入入口落地前，链路 F 不能上线：否则 agent 无法回写 Multica，任务只会"静默完成"。
- 不把 token 拼进 prompt，不写进工作区文件，不写进 `settings.json`。

### 6.5 审批

daemon 协议没有交互通道（探针 stdin 为空、无回执帧）。因此适配器必须自己回答 Studio 的审批请求：

- 读取 `runtime_config.approvalMode`，默认 `write`。
- 工具调用类审批按策略自动批准；无法匹配策略的请求按拒绝处理，并让任务失败，错误写入 stderr 与 `agent_end`。
- 不实现"等待人批准"：daemon 侧没有超时反馈，会挂死任务。

### 6.6 超时与并发

- daemon `--agent-timeout` 默认 0，依赖 watchdog；适配器另设会话级超时，默认 2 小时，可由 env 覆盖。
- 每次任务一个适配器进程；daemon 并发上限默认 20、agent 级默认 6。适配器不共享进程内状态，映射文件加文件锁或串行写。
- Studio 侧并发会话已有支持；超出 Host 能力时返回明确错误，不排队静默。

### 6.7 prompt 长度

- prompt 走 argv，Windows 命令行上限约 32K 字符。适配器在提交前检查长度：
  - 超过安全值（24K）直接失败，stderr 写明原因；
  - 不改用临时文件，除非 daemon 后续提供该协议。

## 7. 链路 C：认领 worker（已有设计，保留）

链路 F 覆盖"Multica 派发到本机"。链路 C2 覆盖"Studio 主动拉取 issue"，两者语义不同：

- F：daemon 拉起进程，任务结果由 agent 调 CLI 回写；适合 runtime 形态。
- C2：Studio 轮询 + metadata 租约；适合没有 daemon、或不想把 Studio 注册为 runtime 的场景。

两者不能同时绑定同一 agent；同一 issue 同时只允许一个执行者。冲突检测沿用 C2 的 metadata 租约。

## 8. 一致性与并发

- 一个 Multica agent 只能绑定一条执行路径（原生 pi runtime、适配器 runtime、MCP 调用之一）。
- 同一 issue 的并发：daemon 侧依赖 Multica 任务队列；Studio 侧依赖 Gateway 会话 ID。适配器必须把 `MULTICA_TASK_ID` 写进会话上下文，避免同一 issue 的多个 turn 交叉。
- 重试：适配器不重试写操作；任务失败返回非零退出码，由 Multica 侧决定 rerun。
- 取消：Multica `cancel-task` 会终止适配器进程；适配器收到 SIGTERM 后调用 `session.abort`，再退出。

## 9. 安全边界

- Gateway token 只存在 Host 私有目录，`0600`；不返回给 Renderer，不写日志。
- 默认只监听本机 pipe/loopback；开启 TCP 必须显式配置，且只允许 loopback 或已有 web 访问的 TLS 机制。
- `MULTICA_TOKEN` 由 daemon 经环境变量交给适配器，适配器只能注入目标会话，进程结束后清除；任何日志与错误消息都要脱敏（沿用 `mul_` 规则）。
- issue 正文进入 prompt，属于不可信输入；Studio 侧不据此放宽审批策略，不自动执行正文里的命令示例。
- Gateway 不接受任意文件路径写入；只接受工作区路径与会话操作。

## 10. 界面、预览与国际化

- 新增设置项（Gateway 开关、默认审批模式、自动登记工作区、适配器状态）走 Host 设置；
- 新增可见文案同时提供中英文，按 `docs/localization.md` 实现；不把 token 或 issue 正文放进 UI 提示。
- Multica 工单面板的预览模式不变：fixture 只读，认领/派发按钮在预览下禁用并说明原因。
- 状态展示只使用真实 Host 数据；没有数据时显示空态，不回退演示数据。

## 11. 分阶段交付

| 阶段 | 内容 | 依赖 | 验收 |
|---|---|---|---|
| E1 | Control Gateway（会话、prompt、状态、事件、abort） | 无 | 脚本创建会话并完成一次 turn |
| E2 | Gateway 审批与超时策略 | E1 | 无交互消费者时明确进入 `waiting_interaction`，不挂死 |
| D1 | MCP server + 工具 | E1 | Multica agent 通过 MCP 调 Studio 完成任务并回评论 |
| F1 | 适配器 argv/stdout 契约 + 会话映射 | E1 | daemon 注册 runtime，任务在 Studio 出现会话并完成 |
| F2 | 会话环境注入（`MULTICA_*`） | Host 改造 | agent 能在会话内调用 `multica` CLI 回写 |
| F3 | 审批自动回答、超时、SIGTERM | F1/F2 | 无人值守任务成功/失败均可收敛 |

D 与 F 可并行；D 不依赖 F2。

## 12. 风险与未决问题

1. **family 协议无版本**：`pi` 契约来自 daemon 实现，CLI 自动更新可能变化。适配器要记录观测到的 daemon 版本，失败时提示升级/降级。
2. **daemon 只解析启动时的 PATH**：安装/升级适配器后必须重启 daemon；PATH 上的 `pi` 会覆盖真实命令。
3. **自定义 profile 权限**：member 无法创建；团队落地需 owner/admin 操作，或采用 PATH `pi` 方案。
4. **会话环境注入未落地**：F2 之前任务无法回写 Multica，这是硬阻塞。
5. **审批无人值守**：daemon 无交互通道，默认策略必须保守；拒绝即失败，不能静默批准。
6. **argv 长度限制**：长 issue 会失败；需要 daemon 侧支持 prompt 文件才能根治。
7. **双执行**：原生 pi runtime 与适配器 runtime 同名时，用户可能绑错；UI 要显示可执行文件路径与版本。
8. **daemon_id 共用**：本次探针发现隔离 profile 的 daemon 仍复用同一 `daemon_id`，会改写既有 runtime 名称。任何多 daemon 实验必须在用户确认后进行，并在结束后重启主 daemon 恢复。
9. **Studio 未运行**：适配器返回明确错误，不自动拉起桌面。
10. **事件子集未知**：daemon 实际消费的字段尚未逐项验证；F1 需以最小事件集联调，再补进度事件。

## 13. 文件落点

新增：

- `apps/desktop/src/studio-control-gateway.ts`
- `apps/desktop/src/mcp/studio-mcp-server.ts`（或 `packages/studio-mcp/`）
- `apps/desktop/src/multica-adapter/`（argv 解析、事件翻译、会话映射、审批策略）
- `packages/client-contract/src/multica-control.ts`（Gateway 请求/响应类型，仅 Host 内部使用）
- 测试：`apps/desktop/test/studio-control-gateway.test.ts`、`apps/desktop/test/multica-adapter.test.ts`

修改：

- `apps/desktop/src/host-factory.ts`：创建 Gateway、注入 facade。
- `apps/desktop/src/host-composition.ts`：按会话注入白名单环境变量（F2）。
- `apps/renderer/src/multica/`：runtime/适配器状态与开关。
- 中英文词典、`doc/feature-index.md`、`docs/README.md`。

不修改：

- Studio Bridge、overlay、接缝补丁。
- `multica` CLI 本身。
- Multica 服务端。

## 14. 架构约束核对

- 只有 `apps/desktop` 依赖 `electron`；Renderer 不新增 Node 内置模块导入。
- Gateway 与 MCP server 不写 Renderer 状态，不进入 reducer。
- 新命令只在 Gateway 组装处校验一次，不新增结果/事件校验器。
- 预览开关仍只有 `preview/mode.ts` 一处；Multica 面板不新增第二套开关。
- 不把演示数据写进 Host、client-contract、transport。

## 15. 验证记录（探针）

- 方法：隔离 profile 的 daemon + PATH 上的 `pi` 探针脚本；任务由临时 agent + 临时 issue 触发。
- 采集：`tmp/multica-probe/probe-capture.log`、`tmp/multica-probe/daemon-capture.log`（未入库）。
- 清理：测试 issue 置为 cancelled，探针 agent 归档，`Pi (PROBE)` runtime 删除，主 daemon 重启恢复原名，隔离 profile 与探针目录删除。
- 未验证：daemon 读取的具体事件字段、`--session` 恢复行为、`MULTICA_TOKEN` 是否被 `multica` CLI 直接接受。
