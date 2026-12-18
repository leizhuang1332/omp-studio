import { useState } from "react";
import { ContentView } from "../content";
import { Icon } from "../icons";
import { useI18n } from "../i18n";

/** Source-level guess for a long body; short prose renders in full without a fold control. */
const LONG_CHARS = 480;
const LONG_LINES = 12;

function longSource(text: string): boolean {
  return text.length > LONG_CHARS || text.split("\n").length > LONG_LINES;
}

/** Flatten Markdown syntax for the one-line folded preview. */
function summarize(text: string): string {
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

/** Issue description: the section title row toggles the Markdown body, like the properties rail. */
export function CollapsibleDescription({ text }: { text: string | null }) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const [collapsed, setCollapsed] = useState(false);
  return <section className="mi-section" aria-label={zh ? "描述" : "Description"}>
    <button type="button" className="mi-section-toggle" aria-expanded={!collapsed} onClick={() => setCollapsed(value => !value)}>
      <Icon name={collapsed ? "chevron-r" : "chevron-d"} extra="sm" />
      <span>{zh ? "描述" : "Description"}</span>
    </button>
    {collapsed ? null
      : text === null || text === ""
        ? <p className="mi-empty">{zh ? "没有描述。" : "No description."}</p>
        : <div className="mi-markdown"><div className="mi-markdown-clip"><ContentView preset="multica-content" text={text} /></div></div>}
  </section>;
}

/**
 * Issue prose shown as a Markdown preview. A long body folds to a single
 * summary line until expanded; the state belongs to this body, so the caller
 * keys it by the issue it belongs to.
 */
export function CollapsibleMarkdown({ text }: { text: string }) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const [open, setOpen] = useState(false);
  const long = longSource(text);

  if (long && !open) {
    return <button type="button" className="mi-markdown-summary" aria-expanded={false}
      aria-label={zh ? "展开全文" : "Show all"} onClick={() => setOpen(true)}>
      <Icon name="chevron-r" extra="sm" />
      <span className="mi-markdown-summary-text">{summarize(text)}</span>
    </button>;
  }
  return <div className="mi-markdown">
    <div className="mi-markdown-clip">
      <ContentView preset="multica-content" text={text} />
    </div>
    {long ? <button type="button" className="mi-link mi-markdown-toggle" aria-expanded onClick={() => setOpen(false)}>
      <Icon name="chevron-u" extra="sm" />
      {zh ? "收起" : "Show less"}
    </button> : null}
  </div>;
}
