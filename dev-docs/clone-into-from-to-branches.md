# 「克隆到此处」支持 From / To 分支：技术概要设计

状态：已评审通过（2026-12-09），按此实现；未答复的 QA 项按「默认」实现（见第三节）。

## 一、相关文档

| 文档 | 链接/位置 | 说明 |
| --- | --- | --- |
| 需求 | 本次对话（2026-12-09） | 「克隆到此处」弹窗增加 From / To 两个分支字段（To 字段的标签已确认为「分支名」） |
| Fork 接缝清单 | `doc/fork-seams.md` | 本功能的接缝、自有文件与测试命令，实现时同步更新 |
| 协作约定 | `AGENTS.md` | 校验只留一处、中英同提交、预览与真实两套 |

## 二、相关方

| 职能 | 是否参与（Y/N） | 开发人员 | 备注 |
| --- | --- | --- | --- |
| server | Y | 待补充 | Host：`apps/desktop/src/git-clone-into.ts`，契约 `packages/client-contract/src/git.ts` |
| 移动端 | N |  |  |
| web端 | Y | 待补充 | Renderer：`apps/renderer/src/sidebar/{CloneIntoDialog,ExplorerCloneInto}.tsx`、`cloneIntoProject.ts`、`cloneInto.css`、`i18n/locales/{zh,en}.ts` |
| 数舱 | N |  |  |

## 三、QA

未答复前按「默认」实现。

| # | 问题 | 默认 | 依据 |
| --- | --- | --- | --- |
| 1 | To 新建的分支要不要设上游 | 不设，等同手动 `git switch -c <to>` | 实测新分支无上游；设成 `origin/<from>` 后 `push.default=simple` 会拒绝推送（名称不一致）[INFERENCE，未实测] |
| 2 | To 与远程已有分支同名 | 不拦截，仍按「从 From 新建本地分支」 | 实测：本地分支建在 From 的提交上，git 不报错 |
| 3 | From 填 `origin/x` | 不去前缀，git 直接报错 | 实测：`fatal: Remote branch origin/develop not found in upstream origin` |
| 4 | From 填 tag | 不拦截，得到 detached HEAD | 实测：`clone --branch v1.0` 后 HEAD 游离 |
| 5 | 标签文案 | 已确认（2026-12-09）：From 字段用「From 分支名」，To 字段的标签去掉 To，用「分支名」 | placeholder 写「仓库默认分支」：本应用里「项目」指当前工作区，容易被读成当前项目的分支 |
| 6 | 成功后要不要提示所在分支 | 不加 | 真实模式现状是收起弹窗、刷新并定位新目录（`ExplorerCloneInto.tsx:69-73`） |
| 7 | 新 Renderer 连旧 Host | 字段被忽略，行为同旧版，不提示 | 全库检索 `cloneInto` 只出现在 `doc/fork-seams.md` 所列文件，未见字段白名单 |

## 四、定级

本需求定级：P3。改动限于 fork 自有文件、一行 fork 自有接缝和契约的两个可选字段；只多跑本地 git 子进程，不涉及资损、协议能力哈希、签名或发布脚本。

## 五、功能拆分及估时

| 模块 | 功能点 | 功能点描述 | 预估工时 |
| --- | --- | --- | --- |
| 契约 | `cloneInto` 增加分支字段 | `GitOperation.cloneInto` 增加 `fromBranch?`、`toBranch?`；出参不变 | 0.1 人日 |
| Host | 按分支克隆 | From → `clone --branch`；To 先过 `check-ref-format`，克隆后 `switch -c`；补测试 | 0.5 人日 |
| Renderer | 弹窗两个输入 | 对话框加 From / To 并透传；命令带上字段；样式一行两列；词典中英各 6 键；补测试 | 0.5 人日 |
| 联调验收 | 真实与预览 | 预览 / 真实 × `zh → en → zh`；Windows 本地仓库验证各组合 | 0.4 人日 |

合计 1.5 人日。

## 六、实现方案

### 概述

`git clone --branch <From>` 负责检出源分支；To 需要新建分支时，克隆完成后在新目录执行一次 `git switch -c <To>`。

关键取舍：

- **From 留空不解析默认分支名**：git clone 本来就检出远端 HEAD，多一次 `ls-remote --symref` 只会多一次网络和认证。
- **不用 `clone --no-checkout` + `switch -c To origin/From`**：实测 `switch -c` 在同一提交上不重写工作区文件（mtime 不变），省不出一次检出，却要先解析默认分支。
- **To 的语法在克隆前校验**：To 的失败发生在克隆之后，不预检会留下「仓库已克隆、分支没建」的半成品。

