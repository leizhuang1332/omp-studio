import { setSettingsIntent } from "../pageIntents";

/** 请求打开设置「仓库池」分组的窗口事件；监听方在 AppSidebar 的 fork 接缝里，那里才有 onRoute。 */
export const REPO_POOL_SETTINGS_EVENT = "omp:repo-pool-settings";

/** 克隆弹窗里的「管理仓库池…」：文件面板拿不到导航回调，经窗口事件转给侧栏。 */
export function requestRepoPoolSettings(): void {
  setSettingsIntent("repoPool");
  window.dispatchEvent(new CustomEvent(REPO_POOL_SETTINGS_EVENT));
}
