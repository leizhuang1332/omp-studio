# Multica 项目关联与任务认领开发计划

状态：第一期（P0 到 P8）已实现，待手测；实施中和本计划的差异见第 12 节
日期：2026-12-20
范围：项目关联（新建或选已有）、工单面板跟随项目、人工认领（前台预填对话）、交付、失败按步恢复
不包含：自动认领 worker、steer、`local_directory` 资源、SSH / WSL 项目、接力（第 11 节，二期）
前置：[`multica-integration.md`](../docs/multica-integration.md)（链路 A、B 已实现；它的第 6 节链路 C2 是本计划要修订的旧设计）。交互原型在 `tmp/multica-claim-prototype.html`，不入库；它的 27 步引导流程和本计划第 3 节对应，步骤编号在文中直接引用。`tmp/` 会被清理，要长期保留原型就把它挪进 `dev-docs/`。

## 1. 结论

这套功能由两个需求合成：把 omp-studio 的项目同步到 Multica，在 omp-studio 里认领 Multica 的任务。两者的交点是一个本地记录，叫项目关联。同步创建它，认领消费它：认领时靠它知道对话该开在哪个本地项目，面板靠它知道该显示哪个 Multica 项目的任务。

本计划实现原型的 A 到 D 四组流程。认领是一条人在环内的通道：认领后在项目里新建对话并预填任务简报，用户发送才开始；回合结束后由用户在清单里确认再交付。它和 Multica 自己的 Agent 通道并存，按任务选。

### 1.1 与 `multica-integration.md` 第 6 节的差异

旧设计把认领做成 Host 里的 worker。本计划保留它的一致性约束，改掉执行方式：

| 项 | 旧设计（第 6 节） | 本计划 | 理由 |
|---|---|---|---|
| 认领后的会话 | 后台 `openContextSession`，`core.prompt` 自动开始 | 前台新对话，预填任务简报，用户发送 | 这条通道的价值是人在环内；需求模糊的任务要先改范围 |
| 交付 | 回合结束自动评论并改待评审 | 会话头部的「交付」打开清单，用户确认后写回 | 交付前要提交、推送、建合并请求，自动评论会漏掉这些 |
| 指派 | 只写 metadata，不改 assignee | 指派给当前用户，另写 `executor=omp-studio` | Multica 的「我的任务」和看板按指派人工作。指派给成员不会触发 agent run，和 6.8 的「指派保持人类」一致 |
| 工作区 | 设置里的 `claimWorkspacePath`，全局一个路径 | 项目关联表，按任务所属的 Multica 项目找本地项目 | 一个路径只能对应一个项目 |
| 本地记录 | `claims.json`，带阶段的状态机 | `links.json`，只有关联和绑定 | 没有自动执行，就不需要 running、stale、lost 这些阶段 |
| 审批、并发上限、超时、steer | 6.5 到 6.7 | 不做 | 会话在前台，用户自己处理 |

保留的部分：

- 只走 CLI 和 issue metadata，不把 omp-studio 注册成 Multica runtime。
- 状态和指派的写操作默认带 `--no-start`。
- 认领前先重读任务。
- 不和 daemon 抢执行，而且更严：指派给 Agent 的任务，认领按钮直接禁用。旧设计允许在「agent 的 runtime 不在本机、daemon 已停、没有活跃运行」三种情况下认领，这些放宽第一期不做。
- 状态走向不变：进行中，到待评审、阻塞或退回待办，只是每一步由用户触发。
- 写入的评论不带 `mention://agent` 和 `mention://squad`。

`MulticaSettings` 里的 `autoClaim` 和 `claim*` 字段第一期不读不写，留给旧设计的 P5。

### 1.2 和原型不一致的地方

- 对话框里没有描述框。原因见 4.1。
- 执行者标记的键是 `executor`，沿用旧设计 6.2 的名字；原型里写的是 `omp_studio`。
- 侧栏会话行不加任务徽标。会话标题本身以任务编号开头，已经能认出来。
- 「派给 Agent」复用面板已有的指派操作，不另做一套。

## 2. 已核实的事实

### 2.1 omp-studio 侧

- 项目只是登记的一个目录。`WorkspaceRecord`（`packages/client-contract/src/read-models.ts:476`）只有 `workspaceId`、`name`、`root`、`lastOpenedAt`、`active`、`unavailable`，没有描述、状态和远端地址。
- 工作区登记表按规范路径复用 id。同一路径移除后再登记，`workspaceId` 不变，见 `packages/studio-host/src/workspace-registry.ts` 的 `upsertByPath`。
- `multica.execute` 现有的 11 种写操作都是 issue 级，没有 project 级。每种操作对应一次 CLI 调用。
- `MulticaCli`（`apps/desktop/src/multica-cli.ts`）只用 `spawn(command, argv)`，正文写在私有工作目录的文件里。读超时 20 秒，写超时 60 秒。
- `apps/desktop/src/multica-service.ts` 有读缓存和写后失效，`projects:` 前缀的缓存 60 秒。
- 仓库远端用 `git.remotes.list` 读（`packages/client-contract/src/git.ts:117` 的 `GitRemoteRecord`），只看工作区根仓库。当前分支在 `git.repository.get` 的 `branch`。fork 给 `git.repository.get` 和 `git.execute` 加的 `repositoryPath` 没有加到 `git.remotes.list`。
- 在前台给项目新建对话是 `apps/renderer/src/workbench/AppShell.tsx:2239` 的 `startNewChatInProject`。多窗口模式走 `mdi.store.openFromDirectory({ targetId, workspaceId, draftId })`，停靠模式走同文件 357 行的 `beginDockDraft`。
- 草稿文本存在草稿簿里：`sessionComposerDraftBook(targetId, preview).set(owner, snapshot, meta)`。纯文本转快照用 `snapshotFromText`（`apps/renderer/src/composer/serialize.ts:105`）。
- 会话改名是 `session.history.rename`（`apps/renderer/src/history/useSessionRename.ts:107`）。
- 判断会话是否在运行用 `residentIsRunning`（`apps/renderer/src/sidebar/threadRunning.ts:18`）。
- 对话头部的动作槽在 `apps/renderer/src/conversationWorkspace/Header.tsx:110`，是 `ConversationChromeSurface` 的 `actions`。
- GitHub 有创建合并请求的操作 `pr.create`（`packages/client-contract/src/git.ts:293`）。GitLab 只有读，`HostGitLabService` 只有 `query`。

### 2.2 Multica 侧

以下是按已安装的 CLI（`release-33dc9840`）和本机 multica 源码核对的：

- `multica project create --title … --repo <url>`。`--repo` 可以重复，用来挂 `github_repo` 资源。返回带 `id` 的项目 JSON。
- `multica project resource add <id> --type github_repo --url <url> --default-branch-hint <branch> --label <text>`。
- 没有 `issue claim` 命令。Multica 里的「认领」是 daemon 内部领取排队任务的动作，CLI 不暴露。
- 资源类型只有 `github_repo` 和 `local_directory`。
- 建项目只校验登录，member 可以建。标题不查重。同一个资源重复挂到同一个项目返回 409。
- 项目状态是 `planned`、`in_progress`、`paused`、`completed`、`cancelled`，默认 `planned`。
- `project create` 的描述只有 `--description` 参数，没有 `--description-file`。
- `issue assign` 和 `issue status` 有 `--no-start`。`issue metadata set` 不会触发运行。
- 项目页的路由是 `/:workspaceSlug/projects/:id`，来自本机 multica 源码的 `apps/desktop/src/renderer/src/routes.tsx:171`，和面板已有的任务链接同构。没有在浏览器里实测。
- daemon 跑 agent 时，会话文件由它自己管理，路径在 `~/.multica/pi-sessions/`（`docs/multica-bidirectional.md` 2.2 的探针结果）。omp-studio 的历史目录按会话头里的 `cwd` 归属会话（`packages/studio-host/src/session-catalog.ts:186`），看不到这些会话。这是第 11 节的接力只能重建上下文的原因。
- 本机 multica 源码的 `CLI_AND_DAEMON.md` 把 `omp` 列为 daemon 支持的 agent。`docs/multica-bidirectional.md` 2.1 在 2026-12-17 探到的 family 名单里没有 `omp`。已安装的 daemon 是否支持 `omp` 没有验证。

