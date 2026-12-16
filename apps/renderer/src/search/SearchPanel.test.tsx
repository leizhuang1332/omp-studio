import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ClientEvent, StudioClient, WorkspaceId } from "@omp-studio/client-contract";
import { SearchPanel } from "./SearchPanel";

const mocks = vi.hoisted(() => ({
  openFile: vi.fn(() => true),
  dispatch: vi.fn(),
  select: vi.fn(),
  reveal: vi.fn(),
}));

vi.mock("../i18n", () => {
  const t = (key: string) => key;
  return { useI18n: () => ({ t, resolvedLanguage: "en" }) };
});
vi.mock("../hostError", () => ({
  hostErrorMessage: (_error: unknown, fallback: string) => fallback,
  waitReceipt: vi.fn(async () => ({ results: 1, scannedFiles: 1, truncated: false, cancelled: false, elapsedMs: 1 })),
}));
vi.mock("../preview/PreviewContext", () => ({
  usePreviewMode: () => ({ preview: false, marks: true }),
}));
vi.mock("../files/fileLinks", () => ({ useOpenFile: () => mocks.openFile }));
vi.mock("../conversationWorkspace/Context", () => ({ useConversationView: () => undefined }));
vi.mock("../dock/DockContext", () => ({ useDockEngine: () => ({ store: { dispatch: mocks.dispatch } }) }));
vi.mock("../fileBrowser/fileBrowserLinks", () => ({ revealWorkspaceFile: mocks.reveal }));
vi.mock("../workspaces/ExecutionTargets", () => ({
  useExecutionTarget: () => ({ id: null, select: mocks.select }),
}));

function fakeClient(emitBatches = true): StudioClient {
  const listeners = new Set<(event: ClientEvent) => void>();
  const emit = (event: ClientEvent) => { for (const listener of listeners) listener(event); };
  return {
    subscribe: (_scope: unknown, listener: (event: ClientEvent) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    command: vi.fn(async (name: string) => {
      if (name === "workspace.search" && emitBatches) {
        emit({
          kind: "workspace.search.changed",
          batch: {
            requestId: "req-1",
            results: [
              { kind: "file", workspaceId: "ws" as WorkspaceId, path: "src/app.ts", name: "app.ts", score: 900 },
              { kind: "content", workspaceId: "ws" as WorkspaceId, path: "src/app.ts", name: "app.ts", line: 3, column: 1, ranges: [[0, 6]], preview: "needle here", score: 800 },
            ],
            scannedFiles: 1,
            truncated: false,
          },
        } as unknown as ClientEvent);
      }
      return { commandName: name, requestId: "req-1", status: "accepted", acceptedAt: "" };
    }),
  } as unknown as StudioClient;
}

afterEach(() => {
  cleanup();
  mocks.openFile.mockClear();
});

describe("SearchPanel", () => {
  it("streams results into file groups and opens a content hit at its line", async () => {
    render(<SearchPanel client={fakeClient()} workspaceId="ws" targetId={null} projects={[]} onSelectProject={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("search.ariaInput"), { target: { value: "needle" } });
    await waitFor(() => expect(screen.getAllByText("src/app.ts").length).toBeGreaterThan(0));
    fireEvent.click(screen.getByText("needle"));
    expect(mocks.openFile).toHaveBeenCalledWith(expect.objectContaining({
      workspaceId: "ws", path: "src/app.ts", line: 3,
    }));
  });

  it("exposes option state and enough feedback to see what is applied", async () => {
    render(<SearchPanel client={fakeClient()} workspaceId="ws" targetId={null} projects={[]} onSelectProject={vi.fn()} />);
    const matchCase = screen.getByRole("button", { name: "search.matchCase" });
    expect(matchCase.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(matchCase);
    expect(matchCase.getAttribute("aria-pressed")).toBe("true");
    expect(matchCase.className).toContain("is-active");
    expect(screen.getByText("search.matchCase")).toBeTruthy();
  });

  it("enables the file mask as a filter and sends it with the query", async () => {
    const client = fakeClient();
    render(<SearchPanel client={client} workspaceId="ws" targetId={null} projects={[]} onSelectProject={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "search.fileMaskEnable" }));
    fireEvent.change(screen.getByLabelText("search.fileMask"), { target: { value: "*.java" } });
    fireEvent.change(screen.getByLabelText("search.ariaInput"), { target: { value: "needle" } });
    await waitFor(() => expect(client.command).toHaveBeenCalledWith(
      "workspace.search",
      expect.objectContaining({ options: expect.objectContaining({ fileMask: "*.java" }) }),
    ));
    expect(screen.getByText("*.java")).toBeTruthy();
  });

  it("attributes an empty result to the file mask and offers to clear it", async () => {
    render(<SearchPanel client={fakeClient(false)} workspaceId="ws" targetId={null} projects={[]} onSelectProject={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "search.fileMaskEnable" }));
    fireEvent.change(screen.getByLabelText("search.fileMask"), { target: { value: "*.java" } });
    fireEvent.change(screen.getByLabelText("search.ariaInput"), { target: { value: "needle" } });
    await waitFor(() => expect(screen.getByText("search.filteredByMask")).toBeTruthy());
    fireEvent.click(screen.getAllByRole("button", { name: "search.clearMask" })[0]!);
    expect(screen.queryByLabelText("search.fileMask")).toBeNull();
  });
});
