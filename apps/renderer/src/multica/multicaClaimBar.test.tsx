import { useState, type ComponentProps } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MulticaAgent, MulticaIssueBinding, MulticaIssueSummary, MulticaLinkWriteInput, MulticaOperation, MulticaProjectLink, MulticaRun, StudioClient } from "@omp-studio/client-contract";
import { createComposerDraftBook, type ComposerDraftBook } from "../composer/draftStore";
import { snapshotFromText } from "../composer/serialize";
import { emptySnapshot } from "../composer/types";
import { I18nProvider } from "../i18n";
import { DockProvider } from "../dock/DockContext";
import { DockFloatingLayer } from "../dock/DockRegions";
import { WORKBENCH_PANELS } from "../panels/registry";
import { PREVIEW_MODE_STORAGE_KEY } from "../preview/mode";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { MulticaClaimBar } from "./MulticaClaimBar";
import { __resetMulticaLinksForTests, multicaLinks, type StartSeededChat } from "./multicaLinksStore";
import { CLAIM_EXECUTOR } from "./multicaClaim";
import { useMulticaIssueBindingSync } from "./useMulticaIssueBindingSync";

const receipts = new Map<string, unknown>();
vi.mock("../hostError", async () => ({
  hostErrorMessage: (cause: unknown, fallback: string) => cause instanceof Error && cause.message ? cause.message : fallback,
  waitReceipt: async (_client: unknown, requestId: string) => {
    const receipt = receipts.get(requestId);
    if (receipt instanceof Error) throw receipt;
    return receipt;
  },
}));

const ME = "u-me";
const LINK: MulticaProjectLink = {
  workspaceId: "local-1" as never, multicaWorkspaceId: "mw", projectId: "mp-1", via: "existing",
  resources: [{ type: "github_repo", url: "http://code.example.invalid/a/b.git", branchHint: "main" }], createdAt: "", updatedAt: "",
};
const issue = (overrides: Partial<MulticaIssueSummary> = {}): MulticaIssueSummary => ({
  id: "issue-1", identifier: "SPM-412", number: 412, title: "对账差异导出增加金额列", status: "todo", priority: "none",
  description: "新增「差额」列。", projectId: "mp-1", assigneeId: null, assigneeType: null, parentIssueId: null,
  createdAt: "", updatedAt: "", startDate: null, dueDate: null, labels: [], metadata: {},
  creatorId: null, creatorType: null, ownerId: null, position: 0, workspaceId: "mw", ...overrides,
});

