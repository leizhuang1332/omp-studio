import { useEffect, useRef, useState } from "react";
import type { MulticaAgent, MulticaComment, MulticaIssueSummary, MulticaRun, StudioClient } from "@omp-studio/client-contract";
import { AppSelect } from "../AppSelect";
import { useOptionalDock } from "../dock/DockContext";
import { PanelRegistration } from "../dock/PanelRegistration";
import { hostErrorMessage } from "../hostError";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import { executeMultica } from "./multicaLink";
import { issueBindingOf, multicaLinks, useMulticaLinks } from "./multicaLinksStore";
import { MulticaClaimDialog } from "./MulticaClaimDialog";
import { claimBlockReason, claimTitle, openClaimedConversation, reassignRecordBody, releaseRecordBody, runClaim, type ClaimBlock, type ClaimRecordOptions, type ClaimStep, type ClaimStepKind } from "./multicaClaim";
import { isDeliveredBinding } from "./multicaDeliver";
import { openMulticaDeliver } from "./multicaDeliverWindow";
import "./multicaLink.css";

const STEP_LABEL = {
  assign: { cn: "指派给你", en: "Assign to you" },
  status: { cn: "状态改为进行中", en: "Set in progress" },
  executor: { cn: "写入执行者标记", en: "Mark the executor" },
  record: { cn: "在 Multica 留言记录认领", en: "Record the claim on Multica" },
} as const;
const ORDER: readonly ClaimStepKind[] = ["assign", "status", "executor", "record"];

/**
 * The three ways to take an issue, side by side in its detail.
 *
 * Claim: assign it to the signed-in member, set it in progress, mark who
 * handles it, then open a conversation in the linked local project with the
 * task in the composer. Nothing is sent until the user sends it. Assigning to
 * an agent is the other lane: the Multica daemon runs it unattended. While a
 * run of that lane is executing, the bar says so and keeps a second worker off
 * the issue.
 */
