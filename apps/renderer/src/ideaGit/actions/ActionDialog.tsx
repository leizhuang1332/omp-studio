import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";

import { AppSelect } from "../../AppSelect";
import { useSurfaceDocument } from "../../dock/SurfaceContext";
import { Icon } from "../../icons";
import { useI18n } from "../../i18n";
import type { ActionRequest, ActionValues, FieldSpec } from "./operations";

const labelOf = (field: FieldSpec): string => `forkExt.ideaGit.fields.${field.label}`;

/** 这几项做不完多半是有冲突：仓库会停在「进行中」，要解决冲突后继续，或者中止。 */
const CONFLICT_PRONE: ReadonlySet<string> = new Set(["merge", "rebase", "cherryPick", "revert"]);

/** 输入框的初始值：先看操作针对的目标（比如把 `origin/main` 拆成 `main`），没有就用字段自己的默认值。 */
function initialValues(request: ActionRequest): ActionValues {
  const fromTarget = request.spec.defaults?.(request.target) ?? {};
  return Object.fromEntries(request.spec.fields.map(field => [field.name, fromTarget[field.name] ?? field.value ?? (field.type === "checkbox" ? false : "")]));
}

function Field({ field, value, disabled, onChange }: { readonly field: FieldSpec; readonly value: string | boolean; readonly disabled: boolean; readonly onChange: (value: string | boolean) => void }) {
  const { t } = useI18n();
  const label = t(labelOf(field));
  const id = `idea-git-field-${field.name}`;
  if (field.type === "checkbox") {
    return (
      <label className="idea-git-check" htmlFor={id}>
        <input id={id} type="checkbox" checked={value === true} disabled={disabled} onChange={event => onChange(event.target.checked)} />
        <span>{label}</span>
      </label>
    );
  }
  if (field.type === "select") {
    return (
      <AppSelect id={id} className="select" aria-label={label} value={String(value)} disabled={disabled} onChange={event => onChange(event.target.value)}>
        {field.options.map(([option, optionLabel]) => <option key={option} value={option}>{t(`forkExt.ideaGit.fields.${optionLabel}`)}</option>)}
      </AppSelect>
    );
  }
  return <input id={id} className="input" aria-label={label} placeholder={field.required ? undefined : t("forkExt.ideaGit.fields.optional")} value={String(value)} disabled={disabled} onChange={event => onChange(event.target.value)} />;
}

interface ActionDialogProps {
  readonly request: ActionRequest;
  readonly running: boolean;
  readonly error: string | undefined;
  readonly onConfirm: (values: ActionValues) => void;
  readonly onCancel: () => void;
}

/**
 * [fork] 写操作的对话框：按操作的定义画几个输入框。破坏性操作要先勾选确认才给按。
 * 写法和上游的删除确认框（history/DeleteSessionDialog.tsx）一样：画在面板所在的文档里，
 * 打开时焦点落在「取消」上，关掉后回到原来的按钮，Tab 出不去。
 * 每打开一项操作就是一个新的实例（调用方给 key），所以输入框只用初始化一次。
 */
export function ActionDialog({ request, running, error, onConfirm, onCancel }: ActionDialogProps) {
  const { t } = useI18n();
  const doc = useSurfaceDocument();
  const { spec } = request;
  const [values, setValues] = useState<ActionValues>(() => initialValues(request));
  const [agreed, setAgreed] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  // 没有输入框的操作用一句话说明它要做什么；有目标时把目标写在标题下面。
  const description = spec.fields.length === 0 ? t(`forkExt.ideaGit.actionHints.${spec.id}`) : request.target;
  const described = description === "" ? {} : { "aria-describedby": `${titleId}-what` };
  const title = t(`forkExt.ideaGit.actions.${spec.id}`);
  const missing = spec.fields.some(field => field.type === "text" && field.required && String(values[field.name] ?? "").trim() === "");
  const onKey = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (!running) onCancel();
    }
    if (event.key !== "Tab") return;
    const controls = event.currentTarget.querySelectorAll<HTMLElement>("button:enabled, input:enabled");
    const first = controls[0];
    const last = controls[controls.length - 1];
    if (first === undefined || last === undefined) event.preventDefault();
    else if (event.shiftKey && doc.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && doc.activeElement === last) { event.preventDefault(); first.focus(); }
  };
  useLayoutEffect(() => {
    const lastFocused = doc.activeElement as HTMLElement | null;
    cancel.current?.focus();
    return () => { if (lastFocused?.isConnected) lastFocused.focus(); };
  }, [doc]);

  return createPortal(
    <div className="modal-backdrop create-project-backdrop" role="presentation" onMouseDown={running ? undefined : onCancel}>
      <section
        tabIndex={-1}
        className="modal create-project-modal create-branch-modal idea-git-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        {...described}
        onMouseDown={event => event.stopPropagation()}
        onKeyDown={onKey}
      >
        <div className="create-project-head">
          <div>
            <span className="create-project-kicker">{t("forkExt.ideaGit.title")}</span>
            <h2 id={titleId}>{title}</h2>
            {description === "" ? null : <p className="create-branch-sub idea-git-ellipsis" id={`${titleId}-what`} title={description}>{description}</p>}
          </div>
          <button type="button" className="icon-btn" aria-label={t("common.close")} disabled={running} onClick={onCancel}><Icon name="x" /></button>
        </div>
        <div className="create-project-body">
          {spec.fields.map(field => (
            <div key={field.name} className="idea-git-dialog-row">
              {field.type === "checkbox" ? null : <label htmlFor={`idea-git-field-${field.name}`}>{t(labelOf(field))}</label>}
              <Field field={field} value={values[field.name] ?? ""} disabled={running} onChange={value => setValues(previous => ({ ...previous, [field.name]: value }))} />
            </div>
          ))}
          {spec.danger ? (
            <label className="idea-git-check idea-git-dialog-danger" htmlFor="idea-git-field-agree">
              <input id="idea-git-field-agree" type="checkbox" checked={agreed} disabled={running} onChange={event => setAgreed(event.target.checked)} />
              <span>{t("forkExt.ideaGit.actionConfirm")}</span>
            </label>
          ) : null}
          {error === undefined ? null : <div className="create-project-error" role="alert"><Icon name="alert" extra="sm" />{t("forkExt.ideaGit.actionFailed", { message: error })}</div>}
          {error !== undefined && CONFLICT_PRONE.has(spec.id) ? <p className="create-branch-hint">{t("forkExt.ideaGit.conflictHint")}</p> : null}
        </div>
        <div className="create-project-foot">
          <button ref={cancel} type="button" className="btn outline" disabled={running} onClick={onCancel}>{t("common.cancel")}</button>
          <button
            type="button"
            className={spec.danger ? "btn danger solid" : "btn primary"}
            disabled={running || missing || (spec.danger && !agreed)}
            onClick={() => onConfirm(values)}
          >
            {running ? <span className="spinner" aria-hidden="true" /> : null}
            {running ? t("forkExt.ideaGit.running") : title}
          </button>
        </div>
      </section>
    </div>,
    doc.body,
  );
}