## 3. 总体设计

### 3.1 两个本地记录

都存在 `<stateRoot>/multica/links.json`，带版本号，临时文件加 rename 写入。

```ts
interface MulticaLinksFile {
  readonly version: 1;
  readonly projects: readonly MulticaProjectLink[];  // 本地项目对应哪个 Multica 项目
  readonly issues: readonly MulticaIssueBinding[];   // 哪条对话在做哪个任务
}

interface MulticaProjectLink {
  readonly workspaceId: WorkspaceId;
  readonly multicaWorkspaceId: string; // Multica 工作区 id
  readonly projectId: string;          // Multica 项目 id，CLI 返回的 id
  readonly via: "created" | "existing";
  readonly resources: readonly MulticaLinkResource[];
  readonly warning?: "remote";         // 远端没挂上。有值时徽标显示 !。只存代码，文案由 Renderer 生成
  readonly createdAt: string;
  readonly updatedAt: string;
}

interface MulticaLinkResource {
  readonly type: "github_repo";
  readonly url: string;
  readonly branchHint?: string;
}

interface MulticaIssueBinding {
  readonly issueId: string;            // CLI 返回的 id
  readonly issueKey: string;           // 显示用，如 SPM-412
  readonly issueTitle: string;
  readonly multicaWorkspaceId: string;
  readonly workspaceId: WorkspaceId;   // 对话所在的本地项目
  readonly draftId: string;            // 认领时就有
  readonly sessionId?: string;         // 首次发送后才有
  readonly createdAt: string;
  readonly deliveredAt?: string;
}
```

约定：

- 一个本地项目只对应一个 Multica 项目，键是 `workspaceId`。一个 Multica 项目可以被多个本地项目关联。
- 记录里不存 token，不存 issue 正文。
- 文件损坏时先把原文件备份成 `.bak`，再当空表起步，沿用 `apps/desktop/src/repo-pool-store.ts` 的做法。

### 3.2 流程与命令

每一步后面标的是原型里的步骤编号。

**A 关联项目**

1. 项目行右键菜单多一项「关联 Multica 项目…」。A1、A2
2. 对话框有两个页签。「新建」的标题默认是项目名，资源自动带出 `git.remotes.list` 里 `origin` 的地址和当前分支。「选已有」列出当前 Multica 工作区的项目，可以勾选补挂远端。A2
3. 新建页签顶部查重。`multica.projects.list` 里有同名项目就提示，并提供一步到位的「关联已有」。A3
4. 新建是两次 CLI 调用：先 `project create`，只带标题；再 `project resource add` 挂远端和默认分支。不在 `project create` 里用 `--repo`：那样第二次调用会因为是同一个资源而返回 409，默认分支就写不进去。第二次失败时关联照常保存，`warning` 设为 `"remote"`，徽标显示 `!`。A5
5. 浮层里的「重试」只重做 `project resource add`。A6

**B 面板跟随项目**

1. 面板的项目筛选默认是当前项目关联的 Multica 项目。B1
2. 当前项目没有关联时，面板顶部给一行提示和「关联当前项目」按钮，打开的是同一个对话框。B2、B3
3. 用户手动改过筛选后以手动为准。`workspaceId` 变化时恢复跟随。B5

**C 认领**

1. 认领按钮可用的条件有四个：任务状态是 `backlog` 或 `todo`；没有指派或指派给当前用户；没有绑定对话；任务所属的 Multica 项目已关联到一个可用的本地项目。其余情况禁用，原因写在按钮下面。C4
2. 点认领先重读任务，发 `multica.issues.get` 并带 `refresh`。读到的状态不满足条件就停，不写任何东西。F3
3. 四次写入：三步状态写入加一条工单评论。前三步先看读模型里是否已经满足，满足就跳过；评论按标记去重（当前登录成员已留下带 `[omp-studio-claim]` 标记的评论就跳过）：

   | 步骤 | 已满足的条件 | 命令 |
   |---|---|---|
   | 指派给你 | `assigneeId` 是当前用户 | `issue assign <id> --to-id <我> --no-start` |
   | 状态改进行中 | `status` 是 `in_progress` | `issue status <id> in_progress --no-start` |
   | 写执行者标记 | metadata 的 `executor` 是 `omp-studio` | `issue metadata set <id> --key executor --value omp-studio --type string` |
   | 留言记录认领 | 有本人带 `[omp-studio-claim]` 标记的评论 | `issue comment add <id> --content-file <临时文件>`（正文写明 OMP Studio 认领、执行者、本地项目与 executor 标记，不含 mention） |

   四步都幂等，所以中途失败后重试是安全的，不会重复指派或重复留言。metadata 在 Multica 网页不展示，评论是给人看的可见动态。F1、F2
   - 解除绑定先在工单下留言 `[omp-studio-release]`，再删本地绑定；留言失败则绑定保留，重试只补留言。Multica 上的指派与状态不变。
   - 「改派给我」指派后留言 `[omp-studio-reassign]`，说明通过 OMP Studio 改派给当前成员。
4. 四步都成功后保存绑定，在任务所属 Multica 项目关联的本地项目里新建对话，预填任务简报，不发送。C5
5. 首次发送拿到 `sessionId` 后补全绑定，并把会话标题改成「任务编号 标题」。C6

**D 交付**

1. 绑定了任务的对话回合结束后，头部出现「交付」。D1
2. 清单有三项：

   | 检查项 | 通过的条件 | 缺项时的动作 |
   |---|---|---|
   | 已提交 | `git.repository.get` 的 `changes` 为空 | 聚焦现有的 Git 面板 |
   | 已推送 | 有 `upstream` 且 `ahead` 为 0 | `git.execute` 的 `push`，没有 upstream 时带 `setUpstream` |
   | 已建合并请求 | `multica.issues.pullRequests.list` 不为空 | GitHub 用 `github.execute` 的 `pr.create`，标题是「编号: 标题」。GitLab 打开外链 |

   GitLab 的外链是 `<仓库网页地址>/-/merge_requests/new?merge_request[source_branch]=<分支>`。仓库网页地址由远端地址换算，实现时核对 `apps/renderer/src/git/` 里已有的换算函数。D2
3. 评论默认取最后一条助手回复，可以改。提交是三次写入：`issue comment add`，`issue status <id> in_review --no-start`，有合并请求时再加 `issue metadata set --key pr_url`。缺合并请求不阻止提交。D3
4. 任务还需要更多工作时，状态可以选「阻塞」或保持「进行中」。

### 3.3 任务简报

纯文本，四段：任务（编号、标题、描述）、评论、要求、交付约定。后两段是固定的：

- 要求：开工前读 AGENTS.md，确认分支和环境。
- 要求：完成后列出改动文件、验证结果和未验证项。
- 交付约定：不要自行提交或推送，等确认后再交付。

简报以纯文本进草稿。issue 的描述和评论是不可信输入：不解析里面的 Markdown，不生成 mention 胶囊，不执行里面的命令。

## 4. 契约

### 4.1 写操作

`MulticaOperation` 加两种，仍然是每种对应一次 CLI 调用：

```ts
| { readonly kind: "project.create"; readonly title: string; readonly repos?: readonly string[] }
| {
    readonly kind: "project.resource.add";
    readonly projectId: string;
    readonly url: string;
    readonly defaultBranchHint?: string;
    readonly label?: string;
  }
```

`MulticaOperationResult` 加 `project?: MulticaProject`，`project.create` 用。

