# 仓库池与批量克隆：开发计划方案

状态：已实现（2026-12-09），待在真实 GitLab 上验收 SSH / HTTP 回退。第三节的决策点按默认项实现；决策 3 已裁决：最多 3 个并发。

本方案在已提交的 From / To 分支实现（`5dd29a7e`，设计见 `dev-docs/clone-into-from-to-branches.md`）之上扩展。

## 一、相关文档

| 文档 | 链接/位置 | 说明 |
| --- | --- | --- |
| 需求 | 本次对话（2026-12-09） | 仓库地址下拉选择、仓库池配置页与 YAML 导入导出、SSH 优先、多选批量克隆 |
| 上一版设计与实现 | `dev-docs/clone-into-from-to-branches.md` | 本需求复用它的命令、取消链路和弹窗 |
| Fork 接缝清单 | `doc/fork-seams.md` | 自有文件放新文件，上游文件只做插入接缝 |
| 协作约定 | `AGENTS.md` | 校验只留一处、中英同提交、预览与真实双数据路径 |

## 二、相关方

| 职能 | 是否参与（Y/N） | 开发人员 | 备注 |
| --- | --- | --- | --- |
| server | Y | 待补充 | Desktop Main：`apps/desktop/src/`（仓库池存储、IPC、`git-clone-into.ts`）；契约 `packages/client-contract/src/git.ts` |
| 移动端 | N |  |  |
| web端 | Y | 待补充 | Renderer：`settings/`（仓库池页）、`sidebar/`（仓库选择器、批量克隆）、`preview/`、词典 |
| 数舱 | N |  |  |

## 三、QA

| # | 决策 | 可选方案 | 默认 |
| --- | --- | --- | --- |
| 1 | 仓库池数据存哪里 | A Main 进程文件 + 私有桥；B Host 服务走 client-contract；C Renderer localStorage | A |
| 2 | 配置页放哪里 | 设置里新增分组；挂在现有分组内；独立二级页面 | 设置里新增「仓库池」分组 |
| 3 | 批量克隆怎么执行 | 渲染层逐仓库发命令、串行；Host 一次批量命令；并发 | 渲染层调度，最多 3 个并发（已裁决） |
| 4 | SSH「不通」怎么判定 | `ls-remote` 探测后决定；直接 SSH 克隆失败再回退 | 探测 |
| 5 | 导入语义 | 按 id 合并；覆盖全部；仅追加 | 按 id 合并 |
| 6 | 范围 | 仅「克隆到此处」；全局「克隆 Git 仓库」也接入 | 仅「克隆到此处」 |

其中决策 1 对工作量影响最大；决策 3 已裁决。

### 决策 1 的三个方案

**方案 A：Main 进程存储 + 私有桥（默认）**

