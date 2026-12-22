import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type {
  MulticaComment,
  MulticaIssueBinding,
  MulticaIssueSummary,
  MulticaOperation,
  StudioClient,
} from "@omp-studio/client-contract";
import { DockProvider } from "../dock/DockContext";
import { DockFloatingLayer } from "../dock/DockRegions";
import { PanelRegistration } from "../dock/PanelRegistration";
import { I18nProvider } from "../i18n";
import { WORKBENCH_PANELS } from "../panels/registry";
import { __resetMulticaLinksForTests, multicaLinks } from "./multicaLinksStore";
import { MulticaDeliverButton } from "./MulticaDeliverButton";
import { MulticaDeliverDialog } from "./MulticaDeliverDialog";
import { MulticaDeliverHost } from "./MulticaDeliverHost";
import { __resetMulticaDeliverySummaryCacheForTests } from "./multicaDeliverSummary";
import { __resetMulticaDeliverWindowForTests } from "./multicaDeliverWindow";
import {
  deliverCommentBody,
  deliverMetadataPlan,
  deliverWriteSteps,
  deliveryMarker,
  deliverySummary,
  type DeliverDraft,
} from "./multicaDeliver";

const receipts = new Map<string, unknown>();
vi.mock("../hostError", async () => ({
  hostErrorMessage: (cause: unknown, fallback: string) => cause instanceof Error && cause.message ? cause.message : fallback,
  waitReceipt: async (_client: unknown, requestId: string) => {
    const receipt = receipts.get(requestId);
    if (receipt instanceof Error) throw receipt;
    return receipt;
  },
}));

const BINDING: MulticaIssueBinding = {
  issueId: "issue-1", issueKey: "SPM-412", issueTitle: "对账差异导出增加金额列", multicaWorkspaceId: "mw",
  workspaceId: "local-1" as never, draftId: "draft-1", sessionId: "session-9", createdAt: "",
};

const COMMENT = (body: string, authorId = "u-me", id = `c-${body.length}`): MulticaComment => ({
  id, parentId: null, authorId, authorType: "member", body, sourceTaskId: null, createdAt: "", updatedAt: "",
  replyCount: 0, type: "comment", resolved: false, resolvedAt: null, resolvedById: null, resolvedByType: null, reactions: [],
});

const issue = (overrides: Partial<MulticaIssueSummary> = {}): MulticaIssueSummary => ({
  id: "issue-1", identifier: "SPM-412", number: 412, title: "对账差异导出增加金额列", status: "in_progress", priority: "none",
  description: null, projectId: "mp-1", assigneeId: "u-me", assigneeType: "member", parentIssueId: null,
  createdAt: "", updatedAt: "", startDate: null, dueDate: null, labels: [], metadata: { executor: "omp-studio" },
  creatorId: null, creatorType: null, ownerId: null, position: 0, workspaceId: "mw", ...overrides,
});

const SUMMARY = "## 改动\n\n- 导出增加金额列\n\n**验证**\n\n- 单测通过";
const DEFAULT_SUMMARY = SUMMARY;