第一期不传描述。CLI 只有 `--description` 参数，和「正文不进 argv」的约定（`multica-integration.md` 5.4）冲突，所以对话框里不放描述框，改为提示用户建好后到 Multica 页面补。CLI 将来提供 `--description-file` 再加。

### 4.2 链接表

```ts
"multica.links.list": EmptyInput;                // 结果 MulticaLinksReadModel
"multica.links.set": MulticaLinkWriteInput;      // 结果 MulticaLinksReadModel
"multica.links.remove": MulticaLinkRemoveInput;  // 结果 MulticaLinksReadModel

interface MulticaLinksReadModel {
  readonly links: readonly MulticaProjectLink[];
  readonly bindings: readonly MulticaIssueBinding[];
}

type MulticaLinkWriteInput =
  | ({ readonly kind: "project" } & MulticaProjectLink)
  | ({ readonly kind: "issue" } & MulticaIssueBinding);

interface MulticaLinkRemoveInput {
  readonly kind: "project" | "issue";
  readonly workspaceId?: WorkspaceId; // kind 为 project 时必填
  readonly issueId?: string;          // kind 为 issue 时必填
}
```

这三个名字只在本机 Host 上有意义，不触发 CLI。

### 4.3 不改的部分

- 不加 `multica.projects.resources.list`。重复挂资源时 CLI 返回 409，Host 把它当成功就够用了。
- `MulticaRuntimeInfo` 不加 `daemonId`。二期的 `local_directory` 才需要。
- `MulticaSettings` 不改。

## 5. 工作分解

| 阶段 | 内容 | 估时 | 依赖 |
|---|---|---|---|
| P0 | 链接表存储 | 0.5 天 | 无 |
| P1 | 项目级写操作和链接读写 | 1 天 | P0 |
| P2 | 关联对话框和项目徽标 | 2 天 | P1 |
| P3 | 面板跟随项目 | 0.5 天 | P2 |
| P4 | 认领编排 | 1.5 天 | P1 |
| P5 | 带预填文本的新对话 | 1.5 天 | P2、P4 |
| P6 | 交付 | 1.5 天 | P5 |
| P7 | 文档和登记 | 0.5 天 | P2 到 P6 |
| P8 | 验证 | 1 天 | P7 |

合计约 10 天。P2 和 P4 在 P1 之后可以并行。原型步骤和阶段的对应：A 在 P2，B 在 P2 和 P3，C 在 P4 和 P5，D 在 P6，F1 到 F3 在 P4，F4 在 P2。

### P0：链接表存储（0.5 天）

目标：一个可靠的本地文件读写。

落点：

- 新增 `apps/desktop/src/multica-links-store.ts`。
- 新增 `apps/desktop/test/multica-links-store.test.ts`。

要点：

- `MulticaLinksStore` 的方法：`list`、`putProject`、`putIssue`、`removeProject`、`removeIssue`、`findIssueByDraft`。
- 写入串行化，临时文件加 rename，做法同 `multica-service.ts` 里的 `MulticaSettingsStore`。
- 校验只在这里做一次。`workspaceId`、`projectId`、`issueId` 缺失的条目丢弃，其余保留。`version` 不是 1 的文件当空表处理，原文件备份成 `.bak`。

测试：

- 读写往返。
- 同一个 `workspaceId` 再存是覆盖，不是追加。
- 按 `issueId` 删除绑定，按 `draftId` 找到绑定。
- 文件损坏时备份成 `.bak` 并返回空表。

### P1：项目级写操作和链接读写（1 天）

目标：契约和 Host 服务支持项目级写操作，能读写链接表。

落点：

- `packages/client-contract/src/multica.ts`：4.1 和 4.2 的类型。
- `packages/client-contract/src/operations.ts`：查询表、输入表、结果表各加名字。
- `packages/host-client-api/src/services.ts`：`HostMulticaService` 加 `links`、`setLink`、`removeLink`。
- `packages/host-client-api/src/facade/multica.ts`：两个名单各加名字，补分发。
- `apps/desktop/src/multica-service.ts`：
  - `execute` 加 `project.create` 和 `project.resource.add` 两个分支。
  - 链接的读写委托给 `MulticaLinksStore`。读结果进缓存，键是 `links`，写后失效。
  - 输入校验在参数组装处：`title` 去掉空白后非空，`url` 非空。
- `packages/client/src/reducer.ts`：`SENSITIVE_COMMANDS` 加 `multica.links.set` 和 `multica.links.remove`。
- `packages/testkit/src/fixtures.ts`：给新名字补输入和结果。

要点：

- `project.create` 成功后失效 `projects:` 缓存。
- `project.resource.add` 遇到「已经挂过」要当成功。实现时用真实 CLI 重复挂一次，记下确切的报错文本再做匹配；匹配的是 CLI 的 stderr，不是猜测的字符串。
- 新增 query 和 command 只改契约、分发和实现，不写边界校验器。

测试：扩展 `apps/desktop/test/multica-service.test.ts`。

- `project.create` 的参数：`--repo` 按顺序出现，没有 `--description`。
- `project.create` 返回的 `id` 进了结果的 `project`。
- `project.resource.add` 的参数。
- 重复挂资源报错时返回成功。
- `multica.links.set` 之后 `multica.links.list` 立即读到新值；`multica.links.remove` 之后读不到。

### P2：关联对话框和项目徽标（2 天）

目标：原型 A1 到 A6 和 F4。

落点：

- 新增 `apps/renderer/src/multica/MulticaLinksProvider.tsx`。它读 `multica.links.list`，对外提供 `projectLink(workspaceId)`、`issueBindingBySession(sessionId)`、`issueBindingByDraft(draftId)` 和 `refresh()`。预览模式读 fixture。
- 新增 `apps/renderer/src/multica/MulticaLinkDialog.tsx` 和 `multicaLink.css`。
- 新增 `apps/renderer/src/multica/MulticaProjectBadge.tsx`，是项目行上的徽标和浮层。
- 新增 `apps/renderer/src/multica/multicaLink.ts`，放纯函数：`findDuplicateProject`、`detectLinkResource`、`buildLinkSteps`。
- `apps/renderer/src/preview/multicaPreview.ts` 加 `previewMulticaLinks`。
- 接缝：第 6 节的 S1 到 S6、S8、S10。

对话框要点：

- 打开时并行读四样：`multica.status.get`（当前用户和工作区）、`multica.projects.list`、`git.remotes.list`、`git.repository.get`。
- 项目不是 git 仓库时，资源一栏写「未检测到远端」，新建时不带 `--repo`。
- 进行中禁用页签和确认按钮，底部显示当前步骤。
- 关联已有时，补挂远端遇到「已经挂过」也算成功。
- 预览模式下对话框可以打开和切换页签，确认按钮禁用并说明原因。

徽标要点：

- 徽标点开是浮层：项目名、未完成数，动作有「打开任务面板」「在 Multica 打开」「解除关联」。有 `warning` 时多一个「重试挂载」。
- 「在 Multica 打开」用 `requestMulticaIssue`（`apps/renderer/src/multica/multicaNavigation.ts`）导航到项目页。路由见 2.2，实现时先在嵌入页面里验一次。
- 项目目录不可用时徽标显示 `!`，关联保留。F4
- 「解除关联」只删本地记录，不动 Multica 上的项目。

测试：新增 `apps/renderer/src/multica/MulticaLinkDialog.test.tsx`。

- 新建：两条命令按顺序发出，成功后保存关联。
- 有同名项目：显示提示；点「关联已有」只发挂资源和保存关联。
- 第二条命令失败：保存带 `warning` 的关联，浮层出现重试；重试只发一条 `project.resource.add`。
- 预览模式：确认按钮禁用并说明原因。
- 同一挂载的页面 `zh → en → zh`，对话框内容和已填的标题不变。

### P3：面板跟随项目（0.5 天）

目标：原型 B1 到 B5。

