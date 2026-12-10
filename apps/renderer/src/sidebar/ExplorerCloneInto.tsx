import { useEffect, useRef, useState } from "react";
import type { CommandRequestId, StudioClient, WorkspaceId } from "@omp-studio/client-contract";
import { useConversationView } from "../conversationWorkspace/Context";
import { revealWorkspaceFile } from "../fileBrowser/fileBrowserLinks";
import { hostErrorMessage } from "../hostError";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import { usePreviewMode } from "../preview/PreviewContext";
import { useExecutionTarget } from "../workspaces/ExecutionTargets";
import { CloneIntoDialog, type CloneIntoRow, type CloneIntoSubmit } from "./CloneIntoDialog";
import { cancelGitCommand, cloneIntoProject, type CloneIntoRepository } from "./cloneIntoProject";

/** 同时克隆的仓库数上限。 */
const CLONE_CONCURRENCY = 3;

/** 待克隆的一项：仓库池里的仓库，或一个手输地址。 */
interface CloneItem {
  readonly key: string;
  readonly name: string;
  readonly repository: CloneIntoRepository | undefined;
  readonly url: string | undefined;
  /** 只克隆一个仓库时，用户填的目录名。 */
  readonly directoryName: string | undefined;
}

/** `ssh://` 地址的主机（含端口）；其他写法不参与同批的 SSH 记忆。 */
function sshHost(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "ssh:" ? parsed.host : undefined;
  } catch {
    return undefined;
  }
}

/**
 * [fork] Explorer 工具栏「克隆到此处」：把远程仓库克隆到当前项目选中的目录下
 * （没选中目录 = 项目根）。落点与「新建文件 / 新建文件夹」一致，不注册成新项目。
 * 从仓库池多选时逐个发命令，最多 `CLONE_CONCURRENCY` 个同时进行。
 * 上游接入点只有 AppSidebar.tsx 工具栏里的一行（搜索 `[fork-seam]`），见 doc/fork-seams.md。
 */
