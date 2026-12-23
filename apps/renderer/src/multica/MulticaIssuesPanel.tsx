import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type {
  MulticaAgent,
  MulticaComment,
  MulticaCommentPage,
  MulticaIssuePage,
  MulticaIssueSummary,
  MulticaLabel,
  MulticaMember,
  MulticaOperation,
  MulticaOperationResult,
  MulticaProject,
  MulticaPullRequest,
  MulticaRun,
  MulticaRunMessage,
  MulticaRuntimeInfo,
  MulticaSquad,
  MulticaStatusReadModel,
  MulticaSubscriber,
  StudioClient,
} from "@omp-studio/client-contract";
import { AppSelect } from "../AppSelect";
import { useExecutionTarget } from "../workspaces/ExecutionTargets";
import { Icon } from "../icons";
import { hostErrorMessage, waitReceipt } from "../hostError";
import { useI18n } from "../i18n";
import { usePreviewMode } from "../preview/PreviewContext";
import {
  previewMulticaAgents,
  previewMulticaComments,
  previewMulticaIssueLabels,
  previewMulticaIssuePage,
  previewMulticaLabels,
  previewMulticaMembers,
  previewMulticaProjects,
  previewMulticaPullRequests,
  previewMulticaRunMessages,
  previewMulticaRuns,
  previewMulticaSquads,
  previewMulticaStatus,
  previewMulticaSubscribers,
  previewMulticaWorkspaces,
} from "../preview/multicaPreview";
import { CollapsibleMarkdown } from "./CollapsibleMarkdown";
import { isDocWorthy, MulticaDocCard } from "./MulticaDocCard";
import { MulticaCommentComposer } from "./MulticaCommentComposer";
import { requestMulticaIssue, requestMulticaLink } from "./multicaNavigation";
import { mentionsStartRun } from "./mentionToken";
import { projectLinkOf, useMulticaLinks } from "./multicaLinksStore";
import { MulticaClaimBar } from "./MulticaClaimBar";
import { activeRunsOf, duration, isRunActive, timestamp } from "./multicaRunActivity";
import { MulticaRunElapsed } from "./MulticaRunElapsed";
import { groupRunSteps, messageSummary, RECENT_STEPS, stepBadge, stepDetail, stepTone, toolSummary, type RunStep } from "./multicaRunSteps";
import { openExternalUrl } from "./multicaExternalUrl";
import "./multicaIssues.css";

const STATUSES = ["backlog", "todo", "in_progress", "in_review", "blocked", "done", "cancelled"] as const;
const PRIORITIES = ["none", "low", "medium", "high", "urgent"] as const;
const ASSIGN_START_KEY = "omp.multica.assignStart";
/** How often an issue with an active run is re-read: just past the Host's 20s read cache, so each read reaches the CLI once. */
const RUN_POLL_MS = 25_000;
/** After a write asks for a run, the daemon takes a moment to start it: look this often, this many times. */
const RUN_PICKUP_MS = 3_000;
const RUN_PICKUP_ATTEMPTS = 5;
/** A status read that never settles must not leave the workbench on its loading state. */
const OVERVIEW_TIMEOUT_MS = 30_000;
/** Statuses that close the issue while an agent may still be working on it. */
const CLOSING_STATUSES: ReadonlySet<string> = new Set(["done", "cancelled", "backlog"]);

type StatusState = "loading" | "ready" | "error";

/**
 * The workbench's current local project, as far as this panel needs to know it.
 * The panel reads it from the execution target on its own; the prop only names another one.
 */
export interface MulticaPanelProject {
  readonly workspaceId: string;
  readonly name: string;
  readonly root?: string | undefined;
  readonly unavailable?: boolean | undefined;
}

/** The filter value that means "whatever the current project's link points at". No project id can contain it. */
const FOLLOW_PROJECT = "\u0000follow";
type ActivityItem =
  | { readonly kind: "created"; readonly id: string; readonly at: string }
  | { readonly kind: "comment"; readonly id: string; readonly at: string; readonly comment: MulticaComment };

/** Group a flat preview comment list into root → replies, preserving reply order. */
function groupThreadReplies(items: readonly MulticaComment[]): Record<string, readonly MulticaComment[]> {
  const byId = new Map(items.map(comment => [comment.id, comment] as const));
  const roots = new Map<string, MulticaComment[]>();
  for (const comment of items) {
    if (comment.parentId === null) continue;
    let rootId = comment.parentId;
    const seen = new Set<string>();
    while (!seen.has(rootId)) {
      seen.add(rootId);
      const parent = byId.get(rootId);
      if (parent === undefined || parent.parentId === null) break;
      rootId = parent.parentId;
    }
    const list = roots.get(rootId);
    if (list === undefined) roots.set(rootId, [comment]);
    else list.push(comment);
  }
  return Object.fromEntries(roots);
}

/**
 * Host-owned issue workbench: reads through client.query, writes through multica.execute.
 * Given the workbench's current `project`, the list follows that project's Multica link.
 */
