/**
 * [fork] IdeaGit 引擎：一个目录所在仓库的顶层目录。
 * 按路径问 git 的读取（取一个文件的差异、取归属）从顶层跑：交给它们的路径都是相对仓库顶层的（`git diff-tree --name-status`
 * 给的就是，上游读模型里的路径也是）。工作区根目录是仓库的子目录时，从工作区根目录跑，git 会把路径再拼上这段子目录，
 * 仓库根下的文件就找不到了。进程一律设了 `GIT_LITERAL_PATHSPECS=1`，`:(top)` 这类写法不生效，所以换目录，不换路径。
 * 同一个目录只问一次，只留最近用过的几个。
 */
import type { IdeaGitProcess } from "./idea-git-process.js";
import { pathKey } from "./idea-git-repositories.js";

/** 最多记住几个目录的顶层。 */
const LIMIT = 16;
const toplevels = new Map<string, Promise<string>>();

/** 问 git：`directory` 所在仓库的顶层目录（真实路径）。不是仓库时照常抛。 */
export function toplevelOf(git: IdeaGitProcess, directory: string): Promise<string> {
  const key = pathKey(directory);
  const known = toplevels.get(key);
  if (known !== undefined) return known;
  // 不带请求号：哪个请求取消了都影响不到它，结果留给后面的用。
  const found: Promise<string> = git.git("rev-parse", directory, { args: ["--path-format=absolute", "--show-toplevel"] }).then(stdout => stdout.trim());
  toplevels.set(key, found);
  // 没问出来的不留：下次再问。
  void found.catch(() => { if (toplevels.get(key) === found) toplevels.delete(key); });
  for (let oldest = toplevels.keys().next(); toplevels.size > LIMIT && !oldest.done; oldest = toplevels.keys().next()) toplevels.delete(oldest.value);
  return found;
}
