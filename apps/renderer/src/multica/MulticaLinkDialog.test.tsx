import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MulticaLinkWriteInput, MulticaLinkWarning, MulticaOperation, MulticaProject, MulticaProjectLink, StudioClient } from "@omp-studio/client-contract";
import { I18nProvider } from "../i18n";
import { PREVIEW_MODE_STORAGE_KEY } from "../preview/mode";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { __resetMulticaLinksForTests, multicaLinks } from "./multicaLinksStore";
import { MulticaLinkDialog } from "./MulticaLinkDialog";

const receipts = new Map<string, unknown>();
vi.mock("../hostError", async () => ({
  hostErrorMessage: (cause: unknown, fallback: string) => cause instanceof Error && cause.message ? cause.message : fallback,
  waitReceipt: async (_client: unknown, requestId: string) => {
    const receipt = receipts.get(requestId);
    if (receipt instanceof Error) throw receipt;
    return receipt;
  },
}));

const SAME_NAME: MulticaProject = { id: "mp-ops", name: "ops-bill-api", status: "in_progress", priority: "none", issueCount: 5, doneCount: 2, updatedAt: "", workspaceId: "mw" };

/** A local Host that knows one project with an `origin` remote, and a Multica CLI that answers every write. */
function fakeHost(options: { projects?: readonly MulticaProject[]; attachFails?: boolean } = {}) {
  const commands: Array<{ name: string; input: unknown }> = [];
  let sequence = 0;
  const client = {
    async query(name: string) {
      if (name === "multica.status.get") return { installed: true, workspaceId: "mw", user: { id: "u1", name: "Me" } };
      if (name === "multica.projects.list") return { projects: options.projects ?? [] };
      if (name === "multica.workspaces.list") return { workspaces: [{ id: "mw", name: "Finance", slug: "finance" }] };
      if (name === "projects.list") {
        return { workspaces: [{ workspaceId: "ws-1", name: "ops-bill-api", root: "D:\\work\\ops-bill-api", lastOpenedAt: "", active: true }] };
      }
      if (name === "git.remotes.list") return { workspaceId: "ws-1", remotes: [{ name: "origin", fetchUrl: "http://code.example.invalid/a/b.git", pushUrl: "" }] };
      if (name === "git.repository.get") {
        return { workspaceId: "ws-1", isRepository: true, detached: false, unborn: false, ahead: 0, behind: 0, stashCount: 0, branch: "master", changes: [] };
      }
      throw new Error(`unexpected query ${name}`);
    },
    async command(name: string, input: unknown) {
      commands.push({ name, input });
      const requestId = `req-${++sequence}`;
      if (name === "multica.execute") {
        const operation = input as MulticaOperation;
        if (operation.kind === "project.create") {
          receipts.set(requestId, { operation: operation.kind, message: "created", project: { ...SAME_NAME, id: "mp-new" } });
        } else if (operation.kind === "project.resource.add" && options.attachFails) {
          receipts.set(requestId, new Error("Request conflict: the server is away"));
        } else receipts.set(requestId, { operation: operation.kind, message: "ok" });
      } else receipts.set(requestId, { links: [], bindings: [] });
      return { requestId };
    },
  } as unknown as StudioClient;
  return { client, commands, writes: () => commands.filter(command => command.name === "multica.execute").map(command => (command.input as MulticaOperation).kind) };
}

function mount(client: StudioClient | null, language: "zh" | "en", options: { onLinked?: (link: MulticaProjectLink, warnings: readonly MulticaLinkWarning[] | undefined) => void; workspaceId?: string } = {}) {
  const onLinked = options.onLinked;
  const workspaceId = (options.workspaceId ?? "ws-1") as never;
  multicaLinks().arm({ client, preview: client === null });
  const onClose = vi.fn();
  // One component tree for every language, so a switch re-renders the same dialog instead of remounting it.
  const tree = (lang: "zh" | "en") => <I18nProvider forcedLanguage={lang}><PreviewModeProvider switchEnabled>
    <MulticaLinkDialog client={client} workspaceId={workspaceId} root={"D:\\work\\ops-bill-api"} onLinked={onLinked} onClose={onClose} />
  </PreviewModeProvider></I18nProvider>;
  const view = render(tree(language));
  return { ...view, onClose, switchTo: (lang: "zh" | "en") => view.rerender(tree(lang)) };
}

