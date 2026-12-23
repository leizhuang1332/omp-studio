import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { StudioClient } from "@omp-studio/client-contract";
import { I18nProvider } from "../i18n";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { PREVIEW_MODE_STORAGE_KEY } from "../preview/mode";
import { MulticaIssuesPanel, type MulticaPanelProject } from "./MulticaIssuesPanel";
import { MULTICA_LINK_EVENT } from "./multicaNavigation";
import { __resetMulticaLinksForTests, multicaLinks } from "./multicaLinksStore";

afterEach(() => { cleanup(); localStorage.clear(); vi.clearAllMocks(); });

function previewPanel(language: "zh" | "en") {
  return <I18nProvider forcedLanguage={language}><PreviewModeProvider switchEnabled>
    <MulticaIssuesPanel client={{ query: vi.fn() } as unknown as StudioClient} visible />
  </PreviewModeProvider></I18nProvider>;
}

it("renders the demo workbench, keeps the selected issue, and switches language in place", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1");
  const view = render(previewPanel("zh"));
  expect(await screen.findByText("Multica 工单")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /DEMO-12/ }));
  expect(await screen.findByRole("heading", { name: "Reconcile bank statement import failures" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "发送评论" })).toHaveProperty("disabled", true);

  view.rerender(previewPanel("en"));
  expect(await screen.findByText("Multica issues")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Reconcile bank statement import failures" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Send comment" })).toHaveProperty("disabled", true);

  view.rerender(previewPanel("zh"));
  expect(await screen.findByText("Multica 工单")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Reconcile bank statement import failures" })).toBeTruthy();
});

it("preview keeps write surfaces disabled with an honest reason", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1");
  render(previewPanel("zh"));
  fireEvent.click(await screen.findByRole("button", { name: /DEMO-12/ }));
  expect(await screen.findByRole("heading", { name: "Reconcile bank statement import failures" })).toBeTruthy();
  const create = screen.getByRole("button", { name: "新建工单" });
  expect(create).toHaveProperty("disabled", true);
  expect(screen.getByRole("textbox", { name: "写评论…" }).getAttribute("aria-disabled")).toBe("true");
  const deletes = screen.getAllByRole("button", { name: "删除" });
  expect(deletes.length).toBeGreaterThan(0);
  expect(deletes.every(button => (button as HTMLButtonElement).disabled)).toBe(true);
  const replies = screen.getAllByRole("textbox", { name: "回复…" });
  expect(replies.length).toBeGreaterThan(0);
  expect(replies.every(editor => editor.getAttribute("aria-disabled") === "true")).toBe(true);
  expect(screen.queryByRole("button", { name: "回复" })).toBeNull();
});

it("renders issue prose as Markdown, folds long comment bodies, and keeps fold state across a language switch", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1");
  const view = render(previewPanel("zh"));
  fireEvent.click(await screen.findByRole("button", { name: /DEMO-12/ }));
  expect(await screen.findByRole("heading", { name: "Reconcile bank statement import failures" })).toBeTruthy();
  const description = () => document.querySelector<HTMLElement>(".mi-detail-main > .mi-section:first-child")!;
  const descriptionToggle = () => within(description()).getByRole("button", { name: /任务描述/ });

  // Description is a document card: starts expanded and folds from its header.
  expect(descriptionToggle().getAttribute("aria-expanded")).toBe("true");
  expect(within(description()).getByText("任务描述")).toBeTruthy();
  expect(Array.from(description().querySelectorAll("strong"), node => node.textContent))
    .toEqual(["Import history", "stored with its parser error"]);
  expect(description().querySelector("table")).toBeTruthy();
  fireEvent.click(descriptionToggle());
  expect(descriptionToggle().getAttribute("aria-expanded")).toBe("false");
  expect(description().querySelector("table")).toBeNull();
  expect(description().querySelector("strong")).toBeNull();
  expect(within(description()).getByRole("button", { name: "展开全文" })).toBeTruthy();
  fireEvent.click(descriptionToggle());
  expect(descriptionToggle().getAttribute("aria-expanded")).toBe("true");
  expect(description().querySelector("table")).toBeTruthy();

  const comment = document.getElementById("mi-comment-preview-comment-1")!;
  expect(comment.querySelector(".mi-markdown strong")?.textContent).toBe("empty");
  expect(within(comment).getByRole("link", { name: "import log" }).getAttribute("href")).toBe("https://multica.example/logs/BATCH-2026-1216-04");
  // Threads start expanded like native Multica: the reply and the single reply box render immediately.
  expect(within(comment).getByRole("button", { name: "收起讨论" }).getAttribute("aria-expanded")).toBe("true");
  expect(within(comment).getByRole("textbox", { name: "回复…" }).getAttribute("aria-disabled")).toBe("true");
  expect(comment.querySelector(".mi-comment-reply")).toBeTruthy();
  // A structured reply folds into a document card with a plain summary; opening it renders Markdown.
  const fold = await within(comment).findByRole("button", { name: "展开全文" });
  const preview = comment.querySelector<HTMLElement>(".mi-doc-preview")!;
  expect(preview.textContent).toContain("Checked the parser");
  expect(preview.textContent).not.toContain("**");
  expect(within(comment).queryByText("before")).toBeNull();
  fireEvent.click(fold);
  expect((await within(comment).findByText("before")).tagName).toBe("STRONG");
  expect(within(comment).getByRole("button", { name: "收起" }).getAttribute("aria-expanded")).toBe("true");

  // Description collapsed state survives the language switch; labels follow the locale.
  fireEvent.click(descriptionToggle());
  view.rerender(previewPanel("en"));
  expect(await screen.findByText("Multica issues")).toBeTruthy();
  expect(within(description()).getByRole("button", { name: /Issue description/ }).getAttribute("aria-expanded")).toBe("false");
  expect(within(comment).getByRole("button", { name: "Show less" }).getAttribute("aria-expanded")).toBe("true");
  view.rerender(previewPanel("zh"));
  expect(await screen.findByText("Multica 工单")).toBeTruthy();
  expect(within(description()).getByRole("button", { name: /任务描述/ }).getAttribute("aria-expanded")).toBe("false");
  expect(within(comment).getByRole("button", { name: "收起" }).getAttribute("aria-expanded")).toBe("true");

  // Reopening an issue starts expanded again.
  const rows = within(document.querySelector<HTMLElement>(".mi-rows")!);
  fireEvent.click(rows.getByRole("button", { name: /DEMO-11/ }));
  fireEvent.click(await rows.findByRole("button", { name: /DEMO-12/ }));
  expect((await within(description()).findByRole("button", { name: /任务描述/ })).getAttribute("aria-expanded")).toBe("true");
});

it("real mode reads the Host and explains a missing CLI", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  const query = vi.fn(async (name: string) => {
    if (name === "multica.status.get") return { installed: false, error: "未找到 multica 可执行文件" };
    if (name === "multica.settings.get") return { autoClaim: false, claimApprovalMode: "write", claimMaxConcurrent: 1, claimPollSeconds: 15, claimTimeoutMinutes: 120 };
    if (name === "multica.workspaces.list") return { workspaces: [] };
    throw new Error("unexpected query");
  });
  render(<I18nProvider forcedLanguage="zh"><PreviewModeProvider switchEnabled>
    <MulticaIssuesPanel client={{ query } as unknown as StudioClient} visible />
  </PreviewModeProvider></I18nProvider>);
  await waitFor(() => expect(screen.getByText("未安装 Multica CLI")).toBeTruthy());
  expect(screen.getByText("未找到 multica 可执行文件")).toBeTruthy();
});

it("a hung status read times out and retry forces a fresh read", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
    const inputs: Array<{ name: string; input: Record<string, unknown> }> = [];
    const query = vi.fn(async (name: string, input: Record<string, unknown> = {}) => {
      inputs.push({ name, input });
      if (name === "multica.status.get") {
        if (input.refresh !== true) return await new Promise(() => {});
        return { installed: true, version: "fixture", user: { id: "u1", name: "Me" }, capabilities: { suppressAgentRun: true } };
      }
      if (name === "multica.settings.get") return { autoClaim: false, claimApprovalMode: "write", claimMaxConcurrent: 1, claimPollSeconds: 15, claimTimeoutMinutes: 120 };
      if (name === "multica.workspaces.list") return { workspaces: [{ id: "ws", name: "WS", slug: "ws" }] };
      if (name === "multica.links.list") return { links: [], bindings: [] };
      if (name === "multica.projects.list") return { projects: [] };
      if (name === "multica.issues.list") return { items: [], total: 0, hasMore: false, nextOffset: 0 };
      if (name === "multica.agents.list" || name === "multica.squads.list" || name === "multica.members.list"
        || name === "multica.runtimes.list" || name === "multica.labels.list") return { [name.split(".")[1]!]: [] };
      throw new Error(`unexpected query ${name}`);
    });
    render(<I18nProvider forcedLanguage="zh"><PreviewModeProvider switchEnabled>
      <MulticaIssuesPanel client={{ query } as unknown as StudioClient} visible />
    </PreviewModeProvider></I18nProvider>);
    expect(await screen.findByText("正在读取 Multica…")).toBeTruthy();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await screen.findByText("无法读取 Multica")).toBeTruthy();
    expect(screen.getByText("读取 Multica 状态超时")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("Multica 工单")).toBeTruthy();
    expect(inputs.some(entry => entry.name === "multica.status.get" && entry.input.refresh === true)).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

