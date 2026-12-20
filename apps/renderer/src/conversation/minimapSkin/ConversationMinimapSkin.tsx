import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import { useI18n } from "../../i18n";
import { usePreviewMode } from "../../preview/PreviewContext";
import { ConversationMinimap as UpstreamMinimap, deriveMinimapMarks, type MinimapMark } from "../ConversationMinimap";
import { timelineStructureToken } from "../conversationViewModel";
import { minimapSkinEnabled } from "./minimapSkinPreference";
import "./minimapSkin.css";

type MinimapSkinProps = ComponentProps<typeof UpstreamMinimap>;

/** 悬停卡延迟隐藏的时间，期间可以移进卡片。 */
const CARD_HIDE_DELAY_MS = 250;
const TITLE_MAX = 120;
const EXCERPT_MAX = 400;

function clip(text: string, limit: number): string {
  const characters = Array.from(text);
  return characters.length > limit ? `${characters.slice(0, limit).join("")}…` : text;
}

/**
 * 卡片文字：第一行当标题，其余当摘要。只有一行时不另起标题，整段当摘要，免得标题是
 * 摘要的开头、同一句出现两遍。
 */
export function cardText(mark: MinimapMark, localize: (key: string, params?: Record<string, string | number>) => string): { title: string; excerpt: string } {
  const text = mark.previewKey !== undefined ? localize(mark.previewKey)
    : mark.previewError === true ? localize("forkExt.minimapSkin.sendFailed", { error: mark.preview })
    : mark.preview;
  const lines = text.split("\n").map((line) => line.trim()).filter((line) => line.length > 0);
  if (lines.length <= 1) return { title: "", excerpt: clip(lines[0] ?? "", EXCERPT_MAX) };
  return { title: clip(lines[0] ?? "", TITLE_MAX), excerpt: clip(lines.slice(1).join("\n"), EXCERPT_MAX) };
}