- 核心思路：fork 自有 `repo-pool-store.ts` 把 `repos.yaml` 存在 `%APPDATA%\omp-studio\`，`repo-pool-ipc.ts` 注册私有通道，preload 暴露冻结对象 `ompStudioRepoPool`。克隆时渲染层把仓库名和两个地址放进现有 `cloneInto` 操作。
- 优化了：接缝最少，不碰 client-contract 的操作表；磁盘文件就是导入导出格式；生产预览和安装版共用同一份数据（`desktop-paths.ts:51-54`，预览只隔离 Runtime 和更新目录）。
- 牺牲了：数据只在桌面 Main 进程，Web 和手机界面看不到仓库池；改了 preload，要跑沙箱 preload 回归。
- 何时失败：需要在 Web 界面或远程 Host 里直接读仓库池；仓库多到要服务端分页；团队要实时共享同一份池而不是传文件。
- 放弃的选项：B、C。

**方案 B：Host 自有服务，走 client-contract 的 query / command**

- 核心思路：新增 `repoPool.list` 等 query 和 command，经 facade 分发。
- 优化了：符合「Host 自有数据走 facade」的主路径；Web 和远程 Host 可用；回执、幂等、错误映射现成。
- 牺牲了：8 个上游文件约 10 处接缝（`operations.ts`、`reducer.ts:185`、`services.ts`、`facade.ts`、`facade/workspace.ts`、`host-composition.ts`、`host-factory.ts`、`remote/host.ts`），每次同步上游都要核对。
- 何时失败：上游频繁改 `operations.ts` 或 facade；文件对话框仍要回到 Main，形成两条路径；远程 Host 上没有这份文件，批量克隆仍要渲染层带地址。
- 放弃的选项：A、C。

**方案 C：Renderer 本地存储**

- 核心思路：`localStorage` 存 JSON，导入用 `<input type="file">`，导出用 Blob 下载。
- 优化了：改动最小，设置分组注册之外零接缝；Web 也能用。
- 牺牲了：不是可见文件；开发预览和安装版的 localStorage 不互通 [INFERENCE]；Electron 下 Blob 下载是否弹另存为未验证。
- 何时失败：用户要直接编辑或同步 `repos.yaml`；清缓存或换渲染层来源导致丢失；需要原生另存为。
- 放弃的选项：A、B。

### 其余决策的取舍

- **决策 2**：
  - 新增分组：`catalog.ts:13-25` 加一行，`SettingsPage.tsx` 两个 switch（`:354-377`、`:380-397`）各加一行；`pageIntents.ts:28`、`:35` 要给已有行追加成员，是全部接缝里仅有的非插入改动。
  - 挂在「工具与终端」内：只在 `SettingsPage.tsx:418-431` 插一行，但不是独立页面。
  - 独立页面：路由并集在 6 处重复定义（`conversationWorkspace/model.ts:4`、`shellState.ts`、`SecondaryPage.tsx`、`AppShell.tsx` 等），接缝最多。
- **决策 3（已裁决：最多 3 个并发）**：
  - 采用的做法：仍是每个仓库一个命令、一个 requestId，`HostProcessRunner` 按 requestId 登记子进程（`git-process.ts:139`），互不影响；渲染层维护一个上限为 3 的待发队列，一个结束就补上下一个。
  - 逐仓库串行：实现最简单，但总耗时是各仓库之和。
  - Host 一次批量命令：需要逐仓库进度事件和批量结果契约；`operation.progress` 目前渲染层没有消费者。
- **决策 4**：
  - 探测：只探测 SSH。HTTP 探测不会弹登录框，会把「需要登录」误判成不通。SSH 可用时每个仓库多一次握手。
  - 直接回退：成功路径零开销，但要靠 stderr 区分连接问题和「目录已存在」，传输中途断开会留下半截目录，黑洞网络下每个仓库等约 21 秒。
  - 本机实测（git 2.55.0.windows.5，Windows OpenSSH）：`git ls-remote` 遇端口拒连 2.2 秒失败，不可达地址 21 秒，所以探测设 10 秒超时。
- **决策 5**：按 id 合并时，同 `id` 覆盖、其余保留、同名不同 `id` 跳过并列入结果；覆盖全部会丢掉本地独有条目；仅追加无法更新已有条目。
- **决策 6**：全局「克隆 Git 仓库」（`git-service.ts:987-1003`）的语义是选父目录并注册成新项目，和「克隆到此处」是两条路径，接入要另做一遍。

## 四、定级

本需求定级：P2。新增 preload 暴露面、Main 进程 IPC 和原生文件对话框，按约定需要技术概要评审和 code review。不涉及资损、签名和发布脚本。

## 五、功能拆分及估时

| 阶段 | 内容 | 主要文件 | 验收 | 估时 |
| --- | --- | --- | --- | --- |
| P1 | 仓库池存储与桥 | fork 自有 `repo-pool-{store,ipc,shared}.ts`；接缝 `main.ts`、`preload.ts`、`vite-env.d.ts` | 增删改持久化；样例 YAML 导入导出往返一致；坏文件报错不清空 | 1.5 人日 |
| P3 | SSH 优先、HTTP 回退 | `git-clone-into.ts`、`git.ts` fork 行 | 真实 GitLab 上 SSH 可用走 SSH，断开 SSH 后走 HTTP | 0.5 人日 |
| P2 | 设置页「仓库池」 | fork 自有 `settings/RepoPoolSettingsPane.tsx`、`preview/repoPoolPreview.ts`；接缝 `catalog.ts`、`pageIntents.ts`、`SettingsPage.tsx` | 列表、增删改、导入结果摘要、导出；中英热切；预览走 fixture | 1.5 人日 |
| P4 | 克隆弹窗仓库选择器 | fork 自有 `sidebar/RepoPicker.tsx`；`CloneIntoDialog.tsx` | 点击输入框下拉、可滚动、筛选、多选（左栏勾选、右栏已选联动）、键盘操作；手输地址仍可用 | 1.5 人日 |
| P5 | 批量克隆 | `ExplorerCloneInto.tsx`、`cloneIntoProject.ts` | 逐仓库状态；最多 3 个并发；失败继续；取消停全部；From / To 对每个仓库生效 | 2 人日 |
| P6 | 联调验收 | 无新增 | 预览 / 真实 × `zh → en → zh`；生产预览重启后实测 | 1 人日 |

合计 8 人日。P3 排在前面，是为了尽早在真实网络上验证回退。

## 六、实现方案

### 约束清单

| 约束 | 来源 |
| --- | --- |
| 桌面 Electron，用户环境是 Windows；远程和 Web Host 是另外的运行形态 | 仓库 `apps/desktop/src/{web,remote}/` |
| fork 要长期同步上游：自有代码放新文件，上游只做插入 | `doc/fork-seams.md:5-7` |
| 文件格式固定为 `repos.yaml`，字段 `id`、`name`、`urlSsh`、`urlHttp`、`description` | 需求样例 |
| SSH 优先、不通走 HTTP；多选共用 From / To | 需求 |
| 原生打开 / 另存为只能在 Main 进程调；`window.ompStudioChrome` 没有通用读写文件的方法；`artifacts.saveText` 不收 `.yaml`（`contracts/artifacts.ts:40-57`） | `chrome-api.ts`、`preload.ts`、`contracts/artifacts.ts` |
| 渲染层没有现成的「输入框下拉多选」组件，也没有带搜索的多选下拉 | `AppSelect.tsx`、`models/config/RoleControls.tsx` |
| 单机单用户、本地文件即可，团队共享靠 YAML 导入导出 | 从需求推断，待确认 |
| 规模未知，按不超过数百个仓库设计，列表不做虚拟化 | 待确认 |

明确不做：对接 GitLab API 自动列仓库；管理凭据；全局「克隆 Git 仓库」的接入（决策 6）；把并发上限做成设置。

### 概述

- 仓库池是 Desktop Main 进程里的一个 YAML 文件，设置页经私有桥管理它，导入和导出用原生对话框。
- 克隆弹窗的仓库输入框变成多选选择器，选中的仓库由渲染层调度发 `git.execute cloneInto`，最多 3 个同时执行。
- Host 对每个仓库先用 `git ls-remote` 探测 SSH，不通就用 HTTP 克隆。

### 系统设计图

```mermaid
flowchart LR
  subgraph R["Renderer"]
    Pane["设置·仓库池页"]
    Picker["克隆弹窗：选择器 + 批量调度"]
  end
  subgraph M["Desktop Main"]
    Ipc["repo-pool-ipc"]
    Store["repo-pool-store"]
    Git["git-clone-into"]
    Dialog["原生打开/另存为"]
  end
  File[("repos.yaml")]
  Remote[("远端仓库")]
  Pane -- "ompStudioRepoPool" --> Ipc
  Ipc --> Store
  Ipc --> Dialog
  Store <--> File
  Picker -- "git.execute cloneInto" --> Git
  Git -- "ls-remote 探测 SSH" --> Remote
  Git -- "clone，SSH 或 HTTP" --> Remote