const REAL_ISSUE = {
  id: "issue-1", identifier: "DEMO-1", number: 1, title: "Real issue", status: "todo", priority: "none",
  description: "Body", projectId: null as string | null, assigneeId: null as string | null, assigneeType: null as string | null, parentIssueId: null as string | null,
  createdAt: "2026-12-17T00:00:00+08:00", updatedAt: "2026-12-17T00:00:00+08:00",
  startDate: null, dueDate: null, labels: [], metadata: {},
  creatorId: null as string | null, creatorType: null as string | null, ownerId: null as string | null,
  position: 0, workspaceId: "ws",
};

const RUN_FIELDS = {
  issueId: "issue-1", agentId: "a1", createdAt: "2026-12-17T00:00:00+08:00", dispatchedAt: null, startedAt: null, completedAt: null, error: null,
  attempt: 1, maxAttempts: 2, executionMode: "normal", priority: 0, initiatorName: null, runtimeId: null, relativeWorkDir: null,
  canSupplement: false, startClaimSupported: true, prepareLeaseSupported: true, workspaceId: "ws",
};

/** The runs the fixture issue already has: one answered a comment, one was a direct run. Both finished. */
const DEFAULT_RUNS: Array<Record<string, unknown>> = [
  { ...RUN_FIELDS, id: "r1", status: "completed", output: "Run finished", kind: "comment", triggerCommentId: "c2", triggerSummary: "See [@Agent One](mention://agent/a1)" },
  { ...RUN_FIELDS, id: "r2", status: "completed", createdAt: "2026-12-17T00:01:00+08:00", output: "Bootstrap run", kind: "direct", triggerCommentId: null, triggerSummary: null },
];

function realClient(options: { commentsGate?: () => Promise<void>; suppressAgentRun?: boolean; extraComments?: Array<Record<string, unknown>>; runs?: Array<Record<string, unknown>>; refreshedRuns?: Array<Record<string, unknown>>; messages?: Array<Record<string, unknown>>; failCommentOnce?: boolean } = {}) {
  let commentFailed = false;
  const counts: Record<string, number> = {};
  const inputs: Array<{ name: string; input: Record<string, unknown> }> = [];
  const listeners = new Set<(event: unknown) => void>();
  let issue = { ...REAL_ISSUE };
  let settings = { workspaceId: "ws", autoClaim: false, claimApprovalMode: "write", claimMaxConcurrent: 1, claimPollSeconds: 15, claimTimeoutMinutes: 120 };
  let sequence = 0;
  let nextComment = 3;
  const comments: Array<Record<string, unknown>> = [
    { id: "c1", parentId: null, authorId: "user-1", authorType: "member", body: "First comment", createdAt: "2026-12-17T00:00:00+08:00", updatedAt: "2026-12-17T00:00:00+08:00", replyCount: 0, type: "comment", resolved: false, resolvedAt: null, resolvedById: null, resolvedByType: null, reactions: [] },
    { id: "c2", parentId: null, authorId: "user-1", authorType: "member", body: "See [@Agent One](mention://agent/a1)", createdAt: "2026-12-17T00:00:01+08:00", updatedAt: "2026-12-17T00:00:01+08:00", replyCount: 0, type: "comment", resolved: false, resolvedAt: null, resolvedById: null, resolvedByType: null, reactions: [] },
    ...(options.extraComments ?? []),
  ];
  const threadRoot = (comment: Record<string, unknown>): Record<string, unknown> => {
    let current = comment;
    const seen = new Set<string>([String(comment.id)]);
    while (current.parentId !== null) {
      const parent = comments.find(entry => entry.id === current.parentId);
      if (parent === undefined || seen.has(String(parent.id))) break;
      seen.add(String(parent.id));
      current = parent;
    }
    return current;
  };
  const query = vi.fn(async (name: string, input: Record<string, unknown> = {}) => {
    counts[name] = (counts[name] ?? 0) + 1;
    inputs.push({ name, input });
    switch (name) {
      case "multica.status.get":
        return {
          installed: true, version: "fixture", user: { id: "user-1", name: "Fixture user" },
          capabilities: { suppressAgentRun: options.suppressAgentRun !== false },
        };
      case "multica.settings.get":
        return settings;
      case "multica.workspaces.list":
        return { workspaces: [{ id: "ws", name: "Fixture workspace", slug: "ws" }, { id: "ws2", name: "Second workspace", slug: "ws2" }] };
      case "multica.projects.list": {
        const workspace = String(input.workspaceId ?? "ws");
        return { projects: [{ id: workspace === "ws" ? "p1" : "p2", name: workspace === "ws" ? "Project A" : "Project B", status: "", priority: "none", issueCount: 1, doneCount: 0, updatedAt: "", workspaceId: workspace }] };
      }
      case "multica.issues.list": {
        const workspace = String(input.workspaceId ?? "ws");
        const item = workspace === "ws" ? issue : { ...issue, id: "issue-2", identifier: "DEMO-2", title: "Other workspace issue" };
        return { items: [item], total: 1, hasMore: false, nextOffset: 1 };
      }
      case "multica.issues.get":
        return { issue };
      case "multica.issues.comments.list": {
        if (input.threadId === undefined) {
          if (options.commentsGate !== undefined) await options.commentsGate();
          return { items: comments.filter(comment => comment.parentId === null).map(root => {
            const thread = comments.filter(comment => threadRoot(comment).id === root.id);
            return { ...root, replyCount: thread.length - 1 };
          }) };
        }
        const target = comments.find(comment => comment.id === input.threadId) ?? comments.find(comment => comment.parentId === null);
        if (target === undefined) return { items: [], threadId: input.threadId };
        const root = threadRoot(target);
        return { items: [root, ...comments.filter(comment => comment.id !== root.id && threadRoot(comment).id === root.id)], threadId: root.id };
      }
      case "multica.issues.runs":
        return { runs: input.refresh === true && options.refreshedRuns !== undefined ? options.refreshedRuns : options.runs ?? DEFAULT_RUNS };
      case "multica.issues.labels.list": return { labels: [] };
      case "multica.issues.subscribers.list": return { subscribers: [] };
      case "multica.issues.pullRequests.list": return { pullRequests: [] };
      case "multica.issues.runMessages.list": return { messages: options.messages ?? [{ seq: 1, taskId: "r1", issueId: "issue-1", type: "assistant", content: "Run log line", createdAt: "2026-12-17T00:00:01+08:00", occurredAt: null }] };
      case "multica.labels.list": return { labels: [] };
      case "multica.runtimes.list": return { runtimes: [] };
      case "multica.agents.list": return { agents: [{ id: "a1", name: "Agent One", description: "", status: "idle", provider: "claude", runtimeId: null, visibility: "workspace" }] };
      case "multica.squads.list": return { squads: [{ id: "s1", name: "Squad One" }] };
      case "multica.members.list": return { members: [{ id: "member-row-1", userId: "user-uuid-1", name: "Member One", role: "member" }] };
      default: throw new Error(`unexpected query ${name}`);
    }
  });
  const command = vi.fn(async (name: string, input: { kind?: string; workspaceId?: string; assigneeId?: string; priority?: string; status?: string; noStart?: boolean; parentId?: string; body?: string; suppressAgentIds?: readonly string[] } = {}) => {
    const requestId = `req-${++sequence}`;
    let result: unknown;
    if (name === "multica.execute" && input.kind === "issue.comment.add") {
      const created = { id: `c${nextComment++}`, parentId: input.parentId ?? null, authorId: "user-1", authorType: "member", body: input.body ?? "", createdAt: "2026-12-17T01:00:00+08:00", updatedAt: "2026-12-17T01:00:00+08:00", replyCount: 0, type: "comment", resolved: false, resolvedAt: null, resolvedById: null, resolvedByType: null, reactions: [] };
      if (options.failCommentOnce === true && !commentFailed) {
        commentFailed = true;
        result = { operation: "issue.comment.add", message: "failed", issue, failed: true };
      } else {
        comments.push(created);
        issue = { ...issue, updatedAt: "2026-12-17T01:00:00+08:00" };
        result = { operation: "issue.comment.add", message: "Comment sent", issue, commentId: created.id };
      }
    } else if (name === "multica.execute" && input.kind === "issue.update") {
      issue = { ...issue, ...(input.priority === undefined ? {} : { priority: input.priority }) };
      result = { operation: "issue.update", message: "Updated", issue };
    } else if (name === "multica.execute" && input.kind === "issue.status") {
      issue = { ...issue, ...(input.status === undefined ? {} : { status: input.status }) };
      result = { operation: "issue.status", message: "Status changed", issue };
    } else if (name === "multica.execute" && input.kind === "issue.assign") {
      issue = { ...issue, assigneeId: input.assigneeId ?? null, assigneeType: input.assigneeId === undefined ? null : "agent" };
      result = { operation: "issue.assign", message: "Assigned", issue };
    } else if (name === "multica.settings.set") {
      settings = { ...settings, ...(input.workspaceId === undefined ? {} : { workspaceId: input.workspaceId }) };
      result = settings;
    }
    if (result !== undefined) {
      const failed = input.kind === "issue.comment.add" && result !== null && typeof result === "object" && "failed" in result;
      setTimeout(() => {
        for (const listener of [...listeners]) {
          listener({
            kind: "command.receipt",
            receipt: failed
              ? { requestId, commandName: name, status: "failed", error: { code: "INTERNAL_ERROR", message: "The Multica write failed" }, observedAt: "2026-12-17T01:00:00+08:00" }
              : { requestId, commandName: name, status: "completed", result, observedAt: "2026-12-17T01:00:00+08:00" },
          });
        }
      }, 0);
    }
    return { commandName: name, requestId, status: "accepted", acceptedAt: "2026-12-17T00:00:00+08:00" };
  });
  const client = {
    query,
    command,
    subscribe: (_scope: unknown, listener: (event: unknown) => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  } as unknown as StudioClient;
  return { client, query, command, counts, inputs };
}

function renderReal(client: StudioClient) {
  return render(<I18nProvider forcedLanguage="zh"><PreviewModeProvider switchEnabled>
    <MulticaIssuesPanel client={client} visible />
  </PreviewModeProvider></I18nProvider>);
}

function commentEditor(): HTMLElement {
  return screen.getByRole("textbox", { name: "写评论…" });
}

function placeCaret(node: Node, offset: number): void {
  const range = document.createRange();
  range.setStart(node, offset);
  range.collapse(true);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
}

function typeComment(editor: HTMLElement, text: string): void {
  editor.replaceChildren(document.createTextNode(text));
  placeCaret(editor.firstChild!, text.length);
  fireEvent.input(editor);
}

function appendCommentText(editor: HTMLElement, text: string): void {
  const node = document.createTextNode(text);
  editor.appendChild(node);
  placeCaret(node, text.length);
  fireEvent.input(editor);
}

it("loads the issue list once on mount and defers slow catalogs", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  const fake = realClient();
  renderReal(fake.client);
  expect(await screen.findByRole("button", { name: /DEMO-1/ })).toBeTruthy();
  await new Promise(resolve => setTimeout(resolve, 100));
  expect(fake.counts["multica.issues.list"]).toBe(1);
  expect(fake.counts["multica.squads.list"] ?? 0).toBe(0);
  expect(fake.counts["multica.issues.runs"] ?? 0).toBe(0);
});