export function MulticaClaimBar({ client, issue, comments, me, multicaWorkspaceId, agents, authorName, preview, onIssueChanged, activeRun, readRuns, onRunStarted, issueUrl, projectName }: {
  client: StudioClient;
  issue: MulticaIssueSummary;
  comments: readonly MulticaComment[];
  /** The signed-in member's id. */
  me: string | undefined;
  multicaWorkspaceId: string | undefined;
  agents: readonly MulticaAgent[];
  authorName: (id: string) => string;
  preview: boolean;
  onIssueChanged: (issue: MulticaIssueSummary) => void;
  /** The agent run executing the issue now, when there is one. */
  readonly activeRun?: MulticaRun | undefined;
  /** Reads the issue's runs once more right before a claim writes. */
  readonly readRuns?: (() => Promise<readonly MulticaRun[]>) | undefined;
  /** Called once a write asked Multica to start a run, so the panel can watch for it. */
  readonly onRunStarted?: (() => void) | undefined;
  /** Original Multica page, kept for provenance; the model reads through the CLI. */
  readonly issueUrl?: string | undefined;
  readonly projectName?: string | undefined;
}) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const copy = (cn: string, en: string) => zh ? cn : en;
  const state = useMulticaLinks();
  const dock = useOptionalDock();
  const store = dock?.store;
  const binding = issueBindingOf(state, issue.id);
  // The shell registers these on the store; a panel without them can still show everything else.
  const shell = multicaLinks();
  const onStartSeededChat = shell.startSeededChat;
  // Claiming writes through the Host that owns the records, whatever host the panel itself was opened on.
  const host = shell.client ?? client;
  const onOpenConversation = (sessionId: string, workspaceId: string) => {
    const selectThread = shell.selectThread;
    if (!selectThread) return;
    void openClaimedConversation(host, selectThread, sessionId, workspaceId);
  };
  const link = issue.projectId === null ? undefined : state.links.find(entry => entry.projectId === issue.projectId);
  // Local projects by workspace id, for the linked one's name and availability.
  const [local, setLocal] = useState<ReadonlyMap<string, { readonly name: string; readonly unavailable: boolean }>>(new Map());
  const [steps, setSteps] = useState<readonly ClaimStep[]>([]);
  const [current, setCurrent] = useState<ClaimStepKind>();
  const [done, setDone] = useState<ReadonlySet<ClaimStepKind>>(() => new Set());
  const [failure, setFailure] = useState<unknown>();
  const [blocked, setBlocked] = useState<ClaimBlock>();
  const [agentPick, setAgentPick] = useState<string>();
  const [confirmReassign, setConfirmReassign] = useState(false);
  const [claimingDialog, setClaimingDialog] = useState(false);
  const [claimKey, setClaimKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const briefRef = useRef<string | undefined>(undefined);
  const claimInFlight = useRef(false);

  useEffect(() => {
    let live = true;
    const host = multicaLinks().client;
    if (preview || !host) return;
    void host.query("projects.list", {}).then(model => {
      if (live) setLocal(new Map(model.workspaces.map(row => [String(row.workspaceId), { name: row.name, unavailable: row.unavailable === true }])));
    }, () => { /* the name is optional; availability is then assumed fine */ });
    return () => { live = false; };
  }, [preview]);

  useEffect(() => {
    // A different issue is a different claim.
    setSteps([]); setCurrent(undefined); setDone(new Set()); setFailure(undefined); setBlocked(undefined); setAgentPick(undefined);
    setConfirmReassign(false);
    if (claimingDialog) store?.dispatch({ type: "hide", panels: ["multica-claim"] });
    setClaimingDialog(false);
    briefRef.current = undefined;
  }, [issue.id]);
  // Once the run is over there is nothing a reassignment would run alongside.
  useEffect(() => { if (activeRun === undefined) setConfirmReassign(false); }, [activeRun]);

  const linksReady = state.status === "ready" || state.status === "error";
  const project = link === undefined ? undefined : { unavailable: local.get(String(link.workspaceId))?.unavailable === true };
  const running = activeRun !== undefined;
  const runAgentName = activeRun === undefined ? "" : agents.find(agent => agent.id === activeRun.agentId)?.name ?? activeRun.agentId;
  const reason = !linksReady ? undefined : claimBlockReason({ issue, me, bound: binding !== undefined, project, agentRunning: running });
  const continuing = reason === undefined && issue.status === "in_progress" && binding === undefined;

  const reasonText = (code: ClaimBlock): string => {
    switch (code) {
      case "unlinked": return copy("这个任务所属的 Multica 项目还没有关联本地项目。先在侧栏把一个本地项目关联到它。", "No local project is linked to this issue's Multica project yet. Link one from the sidebar first.");
      case "unavailable": return copy("关联的本地项目目录不可用。", "The linked local project's folder is unavailable.");
      case "bound": return copy("已经有一条对话在做这个任务。", "A conversation already works on this issue.");
      case "assigned-to-agent": {
        const assignee = issue.assigneeId === null ? "" : authorName(issue.assigneeId);
        // Whether a reassignment stops the run is the server's call and not documented; only cancel-task says it interrupts one.
        return running
          ? copy(`Agent「${assignee}」正在执行这个任务。改派给我不保证停止这次运行；要停止，请在 Multica 取消。`, `Agent “${assignee}” is running this issue now. Reassigning it to you does not stop the run for sure; cancel it on the Multica page to stop it.`)
          : copy(`已指派给 Agent「${assignee}」，会由 daemon 无人值守执行。要走人在环内的通道，先改派给你。`, `Assigned to agent “${assignee}”; the Multica daemon runs it unattended. Reassign it to yourself to do it here instead.`);
      }
      case "agent-running": return copy(`Agent「${runAgentName}」仍在运行这个任务，先等它结束或在 Multica 取消，再在这里认领。`, `Agent “${runAgentName}” is still running this issue. Wait for it to finish or cancel it on Multica before claiming it here.`);
      case "assigned-to-other": return copy(`已指派给 ${issue.assigneeId === null ? "" : authorName(issue.assigneeId)}。需要先改派给你。`, `Assigned to ${issue.assigneeId === null ? "" : authorName(issue.assigneeId)}. It has to be reassigned to you first.`);
      case "status": return copy(`状态是「${issue.status}」，只有待办和 backlog 的任务可以认领。`, `Its status is “${issue.status}”; only issues in backlog or todo can be claimed.`);
      case "no-user": return copy("读不到当前登录的成员，没法把任务指派给你。", "The signed-in member is unknown, so the issue cannot be assigned to you.");
    }
  };

  const recordOptions = (): ClaimRecordOptions => {
    const name = me === undefined ? "" : authorName(me);
    return {
      zh,
      ...(name === "" ? {} : { memberName: name }),
      ...(projectName === undefined || projectName === "" ? {} : { projectName }),
    };
  };

  const claim = async (brief?: string) => {
    if (claimInFlight.current || busy || preview || reason !== undefined || !link || !onStartSeededChat) return;
    const text = brief ?? briefRef.current;
    if (text === undefined) return;
    briefRef.current = text;
    claimInFlight.current = true;
    setBusy(true);
    setFailure(undefined);
    setBlocked(undefined);
    setSteps([]); setDone(new Set()); setCurrent(undefined);
    try {
      const outcome = await runClaim({
        client: host, issue, me: me ?? "", bound: binding !== undefined, project,
        ...(readRuns === undefined ? {} : { readRuns }),
        readComments: () => host.query("multica.issues.comments.list", { issueId: issue.id, recent: 100, refresh: true }).then(page => page.items),
        record: recordOptions(),
        onEvent: event => {
          if (event.kind === "start") { setSteps(steps => [...steps, event.step]); setCurrent(event.step.kind); }
          else { setDone(done => new Set([...done, event.step.kind])); setCurrent(undefined); if (event.issue) onIssueChanged(event.issue); }
        },
      });
      if (!outcome.ok) {
        onIssueChanged(outcome.issue);
        setBlocked(outcome.reason);
        return;
      }
      const draftId = onStartSeededChat(
        { id: link.workspaceId, name: local.get(String(link.workspaceId))?.name ?? String(link.workspaceId) },
        { text, title: claimTitle(outcome.issue) },
      );
      // The binding needs the draft the shell actually opened, so it is saved after the conversation exists.
      if (draftId !== undefined) {
        await multicaLinks().save({
          kind: "issue", issueId: issue.id, issueKey: issue.identifier, issueTitle: issue.title,
          multicaWorkspaceId: multicaWorkspaceId ?? link.multicaWorkspaceId, workspaceId: link.workspaceId, draftId,
          createdAt: new Date().toISOString(),
        });
      }
      // The binding card now carries the claimed state; the step list was only for the claim write.
      setSteps([]); setDone(new Set()); setCurrent(undefined);
    } catch (cause) {
      setFailure(cause);
    } finally {
      claimInFlight.current = false;
      setBusy(false);
      setCurrent(undefined);
    }
  };

  const takeOver = async () => {
    if (busy || preview || !me) return;
    setBusy(true);
    setFailure(undefined);
    setConfirmReassign(false);
    try {
      const assigned = await executeMultica(host, { kind: "issue.assign", issueId: issue.id, assigneeId: me, noStart: true });
      onIssueChanged(assigned.issue ?? issue);
      const recorded = await executeMultica(host, { kind: "issue.comment.add", issueId: issue.id, body: reassignRecordBody(recordOptions()) });
      if (recorded.issue !== undefined) onIssueChanged(recorded.issue);
    } catch (cause) {
      setFailure(cause);
    } finally {
      setBusy(false);
    }
  };

  const assignToAgent = async () => {
    if (busy || preview || agentPick === undefined) return;
    setBusy(true);
    setFailure(undefined);
    try {
      // No `noStart`: assigning to an agent is how the daemon is asked to run the issue.
      onIssueChanged((await executeMultica(host, { kind: "issue.assign", issueId: issue.id, assigneeId: agentPick, noStart: false })).issue ?? issue);
      setAgentPick(undefined);
      onRunStarted?.();
    } catch (cause) {
      setFailure(cause);
    } finally {
      setBusy(false);
    }
  };

  const unbind = async () => {
    if (busy || preview || binding === undefined) return;
    setBusy(true);
    setFailure(undefined);
    try {
      const delivered = isDeliveredBinding(binding);
      if (!delivered) {
        // Leave the release as a comment first: if it fails, the binding stays and retrying writes it once.
        // The issue stays assigned and in progress on Multica; claiming again opens a new conversation.
        const comment = await executeMultica(host, { kind: "issue.comment.add", issueId: issue.id, body: releaseRecordBody({ zh }) });
        if (comment.issue !== undefined) onIssueChanged(comment.issue);
      }
      // A delivered binding only drops the local record: the delivery is already on the issue.
      await multicaLinks().remove({ kind: "issue", issueId: binding.issueId });
    } catch (cause) {
      setFailure(cause);
    } finally {
      setBusy(false);
    }
  };

  const openDeliver = () => {
    if (binding === undefined || preview) return;
    openMulticaDeliver(store, binding, host, onIssueChanged);
  };

  const claimedHere = binding !== undefined;
  const deliveries = binding?.deliveries ?? [];
  const lastDelivery = deliveries[deliveries.length - 1];
  const deliveredHere = binding !== undefined && isDeliveredBinding(binding);
  // A delivery that was submitted as "keep in progress" is still delivered; only a
  // status someone else moved back after another delivery status counts as sent back.
  const reopenedHere = deliveredHere && lastDelivery !== undefined
    && (issue.status === "in_progress" || issue.status === "todo")
    && issue.status !== lastDelivery.status;
  const stage = !claimedHere ? "unclaimed"
    : deliveredHere ? (reopenedHere ? "reopened" : "delivered")
      : binding !== undefined && binding.sessionId === undefined ? "pending-send" : "working";
  const stageLabel = stage === "pending-send" ? copy("已认领 · 待发送", "Claimed · waiting to send")
    : stage === "working" ? copy("已认领 · 进行中", "Claimed · in progress")
      : stage === "delivered" ? copy("已认领 · 已交付", "Claimed · delivered")
        : stage === "reopened" ? copy("已认领 · 已打回", "Claimed · sent back")
          : "";
  const canClaim = linksReady && reason === undefined && !preview && !busy && onStartSeededChat !== undefined;
  const openClaimWindow = () => {
    setClaimKey(value => value + 1);
    setClaimingDialog(true);
    store?.dispatch({ type: "open", panel: "multica-claim" });
  };
  const closeClaimWindow = () => {
    setClaimingDialog(false);
    store?.dispatch({ type: "hide", panels: ["multica-claim"] });
  };

  return <>
  <section className="mi-claim" aria-label={copy("认领与派发", "Claim and assign")}>
    {claimedHere && binding !== undefined ? <div className="mi-claim-binding" data-stage={stage}>
      <span className="mi-claim-stage">{stageLabel}</span>
      {stage === "pending-send" ? <span className="mi-claim-binding-note">
        {copy("任务简报已放进新对话的输入框，发送后开始。", "The task brief is in the new conversation's composer; it starts when you send it.")}
      </span> : null}
      <span className="mi-claim-binding-actions">
        {binding.sessionId !== undefined
          ? <button type="button" className="btn small" onClick={() => onOpenConversation(binding.sessionId!, String(binding.workspaceId))}>{copy("打开对话", "Open conversation")}</button>
          : null}
        {binding.sessionId !== undefined && !deliveredHere
          ? <button type="button" className="btn small primary" disabled={preview || busy} onClick={openDeliver}>
            {copy("交付到 Multica…", "Deliver to Multica…")}
          </button>
          : null}
        <button type="button" className="btn small outline" disabled={busy}
          data-tip={deliveredHere
            ? copy("只删除本地绑定记录；已交付记录保留在 Multica 工单上，不再追加评论", "Removes only the local binding; the delivery stays on the Multica issue and no comment is added")
            : copy("在 Multica 留言解除绑定，并删除本地绑定记录；指派与状态不变", "Leaves an unbind note on Multica and removes the local record; assignment and status stay as they are")}
          onClick={() => void unbind()}>{copy("解除绑定", "Unbind")}</button>
      </span>
    </div> : null}
    {claimedHere && running ? <p className="mi-claim-note" role="status">
      {copy(`Agent「${runAgentName}」也在执行这个任务，对话里的改动会和它冲突。`, `Agent “${runAgentName}” is also working on this issue; changes in the conversation may collide with it.`)}
    </p> : null}

    {!claimedHere ? <div className="mi-claim-actions">
      <button type="button" className="btn small primary" disabled={!canClaim} onClick={openClaimWindow}>
        {busy && current === undefined ? <span className="spinner" aria-hidden="true" /> : <Icon name="issue" extra="sm" />}
        {continuing ? copy("继续", "Continue") : copy("认领", "Claim")}
      </button>
      <AppSelect className="mi-claim-agent" aria-label={copy("派给 Agent", "Assign to an agent")}
        value={agentPick ?? ""} disabled={preview || busy || agents.length === 0 || running}
        onChange={event => setAgentPick(event.target.value === "" ? undefined : event.target.value)}>
        <option value="">{copy("派给 Agent…", "Assign to an agent…")}</option>
        {agents.map(agent => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
      </AppSelect>
    </div> : null}

    {agentPick !== undefined ? <p className="mi-claim-note" role="status">
      {copy("会排队一次无人值守运行，由本机 daemon 执行。omp-studio 只负责看运行记录。", "This queues one unattended run on the local daemon. OMP Studio only shows the run.")}
      <button type="button" className="btn small" disabled={busy} onClick={() => void assignToAgent()}>{copy("派给", "Assign")}</button>
      <button type="button" className="btn small outline" disabled={busy} onClick={() => setAgentPick(undefined)}>{copy("取消", "Cancel")}</button>
    </p> : null}
    {running && !preview && !claimedHere ? <p className="mi-claim-note" role="status">
      {copy("Agent 正在执行这个任务，不能再派一次。", "An agent is already running this issue; it cannot be assigned again.")}
    </p> : null}

    {!claimedHere ? <p className="mi-claim-reason">
      {!linksReady ? copy("正在读取项目关联…", "Reading project links…")
        : preview ? copy("演示数据不能认领。", "Demo issues cannot be claimed.")
          : reason !== undefined ? reasonText(reason)
            : onStartSeededChat === undefined ? copy("当前连接不支持打开新对话。", "This connection cannot open a new conversation.")
              : copy("先预览简报；确认后指派给你、改为进行中、写入执行者标记，并在 Multica 留言记录认领。前两步带 --no-start，不会触发 Agent 运行。", "Previews the brief first; on confirm it assigns you, sets in progress, marks the executor and leaves a claim note on Multica. The first two carry --no-start, so no agent run starts.")}
      {reason === "assigned-to-other" && me ? <button type="button" className="btn small outline" disabled={busy} onClick={() => void takeOver()}>{copy("改派给我", "Reassign to me")}</button> : null}
      {reason === "assigned-to-agent" && me && !confirmReassign ? <button type="button" className="btn small outline" disabled={busy}
        onClick={() => running ? setConfirmReassign(true) : void takeOver()}>{copy("改派给我", "Reassign to me")}</button> : null}
    </p> : null}
    {reason === "assigned-to-agent" && me && confirmReassign ? <div className="mi-confirm" role="alert">
      {copy("改派不会主动停止 Agent 运行，它结束时还会追加评论、可能改写状态。仍要改派给我？", "Reassigning does not stop the agent run: it will still add its comment and may set the status when it finishes. Reassign to me anyway?")}
      <button type="button" className="btn small" disabled={busy} onClick={() => void takeOver()}>{copy("确认改派", "Reassign anyway")}</button>
      <button type="button" className="btn small outline" disabled={busy} onClick={() => setConfirmReassign(false)}>{copy("取消", "Cancel")}</button>
    </div> : null}

    {steps.length > 0 ? <ol className="mi-claim-progress" aria-label={copy("认领进度", "Claim progress")}>
      {ORDER.filter(kind => steps.some(step => step.kind === kind)).map(kind => <li key={kind} data-state={done.has(kind) ? "done" : current === kind ? "running" : "waiting"}>
        {done.has(kind) ? <Icon name="check" extra="sm" /> : current === kind ? <span className="spinner" aria-hidden="true" /> : null}
        {copy(STEP_LABEL[kind].cn, STEP_LABEL[kind].en)}
      </li>)}
    </ol> : null}

    {failure !== undefined ? <p className="mi-banner mi-error" role="alert">
      {hostErrorMessage(failure, copy("认领没有完成", "The claim did not finish"))}
      {done.size > 0 && done.size < steps.length ? copy(" 已完成的步骤保留，重试只补没完成的。", " Finished steps are kept; a retry runs only the rest.") : ""}
      <button type="button" className="btn small" disabled={busy} onClick={() => { const brief = briefRef.current; if (brief !== undefined) void claim(brief); }}>{copy("重试", "Retry")}</button>
    </p> : null}
    {blocked !== undefined ? <p className="mi-banner mi-warn" role="status">{copy("任务状态已变化，没有写入任何东西。", "The issue changed underneath; nothing was written.")} {reasonText(blocked)}</p> : null}
  </section>
  {store !== undefined ? <PanelRegistration panels={{
    "multica-claim": () => claimingDialog && !preview && link !== undefined ? <MulticaClaimDialog
      key={claimKey}
      client={host} issue={issue} comments={comments} issueUrl={issueUrl} projectName={projectName}
      authorName={authorName}
      actionLabel={continuing ? copy("继续并新建对话", "Continue and create conversation") : copy("认领并新建对话", "Claim and create conversation")}
      onClose={closeClaimWindow}
      onConfirm={brief => { closeClaimWindow(); void claim(brief); }}
    /> : null,
  }} /> : null}
  </>;
}