/** A local Host with one linked project, whose Multica issue is `state` and whose records are `links` and `bindings`. */
function fakeHost(state: MulticaIssueSummary, options: { failsOnceOn?: MulticaOperation["kind"]; cliPath?: string; commentItems?: readonly import("@omp-studio/client-contract").MulticaComment[] } = {}) {
  let current = state;
  let bindings: MulticaIssueBinding[] = [];
  const comments: import("@omp-studio/client-contract").MulticaComment[] = [...(options.commentItems ?? [])];
  let failed = false;
  let sequence = 0;
  const writes: MulticaOperation[] = [];
  const commands: Array<{ name: string; input: unknown }> = [];
  const apply = (operation: MulticaOperation) => {
    if (operation.kind === "issue.assign") current = { ...current, assigneeId: operation.assigneeId ?? null, assigneeType: operation.assigneeId === undefined ? null : "member" };
    else if (operation.kind === "issue.status") current = { ...current, status: operation.status };
    else if (operation.kind === "issue.metadata.set") current = { ...current, metadata: { ...current.metadata, [operation.key]: operation.value } };
    else if (operation.kind === "issue.comment.add") {
      comments.push({
        id: `c-${comments.length + 1}`, parentId: operation.parentId ?? null, authorId: ME, authorType: "member", body: operation.body,
        sourceTaskId: null, createdAt: "", updatedAt: "", replyCount: 0, type: "comment", resolved: false, resolvedAt: null, resolvedById: null, resolvedByType: null, reactions: [],
      });
    }
  };
  const client = {
    async query(name: string) {
      if (name === "multica.links.list") return { links: [LINK], bindings: [...bindings] };
      if (name === "multica.issues.get") return { issue: current };
      if (name === "multica.settings.get") return { autoClaim: false, claimApprovalMode: "write", claimMaxConcurrent: 1, claimPollSeconds: 15, claimTimeoutMinutes: 120, ...(options.cliPath === undefined ? {} : { cliPath: options.cliPath }) };
      if (name === "multica.issues.comments.list") return { items: [...comments] };
      if (name === "projects.list") return { workspaces: [{ workspaceId: "local-1", name: "ops-bill-api", lastOpenedAt: "", active: true }] };
      throw new Error(`unexpected query ${name}`);
    },
    async command(name: string, input: unknown) {
      commands.push({ name, input });
      const requestId = `req-${++sequence}`;
      if (name === "multica.execute") {
        const operation = input as MulticaOperation;
        writes.push(operation);
        if (operation.kind === options.failsOnceOn && !failed) { failed = true; receipts.set(requestId, new Error("The server is away")); }
        else { apply(operation); receipts.set(requestId, { operation: operation.kind, message: "ok", issue: current }); }
      } else if (name === "multica.links.set") {
        const record = input as MulticaLinkWriteInput;
        if (record.kind === "issue") bindings = [record, ...bindings.filter(binding => binding.issueId !== record.issueId)];
        receipts.set(requestId, { links: [LINK], bindings });
      } else if (name === "multica.links.remove") {
        bindings = bindings.filter(binding => binding.issueId !== (input as { issueId?: string }).issueId);
        receipts.set(requestId, { links: [LINK], bindings });
      } else receipts.set(requestId, {});
      return { requestId };
    },
  } as unknown as StudioClient;
  return { client, commands, writes, comments, bindings: () => bindings, current: () => current };
}

const startSeededChat = vi.fn<StartSeededChat>(() => "draft-1");
const tree = (client: StudioClient, state: MulticaIssueSummary, preview: boolean, onIssueChanged: (next: MulticaIssueSummary) => void = () => {}, extra: Partial<ComponentProps<typeof MulticaClaimBar>> = {}) =>
  <I18nProvider forcedLanguage="zh"><PreviewModeProvider switchEnabled><DockProvider definitions={WORKBENCH_PANELS}>
    <div className="adaptive-workbench" />
    <MulticaClaimBar client={client} issue={state} comments={[]} me={ME} multicaWorkspaceId="mw" agents={[]} authorName={id => id}
      preview={preview} onIssueChanged={onIssueChanged} {...extra} />
    <DockFloatingLayer />
  </DockProvider></PreviewModeProvider></I18nProvider>;

/** A direct run the daemon is executing right now. */
const RUNNING_RUN: MulticaRun = {
  id: "run-1", issueId: "issue-1", agentId: "a-1", status: "running", createdAt: "", dispatchedAt: null, startedAt: "", completedAt: null, error: null,
  attempt: 1, maxAttempts: 2, kind: "direct", executionMode: "normal", priority: 0, initiatorName: null, triggerCommentId: null, triggerSummary: null,
  runtimeId: null, relativeWorkDir: null, canSupplement: false, startClaimSupported: true, prepareLeaseSupported: true, workspaceId: "mw",
};
const AGENTS: readonly MulticaAgent[] = [
  { id: "a-1", name: "Agent One", description: "", status: "working", provider: "claude", runtimeId: null, visibility: "workspace" },
];

/** The bar inside a parent that keeps the issue the bar reports back. */
function RunningClaim({ client, initial }: { client: StudioClient; initial: MulticaIssueSummary }) {
  const [current, setCurrent] = useState(initial);
  return tree(client, current, false, setCurrent, { activeRun: RUNNING_RUN, agents: AGENTS });
}