```

### 服务间主要调用链路

仓库池：设置页 → `window.ompStudioRepoPool` → preload → `repo-pool-ipc.ts` → `repo-pool-store.ts` → `repos.yaml`。克隆：弹窗 → `client.command("git.execute")` → facade → `git-clone-into.ts`，和现状同一条链，只是操作里多带仓库描述。两条链都不经过 Runtime Bridge。

### 详述

**1. 数据模型与文件**

| 字段 | 规则 |
| --- | --- |
| `id` | UUID；导入时缺失或非法就新生成 |
| `name` | 必填，池内唯一（忽略大小写）；批量克隆时也用作目录名 |
| `urlSsh`、`urlHttp` | 至少一个；非空字符串、无空白和控制字符 |
| `description` | 可选 |

- 磁盘文件与导入导出是同一种 YAML，写入用临时文件加 rename（照 `GitPreferencesStore`，`git-service.ts:382-388`）。
- 校验只在 store 里做一次，设置页不预检，错误返回后显示。
- 导入（决策 5 默认）：同 `id` 覆盖，其余保留，同名不同 `id` 跳过并列入结果。返回 `{ added, updated, skipped }`。
- 解析用 `yaml` 的 `parse` 并禁用别名展开（`models-yml.ts:49-51` 的做法），导入文件限 2 MiB。
- 启动时文件解析失败：保留原文件并报错，不静默清空。

**2. 设置页「仓库池」**

- 顶部工具栏：搜索、新增、导入 YAML、导出 YAML。
- 列表：名称、SSH、HTTP、描述，行内编辑和删除（删除用行内确认，同 `BackgroundSettingsPane`）。
- 编辑表单：四个字段，保存后由 store 返回的错误显示在 `role="alert"` 里。
- 导入后显示结果摘要；导出被取消不算错误。
- 预览模式：读 `preview/repoPoolPreview.ts`，增删改只改本地状态，导入导出按钮禁用并写明原因。
- 没有桥的形态（Web）：入口禁用并写明原因，照 `disabled={!preview && !globalThis.ompStudioChrome?.X}` 的现有写法。

**3. 克隆弹窗：仓库选择器**

下面上半是点开后的选择面板，下半是收起后的弹窗。

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 560 836" width="560" font-family="system-ui, 'Microsoft YaHei', sans-serif" font-size="14" fill="currentColor">
  <rect x="10" y="10" width="540" height="344" rx="14" fill="none" stroke="var(--border)"/>
  <rect x="34" y="30" width="44" height="44" rx="14" fill="none" stroke="var(--accent)"/>
  <circle cx="50" cy="43" r="4" fill="none" stroke="var(--accent)"/>
  <circle cx="50" cy="61" r="4" fill="none" stroke="var(--accent)"/>
  <circle cx="62" cy="49" r="4" fill="none" stroke="var(--accent)"/>
  <path d="M50 47v10M62 53c0 5-7 4-9 6" fill="none" stroke="var(--accent)"/>
  <text x="92" y="48" font-size="18" font-weight="600">克隆 Git 仓库</text>
  <text x="92" y="70" font-size="12" fill="var(--muted)">将克隆到：libs</text>
  <text x="526" y="58" text-anchor="middle" fill="var(--muted)">×</text>
  <line x1="10" y1="90" x2="550" y2="90" stroke="var(--border)"/>
  <text x="34" y="114" font-size="12" font-weight="600" fill="var(--muted)">仓库</text>
  <rect x="34" y="122" width="492" height="44" rx="8" fill="none" stroke="var(--border)"/>
  <circle cx="52" cy="144" r="6" fill="none" stroke="var(--accent)"/>
  <text x="76" y="149" font-size="12" fill="var(--muted)">筛选仓库，或直接输入地址</text>
  <text x="516" y="150" font-size="12" text-anchor="end" fill="var(--muted)">▾</text>
  <rect x="34" y="176" width="492" height="160" rx="8" fill="none" stroke="var(--border)"/>
  <text x="48" y="198" font-size="12" fill="var(--muted)">全部仓库（37）</text>
  <rect x="48" y="213" width="13" height="13" rx="3" fill="none" stroke="var(--accent)"/>
  <path d="M51 219l3 3 5-6" fill="none" stroke="var(--accent)"/>
  <text x="70" y="224" font-size="12" font-family="monospace">yl-jms-spmnbill-apack-tdsql</text>
  <rect x="48" y="239" width="13" height="13" rx="3" fill="none" stroke="var(--accent)"/>
  <path d="M51 245l3 3 5-6" fill="none" stroke="var(--accent)"/>
  <text x="70" y="250" font-size="12" font-family="monospace">yl-jms-spmibill-composite</text>
  <rect x="48" y="265" width="13" height="13" rx="3" fill="none" stroke="var(--border)"/>
  <text x="70" y="276" font-size="12" font-family="monospace">yl-jms-order-center</text>
  <rect x="48" y="291" width="13" height="13" rx="3" fill="none" stroke="var(--border)"/>
  <text x="70" y="302" font-size="12" font-family="monospace">yl-jms-settle-engine</text>
  <line x1="284" y1="184" x2="284" y2="328" stroke="var(--border)"/>
  <rect x="282" y="186" width="4" height="36" rx="2" fill="none" stroke="var(--muted)"/>
  <line x1="292" y1="176" x2="292" y2="336" stroke="var(--border)"/>
  <text x="306" y="198" font-size="12" fill="var(--muted)">已选（2）</text>
  <text x="306" y="224" font-size="11" font-family="monospace">yl-jms-spmnbill-apack-tdsql</text>
  <text x="512" y="224" font-size="12" text-anchor="end" fill="var(--muted)">×</text>
  <text x="306" y="250" font-size="11" font-family="monospace">yl-jms-spmibill-composite</text>
  <text x="512" y="250" font-size="12" text-anchor="end" fill="var(--muted)">×</text>
  <text x="34" y="372" font-size="12" fill="var(--muted)">① 点开后的选择面板：左栏勾选，右栏即时出现；取消勾选或点右栏的 × 即移除</text>
  <rect x="10" y="392" width="540" height="412" rx="14" fill="none" stroke="var(--border)"/>
  <rect x="34" y="412" width="44" height="44" rx="14" fill="none" stroke="var(--accent)"/>
  <circle cx="50" cy="425" r="4" fill="none" stroke="var(--accent)"/>
  <circle cx="50" cy="443" r="4" fill="none" stroke="var(--accent)"/>
  <circle cx="62" cy="431" r="4" fill="none" stroke="var(--accent)"/>
  <path d="M50 429v10M62 435c0 5-7 4-9 6" fill="none" stroke="var(--accent)"/>
  <text x="92" y="430" font-size="18" font-weight="600">克隆 Git 仓库</text>
  <text x="92" y="452" font-size="12" fill="var(--muted)">将克隆到：libs</text>
  <text x="526" y="440" text-anchor="middle" fill="var(--muted)">×</text>
  <line x1="10" y1="472" x2="550" y2="472" stroke="var(--border)"/>
  <text x="34" y="496" font-size="12" font-weight="600" fill="var(--muted)">仓库</text>
  <rect x="34" y="504" width="492" height="44" rx="8" fill="none" stroke="var(--border)"/>
  <circle cx="52" cy="526" r="6" fill="none" stroke="var(--accent)"/>
  <text x="76" y="531" font-size="12" fill="var(--muted)">已选 2 个仓库，输入关键字可继续筛选</text>
  <text x="516" y="532" font-size="12" text-anchor="end" fill="var(--muted)">▾</text>
  <rect x="34" y="560" width="226" height="28" rx="14" fill="none" stroke="var(--border)"/>
  <text x="50" y="578" font-size="11" font-family="monospace">yl-jms-spmnbill-apack-tdsql</text>
  <text x="246" y="578" font-size="12" text-anchor="end" fill="var(--muted)">×</text>
  <rect x="34" y="592" width="196" height="28" rx="14" fill="none" stroke="var(--border)"/>
  <text x="50" y="610" font-size="11" font-family="monospace">yl-jms-spmibill-composite</text>
  <text x="216" y="610" font-size="12" text-anchor="end" fill="var(--muted)">×</text>
  <text x="34" y="644" font-size="12" font-weight="600" fill="var(--muted)">From 分支名</text>
  <text x="288" y="644" font-size="12" font-weight="600" fill="var(--muted)">分支名</text>
  <rect x="34" y="652" width="240" height="44" rx="8" fill="none" stroke="var(--border)"/>
  <circle cx="52" cy="674" r="6" fill="none" stroke="var(--accent)"/>
  <text x="76" y="679" font-size="12" font-family="monospace">develop</text>
  <rect x="288" y="652" width="238" height="44" rx="8" fill="none" stroke="var(--border)"/>
  <circle cx="306" cy="674" r="6" fill="none" stroke="var(--accent)"/>
  <text x="330" y="679" font-size="12" font-family="monospace">feature/x</text>
  <text x="34" y="720" font-size="12" fill="var(--muted)">仓库会作为当前项目里的普通目录出现，不会新建项目。</text>
  <text x="34" y="738" font-size="12" fill="var(--muted)">「分支名」与 From 不同时：克隆后从 From 新建该分支并切换过去。</text>
  <rect x="358" y="754" width="92" height="38" rx="8" fill="none" stroke="var(--border)"/>
  <text x="404" y="777" text-anchor="middle">取消</text>
  <rect x="462" y="754" width="92" height="38" rx="8" fill="none" stroke="currentColor" stroke-width="1.5"/>
  <text x="508" y="777" text-anchor="middle" font-weight="600">克隆（2）</text>
  <text x="34" y="824" font-size="12" fill="var(--muted)">② 收起后的弹窗：已选仓库以标签保留，From / To 对每个仓库生效</text>
</svg>
```

