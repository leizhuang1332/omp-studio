import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { RepoPoolApi, RepoPoolEntry, RepoPoolEntryInput, RepoPoolExportResult, RepoPoolImportResult } from "../../../desktop/src/repo-pool-shared";
import { I18nProvider } from "../i18n";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { PREVIEW_MODE_STORAGE_KEY } from "../preview/mode";
import { RepoPoolSettingsPane } from "./RepoPoolSettingsPane";

const SEED: RepoPoolEntry[] = [
  { id: "a1", name: "order-center", urlSsh: "ssh://git@host/o/order-center.git", urlHttp: "https://host/o/order-center.git", description: "order domain service" },
  { id: "a2", name: "batch-exporter", urlHttp: "https://host/o/batch-exporter.git" },
];

type Double = RepoPoolApi & { changed: () => void };

function installBridge(overrides: Partial<RepoPoolApi> = {}): Double {
  let entries = SEED.map((entry) => ({ ...entry }));
  const listeners = new Set<() => void>();
  const changed = () => { for (const listener of listeners) listener(); };
  const bridge: Double = {
    list: vi.fn(async () => entries.map((entry) => ({ ...entry }))),
    save: vi.fn(async (input: RepoPoolEntryInput) => {
      const saved = { ...input, id: input.id ?? `n${entries.length + 1}` } as RepoPoolEntry;
      entries = input.id !== undefined ? entries.map((entry) => (entry.id === input.id ? saved : entry)) : [...entries, saved];
      changed();
      return saved;
    }),
    remove: vi.fn(async (id: string) => { entries = entries.filter((entry) => entry.id !== id); changed(); }),
    importYaml: vi.fn(async (): Promise<RepoPoolImportResult> => ({ ok: false, cancelled: true })),
    exportYaml: vi.fn(async (): Promise<RepoPoolExportResult> => ({ ok: true })),
    onChanged: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    ...overrides,
    changed,
  };
  Object.assign(globalThis, { ompStudioRepoPool: bridge });
  return bridge;
}

function rowByName(name: string): HTMLElement | undefined {
  return screen.queryAllByRole("listitem").find((row) => row.querySelector(".repo-pool-name")?.textContent === name);
}
async function findRow(name: string): Promise<HTMLElement> {
  return await waitFor(() => { const row = rowByName(name); if (!row) throw new Error(`no row ${name}`); return row; });
}
function getRow(name: string): HTMLElement {
  const row = rowByName(name);
  if (!row) throw new Error(`no row ${name}`);
  return row;
}
function queryRow(name: string): HTMLElement | undefined {
  return rowByName(name);
}

function mount() {

  return render(
    <I18nProvider forcedLanguage="zh">
      <PreviewModeProvider switchEnabled={false}>
        <RepoPoolSettingsPane visible />
      </PreviewModeProvider>
    </I18nProvider>,
  );
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  delete (globalThis as { ompStudioRepoPool?: unknown }).ompStudioRepoPool;
});

it("lists repositories from the bridge with both addresses", async () => {
  installBridge();
  mount();
  const list = await screen.findByRole("list", { name: "仓库列表" });
  const order = getRow("order-center");
  expect(order.textContent).toContain("ssh://git@host/o/order-center.git");
  expect(order.textContent).toContain("https://host/o/order-center.git");
  expect(order.textContent).toContain("order domain service");
  const exporter = getRow("batch-exporter");
  expect(exporter.textContent).toContain("未设置");
});

it("adds a repository through save and shows the returned row", async () => {
  const bridge = installBridge();
  mount();
  await findRow("order-center");
  fireEvent.click(screen.getByRole("button", { name: "新增" }));
  fireEvent.change(screen.getByLabelText("名称"), { target: { value: " invoice-service " } });
  fireEvent.change(screen.getByLabelText("SSH 地址"), { target: { value: "ssh://git@host/o/invoice-service.git" } });
  fireEvent.change(screen.getByLabelText("HTTP 地址"), { target: { value: "  " } });
  fireEvent.change(screen.getByLabelText("描述"), { target: { value: "billing" } });
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(bridge.save).toHaveBeenCalledTimes(1));
  expect(vi.mocked(bridge.save).mock.calls[0]?.[0]).toEqual({ id: undefined, name: "invoice-service", urlSsh: "ssh://git@host/o/invoice-service.git", urlHttp: undefined, description: "billing" });
  const row = await findRow("invoice-service");
  expect(row.textContent).toContain("ssh://git@host/o/invoice-service.git");
  expect(screen.queryByLabelText("名称")).toBeNull();
});