it("builds the delivery comment, metadata plan and idempotent write steps", () => {
  const draft: DeliverDraft = { content: "## 改动\n\n- 导出增加金额列", status: "in_review", blockReason: "" };
  const comment = deliverCommentBody({ no: 2, zh: true, draft });
  expect(comment).toBe("【OMP Studio 交付 #2】\n\n## 改动\n\n- 导出增加金额列\n\n[omp-studio-deliver #2]");
  const english = deliverCommentBody({ no: 1, zh: false, draft: { ...draft, status: "blocked", blockReason: "waiting for schema" } });
  expect(english).toContain("[OMP Studio delivery #1]");
  expect(english).toContain("**Blocked reason**");
  expect(english.endsWith(deliveryMarker(1))).toBe(true);
  expect(deliverySummary("## 改动\n\n- 导出增加金额列")).toBe("改动");

  const plan = deliverMetadataPlan({
    no: 2, deliveredAt: "2026-12-22T06:36:00.000Z", draft,
    existing: { executor: "omp-studio", blocked_reason: "old", omp_studio_delivery_no: "1" },
  });
  expect(plan.set).toEqual([
    { key: "omp_studio_delivery_no", value: "2", valueType: "number" },
    { key: "omp_studio_delivered_at", value: "2026-12-22T06:36:00.000Z" },
  ]);
  expect(plan.delete).toEqual(["blocked_reason"]);
  expect(deliverMetadataPlan({ no: 1, deliveredAt: "now", draft, existing: {} }).set.map(change => change.key))
    .toEqual(["omp_studio_delivery_no", "omp_studio_delivered_at"]);

  const blocked = deliverMetadataPlan({
    no: 1, deliveredAt: "now", draft: { ...draft, status: "blocked", blockReason: "waiting" }, existing: {},
  });
  expect(blocked.set.find(change => change.key === "blocked_reason")).toEqual({ key: "blocked_reason", value: "waiting" });

  const steps = deliverWriteSteps({
    issueId: "issue-1", comments: [COMMENT(`old\n${deliveryMarker(2)}`, "u-other"), COMMENT(`mine\n${deliveryMarker(2)}`)],
    authorId: "u-me", issue: issue({ status: "in_review" }), no: 2, commentBody: comment, status: "in_review", metadata: plan,
  });
  expect(steps.map(step => step.kind)).toEqual(["comment", "status", "metadata"]);
  expect(steps[0]!.skipped).toBe(true);
  expect(steps[1]!.skipped).toBe(true);
  expect(steps[2]!.operations[0]).toEqual({ kind: "issue.metadata.set", issueId: "issue-1", key: "omp_studio_delivery_no", value: "2", valueType: "number" });
  expect(steps[2]!.operations.at(-1)).toEqual({ kind: "issue.metadata.delete", issueId: "issue-1", key: "blocked_reason" });

  const fresh = deliverWriteSteps({
    issueId: "issue-1", comments: [], authorId: "u-me", issue: issue({ status: "in_progress" }), no: 1,
    commentBody: comment, status: "in_review", metadata: { set: [], delete: [] },
  });
  expect(fresh[0]!.operations).toEqual([{ kind: "issue.comment.add", issueId: "issue-1", body: comment }]);
  expect(fresh[1]!.operations).toEqual([{ kind: "issue.status", issueId: "issue-1", status: "in_review", noStart: true }]);
  expect(fresh[2]!.skipped).toBe(true);
});

/** A local Host whose issue is `state` and whose Multica CLI is recorded. */
function fakeHost(options: {
  issue?: MulticaIssueSummary;
  comments?: readonly MulticaComment[];
  summaryText?: string | ((call: number) => string);
  summarizeError?: Error;
  failOnceOn?: MulticaOperation["kind"];
} = {}) {
  let current = options.issue ?? issue();
  const comments: MulticaComment[] = [...(options.comments ?? [])];
  let bindings: MulticaIssueBinding[] = [];
  let failed = false;
  let sequence = 0;
  let summaryCalls = 0;
  const commands: Array<{ name: string; input: unknown }> = [];
  const client = {
    async query(name: string) {
      if (name === "multica.issues.get") return { issue: current };
      if (name === "multica.issues.comments.list") return { items: [...comments] };
      if (name === "multica.status.get") return { installed: true, user: { id: "u-me", name: "Me" } };
      if (name === "multica.links.list") return { links: [], bindings: [...bindings] };
      throw new Error(`unexpected query ${name}`);
    },
    async command(name: string, input: unknown) {
      commands.push({ name, input });
      const requestId = `req-${++sequence}`;
      if (name === "delivery.summarize") {
        const call = ++summaryCalls;
        if (options.summarizeError !== undefined) receipts.set(requestId, options.summarizeError);
        else receipts.set(requestId, {
          snapshot: {}, result: {
            sessionId: "session-9",
            text: typeof options.summaryText === "function" ? options.summaryText(call) : options.summaryText ?? DEFAULT_SUMMARY,
          },
        });
      } else if (name === "multica.links.set") {
        const record = input as MulticaIssueBinding & { kind: "issue" };
        bindings = [record];
        receipts.set(requestId, { links: [], bindings });
      } else {
        const operation = input as MulticaOperation;
        if (operation.kind === options.failOnceOn && !failed) {
          failed = true;
          receipts.set(requestId, new Error("The server is away"));
        } else {
          if (operation.kind === "issue.comment.add") {
            comments.push(COMMENT(operation.body, "u-me", `c-${comments.length + 1}`));
          } else if (operation.kind === "issue.status") {
            current = { ...current, status: operation.status };
          } else if (operation.kind === "issue.metadata.set") {
            const value = operation.valueType === "number" ? Number(operation.value) : operation.value;
            current = { ...current, metadata: { ...current.metadata, [operation.key]: value } };
          } else if (operation.kind === "issue.metadata.delete") {
            const metadata = { ...current.metadata };
            delete metadata[operation.key];
            current = { ...current, metadata };
          }
          receipts.set(requestId, { operation: operation.kind, message: "ok", issue: current });
        }
      }
      return { requestId };
    },
  } as unknown as StudioClient;
  return {
    client, commands,
    writes: () => commands.filter(entry => entry.name === "multica.execute").map(entry => entry.input as MulticaOperation),
    summaries: () => commands.filter(entry => entry.name === "delivery.summarize").map(entry => entry.input),
    comments: () => comments,
    current: () => current,
    bindings: () => bindings,
  };
}

