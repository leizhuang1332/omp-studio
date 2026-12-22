import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { MulticaLinkWarning, MulticaProject, MulticaProjectLink, StudioClient, WorkspaceId } from "@omp-studio/client-contract";
import { useSurfaceDocument } from "../dock/SurfaceContext";
import { hostErrorMessage } from "../hostError";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import { getPreviewProjects } from "../preview/fixtures";
import { usePreviewMode } from "../preview/PreviewContext";
import { previewMulticaProjects, previewMulticaStatus, previewMulticaWorkspaces } from "../preview/multicaPreview";
import { SshSegmented } from "../workspaces/sshParts";
import { detectLinkResource, findDuplicateProject, linkProject, MulticaLinkError, openIssueCount, type GitHubLinkResource, type LinkMode, type LinkStep } from "./multicaLink";
import { multicaLinks } from "./multicaLinksStore";
import "./multicaLink.css";

type Tab = "create" | "existing";

/**
 * Link a local project to a Multica project, either by creating one or by
 * choosing one that exists. The remote and its branch are detected, never
 * typed. A same-named project turns the "create" tab into a one-click link.
 *
 * `client` is the local Host's, or null in preview mode, where everything is
 * read from fixtures and the confirm button stays disabled with the reason.
 */
export function MulticaLinkDialog({ client, workspaceId, root, onLinked, onClose }: {
  client: StudioClient | null;
  workspaceId: WorkspaceId;
  /** The local project folder; linked as its Multica `local_directory` resource. */
  root: string;
  onLinked?: ((link: MulticaProjectLink, warnings: readonly MulticaLinkWarning[] | undefined) => void) | undefined;
  onClose(): void;
}) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const copy = (cn: string, en: string) => zh ? cn : en;
  const { preview, marks } = usePreviewMode();
  const doc = useSurfaceDocument();
  const id = useId();
  const [tab, setTab] = useState<Tab>("create");
  const [title, setTitle] = useState("");
  const [pick, setPick] = useState<string>();
  const [attach, setAttach] = useState(true);
  const [loading, setLoading] = useState(true);
  const [loadFailure, setLoadFailure] = useState<unknown>();
  // The Host names the reason when it has one; `cliMissing` covers a status with no message.
  const [cliError, setCliError] = useState<string>();
  const [cliMissing, setCliMissing] = useState(false);
  const [phase, setPhase] = useState<LinkStep>();
  const [failure, setFailure] = useState<unknown>();
  const [workspaceName, setWorkspaceName] = useState("");
  const [multicaWorkspaceId, setMulticaWorkspaceId] = useState("");
  const [multicaWorkspaceName, setMulticaWorkspaceName] = useState("");
  const [projects, setProjects] = useState<readonly MulticaProject[]>([]);
  const [resource, setResource] = useState<GitHubLinkResource>();
  const formRef = useRef<HTMLFormElement>(null);
  const busy = phase !== undefined;

  useEffect(() => {
    let live = true;
    setLoading(true);
    setLoadFailure(undefined);
    setCliError(undefined);
    setCliMissing(false);
    void (async () => {
      try {
        if (preview || !client) {
          const project = getPreviewProjects(false).find(entry => entry.id === workspaceId);
          if (!live) return;
          setWorkspaceName(project?.name ?? String(workspaceId));
          setTitle(project?.name ?? "");
          setMulticaWorkspaceId(previewMulticaStatus.workspaceId ?? "");
          setMulticaWorkspaceName(previewMulticaWorkspaces[0]?.name ?? "");
          setProjects(previewMulticaProjects);
          setResource(project
            ? { type: "github_repo", url: `https://git.example/preview/${project.id}.git`, ...(project.branch ? { branchHint: project.branch } : {}) }
            : undefined);
          return;
        }
        const [status, projectPage, workspaces, local, remotes, repository] = await Promise.all([
          client.query("multica.status.get", {}),
          client.query("multica.projects.list", {}),
          client.query("multica.workspaces.list", {}),
          client.query("projects.list", {}),
          // A project that is not a git repository has no remotes; that is a state, not a failure.
          client.query("git.remotes.list", { workspaceId }).catch(() => undefined),
          client.query("git.repository.get", { workspaceId }).catch(() => undefined),
        ]);
        if (!live) return;
        const row = local.workspaces.find(entry => entry.workspaceId === workspaceId);
        setWorkspaceName(row?.name ?? String(workspaceId));
        setTitle(row?.name ?? "");
        if (!status.installed) {
          if (status.error) setCliError(status.error);
          else setCliMissing(true);
          return;
        }
        setMulticaWorkspaceId(status.workspaceId ?? "");
        setMulticaWorkspaceName(workspaces.workspaces.find(entry => entry.id === status.workspaceId)?.name ?? "");
        setProjects(projectPage.projects);
        setResource(detectLinkResource(remotes?.remotes, repository?.branch));
      } catch (cause) {
        if (live) setLoadFailure(cause);
      } finally {
        if (live) setLoading(false);
      }
    })();
    return () => { live = false; };
  }, [client, workspaceId, preview]);

  // Focus lands on the first field once the project is known, and on the form itself while a write is running.
  useLayoutEffect(() => {
    if (loading) return;
    formRef.current?.querySelector<HTMLElement>("input:enabled, button.ml-row:not(:disabled), button:not(:disabled)")?.focus({ preventScroll: true });
  }, [loading]);
  useLayoutEffect(() => { if (busy) formRef.current?.focus({ preventScroll: true }); }, [busy]);

  // Failures are kept as causes and named at render, so the message follows a language switch.
  const failed = (cause: unknown) => cause instanceof MulticaLinkError
    ? copy("Multica 没有返回项目。请到 Multica 页面确认是否已经建好，再决定要不要重试。", "Multica returned no project. Check the Multica page for it before retrying.")
    : hostErrorMessage(cause, copy("关联失败", "Could not link the project"));
  const cliProblem = cliError ?? (cliMissing ? copy("未安装 Multica CLI", "The Multica CLI is not installed") : undefined);

  const duplicate = tab === "create" && !loading ? findDuplicateProject(projects, title) : undefined;
  const blocked = loading || cliProblem !== undefined || loadFailure !== undefined;
  const canConfirm = !blocked && !busy && !preview && (tab === "create" ? title.trim() !== "" : pick !== undefined);

  const confirm = async () => {
    if (!canConfirm || !client) return;
    const project = projects.find(entry => entry.id === pick);
    if (tab === "existing" && !project) return;
    setFailure(undefined);
    try {
      const result = await linkProject({
        client,
        mode: tab,
        workspaceId,
        multicaWorkspaceId,
        title: title || workspaceName,
        attachRemote: attach,
        localPath: root,
        ...(project ? { project } : {}),
        ...(resource ? { resource } : {}),
        save: input => multicaLinks().save(input),
        onStep: setPhase,
      });
      onLinked?.(result.link, result.warnings);
      onClose();
    } catch (cause) {
      setFailure(cause);
      setPhase(undefined);
    }
  };

  const phaseLabel = phase === "creating" ? copy("正在新建项目…", "Creating the project…")
    : phase === "attaching" ? copy("正在挂载资源…", "Attaching resources…") : undefined;

  const localDirectoryField = <div className="ml-field">
    <span>{copy("本地目录（自动添加）", "Local directory (added automatically)")}</span>
    {root.trim() === ""
      ? <div className="ml-value">{copy("没有可用的本地项目目录。", "No local project folder is available.")}</div>
      : <div className="ml-resource"><code>{root.trim()}</code></div>}
  </div>;

  return createPortal(<div className="modal-backdrop create-project-backdrop" onMouseDown={busy ? undefined : onClose}>
    <form ref={formRef} tabIndex={-1} className="modal create-project-modal multica-link-dialog" role="dialog"
      aria-modal="true" aria-busy={busy} aria-labelledby={id + "-title"} aria-describedby={id + "-project"}
      onMouseDown={event => event.stopPropagation()}
      onSubmit={event => { event.preventDefault(); void confirm(); }}
      onKeyDown={event => {
        if (event.key === "Escape") {
          event.stopPropagation();
          if (!busy) onClose();
        }
        if (event.key !== "Tab") return;
        const controls = event.currentTarget.querySelectorAll<HTMLElement>("button:enabled, input:enabled");
        const first = controls[0];
        const last = controls[controls.length - 1];
        if (!first || (event.shiftKey ? doc.activeElement === first : doc.activeElement === last)) {
          event.preventDefault();
          (event.shiftKey ? last : first)?.focus();
        }
      }}>
      <div className="create-project-head">
        <div>
          <span className="create-project-kicker">MULTICA</span>
          <h2 id={id + "-title"}>{copy("关联 Multica 项目", "Link a Multica project")}</h2>
        </div>
        <button type="button" className="icon-btn" aria-label={copy("关闭", "Close")} disabled={busy} onClick={onClose}><Icon name="x" /></button>
      </div>
      <div className="create-project-body">
        <div id={id + "-project"} className="ml-project"><Icon name="folder" extra="sm" /><span className="ellipsis">{workspaceName || String(workspaceId)}</span></div>
        <SshSegmented<Tab> label={copy("关联方式", "Link method")} value={tab} disabled={busy || blocked} onChange={setTab}
          options={[{ value: "create", label: copy("新建", "Create") }, { value: "existing", label: copy("选已有", "Choose existing") }]} />

        {loading ? <div className="ml-note" role="status"><span className="spinner" aria-hidden="true" />{copy("正在读取项目信息…", "Reading the project…")}</div> : null}
        {cliProblem !== undefined ? <div className="create-project-error" role="alert"><Icon name="alert" extra="sm" />{cliProblem}</div> : null}
        {loadFailure !== undefined ? <div className="create-project-error" role="alert"><Icon name="alert" extra="sm" />{failed(loadFailure)}</div> : null}

        {!loading && !blocked && tab === "create" ? <>
          <label className="ml-field" htmlFor={id + "-name"}>
            <span>{copy("标题", "Title")}</span>
            <input id={id + "-name"} value={title} disabled={busy} autoComplete="off" spellCheck={false} maxLength={200}
              placeholder={copy("新项目在 Multica 里叫什么", "What the new project is called in Multica")}
              onChange={event => setTitle(event.target.value)} />
          </label>
          <div className="ml-field">
            <span>{copy("远端（自动检测）", "Remote (detected)")}</span>
            {resource
              ? <div className="ml-resource"><code>{resource.url}</code>
                  {resource.branchHint ? <small>{copy("默认分支 ", "Default branch ")}<b>{resource.branchHint}</b></small> : null}</div>
              : <div className="ml-value">{copy("没有检测到远端。项目照常新建，只是不挂仓库。", "No remote detected. The project is created without a repository.")}</div>}
          </div>
          {localDirectoryField}
          <div className="ml-field">
            <span>{copy("Multica 工作区", "Multica workspace")}</span>
            <div className="ml-value">{multicaWorkspaceName || multicaWorkspaceId || copy("未设置", "Not set")}</div>
          </div>
          {duplicate ? <div className="ml-duplicate" role="status">
            <span><Icon name="info" extra="sm" />{copy(
              `Multica 里已有同名项目「${duplicate.name}」，${openIssueCount(duplicate)} 个未完成。直接关联可以避免建重。`,
              `Multica already has a project named “${duplicate.name}” with ${openIssueCount(duplicate)} open issues. Linking it avoids a duplicate.`)}</span>
            <button type="button" className="btn small" disabled={busy} onClick={() => { setTab("existing"); setPick(duplicate.id); }}>{copy("关联已有", "Link existing")}</button>
          </div> : null}
        </> : null}

        {!loading && !blocked && tab === "existing" ? <>
          <div className="ml-field">
            <span>{copy("Multica 项目", "Multica project")}</span>
            <div className="ml-list" role="list" aria-label={copy("Multica 项目", "Multica project")}>
              {projects.length === 0 ? <div className="ml-empty">{copy("这个工作区还没有项目", "This workspace has no projects yet")}</div> : null}
              {projects.map(project => <button key={project.id} type="button" role="listitem" className="ml-row" aria-pressed={pick === project.id}
                disabled={busy} onClick={() => setPick(project.id)}>
                <span className="ellipsis">{project.name}</span>
                <small>{copy(`${openIssueCount(project)} 个未完成`, `${openIssueCount(project)} open`)}</small>
              </button>)}
            </div>
          </div>
          <label className="ml-check">
            <input type="checkbox" checked={attach} disabled={busy || !resource} onChange={event => setAttach(event.target.checked)} />
            {resource
              ? copy("把本项目的远端补挂到该项目（之前挂过则跳过）", "Also attach this project's remote to it (skipped when already attached)")
              : copy("本项目没有远端，无可补挂", "This project has no remote to attach")}
          </label>
          {localDirectoryField}
        </> : null}

        {failure !== undefined ? <div className="create-project-error" role="alert"><Icon name="alert" extra="sm" />{failed(failure)}</div> : null}
      </div>
      <div className="create-project-foot">
        {preview ? <span className="ml-preview-reason">{copy(marks ? "预览模式不能关联" : "当前不可用", marks ? "Linking is unavailable in preview" : "Unavailable")}</span> : null}
        <button type="button" className="btn outline" disabled={busy} onClick={onClose}>{copy("取消", "Cancel")}</button>
        <button type="submit" className="btn solid primary" disabled={!canConfirm}>
          {busy ? <span className="spinner" aria-hidden="true" /> : <Icon name="link" extra="sm" />}
          {phaseLabel ?? (tab === "create" ? copy("新建并关联", "Create and link") : copy("关联", "Link"))}
        </button>
      </div>
    </form>
  </div>, doc.body);
}
