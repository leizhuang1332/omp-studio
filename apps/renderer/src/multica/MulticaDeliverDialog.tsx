import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { GitRemoteRecord, GitRepositoryReadModel, MulticaIssueBinding, MulticaPullRequest, StudioClient } from "@omp-studio/client-contract";
import { AppSelect } from "../AppSelect";
import { useSurfaceDocument } from "../dock/SurfaceContext";
import { useDockEngine } from "../dock/DockContext";
import { hostErrorMessage, waitReceipt } from "../hostError";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import { executeMultica } from "./multicaLink";
import { multicaLinks } from "./multicaLinksStore";
import { DELIVER_CHECKS, DELIVER_STATUSES, deliverChecks, deliverSteps, newMergeRequestUrl, remoteWebUrl, type DeliverStatus } from "./multicaDeliver";
import { openExternalUrl } from "./multicaExternalUrl";
import "./multicaLink.css";

const STATUS_LABEL = {
  in_review: { cn: "待评审", en: "In review" },
  blocked: { cn: "阻塞", en: "Blocked" },
  in_progress: { cn: "保持进行中", en: "Still in progress" },
} as const;

/**
 * Reports a claimed issue's result back to Multica, after the user says so.
 *
 * The checklist comes first: commit, push, open a merge request. Whatever is
 * missing can be done from here, and nothing missing blocks the report; an
 * issue without code changes has no merge request. The comment is written by
 * the user. The status then moves, to in review by default.
 */