| 交互 | 行为 |
| --- | --- |
| 触发 | 点击或聚焦仓库输入框时展开；仓库池为空时只显示「管理仓库池…」 |
| 列表 | 面板分左右两栏：左栏是全部仓库，最高约 260px，可滚动；输入即时按名称和地址筛选 |
| 多选 | 勾选左栏的复选框，仓库即时出现在右栏「已选」；取消勾选或点右栏的 × 即移除。`role="listbox"` 带 `aria-multiselectable` |
| 键盘 | ↑↓ 移动，回车或空格选中，Esc 只收起下拉（不关弹窗），Tab 收起 |
| 收起 | 收起后（Esc、Tab 或点击面板外），已选仓库以标签列在输入框下方，点 × 可移除 |
| 手输 | 一个仓库都没勾选时，输入的文字照旧当作单个地址克隆；已勾选仓库时输入框只是筛选关键字，不参与克隆 |
| 目录名 | 只在恰好一个仓库时显示；多选时每个仓库用自己的 `name` |
| 定位 | 左栏选项渲染为不可聚焦的 `role="option"`，右栏的 × 不进 Tab 序列（键盘用取消勾选移除），弹窗现有的 Tab 圈定不受影响 |

**4. 批量克隆**

渲染层维护一个待发队列，最多 3 个仓库同时克隆：每个仓库一个命令、一个 requestId，复用现有的回执、取消和错误路径。一个结束就按选择顺序补上下一个。并发上限是 `ExplorerCloneInto.tsx` 里的一个常量，不做成设置。

