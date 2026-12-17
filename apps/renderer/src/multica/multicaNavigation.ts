import { activityHub } from "../notifications/activityStore";

export const MULTICA_OPEN_EVENT = "omp:multica-open";

let pendingUrl: string | null = null;

/** Ask the workbench Multica page to open this issue and switch to that route. */
export function requestMulticaIssue(url: string): void {
  pendingUrl = url;
  window.dispatchEvent(new CustomEvent(MULTICA_OPEN_EVENT, { detail: { url } }));
  activityHub.navigate({ route: "multica" });
}

/** Read and clear a request made before the Multica page mounted. */
export function consumePendingMulticaUrl(): string | null {
  const url = pendingUrl;
  pendingUrl = null;
  return url;
}
