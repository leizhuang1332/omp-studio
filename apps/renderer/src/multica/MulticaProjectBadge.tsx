import { CHAT_WORKSPACE_ID } from "@omp-studio/client-contract";
import { useI18n } from "../i18n";
import { projectLinkOf, useMulticaLinks } from "./multicaLinksStore";
import "./multicaLink.css";

/**
 * The mark on a sidebar project row that says the project stands for a Multica
 * project. An indicator, like the row's other flags: the actions live in the
 * row's menu, which is where the row shows actions on hover.
 * `!` means the link needs attention: the remote did not attach, or the local
 * folder is missing. The link itself is kept in both cases.
 */
export function MulticaProjectBadge({ workspaceId, unavailable }: { workspaceId: string; unavailable: boolean }) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const link = projectLinkOf(useMulticaLinks(), workspaceId);
  if (workspaceId === CHAT_WORKSPACE_ID || !link) return null;
  const warnings = link.warnings ?? [];
  const remoteMissing = warnings.includes("remote");
  const directoryMissing = warnings.includes("local_directory");
  const attention = warnings.length > 0 || unavailable;
  const missingLabel = remoteMissing && directoryMissing ? (zh ? "远端和本地目录都没有挂上" : "The remote and local directory did not attach")
    : remoteMissing ? (zh ? "远端没有挂上" : "The remote did not attach")
      : (zh ? "本地目录没有挂上" : "The local directory did not attach");
  const tip = !attention ? (zh ? "已关联 Multica 项目" : "Linked to a Multica project")
    : unavailable ? (zh ? "已关联 Multica 项目。本地目录不可用，关联保留。" : "Linked to a Multica project. The local folder is unavailable; the link is kept.")
      : (zh ? `已关联 Multica 项目。${missingLabel}，可以在菜单里重试。` : `Linked to a Multica project. ${missingLabel}; retry it from the menu.`);
  return <span className="multica-link-badge" role="img" data-tone={attention ? "warn" : "ok"} data-tip={tip} aria-label={tip}>
    {attention ? "!" : "M"}
  </span>;
}
