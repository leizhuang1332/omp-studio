/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SplitHandle, type SplitHandleProps } from "./SplitHandle";

// jsdom 没有 PointerEvent：拿一个带 pointerId 的 MouseEvent 代替，和 BackgroundTasksDock.test.tsx 一样。
vi.stubGlobal("PointerEvent", class extends MouseEvent {
  pointerId: number;
  constructor(type: string, init: PointerEventInit = {}) { super(type, init); this.pointerId = init.pointerId ?? 1; }
});

/** jsdom 不排版：按类名给每个元素的宽、高。 */
function layout(sizes: Readonly<Record<string, readonly [number, number]>>) {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const named = Object.entries(sizes).find(([name]) => this.classList.contains(name));
    const [width, height] = named?.[1] ?? [0, 0];
    return { width, height } as DOMRect;
  });
}

/** 手柄前面一栏（first）、手柄、后面一栏（second）；最小值写在它们的内联样式上，和面板里一样。 */
function fixture(props: Partial<SplitHandleProps> = {}) {
  const onResize = vi.fn();
  render(
    <div>
      <div className="first" style={{ minWidth: 140, minHeight: 72 }} />
      <SplitHandle axis="x" side="before" reset={{ x: 220, y: 160 }} label="拖我" onResize={onResize} {...props} />
      <div className="second" style={{ minWidth: 240, minHeight: 96 }} />
    </div>,
  );
  const handle = screen.getByRole("separator", { name: "拖我" }) as HTMLElement;
  handle.setPointerCapture = vi.fn();
  return { handle, first: handle.previousElementSibling as HTMLElement, second: handle.nextElementSibling as HTMLElement, onResize };
}

const pointer = (type: "pointerDown" | "pointerMove" | "pointerUp", handle: HTMLElement, at: number, button = 0) =>
  fireEvent[type](handle, { button, pointerId: 1, clientX: at, clientY: at });
/** 从 `from` 拖到 `to` 再松手。 */
const drag = (handle: HTMLElement, from: number, to: number) => {
  pointer("pointerDown", handle, from);
  pointer("pointerMove", handle, to);
  pointer("pointerUp", handle, to);
};

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it("writes the pane's size while it is dragged and hands it over once let go", () => {
  layout({ first: [220, 400], "idea-git-split": [6, 400], second: [500, 400] });
  const { handle, first, onResize } = fixture();
  pointer("pointerDown", handle, 100);
  pointer("pointerMove", handle, 150);
  // 拖的时候直接写这一栏的大小，还没提交。
  expect(first.style.flexBasis).toBe("270px");
  expect(onResize).not.toHaveBeenCalled();
  pointer("pointerMove", handle, 90);
  expect(first.style.flexBasis).toBe("210px");
  pointer("pointerUp", handle, 90);
  // 松手：大小交还给面板的状态，内联的那份撤掉。
  expect(first.style.flexBasis).toBe("");
  expect(onResize).toHaveBeenCalledTimes(1);
  expect(onResize).toHaveBeenCalledWith(210, "x");
  expect(handle.getAttribute("aria-valuenow")).toBe("210");
});

it("stops where the pane reaches its minimum, or where the pane next to it runs out of room", () => {
  layout({ first: [220, 400], "idea-git-split": [6, 400], second: [500, 400] });
  const { handle, onResize } = fixture();
  // 最多长到右边那一栏剩它自己的最小宽度（240）。
  drag(handle, 100, 1099);
  expect(onResize).toHaveBeenLastCalledWith(480, "x");
  // 再拖也不会小于它自己的最小宽度。
  drag(handle, 1099, -900);
  expect(onResize).toHaveBeenLastCalledWith(140, "x");
});

