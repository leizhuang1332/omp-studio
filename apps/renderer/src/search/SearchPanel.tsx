import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from "react";
import type {
  CommandRequestId,
  StudioClient,
  WorkspaceId,
  WorkspaceSearchBatch,
  WorkspaceSearchResult,
  WorkspaceSearchSummary,
} from "@omp-studio/client-contract";
import { CHAT_WORKSPACE_ID } from "@omp-studio/client-contract";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import { hostErrorMessage, waitReceipt } from "../hostError";
import { usePreviewMode } from "../preview/PreviewContext";
import { previewSearchResults } from "../preview/searchPreview";
import { useOpenFile } from "../files/fileLinks";
import { useConversationView } from "../conversationWorkspace/Context";
import { useDockEngine } from "../dock/DockContext";
import { revealWorkspaceFile } from "../fileBrowser/fileBrowserLinks";
import { useExecutionTarget } from "../workspaces/ExecutionTargets";
import { fileTypeOf, iconNameFor } from "../explorer-types";
import type { UnifiedProjectItem } from "../workspaces/unifiedProjects";
import type { SelectedProject } from "../workbench/sessionSelection";
import {
  buildSearchGroups,
  flattenSearchGroups,
  matchProjects,
  mergeSearchResults,
  type SearchGroup,
  type SearchListRow,
} from "./searchModel";
import "./search.css";

interface SearchPanelProps {
  readonly client: StudioClient;
  readonly workspaceId: string | undefined;
  readonly targetId: string | null;
  readonly projects: readonly UnifiedProjectItem[];
  readonly onSelectProject: (project: SelectedProject) => void;
  readonly focusToken?: number;
}

interface BufferedBatch {
  results: readonly WorkspaceSearchResult[];
  scanned: number;
  truncated: boolean;
}

/** One request's accumulated rows, tagged with the state it was issued for. */
interface SearchRun extends BufferedBatch {
  readonly signature: string;
}

const MAX_CLIENT_RESULTS = 2_000;

function isWordChar(char: string | undefined): boolean {
  return char !== undefined && /[\p{L}\p{N}_]/u.test(char);
}

/** Preview-only mask matcher; the Host applies the authoritative grammar. */
function previewMask(mask: string): (name: string) => boolean {
  const expand = (glob: string): string[] => {
    const start = glob.indexOf("{");
    const end = start < 0 ? -1 : glob.indexOf("}", start + 1);
    if (start < 0 || end < 0) return [glob];
    const alternatives = glob.slice(start + 1, end).split(",");
    if (alternatives.length < 2) return [glob];
    return alternatives.flatMap(alternative => expand(`${glob.slice(0, start)}${alternative}${glob.slice(end + 1)}`));
  };
  const toRegExp = (glob: string): RegExp => {
    let source = "";
    for (const char of glob) {
      if (char === "*") source += "[^/]*";
      else if (char === "?") source += "[^/]";
      else source += char.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    }
    return new RegExp(`^${source}$`, "iu");
  };
  const patterns = mask.split(/[,;，；]/u).map(part => part.trim()).filter(Boolean).flatMap(expand);
  const includes: RegExp[] = [];
  const excludes: RegExp[] = [];
  for (const pattern of patterns) {
    const exclude = pattern.startsWith("!");
    const glob = (exclude ? pattern.slice(1) : pattern).trim();
    if (glob === "") continue;
    (exclude ? excludes : includes).push(toRegExp(glob));
  }
  return name => (includes.length === 0 || includes.some(pattern => pattern.test(name)))
    && !excludes.some(pattern => pattern.test(name));
}

