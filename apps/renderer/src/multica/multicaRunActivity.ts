import type { MulticaRun } from "@omp-studio/client-contract";

/** Statuses after which a run does no more work. The CLI has also been seen to queue a run before it starts. */
const FINISHED = new Set(["completed", "failed", "cancelled", "error"]);

/**
 * True while a run may still do work: it is not finished and the CLI has not
 * recorded an end time. A status this build does not know counts as active.
 */
export function isRunActive(run: MulticaRun): boolean {
  return run.completedAt === null && !FINISHED.has(run.status);
}

/** The runs that are still active, the ones already executing ahead of any that are only queued. */
export function activeRunsOf(runs: readonly MulticaRun[]): readonly MulticaRun[] {
  return runs.filter(isRunActive).sort((left, right) => Number(right.status === "running") - Number(left.status === "running"));
}

export function timestamp(value: string): number {
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

/** `45s`, `2m 3s`, `1h 2m` from milliseconds. */
export function formatDuration(ms: number): string {
  if (ms < 0) return "";
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export function duration(start: string, end: string | null): string {
  if (end === null || end === "") return "";
  return formatDuration(timestamp(end) - timestamp(start));
}
