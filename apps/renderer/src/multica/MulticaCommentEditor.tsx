import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, type KeyboardEvent as ReactKeyboardEvent, type ClipboardEvent } from "react";
import { iconSvg } from "../icons";
import { activeMentionQuery, serializeMention, type MentionKind } from "./mentionToken";

export interface MulticaCommentEditorHandle {
  focus(): void;
  clear(): void;
  snapshot(): readonly Node[];
  restore(nodes: readonly Node[]): void;
  insertMention(option: { kind: MentionKind; id: string; name: string }): void;
}

interface MulticaCommentEditorProps {
  disabled: boolean;
  placeholder: string;
  menuOpen?: boolean;
  activeOptionId?: string | undefined;
  /** Serialized Markdown; mention chips become `[@Name](mention://kind/id)` links. */
  onChange: (markdown: string) => void;
  /** Active `@query` text, or undefined when the picker should close. */
  onQuery: (query: string | undefined) => void;
  onKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
  onBlur: () => void;
}

interface PendingMention {
  readonly start: number;
  readonly end: number;
  readonly query: string;
}

function isChip(node: Node): node is HTMLElement {
  return node instanceof HTMLElement && node.dataset.mentionChip !== undefined;
}

function extractText(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return (node as Text).data;
  if (isChip(node)) return "";
  if (node.nodeName === "BR") return "\n";
  let out = "";
  for (const child of Array.from(node.childNodes)) out += extractText(child);
  return out;
}

function textNodes(editor: HTMLElement): Text[] {
  const nodes: Text[] = [];
  const visit = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) { nodes.push(node as Text); return; }
    if (isChip(node) || node.nodeType !== Node.ELEMENT_NODE) return;
    for (const child of Array.from(node.childNodes)) visit(child);
  };
  for (const child of Array.from(editor.childNodes)) visit(child);
  return nodes;
}

function serializeEditor(editor: HTMLElement): string {
  let out = "";
  const visit = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) { out += (node as Text).data; return; }
    if (isChip(node)) {
      const [kind, ...rest] = (node.dataset.mentionChip ?? "").split(":");
      const id = rest.join(":");
      if (kind === "agent" || kind === "squad" || kind === "member") {
        out += serializeMention(kind, id, node.dataset.label ?? "");
      }
      return;
    }
    if (node.nodeName === "BR") { out += "\n"; return; }
    for (const child of Array.from(node.childNodes)) visit(child);
  };
  for (const child of Array.from(editor.childNodes)) visit(child);
  return out;
}

function textBeforeCaret(editor: HTMLElement): string | undefined {
  const selection = window.getSelection();
  if (selection === null || selection.rangeCount === 0) return undefined;
  const range = selection.getRangeAt(0);
  if (!range.collapsed || !editor.contains(range.startContainer)) return undefined;
  const prefix = range.cloneRange();
  prefix.selectNodeContents(editor);
  prefix.setEnd(range.endContainer, range.endOffset);
  return extractText(prefix.cloneContents());
}

function readQuery(editor: HTMLElement): PendingMention | undefined {
  const text = textBeforeCaret(editor);
  if (text === undefined) return undefined;
  const range = activeMentionQuery(text, text.length);
  return range === undefined ? undefined : { start: range.start, end: range.end, query: range.query };
}

function pointAtOffset(editor: HTMLElement, offset: number): { node: Node; offset: number } {
  let remaining = offset;
  const nodes = textNodes(editor);
  for (const node of nodes) {
    const length = node.data.length;
    if (remaining <= length) return { node, offset: remaining };
    remaining -= length;
  }
  const last = nodes[nodes.length - 1];
  return last === undefined ? { node: editor, offset: editor.childNodes.length } : { node: last, offset: last.data.length };
}

function scrollCaretIntoView(editor: HTMLElement) {
  const selection = window.getSelection();
  if (selection === null || selection.rangeCount === 0) return;
  const range = selection.getRangeAt(0);
  if (!editor.contains(range.startContainer)) return;
  // A collapsed range at the end of a trailing newline can report an
  // empty/stale box in Chromium; measure an inline marker and put the caret back.
  const marker = document.createElement("span");
  marker.style.cssText = "display:inline-block;width:1px;height:20px;pointer-events:none";
  const markerRange = range.cloneRange();
  markerRange.insertNode(marker);
  const rect = marker.getBoundingClientRect();
  const parent = marker.parentNode;
  const index = parent === null ? 0 : Array.prototype.indexOf.call(parent.childNodes, marker);
  marker.remove();
  if (parent !== null) {
    const restored = document.createRange();
    restored.setStart(parent, index);
    restored.collapse(true);
    selection.removeAllRanges();
    selection.addRange(restored);
  }
  const box = editor.getBoundingClientRect();
  const margin = 8;
  if (rect.bottom > box.bottom - margin) editor.scrollTop += rect.bottom - box.bottom + margin;
  else if (rect.top < box.top + margin) editor.scrollTop -= box.top - rect.top + margin;
}

