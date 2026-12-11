import { useCallback, useRef, useState } from "react";
import type { WorkspaceId } from "@omp-studio/client-contract";

import { hostErrorMessage } from "../../hostError";
import { useI18n } from "../../i18n";
import type { ClientStateSource } from "../../workbench/types";
import { gitExecute } from "./gitExecute";
import { ACTIONS, ActionBlocked, type ActionContext, type ActionId, type ActionRequest, type ActionValues } from "./operations";

export interface GitActionState {
  /** 打开着的对话框。 */
  readonly dialog: ActionRequest | undefined;
  readonly running: boolean;
  /** 只在对话框里显示的失败原因。 */
  readonly error: string | undefined;
  /** 上一项操作成功之后的那句话，例如「完成：重命名分支」。 */
  readonly notice: string | undefined;
  readonly open: (id: ActionId, target: string) => void;
  readonly close: () => void;
  readonly confirm: (values: ActionValues, context: ActionContext, onDone: () => void) => Promise<void>;
  readonly dismissNotice: () => void;
}

/**
 * [fork] 写操作的流程：打开对话框 → 确认 → 经 actions/gitExecute.ts 交给上游 → 成功后刷新。
 * 失败（上游拒绝，或者仓库的状态不够）时对话框留着，把原因说清楚。对话框关掉之后才回来的结果不再显示。
 */
export function useGitAction(client: ClientStateSource, workspaceId: WorkspaceId | undefined): GitActionState {
  const { t } = useI18n();
  const [dialog, setDialog] = useState<ActionRequest | undefined>(undefined);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const generation = useRef(0);

  const close = useCallback(() => {
    generation.current += 1;
    setDialog(undefined);
    setRunning(false);
    setError(undefined);
  }, []);

  const open = useCallback((id: ActionId, target: string) => {
    setError(undefined);
    setDialog({ spec: ACTIONS[id], target });
  }, []);

  const confirm = useCallback(async (values: ActionValues, context: ActionContext, onDone: () => void) => {
    if (dialog === undefined) return;
    const mine = ++generation.current;
    setRunning(true);
    setError(undefined);
    try {
      const operation = dialog.spec.build(values, dialog.target, context);
      if (operation === undefined) return;
      await gitExecute(client, workspaceId, operation);
      if (mine !== generation.current) return;
      setDialog(undefined);
      setNotice(t("forkExt.ideaGit.actionDone", { message: t(`forkExt.ideaGit.actions.${dialog.spec.id}`) }));
      onDone();
    } catch (cause) {
      if (mine !== generation.current) return;
      if (cause instanceof ActionBlocked) {
        setError(t(`forkExt.ideaGit.${cause.reason}`));
        return;
      }
      // 上游没做成：仓库可能已经变了（比如合并停在了冲突上），刷新之后面板马上能看出来。
      setError(hostErrorMessage(cause, String(cause)));
      onDone();
    } finally {
      if (mine === generation.current) setRunning(false);
    }
  }, [dialog, client, workspaceId, t]);

  const dismissNotice = useCallback(() => setNotice(undefined), []);

  return { dialog, running, error, notice, open, close, confirm, dismissNotice };
}
