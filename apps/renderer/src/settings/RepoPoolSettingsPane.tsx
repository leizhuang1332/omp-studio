/**
 * [fork] 设置页「仓库池」：列出、新增、编辑、删除仓库，导入 / 导出 YAML。
 * 数据与校验都在 Main 的 repo-pool-store.ts；这里只展示 store 返回的结果，渲染层不预检。
 * 预览模式只动本地状态、不碰桥；没有桥的形态（Web）整个面板禁用并说明原因。
 */
import { useMemo, useState, type FormEvent } from "react";
import type { RepoPoolEntry, RepoPoolEntryInput, RepoPoolImportResult } from "../../../desktop/src/repo-pool-shared";
import { useI18n } from "../i18n";
import { hostErrorMessage } from "../hostError";
import { usePreviewMode } from "../preview/PreviewContext";
import { getPreviewRepoPool } from "../preview/repoPoolPreview";
import { useRepoPoolEntries } from "../repoPool/useRepoPoolEntries";
import { Callout } from "../workspaces/StatusBits";
import { SettingSection } from "./SettingRow";
import "./repoPool.css";

const P = "forkExt.repoPool";

type FormState = { id?: string; name: string; urlSsh: string; urlHttp: string; description: string };
type ImportSummary = Extract<RepoPoolImportResult, { ok: true }>;
type FileError = { kind: "import" | "export"; message: string };

function text(value: string): string | undefined {
  return value.trim() || undefined;
}

function toInput(form: FormState): RepoPoolEntryInput {
  return { id: form.id, name: form.name.trim(), urlSsh: text(form.urlSsh), urlHttp: text(form.urlHttp), description: text(form.description) };
}

function Field({ label, value, placeholder, required, onChange }: { label: string; value: string; placeholder?: string; required?: boolean; onChange: (value: string) => void }) {
  return (
    <label className="repo-pool-field">
      <span>{label}</span>
      <input className="input" value={value} placeholder={placeholder} required={required} onChange={(event) => onChange(event.target.value)} />
    </label>
  );
}

function messageOf(cause: unknown): string {
  return hostErrorMessage(cause, String(cause));
}