### 系统设计图

```mermaid
flowchart TD
  A["弹窗填 From / To"] --> B["cloneIntoProject 发 git.execute"]
  B --> C["Host git-service.execute 接缝"]
  C --> D{"填了 To"}
  D -- 否 --> F["git clone -b From<br/>From 留空不带 -b"]
  D -- 是 --> E["git check-ref-format --branch To<br/>失败即拒绝，不克隆"]
  E --> F
  F --> G{"填了 To"}
  G -- 否 --> J["回执 path，弹窗收起"]
  G -- 是 --> H["git branch --show-current"]
  H --> I{"当前分支就是 To"}
  I -- 是 --> J
  I -- 否 --> K["git switch -c To"]
  K --> J
```

### 服务间主要调用链路

`CloneIntoDialog` → `ExplorerCloneInto.confirm` → `cloneIntoProject`（`client.command("git.execute")`）→ Host facade → `git-service.execute()` 的 fork 接缝 → `cloneIntoDirectory`。前两个在 Renderer，后两个在 Host 进程；分支参数只沿这条链透传，不经过 Runtime / Studio Bridge。预览模式不调 Host，只弹演示提示。

### 详述

**1. 语义（用户视角）**

| From | To | 克隆后 | 实际执行 |
| --- | --- | --- | --- |
| 空 | 空 | 检出仓库默认分支（现状） | `clone -- <url> <dir>` |
| `develop` | 空 | 检出 `develop` | `clone --branch develop -- <url> <dir>` |
| 空 | `feature/x` | 默认分支之上新建并检出 `feature/x` | `clone` → `branch --show-current` → `switch -c feature/x` |
| `develop` | `feature/x` | `develop` 之上新建并检出 `feature/x` | `clone --branch develop` → `branch --show-current` → `switch -c feature/x` |
| `develop` | `develop` | 同第二行，不新建不切换 | `clone --branch develop`，当前分支已是 `develop`，跳过 |

所有组合都抓取全部远程分支（不加 `--single-branch`）。

**2. 弹窗布局**

From / To 并排放在「目录名」下方，仍是 540px 宽；窄于 420px 时变回一列。下图中用强调色标出的就是本次新增的一行，其余为现状。

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 560 452" width="560" font-family="system-ui, 'Microsoft YaHei', sans-serif" font-size="14" fill="currentColor">
  <rect x="10" y="10" width="540" height="432" rx="14" fill="none" stroke="var(--border)"/>
  <rect x="34" y="30" width="44" height="44" rx="14" fill="none" stroke="var(--accent)"/>
  <circle cx="50" cy="43" r="4" fill="none" stroke="var(--accent)"/>
  <circle cx="50" cy="61" r="4" fill="none" stroke="var(--accent)"/>
  <circle cx="62" cy="49" r="4" fill="none" stroke="var(--accent)"/>
  <path d="M50 47v10M62 53c0 5-7 4-9 6" fill="none" stroke="var(--accent)"/>
  <text x="94" y="48" font-size="20" font-weight="600">克隆 Git 仓库</text>
  <text x="94" y="70" font-size="12" fill="var(--muted)">将克隆到：libs</text>
  <text x="526" y="58" text-anchor="middle" fill="var(--muted)">✕</text>
  <line x1="10" y1="90" x2="550" y2="90" stroke="var(--border)"/>
  <text x="34" y="114" font-size="12" font-weight="600" fill="var(--muted)">仓库地址</text>
  <rect x="34" y="122" width="492" height="44" rx="8" fill="none" stroke="var(--border)"/>
  <circle cx="52" cy="144" r="6" fill="none" stroke="var(--accent)"/>
  <text x="76" y="149" font-size="12" font-family="monospace">https://github.com/acme/widgets.git</text>
  <text x="34" y="186" font-size="12" font-weight="600" fill="var(--muted)">目录名</text>
  <rect x="34" y="194" width="492" height="44" rx="8" fill="none" stroke="var(--border)"/>
  <circle cx="52" cy="216" r="6" fill="none" stroke="var(--accent)"/>
  <text x="76" y="221" font-size="12" fill="var(--muted)">留空时取仓库名</text>
  <text x="34" y="258" font-size="12" font-weight="600" fill="var(--accent)">From 分支名</text>
  <text x="288" y="258" font-size="12" font-weight="600" fill="var(--accent)">分支名</text>
  <rect x="34" y="266" width="240" height="44" rx="8" fill="none" stroke="var(--accent)"/>
  <circle cx="52" cy="288" r="6" fill="none" stroke="var(--accent)"/>
  <text x="76" y="293" font-size="12" font-family="monospace">develop</text>
  <rect x="288" y="266" width="238" height="44" rx="8" fill="none" stroke="var(--accent)"/>
  <circle cx="306" cy="288" r="6" fill="none" stroke="var(--accent)"/>
  <text x="330" y="293" font-size="12" font-family="monospace">feature/login</text>
  <text x="34" y="334" font-size="12" fill="var(--muted)">仓库会作为当前项目里的普通目录出现，不会新建项目。</text>
  <text x="34" y="354" font-size="12" fill="var(--muted)">「分支名」与 From 不同时：克隆后从 From 新建该分支并切换过去。</text>
  <line x1="10" y1="372" x2="550" y2="372" stroke="var(--border)"/>
  <rect x="358" y="388" width="92" height="38" rx="8" fill="none" stroke="var(--border)"/>
  <text x="404" y="411" text-anchor="middle">取消</text>
  <rect x="462" y="388" width="92" height="38" rx="8" fill="none" stroke="currentColor" stroke-width="1.5"/>
  <text x="508" y="411" text-anchor="middle" font-weight="600">克隆</text>