it("renders issue detail before comments arrive and expands runs in the activity feed", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  let releaseComments!: () => void;
  const commentsGate = new Promise<void>(resolve => { releaseComments = resolve; });
  const fake = realClient({ commentsGate: () => commentsGate });
  renderReal(fake.client);
  fireEvent.click(await screen.findByRole("button", { name: /DEMO-1/ }));
  expect(await screen.findByRole("heading", { name: "Real issue" })).toBeTruthy();
  await waitFor(() => expect(fake.counts["multica.issues.comments.list"]).toBe(1));
  expect(screen.getByText("正在读取评论…")).toBeTruthy();
  releaseComments();
  expect(await screen.findByText("First comment")).toBeTruthy();
  await waitFor(() => expect(fake.counts["multica.issues.runs"]).toBe(1));
  const triggerComment = document.getElementById("mi-comment-c2")!;
  const runButton = await within(triggerComment).findByRole("button", { name: /完成了运行/ });
  expect(screen.queryByText(/其他运行记录/)).toBeNull();
  expect(screen.getAllByRole("button", { name: /完成了运行/ })).toHaveLength(1);
  fireEvent.click(runButton);
  expect(await screen.findByText("Run finished")).toBeTruthy();
});

it("moves a run onto the agent reply it produced, above the reply content", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  const agentReply = {
    id: "c3", parentId: "c1", authorId: "a1", authorType: "agent", body: "Agent answer",
    sourceTaskId: null, createdAt: "2026-12-17T00:00:30+08:00", updatedAt: "2026-12-17T00:00:30+08:00",
    replyCount: 0, type: "comment", resolved: false, resolvedAt: null, resolvedById: null, resolvedByType: null, reactions: [],
  };
  const producedRun = {
    id: "r1", issueId: "issue-1", agentId: "a1", status: "completed",
    createdAt: "2026-12-17T00:00:00+08:00", dispatchedAt: null, startedAt: "2026-12-17T00:00:05+08:00",
    completedAt: "2026-12-17T00:01:00+08:00", error: null, output: "Reply output", attempt: 1, maxAttempts: 2,
    kind: "comment", executionMode: "normal", priority: 0, initiatorName: null,
    triggerCommentId: "c1", triggerSummary: "First comment", runtimeId: null, relativeWorkDir: null,
    canSupplement: false, startClaimSupported: true, prepareLeaseSupported: true, workspaceId: "ws",
  };
  const fake = realClient({ extraComments: [agentReply], runs: [producedRun] });
  renderReal(fake.client);
  fireEvent.click(await screen.findByRole("button", { name: /DEMO-1/ }));
  expect(await screen.findByRole("heading", { name: "Real issue" })).toBeTruthy();
  expect(await screen.findByText("First comment")).toBeTruthy();
  const rootCard = document.getElementById("mi-comment-c1")!;
  const reply = await waitFor(() => {
    const node = document.getElementById("mi-comment-c3");
    expect(node).toBeTruthy();
    return node!;
  });
  const output = reply.querySelector<HTMLElement>(".mi-output-runs");
  expect(output).toBeTruthy();
  expect(within(output!).getByRole("button", { name: /完成了运行/ })).toBeTruthy();
  expect(output!.nextElementSibling?.className).toBe("mi-comment-inset");
  expect(within(rootCard).getAllByRole("button", { name: /完成了运行/ })).toHaveLength(1);
});

it("refreshes a root comment while keeping its collapsed thread folded", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  const extraReply = {
    id: "c3", parentId: "c1", authorId: "user-2", authorType: "member", body: "Reply body",
    sourceTaskId: null, createdAt: "2026-12-17T00:00:10+08:00", updatedAt: "2026-12-17T00:00:10+08:00",
    replyCount: 0, type: "comment", resolved: false, resolvedAt: null, resolvedById: null, resolvedByType: null, reactions: [],
  };
  const initialRun = {
    id: "r1", issueId: "issue-1", agentId: "a1", status: "running",
    createdAt: "2026-12-17T00:00:11+08:00", dispatchedAt: null, startedAt: "2026-12-17T00:00:12+08:00",
    completedAt: null, error: null, attempt: 1, maxAttempts: 2, kind: "comment", executionMode: "normal",
    priority: 0, initiatorName: null, triggerCommentId: "c1", triggerSummary: "First comment", runtimeId: null,
    relativeWorkDir: null, canSupplement: false, startClaimSupported: true, prepareLeaseSupported: true, workspaceId: "ws",
  };
  const refreshedRun = {
    ...initialRun, status: "completed", completedAt: "2026-12-17T00:00:40+08:00", output: "Root run answer",
  };
  const fake = realClient({ extraComments: [extraReply], runs: [initialRun], refreshedRuns: [refreshedRun] });
  renderReal(fake.client);
  fireEvent.click(await screen.findByRole("button", { name: /DEMO-1/ }));
  expect(await screen.findByRole("heading", { name: "Real issue" })).toBeTruthy();
  expect(await screen.findByText("First comment")).toBeTruthy();
  const rootCard = document.getElementById("mi-comment-c1")!;
  fireEvent.click(within(rootCard).getByRole("button", { name: "收起讨论" }));
  expect(within(rootCard).getByRole("button", { name: "展开讨论" }).getAttribute("aria-expanded")).toBe("false");
  expect(within(rootCard).queryByText("Reply body")).toBeNull();
  expect(within(rootCard).queryByRole("textbox", { name: "回复…" })).toBeNull();
  fireEvent.click(within(rootCard).getByRole("button", { name: "刷新此评论" }));
  await waitFor(() => expect(fake.query).toHaveBeenCalledWith("multica.issues.comments.list", {
    issueId: "issue-1", refresh: true, limit: 30,
  }));
  expect(fake.query).toHaveBeenCalledWith("multica.issues.comments.list", {
    issueId: "issue-1", threadId: "c1", limit: 30, refresh: true,
  });
  expect(within(rootCard).getByRole("button", { name: "展开讨论" }).getAttribute("aria-expanded")).toBe("false");
  expect(within(rootCard).getByText("1 条回复")).toBeTruthy();
  expect(within(rootCard).queryByRole("button", { name: /完成了运行/ })).toBeNull();
  expect(within(rootCard).queryByText("Reply body")).toBeNull();
  fireEvent.click(within(rootCard).getByRole("button", { name: "展开讨论" }));
  expect(await within(rootCard).findByRole("button", { name: /完成了运行/ })).toBeTruthy();
  expect(await within(rootCard).findByText("Reply body")).toBeTruthy();
});

