import { useEffect, useRef, useState } from "react";
import type { MulticaProject, WorkspaceId } from "@omp-studio/client-contract";
import { MenuEntries, Popover, type BrowserMenuEntry } from "../fileBrowser/FileBrowserChrome";
import { hostErrorMessage } from "../hostError";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import { usePreviewMode } from "../preview/PreviewContext";
import { previewMulticaProjects } from "../preview/multicaPreview";
import { multicaProjectUrl, openIssueCount, retryLinkResources } from "./multicaLink";
import { multicaLinks, projectLinkOf, useMulticaLinks } from "./multicaLinksStore";
import { requestMulticaIssue } from "./multicaNavigation";
import "./multicaLink.css";

/**
 * The actions on a project's Multica link, opened from the project row's menu:
 * open the issues panel, open the project in the embedded Multica page, retry
 * a remote that did not attach, or unlink. Unlinking removes the local record
 * only; the Multica project stays.
 */
export function MulticaLinkPopover({ anchor, workspaceId, unavailable, onOpenIssues, onClose }: {
  anchor: HTMLElement;
  workspaceId: WorkspaceId;
  unavailable: boolean;
  /** Makes the project the current one and reveals the issues panel. */
  onOpenIssues(): void;
  onClose(): void;
}) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const copy = (cn: string, en: string) => zh ? cn : en;
  const { preview, marks } = usePreviewMode();
  const link = projectLinkOf(useMulticaLinks(), workspaceId);
  const [project, setProject] = useState<MulticaProject>();
  const [busy, setBusy] = useState<"retry" | "unlink">();
  const [failure, setFailure] = useState<unknown>();
  const working = useRef(false);

  useEffect(() => {
    if (!link) return;
    let live = true;
    const client = multicaLinks().client;
    if (preview || !client) {
      setProject(previewMulticaProjects.find(entry => entry.id === link.projectId));
      return;
    }
    void client.query("multica.projects.list", {})
      .then(page => { if (live) setProject(page.projects.find(entry => entry.id === link.projectId)); }, () => { /* the name is optional */ });
    return () => { live = false; };
  }, [link, preview]);

  const close = () => onClose();
  const previewReason = preview ? copy(marks ? "预览模式不能修改关联" : "当前不可用", marks ? "Links cannot be changed in preview" : "Unavailable") : undefined;
  const busyReason = busy !== undefined ? copy("正在处理…", "Working…") : undefined;

  const run = async (kind: "retry" | "unlink", action: () => Promise<void>) => {
    const client = multicaLinks().client;
    if (!client || !link || working.current) return;
    working.current = true;
    setBusy(kind);
    setFailure(undefined);
    try {
      await action();
      close();
    } catch (cause) {
      setFailure(cause);
    } finally {
      working.current = false;
      setBusy(undefined);
    }
  };

  const retry = () => run("retry", async () => {
    const client = multicaLinks().client!;
    await retryLinkResources(client, link!, input => multicaLinks().save(input));
  });
  const unlink = () => run("unlink", async () => {
    await multicaLinks().remove({ kind: "project", workspaceId: link!.workspaceId });
  });
  const openInMultica = async () => {
    const client = multicaLinks().client;
    if (preview || !client || !link) return;
    working.current = true;
    setBusy("retry");
    setFailure(undefined);
    try {
      const [appUrl, workspaces] = await Promise.all([client.query("multica.appUrl.get", {}), client.query("multica.workspaces.list", {})]);
      const slug = workspaces.workspaces.find(entry => entry.id === link.multicaWorkspaceId)?.slug;
      const url = multicaProjectUrl(appUrl.url, slug, link.projectId);
      if (url) {
        requestMulticaIssue(url);
        close();
      } else {
        setFailure(new Error(copy("没有可用的 Multica 页面地址", "There is no Multica page address to open")));
      }
    } catch (cause) {
      setFailure(cause);
    } finally {
      working.current = false;
      setBusy(undefined);
    }
  };

  if (!link) return null;
  const warnings = link.warnings ?? [];
  const remoteMissing = warnings.includes("remote");
  const directoryMissing = warnings.includes("local_directory");
  const remote = link.resources.find(entry => entry.type === "github_repo");
  const localDirectory = link.resources.find(entry => entry.type === "local_directory");

  const entries: BrowserMenuEntry[] = [];
  entries.push({ id: "head", content: <div className="ml-pop-head">
    <strong>{project?.name ?? copy("Multica 项目", "Multica project")}</strong>
    <span className="ml-pop-meta">{[
      project ? copy(`${openIssueCount(project)} 个未完成`, `${openIssueCount(project)} open`) : null,
      remote?.branchHint ? copy(`默认分支 ${remote.branchHint}`, `Default branch ${remote.branchHint}`) : null,
    ].filter(Boolean).join(" · ")}</span>
    {remote ? <code className="ml-pop-remote">{remote.url}</code> : null}
    {localDirectory ? <code className="ml-pop-remote">{localDirectory.localPath}</code> : null}
    {remoteMissing ? <span className="ml-pop-warn">{copy("远端没有挂上。重试只重做这一步，不会重复建项目。", "The remote did not attach. Retrying runs only that step; the project is not created again.")}</span> : null}
    {directoryMissing ? <span className="ml-pop-warn">{copy("本地目录没有挂上。重试只重做这一步，不会重复建项目。", "The local directory did not attach. Retrying runs only that step; the project is not created again.")}</span> : null}
    {unavailable ? <span className="ml-pop-warn">{copy("本地目录不可用。关联保留，目录回来后照常使用。", "The local folder is unavailable. The link is kept and works again once the folder is back.")}</span> : null}
  </div> });
  entries.push({ icon: "issue", label: copy("打开任务面板", "Open issues panel"), run: () => { onOpenIssues(); close(); } });
  entries.push({ icon: "external", label: copy("在 Multica 打开", "Open in Multica"), disabled: previewReason ?? busyReason, run: () => { void openInMultica(); } });
  if (remoteMissing || directoryMissing) {
    entries.push({ icon: "refresh", label: copy("重试挂载", "Retry attaching"), disabled: previewReason ?? busyReason, run: retry });
  }
  entries.push("sep", { icon: "x", label: copy("解除关联", "Unlink"), danger: true, disabled: previewReason ?? busyReason, run: unlink });

  return <Popover anchor={anchor} label={copy("Multica 项目关联", "Multica project link")} className="multica-link-pop"
    onClose={() => { if (!working.current) close(); }}>
    <MenuEntries entries={entries} onClose={() => { if (!working.current) close(); }} />
    {failure !== undefined ? <div className="ml-pop-error" role="alert"><Icon name="alert" extra="sm" />{hostErrorMessage(failure, copy("操作失败", "The action failed"))}</div> : null}
  </Popover>;
}
