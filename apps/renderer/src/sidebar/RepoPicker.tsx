import {
  useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState,
  type KeyboardEvent, type MouseEvent, type Ref,
} from "react";
import { createPortal, flushSync } from "react-dom";
import type { RepoPoolEntry } from "../../../desktop/src/repo-pool-shared";
import { surfaceWindow, useSurfaceDocument } from "../dock/SurfaceContext";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import { requestRepoPoolSettings } from "../repoPool/settingsIntent";
import type { RepoPoolRead } from "../repoPool/useRepoPoolEntries";
import "./repoPicker.css";

/** 面板高度上限：超出后在各栏内滚动。 */
const PANEL_MAX_HEIGHT = 260;
/** 面板与输入框的间距，以及弹出层离视口边缘的留白，与 AppSelect 的弹出层一致。 */
const PANEL_GAP = 6;
const VIEWPORT_MARGIN = 14;

interface PanelPosition {
  left: number;
  width: number;
  maxHeight: number;
  /** true = 面板在输入框上方，`edge` 是到包含块下沿的距离；false = 在下方，`edge` 是到包含块上沿的距离。 */
  above: boolean;
  edge: number;
}

const INITIAL_POSITION: PanelPosition = { left: 0, width: 0, maxHeight: PANEL_MAX_HEIGHT, above: false, edge: 0 };

export interface RepoPickerHandle {
  /** 把焦点放回输入框但不展开面板：对话框的初始焦点、批量结束后的收焦都用它，展开只响应用户操作。 */
  focus: () => void;
}

export interface RepoPickerProps {
  id: string;
  ref?: Ref<RepoPickerHandle> | undefined;
  /** 仓库池数据：useRepoPoolEntries() 的返回值，由对话框读取后传入。 */
  pool: RepoPoolRead;
  /** 已选的仓库，按选择顺序。 */
  value: readonly RepoPoolEntry[];
  onChange: (next: readonly RepoPoolEntry[]) => void;
  /** 输入框里的文字：展开时筛选仓库，提交时留着的内容当作手输地址。 */
  text: string;
  onTextChange: (next: string) => void;
  disabled?: boolean | undefined;
  /** 输入框的补充说明（对话框的提示段落）。 */
  describedBy?: string | undefined;
}

/**
 * [fork] Explorer「克隆到此处」的仓库字段：输入框既是仓库池的多选下拉（左栏勾选、右栏「已选」联动），
 * 也照旧接受手输地址。仓库池数据由 useRepoPoolEntries() 读出后经 `pool` 传入；没有桥的形态
 * 保留手输地址，下拉禁用并写明原因。
 * 面板照 AppSelect 的做法 portal 进对话框（留在弹窗的焦点与无障碍边界内）并用 fixed 定位，
 * 坐标按包含块换算。DOM 焦点始终留在输入框：左栏选项不可聚焦、右栏的 × 不进 Tab 序列，
 * 弹窗的 Tab 圈定不受影响。
 */
