import type { MulticaRunMessage } from "@omp-studio/client-contract";

/** How many steps the list shows before the "show earlier steps" link. */
export const RECENT_STEPS = 9;

/**
 * One line of the step list. A run's messages are token-level thinking
 * fragments, tool calls, their results and text; the list folds a stretch of
 * thinking into one row and pairs each tool result with the call it answered.
 */
export type RunStep =
  | { readonly kind: "thinking"; readonly id: string; readonly seq: number; readonly at: string; readonly count: number; readonly text: string }
  | { readonly kind: "tool"; readonly id: string; readonly seq: number; readonly at: string; readonly message: MulticaRunMessage; readonly result?: MulticaRunMessage }
  | { readonly kind: "message"; readonly id: string; readonly seq: number; readonly at: string; readonly message: MulticaRunMessage };

export function groupRunSteps(messages: readonly MulticaRunMessage[]): RunStep[] {
  const steps: RunStep[] = [];
  const toolIndex = new Map<string, number>();
  let thinking: { readonly seq: number; readonly at: string; count: number; text: string } | undefined;
  const flushThinking = () => {
    if (thinking === undefined) return;
    steps.push({ kind: "thinking", id: `think-${thinking.seq}`, seq: thinking.seq, at: thinking.at, count: thinking.count, text: thinking.text });
    thinking = undefined;
  };
  for (const message of messages) {
    if (message.type === "thinking") {
      if (thinking === undefined) thinking = { seq: message.seq, at: message.createdAt, count: 0, text: "" };
      thinking.count += 1;
      thinking.text += message.content;
      continue;
    }
    flushThinking();
    if (message.type === "tool_use") {
      if (message.callId !== undefined) toolIndex.set(message.callId, steps.length);
      steps.push({ kind: "tool", id: `tool-${message.seq}`, seq: message.seq, at: message.createdAt, message });
      continue;
    }
    if (message.type === "tool_result" && message.callId !== undefined) {
      const index = toolIndex.get(message.callId);
      if (index !== undefined) {
        const owner = steps[index];
        if (owner !== undefined && owner.kind === "tool" && owner.result === undefined) {
          steps[index] = { ...owner, result: message };
          toolIndex.delete(message.callId);
          continue;
        }
      }
    }
    steps.push({ kind: "message", id: `msg-${message.seq}`, seq: message.seq, at: message.createdAt, message });
  }
  flushThinking();
  return steps;
}

/** Badge tone of a tool name: the four families the panel palette names, everything else neutral. */
export type StepTone = "amber" | "blue" | "green" | "accent" | "plain";

export function toolTone(tool: string | undefined): StepTone {
  switch ((tool ?? "").toLowerCase()) {
    case "bash": return "amber";
    case "read":
    case "write":
    case "edit":
    case "multiedit":
    case "notebookedit": return "blue";
    case "grep": return "green";
    case "glob":
    case "skill":
    case "agent":
    case "toolsearch": return "accent";
    default: return "plain";
  }
}

/** Badge tone of a step: folded thinking reads like `Think`, a text message is output. */
export function stepTone(step: RunStep): StepTone {
  if (step.kind === "thinking") return "accent";
  if (step.kind === "tool") return toolTone(step.message.tool);
  if (step.message.type === "text") return "green";
  if (step.message.type === "tool_result") return toolTone(step.message.tool);
  return "plain";
}

const collapse = (value: string): string => value.replace(/\s+/gu, " ").trim();

/** The badge a step shows: the tool name, `Think` for folded thinking, else the message type. */
export function stepBadge(step: RunStep): string {
  if (step.kind === "thinking") return "Think";
  if (step.kind === "tool") return step.message.tool ?? "Tool";
  return step.message.type || "message";
}

/**
 * Single-line summary of a tool call: its most telling argument (a shell
 * command, a file path, a search pattern), or the whole input when it has none.
 */
export function toolSummary(message: MulticaRunMessage): string {
  const native = nativeInput(message.input);
  if (native !== undefined) return native;
  if (typeof message.input === "string") return collapse(message.input);
  if (message.input !== undefined) {
    try {
      return collapse(JSON.stringify(message.input));
    } catch {
      return "";
    }
  }
  return "";
}

function nativeInput(input: unknown): string | undefined {
  if (input === null || typeof input !== "object" || Array.isArray(input)) return undefined;
  const record = input as Record<string, unknown>;
  const text = (key: string): string | undefined => {
    const value = record[key];
    return typeof value === "string" && value.trim() !== "" ? collapse(value) : undefined;
  };
  const command = text("command");
  if (command !== undefined) return command;
  const path = text("file_path") ?? text("path");
  const pattern = text("pattern") ?? text("query");
  if (pattern !== undefined) return path === undefined ? pattern : `${pattern} · ${path}`;
  if (path !== undefined) return path;
  return text("skill") ?? text("url") ?? text("prompt") ?? text("description");
}

/** Single-line preview of a message: a tool result's output, or the message's own text. */
export function messageSummary(message: MulticaRunMessage): string {
  const raw = message.type === "tool_result" ? message.output ?? message.content : message.content;
  const line = collapse(raw);
  if (line === "") return "";
  return message.outputTruncated === true ? `${line}…` : line;
}

/** The text shown when a step row is opened: the full content behind the summary. */
export function stepDetail(step: RunStep): { readonly input?: string; readonly output?: string; readonly text?: string } {
  if (step.kind === "thinking") return { text: step.text.trim() };
  if (step.kind === "tool") {
    const input = formatInput(step.message.input);
    const result = step.result;
    const output = result === undefined ? undefined : (result.output ?? result.content).trim();
    return { ...(input === "" ? {} : { input }), ...(output === undefined || output === "" ? {} : { output }) };
  }
  const message = step.message;
  const text = (message.type === "tool_result" ? message.output ?? message.content : message.content).trim();
  return text === "" ? {} : { text };
}

function formatInput(input: unknown): string {
  if (input === undefined || input === null) return "";
  if (typeof input === "string") return input.trim();
  try {
    return JSON.stringify(input, null, 2);
  } catch {
    return String(input);
  }
}