export function ExplorerCloneInto({ client, workspaceId, parentPath, disabled, onCreated, onNotice }: {
  /** Explorer 面板自己的文件命令所用的客户端。 */
  client: StudioClient;
  /** Explorer 当前展示的项目；undefined = 没有选中项目。 */
  workspaceId: string | undefined;
  /** 文件树里选中的目录（工作区相对路径）；undefined = 项目根。 */
  parentPath: string | undefined;
  /** 正在新建文件或目录。 */
  disabled?: boolean | undefined;
  /** 全部克隆成功：文件树据此重新读取，参数是第一个新目录的工作区相对路径。 */
  onCreated: (path: string) => void;
  /** 预览模式的演示提示；真实模式不使用。 */
  onNotice?: (message: string) => void;
}) {
  const { t } = useI18n();
  const { preview, marks } = usePreviewMode();
  const executionTarget = useExecutionTarget();
  const view = useConversationView();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [rows, setRows] = useState<readonly CloneIntoRow[] | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  /** 在途命令：克隆项 → requestId，取消时逐个中止。 */
  const activeRequests = useRef(new Map<string, CommandRequestId>());
  const cancelRequested = useRef(false);
  /** 这一批里已判定 SSH 不通的主机。 */
  const sshDownHosts = useRef(new Set<string>());
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  const label = t("forkExt.cloneInto.button");

  /** 每个仓库一个命令、一个 requestId；一个结束就从队列补下一个，单个失败不影响其余。 */
  const cloneAll = async (items: CloneItem[], shared: { workspaceId: WorkspaceId; parentPath: string | undefined; fromBranch: string | undefined; toBranch: string | undefined }): Promise<void> => {
    const queue = [...items];
    const states = new Map<string, CloneIntoRow>(items.map(item => [item.key, { key: item.key, name: item.name, status: "waiting" } as CloneIntoRow]));
    const publish = () => { if (alive.current) setRows([...states.values()]); };
    publish();
    const worker = async (): Promise<void> => {
      for (let item = queue.shift(); item !== undefined; item = queue.shift()) {
        if (cancelRequested.current) {
          states.set(item.key, { key: item.key, name: item.name, status: "cancelled" });
          publish();
          continue;
        }
        states.set(item.key, { key: item.key, name: item.name, status: "running" });
        publish();
        const host = sshHost(item.repository?.urlSsh);
        const skipSsh = host !== undefined && sshDownHosts.current.has(host);
        try {
          const result = await cloneIntoProject({
            client,
            workspaceId: shared.workspaceId,
            url: item.url,
            repository: item.repository,
            skipSsh,
            parentPath: shared.parentPath,
            directoryName: item.directoryName,
            fromBranch: shared.fromBranch,
            toBranch: shared.toBranch,
            onStarted: (requestId) => {
              activeRequests.current.set(item.key, requestId);
              // 命令被接受时用户已经点过取消：立刻中止这一条。
              if (cancelRequested.current) void cancelGitCommand(client, shared.workspaceId, requestId).catch(() => undefined);
            },
          });
          if (host !== undefined && !skipSsh && result.via === "http") sshDownHosts.current.add(host);
          states.set(item.key, { key: item.key, name: item.name, status: "done", path: result.path, via: result.via });
        } catch (cause) {
          states.set(item.key, cancelRequested.current
            ? { key: item.key, name: item.name, status: "cancelled" }
            : { key: item.key, name: item.name, status: "failed", message: hostErrorMessage(cause, t("forkExt.cloneInto.failed")) });
        } finally {
          activeRequests.current.delete(item.key);
        }
        publish();
      }
    };
    await Promise.all(Array.from({ length: Math.min(CLONE_CONCURRENCY, items.length) }, () => worker()));
    if (!alive.current) return;
    setBusy(false);
    const finished = [...states.values()];
    // 没有失败就收起：全部成功，或用户取消了其余的。有失败时留在弹窗里逐行说明。
    if (finished.some(row => row.status === "failed")) return;
    setOpen(false);
    setRows(undefined);
    const first = finished[0];
    if (first?.status === "done") {
      onCreated(first.path);
      // 与文件窗口的「在资源管理器中定位」同一条链路：逐级加载父目录并选中新目录。
      revealWorkspaceFile(view?.document.id ?? "standalone", executionTarget.id, shared.workspaceId, first.path);
    }
  };

  const confirm = async (input: CloneIntoSubmit): Promise<void> => {
    if (workspaceId === undefined) return;
    const count = input.repositories.length + (input.url ? 1 : 0);
    if (preview) {
      // 预览只改本地界面：有演示标记时提示一句落点（To 会新建分支时带上分支名），不调 Host。
      const created = input.toBranch && input.toBranch !== input.fromBranch ? t("forkExt.cloneInto.demoBranch", { branch: input.toBranch }) : "";
      if (marks) {
        const path = count > 1
          ? parentPath ?? t("forkExt.cloneInto.projectRoot")
          : [parentPath, input.directoryName || input.repositories[0]?.name || "repository"].filter(Boolean).join("/");
        onNotice?.(count > 1 ? t("forkExt.cloneInto.demoBatch", { count, path }) : t("forkExt.cloneInto.demo", { path }) + created);
      }
      setOpen(false);
      return;
    }
    const single = count === 1;
    const directoryName = single ? input.directoryName || undefined : undefined;
    const items: CloneItem[] = [
      ...input.repositories.map(entry => ({ key: `pool-${entry.id}`, name: entry.name, repository: { name: entry.name, urlSsh: entry.urlSsh, urlHttp: entry.urlHttp }, url: undefined, directoryName })),
      ...(input.url ? [{ key: "url", name: input.url, repository: undefined, url: input.url, directoryName }] : []),
    ];
    cancelRequested.current = false;
    activeRequests.current.clear();
    sshDownHosts.current.clear();
    setBusy(true);
    setError(undefined);
    await cloneAll(items, { workspaceId: workspaceId as WorkspaceId, parentPath, fromBranch: input.fromBranch || undefined, toBranch: input.toBranch || undefined });
  };

  const cancel = async (): Promise<void> => {
    if (workspaceId === undefined) return;
    cancelRequested.current = true;
    // 还在排队的不再开始；在途的逐个中止。
    setRows(current => current?.map(row => row.status === "waiting" ? { key: row.key, name: row.name, status: "cancelled" } : row));
    const inFlight = [...activeRequests.current.values()];
    const results = await Promise.allSettled(inFlight.map(requestId => cancelGitCommand(client, workspaceId as WorkspaceId, requestId)));
    const failure = results.find(result => result.status === "rejected");
    if (failure?.status === "rejected" && alive.current) setError(hostErrorMessage(failure.reason, t("forkExt.cloneInto.failed")));
  };

  return (
    <>
      <button type="button" className="icon-btn" data-tip={label} aria-label={label} aria-haspopup="dialog" aria-expanded={open}
        disabled={workspaceId === undefined || disabled === true}
        onClick={() => { setError(undefined); setRows(undefined); setOpen(true); }}>
        <Icon name="branch" extra="sm" />
      </button>
      {open && workspaceId !== undefined ? (
        <CloneIntoDialog parentPath={parentPath} rows={rows} busy={busy} error={error}
          onConfirm={input => void confirm(input)} onCancelClone={() => void cancel()}
          onClose={() => { if (!busy) setOpen(false); }} />
      ) : null}
    </>
  );
}
