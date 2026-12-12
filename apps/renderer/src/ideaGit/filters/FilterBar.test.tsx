/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { IdeaGitRepositoryUnit } from "../../../../desktop/src/idea-git-shared";
import { getPreviewIdeaGitRepositories } from "../../preview/ideaGitPreview";
import { unitNames } from "../units";
import { EMPTY_FILTER_VALUES } from "./filterState";
import { FilterBar } from "./FilterBar";

const discovered = getPreviewIdeaGitRepositories().units;
const [root, vendor, devkit] = discovered as readonly [IdeaGitRepositoryUnit, IdeaGitRepositoryUnit, IdeaGitRepositoryUnit];
const base = () => ({ discovered, names: unitNames(discovered), excluded: new Set<string>(), units: discovered, onSet: vi.fn(), onParticipating: vi.fn(), onClear: vi.fn() });

afterEach(cleanup);

it("lists local branches, remote branches and tags of every participating repository in the branch filter, once each", () => {
  const onSet = vi.fn();
  render(<FilterBar {...base()} units={[root]} onSet={onSet} values={EMPTY_FILTER_VALUES} active={false} count={11} hasMore={false} />);
  fireEvent.click(screen.getByRole("combobox", { name: "分支" }));
  // 三个仓库都有 main：不分组时下拉里只列一次；别的仓库自己的分支也在。
  expect(screen.getAllByRole("option", { name: "main" })).toHaveLength(1);
  expect(screen.getByRole("option", { name: "origin/main" })).toBeTruthy();
  fireEvent.click(screen.getByRole("option", { name: "origin/main" }));
  expect(onSet).toHaveBeenLastCalledWith("branch", "origin/main");
  expect(screen.getByText("11 个提交")).toBeTruthy();
  cleanup();

  render(<FilterBar {...base()} values={EMPTY_FILTER_VALUES} active={false} count={19} hasMore={false} />);
  fireEvent.click(screen.getByRole("combobox", { name: "分支" }));
  expect(screen.getAllByRole("option", { name: "main" })).toHaveLength(1);
  expect(screen.getByRole("option", { name: "feat/mcp-resources" })).toBeTruthy();
  expect(screen.getByRole("option", { name: "v0.52.1" })).toBeTruthy();
});

it("reports what is typed into the text, user and date filters", () => {
  const onSet = vi.fn();
  render(<FilterBar {...base()} onSet={onSet} values={{ ...EMPTY_FILTER_VALUES, text: "mer" }} active count={3} hasMore />);
  fireEvent.change(screen.getByRole("textbox", { name: "关键字" }), { target: { value: "merm" } });
  expect(onSet).toHaveBeenLastCalledWith("text", "merm");
  fireEvent.change(screen.getByRole("textbox", { name: "用户" }), { target: { value: "Lei" } });
  expect(onSet).toHaveBeenLastCalledWith("user", "Lei");
  fireEvent.change(screen.getByLabelText("开始日期"), { target: { value: "2026-12-10" } });
  expect(onSet).toHaveBeenLastCalledWith("from", "2026-12-10");
  // 后面还有没取的提交时带加号。
  expect(screen.getByText("3+ 个提交")).toBeTruthy();
});

it("clears the filters in one click and warns about a shallow clone", () => {
  const onClear = vi.fn();
  const props = { ...base(), onClear, count: 200, hasMore: false };
  const view = render(<FilterBar {...props} values={{ ...EMPTY_FILTER_VALUES, branch: "main" }} active />);
  fireEvent.click(screen.getByRole("button", { name: "清除过滤器" }));
  expect(onClear).toHaveBeenCalledTimes(1);
  view.rerender(<FilterBar {...props} values={EMPTY_FILTER_VALUES} active={false} />);
  expect(screen.queryByRole("button", { name: "清除过滤器" })).toBeNull();
  // 参与的仓库里有一个是浅克隆就提示。
  view.rerender(<FilterBar {...props} values={EMPTY_FILTER_VALUES} active={false} units={[{ ...devkit, refs: { ...devkit.refs, shallow: true } }]} />);
  expect(screen.getByRole("status").textContent).toBe("浅克隆：只能看到拉下来的那段历史");
});

it("lets the user leave repositories out, and says how many take part", () => {
  const onParticipating = vi.fn();
  const props = { ...base(), onParticipating, values: EMPTY_FILTER_VALUES, active: false, count: 19, hasMore: false };
  const view = render(<FilterBar {...props} />);
  expect(screen.getByRole("button", { name: "全部仓库" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "全部仓库" }));
  // 列的是发现的全部单元，没参与过滤的也在。
  fireEvent.click(screen.getByRole("checkbox", { name: "oh-my-pi" }));
  expect(onParticipating).toHaveBeenLastCalledWith([root.key, devkit.key]);
  view.rerender(<FilterBar {...props} excluded={new Set([vendor.key])} units={[root, devkit]} />);
  expect(screen.getByRole("button", { name: "2 个仓库" })).toBeTruthy();
  // 不参与的仓库，它的分支也不在分支下拉里。
  fireEvent.click(screen.getByRole("combobox", { name: "分支" }));
  expect(screen.queryByRole("option", { name: "feat/mcp-resources" })).toBeNull();
  expect(screen.getByRole("option", { name: "main" })).toBeTruthy();
});

it("links Select all with the repository boxes, and keeps only one repository on Ctrl + click", () => {
  const onParticipating = vi.fn();
  const all = [root.key, vendor.key, devkit.key];
  const props = { ...base(), onParticipating, values: EMPTY_FILTER_VALUES, active: false, count: 19, hasMore: false };
  const view = render(<FilterBar {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "全部仓库" }));
  // 都勾着：全选是勾上的；取消它就全不选。
  const selectAll = screen.getByRole("checkbox", { name: "全选" }) as HTMLInputElement;
  expect(selectAll.checked).toBe(true);
  expect(selectAll.indeterminate).toBe(false);
  fireEvent.click(selectAll);
  expect(onParticipating).toHaveBeenLastCalledWith([]);
  // 一个都没勾：全选是空的；勾上它就全选。
  view.rerender(<FilterBar {...props} excluded={new Set(all)} units={[]} />);
  expect(selectAll.checked).toBe(false);
  fireEvent.click(selectAll);
  expect(onParticipating).toHaveBeenLastCalledWith(all);
  // 勾了一部分：全选是不定的。
  view.rerender(<FilterBar {...props} excluded={new Set([vendor.key])} units={[root, devkit]} />);
  expect(selectAll.checked).toBe(false);
  expect(selectAll.indeterminate).toBe(true);
  // 普通单击只动那一个仓库。
  fireEvent.click(screen.getByRole("checkbox", { name: "oh-my-pi" }));
  expect(onParticipating).toHaveBeenLastCalledWith([root.key, devkit.key, vendor.key]);
  // Ctrl + 单击：只留这一个仓库，其余都取消；它原来勾没勾都一样。
  fireEvent.click(screen.getByRole("checkbox", { name: "devkit" }), { ctrlKey: true });
  expect(onParticipating).toHaveBeenLastCalledWith([devkit.key]);
  fireEvent.click(screen.getByRole("checkbox", { name: "devkit" }), { ctrlKey: true });
  expect(onParticipating).toHaveBeenLastCalledWith([devkit.key]);
  expect(screen.getByRole("checkbox", { name: "devkit" }).closest("label")?.title).toBe("按住 Ctrl 单击（macOS 上是 Cmd）：只选这一个仓库，其余都取消勾选");
});
