/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type { GitFileChange, GitOperation, GitRepositoryReadModel, WorkspaceId } from "@omp-studio/client-contract";

import { I18nProvider } from "../../i18n";
import { gitClientFixture } from "../testing/gitClientFixture";
import type { ClientStateSource } from "../../workbench/types";
import { ChangesPane } from "./ChangesPane";

const workspaceId = "workspace" as WorkspaceId;
const staged: GitFileChange = { path: "src/a.ts", index: "modified", worktree: "unmodified", conflicted: false };
const unstaged: GitFileChange = { path: "package.json", index: "unmodified", worktree: "modified", conflicted: false };
const untracked: GitFileChange = { path: "notes.md", index: "unmodified", worktree: "untracked", conflicted: false };

/** 上游的工作区读模型。`headOid` 和 `revision` 和真实情况一样可以没有。 */
const workTree = (changes: readonly GitFileChange[], extra: { readonly headOid?: string; readonly revision?: string } = {}): GitRepositoryReadModel =>
  ({ workspaceId, isRepository: true, branch: "main", detached: false, unborn: false, ahead: 0, behind: 0, stashCount: 0, changes, ...extra });

const ok = (operation: GitOperation) => Promise.resolve({ operation: operation.kind, message: "ok" });
const button = (name: string | RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement;
const view = (client: ClientStateSource, repository: GitRepositoryReadModel, enabled = true, onChanged = vi.fn()) => render(
  <I18nProvider forcedLanguage="zh">
    <ChangesPane client={client} workspaceId={workspaceId} repositoryPath="C:/ws" repository={repository} failed={undefined} enabled={enabled} onChanged={onChanged} />
  </I18nProvider>,
);

afterEach(cleanup);

it("groups the working tree into staged, unstaged and untracked, each with the buttons that apply", async () => {
  const setup = gitClientFixture(ok);
  const onChanged = vi.fn();
  const { container } = view(setup.client, workTree([staged, unstaged, untracked], { headOid: "c3", revision: "rev1" }), true, onChanged);
  const groups = [...container.querySelectorAll('[role="group"]')].map(group => `${group.getAttribute("aria-label")}:${[...group.querySelectorAll(".idea-git-label")].map(label => label.textContent).join(",")}`);
  expect(groups).toEqual(["已暂存:src/a.ts", "未暂存:package.json", "未跟踪:notes.md"]);
  const row = (path: string) => within(container.querySelector<HTMLElement>(`.idea-git-change-row[title="${path}"]`)!);
  // 已经暂存的只能取消暂存，另外两组的可以暂存，也可以丢弃。
  expect(row("src/a.ts").getAllByRole("button").map(control => control.textContent)).toEqual(["取消暂存"]);
  expect(row("package.json").getAllByRole("button").map(control => control.textContent)).toEqual(["暂存", "丢弃"]);
  expect(row("notes.md").getAllByRole("button").map(control => control.textContent)).toEqual(["暂存", "丢弃"]);

  fireEvent.click(row("package.json").getByRole("button", { name: "暂存" }));
  // 暂存、取消暂存、丢弃、提交都带着这个仓库的目录（adrs/008）。
  await waitFor(() => expect(setup.commands).toEqual([{ workspaceId, repositoryPath: "C:/ws", operation: { kind: "stage", paths: ["package.json"] } }]));
  await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
  // 上一次操作收尾、面板重新能点之后再点下一个。
  const unstage = () => row("src/a.ts").getByRole("button", { name: "取消暂存" }) as HTMLButtonElement;
  await waitFor(() => expect(unstage().disabled).toBe(false));
  fireEvent.click(unstage());
  await waitFor(() => expect(setup.commands.at(-1)?.operation).toEqual({ kind: "unstage", paths: ["src/a.ts"] }));
});

it("discarding takes a second click and carries the working tree revision", async () => {
  const setup = gitClientFixture(ok);
  view(setup.client, workTree([unstaged], { revision: "rev1" }));
  fireEvent.click(button(/丢弃/));
  expect(button(/丢弃/).textContent).toBe("确认丢弃");
  expect(setup.commands).toEqual([]);
  fireEvent.click(button(/丢弃/));
  await waitFor(() => expect(setup.commands).toEqual([{ workspaceId, repositoryPath: "C:/ws", operation: { kind: "discard", paths: ["package.json"], expectedRevision: "rev1" } }]));
});

it("cannot discard while the working tree revision is unknown, and says why", () => {
  view(gitClientFixture(ok).client, workTree([unstaged]));
  expect(button("丢弃").disabled).toBe(true);
  expect(button("丢弃").title).toBe("读不到工作区的版本号，现在做不了这个操作");
  expect(button("暂存").disabled).toBe(false);
});

it("commits the staged changes with the message, and clears the message only once it went through", async () => {
  let refusing = true;
  const setup = gitClientFixture(async operation => {
    if (refusing) throw { code: "FAILED", message: "钩子拒绝了提交" };
    return ok(operation);
  });
  view(setup.client, workTree([staged], { headOid: "c3", revision: "rev1" }));
  const message = screen.getByRole("textbox", { name: "提交说明" }) as HTMLTextAreaElement;
  const commit = () => button("提交");
  expect(commit().disabled).toBe(true);
  fireEvent.change(message, { target: { value: "修复缩放" } });
  expect(commit().disabled).toBe(false);

  fireEvent.click(commit());
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("操作失败：钩子拒绝了提交"));
  // 失败了：说明还在，改一改可以再提交。
  expect(message.value).toBe("修复缩放");

  refusing = false;
  fireEvent.click(commit());
  await waitFor(() => expect(message.value).toBe(""));
  expect(setup.commands.map(entry => entry.operation)).toEqual([
    { kind: "commit", message: "修复缩放", amend: false },
    { kind: "commit", message: "修复缩放", amend: false },
  ]);
});