| 行状态 | 含义 |
| --- | --- |
| 等待 | 还没开始 |
| 克隆中 | 最多同时 3 个；标题显示「已完成 4/10，进行中 3」 |
| 完成 | 显示落点路径和实际传输（SSH / HTTP） |
| 失败 | 显示 Host 返回的错误，继续下一个 |
| 已取消 | 点「取消剩余的克隆」后，在途的逐个发取消命令，其余不再开始 |

- 全部成功：收起弹窗，刷新文件树并定位到第一个新目录（同现状）。
- 有失败：弹窗停留并列出失败原因，已成功的目录保留。
- 目录已存在、分支不存在都只影响那一个仓库。
- 取消：对正在克隆的仓库（最多 3 个）逐个发取消命令，其余标为已取消。

**5. SSH 优先、HTTP 回退（`git-clone-into.ts`）**

```ts
// 只对带 repository 的操作生效；手输地址照旧
const useSsh = repository?.urlSsh !== undefined && operation.skipSsh !== true && (await sshReachable(deps, parent, repository.urlSsh, requestId));
const url = useSsh ? repository.urlSsh : (repository?.urlHttp ?? repository?.urlSsh ?? operation.url);
// …克隆，结果带 via: useSsh ? "ssh" : "http"

async function sshReachable(deps, cwd, url, requestId): Promise<boolean> {
  try {
    await deps.git(cwd, ["ls-remote", "--", url], { requestId, timeoutMs: 10_000, phase: "probing" });
    return true;
  } catch {
    return false; // 探测失败一律视为不通；取消由下一步克隆前的检查接住
  }
}
```