export const MulticaCommentEditor = forwardRef<MulticaCommentEditorHandle, MulticaCommentEditorProps>(function MulticaCommentEditor({
  disabled, placeholder, menuOpen = false, activeOptionId, onChange, onQuery, onKeyDown, onBlur,
}, ref) {
  const editorRef = useRef<HTMLDivElement | null>(null);
  const pending = useRef<PendingMention | null>(null);

  const emit = useCallback(() => {
    const editor = editorRef.current;
    if (editor === null) return;
    const markdown = serializeEditor(editor);
    editor.dataset.empty = markdown.trim() === "" ? "true" : "false";
    onChange(markdown);
  }, [onChange]);

  const updateQuery = useCallback(() => {
    const editor = editorRef.current;
    if (editor === null || disabled) {
      pending.current = null;
      onQuery(undefined);
      return;
    }
    const next = readQuery(editor);
    pending.current = next ?? null;
    onQuery(next?.query);
  }, [disabled, onQuery]);

  const insertPlain = useCallback((text: string) => {
    const editor = editorRef.current;
    const selection = window.getSelection();
    if (editor === null || selection === null || selection.rangeCount === 0) return;
    const range = selection.getRangeAt(0);
    if (!editor.contains(range.startContainer)) return;
    range.deleteContents();
    const node = document.createTextNode(text);
    range.insertNode(node);
    const caret = document.createRange();
    caret.setStart(node, node.data.length);
    caret.collapse(true);
    selection.removeAllRanges();
    selection.addRange(caret);
    emit();
    scrollCaretIntoView(editor);
    updateQuery();
  }, [emit, updateQuery]);

  useImperativeHandle(ref, () => ({
    focus() { editorRef.current?.focus(); },
    clear() {
      const editor = editorRef.current;
      if (editor === null) return;
      editor.replaceChildren();
      pending.current = null;
      emit();
      onQuery(undefined);
    },
    snapshot() {
      const editor = editorRef.current;
      if (editor === null) return [];
      return Array.from(editor.childNodes, node => node.cloneNode(true));
    },
    restore(nodes) {
      const editor = editorRef.current;
      if (editor === null) return;
      editor.replaceChildren(...nodes.map(node => node.cloneNode(true)));
      pending.current = null;
      emit();
      onQuery(undefined);
    },
    insertMention(option) {
      const editor = editorRef.current;
      const range = pending.current;
      if (editor === null || range === null) return;
      const start = pointAtOffset(editor, range.start);
      const end = pointAtOffset(editor, range.end);
      const domRange = document.createRange();
      domRange.setStart(start.node, start.offset);
      domRange.setEnd(end.node, end.offset);
      domRange.deleteContents();
      const chip = document.createElement("span");
      chip.className = "mi-editor-chip";
      chip.contentEditable = "false";
      chip.dataset.mentionChip = `${option.kind}:${option.id}`;
      chip.dataset.label = option.name;
      chip.dataset.kind = option.kind;
      const icon = document.createElement("span");
      icon.className = "mi-editor-chip-ic";
      icon.innerHTML = iconSvg(option.kind === "agent" ? "bot" : option.kind === "squad" ? "network" : "user", "sm");
      const label = document.createElement("span");
      label.textContent = `@${option.name}`;
      chip.append(icon, label);
      const space = document.createTextNode(" ");
      const fragment = document.createDocumentFragment();
      fragment.append(chip, space);
      domRange.insertNode(fragment);
      const caret = document.createRange();
      caret.setStart(space, 1);
      caret.collapse(true);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(caret);
      scrollCaretIntoView(editor);
      pending.current = null;
      emit();
      onQuery(undefined);
    },
  }), [emit, onQuery]);

  useEffect(() => {
    if (disabled) {
      pending.current = null;
      onQuery(undefined);
    }
  }, [disabled, onQuery]);

  const handlePaste = (event: ClipboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    event.preventDefault();
    insertPlain(event.clipboardData.getData("text/plain"));
  };

  return <div ref={editorRef} className="mi-editor" role="textbox" aria-multiline="true"
    aria-label={placeholder} aria-disabled={disabled} data-placeholder={placeholder} data-empty="true"
    aria-expanded={menuOpen} aria-controls={menuOpen ? "mi-mention-list" : undefined}
    aria-activedescendant={activeOptionId}
    contentEditable={!disabled} suppressContentEditableWarning spellCheck={false}
    onInput={() => { emit(); updateQuery(); }}
    onKeyDown={event => {
      onKeyDown(event);
      if (event.defaultPrevented || disabled) return;
      if (event.key === "Enter" && !event.nativeEvent.isComposing) {
        event.preventDefault();
        insertPlain("\n");
      }
    }}
    onKeyUp={() => updateQuery()}
    onMouseUp={() => updateQuery()}
    onClick={() => updateQuery()}
    onPaste={handlePaste}
    onBlur={onBlur} />;
});