let frame = new Map<number, FrameRequestCallback>(), nextFrame = 0;
function flush() { act(() => { const batch = frame; frame = new Map(); batch.forEach(fn => fn(0)); }); }
function clickAndFlush(button: HTMLElement) { fireEvent.click(button); flush(); flush(); }

beforeEach(() => {
  receipts.clear();
  __resetMulticaLinksForTests();
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  startSeededChat.mockClear();
  multicaLinks().armShell({ startSeededChat });
  vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => { const id = ++nextFrame; frame.set(id, fn); return id; });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => { frame.delete(id); });
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(1200);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(400);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return this.classList.contains("adaptive-workbench") ? new DOMRect(0, 0, 1200, 800) : new DOMRect(0, 0, 600, 400);
  });
});
afterEach(() => { cleanup(); localStorage.clear(); frame.clear(); vi.clearAllMocks(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("offers the claim for an issue that can be claimed and says what it writes", async () => {
  const host = fakeHost(issue());
  multicaLinks().arm({ client: host.client, preview: false });
  render(tree(host.client, issue(), false));
  expect(await screen.findByRole("button", { name: "认领" })).toHaveProperty("disabled", false);
  expect(screen.getByText(/前两步带 --no-start，不会触发 Agent 运行/)).toBeTruthy();
});

it("keeps the claim off an issue an agent is assigned to, and says why", async () => {
  const host = fakeHost(issue({ assigneeId: "a-1", assigneeType: "agent" }));
  multicaLinks().arm({ client: host.client, preview: false });
  render(tree(host.client, issue({ assigneeId: "a-1", assigneeType: "agent" }), false));
  expect(await screen.findByRole("button", { name: "认领" })).toHaveProperty("disabled", true);
  expect(screen.getByText(/已指派给 Agent「a-1」，会由 daemon 无人值守执行/)).toBeTruthy();
  expect(host.writes).toEqual([]);
});

it("while an agent is running the issue, the bar says so, keeps a second worker off, and asks before reassigning", async () => {
  const assigned = issue({ assigneeId: "a-1", assigneeType: "agent", status: "in_progress" });
  const host = fakeHost(assigned);
  multicaLinks().arm({ client: host.client, preview: false });
  render(<RunningClaim client={host.client} initial={assigned} />);
  // The static copy promised the daemon "will" run it; this one says it is running now.
  expect(await screen.findByText(/Agent「a-1」正在执行这个任务/)).toBeTruthy();
  expect(screen.queryByText(/会由 daemon 无人值守执行/)).toBeNull();
  expect(screen.getByRole("button", { name: "认领" })).toHaveProperty("disabled", true);
  expect(screen.getByRole("combobox", { name: "派给 Agent" })).toHaveProperty("disabled", true);
  expect(screen.getByText("Agent 正在执行这个任务，不能再派一次。")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "改派给我" }));
  const confirm = await screen.findByRole("alert");
  expect(confirm.textContent).toContain("仍要改派给我");
  expect(host.writes).toEqual([]);
  fireEvent.click(within(confirm).getByRole("button", { name: "取消" }));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("button", { name: "改派给我" })).toBeTruthy();
  expect(host.writes).toEqual([]);

  fireEvent.click(screen.getByRole("button", { name: "改派给我" }));
  fireEvent.click(within(await screen.findByRole("alert")).getByRole("button", { name: "确认改派" }));
  await waitFor(() => expect(host.writes.map(write => write.kind)).toEqual(["issue.assign", "issue.comment.add"]));
  expect(host.writes[0]).toEqual({ kind: "issue.assign", issueId: "issue-1", assigneeId: ME, noStart: true });
  expect(host.writes[1]).toMatchObject({ kind: "issue.comment.add", issueId: "issue-1" });
  // The issue is mine now, but the agent's run did not stop with the assignment: claiming stays off.
  expect(await screen.findByText(/Agent「Agent One」仍在运行这个任务/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "认领" })).toHaveProperty("disabled", true);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("without a run in flight the reassignment is written at once, as before", async () => {
  const assigned = issue({ assigneeId: "a-1", assigneeType: "agent" });
  const host = fakeHost(assigned);
  multicaLinks().arm({ client: host.client, preview: false });
  render(tree(host.client, assigned, false, () => {}, { agents: AGENTS }));
  fireEvent.click(await screen.findByRole("button", { name: "改派给我" }));
  await waitFor(() => expect(host.writes.map(write => write.kind)).toEqual(["issue.assign", "issue.comment.add"]));
  expect(host.writes[0]).toEqual({ kind: "issue.assign", issueId: "issue-1", assigneeId: ME, noStart: true });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("combobox", { name: "派给 Agent" })).toHaveProperty("disabled", false);
});

