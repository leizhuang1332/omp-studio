/**
 * [fork] IdeaGit 引擎：逐行归属（blame / annotate）。
 * 用 `git blame --porcelain`：每一行先是「提交号 原行号 现行号 [行数]」，第一次出现的提交跟着 author、author-time、summary，
 * 最后是 filename 和以 Tab 开头的内容。同一次提交后面的行只剩「提交号…」、filename 和内容，作者和时间要从第一次出现的地方拿。
 * 路径参数放在 -- 后面，带前导空格或以 - 开头也不会被当成选项。
 */
import type { CommandRequestId } from "@omp-studio/client-contract";

import { IdeaGitGitError, type IdeaGitProcess, type IdeaGitRunOptions } from "./idea-git-process.js";
import { toplevelOf } from "./idea-git-toplevel.js";
import type { IdeaGitBlame, IdeaGitBlameLine } from "./idea-git-shared.js";

/** 归属的输出上限。超过它的文件不取，只告诉界面太大了。 */
const BLAME_LIMIT = 4 * 1024 * 1024;
const HEADER = /^([0-9a-f]{40}) (\d+) (\d+)(?: (\d+))?$/u;

interface Commit {
  author: string;
  authoredAt: string;
  summary: string;
}

/** `git blame --porcelain` 的输出。内容行末尾的 CR 去掉（Windows 检出的文件带它）。 */
export function parseBlame(stdout: string): IdeaGitBlameLine[] {
  const commits = new Map<string, Commit>();
  const lines: IdeaGitBlameLine[] = [];
  let pending: { readonly oid: string; readonly number: number } | undefined;
  let path = "";
  for (const raw of stdout.split("\n")) {
    const header = HEADER.exec(raw);
    if (header !== null) {
      const oid = header[1] ?? "";
      if (!commits.has(oid)) commits.set(oid, { author: "", authoredAt: "", summary: "" });
      pending = { oid, number: Number(header[3]) };
      continue;
    }
    if (pending === undefined) continue;
    if (raw.startsWith("\t")) {
      const commit = commits.get(pending.oid);
      if (commit !== undefined) lines.push({ number: pending.number, text: raw.slice(1).replace(/\r$/u, ""), oid: pending.oid, path, ...commit });
      pending = undefined;
      continue;
    }
    const space = raw.indexOf(" ");
    const key = space < 0 ? raw : raw.slice(0, space);
    const value = space < 0 ? "" : raw.slice(space + 1);
    const commit = commits.get(pending.oid);
    // 邮箱、时区、提交者、previous、boundary 用不上。
    if (key === "filename") path = value;
    else if (commit === undefined) continue;
    else if (key === "author") commit.author = value;
    else if (key === "author-time") commit.authoredAt = new Date(Number(value) * 1000).toISOString();
    else if (key === "summary") commit.summary = value;
  }
  return lines;
}

/** 不带 `oid` 是工作区里的这个文件：没提交的行归到一个全是 0 的提交号。 */
export async function readBlame(git: IdeaGitProcess, repositoryRoot: string, path: string, oid: string | undefined, requestId?: CommandRequestId): Promise<IdeaGitBlame> {
  const options: IdeaGitRunOptions = { ...(requestId === undefined ? {} : { requestId }), outputLimit: BLAME_LIMIT };
  let stdout: string;
  try {
    // 路径相对仓库顶层，从顶层跑 git：工作区根目录可能是仓库的子目录。
    const top = await toplevelOf(git, repositoryRoot);
    stdout = await git.git("blame", top, { ...options, args: ["--porcelain", ...(oid === undefined ? [] : [oid]), "--", path] });
  } catch (error) {
    if (error instanceof IdeaGitGitError && error.kind === "overflow") return { lines: [], binary: false, truncated: true };
    throw error;
  }
  // 二进制文件的内容里有 NUL。
  const binary = stdout.includes("\0");
  return { lines: binary ? [] : parseBlame(stdout), binary, truncated: false };
}
