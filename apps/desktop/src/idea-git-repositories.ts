/**
 * [fork] IdeaGit 引擎：发现工作区里的仓库和 worktree，按公共目录合并成日志单元（adrs/007）。
 *
 * 对照 IDEA 2025.2 的做法（类名来自 lib/modules/intellij.platform.vcs.impl.jar 的反编译）：
 *   VcsRootDetectorImpl.scanForRootsInsideDir          从内容根递归找 .git；找到根以后继续往下找，嵌套的仓库也找得到。
 *   VcsRootScanner.visitDirsRecursivelyWithoutExcluded 不跟符号链接（NO_FOLLOW_SYMLINKS）；跳过被忽略的目录。注册表
 *                                                     vcs.root.detector.ignore.pattern 的默认值是「点开头的目录和 vendor」，
 *                                                     vcs.root.detector.folder.depth 默认 -1（整棵树都找）。这里固定 12 层、5 万个条目，
 *                                                     到上界就在结果里说明扫描不完整；另外多跳过构建产物目录。
 *   VcsRootDetectorImpl.scanForRootsAboveDirs            工作区根目录自己不是仓库的根、却在某个仓库里面时（打开的是仓库的子目录），让 git 往上找。
 *                                                     找到的仓库就是根目录那个单元：读提交、写操作都从工作区根目录走，路径都相对它。
 * 和 IDEA 不同的：IDEA 把每个 worktree 当一个单独的根，同一批提交会出现两遍；这里同一个公共目录的 worktree 合成一个单元。
 *
 * IdeaGit 里只有这个文件读目录（architecture.md 第 11 条）。git 只用 rev-parse 和 for-each-ref。
 */
import { createHash } from "node:crypto";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import type { CommandRequestId } from "@omp-studio/client-contract";

import { IdeaGitGitError, type IdeaGitProcess, type IdeaGitRunOptions } from "./idea-git-process.js";
import { readRefs } from "./idea-git-refs.js";
import type { IdeaGitRepositories, IdeaGitRepositoryUnit, IdeaGitWorktree } from "./idea-git-shared.js";

/** 扫描的上界：更深的目录、超出的条目不找，结果里说明扫描不完整。 */
export const DISCOVERY_LIMITS = { depth: 12, entries: 50_000 } as const;
/** 扫描时不进的目录：依赖、供应商代码、构建产物。submodule 另走 .gitmodules，不受这张表影响。 */
const SKIPPED_DIRECTORIES: Record<string, true> = { node_modules: true, vendor: true, dist: true, build: true, out: true, target: true };
/** 一次最多同时探测几个候选，每个起两个 git 进程。 */
const PROBE_CONCURRENCY = 8;

interface Worktree {
  readonly root: string;
  readonly gitDir: string;
  readonly commonDir: string;
  /** 公共目录就在这个工作树自己的 git 目录里。 */
  readonly main: boolean;
}

/** 路径的比较键：绝对路径、正斜杠，Windows 上不分大小写。 */
export function pathKey(path: string): string {
  const normalized = resolve(path).replaceAll("\\", "/");
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

/** 日志单元的键：公共目录的比较键再做哈希，稳定不变。 */
export function unitKey(commonDir: string): string {
  return createHash("sha256").update(pathKey(commonDir)).digest("hex");
}

/** `.gitmodules` 里各个 submodule 的 path。INI 一节一个 submodule：只认 `[submodule "名字"]` 下面的 `path = 值`。 */
export function parseGitModules(text: string): string[] {
  const paths: string[] = [];
  let inSubmodule = false;
  for (const raw of text.split(/\r?\n/u)) {
    const line = raw.trim();
    if (line.startsWith("[")) {
      inSubmodule = /^\[submodule\s+"/u.test(line);
      continue;
    }
    const match = inSubmodule ? /^path\s*=\s*(.+)$/u.exec(line) : null;
    if (match?.[1] !== undefined) paths.push(match[1].trim().replace(/^"|"$/gu, ""));
  }
  return paths.filter(path => path !== "");
}

/** 公共目录下 `worktrees/<名字>/gitdir` 记着那个工作树的 .git 文件在哪里，工作树的根目录是它的上一级。坏掉的条目当它不存在。 */
async function linkedWorktreeRoots(commonDir: string): Promise<string[]> {
  const directory = join(commonDir, "worktrees");
  let names: string[];
  try {
    names = await readdir(directory);
  } catch {
    return [];
  }
  const roots: string[] = [];
  for (const name of names) {
    try {
      const gitdir = (await readFile(join(directory, name, "gitdir"), "utf8")).trim();
      if (gitdir !== "") roots.push(dirname(resolve(gitdir)));
    } catch {
      // 被删掉或者写坏的条目：跳过。
    }
  }
  return roots;
}

/** 最多同时跑 `limit` 个任务，结果按输入的顺序排。 */
export async function mapLimit<T, R>(items: readonly T[], limit: number, task: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await task(items[index]!);
    }
  }));
  return results;
}