it("preview keeps the claim off with an honest reason", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1");
  multicaLinks().arm({ client: null, preview: true });
  // The demo project's link points at this Multica project.
  render(tree({} as StudioClient, issue({ projectId: "preview-project-tools" }), true));
  expect(await screen.findByText("演示数据不能认领。")).toBeTruthy();
  expect(screen.getByRole("button", { name: "认领" })).toHaveProperty("disabled", true);
  expect(startSeededChat).not.toHaveBeenCalled();
});

it("claiming opens the brief preview first, then writes three times, opens the seeded conversation, and binds the draft", async () => {
  const host = fakeHost(issue());
  multicaLinks().arm({ client: host.client, preview: false });
  render(tree(host.client, issue(), false, () => {}, { issueUrl: "https://multica.example/ws/issues/issue-1" }));
  clickAndFlush(await screen.findByRole("button", { name: "认领" }));

  // The dialog shows a direct reference card and writes nothing until confirmed.
  const heading = await screen.findByRole("heading", { name: "认领 SPM-412" });
  const preview = heading.closest<HTMLElement>(".multica-claim-content")!;
  const draft = preview.querySelector(".ml-claim-preview")!;
  expect(draft.textContent).toContain("multica issue get issue-1 --output json");
  expect(draft.textContent).toContain("https://multica.example/ws/issues/issue-1");
  expect(draft.textContent).toContain("不落本地副本");
  expect(draft.textContent).not.toContain("新增「差额」列。");
  expect(draft.textContent).not.toContain("AGENTS.md");
  expect(host.writes).toEqual([]);

  fireEvent.click(within(preview).getByRole("button", { name: "认领并新建对话" }));
  await waitFor(() => expect(screen.getByText(/任务简报已放进新对话的输入框/)).toBeTruthy());
  expect(host.writes.map(write => write.kind)).toEqual(["issue.assign", "issue.status", "issue.metadata.set", "issue.comment.add"]);
  expect(host.writes[3]).toMatchObject({ kind: "issue.comment.add", issueId: "issue-1" });
  expect((host.writes[3] as Extract<MulticaOperation, { kind: "issue.comment.add" }>).body).toContain("OMP Studio 认领");
  expect(host.current()).toMatchObject({ assigneeId: ME, status: "in_progress", metadata: { executor: CLAIM_EXECUTOR } });

  expect(startSeededChat).toHaveBeenCalledTimes(1);
  const [project, seed] = startSeededChat.mock.calls[0]!;
  if (!project || !seed) throw new Error("the starter was not called");
  expect(project).toEqual({ id: "local-1", name: "ops-bill-api" });
  expect(seed.title).toBe("SPM-412 对账差异导出增加金额列");
  expect(seed.text).toContain("multica issue get issue-1 --output json");
  expect(seed.text).toContain("multica issue comment list issue-1 --recent 50 --output json");
  expect(seed.text).not.toContain("新增「差额」列。");
  expect(seed.text).not.toContain("不要自行提交或推送");
  expect(host.bindings()).toEqual([expect.objectContaining({ issueId: "issue-1", draftId: "draft-1", workspaceId: "local-1" })]);
});

