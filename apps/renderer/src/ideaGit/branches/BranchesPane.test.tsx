/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type { IdeaGitRefs } from "../../../../desktop/src/idea-git-shared";

import { I18nProvider } from "../../i18n";
import { ActionsProvider } from "../actions/ActionsContext";
import { BranchesPane } from "./BranchesPane";

const refs: IdeaGitRefs = {
  commonDir: "C:/repos/app/.git",
  head: { oid: "c2", branch: "main" },
  local: [{ name: "main", oid: "c2", current: true }, { name: "feat/zoom", oid: "c3", current: false }],
  remote: [{ name: "origin/main", oid: "c2", current: false }, { name: "origin/feat/zoom", oid: "c3", current: false }],
  tags: [{ name: "v1", oid: "c1", annotated: true }],
  remotes: ["origin"],
  shallow: false,
  fingerprint: "abc",
};

const zh = (pane: ReactNode) => <I18nProvider forcedLanguage="zh">{pane}</I18nProvider>;
const item = (name: string) => screen.getByRole("menuitem", { name }) as HTMLButtonElement;
const menu = () => (screen.getAllByRole("menuitem") as HTMLButtonElement[]).map(entry => `${entry.textContent}${entry.disabled ? "（不可用）" : ""}`).join("|");

afterEach(cleanup);

it("offers the actions that fit the row that was clicked, and turns off the ones that make no sense on the current branch", () => {
  const open = vi.fn();
  const { container } = render(zh(<ActionsProvider api={{ open, enabled: true }}><BranchesPane refs={refs} /></ActionsProvider>));
  const [local, remote, tags] = container.querySelectorAll<HTMLElement>(".idea-git-section");
  const row = (section: HTMLElement, name: string) => within(section).getByRole("button", { name });

  fireEvent.click(row(local!, "main"));
  expect(menu()).toBe("切换到这个分支（不可用）|新建分支|合并到当前分支（不可用）|把当前分支变基到这里（不可用）|重命名分支|删除分支（不可用）");
  expect(item("删除分支").getAttribute("data-tip")).toBe("这是当前所在的分支");
  // 不可用的点了没有反应，菜单也还开着。
  fireEvent.click(item("删除分支"));
  expect(open).not.toHaveBeenCalled();
  expect(screen.getByRole("menu")).toBeDefined();
  fireEvent.click(item("重命名分支"));
  expect(open).toHaveBeenLastCalledWith("branchRename", "main");
  expect(screen.queryByRole("menu")).toBeNull();

  // 折叠进文件夹的分支，操作针对的是完整的名字；从它点出来的新分支以它为起点。
  fireEvent.click(row(local!, "zoom"));
  fireEvent.click(item("新建分支"));
  expect(open).toHaveBeenLastCalledWith("branchCreate", "feat/zoom");

  fireEvent.click(row(remote!, "zoom"));
  expect(menu()).toBe("检出为本地分支|合并到当前分支|把当前分支变基到这里");
  fireEvent.click(item("检出为本地分支"));
  expect(open).toHaveBeenLastCalledWith("branchCheckoutRemote", "origin/feat/zoom");

  // 在标签上新建标签，落在它指向的提交上；删除针对的是标签名。
  fireEvent.click(row(tags!, "v1"));
  expect(menu()).toBe("新建标签|删除标签");
  fireEvent.click(item("新建标签"));
  expect(open).toHaveBeenLastCalledWith("tagCreate", "c1");
  fireEvent.click(row(tags!, "v1"));
  fireEvent.click(item("删除标签"));
  expect(open).toHaveBeenLastCalledWith("tagDelete", "v1");
  expect(open).toHaveBeenCalledTimes(5);
});

it("keeps branches and tags as plain rows when actions are not available", () => {
  for (const page of [zh(<BranchesPane refs={refs} />), zh(<ActionsProvider api={{ open: vi.fn(), enabled: false }}><BranchesPane refs={refs} /></ActionsProvider>)]) {
    const { container, unmount } = render(page);
    // 只有折叠文件夹的按钮，没有针对分支的按钮。
    expect([...container.querySelectorAll("button")].every(button => button.hasAttribute("aria-expanded"))).toBe(true);
    fireEvent.click(screen.getAllByText("main")[0]!);
    expect(screen.queryByRole("menu")).toBeNull();
    unmount();
  }
});
