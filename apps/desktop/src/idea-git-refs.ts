/**
 * [fork] IdeaGit 引擎：HEAD、分支、标签和远程。解析函数是纯函数，直接喂 git 的输出。
 * 字段用 NUL 分隔（for-each-ref 认 `%00`，名字和路径里都不可能出现它），每条记录一行。
 */
import { createHash } from "node:crypto";
import type { CommandRequestId } from "@omp-studio/client-contract";

import { IdeaGitGitError, type IdeaGitProcess, type IdeaGitRunOptions } from "./idea-git-process.js";
import type { IdeaGitBranch, IdeaGitRefs, IdeaGitTag } from "./idea-git-shared.js";

const LOCAL_FORMAT = ["%(refname:short)", "%(objectname)", "%(HEAD)", "%(upstream:short)", "%(upstream:track,nobracket)", "%(worktreepath)"].join("%00");
/** 第一个字段是完整引用名，用来排除 `origin/HEAD` 这类符号引用。 */
const REMOTE_FORMAT = ["%(refname)", "%(refname:short)", "%(objectname)"].join("%00");
const TAG_FORMAT = ["%(refname:short)", "%(objectname)", "%(*objectname)", "%(objecttype)"].join("%00");

function records(stdout: string): string[][] {
  return stdout.split(/\r?\n/u).filter(line => line !== "").map(line => line.split("\0"));
}

export function parseBranches(stdout: string): IdeaGitBranch[] {
  return records(stdout).map(fields => {
    const [name = "", oid = "", head = "", upstream = "", track = "", worktreePath = ""] = fields;
    return {
      name,
      oid,
      current: head === "*",
      ...(upstream ? { upstream } : {}),
      ...(track ? { track } : {}),
      ...(worktreePath ? { worktreePath } : {}),
    };
  }).filter(branch => branch.name !== "");
}

export function parseRemoteBranches(stdout: string): IdeaGitBranch[] {
  return records(stdout)
    .filter(([full]) => !(full ?? "").endsWith("/HEAD"))
    .map(([full = "", name = "", oid = ""]) => ({ name, oid, current: false }))
    .filter(branch => branch.name !== "");
}

/** 附注标签本身是标签对象，%(*objectname) 才是它指向的提交；轻量标签没有这一项。 */
export function parseTags(stdout: string): IdeaGitTag[] {
  return records(stdout).map(([name = "", oid = "", peeled = "", type = ""]) => ({ name, oid: peeled || oid, annotated: type === "tag" })).filter(tag => tag.name !== "");
}

export function remoteNames(branches: readonly IdeaGitBranch[]): string[] {
  const names: string[] = [];
  for (const branch of branches) {
    const remote = branch.name.split("/")[0] ?? "";
    if (remote && !names.includes(remote)) names.push(remote);
  }
  return names;
}

/** 当前工作树里检出的分支也带 worktreepath；这里只保留「在别的工作树里检出」的。 */
export function withoutOwnWorktree(branches: readonly IdeaGitBranch[], worktreeRoot: string): IdeaGitBranch[] {
  const key = (value: string) => (process.platform === "win32" ? value.replaceAll("\\", "/").toLowerCase() : value);
  return branches.flatMap(({ worktreePath, ...branch }) => {
    if (worktreePath === undefined) return [branch];
    return key(worktreePath) === key(worktreeRoot) ? [branch] : [{ ...branch, worktreePath }];
  });
}

/** HEAD 与全部引用的摘要。 */
export function refsFingerprint(head: string | undefined, ...groups: readonly (readonly { readonly name: string; readonly oid: string }[])[]): string {
  const lines = [`HEAD ${head ?? ""}\n`];
  for (const group of groups) for (const item of group) lines.push(`${item.oid} ${item.name}\n`);
  return createHash("sha256").update(lines.join("")).digest("hex");
}

/** 读取一个仓库的引用；这个目录不属于任何 Git 仓库时返回 undefined。 */
export async function readRefs(git: IdeaGitProcess, repositoryRoot: string, requestId?: CommandRequestId): Promise<IdeaGitRefs | undefined> {
  const options: IdeaGitRunOptions = requestId === undefined ? {} : { requestId };
  let commonDir: string;
  try {
    commonDir = (await git.git("rev-parse", repositoryRoot, { ...options, args: ["--path-format=absolute", "--git-common-dir"] })).trim();
  } catch (error) {
    // 工作区不在 Git 仓库里是正常状态，不是错误。
    if (error instanceof IdeaGitGitError && error.kind === "exit" && /not a git repository/i.test(error.stderr)) return undefined;
    throw error;
  }
  const [shallow, headOutput, worktreeRoot, local, remote, tags] = await Promise.all([
    git.git("rev-parse", repositoryRoot, { ...options, args: ["--is-shallow-repository"] }),
    git.git("rev-parse", repositoryRoot, { ...options, args: ["--verify", "--quiet", "HEAD"], allowedExitCodes: [1] }),
    // 裸仓库没有工作树，这条命令返回 128。
    git.git("rev-parse", repositoryRoot, { ...options, args: ["--path-format=absolute", "--show-toplevel"], allowedExitCodes: [128] }),
    git.git("for-each-ref", repositoryRoot, { ...options, args: ["--format", LOCAL_FORMAT, "refs/heads"] }),
    git.git("for-each-ref", repositoryRoot, { ...options, args: ["--format", REMOTE_FORMAT, "refs/remotes"] }),
    git.git("for-each-ref", repositoryRoot, { ...options, args: ["--format", TAG_FORMAT, "refs/tags"] }),
  ]);
  const oid = headOutput.trim() || undefined;
  // 分离 HEAD 时 `--abbrev-ref` 输出 HEAD。
  const branch = oid === undefined ? "HEAD" : (await git.git("rev-parse", repositoryRoot, { ...options, args: ["--abbrev-ref", "HEAD"] })).trim();
  const localBranches = withoutOwnWorktree(parseBranches(local), worktreeRoot.trim());
  const remoteBranches = parseRemoteBranches(remote);
  const allTags = parseTags(tags);
  return {
    commonDir,
    head: { ...(oid ? { oid } : {}), ...(branch !== "HEAD" ? { branch } : {}) },
    local: localBranches,
    remote: remoteBranches,
    tags: allTags,
    remotes: remoteNames(remoteBranches),
    shallow: shallow.trim() === "true",
    fingerprint: refsFingerprint(oid, localBranches, remoteBranches, allTags),
  };
}