function mount(client: StudioClient, options: { binding?: MulticaIssueBinding; onClose?: () => void; onIssueChanged?: (issue: MulticaIssueSummary) => void; language?: "zh" | "en" } = {}) {
  return render(
    <I18nProvider forcedLanguage={options.language ?? "zh"}>
      <MulticaDeliverDialog client={client} binding={options.binding ?? BINDING}
        onClose={options.onClose ?? vi.fn()} {...(options.onIssueChanged === undefined ? {} : { onIssueChanged: options.onIssueChanged })} />
    </I18nProvider>,
  );
}

/** Switch the Markdown viewer to source/split and replace its controlled CodeMirror document. */
async function editDeliveryContent(next: string, mode: "源码" | "分栏" = "分栏") {
  fireEvent.click(screen.getByRole("radio", { name: mode }));
  const textbox = await screen.findByRole("textbox", { name: "交付内容源码" });
  const editor = EditorView.findFromDOM(textbox);
  expect(editor).toBeTruthy();
  await act(async () => {
    editor!.dispatch({ changes: { from: 0, to: editor!.state.doc.length, insert: next } });
  });
}

const previewRegion = (name = "交付内容预览") => screen.getByRole("region", { name });

let opened: string[] = [];
let frame = new Map<number, FrameRequestCallback>(), nextFrame = 0;
function flush() { act(() => { const batch = frame; frame = new Map(); batch.forEach(fn => fn(0)); }); }
function clickAndFlush(button: HTMLElement) { fireEvent.click(button); flush(); flush(); }

