export type MentionKind = "agent" | "squad" | "member";

export interface ParsedMention {
  readonly kind: MentionKind;
  readonly id: string;
  readonly label: string;
}

export interface MentionRange {
  /** Index of the `@` that opened the picker. */
  readonly start: number;
  /** Caret position when the picker was last synced. */
  readonly end: number;
  readonly query: string;
}

const MENTION_LINK = /\[((?:\\.|[^\]])+)\]\(mention:\/\/(agent|squad|member)\/([^)\s]+)\)/g;
const MENTION_BLOCKERS = /[\s\[\]()]/u;

/**
 * Returns the `@query` window ending at the caret, when that `@` can open the
 * mention picker. Any `@` in the line triggers it; the query must not run into
 * whitespace or Markdown syntax, and an escaped or doubled `@` is ignored.
 */
export function activeMentionQuery(text: string, caret: number): MentionRange | undefined {
  if (caret < 0 || caret > text.length) return undefined;
  const before = text.slice(0, caret);
  const at = before.lastIndexOf("@");
  if (at < 0) return undefined;
  const previous = at > 0 ? before[at - 1] ?? "" : "";
  if (previous === "\\" || previous === "@") return undefined;
  const query = before.slice(at + 1);
  if (MENTION_BLOCKERS.test(query)) return undefined;
  return { start: at, end: caret, query };
}

/** Markdown link Multica parses as a mention; labels escape brackets like the web composer. */
export function serializeMention(kind: MentionKind, id: string, label: string): string {
  const safe = label.replace(/\[/g, "\\[").replace(/\]/g, "\\]");
  return `[@${safe}](mention://${kind}/${id})`;
}

export function parseMentions(text: string): ParsedMention[] {
  const mentions: ParsedMention[] = [];
  for (const match of text.matchAll(MENTION_LINK)) {
    const label = match[1]!.replace(/\\([\[\]])/g, "$1");
    mentions.push({ kind: match[2] as MentionKind, id: match[3]!, label });
  }
  return mentions;
}

/** Unique agent mentions in first-seen order; used for the start/skip controls. */
export function uniqueAgentMentions(text: string): ParsedMention[] {
  const seen = new Set<string>();
  const mentions: ParsedMention[] = [];
  for (const mention of parseMentions(text)) {
    if (mention.kind !== "agent" || seen.has(mention.id)) continue;
    seen.add(mention.id);
    mentions.push(mention);
  }
  return mentions;
}

/** True when sending `text` starts a run: a squad is mentioned, or an agent that `suppressAgentIds` does not cover. */
export function mentionsStartRun(text: string, suppressAgentIds: readonly string[] = []): boolean {
  return parseMentions(text).some(mention =>
    mention.kind === "squad" || (mention.kind === "agent" && !suppressAgentIds.includes(mention.id)));
}