export function MulticaIssuesPanel({ client, visible = true, project: namedProject }: {
  client: StudioClient;
  visible?: boolean;
  project?: MulticaPanelProject | undefined;
}) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const copy = useCallback((cn: string, en: string) => zh ? cn : en, [zh]);
  const { preview, marks } = usePreviewMode();
  const [status, setStatus] = useState<StatusState>("loading");
  const [error, setError] = useState("");
  const [statusModel, setStatusModel] = useState<MulticaStatusReadModel | undefined>(undefined);
  const [workspaceId, setWorkspaceId] = useState<string | undefined>(undefined);
  const [workspaces, setWorkspaces] = useState<readonly import("@omp-studio/client-contract").MulticaWorkspace[]>([]);
  const [projects, setProjects] = useState<readonly MulticaProject[]>([]);
  const [agents, setAgents] = useState<readonly MulticaAgent[]>([]);
  const [squads, setSquads] = useState<readonly MulticaSquad[]>([]);
  const [members, setMembers] = useState<readonly MulticaMember[]>([]);
  const [runtimes, setRuntimes] = useState<readonly MulticaRuntimeInfo[]>([]);
  const [labelsCatalog, setLabelsCatalog] = useState<readonly MulticaLabel[]>([]);

  // The project filter follows the current project's Multica link until the
  // user picks a project themselves; switching project follows again.
  const [manualProject, setManualProject] = useState<string | undefined>(undefined);
  const links = useMulticaLinks();
  // The dock hands this panel nothing but a client, so the current project is read from the execution target.
  const target = useExecutionTarget();
  const derivedProject = useMemo<MulticaPanelProject | undefined>(() => {
    if (preview || target.id !== null) return undefined;
    const catalog = target.targetCatalogs?.get(null);
    const row = catalog?.workspaces.find(entry => entry.active)
      ?? (catalog?.activeWorkspaceId === undefined ? undefined : catalog.workspaces.find(entry => entry.workspaceId === catalog.activeWorkspaceId));
    if (!row) return undefined;
    return {
      workspaceId: String(row.workspaceId), name: row.name,
      ...(row.root === undefined ? {} : { root: row.root }),
      ...(row.unavailable === true ? { unavailable: true } : {}),
    };
  }, [preview, target.id, target.targetCatalogs]);
  const project = namedProject ?? derivedProject;
  const link = projectLinkOf(links, project?.workspaceId);
  // The list only ever shows one Multica workspace, so a link into another one cannot be followed here.
  const followable = link !== undefined && (workspaceId === undefined || link.multicaWorkspaceId === workspaceId);
  const projectId = manualProject ?? (followable ? link.projectId : "");
  /** The scope the list and detail both belong to: changing it drops the open issue. */
  const scopeKey = `${workspaceId ?? ""}|${projectId}`;
  useEffect(() => { setManualProject(undefined); }, [project?.workspaceId]);
  const [statusFilter, setStatusFilter] = useState("");
  const [search, setSearch] = useState("");
  const [issues, setIssues] = useState<MulticaIssuePage | undefined>(undefined);
  const [issuesLoading, setIssuesLoading] = useState(false);
  const [selectedId, setSelectedId] = useState<string | undefined>(undefined);
  const [issue, setIssue] = useState<MulticaIssueSummary | undefined>(undefined);
  const [comments, setComments] = useState<MulticaCommentPage | undefined>(undefined);
  const [runs, setRuns] = useState<readonly MulticaRun[]>([]);
  const [, setRunsLoading] = useState(false);
  const [issueLabels, setIssueLabels] = useState<readonly MulticaLabel[] | undefined>(undefined);
  const [subscribers, setSubscribers] = useState<readonly MulticaSubscriber[] | undefined>(undefined);
  const [pullRequests, setPullRequests] = useState<readonly MulticaPullRequest[] | undefined>(undefined);
  const [parentIssue, setParentIssue] = useState<MulticaIssueSummary | undefined>(undefined);
  const [threadReplies, setThreadReplies] = useState<Readonly<Record<string, readonly MulticaComment[]>>>({});
  const [collapsedThreads, setCollapsedThreads] = useState<ReadonlySet<string>>(() => new Set());
  const [runMessages, setRunMessages] = useState<Readonly<Record<string, readonly MulticaRunMessage[]>>>({});
  const [runMessagesLoading, setRunMessagesLoading] = useState<string | undefined>(undefined);
  const [expandedRunId, setExpandedRunId] = useState<string | undefined>(undefined);
  /** Runs whose field grid the user folded, by run id. */
  const [collapsedRunDetails, setCollapsedRunDetails] = useState<ReadonlySet<string>>(() => new Set());
  const [messagesOpenId, setMessagesOpenId] = useState<string | undefined>(undefined);
  /** The step whose detail is open, as `<runId>:<stepId>`. */
  const [openStepKey, setOpenStepKey] = useState<string | undefined>(undefined);
  /** The run whose earlier steps the user asked to see in full. */
  const [stepsExpanded, setStepsExpanded] = useState<{ readonly runId: string; readonly open: boolean } | undefined>(undefined);
  const [showResolved, setShowResolved] = useState(false);
  const [activityCollapsed, setActivityCollapsed] = useState(false);
  const [detailStuck, setDetailStuck] = useState(false);
  const [commentRefreshing, setCommentRefreshing] = useState<ReadonlySet<string>>(() => new Set());
  const [commentRefreshErrors, setCommentRefreshErrors] = useState<Readonly<Record<string, string>>>({});
  const [moreOpen, setMoreOpen] = useState(false);
  const [railCollapsed, setRailCollapsed] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [commentToast, setCommentToast] = useState<{ readonly targetId: string | null; readonly message: string; readonly seq: number } | undefined>(undefined);
  const [actionError, setActionError] = useState("");
  const [metadataKey, setMetadataKey] = useState("");
  const [metadataValue, setMetadataValue] = useState("");
  const [creating, setCreating] = useState(false);
  const [draftTitle, setDraftTitle] = useState("");
  const [draftDescription, setDraftDescription] = useState("");
  const [draftPriority, setDraftPriority] = useState("none");
  const [draftAllowDuplicate, setDraftAllowDuplicate] = useState(false);
  const [startOnAssign, setStartOnAssign] = useState(() => {
    try { return localStorage.getItem(ASSIGN_START_KEY) === "1"; } catch { return false; }
  });
  const generation = useRef(0);
  const detailGeneration = useRef(0);
  const optimisticCommentSeq = useRef(0);
  const commentToastSeq = useRef(0);
  const pendingOptimisticComments = useRef(new Map<string, { readonly rootId: string | null; readonly comment: MulticaComment }>());
  const commentRefreshTokens = useRef(new Map<string, number>());
  const nextCommentRefresh = useRef(0);
  const refreshRunSeq = useRef(0);
  const loadOnce = useRef(false);
  const assigneesRequested = useRef(false);
  const assigneesToken = useRef(0);
  const projectsToken = useRef(0);
  const prefetchedWorkspaces = useRef(new Set<string>());
  const [detailLoading, setDetailLoading] = useState(false);
  const [commentsLoading, setCommentsLoading] = useState(false);
  const [runsStale, setRunsStale] = useState(false);
  /** The closing status the user picked while an agent run is active, waiting for a confirmation. */
  const [statusConfirm, setStatusConfirm] = useState<string | undefined>(undefined);
  const [pageHidden, setPageHidden] = useState(() => document.hidden);
  const pollBusy = useRef(false);
  // Set when the page or the panel comes back into view, so the next poll reads at once.
  const resumePoll = useRef(false);
  const shownBefore = useRef(false);
  const pickupToken = useRef(0);
  // A run that can still do work: it drives the detail-head chip, the strip above the activity feed and the polling.
  const hasActiveRuns = runs.some(isRunActive);
  const issueId = issue?.id;

  /** Drop the selected issue and everything read for it; in-flight reads stop writing state. */
  const clearDetail = useCallback(() => {
    detailGeneration.current += 1;
    setSelectedId(undefined);
    setIssue(undefined);
    setCommentToast(undefined);
    setComments(undefined);
    setCommentsLoading(false);
    setDetailLoading(false);
    setThreadReplies({});
    pendingOptimisticComments.current.clear();
    setCollapsedThreads(new Set());
    setRuns([]);
    setRunsStale(false);
    setRunsLoading(false);
    setIssueLabels(undefined);
    setSubscribers(undefined);
    setPullRequests(undefined);
    setParentIssue(undefined);
    setRunMessages({});
    setRunMessagesLoading(undefined);
    setExpandedRunId(undefined);
    setCollapsedRunDetails(new Set());
    setMessagesOpenId(undefined);
    setOpenStepKey(undefined);
    setStepsExpanded(undefined);
    setShowResolved(false);
    setActivityCollapsed(false);
    commentRefreshTokens.current.clear();
    setCommentRefreshing(new Set());
    setCommentRefreshErrors({});
    setMoreOpen(false);
    setRailCollapsed(true);
    setDetailStuck(false);
    setStatusConfirm(undefined);
  }, []);

  // A project/workspace/link change invalidates both the list and the open issue.
  // Layout effect: the detail is gone before the new scope paints.
  useLayoutEffect(() => {
    generation.current += 1;
    if (preview) {
      setIssues(previewMulticaIssuePage(projectId || undefined, search));
    } else {
      setIssues(undefined);
      setIssuesLoading(false);
    }
    clearDetail();
  }, [scopeKey, preview, clearDetail]);
  const openMessages = messagesOpenId === undefined ? undefined : runMessages[messagesOpenId];
  const openSteps = useMemo(() => openMessages === undefined ? [] : groupRunSteps(openMessages), [openMessages]);

  const applyPreview = useCallback(() => {
    setStatusModel(previewMulticaStatus);
    setWorkspaces(previewMulticaWorkspaces);
    setWorkspaceId(previewMulticaWorkspaces[0]!.id);
    setProjects(previewMulticaProjects);
    setAgents(previewMulticaAgents);
    setSquads(previewMulticaSquads);
    setMembers(previewMulticaMembers);
    setRuntimes([]);
    setLabelsCatalog(previewMulticaLabels);
    setIssues(previewMulticaIssuePage(projectId || undefined, search));
    setStatus("ready");
  }, [projectId, search]);

  const loadOverview = useCallback(async (refresh = false) => {
    setStatus("loading");
    if (!refresh) setStatusModel(undefined);
    setError("");
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const [nextStatus, nextSettings, workspaceList] = await Promise.race([
        Promise.all([
          client.query("multica.status.get", refresh ? { refresh: true } : {}),
          client.query("multica.settings.get", {}),
          client.query("multica.workspaces.list", {}),
        ]),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(copy("读取 Multica 状态超时", "Reading the Multica status timed out"))), OVERVIEW_TIMEOUT_MS);
        }),
      ]);
      const effective = nextSettings.workspaceId ?? nextStatus.workspaceId ?? workspaceList.workspaces[0]?.id;
      setStatusModel(nextStatus);
      setWorkspaces(workspaceList.workspaces);
      setWorkspaceId(effective);
      setStatus("ready");
      if (!nextStatus.installed) {
        setError(nextStatus.error ?? copy("未安装 Multica CLI", "The Multica CLI is not installed"));
      }
    } catch (cause) {
      setStatus("error");
      setError(hostErrorMessage(cause, copy("无法读取 Multica 状态", "Could not read the Multica status")));
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }, [client, copy]);

  // Projects feed the filter dropdown only; assignees load lazily so the slow
  // `squad list` never delays the first issue list.
  const loadProjects = useCallback(async (workspace: string | undefined, refresh = false) => {
    if (!workspace) return;
    const token = ++projectsToken.current;
    try {
      const projectPage = await client.query("multica.projects.list", { workspaceId: workspace, ...(refresh ? { refresh: true } : {}) });
      if (projectsToken.current !== token) return;
      setProjects(projectPage.projects.filter(project => project.workspaceId === workspace));
    } catch (cause) {
      if (projectsToken.current !== token) return;
      setActionError(hostErrorMessage(cause, copy("项目列表读取失败", "Could not read projects")));
    }
  }, [client, copy]);

  const loadAssignees = useCallback(async () => {
    if (preview || assigneesRequested.current) return;
    assigneesRequested.current = true;
    const token = assigneesToken.current;
    const input = workspaceId === undefined ? {} : { workspaceId };
    try {
      const [agentPage, squadPage, memberPage, runtimePage, labelPage] = await Promise.all([
        client.query("multica.agents.list", input),
        client.query("multica.squads.list", input),
        client.query("multica.members.list", input),
        client.query("multica.runtimes.list", input),
        client.query("multica.labels.list", input),
      ]);
      if (assigneesToken.current !== token) return;
      setAgents(agentPage.agents);
      setSquads(squadPage.squads);
      setMembers(memberPage.members);
      setRuntimes(runtimePage.runtimes);
      setLabelsCatalog(labelPage.labels);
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

  const loadComments = useCallback(async (issueId: string, _threadId?: string, refresh = false) => {
    const ticket = detailGeneration.current;
    setCommentsLoading(true);
    try {
      const list = await client.query("multica.issues.comments.list", {
        issueId,
        limit: 30,
        ...(refresh ? { refresh: true } : {}),
      });
      const roots = list.items.filter(comment => comment.parentId === null);
      const loaded = await Promise.allSettled(roots
        .filter(root => root.replyCount > 0)
        .map(async root => {
          const thread = await client.query("multica.issues.comments.list", {
            issueId,
            threadId: root.id,
            limit: 30,
            ...(refresh ? { refresh: true } : {}),
          });
          return [root.id, thread.items.filter(comment => comment.id !== root.id)] as const;
        }));
      if (detailGeneration.current !== ticket) return;
      let threadError: unknown;
      const replies: Record<string, readonly MulticaComment[]> = {};
      for (const result of loaded) {
        if (result.status === "fulfilled") replies[result.value[0]] = result.value[1];
        else if (threadError === undefined) threadError = result.reason;
      }
      setComments(list);
      setThreadReplies(replies);
      if (threadError !== undefined) setActionError(hostErrorMessage(threadError, copy("评论线程读取失败", "Could not read the thread")));
    } catch (cause) {
      if (detailGeneration.current === ticket) {
        setActionError(hostErrorMessage(cause, copy("评论读取失败", "Could not read comments")));
      }
    } finally {
      if (detailGeneration.current === ticket) setCommentsLoading(false);
    }
  }, [client, copy]);

  const addOptimisticComment = useCallback((operation: Extract<MulticaOperation, { kind: "issue.comment.add" }>): string => {
    const id = `optimistic-${++optimisticCommentSeq.current}`;
    const now = new Date().toISOString();
    const comment: MulticaComment = {
      id,
      parentId: operation.parentId ?? null,
      authorId: statusModel?.user?.id ?? "",
      authorType: "member",
      body: operation.body,
      sourceTaskId: null,
      createdAt: now,
      updatedAt: now,
      replyCount: 0,
      type: "comment",
      resolved: false,
      resolvedAt: null,
      resolvedById: null,
      resolvedByType: null,
      reactions: [],
    };
    const rootId = operation.parentId ?? null;
    pendingOptimisticComments.current.set(id, { rootId, comment });
    if (rootId === null) {
      setComments(previous => previous === undefined ? previous : { ...previous, items: [...previous.items, comment] });
    } else {
      setThreadReplies(previous => ({ ...previous, [rootId]: [...(previous[rootId] ?? []), comment] }));
      setComments(previous => previous === undefined ? previous : {
        ...previous,
        items: previous.items.map(item => item.id === rootId ? { ...item, replyCount: item.replyCount + 1 } : item),
      });
    }
    return id;
  }, [statusModel]);

  const removeOptimisticComment = useCallback((id: string, parentId: string | undefined) => {
    pendingOptimisticComments.current.delete(id);
    if (parentId === undefined) {
      setComments(previous => previous === undefined ? previous : { ...previous, items: previous.items.filter(item => item.id !== id) });
      return;
    }
    setThreadReplies(previous => {
      const replies = previous[parentId];
      if (replies === undefined) return previous;
      return { ...previous, [parentId]: replies.filter(item => item.id !== id) };
    });
    setComments(previous => previous === undefined ? previous : {
      ...previous,
      items: previous.items.map(item => item.id === parentId ? { ...item, replyCount: Math.max(0, item.replyCount - 1) } : item),
    });
  }, []);

  /** Swap an optimistic comment's temp id for the id Multica returned; no reread needed. */
  const adoptOptimisticComment = useCallback((optimisticId: string, commentId: string) => {
    const entry = pendingOptimisticComments.current.get(optimisticId);
    pendingOptimisticComments.current.delete(optimisticId);
    if (entry === undefined || optimisticId === commentId) return;
    const swap = (item: MulticaComment) => item.id === optimisticId ? { ...item, id: commentId } : item;
    if (entry.rootId === null) {
      setComments(previous => previous === undefined ? previous : {
        ...previous,
        items: previous.items.map(swap),
      });
    } else {
      setThreadReplies(previous => {
        const replies = previous[entry.rootId!];
        return replies === undefined ? previous : { ...previous, [entry.rootId!]: replies.map(swap) };
      });
    }
  }, []);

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

  const loadExtras = useCallback(async (current: MulticaIssueSummary, refresh: boolean, ticket: number) => {
    const options = refresh ? { refresh: true } : {};
    setRunsLoading(true);
    const [runsResult, labelsResult, subscribersResult, pullRequestsResult, parentResult] = await Promise.allSettled([
      client.query("multica.issues.runs", { issueId: current.id, ...options }),
      client.query("multica.issues.labels.list", { issueId: current.id, ...options }),
      client.query("multica.issues.subscribers.list", { issueId: current.id, ...options }),
      client.query("multica.issues.pullRequests.list", { issueId: current.id, ...options }),
      current.parentIssueId === null ? Promise.resolve(undefined) : client.query("multica.issues.get", { issueId: current.parentIssueId }),
    ]);
    if (detailGeneration.current !== ticket) return;
    setRunsLoading(false);
    if (runsResult.status === "fulfilled") setRuns(runsResult.value.runs);
    else setActionError(hostErrorMessage(runsResult.reason, copy("执行记录读取失败", "Could not read runs")));
    if (labelsResult.status === "fulfilled") setIssueLabels(labelsResult.value.labels);
    else setActionError(hostErrorMessage(labelsResult.reason, copy("标签读取失败", "Could not read labels")));
    if (subscribersResult.status === "fulfilled") setSubscribers(subscribersResult.value.subscribers);
    else setActionError(hostErrorMessage(subscribersResult.reason, copy("订阅者读取失败", "Could not read subscribers")));
    if (pullRequestsResult.status === "fulfilled") setPullRequests(pullRequestsResult.value.pullRequests);
    else setActionError(hostErrorMessage(pullRequestsResult.reason, copy("关联 PR 读取失败", "Could not read linked pull requests")));
    if (parentResult.status === "fulfilled") setParentIssue(parentResult.value?.issue);
    else setActionError(hostErrorMessage(parentResult.reason, copy("父工单读取失败", "Could not read the parent issue")));
  }, [client, copy]);

  const openIssue = useCallback(async (issueId: string, options: { refresh?: boolean; skipComments?: boolean } = {}) => {
    const ticket = ++detailGeneration.current;
    setSelectedId(issueId);
    setNotice("");
    setCommentToast(undefined);
    setActionError("");
    setRuns([]);
    setRunsStale(false);
    setStatusConfirm(undefined);
    setIssueLabels(undefined);
    setSubscribers(undefined);
    setPullRequests(undefined);
    setParentIssue(undefined);
    setThreadReplies({});
    pendingOptimisticComments.current.clear();
    setCollapsedThreads(new Set());
    setRunMessages({});
    setRunMessagesLoading(undefined);
    setExpandedRunId(undefined);
    setCollapsedRunDetails(new Set());
    setMessagesOpenId(undefined);
    setOpenStepKey(undefined);
    setStepsExpanded(undefined);
    setShowResolved(false);
    setActivityCollapsed(false);
    commentRefreshTokens.current.clear();
    setCommentRefreshing(new Set());
    setCommentRefreshErrors({});
    setMoreOpen(false);
    setRailCollapsed(true);
    if (preview) {
      const found = previewMulticaIssuePage(undefined, "").items.find(candidate => candidate.id === issueId);
      setIssue(found);
      setComments(previewMulticaComments);
      setThreadReplies(groupThreadReplies(previewMulticaComments.items));
      setRuns(previewMulticaRuns.filter(run => run.issueId === issueId || found === undefined));
      setRunsLoading(false);
      setIssueLabels(previewMulticaIssueLabels);
      setSubscribers(previewMulticaSubscribers);
      setPullRequests(previewMulticaPullRequests);
      setParentIssue(found?.parentIssueId === null || found?.parentIssueId === undefined
        ? undefined
        : previewMulticaIssuePage(undefined, "").items.find(candidate => candidate.id === found.parentIssueId));
      setLabelsCatalog(previewMulticaLabels);
      setRunMessages(Object.fromEntries(previewMulticaRuns.map(run => [run.id, previewMulticaRunMessages])));
      if (options.refresh !== true) setDetailStuck(false);
      setDetailLoading(false);
      setCommentsLoading(false);
      return;
    }
    const refresh = options.refresh === true;
    if (!refresh) setDetailStuck(false);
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
      void loadExtras(detail.issue, refresh, ticket);
    } catch (cause) {
      if (detailGeneration.current !== ticket) return;
      setDetailLoading(false);
      setCommentsLoading(false);
      setRunsLoading(false);
      setActionError(hostErrorMessage(cause, copy("工单详情读取失败", "Could not read the issue")));
      return;
    }
    if (options.skipComments === true) return;
    await loadComments(issueId, undefined, refresh);
  }, [client, copy, preview, loadComments, loadExtras]);

  const toggleThread = useCallback((rootId: string) => {
    setCollapsedThreads(previous => {
      const next = new Set(previous);
      if (next.has(rootId)) next.delete(rootId);
      else next.add(rootId);
      return next;
    });
  }, []);

  const toggleRun = useCallback((run: MulticaRun) => {
    setExpandedRunId(current => current === run.id ? undefined : run.id);
  }, []);

  const toggleRunDetails = useCallback((runId: string) => {
    setCollapsedRunDetails(previous => {
      const next = new Set(previous);
      if (next.has(runId)) next.delete(runId); else next.add(runId);
      return next;
    });
  }, []);

  const toggleRunMessages = useCallback(async (run: MulticaRun) => {
    if (issue === undefined) return;
    if (messagesOpenId === run.id) {
      setMessagesOpenId(undefined);
      return;
    }
    setMessagesOpenId(run.id);
    setOpenStepKey(undefined);
    setStepsExpanded(undefined);
    setActionError("");
    if (runMessages[run.id] !== undefined) return;
    if (preview) {
      setRunMessages(previous => ({ ...previous, [run.id]: previewMulticaRunMessages }));
      return;
    }
    const ticket = detailGeneration.current;
    setRunMessagesLoading(run.id);
    try {
      const list = await client.query("multica.issues.runMessages.list", { issueId: issue.id, taskId: run.id });
      if (detailGeneration.current !== ticket) return;
      setRunMessages(previous => ({ ...previous, [run.id]: list.messages }));
    } catch (cause) {
      if (detailGeneration.current === ticket) setActionError(hostErrorMessage(cause, copy("运行消息读取失败", "Could not read run messages")));
    } finally {
      if (detailGeneration.current === ticket) setRunMessagesLoading(undefined);
    }
  }, [client, copy, issue, messagesOpenId, preview, runMessages]);

  const refreshComment = useCallback(async (rootId: string, commentId: string, isRoot: boolean) => {
    if (issue === undefined || preview || busy) return;
    const detailTicket = detailGeneration.current;
    const refreshTicket = ++nextCommentRefresh.current;
    const runsTicket = ++refreshRunSeq.current;
    const issueId = issue.id;
    commentRefreshTokens.current.set(commentId, refreshTicket);
    setCommentRefreshing(previous => {
      const next = new Set(previous);
      next.add(commentId);
      return next;
    });
    setCommentRefreshErrors(previous => {
      if (!(commentId in previous)) return previous;
      const next = { ...previous };
      delete next[commentId];
      return next;
    });
    try {
      const [rootPage, threadPage, runPage] = await Promise.all([
        isRoot
          ? client.query("multica.issues.comments.list", { issueId, limit: 30, refresh: true })
          : Promise.resolve<MulticaCommentPage | undefined>(undefined),
        client.query("multica.issues.comments.list", { issueId, threadId: rootId, limit: 30, refresh: true }),
        client.query("multica.issues.runs", { issueId, refresh: true }),
      ]);
      if (detailGeneration.current !== detailTicket || commentRefreshTokens.current.get(commentId) !== refreshTicket) return;
      const threadRoot = threadPage.items.find(item => item.id === rootId) ?? threadPage.items.find(item => item.parentId === null);
      const replies = threadPage.items.filter(item => item.id !== (threadRoot?.id ?? rootId));
      const root = rootPage?.items.find(item => item.id === rootId) ?? threadRoot;
      setThreadReplies(previous => ({ ...previous, [rootId]: replies }));
      if (isRoot && root !== undefined) {
        setComments(previous => {
          if (previous === undefined) return previous;
          let changed = false;
          const items = previous.items.map(item => {
            if (item.id !== root.id) return item;
            changed = true;
            return root;
          });
          return changed ? { ...previous, items } : previous;
        });
      }
      if (runsTicket === refreshRunSeq.current) setRuns(runPage.runs);
      const targetComment = isRoot ? root : replies.find(reply => reply.id === commentId);
      const openRunId = messagesOpenId;
      if (openRunId !== undefined && ((targetComment?.sourceTaskId ?? null) === openRunId
        || runPage.runs.some(run => run.id === openRunId && run.triggerCommentId === commentId))) {
        try {
          const messagePage = await client.query("multica.issues.runMessages.list", { issueId, taskId: openRunId, refresh: true });
          if (detailGeneration.current !== detailTicket || commentRefreshTokens.current.get(commentId) !== refreshTicket) return;
          setRunMessages(previous => ({ ...previous, [openRunId]: messagePage.messages }));
        } catch (cause) {
          if (detailGeneration.current === detailTicket && commentRefreshTokens.current.get(commentId) === refreshTicket) {
            setCommentRefreshErrors(previous => ({
              ...previous,
              [commentId]: hostErrorMessage(cause, copy("运行消息刷新失败", "Could not refresh run messages")),
            }));
          }
        }
      }
    } catch (cause) {
      if (detailGeneration.current === detailTicket && commentRefreshTokens.current.get(commentId) === refreshTicket) {
        setCommentRefreshErrors(previous => ({
          ...previous,
          [commentId]: hostErrorMessage(cause, isRoot
            ? copy("评论刷新失败", "Could not refresh comment")
            : copy("回复刷新失败", "Could not refresh reply")),
        }));
      }
    } finally {
      if (commentRefreshTokens.current.get(commentId) === refreshTicket) {
        commentRefreshTokens.current.delete(commentId);
        setCommentRefreshing(previous => {
          if (!previous.has(commentId)) return previous;
          const next = new Set(previous);
          next.delete(commentId);
          return next;
        });
      }
    }
  }, [busy, client, copy, issue, messagesOpenId, preview]);

  const ensureMentionCatalogs = useCallback((): Promise<void> | undefined => {
    if (preview || assigneesRequested.current) return undefined;
    return loadAssignees();
  }, [loadAssignees, preview]);

  // Back in view, after the tab or the panel was away: the status on screen may be minutes old.
  useEffect(() => {
    const sync = () => {
      if (!document.hidden) resumePoll.current = true;
      setPageHidden(document.hidden);
    };
    document.addEventListener("visibilitychange", sync);
    return () => document.removeEventListener("visibilitychange", sync);
  }, []);
  useEffect(() => {
    if (shownBefore.current && visible) resumePoll.current = true;
    shownBefore.current = true;
  }, [visible]);

  /**
   * After a write asks Multica to start a run, watch for the daemon to pick it
   * up: the run appears a few seconds later, and until it does the panel would
   * still say nothing is running.
   */
  const awaitRunPickup = useCallback(async (target: string) => {
    const ticket = detailGeneration.current;
    const token = ++pickupToken.current;
    for (let attempt = 0; attempt < RUN_PICKUP_ATTEMPTS; attempt += 1) {
      await new Promise(resolve => window.setTimeout(resolve, RUN_PICKUP_MS));
      if (detailGeneration.current !== ticket || pickupToken.current !== token) return;
      try {
        const page = await client.query("multica.issues.runs", { issueId: target, refresh: true });
        if (detailGeneration.current !== ticket || pickupToken.current !== token) return;
        setRuns(page.runs);
        setRunsStale(false);
        if (page.runs.some(isRunActive)) return;
      } catch {
        return; // The write went through; the run shows up on the next refresh.
      }
    }
  }, [client]);

  /**
   * A run just ended. Its agent usually posts its result and sets the status on
   * the way out, so the comments and the issue are reread in the same pass.
   * Expanded threads, the open run card and reply drafts are left as they are.
   */
  const settleRun = useCallback(async (target: string) => {
    const ticket = detailGeneration.current;
    await Promise.allSettled([
      loadComments(target, undefined, true),
      client.query("multica.issues.get", { issueId: target, refresh: true })
        .then(detail => { if (detailGeneration.current === ticket) setIssue(detail.issue); })
        .catch(cause => {
          if (detailGeneration.current === ticket) setActionError(hostErrorMessage(cause, copy("工单详情读取失败", "Could not read the issue")));
        }),
    ]);
  }, [client, copy, loadComments]);

  // While a run is active, keep its state current. The read goes through the
  // Host's 20s cache (no `refresh`), so several windows watching one issue share
  // one CLI call per interval. It stops with the run, a hidden page or a hidden panel.
  useEffect(() => {
    if (preview || !visible || pageHidden || issueId === undefined || !hasActiveRuns) return;
    const ticket = detailGeneration.current;
    let probed = false;
    // One forced read that only refreshes the runs: a retry shows up, and polling then follows on its own.
    const probe = async () => {
      if (detailGeneration.current !== ticket) return;
      try {
        const page = await client.query("multica.issues.runs", { issueId, refresh: true });
        if (detailGeneration.current === ticket) setRuns(page.runs);
      } catch { /* nothing was promised */ }
    };
    const read = async () => {
      if (pollBusy.current || detailGeneration.current !== ticket) return;
      pollBusy.current = true;
      try {
        const page = await client.query("multica.issues.runs", { issueId });
        if (detailGeneration.current !== ticket) return;
        setRunsStale(false);
        setRuns(page.runs);
        if (page.runs.some(isRunActive)) return;
        await settleRun(issueId);
        // A failed attempt is often retried within seconds: look once more before going quiet.
        if (probed) return;
        probed = true;
        window.setTimeout(() => void probe(), RUN_POLL_MS);
      } catch {
        // The last read stands; the strip says so instead of going quiet about a run that may be over.
        if (detailGeneration.current === ticket) setRunsStale(true);
      } finally {
        pollBusy.current = false;
      }
    };
    if (resumePoll.current) {
      resumePoll.current = false;
      void read();
    }
    const timer = window.setInterval(() => void read(), RUN_POLL_MS);
    return () => window.clearInterval(timer);
  }, [client, hasActiveRuns, issueId, pageHidden, preview, settleRun, visible]);

  // Whatever this panel started stops writing state once the panel is gone.
  useEffect(() => () => { detailGeneration.current += 1; pickupToken.current += 1; }, []);

  useEffect(() => {
    if (commentToast === undefined) return;
    const timer = window.setTimeout(() => {
      setCommentToast(current => current?.seq === commentToast.seq ? undefined : current);
    }, 2800);
    return () => window.clearTimeout(timer);
  }, [commentToast]);

  const execute = useCallback(async (operation: MulticaOperation): Promise<MulticaOperationResult | undefined> => {
    if (preview) {
      setActionError(copy("演示数据不能写入；关闭预览后可用", "Demo data is read-only; turn preview off to write"));
      return undefined;
    }
    const locksPanel = operation.kind !== "issue.comment.add";
    if (locksPanel) setBusy(true);
    setActionError("");
    setNotice("");
    const optimistic = operation.kind === "issue.comment.add"
      ? { id: addOptimisticComment(operation), parentId: operation.parentId }
      : undefined;
    try {
      const handle = await client.command("multica.execute", operation);
      const result = await waitReceipt<MulticaOperationResult>(client, handle.requestId, 90_000);
      if (operation.kind === "issue.comment.add") {
        if (optimistic !== undefined) {
          if (result.commentId !== undefined) adoptOptimisticComment(optimistic.id, result.commentId);
          else pendingOptimisticComments.current.delete(optimistic.id);
        }
        setCommentToast({ targetId: operation.parentId ?? null, message: result.message, seq: ++commentToastSeq.current });
      } else {
        setNotice(result.message);
      }
      if (result.issue !== undefined) setIssue(result.issue);
      if (operation.kind === "issue.create") {
        if (result.issue !== undefined) {
          detailGeneration.current += 1;
          const created = result.issue;
          setSelectedId(created.id);
          setComments({ items: [] });
          setCommentsLoading(false);
          setDetailLoading(false);
          setRuns([]);
          setRunsStale(false);
          setIssueLabels(undefined);
          setSubscribers(undefined);
          setPullRequests(undefined);
          setParentIssue(undefined);
          setThreadReplies({});
          pendingOptimisticComments.current.clear();
          setCollapsedThreads(new Set());
          setRunMessages({});
          setExpandedRunId(undefined);
          setCollapsedRunDetails(new Set());
          setMessagesOpenId(undefined);
          setOpenStepKey(undefined);
          setStepsExpanded(undefined);
          commentRefreshTokens.current.clear();
          setCommentRefreshing(new Set());
          setCommentRefreshErrors({});
        }
        void loadIssues(workspaceId);
        setCreating(false);
        setDraftTitle("");
        setDraftDescription("");
        setDraftAllowDuplicate(false);
        return result;
      }
      if ("issueId" in operation) {
        // The write may have asked for a run: watch for it instead of waiting for a manual refresh.
        if (operation.kind === "issue.assign" ? operation.noStart === false
          : operation.kind === "issue.comment.add" && mentionsStartRun(operation.body, operation.suppressAgentIds ?? [])) {
          void awaitRunPickup(operation.issueId);
        }
        // A new comment stands in optimistically until the next read; no CLI reread here.
        if (operation.kind === "issue.label.add" || operation.kind === "issue.label.remove") {
          const labels = await client.query("multica.issues.labels.list", { issueId: operation.issueId });
          setIssueLabels(labels.labels);
        }
        if (operation.kind === "issue.subscriber.add" || operation.kind === "issue.subscriber.remove") {
          const list = await client.query("multica.issues.subscribers.list", { issueId: operation.issueId });
          setSubscribers(list.subscribers);
        }
        // A comment does not change any list field; refreshing the list here only adds latency and flashes "updating".
        if (operation.kind !== "issue.comment.add") void loadIssues(workspaceId);
      }
      return result;
    } catch (cause) {
      if (optimistic !== undefined) removeOptimisticComment(optimistic.id, optimistic.parentId);
      setActionError(hostErrorMessage(cause, copy("Multica 写入失败", "The Multica write failed")));
      return undefined;
    } finally {
      if (locksPanel) setBusy(false);
    }
  }, [client, copy, preview, workspaceId, loadIssues, addOptimisticComment, adoptOptimisticComment, removeOptimisticComment, awaitRunPickup]);

  const switchWorkspace = useCallback(async (next: string | undefined) => {
    if (preview || next === workspaceId) return;
    const previous = workspaceId;
    setWorkspaceId(next);
    setProjects([]);
    setIssues(undefined);
    setIssuesLoading(true);
    setAgents([]);
    setSquads([]);
    setMembers([]);
    setRuntimes([]);
    setLabelsCatalog([]);
    projectsToken.current += 1;
    setManualProject(undefined);
    setStatusFilter("");
    setSearch("");
    clearDetail();
    setActionError("");
    setNotice("");
    assigneesToken.current += 1;
    assigneesRequested.current = false;
    setBusy(true);
    try {
      const handle = await client.command("multica.settings.set", next === undefined ? {} : { workspaceId: next });
      await waitReceipt(client, handle.requestId, 30_000);
    } catch (cause) {
      setWorkspaceId(previous);
      setActionError(hostErrorMessage(cause, copy("切换工作区失败", "Could not switch workspace")));
    } finally {
      setBusy(false);
    }
  }, [client, copy, preview, workspaceId, clearDetail]);

  const linkedName = link === undefined ? "" : projects.find(project => project.id === link.projectId)?.name ?? "";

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
    // Multica stores a person's user UUID on issue.assignee_id, not the
    // per-workspace membership record id.
    ...members.map(member => ({ id: member.userId ?? member.id, kind: "member" as const, label: `${member.name} · ${copy("成员", "member")}`, group: copy("成员", "Members") })),
    ...agents.map(agent => ({ id: agent.id, kind: "agent" as const, label: `${agent.name} · ${copy("代理", "agent")}`, group: copy("代理", "Agents") })),
    ...squads.map(squad => ({ id: squad.id, kind: "squad" as const, label: `${squad.name} · ${copy("小队", "squad")}`, group: copy("小队", "Squads") })),
  ], [members, agents, squads, copy]);

  const resolveName = useCallback((id: string | null, type?: string | null): string => {
    if (id === null || id === "") return "";
    if (type === "agent") return agents.find(agent => agent.id === id)?.name ?? id;
    if (type === "squad") return squads.find(squad => squad.id === id)?.name ?? id;
    const member = members.find(entry => (entry.userId ?? entry.id) === id || entry.id === id);
    if (member !== undefined) return member.name;
    if (statusModel?.user?.id === id) return statusModel.user.name;
    return assigneeOptions.find(option => option.id === id)?.label ?? id;
  }, [agents, squads, members, statusModel, assigneeOptions]);

  const submitReply = useCallback(async (targetId: string, body: string, suppressAgentIds: readonly string[]): Promise<boolean> => {
    if (issue === undefined) return false;
    const result = await execute({
      kind: "issue.comment.add",
      issueId: issue.id,
      body,
      parentId: targetId,
      ...(suppressAgentIds.length === 0 ? {} : { suppressAgentIds }),
    });
    return result !== undefined;
  }, [execute, issue]);

  const suppressSupported = statusModel?.capabilities?.suppressAgentRun === true;

  const assigneeName = (id: string | null): string => {
    if (id === null) return "";
    return resolveName(id, issue?.assigneeType) || id;
  };

  if (status === "loading" && statusModel === undefined) {
    return <State icon="refresh" title={copy("正在读取 Multica…", "Reading Multica…")} />;
  }
  if (status === "error") {
    return <State icon="alert" title={copy("无法读取 Multica", "Could not read Multica")} detail={error}
      action={{ label: copy("重试", "Retry"), run: () => void loadOverview(true) }} />;
  }
  if (statusModel !== undefined && !statusModel.installed) {
    return <State icon="alert" title={copy("未安装 Multica CLI", "The Multica CLI is not installed")}
      detail={statusModel.error ?? copy("请安装 multica 并确保它在 PATH 或 ~/.multica/bin 中。", "Install multica and make sure it is on PATH or in ~/.multica/bin.")} />;
  }

  const selectedComments = comments?.items ?? [];
  const metadata = Object.entries(issue?.metadata ?? {});
  const visibleRoots = selectedComments.filter(comment => comment.parentId === null && (showResolved || !comment.resolved));
  const visibleCommentsById = new Map<string, MulticaComment>();
  for (const comment of visibleRoots) visibleCommentsById.set(comment.id, comment);
  for (const replies of Object.values(threadReplies)) {
    for (const reply of replies) visibleCommentsById.set(reply.id, reply);
  }
  const sourceTaskCommentByTask = new Map<string, MulticaComment>();
  for (const comment of visibleCommentsById.values()) {
    const taskId = comment.sourceTaskId;
    if (taskId === null || taskId === undefined || taskId === "") continue;
    const existing = sourceTaskCommentByTask.get(taskId);
    if (existing === undefined || timestamp(comment.createdAt) > timestamp(existing.createdAt)
      || (timestamp(comment.createdAt) === timestamp(existing.createdAt) && comment.id > existing.id)) {
      sourceTaskCommentByTask.set(taskId, comment);
    }
  }
  const runsByOutput = new Map<string, MulticaRun[]>();
  const runsByTrigger = new Map<string, MulticaRun[]>();
  const claimedOutputIds = new Set<string>();
  const unattachedActive: MulticaRun[] = [];
  let attachedRunCount = 0;
  for (const run of [...runs].sort((left, right) => timestamp(runTime(left)) - timestamp(runTime(right)))) {
    let outputComment = sourceTaskCommentByTask.get(run.id);
    const triggerId = run.triggerCommentId;
    if (outputComment === undefined && triggerId !== null && visibleCommentsById.has(triggerId)) {
      const window = runWindow(run);
      if (window !== undefined) {
        for (const candidate of visibleCommentsById.values()) {
          if (claimedOutputIds.has(candidate.id)) continue;
          if (candidate.sourceTaskId !== null && candidate.sourceTaskId !== undefined && candidate.sourceTaskId !== "") continue;
          if (candidate.authorType !== "agent" || candidate.authorId !== run.agentId) continue;
          if (candidate.parentId !== triggerId) continue;
          const at = timestamp(candidate.createdAt);
          if (at < window.start || at > window.end) continue;
          if (outputComment === undefined || at > timestamp(outputComment.createdAt)
            || (at === timestamp(outputComment.createdAt) && candidate.id > outputComment.id)) {
            outputComment = candidate;
          }
        }
      }
    }
    // A run with no trigger comment (a `direct` or `quick_create` run) answers for
    // the top-level comment its own agent posted while it ran. The CLI's paged
    // comment reads drop `source_task_id`, so the time window is what is left.
    if (outputComment === undefined && triggerId === null) {
      const window = runWindow(run);
      if (window !== undefined) {
        for (const candidate of visibleRoots) {
          if (claimedOutputIds.has(candidate.id)) continue;
          if (candidate.sourceTaskId !== null) continue;
          if (candidate.authorType !== "agent" || candidate.authorId !== run.agentId) continue;
          const at = timestamp(candidate.createdAt);
          if (at < window.start || at > window.end) continue;
          if (outputComment === undefined || at > timestamp(outputComment.createdAt)
            || (at === timestamp(outputComment.createdAt) && candidate.id > outputComment.id)) {
            outputComment = candidate;
          }
        }
      }
    }
    if (outputComment !== undefined) {
      claimedOutputIds.add(outputComment.id);
      const attached = runsByOutput.get(outputComment.id) ?? [];
      attached.push(run);
      runsByOutput.set(outputComment.id, attached);
      attachedRunCount += 1;
      continue;
    }
    if (triggerId === null || !visibleCommentsById.has(triggerId)) {
      // A finished run with nothing to hang on stays out of the feed. One still
      // running is the work in progress itself: it gets the strip above the feed.
      if (isRunActive(run)) unattachedActive.push(run);
      continue;
    }
    const attached = runsByTrigger.get(triggerId) ?? [];
    attached.push(run);
    runsByTrigger.set(triggerId, attached);
    attachedRunCount += 1;
  }
  const activityCount = 1 + visibleRoots.length + attachedRunCount + unattachedActive.length;
  const activityItems: ActivityItem[] = issue === undefined ? [] : [
    { kind: "created" as const, id: "created", at: issue.createdAt },
    ...visibleRoots.map(comment => ({ kind: "comment" as const, id: comment.id, at: comment.createdAt, comment })),
  ].sort((left, right) => timestamp(left.at) - timestamp(right.at));
  const labels = issueLabels ?? issue?.labels ?? [];
  const attachedLabelIds = new Set(labels.map(label => label.id));
  const availableLabels = labelsCatalog.filter(label => !attachedLabelIds.has(label.id));
  const subscriberIds = new Set((subscribers ?? []).map(subscriber => subscriber.userId));
  const subscriberOptions = assigneeOptions.filter(option => !subscriberIds.has(option.id));
  const currentProject = projects.find(project => project.id === issue?.projectId);
  const appUrl = statusModel?.appUrl ?? undefined;
  const issueWorkspaceSlug = workspaces.find(workspace => workspace.id === (issue?.workspaceId ?? workspaceId))?.slug
    ?? workspaces.find(workspace => workspace.id === workspaceId)?.slug;
  const issueUrl = appUrl !== undefined && issue !== undefined && issueWorkspaceSlug !== undefined && issueWorkspaceSlug !== ""
    ? `${appUrl.replace(/\/$/u, "")}/${encodeURIComponent(issueWorkspaceSlug)}/issues/${encodeURIComponent(issue.id)}`
    : undefined;

  // The run the detail head names: one already executing goes ahead of any that is only queued.
  const activeRun = activeRunsOf(runs)[0];
  const runStart = (run: MulticaRun): string => run.startedAt ?? run.dispatchedAt ?? run.createdAt;
  // The demo is a still: its runs are read against the moment the issue was last updated.
  const frozenClock = preview ? issue?.updatedAt : undefined;
  // With "start agent on assign" on, assigning to an agent or squad would queue a second run next to the active one.
  const assigneeChoices = activeRun !== undefined && startOnAssign ? assigneeOptions.filter(option => option.kind === "member") : assigneeOptions;

  // The message list as steps: tool calls with their arguments, tool results
  // folded into the call they answered, thinking folded into one row per
  // stretch, and the newest steps first in view when a run has many.
  const renderSteps = (run: MulticaRun): ReactNode => {
    const steps = openSteps;
    const showAll = stepsExpanded?.runId === run.id && stepsExpanded.open;
    const hidden = showAll ? 0 : Math.max(0, steps.length - RECENT_STEPS);
    const visible = hidden > 0 ? steps.slice(-RECENT_STEPS) : steps;
    return <>
      {hidden > 0 ? <p className="mi-steps-more">
        <button type="button" className="mi-link" onClick={() => setStepsExpanded({ runId: run.id, open: true })}>
          {copy(`显示前面的 ${hidden} 个步骤`, `Show ${hidden} earlier steps`)}
        </button>
      </p> : null}
      {visible.map(step => {
        const key = `${run.id}:${step.id}`;
        const open = openStepKey === key;
        const summary = stepSummaryText(step, copy);
        const badge = stepBadge(step);
        const tone = stepTone(step);
        const detail = open ? stepDetail(step) : undefined;
        return <div key={step.id} className={`mi-step${open ? " open" : ""}`}>
          <button type="button" className="mi-step-row" aria-expanded={open} onClick={() => setOpenStepKey(open ? undefined : key)}>
            <span className="mi-step-seq">#{step.seq}</span>
            <span className="mi-step-time">{formatClock(step.at)}</span>
            <span className={`mi-tool mi-tool-${tone}`} title={badge}>{badge}</span>
            <span className={`mi-step-text${step.kind === "tool" ? "" : " is-ui"}`} title={summary.length > 80 ? summary.slice(0, 400) : undefined}>{summary}</span>
            <Icon name="chevron-r" extra="sm" />
          </button>
          {detail === undefined ? null : <div className="mi-step-detail">
            {detail.input === undefined ? null : <><span className="mi-run-label">{copy("输入", "Input")}</span><pre>{detail.input}</pre></>}
            {detail.output === undefined ? null : <>
              <span className="mi-run-label">{copy("输出", "Output")}{step.kind === "tool" && step.result?.outputTruncated === true ? copy(" · 已截断", " · truncated") : ""}</span>
              <pre>{detail.output}</pre>
            </>}
            {detail.text === undefined ? null : <pre>{detail.text}</pre>}
            {step.kind === "tool" ? (step.result === undefined
              ? <span className="mi-hint">{copy("尚无输出。", "No output yet.")}</span>
              : detail.output === undefined ? <span className="mi-hint">{copy("没有输出内容。", "No output.")}</span> : null) : null}
          </div>}
        </div>;
      })}
    </>;
  };

  const renderRun = (run: MulticaRun, placement?: "strip"): ReactNode => {
    const open = expandedRunId === run.id;
    const messagesVisible = messagesOpenId === run.id;
    const messages = runMessages[run.id];
    const agentName = resolveName(run.agentId, "agent") || run.agentId;
    const active = isRunActive(run);
    const detailsCollapsed = collapsedRunDetails.has(run.id);
    return <div key={`run-${run.id}`} className={`mi-run-card ${placement === "strip" ? "mi-run-active" : "mi-run-attached"}${open ? " open" : ""}`}>
      <button type="button" className="mi-run-row" aria-expanded={open} onClick={() => toggleRun(run)}>
        <Icon name="chevron-r" extra="sm" />
        <span className={`mi-aevent-icon mi-run-icon-${runTone(run.status)}`}><Icon name={runIcon(run.status)} extra="sm" /></span>
        <span className="mi-aevent-text"><strong>{agentName}</strong> {runStatusLabel(run.status, zh)}{run.kind === "" ? "" : ` · ${run.kind}`}{run.maxAttempts > 0 ? ` · ${copy("尝试", "attempt")} ${run.attempt}/${run.maxAttempts}` : ""}</span>
        <span className="mi-aevent-time" title={formatDateTime(runTime(run))}>
          {active
            ? <>{copy("已运行 ", "")}<MulticaRunElapsed startedAt={runStart(run)} frozenAt={frozenClock} />{copy("", " elapsed")}</>
            : relativeTime(runTime(run), zh)}
        </span>
      </button>
      {open ? <div className="mi-run-body">
        <div className="mi-run-details">
          <button type="button" className="mi-run-details-toggle" aria-expanded={!detailsCollapsed} onClick={() => toggleRunDetails(run.id)}>
            <Icon name={detailsCollapsed ? "chevron-r" : "chevron-d"} extra="sm" />
            <span>{copy("运行信息", "Run details")}</span>
          </button>
          {detailsCollapsed ? null : <div className="mi-run-grid">
          <RunField label={copy("Agent", "Agent")} value={agentName} />
          <RunField label={copy("发起人", "Initiator")} value={run.initiatorName ?? "—"} />
          <RunField label={copy("运行时", "Runtime")} value={runtimeName(run.runtimeId, runtimes) ?? "—"} />
          <RunField label={copy("执行模式", "Execution mode")} value={`${run.executionMode || "—"} · ${copy("优先级", "priority")} ${run.priority}`} />
          <RunField wide label={copy("触发评论", "Trigger comment")} value={
            run.triggerSummary === null && run.triggerCommentId === null ? "—"
            : <>{run.triggerCommentId === null ? null : <a className="mi-run-link" href={`#mi-comment-${run.triggerCommentId}`}>{run.triggerCommentId}</a>}{run.triggerCommentId !== null && run.triggerSummary !== null ? " · " : ""}{run.triggerSummary ?? ""}</>
          } />
          <RunField label={copy("开始", "Started")} value={formatDateTime(run.startedAt ?? run.dispatchedAt ?? run.createdAt)} />
          <RunField label={copy("结束", "Completed")} value={`${formatDateTime(run.completedAt)}${duration(run.startedAt ?? run.createdAt, run.completedAt) === "" ? "" : ` · ${copy("耗时", "duration")} ${duration(run.startedAt ?? run.createdAt, run.completedAt)}`}`} />
          <RunField label={copy("PR", "PR")} value={run.pullRequestUrl === undefined ? "—" : <a className="mi-run-link" href={run.pullRequestUrl} target="_blank" rel="noreferrer noopener" onClick={event => { event.preventDefault(); if (run.pullRequestUrl !== undefined) openExternalUrl(run.pullRequestUrl); }}>{run.pullRequestUrl}</a>} />
          <RunField label={copy("错误", "Error")} value={run.error ?? "—"} {...(run.error === null ? {} : { tone: "err" as const })} />
          <RunField label={copy("可补充 / 可接管", "Supplement / claim")} value={`can_supplement: ${String(run.canSupplement)} · start_claim: ${String(run.startClaimSupported)}`} />
          <RunField wide label={copy("工作目录", "Work dir")} value={run.relativeWorkDir ?? "—"} mono />
          <RunField wide label={copy("Session", "Session")} value={run.sessionId ?? "—"} mono />
          {run.output !== undefined && run.output !== "" ? <div className="mi-run-field wide"><span className="mi-run-label">{copy("输出", "Output")}</span><pre className="mi-run-out">{run.output}</pre></div> : <RunField label={copy("输出", "Output")} value="—" />}
          <RunField wide label={copy("Run ID", "Run ID")} value={run.id} mono />
          </div>}
        </div>
        <div className="mi-run-msgs-head">
          <button type="button" className="mi-link" aria-expanded={messagesVisible} onClick={() => void toggleRunMessages(run)}>
            <Icon name={messagesVisible ? "chevron-d" : "chevron-r"} extra="sm" />
            {messagesVisible ? copy("收起消息记录", "Hide messages") : copy("展开消息记录", "Show messages")}{messages === undefined ? "" : ` (${messages.length})`}
          </button>
          {messagesVisible && openSteps.length > 0 ? <span className="mi-hint">{copy(`${openSteps.length} 个步骤`, `${openSteps.length} steps`)}</span> : null}
        </div>
        {messagesVisible ? <div className="mi-run-messages">
          {runMessagesLoading === run.id ? <p className="mi-empty">{copy("正在读取消息记录…", "Reading run messages…")}</p>
            : messages === undefined ? null
            : messages.length === 0 ? <p className="mi-empty">{copy("没有消息记录。", "No messages.")}</p>
            : renderSteps(run)}
        </div> : null}
      </div> : null}
    </div>;
  };

  return <div className="multica-issues">
    <header className="mi-head">
      <span className="mi-title"><Icon name="issue" extra="sm" />{copy("Multica 工单", "Multica issues")}</span>
      <AppSelect className="mi-workspace" aria-label={copy("工作区", "Workspace")} value={workspaceId ?? ""}
        disabled={preview || busy || workspaces.length === 0}
        onChange={event => {
          const next = event.target.value || undefined;
          if (next !== workspaceId) void switchWorkspace(next);
        }}>
        {workspaces.map(workspace => <option key={workspace.id} value={workspace.id}>{workspace.name}</option>)}
      </AppSelect>
      {preview && marks ? <span className="mi-demo">{copy("演示", "Demo")}</span> : null}
      <button type="button" className="mi-icon" aria-label={copy("新建工单", "New issue")} data-tip={copy("新建工单", "New issue")}
        disabled={preview || busy} onClick={() => setCreating(value => !value)}><Icon name="plus" extra="sm" /></button>
      <button type="button" className="mi-icon" aria-label={copy("刷新", "Refresh")} data-tip={copy("刷新", "Refresh")}
        onClick={refreshAll}><Icon name="refresh" extra="sm" /></button>
    </header>

    {preview && marks ? <p className="mi-banner">{copy("演示数据只读；写入与刷新不会访问真实 Multica。", "Demo data is read-only; writes and refreshes never touch real Multica.")}</p> : null}
    {statusModel?.error !== undefined && statusModel.installed ? <p className="mi-banner mi-warn">{statusModel.error}</p> : null}
    {notice !== "" ? <p className="mi-banner mi-ok">{notice}</p> : null}
    {actionError !== "" ? <p className="mi-banner mi-error">{actionError}</p> : null}
    {followable && manualProject === undefined ? <p className="mi-banner mi-follow"
      data-tip={copy("手动选别的项目后以手动为准，切换项目时恢复跟随。", "Picking another project takes over until the project changes.")}>
      <Icon name="link" extra="sm" />{copy(`跟随当前项目${linkedName === "" ? "" : `「${linkedName}」`}`, `Following this project${linkedName === "" ? "" : ` “${linkedName}”`}`)}
    </p> : null}
    {link !== undefined && !followable ? <p className="mi-banner mi-warn">
      <span>{copy("当前项目关联的 Multica 项目在另一个工作区。", "This project's Multica project is in another workspace.")}</span>
      {preview ? null : <button type="button" className="btn small" disabled={busy}
        onClick={() => void switchWorkspace(link.multicaWorkspaceId)}>{copy("切换过去", "Switch there")}</button>}
    </p> : null}
    {project !== undefined && link === undefined && links.status === "ready" ? <p className="mi-banner mi-link-note">
      <span>{copy("当前项目还没有关联 Multica。关联后这里只显示该项目的任务。", "This project is not linked to Multica yet. Once it is, only its issues are listed here.")}</span>
      <button type="button" className="btn small" onClick={event => requestMulticaLink({
        workspaceId: project.workspaceId, name: project.name, root: project.root ?? "", unavailable: project.unavailable === true, anchor: event.currentTarget,
      })}>{copy("关联当前项目", "Link this project")}</button>
    </p> : null}

    {creating ? <section className="mi-create" aria-label={copy("新建工单", "New issue")}>
      <input className="input" value={draftTitle} placeholder={copy("标题", "Title")} onChange={event => setDraftTitle(event.target.value)} autoFocus />
      <textarea className="input" value={draftDescription} placeholder={copy("描述（可选）", "Description (optional)")} rows={4} onChange={event => setDraftDescription(event.target.value)} />
      <div className="mi-create-row">
        <AppSelect value={projectId} onChange={event => setManualProject(event.target.value)}>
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
          <input className="input" value={search} placeholder={copy("搜索工单…", "Search issues…")} onChange={event => setSearch(event.target.value)} />
          <AppSelect aria-label={copy("项目", "Project")} value={followable && manualProject === undefined ? FOLLOW_PROJECT : projectId}
            onChange={event => setManualProject(event.target.value === FOLLOW_PROJECT ? undefined : event.target.value)}>
            {followable ? <option value={FOLLOW_PROJECT}>{copy(`跟随当前项目${linkedName === "" ? "" : ` · ${linkedName}`}`, `Following this project${linkedName === "" ? "" : ` · ${linkedName}`}`)}</option> : null}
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

      <section className="mi-detail" aria-label={copy("工单详情", "Issue detail")}
        onScroll={event => {
          const next = event.currentTarget.scrollTop > 4;
          setDetailStuck(current => current === next ? current : next);
        }}>
        {issue === undefined ? detailLoading
          ? <p className="mi-empty">{copy("正在读取工单详情…", "Reading issue detail…")}</p>
          : <div className="mi-detail-empty" role="status">
            <span className="mi-detail-empty-icon" aria-hidden="true"><Icon name="issue" extra="lg" /></span>
            <strong>{copy("选择一个工单", "Select an issue")}</strong>
            <p>{copy("从左侧列表打开工单，查看描述、评论与运行记录。", "Open an issue from the list to view its description, comments, and runs.")}</p>
          </div>
        : <>
          <div className={`mi-detail-head${detailStuck ? " is-stuck" : ""}`}>
            <span className="mi-identifier">{issue.identifier}</span>
            <StatusChip value={issue.status} zh={zh} />
            {activeRun === undefined ? null : <span className="mi-exec-chip" role="status"
              aria-label={copy("Agent 正在执行这个任务", "An agent is running this issue")}
              title={`${copy("开始", "Started")} ${formatDateTime(runStart(activeRun))}`}>
              <span className="dot green pulse" aria-hidden="true" />
              <b>{resolveName(activeRun.agentId, "agent") || activeRun.agentId}</b>{copy("执行中", "running")}
              <span className="mi-exec-sep" aria-hidden="true">·</span>
              <MulticaRunElapsed startedAt={runStart(activeRun)} frozenAt={frozenClock} />
            </span>}
            {detailLoading ? <span className="mi-hint">{copy("正在更新…", "Updating…")}</span> : null}
            <span className="mi-spacer" />
            {issueUrl !== undefined && !preview ? <button type="button" className="btn small outline" onClick={() => requestMulticaIssue(issueUrl)}><Icon name="external" extra="sm" />{copy("在 Multica 打开", "Open in Multica")}</button> : null}
            <button type="button" className="mi-icon" aria-label={copy("刷新详情", "Refresh detail")} data-tip={copy("刷新详情", "Refresh detail")} onClick={() => void openIssue(issue.id, { refresh: true })}><Icon name="refresh" extra="sm" /></button>
          </div>
          <h2 className="mi-detail-title">{issue.title}</h2>
          <MulticaClaimBar client={client} issue={issue} comments={comments?.items ?? []} me={statusModel?.user?.id} multicaWorkspaceId={workspaceId}
            agents={agents} authorName={assigneeName} preview={preview}
            issueUrl={issueUrl} projectName={currentProject?.name}
            onIssueChanged={setIssue}
            activeRun={activeRun}
            readRuns={async () => (await client.query("multica.issues.runs", { issueId: issue.id, refresh: true })).runs}
            onRunStarted={() => void awaitRunPickup(issue.id)} />

          <div className="mi-detail-grid">
            <div className="mi-detail-main">
              {/* Keyed per issue: reopening one starts from the expanded default. */}
              <section className="mi-section" aria-label={copy("描述", "Description")}>
                {issue.description === null || issue.description.trim() === ""
                  ? <p className="mi-empty">{copy("没有描述。", "No description.")}</p>
                  : <MulticaDocCard key={issue.id} text={issue.description}
                    lead={copy("任务描述", "Issue description")} defaultOpen
                    foldedTime={copy(`更新于 ${formatDateTime(issue.updatedAt)}`, `Updated ${formatDateTime(issue.updatedAt)}`)} />}
              </section>

              <section className="mi-section" aria-label={copy("关联 PR", "Linked pull requests")}>
                <div className="mi-section-head"><h3>{copy("关联 PR", "Linked pull requests")} <span className="mi-section-meta">{pullRequests?.length ?? 0}</span></h3></div>
                {pullRequests === undefined ? <p className="mi-empty">{copy("正在读取关联 PR…", "Reading linked pull requests…")}</p>
                  : pullRequests.length === 0 ? <p className="mi-empty">{copy("没有关联 PR。", "No linked pull requests.")}</p>
                  : <div className="mi-pr-list">{pullRequests.map(pr => <a key={pr.id} className="mi-pr" href={pr.url} target="_blank" rel="noreferrer noopener" onClick={event => { event.preventDefault(); if (pr.url !== "") openExternalUrl(pr.url); }}>
                    <Icon name="pull-request" extra="sm" />
                    <span className="mi-pr-main">
                      <span className="mi-pr-title">{pr.number > 0 ? `#${pr.number} ` : ""}{pr.title}</span>
                      <span className="mi-pr-sub">{[pr.repository, pr.branch].filter(value => value !== null && value !== "").join(" · ") || pr.url}</span>
                    </span>
                    {pr.state !== "" ? <span className={`mi-pr-state${pr.draft ? " draft" : ""}`}>{pr.draft ? copy("草稿", "draft") : pr.state}</span> : null}
                    <Icon name="external" extra="sm" />
                  </a>)}</div>}
              </section>

              <section className="mi-section" aria-label={copy("动态", "Activity")}>
                <div className="mi-section-head">
                  <h3>{copy("动态", "Activity")} <span className="mi-section-meta">{activityCount}</span></h3>
                  <label className="mi-check">
                    <input type="checkbox" checked={showResolved} onChange={event => setShowResolved(event.target.checked)} />
                    {copy("显示已解决", "Show resolved")}
                  </label>
                </div>
                <p className="mi-activity-hint">
                  <span className="mi-hint-pill">{copy("仅含评论与运行记录", "Comments and runs only")}</span>
                  <span>{copy("状态与指派变更历史 CLI 暂不可取", "Status and assignment history is unavailable from the CLI")}</span>
                </p>
                {unattachedActive.length > 0 ? <div className="mi-active-runs" role="region"
                  aria-label={copy(unattachedActive.length === 1 ? "进行中的运行" : `进行中的运行 · ${unattachedActive.length}`, unattachedActive.length === 1 ? "Active run" : `Active runs · ${unattachedActive.length}`)}>
                  <div className="mi-active-head">
                    <span className="dot green pulse" aria-hidden="true" />
                    <span>{copy("进行中的运行", "Active run")}{unattachedActive.length > 1 ? ` · ${unattachedActive.length}` : ""}</span>
                    {preview ? null : runsStale
                      ? <span className="mi-hint is-stale">{copy("刷新失败，显示的是上次读到的状态", "Could not refresh; showing the last read status")}</span>
                      : <span className="mi-hint">{copy("自动刷新中", "Auto-refreshing")}</span>}
                  </div>
                  {unattachedActive.map(run => renderRun(run, "strip"))}
                </div> : null}
                <div className={`mi-agroup${activityCollapsed ? " collapsed" : ""}`}>
                  <button type="button" className="mi-agroup-head" aria-expanded={!activityCollapsed} onClick={() => setActivityCollapsed(value => !value)}>
                    <Icon name={activityCollapsed ? "chevron-r" : "chevron-d"} extra="sm" />
                    <span>{copy(`${activityCount} 条动态`, `${activityCount} activity item${activityCount === 1 ? "" : "s"}`)}</span>
                  </button>
                  {!activityCollapsed ? <div className="mi-agroup-body">
                    {activityItems.map(item => {
                      if (item.kind === "created") {
                        return <div key="created" className="mi-aevent">
                          <span className="mi-aevent-icon"><Icon name="plus" extra="sm" /></span>
                          <span className="mi-aevent-text"><strong>{resolveName(issue.creatorId, issue.creatorType) || copy("未知", "Unknown")}</strong> {copy("创建了这个任务", "created this issue")}</span>
                          <span className="mi-aevent-time" title={formatDateTime(issue.createdAt)}>{relativeTime(issue.createdAt, zh)}</span>
                        </div>;
                      }
                      const comment = item.comment;
                      const replies = threadReplies[comment.id] ?? [];
                      const threadOpen = !collapsedThreads.has(comment.id);
                      const author = resolveName(comment.authorId, comment.authorType);
                      const resolver = comment.resolvedById === null ? "" : resolveName(comment.resolvedById, comment.resolvedByType);
                      const commentIsRefreshing = commentRefreshing.has(comment.id);
                      const commentRefreshError = commentRefreshErrors[comment.id];
                      const previewText = markdownPlainText(comment.body).replace(/\s+/g, " ").trim();
                      let replyTree: ReactNode = null;
                      if (threadOpen) {
                        const chronological = [...replies].sort((left, right) =>
                          timestamp(left.createdAt) - timestamp(right.createdAt) || left.id.localeCompare(right.id));
                        const commentsById = new Map<string, MulticaComment>([
                          [comment.id, comment],
                          ...replies.map(reply => [reply.id, reply] as const),
                        ]);
                        replyTree = <>
                          {chronological.map(reply => {
                            const replyAuthor = resolveName(reply.authorId, reply.authorType);
                            const parent = reply.parentId === null ? undefined : commentsById.get(reply.parentId);
                            const parentMissing = reply.parentId !== null && reply.parentId !== comment.id && parent === undefined;
                            const parentAuthor = parent === undefined ? "" : resolveName(parent.authorId, parent.authorType);
                            const quote = reply.parentId !== null && reply.parentId !== comment.id;
                            const quoteFull = parent === undefined ? "" : markdownPlainText(parent.body);
                            const replyIsDoc = isDocWorthy(reply.body, reply.authorType);
                            const replyQuote = quote
                              ? { author: parentMissing ? copy("更早的评论", "an earlier comment") : parentAuthor || parent?.authorId || reply.parentId, text: parentMissing ? "" : quoteFull }
                              : undefined;
                            const replyIsRefreshing = commentRefreshing.has(reply.id);
                            const replyRefreshError = commentRefreshErrors[reply.id];
                            return <div key={reply.id} id={`mi-comment-${reply.id}`} className="mi-comment-reply">
                              <div className="mi-comment-head">
                                <span className={`mi-avatar${reply.authorType === "agent" ? " agent" : ""}`}>{initials(replyAuthor || reply.authorId)}</span>
                                <strong className="mi-comment-author">{replyAuthor || reply.authorId}</strong>
                                {reply.authorType !== "" ? <span className="mi-comment-role">{reply.authorType}</span> : null}
                                <span className="mi-comment-time" title={formatDateTime(reply.createdAt)}>{relativeTime(reply.createdAt, zh)}</span>
                                <button type="button"
                                  className={`mi-icon mi-comment-refresh${replyIsRefreshing ? " is-loading" : ""}`}
                                  aria-label={copy("刷新此回复", "Refresh this reply")}
                                  aria-busy={replyIsRefreshing}
                                  data-tip={preview ? copy("演示数据只读；关闭预览后可用", "Demo data is read-only; turn preview off to write") : copy("刷新此回复", "Refresh this reply")}
                                  disabled={preview || busy || replyIsRefreshing}
                                  onClick={() => void refreshComment(comment.id, reply.id, false)}>
                                  <Icon name="refresh" extra="sm" />
                                </button>
                                {replyRefreshError === undefined ? null : <span className="mi-comment-refresh-error" role="alert" data-tip={replyRefreshError}>{copy("刷新失败", "Refresh failed")}</span>}
                              </div>
                              {(runsByOutput.get(reply.id) ?? []).length > 0 ? <div className="mi-output-runs">
                                {(runsByOutput.get(reply.id) ?? []).map(run => renderRun(run))}
                              </div> : null}
                              {quote && !replyIsDoc ? <div className="mi-reply-target">
                                {parentMissing
                                  ? <strong>{copy("回复更早的评论", "Replying to an earlier comment")}</strong>
                                  : <><strong>{copy("回复", "Reply to")} {parentAuthor || parent?.authorId || reply.parentId}</strong>{parent === undefined ? null : <span data-tip={quoteFull === "" ? undefined : quoteFull}>{quoteFull.slice(0, 80)}</span>}</>}
                              </div> : null}
                              <div className="mi-comment-inset">
                                {replyIsDoc
                                  ? <MulticaDocCard text={reply.body} lead={replyAuthor || reply.authorId} quote={replyQuote}
                                    foldedTime={relativeTime(reply.createdAt, zh)} />
                                  : <CollapsibleMarkdown text={reply.body} />}
                              </div>
                              {(runsByTrigger.get(reply.id) ?? []).map(run => renderRun(run))}
                            </div>;
                          })}
                          <div className="mi-comment-reply-box">
                            <MulticaCommentComposer
                              key={`reply-${comment.id}`}
                              zh={zh}
                              disabled={preview || busy}
                              placeholder={copy("回复…", "Reply…")}
                              submitLabel={copy("发送回复", "Send reply")}
                              toast={commentToast?.targetId === comment.id ? commentToast.message : undefined}
                              mentionHint={copy("提及智能体或小队后，发送回复会启动对应运行", "Mentioning an agent or squad starts a run when the reply is sent")}
                              mentionListId={`mi-mention-list-${comment.id}`}
                              agents={agents}
                              squads={squads}
                              members={members}
                              suppressSupported={suppressSupported}
                              agentRunning={activeRun !== undefined}
                              onEnsureMentions={ensureMentionCatalogs}
                              onSubmit={(body, suppressAgentIds) => submitReply(comment.id, body, suppressAgentIds)} />
                          </div>
                        </>;
                      }
                      return <div key={`comment-${comment.id}`} id={`mi-comment-${comment.id}`} className={`mi-comment-card${threadOpen ? "" : " is-collapsed"}`}>
                        <div className="mi-comment-head">
                          <span className={`mi-avatar${comment.authorType === "agent" ? " agent" : ""}`}>{initials(author || comment.authorId)}</span>
                          <strong className="mi-comment-author">{author || comment.authorId}</strong>
                          {comment.authorType !== "" ? <span className="mi-comment-role">{comment.authorType}</span> : null}
                          <span className="mi-comment-time" title={formatDateTime(comment.createdAt)}>{relativeTime(comment.createdAt, zh)}</span>
                          {!threadOpen && previewText !== "" ? <span className="mi-comment-preview" title={previewText}>{previewText}</span> : null}
                          {!threadOpen && comment.replyCount > 0 ? <span className="mi-comment-reply-count">
                            {copy(`${comment.replyCount} 条回复`, `${comment.replyCount} ${comment.replyCount === 1 ? "reply" : "replies"}`)}
                          </span> : null}
                          <button type="button"
                            className={`mi-icon mi-comment-refresh${commentIsRefreshing ? " is-loading" : ""}`}
                            aria-label={copy("刷新此评论", "Refresh this comment")}
                            aria-busy={commentIsRefreshing}
                            data-tip={preview ? copy("演示数据只读；关闭预览后可用", "Demo data is read-only; turn preview off to write") : copy("刷新此评论", "Refresh this comment")}
                            disabled={preview || busy || commentIsRefreshing}
                            onClick={() => void refreshComment(comment.id, comment.id, true)}>
                            <Icon name="refresh" extra="sm" />
                          </button>
                          {commentRefreshError === undefined ? null : <span className="mi-comment-refresh-error" role="alert" data-tip={commentRefreshError}>{copy("刷新失败", "Refresh failed")}</span>}
                          <button type="button"
                            className="mi-icon mi-comment-thread-toggle"
                            aria-expanded={threadOpen}
                            aria-label={threadOpen ? copy("收起讨论", "Collapse thread") : copy("展开讨论", "Expand thread")}
                            data-tip={threadOpen ? copy("收起讨论", "Collapse thread") : copy("展开讨论", "Expand thread")}
                            onClick={() => toggleThread(comment.id)}>
                            <Icon name={threadOpen ? "chevron-d" : "chevron-r"} extra="sm" />
                          </button>
                        </div>
                        {threadOpen ? <>
                          {(runsByOutput.get(comment.id) ?? []).length > 0 ? <div className="mi-output-runs">
                            {(runsByOutput.get(comment.id) ?? []).map(run => renderRun(run))}
                          </div> : null}
                          <div className="mi-comment-inset">
                            {isDocWorthy(comment.body, comment.authorType)
                              ? <MulticaDocCard key={issue.id} text={comment.body} lead={author || comment.authorId}
                                foldedTime={relativeTime(comment.createdAt, zh)} />
                              : <CollapsibleMarkdown key={issue.id} text={comment.body} />}
                            <div className="mi-comment-foot">
                              {(comment.reactions ?? []).map((reaction, index) => <span key={`${reaction.emoji}-${index}`} className="mi-reaction">{reaction.emoji} {reaction.count}</span>)}
                              {comment.resolved ? <span className="mi-resolved-flag"><Icon name="check" extra="sm" />{copy("已解决", "Resolved")}{resolver === "" ? "" : ` · ${resolver}`}</span> : null}
                            </div>
                          </div>
                          {(runsByTrigger.get(comment.id) ?? []).map(run => renderRun(run))}
                          <div className="mi-comment-replies">{replyTree}</div>
                        </> : null}
                      </div>;
                    })}
                    {commentsLoading && comments === undefined ? <p className="mi-empty">{copy("正在读取评论…", "Reading comments…")}</p> : null}
                  </div> : null}
                </div>

                <MulticaCommentComposer
                  zh={zh}
                  disabled={preview || busy}
                  placeholder={copy("写评论…", "Write a comment…")}
                  submitLabel={copy("发送评论", "Send comment")}
                  toast={commentToast?.targetId === null ? commentToast.message : undefined}
                  mentionListId="mi-mention-list"
                  agents={agents}
                  squads={squads}
                  members={members}
                  suppressSupported={suppressSupported}
                  agentRunning={activeRun !== undefined}
                  onEnsureMentions={ensureMentionCatalogs}
                  onSubmit={async (body, suppressAgentIds) => {
                    const result = await execute({
                      kind: "issue.comment.add",
                      issueId: issue.id,
                      body,
                      ...(suppressAgentIds.length === 0 ? {} : { suppressAgentIds }),
                    });
                    return result !== undefined;
                  }} />
              </section>
            </div>

            <aside className={`mi-rail${railCollapsed ? " collapsed" : ""}`} aria-label={copy("属性", "Properties")}>
              <button type="button" className="mi-rail-toggle" aria-expanded={!railCollapsed} onClick={() => setRailCollapsed(value => !value)}>
                <Icon name={railCollapsed ? "chevron-r" : "chevron-d"} extra="sm" />
                <span>{copy("属性", "Properties")}</span>
              </button>
              <div className="mi-prop-group">
                <label className="mi-prop-row"><span className="mi-prop-label">{copy("状态", "Status")}</span>
                  <AppSelect className="mi-prop-select" aria-label={copy("状态", "Status")} value={issue.status} disabled={preview || busy} onChange={event => {
                    const next = event.target.value;
                    if (next === issue.status) return;
                    // The agent sets the status again when its run ends, so closing the issue now would be undone.
                    if (activeRun !== undefined && CLOSING_STATUSES.has(next)) {
                      setStatusConfirm(next);
                      return;
                    }
                    void execute({ kind: "issue.status", issueId: issue.id, status: next, noStart: true });
                  }}>
                    {[...new Set([...STATUSES, issue.status])].map(value => <option key={value} value={value}>{statusLabel(value, zh)}</option>)}
                  </AppSelect>
                </label>
                {statusConfirm === undefined ? null : <div className="mi-confirm" role="alert">
                  {copy(`Agent 正在运行，改成「${statusLabel(statusConfirm, zh)}」不会停止它，它结束时可能再改一次状态。仍要改？`,
                    `An agent is running. Setting “${statusLabel(statusConfirm, zh)}” does not stop it, and it may set the status again when it finishes. Change anyway?`)}
                  <button type="button" className="btn small" disabled={preview || busy} onClick={() => {
                    const next = statusConfirm;
                    setStatusConfirm(undefined);
                    void execute({ kind: "issue.status", issueId: issue.id, status: next, noStart: true });
                  }}>{copy("仍要改", "Change anyway")}</button>
                  <button type="button" className="btn small outline" onClick={() => setStatusConfirm(undefined)}>{copy("取消", "Cancel")}</button>
                </div>}
                <label className="mi-prop-row"><span className="mi-prop-label">{copy("优先级", "Priority")}</span>
                  <AppSelect className="mi-prop-select" aria-label={copy("优先级", "Priority")} value={issue.priority} disabled={preview || busy} onChange={event => {
                    if (event.target.value === issue.priority) return;
                    void execute({ kind: "issue.update", issueId: issue.id, priority: event.target.value });
                  }}>
                    {[...new Set([...PRIORITIES, issue.priority])].map(value => <option key={value} value={value}>{priorityLabel(value, zh)}</option>)}
                  </AppSelect>
                </label>
                <div className="mi-prop-row mi-prop-row-start">
                  <span className="mi-prop-label">{copy("指派", "Assignee")}</span>
                  <div className="mi-prop-stack">
                    <AppSelect className="mi-prop-select" aria-label={copy("指派", "Assignee")} value={issue.assigneeId ?? ""} disabled={preview || busy} onChange={event => {
                      const value = event.target.value;
                      void execute(value === "" ? { kind: "issue.assign", issueId: issue.id, unassign: true, noStart: true }
                        : { kind: "issue.assign", issueId: issue.id, assigneeId: value, noStart: !startOnAssign });
                    }}>
                      <option value="">{copy("未指派", "Unassigned")}</option>
                      {assigneeChoices.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
                      {issue.assigneeId !== null && !assigneeChoices.some(option => option.id === issue.assigneeId)
                        ? <option value={issue.assigneeId}>{assigneeName(issue.assigneeId)}</option> : null}
                    </AppSelect>
                    <label className="mi-check mi-assign-option"
                      data-tip={copy("开启后，指派给 Agent 会立即触发 Multica 直接运行；关闭时只改指派，不启动执行。", "On: assigning to an agent starts a direct Multica run immediately. Off: only changes the assignee.")}>
                      <input type="checkbox" checked={startOnAssign} disabled={preview || busy}
                        onChange={event => {
                          const next = event.target.checked;
                          setStartOnAssign(next);
                          try { localStorage.setItem(ASSIGN_START_KEY, next ? "1" : "0"); } catch { /* storage unavailable */ }
                        }} />
                      {copy("指派后启动 Agent", "Start agent on assign")}
                    </label>
                    {activeRun === undefined || preview ? null : <span className={`mi-prop-note${startOnAssign ? " warn" : ""}`}>
                      {startOnAssign
                        ? copy("有 Agent 在执行，暂时不能把任务派给 Agent 或小队。", "While an agent is running, the issue cannot be assigned to an agent or squad.")
                        : copy("Agent 运行不受指派变更影响。", "The agent run is not affected by assignee changes.")}
                    </span>}
                  </div>
                </div>
                <div className="mi-prop-row"><span className="mi-prop-label">{copy("项目", "Project")}</span><span className="mi-prop-value">{currentProject?.name ?? (issue.projectId === null ? "—" : issue.projectId)}</span></div>
                <div className="mi-prop-row"><span className="mi-prop-label">{copy("父工单", "Parent")}</span><span className="mi-prop-value">
                  {issue.parentIssueId === null ? "—" : <button type="button" className="mi-link" onClick={() => void openIssue(issue.parentIssueId!)}>{parentIssue === undefined ? issue.parentIssueId : `${parentIssue.identifier} ${parentIssue.title}`}</button>}
                </span></div>
                <div className="mi-prop-row mi-prop-row-start">
                  <span className="mi-prop-label">{copy("标签", "Labels")}</span>
                  <div className="mi-prop-stack">
                    <div className="mi-chips">
                      {labels.map(label => <span key={label.id} className="mi-label-chip">
                        <span className="mi-label-dot" style={{ background: label.color ?? "var(--text-3)" }} />
                        <span>{label.name ?? label.id}</span>
                        {preview ? null : <button type="button" className="mi-chip-x" aria-label={copy(`移除标签 ${label.name ?? label.id}`, `Remove label ${label.name ?? label.id}`)} disabled={busy}
                          onClick={() => void execute({ kind: "issue.label.remove", issueId: issue.id, labelId: label.id })}>×</button>}
                      </span>)}
                      {availableLabels.length > 0 ? <AppSelect className="mi-prop-select mi-prop-select-inline" aria-label={copy("添加标签", "Add label")} value=""
                        disabled={preview || busy} onChange={event => {
                          if (event.target.value === "") return;
                          void execute({ kind: "issue.label.add", issueId: issue.id, labelId: event.target.value });
                        }}>
                        <option value="">{copy("+ 标签", "+ Label")}</option>
                        {availableLabels.map(label => <option key={label.id} value={label.id}>{label.name ?? label.id}</option>)}
                      </AppSelect> : null}
                    </div>
                  </div>
                </div>
                <div className="mi-prop-row"><span className="mi-prop-label">{copy("开始日期", "Start date")}</span><span className={`mi-prop-value${issue.startDate === null ? " muted" : ""}`}>{issue.startDate ?? "—"}</span></div>
                <div className="mi-prop-row"><span className="mi-prop-label">{copy("截止日期", "Due date")}</span><span className={`mi-prop-value${issue.dueDate === null ? " muted" : ""}`}>{issue.dueDate ?? "—"}</span></div>
              </div>

              <div className="mi-prop-group">
                <div className="mi-prop-row"><span className="mi-prop-label">{copy("创建", "Created")}</span><span className="mi-prop-value">{formatDateTime(issue.createdAt)}</span></div>
                <div className="mi-prop-row"><span className="mi-prop-label">{copy("更新", "Updated")}</span><span className="mi-prop-value">{formatDateTime(issue.updatedAt)}</span></div>
                <div className="mi-prop-row"><span className="mi-prop-label">{copy("创建人", "Creator")}</span><span className="mi-prop-value">
                  {issue.creatorId === null ? "—" : <>{resolveName(issue.creatorId, issue.creatorType) || issue.creatorId}{issue.creatorType === null ? "" : <span className="mi-prop-dim"> · {issue.creatorType}</span>}</>}
                </span></div>
                <div className="mi-prop-row"><span className="mi-prop-label">{copy("负责人", "Owner")}</span><span className="mi-prop-value">{issue.ownerId === null ? "—" : resolveName(issue.ownerId, "member") || issue.ownerId}</span></div>
                <div className="mi-prop-row"><span className="mi-prop-label">{copy("指派类型", "Assignee type")}</span><span className={`mi-prop-value${issue.assigneeType === null ? " muted" : ""}`}>{issue.assigneeType ?? "—"}</span></div>
              </div>

              <div className="mi-prop-group">
                <div className="mi-prop-row mi-prop-row-start">
                  <span className="mi-prop-label">{copy("订阅者", "Subscribers")}</span>
                  <div className="mi-prop-stack">
                    {subscribers === undefined ? <span className="mi-prop-dim">{copy("正在读取…", "Reading…")}</span>
                      : subscribers.length === 0 ? <span className="mi-prop-dim">{copy("没有订阅者。", "No subscribers.")}</span>
                      : <div className="mi-subs">{subscribers.map(subscriber => <div key={`${subscriber.userType}-${subscriber.userId}`} className="mi-sub-row">
                        <span className={`mi-avatar sm${subscriber.userType === "agent" ? " agent" : ""}`}>{initials(resolveName(subscriber.userId, subscriber.userType) || subscriber.userId)}</span>
                        <span className="mi-sub-name">{resolveName(subscriber.userId, subscriber.userType) || subscriber.userId}</span>
                        {subscriber.reason !== "" ? <span className="mi-sub-reason">{subscriber.reason}</span> : null}
                        {preview ? null : <button type="button" className="mi-icon mi-sub-remove" aria-label={copy("取消订阅", "Unsubscribe")} disabled={busy}
                          onClick={() => void execute({ kind: "issue.subscriber.remove", issueId: issue.id, userId: subscriber.userId })}><Icon name="x" extra="sm" /></button>}
                      </div>)}</div>}
                    {subscriberOptions.length > 0 ? <AppSelect className="mi-prop-select mi-prop-select-inline" aria-label={copy("添加订阅者", "Add subscriber")} value=""
                      disabled={preview || busy} onChange={event => {
                        if (event.target.value === "") return;
                        void execute({ kind: "issue.subscriber.add", issueId: issue.id, userId: event.target.value });
                      }}>
                      <option value="">{copy("+ 添加订阅者", "+ Add subscriber")}</option>
                      {subscriberOptions.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
                    </AppSelect> : null}
                  </div>
                </div>
              </div>

              <div className="mi-prop-group">
                <div className="mi-prop-row mi-prop-row-start">
                  <span className="mi-prop-label">{copy("元数据", "Metadata")}</span>
                  <div className="mi-prop-stack">
                    {metadata.length === 0 ? <span className="mi-prop-dim">{copy("没有元数据。", "No metadata.")}</span>
                      : <ul className="mi-metadata">{metadata.map(([key, value]) => <li key={key}>
                        <code>{key}</code>
                        <span>{formatMetadata(value)}</span>
                        <button type="button" className="mi-icon mi-danger mi-meta-delete" aria-label={copy("删除", "Delete")} data-tip={copy("删除", "Delete")}
                          disabled={preview || busy} onClick={() => void execute({ kind: "issue.metadata.delete", issueId: issue.id, key })}><Icon name="trash" extra="sm" /></button>
                      </li>)}</ul>}
                    <div className="mi-inline">
                      <input className="input" value={metadataKey} placeholder={copy("键", "Key")} onChange={event => setMetadataKey(event.target.value)} />
                      <input className="input" value={metadataValue} placeholder={copy("值", "Value")} onChange={event => setMetadataValue(event.target.value)} />
                      <button type="button" className="btn small outline" disabled={preview || busy || metadataKey.trim() === ""}
                        onClick={() => { void execute({ kind: "issue.metadata.set", issueId: issue.id, key: metadataKey.trim(), value: metadataValue }); setMetadataKey(""); setMetadataValue(""); }}>{copy("写入", "Set")}</button>
                    </div>
                  </div>
                </div>
              </div>

              <div className="mi-prop-group">
                <button type="button" className="mi-more-toggle" aria-expanded={moreOpen} onClick={() => setMoreOpen(value => !value)}>
                  <Icon name={moreOpen ? "chevron-d" : "chevron-r"} extra="sm" />{copy("更多信息", "More info")}
                </button>
                {moreOpen ? <div className="mi-more-body">
                  <div className="mi-prop-row"><span className="mi-prop-label">ID</span><span className="mi-prop-value mono">{issue.id}</span></div>
                  <div className="mi-prop-row"><span className="mi-prop-label">Number</span><span className="mi-prop-value">{issue.number}</span></div>
                  <div className="mi-prop-row"><span className="mi-prop-label">Position</span><span className="mi-prop-value">{issue.position}</span></div>
                  <div className="mi-prop-row"><span className="mi-prop-label">Workspace</span><span className="mi-prop-value mono">{issue.workspaceId ?? "—"}</span></div>
                  <div className="mi-prop-row"><span className="mi-prop-label">Creator ID</span><span className="mi-prop-value mono">{issue.creatorId ?? "—"}</span></div>
                  <div className="mi-prop-row"><span className="mi-prop-label">Owner ID</span><span className="mi-prop-value mono">{issue.ownerId ?? "—"}</span></div>
                  <div className="mi-prop-row"><span className="mi-prop-label">{copy("原始字段", "Raw fields")}</span><span className="mi-prop-value mono">status={issue.status} · priority={issue.priority}</span></div>
                </div> : null}
              </div>
            </aside>
          </div>
        </>}
      </section>
    </div>
  </div>;
}

function RunField({ label, value, mono, wide, tone }: { label: string; value: ReactNode; mono?: boolean; wide?: boolean; tone?: "err" }) {
  return <div className={`mi-run-field${wide ? " wide" : ""}`}>
    <span className="mi-run-label">{label}</span>
    <span className={`mi-run-value${mono ? " mono" : ""}${tone === "err" ? " err" : ""}`}>{value}</span>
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

function runStatusLabel(value: string, zh: boolean): string {
  const labels: Record<string, readonly [string, string]> = {
    completed: ["完成了运行", "completed the run"],
    failed: ["运行失败", "run failed"],
    error: ["运行出错", "run errored"],
    running: ["正在运行", "is running"],
    queued: ["排队中", "queued"],
    cancelled: ["取消了运行", "cancelled the run"],
  };
  const label = labels[value];
  return label === undefined ? value : zh ? label[0] : label[1];
}

function runTone(value: string): string {
  if (value === "completed") return "ok";
  if (value === "failed" || value === "error") return "fail";
  return "run";
}

function runIcon(value: string): "check" | "x" | "play" {
  if (value === "completed") return "check";
  if (value === "failed" || value === "error") return "x";
  return "play";
}

function runtimeName(id: string | null, runtimes: readonly MulticaRuntimeInfo[]): string | null {
  if (id === null || id === "") return null;
  return runtimes.find(runtime => runtime.id === id)?.name ?? id;
}

function runTime(run: MulticaRun): string {
  return run.completedAt ?? run.startedAt ?? run.createdAt;
}

/** The single line a step shows before its detail is opened. */
function stepSummaryText(step: RunStep, copy: (cn: string, en: string) => string): string {
  if (step.kind === "thinking") return copy(`思考片段 ${step.count} 条`, `${step.count} thinking fragment${step.count === 1 ? "" : "s"}`);
  if (step.kind === "tool") return toolSummary(step.message) || copy("（无参数）", "(no arguments)");
  return messageSummary(step.message) || copy("（空）", "(empty)");
}

function runWindow(run: MulticaRun): { readonly start: number; readonly end: number } | undefined {
  const start = timestamp(run.startedAt ?? run.dispatchedAt ?? run.createdAt);
  const end = timestamp(run.completedAt ?? "");
  if (start === 0 || end === 0 || end < start) return undefined;
  return { start, end };
}

function markdownPlainText(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(?:#{1,6}|>|[-*+]|\d+\.)\s+/gm, "")
    .replace(/<[^>]*>/g, " ")
    .replace(/(\*\*|__|~~|\*)/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function formatDateTime(value: string | null): string {
  if (value === null || value === "") return "—";
  return value.replace("T", " ").slice(0, 16);
}

function formatClock(value: string): string {
  if (value === "") return "—";
  return value.replace("T", " ").slice(11, 19);
}

function relativeTime(value: string, zh: boolean): string {
  const at = timestamp(value);
  if (at === 0) return "";
  const diff = Math.max(0, Date.now() - at);
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return zh ? "刚刚" : "just now";
  if (minutes < 60) return zh ? `${minutes} 分钟前` : `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return zh ? `${hours} 小时前` : `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return zh ? `${days} 天前` : `${days}d ago`;
}

function initials(name: string): string {
  const trimmed = name.trim();
  if (trimmed === "") return "?";
  const first = trimmed[0]!;
  return /[a-z]/iu.test(first) ? first.toUpperCase() : first;
}

function formatMetadata(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}
