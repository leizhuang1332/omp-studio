# 决策：读操作走私有桥，引擎在 worker 线程，不进 client-contract 和 facade

# 背景（引用 constraints.md 中的约束）：

- 与上游 Git 面板的关系：并存，不改上游 Git 面板的代码。
- 上游已有 Git 能力：`git.log.list` 只读 HEAD 的线性历史，没有多分支 DAG，拿不到所有分支和父提交关系。
- 私有桥先例：仓库池用 Main 私有桥，数据不进 client-contract。
- 故障容忍：IdeaGit 坏了只能影响它自己。

# 被放弃的选项及原因：

- 给上游 facade 加查询（方案 B）：要改 `facade.git-core`、`operations.ts`、`git.ts` 三个上游文件，前两个是热点，每次同步上游都要合并。
- 复用上游 `git.log.list`：只有 HEAD 的线性历史，画不出多分支图。
- 把引擎放 Host 进程：读路径仍要经过 facade，等于方案 B。

# 接受的 trade-off：

- 读路径全部自己写，包括日志读取、排图、Diff、blame。
- 依赖上游内部的 `HostProcessRunner`。
- 私有桥没有大载荷、进度、取消的先例，要自己定通道形状。

# 什么情况下这个决策需要重新审视：

- 上游提供所有分支的日志和父提交查询。
- 要支持 SSH 远程工作区或独立 Web Host：私有桥只在本机桌面版有效。

修订（2026-12-11）：「不进 `client-contract` 和 facade」对读路径仍然成立。写嵌套仓库、读它的仓库读模型，要在这两处各加一个可选的 `repositoryPath`，见 `adrs/008`。
