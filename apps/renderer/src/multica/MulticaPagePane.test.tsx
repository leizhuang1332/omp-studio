import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { StudioClient } from "@omp-studio/client-contract";
import type { ManagedBrowserApi, ManagedBrowserCommand, ManagedBrowserEvent, ManagedBrowserState } from "@omp-studio/studio-protocol";
import { I18nProvider } from "../i18n";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { PREVIEW_MODE_STORAGE_KEY } from "../preview/mode";
import { activityHub } from "../notifications/activityStore";
import { MulticaPagePane } from "./MulticaPagePane";
import { requestMulticaIssue } from "./multicaNavigation";

const EMPTY: ManagedBrowserState = {
  sessionId: "multica", pages: [], activePageId: null, spaces: [{ id: "shared", name: "Shared" }], control: "human",
  connection: "connected", settings: { maxTabs: 16, downloadDirectory: "", askDownloadLocation: false }, downloads: [], permissions: [],
};

function fakeBrowser() {
  let state = EMPTY;
  const listeners = new Set<(event: ManagedBrowserEvent) => void>();
  const commands: ManagedBrowserCommand[] = [];
  const emit = () => listeners.forEach(listener => listener({ kind: "state", state }));
  const api: ManagedBrowserApi = {
    available: async () => true,
    read: async () => state,
    present: async () => undefined,
    subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    execute: async command => {
      commands.push(command);
      if (command.action === "space-ensure") state = { ...state, spaces: [...state.spaces.filter(space => space.id !== command.spaceId), { id: command.spaceId, name: command.name }] };
      if (command.action === "create") {
        state = { ...state, pages: [{ id: "multica-page", sessionId: command.sessionId, spaceId: command.spaceId ?? "shared", title: command.url, url: command.url, status: "released", canGoBack: false, canGoForward: false, zoom: 1, devtools: false }], activePageId: "multica-page" };
      }
      if (command.action === "navigate") {
        state = { ...state, pages: state.pages.map(page => page.id === command.pageId ? { ...page, url: command.url, title: command.url } : page) };
      }
      emit();
      return state;
    },
  };
  return { api, commands };
}

const client = (url: string | null) => ({ query: vi.fn(async () => ({ url, source: url ? "cli-config" : null, ...(url ? {} : { error: "未找到 Multica 配置" }) })) }) as unknown as StudioClient;

afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals(); });

it("preview mode shows the demo surface without reading the Host", () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1");
  const fake = fakeBrowser();
  vi.stubGlobal("ompStudioChrome", { managedBrowser: fake.api });
  const api = client(null);
  render(<I18nProvider forcedLanguage="zh"><PreviewModeProvider switchEnabled><MulticaPagePane client={api} visible /></PreviewModeProvider></I18nProvider>);
  expect(screen.getByRole("region", { name: "Multica 演示页" })).toBeTruthy();
  expect(screen.getByText("演示")).toBeTruthy();
  expect(api.query).not.toHaveBeenCalled();
  expect(fake.commands).toHaveLength(0);
});

it("ensures the fixed space, then opens the configured URL in the embedded adapter", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  const fake = fakeBrowser();
  vi.stubGlobal("ompStudioChrome", { managedBrowser: fake.api });
  render(<I18nProvider forcedLanguage="zh"><PreviewModeProvider switchEnabled><MulticaPagePane client={client("https://multica.example")} visible /></PreviewModeProvider></I18nProvider>);
  await waitFor(() => expect(fake.commands.some(command => command.action === "create")).toBe(true));
  expect(fake.commands[0]).toMatchObject({ action: "space-ensure", spaceId: "multica", name: "Multica" });
  expect(fake.commands.at(-1)).toMatchObject({ action: "create", url: "https://multica.example", spaceId: "multica", app: "embedded" });
  expect(fake.commands.filter(command => command.action === "space-ensure")).toHaveLength(1);
  expect(fake.commands.filter(command => command.action === "create")).toHaveLength(1);
});

it("explains a missing configuration instead of inventing an address", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  const fake = fakeBrowser();
  vi.stubGlobal("ompStudioChrome", { managedBrowser: fake.api });
  render(<I18nProvider forcedLanguage="zh"><PreviewModeProvider switchEnabled><MulticaPagePane client={client(null)} visible /></PreviewModeProvider></I18nProvider>);
  expect(await screen.findByText("未配置 Multica 地址")).toBeTruthy();
  expect(fake.commands).toHaveLength(0);
});

it("opens a requested issue inside the workbench page and switches to the Multica route", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  const fake = fakeBrowser();
  vi.stubGlobal("ompStudioChrome", { managedBrowser: fake.api });
  const routes: unknown[] = [];
  const unregister = activityHub.registerNavigator({ navigate: target => routes.push(target) });
  try {
    requestMulticaIssue("https://multica.example/ws/issues/issue-1");
    render(<I18nProvider forcedLanguage="zh"><PreviewModeProvider switchEnabled><MulticaPagePane client={client("https://multica.example")} visible /></PreviewModeProvider></I18nProvider>);
    await waitFor(() => expect(fake.commands.some(command => command.action === "create" && command.url === "https://multica.example/ws/issues/issue-1")).toBe(true));
    expect(routes).toContainEqual({ route: "multica" });
    requestMulticaIssue("https://multica.example/ws/issues/issue-2");
    await waitFor(() => expect(fake.commands.some(command => command.action === "navigate" && command.url === "https://multica.example/ws/issues/issue-2")).toBe(true));
  } finally {
    unregister();
  }
});