function previewMatches(
  results: readonly WorkspaceSearchResult[],
  query: string,
  matchCase: boolean,
  wholeWord: boolean,
  regex: boolean,
  fileMask: string,
): readonly WorkspaceSearchResult[] {
  const trimmed = query.trim();
  if (trimmed === "") return [];
  let pattern: RegExp | undefined;
  if (regex) {
    try {
      pattern = new RegExp(trimmed, matchCase ? "u" : "iu");
    } catch {
      return [];
    }
  }
  const matches = (value: string): boolean => {
    if (pattern !== undefined) return pattern.test(value);
    const haystack = matchCase ? value : value.toLowerCase();
    const needle = matchCase ? trimmed : trimmed.toLowerCase();
    let at = haystack.indexOf(needle);
    while (at >= 0) {
      const end = at + needle.length;
      if (!wholeWord || (!isWordChar(value[at - 1]) && !isWordChar(value[end]))) return true;
      at = haystack.indexOf(needle, at + 1);
    }
    return false;
  };
  const allowName = fileMask === "" ? () => true : previewMask(fileMask);
  return results.filter(result => {
    if (result.kind !== "directory" && !allowName(result.name)) return false;
    return matches(result.kind === "content" ? result.preview : result.name)
      || (result.kind !== "content" && matches(result.path));
  });
}

function rowKey(row: SearchListRow): string {
  if (row.kind === "project") return `project:${row.project.key}`;
  if (row.kind === "content") return `content:${row.path}:${row.line}:${row.column}`;
  return `${row.kind}:${row.path}`;
}

function HighlightedLine({ text, ranges }: { readonly text: string; readonly ranges: readonly (readonly [number, number])[] }) {
  if (ranges.length === 0) return <>{text}</>;
  const parts: ReactNode[] = [];
  let cursor = 0;
  ranges.forEach(([start, end], index) => {
    if (start > cursor) parts.push(text.slice(cursor, start));
    parts.push(<mark key={index}>{text.slice(start, end)}</mark>);
    cursor = end;
  });
  if (cursor < text.length) parts.push(text.slice(cursor));
  return <>{parts}</>;
}

function groupTitle(group: SearchGroup, t: (key: string) => string): string {
  switch (group.kind) {
    case "projects": return t("search.groupProjects");
    case "directories": return t("search.groupDirectories");
    case "files": return t("search.groupFiles");
    case "content": return group.path ?? "";
  }
}

