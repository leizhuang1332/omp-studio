import { useLayoutEffect, useRef, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { useSurfaceDocument } from "../dock/SurfaceContext";

type Axis = "x" | "y";

/** 按拖动方向给的默认大小：竖着的手柄改宽度（`x`），横着的改高度（`y`）。 */
export interface SplitReset {
  readonly x?: number | undefined;
  readonly y?: number | undefined;
}

export interface SplitHandleProps {
  /** 竖着的手柄拖动改宽度，横着的改高度。`auto`：用的时候量它自己是竖是横（面板变窄时各栏改成上下排）。 */
  readonly axis: Axis | "auto";
  /** 拖动的是手柄前面那一栏还是后面那一栏；另一边那一栏跟着让出或补上地方。 */
  readonly side: "before" | "after";
  /** 双击手柄或按 Enter 回到的大小。 */
  readonly reset: SplitReset;
  readonly label: string;
  /** 松手、按方向键或回到默认大小之后：被拖那一栏现在多大，沿哪个方向。 */
  readonly onResize: (px: number, axis: Axis) => void;
}

/** 面板里的栏都是 HTML 元素；按节点类型认，不看它属于哪个文档（面板可能开在独立窗口里）。 */
const sibling = (node: Element | null): HTMLElement | undefined => (node?.nodeType === 1 ? (node as HTMLElement) : undefined);

/** 手柄两侧的两栏：先是被拖的那一栏，后是跟着让地方的那一栏。 */
function neighbours(handle: HTMLElement, side: "before" | "after"): readonly [HTMLElement, HTMLElement] | undefined {
  const before = sibling(handle.previousElementSibling);
  const after = sibling(handle.nextElementSibling);
  if (before === undefined || after === undefined) return undefined;
  return side === "before" ? [before, after] : [after, before];
}

/** 这一栏沿这个方向现在多大。 */
const sizeOf = (pane: HTMLElement, axis: Axis): number => axis === "x" ? pane.getBoundingClientRect().width : pane.getBoundingClientRect().height;

/** 样式里写的最小尺寸；没写、或者排不了版时是 0。 */
const minimumOf = (pane: HTMLElement, axis: Axis): number => {
  const declared = parseFloat(axis === "x" ? getComputedStyle(pane).minWidth : getComputedStyle(pane).minHeight);
  return Number.isFinite(declared) ? declared : 0;
};

/**
 * 被拖的那一栏现在多大、最小和最大能到多大：跟着让地方的那一栏缩到它自己的最小尺寸为止。
 * 两栏都量不出大小（排不了版的环境）时不设上下限。
 */
function bounds(handle: HTMLElement, side: "before" | "after", axis: Axis): { readonly now: number; readonly min: number; readonly max: number } {
  const panes = neighbours(handle, side);
  if (panes === undefined) return { now: 0, min: 0, max: Number.POSITIVE_INFINITY };
  const now = sizeOf(panes[0], axis);
  const room = now + sizeOf(panes[1], axis);
  return { now, min: minimumOf(panes[0], axis), max: room > 0 ? room - minimumOf(panes[1], axis) : Number.POSITIVE_INFINITY };
}

/**
 * [fork] 两栏之间的手柄：拖动改被拖那一栏的大小（照 GitPanelSplit 的做法，拖的时候直接写它的大小，松手才提交），
 * 另一栏跟着让地方，到它自己的最小尺寸为止。方向键一次走 16px（按住 Shift 走 48px），Enter 或双击回到默认大小。
 * 两栏的最小尺寸从样式里读：面板把最小值写在它们的 `min-width` / `min-height` 上，手柄这边不另记一份。
 */
export function SplitHandle({ axis, side, reset, label, onResize }: SplitHandleProps) {
  const document = useSurfaceDocument();
  const ref = useRef<HTMLDivElement>(null);
  /** 竖是横要到排完版才知道：手柄比高就是竖着的。 */
  const directionOf = (handle: HTMLElement): Axis => {
    const box = handle.getBoundingClientRect();
    return axis === "auto" ? (box.height > box.width ? "x" : "y") : axis;
  };
  // 每次渲染后把被拖那一栏现在的大小报给辅助技术。
  useLayoutEffect(() => {
    const handle = ref.current;
    const panes = handle === null ? undefined : neighbours(handle, side);
    if (handle === null || panes === undefined) return;
    handle.setAttribute("aria-valuenow", String(Math.round(sizeOf(panes[0], directionOf(handle)))));
  });

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const handle = event.currentTarget;
    const panes = neighbours(handle, side);
    if (panes === undefined) return;
    const [sized] = panes;
    const direction = directionOf(handle);
    const { now, min, max } = bounds(handle, side, direction);
    // 手柄往右（往下）走：前面那一栏跟着变大，后面那一栏变小。
    const sign = side === "before" ? 1 : -1;
    const start = direction === "x" ? event.clientX : event.clientY;
    event.preventDefault();
    document.getSelection()?.removeAllRanges();
    handle.classList.add("dragging");
    handle.setPointerCapture(event.pointerId);
    const previousCursor = document.body.style.cursor;
    const previousSelect = document.body.style.userSelect;
    document.body.classList.add("is-resizing");
    document.body.style.cursor = direction === "x" ? "col-resize" : "row-resize";
    document.body.style.userSelect = "none";
    let latest = now;
    const move = (next: PointerEvent) => {
      next.preventDefault();
      const at = direction === "x" ? next.clientX : next.clientY;
      latest = Math.round(Math.min(max, Math.max(min, now + sign * (at - start))));
      sized.style.flexBasis = `${latest}px`;
      handle.setAttribute("aria-valuenow", String(latest));
    };
    const up = () => {
      handle.classList.remove("dragging");
      document.body.classList.remove("is-resizing");
      document.body.style.cursor = previousCursor;
      document.body.style.userSelect = previousSelect;
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", up);
      sized.style.flexBasis = "";
      onResize(latest, direction);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const handle = event.currentTarget;
    const direction = directionOf(handle);
    // 往手柄让它变大的那边走：前面那一栏是朝右（朝下），后面那一栏反过来。
    const grows = side === "before" ? (direction === "x" ? "ArrowRight" : "ArrowDown") : (direction === "x" ? "ArrowLeft" : "ArrowUp");
    const shrinks = side === "before" ? (direction === "x" ? "ArrowLeft" : "ArrowUp") : (direction === "x" ? "ArrowRight" : "ArrowDown");
    const { now, min, max } = bounds(handle, side, direction);
    const step = event.shiftKey ? 48 : 16;
    let next: number;
    if (event.key === "Enter") next = reset[direction] ?? now;
    else if (event.key === grows) next = now + step;
    else if (event.key === shrinks) next = now - step;
    else return;
    event.preventDefault();
    onResize(Math.round(Math.min(max, Math.max(min, next))), direction);
  };

  return (
    <div
      ref={ref}
      className={`idea-git-split${axis === "y" ? " idea-git-split-row" : ""}`}
      role="separator"
      tabIndex={0}
      aria-label={label}
      onPointerDown={onPointerDown}
      onDoubleClick={event => {
        const direction = directionOf(event.currentTarget);
        const size = reset[direction];
        if (size !== undefined) onResize(size, direction);
      }}
      onKeyDown={onKeyDown}
    />
  );
}
