import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";

import type { CommandRequestId, OperationProgress } from "@omp-studio/client-contract";

import { createCommandLineToolsGuard, type CommandLineToolsGuard } from "./platform/developer-tools.js";
import { processGroupSpawnOptions, terminateProcessTree } from "./platform/process-tree.js";

const DEFAULT_OUTPUT_LIMIT = 4 * 1024 * 1024;

export interface ProcessRunOptions {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd?: string;
  readonly stdin?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly timeoutMs?: number;
  readonly outputLimit?: number;
  readonly readOnly?: boolean;
  readonly requestId?: CommandRequestId;
  readonly domain?: "git" | "github" | "multica";
  readonly phase?: string;
  readonly allowedExitCodes?: ReadonlyArray<number>;
  /** 边跑边读 stderr 的片段：`git clone/fetch --progress` 的进度就写在这里。 */
  readonly onStderr?: (chunk: string) => void;
}

export interface ProcessRunResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}

export class HostProcessError extends Error {
  constructor(
    message: string,
    readonly exitCode: number | null,
    readonly stdout: string,
    readonly stderr: string,
    readonly kind: "exit" | "timeout" | "overflow" | "cancelled" | "unavailable" = "exit",
    readonly stream?: "stdout" | "stderr",
  ) {
    super(message);
    this.name = "HostProcessError";
  }
}

export function safeTail(value: string): string {
  return value.slice(-4_096)
    .replace(/https?:\/\/[^\s/@]+@/giu, "https://[redacted]@")
    .replace(/\b(?:gh[opusr]_|github_pat_)[A-Za-z0-9_]+\b/gu, "[redacted]")
    .replace(/\bmul_[A-Za-z0-9]+\b/gu, "[redacted]");
}

function killTree(child: ChildProcessWithoutNullStreams): void {
  terminateProcessTree(child, "SIGKILL");
}

export interface HostProcessRunnerOptions {
  /** Defaults to the macOS Command Line Tools check; other platforms have no shims. */
  readonly commandLineTools?: CommandLineToolsGuard;
}

export class HostProcessRunner {
  readonly #commandLineTools: CommandLineToolsGuard | undefined;
  readonly #running = new Map<CommandRequestId, ChildProcessWithoutNullStreams>();
  readonly #pending = new Set<CommandRequestId>();
  readonly #cancelled = new Set<CommandRequestId>();
  readonly #listeners = new Set<(progress: OperationProgress) => void>();
  /** [fork-seam] 由桌面应用启动的 Host 设为 true：`git clone` 是用户当场发起的操作，允许凭据管理器弹登录框；无界面的远程 / Web Host 保持 false。 */
  cloneCredentialPrompt = false;

  constructor(options: HostProcessRunnerOptions = {}) {
    this.#commandLineTools = options.commandLineTools ?? (process.platform === "darwin" ? createCommandLineToolsGuard() : undefined);
  }