it("refreshes a single reply in place without collapsing the thread, run details, or draft", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  const replyComment = {
    id: "c3", parentId: "c1", authorId: "user-2", authorType: "member", body: "What model?",
    sourceTaskId: null, createdAt: "2026-12-17T00:00:10+08:00", updatedAt: "2026-12-17T00:00:10+08:00",
    replyCount: 0, type: "comment", resolved: false, resolvedAt: null, resolvedById: null, resolvedByType: null, reactions: [],
  };
  const initialRun = {
    id: "r1", issueId: "issue-1", agentId: "a1", status: "running",
    createdAt: "2026-12-17T00:00:11+08:00", dispatchedAt: null, startedAt: "2026-12-17T00:00:12+08:00",
    completedAt: null, error: null, attempt: 1, maxAttempts: 2, kind: "comment", executionMode: "normal",
    priority: 0, initiatorName: null, triggerCommentId: "c3", triggerSummary: "What model?", runtimeId: null,
    relativeWorkDir: null, canSupplement: false, startClaimSupported: true, prepareLeaseSupported: true, workspaceId: "ws",
  };
  const refreshedRun = {
    ...initialRun, status: "completed", completedAt: "2026-12-17T00:00:40+08:00", output: "Model answer",
  };
  const fake = realClient({ extraComments: [replyComment], runs: [initialRun], refreshedRuns: [refreshedRun] });
  renderReal(fake.client);
  fireEvent.click(await screen.findByRole("button", { name: /DEMO-1/ }));
  expect(await screen.findByRole("heading", { name: "Real issue" })).toBeTruthy();
  expect(await screen.findByText("First comment")).toBeTruthy();
  const rootCard = document.getElementById("mi-comment-c1")!;
  const reply = await waitFor(() => {
    const node = document.getElementById("mi-comment-c3");
    expect(node).toBeTruthy();
    return node!;
  });
  fireEvent.click(within(reply).getByRole("button", { name: /正在运行/ }));
  const editor = within(rootCard).getByRole("textbox", { name: "回复…" });
  typeComment(editor, "Draft reply");
  fireEvent.click(within(reply).getByRole("button", { name: "刷新此回复" }));
  await waitFor(() => expect(fake.query).toHaveBeenCalledWith("multica.issues.comments.list", {
    issueId: "issue-1", threadId: "c1", limit: 30, refresh: true,
  }));
  expect(fake.query).toHaveBeenCalledWith("multica.issues.runs", { issueId: "issue-1", refresh: true });
  expect(await within(reply).findByRole("button", { name: /完成了运行/ })).toBeTruthy();
  expect(within(reply).queryByRole("button", { name: /正在运行/ })).toBeNull();
  expect(within(reply).getByText("发起人")).toBeTruthy();
  expect(document.getElementById("mi-comment-c3")).toBe(reply);
  expect(within(rootCard).getByRole("textbox", { name: "回复…" }).textContent).toBe("Draft reply");
  expect(fake.counts["multica.issues.get"]).toBe(1);
});

// ---------- 运行中：看不出任务正在被执行，就会被改派、再派发或再 @ 一次 ----------

/** A direct run the daemon is executing right now: no trigger comment and no result yet. */
const RUNNING_RUN = {
  ...RUN_FIELDS, id: "r3", status: "running", kind: "direct", triggerCommentId: null, triggerSummary: null,
  createdAt: "2026-12-17T00:02:00+08:00", dispatchedAt: "2026-12-17T00:02:00+08:00", startedAt: "2026-12-17T00:02:01+08:00",
  initiatorName: "Member One", canSupplement: true,
};
/** `RUN_POLL_MS` in MulticaIssuesPanel.tsx. */
const RUN_POLL_MS = 25_000;

async function openWithRun(runs: Array<Record<string, unknown>>, options: { startOnAssign?: boolean } = {}) {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  if (options.startOnAssign === true) localStorage.setItem("omp.multica.assignStart", "1");
  const fake = realClient({ runs });
  const view = renderReal(fake.client);
  fireEvent.click(await screen.findByRole("button", { name: /DEMO-1/ }));
  expect(await screen.findByRole("heading", { name: "Real issue" })).toBeTruthy();
  expect(await screen.findByRole("status", { name: "Agent 正在执行这个任务" })).toBeTruthy();
  return { fake, view };
}

it("shows a run that is still going and has no comment yet in the detail head and above the activity feed", async () => {
  const { fake, view } = await openWithRun([DEFAULT_RUNS[0]!, RUNNING_RUN]);

  // The agent catalog loads after the list, so the chip names the agent once it has arrived.
  const chip = screen.getByRole("status", { name: "Agent 正在执行这个任务" });
  await waitFor(() => expect(chip.textContent).toContain("Agent One"));
  expect(chip.textContent).toContain("执行中");
  const strip = screen.getByRole("region", { name: "进行中的运行" });
  expect(within(strip).getByRole("button", { name: /正在运行/ })).toBeTruthy();
  // Created + two comments + the run that answered one of them + the run in flight.
  expect(screen.getByText("5 条动态")).toBeTruthy();
  // A second worker cannot be queued from here.
  await waitFor(() => expect(screen.getByRole("combobox", { name: "派给 Agent" })).toHaveProperty("disabled", true));
  expect(screen.getByText("Agent 正在执行这个任务，不能再派一次。")).toBeTruthy();

  // The same state in English, switched in place.
  view.rerender(<I18nProvider forcedLanguage="en"><PreviewModeProvider switchEnabled>
    <MulticaIssuesPanel client={fake.client} visible />
  </PreviewModeProvider></I18nProvider>);
  const english = await screen.findByRole("status", { name: "An agent is running this issue" });
  expect(english.textContent).toContain("running");
  expect(screen.getByRole("region", { name: "Active run" })).toBeTruthy();
});

it("puts a finished run without a trigger comment on the comment its agent posted while it ran", async () => {
  const agentComment = {
    id: "c3", parentId: null, authorId: "a1", authorType: "agent", body: "Review report saved",
    sourceTaskId: null, createdAt: "2026-12-17T00:03:00+08:00", updatedAt: "2026-12-17T00:03:00+08:00",
    replyCount: 0, type: "comment", resolved: false, resolvedAt: null, resolvedById: null, resolvedByType: null, reactions: [],
  };
  // The same agent posted this before the run started: it belongs to an earlier run.
  const earlierComment = { ...agentComment, id: "c4", body: "Earlier note", createdAt: "2026-12-17T00:01:30+08:00", updatedAt: "2026-12-17T00:01:30+08:00" };
  const finished = { ...RUNNING_RUN, status: "completed", completedAt: "2026-12-17T00:04:00+08:00", output: "Review report saved" };
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  const fake = realClient({ extraComments: [agentComment, earlierComment], runs: [finished] });
  renderReal(fake.client);
  fireEvent.click(await screen.findByRole("button", { name: /DEMO-1/ }));
  expect(await screen.findByRole("heading", { name: "Real issue" })).toBeTruthy();
  expect(await screen.findByText("Earlier note")).toBeTruthy();

  const card = document.getElementById("mi-comment-c3")!;
  expect(within(card).getByRole("button", { name: /完成了运行/ })).toBeTruthy();
  expect(card.querySelector(".mi-output-runs")?.nextElementSibling?.className).toBe("mi-comment-inset");
  expect(document.getElementById("mi-comment-c4")!.querySelector(".mi-output-runs")).toBeNull();
  expect(screen.queryByRole("status", { name: "Agent 正在执行这个任务" })).toBeNull();
  expect(screen.queryByRole("region", { name: "进行中的运行" })).toBeNull();
});

it("keeps an active run current while it is shown, and rereads the issue when the run ends", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const runs = [DEFAULT_RUNS[0]!, { ...RUNNING_RUN }];
    const fake = realClient({ runs });
    renderReal(fake.client);
    fireEvent.click(await screen.findByRole("button", { name: /DEMO-1/ }));
    expect(await screen.findByRole("status", { name: "Agent 正在执行这个任务" })).toBeTruthy();
    const runReads = () => fake.inputs.filter(entry => entry.name === "multica.issues.runs");
    expect(runReads()).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(RUN_POLL_MS);
    expect(runReads()).toHaveLength(2);
    // Read through the Host's cache, so windows watching the same issue share one CLI call.
    expect(runReads()[1]!.input).toEqual({ issueId: "issue-1" });

    // The run ends. Its agent posts the result and sets the status on the way out, so both are reread.
    runs.splice(0, runs.length, DEFAULT_RUNS[0]!, { ...RUNNING_RUN, status: "completed", completedAt: "2026-12-17T00:04:00+08:00" });
    await vi.advanceTimersByTimeAsync(RUN_POLL_MS);
    await waitFor(() => expect(screen.queryByRole("status", { name: "Agent 正在执行这个任务" })).toBeNull());
    expect(screen.queryByRole("region", { name: "进行中的运行" })).toBeNull();
    expect(fake.inputs.filter(entry => entry.name === "multica.issues.get" && entry.input.refresh === true)).toHaveLength(1);
    expect(fake.inputs.filter(entry => entry.name === "multica.issues.comments.list" && entry.input.refresh === true)).toHaveLength(1);

    // A failed attempt is often retried right away: one more forced look, then quiet.
    await vi.advanceTimersByTimeAsync(RUN_POLL_MS);
    expect(runReads()).toHaveLength(4);
    expect(runReads()[3]!.input).toEqual({ issueId: "issue-1", refresh: true });
    await vi.advanceTimersByTimeAsync(RUN_POLL_MS * 2);
    expect(runReads()).toHaveLength(4);
  } finally {
    vi.useRealTimers();
  }
});

it("stops refreshing a run while the tab is hidden and reads at once when it is back", async () => {
  let hidden = false;
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const fake = realClient({ runs: [DEFAULT_RUNS[0]!, RUNNING_RUN] });
    renderReal(fake.client);
    fireEvent.click(await screen.findByRole("button", { name: /DEMO-1/ }));
    expect(await screen.findByRole("status", { name: "Agent 正在执行这个任务" })).toBeTruthy();
    const runReads = () => fake.inputs.filter(entry => entry.name === "multica.issues.runs").length;
    expect(runReads()).toBe(1);

    hidden = true;
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(RUN_POLL_MS * 2);
    expect(runReads()).toBe(1);

    hidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
    // Back in view, the run is read at once instead of after another whole interval.
    await waitFor(() => expect(runReads()).toBe(2));
  } finally {
    vi.useRealTimers();
    delete (document as { hidden?: boolean }).hidden;
  }
});