落点：

- `apps/renderer/src/multica/MulticaIssuesPanel.tsx`。
- 接缝：S7。

要点：

- 面板加可选属性 `workspaceId`。有值且该项目已关联时，初始的项目筛选设为关联的项目，标题栏显示项目名和未完成数。
- 未关联时显示提示条和「关联当前项目」按钮。
- 用户改过筛选后记一个手动标记。`workspaceId` 变化时清掉，恢复跟随。
- 新建的 Multica 项目还没有任务时，面板如实显示为空，不回退到别的项目。

测试：扩展 `apps/renderer/src/multica/MulticaIssuesPanel.test.tsx`。

- 已关联的项目下，列表查询带关联的 `projectId`。
- 切到未关联的项目时出现提示条。
- 手动改筛选后再切换项目，恢复跟随。

### P4：认领编排（1.5 天）

目标：原型 C1 到 C5 的命令部分，以及 F1 到 F3。

落点：

- 新增 `apps/renderer/src/multica/multicaClaim.ts`。
- `apps/renderer/src/multica/MulticaIssuesPanel.tsx`：详情底部加三个动作和认领进度。

`multicaClaim.ts` 的函数：

- `claimBlockReason(issue, me, binding, project)`：返回原因代码，共六种，分别是指派给别人、指派给 Agent、状态不对、已有对话、项目未关联、项目目录不可用。`project` 是 `{ linked, available }`。
- `planClaimSteps(issue, me)`：返回还没满足的步骤。
- `runClaim(client, issue, me, onStep)`：先重读任务并重算条件，再依次发 `multica.execute`。每一步的结果交给 `onStep`，失败就停在那一块。
- `buildTaskBrief(issue, comments)`。

面板要点：

- 三个动作并排：认领、派给 Agent、在 Multica 打开。
- 「派给 Agent」复用现有的指派操作，发 `issue.assign` 且 `noStart` 为 `false`。确认框写明会排队一次无人值守运行。
- 认领进行中显示四步进度（含「在 Multica 留言记录认领」）。失败时已完成的不重做，「重试」只补没完成的，「取消」留在当前状态。
- 认领成功后发 `multica.links.set` 保存绑定，带 `draftId`。
- 预览模式下认领按钮禁用，原因是「演示数据不能认领」，沿用 `multica-integration.md` 5.5 的文案。

测试：新增 `apps/renderer/src/multica/multicaClaim.test.ts`。

- 六种原因各返回对应的代码。
- 已满足的步骤被跳过：已指派给我的任务只发后两条命令。
- 第二步失败后重试，只发后两步。
- 重读发现已被别人认领：一条写命令都不发。
- 简报包含编号、标题、描述和评论，末尾是要求段。

### P5：带预填文本的新对话（1.5 天）

目标：原型 C5 的后半和 C6。这是接缝最重的一步。

落点：

- 接缝：S3、S4、S7。
- 新增 `apps/renderer/src/multica/useIssueBindingSync.ts`。

要点：

- `AppShell.tsx` 在 `startNewChatInProject` 之后插入 `startSeededChatInProject(project, seed)`。它先调用 `startNewChatInProject` 打开草稿，再把 `snapshotFromText(seed.text)` 写进这个草稿，`meta.titlePreview` 设成 `seed.title`。
- 多窗口模式下 `draftId` 由调用方生成，可以直接拿到。停靠模式下要先核对 `beginDockDraft` 返回的 `DockScope.session`（形如 `draft:<id>`）和草稿簿 owner 的对应关系。核对之前不要假设可以切掉前缀。
- 绑定补全交给 `useIssueBindingSync`。它监听草稿簿的会话绑定，拿到 `sessionId` 后发 `multica.links.set` 补上 `sessionId`，并发 `session.history.rename` 把标题设成「编号 标题」。
- 预览模式下不发命令，切到演示项目并显示演示用的预填文本。

测试：

- `multicaClaim.test.ts` 里测编排：认领成功后按顺序保存绑定、调用 `onStartSeededChat`，参数里的标题是「编号 标题」。
- `useIssueBindingSync`：草稿绑定到会话后，补全和改名各发一次。

### P6：交付（1.5 天）

目标：原型 D1 到 D3。

落点：

- 新增 `apps/renderer/src/multica/multicaDeliver.ts`：`deliverChecks`、`deliverCommentDraft`、`mergeRequestTitle`、`gitlabNewMergeRequestUrl`。
- 新增 `apps/renderer/src/multica/MulticaDeliverDialog.tsx` 和 `MulticaDeliverButton.tsx`。
- `apps/renderer/src/multica/MulticaIssuesPanel.tsx`：详情里加「关联对话」卡片。
- 接缝：S9。

要点：

- 交付按钮出现在对话头部的动作槽里。条件是这条对话绑定了任务、回合已结束、还没有交付。
- 「关联对话」卡片显示对话状态，回合结束且未交付时标「待交付」，点「打开对话」跳回会话。
- 评论草稿取最后一条助手回复，截断到 8000 字，做法同旧设计 6.4。
- 提交时三条命令的顺序是固定的。缺合并请求时只有前两条。
- 用户在对话框里改过的评论在重渲染时不能被冲掉。

测试：新增 `apps/renderer/src/multica/multicaDeliver.test.ts`。

- 三项判定各有通过和不通过两种。
- 评论草稿取最后一条助手回复，超长时截断。
- 合并请求标题和 GitLab 外链的格式。
- `zh → en → zh` 之后，改过的评论还在。

### P7：文档和登记（0.5 天）

- 接缝随阶段登记。每个阶段把自己的接缝写进 `doc/fork-seams.md` 的「Multica 项目关联与任务认领」一节，和代码在同一个提交里。
- 收尾时核对第 6 节的 11 处都登记了。现有的 Multica 面板在 `AppShell.tsx`、`NavRail.tsx`、`shellState.ts`、`facade.ts` 等上游文件里的改动没有 `[fork-seam]` 标记，也没有登记，这一步一起补。
- `doc/feature-index.md`：Multica 工单面板一行补上关联、认领、交付和新文件。
- `docs/multica-integration.md`：第 6 节顶部加修订说明，指向本计划。
- `docs/README.md`：把 `multica-integration.md` 的描述改成「链路 A、B 和人工认领已实现，自动认领待做」。

### P8：验证（1 天）

内容见第 10 节。

## 6. 上游接缝

实施后的实际接缝和这张表有出入：S3、S5、S6、S7 落空，`AppShell.tsx` 多了几处。以 `doc/fork-seams.md` 的「Multica 项目关联与任务认领」一节为准，差异的原因见 12.1。

fork 自有的逻辑都放新文件。下面是不得不动上游文件的地方，每处插入都带 `[fork-seam]` 标记，并登记进 `doc/fork-seams.md`。

