/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type { GitOperation, WorkspaceId } from "@omp-studio/client-contract";

import { I18nProvider } from "../../i18n";
import { gitClientFixture } from "../testing/gitClientFixture";
import type { ActionContext, ActionRepository } from "./operations";
import { useGitAction } from "./useGitAction";

const workspaceId = "workspace" as WorkspaceId;
const context: ActionContext = { currentBranch: "main", headOid: "c1", revision: "rev1", inProgress: undefined, remoteOids: {} };
const app: ActionRepository = { key: "app", root: "C:/ws", label: "app", preferred: true };
const lib: ActionRepository = { key: "lib", root: "C:/ws/lib", label: "lib", preferred: false };
const ok = (operation: GitOperation) => Promise.resolve({ operation: operation.kind, message: "branch.rename completed" });
const wrapper = ({ children }: { children?: ReactNode }) => <I18nProvider forcedLanguage="zh">{children}</I18nProvider>;

afterEach(cleanup);

it("hands the built operation to the upstream write path with its repository path, then says what was done and refreshes", async () => {
  const setup = gitClientFixture(ok);
  const { result } = renderHook(() => useGitAction(setup.client, workspaceId), { wrapper });
  act(() => result.current.open("branchRename", "old", [app]));
  expect(result.current.dialog).toMatchObject({ spec: { id: "branchRename" }, target: "old", repositories: [app] });

  const onDone = vi.fn();
  await act(async () => { await result.current.confirm({ newName: "new" }, [app], () => context, onDone); });
  // 每次写操作都显式带着仓库目录（adrs/008）。
  expect(setup.commands).toEqual([{ workspaceId, repositoryPath: "C:/ws", operation: { kind: "branch.rename", oldName: "old", newName: "new" } }]);
  expect(result.current.dialog).toBeUndefined();
  expect(result.current.running).toBe(false);
  // 给人看的是操作的名字，不是上游那句技术性的回执。
  expect(result.current.notice).toBe("完成：重命名分支");
  expect(onDone).toHaveBeenCalledTimes(1);

  act(() => result.current.dismissNotice());
  expect(result.current.notice).toBeUndefined();
});

it("runs the operation on each chosen repository in turn, reports each one, and does not send the successful ones again", async () => {
  let sent = 0;
  const setup = gitClientFixture(async operation => {
    sent += 1;
    if (sent === 2) throw { code: "FAILED", message: "branch 'feat/zoom' already exists" };
    return ok(operation);
  });
  const { result } = renderHook(() => useGitAction(setup.client, workspaceId), { wrapper });
  act(() => result.current.open("branchCreate", "main", [app, lib]));
  const onDone = vi.fn();
  await act(async () => { await result.current.confirm({ name: "feat/zoom", checkout: true }, [app, lib], () => context, onDone); });
  expect(setup.commands.map(command => command.repositoryPath)).toEqual(["C:/ws", "C:/ws/lib"]);
  // 逐个汇报：app 做成了，lib 没做成、原因留在对话框里。
  expect(result.current.results).toEqual([
    { key: "app", label: "app", succeeded: true, message: undefined },
    { key: "lib", label: "lib", succeeded: false, message: "branch 'feat/zoom' already exists" },
  ]);
  expect(result.current.dialog).toMatchObject({ spec: { id: "branchCreate" } });
  expect(result.current.notice).toBeUndefined();
  expect(onDone).toHaveBeenCalledTimes(1);

  // 再按一次：只重发没做成的那个；都做成了才关掉对话框。
  await act(async () => { await result.current.confirm({ name: "feat/zoom", checkout: true }, [app, lib], () => context, onDone); });
  expect(setup.commands.map(command => command.repositoryPath)).toEqual(["C:/ws", "C:/ws/lib", "C:/ws/lib"]);
  expect(result.current.dialog).toBeUndefined();
  expect(result.current.results).toEqual([{ key: "app", label: "app", succeeded: true, message: undefined }, { key: "lib", label: "lib", succeeded: true, message: undefined }]);
  expect(result.current.notice).toBe("完成：新建分支");
});

it("explains instead of running when the repository state is not enough for the operation", async () => {
  const setup = gitClientFixture(ok);
  const { result } = renderHook(() => useGitAction(setup.client, workspaceId), { wrapper });
  const onDone = vi.fn();
  act(() => result.current.open("reset", "c9", [app]));
  await act(async () => { await result.current.confirm({ mode: "hard" }, [app], () => ({ ...context, revision: undefined }), onDone); });
  expect(result.current.results).toEqual([{ key: "app", label: "app", succeeded: false, message: "读不到工作区的版本号，现在做不了这个操作" }]);
  expect(result.current.dialog).toMatchObject({ spec: { id: "reset" }, target: "c9" });
  expect(result.current.running).toBe(false);

  act(() => result.current.open("push", "", [app]));
  await act(async () => { await result.current.confirm({ forceWithLease: true }, [app], () => context, onDone); });
  expect(result.current.results).toEqual([{ key: "app", label: "app", succeeded: false, message: "拿不到远程分支现在的提交，不能强推：先抓取一次，再填上远程和分支" }]);
  // 什么都没执行，也就没什么可刷新的。
  expect(setup.commands).toEqual([]);
  expect(onDone).not.toHaveBeenCalled();
});

it("forgets a dialog when it is closed", async () => {
  const setup = gitClientFixture(ok);
  const { result } = renderHook(() => useGitAction(setup.client, workspaceId), { wrapper });
  act(() => result.current.open("stashDrop", "", [app]));
  await act(async () => { await result.current.confirm({}, [app], () => ({ ...context, revision: undefined }), vi.fn()); });
  expect(result.current.results).toHaveLength(1);
  act(() => result.current.close());
  expect(result.current.dialog).toBeUndefined();
  expect(result.current.results).toEqual([]);
  expect(result.current.running).toBe(false);
});
