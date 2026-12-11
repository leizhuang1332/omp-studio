import { createContext, useContext, type ReactNode } from "react";
import type { ActionId } from "./operations";

export interface ActionsApi {
  /** 打开一项操作的对话框；`target` 是它针对的分支、标签或提交。 */
  readonly open: (id: ActionId, target: string) => void;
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
