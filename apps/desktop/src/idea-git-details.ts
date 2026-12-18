/**
 * [fork] IdeaGit 引擎：提交详情和 Diff，对应 IDEA 的 GitLogProvider.readFullDetails。
 * 变更文件来自 `git diff-tree --name-status` 和 `--numstat`；都带 -z，路径用 NUL 分隔，带空格或汉字的路径不会被转义。
 * 合并提交的变更和差异都相对第一父提交，和 IDEA 一样。
 */
import type { CommandRequestId } from "@omp-studio/client-contract";

import { IdeaGitGitError, type IdeaGitProcess, type IdeaGitRunOptions } from "./idea-git-process.js";
import type { IdeaGitChange, IdeaGitChangeStatus, IdeaGitCommitDetails, IdeaGitDiff, IdeaGitDiffScope } from "./idea-git-shared.js";
import { toplevelOf } from "./idea-git-toplevel.js";

const SHOW_FORMAT = ["%H", "%P", "%aI", "%an", "%ae", "%cI", "%cn", "%ce", "%B"].join("%x00");
const DIFF_TREE = ["-r", "-M", "--root", "--no-commit-id", "-m", "--first-parent"];
/** 差异的输出上限。超过它的差异不取原文，只告诉界面太大了。 */
const DIFF_LIMIT = 2 * 1024 * 1024;
const STATUS: Record<string, IdeaGitChangeStatus> = { A: "added", M: "modified", D: "deleted", R: "renamed", C: "copied", U: "unmerged" };

/** `git show -s --format=<SHOW_FORMAT>` 的输出：提交号、父提交、作者时间、作者、作者邮箱、提交时间、提交者、提交者邮箱、说明。 */
export function parseDetails(stdout: string): Omit<IdeaGitCommitDetails, "changes"> {
  const [oid, parents, authoredAt, author, authorEmail, committedAt, committer, , message] = stdout.split("\0");
  return {
    oid: oid ?? "",
    parents: parents === "" || parents === undefined ? [] : parents.split(" "),
    message: (message ?? "").replace(/\n+$/u, ""),
    author: author ?? "",
    authorEmail: authorEmail ?? "",
    authoredAt: authoredAt ?? "",
    committer: committer ?? "",
    committedAt: committedAt ?? "",
  };
}

/** `git diff-tree --name-status -z` 的输出：`状态\0路径\0`；改名或复制是 `状态\0原路径\0新路径\0`。 */
export function parseNameStatus(stdout: string): IdeaGitChange[] {
  const tokens = stdout.split("\0");
  const changes: IdeaGitChange[] = [];
  for (let index = 0; index + 1 < tokens.length;) {
    const status = STATUS[tokens[index]?.[0] ?? ""] ?? "unknown";
    const first = tokens[index + 1] ?? "";
    const moved = status === "renamed" || status === "copied";
    changes.push(moved ? { path: tokens[index + 2] ?? "", oldPath: first, status } : { path: first, status });
    index += moved ? 3 : 2;
  }
  return changes.filter(change => change.path !== "");
}

/** `git diff-tree --numstat -z` 的输出：`增\t删\t路径\0`，和 --name-status 的顺序一一对应；二进制文件是 `-\t-`。 */
export function parseNumstat(stdout: string): Array<Pick<IdeaGitChange, "additions" | "deletions">> {
  return stdout.split("\0").flatMap(token => {
    const match = /^(\d+|-)\t(\d+|-)\t/su.exec(token);
    // 改名的记录路径是空的，后面还跟着原路径和新路径两个 token，它们匹配不上，会被跳过。
    return match ? [{ additions: match[1] === "-" ? undefined : Number(match[1]), deletions: match[2] === "-" ? undefined : Number(match[2]) }] : [];
  });
}

export async function readDetails(git: IdeaGitProcess, repositoryRoot: string, oid: string, requestId?: CommandRequestId): Promise<IdeaGitCommitDetails> {
  const options: IdeaGitRunOptions = requestId === undefined ? {} : { requestId };
  const details = parseDetails(await git.git("show", repositoryRoot, { ...options, args: ["-s", `--format=${SHOW_FORMAT}`, oid] }));
  const changes = parseNameStatus(await git.git("diff-tree", repositoryRoot, { ...options, args: [...DIFF_TREE, "-z", "--name-status", oid] }));
  const numbers = parseNumstat(await git.git("diff-tree", repositoryRoot, { ...options, args: [...DIFF_TREE, "-z", "--numstat", oid] }));
  return { ...details, changes: changes.map((change, index) => ({ ...change, ...numbers[index] })) };
}

/** 只留 hunk。纯改名、只改了权限的文件没有 hunk。 */
function finishDiff(text: string): IdeaGitDiff {
  if (/^Binary files .* differ$/mu.test(text)) return { binary: true, text: "", truncated: false };
  const start = text.search(/^@@/mu);
  return { binary: false, text: start < 0 ? "" : text.slice(start), truncated: false };
}

/** `oldPath`：改名的文件把原路径一起交给 git，它才认得出这是一次改名；纯改名没有 hunk，`text` 是空串。 */
export async function readDiff(git: IdeaGitProcess, repositoryRoot: string, oid: string, path: string, oldPath: string | undefined, requestId?: CommandRequestId): Promise<IdeaGitDiff> {
  const options: IdeaGitRunOptions = { ...(requestId === undefined ? {} : { requestId }), outputLimit: DIFF_LIMIT };
  let text: string;
  try {
    // 路径相对仓库顶层，从顶层跑 git：工作区根目录可能是仓库的子目录。路径放在 -- 后面，以 - 开头也不会被当成选项。
    const top = await toplevelOf(git, repositoryRoot);
    text = await git.git("diff-tree", top, { ...options, args: ["-p", "-M", "-m", "--first-parent", "--root", "--no-commit-id", "--unified=3", oid, "--", path, ...(oldPath === undefined ? [] : [oldPath])] });
  } catch (error) {
    if (error instanceof IdeaGitGitError && error.kind === "overflow") return { binary: false, text: "", truncated: true };
    throw error;
  }
  return finishDiff(text);
}

/** 工作区里一个文件当前的差异：已暂存看 index 相对 HEAD，未暂存看工作区相对 index，未跟踪看成新文件。 */
export async function readWorktreeDiff(git: IdeaGitProcess, repositoryRoot: string, scope: IdeaGitDiffScope, path: string, oldPath: string | undefined, requestId?: CommandRequestId): Promise<IdeaGitDiff> {
  const options: IdeaGitRunOptions = {
    ...(requestId === undefined ? {} : { requestId }),
    outputLimit: DIFF_LIMIT,
    ...(scope === "untracked" ? { allowedExitCodes: [0, 1] } : {}),
  };
  let text: string;
  try {
    const top = await toplevelOf(git, repositoryRoot);
    if (scope === "untracked") {
      // 未跟踪文件不在 git 的跟踪范围里，--no-index 把 /dev/null 和它比，得到全新增的差异。
      text = await git.git("diff", top, { ...options, args: ["--no-index", "--unified=3", "--", "/dev/null", path] });
    } else {
      text = await git.git("diff", top, {
        ...options,
        args: [...(scope === "staged" ? ["--cached"] : []), "-M", "--unified=3", "--", path, ...(oldPath === undefined ? [] : [oldPath])],
      });
    }
  } catch (error) {
    if (error instanceof IdeaGitGitError && error.kind === "overflow") return { binary: false, text: "", truncated: true };
    throw error;
  }
  return finishDiff(text);
}