it("closing an issue asks first while an agent is still running it", async () => {
  const { fake } = await openWithRun([DEFAULT_RUNS[0]!, RUNNING_RUN]);
  fireEvent.click(screen.getByRole("combobox", { name: "状态" }));
  fireEvent.click(screen.getByRole("option", { name: "已完成" }));

  const confirm = await screen.findByRole("alert");
  expect(confirm.textContent).toContain("改成「已完成」不会停止它");
  expect(fake.command).not.toHaveBeenCalled();
  fireEvent.click(within(confirm).getByRole("button", { name: "仍要改" }));
  await waitFor(() => expect(fake.command).toHaveBeenCalledWith("multica.execute", {
    kind: "issue.status", issueId: "issue-1", status: "done", noStart: true,
  }));

  // A status that leaves the issue open is written straight away, once the first write has settled.
  await waitFor(() => expect(screen.getByRole("combobox", { name: "状态" })).toHaveProperty("disabled", false));
  expect(screen.getByRole("combobox", { name: "状态" }).textContent).toContain("已完成");
  fireEvent.click(screen.getByRole("combobox", { name: "状态" }));
  fireEvent.click(screen.getByRole("option", { name: "进行中" }));
  await waitFor(() => expect(fake.command).toHaveBeenCalledWith("multica.execute", {
    kind: "issue.status", issueId: "issue-1", status: "in_progress", noStart: true,
  }));
  expect(screen.queryByRole("alert")).toBeNull();
});

it("a comment that mentions an agent asks first while a run is active", async () => {
  const { fake } = await openWithRun([DEFAULT_RUNS[0]!, RUNNING_RUN]);
  await waitFor(() => expect(fake.counts["multica.agents.list"] ?? 0).toBe(1), { timeout: 2000 });
  const editor = commentEditor();
  typeComment(editor, "@Agent");
  fireEvent.keyDown(editor, { key: "Enter" });
  await waitFor(() => expect(editor.querySelector('[data-mention-chip="agent:a1"]')).toBeTruthy());
  expect(screen.getByText("已有 Agent 在执行，发送会再排一次运行。")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "发送评论" }));
  const confirm = await screen.findByRole("alert");
  expect(fake.command).not.toHaveBeenCalled();
  fireEvent.click(within(confirm).getByRole("button", { name: "仍要发送" }));
  await waitFor(() => expect(fake.command).toHaveBeenCalledWith("multica.execute", expect.objectContaining({
    kind: "issue.comment.add", issueId: "issue-1", body: "[@Agent One](mention://agent/a1) ",
  })));
});

it("keeps agents out of the assignee list while assigning one would start a second run", async () => {
  const { fake } = await openWithRun([DEFAULT_RUNS[0]!, RUNNING_RUN], { startOnAssign: true });
  await waitFor(() => expect(fake.counts["multica.members.list"] ?? 0).toBe(1), { timeout: 2000 });
  expect(screen.getByText("有 Agent 在执行，暂时不能把任务派给 Agent 或小队。")).toBeTruthy();
  fireEvent.click(screen.getByRole("combobox", { name: "指派" }));
  expect(screen.queryByRole("option", { name: /Agent One/ })).toBeNull();
  expect(screen.getByRole("option", { name: /Member One/ })).toBeTruthy();
});

it("expands run messages on demand and changes priority through issue.update", async () => {

  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  const fake = realClient();
  renderReal(fake.client);
  fireEvent.click(await screen.findByRole("button", { name: /DEMO-1/ }));
  expect(await screen.findByRole("heading", { name: "Real issue" })).toBeTruthy();
  await waitFor(() => expect(fake.counts["multica.issues.runs"]).toBe(1));
  fireEvent.click(screen.getByRole("button", { name: /完成了运行/ }));
  expect(fake.counts["multica.issues.runMessages.list"] ?? 0).toBe(0);
  fireEvent.click(screen.getByRole("button", { name: /展开消息记录/ }));
  expect(await screen.findByText("Run log line")).toBeTruthy();
  expect(fake.inputs.some(entry => entry.name === "multica.issues.runMessages.list" && entry.input.taskId === "r1")).toBe(true);
  const priority = screen.getAllByRole("combobox").find(button => button.textContent?.includes("无"));
  expect(priority).toBeTruthy();
  fireEvent.click(priority!);
  fireEvent.click(screen.getByRole("option", { name: "高" }));
  await waitFor(() => expect(fake.command).toHaveBeenCalledWith("multica.execute", { kind: "issue.update", issueId: "issue-1", priority: "high" }));
});

const MESSAGE_FIELDS = { taskId: "r1", issueId: "issue-1", occurredAt: null };

it("renders run messages as steps: tool calls keep their arguments, results fold into the call, and thinking folds into one row", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  const fake = realClient({ messages: [
    { ...MESSAGE_FIELDS, seq: 1, type: "thinking", content: "Let me ", createdAt: "2026-12-17T00:00:01+08:00" },
    { ...MESSAGE_FIELDS, seq: 2, type: "thinking", content: "check.", createdAt: "2026-12-17T00:00:01+08:00" },
    { ...MESSAGE_FIELDS, seq: 3, type: "tool_use", content: "", tool: "Bash", callId: "call-1", input: { command: "git status --short" }, createdAt: "2026-12-17T00:00:02+08:00" },
    { ...MESSAGE_FIELDS, seq: 4, type: "tool_result", content: "", tool: "Bash", callId: "call-1", output: " M apps/renderer/src/a.ts", createdAt: "2026-12-17T00:00:03+08:00" },
    { ...MESSAGE_FIELDS, seq: 5, type: "tool_use", content: "", tool: "Read", callId: "call-2", input: { file_path: "docs/prd.md" }, createdAt: "2026-12-17T00:00:04+08:00" },
    { ...MESSAGE_FIELDS, seq: 6, type: "text", content: "All done.", createdAt: "2026-12-17T00:00:05+08:00" },
  ] });
  renderReal(fake.client);
  fireEvent.click(await screen.findByRole("button", { name: /DEMO-1/ }));
  expect(await screen.findByRole("heading", { name: "Real issue" })).toBeTruthy();
  fireEvent.click(await screen.findByRole("button", { name: /完成了运行/ }));
  fireEvent.click(screen.getByRole("button", { name: /展开消息记录/ }));

  expect(await screen.findByText("思考片段 2 条")).toBeTruthy();
  expect(screen.getByText("git status --short")).toBeTruthy();
  expect(screen.getByText("docs/prd.md")).toBeTruthy();
  expect(screen.getByText("All done.")).toBeTruthy();
  // The tool result is folded into the call that produced it, not a row of its own.
  expect(screen.getAllByText("Bash")).toHaveLength(1);
  expect(document.querySelectorAll(".mi-step")).toHaveLength(4);

  fireEvent.click(screen.getByRole("button", { name: /Bash.*git status --short/ }));
  expect(screen.getByText(/"command": "git status --short"/)).toBeTruthy();
  expect(screen.getByText(/M apps\/renderer\/src\/a\.ts/)).toBeTruthy();
});

it("colors every step badge, including write tools and text messages", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  const fake = realClient({ messages: [
    { ...MESSAGE_FIELDS, seq: 1, type: "tool_use", content: "", tool: "Write", callId: "call-1", input: { file_path: "docs/report.md" }, createdAt: "2026-12-17T00:00:01+08:00" },
    { ...MESSAGE_FIELDS, seq: 2, type: "tool_use", content: "", tool: "Edit", callId: "call-2", input: { file_path: "docs/report.md" }, createdAt: "2026-12-17T00:00:02+08:00" },
    { ...MESSAGE_FIELDS, seq: 3, type: "text", content: "Done.", createdAt: "2026-12-17T00:00:03+08:00" },
    { ...MESSAGE_FIELDS, seq: 4, type: "thinking", content: "Hm", createdAt: "2026-12-17T00:00:04+08:00" },
  ] });
  renderReal(fake.client);
  fireEvent.click(await screen.findByRole("button", { name: /DEMO-1/ }));
  expect(await screen.findByRole("heading", { name: "Real issue" })).toBeTruthy();
  fireEvent.click(await screen.findByRole("button", { name: /完成了运行/ }));
  const toggle = screen.getByRole("button", { name: /展开消息记录/ });
  expect(toggle.querySelector("svg")).toBeTruthy();
  fireEvent.click(toggle);

  expect(await screen.findByText("Write")).toBeTruthy();
  expect(screen.getByText("Write").className).toContain("mi-tool-blue");
  expect(screen.getByText("Edit").className).toContain("mi-tool-blue");
  expect(screen.getByText("text").className).toContain("mi-tool-green");
  expect(screen.getByText("Think").className).toContain("mi-tool-accent");
});

