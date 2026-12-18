import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { WorkspaceFileNode } from "@omp-studio/client-contract";
import type { RepoPoolEntry } from "../../../desktop/src/repo-pool-shared";
import { hostErrorMessage } from "../hostError";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import type { I18nContextValue } from "../i18n/types";
import { useRepoPoolEntries } from "../repoPool/useRepoPoolEntries";
import { RepoPicker, type RepoPickerHandle } from "./RepoPicker";
import "./cloneInto.css";

/** 用户在对话框里填的内容；分支名留空时的含义见各自的 placeholder。 */
export interface CloneIntoSubmit {
  /** 仓库池里选中的仓库，按选择顺序。 */
  readonly repositories: readonly RepoPoolEntry[];
  /**
   * 没选仓库时输入框里留下的文字：当作一个手输地址。
   * 已选仓库时输入框只用来筛选，这里为空。
   */
  readonly url: string;
  /** 目录名；只在只克隆一个仓库时生效。 */
  readonly directoryName: string;
  readonly fromBranch: string;
  readonly toBranch: string;
  /** 接收克隆的项目内目录（工作区相对路径）；undefined = 项目根。 */
  readonly parentPath: string | undefined;
}

/** 克隆进度事件里与显示有关的部分；由 `operation.progress` 按 requestId 归到某一行。 */
export interface CloneIntoProgress {
  /** `preparing` / `receiving` / `resolving` / `checkout`，来自 Host 的 `cloning.<phase>`。 */
  readonly phase: string;
  readonly percent?: number | undefined;
  readonly receivedBytes?: number | undefined;
}

/** 批量克隆里一行的状态，由 ExplorerCloneInto 维护。 */
export type CloneIntoRow =
  | { readonly key: string; readonly name: string; readonly status: "waiting" }
  | { readonly key: string; readonly name: string; readonly status: "running"; readonly progress?: CloneIntoProgress | undefined }
  | { readonly key: string; readonly name: string; readonly status: "done"; readonly path: string; readonly via: "ssh" | "http" | undefined }
  | { readonly key: string; readonly name: string; readonly status: "failed"; readonly message: string }
  | { readonly key: string; readonly name: string; readonly status: "cancelled" };

function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

const PHASE_KEYS: Record<string, string> = {
  preparing: "phasePreparing",
  receiving: "phaseReceiving",
  resolving: "phaseResolving",
  checkout: "phaseCheckout",
};

const rowText = (row: CloneIntoRow, t: I18nContextValue["t"]): string => {
  const P = "forkExt.cloneInto.batch";
  switch (row.status) {
    case "waiting": return t(`${P}.waiting`);
    case "running": {
      if (row.progress === undefined) return t(`${P}.running`);
      const phase = t(`${P}.${PHASE_KEYS[row.progress.phase] ?? "phaseReceiving"}`);
      const size = row.progress.receivedBytes === undefined ? "" : ` · ${formatBytes(row.progress.receivedBytes)}`;
      return row.progress.percent === undefined
        ? `${phase}${size}`
        : t(`${P}.runningProgress`, { phase, percent: row.progress.percent, size });
    }
    case "done": return row.via ? t(`${P}.doneVia`, { path: row.path, via: row.via }) : t(`${P}.done`, { path: row.path });
    case "failed": return t(`${P}.failed`, { message: row.message });
    case "cancelled": return t(`${P}.cancelled`);
  }
};

/**
 * [fork] Explorer「克隆到此处」的输入框：仓库（从仓库池多选，或手输地址）、可选目录名、
 * From / To 分支名，并写明会落到哪个目录；开始后逐行显示克隆进度。
 * 外壳、焦点圈定与 Esc 行为照 MoveProjectDialog；预览与真实模式共用。
 */