beforeEach(() => {
  receipts.clear();
  __resetMulticaLinksForTests();
  __resetMulticaDeliverySummaryCacheForTests();
  __resetMulticaDeliverWindowForTests();
  opened = [];
  vi.spyOn(window, "open").mockImplementation((url?: string | URL, target?: string) => { opened.push(`${String(url)} ${target}`); return null; });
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

it("fills the delivery content from AI on open, renders Markdown preview, and sends the edited content", async () => {
  const host = fakeHost();
  multicaLinks().arm({ client: host.client, preview: false });
  const onClose = vi.fn();
  const onIssueChanged = vi.fn();
  mount(host.client, { onClose, onIssueChanged });

  await waitFor(() => expect(within(previewRegion()).getByText("改动").tagName).toBe("H2"));
  expect(host.summaries()).toEqual([{ language: "zh" }]);
  expect(host.commands.filter(entry => entry.name === "multica.execute")).toEqual([]);

  // The content itself is rendered Markdown, without a separate comment preview.
  const preview = previewRegion();
  expect(within(preview).getByText("改动").tagName).toBe("H2");
  expect(within(preview).getByText("验证").tagName).toBe("STRONG");
  expect(preview.textContent).not.toContain("**验证**");
  expect(screen.queryByText("评论预览")).toBeNull();

  await editDeliveryContent("## 修改后的交付\n\n- 人工补充说明");
  expect(within(previewRegion()).getByText("修改后的交付").tagName).toBe("H2");
  fireEvent.click(screen.getByRole("button", { name: "提交到 Multica" }));

  expect(await screen.findByRole("heading", { name: /已交付到 Multica · 第 1 次/ })).toBeTruthy();
  expect(host.writes().map(write => write.kind)).toEqual([
    "issue.comment.add", "issue.status", "issue.metadata.set", "issue.metadata.set",
  ]);
  const comment = host.writes()[0] as Extract<MulticaOperation, { kind: "issue.comment.add" }>;
  expect(comment.body).toContain("【OMP Studio 交付 #1】");
  expect(comment.body).toContain("## 修改后的交付");
  expect(comment.body).toContain("人工补充说明");
  expect(comment.body.endsWith("[omp-studio-deliver #1]")).toBe(true);
  expect(host.writes()[1]).toEqual({ kind: "issue.status", issueId: "issue-1", status: "in_review", noStart: true });
  const setOps = host.writes().filter((write): write is Extract<MulticaOperation, { kind: "issue.metadata.set" }> => write.kind === "issue.metadata.set");
  expect(setOps.find(op => op.key === "omp_studio_delivery_no")).toMatchObject({ value: "1", valueType: "number" });
  expect(setOps.find(op => op.key === "omp_studio_delivered_at")).toMatchObject({ value: expect.any(String) });
  expect(host.current().status).toBe("in_review");
  expect(host.bindings()[0]).toMatchObject({
    deliveredAt: expect.any(String),
    deliveries: [expect.objectContaining({ no: 1, status: "in_review", summary: "修改后的交付" })],
  });
  expect(onIssueChanged).toHaveBeenCalledWith(expect.objectContaining({ status: "in_review" }));
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "完成" }));
  expect(onClose).toHaveBeenCalledTimes(1);
});

it("keeps manual editing usable when AI summary fails", async () => {
  const host = fakeHost({ summarizeError: new Error("No active model on session") });
  multicaLinks().arm({ client: host.client, preview: false });
  mount(host.client);
  const textbox = await screen.findByRole("textbox", { name: "交付内容源码" });
  expect(textbox).toBeTruthy();
  expect((await screen.findAllByRole("alert")).some(node => node.textContent?.includes("No active model on session"))).toBe(true);
  await editDeliveryContent("手动写入的交付内容", "源码");
  fireEvent.click(screen.getByRole("button", { name: "提交到 Multica" }));
  expect(await screen.findByRole("heading", { name: /已交付到 Multica · 第 1 次/ })).toBeTruthy();
  const comment = host.writes().find((write): write is Extract<MulticaOperation, { kind: "issue.comment.add" }> => write.kind === "issue.comment.add")!;
  expect(comment.body).toContain("手动写入的交付内容");
});

it("blocked requires a reason and writes it into the comment and metadata", async () => {
  const host = fakeHost({ issue: issue({ metadata: { executor: "omp-studio" } }) });
  multicaLinks().arm({ client: host.client, preview: false });
  mount(host.client);
  await waitFor(() => expect(within(previewRegion()).getByText("改动").tagName).toBe("H2"));

  await editDeliveryContent("");
  fireEvent.click(screen.getByRole("button", { name: "提交到 Multica" }));
  expect((await screen.findByRole("alert")).textContent).toContain("先填写交付内容");
  await editDeliveryContent("需要先确认字段口径。", "源码");
  fireEvent.click(screen.getByRole("radio", { name: /阻塞/ }));
  fireEvent.click(screen.getByRole("button", { name: "提交到 Multica" }));
  expect((await screen.findByRole("alert")).textContent).toContain("必须填写阻塞原因");
  expect(host.commands.filter(entry => entry.name === "multica.execute")).toEqual([]);

  fireEvent.change(screen.getByLabelText(/阻塞原因/), { target: { value: "等待接口文档确认字段口径" } });
  fireEvent.click(screen.getByRole("button", { name: "提交到 Multica" }));
  expect(await screen.findByRole("heading", { name: /已交付到 Multica · 第 1 次/ })).toBeTruthy();
  expect(host.writes().find(write => write.kind === "issue.status")).toMatchObject({ status: "blocked", noStart: true });
  expect(host.writes().filter((write): write is Extract<MulticaOperation, { kind: "issue.metadata.set" }> => write.kind === "issue.metadata.set").find(op => op.key === "blocked_reason"))
    .toMatchObject({ value: "等待接口文档确认字段口径" });
  const comment = host.writes().find((write): write is Extract<MulticaOperation, { kind: "issue.comment.add" }> => write.kind === "issue.comment.add")!;
  expect(comment.body).toContain("**阻塞原因**");
  expect(comment.body).toContain("等待接口文档确认字段口径");
});