it("shows only the newest steps of a long run until the earlier ones are asked for", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  const messages = Array.from({ length: 12 }, (_, index) => ({
    ...MESSAGE_FIELDS, seq: index + 1, type: "text", content: `Step ${index + 1}`, createdAt: "2026-12-17T00:00:01+08:00",
  }));
  const fake = realClient({ messages });
  renderReal(fake.client);
  fireEvent.click(await screen.findByRole("button", { name: /DEMO-1/ }));
  expect(await screen.findByRole("heading", { name: "Real issue" })).toBeTruthy();
  fireEvent.click(await screen.findByRole("button", { name: /完成了运行/ }));
  fireEvent.click(screen.getByRole("button", { name: /展开消息记录/ }));

  expect(await screen.findByText("Step 12")).toBeTruthy();
  expect(screen.queryByText("Step 3")).toBeNull();
  expect(screen.getAllByText("12 个步骤").length).toBeGreaterThan(0);
  fireEvent.click(screen.getByRole("button", { name: /显示前面的 3 个步骤/ }));
  expect(await screen.findByText("Step 1")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /显示前面的/ })).toBeNull();
});

it("folds a run's field grid while keeping its messages reachable", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  const fake = realClient();
  renderReal(fake.client);
  fireEvent.click(await screen.findByRole("button", { name: /DEMO-1/ }));
  expect(await screen.findByRole("heading", { name: "Real issue" })).toBeTruthy();
  fireEvent.click(await screen.findByRole("button", { name: /完成了运行/ }));
  expect(screen.getByText("发起人")).toBeTruthy();
  const toggle = screen.getByRole("button", { name: "运行信息" });
  expect(toggle.getAttribute("aria-expanded")).toBe("true");

  fireEvent.click(toggle);
  expect(screen.queryByText("发起人")).toBeNull();
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(screen.getByRole("button", { name: /展开消息记录/ })).toBeTruthy();

  fireEvent.click(toggle);
  expect(await screen.findByText("发起人")).toBeTruthy();
});

it("a comment write shows optimistically and does not re-fetch comments or detail", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  const fake = realClient();
  renderReal(fake.client);
  fireEvent.click(await screen.findByRole("button", { name: /DEMO-1/ }));
  expect(await screen.findByRole("heading", { name: "Real issue" })).toBeTruthy();
  await waitFor(() => expect(fake.counts["multica.issues.comments.list"]).toBe(1));
  expect(fake.counts["multica.issues.get"]).toBe(1);
  typeComment(commentEditor(), "New comment");
  fireEvent.click(screen.getByRole("button", { name: "发送评论" }));
  expect(commentEditor().textContent).toBe("");
  expect(await screen.findByText("New comment")).toBeTruthy();
  expect(await screen.findByText("Comment sent")).toBeTruthy();
  expect(fake.command).toHaveBeenCalledWith("multica.execute", { kind: "issue.comment.add", issueId: "issue-1", body: "New comment" });
  expect(fake.counts["multica.issues.get"]).toBe(1);
  expect(fake.counts["multica.issues.comments.list"]).toBe(1);
  expect(document.getElementById("mi-comment-c3")?.textContent).toContain("New comment");
});

it("a failed comment write removes the optimistic comment and restores the draft", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  const fake = realClient({ failCommentOnce: true });
  renderReal(fake.client);
  fireEvent.click(await screen.findByRole("button", { name: /DEMO-1/ }));
  expect(await screen.findByRole("heading", { name: "Real issue" })).toBeTruthy();
  expect(await screen.findByText("First comment")).toBeTruthy();
  typeComment(commentEditor(), "Will fail");
  fireEvent.click(screen.getByRole("button", { name: "发送评论" }));
  expect(commentEditor().textContent).toBe("");
  expect(await screen.findByText("Will fail")).toBeTruthy();
  await waitFor(() => expect(screen.queryByText("Will fail")).toBeNull());
  expect(screen.getByText("The Multica write failed")).toBeTruthy();
  expect(commentEditor().textContent).toBe("Will fail");
});

it("switching workspace persists the setting and reloads the scoped list", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  const fake = realClient();
  renderReal(fake.client);
  fireEvent.click(await screen.findByRole("button", { name: /DEMO-1/ }));
  expect(await screen.findByRole("heading", { name: "Real issue" })).toBeTruthy();
  const workspaceSelect = screen.getAllByRole("combobox").find(button => button.textContent?.includes("Fixture workspace"));
  expect(workspaceSelect).toBeTruthy();
  fireEvent.click(workspaceSelect!);
  fireEvent.click(screen.getByRole("option", { name: "Second workspace" }));
  expect(await screen.findByRole("button", { name: /DEMO-2/ })).toBeTruthy();
  expect(fake.command).toHaveBeenCalledWith("multica.settings.set", { workspaceId: "ws2" });
  expect(fake.inputs.some(entry => entry.name === "multica.issues.list" && entry.input.workspaceId === "ws2")).toBe(true);
  expect(screen.queryByRole("heading", { name: "Real issue" })).toBeNull();
  const projectSelect = screen.getAllByRole("combobox").find(button => button.textContent?.includes("全部项目"));
  expect(projectSelect).toBeTruthy();
  fireEvent.click(projectSelect!);
  expect(screen.getByRole("option", { name: "Project B" })).toBeTruthy();
  expect(screen.queryByRole("option", { name: "Project A" })).toBeNull();
});

it("the assign start switch controls whether noStart is sent", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  const fake = realClient();
  renderReal(fake.client);
  fireEvent.click(await screen.findByRole("button", { name: /DEMO-1/ }));
  expect(await screen.findByRole("heading", { name: "Real issue" })).toBeTruthy();
  await waitFor(() => expect(fake.counts["multica.agents.list"] ?? 0).toBe(1), { timeout: 2000 });
  const startSwitch = screen.getByRole("checkbox", { name: "指派后启动 Agent" });
  expect((startSwitch as HTMLInputElement).checked).toBe(false);
  fireEvent.click(startSwitch);
  const assigneeSelect = screen.getAllByRole("combobox").find(button => button.textContent?.includes("未指派"));
  expect(assigneeSelect).toBeTruthy();
  fireEvent.click(assigneeSelect!);
  fireEvent.click(screen.getByRole("option", { name: /Agent One/ }));
  await waitFor(() => expect(fake.command).toHaveBeenCalledWith("multica.execute", expect.objectContaining({
    kind: "issue.assign", issueId: "issue-1", assigneeId: "a1", noStart: false,
  })));
});

it("assigns a human member by user id, not the membership record id", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  const fake = realClient();
  renderReal(fake.client);
  fireEvent.click(await screen.findByRole("button", { name: /DEMO-1/ }));
  expect(await screen.findByRole("heading", { name: "Real issue" })).toBeTruthy();
  await waitFor(() => expect(fake.counts["multica.members.list"] ?? 0).toBe(1), { timeout: 2000 });
  const assigneeSelect = screen.getAllByRole("combobox").find(button => button.textContent?.includes("未指派"));
  expect(assigneeSelect).toBeTruthy();
  fireEvent.click(assigneeSelect!);
  fireEvent.click(screen.getByRole("option", { name: /Member One/ }));
  await waitFor(() => expect(fake.command).toHaveBeenCalledWith("multica.execute", expect.objectContaining({
    kind: "issue.assign", issueId: "issue-1", assigneeId: "user-uuid-1",
  })));
  await waitFor(() => {
    const select = screen.getAllByRole("combobox").find(button => button.textContent?.includes("Member One"));
    expect(select).toBeTruthy();
  });
});

it("opens the @ picker mid-line, renders chips in the editor, and renders sent mentions as tags", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  const fake = realClient();
  renderReal(fake.client);
  fireEvent.click(await screen.findByRole("button", { name: /DEMO-1/ }));
  expect(await screen.findByRole("heading", { name: "Real issue" })).toBeTruthy();
  await waitFor(() => expect(fake.counts["multica.agents.list"] ?? 0).toBe(1), { timeout: 2000 });
  const tag = await waitFor(() => {
    const found = document.querySelector<HTMLElement>(".md-mention-tag");
    expect(found).toBeTruthy();
    return found!;
  });
  expect(tag.textContent).toBe("@Agent One");
  const editor = commentEditor();

  typeComment(editor, "hello @");
  const list = await screen.findByRole("listbox");
  expect(within(list).getByText("Agent One")).toBeTruthy();
  expect(within(list).getByText("Squad One")).toBeTruthy();
  expect(within(list).getByText("Member One")).toBeTruthy();

  fireEvent.keyDown(editor, { key: "ArrowDown" });
  fireEvent.keyUp(editor, { key: "ArrowDown" });
  expect(screen.getByRole("option", { selected: true }).textContent).toContain("Squad One");

  typeComment(editor, "hello @Agent");
  expect(within(screen.getByRole("listbox")).queryByText("Squad One")).toBeNull();
  fireEvent.keyDown(editor, { key: "Enter" });
  await waitFor(() => expect(editor.querySelector('[data-mention-chip="agent:a1"]')).toBeTruthy());
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(editor.textContent).toBe("hello @Agent One ");

  appendCommentText(editor, "@Member");
  fireEvent.keyDown(editor, { key: "Enter" });
  await waitFor(() => expect(editor.querySelector('[data-mention-chip="member:user-uuid-1"]')).toBeTruthy());
  expect(editor.textContent).toBe("hello @Agent One @Member One ");

  const chip = screen.getByRole("button", { name: /Agent One.*发送后开始工作/ });
  fireEvent.click(chip);
  fireEvent.click(screen.getByRole("menuitemradio", { name: /本次不会开始/ }));
  expect(screen.getByRole("button", { name: /Agent One.*本次不会开始/ })).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "发送评论" }));
  await waitFor(() => expect(fake.command).toHaveBeenCalledWith("multica.execute", expect.objectContaining({
    kind: "issue.comment.add",
    issueId: "issue-1",
    body: "hello [@Agent One](mention://agent/a1) [@Member One](mention://member/user-uuid-1) ",
    suppressAgentIds: ["a1"],
  })));
  await waitFor(() => expect(editor.textContent).toBe(""));
});

