import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { MulticaComment, MulticaIssueSummary, StudioClient } from "@omp-studio/client-contract";
import { ContentView } from "../content";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import {
  buildInlineBrief, buildReferenceBrief, DEFAULT_CLAIM_BRIEF_SECTIONS,
  type ClaimBriefMode, type ClaimBriefSection, type ClaimBriefSections,
} from "./multicaClaim";
import "./multicaLink.css";

const SECTION_LABEL: Readonly<Record<ClaimBriefSection, { readonly cn: string; readonly en: string }>> = {
  description: { cn: "任务描述", en: "Description" },
  comments: { cn: "评论串（含回复）", en: "Comment threads (with replies)" },
  attachments: { cn: "附件原件", en: "Original attachments" },
  prs: { cn: "关联 PR", en: "Linked pull requests" },
  runs: { cn: "历史运行", en: "Run history" },
  relations: { cn: "父子工单", en: "Parent and child issues" },
  properties: { cn: "自定义字段与元数据", en: "Custom properties and metadata" },
};
const TOGGLED_SECTIONS: readonly ClaimBriefSection[] = ["comments", "attachments", "prs", "runs", "relations", "properties"];

/**
 * Content of the dock focus window `multica-claim`: the dock layer owns the
 * titlebar, dragging, resizing, minimize/maximize/close, Escape and focus trap.
 *
 * Direct reference copies no issue text: the conversation reads the original
 * issue, threads, attachments, PRs and runs through the local Multica CLI.
 * Inline is the fallback for short tasks or a runtime without the CLI; it
 * clearly says what the panel could not load. No fixed requirements are added.
 */
