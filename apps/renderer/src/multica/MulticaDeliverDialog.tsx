import { lazy, Suspense, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import type {
  CommandResult,
  MulticaComment,
  MulticaDeliveryRecord,
  MulticaIssueBinding,
  MulticaIssueSummary,
  SessionId,
  StudioClient,
} from "@omp-studio/client-contract";
import { ContentView } from "../content";
import type { FileViewMode } from "../dock/types";
import { FileModeSwitch } from "../files/FileHeader";
import { MARKDOWN_SPLIT_MIN_WIDTH, markdownModes, useMarkdownScroll } from "../files/markdownView";
import type { EditorController } from "../files/FileTextEditor";
import "../files/files.css";
import { hostErrorMessage, waitReceipt } from "../hostError";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import { executeMultica } from "./multicaLink";
import { multicaLinks } from "./multicaLinksStore";
import {
  DELIVER_STATUSES,
  deliverCommentBody,
  deliverMetadataPlan,
  deliverWriteSteps,
  deliveryStatusLabel,
  deliverySummary,
  nextDeliveryNo,
  type DeliverDraft,
  type DeliverMetadataChange,
  type DeliverStatus,
  type DeliverStepKind,
} from "./multicaDeliver";
import {
  cachedDeliverySummary,
  clearDeliverySummary,
  loadDeliverySummary,
  regenerateDeliverySummary,
  rememberDeliverySummary,
} from "./multicaDeliverSummary";
import "./multicaLink.css";

const DeliveryMarkdownEditor = lazy(() => import("../files/FileTextEditor"));
const DELIVERY_MARKDOWN_DESCRIPTOR = { path: "delivery.md" };

type StepKind = DeliverStepKind | "local";
type StepState = "pending" | "running" | "done" | "skipped" | "failed";

interface ProgressStep {
  readonly kind: StepKind;
  readonly state: StepState;
}

interface DeliveryReceipt {
  readonly no: number;
  readonly at: string;
  readonly status: string;
  readonly steps: readonly ProgressStep[];
  readonly metadataSet: readonly DeliverMetadataChange[];
  readonly metadataDelete: readonly string[];
  readonly commentBody: string;
}

const STATUS_COPY: Readonly<Record<DeliverStatus, { readonly cn: string; readonly en: string }>> = {
  in_review: { cn: "待评审", en: "In review" },
  blocked: { cn: "阻塞", en: "Blocked" },
  in_progress: { cn: "保持进行中", en: "Keep in progress" },
};

/** The synthetic comment appended locally after `issue.comment.add` succeeds, so a retry sees the marker. */
function localComment(body: string, authorId: string): MulticaComment {
  return {
    id: "local-delivery-comment", parentId: null, authorId, authorType: "member", body,
    sourceTaskId: null, createdAt: "", updatedAt: "", replyCount: 0, type: "comment",
    resolved: false, resolvedAt: null, resolvedById: null, resolvedByType: null, reactions: [],
  };
}

/**
 * Ask the bound conversation's Runtime to summarize the work into delivery
 * content. Opens a session-scoped context so the command runs beside the
 * conversation without touching any other session or its transcript.
 */
async function summarizeDelivery(client: StudioClient, binding: MulticaIssueBinding, language: "zh" | "en"): Promise<string> {
  if (binding.sessionId === undefined) {
    throw new Error(language === "zh"
      ? "这条绑定还没有会话，无法生成交付内容。"
      : "This binding has no conversation yet, so no delivery content can be generated.");
  }
  const run = async (target: StudioClient): Promise<string> => {
    const handle = await target.command("delivery.summarize", { language });
    const outcome = await waitReceipt<CommandResult<"delivery.summarize">>(target, handle.requestId, 180_000);
    return outcome.result.text;
  };
  if (client.openContext !== undefined && client.supportsContexts !== false) {
    const scoped = await client.openContext({ workspaceId: binding.workspaceId, sessionId: binding.sessionId as SessionId });
    try {
      // The scoped view only binds an already resident session. Resume the
      // bound conversation first when it is not resident, so the summary
      // runs against that conversation instead of an empty context.
      const boot = await scoped.bootstrap();
      if (boot.snapshot?.sessionId !== binding.sessionId) {
        const matches = await scoped.query("history.locate", {
          sessionId: binding.sessionId,
          workspaceId: binding.workspaceId,
        });
        const match = matches.find(entry => entry.entry.sessionId === binding.sessionId) ?? matches[0];
        if (match === undefined) {
          throw new Error(language === "zh"
            ? "找不到绑定任务的那条对话，无法生成交付内容。"
            : "The conversation bound to this issue was not found, so no delivery content can be generated.");
        }
        const resume = await scoped.command("session.resume", { threadId: match.entry.threadId });
        await waitReceipt(scoped, resume.requestId, 60_000);
      }
      return await run(scoped);
    } finally {
      await scoped.close().catch(() => undefined);
    }
  }
  return run(client);
}

/**
 * Content of the dock focus window `multica-deliver`: the dock layer owns the
 * titlebar, dragging, resizing, minimize/maximize/close, Escape and focus trap.
 *
 * The delivery content is generated by AI from the bound conversation and can
 * be edited by the user. Writing back is a comment, a status and metadata,
 * each idempotent so a retry after a failure skips what is already done.
 */
export function MulticaDeliverDialog({ client, binding, onClose, onIssueChanged }: {
  /** The local Host's client: it owns the binding, runs the Multica CLI and can open the bound session for summaries. */
  client: StudioClient;
  binding: MulticaIssueBinding;
  onClose(): void;
  /** Lets the issue panel behind the dialog show the status and metadata just written. */
  onIssueChanged?: (issue: MulticaIssueSummary) => void;
}) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const zhRef = useRef(zh);
  zhRef.current = zh;
  const copy = (cn: string, en: string) => zh ? cn : en;
  const id = useId();

  const [issue, setIssue] = useState<MulticaIssueSummary>();
  const [issueState, setIssueState] = useState<"loading" | "ready" | "failed">("loading");
  const [comments, setComments] = useState<readonly MulticaComment[]>();
  const [commentsState, setCommentsState] = useState<"loading" | "ready" | "failed">("loading");
  const [me, setMe] = useState<string>();

  const initialSummary = cachedDeliverySummary(binding);
  const [content, setContent] = useState(initialSummary ?? "");
  const [contentPhase, setContentPhase] = useState<"generating" | "ready" | "failed">(initialSummary !== undefined ? "ready" : "generating");
  const [contentError, setContentError] = useState<unknown>();
  const generation = useRef(0);
  const contentRef = useRef(content);
  contentRef.current = content;
  const [viewMode, setViewMode] = useState<FileViewMode>("preview");
  const [viewerWidth, setViewerWidth] = useState(900);
  const viewer = useRef<HTMLDivElement>(null);
  const controller = useRef<EditorController | null>(null);
  const { markdownRef, followEditor, previewScroll } = useMarkdownScroll(controller);

  const [status, setStatus] = useState<DeliverStatus>("in_review");
  const [blockReason, setBlockReason] = useState("");
  const [validation, setValidation] = useState<"content" | "blockedReason">();
  const [busy, setBusy] = useState<"submit" | "refresh">();
  const [failure, setFailure] = useState<unknown>();
  const [steps, setSteps] = useState<readonly ProgressStep[]>();
  const [receipt, setReceipt] = useState<DeliveryReceipt>();

  const freshIssue = useRef<MulticaIssueSummary | undefined>(undefined);
  const freshComments = useRef<readonly MulticaComment[] | undefined>(undefined);
  const appliedMeta = useRef<{ set: Map<string, DeliverMetadataChange>; delete: Set<string> }>({ set: new Map(), delete: new Set() });
  const postedBodies = useRef<Map<number, string>>(new Map());

  const load = async () => {
    setIssueState("loading");
    setCommentsState("loading");
    const [issueResult, commentsResult, statusResult] = await Promise.allSettled([
      client.query("multica.issues.get", { issueId: binding.issueId, refresh: true }),
      client.query("multica.issues.comments.list", { issueId: binding.issueId, recent: 100, refresh: true }),
      client.query("multica.status.get", {}),
    ]);
    if (issueResult.status === "fulfilled") {
      setIssue(issueResult.value.issue);
      freshIssue.current = issueResult.value.issue;
      setIssueState("ready");
    } else {
      freshIssue.current = undefined;
      setIssueState("failed");
    }
    if (commentsResult.status === "fulfilled") {
      setComments(commentsResult.value.items);
      freshComments.current = commentsResult.value.items;
      setCommentsState("ready");
    } else {
      freshComments.current = undefined;
      setCommentsState("failed");
    }
    setMe(statusResult.status === "fulfilled" ? statusResult.value.user?.id : undefined);
  };

  const runGeneration = async (force: boolean) => {
    const sequence = ++generation.current;
    setContentPhase("generating");
    setContentError(undefined);
    try {
      const generate = () => summarizeDelivery(client, binding, zhRef.current ? "zh" : "en");
      const text = force
        ? await regenerateDeliverySummary(binding, generate)
        : await loadDeliverySummary(binding, generate);
      if (sequence !== generation.current) return;
      setContent(text);
      setContentPhase("ready");
    } catch (cause) {
      if (sequence !== generation.current) return;
      setContentPhase("failed");
      setContentError(cause);
      if (contentRef.current.trim() === "") setViewMode("source");
    }
  };

  // Language is not an input: the reads are the same in both.
  useEffect(() => { void load(); }, [client, binding.workspaceId, binding.issueId]);
  // Reuse the cached AI summary (or user edit) across window opens; only Regenerate asks again.
  useEffect(() => {
    const cached = cachedDeliverySummary(binding);
    if (cached !== undefined) {
      setContent(cached);
      setContentPhase("ready");
      setContentError(undefined);
      return;
    }
    void runGeneration(false);
    return () => { generation.current += 1; };
  }, [client, binding.workspaceId, binding.issueId, binding.sessionId]);

  const form = useRef<HTMLFormElement>(null);
  useLayoutEffect(() => { form.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    const element = viewer.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry !== undefined && entry.contentRect.width > 0) setViewerWidth(entry.contentRect.width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const canSplit = viewerWidth >= MARKDOWN_SPLIT_MIN_WIDTH;
  const modes = markdownModes(zh, canSplit);
  const view: FileViewMode = viewMode === "split" && !canSplit ? "preview" : viewMode;
  useEffect(() => { if (!canSplit && viewMode === "split") setViewMode("preview"); }, [canSplit, viewMode]);

  const draft: DeliverDraft = { content, status, blockReason };
  const deliveryNo = nextDeliveryNo(binding);
  const metadataPreview = deliverMetadataPlan({
    no: deliveryNo, deliveredAt: new Date().toISOString(), draft, existing: issue?.metadata ?? {},
  });
  const disabled = busy !== undefined;
  const generating = contentPhase === "generating";
  const canSubmit = !disabled && receipt === undefined && !generating
    && issueState === "ready" && commentsState === "ready";
  const hasProgress = steps !== undefined && steps.some(step => step.state === "done" || step.state === "failed");

  const refresh = async () => {
    if (disabled) return;
    setBusy("refresh");
    try {
      await load();
    } finally {
      setBusy(undefined);
    }
  };

  const stepLabel = (kind: StepKind): string => {
    switch (kind) {
      case "comment": return copy("写入交付评论", "Write delivery comment");
      case "status": return copy(`更新任务状态 → ${deliveryStatusLabel(status, zh)}`, `Update status → ${deliveryStatusLabel(status, zh)}`);
      case "metadata": return copy("写入 metadata", "Write metadata");
      case "local": return copy("保存本地交付记录", "Save local delivery record");
    }
  };

  const stepNote = (state: StepState): string => {
    switch (state) {
      case "running": return copy("写入中…", "Writing…");
      case "done": return copy("完成", "Done");
      case "skipped": return copy("已完成，跳过", "Already done, skipped");
      case "failed": return copy("失败", "Failed");
      default: return "";
    }
  };

  const editContent = (next: string) => {
    setContent(next);
    rememberDeliverySummary(binding, next);
    if (validation === "content") setValidation(undefined);
  };

  const renderMarkdownEmpty = () => (
    <div className="ml-deliver-md-empty" role="status">
      {generating ? (
        <>
          <span className="spinner" aria-hidden="true" />
          <span>{copy("AI 正在总结这次对话…", "AI is summarizing this conversation…")}</span>
        </>
      ) : (
        <span>{copy("还没有交付内容。切换到源码填写，或点击重新生成。", "No delivery content yet. Switch to Source to write it, or regenerate.")}</span>
      )}
    </div>
  );

  const renderMarkdownPreview = () => (
    <div ref={markdownRef} className="file-markdown ml-deliver-md-preview"
      role="region" aria-label={copy("交付内容预览", "Delivery content preview")}
      onScroll={view === "split" ? previewScroll : undefined}>
      {content.trim() === "" ? renderMarkdownEmpty() : <ContentView preset="file-preview" text={content} />}
    </div>
  );

  const renderMarkdownEditor = (onScrollRatio?: (ratio: number) => void) => (
    <Suspense fallback={<div className="ml-deliver-md-empty" role="status"><span className="spinner" aria-hidden="true" /><span>{copy("正在加载编辑器…", "Loading editor…")}</span></div>}>
      <DeliveryMarkdownEditor value={content} onChange={editContent} descriptor={DELIVERY_MARKDOWN_DESCRIPTOR}
        readOnly={disabled || generating} commands={{ onReady: value => { controller.current = value; } }}
        label={copy("交付内容源码", "Delivery content source")}
        {...(onScrollRatio === undefined ? {} : { onScrollRatio })} />
    </Suspense>
  );

  const submit = async () => {
    if (disabled) return;
    setFailure(undefined);
    if (content.trim() === "") { setValidation("content"); return; }
    if (status === "blocked" && blockReason.trim() === "") { setValidation("blockedReason"); return; }
    setValidation(undefined);
    const currentIssue = freshIssue.current;
    const currentComments = freshComments.current;
    if (currentIssue === undefined || currentComments === undefined) {
      setFailure(new Error(copy("还读不到工单的当前状态，请重新读取再交付。", "The issue state has not been read; read again before delivering.")));
      return;
    }

    setBusy("submit");
    const no = deliveryNo;
    const at = new Date().toISOString();
    const currentDraft: DeliverDraft = { content, status, blockReason };
    const body = deliverCommentBody({ no, zh, draft: currentDraft });
    const metadataPlan = deliverMetadataPlan({ no, deliveredAt: at, draft: currentDraft, existing: currentIssue.metadata });
    const writes = deliverWriteSteps({
      issueId: binding.issueId,
      comments: currentComments,
      ...(me === undefined ? {} : { authorId: me }),
      issue: currentIssue,
      no,
      commentBody: body,
      status,
      metadata: metadataPlan,
    });
    const localAlready = (binding.deliveries ?? []).some(entry => entry.no === no);
    let localSteps: ProgressStep[] = [
      { kind: "comment", state: writes[0]!.skipped ? "skipped" : "pending" },
      { kind: "status", state: writes[1]!.skipped ? "skipped" : "pending" },
      { kind: "metadata", state: writes[2]!.skipped ? "skipped" : "pending" },
      { kind: "local", state: localAlready ? "skipped" : "pending" },
    ];
    setSteps(localSteps);
    const updateStep = (kind: StepKind, state: StepState) => {
      localSteps = localSteps.map(step => step.kind === kind ? { ...step, state } : step);
      setSteps(localSteps);
    };
    let active: StepKind | undefined;

    try {
      for (const step of writes) {
        if (step.skipped) continue;
        active = step.kind;
        updateStep(step.kind, "running");
        for (const operation of step.operations) {
          const result = await executeMultica(client, operation);
          const previousIssue = freshIssue.current ?? currentIssue;
          let nextIssue: MulticaIssueSummary = result.issue ?? previousIssue;
          if (operation.kind === "issue.comment.add") {
            freshComments.current = [...(freshComments.current ?? currentComments), localComment(operation.body, me ?? "")];
            postedBodies.current.set(no, operation.body);
          } else if (operation.kind === "issue.status") {
            nextIssue = { ...nextIssue, status: operation.status };
          } else if (operation.kind === "issue.metadata.set") {
            const value = operation.valueType === "number" ? Number(operation.value) : operation.value;
            nextIssue = { ...nextIssue, metadata: { ...previousIssue.metadata, ...nextIssue.metadata, [operation.key]: value } };
            const change = metadataPlan.set.find(entry => entry.key === operation.key);
            if (change !== undefined) {
              appliedMeta.current.set.set(change.key, change);
              appliedMeta.current.delete.delete(change.key);
            }
          } else if (operation.kind === "issue.metadata.delete") {
            const metadata = { ...previousIssue.metadata, ...nextIssue.metadata };
            delete metadata[operation.key];
            nextIssue = { ...nextIssue, metadata };
            appliedMeta.current.delete.add(operation.key);
            appliedMeta.current.set.delete(operation.key);
          }
          freshIssue.current = nextIssue;
        }
        updateStep(step.kind, "done");
      }
      active = "local";
      if (!localAlready) {
        updateStep("local", "running");
        const delivery: MulticaDeliveryRecord = {
          no,
          deliveredAt: at,
          status,
          summary: deliverySummary(content),
        };
        await multicaLinks().save({
          kind: "issue",
          issueId: binding.issueId,
          issueKey: binding.issueKey,
          issueTitle: binding.issueTitle,
          multicaWorkspaceId: binding.multicaWorkspaceId,
          workspaceId: binding.workspaceId,
          draftId: binding.draftId,
          ...(binding.sessionId === undefined ? {} : { sessionId: binding.sessionId }),
          createdAt: binding.createdAt,
          deliveries: [...(binding.deliveries ?? []), delivery],
          deliveredAt: at,
        });
        updateStep("local", "done");
      }
      if (freshIssue.current !== undefined) onIssueChanged?.(freshIssue.current);
      clearDeliverySummary(binding);
      setReceipt({
        no,
        at,
        status,
        steps: localSteps,
        metadataSet: [...appliedMeta.current.set.values()],
        metadataDelete: [...appliedMeta.current.delete],
        commentBody: postedBodies.current.get(no) ?? body,
      });
    } catch (cause) {
      if (active !== undefined) {
        localSteps = localSteps.map(step => step.kind === active && step.state === "running" ? { ...step, state: "failed" } : step);
        setSteps(localSteps);
      }
      setFailure(cause);
    } finally {
      setBusy(undefined);
    }
  };

  const onFormKeyDown = (event: KeyboardEvent<HTMLFormElement>) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    if (!busy) onClose();
  };

  const renderProgress = () => steps === undefined ? null : (
    <ol className="ml-deliver-progress" aria-label={copy("写入进度", "Write progress")}>
      {steps.map(step => (
        <li key={step.kind} data-state={step.state}>
          {step.state === "running" ? <span className="spinner" aria-hidden="true" /> : step.state === "done" ? <Icon name="check" extra="sm" /> : null}
          <span>{stepLabel(step.kind)}</span>
          <small>{stepNote(step.state)}</small>
        </li>
      ))}
    </ol>
  );

  const renderFormHead = () => (
    <div className="create-project-head multica-claim-head">
      <span className="multica-claim-icon" aria-hidden="true"><Icon name="issue" /></span>
      <div className="multica-claim-title">
        <h2 id={id + "-title"}>{copy(`交付 ${binding.issueKey}`, `Deliver ${binding.issueKey}`)}</h2>
        <p className="create-branch-sub">{binding.issueTitle}</p>
      </div>
    </div>
  );

  const renderReceipt = () => {
    if (receipt === undefined) return null;
    const appliedCount = receipt.metadataSet.length + receipt.metadataDelete.length;
    return <>
      <div className="create-project-head multica-claim-head">
        <span className="multica-claim-icon" aria-hidden="true"><Icon name="issue" /></span>
        <div className="multica-claim-title">
          <h2 id={id + "-title"}>{copy(`已交付到 Multica · 第 ${receipt.no} 次`, `Delivered to Multica · #${receipt.no}`)}</h2>
          <p className="create-branch-sub">{binding.issueKey} · {binding.issueTitle}</p>
        </div>
      </div>
      <div className="create-project-body multica-claim-body">
        <div className="ml-receipt-grid">
          <div className="ml-receipt-stat"><span>{copy("任务状态", "Issue status")}</span><b>{deliveryStatusLabel(receipt.status, zh)}</b><code>{receipt.status}</code></div>
          <div className="ml-receipt-stat"><span>{copy("交付评论", "Delivery comment")}</span><b>1</b><code>{copy("已写回", "written")}</code></div>
          <div className="ml-receipt-stat"><span>{copy("metadata", "metadata")}</span><b>{appliedCount}</b><code>{copy("项变更", "changes")}</code></div>
          <div className="ml-receipt-stat"><span>{copy("本地记录", "Local record")}</span><b>#{receipt.no}</b><code>{new Date(receipt.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</code></div>
        </div>
        <div className="ml-deliver-section">
          <div className="ml-deliver-section-head"><span>{copy("写入步骤", "Write steps")}</span></div>
          <ol className="ml-deliver-progress">
            {receipt.steps.map(step => (
              <li key={step.kind} data-state={step.state}>
                {step.state === "done" ? <Icon name="check" extra="sm" /> : null}
                <span>{stepLabel(step.kind)}</span>
                <small>{stepNote(step.state)}</small>
              </li>
            ))}
          </ol>
        </div>
        {appliedCount > 0 ? (
          <div className="ml-deliver-section">
            <div className="ml-deliver-section-head"><span>{copy("metadata 变更", "Metadata changes")}</span></div>
            <div className="ml-deliver-meta-box">
              <div className="ml-deliver-meta-chips">
                {receipt.metadataSet.map(change => <code key={change.key}>{change.key}={change.value}</code>)}
                {receipt.metadataDelete.map(key => <code key={key} data-delete="true">{copy(`删除 ${key}`, `delete ${key}`)}</code>)}
              </div>
            </div>
          </div>
        ) : null}
        <div className="ml-deliver-section">
          <div className="ml-deliver-section-head"><span>{copy("已写入的交付评论", "Delivery comment written")}</span></div>
          <div className="ml-claim-preview" aria-label={copy("已写入的交付评论", "Delivery comment written")}>
            <ContentView preset="multica-content" text={receipt.commentBody} />
          </div>
        </div>
      </div>
      <div className="create-project-foot multica-claim-foot">
        <button type="button" className="btn primary" onClick={onClose}>{copy("完成", "Done")}</button>
      </div>
    </>;
  };

  return <form ref={form} tabIndex={-1} className="multica-deliver-dialog multica-deliver-content" aria-busy={busy !== undefined}
    aria-labelledby={id + "-title"}
    onSubmit={event => { event.preventDefault(); void submit(); }}
    onKeyDown={onFormKeyDown}>
    {receipt !== undefined ? renderReceipt() : <>
      {renderFormHead()}
      <div className="create-project-body multica-claim-body">
        {renderProgress()}
        {failure !== undefined ? (
          <div className="create-project-error" role="alert">
            <Icon name="alert" extra="sm" />
            <span>
              {hostErrorMessage(failure, copy("交付没有完成", "The delivery did not finish"))}
              {hasProgress ? copy(" 已完成的步骤保留，重试只补没有完成的。", " Finished steps are kept; a retry runs only the rest.") : ""}
            </span>
          </div>
        ) : null}
        {validation !== undefined ? (
          <div className="create-project-error" role="alert">
            <Icon name="alert" extra="sm" />
            <span>{validation === "content" ? copy("请先填写交付内容。", "Write the delivery content first.")
              : copy("状态选为阻塞时必须填写阻塞原因。", "A blocked delivery needs a blocked reason.")}</span>
          </div>
        ) : null}

        <div className="ml-deliver-section">
          <div className="ml-deliver-section-head">
            <span>{copy("交付内容", "Delivery content")}</span>
            <span className="ml-deliver-head-spacer" />
            <button type="button" className="btn small ghost" disabled={disabled || generating} onClick={() => void runGeneration(true)}>
              {generating ? <span className="spinner" aria-hidden="true" /> : null}
              {generating ? copy("正在总结…", "Summarizing…") : copy("重新生成", "Regenerate")}
            </button>
          </div>
          <div ref={viewer} className="ml-deliver-md">
            <header className="file-header ml-deliver-md-head">
              <div className="file-crumbs">
                {generating ? <span className="ml-deliver-md-status"><span className="spinner" aria-hidden="true" />{copy("AI 正在总结…", "AI is summarizing…")}</span> : null}
              </div>
              <div className="file-header-actions">
                <FileModeSwitch modes={modes} mode={view} onMode={setViewMode} />
              </div>
            </header>
            <div className="file-content ml-deliver-md-body">
              {view === "preview" ? renderMarkdownPreview()
                : view === "split" ? <div className="file-split">{renderMarkdownEditor(followEditor)}{renderMarkdownPreview()}</div>
                  : renderMarkdownEditor()}
            </div>
          </div>
          {contentPhase === "failed" ? (
            <div className="ml-deliver-note ml-deliver-ai-error" role="alert">
              <Icon name="alert" extra="sm" />
              <span>{hostErrorMessage(contentError, copy("AI 总结没有完成，可以直接填写交付内容。", "The AI summary did not finish; you can write the delivery content directly."))}</span>
            </div>
          ) : null}
        </div>

        <div className="ml-deliver-section">
          <div className="ml-deliver-section-head">
            <span>{copy("写回 Multica", "Write back to Multica")}</span>
            <span className="ml-deliver-head-spacer" />
            <button type="button" className="btn small ghost" disabled={disabled} onClick={() => void refresh()}>
              {busy === "refresh" ? <span className="spinner" aria-hidden="true" /> : null}{copy("重新读取", "Refresh")}
            </button>
          </div>
          <div className="ml-status-seg" role="radiogroup" aria-label={copy("提交后的任务状态", "Status after delivering")}>
            {DELIVER_STATUSES.map(value => (
              <button key={value} type="button" role="radio" aria-checked={status === value}
                className="ml-status-opt" data-active={status === value} disabled={disabled}
                onClick={() => { setStatus(value); if (value !== "blocked" && validation === "blockedReason") setValidation(undefined); }}>
                <b>{copy(STATUS_COPY[value].cn, STATUS_COPY[value].en)}</b>
              </button>
            ))}
          </div>
          {status === "blocked" ? (
            <label className="ml-field" htmlFor={id + "-blocked"}>
              <span>{copy("阻塞原因 *", "Blocked reason *")}</span>
              <textarea id={id + "-blocked"} rows={2} value={blockReason} disabled={disabled}
                placeholder={copy("什么卡住了、在等谁或什么才能继续。", "What is blocked, and who or what it is waiting on.")}
                onChange={event => { setBlockReason(event.target.value); if (validation === "blockedReason") setValidation(undefined); }} />
            </label>
          ) : null}
          <div className="ml-deliver-meta-box">
            <span className="ml-deliver-meta-title">metadata</span>
            <div className="ml-deliver-meta-chips">
              {metadataPreview.set.map(change => <code key={change.key}>{change.key}={change.key === "omp_studio_delivered_at" ? copy("提交时", "at submit") : change.value}</code>)}
              {metadataPreview.delete.map(key => <code key={key} data-delete="true">{copy(`删除 ${key}`, `delete ${key}`)}</code>)}
              {metadataPreview.set.length === 0 && metadataPreview.delete.length === 0
                ? <span className="ml-deliver-note">{copy("无", "None")}</span> : null}
            </div>
          </div>
          {issueState === "failed" || commentsState === "failed" ? (
            <p className="ml-deliver-note" role="status">{copy("读不到工单的当前状态与评论，无法安全交付；请重新读取。", "The issue's current state and comments could not be read, so delivering is not safe; read again.")}</p>
          ) : null}
        </div>
      </div>
      <div className="create-project-foot multica-claim-foot">
        <button type="button" className="btn outline" disabled={disabled} onClick={onClose}>{copy("取消", "Cancel")}</button>
        <button type="submit" className="btn primary" disabled={!canSubmit}>
          {busy === "submit" ? <span className="spinner" aria-hidden="true" /> : <Icon name="issue" extra="sm" />}
          {busy === "submit" ? copy("正在写回…", "Reporting…")
            : failure !== undefined && hasProgress ? copy("重试（跳过已完成）", "Retry (skip finished)") : copy("提交到 Multica", "Report to Multica")}
        </button>
      </div>
    </>}
  </form>;
}