const savedLink = (commands: Array<{ name: string; input: unknown }>) =>
  commands.find(command => command.name === "multica.links.set")!.input as MulticaLinkWriteInput;

beforeEach(() => { receipts.clear(); __resetMulticaLinksForTests(); localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0"); });
afterEach(() => { cleanup(); localStorage.clear(); vi.clearAllMocks(); });

it("creating a project runs the project, remote and local directory writes in order and saves the link", async () => {
  const host = fakeHost();
  const onLinked = vi.fn();
  mount(host.client, "zh", { onLinked });
  expect(await screen.findByDisplayValue("ops-bill-api")).toBeTruthy();
  expect(screen.getByText("http://code.example.invalid/a/b.git")).toBeTruthy();
  expect(screen.getByText("D:\\work\\ops-bill-api")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "新建并关联" }));

  await waitFor(() => expect(host.commands.some(command => command.name === "multica.links.set")).toBe(true));
  expect(host.writes()).toEqual(["project.create", "project.resource.add", "project.resource.add"]);
  expect(host.commands[2]!.input).toEqual({ kind: "project.resource.add", projectId: "mp-new", type: "local_directory", localPath: "D:\\work\\ops-bill-api" });
  expect(savedLink(host.commands)).toMatchObject({ kind: "project", projectId: "mp-new", via: "created" });
  await waitFor(() => expect(onLinked).toHaveBeenCalledWith(expect.objectContaining({ projectId: "mp-new" }), undefined));
});

it("a same-named project turns creation into a one-click link to the existing one", async () => {
  const host = fakeHost({ projects: [SAME_NAME] });
  mount(host.client, "zh");
  expect(await screen.findByText(/Multica 里已有同名项目「ops-bill-api」，3 个未完成/)).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "关联已有" }));
  fireEvent.click(screen.getByRole("button", { name: "关联" }));

  await waitFor(() => expect(host.commands.some(command => command.name === "multica.links.set")).toBe(true));
  expect(host.writes()).toEqual(["project.resource.add", "project.resource.add"]);
  expect(host.commands[0]!.input).toMatchObject({ projectId: "mp-ops", defaultBranchHint: "master" });
  expect(savedLink(host.commands)).toMatchObject({ projectId: "mp-ops", via: "existing" });
});

it("resources that fail to attach still link the project and report warnings", async () => {
  const host = fakeHost({ attachFails: true });
  const onLinked = vi.fn();
  mount(host.client, "zh", { onLinked });
  await screen.findByDisplayValue("ops-bill-api");

  fireEvent.click(screen.getByRole("button", { name: "新建并关联" }));

  await waitFor(() => expect(onLinked).toHaveBeenCalledWith(expect.objectContaining({ projectId: "mp-new" }), ["remote", "local_directory"]));
  expect(savedLink(host.commands)).toMatchObject({ projectId: "mp-new", warnings: ["remote", "local_directory"] });
});

it("preview shows the fixture project and keeps confirm disabled with the reason", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1");
  // The preview only knows its own demo projects, so the dialog is opened for the first of them.
  mount(null, "zh", { workspaceId: "p1" });
  expect(await screen.findByText("预览模式不能关联")).toBeTruthy();
  expect(screen.getByRole("button", { name: "新建并关联" })).toHaveProperty("disabled", true);
  // The demo project is the first preview project, not the workspace id the dialog was given.
  expect(document.querySelector(".ml-project")?.textContent).toContain("omp-web");
});

it("a language switch keeps the typed title and renames the controls in place", async () => {
  const host = fakeHost();
  const view = mount(host.client, "zh");
  const title = await screen.findByDisplayValue("ops-bill-api");
  fireEvent.change(title, { target: { value: "my own title" } });

  view.switchTo("en");
  expect(await screen.findByRole("heading", { name: "Link a Multica project" })).toBeTruthy();
  expect((screen.getByRole("textbox", { name: "Title" }) as HTMLInputElement).value).toBe("my own title");

  view.switchTo("zh");
  expect(await screen.findByRole("heading", { name: "关联 Multica 项目" })).toBeTruthy();
  expect((screen.getByRole("textbox", { name: "标题" }) as HTMLInputElement).value).toBe("my own title");
  expect(host.commands).toEqual([]);
});