it("a failed status write keeps the comment and the retry skips it without posting twice", async () => {
  const host = fakeHost({ failOnceOn: "issue.status" });
  multicaLinks().arm({ client: host.client, preview: false });
  mount(host.client);
  await waitFor(() => expect(within(previewRegion()).getByText("改动").tagName).toBe("H2"));

  fireEvent.click(screen.getByRole("button", { name: "提交到 Multica" }));
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("The server is away");
  expect(alert.textContent).toContain("已完成的步骤保留");
  expect(host.comments()).toHaveLength(1);
  expect(host.current().status).toBe("in_progress");
  expect(host.bindings()).toEqual([]);

  fireEvent.click(screen.getByRole("button", { name: "重试（跳过已完成）" }));
  expect(await screen.findByRole("heading", { name: /已交付到 Multica · 第 1 次/ })).toBeTruthy();
  expect(host.comments()).toHaveLength(1);
  expect(host.current().status).toBe("in_review");
  expect(host.writes().filter(write => write.kind === "issue.comment.add")).toHaveLength(1);
  expect(host.writes().filter(write => write.kind === "issue.status")).toHaveLength(2);
  expect(host.bindings()[0]?.deliveries).toHaveLength(1);
  expect(screen.getByText(/已完成，跳过/)).toBeTruthy();
});

it("resumes the bound conversation on a session-scoped context before asking for the AI summary, then closes it", async () => {
  const openedWith: unknown[] = [];
  let resumed = false;
  const scopedCalls: string[] = [];
  const scopedCommand = vi.fn(async (name: string, input: unknown) => {
    scopedCalls.push(name);
    const requestId = `req-scoped-${scopedCalls.length}`;
    if (name === "session.resume") {
      resumed = true;
      receipts.set(requestId, { snapshot: { sessionId: "session-9" } });
      return { requestId, name, input };
    }
    if (name === "delivery.summarize") {
      if (!resumed) throw new Error("delivery summary ran before the bound conversation resumed");
      receipts.set(requestId, { snapshot: {}, result: { sessionId: "session-9", text: "绑定会话的 AI 总结" } });
      return { requestId, name, input };
    }
    throw new Error(`unexpected scoped command ${name}`);
  });
  const scopedQuery = vi.fn(async (name: string) => {
    if (name === "history.locate") {
      return [{ workspaceId: "local-1", workspaceName: "ops", entry: { sessionId: "session-9", threadId: "thread-9" } }];
    }
    throw new Error(`unexpected scoped query ${name}`);
  });
  const scoped = {
    command: scopedCommand,
    bootstrap: vi.fn(async () => ({ snapshot: undefined })),
    query: scopedQuery,
    close: vi.fn(async () => undefined),
  } as unknown as StudioClient;
  const root = {
    supportsContexts: true,
    openContext: vi.fn(async (scope: unknown) => { openedWith.push(scope); return scoped; }),
    query: async (name: string) => {
      if (name === "multica.issues.get") return { issue: issue() };
      if (name === "multica.issues.comments.list") return { items: [] };
      if (name === "multica.status.get") return { installed: true, user: { id: "u-me", name: "Me" } };
      if (name === "multica.links.list") return { links: [], bindings: [] };
      throw new Error(`unexpected root query ${name}`);
    },
    command: vi.fn(async () => { throw new Error("root client must not run the summary"); }),
  } as unknown as StudioClient;
  multicaLinks().arm({ client: root, preview: false });
  mount(root);
  await waitFor(() => expect(within(previewRegion()).getByText("绑定会话的 AI 总结")).toBeTruthy());
  expect(openedWith).toEqual([{ workspaceId: "local-1", sessionId: "session-9" }]);
  expect(scopedQuery).toHaveBeenCalledWith("history.locate", { sessionId: "session-9", workspaceId: "local-1" });
  expect(scopedCalls).toEqual(["session.resume", "delivery.summarize"]);
  expect(scopedCommand).toHaveBeenCalledWith("delivery.summarize", { language: "zh" });
  expect(scoped.close).toHaveBeenCalledTimes(1);
  expect(root.command).not.toHaveBeenCalled();
});

