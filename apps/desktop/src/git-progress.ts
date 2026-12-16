/**
 * 解析 `git clone --progress` 写在 stderr 的进度行。
 *
 * git 只在 stderr 是终端时自动输出进度；带 `--progress` 才会在没有终端时也输出。
 * runner 固定 `LC_ALL=C`，所以这里的英文标签是稳定的。进度行用 `\r` 覆盖刷新，
 * 也可能混入普通行，按 `\r` 和 `\n` 一起切。
 */

export type GitProgressPhase = "preparing" | "receiving" | "resolving" | "checkout";

export interface GitProgressUpdate {
  readonly phase: GitProgressPhase;
  readonly percent?: number;
  readonly receivedBytes?: number;
}

const PHASE_BY_LABEL: Record<string, GitProgressPhase> = {
  "Enumerating objects": "preparing",
  "Counting objects": "preparing",
  "Compressing objects": "preparing",
  "Receiving objects": "receiving",
  "Resolving deltas": "resolving",
  "Updating files": "checkout",
  "Checking out files": "checkout",
};

const PROGRESS_LINE = /^(Enumerating objects|Counting objects|Compressing objects|Receiving objects|Resolving deltas|Updating files|Checking out files):\s+(\d+)%/u;
const SIZE = /,\s*([\d.]+)\s*([KMGT]?)iB/u;
const SIZE_FACTORS: Record<string, number> = { "": 1, K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4 };

function bytesOf(line: string): number | undefined {
  const match = SIZE.exec(line);
  if (match === null) return undefined;
  const value = Number(match[1]);
  const factor = SIZE_FACTORS[match[2] ?? ""];
  return Number.isFinite(value) && factor !== undefined ? Math.round(value * factor) : undefined;
}

/**
 * 返回一个接收 stderr 文本的函数。只有阶段、百分比或收到的字节数变化时才回调，
 * 并且最多每 `throttleMs` 回调一次，避免成百上千的对象计数刷爆事件通道。
 */
export function createGitProgressParser(emit: (update: GitProgressUpdate) => void, now: () => number = Date.now): (chunk: string) => void {
  let pending = "";
  let lastEmit = Number.NEGATIVE_INFINITY;
  let lastKey = "";

  const handleLine = (raw: string) => {
    const line = raw.trim();
    const match = PROGRESS_LINE.exec(line);
    if (match === null) return;
    const phase = PHASE_BY_LABEL[match[1]!]!;
    const percent = Number(match[2]);
    const receivedBytes = bytesOf(line);
    const key = `${phase}:${String(percent)}:${String(receivedBytes ?? "")}`;
    if (key === lastKey) return;
    const at = now();
    if (at - lastEmit < 200 && percent < 100) return;
    lastEmit = at;
    lastKey = key;
    emit({ phase, ...(Number.isFinite(percent) ? { percent } : {}), ...(receivedBytes === undefined ? {} : { receivedBytes }) });
  };

  return (chunk: string) => {
    pending += chunk;
    const parts = pending.split(/[\r\n]+/u);
    pending = parts.pop() ?? "";
    for (const part of parts) handleLine(part);
  };
}