- 探测失败都算不通：连不上、认证失败、仓库在 SSH 下无权限都走 HTTP。
- 用户在探测期间点取消：探测的错误被吞掉，但下一步克隆开始前会抛出「已取消」（`git-process.ts:112`），不会真的发起克隆。
- 同一批里 SSH 已被判为不通的主机，后续仓库带 `skipSsh` 直接走 HTTP，不再各等一次。并发下头 3 个可能同时探测，并行等待合计仍不超过 10 秒。这份记忆放在弹窗里，只在当次批量有效，下次克隆重新探测。
- 只有 HTTP 地址的仓库不探测，直接克隆。

**6. 接缝清单**

| 上游文件 | 改动 | 性质 |
| --- | --- | --- |
| `apps/desktop/src/main.ts` | 构造 store、注册 IPC | 插入 |
| `apps/desktop/src/preload.ts` | 暴露冻结对象 `ompStudioRepoPool` | 插入 |
| `apps/renderer/src/vite-env.d.ts` | 类型声明一行 | 插入 |
| `apps/renderer/src/pageIntents.ts` | `SettingsGroupId` 与允许列表各追加 `"repoPool"` | 改已有行，需在 `fork-seams.md` 注明 |
| `apps/renderer/src/settings/catalog.ts` | 分组元组加一行 | 插入 |
| `apps/renderer/src/SettingsPage.tsx` | 两个 switch 各加一个 `case` | 插入 |
| `apps/renderer/src/sidebar/AppSidebar.tsx` | `ExplorerCloneInto` 的 import 之后、`AppSidebar` 签名之后 | 插入：import 与监听窗口事件的 `useEffect`（文件面板里拿不到 `onRoute`） |
| `packages/client-contract/src/git.ts` | `cloneInto` 与结果类型 | fork 行 |

