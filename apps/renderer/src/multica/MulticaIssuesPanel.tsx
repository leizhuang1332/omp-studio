import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  MulticaAgent,
  MulticaComment,
  MulticaCommentPage,
  MulticaIssuePage,
  MulticaIssueSummary,
  MulticaMember,
  MulticaOperation,
  MulticaOperationResult,
  MulticaProject,
  MulticaRun,
  MulticaSettings,
  MulticaSquad,
  MulticaStatusReadModel,
  StudioClient,
} from "@omp-studio/client-contract";
import { AppSelect } from "../AppSelect";
import { Icon } from "../icons";
import { hostErrorMessage, waitReceipt } from "../hostError";
import { useI18n } from "../i18n";
import { usePreviewMode } from "../preview/PreviewContext";
import {
  previewMulticaAgents,
  previewMulticaComments,
  previewMulticaIssuePage,
  previewMulticaMembers,
  previewMulticaProjects,
  previewMulticaRuns,
  previewMulticaSettings,
  previewMulticaSquads,
  previewMulticaStatus,
  previewMulticaWorkspaces,
} from "../preview/multicaPreview";
import "./multicaIssues.css";

const STATUSES = ["backlog", "todo", "in_progress", "in_review", "blocked", "done", "cancelled"] as const;
const PRIORITIES = ["none", "low", "medium", "high", "urgent"] as const;

type StatusState = "loading" | "ready" | "error";

