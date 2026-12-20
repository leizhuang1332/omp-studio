import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../../i18n";
import { PreviewModeProvider } from "../../preview/PreviewContext";
import { deriveMinimapMarks } from "../ConversationMinimap";
import { timelineRowKey, type TimelineRow } from "../conversationViewModel";
import { ConversationMinimap, cardText } from "./ConversationMinimapSkin";

/* 只数换皮这一侧向上游要圆点清单的次数：上游组件内部调用的是模块里的本地引用，不经过这里。 */
vi.mock("../ConversationMinimap", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../ConversationMinimap")>();
  return { ...actual, deriveMinimapMarks: vi.fn(actual.deriveMinimapMarks) };
});

const ROWS: TimelineRow[] = [
  { type: "user", itemId: "u1", createdAt: "t1", text: "帮我修一下登录页" },
  { type: "assistant", itemId: "a1", createdAt: "t2", segments: [{ type: "text", key: "k1", text: "好的，我先看一下相关文件。" }], status: "completed" },
  { type: "compaction", item: { kind: "compaction", itemId: "cp1", parentId: null, createdAt: "t3", summary: "早期对话压缩" } },
];
const TOOL_ROWS: TimelineRow[] = [
  { type: "user", itemId: "t-u1", createdAt: "t", text: "跑一下测试" },
  { type: "assistant", itemId: "t-a1", createdAt: "t", status: "completed", segments: [
    { type: "batch", key: "k", tools: [{ toolCallId: "c", toolName: "Bash", arguments: { command: "npm test" }, status: "succeeded" }] },
  ] },
];

/** 与真实结构一致：滚动容器和小地图（连同换皮的标记）是对话区的直接子节点。 */
function Harness({ rows, preview = false }: { rows: readonly TimelineRow[]; preview?: boolean }) {
  const scrollerRef = useRef<HTMLElement | null>(null);
  return (
    <div className="convo-wrap">
      <div data-testid="scroller" className="convo-scroll" ref={(element) => { scrollerRef.current = element; }}>
        <div className="convo-doc">
          {rows.map((row) => <div key={timelineRowKey(row)} data-item-id={timelineRowKey(row)} className="ev" />)}
        </div>
      </div>
      <ConversationMinimap rows={rows} scrollerRef={scrollerRef} preview={preview} />
    </div>
  );
}

