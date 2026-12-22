import type { MulticaIssueBinding } from "@omp-studio/client-contract";

/**
 * In-memory draft cache for the delivery window. Reopening the same binding
 * shows the last generated or edited content instead of spending another AI
 * summary; only the explicit Regenerate button or a finished delivery clears it.
 */
const summaries = new Map<string, string>();
const pending = new Map<string, Promise<string>>();

type SummaryBinding = Pick<MulticaIssueBinding, "workspaceId" | "issueId" | "sessionId">;

const summaryKey = (binding: SummaryBinding): string =>
  [binding.workspaceId, binding.issueId, binding.sessionId ?? ""].join("\0");

export function cachedDeliverySummary(binding: SummaryBinding): string | undefined {
  return summaries.get(summaryKey(binding));
}

/** Keeps a user edit across closing and reopening the delivery window. */
export function rememberDeliverySummary(binding: SummaryBinding, content: string): void {
  summaries.set(summaryKey(binding), content);
}

/** The next delivery (or another binding) starts from a fresh summary. */
export function clearDeliverySummary(binding: SummaryBinding): void {
  const key = summaryKey(binding);
  summaries.delete(key);
  pending.delete(key);
}

/** Returns a cached summary, joins an in-flight summary, or generates one. */
export function loadDeliverySummary(binding: SummaryBinding, generate: () => Promise<string>): Promise<string> {
  const key = summaryKey(binding);
  const cached = summaries.get(key);
  if (cached !== undefined) return Promise.resolve(cached);
  const running = pending.get(key);
  if (running !== undefined) return running;
  return startSummary(key, generate);
}

/** Explicitly asks for a new summary; the previous content stays cached until it succeeds. */
export function regenerateDeliverySummary(binding: SummaryBinding, generate: () => Promise<string>): Promise<string> {
  return startSummary(summaryKey(binding), generate);
}

function startSummary(key: string, generate: () => Promise<string>): Promise<string> {
  let task!: Promise<string>;
  task = Promise.resolve().then(generate).then(text => {
    if (pending.get(key) === task) {
      pending.delete(key);
      summaries.set(key, text);
    }
    return text;
  }, error => {
    if (pending.get(key) === task) pending.delete(key);
    throw error;
  });
  pending.set(key, task);
  return task;
}

export function __resetMulticaDeliverySummaryCacheForTests(): void {
  summaries.clear();
  pending.clear();
}