it("sizes the pane after the handle when told to, shrinking it as the handle moves away", () => {
  layout({ first: [220, 400], "idea-git-split": [6, 400], second: [500, 400] });
  const { handle, second, onResize } = fixture({ side: "after" });
  drag(handle, 600, 650);
  expect(second.style.flexBasis).toBe("");
  expect(onResize).toHaveBeenLastCalledWith(450, "x");
  // 往左拖它变大，最多到左边那一栏剩它自己的最小宽度（140）。
  drag(handle, 600, 0);
  expect(onResize).toHaveBeenLastCalledWith(580, "x");
});

it("follows the pointer up and down for a horizontal handle", () => {
  layout({ first: [400, 220], "idea-git-split": [400, 6], second: [400, 300] });
  const { handle, first, onResize } = fixture({ axis: "y" });
  pointer("pointerDown", handle, 100);
  pointer("pointerMove", handle, 140);
  expect(first.style.flexBasis).toBe("260px");
  pointer("pointerUp", handle, 140);
  expect(onResize).toHaveBeenCalledWith(260, "y");
  // 最小取它样式里的 min-height，最大到下面那一栏剩它自己的最小高度。
  drag(handle, 100, -900);
  expect(onResize).toHaveBeenLastCalledWith(72, "y");
  drag(handle, 100, 1099);
  expect(onResize).toHaveBeenLastCalledWith(424, "y");
});

it("works out from its own shape whether the panes are side by side or stacked", () => {
  // 面板够宽：手柄是竖着的，拖动改宽度。
  layout({ first: [220, 400], "idea-git-split": [6, 400], second: [500, 400] });
  const wide = fixture({ axis: "auto" });
  drag(wide.handle, 100, 130);
  expect(wide.onResize).toHaveBeenLastCalledWith(250, "x");
  wide.onResize.mockClear();
  fireEvent.keyDown(wide.handle, { key: "ArrowRight" });
  fireEvent.keyDown(wide.handle, { key: "Enter" });
  expect(wide.onResize.mock.calls).toEqual([[236, "x"], [220, "x"]]);
  // 面板变窄、上下排：同一个手柄是横着的，拖动改高度。
  cleanup();
  layout({ first: [400, 160], "idea-git-split": [400, 6], second: [400, 300] });
  const stacked = fixture({ axis: "auto" });
  drag(stacked.handle, 100, 130);
  expect(stacked.onResize).toHaveBeenLastCalledWith(190, "y");
  fireEvent.keyDown(stacked.handle, { key: "ArrowDown" });
  fireEvent.keyDown(stacked.handle, { key: "Enter" });
  expect(stacked.onResize.mock.calls.slice(1)).toEqual([[176, "y"], [160, "y"]]);
});

it("moves in steps with the arrow keys, further with Shift held, and goes back to the default size", () => {
  layout({ first: [220, 400], "idea-git-split": [6, 400], second: [500, 400] });
  const { handle, onResize } = fixture();
  fireEvent.keyDown(handle, { key: "ArrowRight" });
  fireEvent.keyDown(handle, { key: "ArrowLeft", shiftKey: true });
  // 别的按键不碰它。
  fireEvent.keyDown(handle, { key: "ArrowDown" });
  fireEvent.keyDown(handle, { key: "Enter" });
  fireEvent.doubleClick(handle);
  expect(onResize.mock.calls).toEqual([[236, "x"], [172, "x"], [220, "x"], [220, "x"]]);
  // 手柄后面那一栏：往右是变小。
  cleanup();
  const after = fixture({ side: "after" });
  fireEvent.keyDown(after.handle, { key: "ArrowRight" });
  expect(after.onResize).toHaveBeenLastCalledWith(484, "x");
});

it("leaves the panes alone for the other mouse buttons", () => {
  layout({ first: [220, 400], "idea-git-split": [6, 400], second: [500, 400] });
  const { handle, first, onResize } = fixture();
  drag(handle, 100, 400);
  pointer("pointerDown", handle, 100, 2);
  pointer("pointerMove", handle, 400, 2);
  pointer("pointerUp", handle, 400, 2);
  expect(first.style.flexBasis).toBe("");
  expect(onResize).toHaveBeenCalledTimes(1);
});