| 编号 | 文件 | 锚点 | 内容 |
|---|---|---|---|
| S1 | `packages/client-contract/src/operations.ts` | 查询表 `multica.settings.get` 之后，输入表和结果表 `multica.settings.set` 之后 | 三个名字和类型。插入。热点文件 |
| S2 | `packages/client/src/reducer.ts` | `SENSITIVE_COMMANDS` 里 `"multica.settings.set": true` 之后 | 两个链接命令，值为 `true`。插入 |
| S3 | `apps/renderer/src/workbench/types.ts` | `onMoveProject?` 之后 | `onMulticaLink?`、`onStartSeededChat?`。插入 |
| S4 | `apps/renderer/src/workbench/AppShell.tsx` | `startNewChatInProject` 定义之后；chrome 对象的 `onMoveProject` 之后；`<MoveProjectDialog …>` 挂载处之后 | `startSeededChatInProject`；两个回调；`<MulticaLinksProvider>` 和 `<MulticaLinkDialog>`。插入 |
| S5 | `apps/renderer/src/sidebar/directory/view.ts` | `RowAction` 联合的末尾 | `"multicaLink"`。改已有行 |
| S6 | `apps/renderer/src/sidebar/directory/DirectoryRowMenu.tsx`、`useDirectoryActions.ts` | project-head 分支的「移除」之后；`project()` 里的 `remove` 之后 | 菜单项和分发。插入。远程目标的项目禁用，原因是「远程项目暂不支持」 |
| S7 | `apps/renderer/src/workbench/WorkbenchCanvas.tsx` | `MulticaIssuesPanel` 挂载处（3632 行） | 传 `workspaceId` 和 `onStartSeededChat`。插入。热点文件 |
| S8 | `apps/renderer/src/sidebar/directory/ProjectHeaderRow.tsx` | 项目名之后 | `<MulticaProjectBadge>`。插入 |
| S9 | `apps/renderer/src/conversationWorkspace/Header.tsx` | `actions` 里 `<ConversationWindowActions … />` 之前 | `<MulticaDeliverButton>`。插入 |
| S10 | `apps/renderer/src/i18n/locales/zh.ts`、`en.ts` | `forkExt` 段 | `forkExt.multica.*`，是菜单项和禁用原因的文案。插入。热点文件 |
| S11 | `packages/testkit/src/fixtures.ts` | multica 段 | 新名字的 fixture。插入 |

`packages/host-client-api/src/services.ts` 和 `facade/multica.ts` 里已经有 fork 的接缝，这次只在既有的成员上加方法，不新增插入点。

### 依赖的上游符号

除词典键外，这些名字改了都会被类型检查发现：

- **对话**：`AppShell.tsx` 的 `startNewChatInProject`、`beginDockDraft`、`mdi.store.openFromDirectory`；`composer/draftStore.ts` 的 `sessionComposerDraftBook` 和 `ComposerDraftBook.set`、`bindSession`、`subscribePresence`；`composer/serialize.ts` 的 `snapshotFromText`；`workbench/types.ts` 的 `SelectedProject`、`DockScope`。
- **会话状态**：`sidebar/threadRunning.ts` 的 `residentIsRunning`；`session.history.rename`。
- **Git**：`git.remotes.list`、`git.repository.get`、`git.execute` 的 `push`、`github.execute` 的 `pr.create`。
- **Multica 面板已有的**：`waitReceipt`、`hostErrorMessage`（`apps/renderer/src/hostError.ts`）；`useI18n` 的 `resolvedLanguage`；`usePreviewMode`。

### 约定

- 同步上游之后按 `doc/fork-seams.md`「同步上游后」的四步走：合并、跑检查、跑 fork 自己的测试、核对锚点。
- fork 的测试不进 `scripts/core-suites.mjs`。desktop 的测试先构建再跑 `node --test apps/desktop/dist/test/multica-*.test.js`；renderer 的在 `apps/renderer` 下跑 `npx vitest run src/multica`。
- 改了词典要跑 `i18n.test.ts`。

## 7. 生命周期与边界

- **只支持本机项目。** SSH 和 WSL 目标上的项目，菜单项禁用。链接表只存本机 Host，记录里的 `workspaceId` 是本机工作区登记表的 id。
- **多窗口。** 链接表在 Host 进程里，多个窗口共享。写入后 `multica.links.list` 的缓存失效，其他窗口下次读到的就是新值。
- **项目被移除。** 不清链接。同一路径重新登记会复用 `workspaceId`，关联自动恢复。
- **任务所属的 Multica 项目没有关联本地项目。** 认领按钮禁用，原因是「先关联一个本地项目」，旁边给一个「关联…」按钮，打开对话框的「选已有」页签并预选这个 Multica 项目。
- **关联的本地项目目录不可用。** 徽标显示 `!`，关联保留，面板照常显示任务。认领按钮禁用，原因是目录不可用。
- **绑定的对话被删除。** 绑定保留，卡片显示「对话不存在」，提供「解除绑定」。
- **应用重启。** 不做任何自动动作。面板和会话头部按当前状态显示。
- **预览模式。** 不写 Host。徽标、面板、对话框、交付都用 fixture。关联确认、认领、交付的提交全部禁用并说明原因。
- **国际化。** fork 自有文件沿用 Multica 面板的做法，`copy(cn, en)` 加 `resolvedLanguage`。`docs/localization.md` 允许已有的内联双语 helper 留在所属界面，条件是使用时取当前语言。进入上游文件的文案（菜单项、禁用原因）走 `forkExt` 词典。写进链接表的只有代码，不存文案。
- **安全。** Token 不读取、不返回，`mul_` 的脱敏已经有了。issue 的描述和评论按不可信输入处理，见 3.3。Renderer 不直接请求 Multica。
- **架构约束。** 不改 Runtime overlay 和接缝补丁。不把演示数据写进 Host、client-contract、transport 或 reducer。不新增校验器。

## 8. 风险与取舍

| 风险 | 说明 | 对策 |
|---|---|---|
| 重复项目 | Multica 的标题不查重，服务端不拦 | 对话框查重并置顶提示；「关联已有」一步到位 |
| 多步写入不是原子的 | 建项目成功、挂资源失败；认领写入中途失败 | 每一步幂等；已完成的保留；重试只补没完成的 |
| 和 daemon 双跑 | 指派给 Agent 的任务，daemon 会自己执行 | 认领按钮禁用并写明原因。第一期不做旧设计里的三种放宽 |
| 两台设备同时认领 | 先读后写之间有几秒窗口。同一账号在另一台设备上也满足「指派给我」 | 第一期接受。本地绑定保证同一台设备不会重复认领。P5 的租约可以彻底解决 |
| 预填通道依赖上游内部结构 | 草稿簿 owner 的取法没有现成入口 | 接缝登记；P5 的第一步先核对；名字改了类型检查会报 |
| 远端只看根仓库 | 多仓库工作区里，嵌套仓库的远端挂不上 | 第一期只挂根仓库。要挂多个，等 fork 给 `git.remotes.list` 加 `repositoryPath` |
| GitLab 没有建合并请求的 Host 能力 | `HostGitLabService` 只有读 | 用外链打开新建页。Host 侧的能力留给以后 |
| 没有运行记录 | 认领通道在 Multica 里只有评论和状态 | 确认框和文档写明。要运行记录就走 Agent 通道 |
| 热点文件的接缝 | `operations.ts`、`WorkbenchCanvas.tsx`、词典、`AppShell.tsx` | 每处都是插入。同步上游时按第 6 节核对 |
| 「已经挂过」的报错文本 | 靠匹配 CLI 的 stderr，CLI 自动更新后可能变 | 匹配不到时如实报错，不误判成功 |

## 9. 待确认问题

| # | 问题 | 默认 | 依据 |
|---|---|---|---|
| 1 | 认领后要不要自动发送 | 不自动，停在预填 | 人在环内。先改范围的任务占多大比例没有数据，做出来后再看 |
| 2 | 要不要把任务指派给当前用户 | 要 | Multica 的「我的任务」按指派人工作。指派给成员不触发运行 |
| 3 | 对话框默认停在哪一页签 | 「新建」，有同名项目时横幅置顶 | 新项目是这次需求的出发点。老项目一步切到「关联已有」 |
| 4 | 缺合并请求能不能交付 | 能，只提示 | 有的任务本来就没有代码改动 |
| 5 | 描述框 | 第一期不做 | CLI 没有文件参数 |
| 6 | `claim*` 设置字段 | 保留，第一期不读不写 | 它们是旧设计 P5 的配置。删不删等 P5 立项时再定 |
| 7 | 接力 | 二期 | 依赖 daemon 分支命名的约定，现在还没有契约 |
| 8 | 入口放哪 | 项目行右键菜单，加面板里的提示条 | 首页项目卡不做 |

## 10. 验证计划

自动检查：

