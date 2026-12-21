import { useSyncExternalStore } from "react";
import type {
  MulticaIssueBinding,
  MulticaLinkRemoveInput,
  MulticaLinkWriteInput,
  MulticaLinksReadModel,
  MulticaProjectLink,
  SessionHistoryEntry,
  StudioClient,
  WorkspaceId,
} from "@omp-studio/client-contract";
import { hostErrorMessage, waitReceipt } from "../hostError";
import { previewMulticaLinks } from "../preview/multicaPreview";

/**
 * Local records owned by the Host: which Multica project each local workspace
 * stands for, and which conversation works on which Multica issue.
 *
 * One store per window. AppShell attaches the local Host's client to it; the
 * sidebar badge, the link dialog and the issues panel all read the same
 * snapshot, so a link saved in one place is visible in the others at once.
 * Preview mode reads the fixture and keeps changes in memory only.
 */

export interface MulticaLinksState {
  /** `unarmed`: no Host has been attached yet, so every lookup answers "nothing". */
  readonly status: "unarmed" | "loading" | "ready" | "error";
  readonly links: readonly MulticaProjectLink[];
  readonly bindings: readonly MulticaIssueBinding[];
  /** A Host or transport message when there is one. Copy stays with the caller. */
  readonly error?: string;
}

/** Opens a new conversation in a local project with the brief already in the composer. Returns the draft's id. */
export type StartSeededChat = (project: { id: WorkspaceId; name: string }, seed: { text: string; title: string }) => string | undefined;

export interface MulticaLinksStore {
  /** The Host that owns the records, or null in preview mode. */
  readonly client: StudioClient | null;
  /** Registered by the shell. The issues panel reaches them through the store: the dock gives it no callbacks of its own. */
  readonly startSeededChat: StartSeededChat | undefined;
  readonly selectThread: ((entry: SessionHistoryEntry, workspaceId: WorkspaceId) => void) | undefined;
  arm(options: { client: StudioClient | null; preview: boolean }): void;
  /** Hand the shell's two navigation callbacks to everything that reads this store. */
  armShell(options: { startSeededChat?: StartSeededChat; selectThread?: MulticaLinksStore["selectThread"] }): void;
  subscribe(listener: () => void): () => void;
  getSnapshot(): MulticaLinksState;
  /** Read the table again. Concurrent callers share one request. */
  refresh(): Promise<void>;
  save(input: MulticaLinkWriteInput): Promise<MulticaLinksReadModel>;
  remove(input: MulticaLinkRemoveInput): Promise<MulticaLinksReadModel>;
}

const IDLE: MulticaLinksState = { status: "unarmed", links: [], bindings: [] };

/** Apply a write to what is already in memory; used by the preview and as the state after a real write. */
function withLink(links: readonly MulticaProjectLink[], link: MulticaProjectLink): readonly MulticaProjectLink[] {
  return [link, ...links.filter(entry => entry.workspaceId !== link.workspaceId)];
}
function withBinding(bindings: readonly MulticaIssueBinding[], binding: MulticaIssueBinding): readonly MulticaIssueBinding[] {
  return [binding, ...bindings.filter(entry => entry.issueId !== binding.issueId)];
}