it("edits an existing repository and sends its id", async () => {
  const bridge = installBridge();
  mount();
  const row = await findRow("order-center");
  fireEvent.click(within(row).getByRole("button", { name: "编辑" }));
  expect((screen.getByLabelText("名称") as HTMLInputElement).value).toBe("order-center");
  fireEvent.change(screen.getByLabelText("HTTP 地址"), { target: { value: "https://new.example/o/order-center.git" } });
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(bridge.save).toHaveBeenCalledWith({ id: "a1", name: "order-center", urlSsh: "ssh://git@host/o/order-center.git", urlHttp: "https://new.example/o/order-center.git", description: "order domain service" }));
  expect((await findRow("order-center")).textContent).toContain("https://new.example/o/order-center.git");
});

it("deletes only after the inline confirmation", async () => {
  const bridge = installBridge();
  mount();
  const row = await findRow("batch-exporter");
  fireEvent.click(within(row).getByRole("button", { name: "删除" }));
  expect(bridge.remove).not.toHaveBeenCalled();
  const confirm = await within(row).findByRole("group", { name: "确认删除「batch-exporter」？" });
  fireEvent.click(within(confirm).getByRole("button", { name: "删除" }));
  await waitFor(() => expect(bridge.remove).toHaveBeenCalledWith("a2"));
  await waitFor(() => expect(queryRow("batch-exporter")).toBeUndefined());
  expect(getRow("order-center")).toBeTruthy();
});

it("cancelling the delete confirmation keeps the row", async () => {
  const bridge = installBridge();
  mount();
  const row = await findRow("batch-exporter");
  fireEvent.click(within(row).getByRole("button", { name: "删除" }));
  const confirm = await within(row).findByRole("group");
  fireEvent.click(within(confirm).getByRole("button", { name: "取消" }));
  expect(getRow("batch-exporter")).toBeTruthy();
  expect(bridge.remove).not.toHaveBeenCalled();
});

it("shows the message of a rejected save in an alert and keeps the form", async () => {
  installBridge({ save: vi.fn(async () => { throw new Error("名称重复：order-center"); }) });
  mount();
  await findRow("order-center");
  fireEvent.click(screen.getByRole("button", { name: "新增" }));
  fireEvent.change(screen.getByLabelText("名称"), { target: { value: "order-center" } });
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  expect((await screen.findByRole("alert")).textContent).toContain("名称重复：order-center");
  expect((screen.getByLabelText("名称") as HTMLInputElement).value).toBe("order-center");
});

it("filters the list by name, URL and description", async () => {
  installBridge();
  mount();
  await findRow("order-center");
  const search = screen.getByRole("searchbox", { name: "搜索仓库池" });
  fireEvent.change(search, { target: { value: "domain" } });
  expect(queryRow("batch-exporter")).toBeUndefined();
  fireEvent.change(search, { target: { value: "nothing-here" } });
  expect(screen.queryByRole("listitem")).toBeNull();
  expect(screen.getByRole("status").textContent).toBe("没有符合搜索条件的仓库");
});

it("renders the import summary with skipped reasons", async () => {
  const bridge = installBridge({ importYaml: vi.fn(async (): Promise<RepoPoolImportResult> => ({ ok: true, added: 2, updated: 1, skipped: [{ name: "dup", reason: "名称重复" }] })) });
  mount();
  await findRow("order-center");
  fireEvent.click(screen.getByRole("button", { name: "导入 YAML" }));
  await waitFor(() => expect(bridge.importYaml).toHaveBeenCalledTimes(1));
  const summary = await screen.findByText("新增 2 个");
  const block = summary.closest("[role='status']") as HTMLElement;
  expect(block.textContent).toContain("更新 1 个");
  expect(block.textContent).toContain("跳过 1 个");
  expect(block.textContent).toContain("dup：名称重复");
  expect(screen.queryByRole("alert")).toBeNull();
});

