import { randomBytes } from "node:crypto";
import { access, mkdir, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

import type { CommandRequestId } from "@omp-studio/client-contract";
import { StudioHostError } from "@omp-studio/studio-host";

import { desktopText } from "./desktop-language-shared.js";
import { HostProcessError, HostProcessRunner, safeTail } from "./git-process.js";

const READ_TIMEOUT = 20_000;
const WRITE_TIMEOUT = 60_000;
const ERROR_TAIL = 800;

export interface MulticaCliOptions {
  readonly runner: HostProcessRunner;
  /** Private Host directory; every CLI invocation runs here. */
  readonly workDir: string;
  /** Settings override; resolved on every call so a path change applies immediately. */
  readonly cliPath?: () => string | undefined;
  readonly env?: NodeJS.ProcessEnv;
  readonly home?: string;
  readonly exists?: (path: string) => Promise<boolean>;
}

export interface MulticaRunOptions {
  readonly workspaceId?: string;
  readonly write?: boolean;
  readonly requestId?: CommandRequestId;
  readonly phase?: string;
  /** Overrides the runner's default stdout cap (4 MiB) for commands whose output grows with the data. */
  readonly outputLimit?: number;
}

async function isFile(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function isAuthFailure(text: string): boolean {
  return /\b401\b|unauthori[sz]ed|invalid\s+token|token\s+(?:is\s+)?(?:invalid|expired)|not\s+logged\s+in|please\s+(?:log|sign)\s+in/iu.test(text);
}

/**
 * Thin, non-interactive wrapper around the local `multica` CLI.
 *
 * Only `spawn(command, argv)` is used: no shell, no inline bodies, no token on
 * the command line. All bodies are written to files inside the private work
 * directory, which is also the process cwd, so the CLI's inside-cwd rule holds.
 */
export class MulticaCli {
  readonly #runner: HostProcessRunner;
  readonly #workDir: string;
  readonly #cliPath: (() => string | undefined) | undefined;
  readonly #env: NodeJS.ProcessEnv;
  readonly #home: string;
  readonly #exists: (path: string) => Promise<boolean>;

  constructor(options: MulticaCliOptions) {
    this.#runner = options.runner;
    this.#workDir = options.workDir;
    this.#cliPath = options.cliPath;
    this.#env = options.env ?? process.env;
    this.#home = options.home ?? homedir();
    this.#exists = options.exists ?? isFile;
  }

  /** Settings path → env override → the `~/.multica/bin` install → PATH. */
  async executable(): Promise<string> {
    const configured = this.#cliPath?.()?.trim() || this.#env.MULTICA_CLI_PATH?.trim();
    if (configured) return configured;
    const installed = join(this.#home, ".multica", "bin", process.platform === "win32" ? "multica.exe" : "multica");
    return (await this.#exists(installed)) ? installed : "multica";
  }

  /** Run one command and return raw stdout. Appends `--output json`. */
  async run(args: ReadonlyArray<string>, options: MulticaRunOptions = {}): Promise<string> {
    const command = await this.executable();
    // The private cwd is also the only place body files may live, so it must exist
    // before every invocation (read commands never write a body file).
    await mkdir(this.#workDir, { recursive: true, mode: 0o700 });
    const argv = [
      ...(options.workspaceId === undefined ? [] : ["--workspace-id", options.workspaceId]),
      ...args,
      "--output", "json",
    ];
    try {
      const result = await this.#runner.run({
        command,
        args: argv,
        cwd: this.#workDir,
        env: this.#env,
        timeoutMs: options.write === true ? WRITE_TIMEOUT : READ_TIMEOUT,
        domain: "multica",
        ...(options.phase === undefined ? {} : { phase: options.phase }),
        ...(options.requestId === undefined ? {} : { requestId: options.requestId }),
        ...(options.outputLimit === undefined ? {} : { outputLimit: options.outputLimit }),
      });
      return result.stdout;
    } catch (error) {
      throw this.#mapError(error, options.write === true);
    }
  }

  /** Raw `--help` text for one command; used to feature-detect optional flags. */
  async help(args: ReadonlyArray<string>): Promise<string> {
    const command = await this.executable();
    await mkdir(this.#workDir, { recursive: true, mode: 0o700 });
    try {
      const result = await this.#runner.run({
        command,
        args: [...args, "--help"],
        cwd: this.#workDir,
        env: this.#env,
        timeoutMs: READ_TIMEOUT,
        domain: "multica",
      });
      return result.stdout;
    } catch (error) {
      throw this.#mapError(error, false);
    }
  }

  async json<T>(args: ReadonlyArray<string>, options: MulticaRunOptions = {}): Promise<T> {
    const stdout = await this.run(args, options);
    try {
      return JSON.parse(stdout) as T;
    } catch {
      throw new StudioHostError("INTERNAL_ERROR", desktopText(
        `Multica 返回了无法解析的输出：${safeTail(stdout).trim() || "(空)"}`,
        `Multica returned unparseable output: ${safeTail(stdout).trim() || "(empty)"}`,
      ));
    }
  }

  /**
   * Write `content` to a private file, run `use(relativeName)` with the work
   * directory as cwd, then delete the file. The name is always relative.
   */
  async withContentFile<T>(content: string, use: (relativeName: string) => Promise<T>): Promise<T> {
    await mkdir(this.#workDir, { recursive: true, mode: 0o700 });
    const name = `multica-content-${randomBytes(8).toString("hex")}.txt`;
    const path = join(this.#workDir, name);
    await writeFile(path, content, { encoding: "utf8", mode: 0o600, flag: "wx" });
    try {
      return await use(name);
    } finally {
      await rm(path, { force: true });
    }
  }

  #mapError(error: unknown, write: boolean): Error {
    if (error instanceof HostProcessError) {
      if (error.kind === "unavailable") {
        return new StudioHostError("CAPABILITY_UNAVAILABLE", desktopText(
          "无法启动 Multica CLI；请安装 multica 或在设置中指定可执行文件路径",
          "The Multica CLI cannot start; install multica or set its executable path in the panel settings",
        ));
      }
      if (error.kind === "timeout") {
        return new StudioHostError("OUTCOME_UNKNOWN", write
          ? desktopText("Multica 操作超时；写入结果未知，请先到 Multica 页面确认再重试", "The Multica operation timed out; the write result is unknown. Check Multica before retrying")
          : desktopText("Multica 读取超时，请稍后重试", "The Multica read timed out; try again"));
      }
      if (error.kind === "cancelled") {
        return new StudioHostError("OUTCOME_UNKNOWN", write
          ? desktopText("Multica 操作已取消；写入结果未知，请先到 Multica 页面确认", "The Multica operation was cancelled; the write result is unknown. Check Multica first")
          : desktopText("Multica 读取已取消", "The Multica read was cancelled"));
      }
      if (error.kind === "overflow") {
        return new StudioHostError("INTERNAL_ERROR", desktopText("Multica 输出超过安全上限", "The Multica output exceeded the safe limit"));
      }
      const tail = safeTail(error.stderr).trim();
      if (isAuthFailure(tail)) {
        return new StudioHostError("CAPABILITY_UNAVAILABLE", desktopText(
          "Multica CLI 未登录或登录已失效；请在终端执行 multica login",
          "The Multica CLI is not signed in (or its session expired); run `multica login` in a terminal",
        ));
      }
      return new StudioHostError("INVALID_ARGUMENT", tail.slice(-ERROR_TAIL) || desktopText(
        `Multica CLI 退出码 ${error.exitCode ?? "未知"}`,
        `The Multica CLI exited with code ${error.exitCode ?? "unknown"}`,
      ));
    }
    if ((error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
      return new StudioHostError("CAPABILITY_UNAVAILABLE", desktopText(
        "未找到 multica 可执行文件；请安装 multica 或在设置中指定路径",
        "The multica executable was not found; install multica or set its path in the panel settings",
      ));
    }
    return error instanceof Error ? error : new StudioHostError("INTERNAL_ERROR", desktopText("Multica 调用失败", "The Multica call failed"));
  }
}
