import { createContext, useContext, type ReactNode } from "react";
import type { ActionId, ActionRepository, ActionTarget, ActionValues } from "./operations";

export interface ActionsApi {
  /**
   * 打开一项操作的对话框；`target` 是它针对的分支、标签或提交，`targets` 是它可能落在的单元（adrs/007：合成的分支节点先选目标仓库）。
   * 面板把单元换成候选仓库。`values` 是输入框里先填好的值，比如从一个分支上推送时它的远程和分支。
   */
  readonly open: (id: ActionId, target: string, targets: readonly ActionTarget[], values?: ActionValues) => void;
  /** 演示模式没有桌面桥，写操作一律不开放。 */
  readonly enabled: boolean;
}

export const ActionsContext = createContext<ActionsApi | undefined>(undefined);

export function ActionsProvider({ api, children }: { readonly api: ActionsApi; readonly children: ReactNode }) {
  return <ActionsContext.Provider value={api}>{children}</ActionsContext.Provider>;
}

/** 没有 Provider（比如单独测试某个面板）时返回 undefined，调用方就不画出操作入口。 */
export function useActions(): ActionsApi | undefined {
  return useContext(ActionsContext);
}