export function RepoPicker({ id, ref, pool, value, onChange, text, onTextChange, disabled, describedBy }: RepoPickerProps) {
  const { t } = useI18n();
  const doc = useSurfaceDocument();
  const win = surfaceWindow(doc);
  const { entries, error: loadError, available } = pool;
  const uid = useId();
  const listId = `${uid}-list`;
  const allTitleId = `${uid}-all`;
  const pickedTitleId = `${uid}-picked`;
  const reasonId = `${uid}-reason`;
  const input = useRef<HTMLInputElement>(null);
  const field = useRef<HTMLSpanElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  // 键盘 ↑ ↓ 移动活动选项时才把它滚进可视区；悬浮让活动项变化时不滚动，否则会和滚轮抢位置。
  const revealActive = useRef(false);
  // 为 true 期间 focus() 触发的聚焦不展开面板。
  const silentFocus = useRef(false);
  const [open, setOpen] = useState(false);
  // 当前（键盘）活动选项；筛选文字变化后回到第一项。
  const [activeId, setActiveId] = useState<string | undefined>(undefined);
  const [position, setPosition] = useState<PanelPosition>(INITIAL_POSITION);

  const listed = entries ?? [];
  const selectedIds = new Set(value.map((entry) => entry.id));
  const needle = text.trim().toLocaleLowerCase();
  // 筛选按名称和两个地址进行。
  const visible = listed.filter((entry) => !needle || [entry.name, entry.urlSsh, entry.urlHttp].join("\n").toLocaleLowerCase().includes(needle));
  const active = visible.find((entry) => entry.id === activeId) ?? visible[0];
  const optionId = (entry: RepoPoolEntry) => `${listId}-${entry.id}`;
  // 仓库池为空时没有列表可指，面板只显示「管理仓库池…」。
  const showList = listed.length > 0;
  // 还没读到仓库池时不知道它是否为空，「管理仓库池…」等读完或读取失败再给。
  const showManage = entries !== undefined || loadError !== undefined;

  const close = useCallback(() => { setOpen(false); }, []);
  const focusInput = useCallback(() => {
    silentFocus.current = true;
    try { input.current?.focus(); } finally { silentFocus.current = false; }
  }, []);
  useImperativeHandle(ref, () => ({ focus: focusInput }), [focusInput]);

  const toggle = (entry: RepoPoolEntry) => {
    onChange(selectedIds.has(entry.id) ? value.filter((item) => item.id !== entry.id) : [...value, entry]);
  };

  /** 照 AppSelect 的定位：portal 进对话框后用 fixed 定位，按包含块换算坐标；下方放不下且上方更宽时翻到上面。 */
  const place = useCallback(() => {
    const anchor = field.current;
    const popup = panel.current;
    if (!anchor || !popup) return;
    const rect = anchor.getBoundingClientRect();
    let offsetX = 0;
    let offsetY = 0;
    // fixed 定位包含块的下沿：没有 transform 之类祖先时就是视口。
    let frameBottom = win.innerHeight;
    let minLeft = 8;
    let maxRight = win.innerWidth - 8;
    let minTop = VIEWPORT_MARGIN;
    let maxBottom = win.innerHeight - VIEWPORT_MARGIN;
    let containingBlock: HTMLElement | null = null;
    const overflowClips: DOMRect[] = [];
    for (let el = popup.parentElement; el && el !== doc.documentElement; el = el.parentElement) {
      const style = win.getComputedStyle(el);
      const backdrop = style.getPropertyValue("backdrop-filter") || style.getPropertyValue("-webkit-backdrop-filter");
      if (containingBlock === null && (
        (style.transform && style.transform !== "none") ||
        (style.perspective && style.perspective !== "none") ||
        (style.filter && style.filter !== "none") ||
        (backdrop && backdrop !== "none") ||
        /\b(?:transform|perspective|filter|backdrop-filter)\b/.test(style.willChange) ||
        /\b(?:paint|layout|strict|content)\b/.test(style.contain)
      )) {
        containingBlock = el;
        const box = el.getBoundingClientRect();
        offsetX = box.left + el.clientLeft;
        offsetY = box.top + el.clientTop;
        frameBottom = offsetY + el.clientHeight;
      }
      if (style.clipPath && style.clipPath !== "none") {
        const clip = el.getBoundingClientRect();
        minLeft = Math.max(minLeft, clip.left + 8);
        maxRight = Math.min(maxRight, clip.right - 8);
        minTop = Math.max(minTop, clip.top + 8);
        maxBottom = Math.min(maxBottom, clip.bottom - 8);
      } else if (
        (containingBlock === null || containingBlock === el) &&
        ((style.overflow && style.overflow !== "visible") || (style.overflowY && style.overflowY !== "visible"))
      ) {
        overflowClips.push(el.getBoundingClientRect());
      }
    }
    if (containingBlock !== null) {
      for (const clip of overflowClips) {
        minLeft = Math.max(minLeft, clip.left + 8);
        maxRight = Math.min(maxRight, clip.right - 8);
        minTop = Math.max(minTop, clip.top + 8);
        maxBottom = Math.min(maxBottom, clip.bottom - 8);
      }
    }
    const width = Math.min(Math.max(rect.width, 220), Math.max(120, maxRight - minLeft));
    const below = maxBottom - rect.bottom - PANEL_GAP;
    const above = rect.top - minTop - PANEL_GAP;
    const flip = below < PANEL_MAX_HEIGHT && above > below;
    setPosition({
      left: Math.max(minLeft, Math.min(rect.left, maxRight - width)) - offsetX,
      width,
      maxHeight: Math.max(0, Math.min(PANEL_MAX_HEIGHT, flip ? above : below)),
      above: flip,
      edge: flip ? frameBottom - rect.top + PANEL_GAP : rect.bottom + PANEL_GAP - offsetY,
    });
  }, [doc, win]);

  // 勾选或筛选变化后重新定位：输入框下方的已选标签会让对话框变高、重新居中，面板要跟着输入框走。
  useLayoutEffect(() => { if (open) place(); }, [open, place, value.length, text]);
  useLayoutEffect(() => {
    if (!open || !active || !revealActive.current) return;
    revealActive.current = false;
    doc.getElementById(optionId(active))?.scrollIntoView?.({ block: "nearest" });
  }, [open, active?.id]);
  useEffect(() => {
    if (disabled || !available) close();
  }, [disabled, available, close]);
  useEffect(() => {
    if (!open) return;
    const isOutside = (target: EventTarget | null): boolean => {
      const node = target as Node | null;
      return node !== null && !field.current?.contains(node) && !panel.current?.contains(node);
    };
    const onPointerDown = (event: Event) => { if (isOutside(event.target)) setOpen(false); };
    // 按住面板里的非焦点区域（滚动条、留白）时，对话框表单会拿走焦点：焦点落到包着输入框的容器上不算离开。
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target as Node | null;
      if (target && field.current && target.contains(field.current)) return;
      if (isOutside(target)) setOpen(false);
    };
    // 面板里列表自己的滚动不改变输入框的位置，不用重新定位。
    const reposition = (event: Event) => {
      if (event.target instanceof win.Node && panel.current?.contains(event.target)) return;
      place();
    };
    doc.addEventListener("pointerdown", onPointerDown, true);
    doc.addEventListener("focusin", onFocusIn);
    win.addEventListener("resize", place);
    win.addEventListener("scroll", reposition, true);
    return () => {
      doc.removeEventListener("pointerdown", onPointerDown, true);
      doc.removeEventListener("focusin", onFocusIn);
      win.removeEventListener("resize", place);
      win.removeEventListener("scroll", reposition, true);
    };
  }, [doc, win, open, place]);

  const keys = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || !available) return;
    // Esc 只收起面板：不再冒泡到对话框（那里 Esc 会关弹窗）。
    if (event.key === "Escape" && open) {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.key === "Tab" && open) {
      // 先同步收起，对话框的 Tab 圈定看到的才是收起后的控件；焦点照常移到下一个输入框。
      flushSync(close);
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      event.stopPropagation();
      if (!open) {
        revealActive.current = true;
        setActiveId(event.key === "ArrowUp" ? visible.at(-1)?.id : undefined);
        setOpen(true);
        return;
      }
      const current = visible.findIndex((entry) => entry.id === active?.id);
      const next = visible[(current + (event.key === "ArrowUp" ? -1 : 1) + visible.length) % visible.length];
      if (next) { revealActive.current = true; setActiveId(next.id); }
      return;
    }
    if (open && active && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      event.stopPropagation();
      toggle(active);
    }
  };

  const expand = () => { if (available && !disabled) setOpen(true); };
  const placeholder = !available
    ? t("forkExt.cloneInto.urlPlaceholder")
    : value.length
      ? t("forkExt.cloneInto.picker.placeholderSelected", { count: value.length })
      : t("forkExt.cloneInto.picker.placeholder");
  const pickedTitle = t("forkExt.cloneInto.picker.selected", { count: value.length });
  const removeButton = (entry: RepoPoolEntry) => (
    <button type="button" className="repo-picker-remove" tabIndex={-1} aria-label={t("forkExt.cloneInto.picker.remove", { name: entry.name })}
      disabled={disabled} onMouseDown={(event) => event.preventDefault()} onClick={() => toggle(entry)}>
      <Icon name="x" extra="sm" />
    </button>
  );
  // 按住面板里任何位置（滚动条、留白）都不让焦点离开输入框：焦点一旦落到对话框表单上，面板就会被当成「点到外面」收起。
  const keepFocus = (event: MouseEvent<HTMLElement>) => { event.preventDefault(); };
  const panelStyle = { left: position.left, width: position.width, maxHeight: position.maxHeight, ...(position.above ? { bottom: position.edge } : { top: position.edge }) };
  let content;
  if (!showList) {
    content = (
      <div ref={panel} className="repo-picker-panel repo-picker-panel-single" data-side={position.above ? "top" : "bottom"} style={panelStyle} onMouseDown={keepFocus}>
        {loadError ? <p className="repo-picker-note repo-picker-note-error">{loadError}</p> : null}
        {entries === undefined && !loadError ? <p className="repo-picker-note">{t("forkExt.cloneInto.picker.loading")}</p> : null}
        {showManage ? (
          <button type="button" className="repo-picker-manage"
            onClick={() => { close(); requestRepoPoolSettings(); }}>{t("forkExt.cloneInto.picker.manage")}</button>
        ) : null}
      </div>
    );
  } else {
    content = (
      <div ref={panel} className="repo-picker-panel" data-side={position.above ? "top" : "bottom"} style={panelStyle} onMouseDown={keepFocus}>
        <div className="repo-picker-pane">
          <div id={allTitleId} className="repo-picker-pane-title">{t("forkExt.cloneInto.picker.all", { count: visible.length })}</div>
          <div id={listId} role="listbox" aria-multiselectable="true" aria-labelledby={allTitleId} className="repo-picker-options">
            {visible.map((entry) => {
              const selected = selectedIds.has(entry.id);
              return (
                <div key={entry.id} id={optionId(entry)} role="option" aria-selected={selected} tabIndex={-1} data-tip={entry.name}
                  className="repo-picker-option" data-active={active?.id === entry.id ? "true" : undefined}
                  onPointerMove={() => { setActiveId(entry.id); }} onClick={() => toggle(entry)}>
                  <span className="repo-picker-check" aria-hidden="true">{selected ? <Icon name="check" extra="sm" /> : null}</span>
                  <span className="repo-picker-option-text">
                    <span className="repo-picker-option-name">{entry.name}</span>
                    {entry.description ? <span className="repo-picker-option-desc">{entry.description}</span> : null}
                  </span>
                </div>
              );
            })}
            {visible.length ? null : <div className="repo-picker-empty" role="status">{t("forkExt.cloneInto.picker.noMatch")}</div>}
          </div>
          {loadError ? <p className="repo-picker-note repo-picker-note-error">{loadError}</p> : null}
        </div>
        <div className="repo-picker-pane">
          <div id={pickedTitleId} className="repo-picker-pane-title">{pickedTitle}</div>
          <ul className="repo-picker-picked" aria-labelledby={pickedTitleId}>
            {value.map((entry) => (
              <li key={entry.id} className="repo-picker-picked-row" data-tip={entry.name}>
                <span className="repo-picker-option-name">{entry.name}</span>
                {removeButton(entry)}
              </li>
            ))}
          </ul>
        </div>
      </div>
    );
  }

  return (
    <div className="repo-picker">
      <span ref={field} className="clone-into-input repo-picker-field">
        <Icon name="branch" />
        <input
          ref={input} id={id} type="text" role="combobox" value={text} disabled={disabled} autoComplete="off" spellCheck={false}
          aria-haspopup="listbox" aria-expanded={open} aria-controls={open && showList ? listId : undefined}
          aria-autocomplete="list" aria-activedescendant={open && active ? optionId(active) : undefined}
          aria-describedby={[describedBy, available ? undefined : reasonId].filter(Boolean).join(" ") || undefined}
          placeholder={placeholder}
          onFocus={() => { if (!silentFocus.current) expand(); }}
          onClick={expand}
          onChange={(event) => { onTextChange(event.target.value); setActiveId(undefined); expand(); }}
          onKeyDown={keys}
        />
        <button type="button" className="repo-picker-toggle" tabIndex={-1} aria-hidden="true" disabled={disabled || !available}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => { if (!available || disabled) return; if (open) close(); else { focusInput(); setOpen(true); } }}>
          <Icon name="chevron-d" extra="sm" />
        </button>
      </span>
      {value.length ? (
        <ul className="repo-picker-chips" aria-label={pickedTitle} aria-hidden={open ? true : undefined}>
          {value.map((entry) => (
            <li key={entry.id} className="repo-picker-chip" data-tip={entry.name}>
              <span className="repo-picker-chip-name">{entry.name}</span>
              {removeButton(entry)}
            </li>
          ))}
        </ul>
      ) : null}
      {available ? null : <p id={reasonId} className="repo-picker-reason">{t("forkExt.cloneInto.picker.unavailable")}</p>}
      {open && available && !disabled ? createPortal(content, field.current?.closest("[role='dialog']") ?? doc.body) : null}
    </div>
  );
}