it("amends the last commit, which needs a commit to amend", async () => {
  const setup = gitClientFixture(ok);
  const first = view(setup.client, workTree([staged]));
  const amend = () => button("修改上一条提交");
  fireEvent.change(screen.getByRole("textbox", { name: "提交说明" }), { target: { value: "补充" } });
  expect(amend().disabled).toBe(true);
  first.unmount();

  view(setup.client, workTree([staged], { headOid: "c3" }));
  fireEvent.change(screen.getByRole("textbox", { name: "提交说明" }), { target: { value: "补充" } });
  expect(amend().disabled).toBe(false);
  fireEvent.click(amend());
  await waitFor(() => expect(setup.commands.map(entry => entry.operation)).toEqual([{ kind: "commit", message: "补充", amend: true }]));
});

it("says when the working tree is clean, and draws the buttons disabled where no host can run them", () => {
  const setup = gitClientFixture(ok);
  const disabled = view(setup.client, workTree([unstaged], { revision: "rev1" }), false);
  // 写操作的按钮都不可按。
  const controls = screen.getAllByRole("button") as HTMLButtonElement[];
  expect(controls.every(control => control.disabled)).toBe(true);
  fireEvent.click(button("暂存"));
  expect(setup.commands).toEqual([]);
  disabled.unmount();

  view(setup.client, workTree([]));
  expect(screen.getByText("工作区是干净的，没有未提交的更改")).toBeDefined();
  expect(screen.queryAllByRole("group")).toEqual([]);
});

it("opens a file's diff when its row is clicked, but not when a row button is clicked", () => {
  const setup = gitClientFixture(ok);
  const onOpenFile = vi.fn();
  const { container } = render(
    <I18nProvider forcedLanguage="zh">
      <ChangesPane client={setup.client} workspaceId={workspaceId} repositoryPath="C:/ws" repository={workTree([staged, unstaged, untracked])} failed={undefined} enabled={false} onChanged={vi.fn()} onOpenFile={onOpenFile} selected="unstaged:package.json" />
    </I18nProvider>,
  );
  const row = (path: string) => container.querySelector<HTMLElement>(`.idea-git-change-row[title="${path}"]`)!;
  fireEvent.click(row("package.json").querySelector(".idea-git-label")!);
  expect(onOpenFile).toHaveBeenCalledWith(unstaged, "unstaged");
  fireEvent.click(row("src/a.ts").querySelector(".idea-git-label")!);
  expect(onOpenFile).toHaveBeenLastCalledWith(staged, "staged");
  fireEvent.click(row("notes.md").querySelector(".idea-git-label")!);
  expect(onOpenFile).toHaveBeenLastCalledWith(untracked, "untracked");
  onOpenFile.mockClear();
  fireEvent.click(within(row("notes.md")).getByRole("button", { name: "暂存" }));
  expect(onOpenFile).not.toHaveBeenCalled();
  expect(row("package.json").getAttribute("data-selected")).toBe("");
  expect(setup.commands).toEqual([]);
});