it("caches the AI summary across window opens and regenerates only when asked", async () => {
  const host = fakeHost({ summaryText: call => call === 1 ? "## 第一次总结\n\n- 缓存内容" : "## 第二次总结\n\n- 重新生成" });
  multicaLinks().arm({ client: host.client, preview: false });
  const first = mount(host.client);
  await waitFor(() => expect(within(previewRegion()).getByText("第一次总结").tagName).toBe("H2"));
  expect(host.summaries()).toHaveLength(1);

  // A manual edit is part of the temporary draft and survives closing the window.
  await editDeliveryContent("## 人工修改\n\n- 保留");
  first.unmount();
  mount(host.client);
  expect(within(previewRegion()).getByText("人工修改").tagName).toBe("H2");
  await waitFor(() => expect(host.summaries()).toHaveLength(1));

  fireEvent.click(screen.getByRole("button", { name: "重新生成" }));
  await waitFor(() => expect(within(previewRegion()).getByText("第二次总结").tagName).toBe("H2"));
  expect(host.summaries()).toHaveLength(2);
});

it("a completed delivery clears the cached draft so the next delivery window generates again", async () => {
  const host = fakeHost({ summaryText: call => `## 第 ${call} 次总结\n\n- 内容` });
  multicaLinks().arm({ client: host.client, preview: false });
  const first = mount(host.client);
  await waitFor(() => expect(within(previewRegion()).getByText("第 1 次总结").tagName).toBe("H2"));
  fireEvent.click(screen.getByRole("button", { name: "提交到 Multica" }));
  expect(await screen.findByRole("heading", { name: /已交付到 Multica · 第 1 次/ })).toBeTruthy();
  first.unmount();

  mount(host.client);
  await waitFor(() => expect(within(previewRegion()).getByText("第 2 次总结").tagName).toBe("H2"));
  expect(host.summaries()).toHaveLength(2);
});

it("the conversation header opens the delivery in the native dock window rather than a modal", async () => {
  const host = fakeHost();
  multicaLinks().arm({ client: host.client, preview: false });
  await multicaLinks().save({ kind: "issue", ...BINDING });
  const view = render(
    <I18nProvider forcedLanguage="zh">
      <DockProvider definitions={WORKBENCH_PANELS}>
        <div className="adaptive-workbench" />
        <MulticaDeliverButton sessionId="session-9" running={false} />
        <PanelRegistration panels={{ "multica-deliver": () => <MulticaDeliverHost /> }} />
        <DockFloatingLayer />
      </DockProvider>
    </I18nProvider>,
  );
  const button = await screen.findByRole("button", { name: "交付 SPM-412 到 Multica" });
  clickAndFlush(button);

  const heading = await screen.findByRole("heading", { name: "交付 SPM-412" });
  const dialog = heading.closest<HTMLElement>(".multica-deliver-content")!;
  expect(dialog).toBeTruthy();
  // The dock layer owns the floating window; there is no portal modal backdrop.
  expect(document.querySelector(".dock-floating-layer")).toBeTruthy();
  expect(document.querySelector("[data-dock-modal]")).toBeTruthy();
  expect(document.querySelector(".modal-backdrop")).toBeNull();
  await waitFor(() => expect(within(dialog).getByText("改动").tagName).toBe("H2"));

  fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
  flush();
  await waitFor(() => expect(screen.queryByRole("heading", { name: "交付 SPM-412" })).toBeNull());
  view.unmount();
});
