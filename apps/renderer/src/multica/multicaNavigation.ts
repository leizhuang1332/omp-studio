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

export const MULTICA_LINK_EVENT = "omp:multica-link";

/** What the shell needs to show a project's Multica link: the project row's facts and the element to anchor to. */
export interface MulticaLinkRequest {
  readonly workspaceId: string;
  readonly name: string;
  readonly root: string;
  readonly unavailable: boolean;
  readonly anchor: HTMLElement;
}

/**
 * Ask the shell to show a local project's Multica link. The shell opens the
 * link dialog when the project is not linked and the link actions when it is.
 * A window event, because the sidebar menu has no callback that reaches the shell.
 */
export function requestMulticaLink(request: MulticaLinkRequest): void {
  window.dispatchEvent(new CustomEvent(MULTICA_LINK_EVENT, { detail: request }));
}