export function RepoPoolSettingsPane(_props: { visible: boolean }) {
  const { t } = useI18n();
  const { preview, marks } = usePreviewMode();
  const read = useRepoPoolEntries();
  const [query, setQuery] = useState("");
  const [form, setForm] = useState<FormState | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"import" | "export" | null>(null);
  const [importSummary, setImportSummary] = useState<ImportSummary | null>(null);
  const [fileError, setFileError] = useState<FileError | null>(null);
  // 预览下的本地列表：增删改只改这一份。
  const [previewEntries, setPreviewEntries] = useState<readonly RepoPoolEntry[]>(() => getPreviewRepoPool());

  const bridge = preview ? undefined : globalThis.ompStudioRepoPool;
  const entries = preview ? previewEntries : read.entries;
  const loadError = preview ? undefined : read.error;

  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const list = entries ?? [];
    return needle ? list.filter((entry) => [entry.name, entry.urlSsh, entry.urlHttp, entry.description].some((value) => value?.toLowerCase().includes(needle))) : list;
  }, [entries, query]);

  function resetForm(next: FormState): void {
    setFormError(null);
    setRemoveError(null);
    setConfirmingId(null);
    setForm(next);
  }

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (!form) return;
    const input = toInput(form);
    if (preview) {
      setPreviewEntries((current) => current.some((entry) => entry.id === input.id)
        ? current.map((entry) => (entry.id === input.id ? { ...entry, ...input } as RepoPoolEntry : entry))
        : [...current, { ...input, id: `preview-${Date.now()}` } as RepoPoolEntry]);
      setForm(null);
      return;
    }
    if (bridge === undefined) return;
    setSaving(true);
    setFormError(null);
    try {
      await bridge.save(input);
      // 列表由 store 的 changed 通知重读，这里不自己拼。
      setForm(null);
    } catch (cause) {
      setFormError(messageOf(cause));
    } finally {
      setSaving(false);
    }
  }

  async function remove(entry: RepoPoolEntry): Promise<void> {
    setConfirmingId(null);
    if (preview) {
      setPreviewEntries((current) => current.filter((item) => item.id !== entry.id));
      return;
    }
    if (bridge === undefined) return;
    setRemoveError(null);
    try {
      await bridge.remove(entry.id);
    } catch (cause) {
      setRemoveError(messageOf(cause));
    }
  }

  async function pickFile(kind: "import" | "export"): Promise<void> {
    if (preview || bridge === undefined) return;
    setBusy(kind);
    setFileError(null);
    if (kind === "import") setImportSummary(null);
    try {
      if (kind === "import") {
        const result = await bridge.importYaml();
        if (result.ok) setImportSummary(result);
        else if ("message" in result) setFileError({ kind, message: result.message });
      } else {
        const result = await bridge.exportYaml();
        if (!result.ok && "message" in result) setFileError({ kind, message: result.message });
      }
    } catch (cause) {
      setFileError({ kind, message: messageOf(cause) });
    } finally {
      setBusy(null);
    }
  }

  if (bridge === undefined && !preview) {
    return <div className="repo-pool"><Callout tone="warn" role="note">{t(`${P}.unavailable`)}</Callout></div>;
  }

  const fileButtons = (
    <>
      <button type="button" className="btn small outline" disabled={preview || busy !== null} data-tip={preview ? t(`${P}.previewImportDisabled`) : undefined} onClick={() => { void pickFile("import"); }}>
        {busy === "import" ? t(`${P}.importBusy`) : t(`${P}.importYaml`)}
      </button>
      <button type="button" className="btn small outline" disabled={preview || busy !== null} data-tip={preview ? t(`${P}.previewImportDisabled`) : undefined} onClick={() => { void pickFile("export"); }}>
        {busy === "export" ? t(`${P}.exportBusy`) : t(`${P}.exportYaml`)}
      </button>
    </>
  );

  const fileErrorTitle = fileError ? (fileError.kind === "import" ? t(`${P}.importFailed`) : t(`${P}.exportFailed`)) : "";
  const isEmpty = entries !== undefined && entries.length === 0;

  return (
    <div className="repo-pool">
      {preview && marks ? <div className="repo-pool-demo" role="note">{t(`${P}.previewDemo`)}</div> : null}
      <p className="desc">{t(`${P}.desc`)}</p>
      {loadError ? (
        <>
          <Callout tone="error" role="alert"><strong>{t(`${P}.loadFailed`)}</strong><p>{loadError}</p></Callout>
          <div className="repo-pool-actions">{fileButtons}</div>
        </>
      ) : (
        <>
          <div className="repo-pool-actions">
            <input className="input repo-pool-search" type="search" aria-label={t(`${P}.search`)} placeholder={t(`${P}.searchPlaceholder`)} value={query} onChange={(event) => setQuery(event.target.value)} />
            <button type="button" className="btn small" disabled={form !== null} onClick={() => resetForm({ name: "", urlSsh: "", urlHttp: "", description: "" })}>{t(`${P}.add`)}</button>
            {fileButtons}
          </div>

          {fileError ? <Callout tone="error" role="alert">{fileErrorTitle}: {fileError.message}</Callout> : null}

          {form ? (
            <form className="repo-pool-form" aria-label={form.id === undefined ? t(`${P}.formAddTitle`) : t(`${P}.formEditTitle`)} onSubmit={(event) => { void submit(event); }}>
              <h4>{form.id === undefined ? t(`${P}.formAddTitle`) : t(`${P}.formEditTitle`)}</h4>
              {formError ? <Callout tone="error" role="alert">{formError}</Callout> : null}
              <Field label={t(`${P}.nameLabel`)} value={form.name} placeholder={t(`${P}.namePlaceholder`)} required onChange={(name) => setForm({ ...form, name })} />
              <Field label={t(`${P}.sshLabel`)} value={form.urlSsh} placeholder={t(`${P}.sshPlaceholder`)} onChange={(urlSsh) => setForm({ ...form, urlSsh })} />
              <Field label={t(`${P}.httpLabel`)} value={form.urlHttp} placeholder={t(`${P}.httpPlaceholder`)} onChange={(urlHttp) => setForm({ ...form, urlHttp })} />
              <Field label={t(`${P}.descLabel`)} value={form.description} placeholder={t(`${P}.descPlaceholder`)} onChange={(description) => setForm({ ...form, description })} />
              <div className="repo-pool-actions">
                <button type="submit" className="btn small" disabled={saving}>{saving ? t(`${P}.saving`) : t(`${P}.save`)}</button>
                <button type="button" className="btn small outline" onClick={() => setForm(null)}>{t(`${P}.cancel`)}</button>
              </div>
            </form>
          ) : null}

          {removeError ? <Callout tone="error" role="alert">{removeError}</Callout> : null}

          <ul className="repo-pool-list" aria-label={t(`${P}.title`)}>
            {shown.map((entry) => (
              <li key={entry.id} className="repo-pool-row">
                <div className="repo-pool-row-main">
                  <span className="repo-pool-name">{entry.name}</span>
                  <span className="repo-pool-url"><b>SSH</b> {entry.urlSsh ?? t(`${P}.notSet`)}</span>
                  <span className="repo-pool-url"><b>HTTP</b> {entry.urlHttp ?? t(`${P}.notSet`)}</span>
                  {entry.description ? <span className="repo-pool-desc">{entry.description}</span> : null}
                </div>
                {confirmingId === entry.id ? (
                  <span className="repo-pool-confirm" role="group" aria-label={t(`${P}.confirmDelete`, { name: entry.name })}>
                    <span>{t(`${P}.confirmDelete`, { name: entry.name })}</span>
                    <button type="button" className="btn small" onClick={() => { void remove(entry); }}>{t(`${P}.delete`)}</button>
                    <button type="button" className="btn small outline" onClick={() => setConfirmingId(null)}>{t(`${P}.cancel`)}</button>
                  </span>
                ) : (
                  <span className="repo-pool-row-actions">
                    <button type="button" className="btn small outline" disabled={form !== null} onClick={() => resetForm({ id: entry.id, name: entry.name, urlSsh: entry.urlSsh ?? "", urlHttp: entry.urlHttp ?? "", description: entry.description ?? "" })}>{t(`${P}.edit`)}</button>
                    <button type="button" className="btn small outline" disabled={form !== null} onClick={() => { setRemoveError(null); setConfirmingId(entry.id); }}>{t(`${P}.delete`)}</button>
                  </span>
                )}
              </li>
            ))}
          </ul>
          {shown.length === 0 ? <p className="repo-pool-empty" role="status">{isEmpty ? t(`${P}.empty`) : t(`${P}.noMatch`)}</p> : null}

          {importSummary ? (
            <SettingSection title={t(`${P}.importTitle`)}>
              <div className="repo-pool-import" role="status">
                <span>{t(`${P}.importAdded`, { count: importSummary.added })}</span>
                <span>{t(`${P}.importUpdated`, { count: importSummary.updated })}</span>
                <span>{t(`${P}.importSkipped`, { count: importSummary.skipped.length })}</span>
                {importSummary.skipped.map((item, index) => (
                  <div key={`${item.name}-${index}`}>{t(`${P}.skippedLine`, { name: item.name, reason: item.reason })}</div>
                ))}
              </div>
            </SettingSection>
          ) : null}
        </>
      )}
    </div>
  );
}