/** Global workspace search surface: projects, directories, file names and file contents. */
export function SearchPanel({ client, workspaceId, targetId, projects, onSelectProject, focusToken = 0 }: SearchPanelProps) {
  const { t, resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const { preview, marks } = usePreviewMode();
  const openFile = useOpenFile();
  const view = useConversationView();
  const { store: dock } = useDockEngine();
  const executionTarget = useExecutionTarget();

  const [query, setQuery] = useState("");
  const [matchCase, setMatchCase] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [regex, setRegex] = useState(false);
  const [fileMask, setFileMask] = useState("");
  const [maskEnabled, setMaskEnabled] = useState(false);
  const [directory, setDirectory] = useState<string | undefined>(undefined);
  const [scopeOpen, setScopeOpen] = useState(false);
  const [results, setResults] = useState<readonly WorkspaceSearchResult[]>([]);
  const [scanned, setScanned] = useState(0);
  const [scanning, setScanning] = useState(false);
  const [truncated, setTruncated] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [selected, setSelected] = useState(0);
  /** Bumped by Enter so an unchanged query can be re-run immediately. */
  const [runToken, setRunToken] = useState(0);

  const inputRef = useRef<HTMLInputElement>(null);
  const maskInputRef = useRef<HTMLInputElement>(null);
  const scopeRef = useRef<HTMLDivElement>(null);
  /** In-flight request the panel owns; cancelling goes through it. */
  const requestRef = useRef<string | null>(null);
  const generationRef = useRef(0);
  /** State signature the current panel contents answer. */
  const signatureRef = useRef("");
  /** Rows of a request that beat its own acknowledgement. */
  const bufferedRef = useRef(new Map<string, SearchRun>());
  /** requestId → signature, so a late batch is only accepted for its own state. */
  const runSignaturesRef = useRef(new Map<string, string>());
  /** Requests the panel cancelled; their batches are stragglers. */
  const cancelledRef = useRef(new Set<string>());
  /** Request that produced the rows on screen. */
  const shownRequestRef = useRef<string | null>(null);
  /** Signature the on-screen rows were produced for; cleared with them. */
  const shownSignatureRef = useRef<string | null>(null);
  /** True when the next effect run was requested by Enter. */
  const immediateRef = useRef(false);
  /** Signature+runToken already dispatched, so a no-op effect pass returns early. */
  const consumedRef = useRef("");

  useEffect(() => {
    const focus = () => {
      inputRef.current?.focus();
      inputRef.current?.select();
    };
    focus();
    // Dock activation may move focus after the shortcut dispatch commits.
    const frame = window.requestAnimationFrame(focus);
    const timer = window.setTimeout(focus, 0);
    return () => { window.cancelAnimationFrame(frame); window.clearTimeout(timer); };
  }, [focusToken]);

  useEffect(() => {
    if (!scopeOpen) return;
    const dismiss = (event: MouseEvent): void => {
      if (scopeRef.current !== null && !scopeRef.current.contains(event.target as Node)) setScopeOpen(false);
    };
    document.addEventListener("mousedown", dismiss);
    return () => document.removeEventListener("mousedown", dismiss);
  }, [scopeOpen]);

  const cancelCurrent = useCallback(() => {
    const requestId = requestRef.current;
    requestRef.current = null;
    if (requestId === null || preview) return;
    cancelledRef.current.add(requestId);
    if (cancelledRef.current.size > 32) {
      const oldest = cancelledRef.current.values().next().value as string | undefined;
      if (oldest !== undefined) cancelledRef.current.delete(oldest);
    }
    runSignaturesRef.current.delete(requestId);
    bufferedRef.current.delete(requestId);
    if (shownRequestRef.current === requestId) {
      shownRequestRef.current = null;
      shownSignatureRef.current = null;
    }
    void client.command("workspace.search.cancel", { requestId: requestId as CommandRequestId }).catch(() => {});
  }, [client, preview]);

  /**
   * Batch routing. Only a batch whose request was issued for the current
   * state may paint rows: a cancelled or superseded run keeps streaming for a
   * few hundred milliseconds after the abort, and letting those batches
   * through is what made a new filter appear to be ignored.
   */
  useEffect(() => {
    return client.subscribe({ scope: "all" }, event => {
      if (event.kind !== "workspace.search.changed") return;
      const batch: WorkspaceSearchBatch = event.batch;
      if (cancelledRef.current.has(batch.requestId)) return;
      const signature = runSignaturesRef.current.get(batch.requestId);
      if (signature === undefined) {
        const previous = bufferedRef.current.get(batch.requestId);
        bufferedRef.current.set(batch.requestId, {
          signature: signatureRef.current,
          results: mergeSearchResults(previous?.results ?? [], batch.results, MAX_CLIENT_RESULTS),
          scanned: batch.scannedFiles,
          truncated: previous?.truncated === true || batch.truncated,
        });
        if (bufferedRef.current.size > 6) {
          const oldest = bufferedRef.current.keys().next().value as string | undefined;
          if (oldest !== undefined) bufferedRef.current.delete(oldest);
        }
        return;
      }
      if (signature !== signatureRef.current) return;
      if (shownRequestRef.current === batch.requestId) {
        setResults(current => mergeSearchResults(current, batch.results, MAX_CLIENT_RESULTS));
      } else {
        // A run's first batch is its whole prefix at that moment: replace, so
        // rows from the previous query or filter can never survive.
        shownRequestRef.current = batch.requestId;
        shownSignatureRef.current = signature;
        setResults(batch.results.slice(0, MAX_CLIENT_RESULTS));
      }
      setScanned(batch.scannedFiles);
      if (batch.truncated) setTruncated(true);
    });
  }, [client]);

  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed === "") {
      generationRef.current += 1;
      signatureRef.current = "";
      consumedRef.current = "";
      cancelCurrent();
      bufferedRef.current.clear();
      shownRequestRef.current = null;
      shownSignatureRef.current = null;
      setResults([]);
      setScanned(0);
      setScanning(false);
      setTruncated(false);
      setError(undefined);
      return;
    }
    const effectiveMask = maskEnabled ? fileMask.trim() : "";
    const signature = JSON.stringify([
      workspaceId ?? null,
      directory ?? null,
      trimmed,
      matchCase,
      wholeWord,
      regex,
      effectiveMask,
    ]);
    if (signature === signatureRef.current && consumedRef.current === `${signature}\u0000${runToken}`) return;
    const stateChanged = signature !== signatureRef.current;
    signatureRef.current = signature;
    consumedRef.current = `${signature}\u0000${runToken}`;
    // Only a changed condition retires the visible rows. Enter re-runs the
    // same state and keeps them until the fresh batches land.
    if (stateChanged) {
      shownRequestRef.current = null;
      shownSignatureRef.current = null;
      setResults([]);
      setScanned(0);
      setTruncated(false);
      setSelected(0);
    }
    setScanning(true);
    setError(undefined);

    const apply = (run: BufferedBatch, requestId: string): void => {
      if (signatureRef.current !== signature) return;
      shownRequestRef.current = requestId;
      shownSignatureRef.current = signature;
      setResults(run.results.slice(0, MAX_CLIENT_RESULTS));
      setScanned(run.scanned);
      if (run.truncated) setTruncated(true);
    };

    if (preview) {
      const timer = window.setTimeout(() => {
        setResults(previewMatches(previewSearchResults(zh), trimmed, matchCase, wholeWord, regex, effectiveMask).slice(0, MAX_CLIENT_RESULTS));
        setScanned(0);
        setTruncated(false);
        setScanning(false);
      }, 120);
      return () => { window.clearTimeout(timer); };
    }
    if (workspaceId === undefined || workspaceId === CHAT_WORKSPACE_ID) {
      generationRef.current += 1;
      cancelCurrent();
      setResults([]);
      setScanned(0);
      setScanning(false);
      setTruncated(false);
      setError(t("search.unavailable"));
      return;
    }

    const generation = ++generationRef.current;
    const delay = immediateRef.current ? 0 : 250;
    immediateRef.current = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        cancelCurrent();
        try {
          const handle = await client.command("workspace.search", {
            workspaceId: workspaceId as WorkspaceId,
            query: trimmed,
            ...(directory === undefined ? {} : { directory }),
            options: {
              ...(matchCase ? { matchCase: true } : {}),
              ...(wholeWord ? { wholeWord: true } : {}),
              ...(regex ? { regex: true } : {}),
              ...(effectiveMask === "" ? {} : { fileMask: effectiveMask }),
            },
          });
          runSignaturesRef.current.set(handle.requestId, signature);
          if (generation !== generationRef.current) {
            cancelledRef.current.add(handle.requestId);
            void client.command("workspace.search.cancel", { requestId: handle.requestId }).catch(() => {});
            return;
          }
          requestRef.current = handle.requestId;
          const buffered = bufferedRef.current.get(handle.requestId);
          if (buffered !== undefined) {
            bufferedRef.current.delete(handle.requestId);
            apply(buffered, handle.requestId);
          }
          const summary = await waitReceipt<WorkspaceSearchSummary>(client, handle.requestId, 30_000);
          if (generation !== generationRef.current) return;
          setScanned(summary.scannedFiles);
          if (summary.truncated) setTruncated(true);
          // The Host always emits a final batch, even when nothing matched, so
          // an empty result set is data — never "still waiting".
        } catch (caught) {
          if (generation === generationRef.current) setError(hostErrorMessage(caught, t("search.failed")));
        } finally {
          if (generation === generationRef.current) {
            setScanning(false);
            requestRef.current = null;
          }
        }
      })();
    }, delay);
    return () => {
      window.clearTimeout(timer);
      if (generationRef.current === generation) {
        generationRef.current += 1;
        cancelCurrent();
      }
    };
  }, [query, matchCase, wholeWord, regex, fileMask, maskEnabled, directory, runToken, client, workspaceId, preview, zh, t, cancelCurrent]);

  const projectRows = useMemo(
    () => matchProjects(projects, query, matchCase),
    [projects, query, matchCase],
  );
  const groups = useMemo(() => buildSearchGroups(results, projectRows), [results, projectRows]);
  const flat = useMemo(() => flattenSearchGroups(groups), [groups]);
  const filesMatched = useMemo(
    () => new Set(results.filter(result => result.kind === "content").map(result => result.path)).size,
    [results],
  );
  const activeMask = maskEnabled ? fileMask.trim() : "";
  const filterLabels = useMemo(() => [
    ...(matchCase ? [t("search.matchCase")] : []),
    ...(wholeWord ? [t("search.wholeWord")] : []),
    ...(regex ? [t("search.regex")] : []),
    ...(activeMask === "" ? [] : [activeMask]),
  ], [matchCase, wholeWord, regex, activeMask, t]);

  useEffect(() => {
    if (selected >= flat.length) setSelected(flat.length === 0 ? 0 : flat.length - 1);
  }, [flat.length, selected]);

  const openRow = (row: SearchListRow): void => {
    if (row.kind === "project") {
      if (preview || row.project.targetId === executionTarget.id) {
        onSelectProject({ id: String(row.project.workspaceId), name: row.project.name });
      } else {
        void executionTarget.select(row.project.targetId, row.project.workspaceId);
      }
      return;
    }
    if (preview || workspaceId === undefined) return;
    if (row.kind === "directory") {
      dock.dispatch({ type: "open", panel: "files" });
      revealWorkspaceFile(view?.document.id ?? "standalone", targetId, workspaceId, row.path);
      return;
    }
    openFile({
      targetId,
      workspaceId,
      path: row.path,
      ...(row.kind === "content" ? { line: row.line, column: row.column } : {}),
    });
  };

  const clearFilters = (): void => {
    setMatchCase(false);
    setWholeWord(false);
    setRegex(false);
    setMaskEnabled(false);
    setFileMask("");
  };

  const focusMask = (): void => {
    window.requestAnimationFrame(() => maskInputRef.current?.focus());
  };

  const rerun = (): void => {
    immediateRef.current = true;
    setRunToken(value => value + 1);
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.key === "Escape") {
      event.preventDefault();
      if (scopeOpen) {
        setScopeOpen(false);
        return;
      }
      generationRef.current += 1;
      cancelCurrent();
      dock.dispatch({ type: "hide", panels: ["search"] });
      return;
    }
    const target = event.target instanceof HTMLInputElement ? event.target : undefined;
    if (target?.dataset.searchMask !== undefined) {
      if (event.key === "Enter") {
        event.preventDefault();
        rerun();
      }
      return;
    }
    if (event.key === "ArrowDown") {
      if (flat.length === 0) return;
      event.preventDefault();
      setSelected(index => Math.min(flat.length - 1, index + 1));
    } else if (event.key === "ArrowUp") {
      if (flat.length === 0) return;
      event.preventDefault();
      setSelected(index => Math.max(0, index - 1));
    } else if (event.key === "Enter") {
      const row = flat[selected];
      // Enter opens the highlighted row; with nothing to open it re-runs the
      // current query immediately instead of silently doing nothing.
      if (row === undefined) {
        event.preventDefault();
        rerun();
        return;
      }
      event.preventDefault();
      openRow(row);
    }
  };

  const rowIndex = useMemo(() => new Map(flat.map((row, index) => [rowKey(row), index])), [flat]);
  const scopeLabel = directory === undefined
    ? t("search.scopeProject")
    : t("search.scopeDirectory", { path: directory });
  const showEmpty = query.trim() !== "" && flat.length === 0 && !scanning && error === undefined;
  const emptyTitle = query.trim() === ""
    ? t("search.emptyHint")
    : activeMask !== ""
      ? t("search.filteredByMask", { mask: activeMask })
      : directory !== undefined
        ? t("search.filteredByDirectory", { path: directory })
        : t("search.noResults");
  const emptyAction = activeMask !== ""
    ? { label: t("search.clearMask"), run: () => { setMaskEnabled(false); setFileMask(""); inputRef.current?.focus(); } }
    : directory !== undefined
      ? { label: t("search.clearDirectoryScope"), run: () => { setDirectory(undefined); inputRef.current?.focus(); } }
      : undefined;

  return (
    <div className="search-panel dock-pad" onKeyDown={onKeyDown}>
      <div className="search-head">
        <div className="search-search-row">
          <div className="search-input-row">
            <Icon name="search" extra="sm" />
            <input
              ref={inputRef}
              className="search-input"
              value={query}
              onChange={event => { setQuery(event.target.value); setSelected(0); }}
              placeholder={t("search.placeholder")}
              aria-label={t("search.ariaInput")}
              spellCheck={false}
              data-global-search-input
            />
            {query !== "" ? (
              <button className="search-icon-button" type="button" aria-label={t("search.clear")} data-tip={t("search.clear")}
                onClick={() => { setQuery(""); inputRef.current?.focus(); }}>
                <Icon name="x" extra="sm" />
              </button>
            ) : null}
          </div>
          <div className="search-toggles" role="group" aria-label={t("search.optionsAria")}>
            <button type="button" className={`search-toggle${matchCase ? " is-active" : ""}`}
              aria-pressed={matchCase} aria-label={t("search.matchCase")} data-tip={t("search.matchCase")}
              onClick={() => setMatchCase(value => !value)}>Aa</button>
            <button type="button" className={`search-toggle${wholeWord ? " is-active" : ""}`}
              aria-pressed={wholeWord} aria-label={t("search.wholeWord")} data-tip={t("search.wholeWord")}
              onClick={() => setWholeWord(value => !value)}>W</button>
            <button type="button" className={`search-toggle${regex ? " is-active" : ""}`}
              aria-pressed={regex} aria-label={t("search.regex")} data-tip={t("search.regex")}
              onClick={() => setRegex(value => !value)}>.*</button>
          </div>
        </div>

        <div className="search-filter-row">
          <div className="search-scope-wrap" ref={scopeRef}>
            <button type="button" className={`search-scope${directory === undefined ? "" : " is-active"}`}
              aria-haspopup="menu" aria-expanded={scopeOpen} aria-label={t("search.scopeAria")}
              title={scopeLabel} onClick={() => setScopeOpen(value => !value)}>
              <Icon name="folder" extra="xs" />
              <span className="search-scope-label">{scopeLabel}</span>
              <Icon name="chevron-d" extra="xs" />
            </button>
            {scopeOpen ? (
              <div className="search-scope-menu" role="menu" aria-label={t("search.scopeAria")}>
                <button type="button" role="menuitemradio" aria-checked={directory === undefined}
                  className="search-scope-item" onClick={() => { setDirectory(undefined); setScopeOpen(false); }}>
                  <span className="search-scope-check">{directory === undefined ? <Icon name="check" extra="xs" /> : null}</span>
                  {t("search.scopeProject")}
                </button>
                {directory !== undefined ? (
                  <button type="button" role="menuitemradio" aria-checked
                    className="search-scope-item" onClick={() => setScopeOpen(false)}>
                    <span className="search-scope-check"><Icon name="check" extra="xs" /></span>
                    <span className="search-scope-path">{directory}</span>
                  </button>
                ) : null}
                <p className="search-scope-hint">{t("search.scopeHint")}</p>
              </div>
            ) : null}
          </div>

          <span className="search-filter-divider" aria-hidden="true" />

          {maskEnabled ? (
            <label className="search-mask-chip is-active">
              <Icon name="filter" extra="xs" />
              <input
                ref={maskInputRef}
                className="search-mask-input"
                value={fileMask}
                data-search-mask
                onChange={event => setFileMask(event.target.value)}
                onBlur={() => { if (fileMask.trim() === "") setMaskEnabled(false); }}
                placeholder={t("search.fileMaskPlaceholder")}
                aria-label={t("search.fileMask")}
                spellCheck={false}
              />
              <button type="button" className="search-icon-button" aria-label={t("search.clearMask")} data-tip={t("search.clearMask")}
                onMouseDown={event => event.preventDefault()}
                onClick={() => { setMaskEnabled(false); setFileMask(""); inputRef.current?.focus(); }}>
                <Icon name="x" extra="xs" />
              </button>
            </label>
          ) : (
            <button type="button" className="search-mask-chip" title={t("search.fileMaskHelp")}
              onClick={() => { setMaskEnabled(true); focusMask(); }}>
              <Icon name="filter" extra="xs" />
              {t("search.fileMaskEnable")}
            </button>
          )}

          <span className="search-filter-spacer" />
          <button type="button" className="search-help" aria-label={t("search.fileMaskHelp")} data-tip={t("search.fileMaskHelp")}>?</button>
        </div>

        <div className="search-status-row">
          <div className="search-status" role="status">
            {error !== undefined ? <span className="search-error">{error}</span> : scanning
              ? <span>{results.length > 0 ? t("search.applying") : `${t("search.searching")} · ${t("search.scanned", { count: scanned })}`}</span>
              : query.trim() === ""
                ? <span>{t("search.hint")}</span>
                : <span>{t("search.matchesInFiles", { matches: results.length, files: filesMatched })}{truncated ? ` · ${t("search.truncated")}` : ""}</span>}
          </div>
          {filterLabels.length > 0 ? (
            <div className="search-filters">
              <span className="search-filter-labels" title={filterLabels.join(" · ")}>{filterLabels.join(" · ")}</span>
              <button type="button" className="search-clear-filters" onClick={clearFilters}>{t("search.clearFilters")}</button>
            </div>
          ) : null}
        </div>
      </div>

      <div className="search-results" role="listbox" aria-label={t("search.ariaResults")}>
        {query.trim() === "" ? (
          <div className="search-empty"><div className="search-empty-title">{emptyTitle}</div></div>
        ) : showEmpty ? (
          <div className="search-empty">
            <div className="search-empty-title">{emptyTitle}</div>
            {emptyAction !== undefined ? (
              <button type="button" className="search-empty-action" onClick={emptyAction.run}>{emptyAction.label}</button>
            ) : null}
          </div>
        ) : (
          groups.map(group => (
            <section className="search-group" key={group.id}>
              <header className="search-group-head">
                <span>{groupTitle(group, t)}</span>
                <span className="search-group-count">{group.rows.length}</span>
              </header>
              {group.rows.map(row => {
                const index = rowIndex.get(rowKey(row)) ?? -1;
                const active = index === selected;
                const title = row.kind === "project" ? row.project.name : row.name;
                const subtitle = row.kind === "project"
                  ? row.project.badge?.targetLabel ?? row.project.root
                  : row.kind === "content" ? null : row.path;
                return (
                  <div
                    key={rowKey(row)}
                    role="option"
                    aria-selected={active}
                    className={`search-row${active ? " is-active" : ""}`}
                    onMouseDown={event => event.preventDefault()}
                    onClick={() => { setSelected(index); openRow(row); }}
                  >
                    <span className="search-row-icon">
                      <Icon name={row.kind === "project" ? "folder" : row.kind === "directory" ? "folder" : iconNameFor(fileTypeOf(row.name), row.name)} extra="sm" />
                    </span>
                    <span className="search-row-body">
                      {row.kind === "content" ? (
                        <span className="search-row-preview">
                          <span className="search-line">{row.line}</span>
                          <HighlightedLine text={row.preview} ranges={row.ranges} />
                        </span>
                      ) : (
                        <>
                          <span className="search-row-title">
                            {title}
                            {row.kind === "project" && row.project.targetId !== null ? <span className="search-badge">{row.project.badge?.name ?? t("search.remote")}</span> : null}
                          </span>
                          {subtitle !== null && subtitle !== undefined ? <span className="search-row-subtitle">{subtitle}</span> : null}
                        </>
                      )}
                    </span>
                    {row.kind === "directory" && !preview ? (
                      <button
                        type="button"
                        className="btn small outline search-scope-button"
                        onClick={event => { event.stopPropagation(); setDirectory(row.path); setSelected(0); inputRef.current?.focus(); }}
                      >
                        {t("search.searchInDirectory")}
                      </button>
                    ) : null}
                  </div>
                );
              })}
            </section>
          ))
        )}
      </div>
    </div>
  );
}