</svg>
```

**3. 契约**（`packages/client-contract/src/git.ts:199`，fork 自有的一行）

```ts
| { readonly kind: "cloneInto"; readonly url: string; readonly parentPath?: string; readonly directoryName?: string; readonly fromBranch?: string; readonly toBranch?: string }
```

**4. Host**（`apps/desktop/src/git-clone-into.ts`；接缝 `git-service.ts:969` 的注入对象多一个 `assertRef`）

```ts
const BRANCH_TIMEOUT_MS = 60_000;

/** `git check-ref-format --branch` 是 git 自己的分支名规则；输出必须原样回显，排除落在项目仓库内时被展开的 @{-1}。 */
async function isValidBranchName(deps: CloneIntoDependencies, cwd: string, name: string, requestId: CommandRequestId): Promise<boolean> {
  try {
    const checked = await deps.git(cwd, ["check-ref-format", "--branch", name], { requestId, timeoutMs: BRANCH_TIMEOUT_MS, phase: "validating" });
    return checked.stdout.trim() === name;
  } catch (error) {
    if ((error as ClientError).code === "INTERNAL_ERROR") return false; // 只是语法错误
    throw error; // git 不可用、取消、超时保留原语义
  }
}

// 克隆前
const from = operation.fromBranch || undefined;
const to = operation.toBranch || undefined;
if (from !== undefined) deps.assertRef(from);
if (to !== undefined && !(await isValidBranchName(deps, parent, deps.assertRef(to), requestId))) {
  throw invalidArgument("分支名无效", "Invalid branch name");
}
const target = resolve(parent, name);
const clonedPath = parentPath ? `${parentPath}/${name}` : name;
await deps.git(parent, ["clone", ...(from ? ["--branch", from] : []), "--", deps.assertRemoteUrl(operation.url), target], {
  requestId, timeoutMs: CLONE_TIMEOUT_MS, outputLimit: CLONE_OUTPUT_LIMIT, phase: "cloning",
});