- `npm run check -- --fast`：架构、选择器、动效、类型。
- `npm run check -- --only desktop`，然后 `node --test apps/desktop/dist/test/multica-*.test.js`。
- `npm run check -- --only renderer`，然后在 `apps/renderer` 下跑 `npx vitest run src/multica`。
- 改了词典：跑 `i18n.test.ts`。
- 同步上游之后：`node scripts/check.mjs --only arch`。

测试只写用户能感知的行为和真实会出的问题，清单在各阶段里。不写校验器测试，不为内部结构写快照测试。

手工验收在真实 Host 和真实 CLI 下做，顺序同原型：

1. 关联已有项目。到 Multica 页面确认该项目多了一个资源。再点一次「关联已有」，不报错。点徽标里的「在 Multica 打开」，嵌入的页面打开的是这个项目。
2. 对一个在 Multica 里已有同名项目的本地项目打开对话框，看到重名提示。
3. 让挂资源失败，比如临时把分支提示改成非法值。徽标变成 `!`，点「重试挂载」后恢复，项目列表里没有多出项目。
4. 切到一个没关联的项目，面板出现提示条。点「关联当前项目」，打开的是同一个对话框。
5. 手动改筛选，再切换项目，筛选恢复跟随。
6. 认领一条任务。到 Multica 页面确认任务指派给自己、状态是进行中、metadata 里有 `executor`。
7. 把一条任务指派给 Agent，并确认本机 daemon 在线。认领按钮禁用，原因写明会由 daemon 执行。
8. 认领后输入框里是任务简报，对话没有开始。改一下简报再发送，一切正常。
9. 会话标题是「编号 标题」。任务详情的「关联对话」卡片能跳回会话，会话头部的交付按钮能打开清单。
10. 交付。到 Multica 页面确认评论已发、状态是待评审、合并请求出现在任务上。
11. 认领途中断网。已完成的步骤保留，重试只补剩下的。到 Multica 页面确认没有重复指派。
12. 在另一台设备上先把任务认领走，再在本机点认领。本机没有写入任何东西，按钮禁用并提示。
13. 在同一挂载的页面做 `zh → en → zh`。对话框、预填文本、改过的评论都不丢。
14. 预览模式下，关联确认、认领、交付的提交全部禁用并说明原因。

## 11. 二期：接力

目标：Agent 通道跑完的任务，能在 omp-studio 里接着做。对应原型 E1 到 E3。

- 入口在运行记录卡片上。条件是运行已完成，任务没有绑定对话。
- 点击后把结果分支检出到一个新的会话 worktree，不动用户当前的目录。创建 worktree 用上游已有的 `worktrees.session.create`。
- 预填内容是任务简报加上一轮运行输出，输出来自 `multica.issues.runMessages.list`。
- 和认领保持同一个节奏：预填，不自动发。

开工前要先确认的事：

- **结果分支的名字。** 源码注释里的形式是 `agent/<agent>/<issue-key>`，但这不是契约，CLI 的运行记录里也没有字段直接给出分支名。要么从运行输出的文本里取，要么请 Multica 侧在运行记录里加字段。
- **本地仓库里还没有这个分支。** `github_repo` 模式的运行发生在 daemon 的克隆里，要先 fetch。
- **这不是续聊。** daemon 的 omp 会话在它自己的目录里，omp-studio 看不到，只能用运行日志重建上下文。要真正打通，得在 Multica 或 OMP 一侧约定会话的存放位置，那是上游的工作。

## 12. 实施记录（2026-12-20）

P0 到 P7 的代码都已落地，没有提交。自动检查全部通过：`npm run check -- --only desktop`、`npm run check -- --only renderer`；fork 自己的测试里，desktop 的 Multica 测试 41 个、Renderer 的 Multica 与侧栏测试 62 个全部通过。第 10 节的手工验收还没有做。

### 12.1 和本计划不一致的地方

| 处 | 计划 | 实际 | 原因 |
|---|---|---|---|
| 新建项目 | `project create` 带 `--repo`，再 `project resource add` 补分支 | `project create` 只带标题，远端和默认分支都由 `project.resource.add` 挂 | 带 `--repo` 之后第二次调用会因为资源已存在返回 409，默认分支写不进去 |
| `warning` 的值 | `"branch-hint"` | `"remote"` | 它表示的是「远端没挂上」，旧名字只说了其中一种情况 |
| 徽标 | 点徽标打开浮层 | 徽标只是标记；浮层从项目行的菜单打开 | 上游项目行在悬停时会藏起标记、显示动作按钮，徽标点不到 |
| 接缝 S3、S5、S6、S7 | 改 `workbench/types.ts`、`sidebar/directory/view.ts`、`useDirectoryActions.ts`、`WorkbenchCanvas.tsx` | 这四个文件都没有改 | 面板自己从 `useExecutionTarget()` 读当前项目；项目菜单用窗口事件请 shell 开对话框；shell 的两个回调登记在关联表的 store 上，不穿过工作台 |
| 交付评论 | 默认取最后一条助手回复 | 默认为空，由用户写 | 会话头部拿不到对话正文，要新开一条读取路径，第一期不做 |
| 合并请求 | GitHub 用 `pr.create` 直接建 | 两种 forge 都只打开新建页；GitHub 打开比较页 | 交付对话框读不到默认分支，`pr.create` 需要它 |
| `pr_url` | 交付时写进 metadata | 不写 | 对话框不建合并请求，拿不到地址；Multica 靠标题里的任务编号自己关联 |
| 交付入口 | 只在会话头部 | 会话头部和任务详情的「关联对话」卡片 | 会话头部在部分布局下不出现 |
| 预览下的预填 | 切到演示项目并显示演示用的预填文本 | 只切到演示项目，不预填 | 预览的草稿存储不走真实草稿簿 |

### 12.2 实施中定下来的几件事

- 「派给 Agent」是 `issue.assign` 且不带 `--no-start`，先在行内说明会排队一次无人值守运行，再确认。
- 任务指派给 Agent 或小队时，认领按钮禁用并写明会由 daemon 执行，同时提供「改派给我」。指派给别的成员也是禁用加「改派给我」。
- 任务所属的 Multica 项目没有关联本地项目，或本地目录不可用，认领按钮禁用并写明原因。
- 关联到另一个 Multica 工作区的项目时，面板不跟随，提示并提供「切换过去」。
- 关联操作浮层里的「打开任务面板」会先把该项目切成当前项目，再打开工单面板。
- 绑定在对话打开之后才保存，用的是 shell 实际打开的那个草稿 id。

### 12.3 顺带修掉的一个旧问题

`apps/desktop/test/multica-service.test.ts` 里「`--suppress-agent`」那条测试在实施前就是失败的：它用 `find` 找带 `comment` 和 `add` 的调用，先找到了状态探测用的 `issue comment add --help`。现在跳过 `--help` 那一次。

### 12.4 没有验证的部分

- 真实环境下的整条流程：关联、认领、预填对话、绑定补全、改标题、交付。都只有单元测试和界面测试。
- 停靠模式（非多窗口）下预填文本是否真的进了输入框。代码依赖 `draft:<key>` 这个约定，计划第 5 节 P5 要求实现时先核对，只核对了源码里的三处用法，没有在运行的界面里看。
- `project.resource.add` 重复挂载时的报错文本。按 Multica 源码，CLI 输出 `Request conflict: this resource is already attached to the project`，匹配的是 `already attached`；没有用真实 CLI 触发过。
- 会话头部在哪些布局下出现。交付按钮挂在 `ConversationFloatingHeader` 上，没有逐个布局确认。

### 12.5 实测后的修复：认领之后不出现「交付」（2026-12-21）

**现象。** 用户在真实环境里认领任务，对话在该项目里新建并发送、执行完成，会话头部和任务卡都没有出现「交付」。三次认领（SPM-18、SPM-20、SPM-21）都一样：`links.json` 里三条绑定都有 `draftId`，都没有 `sessionId`。交付入口要按会话 id 找到绑定才出现，所以两处都不出现。