it("the dialog can inline all loaded threads, add a local note, and use a configured CLI path", async () => {
  const commentItems = [
    { id: "c1", parentId: null, authorId: "u-1", authorType: "member", body: "根评论内容", sourceTaskId: null, createdAt: "", updatedAt: "", replyCount: 1, type: "comment", resolved: false, resolvedAt: null, resolvedById: null, resolvedByType: null, reactions: [] },
    { id: "c2", parentId: "c1", authorId: "u-2", authorType: "member", body: "线程里的回复内容", sourceTaskId: null, createdAt: "", updatedAt: "", replyCount: 0, type: "comment", resolved: false, resolvedAt: null, resolvedById: null, resolvedByType: null, reactions: [] },
  ];
  const host = fakeHost(issue({ description: "新增「差额」列。" }), { cliPath: "/opt/multi ca/multica", commentItems });
  multicaLinks().arm({ client: host.client, preview: false });
  render(tree(host.client, issue({ description: "新增「差额」列。" }), false));
  clickAndFlush(await screen.findByRole("button", { name: "认领" }));
  const heading = await screen.findByRole("heading", { name: "认领 SPM-412" });
  const dialog = heading.closest<HTMLElement>(".multica-claim-content")!;
  const draft = () => dialog.querySelector(".ml-claim-preview")!.textContent ?? "";

  await waitFor(() => expect(draft()).toContain("\"/opt/multi ca/multica\" issue get issue-1 --output json"));
  fireEvent.click(within(dialog).getByRole("button", { name: "全文平铺" }));
  await waitFor(() => expect(draft()).toContain("线程里的回复内容"));
  expect(draft()).toContain("新增「差额」列。");
  expect(draft()).toContain("根评论内容");
  expect(draft()).toContain("回复 · u-2");
  expect(draft()).toContain("线程里的回复内容");
  expect(draft()).toContain("/opt/multi ca/multica\" issue comment list issue-1 --recent 100 --output json");
  expect(draft()).not.toContain("AGENTS.md");

  fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "完成后用中文汇报" } });
  expect(draft()).toContain("本地补充提示（非 Multica 原文）");
  expect(draft()).toContain("完成后用中文汇报");

  fireEvent.click(within(dialog).getByRole("button", { name: "认领并新建对话" }));
  await waitFor(() => expect(startSeededChat).toHaveBeenCalledTimes(1));
  const seed = startSeededChat.mock.calls[0]![1];
  expect(seed.text).toContain("新增「差额」列。");
  expect(seed.text).toContain("根评论内容");
  expect(seed.text).toContain("回复 · u-2");
  expect(seed.text).toContain("线程里的回复内容");
  expect(seed.text).toContain("完成后用中文汇报");
});

it("a write that fails keeps what finished, and the retry runs only the rest", async () => {
  const host = fakeHost(issue(), { failsOnceOn: "issue.status" });
  multicaLinks().arm({ client: host.client, preview: false });
  render(tree(host.client, issue(), false));
  clickAndFlush(await screen.findByRole("button", { name: "认领" }));
  fireEvent.click(await screen.findByRole("button", { name: "认领并新建对话" }));

  const retry = await screen.findByRole("button", { name: "重试" });
  expect(screen.getByText(/已完成的步骤保留，重试只补没完成的/)).toBeTruthy();
  expect(host.writes.map(write => write.kind)).toEqual(["issue.assign", "issue.status"]);
  expect(startSeededChat).not.toHaveBeenCalled();

  fireEvent.click(retry);
  await waitFor(() => expect(screen.getByText(/任务简报已放进新对话的输入框/)).toBeTruthy());
  expect(host.writes.map(write => write.kind)).toEqual(["issue.assign", "issue.status", "issue.status", "issue.metadata.set", "issue.comment.add"]);
});

