import { CHAT_WORKSPACE_ID } from "@omp-studio/client-contract";
import { useI18n } from "../i18n";
import { MenuItem } from "../menus";
import type { ProjectHeaderRow } from "../sidebar/directory/types";
import { requestMulticaLink } from "./multicaNavigation";

/**
 * The sidebar project menu's entry for the Multica link. It stays enabled in
 * preview mode so the dialog can be opened and looked at; its confirm button
 * is what preview disables. Remote projects are not supported yet: the records
 * and the conversation all live on the local Host.
 */
export function MulticaLinkMenuItem({ row, anchor }: { row: ProjectHeaderRow; anchor: HTMLElement }) {
  const { t } = useI18n();
  if (row.workspaceId === CHAT_WORKSPACE_ID) return null;
  const reason = row.targetId !== null ? t("forkExt.multica.remoteUnsupported") : undefined;
  return <MenuItem icon="issue" disabled={!!reason} title={reason}
    onClick={() => requestMulticaLink({
      workspaceId: row.workspaceId,
      name: row.workspaceName,
      root: row.project.root ?? "",
      unavailable: row.project.unavailable === true,
      anchor,
    })}>
    {t("forkExt.multica.linkProject")}
  </MenuItem>;
}