it("replies from the single bottom box and always targets the thread root", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  const fake = realClient();
  renderReal(fake.client);
  fireEvent.click(await screen.findByRole("button", { name: /DEMO-1/ }));
  expect(await screen.findByRole("heading", { name: "Real issue" })).toBeTruthy();
  expect(await screen.findByText("First comment")).toBeTruthy();

  const rootCard = document.getElementById("mi-comment-c1")!;
  expect(screen.queryByRole("button", { name: "回复" })).toBeNull();
  const replyEditor = within(rootCard).getByRole("textbox", { name: "回复…" });
  typeComment(replyEditor, "Root reply");
  fireEvent.click(within(rootCard).getByRole("button", { name: "发送回复" }));
  await waitFor(() => expect(fake.command).toHaveBeenCalledWith("multica.execute", {
    kind: "issue.comment.add", issueId: "issue-1", body: "Root reply", parentId: "c1",
  }));
  expect(await screen.findByText("Root reply")).toBeTruthy();
  expect(within(rootCard).getByRole("textbox", { name: "回复…" }).textContent).toBe("");

  typeComment(within(rootCard).getByRole("textbox", { name: "回复…" }), "Second reply");
  fireEvent.click(within(rootCard).getByRole("button", { name: "发送回复" }));
  await waitFor(() => expect(fake.command).toHaveBeenCalledWith("multica.execute", {
    kind: "issue.comment.add", issueId: "issue-1", body: "Second reply", parentId: "c1",
  }));
  await screen.findByText("Second reply");
  const replies = Array.from(rootCard.querySelectorAll(".mi-comment-reply"));
  expect(replies.map(reply => reply.id)).toEqual(["mi-comment-c3", "mi-comment-c4"]);
  expect(replies.every(reply => reply.className === "mi-comment-reply")).toBe(true);
  expect(replies.every(reply => reply.querySelector(".mi-comment-reply-box") === null)).toBe(true);
  const boxes = rootCard.querySelectorAll(".mi-comment-reply-box");
  expect(boxes).toHaveLength(1);
  expect(rootCard.querySelector(".mi-comment-replies")?.lastElementChild?.className).toBe("mi-comment-reply-box");
  expect(fake.inputs.filter(entry => entry.name === "multica.issues.comments.list" && entry.input.threadId === "c1").length).toBeGreaterThan(0);
});

it("sends on Enter and inserts a newline on Shift+Enter", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  const fake = realClient();
  renderReal(fake.client);
  fireEvent.click(await screen.findByRole("button", { name: /DEMO-1/ }));
  expect(await screen.findByRole("heading", { name: "Real issue" })).toBeTruthy();
  expect(await screen.findByText("First comment")).toBeTruthy();

  const rootCard = document.getElementById("mi-comment-c1")!;
  const editor = within(rootCard).getByRole("textbox", { name: "回复…" });
  typeComment(editor, "Line one");
  fireEvent.keyDown(editor, { key: "Enter", shiftKey: true });
  expect(editor.textContent).toBe("Line one\n");
  expect(fake.command).not.toHaveBeenCalled();

  fireEvent.keyDown(editor, { key: "Enter" });
  await waitFor(() => expect(fake.command).toHaveBeenCalledWith("multica.execute", {
    kind: "issue.comment.add", issueId: "issue-1", body: "Line one\n", parentId: "c1",
  }));
});

it("restores the placeholder after deleting the editor content", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  const fake = realClient();
  renderReal(fake.client);
  fireEvent.click(await screen.findByRole("button", { name: /DEMO-1/ }));
  expect(await screen.findByRole("heading", { name: "Real issue" })).toBeTruthy();
  expect(await screen.findByText("First comment")).toBeTruthy();
  const editor = within(document.getElementById("mi-comment-c1")!).getByRole("textbox", { name: "回复…" });
  typeComment(editor, "draft");
  expect(editor.dataset.empty).toBe("false");
  typeComment(editor, "");
  expect(editor.dataset.empty).toBe("true");
  // A contenteditable can keep a lingering <br> after deleting; it is still empty.
  editor.replaceChildren(document.createElement("br"));
  placeCaret(editor, 0);
  fireEvent.input(editor);
  expect(editor.dataset.empty).toBe("true");
});

it("supports mentions and the no-start choice inside a reply", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  const fake = realClient();
  renderReal(fake.client);
  fireEvent.click(await screen.findByRole("button", { name: /DEMO-1/ }));
  expect(await screen.findByRole("heading", { name: "Real issue" })).toBeTruthy();
  await waitFor(() => expect(fake.counts["multica.agents.list"] ?? 0).toBe(1), { timeout: 2000 });

  fireEvent.click(within(document.getElementById("mi-comment-c1")!).getByRole("textbox", { name: "回复…" }));
  const editor = within(document.getElementById("mi-comment-c1")!).getByRole("textbox", { name: "回复…" });
  typeComment(editor, "@");
  expect(within(await screen.findByRole("listbox")).getByText("Agent One")).toBeTruthy();
  fireEvent.keyDown(editor, { key: "Enter" });
  await waitFor(() => expect(editor.querySelector('[data-mention-chip="agent:a1"]')).toBeTruthy());

  fireEvent.click(screen.getByRole("button", { name: /Agent One.*发送后开始工作/ }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: /本次不会开始/ }));
  fireEvent.click(within(document.getElementById("mi-comment-c1")!).getByRole("button", { name: "发送回复" }));
  await waitFor(() => expect(fake.command).toHaveBeenCalledWith("multica.execute", {
    kind: "issue.comment.add",
    issueId: "issue-1",
    body: "[@Agent One](mention://agent/a1) ",
    parentId: "c1",
    suppressAgentIds: ["a1"],
  }));
});

it("keeps an open reply draft across a language switch", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  const fake = realClient();
  const view = renderReal(fake.client);
  fireEvent.click(await screen.findByRole("button", { name: /DEMO-1/ }));
  expect(await screen.findByRole("heading", { name: "Real issue" })).toBeTruthy();
  expect(await screen.findByText("First comment")).toBeTruthy();
  fireEvent.click(within(document.getElementById("mi-comment-c1")!).getByRole("textbox", { name: "回复…" }));
  const editor = within(document.getElementById("mi-comment-c1")!).getByRole("textbox", { name: "回复…" });
  typeComment(editor, "Draft reply");

  view.rerender(<I18nProvider forcedLanguage="en"><PreviewModeProvider switchEnabled>
    <MulticaIssuesPanel client={fake.client} visible />
  </PreviewModeProvider></I18nProvider>);
  const rootCard = document.getElementById("mi-comment-c1")!;
  const english = await within(rootCard).findByRole("textbox", { name: "Reply…" });
  expect(english.textContent).toBe("Draft reply");
  expect(within(rootCard).getByRole("button", { name: "Send reply" })).toBeTruthy();
});

it("closes the picker on Escape and disables the no-start option when the CLI cannot suppress runs", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  const fake = realClient({ suppressAgentRun: false });
  renderReal(fake.client);
  fireEvent.click(await screen.findByRole("button", { name: /DEMO-1/ }));
  expect(await screen.findByRole("heading", { name: "Real issue" })).toBeTruthy();
  await waitFor(() => expect(fake.counts["multica.agents.list"] ?? 0).toBe(1), { timeout: 2000 });
  const editor = commentEditor();

  typeComment(editor, "@");
  expect(await screen.findByRole("listbox")).toBeTruthy();
  fireEvent.keyDown(editor, { key: "Escape" });
  expect(screen.queryByRole("listbox")).toBeNull();

  typeComment(editor, "@Agent");
  fireEvent.keyDown(editor, { key: "Enter" });
  await waitFor(() => expect(editor.querySelector('[data-mention-chip="agent:a1"]')).toBeTruthy());
  fireEvent.click(screen.getByRole("button", { name: /Agent One.*发送后开始工作/ }));
  const skip = screen.getByRole("menuitemradio", { name: /本次不会开始/ }) as HTMLButtonElement;
  expect(skip.disabled).toBe(true);
  expect(screen.getByText("当前 Multica CLI 不支持，升级后可用")).toBeTruthy();
});

