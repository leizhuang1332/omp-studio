/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FILTER_DEBOUNCE_MS, useIdeaGitFilters } from "./useIdeaGitFilters";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

it("waits for the typing to settle before a filter takes effect, and clears at once", () => {
  const { result } = renderHook(() => useIdeaGitFilters());
  expect(result.current.filters).toBeUndefined();
  act(() => { result.current.set("text", "mer"); });
  act(() => { result.current.set("text", "merm"); });
  act(() => { result.current.set("text", "mermaid"); });
  expect(result.current.values.text).toBe("mermaid");
  // 还在输入：引擎那边什么都没发生，不会每敲一个字起一个 git 进程。
  expect(result.current.filters).toBeUndefined();
  act(() => { vi.advanceTimersByTime(FILTER_DEBOUNCE_MS); });
  expect(result.current.filters).toEqual({ text: "mermaid" });
  expect(result.current.active).toBe(true);

  // 只有带内容的类别生效，两头的空格去掉。
  act(() => { result.current.set("user", "  lei  "); });
  act(() => { result.current.set("path", "   "); });
  act(() => { vi.advanceTimersByTime(FILTER_DEBOUNCE_MS); });
  expect(result.current.filters).toEqual({ text: "mermaid", user: "lei" });

  // 清除不用等。
  act(() => { result.current.clear(); });
  expect(result.current.values.text).toBe("");
  expect(result.current.filters).toBeUndefined();
  expect(result.current.active).toBe(false);
});