const binding = (overrides: Partial<MulticaIssueBinding> = {}): MulticaIssueBinding => ({
  issueId: "issue-1", issueKey: "SPM-412", issueTitle: "对账差异导出增加金额列", multicaWorkspaceId: "mw",
  workspaceId: "local-1" as never, draftId: "draft-1", createdAt: "", ...overrides,
});
const renames = (commands: Array<{ name: string; input: unknown }>) => commands.filter(command => command.name === "session.history.rename");

/**
 * The order the app really uses. The brief is in the composer; sending empties
 * the draft, which deletes its record; the session is bound after that; the
 * draft is then promoted to history. An earlier test bound the draft while it
 * still held its text and never promoted it, which is why it passed while the
 * real thing did not.
 */
function sendFirstMessage(book: ComposerDraftBook, sessionId = "session-9") {
  book.set("draft-1", snapshotFromText("任务: SPM-412 …"), { kind: "new-chat", workspaceId: "local-1" });
  book.set("draft-1", emptySnapshot(), { kind: "new-chat", workspaceId: "local-1" });
  book.bindSession("draft-1", sessionId);
  book.promoteToHistory(sessionId);
}

function Shell({ client, book, state }: { client: StudioClient; book: ComposerDraftBook; state: MulticaIssueSummary }) {
  return <>
    <BindingSync client={client} book={book} />
    {tree(client, state, false)}
  </>;
}
function BindingSync({ client, book }: { client: StudioClient; book: ComposerDraftBook }) {
  useMulticaIssueBindingSync({ client, book });
  return null;
}

it("sending the brief gives the binding its session, and with it the card offers the conversation and the delivery", async () => {
  const host = fakeHost(issue());
  multicaLinks().arm({ client: host.client, preview: false });
  await multicaLinks().save({ kind: "issue", ...binding() });
  const book: ComposerDraftBook = createComposerDraftBook({ targetId: null, preview: true });
  const view = render(<Shell client={host.client} book={book} state={issue()} />);
  // Until the send there is only a draft: nothing to open or deliver.
  expect(await screen.findByRole("button", { name: "解除绑定" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "交付到 Multica…" })).toBeNull();
  expect(renames(host.commands)).toHaveLength(0);

  act(() => sendFirstMessage(book));

  expect(await screen.findByRole("button", { name: "交付到 Multica…" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "打开对话" })).toBeTruthy();
  expect(host.bindings()[0]).toMatchObject({ draftId: "draft-1", sessionId: "session-9" });
  expect(renames(host.commands)).toHaveLength(1);
  expect(renames(host.commands)[0]!.input)
    .toEqual({ sessionId: "session-9", targetSessionId: "session-9", title: "SPM-412 对账差异导出增加金额列" });
  view.unmount(); book.dispose();
});

it("a session bound while the draft still holds its text is caught the same way", async () => {
  const host = fakeHost(issue());
  multicaLinks().arm({ client: host.client, preview: false });
  await multicaLinks().save({ kind: "issue", ...binding() });
  const book: ComposerDraftBook = createComposerDraftBook({ targetId: null, preview: true });
  const view = render(<BindingSync client={host.client} book={book} />);

  act(() => {
    book.set("draft-1", snapshotFromText("brief"), { kind: "new-chat", workspaceId: "local-1" });
    book.bindSession("draft-1", "session-early");
  });

  await waitFor(() => expect(host.bindings()[0]).toMatchObject({ sessionId: "session-early" }));
  expect(renames(host.commands)).toHaveLength(1);
  view.unmount(); book.dispose();
});