  onProgress(listener: (progress: OperationProgress) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  emit(progress: OperationProgress): void {
    for (const listener of [...this.#listeners]) {
      try { listener(progress); } catch { /* isolate listeners */ }
    }
  }

  track(requestId: CommandRequestId): void {
    this.#pending.add(requestId);
  }

  untrack(requestId: CommandRequestId): void {
    this.#pending.delete(requestId);
    this.#cancelled.delete(requestId);
  }

  assertNotCancelled(requestId: CommandRequestId): void {
    if (this.#cancelled.has(requestId)) {
      throw new HostProcessError("process cancelled", null, "", "", "cancelled");
    }
  }

  cancel(requestId: CommandRequestId): boolean {
    const child = this.#running.get(requestId);
    const known = child !== undefined || this.#pending.has(requestId);
    if (!known) return false;
    this.#cancelled.add(requestId);
    if (child !== undefined) killTree(child);
    return known;
  }

  cancelAll(): void {
    for (const requestId of this.#pending) this.#cancelled.add(requestId);
    for (const requestId of this.#running.keys()) this.#cancelled.add(requestId);
    for (const child of this.#running.values()) killTree(child);
  }

  async run(options: ProcessRunOptions): Promise<ProcessRunResult> {
    if (options.requestId !== undefined) this.assertNotCancelled(options.requestId);
    const outputLimit = options.outputLimit ?? DEFAULT_OUTPUT_LIMIT;
    const timeoutMs = options.timeoutMs ?? 15_000;
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      GIT_TERMINAL_PROMPT: "0",
      GCM_INTERACTIVE: "never",
      ...(this.cloneCredentialPrompt && options.command === "git" && options.args[0] === "clone" ? { GCM_INTERACTIVE: "auto" } : {}), // [fork-seam] 克隆时让凭据管理器可以弹登录框
      LC_ALL: "C",
      LANG: "C",
      ...(options.readOnly === true ? { GIT_OPTIONAL_LOCKS: "0" } : {}),
      ...options.env,
    };
    if (this.#commandLineTools !== undefined) {
      const unavailable = await this.#commandLineTools.unavailableReason(options.command, env);
      if (unavailable !== undefined) throw new HostProcessError(unavailable, null, "", "", "unavailable");
      if (options.requestId !== undefined) this.assertNotCancelled(options.requestId);
    }
    // Windows 上统一给 git 打开长路径：深目录 checkout 否则会报 Filename too long，且不依赖用户全局 core.longpaths。
    const args = process.platform === "win32" && options.command === "git"
      ? ["-c", "core.longpaths=true", ...options.args]
      : options.args;
    const child = spawn(options.command, [...args], {
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      shell: false,
      ...processGroupSpawnOptions(),
    });
    if (options.requestId !== undefined) {
      this.#running.set(options.requestId, child);
      this.emit({
        requestId: options.requestId,
        domain: options.domain ?? "git",
        phase: options.phase ?? "running",
        message: options.phase ?? "running",
      });
    }
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let overflow: "stdout" | "stderr" | undefined;
    child.stdin.on("error", () => { /* early child exit can close stdin before end() */ });
    child.stdout.on("error", () => { /* close/error is handled by the child lifecycle */ });
    child.stderr.on("error", () => { /* close/error is handled by the child lifecycle */ });
    child.stdout.on("data", (chunk: Buffer) => {
      stdoutBytes += chunk.byteLength;
      if (stdoutBytes > outputLimit) { overflow ??= "stdout"; killTree(child); return; }
      stdout.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderrBytes += chunk.byteLength;
      if (stderrBytes > outputLimit) { overflow ??= "stderr"; killTree(child); return; }
      stderr.push(chunk);
      options.onStderr?.(chunk.toString("utf8"));
    });
    let timedOut = false;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const text = (chunks: readonly Buffer[]): string => Buffer.concat(chunks).toString("utf8");
    const completion = new Promise<ProcessRunResult>((resolve, reject) => {
        const settle = (run: () => void): void => {
          if (settled) return;
          settled = true;
          if (timer !== undefined) clearTimeout(timer);
          run();
        };
        child.once("error", error => settle(() => reject(error)));
        child.once("close", (code) => {
          if (settled) return;
          const out = text(stdout);
          const err = text(stderr);
          const exitCode = code ?? -1;
          if (overflow) {
            settle(() => reject(new HostProcessError("process output exceeded the safe limit", code, out, safeTail(err), "overflow", overflow)));
          } else if (options.requestId !== undefined && this.#cancelled.has(options.requestId)) {
            settle(() => reject(new HostProcessError("process cancelled", code, out, safeTail(err), "cancelled")));
          } else if (timedOut) {
            settle(() => reject(new HostProcessError("process timed out", code, out, safeTail(err), "timeout")));
          } else if (exitCode !== 0 && !options.allowedExitCodes?.includes(exitCode)) {
            settle(() => reject(new HostProcessError(safeTail(err).trim() || `process exited with code ${exitCode}`, exitCode, out, safeTail(err))));
          } else {
            settle(() => resolve({ stdout: out, stderr: err, exitCode }));
          }
        });
        timer = setTimeout(() => {
          timedOut = true;
          killTree(child);
          // 后台孙进程可能继续持有 stdout/stderr 管道导致 close 永不触发，到点直接报超时。
          settle(() => reject(new HostProcessError("process timed out", null, text(stdout), safeTail(text(stderr)), "timeout")));
        }, timeoutMs);
    });
    if (options.stdin === undefined) child.stdin.end();
    else child.stdin.end(options.stdin, "utf8");
    try {
      return await completion;
    } finally {
      clearTimeout(timer);
      if (options.requestId !== undefined) this.#running.delete(options.requestId);
    }
  }
}

/** FIFO write serialization keyed by the canonical Git common directory. */
export class GitWriteQueue {
  readonly #tails = new Map<string, Promise<void>>();

  async run<T>(key: string, task: () => Promise<T>): Promise<T> {
    const normalized = process.platform === "win32" ? key.toLowerCase() : key;
    const previous = this.#tails.get(normalized) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => { release = resolve; });
    const tail = previous.catch(() => {}).then(() => current);
    this.#tails.set(normalized, tail);
    await previous.catch(() => {});
    try {
      return await task();
    } finally {
      release();
      if (this.#tails.get(normalized) === tail) this.#tails.delete(normalized);
    }
  }
}
