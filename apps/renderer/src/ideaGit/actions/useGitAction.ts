import { useCallback, useRef, useState } from "react";
import type { GitOperation, WorkspaceId } from "@omp-studio/client-contract";

import { hostErrorMessage } from "../../hostError";
import { useI18n } from "../../i18n";
import type { ClientStateSource } from "../../workbench/types";
import { gitExecute } from "./gitExecute";
import { ACTIONS, ActionBlocked, type ActionContext, type ActionId, type ActionRepository, type ActionRequest, type ActionResult, type ActionValues } from "./operations";

export interface GitActionState {
  /** 打开着的对话框。 */
  readonly dialog: ActionRequest | undefined;
  readonly running: boolean;
  /** 这个对话框里各个仓库上一轮的结果。成功的那些再按一次也不重发；失败的留在对话框里，写明原因。 */
  readonly results: readonly ActionResult[];
  /** 上一项操作全部成功之后的那句话，例如「完成：重命名分支」。 */
  readonly notice: string | undefined;
  readonly open: (id: ActionId, target: string, repositories: readonly ActionRepository[], values?: ActionValues) => void;
  readonly close: () => void;
  /**
   * 按顺序对每个仓库各发一次，逐个收集结果。`contextOf` 给出每个仓库发起操作时的样子。
   * 全部成功关掉对话框；有失败的留着。只要有一个仓库真的发出去过就调 `onDone`（仓库可能已经变了，要刷新）。
   */
  readonly confirm: (values: ActionValues, repositories: readonly ActionRepository[], contextOf: (repository: ActionRepository) => ActionContext, onDone: () => void) => Promise<void>;
  readonly dismissNotice: () => void;
}

/**
 * [fork] 写操作的流程：打开对话框 → 确认 → 经 actions/gitExecute.ts 交给上游 → 成功后刷新。
 * 一项操作可以落在好几个仓库上（adrs/007）：按顺序逐个执行、逐个汇报，成功的不再重发。
 * 失败（上游拒绝，或者仓库的状态不够）时对话框留着，把原因说清楚。对话框关掉之后才回来的结果不再显示。
 */
export function useGitAction(client: ClientStateSource, workspaceId: WorkspaceId | undefined): GitActionState {
  const { t } = useI18n();
  const [dialog, setDialog] = useState<ActionRequest | undefined>(undefined);
  const [running, setRunning] = useState(false);
  const [results, setResults] = useState<readonly ActionResult[]>([]);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const generation = useRef(0);

  const close = useCallback(() => {
    generation.current += 1;
    setDialog(undefined);
    setRunning(false);
    setResults([]);
  }, []);

  const open = useCallback((id: ActionId, target: string, repositories: readonly ActionRepository[], values?: ActionValues) => {
    setResults([]);
    setDialog({ spec: ACTIONS[id], target, repositories, ...(values === undefined ? {} : { values }) });
  }, []);

  const confirm = useCallback(async (values: ActionValues, repositories: readonly ActionRepository[], contextOf: (repository: ActionRepository) => ActionContext, onDone: () => void) => {
    const request = dialog;
    if (request === undefined) return;
    const mine = ++generation.current;
    setRunning(true);
    // 上一轮的结果留着：成功的仓库下面按它跳过，收尾时按仓库替换。
    const settled: ActionResult[] = [];
    let executed = false;
    try {
      // 成功过的仓库不再重发。
      for (const repository of repositories) {
        if (results.find(result => result.key === repository.key && result.succeeded) !== undefined) continue;
        let operation: GitOperation | undefined;
        try {
          operation = request.spec.build(values, repository.target ?? request.target, contextOf(repository));
        } catch (cause) {
          // 这个仓库的状态不够（比如没有版本号）：只对它报原因，别的仓库照做。
          settled.push({ key: repository.key, label: repository.label, succeeded: false, message: cause instanceof ActionBlocked ? t(`forkExt.ideaGit.${cause.reason}`) : hostErrorMessage(cause, String(cause)) });
          continue;
        }
        // 必填项没填：什么都不做。
        if (operation === undefined) continue;
        try {
          await gitExecute(client, workspaceId, repository.root, operation);
          settled.push({ key: repository.key, label: repository.label, succeeded: true, message: undefined });
        } catch (cause) {
          settled.push({ key: repository.key, label: repository.label, succeeded: false, message: hostErrorMessage(cause, String(cause)) });
        }
        // 上游没做成，仓库也可能已经变了（比如合并停在了冲突上），所以失败也算执行过。
        executed = true;
        if (mine !== generation.current) return;
      }
    } finally {
      if (mine === generation.current) setRunning(false);
    }
    if (mine !== generation.current) return;
    setResults(previous => [...previous.filter(result => !settled.some(next => next.key === result.key)), ...settled]);
    if (executed) onDone();
    if (settled.some(result => !result.succeeded)) return;
    setDialog(undefined);
    if (executed) setNotice(t("forkExt.ideaGit.actionDone", { message: t(`forkExt.ideaGit.actions.${request.spec.id}`) }));
  }, [dialog, results, client, workspaceId, t]);

  const dismissNotice = useCallback(() => setNotice(undefined), []);

  return { dialog, running, results, notice, open, close, confirm, dismissNotice };
}