/**
 * 目录自己声明的 git 目录：`.git` 是目录就是它；是文件时内容是 `gitdir: <路径>`（submodule、链接 worktree），取那个路径，
 * 相对这个目录。没有 `.git`、或者文件里没写 gitdir 时返回 undefined。
 */
async function gitEntry(directory: string): Promise<string | undefined> {
  const git = join(directory, ".git");
  try {
    if ((await stat(git)).isDirectory()) return git;
  } catch {
    return undefined;
  }
  try {
    const match = /^gitdir:\s*(.+)$/mu.exec(await readFile(git, "utf8"));
    return match?.[1] === undefined ? undefined : resolve(directory, match[1].trim());
  } catch {
    return undefined;
  }
}

/** 两个路径是不是同一个地方：都换成真实路径再比。 */
async function samePath(left: string, right: string): Promise<boolean> {
  const real = async (path: string): Promise<string> => realpath(path).catch(() => path);
  return pathKey(await real(left)) === pathKey(await real(right));
}

/** 问 git：这个工作树属于哪个仓库。不是仓库、`.git` 是坏的时返回 undefined；git 本身出问题（没装、被取消、超时）照常抛。 */
async function probe(git: IdeaGitProcess, root: string, options: IdeaGitRunOptions): Promise<Worktree | undefined> {
  type Outcome = { readonly ok: true; readonly stdout: string } | { readonly ok: false; readonly error: unknown };
  // 两个都跑完才报错：一个先失败了就返回的话，另一个进程还攥着这个目录（Windows 上目录删不掉）。
  const run = (args: readonly string[]) => git.git("rev-parse", root, { ...options, args }).then(
    (stdout: string): Outcome => ({ ok: true, stdout }),
    (error: unknown): Outcome => ({ ok: false, error }),
  );
  try {
    const [common, dir] = await Promise.all([run(["--path-format=absolute", "--git-common-dir"]), run(["--absolute-git-dir"])]);
    if (!common.ok) throw common.error;
    if (!dir.ok) throw dir.error;
    const commonDir = resolve(common.stdout.trim());
    const gitDir = resolve(dir.stdout.trim());
    return { root, gitDir, commonDir, main: pathKey(gitDir) === pathKey(commonDir) };
  } catch (error) {
    if (error instanceof IdeaGitGitError && error.kind === "exit") return undefined;
    throw error;
  }
}

interface Scan {
  /** 有 `.git` 的目录，按扫描的先后。 */
  readonly candidates: string[];
  readonly truncated: boolean;
}

