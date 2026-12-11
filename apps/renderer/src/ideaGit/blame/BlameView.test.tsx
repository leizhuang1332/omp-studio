/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { IdeaGitBlame, IdeaGitBlameLine } from "../../../../desktop/src/idea-git-shared";

import { I18nProvider } from "../../i18n";
import type { IdeaGitQueryRead } from "../details/useIdeaGitQuery";
import { BlameView } from "./BlameView";

const ALICE = "a".repeat(40);
const BOB = "b".repeat(40);
const UNCOMMITTED = "0".repeat(40);
const line = (number: number, text: string, oid: string, author: string): IdeaGitBlameLine =>
  ({ number, text, oid, author, authoredAt: "2026-12-10T10:00:00+08:00", summary: `subject of ${oid.slice(0, 4)}`, path: "src/a.ts" });
const data: IdeaGitBlame = {
  binary: false,
  truncated: false,
  lines: [line(1, "one", ALICE, "Alice"), line(2, "two", ALICE, "Alice"), line(3, "three", BOB, "Bob"), line(4, "four", UNCOMMITTED, "Not Committed Yet")],
};
const ready = (value: IdeaGitBlame): IdeaGitQueryRead<IdeaGitBlame> => ({ state: "ready", data: value, error: undefined });
const zh = (view: ReactNode) => <I18nProvider forcedLanguage="zh">{view}</I18nProvider>;
const meta = () => screen.getAllByRole("listitem").map(row => row.querySelector(".idea-git-blame-meta")?.textContent);

afterEach(cleanup);

it("names the author, date and commit once per run, and goes to the commit when a line is clicked", () => {
  const onPickCommit = vi.fn();
  render(zh(<BlameView path="src/a.ts" blame={ready(data)} onPickCommit={onPickCommit} />));
  // 日期的短写法跟着今天变（由 commitDate.test.ts 检查），这里只看作者和提交号。
  expect(meta()).toEqual([expect.stringMatching(new RegExp(`^Alice · .+ · ${ALICE.slice(0, 8)}$`, "u")), "", expect.stringMatching(new RegExp(`^Bob · .+ · ${BOB.slice(0, 8)}$`, "u")), "还没提交"]);
  // 悬停提示里有那次的提交说明和完整时间。
  expect(screen.getByRole("button", { name: /Bob · /u }).getAttribute("title")).toContain(`subject of ${BOB.slice(0, 4)}（`);
  expect(screen.getByText("three").closest("button")?.getAttribute("title")).toBe("跳到写下这一行的提交");

  fireEvent.click(screen.getByRole("button", { name: "three" }));
  expect(onPickCommit).toHaveBeenLastCalledWith(BOB);
  // 同一段的第二行也能点，点的是同一次提交。
  fireEvent.click(screen.getByRole("button", { name: "two" }));
  expect(onPickCommit).toHaveBeenLastCalledWith(ALICE);
  // 还没提交的行没有提交可跳，不是按钮。
  expect(screen.getByText("four").tagName).toBe("SPAN");
  expect(screen.getByText("还没提交").closest("button")).toBeNull();
  expect(onPickCommit).toHaveBeenCalledTimes(2);
});

it("says when it is reading, failed, too large, binary or empty", () => {
  const states: readonly [IdeaGitQueryRead<IdeaGitBlame>, string][] = [
    [{ state: "loading", data: undefined, error: undefined }, "正在读取…"],
    [{ state: "failed", data: undefined, error: "no such path" }, "读取失败：no such path"],
    [ready({ ...data, truncated: true, lines: [] }), "文件太大，没有取到逐行归属"],
    [ready({ ...data, binary: true, lines: [] }), "二进制文件，没有逐行归属"],
    [ready({ ...data, lines: [] }), "空文件，没有可归属的行"],
  ];
  for (const [blame, text] of states) {
    const { unmount } = render(zh(<BlameView path="src/a.ts" blame={blame} onPickCommit={vi.fn()} />));
    expect(screen.getByRole("status").textContent, text).toBe(text);
    unmount();
  }
});

it("offers a close button when asked for one", () => {
  const onClose = vi.fn();
  const { unmount } = render(zh(<BlameView path="src/a.ts" blame={ready(data)} onPickCommit={vi.fn()} onClose={onClose} />));
  expect(screen.getByText("a.ts").getAttribute("title")).toBe("src/a.ts");
  fireEvent.click(screen.getByRole("button", { name: "关闭归属" }));
  expect(onClose).toHaveBeenCalledTimes(1);
  unmount();
  render(zh(<BlameView path="src/a.ts" blame={ready(data)} onPickCommit={vi.fn()} />));
  expect(screen.queryByRole("button", { name: "关闭归属" })).toBeNull();
});