export function createMulticaLinksStore(): MulticaLinksStore {
  let state = IDLE;
  let client: StudioClient | null = null;
  let startSeededChat: StartSeededChat | undefined;
  let selectThread: MulticaLinksStore["selectThread"];
  let preview = false;
  let generation = 0;
  let inflight: Promise<void> | undefined;
  const listeners = new Set<() => void>();

  const set = (next: MulticaLinksState) => {
    state = next;
    for (const listener of [...listeners]) listener();
  };
  const message = (cause: unknown) => hostErrorMessage(cause, "") || undefined;

  function load(): Promise<void> {
    if (preview) {
      set({ status: "ready", links: previewMulticaLinks.links, bindings: previewMulticaLinks.bindings });
      return Promise.resolve();
    }
    const owner = client;
    if (!owner) {
      set(IDLE);
      return Promise.resolve();
    }
    if (inflight) return inflight;
    const mine = generation;
    const holder: { request?: Promise<void> } = {};
    const request = (async () => {
      // Keep what is already shown while the new table is on its way.
      set({ status: "loading", links: state.links, bindings: state.bindings });
      try {
        const result = await owner.query("multica.links.list", {});
        if (mine === generation) set({ status: "ready", links: result.links, bindings: result.bindings });
      } catch (cause) {
        if (mine !== generation) return;
        const error = message(cause);
        set({ status: "error", links: [], bindings: [], ...(error === undefined ? {} : { error }) });
      } finally {
        if (inflight === holder.request) inflight = undefined;
      }
    })();
    holder.request = request;
    inflight = request;
    return request;
  }

  function arm(options: { client: StudioClient | null; preview: boolean }): void {
    if (client === options.client && preview === options.preview && state.status !== "unarmed") return;
    client = options.client;
    preview = options.preview;
    generation += 1;
    inflight = undefined;
    void load();
  }

  function armShell(options: { startSeededChat?: StartSeededChat; selectThread?: MulticaLinksStore["selectThread"] }): void {
    startSeededChat = options.startSeededChat;
    selectThread = options.selectThread;
  }

  async function save(input: MulticaLinkWriteInput): Promise<MulticaLinksReadModel> {
    if (preview || !client) {
      const model: MulticaLinksReadModel = input.kind === "project"
        ? { links: withLink(state.links, input), bindings: state.bindings }
        : { links: state.links, bindings: withBinding(state.bindings, input) };
      set({ ...state, status: "ready", links: model.links, bindings: model.bindings });
      return model;
    }
    const owner = client;
    const handle = await owner.command("multica.links.set", input);
    const result = await waitReceipt<MulticaLinksReadModel>(owner, handle.requestId, 30_000);
    set({ status: "ready", links: result.links, bindings: result.bindings });
    return result;
  }

  async function remove(input: MulticaLinkRemoveInput): Promise<MulticaLinksReadModel> {
    if (preview || !client) {
      const model: MulticaLinksReadModel = input.kind === "project"
        ? { links: state.links.filter(entry => entry.workspaceId !== input.workspaceId), bindings: state.bindings }
        : { links: state.links, bindings: state.bindings.filter(entry => entry.issueId !== input.issueId) };
      set({ ...state, status: "ready", links: model.links, bindings: model.bindings });
      return model;
    }
    const owner = client;
    const handle = await owner.command("multica.links.remove", input);
    const result = await waitReceipt<MulticaLinksReadModel>(owner, handle.requestId, 30_000);
    set({ status: "ready", links: result.links, bindings: result.bindings });
    return result;
  }

  return {
    get client() { return client; },
    get startSeededChat() { return startSeededChat; },
    get selectThread() { return selectThread; },
    arm,
    armShell,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    getSnapshot: () => state,
    refresh: () => load(),
    save,
    remove,
  };
}

let singleton: MulticaLinksStore | undefined;

/** The window's store. It exists before a Host is attached and simply answers "nothing" until then. */
export function multicaLinks(): MulticaLinksStore {
  if (!singleton) singleton = createMulticaLinksStore();
  return singleton;
}

export function __resetMulticaLinksForTests(): void {
  singleton = undefined;
}

export function useMulticaLinks(): MulticaLinksState {
  const store = multicaLinks();
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}

export function projectLinkOf(state: MulticaLinksState, workspaceId: string | undefined): MulticaProjectLink | undefined {
  return workspaceId === undefined ? undefined : state.links.find(link => link.workspaceId === workspaceId);
}

export function issueBindingOf(state: MulticaLinksState, issueId: string | undefined): MulticaIssueBinding | undefined {
  return issueId === undefined ? undefined : state.bindings.find(binding => binding.issueId === issueId);
}

export function issueBindingByDraft(state: MulticaLinksState, draftId: string | undefined): MulticaIssueBinding | undefined {
  return draftId === undefined ? undefined : state.bindings.find(binding => binding.draftId === draftId);
}

export function issueBindingBySession(state: MulticaLinksState, sessionId: string | undefined): MulticaIssueBinding | undefined {
  return sessionId === undefined ? undefined : state.bindings.find(binding => binding.sessionId === sessionId);
}
