import { useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useSurfaceDocument } from "../dock/SurfaceContext";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import "./cloneInto.css";

/** 用户在对话框里填的内容；目录名留空时由 Host 从仓库地址推导，分支名留空时的含义见各自的 placeholder。 */
export interface CloneIntoSubmit {
  readonly url: string;
  readonly directoryName: string;
  readonly fromBranch: string;
  readonly toBranch: string;
}

/**
 * [fork] Explorer「克隆到此处」的输入框：仓库地址、可选目录名、From / To 分支名，并写明会落到哪个目录。
 * 外壳、焦点圈定与 Esc 行为照 MoveProjectDialog；预览与真实模式共用。
 */
export function CloneIntoDialog({ parentPath, busy, error, onConfirm, onCancelClone, onClose }: {
  /** 文件树里选中的目录（工作区相对路径）；undefined = 项目根。 */
  parentPath: string | undefined;
  busy: boolean;
  error?: string | undefined;
  onConfirm: (input: CloneIntoSubmit) => void;
  /** 中止正在进行的克隆。 */
  onCancelClone: () => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const doc = useSurfaceDocument();
  const id = useId();
  const [url, setUrl] = useState("");
  const [directoryName, setDirectoryName] = useState("");
  const [fromBranch, setFromBranch] = useState("");
  const [toBranch, setToBranch] = useState("");
  const urlField = useRef<HTMLInputElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const ready = url.trim().length > 0;
  useLayoutEffect(() => {
    const previous = doc.activeElement as HTMLElement | null;
    urlField.current?.focus();
    return () => { if (previous?.isConnected) previous.focus(); };
  }, [doc]);
  useLayoutEffect(() => { if (busy) form.current?.focus(); else if (doc.activeElement === form.current) urlField.current?.focus(); }, [busy, doc]);

  return createPortal(<div className="modal-backdrop create-project-backdrop" onMouseDown={busy ? undefined : onClose}>
    <form ref={form} tabIndex={-1} className="modal create-project-modal clone-into-dialog" role="dialog"
      aria-modal="true" aria-busy={busy} aria-labelledby={id + "-title"} aria-describedby={id + "-destination"}
      onMouseDown={event => event.stopPropagation()}
      onSubmit={event => { event.preventDefault(); if (!busy && ready) onConfirm({ url: url.trim(), directoryName: directoryName.trim(), fromBranch: fromBranch.trim(), toBranch: toBranch.trim() }); }}
      onKeyDown={event => {
        if (event.key === "Escape") {
          event.stopPropagation();
          if (busy) onCancelClone(); else onClose();
        }
        if (event.key !== "Tab") return;
        const controls = event.currentTarget.querySelectorAll<HTMLElement>("button:enabled, input:enabled");
        const first = controls[0];
        const last = controls[controls.length - 1];
        if (!first || (event.shiftKey ? doc.activeElement === first : doc.activeElement === last)) {
          event.preventDefault();
          (event.shiftKey ? last : first)?.focus();
        }
      }}>
      <div className="create-project-head clone-into-head">
        <span className="clone-into-icon" aria-hidden="true"><Icon name="branch" /></span>
        <div className="clone-into-title">
          <h2 id={id + "-title"}>{t("forkExt.cloneInto.dialogTitle")}</h2>
          <p id={id + "-destination"} className="create-branch-sub">{t("forkExt.cloneInto.destination", { path: parentPath ?? t("forkExt.cloneInto.projectRoot") })}</p>
        </div>
        <button type="button" className="icon-btn" aria-label={t("common.close")} disabled={busy} onClick={onClose}><Icon name="x" /></button>
      </div>
      <div className="create-project-body">
        <div className="clone-into-fields">
          <label className="clone-into-field">
            <span className="clone-into-label">{t("forkExt.cloneInto.urlLabel")}</span>
            <span className="clone-into-input">
              <Icon name="branch" />
              <input ref={urlField} type="text" value={url} disabled={busy} autoComplete="off" spellCheck={false}
                aria-describedby={id + "-hint"} placeholder={t("forkExt.cloneInto.urlPlaceholder")}
                onChange={event => setUrl(event.target.value)} />
            </span>
          </label>
          <label className="clone-into-field">
            <span className="clone-into-label">{t("forkExt.cloneInto.nameLabel")}</span>
            <span className="clone-into-input">
              <Icon name="folder" />
              <input type="text" value={directoryName} disabled={busy} autoComplete="off" spellCheck={false}
                placeholder={t("forkExt.cloneInto.namePlaceholder")}
                onChange={event => setDirectoryName(event.target.value)} />
            </span>
          </label>
          <div className="clone-into-branches">
            <label className="clone-into-field">
              <span className="clone-into-label">{t("forkExt.cloneInto.fromLabel")}</span>
              <span className="clone-into-input">
                <Icon name="branch" />
                <input type="text" value={fromBranch} disabled={busy} autoComplete="off" spellCheck={false}
                  aria-describedby={id + "-branch-hint"} placeholder={t("forkExt.cloneInto.fromPlaceholder")}
                  onChange={event => setFromBranch(event.target.value)} />
              </span>
            </label>
            <label className="clone-into-field">
              <span className="clone-into-label">{t("forkExt.cloneInto.toLabel")}</span>
              <span className="clone-into-input">
                <Icon name="branch" />
                <input type="text" value={toBranch} disabled={busy} autoComplete="off" spellCheck={false}
                  aria-describedby={id + "-branch-hint"} placeholder={t("forkExt.cloneInto.toPlaceholder")}
                  onChange={event => setToBranch(event.target.value)} />
              </span>
            </label>
          </div>
        </div>
        <p id={id + "-hint"} className="create-branch-hint">{t("forkExt.cloneInto.hint")}</p>
        <p id={id + "-branch-hint"} className="create-branch-hint">{t("forkExt.cloneInto.branchHint")}</p>
        {error ? <div className="create-project-error" role="alert"><Icon name="alert" extra="sm" />{error}</div> : null}
      </div>
      <div className="create-project-foot">
        <button type="button" className="btn outline" onClick={busy ? onCancelClone : onClose}>{busy ? t("forkExt.cloneInto.cancelClone") : t("common.cancel")}</button>
        <button type="submit" className="btn solid primary" disabled={busy || !ready}>
          {busy ? <span className="spinner" aria-hidden="true" /> : <Icon name="branch" extra="sm" />}
          {busy ? t("forkExt.cloneInto.cloning") : t("forkExt.cloneInto.submit")}
        </button>
      </div>
    </form>
  </div>, doc.body);
}