export function CloneIntoDialog({ parentPath, rows, busy, error, loadDirectories, onConfirm, onCancelClone, onClose }: {
  /** 文件树里选中的目录（工作区相对路径）；undefined = 项目根。 */
  parentPath: string | undefined;
  /** 批量克隆的逐行状态；undefined = 还没开始。 */
  rows: readonly CloneIntoRow[] | undefined;
  busy: boolean;
  error?: string | undefined;
  /** 列出项目内某个目录（undefined = 项目根）的节点；预览与真实模式各注入一份。 */
  loadDirectories: (path: string | undefined) => Promise<readonly WorkspaceFileNode[]>;
  onConfirm: (input: CloneIntoSubmit) => void;
  /** 中止在途的克隆；还有排队中的仓库时按钮写成「取消剩余的克隆」。 */
  onCancelClone: () => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const pool = useRepoPoolEntries();
  const id = useId();
  const [repositories, setRepositories] = useState<readonly RepoPoolEntry[]>([]);
  const [text, setText] = useState("");
  const [directoryName, setDirectoryName] = useState("");
  const [fromBranch, setFromBranch] = useState("");
  const [toBranch, setToBranch] = useState("");
  const [destination, setDestination] = useState<string | undefined>(parentPath || undefined);
  const [browsing, setBrowsing] = useState(false);
  const [browsePath, setBrowsePath] = useState<string | undefined>(undefined);
  const [directories, setDirectories] = useState<readonly WorkspaceFileNode[] | null>(null);
  const [browseError, setBrowseError] = useState<string | undefined>(undefined);
  const picker = useRef<RepoPickerHandle>(null);
  const form = useRef<HTMLFormElement>(null);
  // 已选仓库时输入框只是筛选关键字，不再当成一个手输地址。
  const typedUrl = repositories.length ? "" : text.trim();
  // 这次要克隆的仓库数：选中的，加上输入框里可能留下的手输地址。
  const count = repositories.length + (typedUrl ? 1 : 0);
  const ready = count > 0;
  // 克隆结束但有失败或取消：只留「关闭」。
  const finished = rows !== undefined && !busy && rows.some((row) => row.status !== "done");
  const locked = busy || finished;
  const ofStatus = (status: CloneIntoRow["status"]): number => rows?.filter((row) => row.status === status).length ?? 0;
  // 窗口已经给了标题栏、Esc 和 Tab 圈定；内容只管字段和批量进度。
  useLayoutEffect(() => { picker.current?.focus(); }, []);
  useLayoutEffect(() => { if (busy) form.current?.focus(); }, [busy]);
  useEffect(() => { if (locked) setBrowsing(false); }, [locked]);
  useEffect(() => {
    if (!browsing) return;
    let current = true;
    setDirectories(null);
    setBrowseError(undefined);
    loadDirectories(browsePath).then(
      nodes => { if (current) setDirectories(nodes.filter(node => node.type === "dir")); },
      error => { if (current) setBrowseError(hostErrorMessage(error, t("forkExt.cloneInto.destinationLoadFailed"))); },
    );
    return () => { current = false; };
  }, [browsing, browsePath, loadDirectories, t]);
  const openDestinationPicker = () => {
    if (locked) return;
    setBrowsePath(destination);
    setBrowsing(true);
  };
  const pickDestination = () => {
    setDestination(browsePath);
    setBrowsing(false);
  };
  const destinationSegments = browsePath ? browsePath.split("/") : [];
  const parentBrowsePath = destinationSegments.length ? destinationSegments.slice(0, -1).join("/") || undefined : undefined;

  return <form ref={form} tabIndex={-1} className="clone-into-dialog clone-into-content" aria-busy={busy}
      aria-labelledby={id + "-title"} aria-describedby={id + "-destination"}
      onSubmit={event => {
        event.preventDefault();
        if (!locked && ready) onConfirm({ repositories, url: typedUrl, directoryName: directoryName.trim(), fromBranch: fromBranch.trim(), toBranch: toBranch.trim(), parentPath: destination });
      }}
      onKeyDown={event => {
        if (event.key !== "Escape") return;
        // 先收起落点选择器，不关整个弹框。
        if (browsing) { event.preventDefault(); event.stopPropagation(); setBrowsing(false); return; }
        // 停靠层的 Esc 关窗口；忙的时候先中止在途克隆，不直接关掉。
        event.stopPropagation();
        if (busy) { event.preventDefault(); onCancelClone(); }
        else onClose();
      }}>
      <div className="create-project-head clone-into-head">
        <span className="clone-into-icon" aria-hidden="true"><Icon name="branch" /></span>
        <div className="clone-into-title">
          <h2 id={id + "-title"}>{t("forkExt.cloneInto.dialogTitle")}</h2>
          <div className="clone-into-destination-row">
            <p id={id + "-destination"} className="create-branch-sub">{t("forkExt.cloneInto.destination", { path: destination ?? t("forkExt.cloneInto.projectRoot") })}</p>
            <button type="button" className="btn outline clone-into-destination-change" disabled={locked} aria-expanded={browsing}
              onClick={() => { if (browsing) setBrowsing(false); else openDestinationPicker(); }}>
              <Icon name="folder" extra="sm" />{t("forkExt.cloneInto.destinationChange")}
            </button>
          </div>
          {browsing ? (
            <div className="clone-into-dest-picker" role="group" aria-label={t("forkExt.cloneInto.destinationPickerTitle")}>
              <div className="clone-into-dest-bar">
                <button type="button" className="btn outline clone-into-dest-up" disabled={browsePath === undefined}
                  onClick={() => setBrowsePath(parentBrowsePath)}>
                  {t("forkExt.cloneInto.destinationUp")}
                </button>
                <nav className="clone-into-dest-crumbs" aria-label={t("forkExt.cloneInto.destinationCrumbs")}>
                  <button type="button" className="clone-into-dest-crumb" aria-current={browsePath === undefined ? "location" : undefined}
                    onClick={() => setBrowsePath(undefined)}>{t("forkExt.cloneInto.destinationRoot")}</button>
                  {destinationSegments.map((segment, index) => {
                    const path = destinationSegments.slice(0, index + 1).join("/");
                    return <span key={path} className="clone-into-dest-crumb-wrap">
                      <span aria-hidden="true" className="clone-into-dest-sep">/</span>
                      <button type="button" className="clone-into-dest-crumb" aria-current={path === browsePath ? "location" : undefined}
                        onClick={() => setBrowsePath(path)}>{segment}</button>
                    </span>;
                  })}
                </nav>
              </div>
              <ul className="clone-into-dest-list" aria-label={t("forkExt.cloneInto.destinationPickerTitle")}>
                {directories === null && browseError === undefined ? <li className="clone-into-dest-note" role="status">{t("forkExt.cloneInto.destinationLoading")}</li> : null}
                {browseError ? <li className="clone-into-dest-note clone-into-dest-error" role="alert"><Icon name="alert" extra="sm" />{browseError}</li> : null}
                {directories?.map(node => (
                  <li key={node.path}>
                    <button type="button" className="clone-into-dest-row" onClick={() => setBrowsePath(node.path)}>
                      <Icon name="folder" extra="sm" /><span>{node.name}</span>
                    </button>
                  </li>
                ))}
                {directories !== null && directories.length === 0 ? <li className="clone-into-dest-note">{t("forkExt.cloneInto.destinationEmpty")}</li> : null}
              </ul>
              <div className="clone-into-dest-foot">
                <button type="button" className="btn outline" onClick={() => setBrowsing(false)}>{t("common.cancel")}</button>
                <button type="button" className="btn solid primary" disabled={browseError !== undefined} onClick={pickDestination}>
                  {t("forkExt.cloneInto.destinationSelect")}
                </button>
              </div>
            </div>
          ) : null}
        </div>
      </div>
      <div className="create-project-body">
        <div className="clone-into-fields">
          <div className="clone-into-field">
            <label className="clone-into-label" htmlFor={id + "-repo"}>{t("forkExt.cloneInto.picker.label")}</label>
            <RepoPicker id={id + "-repo"} ref={picker} pool={pool} value={repositories} onChange={setRepositories} text={text} onTextChange={setText}
              disabled={locked} describedBy={[id + "-hint", id + "-branch-hint"].join(" ")} />
          </div>
          {count <= 1 ? (
            <label className="clone-into-field">
              <span className="clone-into-label">{t("forkExt.cloneInto.nameLabel")}</span>
              <span className="clone-into-input">
                <Icon name="folder" />
                <input type="text" value={directoryName} disabled={locked} autoComplete="off" spellCheck={false}
                  placeholder={t("forkExt.cloneInto.namePlaceholder")}
                  onChange={event => setDirectoryName(event.target.value)} />
              </span>
            </label>
          ) : null}
          <div className="clone-into-branches">
            <label className="clone-into-field">
              <span className="clone-into-label">{t("forkExt.cloneInto.fromLabel")}</span>
              <span className="clone-into-input">
                <Icon name="branch" />
                <input type="text" value={fromBranch} disabled={locked} autoComplete="off" spellCheck={false}
                  aria-describedby={id + "-branch-hint"} placeholder={t("forkExt.cloneInto.fromPlaceholder")}
                  onChange={event => setFromBranch(event.target.value)} />
              </span>
            </label>
            <label className="clone-into-field">
              <span className="clone-into-label">{t("forkExt.cloneInto.toLabel")}</span>
              <span className="clone-into-input">
                <Icon name="branch" />
                <input type="text" value={toBranch} disabled={locked} autoComplete="off" spellCheck={false}
                  aria-describedby={id + "-branch-hint"} placeholder={t("forkExt.cloneInto.toPlaceholder")}
                  onChange={event => setToBranch(event.target.value)} />
              </span>
            </label>
          </div>
        </div>
        <p id={id + "-hint"} className="create-branch-hint">{t("forkExt.cloneInto.hint")}</p>
        <p id={id + "-branch-hint"} className="create-branch-hint">{t("forkExt.cloneInto.branchHint")}{count > 1 ? " " + t("forkExt.cloneInto.branchHintAll") : ""}</p>
        {rows && rows.length ? (
          <div className="clone-into-batch">
            <p className="clone-into-batch-title" role="status">
              {busy
                ? t("forkExt.cloneInto.batch.progress", { done: ofStatus("done"), total: rows.length, running: ofStatus("running") })
                : t("forkExt.cloneInto.batch.finished", { done: ofStatus("done"), failed: ofStatus("failed"), cancelled: ofStatus("cancelled") })}
            </p>
            <ul className="clone-into-rows">
              {rows.map(row => (
                <li key={row.key} className="clone-into-row" data-status={row.status}>
                  {row.status === "running" ? <span className="spinner" aria-hidden="true" /> : null}
                  {row.status === "done" ? <Icon name="check" extra="sm" /> : null}
                  {row.status === "failed" ? <Icon name="alert" extra="sm" /> : null}
                  <span className="clone-into-row-name">{row.name}</span>
                  <span className="clone-into-row-status">{rowText(row, t)}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {error ? <div className="create-project-error" role="alert"><Icon name="alert" extra="sm" />{error}</div> : null}
      </div>
      <div className="create-project-foot">
        {finished ? (
          <button type="button" className="btn solid primary" onClick={onClose}>{t("common.close")}</button>
        ) : (
          <>
            <button type="button" className="btn outline" onClick={busy ? onCancelClone : onClose}>
              {busy ? (rows?.some(row => row.status === "waiting") ? t("forkExt.cloneInto.cancelRemaining") : t("forkExt.cloneInto.cancelClone")) : t("common.cancel")}
            </button>
            <button type="submit" className="btn solid primary" disabled={busy || !ready}>
              {busy ? <span className="spinner" aria-hidden="true" /> : <Icon name="branch" extra="sm" />}
              {busy ? t("forkExt.cloneInto.cloning") : count > 1 ? t("forkExt.cloneInto.submitCount", { count }) : t("forkExt.cloneInto.submit")}
            </button>
          </>
        )}
      </div>
    </form>;
}