it("wraps structured or agent multi-paragraph comments in a document card and keeps short remarks as prose", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  const docComment = {
    id: "c3", parentId: null, authorId: "user-1", authorType: "member",
    body: "## 评审结论\n\n- 第一条\n- 第二条\n- 第三条\n\n**注意**：需要复核。",
    sourceTaskId: null, createdAt: "2026-12-17T00:02:00+08:00", updatedAt: "2026-12-17T00:02:00+08:00",
    replyCount: 0, type: "comment", resolved: false, resolvedAt: null, resolvedById: null, resolvedByType: null, reactions: [],
  };
  const shortComment = { ...docComment, id: "c4", body: "Short remark." };
  const agentReply = {
    ...docComment, id: "c5", authorId: "a1", authorType: "agent",
    body: "第一段结论。\n\n第二段说明。\n\n第三段收尾。",
  };
  const fake = realClient({ extraComments: [docComment, shortComment, agentReply] });
  renderReal(fake.client);
  fireEvent.click(await screen.findByRole("button", { name: /DEMO-1/ }));
  expect(await screen.findByRole("heading", { name: "Real issue" })).toBeTruthy();

  const docEl = document.getElementById("mi-comment-c3")!;
  expect(within(docEl).getByRole("button", { name: "展开全文" })).toBeTruthy();
  expect(docEl.querySelector(".mi-doc")).toBeTruthy();
  expect(docEl.querySelector(".mi-doc-meta")?.textContent).toContain("Fixture user");
  // A short remark does not become a document card.
  const shortEl = document.getElementById("mi-comment-c4")!;
  expect(shortEl.querySelector(".mi-doc")).toBeNull();
  expect(within(shortEl).getByText("Short remark.")).toBeTruthy();
  // An agent's multi-paragraph reply is a document too, even without a heading.
  const agentEl = document.getElementById("mi-comment-c5")!;
  expect(agentEl.querySelector(".mi-doc")).toBeTruthy();
  expect(within(agentEl).getByRole("button", { name: "展开全文" })).toBeTruthy();
});

it("puts a reply's quote into its document card header", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  const reply = {
    id: "c3", parentId: "c1", authorId: "user-2", authorType: "member", body: "What changed?",
    sourceTaskId: null, createdAt: "2026-12-17T00:00:10+08:00", updatedAt: "2026-12-17T00:00:10+08:00",
    replyCount: 0, type: "comment", resolved: false, resolvedAt: null, resolvedById: null, resolvedByType: null, reactions: [],
  };
  const nested = {
    ...reply, id: "c4", parentId: "c3", authorId: "a1", authorType: "agent",
    body: "## 结论\n\n第一条结论。\n\n第二条说明。\n\n第三条补充。",
    createdAt: "2026-12-17T00:01:00+08:00", updatedAt: "2026-12-17T00:01:00+08:00",
  };
  const fake = realClient({ extraComments: [reply, nested] });
  renderReal(fake.client);
  fireEvent.click(await screen.findByRole("button", { name: /DEMO-1/ }));
  expect(await screen.findByRole("heading", { name: "Real issue" })).toBeTruthy();
  const nestedEl = await waitFor(() => {
    const node = document.getElementById("mi-comment-c4");
    expect(node).toBeTruthy();
    return node!;
  });
  // The quote is no longer a line of its own above the body; it shares the card header with the meta.
  expect(nestedEl.querySelector(".mi-reply-target")).toBeNull();
  const quote = nestedEl.querySelector(".mi-doc-quote");
  expect(quote?.textContent).toContain("What changed?");
  expect(nestedEl.querySelector(".mi-doc-title.has-quote")?.contains(quote!)).toBe(true);
});

// ---------- 项目关联：列表跟随当前项目 ----------

function renderWithProject(client: StudioClient, project: MulticaPanelProject) {
  return render(<I18nProvider forcedLanguage="zh"><PreviewModeProvider switchEnabled>
    <MulticaIssuesPanel client={client} visible project={project} />
  </PreviewModeProvider></I18nProvider>);
}

/** `realClient()`, plus a Host whose link table maps each local workspace in `links` to a Multica project. */
function linkedClient(links: Readonly<Record<string, string>>) {
  const fake = realClient();
  const base = fake.query;
  const query = vi.fn(async (name: string, input: Record<string, unknown> = {}) => {
    if (name === "multica.links.list") {
      return {
        links: Object.entries(links).map(([workspaceId, projectId]) => ({ workspaceId, multicaWorkspaceId: "ws", projectId, via: "existing", resources: [], createdAt: "", updatedAt: "" })),
        bindings: [],
      };
    }
    return base(name, input);
  });
  (fake.client as { query: unknown }).query = query;
  // The wrapper only adds one answer; every recorded input still comes from the base mock.
  return { ...fake, query } as unknown as ReturnType<typeof realClient>;
}

const lastListInput = (fake: ReturnType<typeof realClient>) => fake.inputs.filter(call => call.name === "multica.issues.list").at(-1)!.input;

afterEach(() => __resetMulticaLinksForTests());

it("follows the current project's Multica link, lets a manual choice win, and follows again after the project changes", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  const fake = linkedClient({ "local-1": "p1", "local-2": "p1" });
  multicaLinks().arm({ client: fake.client, preview: false });
  const view = renderWithProject(fake.client, { workspaceId: "local-1", name: "ops-bill-api" });

  expect(await screen.findByText("跟随当前项目「Project A」")).toBeTruthy();
  await waitFor(() => expect(lastListInput(fake).projectId).toBe("p1"));

  // Picking "all projects" is the user's call; the banner steps aside.
  const projectSelect = screen.getAllByRole("combobox").find(button => button.textContent?.includes("跟随当前项目"));
  fireEvent.click(projectSelect!);
  fireEvent.click(screen.getByRole("option", { name: "全部项目" }));
  await waitFor(() => expect(lastListInput(fake).projectId).toBeUndefined());
  expect(document.querySelector(".mi-follow")).toBeNull();

  view.rerender(<I18nProvider forcedLanguage="zh"><PreviewModeProvider switchEnabled>
    <MulticaIssuesPanel client={fake.client} visible project={{ workspaceId: "local-2", name: "settlement-calc" }} />
  </PreviewModeProvider></I18nProvider>);
  expect(await screen.findByText("跟随当前项目「Project A」")).toBeTruthy();
  await waitFor(() => expect(lastListInput(fake).projectId).toBe("p1"));
});

it("clears the open issue when the current project switches to another linked project", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  const fake = linkedClient({ "local-1": "p1", "local-2": "p2" });
  multicaLinks().arm({ client: fake.client, preview: false });
  const view = renderWithProject(fake.client, { workspaceId: "local-1", name: "ops-bill-api" });

  fireEvent.click(await screen.findByRole("button", { name: /DEMO-1/ }));
  expect(await screen.findByRole("heading", { name: "Real issue" })).toBeTruthy();

  view.rerender(<I18nProvider forcedLanguage="zh"><PreviewModeProvider switchEnabled>
    <MulticaIssuesPanel client={fake.client} visible project={{ workspaceId: "local-2", name: "settlement-calc" }} />
  </PreviewModeProvider></I18nProvider>);
  await waitFor(() => expect(lastListInput(fake).projectId).toBe("p2"));
  expect(screen.queryByRole("heading", { name: "Real issue" })).toBeNull();
  expect(screen.getByText("选择一个工单")).toBeTruthy();

  fireEvent.click(await screen.findByRole("button", { name: /DEMO-1/ }));
  expect(await screen.findByRole("heading", { name: "Real issue" })).toBeTruthy();
});

it("clears the open issue when the project filter changes", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  const fake = linkedClient({ "local-1": "p1" });
  multicaLinks().arm({ client: fake.client, preview: false });
  renderWithProject(fake.client, { workspaceId: "local-1", name: "ops-bill-api" });

  fireEvent.click(await screen.findByRole("button", { name: /DEMO-1/ }));
  expect(await screen.findByRole("heading", { name: "Real issue" })).toBeTruthy();

  const projectSelect = screen.getAllByRole("combobox").find(button => button.textContent?.includes("跟随当前项目"));
  fireEvent.click(projectSelect!);
  fireEvent.click(screen.getByRole("option", { name: "全部项目" }));
  await waitFor(() => expect(lastListInput(fake).projectId).toBeUndefined());
  expect(screen.queryByRole("heading", { name: "Real issue" })).toBeNull();
  expect(screen.getByText("选择一个工单")).toBeTruthy();
});

it("a project without a link gets an honest note and a one-click way to link it", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  const fake = linkedClient({ "local-1": "p1" });
  multicaLinks().arm({ client: fake.client, preview: false });
  renderWithProject(fake.client, { workspaceId: "local-3", name: "web-report", root: "D:/work/web-report" });

  const link = await screen.findByRole("button", { name: "关联当前项目" });
  expect(screen.getByText(/当前项目还没有关联 Multica/)).toBeTruthy();
  const asked: unknown[] = [];
  const listen = (event: Event) => asked.push((event as CustomEvent).detail);
  window.addEventListener(MULTICA_LINK_EVENT, listen);
  fireEvent.click(link);
  window.removeEventListener(MULTICA_LINK_EVENT, listen);
  expect(asked).toEqual([expect.objectContaining({ workspaceId: "local-3", name: "web-report", root: "D:/work/web-report", unavailable: false })]);
  // Nothing was written to Multica: linking is the shell's dialog, not a write from the list.
  expect(fake.command).not.toHaveBeenCalled();
});

it("without a current project the panel keeps listing the whole workspace as before", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  const fake = linkedClient({ "local-1": "p1" });
  multicaLinks().arm({ client: fake.client, preview: false });
  renderReal(fake.client);

  expect(await screen.findByRole("button", { name: /DEMO-1/ })).toBeTruthy();
  expect(lastListInput(fake).projectId).toBeUndefined();
  expect(document.querySelector(".mi-follow")).toBeNull();
  expect(screen.queryByRole("button", { name: "关联当前项目" })).toBeNull();
});
