import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import type { MulticaAgent, MulticaMember, MulticaSquad } from "@omp-studio/client-contract";
import { Icon } from "../icons";
import { MulticaCommentEditor, type MulticaCommentEditorHandle } from "./MulticaCommentEditor";
import { MulticaMentionMenu, type MentionOption } from "./MulticaMentionMenu";
import { mentionsStartRun, parseMentions, uniqueAgentMentions } from "./mentionToken";

interface MulticaCommentComposerProps {
  zh: boolean;
  disabled: boolean;
  placeholder: string;
  submitLabel: string;
  cancelLabel?: string;
  mentionHint?: string;
  toast?: string | undefined;
  mentionListId: string;
  agents: readonly MulticaAgent[];
  squads: readonly MulticaSquad[];
  members: readonly MulticaMember[];
  suppressSupported: boolean;
  /** An agent run is already executing the issue: a mention that starts another run is confirmed first. */
  agentRunning?: boolean | undefined;
  /** Returns a pending load when catalogs are not ready yet, or undefined once loaded. */
  onEnsureMentions: () => Promise<void> | undefined;
  onSubmit: (body: string, suppressAgentIds: readonly string[]) => Promise<boolean>;
  onCancel?: () => void;
}

/** Shared comment/reply editor: Markdown body, mention picker, and agent start chips. */
export function MulticaCommentComposer({
  zh, disabled, placeholder, submitLabel, cancelLabel, mentionHint, toast, mentionListId,
  agents, squads, members, suppressSupported, agentRunning, onEnsureMentions, onSubmit, onCancel,
}: MulticaCommentComposerProps) {
  const copy = useCallback((cn: string, en: string) => zh ? cn : en, [zh]);
  const [draft, setDraft] = useState("");
  const draftRef = useRef("");
  const updateDraft = useCallback((next: string) => {
    draftRef.current = next;
    setDraft(next);
  }, []);
  const [mentionQuery, setMentionQuery] = useState<string | undefined>(undefined);
  const mentionQueryRef = useRef<string | undefined>(undefined);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [mentionLoading, setMentionLoading] = useState(false);
  const [mentionStart, setMentionStart] = useState<Readonly<Record<string, boolean>>>({});
  const [startMenuKey, setStartMenuKey] = useState<string | undefined>(undefined);
  const [confirmSend, setConfirmSend] = useState(false);
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const editorRef = useRef<MulticaCommentEditorHandle | null>(null);

  const onQuery = useCallback((query: string | undefined) => {
    if (mentionQueryRef.current !== query) {
      mentionQueryRef.current = query;
      setMentionIndex(0);
    }
    setMentionQuery(query);
    if (query !== undefined) {
      const pending = onEnsureMentions();
      if (pending !== undefined) {
        setMentionLoading(true);
        void pending.finally(() => setMentionLoading(false));
      }
    }
  }, [onEnsureMentions]);

  const onChange = useCallback((markdown: string) => {
    updateDraft(markdown);
    const alive = new Set(parseMentions(markdown).filter(mention => mention.kind === "agent").map(mention => `agent:${mention.id}`));
    setMentionStart(previous => {
      const keys = Object.keys(previous);
      const remaining = keys.filter(key => alive.has(key));
      if (remaining.length === keys.length) return previous;
      return Object.fromEntries(remaining.map(key => [key, previous[key]!]));
    });
  }, [updateDraft]);

  const mentionOptions = useMemo<readonly MentionOption[]>(() => {
    const query = mentionQuery?.trim().toLowerCase() ?? "";
    const match = (name: string) => query === "" || name.toLowerCase().includes(query);
    return [
      ...agents.filter(agent => match(agent.name)).map(agent => ({ kind: "agent" as const, id: agent.id, name: agent.name, status: agent.status })),
      ...squads.filter(squad => match(squad.name)).map(squad => ({ kind: "squad" as const, id: squad.id, name: squad.name })),
      ...members.flatMap(member => {
        if (member.userId === undefined || !match(member.name)) return [];
        return [{ kind: "member" as const, id: member.userId, name: member.name, role: member.role }];
      }),
    ];
  }, [agents, members, mentionQuery, squads]);

  const draftAgentMentions = useMemo(() => uniqueAgentMentions(draft), [draft]);
  // Whether sending the draft as it stands queues a run: a squad is mentioned, or an agent not marked "no start this time".
  const draftStartsRun = useMemo(() => mentionsStartRun(draft, suppressSupported
    ? draftAgentMentions.filter(mention => mentionStart[`agent:${mention.id}`] === false).map(mention => mention.id)
    : []), [draft, draftAgentMentions, mentionStart, suppressSupported]);
  // The confirmation belongs to one draft; editing it away from starting a run drops the question.
  useEffect(() => { if (!draftStartsRun) setConfirmSend(false); }, [draftStartsRun]);

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (mentionQuery !== undefined) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        if (mentionOptions.length === 0) return;
        event.preventDefault();
        const delta = event.key === "ArrowDown" ? 1 : -1;
        setMentionIndex(current => (current + delta + mentionOptions.length) % mentionOptions.length);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        onQuery(undefined);
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        const chosen = mentionOptions[mentionIndex] ?? mentionOptions[0];
        if (chosen === undefined) return;
        event.preventDefault();
        editorRef.current?.insertMention({ kind: chosen.kind, id: chosen.id, name: chosen.name });
      }
      return;
    }
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void send();
    }
  };

  useEffect(() => {
    if (startMenuKey === undefined) return;
    const close = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Element && target.closest("[data-mi-mention-menu]") !== null) return;
      setStartMenuKey(undefined);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [startMenuKey]);

  /** Sends the draft. While an agent is running, a draft that starts another run asks first. */
  const send = async () => {
    if (disabled || sendingRef.current || draft.trim() === "") return;
    if (agentRunning === true && draftStartsRun && !confirmSend) {
      setConfirmSend(true);
      return;
    }
    setConfirmSend(false);
    const sentDraft = draft;
    const snapshot = editorRef.current?.snapshot() ?? [];
    const suppressAgentIds = suppressSupported
      ? draftAgentMentions.filter(mention => mentionStart[`agent:${mention.id}`] === false).map(mention => mention.id)
      : [];
    editorRef.current?.clear();
    updateDraft("");
    onQuery(undefined);
    setMentionStart({});
    setStartMenuKey(undefined);
    sendingRef.current = true;
    setSending(true);
    let done = false;
    try {
      done = await onSubmit(sentDraft, suppressAgentIds);
    } catch {
      done = false;
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
    if (!done) {
      // Only put the failed draft back when the user has not started typing another one.
      if (draftRef.current.trim() === "") {
        editorRef.current?.restore(snapshot);
        updateDraft(sentDraft);
      }
      return;
    }
    onCancel?.();
  };

  return <div className={`mi-comment-form${cancelLabel === undefined ? "" : " mi-comment-reply-form"}`}>
    {toast === undefined ? null : <div className="mi-composer-toast" role="status" aria-live="polite">
      <div className="toast"><Icon name="check" extra="sm" /><span>{toast}</span></div>
    </div>}
    <div className="mi-comment-input">
      <MulticaCommentEditor ref={editorRef} disabled={disabled} placeholder={placeholder}
        menuOpen={mentionQuery !== undefined}
        activeOptionId={mentionQuery !== undefined && mentionOptions.length > 0 ? `${mentionListId}-opt-${mentionIndex}` : undefined}
        onChange={onChange} onQuery={onQuery} onKeyDown={onKeyDown}
        onBlur={() => onQuery(undefined)} />
      {mentionQuery !== undefined ? <MulticaMentionMenu id={mentionListId} options={mentionOptions} activeIndex={mentionIndex}
        loading={mentionLoading} zh={zh}
        emptyText={copy("没有匹配的智能体、小队或成员", "No matching agents, squads, or members")}
        hint={mentionHint ?? copy("提及智能体或小队后，发送评论会启动对应运行", "Mentioning an agent or squad starts a run when the comment is sent")}
        onSelect={option => editorRef.current?.insertMention({ kind: option.kind, id: option.id, name: option.name })}
        onHover={setMentionIndex} /> : null}
    </div>
    {agentRunning === true && draftStartsRun ? (confirmSend
      ? <div className="mi-confirm" role="alert">
        {copy("已有 Agent 在执行，发送会再排一次运行。仍要发送？", "An agent is already running this issue. Sending this queues another run. Send anyway?")}
        <button type="button" className="btn small" disabled={disabled} onClick={() => void send()}>{copy("仍要发送", "Send anyway")}</button>
        <button type="button" className="btn small outline" disabled={disabled} onClick={() => setConfirmSend(false)}>{copy("取消", "Cancel")}</button>
      </div>
      : <p className="mi-mention-warn" role="status">
        {copy("已有 Agent 在执行，发送会再排一次运行。", "An agent is already running this issue; sending this queues another run.")}
      </p>) : null}
    <div className="mi-composer-bar">
      {draftAgentMentions.length > 0 ? <div className="mi-mention-bar">
        <span className="mi-mention-summary"><Icon name="bot" extra="sm" />
          {copy(`${draftAgentMentions.length} 个智能体会收到`, `${draftAgentMentions.length} agent${draftAgentMentions.length === 1 ? "" : "s"} will be notified`)}
        </span>
        <div className="mi-mention-chips">
          {draftAgentMentions.map(mention => {
            const key = `agent:${mention.id}`;
            const name = mention.label || agents.find(agent => agent.id === mention.id)?.name || mention.id;
            const start = mentionStart[key] !== false;
            const open = startMenuKey === key;
            return <div key={key} className="mi-mention-chip-wrap" data-mi-mention-menu>
              <button type="button" className="mi-mention-chip" aria-haspopup="menu" aria-expanded={open}
                disabled={disabled} onClick={() => setStartMenuKey(current => current === key ? undefined : key)}>
                <Icon name="bot" extra="sm" />
                <span className="mi-mention-chip-name">{name}</span>
                <span className="mi-mention-chip-state">{start ? copy("发送后开始工作", "Start on send") : copy("本次不会开始", "No start this time")}</span>
                <Icon name="chevron-d" extra="sm" />
              </button>
              {open ? <div className="mi-mention-menu" role="menu">
                <button type="button" role="menuitemradio" aria-checked={start}
                  className={`mi-mention-menu-item${start ? " is-checked" : ""}`}
                  onClick={() => { setMentionStart(previous => ({ ...previous, [key]: true })); setStartMenuKey(undefined); }}>
                  <span className="mi-mention-menu-main">{copy("发送后开始工作", "Start on send")}
                    <span className="mi-mention-menu-sub">{copy("立即开始。", "Starts immediately.")}</span></span>
                  {start ? <Icon name="check" extra="sm" /> : null}
                </button>
                <button type="button" role="menuitemradio" aria-checked={!start} disabled={!suppressSupported}
                  className={`mi-mention-menu-item${!start ? " is-checked" : ""}`}
                  onClick={() => { setMentionStart(previous => ({ ...previous, [key]: false })); setStartMenuKey(undefined); }}>
                  <span className="mi-mention-menu-main">{copy("本次不会开始", "Do not start this time")}
                    {suppressSupported ? null : <span className="mi-mention-menu-sub">{copy("当前 Multica CLI 不支持，升级后可用", "Requires a newer Multica CLI")}</span>}</span>
                  {!start ? <Icon name="check" extra="sm" /> : null}
                </button>
              </div> : null}
            </div>;
          })}
        </div>
      </div> : null}
      <div className="mi-comment-actions">
        <button type="button" className="send-btn" aria-label={submitLabel} data-tip={submitLabel}
          aria-busy={sending}
          disabled={disabled || sending || draft.trim() === ""} onClick={() => void send()}>
          <Icon name="arrow-u" extra="sm" />
        </button>
        {cancelLabel === undefined || onCancel === undefined ? null
          : <button type="button" className="btn small outline" disabled={disabled || sending} onClick={onCancel}>{cancelLabel}</button>}
      </div>
    </div>
  </div>;
}
