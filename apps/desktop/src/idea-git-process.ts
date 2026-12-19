/**
 * [fork] IdeaGit 唯一执行 git 的地方：只跑只读子命令，参数固定。白名单由 ci/arch-check.mjs
 * 对照 architecture.md 检查，要增减先改文档。进度、超时和输出上限沿用 HostProcessRunner。
 */
import type { CommandRequestId } from "@omp-studio/client-contract";

import { HostProcessRunner, HostProcessError } from "./git-process.js";

export const READ_ONLY_SUBCOMMANDS = ["cat-file", "describe", "diff", "diff-tree", "for-each-ref", "log", "ls-files", "ls-tree", "merge-base", "name-rev", "reflog", "rev-list", "rev-parse", "show", "status", "config"] as const;
export type ReadOnlySubcommand = (typeof READ_ONLY_SUBCOMMANDS)[number];

/** 显示提交或差异的命令才接受这两个选项；rev-parse、for-each-ref 等传了会报 unknown option。 */
const SHOWS_COMMITS: Record<string, true> = { log: true, show: true, diff: true, "diff-tree": true, "rev-list": true };
const SHOWS_COMMITS_ARGS = ["--no-color", "--no-ext-diff"];
/** 同样只有显示提交或差异的命令接受，而且 `diff` 得拿提交来比：`diff --no-index` 只比两个文件，传了会报 unknown option。 */
const ENCODING_ARG = "--encoding=UTF-8";

/** 引擎只认这一种失败；上游的 HostProcessError 不传出本文件。 */
export class IdeaGitGitError extends Error {
  constructor(
    message: string,
    readonly kind: "exit" | "timeout" | "overflow" | "cancelled" | "unavailable",
    readonly stderr: string,
  ) {
    super(message);
    this.name = "IdeaGitGitError";
  }
}

export interface IdeaGitRunOptions {
  readonly args?: ReadonlyArray<string>;
  readonly timeoutMs?: number;
  readonly outputLimit?: number;
  readonly requestId?: CommandRequestId;
  /** 这些退出码不算失败，例如还没有任何提交时 `rev-parse --verify --quiet HEAD` 返回 1。 */
  readonly allowedExitCodes?: ReadonlyArray<number>;
  /** 写给 git 标准输入的内容，例如 `--stdin` 要读的提交号。 */
  readonly input?: string;
}

export class IdeaGitProcess {
  readonly #runner = new HostProcessRunner();

  /** 返回 stdout。失败时抛 IdeaGitGitError。 */
  async git(subcommand: ReadOnlySubcommand, cwd: string, options: IdeaGitRunOptions = {}): Promise<string> {
    if (subcommand === "config" && options.args?.[0] !== "--get") throw new Error("IdeaGit only reads git config with --get");
    const showsEncoding = subcommand in SHOWS_COMMITS && !(subcommand === "diff" && options.args?.includes("--no-index") === true);
    const args = ["-c", "core.quotepath=false", subcommand, ...(subcommand in SHOWS_COMMITS ? SHOWS_COMMITS_ARGS : []), ...(showsEncoding ? [ENCODING_ARG] : []), ...(options.args ?? [])];
    try {
      const result = await this.#runner.run({
        command: "git",
        args,
        cwd,
        readOnly: true,
        // 路径参数一律按字面量匹配，不把仓库里的路径当通配符。
        env: { GIT_LITERAL_PATHSPECS: "1" },
        ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
        ...(options.outputLimit === undefined ? {} : { outputLimit: options.outputLimit }),
        ...(options.requestId === undefined ? {} : { requestId: options.requestId }),
        ...(options.allowedExitCodes === undefined ? {} : { allowedExitCodes: options.allowedExitCodes }),
        ...(options.input === undefined ? {} : { stdin: options.input }),
      });
      return result.stdout;
    } catch (error) {
      if (error instanceof HostProcessError) throw new IdeaGitGitError(error.message, error.kind, error.stderr);
      throw error;
    }
  }

  cancel(requestId: string): void {
    this.#runner.cancel(requestId as CommandRequestId);
  }
}
