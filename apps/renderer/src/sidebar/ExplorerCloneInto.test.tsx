import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n";
import { PreviewSurface } from "../preview/PreviewContext";
import { gitClientDouble } from "../test/gitClientDouble";
import { ExplorerCloneInto } from "./ExplorerCloneInto";

afterEach(cleanup);

const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;

function mount(element: React.ReactNode, preview = false) {
  return render(<I18nProvider forcedLanguage="zh">{preview ? <PreviewSurface preview>{element}</PreviewSurface> : element}</I18nProvider>);
}

/** Opens the dialog from the toolbar button and submits a repository, optionally with branch names. */
function submit(repository: string, folder = "", from = "", to = "") {
  fireEvent.click(button("克隆到此处"));
  fireEvent.change(screen.getByRole("textbox", { name: "仓库地址" }), { target: { value: repository } });
  if (folder) fireEvent.change(screen.getByRole("textbox", { name: "目录名" }), { target: { value: folder } });
  if (from) fireEvent.change(screen.getByRole("textbox", { name: "From 分支名" }), { target: { value: from } });
  if (to) fireEvent.change(screen.getByRole("textbox", { name: "分支名" }), { target: { value: to } });
  fireEvent.click(button("克隆"));
}

it("stays disabled until a project is selected", () => {
  mount(<ExplorerCloneInto client={gitClientDouble().client} workspaceId={undefined} parentPath={undefined} onCreated={() => {}} />);
  expect(button("克隆到此处").disabled).toBe(true);
});

it("clones into the selected folder, then refreshes the tree and follows the new directory", async () => {
  const { client, command, settle, listeners } = gitClientDouble();
  const onCreated = vi.fn(), onNotice = vi.fn();
  mount(<ExplorerCloneInto client={client} workspaceId="workspace-1" parentPath="libs" onCreated={onCreated} onNotice={onNotice} />);
  submit("https://example.invalid/acme/widgets.git");
  await vi.waitFor(() => expect(listeners.size).toBe(1));
  expect(command).toHaveBeenCalledWith("git.execute", {
    workspaceId: "workspace-1",
    operation: { kind: "cloneInto", url: "https://example.invalid/acme/widgets.git", parentPath: "libs" },
  });
  expect(button("正在克隆…").disabled).toBe(true);

  settle({ requestId: "request-1", status: "completed", result: { operation: "cloneInto", message: "Repository cloned", path: "libs/widgets" } });
  await waitFor(() => expect(onCreated).toHaveBeenCalledWith("libs/widgets"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(onNotice).not.toHaveBeenCalled();
});

it("sends the From and To branches with the clone", async () => {
  const { client, command, settle, listeners } = gitClientDouble();
  mount(<ExplorerCloneInto client={client} workspaceId="workspace-1" parentPath="libs" onCreated={() => {}} />);
  submit("https://example.invalid/acme/widgets.git", "", "develop", "feature/x");
  await vi.waitFor(() => expect(listeners.size).toBe(1));
  expect(command).toHaveBeenCalledWith("git.execute", {
    workspaceId: "workspace-1",
    operation: { kind: "cloneInto", url: "https://example.invalid/acme/widgets.git", parentPath: "libs", fromBranch: "develop", toBranch: "feature/x" },
  });
  settle({ requestId: "request-1", status: "completed", result: { operation: "cloneInto", message: "Repository cloned", path: "libs/widgets" } });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

it("keeps a failed clone open with the Host message", async () => {
  const { client, command, settle, listeners } = gitClientDouble();
  const onCreated = vi.fn();
  mount(<ExplorerCloneInto client={client} workspaceId="workspace-1" parentPath="libs" onCreated={onCreated} />);
  submit("https://example.invalid/acme/widgets.git");
  await vi.waitFor(() => expect(listeners.size).toBe(1));
  settle({ requestId: "request-1", status: "failed", error: { code: "INVALID_ARGUMENT", message: "The clone destination is outside the project" } });
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("The clone destination is outside the project"));
  expect(screen.getByRole("dialog")).not.toBeNull();
  expect(onCreated).not.toHaveBeenCalled();
  expect(command).toHaveBeenCalledTimes(1);
});

it("cancels a running clone without reporting a failure", async () => {
  const { client, command, settle, listeners } = gitClientDouble();
  const onCreated = vi.fn();
  mount(<ExplorerCloneInto client={client} workspaceId="workspace-1" parentPath={undefined} onCreated={onCreated} />);
  submit("https://example.invalid/acme/widgets.git");
  await vi.waitFor(() => expect(listeners.size).toBe(1));
  fireEvent.click(button("取消克隆"));
  await vi.waitFor(() => expect(listeners.size).toBe(2));
  expect(command).toHaveBeenNthCalledWith(2, "git.execute", { workspaceId: "workspace-1", operation: { kind: "cancel", requestId: "request-1" } });
  settle({ requestId: "request-2", status: "completed", result: { operation: "cancel", message: "Operation cancelled" } });
  settle({ requestId: "request-1", status: "failed", error: { code: "UNAVAILABLE", message: "Operation cancelled" } });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(onCreated).not.toHaveBeenCalled();
});

it("only announces a demo clone in preview mode", async () => {
  const { client, command } = gitClientDouble();
  const onCreated = vi.fn(), onNotice = vi.fn();
  mount(<ExplorerCloneInto client={client} workspaceId="workspace-1" parentPath="libs" onCreated={onCreated} onNotice={onNotice} />, true);
  submit("https://example.invalid/acme/widgets.git", "widgets");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(command).not.toHaveBeenCalled();
  expect(onNotice).toHaveBeenCalledWith("演示：已克隆到 libs/widgets");
  expect(onCreated).not.toHaveBeenCalled();
});

it("names the created branch in the demo notice", async () => {
  const { client } = gitClientDouble();
  const onNotice = vi.fn();
  mount(<ExplorerCloneInto client={client} workspaceId="workspace-1" parentPath="libs" onCreated={() => {}} onNotice={onNotice} />, true);
  submit("https://example.invalid/acme/widgets.git", "widgets", "develop", "feature/x");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(onNotice).toHaveBeenCalledWith("演示：已克隆到 libs/widgets，分支 feature/x");
});
