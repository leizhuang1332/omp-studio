import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";

import { AppSelect } from "../../AppSelect";
import { useSurfaceDocument } from "../../dock/SurfaceContext";
import { Icon } from "../../icons";
import { useI18n } from "../../i18n";
import { worktreeName } from "../units";
import type { IdeaGitWorkTreeEntry } from "../useIdeaGitWorkTrees";
import type { ActionRepository, ActionRequest, ActionResult, ActionValues, FieldSpec } from "./operations";

const labelOf = (field: FieldSpec): string => `forkExt.ideaGit.fields.${field.label}`;

/** 这几项做不完多半是有冲突：仓库会停在「进行中」，要解决冲突后继续，或者中止。 */
const CONFLICT_PRONE: ReadonlySet<string> = new Set(["merge", "rebase", "cherryPick", "revert"]);

/**
 * 输入框的初始值：先看打开对话框时带的值（比如从一个分支上推送时，它的远程和分支），
 * 再看操作针对的目标（比如把 `origin/main` 拆成 `main`），最后是字段自己的默认值。
 */
function initialValues(request: ActionRequest): ActionValues {
  const given = request.values ?? {};
  const fromTarget = request.spec.defaults?.(request.target) ?? {};
  return Object.fromEntries(request.spec.fields.map(field => [field.name, given[field.name] ?? fromTarget[field.name] ?? field.value ?? (field.type === "checkbox" ? false : "")]));
}

/** 默认勾上的仓库：HEAD 在这个分支上的那个，或者当前仓库；都没有就勾第一个。 */
function defaultChecked(repositories: readonly ActionRepository[]): string {
  return (repositories.find(repository => repository.preferred) ?? repositories[0])?.key ?? "";
}

const without = (values: ReadonlySet<string>, dropped: readonly string[]): ReadonlySet<string> => new Set([...values].filter(value => !dropped.includes(value)));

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
  /** 这个对话框里各个仓库上一轮的结果：成功的不再重发，失败的写明原因。 */
  readonly results: readonly ActionResult[];
  /** 各候选仓库的读模型到了没有；缺省（单独测试、演示）时不用等。 */
  readonly states: ReadonlyMap<string, IdeaGitWorkTreeEntry> | undefined;
  readonly onConfirm: (values: ActionValues, repositories: readonly ActionRepository[]) => void;
  readonly onCancel: () => void;
}

/**
 * [fork] 写操作的对话框：按操作的定义画几个输入框。破坏性操作要先勾选确认才给按。
 * 操作可能落在好几个仓库上时（adrs/007），对话框里先选仓库：默认勾 HEAD 在这个分支上的那个（或者当前仓库），
 * 至少勾一个才能确认；读模型还没到的仓库显示「正在读取仓库状态…」，不能勾。
 * 一个单元里能写的 worktree 不止一个时（adrs/008），它旁边选操作落在哪一个。有失败的留在对话框里，逐个仓库写明原因。
 * 写法和上游的删除确认框（history/DeleteSessionDialog.tsx）一样：画在面板所在的文档里，
 * 打开时焦点落在「取消」上，关掉后回到原来的按钮，Tab 出不去。
 * 每打开一项操作就是一个新的实例（调用方给 key），所以输入框只用初始化一次。
 */