it("the draft book is wrapped once, however many times the shell mounts, and only while one is mounted", async () => {
  const host = fakeHost(issue());
  multicaLinks().arm({ client: host.client, preview: false });
  await multicaLinks().save({ kind: "issue", ...binding() });
  const book: ComposerDraftBook = createComposerDraftBook({ targetId: null, preview: true });
  const two = <><BindingSync client={host.client} book={book} /><BindingSync client={host.client} book={book} /></>;
  const view = render(two);

  act(() => sendFirstMessage(book));
  await waitFor(() => expect(renames(host.commands)).toHaveLength(1));

  // One mount leaves; the other still hears the book.
  view.rerender(<BindingSync client={host.client} book={book} />);
  await multicaLinks().save({ kind: "issue", ...binding({ issueId: "issue-2", issueKey: "SPM-413", draftId: "draft-2" }) });
  act(() => { book.set("draft-2", snapshotFromText("brief"), { kind: "new-chat", workspaceId: "local-1" }); book.bindSession("draft-2", "session-10"); });
  await waitFor(() => expect(renames(host.commands)).toHaveLength(2));

  // With no mount left, a bind is nobody's business.
  view.unmount();
  await multicaLinks().save({ kind: "issue", ...binding({ issueId: "issue-3", issueKey: "SPM-414", draftId: "draft-3" }) });
  act(() => { book.set("draft-3", snapshotFromText("brief"), { kind: "new-chat", workspaceId: "local-1" }); book.bindSession("draft-3", "session-11"); });
  expect(renames(host.commands)).toHaveLength(2);
  book.dispose();
});

it("unbind leaves a release note, removes the local record, and claiming again does not repeat a state write", async () => {
  const claimed = issue({ status: "in_progress", assigneeId: ME, assigneeType: "member", metadata: { executor: CLAIM_EXECUTOR } });
  const host = fakeHost(claimed);
  multicaLinks().arm({ client: host.client, preview: false });
  // Left without its session: the draft was sent while nothing was listening for it.
  await multicaLinks().save({ kind: "issue", ...binding() });
  render(tree(host.client, claimed, false));
  fireEvent.click(await screen.findByRole("button", { name: "解除绑定" }));

  await waitFor(() => expect(screen.queryByRole("button", { name: "解除绑定" })).toBeNull());
  expect(host.commands.find(command => command.name === "multica.links.remove")!.input).toEqual({ kind: "issue", issueId: "issue-1" });
  // The release note reaches Multica; the issue stays assigned and in progress.
  expect(host.writes.map(write => write.kind)).toEqual(["issue.comment.add"]);
  expect((host.writes[0] as Extract<MulticaOperation, { kind: "issue.comment.add" }>).body).toContain("解除绑定");
  expect(host.current()).toMatchObject({ status: "in_progress", assigneeId: ME });

  clickAndFlush(screen.getByRole("button", { name: "继续" }));
  fireEvent.click(await screen.findByRole("button", { name: "继续并新建对话" }));
  await waitFor(() => expect(screen.getByText(/任务简报已放进新对话的输入框/)).toBeTruthy());
  // The state writes stay skipped; only the missing claim note is added.
  expect(host.writes.map(write => write.kind)).toEqual(["issue.comment.add", "issue.comment.add"]);
  expect((host.writes[1] as Extract<MulticaOperation, { kind: "issue.comment.add" }>).body).toContain("OMP Studio 认领");
  expect(host.bindings()[0]).toMatchObject({ draftId: "draft-1" });
});

