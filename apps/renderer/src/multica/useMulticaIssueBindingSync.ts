import { useEffect } from "react";
import type { MulticaIssueBinding, StudioClient } from "@omp-studio/client-contract";
import type { ComposerDraftBook } from "../composer/draftStore";
import { waitReceipt } from "../hostError";
import { multicaLinks } from "./multicaLinksStore";

type DraftSessionListener = (draftId: string, sessionId: string) => void;

const listeners = new WeakMap<ComposerDraftBook, Set<DraftSessionListener>>();
const completing = new Set<string>();

/**
 * Hear about it the moment the draft book binds a draft to its session.
 *
 * The book keeps that pairing for only a moment. When the first message is
 * sent the draft is emptied and its record deleted, so by the time
 * `bindSession` runs there is no record to carry the session id: it goes into
 * an internal alias, nobody is told, and `promoteToHistory` drops the alias
 * right after. Nothing read afterwards can answer "which session did this
 * draft become". The call itself is the only reliable moment, so `bindSession`
 * is wrapped once per book. The book is a plain object, and every caller
 * reaches it through this method.
 */
function subscribeDraftSessions(book: ComposerDraftBook, listener: DraftSessionListener): () => void {
  let set = listeners.get(book);
  if (set === undefined) {
    set = new Set();
    listeners.set(book, set);
    const original = book.bindSession;
    const bound = set;
    try {
      book.bindSession = (draftId, sessionId) => {
        original.call(book, draftId, sessionId);
        for (const entry of bound) entry(draftId, sessionId);
      };
    } catch {
      // A book that refuses to be changed cannot be observed; its bindings then stay without a session.
    }
  }
  set.add(listener);
  return () => { set!.delete(listener); };
}

/**
 * Completes an issue binding once its conversation exists.
 *
 * A claim saves the binding with the draft it opened and no session: the
 * session only exists once the draft is bound. The session id then goes into
 * the binding, and the conversation gets the issue's title, so the sidebar row
 * reads "KEY Title" without any extra badge. The deliver entry in the
 * conversation header and on the issue's card both need that session id.
 */
export function useMulticaIssueBindingSync(options: { client: StudioClient | null; book: ComposerDraftBook }): void {
  const store = multicaLinks();
  const { client, book } = options;
  useEffect(() => {
    if (!client) return;
    return subscribeDraftSessions(book, (draftId, sessionId) => {
      // Read at the moment of the bind: the table may have changed since this was set up.
      const binding = store.getSnapshot().bindings.find(entry => entry.draftId === draftId && entry.sessionId === undefined);
      if (binding === undefined || completing.has(draftId)) return;
      completing.add(draftId);
      void complete(client, store, binding, sessionId).finally(() => completing.delete(draftId));
    });
  }, [book, client, store]);
}

async function complete(client: StudioClient, store: ReturnType<typeof multicaLinks>, binding: MulticaIssueBinding, sessionId: string): Promise<void> {
  try {
    await store.save({
      kind: "issue",
      issueId: binding.issueId,
      issueKey: binding.issueKey,
      issueTitle: binding.issueTitle,
      multicaWorkspaceId: binding.multicaWorkspaceId,
      workspaceId: binding.workspaceId,
      draftId: binding.draftId,
      sessionId,
      createdAt: binding.createdAt,
      ...(binding.deliveredAt === undefined ? {} : { deliveredAt: binding.deliveredAt }),
      ...(binding.deliveries === undefined ? {} : { deliveries: binding.deliveries }),
    });
  } catch {
    // The binding then stays without its session, and the issue's card offers to unbind it so it can be claimed again.
    return;
  }
  // The title is a convenience. A Host that cannot rename leaves the binding as it is.
  try {
    const handle = await client.command("session.history.rename", {
      sessionId, targetSessionId: sessionId, title: `${binding.issueKey} ${binding.issueTitle}`,
    });
    await waitReceipt(client, handle.requestId);
  } catch {
    // Nothing to report: the conversation is bound either way.
  }
}
