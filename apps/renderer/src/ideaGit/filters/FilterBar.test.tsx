/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { getPreviewIdeaGitRefs } from "../../preview/ideaGitPreview";
import { EMPTY_FILTER_VALUES } from "./filterState";
import { FilterBar } from "./FilterBar";

afterEach(cleanup);

it("lists local branches, remote branches and tags in the branch filter", () => {
  const onSet = vi.fn();
  render(<FilterBar refs={getPreviewIdeaGitRefs()} values={EMPTY_FILTER_VALUES} active={false} count={11} hasMore={false} onSet={onSet} onClear={vi.fn()} />);
  fireEvent.click(screen.getByRole("combobox", { name: "分支" }));
  fireEvent.click(screen.getByRole("option", { name: "origin/main" }));
  expect(onSet).toHaveBeenLastCalledWith("branch", "origin/main");
  expect(screen.getByText("11 个提交")).toBeTruthy();
});

it("reports what is typed into the text, user and date filters", () => {
  const onSet = vi.fn();
  render(<FilterBar refs={getPreviewIdeaGitRefs()} values={{ ...EMPTY_FILTER_VALUES, text: "mer" }} active count={3} hasMore onSet={onSet} onClear={vi.fn()} />);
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
  const props = { refs: getPreviewIdeaGitRefs(), onSet: vi.fn(), onClear, count: 200, hasMore: false };
  const view = render(<FilterBar {...props} values={{ ...EMPTY_FILTER_VALUES, branch: "main" }} active />);
  fireEvent.click(screen.getByRole("button", { name: "清除过滤器" }));
  expect(onClear).toHaveBeenCalledTimes(1);
  view.rerender(<FilterBar {...props} values={EMPTY_FILTER_VALUES} active={false} />);
  expect(screen.queryByRole("button", { name: "清除过滤器" })).toBeNull();
  view.rerender(<FilterBar {...props} values={EMPTY_FILTER_VALUES} active={false} refs={{ ...props.refs, shallow: true }} />);
  expect(screen.getByRole("status").textContent).toBe("浅克隆：只能看到拉下来的那段历史");
});
