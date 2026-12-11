/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type { GitOperation, WorkspaceId } from "@omp-studio/client-contract";

import { I18nProvider } from "../../i18n";
import { gitClientFixture } from "../testing/gitClientFixture";
import type { ActionContext } from "./operations";
import { useGitAction } from "./useGitAction";

const workspaceId = "workspace" as WorkspaceId;
const context: ActionContext = { currentBranch: "main", headOid: "c1", revision: "rev1", inProgress: undefined, remoteOids: {} };
const ok = (operation: GitOperation) => Promise.resolve({ operation: operation.kind, message: "branch.rename completed" });
const wrapper = ({ children }: { children?: ReactNode }) => <I18nProvider forcedLanguage="zh">{children}</I18nProvider>;

afterEach(cleanup);

it("hands the built operation to the upstream write path, then says what was done and refreshes", async () => {
  const setup = gitClientFixture(ok);
  const { result } = renderHook(() => useGitAction(setup.client, workspaceId), { wrapper });
  act(() => result.current.open("branchRename", "old"));
  expect(result.current.dialog).toMatchObject({ spec: { id: "branchRename" }, target: "old" });

  const onDone = vi.fn();
  await act(async () => { await result.current.confirm({ newName: "new" }, context, onDone); });
  expect(setup.commands).toEqual([{ workspaceId, operation: { kind: "branch.rename", oldName: "old", newName: "new" } }]);
  expect(result.current.dialog).toBeUndefined();
  expect(result.current.running).toBe(false);
  // 给人看的是操作的名字，不是上游那句技术性的回执。
  expect(result.current.notice).toBe("完成：重命名分支");
  expect(onDone).toHaveBeenCalledTimes(1);

  act(() => result.current.dismissNotice());
  expect(result.current.notice).toBeUndefined();
});

it("keeps the dialog open with the host's reason when the operation fails, and refreshes anyway", async () => {
  const setup = gitClientFixture(async () => { throw { code: "FAILED", message: "branch 'feat/zoom' already exists" }; });
  const { result } = renderHook(() => useGitAction(setup.client, workspaceId), { wrapper });
  act(() => result.current.open("branchCreate", "main"));
  const onDone = vi.fn();
  await act(async () => { await result.current.confirm({ name: "feat/zoom", checkout: true }, context, onDone); });
  expect(result.current.error).toBe("branch 'feat/zoom' already exists");
  expect(result.current.dialog).toMatchObject({ spec: { id: "branchCreate" } });
  expect(result.current.running).toBe(false);
  expect(result.current.notice).toBeUndefined();
  // 仓库可能已经变了（比如合并停在了冲突上），所以失败也刷新。
  expect(onDone).toHaveBeenCalledTimes(1);
});

it("explains instead of running when the repository state is not enough for the operation", async () => {
  const setup = gitClientFixture(ok);
  const { result } = renderHook(() => useGitAction(setup.client, workspaceId), { wrapper });
  const onDone = vi.fn();
  act(() => result.current.open("reset", "c9"));
  await act(async () => { await result.current.confirm({ mode: "hard" }, { ...context, revision: undefined }, onDone); });
  expect(result.current.error).toBe("读不到工作区的版本号，现在做不了这个操作");
  expect(result.current.dialog).toMatchObject({ spec: { id: "reset" }, target: "c9" });
  expect(result.current.running).toBe(false);

  act(() => result.current.open("push", ""));
  await act(async () => { await result.current.confirm({ forceWithLease: true }, context, onDone); });
  expect(result.current.error).toBe("拿不到远程分支现在的提交，不能强推：先抓取一次，再填上远程和分支");
  // 什么都没执行，也就没什么可刷新的。
  expect(setup.commands).toEqual([]);
  expect(onDone).not.toHaveBeenCalled();
});

it("forgets a dialog when it is closed", async () => {
  const setup = gitClientFixture(ok);
  const { result } = renderHook(() => useGitAction(setup.client, workspaceId), { wrapper });
  act(() => result.current.open("stashDrop", ""));
  await act(async () => { await result.current.confirm({}, { ...context, revision: undefined }, vi.fn()); });
  expect(result.current.error).toBeDefined();
  act(() => result.current.close());
  expect(result.current.dialog).toBeUndefined();
  expect(result.current.error).toBeUndefined();
});