`git-service.ts` 不用改，探测复用已注入的 `git` 包装。

**7. 测试**

| 范围 | 用例 |
| --- | --- |
| `repo-pool-store.test.ts` | 增删改后重读；样例 YAML 导入导出往返；三种导入冲突；坏 YAML 报错且原文件不动 |
| `git-clone-into.test.ts` | 探测的 argv 与超时；SSH 通走 SSH、不通走 HTTP；`skipSsh` 不探测；`via` 取值；探测被取消时不发起克隆 |
| `RepoPicker.test.tsx` | 聚焦展开、筛选、勾选进右栏、取消勾选或 × 移除、Esc 不关弹窗 |
| `CloneIntoDialog.test.tsx`、`ExplorerCloneInto.test.tsx` | 多选载荷；并发上限 3（第 4 个等待）；失败继续；取消停掉全部在途；SSH 记忆 |
| `RepoPoolSettingsPane.test.tsx` | 列表与增删改（桥替身）；导入摘要；无桥时禁用 |
| `i18n.test.ts` | 既有键对齐用例自动覆盖 |

**8. 验证**

```bash
node scripts/check.mjs --only desktop
node scripts/check.mjs --only renderer
npm run check -- --only renderer --suite i18n.test
npm run test:tooling                 # 改了 preload
npm run check -- --production        # 沙箱 preload 回归
node --test apps/desktop/dist/test/git-clone-into.test.js
# 在 apps/renderer 下跑上面的 fork 测试文件
```

界面验收：预览版与真实模式，同一已挂载页面 `zh → en → zh`；真实 GitLab 上验证 SSH 可用、SSH 断开、HTTP 需要登录三种情况。

## 七、风险预估

无 QPS 类指标。批量规模按一次数十个仓库设计，最多 3 个并发。

| 风险项 | 开发负责人 | qa 负责人 | 备注 |
| --- | --- | --- | --- |
| SSH 探测误判成不通（需要交互的密钥口令、跳板机） | 待补充 | 待补充 | 回退 HTTP，可能触发 HTTP 登录或失败 |
| 防火墙丢包 | 待补充 | 待补充 | 首批最多 3 个并行探测，合计仍是最多 10 秒，之后同主机直接走 HTTP |
| 3 个并发同时触发 HTTP 登录框 | 待补充 | 待补充 | SSH 不通且本机没有缓存 HTTP 凭据时，头 3 个仓库会一起走到 HTTP；需要时先单独克隆一次完成登录 |
| 并发抢带宽和磁盘 | 待补充 | 待补充 | 仓库很大时 3 个并发的总耗时未必更短；上限固定为 3 |
| 批量部分失败 | 待补充 | 待补充 | 逐行展示，成功的保留 |
| 仓库池文件被手改坏 | 待补充 | 待补充 | 保留原文件并报错，可重新导入覆盖 |
| 上游同步冲突 | 待补充 | 待补充 | 集中在 `pageIntents.ts` 两行 |
| 改 preload 引入沙箱包回归 | 待补充 | 待补充 | 跑 `test:tooling` 和 `--production` |
| 生产预览与安装版共用仓库池 | 待补充 | 待补充 | 测试数据会进正式池，是 `stateRoot` 不隔离带来的 |

