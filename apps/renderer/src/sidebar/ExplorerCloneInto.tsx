import { useEffect, useRef, useState } from "react";
import type { CommandRequestId, StudioClient, WorkspaceId } from "@omp-studio/client-contract";
import { useConversationView } from "../conversationWorkspace/Context";
import { revealWorkspaceFile } from "../fileBrowser/fileBrowserLinks";
import { hostErrorMessage } from "../hostError";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import { usePreviewMode } from "../preview/PreviewContext";
import { useExecutionTarget } from "../workspaces/ExecutionTargets";
import { CloneIntoDialog, type CloneIntoSubmit } from "./CloneIntoDialog";
import { cancelGitCommand, cloneIntoProject } from "./cloneIntoProject";

/**
 * [fork] Explorer 工具栏「克隆到此处」：把远程仓库克隆到当前项目选中的目录下
 * （没选中目录 = 项目根）。落点与「新建文件 / 新建文件夹」一致，不注册成新项目。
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
  /** 克隆成功：文件树据此重新读取，参数是新目录的工作区相对路径。 */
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
  const [error, setError] = useState<string | undefined>(undefined);
  const activeRequest = useRef<CommandRequestId | undefined>(undefined);
  const cancelRequested = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  const label = t("forkExt.cloneInto.button");

  const confirm = async (input: CloneIntoSubmit): Promise<void> => {
    if (workspaceId === undefined) return;
    if (preview) {
      // 预览只改本地界面：有演示标记时提示一句落点（To 会新建分支时带上分支名），不调 Host。
      const created = input.toBranch && input.toBranch !== input.fromBranch ? t("forkExt.cloneInto.demoBranch", { branch: input.toBranch }) : "";
      if (marks) onNotice?.(t("forkExt.cloneInto.demo", { path: [parentPath, input.directoryName || "repository"].filter(Boolean).join("/") }) + created);
      setOpen(false);
      return;
    }
    cancelRequested.current = false;
    activeRequest.current = undefined;
    setBusy(true);
    setError(undefined);
    try {
      const path = await cloneIntoProject({
        client,
        workspaceId: workspaceId as WorkspaceId,
        url: input.url,
        parentPath,
        directoryName: input.directoryName || undefined,
        fromBranch: input.fromBranch || undefined,
        toBranch: input.toBranch || undefined,
        onStarted: (requestId) => { activeRequest.current = requestId; },
      });
      if (!alive.current) return;
      setOpen(false);
      onCreated(path);
      // 与文件窗口的「在资源管理器中定位」同一条链路：逐级加载父目录并选中新目录。
      revealWorkspaceFile(view?.document.id ?? "standalone", executionTarget.id, workspaceId, path);
    } catch (cause) {
      if (!alive.current) return;
      // 用户主动取消时克隆的回执也会失败：这不是错误，直接收起对话框。
      if (cancelRequested.current) setOpen(false);
      else setError(hostErrorMessage(cause, t("forkExt.cloneInto.failed")));
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const cancel = async (): Promise<void> => {
    const requestId = activeRequest.current;
    if (workspaceId === undefined || requestId === undefined) return;
    cancelRequested.current = true;
    try {
      await cancelGitCommand(client, workspaceId as WorkspaceId, requestId);
    } catch (cause) {
      cancelRequested.current = false;
      if (alive.current) setError(hostErrorMessage(cause, t("forkExt.cloneInto.failed")));
    }
  };

  return (
    <>
      <button type="button" className="icon-btn" data-tip={label} aria-label={label} aria-haspopup="dialog" aria-expanded={open}
        disabled={workspaceId === undefined || disabled === true}
        onClick={() => { setError(undefined); setOpen(true); }}>
        <Icon name="branch" extra="sm" />
      </button>
      {open && workspaceId !== undefined ? (
        <CloneIntoDialog parentPath={parentPath} busy={busy} error={error}
          onConfirm={input => void confirm(input)} onCancelClone={() => void cancel()}
          onClose={() => { if (!busy) setOpen(false); }} />
      ) : null}
    </>
  );
}