**原因。** 原来的 `useMulticaIssueBindingSync.ts` 等草稿簿发来 presence 通知，再去读 `book.getRecord(draftId)?.boundSessionId`。真实的发送顺序让这两步都落空：

1. 发送时输入框被清空。空草稿会被草稿簿直接删掉记录（`composer/draftStore.ts` 的 `set`，`snapshotIsEmpty` 那个分支）。
2. 会话建立后，上游调用 `bindSession(draftId, sessionId)`。记录已经不在，`bindSession` 提前返回：会话 id 只进了草稿簿内部的别名表，不发通知。
3. 紧接着的 `promoteToHistory` 把别名也清掉。

草稿和会话的对应关系只存在于 `bindSession` 被调用的那一刻，事后读不到。当时的单测在草稿还有文字时就绑定，而且没有调用 `promoteToHistory`，所以没有发现。

**修复（只改 fork 自有文件）。**

- `useMulticaIssueBindingSync.ts` 不再订阅 presence、不再读记录。它给草稿簿的 `bindSession` 包一层，每个簿只包一次；原函数执行完后，如果有等待补全的绑定且 `draftId` 相符，就走原来的保存和改标题。
- 依据的三件事已核对：草稿簿是普通对象，没有被 freeze；上游 6 处绑定调用都走公开方法 `bindSession`；方法体只用闭包变量。详见 `doc/fork-seams.md`「依赖的上游符号」。

**同一轮顺带改掉的两处。**

- 任务卡上加了「解除绑定」。只删本地记录，不动 Multica 上的任务；已交付的绑定不给解除。它也是旧绑定的出路：那三条绑定的草稿记录已经没了，补不回来，解除之后重新认领即可。
- 认领条件放宽了一条：任务在进行中、指派给当前用户时可以再认领。原来这种情况会被判成「状态不对」，后果是第三步写入失败后点「重试」没有反应，解除绑定后也走不到「继续」。

**测试。**

- 原来那条单测改成真实顺序：预填、发送时清空草稿、绑定、提升为历史。把修复前的实现放回去跑，这条测试和「只包一次」那条会失败；换回修复后的实现，全部通过。
- 新增：草稿还有文字时就绑定；挂载两次只包一次、全部卸载后不再监听；解除绑定只发 `multica.links.remove`、不写 Multica，之后「继续」不重复任何写入；已交付的绑定不给解除；第三步失败后重试能跑完；会话头部的交付按钮在绑定拿到会话 id 之后才出现、运行中禁用、交付后消失。
- Renderer 的 Multica 与侧栏测试 68 个通过。`npm run check --only renderer` 在同样的代码上先失败两次（56 个文件全部报 `Vitest failed to find the current suite`），之后两次通过；单 worker 跑同一批核心文件通过。原因没有定位。

**仍然没有验证的部分。**

- 修复后的真实流程：认领、发送、绑定补上会话 id、会话标题变成「编号 标题」、两处出现「交付」。
- 会话头部的交付按钮是否在用户实际使用的布局里渲染。
- 那三条旧绑定还在 `links.json` 里。更新后到任务卡上点「解除绑定」，或者关掉应用后手动删掉这三条 `issues` 记录。

### 12.6 执行中的 Agent 运行（2026-12-21）

**现象。** Agent 正在执行的任务，面板里看不出来。Multica 页面显示「运行中」和实时步骤，omp-studio 的详情只有状态 chip，认领条写「会由 daemon 无人值守执行」，动态区只有创建一条。用户会以为任务没在执行，去改派、再派发或者再 @ 一次。

**原因。**

- 运行记录只在两种情况下渲染：有带 `sourceTaskId` 的产出评论，或者有看得见的触发评论。`direct` 和 `quick_create` 运行没有触发评论，执行期间也还没有产出评论，所以整个执行期间没有位置放它。这是提交 `3d425eec` 定下的规则，当时没有为进行中的运行另找位置。
- 认领条的文案只看指派人的类型。运行中、已结束、Agent 空闲，三种情况是同一句话。

**用 CLI 核对过的事实（release-33dc9840）。**

- `issue comment list` 加 `--roots-only`、`--thread`、`--recent` 都不返回 `source_task_id`，`--compact` 也会去掉它。Host 读评论时恒带 `--compact`，所以「按 `sourceTaskId` 把运行挂到产出评论」在真实数据上一次也没有命中过，只在测试夹具里成立。
- `issue runs` 是唯一按工单给出运行状态的命令，本机 200–300ms。CLI 没有 watch 或 stream。
- `agent list` 的 `status` 是 Agent 级的状态，Host 缓存 5 分钟且没有强制刷新的入口；`daemon status` 的 `active_task_count` 在运行进行中读到 0。两个都不能用。
- `issue comment add` 没有 `--suppress-agent`，评论里 @Agent 选不了「本次不会开始」。

**改动。** 只动了 Renderer、预览夹具和文档，Host 与契约没有改。

- 归属：没有触发评论的运行，按「同一个 Agent、在运行期间发出的根评论」挂到产出评论上。挂不上的终态运行照旧不显示；进行中的运行放到动态区顶部的「进行中的运行」条里，并计入动态数。
- 详情头加一个「执行中」chip，写明 Agent 和已运行时长。计时放在单独的叶子组件里，每秒只重绘它自己。
- 刷新：详情里有进行中的运行、面板可见时，每 25 秒读一次 runs。读到运行结束的那一轮，同时重读评论和工单，再强制看一次，防止紧接着的重试被漏掉。页面或面板重新可见时立即读一次。会触发运行的写操作（不带 `--no-start` 的指派、会启动运行的 @ 评论）之后，以 3 秒间隔至多看 5 次，等 daemon 领取。
- 认领条：指派给 Agent 且运行在执行时，文案改成正在执行，「派给」禁用并说明原因，「改派给我」先确认。改派之后运行还在跑，认领被拒绝，新增原因 `agent-running`。认领前除了重读任务，再读一次运行。
- 其他写入口：状态改成 done、cancelled、backlog 先确认；勾了「指派后启动 Agent」且运行在执行时，指派下拉里不出现 Agent 和小队；@Agent 的评论发送前确认。

**和已有决定不一致的地方。**

- 性能计划的「不引入后台轮询」和集成文档的「列表刷新按需，不轮询」：工单详情现在有上面说的条件轮询，两处文档同次修订。
- 「无触发评论的 `direct`/`quick_create` 不进评论流」：进行中的运行是例外。它不进评论流本身，放在评论流上方的条里。
- 第 33 行把「没有活跃运行时可以认领」列为第一期不做。现在做了更严的一半：有活跃运行就拒绝。

**测试。**

- Renderer 的 Multica 与侧栏测试 79 个通过，其中新增 11 个：chip 与置顶条、中英文原地切换、运行结束后挂到产出评论、25 秒刷新与结束后的重读、页面隐藏时暂停、状态收尾确认、@ 评论确认、指派下拉过滤、认领条的运行中文案与改派确认、认领前读运行。
- 12.5 里没有定位到原因的 `Vitest failed to find the current suite`，在这台机器上是从盘符小写的目录（`c:\...`）启动造成的，从 `C:\...` 启动就正常。

**没有验证的部分。**

- 真实 Multica 上的完整流程：面板开着的时候派发一次运行，看它出现、计时、结束，最后挂到产出评论上。
- 改派会不会影响进行中的运行；状态改成终态会不会中断运行；同一个 Agent、同一张工单再指派一次，服务端会不会去重。这些都是写操作，没有试探。界面按「改派不停止运行」处理。
- daemon 领取一次运行通常要多久。3 秒乘 5 次是估计。
- 运行还没结束，Agent 就先发了评论的情况：那条评论会让运行提前离开置顶条，挂到评论下面。

### 12.7 运行消息改为步骤流（2026-12-21）