/** jsdom 布局为零，须在首帧同步之前手工注入几何。 */
function injectGeometry(container: HTMLElement, scrollHeight: number, clientHeight: number): void {
  const scroller = screen.getByTestId("scroller");
  Object.defineProperty(scroller, "scrollHeight", { configurable: true, get: () => scrollHeight });
  Object.defineProperty(scroller, "clientHeight", { configurable: true, get: () => clientHeight });
  Object.defineProperty(scroller, "scrollTop", { configurable: true, writable: true, value: 0 });
  scroller.getBoundingClientRect = () => ({ top: 0, bottom: 0, left: 0, right: 0, height: 0, width: 0, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
  container.querySelectorAll<HTMLElement>("[data-item-id]").forEach((node, index) => {
    node.getBoundingClientRect = () => ({ top: index * 100, bottom: index * 100 + 100, left: 0, right: 0, height: 100, width: 0, x: 0, y: index * 100, toJSON: () => ({}) }) as DOMRect;
  });
}

async function paint(): Promise<void> {
  await act(async () => { vi.advanceTimersToNextFrame(); vi.advanceTimersByTime(1); });
}

describe("cardText", () => {
  it("多行文本第一行当标题、其余当摘要；只有一行时整段当摘要，不重复", () => {
    const localize = (key: string) => key;
    expect(cardText({ itemId: "a", type: "user", labelKey: "l", preview: "标题行\n\n正文一\n正文二", turn: 1 }, localize)).toEqual({ title: "标题行", excerpt: "正文一\n正文二" });
    expect(cardText({ itemId: "a", type: "user", labelKey: "l", preview: "只有一行", turn: 1 }, localize)).toEqual({ title: "", excerpt: "只有一行" });
    expect(cardText({ itemId: "a", type: "compact", labelKey: "l", preview: "", previewKey: "conversation.previewKey", turn: 1 }, localize)).toEqual({ title: "", excerpt: "conversation.previewKey" });
    expect(cardText({ itemId: "a", type: "error", labelKey: "l", preview: "network", previewError: true, turn: 1 }, (key, params) => `${key}:${String(params?.error)}`)).toEqual({ title: "", excerpt: "forkExt.minimapSkin.sendFailed:network" });
  });
});

describe("对话小地图换皮", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
    window.localStorage.removeItem("omp.fork.minimapSkin");
    window.history.replaceState(null, "", "/");
  });

  it("上游小地图照常渲染：圆点、视口条、底部工具都在，旁边多出皮肤标记", async () => {
    vi.useFakeTimers();
    const view = render(<Harness rows={ROWS} />);
    injectGeometry(view.container, 500, 250);
    await paint();
    const minimap = view.container.querySelector<HTMLElement>(".minimap")!;
    expect(minimap.querySelector("#mmTrack")).not.toBeNull();
    expect(minimap.querySelectorAll(".mm-mark").length).toBe(3);
    // 视口条仍由上游定位和显示；换皮只改画法。
    expect(minimap.querySelector<HTMLElement>("#mmViewport")!.style.display).not.toBe("none");
    expect([...minimap.querySelectorAll(".minimap-tools button")].map((button) => button.getAttribute("aria-label"))).toEqual(["筛选事件", "回到最新"]);
    expect(view.container.querySelector(".convo-wrap > .ms-scope")).not.toBeNull();
  });

  it("悬停圆点显示标题加摘要的卡片，不再带回合序号；移开片刻后收起", async () => {
    vi.useFakeTimers();
    const multi: TimelineRow = { type: "user", itemId: "u0", createdAt: "t0", text: "结论先行\n\n先看依赖\n再看测试" };
    const view = render(<Harness rows={[multi, ...ROWS]} />);
    injectGeometry(view.container, 500, 250);
    await paint();
    const mark = (name: string): HTMLElement => view.container.querySelector<HTMLElement>(`.minimap .mm-mark[aria-label="${name}"]`)!;
    expect(view.container.querySelector(".ms-card")).toBeNull();
    fireEvent.mouseEnter(mark("#1 用户消息"));
    const card = view.container.querySelector<HTMLElement>(".ms-card")!;
    expect(card.querySelector(".ms-card-title")?.textContent).toBe("结论先行");
    expect(card.querySelector(".ms-card-excerpt")?.textContent).toBe("先看依赖\n再看测试");
    expect(card.textContent?.startsWith("#01")).toBe(false);
    // 上游自己的悬停卡仍会挂出来，由样式表隐藏。
    expect(view.container.querySelector(".minimap .mm-preview")).not.toBeNull();
    fireEvent.mouseLeave(mark("#1 用户消息"));
    expect(view.container.querySelector(".ms-card")).not.toBeNull();
    act(() => { vi.advanceTimersByTime(300); });
    expect(view.container.querySelector(".ms-card")).toBeNull();
  });

  it("键盘聚焦圆点同样显示卡片，Esc 收起", async () => {
    vi.useFakeTimers();
    const view = render(<Harness rows={ROWS} />);
    injectGeometry(view.container, 500, 250);
    await paint();
    const mark = view.container.querySelector<HTMLElement>('.minimap .mm-mark[aria-label="#1 用户消息"]')!;
    act(() => { mark.focus(); });
    expect(view.container.querySelector(".ms-card-excerpt")?.textContent).toBe("帮我修一下登录页");
    act(() => { mark.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(view.container.querySelector(".ms-card")).toBeNull();
  });

  it("圆点清单只在悬停时才向上游要，不跟着流式每一帧重算", async () => {
    vi.useFakeTimers();
    vi.mocked(deriveMinimapMarks).mockClear();
    const view = render(<Harness rows={ROWS} />);
    injectGeometry(view.container, 500, 250);
    await paint();
    // 流式期间每帧 rows 都换身份：没有悬停就不该再派生一遍。
    view.rerender(<Harness rows={[...ROWS]} />);
    await paint();
    view.rerender(<Harness rows={[...ROWS]} />);
    await paint();
    expect(deriveMinimapMarks).not.toHaveBeenCalled();
    fireEvent.mouseEnter(view.container.querySelector<HTMLElement>('.minimap .mm-mark[aria-label="#1 用户消息"]')!);
    expect(deriveMinimapMarks).toHaveBeenCalledTimes(1);
  });

  it("同一已挂载页面 zh → en → zh：卡片里的工具摘要跟着换，节点不换", async () => {
    vi.useFakeTimers();
    const content = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><Harness rows={TOOL_ROWS} /></I18nProvider>;
    const view = render(content("zh"));
    injectGeometry(view.container, 500, 250);
    await paint();
    fireEvent.mouseEnter(view.container.querySelector<HTMLElement>(".minimap .mm-mark.bash")!);
    const text = () => view.container.querySelector(".ms-card-excerpt")?.textContent ?? "";
    const zh = text();
    expect(zh).toContain("运行 1 条命令");
    view.rerender(content("en"));
    expect(text().length).toBeGreaterThan(0);
    expect(text()).not.toBe(zh);
    view.rerender(content("zh"));
    expect(text()).toBe(zh);
    expect(view.container.querySelectorAll(".minimap")).toHaveLength(1);
  });

  it.each([true, false])("预览模式的卡片按演示标记开关显示「演示」（marks=%s）", async (marks) => {
    window.history.replaceState(null, "", marks ? "/?preview=1" : "/?preview=1&marks=off");
    vi.useFakeTimers();
    const view = render(<PreviewModeProvider switchEnabled><Harness rows={ROWS} preview /></PreviewModeProvider>);
    injectGeometry(view.container, 500, 250);
    await paint();
    fireEvent.mouseEnter(view.container.querySelector<HTMLElement>('.minimap .mm-mark[aria-label="#1 用户消息"]')!);
    expect(view.container.querySelector(".ms-card-demo")?.textContent).toBe(marks ? "演示" : undefined);
  });

  it("没有行时不画卡片", async () => {
    vi.useFakeTimers();
    const view = render(<Harness rows={[]} />);
    expect(view.container.querySelector(".ms-card")).toBeNull();
    expect(view.container.querySelector(".convo-wrap > .ms-scope")).not.toBeNull();
  });

  it("回退开关关闭时只剩上游小地图，皮肤标记不在", async () => {
    window.localStorage.setItem("omp.fork.minimapSkin", "off");
    vi.useFakeTimers();
    const view = render(<Harness rows={ROWS} />);
    injectGeometry(view.container, 500, 250);
    await paint();
    expect(view.container.querySelector(".minimap #mmTrack")).not.toBeNull();
    expect(view.container.querySelector(".ms-scope")).toBeNull();
  });
});
