# 决策：上游的 `git.execute` 和 `git.repository.get` 加一个可选的 `repositoryPath`；IdeaGit 引擎仍然只读；路径校验只在 `git-service.ts` 的一处

# 背景（引用 constraints.md 中的约束）：

- 仓库来源范围：「所有仓库都要能读能写；上游 `git.execute` 做不到就重写或扩展」（【人】）。
- 上游写操作只认工作区根目录；上游写队列按公共目录串行。
- 版本号只能由上游算：破坏性操作要的 `expectedRevision` 是上游对仓库状态的哈希，只能从上游的仓库读模型拿到。
- 第一节「故障容忍」：IdeaGit 坏了只能影响它自己。硬性要求 1：改已有行要登记。硬性要求 2：热点文件里的接缝要点名。硬性要求 16、20。
- 2026-12-11 的裁决：选方案 A；连读模型一起扩展；根目录外的链接 worktree 可读可写，Host 自己读 git 元数据核对。

# 被放弃的选项及原因：

- IdeaGit 自建写路径（方案 B）：同一个公共目录两把锁；上游的校验要重写一份；`adrs/002` 当初放弃它的理由都还在。
- 把嵌套仓库注册成工作区（方案 C）：产品模型变了，新仓库要手动打开；上游身份缓存上限 16 项，超出就释放那个工作区的磁盘监视。
- 只扩写路径、禁用需要版本号的五种操作：和「所有仓库都要能写」冲突。
- IdeaGit 引擎自己算版本号：它是对 `git status` 输出、进行中操作、每个改动文件的 stat、索引文件 stat 的哈希，上游一改算法就对不上。
- 操作不带版本号时让上游跳过核对：破坏性操作失去「你看过的就是这个状态」的保证。
- 改 `#identity(workspaceId)` 让它认仓库目录：它的缓存按工作区号取键、上限 16 项，还会顺手挂上游的磁盘监视。嵌套仓库会把根目录仓库挤出缓存，或者让上游的读路径拿到嵌套仓库的身份。
- 用实例字段或异步上下文把仓库目录悄悄带进 `#identity`：写队列按公共目录并行，不同仓库的操作同时在跑，会串。

# 接受的 trade-off：

上游接缝四个文件。方案 A 起草时写的是两个，核对版本号之后变成五个，再发现 `services.ts` 可以不动，定为四个：

| 文件 | 改动 | 近 400 次提交改动次数 |
|---|---|---|
| `packages/client-contract/src/git.ts` | `GitExecuteInput` 加字段。只插入 | 9 |
| `packages/client-contract/src/operations.ts` | `git.repository.get` 的输入加字段。改已有行。热点文件 | 66 |
| `packages/host-client-api/src/facade/workspace.ts` | 类型断言带上字段。改已有行 | 5 |
| `apps/desktop/src/git-service.ts` | 新增 `#repositoryIdentity`、`#assertRepositoryPath`（插入）；`execute()` 取身份一行、`#executeQueued` 里 11 处、`repository()` 和三个私有方法的签名（改已有行） | 11 |

- `#executeQueued` 的 11 处是机械改动：`#readRepository({ workspaceId })` 和 `#assertRevision(workspaceId, …)` 改成带作用域。上游改这个函数时接缝会冲突，合并后要跑 `apps/desktop/test/idea-git-repository-path.test.ts`。
- `host-client-api/src/services.ts`（58 次）不用动：它的参数只声明 `workspaceId`，多出来的字段照样传得过去。实现时用类型检查确认。
- `packages/**` 里的接缝注释不写 IdeaGit 字样，禁止项 5 不变，这三个文件不进接缝白名单。
- 路径校验放宽到「公共目录在根目录内的仓库登记的链接 worktree」：Host 读 `<公共目录>/worktrees/*/gitdir` 核对，不接受任意路径。根目录外的其他仓库仍然拒绝。
- 嵌套仓库的读模型不走上游的共享缓存，每次读都起 `git status`。上游 Git 面板的行为不变。
- 带仓库目录的写操作完成后，上游照常发 `git.repository.changed`（只带工作区号）。IdeaGit 据此重做发现和指纹比对，不区分是哪个仓库改的。
- 界面每次发写操作都显式带 `repositoryPath`，根仓库带工作区根目录。漏带不会被类型检查发现，靠 `ci/arch-check.mjs` 第 10 条守着。

# 什么情况下这个决策需要重新审视：

- 上游的 `git.execute` 或 `git.repository.get` 开始支持指定仓库目录：删掉接缝，改用上游的。
- 上游重写 `execute()`、`#executeQueued`，或者改了身份和状态缓存的取键方式，接缝冲突到每次同步都要人工重写。
- 要写入的仓库既不在根目录内，也不是根目录内仓库的链接 worktree。
- 类型检查证明 `services.ts` 的签名必须一起改，接缝变成五个文件。