**现象。** 展开「消息记录」看到的是一行一条原始消息：思考被切成逐 token 的片段（一段 427 条消息的运行里占 388 条），`tool_use` / `tool_result` 只有类型名、内容为空；长运行的全量消息超过 Host 默认 4 MiB 的输出上限，报「Multica 输出超过安全上限」。Host 只映射了 `content`，工具名、调用 id、参数、输出都没有带到 Renderer。

**改动。**

- Host：`runMessages` 映射补 `tool`、`callId`、`input`、`output`、`outputTruncated`；`run-messages` 输出上限单独设为 64 MiB（实测 40 分钟运行全量 5.0 MB、约 2 KB/s）。`MulticaRunMessage` 契约加这五个可选字段。其他 query 与写入口不变。
- Renderer：新增 `multica/multicaRunSteps.ts`，把消息整理成步骤。连续思考片段折成一行「思考片段 N 条」；`tool_use` 一行，工具名做成色块徽章（Bash 琥珀；Read、Write、Edit 蓝；Grep 绿；Glob、Skill、Agent、ToolSearch 和 Think 强调色；text 消息也带绿底；未列出的工具给中性底色），摘要取参数里最有信息量的一项（命令、路径、搜索模式）；对应的 `tool_result` 按 `callId` 并进这一行，不再单独成行；文本消息一行。列表默认只显示最近 9 步，上方「显示前面的 N 个步骤」展开全部。点开一行看完整输入与输出（输出截断时标注），思考行展开是合并后的全文。
- 展开消息前清掉上一次的错误横幅。
- 运行卡展开后的字段区（Agent、开始、结束、输出等）加「运行信息」折叠开关，默认展开，按 run 记住折叠状态；折叠后消息按钮和步骤流仍可用。展开后字段区缩进到标题文字下方。「运行信息」「消息记录」左侧带箭头，标签左对齐；「显示前面的 N 个步骤」是无箭头纯链接，缩进到与上面标签对齐。消息列表与开关之间不画分隔线。
- 预览夹具补了思考、工具调用、工具结果、文本四类消息。

**测试。** Renderer 的 Multica 与 i18n 测试通过；新增 2 个用例：步骤流一行的工具名、参数摘要、结果并入与思考折叠，以及长列表折叠与展开前面步骤。Desktop 的 `multica-service.test.ts` 新增 1 个用例，核对消息字段映射与 `outputLimit`。

**没有验证的部分。** 真实界面的目测（普通浏览器打开 dev server 没有 StudioClient，工作台不渲染）；Host 改动要重启应用才生效，旧 Host 下新界面看不到工具详情，只显示类型名与空摘要。

### 12.8 描述与回复的文档卡片（2026-12-21）

**现象。** 任务描述与较长的回复正文直接把 Markdown 铺在面板里：表格是裸网格，小节标题和正文同级，长回复占满评论区，看起来不像正式文档。

**改动（只动 Renderer）。** 新增 `multica/MulticaDocCard.tsx`，任务描述与结构化回复共用一张文档卡片：头部只有一行安静的元信息——小文档图标 +「来源/作者 · 字数 · 章节数 · 表格数」+ 折叠箭头，没有文档标题和「文档」标签；折叠态是两行摘要 +「展开全文」+ 更新时间；展开态正文按文档排版（小标题左侧强调色竖条、段落行高 1.7、圆角表格只留行分隔线、行内代码淡强调底色），底部左侧「收起」、右侧字数统计。任务描述默认展开；评论/回复在带标题、4 条以上列表项、超过 480 字/12 行，或是 Agent 的多段落回复时包成卡片，默认折叠；短评论与单段人工评论保持普通 Markdown。回复有引用时，引用不再单独占卡片上方一行（`.mi-reply-target`），而是放进卡片头部：引用在左，作者与字数右对齐，与引用同一行；非卡片回复仍保留引用条。窄布局保持属性栏在任务描述上方。语言切换只换文案，折叠状态与草稿不变。旧的 `CollapsibleDescription` 与 `.mi-section-toggle` 去掉。

**测试。** Renderer 的 Multica 与 i18n 测试通过；更新描述折叠用例，新增「结构化 / Agent 多段落评论用卡片、短评论保持纯文本」与「回复引用进入卡片头部」用例。

**没有验证的部分。** 真实界面目测；引擎生成的 Markdown 结构差异（例如用加粗行代替标题）会让章节计数为 0，卡片只显示字数。

### 12.9 认领改为直接引用 Multica 简报（2026-12-22）

**现象。** 此前认领只是把节选后的任务原文贴进输入框：只读根评论（线程回复丢失）、描述 6000 字与单条评论 1500 字静默截断、无附件/字段/PR/运行/父子关系与原链接，并且每次都追加三条相同的「要求」（含「开工前读 AGENTS.md」，没有该文件的项目也会被要求去读）。

**改动（只动 Renderer 与文档）。**

- 新增 `multica/MulticaClaimDialog.tsx`：点「认领 / 继续」先打开认领窗口预览简报，确认后才执行三步幂等写入并新建对话。窗口是停靠层的聚焦浮窗面板 `multica-claim`（`PanelRegistration` + `useDockEngine` 的 `open`/`hide` 打开，同 `clone-into` 窗口）：标题栏、拖动、缩放、最小化 / 最大化 / 关闭、Esc 与焦点圈定由 `WindowFrame` / `DockFloatingLayer` 提供；草稿预览用 `ContentView` 的 `multica-content` preset 渲染 Markdown；可选「直接引用 Multica」（默认）与「全文平铺」；直接引用可逐项开关读取内容（评论串、附件原件、关联 PR、历史运行、父子工单、自定义字段与元数据），可填本次的「项目补充提示」；CLI 路径取 `multica.settings.get` 的 `cliPath`，否则用 `multica`。
- `multicaClaim.ts`：删除 `buildTaskBrief` 与固定三条要求；新增 `buildReferenceBrief`（只带工单 ID、项目/字段、原链接、引用时间、只读 CLI 读取命令与读取约束，不复制描述/评论正文、不落本地副本）与 `buildInlineBrief`（平铺任务描述与完整评论线程：根评论用 `###` 标题，回复按层级逐行加 `>` 引用前缀，长回复多段也不会跑到评论框外；显式标注截断位置，末尾列出 `issue get` / `comment list --recent 100` / `attachment download` / `pull-requests` / `runs` 只读命令，mention 链接转纯名字）。
- 完整评论线程：`MulticaCommentListInput` 加 `recent`，Host 的 `multica.issues.comments.list` 支持 CLI `--recent`；认领窗口打开时读取 `{ issueId, recent: 100, refresh: true }`，加载期间禁用确认；失败时退回已加载的根评论并在草稿保留只读命令与提示。
- `MulticaClaimBar.tsx`：认领/继续按钮改为打开对话框；确认后沿用原写入与绑定链路；失败重试复用上一次确认的简报；顺手把「打开对话」改用记录所属 Host 的 client。
- `MulticaIssuesPanel.tsx`：把已算出的工单原链接与项目名传给认领条。
- 样式补在 `multicaLink.css`；更新 `doc/feature-index.md`。

**测试。** Renderer 的 Multica 与 i18n 测试（9 个文件）通过；`npm run check -- --only renderer`、`npm run check -- --only desktop` 通过；desktop Multica 测试 33 个通过。`multicaClaim.test.ts` 改写为直接引用/平铺/完整回复与只读命令/开关/语言/截断用例；`multicaClaimBar.test.tsx` 改写认领流程并新增窗口内平铺完整回复、本地补充提示与自定义 CLI 路径用例；`multica-service.test.ts` 新增 `--recent` 完整线程用例。

**没有验证的部分。** 真实界面目测与真实 Multica 上从认领对话框到会话终端执行只读 CLI 命令的完整链路；会话运行时终端是否能找到 `multica` 且已登录；`issue get` 是否返回附件与自定义字段。
