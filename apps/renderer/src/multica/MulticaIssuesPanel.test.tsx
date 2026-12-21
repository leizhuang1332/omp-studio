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
  const replies = screen.getAllByRole("button", { name: "回复" });
  expect(replies.length).toBeGreaterThan(0);
  expect(replies.every(button => (button as HTMLButtonElement).disabled)).toBe(true);
});

it("renders issue prose as Markdown, folds long comment bodies, and keeps fold state across a language switch", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1");
  const view = render(previewPanel("zh"));
  fireEvent.click(await screen.findByRole("button", { name: /DEMO-12/ }));
  expect(await screen.findByRole("heading", { name: "Reconcile bank statement import failures" })).toBeTruthy();
  const description = () => document.querySelector<HTMLElement>(".mi-detail-main > .mi-section:first-child")!;
  const descriptionToggle = () => within(description()).getByRole("button", { name: "描述" });

  // Description starts expanded and toggles from its title row.
  expect(descriptionToggle().getAttribute("aria-expanded")).toBe("true");
  expect(Array.from(description().querySelectorAll("strong"), node => node.textContent))
    .toEqual(["Import history", "stored with its parser error"]);
  expect(description().querySelector("table")).toBeTruthy();
  fireEvent.click(descriptionToggle());
  expect(descriptionToggle().getAttribute("aria-expanded")).toBe("false");
  expect(description().querySelector("table")).toBeNull();
  expect(description().querySelector("strong")).toBeNull();
  fireEvent.click(descriptionToggle());
  expect(descriptionToggle().getAttribute("aria-expanded")).toBe("true");
  expect(description().querySelector("table")).toBeTruthy();

  const comment = document.getElementById("mi-comment-preview-comment-1")!;
  expect(comment.querySelector(".mi-markdown strong")?.textContent).toBe("empty");
  expect(within(comment).getByRole("link", { name: "import log" }).getAttribute("href")).toBe("https://multica.example/logs/BATCH-2026-1216-04");
  expect(within(comment).queryByRole("button", { name: "展开全文" })).toBeNull();
  fireEvent.click(within(comment).getByRole("button", { name: "展开 1 条回复" }));
  // A long reply folds to one plain summary line; opening it renders Markdown.
  const fold = await within(comment).findByRole("button", { name: "展开全文" });
  expect(fold.textContent).toContain("Checked the parser");
  expect(fold.textContent).not.toContain("**");
  expect(within(comment).queryByText("before")).toBeNull();
  fireEvent.click(fold);
  expect((await within(comment).findByText("before")).tagName).toBe("STRONG");
  expect(within(comment).getByRole("button", { name: "收起" }).getAttribute("aria-expanded")).toBe("true");

  // Description collapsed state survives the language switch; labels follow the locale.
  fireEvent.click(descriptionToggle());
  view.rerender(previewPanel("en"));
  expect(await screen.findByText("Multica issues")).toBeTruthy();
  expect(within(description()).getByRole("button", { name: "Description" }).getAttribute("aria-expanded")).toBe("false");
  expect(within(comment).getByRole("button", { name: "Show less" }).getAttribute("aria-expanded")).toBe("true");
  view.rerender(previewPanel("zh"));
  expect(await screen.findByText("Multica 工单")).toBeTruthy();
  expect(within(description()).getByRole("button", { name: "描述" }).getAttribute("aria-expanded")).toBe("false");
  expect(within(comment).getByRole("button", { name: "收起" }).getAttribute("aria-expanded")).toBe("true");

  // Reopening an issue starts expanded again.
  const rows = within(document.querySelector<HTMLElement>(".mi-rows")!);
  fireEvent.click(rows.getByRole("button", { name: /DEMO-11/ }));
  fireEvent.click(await rows.findByRole("button", { name: /DEMO-12/ }));
  expect((await within(description()).findByRole("button", { name: "描述" })).getAttribute("aria-expanded")).toBe("true");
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

const REAL_ISSUE = {
  id: "issue-1", identifier: "DEMO-1", number: 1, title: "Real issue", status: "todo", priority: "none",
  description: "Body", projectId: null as string | null, assigneeId: null as string | null, assigneeType: null as string | null, parentIssueId: null as string | null,
  createdAt: "2026-12-17T00:00:00+08:00", updatedAt: "2026-12-17T00:00:00+08:00",
  startDate: null, dueDate: null, labels: [], metadata: {},
  creatorId: null as string | null, creatorType: null as string | null, ownerId: null as string | null,
  position: 0, workspaceId: "ws",
};

function realClient(options: { commentsGate?: () => Promise<void>; suppressAgentRun?: boolean; extraComments?: Array<Record<string, unknown>>; runs?: Array<Record<string, unknown>>; refreshedRuns?: Array<Record<string, unknown>> } = {}) {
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
        return { runs: input.refresh === true && options.refreshedRuns !== undefined ? options.refreshedRuns : options.runs ?? [
          { id: "r1", issueId: "issue-1", agentId: "a1", status: "completed", createdAt: "2026-12-17T00:00:00+08:00", dispatchedAt: null, startedAt: null, completedAt: null, error: null, output: "Run finished", attempt: 1, maxAttempts: 2, kind: "comment", executionMode: "normal", priority: 0, initiatorName: null, triggerCommentId: "c2", triggerSummary: "See [@Agent One](mention://agent/a1)", runtimeId: null, relativeWorkDir: null, canSupplement: false, startClaimSupported: true, prepareLeaseSupported: true, workspaceId: "ws" },
          { id: "r2", issueId: "issue-1", agentId: "a1", status: "completed", createdAt: "2026-12-17T00:01:00+08:00", dispatchedAt: null, startedAt: null, completedAt: null, error: null, output: "Bootstrap run", attempt: 1, maxAttempts: 2, kind: "direct", executionMode: "normal", priority: 0, initiatorName: null, triggerCommentId: null, triggerSummary: null, runtimeId: null, relativeWorkDir: null, canSupplement: false, startClaimSupported: true, prepareLeaseSupported: true, workspaceId: "ws" },
        ] };
      case "multica.issues.labels.list": return { labels: [] };
      case "multica.issues.subscribers.list": return { subscribers: [] };
      case "multica.issues.pullRequests.list": return { pullRequests: [] };
      case "multica.issues.runMessages.list": return { messages: [{ seq: 1, taskId: "r1", issueId: "issue-1", type: "assistant", content: "Run log line", createdAt: "2026-12-17T00:00:01+08:00", occurredAt: null }] };
      case "multica.labels.list": return { labels: [] };
      case "multica.runtimes.list": return { runtimes: [] };
      case "multica.agents.list": return { agents: [{ id: "a1", name: "Agent One", description: "", status: "idle", provider: "claude", runtimeId: null, visibility: "workspace" }] };
      case "multica.squads.list": return { squads: [{ id: "s1", name: "Squad One" }] };
      case "multica.members.list": return { members: [{ id: "member-row-1", userId: "user-uuid-1", name: "Member One", role: "member" }] };
      default: throw new Error(`unexpected query ${name}`);
    }
  });
  const command = vi.fn(async (name: string, input: { kind?: string; workspaceId?: string; assigneeId?: string; priority?: string; noStart?: boolean; parentId?: string; body?: string; suppressAgentIds?: readonly string[] } = {}) => {
    const requestId = `req-${++sequence}`;
    let result: unknown;
    if (name === "multica.execute" && input.kind === "issue.comment.add") {
      comments.push({ id: `c${nextComment++}`, parentId: input.parentId ?? null, authorId: "user-1", authorType: "member", body: input.body ?? "", createdAt: "2026-12-17T01:00:00+08:00", updatedAt: "2026-12-17T01:00:00+08:00", replyCount: 0, type: "comment", resolved: false, resolvedAt: null, resolvedById: null, resolvedByType: null, reactions: [] });
      issue = { ...issue, updatedAt: "2026-12-17T01:00:00+08:00" };
      result = { operation: "issue.comment.add", message: "Comment sent", issue };
    } else if (name === "multica.execute" && input.kind === "issue.update") {
      issue = { ...issue, ...(input.priority === undefined ? {} : { priority: input.priority }) };
      result = { operation: "issue.update", message: "Updated", issue };
    } else if (name === "multica.execute" && input.kind === "issue.assign") {
      issue = { ...issue, assigneeId: input.assigneeId ?? null, assigneeType: input.assigneeId === undefined ? null : "agent" };
      result = { operation: "issue.assign", message: "Assigned", issue };
    } else if (name === "multica.settings.set") {
      settings = { ...settings, ...(input.workspaceId === undefined ? {} : { workspaceId: input.workspaceId }) };
      result = settings;
    }
    if (result !== undefined) {
      setTimeout(() => {
        for (const listener of [...listeners]) {
          listener({ kind: "command.receipt", receipt: { requestId, commandName: name, status: "completed", result, observedAt: "2026-12-17T01:00:00+08:00" } });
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
  fireEvent.click(within(rootCard).getByRole("button", { name: "展开 1 条回复" }));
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

it("refreshes a root comment without reopening its collapsed thread", async () => {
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
  fireEvent.click(within(rootCard).getByRole("button", { name: "刷新此评论" }));
  await waitFor(() => expect(fake.query).toHaveBeenCalledWith("multica.issues.comments.list", {
    issueId: "issue-1", refresh: true, limit: 30,
  }));
  expect(fake.query).toHaveBeenCalledWith("multica.issues.comments.list", {
    issueId: "issue-1", threadId: "c1", limit: 30, refresh: true,
  });
  expect(await within(rootCard).findByRole("button", { name: /完成了运行/ })).toBeTruthy();
  expect(within(rootCard).getByRole("button", { name: "展开 1 条回复" }).getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByText("Reply body")).toBeNull();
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
  fireEvent.click(within(rootCard).getByRole("button", { name: "展开 1 条回复" }));
  const reply = await waitFor(() => {
    const node = document.getElementById("mi-comment-c3");
    expect(node).toBeTruthy();
    return node!;
  });
  fireEvent.click(within(reply).getByRole("button", { name: /正在运行/ }));
  fireEvent.click(within(reply).getByRole("button", { name: "回复" }));
  const editor = await screen.findByRole("textbox", { name: "回复…" });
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
  expect(screen.getByRole("textbox", { name: "回复…" }).textContent).toBe("Draft reply");
  expect(fake.counts["multica.issues.get"]).toBe(1);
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

it("a comment write reuses the returned issue instead of re-fetching detail", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  const fake = realClient();
  renderReal(fake.client);
  fireEvent.click(await screen.findByRole("button", { name: /DEMO-1/ }));
  expect(await screen.findByRole("heading", { name: "Real issue" })).toBeTruthy();
  await waitFor(() => expect(fake.counts["multica.issues.comments.list"]).toBe(1));
  expect(fake.counts["multica.issues.get"]).toBe(1);
  typeComment(commentEditor(), "New comment");
  fireEvent.click(screen.getByRole("button", { name: "发送评论" }));
  expect(await screen.findByText("Comment sent")).toBeTruthy();
  expect(fake.command).toHaveBeenCalledWith("multica.execute", { kind: "issue.comment.add", issueId: "issue-1", body: "New comment" });
  expect(fake.counts["multica.issues.get"]).toBe(1);
  await waitFor(() => expect(fake.counts["multica.issues.comments.list"]).toBe(2));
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

it("replies to a root comment and to another reply, expanding the thread", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  const fake = realClient();
  renderReal(fake.client);
  fireEvent.click(await screen.findByRole("button", { name: /DEMO-1/ }));
  expect(await screen.findByRole("heading", { name: "Real issue" })).toBeTruthy();
  expect(await screen.findByText("First comment")).toBeTruthy();

  const rootCard = document.getElementById("mi-comment-c1")!;
  fireEvent.click(within(rootCard).getByRole("button", { name: "回复" }));
  const replyEditor = await screen.findByRole("textbox", { name: "回复…" });
  typeComment(replyEditor, "Root reply");
  fireEvent.click(screen.getByRole("button", { name: "发送回复" }));
  await waitFor(() => expect(fake.command).toHaveBeenCalledWith("multica.execute", {
    kind: "issue.comment.add", issueId: "issue-1", body: "Root reply", parentId: "c1",
  }));
  expect(await screen.findByText("Root reply")).toBeTruthy();
  expect(screen.queryByRole("textbox", { name: "回复…" })).toBeNull();

  const rootReply = document.getElementById("mi-comment-c3")!;
  fireEvent.click(within(rootReply).getByRole("button", { name: "回复" }));
  const nestedEditor = await screen.findByRole("textbox", { name: "回复…" });
  typeComment(nestedEditor, "Nested reply");
  fireEvent.click(screen.getByRole("button", { name: "发送回复" }));
  await waitFor(() => expect(fake.command).toHaveBeenCalledWith("multica.execute", {
    kind: "issue.comment.add", issueId: "issue-1", body: "Nested reply", parentId: "c3",
  }));
  const nested = await screen.findByText("Nested reply");
  const nestedReply = nested.closest(".mi-comment-reply")!;
  expect(nestedReply.className).toBe("mi-comment-reply");
  expect(nestedReply.querySelector(".mi-reply-target")?.textContent).toContain("回复 Fixture user");
  const replies = Array.from(rootCard.querySelectorAll(".mi-comment-reply"));
  expect(replies.map(reply => reply.id)).toEqual(["mi-comment-c3", "mi-comment-c4"]);
  expect(replies.every(reply => !reply.className.includes("depth"))).toBe(true);
  expect(fake.inputs.filter(entry => entry.name === "multica.issues.comments.list" && entry.input.threadId === "c1").length).toBeGreaterThan(0);
});

it("supports mentions and the no-start choice inside a reply", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  const fake = realClient();
  renderReal(fake.client);
  fireEvent.click(await screen.findByRole("button", { name: /DEMO-1/ }));
  expect(await screen.findByRole("heading", { name: "Real issue" })).toBeTruthy();
  await waitFor(() => expect(fake.counts["multica.agents.list"] ?? 0).toBe(1), { timeout: 2000 });

  fireEvent.click(within(document.getElementById("mi-comment-c1")!).getByRole("button", { name: "回复" }));
  const editor = await screen.findByRole("textbox", { name: "回复…" });
  typeComment(editor, "@");
  expect(within(await screen.findByRole("listbox")).getByText("Agent One")).toBeTruthy();
  fireEvent.keyDown(editor, { key: "Enter" });
  await waitFor(() => expect(editor.querySelector('[data-mention-chip="agent:a1"]')).toBeTruthy());

  fireEvent.click(screen.getByRole("button", { name: /Agent One.*发送后开始工作/ }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: /本次不会开始/ }));
  fireEvent.click(screen.getByRole("button", { name: "发送回复" }));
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
  fireEvent.click(within(document.getElementById("mi-comment-c1")!).getByRole("button", { name: "回复" }));
  const editor = await screen.findByRole("textbox", { name: "回复…" });
  typeComment(editor, "Draft reply");

  view.rerender(<I18nProvider forcedLanguage="en"><PreviewModeProvider switchEnabled>
    <MulticaIssuesPanel client={fake.client} visible />
  </PreviewModeProvider></I18nProvider>);
  const english = await screen.findByRole("textbox", { name: "Reply…" });
  expect(english.textContent).toBe("Draft reply");
  expect(screen.getByRole("button", { name: "Send reply" })).toBeTruthy();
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
