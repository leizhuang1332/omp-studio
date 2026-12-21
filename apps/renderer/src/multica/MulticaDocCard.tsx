import { useState } from "react";
import { ContentView } from "../content";
import { Icon } from "../icons";
import { useI18n } from "../i18n";

/** Bodies longer than this, or with this many list items, or with a heading, read as documents. */
const LONG_CHARS = 480;
const LONG_LINES = 12;
const LIST_ITEMS_FOR_DOC = 4;

/** Flatten Markdown syntax into the plain words a preview or a count is taken from. */
export function docPlainText(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(?:#{1,6}|>|[-*+]|\d+\.)\s+/gm, "")
    .replace(/<[^>]*>/g, " ")
    .replace(/(\*\*|__|~~|\*)/g, "")
    .replace(/(?<!\w)_([^_\n]+)_(?!\w)/g, "$1")
    .replace(/\|/g, " ")
    .replace(/^\s*[-:| ]+\s*$/gm, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Whether a comment body is a document rather than a remark: it carries a
 * heading, a list long enough to be structured, or is long in its own right.
 * An agent's reply with more than one paragraph reads as a document too, so
 * its short answers do not switch between card and prose. Short remarks keep
 * the ordinary prose rendering.
 */
export function isDocWorthy(text: string, authorType?: string | null): boolean {
  if (text.length > LONG_CHARS || text.split("\n").length > LONG_LINES) return true;
  if (/^\s{0,3}#{1,6}\s+\S/m.test(text)) return true;
  const listItems = (text.match(/^\s*(?:[-*+]|\d+\.)\s+\S/gm) ?? []).length;
  if (listItems >= LIST_ITEMS_FOR_DOC) return true;
  return authorType === "agent" && /\n\s*\n/.test(text.trim());
}

function countSections(text: string): number {
  return (text.match(/^\s{0,3}#{1,6}\s+\S/gm) ?? []).length;
}

function countTables(text: string): number {
  return (text.match(/^\s*\|?\s*:?-{2,}:?\s*\|(?:\s*:?-{2,}:?\s*\|?)+\s*$/gm) ?? []).length;
}

const formatCount = (count: number) => count.toLocaleString("en-US");

export interface MulticaDocQuote {
  readonly author: string;
  /** The quoted remark; empty when only the author is known. */
  readonly text: string;
}

export interface MulticaDocCardProps {
  readonly text: string;
  /** What the document is, shown first in the meta line: the section name or the author. */
  readonly lead: string;
  /** The reply this document answers; shares the header line with the meta, laid out on the right. */
  readonly quote?: MulticaDocQuote | undefined;
  /** Right-hand caption while folded, e.g. “Updated 12-21 16:02” or “32m ago”. */
  readonly foldedTime?: string | undefined;
  readonly defaultOpen?: boolean | undefined;
}

/** A formal reading card for the issue description and for structured replies. */
export function MulticaDocCard({ text, lead, quote, foldedTime, defaultOpen = false }: MulticaDocCardProps) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const copy = (cn: string, en: string) => zh ? cn : en;
  const [open, setOpen] = useState(defaultOpen);
  const chars = docPlainText(text).replace(/\s+/gu, "").length;
  const sections = countSections(text);
  const tables = countTables(text);
  const summary = docPlainText(text);
  const sectionsLabel = zh ? `${sections} 个章节` : `${sections} section${sections === 1 ? "" : "s"}`;
  const tablesLabel = zh ? `${tables} 张表` : `${tables} table${tables === 1 ? "" : "s"}`;
  const counts = [
    copy(`${formatCount(chars)} 字`, `${formatCount(chars)} chars`),
    ...(sections > 0 ? [sectionsLabel] : []),
    ...(tables > 0 ? [tablesLabel] : []),
  ].join(" · ");
  const words = [copy(`共 ${formatCount(chars)} 字`, `${formatCount(chars)} chars`), ...(sections > 0 ? [sectionsLabel] : [])].join(" · ");

  return <article className="mi-doc" data-open={open}>
    <button type="button" className="mi-doc-head" aria-expanded={open} onClick={() => setOpen(value => !value)}>
      <span className="mi-doc-ic" aria-hidden="true"><Icon name="doc" extra="sm" /></span>
      <span className={`mi-doc-title${quote === undefined ? "" : " has-quote"}`}>
        {quote === undefined ? null : <span className="mi-doc-quote" title={quote.text === "" ? undefined : quote.text}>
          {copy("回复", "Reply to")} <b>{quote.author}</b>{quote.text === "" ? "" : `${zh ? "：" : ": "}${quote.text}`}
        </span>}
        <span className="mi-doc-meta"><b>{lead}</b> · {counts}</span>
      </span>
      <span className="mi-doc-chev" aria-hidden="true"><Icon name={open ? "chevron-d" : "chevron-r"} extra="sm" /></span>
    </button>
    {open
      ? <div className="mi-doc-body">
        <div className="mi-markdown mi-doc-md"><div className="mi-markdown-clip"><ContentView preset="multica-content" text={text} /></div></div>
        <div className="mi-doc-foot">
          <button type="button" className="mi-doc-more" aria-expanded={true} onClick={() => setOpen(false)}>{copy("收起", "Show less")}</button>
          <span>{words}</span>
        </div>
      </div>
      : <>
        <p className="mi-doc-preview">{summary}</p>
        <div className="mi-doc-foot">
          <button type="button" className="mi-doc-more" aria-expanded={false} onClick={() => setOpen(true)}>{copy("展开全文", "Show all")}</button>
          {foldedTime !== undefined && foldedTime !== "" ? <span>{foldedTime}</span> : null}
        </div>
      </>}
  </article>;
}