function cssEscape(value: string): string {
  return typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(value) : value.replace(/"/g, '\\"');
}

/**
 * [fork] 给上游小地图换皮，在 `ConversationPane` 里换挂上游的同名组件。
 *
 * 上游的 `ConversationMinimap` 原样渲染：圆点的派生、测量、折叠、跳转、视口指示、底部工具
 * 和性能规矩都是它的，上游以后的修复自动继承。fork 只做两件事，全在自己的样式表和这个
 * 文件里：
 * - 用 `.convo-wrap:has(> .ms-scope)` 限定的规则覆盖上游小地图的外观：轨道透明，圆点改成
 *   左对齐的灰色短横线，不画参考线；视口指示改成贴轨道右缘的细线，仍然可拖；底部工具
 *   保留，改成不显眼的样式；上游的悬停卡不画。
 * - 悬停圆点时显示「标题 + 摘要」的卡片。
 *
 * `.ms-scope` 是一个不显示的标记节点，只给样式表当作用域：回退开关
 * （`omp.fork.minimapSkin`）关闭时它不在，皮肤规则一条都不命中，回到上游原样。
 */
export function ConversationMinimap(props: MinimapSkinProps) {
  if (!minimapSkinEnabled()) return <UpstreamMinimap {...props} />;
  return (
    <>
      <span className="ms-scope" aria-hidden="true" />
      <UpstreamMinimap {...props} />
      <MinimapHoverCard {...props} />
    </>
  );
}

function MinimapHoverCard({ rows, scrollerRef, preview = false }: MinimapSkinProps) {
  const { t, resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const { marks: previewMarks } = usePreviewMode();
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const hideTimerRef = useRef<number | null>(null);

  /* 只在悬停着圆点时才向上游要圆点清单：上游组件内部已经算过一遍，平时不跟着流式再算。
     与上游同一做法：挂结构令牌而不是 `rows` 身份。 */
  const hovering = hoveredId !== null;
  const structureToken = timelineStructureToken(rows);
  const marks = useMemo(() => (hovering ? deriveMinimapMarks(rows, zh) : undefined), [hovering, structureToken, zh]);
  const hovered = hoveredId === null || marks === undefined ? undefined : marks.find((mark) => mark.itemId === hoveredId);

  /* 延迟隐藏，可移进卡片取消。键盘与鼠标走同一条路，都先撤销待隐藏定时器。 */
  const cancelHide = useCallback((): void => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);
  const scheduleHide = useCallback((): void => {
    cancelHide();
    hideTimerRef.current = window.setTimeout(() => setHoveredId(null), CARD_HIDE_DELAY_MS);
  }, [cancelHide]);
  const showCard = useCallback((id: string): void => {
    cancelHide();
    setHoveredId(id);
  }, [cancelHide]);
  useEffect(() => cancelHide, [cancelHide]);
  /* 被悬停的圆点折叠掉或换会话后不在了：悬停态跟着清，免得它回来时卡片凭空再出现。 */
  useEffect(() => { if (hoveredId !== null && hovered === undefined) setHoveredId(null); }, [hovered, hoveredId]);

  /* 圆点是上游渲染的按钮；在它的根节点上监听，不改上游的 JSX。 */
  useLayoutEffect(() => {
    const minimap = scrollerRef.current?.parentElement?.querySelector<HTMLElement>(":scope > .minimap") ?? null;
    if (minimap === null) return;
    const markOf = (target: EventTarget | null): HTMLElement | null =>
      target instanceof Element ? target.closest<HTMLElement>(".mm-mark") : null;
    const onOver = (event: Event): void => {
      const mark = markOf(event.target);
      const id = mark?.dataset.markId;
      if (mark !== null && id !== undefined) showCard(id);
    };
    const onOut = (event: Event): void => {
      if (markOf(event.target) !== null) scheduleHide();
    };
    const onKey = (event: Event): void => {
      if (event instanceof KeyboardEvent && event.key === "Escape") {
        cancelHide();
        setHoveredId(null);
      }
    };
    minimap.addEventListener("mouseover", onOver);
    minimap.addEventListener("mouseout", onOut);
    minimap.addEventListener("focusin", onOver);
    minimap.addEventListener("focusout", onOut);
    minimap.addEventListener("keydown", onKey);
    return () => {
      minimap.removeEventListener("mouseover", onOver);
      minimap.removeEventListener("mouseout", onOut);
      minimap.removeEventListener("focusin", onOver);
      minimap.removeEventListener("focusout", onOut);
      minimap.removeEventListener("keydown", onKey);
    };
  }, [cancelHide, scheduleHide, scrollerRef, showCard]);

  /* 卡片贴着被悬停的圆点。 */
  useLayoutEffect(() => {
    const card = cardRef.current;
    const host = scrollerRef.current?.parentElement ?? null;
    const mark = hoveredId === null || host === null ? null : host.querySelector<HTMLElement>(`.minimap [data-mark-id="${cssEscape(hoveredId)}"]`);
    if (card === null || host === null || mark === null) return;
    const top = mark.getBoundingClientRect().top - host.getBoundingClientRect().top - 18;
    card.style.top = `${Math.max(6, Math.min(host.clientHeight - card.offsetHeight - 6, top))}px`;
  }, [hoveredId, scrollerRef]);

  const text = hovered === undefined ? null : cardText(hovered, t);

  return hovered !== undefined && text !== null ? (
    <div
      className="ms-card"
      ref={cardRef}
      onMouseEnter={cancelHide}
      onMouseLeave={scheduleHide}
      onKeyDown={(event) => { if (event.key === "Escape") setHoveredId(null); }}
    >
      {text.title.length > 0 || (preview && previewMarks) ? (
        <div className="ms-card-title">
          {text.title}
          {preview && previewMarks ? <span className="ms-card-demo">{t("common.demo")}</span> : null}
        </div>
      ) : null}
      {text.excerpt.length > 0 ? <div className="ms-card-excerpt">{text.excerpt}</div> : null}
    </div>
  ) : null;
}