/** 从工作区根目录开始逐层找有 `.git` 的目录。不跟符号链接，不进跳过名单里的目录；点开头的目录（包括 `.git` 自己）也不进。 */
async function scan(workspace: string): Promise<Scan> {
  const candidates: string[] = [];
  const queue: { readonly directory: string; readonly depth: number }[] = [{ directory: workspace, depth: 0 }];
  let entries = DISCOVERY_LIMITS.entries;
  let truncated = false;
  for (let index = 0; index < queue.length; index += 1) {
    const current = queue[index]!;
    if (await gitEntry(current.directory) !== undefined) candidates.push(current.directory);
    let children;
    try {
      children = await readdir(current.directory, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const child of children) {
      entries -= 1;
      if (entries < 0) return { candidates, truncated: true };
      // Dirent 对符号链接只报 isSymbolicLink，不报 isDirectory：链接过去的目录不进，免得绕圈。
      if (!child.isDirectory() || child.name.startsWith(".") || SKIPPED_DIRECTORIES[child.name] !== undefined) continue;
      if (current.depth >= DISCOVERY_LIMITS.depth) {
        truncated = true;
        continue;
      }
      queue.push({ directory: join(current.directory, child.name), depth: current.depth + 1 });
    }
  }
  return { candidates, truncated };
}

/** 这个仓库自己带出来的其他工作树：.gitmodules 里的 submodule、公共目录里登记的链接 worktree、主工作树。路径换成真实路径。 */
async function relatedRoots(item: Worktree): Promise<string[]> {
  const declared = [
    ...parseGitModules(await readFile(join(item.root, ".gitmodules"), "utf8").catch(() => "")).map(path => resolve(item.root, path)),
    ...(await linkedWorktreeRoots(item.commonDir)),
  ];
  // 公共目录是 `<仓库>/.git` 时，主工作树就是它的上一级；submodule 的公共目录在 `.git/modules/` 下，不是这种形状。
  if (basename(item.commonDir) === ".git") declared.push(dirname(item.commonDir));
  const roots: string[] = [];
  for (const root of declared) roots.push(await realpath(root).catch(() => root));
  return roots;
}

/**
 * 找出工作区里的仓库和 worktree，按公共目录合并成日志单元；每个单元带着它操作目标的引用。
 * 根目录自己是一个单元时它排第一，其余按路径排；工作区外的排在最后。
 */
export async function discoverRepositories(git: IdeaGitProcess, workspaceRoot: string, requestId?: CommandRequestId): Promise<IdeaGitRepositories> {
  const options: IdeaGitRunOptions = requestId === undefined ? {} : { requestId };
  const workspace = await realpath(workspaceRoot).catch(() => resolve(workspaceRoot));
  const scanned = await scan(workspace);
  const workspaceKey = pathKey(workspace);
  const examined = new Set<string>();
  const found: Worktree[] = [];
  let skipped = 0;
  const examine = async (root: string): Promise<Worktree | undefined> => {
    const key = pathKey(root);
    if (examined.has(key)) return undefined;
    examined.add(key);
    // submodule 还没检出时它的目录里没有 .git：不算仓库，也不算坏候选。
    const declared = await gitEntry(root);
    if (declared === undefined) return undefined;
    const probed = await probe(git, root, options);
    // .git 是坏的时 git 会往上找到外层的仓库。那不是这个目录自己的仓库：算坏候选，也不能把它当成外层仓库的工作树。
    if (probed === undefined || !(await samePath(probed.gitDir, declared))) {
      skipped += 1;
      return undefined;
    }
    return probed;
  };
  const drain = async (candidates: readonly string[]): Promise<void> => {
    let pending = [...candidates];
    while (pending.length > 0) {
      const batch = pending;
      pending = [];
      const discovered: Worktree[] = [];
      for (const item of await mapLimit(batch, PROBE_CONCURRENCY, examine)) if (item !== undefined) discovered.push(item);
      found.push(...discovered);
      for (const item of discovered) pending.push(...(await relatedRoots(item)).filter(root => !examined.has(pathKey(root))));
    }
  };
  // 第一轮是扫描出来的候选；之后每一轮是新找到的仓库带出来的（嵌套的 submodule 也追得到）。
  // 带出来的路径不受扫描的跳过规则和工作区边界限制。
  await drain(scanned.candidates);
  // 工作区根目录自己不是任何仓库的工作树根：让 git 往上找。打开的是仓库的子目录时，那个仓库就是根目录这个单元，
  // 读提交、写操作都从工作区根目录走。它的链接 worktree 照常并进来；主工作树的根在工作区上面，就是这个单元自己，不另算。
  if (!found.some(item => pathKey(item.root) === workspaceKey)) {
    const enclosing = await probe(git, workspace, options);
    if (enclosing !== undefined) {
      found.push(enclosing);
      await drain((await linkedWorktreeRoots(enclosing.commonDir)).filter(root => !examined.has(pathKey(root))));
    }
  }

  /** 相对工作区根目录的路径：根目录自己是 `.`；在工作区外时是绝对路径。一律用正斜杠。 */
  const locationOf = (root: string): { readonly path: string; readonly insideWorkspace: boolean } => {
    const key = pathKey(root);
    if (key === workspaceKey) return { path: ".", insideWorkspace: true };
    if (key.startsWith(`${workspaceKey}/`)) return { path: relative(workspace, root).replaceAll("\\", "/"), insideWorkspace: true };
    return { path: root.replaceAll("\\", "/"), insideWorkspace: false };
  };
  /** 写操作能不能落在这个 worktree 上，规则和上游 git-service 一样（adrs/008）：在工作区根目录里面；或者是公共目录在工作区里面的仓库登记的链接 worktree。 */
  const writable = (worktree: Worktree): boolean => locationOf(worktree.root).insideWorkspace || (!worktree.main && locationOf(worktree.commonDir).insideWorkspace);
  /** 操作默认落到的 worktree：根目录本身是它的 worktree 就用根目录，否则用能写的，再不行用主工作树，再不行用找到的第一个。 */
  const targetOf = (worktrees: readonly Worktree[]): Worktree =>
    worktrees.find(item => pathKey(item.root) === workspaceKey) ?? worktrees.find(writable) ?? worktrees.find(item => item.main) ?? worktrees[0]!;
  // 按公共目录合并：同一个仓库的几个 worktree 是一个单元，同一批提交只出现一遍。
  const groups = new Map<string, Worktree[]>();
  for (const item of found) groups.set(pathKey(item.commonDir), [...groups.get(pathKey(item.commonDir)) ?? [], item]);
  /** 先排根目录自己，再排工作区里的（按路径），工作区外的最后。 */
  const byLocation = (left: string, right: string): number => {
    const a = locationOf(left);
    const b = locationOf(right);
    return (a.path === "." ? 0 : a.insideWorkspace ? 1 : 2) - (b.path === "." ? 0 : b.insideWorkspace ? 1 : 2) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  };
  const ordered = [...groups.values()]
    .map(worktrees => worktrees.sort((left, right) => byLocation(left.root, right.root)))
    .sort((left, right) => byLocation(targetOf(left).root, targetOf(right).root));

  const refs = await mapLimit(ordered, PROBE_CONCURRENCY, worktrees => readRefs(git, targetOf(worktrees).root, requestId));
  const described = ordered.flatMap((worktrees, index) => {
    const target = targetOf(worktrees);
    // 读引用的过程中仓库被删了：这一个不列。
    if (refs[index] === undefined) return [];
    return [{ worktrees, target, refs: refs[index]!, name: target.root === workspace ? basename(workspace) : basename(target.root) }];
  });
  // 几个单元的目录名一样时改用路径，免得分不清。
  const named = new Map<string, number>();
  for (const item of described) named.set(item.name, (named.get(item.name) ?? 0) + 1);
  const units = described.map((item): IdeaGitRepositoryUnit => ({
    key: unitKey(item.target.commonDir),
    commonDir: item.target.commonDir,
    root: item.target.root,
    gitDir: item.target.gitDir,
    // 哪些 worktree 能写：规则见上面的 writable。
    worktrees: item.worktrees.map((worktree): IdeaGitWorktree => ({
      root: worktree.root,
      gitDir: worktree.gitDir,
      main: worktree.main,
      workspaceRoot: pathKey(worktree.root) === workspaceKey,
      writable: writable(worktree),
    })),
    ...locationOf(item.target.root),
    label: (named.get(item.name) ?? 0) > 1 ? locationOf(item.target.root).path : item.name,
    refs: item.refs,
  }));
  return { units, truncated: scanned.truncated, skipped };
}
