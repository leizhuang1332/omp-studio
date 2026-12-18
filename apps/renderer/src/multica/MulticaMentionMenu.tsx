import { Icon } from "../icons";
import type { MentionKind } from "./mentionToken";

export interface MentionOption {
  readonly kind: MentionKind;
  /** Mention target id: agent/squad record id, or the member's user id. */
  readonly id: string;
  readonly name: string;
  readonly status?: string;
  readonly role?: string;
}

const GROUP_LABELS: ReadonlyArray<{ readonly kind: MentionKind; readonly zh: string; readonly en: string }> = [
  { kind: "agent", zh: "智能体", en: "Agents" },
  { kind: "squad", zh: "小队", en: "Squads" },
  { kind: "member", zh: "成员", en: "Members" },
];

function initials(name: string): string {
  const trimmed = name.trim();
  if (trimmed === "") return "?";
  const first = trimmed[0]!;
  return /[a-z]/iu.test(first) ? first.toUpperCase() : first;
}

export function MulticaMentionMenu({ id, options, activeIndex, loading, zh, emptyText, hint, onSelect, onHover }: {
  id: string;
  options: readonly MentionOption[];
  activeIndex: number;
  loading: boolean;
  zh: boolean;
  emptyText: string;
  hint: string;
  onSelect: (option: MentionOption) => void;
  onHover: (index: number) => void;
}) {
  if (loading) {
    return <div className="mi-mention-pop" role="status"><p className="mi-mention-empty">{zh ? "正在读取候选…" : "Loading mentions…"}</p></div>;
  }
  if (options.length === 0) {
    return <div className="mi-mention-pop" role="status"><p className="mi-mention-empty">{emptyText}</p></div>;
  }
  let index = 0;
  return <div id={id} className="mi-mention-pop" role="listbox" aria-label={zh ? "提及对象" : "Mention someone"}>
    {GROUP_LABELS.map(group => {
      const items = options.filter(option => option.kind === group.kind);
      if (items.length === 0) return null;
      return <div key={group.kind} className="mi-mention-group" role="group" aria-label={zh ? group.zh : group.en}>
        <div className="mi-mention-group-title" role="presentation">{zh ? group.zh : group.en}</div>
        {items.map(option => {
          const position = index++;
          const online = option.kind === "agent" && (option.status === "idle" || option.status === "online");
          const badge = option.kind === "agent" ? "Agent" : option.kind === "squad" ? "Squad" : (option.role !== undefined && option.role !== "" ? option.role : (zh ? "成员" : "member"));
          return <div key={`${option.kind}:${option.id}`} id={`${id}-opt-${position}`} role="option"
            aria-selected={position === activeIndex} className={`mi-mention-opt${position === activeIndex ? " active" : ""}`}
            onMouseDown={event => { event.preventDefault(); onSelect(option); }}
            onMouseMove={() => { if (position !== activeIndex) onHover(position); }}>
            {option.kind === "member"
              ? <span className="mi-avatar sm">{initials(option.name)}</span>
              : <span className={`mi-mention-ic${online ? " online" : ""}`}><Icon name={option.kind === "agent" ? "bot" : "network"} extra="sm" /></span>}
            <span className="mi-mention-name">{option.name}</span>
            <span className="mi-mention-badge">{badge}</span>
          </div>;
        })}
      </div>;
    })}
    <p className="mi-mention-hint">{hint}</p>
  </div>;
}