export function ActionDialog({ request, running, results, states, onConfirm, onCancel }: ActionDialogProps) {
  const { t } = useI18n();
  const doc = useSurfaceDocument();
  const { spec, repositories } = request;
  // 只有一个候选时不出现仓库的选择。
  const choosing = repositories.length > 1;
  const worktreesOf = (repository: ActionRepository): readonly string[] => repository.worktrees ?? [];
  // 有能写的好几个 worktree 的候选：旁边选操作目标。
  const picking = repositories.some(repository => worktreesOf(repository).length > 1);
  const [values, setValues] = useState<ActionValues>(() => initialValues(request));
  const [checked, setChecked] = useState<ReadonlySet<string>>(() => new Set(repositories.length > 0 ? [defaultChecked(repositories)] : []));
  // 各候选选中的操作目标 worktree；没选过就是单元自己的 `root`。
  const [targets, setTargets] = useState<ReadonlyMap<string, string>>(() => new Map(repositories.flatMap(repository => {
    const roots = worktreesOf(repository);
    return roots.length > 1 ? [[repository.key, roots.find(root => root === repository.root) ?? roots[0]!] as const] : [];
  })));
  const [agreed, setAgreed] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  // 没有输入框的操作用一句话说明它要做什么；有目标时把目标写在标题下面。
  const description = spec.fields.length === 0 ? t(`forkExt.ideaGit.actionHints.${spec.id}`) : request.target;
  const described = description === "" ? {} : { "aria-describedby": `${titleId}-what` };
  const title = t(`forkExt.ideaGit.actions.${spec.id}`);
  const missing = spec.fields.some(field => field.type === "text" && field.required && String(values[field.name] ?? "").trim() === "");
  // 读模型还没到的仓库不能勾：缺省 states 时（单独测试、演示）不用等。
  const ready = (repository: ActionRepository): boolean => states === undefined || states.get(repository.key)?.state === "ready";
  // 读不出来的仓库勾不了：默认勾上的那个读失败了就取消勾选。
  useEffect(() => {
    const unreadable = repositories.filter(repository => states?.get(repository.key)?.state === "failed").map(repository => repository.key);
    if (unreadable.length > 0) setChecked(previous => without(previous, unreadable));
  }, [repositories, states]);
  // 确认时实际执行的仓库：勾了的，而且读模型到了。只有一个候选时就是它，不用勾。操作目标是选中的那个 worktree。
  const chosen = repositories.flatMap(repository => {
    if (choosing && (!checked.has(repository.key) || !ready(repository))) return [];
    const root = targets.get(repository.key) ?? repository.root;
    return [root === repository.root ? repository : { ...repository, root }];
  });
  const failed = results.filter(result => !result.succeeded);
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
          {choosing || picking ? (
            <fieldset className="idea-git-dialog-repositories" aria-label={t(choosing ? "forkExt.ideaGit.pickRepositories" : "forkExt.ideaGit.targetWorktree")}>
              <legend>{t(choosing ? "forkExt.ideaGit.pickRepositories" : "forkExt.ideaGit.targetWorktree")}</legend>
              {repositories.map(repository => {
                const state = states?.get(repository.key);
                // 上一轮成功的仓库：勾着、不能再改，也不再重发。
                const done = results.some(result => result.key === repository.key && result.succeeded);
                const unreadable = state?.state === "failed";
                return (
                  <div key={repository.key} className="idea-git-dialog-repository">
                    {choosing ? (
                      <label className="idea-git-check" htmlFor={`idea-git-repository-${repository.key}`}>
                        <input
                          id={`idea-git-repository-${repository.key}`}
                          type="checkbox"
                          checked={checked.has(repository.key)}
                          disabled={running || done || unreadable || state?.state === "loading"}
                          onChange={event => setChecked(previous => (event.target.checked ? new Set(previous).add(repository.key) : without(previous, [repository.key])))}
                        />
                        <span>{repository.label}</span>
                        {done ? <span className="idea-git-detail">{t("forkExt.ideaGit.repositoryDone")}</span> : null}
                        {state?.state === "loading" ? <span className="idea-git-detail">{t("forkExt.ideaGit.readingRepository")}</span> : null}
                        {unreadable ? <span className="idea-git-dialog-reason">{t("forkExt.ideaGit.readFailed", { message: state.error ?? "" })}</span> : null}
                      </label>
                    ) : null}
                    {worktreesOf(repository).length > 1 ? (
                      <>
                        {choosing ? <span className="idea-git-detail idea-git-target-label">{t("forkExt.ideaGit.targetWorktree")}</span> : null}
                        <AppSelect
                          className="select"
                          aria-label={choosing ? `${repository.label} · ${t("forkExt.ideaGit.targetWorktree")}` : t("forkExt.ideaGit.targetWorktree")}
                          value={targets.get(repository.key)}
                          disabled={running || done}
                          onChange={event => setTargets(previous => new Map(previous).set(repository.key, event.target.value))}
                        >
                          {worktreesOf(repository).map(root => <option key={root} value={root}>{worktreeName(root)}</option>)}
                        </AppSelect>
                      </>
                    ) : null}
                  </div>
                );
              })}
              {choosing && chosen.length === 0 ? <p className="idea-git-hint">{t("forkExt.ideaGit.pickAtLeastOne")}</p> : null}
            </fieldset>
          ) : null}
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
          {failed.length === 0 ? null : (
            <div className="create-project-error" role="alert">
              <Icon name="alert" extra="sm" />
              {choosing
                ? <ul className="idea-git-dialog-results">{failed.map(result => (
                  <li key={result.key}>{t("forkExt.ideaGit.repositoryResult", { repository: result.label, message: t("forkExt.ideaGit.actionFailed", { message: result.message ?? "" }) })}</li>
                ))}</ul>
                : t("forkExt.ideaGit.actionFailed", { message: failed[0]?.message ?? "" })}
            </div>
          )}
          {failed.length > 0 && CONFLICT_PRONE.has(spec.id) ? <p className="create-branch-hint">{t("forkExt.ideaGit.conflictHint")}</p> : null}
        </div>
        <div className="create-project-foot">
          <button ref={cancel} type="button" className="btn outline" disabled={running} onClick={onCancel}>{t("common.cancel")}</button>
          <button
            type="button"
            className={spec.danger ? "btn danger solid" : "btn primary"}
            disabled={running || missing || (spec.danger && !agreed) || chosen.length === 0}
            onClick={() => onConfirm(values, chosen)}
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