export function MulticaClaimDialog({ client, issue, comments, issueUrl, projectName, actionLabel, authorName, onClose, onConfirm }: {
  /** The Host that owns the Multica CLI and the project link. */
  client: StudioClient;
  issue: MulticaIssueSummary;
  comments: readonly MulticaComment[];
  issueUrl?: string | undefined;
  projectName?: string | undefined;
  actionLabel: string;
  authorName: (id: string) => string;
  onClose(): void;
  onConfirm(brief: string): void;
}) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const copy = (cn: string, en: string) => zh ? cn : en;
  const titleId = useId();
  const form = useRef<HTMLFormElement>(null);
  const [mode, setMode] = useState<ClaimBriefMode>("reference");
  const [sections, setSections] = useState<ClaimBriefSections>({ ...DEFAULT_CLAIM_BRIEF_SECTIONS });
  const [note, setNote] = useState("");
  const [cliCommand, setCliCommand] = useState("multica");
  const [threadComments, setThreadComments] = useState<readonly MulticaComment[] | undefined>(undefined);
  const [threadsState, setThreadsState] = useState<"loading" | "ready" | "failed">("loading");
  // One capture time per opened window: the preview stays stable while the operator edits controls.
  const [capturedAt] = useState(() => new Date().toISOString());

  useEffect(() => {
    let live = true;
    void client.query("multica.settings.get", {}).then(settings => {
      const configured = settings.cliPath?.trim();
      if (live && configured !== undefined && configured !== "") setCliCommand(configured);
    }, () => undefined);
    // Read complete threads (roots and replies) for the inline fallback; the panel only loads root summaries.
    void client.query("multica.issues.comments.list", { issueId: issue.id, recent: 100, refresh: true }).then(page => {
      if (!live) return;
      setThreadComments(page.items.length === 0 && comments.length > 0 ? comments : page.items);
      setThreadsState("ready");
    }, () => { if (live) setThreadsState("failed"); });
    return () => { live = false; };
  }, [client, issue.id]);

  useLayoutEffect(() => {
    form.current?.querySelector<HTMLElement>(".ml-claim-mode")?.focus({ preventScroll: true });
  }, []);

  const brief = mode === "reference"
    ? buildReferenceBrief(issue, { zh, authorName, issueUrl, projectName, cliCommand, capturedAt, sections, note })
    : buildInlineBrief(issue, threadComments ?? comments, { zh, authorName, issueUrl, projectName, cliCommand, capturedAt, sections, note });
  const readingThreads = mode === "inline" && threadsState === "loading";

  const toggle = (key: ClaimBriefSection, checked: boolean) => {
    setSections(current => ({ ...current, [key]: checked }));
  };

  return <form ref={form} tabIndex={-1} className="multica-claim-dialog multica-claim-content" aria-labelledby={titleId}
    onSubmit={event => { event.preventDefault(); if (!readingThreads) onConfirm(brief); }}
    onKeyDown={event => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }}>
    <div className="create-project-head multica-claim-head">
      <span className="multica-claim-icon" aria-hidden="true"><Icon name="issue" /></span>
      <div className="multica-claim-title">
        <h2 id={titleId}>{copy(`认领 ${issue.identifier}`, `Claim ${issue.identifier}`)}</h2>
      </div>
    </div>

    <div className="create-project-body multica-claim-body">
      <div className="ml-claim-field">
        <span className="ml-claim-label">{copy("承载方式", "How the brief is carried")}</span>
        <div className="ml-claim-modes" role="group" aria-label={copy("承载方式", "How the brief is carried")}>
          <button type="button" className={`ml-claim-mode${mode === "reference" ? " active" : ""}`} aria-pressed={mode === "reference"}
            onClick={() => setMode("reference")}>{copy("直接引用 Multica", "Reference Multica")}</button>
          <button type="button" className={`ml-claim-mode${mode === "inline" ? " active" : ""}`} aria-pressed={mode === "inline"}
            onClick={() => setMode("inline")}>{copy("全文平铺", "Inline copy")}</button>
        </div>
        {mode === "inline" && (readingThreads || threadsState === "failed") ? <p className="ml-claim-hint">{readingThreads
          ? copy("正在读取全部评论串与回复…", "Reading all comment threads and replies…")
          : copy("评论线程没能完整读取；草稿只含已加载的根评论，下方列有只读 CLI 命令。", "Full threads could not be loaded; the draft holds the loaded roots and lists read-only CLI commands below.")}</p> : null}
      </div>

      {mode === "reference" ? <div className="ml-claim-field">
        <span className="ml-claim-label">{copy("读取项", "What to read")}</span>
        <label className="ml-claim-check" data-locked="true">
          <input type="checkbox" checked disabled />
          <span>{copy("工单、任务描述与字段（必读）", "Issue, description and fields (required)")}</span>
        </label>
        <div className="ml-claim-sections">
          {TOGGLED_SECTIONS.map(key => <label key={key} className="ml-claim-check">
            <input type="checkbox" checked={sections[key]} onChange={event => toggle(key, event.target.checked)} />
            <span>{copy(SECTION_LABEL[key].cn, SECTION_LABEL[key].en)}</span>
          </label>)}
        </div>
      </div> : null}

      <label className="ml-claim-field" htmlFor={titleId + "-note"}>
        <span className="ml-claim-label">{copy("项目补充提示（可选，仅本次）", "Project note (optional, this claim only)")}</span>
        <textarea id={titleId + "-note"} className="input ml-claim-note" rows={2} value={note} placeholder={copy("留空即可。只写本项目自己的补充口吻或验收格式；会标成「本地补充提示」，不属于 Multica 原文。", "Leave empty. Only add local tone or review format for this project; it is labelled a local note, not Multica text.")}
          onChange={event => setNote(event.target.value)} />
      </label>

      <div className="ml-claim-field">
        <span className="ml-claim-label">{copy(`草稿预览（约 ${brief.length} 字）`, `Draft preview (about ${brief.length} characters)`)}</span>
        <div className="ml-claim-preview" aria-label={copy("简报预览", "Brief preview")}>
          <ContentView preset="multica-content" text={brief} />
        </div>
      </div>
    </div>

    <div className="create-project-foot multica-claim-foot">
      <button type="button" className="btn outline" onClick={onClose}>{copy("取消", "Cancel")}</button>
      <button type="submit" className="btn primary" disabled={readingThreads}>
        {readingThreads ? <span className="spinner" aria-hidden="true" /> : <Icon name="issue" extra="sm" />}{actionLabel}
      </button>
    </div>
  </form>;
}