## 八、重要组件

| 名称 | 是否使用（Y/N） | 关键信息 | 负责人 | 备注 |
| --- | --- | --- | --- | --- |
| mysql | N |  |  |  |
| redis | N |  |  |  |
| rocketmq | N |  |  |  |
| kafka | N |  |  |  |
| git CLI | Y | `ls-remote`（探测，10 秒超时）、`clone --branch`、分支步骤同上一版 | 待补充 | 探测和克隆共用同一 requestId |
| `yaml` | Y | 解析和生成 `repos.yaml` | 待补充 | `apps/desktop` 已在用它但没有声明依赖，本需求补上声明 |

## 九、其他

| 项目 | 是 / 否（Y/N） | 负责人 | 备注 |
| --- | --- | --- | --- |
| 第三方交互 | N |  | 远程仓库交互同现状 |
| 运维特殊操作 | N |  |  |
| 开关 / 灰度 | N |  | 无开关 |
| 文档 | Y | 待补充 | `doc/fork-seams.md` 登记接缝；`doc/feature-index.md` 命令落点加一行 |
| 依赖 | Y | 待补充 | `apps/desktop/package.json` 显式声明 `yaml`，锁文件由 npm 生成 |

## 十、数据库设计及脚本

本次不涉及。

## 十一、接口定义及请求示例

私有桥 `window.ompStudioRepoPool`（新增）：

| 方法 | 入参 | 返回 |
| --- | --- | --- |
| `list()` | 无 | `RepoPoolEntry[]` |
| `save(entry)` | `{ id?, name, urlSsh?, urlHttp?, description? }` | `RepoPoolEntry` |
| `remove(id)` | `string` | 无 |
| `importYaml()` | 无，Main 弹打开对话框 | `{ ok: true, added, updated, skipped }`、`{ ok: false, cancelled: true }` 或 `{ ok: false, message }` |
| `exportYaml()` | 无，Main 弹另存为 | `{ ok: true }`、取消或 `{ ok: false, message }` |
| `onChanged(listener)` | 回调 | 取消订阅函数 |

`git.execute` 的 `cloneInto` 调整类型（既有命令）：

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `url` | string | 否 | 手输地址；与 `repository` 二选一 |
| `repository` | `{ name?, urlSsh?, urlHttp? }` | 否 | 来自仓库池 |
| `skipSsh` | boolean | 否 | 同批已判定 SSH 不通时为 true |

出参新增 `via?: "ssh" | "http"`。

入参示例：

```json
{
  "workspaceId": "workspace-1",
  "operation": {
    "kind": "cloneInto",
    "repository": { "name": "yl-jms-spmnbill-apack-tdsql", "urlSsh": "ssh://git@code.jms.com:2222/ylspm/yl-jms-spmnbill-apack-tdsql.git", "urlHttp": "http://code.jms.com/ylspm/yl-jms-spmnbill-apack-tdsql.git" },
    "parentPath": "libs",
    "fromBranch": "develop",
    "toBranch": "feature/x"
  }
}
```

出参示例（回执 `result`）：

```json
{ "operation": "cloneInto", "message": "Repository cloned", "workspaceId": "workspace-1", "path": "libs/yl-jms-spmnbill-apack-tdsql", "via": "ssh" }
```

## 十二、回滚措施 / 故障预案

- **可回滚**：代码按阶段各自成提交，`git revert` 即可；无迁移。
- **数据**：`repos.yaml` 留在磁盘不影响旧版本；已克隆的目录是普通 git 仓库。
- **故障预案**：SSH 回退误判时，仓库只填 HTTP 地址即可绕过探测；仓库池文件损坏时用「导入」覆盖恢复。