// 克隆后：To 与当前检出分支同名（含 To === From）时不新建不切换
if (to !== undefined) {
  try {
    const current = (await deps.git(target, ["branch", "--show-current"], { requestId, timeoutMs: BRANCH_TIMEOUT_MS, phase: "creating-branch" })).stdout.trim();
    if (current !== to) await deps.git(target, ["switch", "-c", to], { requestId, timeoutMs: BRANCH_TIMEOUT_MS, phase: "creating-branch" });
  } catch (error) {
    const failure = error as ClientError;
    if (failure.code === "UNAVAILABLE" || failure.code === "CAPABILITY_UNAVAILABLE") throw error; // 取消、超时、git 不可用保留原语义
    throw { code: failure.code, message: `${desktopText(`仓库已克隆到 ${clonedPath}，但未能创建分支 ${to}`, `Repository cloned to ${clonedPath}, but branch ${to} was not created`)}\n${failure.message}` };
  }
}
```

- **校验只在 Host 做**：Renderer 不预检，错误由 Host 返回后显示，与现有「目标目录不在当前项目内」一致。
- **To 语法不合法统一报「分支名无效」**：git 的语法错误经上游 `displayError` 映射为 `INTERNAL_ERROR`（`git-service.ts:233`），其余错误码原样抛出。
- **To 用 `--branch` 模式**：`git check-ref-format refs/heads/HEAD` 通过而 `switch -c HEAD` 失败；`--branch` 两者一致。`-x` 这类选项样式的名字先由 `assertRef` 拒绝。
- **`branch --show-current` 三种状态都返回 0**：正常返回分支名，detached 返回空串，空仓库返回未出生的分支名。
- **取消不用改**：两步共用同一个 requestId，`HostProcessRunner.cancel` 杀当前子进程或标记取消，下一步开始前 `assertNotCancelled` 抛出（`git-process.ts:96-103`、`:112`）。

**5. Renderer**

- `CloneIntoDialog.tsx`：`CloneIntoSubmit` 增加 `fromBranch`、`toBranch`；两个输入沿用 `clone-into-field` 结构（图标复用 `branch`），提交时 trim；新输入的 `aria-describedby` 指向分支提示。焦点圈定用 `querySelectorAll("button:enabled, input:enabled")`，新输入自动纳入。
- `cloneIntoProject.ts`：`CloneIntoProjectInput` 增加两个可选字段，非空才展开进 operation（同 `directoryName` 的写法）。
- `ExplorerCloneInto.tsx`：透传两个字段；预览演示提示在 To 会新建分支时追加「，分支 {branch}」；`marks=off` 仍不提示。
- `cloneInto.css`：新增 `.clone-into-branches`（两列 `minmax(0, 1fr)` 网格），不新增时长或关键帧。

**6. 文案**（`forkExt.cloneInto` 段，`zh.ts` / `en.ts` 各加 6 键）

| 键 | zh | en |
| --- | --- | --- |
| `fromLabel` | From 分支名 | From branch |
| `fromPlaceholder` | 留空取仓库默认分支 | Repository default branch |
| `toLabel` | 分支名 | Branch name |
| `toPlaceholder` | 留空同 From，不新建分支 | Same as From; no new branch |
| `branchHint` | 「分支名」与 From 不同时：克隆后从 From 新建该分支并切换过去。 | When it differs from From, a local branch with this name is created from From and checked out after cloning. |
| `demoBranch` | ，分支 {branch} | , branch {branch} |

**7. 测试**

| 文件 | 用例 |
| --- | --- |
| `apps/desktop/test/git-clone-into.test.ts` | 只填 From：argv 为 `clone --branch develop -- <url> <dir>`，1 次调用。From + To：`check-ref-format`、`clone --branch`、`branch --show-current`、`switch -c`，后两步 cwd 为新目录、requestId 相同。To 非法：`INVALID_ARGUMENT` 且没有 `clone` 调用。`show-current` 回显等于 To：不调用 `switch`。真实克隆用例扩展：From=`develop`、To=`feature/x`，结束后 `rev-parse --abbrev-ref HEAD` 为 `feature/x` |
| `CloneIntoDialog.test.tsx` | 两个新输入的中英标签、语言切换保留输入、提交载荷带 trim 后的分支名 |
| `ExplorerCloneInto.test.tsx` | 只在填写时带字段；预览演示提示追加分支 |
| `cloneIntoProject.test.ts` | 两个字段透传 |

`RecordingRunner` 现在对所有调用返回空 stdout，需要让它能对 `branch --show-current` 返回指定名字。现有的 `i18n.test.ts` 键对齐用例自动覆盖新键。

**8. 验证**（fork 测试不在核心名单，按 `doc/fork-seams.md:13-17`）

```bash
node scripts/check.mjs --only desktop
node scripts/check.mjs --only renderer
node --test apps/desktop/dist/test/git-clone-into.test.js
# 在 apps/renderer 下
npx vitest run src/sidebar/cloneIntoProject.test.ts src/sidebar/CloneIntoDialog.test.tsx src/sidebar/ExplorerCloneInto.test.tsx src/i18n/i18n.test.ts
```

界面验收：预览版（`启动预览版.cmd`，marks 开 / 关）与真实模式下，在同一个已挂载的弹窗上做 `zh → en → zh`；真实模式用本地仓库跑 From、To、From + To 三种组合。

## 七、风险预估

无 QPS 类指标。To 填写后，一次操作多 1–2 个本地 git 子进程（本机实测 `check-ref-format` 约 0.12 秒一次）。

| 风险项 | 开发负责人 | qa 负责人 | 备注 |
| --- | --- | --- | --- |
| 克隆成功但建分支失败（磁盘、杀毒占用文件） | 待补充 | 待补充 | 预检已排除语法和重名；报错写明「仓库已克隆到 X，但未能创建分支 Y」，不自动删目录，用户可手动 `git switch -c` |
| 取消落在两步之间 | 待补充 | 待补充 | 克隆已完成，命令按「已取消」结束，弹窗收起，目录保留；与现在在克隆末尾取消一致 |
| To 与远程同名 | 待补充 | 待补充 | 本地分支与远程同名分支分叉，后续推送需处理（QA 2） |
| 新分支没有上游 | 待补充 | 待补充 | 首次推送要带 `-u`（QA 1） |
| 旧 Host 忽略新字段 | 待补充 | 待补充 | 表现为「填了分支但没生效」，仅新 Renderer 连旧远程 Host 时出现（QA 7） |

## 八、重要组件

| 名称 | 是否使用（Y/N） | 关键信息 | 负责人 | 备注 |
| --- | --- | --- | --- | --- |
| mysql | N |  |  |  |
| redis | N |  |  |  |
| rocketmq | N |  |  |  |
| kafka | N |  |  |  |
| git CLI | Y | `clone --branch`、`check-ref-format --branch`、`branch --show-current`、`switch -c`；argv 直传、不经 shell | 待补充 | 与现有克隆共用 requestId 和 10 分钟克隆超时；后三条命令各 60 秒 |

## 九、其他

| 项目 | 是 / 否（Y/N） | 负责人 | 备注 |
| --- | --- | --- | --- |
| 第三方交互 | N |  | 与远程仓库的交互同现状，未新增 |
| 运维特殊操作 | N |  |  |
| 开关 / 灰度 | N |  | 无开关；两项留空时 argv 与现状逐字一致，现有 Host 用例不改 |
| 文档 | Y | 待补充 | `doc/fork-seams.md`：接缝表补充注入 `assertRef` 与契约字段，依赖符号表加 `assertRef` |
| 实测依据 | Y | 待补充 | git 行为在本机 git 2.55.0.windows.5 上实测；QA 1 的推送拒绝为推断，未实测 |

## 十、数据库设计及脚本

本次不涉及。

## 十一、接口定义及请求示例

既有命令，只调整入参。

| 接口名称 | 请求方式 | 接口路径 | Content-Type | 说明 |
| --- | --- | --- | --- | --- |
| 克隆到项目内目录 | `client.command(...)` | `git.execute` | JSON | `operation.kind = "cloneInto"` |

| 入参字段 | 类型 | 是否必填 | 说明 | 示例 |
| --- | --- | --- | --- | --- |
| `operation.fromBranch` | string | 否 | 源分支；留空取仓库默认分支 | `develop` |
| `operation.toBranch` | string | 否 | 留空或与检出分支同名时不新建不切换；否则从 From 新建本地分支并检出 | `feature/login` |

出参无变化：`GitOperationResult.path` 为新目录的工作区相对路径。

入参示例：

```json
{
  "workspaceId": "workspace-1",
  "operation": {
    "kind": "cloneInto",
    "url": "https://github.com/acme/widgets.git",
    "parentPath": "libs",
    "fromBranch": "develop",
    "toBranch": "feature/login"
  }
}
```

出参示例（回执 `result`）：

```json
{ "operation": "cloneInto", "message": "Repository cloned", "workspaceId": "workspace-1", "path": "libs/widgets" }
```

规则说明：

- To 语法不合法返回 `INVALID_ARGUMENT`（「分支名无效」），此时尚未克隆。
- From 不存在或不可用时，克隆步骤返回 git 的原始报错。
- 建分支步骤失败时回执为失败，消息带已克隆的路径。

## 十二、回滚措施 / 故障预案

- **可回滚**：改动在单个提交内，`git revert` 即可；无迁移、无持久化格式变化。
- **已产生的数据**：带 To 克隆出来的目录是普通 git 仓库，只多一个本地分支，回滚后无需处理。
- **故障预案**：建分支失败时目录保留且报错指明路径，用户在该目录手动 `git switch -c <to>`；无开关，无需数据订正。
