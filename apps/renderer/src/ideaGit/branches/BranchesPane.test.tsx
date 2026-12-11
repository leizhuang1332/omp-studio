/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

import { I18nProvider } from "../../i18n";
import { ActionsProvider } from "../actions/ActionsContext";
import { unitOf } from "../testing/ideaGitUnits";
import { BranchesPane } from "./BranchesPane";

const unit = unitOf({ key: "app", root: "C:/repos/app", head: "main", local: ["main", "feat/zoom"], remote: ["origin/main", "origin/feat/zoom"], tags: ["v1"] });
const grouping = { grouping: "none" as const, onGrouping: () => undefined };

const zh = (pane: ReactNode) => <I18nProvider forcedLanguage="zh">{pane}</I18nProvider>;
const item = (name: string) => screen.getByRole("menuitem", { name }) as HTMLButtonElement;
const menu = () => (screen.getAllByRole("menuitem") as HTMLButtonElement[]).map(entry => `${entry.textContent}${entry.disabled ? "（不可用）" : ""}`).join("|");

afterEach(cleanup);

it("offers the actions that fit the row that was clicked, and turns off the ones that make no sense on the current branch", () => {
  const open = vi.fn();
  const { container } = render(zh(<ActionsProvider api={{ open, enabled: true }}><BranchesPane units={[unit]} {...grouping} /></ActionsProvider>));
  const [local, remote, tags] = container.querySelectorAll<HTMLElement>(".idea-git-section");
  const row = (section: HTMLElement, name: string) => within(section).getByRole("button", { name });

  fireEvent.click(row(local!, "main"));
  expect(menu()).toBe("切换到这个分支（不可用）|新建分支|合并到当前分支（不可用）|把当前分支变基到这里（不可用）|重命名分支|删除分支（不可用）");
  expect(item("删除分支").getAttribute("data-tip")).toBe("这是当前所在的分支");
  // 不可用的点了没有反应，菜单也还开着。
  fireEvent.click(item("删除分支"));
  expect(open).not.toHaveBeenCalled();
  expect(screen.getByRole("menu")).toBeDefined();
  // 操作带着它可能落在的仓库：这里就是这一个单元，以及它在不在当前分支上。
  fireEvent.click(item("重命名分支"));
  expect(open).toHaveBeenLastCalledWith("branchRename", "main", [{ unit: "app", current: true }]);
  expect(screen.queryByRole("menu")).toBeNull();

  // 折叠进文件夹的分支，操作针对的是完整的名字；从它点出来的新分支以它为起点。
  fireEvent.click(row(local!, "zoom"));
  fireEvent.click(item("新建分支"));
  expect(open).toHaveBeenLastCalledWith("branchCreate", "feat/zoom", [{ unit: "app", current: false }]);

  fireEvent.click(row(remote!, "zoom"));
  expect(menu()).toBe("检出为本地分支|合并到当前分支|把当前分支变基到这里");
  fireEvent.click(item("检出为本地分支"));
  expect(open).toHaveBeenLastCalledWith("branchCheckoutRemote", "origin/feat/zoom", [{ unit: "app", current: false }]);

  // 在标签上新建标签，落在它指向的提交上；删除针对的是标签名，只说落在哪个仓库，不带提交号。
  fireEvent.click(row(tags!, "v1"));
  expect(menu()).toBe("新建标签|删除标签");
  fireEvent.click(item("新建标签"));
  expect(open).toHaveBeenLastCalledWith("tagCreate", "app:v1", [{ unit: "app", oid: "app:v1" }]);
  fireEvent.click(row(tags!, "v1"));
  fireEvent.click(item("删除标签"));
  expect(open).toHaveBeenLastCalledWith("tagDelete", "v1", [{ unit: "app" }]);
  expect(open).toHaveBeenCalledTimes(5);
});

it("hands a branch that exists in several repositories to the action with all of them, and offers the grouping only then", () => {
  const open = vi.fn();
  const a = unitOf({ key: "a", root: "C:/ws/a", local: ["main"] });
  const b = unitOf({ key: "b", root: "C:/ws/b", local: ["main", "dev"] });
  const onGrouping = vi.fn();
  render(zh(<ActionsProvider api={{ open, enabled: true }}><BranchesPane units={[a, b]} grouping="none" onGrouping={onGrouping} /></ActionsProvider>));
  // 不分组时同名的 main 是一个节点。
  expect(screen.getAllByRole("button", { name: "main" })).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "main" }));
  fireEvent.click(item("重命名分支"));
  // 两个仓库里它都是当前分支：对话框先让用户选落在哪个仓库。
  expect(open).toHaveBeenLastCalledWith("branchRename", "main", [{ unit: "a", current: true }, { unit: "b", current: true }]);
  fireEvent.click(screen.getByRole("combobox", { name: "分支分组方式" }));
  fireEvent.click(screen.getByRole("option", { name: "按仓库" }));
  expect(onGrouping).toHaveBeenCalledWith("repository");
});

it("keeps branches and tags as plain rows when actions are not available", () => {
  for (const page of [zh(<BranchesPane units={[unit]} {...grouping} />), zh(<ActionsProvider api={{ open: vi.fn(), enabled: false }}><BranchesPane units={[unit]} {...grouping} /></ActionsProvider>)]) {
    const { container, unmount } = render(page);
    // 只有折叠文件夹的按钮，没有针对分支的按钮；只有一个仓库时也没有分组的选择。
    expect([...container.querySelectorAll("button")].every(button => button.hasAttribute("aria-expanded"))).toBe(true);
    expect(screen.queryByRole("combobox")).toBeNull();
    fireEvent.click(screen.getAllByText("main")[0]!);
    expect(screen.queryByRole("menu")).toBeNull();
    unmount();
  }
});
