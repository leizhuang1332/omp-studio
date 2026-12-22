import { useSyncExternalStore } from "react";
import type { MulticaIssueBinding, MulticaIssueSummary, StudioClient } from "@omp-studio/client-contract";
import type { DockStore } from "../dock/store";
import { isDeliveredBinding } from "./multicaDeliver";

/** What the native delivery window (`multica-deliver`) currently shows. */
export interface MulticaDeliverTarget {
  readonly binding: MulticaIssueBinding;
  readonly client: StudioClient;
  /** New on every open, so the dock content remounts with a fresh draft and receipt. */
  readonly serial: number;
  readonly onIssueChanged?: (issue: MulticaIssueSummary) => void;
}

let target: MulticaDeliverTarget | undefined;
let serial = 0;
const listeners = new Set<() => void>();

const emit = () => {
  for (const listener of [...listeners]) listener();
};

export const multicaDeliverWindow = {
  open(binding: MulticaIssueBinding, client: StudioClient, onIssueChanged?: (issue: MulticaIssueSummary) => void): void {
    target = {
      binding,
      client,
      serial: ++serial,
      ...(onIssueChanged === undefined ? {} : { onIssueChanged }),
    };
    emit();
  },
  close(): void {
    if (target === undefined) return;
    target = undefined;
    emit();
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
  getSnapshot(): MulticaDeliverTarget | undefined {
    return target;
  },
};

export function useMulticaDeliverTarget(): MulticaDeliverTarget | undefined {
  return useSyncExternalStore(
    multicaDeliverWindow.subscribe,
    multicaDeliverWindow.getSnapshot,
    multicaDeliverWindow.getSnapshot,
  );
}

/** Opens the shared native floating window for `binding`. Returns false when no dock is available. */
export function openMulticaDeliver(
  store: DockStore | undefined,
  binding: MulticaIssueBinding,
  client: StudioClient,
  onIssueChanged?: (issue: MulticaIssueSummary) => void,
): boolean {
  if (store === undefined || isDeliveredBinding(binding)) return false;
  multicaDeliverWindow.open(binding, client, onIssueChanged);
  store.dispatch({ type: "open", panel: "multica-deliver" });
  return true;
}

export function __resetMulticaDeliverWindowForTests(): void {
  target = undefined;
  serial = 0;
  listeners.clear();
}
