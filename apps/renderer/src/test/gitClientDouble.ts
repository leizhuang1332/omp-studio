import { vi } from "vitest";
import type { StudioClient } from "@omp-studio/client-contract";

export type TestReceipt = {
  readonly requestId: string;
  readonly status: "completed" | "failed";
  readonly result?: unknown;
  readonly error?: unknown;
};

type ReceiptListener = (event: { kind: string; receipt: TestReceipt }) => void;

/** StudioClient double for Git commands: each command gets a request id, receipts are delivered by hand. */
export function gitClientDouble() {
  const listeners = new Map<string, ReceiptListener>();
  let sequence = 0;
  const command = vi.fn(async () => ({ requestId: `request-${++sequence}` }));
  const query = vi.fn(async (_name: string, _input?: unknown) => ({ nodes: [] as unknown[] }));
  const subscribe = vi.fn((scope: { requestId: string }, listener: ReceiptListener) => {
    listeners.set(scope.requestId, listener);
    return () => { listeners.delete(scope.requestId); };
  });
  return {
    client: { command, query, subscribe } as unknown as StudioClient,
    command,
    query,
    listeners,
    /** Deliver a terminal receipt for a command that is waiting on it. */
    settle(receipt: TestReceipt) {
      listeners.get(receipt.requestId)?.({ kind: "command.receipt", receipt });
    },
  };
}