it("a delivered binding shows its delivery record, hides delivery, and can be unbound without a release comment", async () => {
  const delivered = issue({ status: "in_review" });
  const host = fakeHost(delivered);
  multicaLinks().arm({ client: host.client, preview: false });
  await multicaLinks().save({
    kind: "issue",
    ...binding({
      sessionId: "session-9", deliveredAt: "2026-12-21T00:00:00.000Z",
      deliveries: [{ no: 1, deliveredAt: "2026-12-21T00:00:00.000Z", status: "in_review", summary: "已加金额列", prUrl: "https://code.example.invalid/a/b/-/merge_requests/128" }],
    }),
  });
  render(tree(host.client, delivered, false));

  expect(await screen.findByText("已认领 · 已交付")).toBeTruthy();
  expect(screen.getByRole("button", { name: "打开对话" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "再次交付…" })).toBeNull();
  expect(screen.queryByRole("button", { name: "交付到 Multica…" })).toBeNull();
  // The claim state lives on the card only: no second "已认领" claim button under it.
  expect(screen.queryByRole("button", { name: "已认领" })).toBeNull();
  const unbind = screen.getByRole("button", { name: "解除绑定" });
  expect(unbind).toHaveProperty("disabled", false);

  fireEvent.click(unbind);
  await waitFor(() => expect(screen.queryByRole("button", { name: "解除绑定" })).toBeNull());
  // A delivered binding drops the local record only: no release comment, no state write.
  expect(host.writes).toEqual([]);
  expect(host.bindings()).toEqual([]);
  expect(host.commands.find(command => command.name === "multica.links.remove")!.input).toEqual({ kind: "issue", issueId: "issue-1" });
});

it("a delivery kept in progress stays delivered, and a status moved back after another delivery shows sent back without a second delivery", async () => {
  const kept = issue({ status: "in_progress", assigneeId: ME, assigneeType: "member" });
  const host = fakeHost(kept);
  multicaLinks().arm({ client: host.client, preview: false });
  await multicaLinks().save({
    kind: "issue",
    ...binding({
      sessionId: "session-9", deliveredAt: "2026-12-21T00:00:00.000Z",
      deliveries: [{ no: 1, deliveredAt: "2026-12-21T00:00:00.000Z", status: "in_progress", summary: "已加金额列" }],
    }),
  });
  const view = render(tree(host.client, kept, false));
  expect(await screen.findByText("已认领 · 已交付")).toBeTruthy();
  expect(screen.queryByText("已认领 · 已打回")).toBeNull();
  expect(screen.queryByRole("button", { name: "交付到 Multica…" })).toBeNull();
  view.unmount();

  __resetMulticaLinksForTests();
  const reopened = issue({ status: "in_progress" });
  const reopenedHost = fakeHost(reopened);
  multicaLinks().arm({ client: reopenedHost.client, preview: false });
  await multicaLinks().save({
    kind: "issue",
    ...binding({
      sessionId: "session-9", deliveredAt: "2026-12-21T00:00:00.000Z",
      deliveries: [{ no: 1, deliveredAt: "2026-12-21T00:00:00.000Z", status: "in_review", summary: "已加金额列" }],
    }),
  });
  render(tree(reopenedHost.client, reopened, false));

  expect(await screen.findByText("已认领 · 已打回")).toBeTruthy();
  expect(screen.queryByText("已认领 · 已交付")).toBeNull();
  expect(screen.queryByRole("button", { name: "再次交付…" })).toBeNull();
  expect(screen.queryByRole("button", { name: "交付到 Multica…" })).toBeNull();
  expect(screen.queryByRole("button", { name: "已认领" })).toBeNull();
});

it("a retry after the last write failed still runs, because the issue is in progress under my name", async () => {
  const host = fakeHost(issue(), { failsOnceOn: "issue.metadata.set" });
  multicaLinks().arm({ client: host.client, preview: false });
  render(tree(host.client, issue(), false));
  clickAndFlush(await screen.findByRole("button", { name: "认领" }));
  fireEvent.click(await screen.findByRole("button", { name: "认领并新建对话" }));

  fireEvent.click(await screen.findByRole("button", { name: "重试" }));
  await waitFor(() => expect(screen.getByText(/任务简报已放进新对话的输入框/)).toBeTruthy());
  expect(host.writes.map(write => write.kind)).toEqual(["issue.assign", "issue.status", "issue.metadata.set", "issue.metadata.set", "issue.comment.add"]);
});