/** Host-owned issue workbench: reads through client.query, writes through multica.execute. */
export function MulticaIssuesPanel({ client, visible = true }: { client: StudioClient; visible?: boolean }) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const copy = useCallback((cn: string, en: string) => zh ? cn : en, [zh]);
  const { preview, marks } = usePreviewMode();
  const [status, setStatus] = useState<StatusState>("loading");
  const [error, setError] = useState("");
  const [statusModel, setStatusModel] = useState<MulticaStatusReadModel | undefined>(undefined);
  const [settings, setSettings] = useState<MulticaSettings | undefined>(undefined);
  const [workspaceId, setWorkspaceId] = useState<string | undefined>(undefined);
  const [workspaces, setWorkspaces] = useState<readonly import("@omp-studio/client-contract").MulticaWorkspace[]>([]);
  const [projects, setProjects] = useState<readonly MulticaProject[]>([]);
  const [agents, setAgents] = useState<readonly MulticaAgent[]>([]);
  const [squads, setSquads] = useState<readonly MulticaSquad[]>([]);
  const [members, setMembers] = useState<readonly MulticaMember[]>([]);

  const [projectId, setProjectId] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [search, setSearch] = useState("");
  const [issues, setIssues] = useState<MulticaIssuePage | undefined>(undefined);
  const [issuesLoading, setIssuesLoading] = useState(false);
  const [selectedId, setSelectedId] = useState<string | undefined>(undefined);
  const [issue, setIssue] = useState<MulticaIssueSummary | undefined>(undefined);
  const [comments, setComments] = useState<MulticaCommentPage | undefined>(undefined);
  const [runs, setRuns] = useState<readonly MulticaRun[]>([]);
  const [expandedThread, setExpandedThread] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [actionError, setActionError] = useState("");
  const [commentDraft, setCommentDraft] = useState("");
  const [metadataKey, setMetadataKey] = useState("");
  const [metadataValue, setMetadataValue] = useState("");
  const [creating, setCreating] = useState(false);
  const [draftTitle, setDraftTitle] = useState("");
  const [draftDescription, setDraftDescription] = useState("");
  const [draftPriority, setDraftPriority] = useState("none");
  const [draftAllowDuplicate, setDraftAllowDuplicate] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [cliPath, setCliPath] = useState("");
  const [appUrl, setAppUrl] = useState("");
  const generation = useRef(0);
  const detailGeneration = useRef(0);
  const loadOnce = useRef(false);
  const assigneesRequested = useRef(false);
  const assigneesToken = useRef(0);
  const prefetchedWorkspaces = useRef(new Set<string>());
  const [detailLoading, setDetailLoading] = useState(false);
  const [commentsLoading, setCommentsLoading] = useState(false);
  const [runsOpen, setRunsOpen] = useState(false);
  const [runsLoaded, setRunsLoaded] = useState(false);
  const [runsLoading, setRunsLoading] = useState(false);

  const applyPreview = useCallback(() => {
    setStatusModel(previewMulticaStatus);
    setSettings(previewMulticaSettings);
    setWorkspaces(previewMulticaWorkspaces);
    setWorkspaceId(previewMulticaWorkspaces[0]!.id);
    setProjects(previewMulticaProjects);
    setAgents(previewMulticaAgents);
    setSquads(previewMulticaSquads);
    setMembers(previewMulticaMembers);
    setIssues(previewMulticaIssuePage(projectId || undefined, search));
    setStatus("ready");
  }, [projectId, search]);

  const loadOverview = useCallback(async (refresh = false) => {
    setStatus("loading");
    if (!refresh) setStatusModel(undefined);
    setError("");
    try {
      const [nextStatus, nextSettings, workspaceList] = await Promise.all([
        client.query("multica.status.get", refresh ? { refresh: true } : {}),
        client.query("multica.settings.get", {}),
        client.query("multica.workspaces.list", {}),
      ]);
      const effective = nextSettings.workspaceId ?? nextStatus.workspaceId ?? workspaceList.workspaces[0]?.id;
      setStatusModel(nextStatus);
      setSettings(nextSettings);
      setWorkspaces(workspaceList.workspaces);
      setWorkspaceId(effective);
      setCliPath(nextSettings.cliPath ?? "");
      setAppUrl(nextSettings.appUrl ?? "");
      setStatus("ready");
      if (!nextStatus.installed) {
        setError(nextStatus.error ?? copy("未安装 Multica CLI", "The Multica CLI is not installed"));
      }
    } catch (cause) {
      setStatus("error");
      setError(hostErrorMessage(cause, copy("无法读取 Multica 状态", "Could not read the Multica status")));
    }
  }, [client, copy]);

  // Projects feed the filter dropdown only; assignees load lazily so the slow
  // `squad list` never delays the first issue list.
  const loadProjects = useCallback(async (workspace: string | undefined, refresh = false) => {
    if (!workspace) return;
    try {
      const projectPage = await client.query("multica.projects.list", { workspaceId: workspace, ...(refresh ? { refresh: true } : {}) });
      setProjects(projectPage.projects);
    } catch (cause) {
      setActionError(hostErrorMessage(cause, copy("项目列表读取失败", "Could not read projects")));
    }
  }, [client, copy]);

  const loadAssignees = useCallback(async () => {
    if (preview || assigneesRequested.current) return;
    assigneesRequested.current = true;
    const token = assigneesToken.current;
    const input = workspaceId === undefined ? {} : { workspaceId };
    try {
      const [agentPage, squadPage, memberPage] = await Promise.all([
        client.query("multica.agents.list", input),
        client.query("multica.squads.list", input),
        client.query("multica.members.list", input),
      ]);
      if (assigneesToken.current !== token) return;
      setAgents(agentPage.agents);
      setSquads(squadPage.squads);
      setMembers(memberPage.members);
    } catch (cause) {
      if (assigneesToken.current !== token) return;
      assigneesRequested.current = false;
      setActionError(hostErrorMessage(cause, copy("指派列表读取失败", "Could not read assignees")));
    }
  }, [client, copy, preview, workspaceId]);

  const loadIssues = useCallback(async (workspace: string | undefined, options: { refresh?: boolean } = {}) => {
    if (!workspace) return;
    const ticket = ++generation.current;
    setIssuesLoading(true);
    try {
      const page = await client.query("multica.issues.list", {
        workspaceId: workspace,
        ...(projectId === "" ? {} : { projectId }),
        ...(statusFilter === "" ? {} : { status: statusFilter }),
        ...(search.trim() === "" ? {} : { search: search.trim() }),
        limit: 50,
        ...(options.refresh === true ? { refresh: true } : {}),
      });
      if (generation.current === ticket) setIssues(page);
    } catch (cause) {
      if (generation.current === ticket) setActionError(hostErrorMessage(cause, copy("工单列表读取失败", "Could not read issues")));
    } finally {
      if (generation.current === ticket) setIssuesLoading(false);
    }
  }, [client, copy, projectId, search, statusFilter]);

  const loadComments = useCallback(async (issueId: string, threadId?: string, refresh = false) => {
    const ticket = detailGeneration.current;
    setCommentsLoading(true);
    try {
      const list = await client.query("multica.issues.comments.list", {
        issueId,
        ...(threadId === undefined ? {} : { threadId }),
        limit: 30,
        ...(refresh ? { refresh: true } : {}),
      });
      if (detailGeneration.current === ticket) setComments(list);
    } catch (cause) {
      if (detailGeneration.current === ticket) {
        setActionError(hostErrorMessage(cause, copy("评论读取失败", "Could not read comments")));
      }
    } finally {
      if (detailGeneration.current === ticket) setCommentsLoading(false);
    }
  }, [client, copy]);

  useEffect(() => {
    if (!visible) return;
    if (preview) { applyPreview(); loadOnce.current = false; return; }
    if (!loadOnce.current) {
      loadOnce.current = true;
      void loadOverview();
    }
  }, [visible, preview, applyPreview, loadOverview]);

  useEffect(() => {
    if (!visible || preview) return;
    if (status !== "ready") return;
    void loadProjects(workspaceId);
  }, [visible, preview, status, workspaceId, loadProjects]);

  const hasIssues = issues !== undefined;

  useEffect(() => {
    if (!visible) return;
    if (preview) { setIssues(previewMulticaIssuePage(projectId || undefined, search)); return; }
    if (status !== "ready") return;
    const timer = setTimeout(() => void loadIssues(workspaceId), 200);
    return () => clearTimeout(timer);
  }, [visible, preview, status, workspaceId, projectId, statusFilter, search, loadIssues]);

  // Prefetch assignees once the list is on screen, keeping squads/members off
  // the critical path.
  useEffect(() => {
    if (!visible || preview || status !== "ready" || !hasIssues) return;
    const timer = setTimeout(() => void loadAssignees(), 400);
    return () => clearTimeout(timer);
  }, [visible, preview, status, hasIssues, workspaceId, loadAssignees]);

  useEffect(() => {
    if (!visible || preview) return;
    if (issue?.assigneeId !== null && issue?.assigneeId !== undefined) void loadAssignees();
  }, [visible, preview, issue?.assigneeId, loadAssignees]);

  // Warm the cache for the other workspaces' default list once the current
  // list is on screen, so switching workspaces later hits the Host cache.
  useEffect(() => {
    if (!visible || preview || status !== "ready" || !hasIssues || workspaceId === undefined) return;
    const targets = workspaces.map(workspace => workspace.id)
      .filter(id => id !== workspaceId && !prefetchedWorkspaces.current.has(id));
    if (targets.length === 0) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void (async () => {
        for (const target of targets) {
          if (cancelled) return;
          prefetchedWorkspaces.current.add(target);
          try {
            await Promise.all([
              client.query("multica.projects.list", { workspaceId: target }),
              client.query("multica.issues.list", { workspaceId: target, limit: 50 }),
            ]);
          } catch {
            prefetchedWorkspaces.current.delete(target);
          }
        }
      })();
    }, 600);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [visible, preview, status, hasIssues, workspaceId, workspaces, client]);

  const openIssue = useCallback(async (issueId: string, options: { refresh?: boolean; skipComments?: boolean } = {}) => {
    const ticket = ++detailGeneration.current;
    setSelectedId(issueId);
    setExpandedThread(undefined);
    setNotice("");
    setActionError("");
    setRunsOpen(false);
    setRuns([]);
    setRunsLoaded(false);
    setRunsLoading(false);
    if (preview) {
      setIssue(previewMulticaIssuePage(undefined, "").items.find(candidate => candidate.id === issueId));
      setComments(previewMulticaComments);
      setRuns(previewMulticaRuns);
      setRunsLoaded(true);
      setDetailLoading(false);
      setCommentsLoading(false);
      return;
    }
    const refresh = options.refresh === true;
    setDetailLoading(true);
    if (options.skipComments === true) {
      setComments({ items: [] });
      setCommentsLoading(false);
    } else {
      if (!refresh) setComments(undefined);
      setCommentsLoading(true);
    }
    try {
      const detail = await client.query("multica.issues.get", { issueId, ...(refresh ? { refresh: true } : {}) });
      if (detailGeneration.current !== ticket) return;
      setIssue(detail.issue);
      setDetailLoading(false);
    } catch (cause) {
      if (detailGeneration.current !== ticket) return;
      setDetailLoading(false);
      setCommentsLoading(false);
      setActionError(hostErrorMessage(cause, copy("工单详情读取失败", "Could not read the issue")));
      return;
    }
    if (options.skipComments === true) return;
    await loadComments(issueId, undefined, refresh);
  }, [client, copy, preview, loadComments]);

  const execute = useCallback(async (operation: MulticaOperation): Promise<MulticaOperationResult | undefined> => {
    if (preview) {
      setActionError(copy("演示数据不能写入；关闭预览后可用", "Demo data is read-only; turn preview off to write"));
      return undefined;
    }
    setBusy(true);
    setActionError("");
    setNotice("");
    try {
      const handle = await client.command("multica.execute", operation);
      const result = await waitReceipt<MulticaOperationResult>(client, handle.requestId, 90_000);
      setNotice(result.message);
      if (result.issue !== undefined) setIssue(result.issue);
      if (operation.kind === "issue.create") {
        if (result.issue !== undefined) {
          detailGeneration.current += 1;
          const created = result.issue;
          setSelectedId(created.id);
          setExpandedThread(undefined);
          setComments({ items: [] });
          setCommentsLoading(false);
          setDetailLoading(false);
          setRuns([]);
          setRunsOpen(false);
          setRunsLoaded(false);
        }
        void loadIssues(workspaceId);
        setCreating(false);
        setDraftTitle("");
        setDraftDescription("");
        setDraftAllowDuplicate(false);
        return result;
      }
      if ("issueId" in operation) {
        if (operation.kind === "issue.comment.add") {
          await loadComments(operation.issueId, expandedThread, true);
        }
        void loadIssues(workspaceId);
      }
      return result;
    } catch (cause) {
      setActionError(hostErrorMessage(cause, copy("Multica 写入失败", "The Multica write failed")));
      return undefined;
    } finally {
      setBusy(false);
    }
  }, [client, copy, preview, workspaceId, loadIssues, expandedThread, loadComments]);

  const switchWorkspace = useCallback(async (next: string | undefined) => {
    if (preview || next === workspaceId) return;
    const previous = workspaceId;
    setWorkspaceId(next);
    setProjectId("");
    setStatusFilter("");
    setSearch("");
    detailGeneration.current += 1;
    setSelectedId(undefined);
    setIssue(undefined);
    setComments(undefined);
    setCommentsLoading(false);
    setDetailLoading(false);
    setExpandedThread(undefined);
    setRuns([]);
    setRunsOpen(false);
    setRunsLoaded(false);
    setRunsLoading(false);
    setActionError("");
    setNotice("");
    assigneesToken.current += 1;
    assigneesRequested.current = false;
    setBusy(true);
    try {
      const handle = await client.command("multica.settings.set", next === undefined ? {} : { workspaceId: next });
      const saved = await waitReceipt<MulticaSettings>(client, handle.requestId, 30_000);
      setSettings(saved);
    } catch (cause) {
      setWorkspaceId(previous);
      setActionError(hostErrorMessage(cause, copy("切换工作区失败", "Could not switch workspace")));
    } finally {
      setBusy(false);
    }
  }, [client, copy, preview, workspaceId]);

  const saveSettings = useCallback(async (patch: Partial<MulticaSettings>) => {
    if (preview) {
      setActionError(copy("演示数据不能写入；关闭预览后可用", "Demo data is read-only; turn preview off to write"));
      return;
    }
    setBusy(true);
    setActionError("");
    try {
      const handle = await client.command("multica.settings.set", patch);
      const saved = await waitReceipt<MulticaSettings>(client, handle.requestId, 30_000);
      const cliChanged = settings?.cliPath !== saved.cliPath;
      setSettings(saved);
      setNotice(copy("设置已保存", "Settings saved"));
      if (cliChanged) {
        // A new executable can change every resolved fact; drop reads and reload.
        assigneesToken.current += 1;
        assigneesRequested.current = false;
        void loadOverview(true);
        if (workspaceId !== undefined) {
          void loadProjects(workspaceId, true);
          void loadIssues(workspaceId, { refresh: true });
          void loadAssignees();
          if (selectedId !== undefined) void openIssue(selectedId, { refresh: true });
        }
      }
    } catch (cause) {
      setActionError(hostErrorMessage(cause, copy("设置保存失败", "Could not save settings")));
    } finally {
      setBusy(false);
    }
  }, [client, copy, preview, settings, workspaceId, selectedId, loadOverview, loadProjects, loadIssues, loadAssignees, openIssue]);

  const toggleRuns = useCallback(() => {
    if (issue === undefined) return;
    const next = !runsOpen;
    setRunsOpen(next);
    if (!next || runsLoaded) return;
    if (preview) {
      setRuns(previewMulticaRuns);
      setRunsLoaded(true);
      return;
    }
    const ticket = detailGeneration.current;
    setRunsLoading(true);
    void client.query("multica.issues.runs", { issueId: issue.id }).then(result => {
      if (detailGeneration.current !== ticket) return;
      setRuns(result.runs);
      setRunsLoaded(true);
    }, cause => {
      if (detailGeneration.current !== ticket) return;
      setActionError(hostErrorMessage(cause, copy("执行记录读取失败", "Could not read runs")));
    }).finally(() => {
      if (detailGeneration.current === ticket) setRunsLoading(false);
    });
  }, [issue, runsOpen, runsLoaded, preview, client, copy]);

  const refreshAll = useCallback(() => {
    if (preview) { applyPreview(); return; }
    void loadOverview(true);
    if (workspaceId !== undefined) {
      void loadProjects(workspaceId, true);
      void loadIssues(workspaceId, { refresh: true });
      assigneesToken.current += 1;
      assigneesRequested.current = false;
      void loadAssignees();
    }
    if (selectedId !== undefined) void openIssue(selectedId, { refresh: true });
  }, [preview, applyPreview, loadOverview, workspaceId, loadProjects, loadIssues, loadAssignees, selectedId, openIssue]);

  const assigneeOptions = useMemo(() => [
    ...members.map(member => ({ id: member.id, label: `${member.name} · ${copy("成员", "member")}`, group: copy("成员", "Members") })),
    ...agents.map(agent => ({ id: agent.id, label: `${agent.name} · ${copy("代理", "agent")}`, group: copy("代理", "Agents") })),
    ...squads.map(squad => ({ id: squad.id, label: `${squad.name} · ${copy("小队", "squad")}`, group: copy("小队", "Squads") })),
  ], [members, agents, squads, copy]);

  const assigneeName = (id: string | null): string => {
    if (id === null) return "";
    return assigneeOptions.find(option => option.id === id)?.label ?? id;
  };

  if (status === "loading" && statusModel === undefined) {
    return <State icon="refresh" title={copy("正在读取 Multica…", "Reading Multica…")} />;
  }
  if (status === "error") {
    return <State icon="alert" title={copy("无法读取 Multica", "Could not read Multica")} detail={error}
      action={{ label: copy("重试", "Retry"), run: () => void loadOverview() }} />;
  }
  if (statusModel !== undefined && !statusModel.installed) {
    return <State icon="alert" title={copy("未安装 Multica CLI", "The Multica CLI is not installed")}
      detail={statusModel.error ?? copy("安装 multica 或在下方设置中指定可执行文件路径。", "Install multica or set its executable path below.")} />;
  }

  const selectedComments = comments?.items ?? [];
  const threadActive = expandedThread !== undefined;
  const metadata = Object.entries(issue?.metadata ?? {});

  return <div className="multica-issues">
    <header className="mi-head">
      <span className="mi-title"><Icon name="issue" extra="sm" />{copy("Multica 工单", "Multica issues")}</span>
      <span className="mi-head-meta">{statusModel?.user?.name ?? statusModel?.version ?? ""}</span>
      {preview && marks ? <span className="mi-demo">{copy("演示", "Demo")}</span> : null}
      <button type="button" className="mi-icon" aria-label={copy("新建工单", "New issue")} data-tip={copy("新建工单", "New issue")}
        disabled={preview || busy} onClick={() => setCreating(value => !value)}><Icon name="plus" extra="sm" /></button>
      <button type="button" className="mi-icon" aria-label={copy("刷新", "Refresh")} data-tip={copy("刷新", "Refresh")}
        onClick={refreshAll}><Icon name="refresh" extra="sm" /></button>
      <button type="button" className="mi-icon" aria-label={copy("设置", "Settings")} data-tip={copy("设置", "Settings")}
        onClick={() => setShowSettings(value => !value)}><Icon name="settings" extra="sm" /></button>
    </header>

    {preview && marks ? <p className="mi-banner">{copy("演示数据只读；写入与刷新不会访问真实 Multica。", "Demo data is read-only; writes and refreshes never touch real Multica.")}</p> : null}
    {statusModel?.error !== undefined && statusModel.installed ? <p className="mi-banner mi-warn">{statusModel.error}</p> : null}
    {notice !== "" ? <p className="mi-banner mi-ok">{notice}</p> : null}
    {actionError !== "" ? <p className="mi-banner mi-error">{actionError}</p> : null}

    {showSettings ? <section className="mi-settings" aria-label={copy("Multica 设置", "Multica settings")}>
      <label>{copy("CLI 路径", "CLI path")}
        <input value={cliPath} placeholder={copy("留空使用 PATH 或 ~/.multica/bin", "Empty uses PATH or ~/.multica/bin")} onChange={event => setCliPath(event.target.value)} />
      </label>
      <label>{copy("Multica 地址", "Multica URL")}
        <input value={appUrl} placeholder="https://…" onChange={event => setAppUrl(event.target.value)} />
      </label>
      <label>{copy("工作区", "Workspace")}
        <AppSelect value={workspaceId ?? ""} disabled={busy || preview} onChange={event => {
          const next = event.target.value || undefined;
          if (next !== workspaceId) void switchWorkspace(next);
        }}>
          {workspaces.map(workspace => <option key={workspace.id} value={workspace.id}>{workspace.name}</option>)}
        </AppSelect>
      </label>
      <div className="mi-settings-actions">
        <button type="button" className="btn small" disabled={busy || preview}
          onClick={() => void saveSettings({
            ...(cliPath.trim() === "" ? {} : { cliPath: cliPath.trim() }),
            ...(appUrl.trim() === "" ? {} : { appUrl: appUrl.trim() }),
            ...(workspaceId === undefined ? {} : { workspaceId }),
          })}>{copy("保存设置", "Save settings")}</button>
        <span className="mi-hint">{copy("认领与自动认领设置在认领 worker 落地后开放。", "Claim settings arrive with the claim worker.")}</span>
      </div>
    </section> : null}

    {creating ? <section className="mi-create" aria-label={copy("新建工单", "New issue")}>
      <input className="mi-input" value={draftTitle} placeholder={copy("标题", "Title")} onChange={event => setDraftTitle(event.target.value)} autoFocus />
      <textarea className="mi-input" value={draftDescription} placeholder={copy("描述（可选）", "Description (optional)")} rows={4} onChange={event => setDraftDescription(event.target.value)} />
      <div className="mi-create-row">
        <AppSelect value={projectId} onChange={event => setProjectId(event.target.value)}>
          <option value="">{copy("不归属项目", "No project")}</option>
          {projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
        </AppSelect>
        <AppSelect value={draftPriority} onChange={event => setDraftPriority(event.target.value)}>
          {PRIORITIES.map(value => <option key={value} value={value}>{priorityLabel(value, zh)}</option>)}
        </AppSelect>
        <label className="mi-check">
          <input type="checkbox" checked={draftAllowDuplicate} onChange={event => setDraftAllowDuplicate(event.target.checked)} />
          {copy("允许重复", "Allow duplicate")}
        </label>
        <button type="button" className="btn small" disabled={busy || preview || draftTitle.trim() === ""}
          onClick={() => void execute({
            kind: "issue.create",
            title: draftTitle.trim(),
            ...(draftDescription.trim() === "" ? {} : { description: draftDescription }),
            ...(projectId === "" ? {} : { projectId }),
            ...(draftPriority === "none" ? {} : { priority: draftPriority }),
            ...(draftAllowDuplicate ? { allowDuplicate: true } : {}),
          }).then(result => { if (result !== undefined) setDraftAllowDuplicate(false); })}>{copy("创建", "Create")}</button>
        <button type="button" className="btn small outline" onClick={() => setCreating(false)}>{copy("取消", "Cancel")}</button>
      </div>
    </section> : null}

    <div className="mi-body">
      <section className="mi-list" aria-label={copy("工单列表", "Issue list")}>
        <div className="mi-filters">
          <input className="mi-input" value={search} placeholder={copy("搜索工单…", "Search issues…")} onChange={event => setSearch(event.target.value)} />
          <AppSelect value={projectId} onChange={event => setProjectId(event.target.value)}>
            <option value="">{copy("全部项目", "All projects")}</option>
            {projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
          </AppSelect>
          <AppSelect value={statusFilter} onChange={event => setStatusFilter(event.target.value)}>
            <option value="">{copy("全部状态", "All statuses")}</option>
            {STATUSES.map(value => <option key={value} value={value}>{statusLabel(value, zh)}</option>)}
          </AppSelect>
        </div>
        {issuesLoading && issues !== undefined ? <p className="mi-hint">{copy("正在更新…", "Updating…")}</p> : null}
        {issues === undefined ? <p className="mi-hint">{copy("正在读取工单…", "Reading issues…")}</p>
          : issues.items.length === 0 ? <p className="mi-empty">{search === "" && projectId === "" && statusFilter === "" ? copy("这个工作区还没有工单。", "This workspace has no issues yet.") : copy("没有匹配的工单。", "No issues match the filters.")}</p>
          : <ul className="mi-rows">{issues.items.map(item => <li key={item.id}>
            <button type="button" className={`mi-row${item.id === selectedId ? " is-active" : ""}`} onClick={() => void openIssue(item.id)}>
              <span className="mi-row-top"><span className="mi-identifier">{item.identifier}</span><StatusChip value={item.status} zh={zh} /></span>
              <span className="mi-row-title">{item.title}</span>
              <span className="mi-row-meta">{item.assigneeId === null ? copy("未指派", "Unassigned") : assigneeName(item.assigneeId)} · {item.updatedAt.slice(0, 10)}</span>
            </button>
          </li>)}</ul>}
        {issues !== undefined && issues.total > issues.items.length ? <p className="mi-hint">{copy(`仅显示前 ${issues.items.length} 条，共 ${issues.total} 条。`, `Showing ${issues.items.length} of ${issues.total}.`)}</p> : null}
      </section>

      <section className="mi-detail" aria-label={copy("工单详情", "Issue detail")}>
        {issue === undefined ? <p className="mi-empty">{detailLoading ? copy("正在读取工单详情…", "Reading issue detail…") : copy("从左侧选择一个工单。", "Choose an issue on the left.")}</p> : <>
          <div className="mi-detail-head">
            <span className="mi-identifier">{issue.identifier}</span>
            <StatusChip value={issue.status} zh={zh} />
            {detailLoading ? <span className="mi-hint">{copy("正在更新…", "Updating…")}</span> : null}
            <span className="mi-spacer" />
            <button type="button" className="mi-icon" aria-label={copy("刷新详情", "Refresh detail")} data-tip={copy("刷新详情", "Refresh detail")} onClick={() => void openIssue(issue.id, { refresh: true })}><Icon name="refresh" extra="sm" /></button>
          </div>
          <h2 className="mi-detail-title">{issue.title}</h2>
          <div className="mi-props">
            <label>{copy("状态", "Status")}
              <AppSelect value={issue.status} disabled={preview || busy} onChange={event => {
                if (event.target.value === issue.status) return;
                void execute({ kind: "issue.status", issueId: issue.id, status: event.target.value, noStart: true });
              }}>
                {[...new Set([...STATUSES, issue.status])].map(value => <option key={value} value={value}>{statusLabel(value, zh)}</option>)}
              </AppSelect>
            </label>
            <label>{copy("指派", "Assignee")}
              <AppSelect value={issue.assigneeId ?? ""} disabled={preview || busy} onChange={event => {
                const value = event.target.value;
                void execute(value === "" ? { kind: "issue.assign", issueId: issue.id, unassign: true, noStart: true }
                  : { kind: "issue.assign", issueId: issue.id, assigneeId: value, noStart: true });
              }}>
                <option value="">{copy("未指派", "Unassigned")}</option>
                {assigneeOptions.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
                {issue.assigneeId !== null && !assigneeOptions.some(option => option.id === issue.assigneeId)
                  ? <option value={issue.assigneeId}>{assigneeName(issue.assigneeId)}</option> : null}
              </AppSelect>
            </label>
            <span className="mi-prop-static"><span>{copy("优先级", "Priority")}</span><strong>{priorityLabel(issue.priority, zh)}</strong></span>
            <span className="mi-prop-static"><span>{copy("更新于", "Updated")}</span><strong>{issue.updatedAt.replace("T", " ").slice(0, 16)}</strong></span>
          </div>

          <section className="mi-section" aria-label={copy("描述", "Description")}>
            <h3>{copy("描述", "Description")}</h3>
            {issue.description === null || issue.description === "" ? <p className="mi-empty">{copy("没有描述。", "No description.")}</p>
              : <pre className="mi-description">{issue.description}</pre>}
          </section>

          <section className="mi-section" aria-label={copy("元数据", "Metadata")}>
            <h3>{copy("元数据", "Metadata")}</h3>
            {metadata.length === 0 ? <p className="mi-empty">{copy("没有元数据。", "No metadata.")}</p>
              : <ul className="mi-metadata">{metadata.map(([key, value]) => <li key={key}>
                <code>{key}</code>
                <span>{formatMetadata(value)}</span>
                <button type="button" className="mi-icon mi-danger" aria-label={copy("删除", "Delete")} data-tip={copy("删除", "Delete")}
                  disabled={preview || busy} onClick={() => void execute({ kind: "issue.metadata.delete", issueId: issue.id, key })}><Icon name="trash" extra="sm" /></button>
              </li>)}</ul>}
            <div className="mi-inline">
              <input className="mi-input" value={metadataKey} placeholder={copy("键", "Key")} onChange={event => setMetadataKey(event.target.value)} />
              <input className="mi-input" value={metadataValue} placeholder={copy("值", "Value")} onChange={event => setMetadataValue(event.target.value)} />
              <button type="button" className="btn small outline" disabled={preview || busy || metadataKey.trim() === ""}
                onClick={() => { void execute({ kind: "issue.metadata.set", issueId: issue.id, key: metadataKey.trim(), value: metadataValue }); setMetadataKey(""); setMetadataValue(""); }}>{copy("写入", "Set")}</button>
            </div>
          </section>

          <section className="mi-section" aria-label={copy("评论", "Comments")}>
            <div className="mi-section-head">
              <h3>{threadActive ? copy("评论线程", "Comment thread") : copy("评论", "Comments")}</h3>
              {threadActive ? <button type="button" className="btn small outline" onClick={() => {
                setExpandedThread(undefined);
                if (preview) setComments(previewMulticaComments);
                else void loadComments(issue.id);
              }}>{copy("返回列表", "Back to list")}</button> : null}
            </div>
            {commentsLoading ? <p className="mi-empty">{copy("正在读取评论…", "Reading comments…")}</p>
              : selectedComments.length === 0 ? <p className="mi-empty">{copy("还没有评论。", "No comments yet.")}</p>
              : <ul className="mi-comments">{selectedComments.map(comment => <li key={comment.id} className={`mi-comment${comment.parentId === null ? "" : " is-reply"}`}>
                <div className="mi-comment-head">
                  <strong>{comment.authorId === statusModel?.user?.id ? statusModel.user.name : comment.authorId}</strong>
                  <span>{comment.createdAt.replace("T", " ").slice(0, 16)}</span>
                </div>
                <pre className="mi-comment-body">{comment.body}</pre>
                {!threadActive && comment.replyCount > 0 ? <button type="button" className="mi-link" onClick={() => {
                  setExpandedThread(comment.id);
                  if (preview) setComments(previewMulticaComments);
                  else void loadComments(issue.id, comment.id);
                }}>{copy(`展开 ${comment.replyCount} 条回复`, `Open ${comment.replyCount} replies`)}</button> : null}
              </li>)}</ul>}
            <div className="mi-comment-form">
              <textarea className="mi-input" rows={3} value={commentDraft} placeholder={copy("写评论…", "Write a comment…")}
                disabled={preview || busy} onChange={event => setCommentDraft(event.target.value)} />
              <button type="button" className="btn small" disabled={preview || busy || commentDraft.trim() === ""}
                onClick={() => { void execute({ kind: "issue.comment.add", issueId: issue.id, body: commentDraft }).then(result => { if (result !== undefined) setCommentDraft(""); }); }}>
                {copy("发送评论", "Send comment")}
              </button>
            </div>
          </section>

          <section className="mi-section" aria-label={copy("执行记录", "Runs")}>
            <div className="mi-section-head">
              <h3>{copy("执行记录", "Runs")}</h3>
              <button type="button" className="mi-link" aria-expanded={runsOpen} onClick={toggleRuns}>
                {runsOpen ? copy("收起", "Hide") : copy("查看执行记录", "Show runs")}
              </button>
            </div>
            {runsOpen ? (runsLoading ? <p className="mi-empty">{copy("正在读取执行记录…", "Reading runs…")}</p>
              : runs.length === 0 ? <p className="mi-empty">{copy("没有执行记录。", "No runs.")}</p>
              : <ul className="mi-runs">{runs.slice(0, 5).map(run => <li key={run.id}>
                <span className={`mi-run-status mi-run-${run.status}`}>{run.status}</span>
                <span>{run.createdAt.replace("T", " ").slice(0, 16)}</span>
                <span className="mi-run-output">{run.error ?? run.output ?? ""}</span>
              </li>)}</ul>) : null}
          </section>
        </>}
      </section>
    </div>
  </div>;
}

function State({ icon, title, detail, action }: { icon: "alert" | "refresh"; title: string; detail?: string | undefined; action?: { label: string; run: () => void } | undefined }) {
  return <section className="multica mi-state" role="status">
    <span className="mi-state-icon"><Icon name={icon} /></span>
    <strong>{title}</strong>
    {detail !== undefined && detail !== "" ? <p>{detail}</p> : null}
    {action !== undefined ? <button type="button" className="btn small outline" onClick={action.run}>{action.label}</button> : null}
  </section>;
}

function StatusChip({ value, zh }: { value: string; zh: boolean }) {
  return <span className={`mi-status mi-status-${value.replace(/[^a-z_]/gu, "-")}`}>{statusLabel(value, zh)}</span>;
}

function statusLabel(value: string, zh: boolean): string {
  const labels: Record<string, readonly [string, string]> = {
    backlog: ["待排期", "Backlog"],
    todo: ["待办", "Todo"],
    in_progress: ["进行中", "In progress"],
    in_review: ["待评审", "In review"],
    blocked: ["受阻", "Blocked"],
    done: ["已完成", "Done"],
    cancelled: ["已取消", "Cancelled"],
  };
  const label = labels[value];
  return label === undefined ? value : zh ? label[0] : label[1];
}

function priorityLabel(value: string, zh: boolean): string {
  const labels: Record<string, readonly [string, string]> = {
    none: ["无", "None"], low: ["低", "Low"], medium: ["中", "Medium"], high: ["高", "High"], urgent: ["紧急", "Urgent"],
  };
  const label = labels[value];
  return label === undefined ? value : zh ? label[0] : label[1];
}

function formatMetadata(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}