export function MulticaDeliverDialog({ client, binding, onClose }: {
  /** The local Host's client: it owns the binding and runs git and the Multica CLI. */
  client: StudioClient;
  binding: MulticaIssueBinding;
  onClose(): void;
}) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const copy = (cn: string, en: string) => zh ? cn : en;
  const doc = useSurfaceDocument();
  const engine = useDockEngine();
  const id = useId();
  const [repository, setRepository] = useState<GitRepositoryReadModel>();
  // `failed` when the repository cannot be read at all: then nothing about commit or push is known.
  const [repositoryState, setRepositoryState] = useState<"loading" | "ready" | "failed">("loading");
  const [remotes, setRemotes] = useState<readonly GitRemoteRecord[]>([]);
  const [pullRequests, setPullRequests] = useState<readonly MulticaPullRequest[]>();
  const [comment, setComment] = useState("");
  const [status, setStatus] = useState<DeliverStatus>("in_review");
  const [busy, setBusy] = useState<string>();
  const [failure, setFailure] = useState<unknown>();

  const load = () => {
    void client.query("git.repository.get", { workspaceId: binding.workspaceId })
      .then(value => { setRepository(value); setRepositoryState("ready"); }, () => setRepositoryState("failed"));
    void client.query("git.remotes.list", { workspaceId: binding.workspaceId }).then(page => setRemotes(page.remotes), () => undefined);
    void client.query("multica.issues.pullRequests.list", { issueId: binding.issueId }).then(page => setPullRequests(page.pullRequests), () => undefined);
  };
  // Language is not an input: the reads are the same in both.
  useEffect(load, [client, binding.workspaceId, binding.issueId]);

  const form = useRef<HTMLFormElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => { editor.current?.focus({ preventScroll: true }); }, []);
  useLayoutEffect(() => { if (busy) form.current?.focus({ preventScroll: true }); else if (doc.activeElement === form.current) editor.current?.focus({ preventScroll: true }); }, [busy, doc]);

  const checklist = deliverChecks({ repository, pullRequests });
  const remote = remotes.find(entry => entry.name === "origin")?.fetchUrl || remotes[0]?.fetchUrl;
  const branch = repository?.branch;
  const missing = DELIVER_CHECKS.filter(check => !checklist[check]);

  const push = async () => {
    if (!repository || busy) return;
    setBusy("push"); setFailure(undefined);
    try {
      const handle = await client.command("git.execute", {
        workspaceId: binding.workspaceId,
        operation: repository.upstream === undefined ? { kind: "push", setUpstream: true } : { kind: "push" },
      });
      await waitReceipt(client, handle.requestId);
      load();
    } catch (cause) {
      setFailure(cause);
    } finally {
      setBusy(undefined);
    }
  };

  const openMergeRequest = () => {
    const web = remoteWebUrl(remote);
    if (!web || !branch) return;
    openExternalUrl(newMergeRequestUrl(web, branch));
  };

  const submit = async () => {
    if (busy) return;
    setBusy("submit"); setFailure(undefined);
    try {
      // Multica links a merge request by the issue key; a step that fails leaves the earlier ones reported.
      for (const operation of deliverSteps(binding.issueId, { comment, status })) await executeMultica(client, operation);
      await multicaLinks().save({ kind: "issue", ...binding, deliveredAt: binding.deliveredAt ?? new Date().toISOString() });
      onClose();
    } catch (cause) {
      setFailure(cause);
      setBusy(undefined);
    }
  };

  return createPortal(<div className="modal-backdrop create-project-backdrop" onMouseDown={busy ? undefined : onClose}>
    <form ref={form} tabIndex={-1} className="modal create-project-modal multica-link-dialog" role="dialog"
      aria-modal="true" aria-busy={busy !== undefined} aria-labelledby={id + "-title"}
      onMouseDown={event => event.stopPropagation()}
      onSubmit={event => { event.preventDefault(); void submit(); }}
      onKeyDown={event => {
        if (event.key === "Escape") { event.stopPropagation(); if (!busy) onClose(); }
        if (event.key !== "Tab") return;
        const controls = event.currentTarget.querySelectorAll<HTMLElement>("button:enabled, input:enabled, textarea:enabled");
        const first = controls[0], last = controls[controls.length - 1];
        if (!first || (event.shiftKey ? doc.activeElement === first : doc.activeElement === last)) {
          event.preventDefault();
          (event.shiftKey ? last : first)?.focus();
        }
      }}>
      <div className="create-project-head">
        <div>
          <span className="create-project-kicker">MULTICA</span>
          <h2 id={id + "-title"}>{copy(`交付 ${binding.issueKey}`, `Deliver ${binding.issueKey}`)}</h2>
        </div>
        <button type="button" className="icon-btn" aria-label={copy("关闭", "Close")} disabled={busy !== undefined} onClick={onClose}><Icon name="x" /></button>
      </div>
      <div className="create-project-body">
        <ol className="ml-checklist" aria-label={copy("交付前检查", "Before delivering")}>
          {DELIVER_CHECKS.map(check => <li key={check} className="ml-check" data-state={checklist[check] ? "ok" : "missing"}>
            <span className="ml-check-box" aria-hidden="true">{checklist[check] ? <Icon name="check" extra="sm" /> : null}</span>
            <span className="ml-check-label">{check === "committed" ? copy("已提交", "Committed")
              : check === "pushed" ? copy("已推送", "Pushed") : copy("已建合并请求", "Merge request opened")}
              {!checklist[check] && repository ? <small>{check === "committed"
                ? copy(` ${repository.changes.length} 处改动未提交`, ` ${repository.changes.length} uncommitted changes`)
                : check === "pushed" ? (repository.upstream === undefined ? copy(" 分支还没有推到远端", " The branch is not on the remote yet") : copy(` 领先远端 ${repository.ahead} 个提交`, ` ${repository.ahead} commits ahead of the remote`))
                  : copy(" Multica 靠标题里的任务编号自动关联", " Multica links it by the issue key in the title")}</small> : null}
            </span>
            {checklist[check] || !repository ? null : check === "committed"
              ? <button type="button" className="btn small" disabled={busy !== undefined}
                  onClick={() => { engine.store.openIn("git", { region: "right" }); onClose(); }}>{copy("去提交", "Commit")}</button>
              : check === "pushed"
                ? <button type="button" className="btn small" disabled={busy !== undefined} onClick={() => void push()}>
                    {busy === "push" ? <span className="spinner" aria-hidden="true" /> : null}{copy("推送", "Push")}</button>
                : <button type="button" className="btn small" disabled={busy !== undefined || remote === undefined || branch === undefined}
                    onClick={openMergeRequest}>{copy("新建合并请求", "New merge request")}</button>}
          </li>)}
        </ol>
        {repositoryState === "failed" ? <p className="ml-note" role="status">{copy("读不到仓库的状态，所以没法交付。请确认项目目录还在。", "The repository's state cannot be read, so nothing can be reported. Check that the project folder is still there.")}</p> : null}
        {missing.length > 0 && repository ? <p className="ml-note">{copy("缺项可以直接提交，只是评审人在 Multica 里看不到对应的东西。", "Missing items do not block the report; reviewers just will not find them on the issue.")}</p> : null}
        <label className="ml-field" htmlFor={id + "-comment"}>
          <span>{copy("评论", "Comment")}</span>
          <textarea id={id + "-comment"} ref={editor} rows={5} value={comment} disabled={busy !== undefined}
            placeholder={copy("写清楚改了什么、怎么验证的、还有什么没做。", "What changed, how it was verified, and what is left.")}
            onChange={event => setComment(event.target.value)} />
        </label>
        <div className="ml-field">
          <span>{copy("提交后的任务状态", "Status after delivering")}</span>
          <AppSelect value={status} disabled={busy !== undefined} onChange={event => setStatus(event.target.value as DeliverStatus)}>
            {DELIVER_STATUSES.map(value => <option key={value} value={value}>{copy(STATUS_LABEL[value].cn, STATUS_LABEL[value].en)}</option>)}
          </AppSelect>
        </div>
        {failure !== undefined ? <div className="create-project-error" role="alert"><Icon name="alert" extra="sm" />{hostErrorMessage(failure, copy("交付没有完成", "The delivery did not finish"))}</div> : null}
      </div>
      <div className="create-project-foot">
        <button type="button" className="btn outline" disabled={busy !== undefined} onClick={onClose}>{copy("取消", "Cancel")}</button>
        <button type="submit" className="btn solid primary" disabled={busy !== undefined || repositoryState !== "ready"}>
          {busy === "submit" ? <span className="spinner" aria-hidden="true" /> : <Icon name="issue" extra="sm" />}
          {busy === "submit" ? copy("正在写回…", "Reporting…") : copy("提交到 Multica", "Report to Multica")}
        </button>
      </div>
    </form>
  </div>, doc.body);
}