it("shows an empty pool honestly", async () => {
  installBridge({ list: vi.fn(async () => []) });
  mount();
  expect((await screen.findByText("仓库池还是空的。点击「新增」手动添加，或导入 YAML。")).getAttribute("role")).toBe("status");
  expect(screen.queryByRole("listitem")).toBeNull();
});

it("keeps import available while the store reports a read error", async () => {
  const bridge = installBridge({ list: vi.fn(async () => { throw new Error("repos.yaml 第 3 行格式错误"); }) });
  mount();
  expect((await screen.findByRole("alert")).textContent).toContain("repos.yaml 第 3 行格式错误");
  expect((screen.getByRole("button", { name: "导入 YAML" }) as HTMLButtonElement).disabled).toBe(false);
  expect(screen.queryByRole("button", { name: "新增" })).toBeNull();
  expect(screen.queryByRole("listitem")).toBeNull();
});

it("shows the message when export fails", async () => {
  installBridge({ exportYaml: vi.fn(async (): Promise<RepoPoolExportResult> => ({ ok: false, message: "目标文件被占用" })) });
  mount();
  await findRow("order-center");
  fireEvent.click(screen.getByRole("button", { name: "导出 YAML" }));
  expect((await screen.findByRole("alert")).textContent).toContain("目标文件被占用");
});

it("preview lists the fixture, never calls the bridge and keeps changes local", async () => {
  const bridge = installBridge();
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1");
  render(
    <I18nProvider forcedLanguage="zh">
      <PreviewModeProvider switchEnabled>
        <RepoPoolSettingsPane visible />
      </PreviewModeProvider>
    </I18nProvider>,
  );
  const row = await findRow("settle-engine");
  expect(row.textContent).toContain("ssh://git@git.example.invalid:2222/platform/settle-engine.git");
  expect(screen.getByRole("note").textContent).toContain("演示数据");

  fireEvent.click(within(row).getByRole("button", { name: "删除" }));
  fireEvent.click(within(await within(row).findByRole("group")).getByRole("button", { name: "删除" }));
  await waitFor(() => expect(queryRow("settle-engine")).toBeUndefined());

  fireEvent.click(screen.getByRole("button", { name: "新增" }));
  fireEvent.change(screen.getByLabelText("名称"), { target: { value: "preview-only" } });
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  expect(getRow("preview-only")).toBeTruthy();

  expect((screen.getByRole("button", { name: "导入 YAML" }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole("button", { name: "导出 YAML" }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByRole("button", { name: "导入 YAML" }).getAttribute("data-tip")).toContain("预览模式不读写本机文件");
  for (const call of [bridge.list, bridge.save, bridge.remove, bridge.importYaml, bridge.exportYaml]) expect(call).not.toHaveBeenCalled();
});

it("without the bridge the pane is disabled and states the reason", () => {
  mount();
  expect(screen.getByRole("note").textContent).toBe("仓库池只在桌面应用中可用。");
  expect(screen.queryByRole("button")).toBeNull();
});

it("reads every label in English when the language switches", async () => {
  installBridge();
  const view = mount();
  await screen.findByRole("button", { name: "新增" });
  view.rerender(
    <I18nProvider forcedLanguage="en">
      <PreviewModeProvider switchEnabled={false}>
        <RepoPoolSettingsPane visible />
      </PreviewModeProvider>
    </I18nProvider>,
  );
  expect(screen.getByRole("button", { name: "Add" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "draft" } });
  view.rerender(
    <I18nProvider forcedLanguage="zh">
      <PreviewModeProvider switchEnabled={false}>
        <RepoPoolSettingsPane visible />
      </PreviewModeProvider>
    </I18nProvider>,
  );
  expect((screen.getByLabelText("名称") as HTMLInputElement).value).toBe("draft");
});
