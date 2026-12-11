/** @vitest-environment jsdom */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { IdeaGitApi, IdeaGitCommitDetails, IdeaGitRequest } from "../../../../desktop/src/idea-git-shared";
import { getPreviewIdeaGitDetails, getPreviewIdeaGitRefs } from "../../preview/ideaGitPreview";
import { useIdeaGitBlame, useIdeaGitDetails, useIdeaGitDiff } from "./useIdeaGitQuery";

const root = "C:/repos/app";
const refs = getPreviewIdeaGitRefs();
const oidOf = (name: string): string => refs.local.find(branch => branch.name === name)?.oid ?? "";
const fix = oidOf("fix/mermaid-theme");
const main = oidOf("main");
const feature = oidOf("feat/mermaid-zoom");
const detailsOf = (oid: string): IdeaGitCommitDetails => {
  const details = getPreviewIdeaGitDetails(oid);
  if (details === undefined) throw new Error("not a demo commit");
  return details;
};

function fixture(respond: (request: IdeaGitRequest) => Promise<unknown>) {
  const request = vi.fn((request: IdeaGitRequest) => respond(request));
  const cancel = vi.fn(async () => undefined);
  // 模拟的桥只按请求种类分流，对不上 request 的泛型签名，断言一次。
  const bridge = { request, cancel, onProgress: () => () => undefined } as unknown as IdeaGitApi;
  return { request, cancel, bridge };
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

// 预览开关默认关闭，所以这些用例读的都是真实路径。
it("reads the selected commit's details and a file's diff through the private bridge", async () => {
  const setup = fixture(async request => (request.kind === "details" ? getPreviewIdeaGitDetails(request.oid) : { binary: false, text: "@@ -1 +1 @@\n-a\n+b\n", truncated: false }));
  vi.stubGlobal("ompStudioIdeaGit", setup.bridge);
  const { result } = renderHook(() => {
    const details = useIdeaGitDetails(root, fix, true);
    const diff = useIdeaGitDiff(root, fix, "apps/renderer/src/styles/tokens.css", undefined, true);
    const renamed = useIdeaGitDiff(root, feature, "packages/mermaid-zoom/src/index.ts", "packages/diagram-zoom/src/index.ts", true);
    return { details, diff, renamed };
  });
  expect(result.current.details.state).toBe("loading");
  await waitFor(() => expect(result.current.details.state).toBe("ready"));
  expect(result.current.details.data?.changes.map(change => change.path)).toEqual(["apps/renderer/src/styles/tokens.css", "apps/renderer/src/diagram/DiagramView.tsx"]);
  await waitFor(() => expect(result.current.diff.data?.text).toBe("@@ -1 +1 @@\n-a\n+b\n"));
  expect(setup.request.mock.calls.map(call => call[0])).toEqual([
    expect.objectContaining({ kind: "details", repositoryRoot: root, oid: fix }),
    // 改名的文件把原路径一起带上。
    expect.objectContaining({ kind: "diff", repositoryRoot: root, oid: fix, path: "apps/renderer/src/styles/tokens.css" }),
    expect.objectContaining({ kind: "diff", repositoryRoot: root, oid: feature, path: "packages/mermaid-zoom/src/index.ts", oldPath: "packages/diagram-zoom/src/index.ts" }),
  ]);
});

it("drops the previous result when the selection changes and ignores a late answer", async () => {
  const waiting: Array<(details: IdeaGitCommitDetails) => void> = [];
  const setup = fixture(request => (request.kind === "details"
    ? new Promise<IdeaGitCommitDetails>(resolve => { waiting.push(resolve); })
    : Promise.resolve(undefined)));
  vi.stubGlobal("ompStudioIdeaGit", setup.bridge);
  const { result, rerender } = renderHook(({ oid }) => useIdeaGitDetails(root, oid, true), { initialProps: { oid: fix } });
  rerender({ oid: main });
  // 新的选择还没回来：不拿上一次的结果充数。
  expect(result.current.state).toBe("loading");
  expect(result.current.data).toBeUndefined();
  await act(async () => { waiting[1]?.(detailsOf(main)); });
  expect(result.current.data?.oid).toBe(main);
  // 先发的那次这时才回来：不生效。
  await act(async () => { waiting[0]?.(detailsOf(fix)); });
  expect(result.current.data?.oid).toBe(main);
  expect(setup.cancel).toHaveBeenCalled();
});

it("is idle without a commit and reads nothing while the panel is hidden", () => {
  const bare = renderHook(() => useIdeaGitDetails(root, undefined, true));
  expect(bare.result.current.state).toBe("idle");
  const setup = fixture(async () => undefined);
  vi.stubGlobal("ompStudioIdeaGit", setup.bridge);
  const hidden = renderHook(() => useIdeaGitDetails(root, fix, false));
  expect(hidden.result.current.state).toBe("idle");
  expect(setup.request).not.toHaveBeenCalled();
});

it("blames a file at a commit, or in the working tree when no commit is given, and stays idle without a file", async () => {
  const blame = { lines: [], binary: false, truncated: false };
  const setup = fixture(async request => (request.kind === "blame" ? blame : undefined));
  vi.stubGlobal("ompStudioIdeaGit", setup.bridge);
  const { result } = renderHook(() => ({
    atCommit: useIdeaGitBlame(root, "src/a.ts", fix, true),
    working: useIdeaGitBlame(root, "src/b.ts", undefined, true),
    noFile: useIdeaGitBlame(root, undefined, fix, true),
  }));
  expect(result.current.noFile.state).toBe("idle");
  await waitFor(() => expect(result.current.atCommit.state).toBe("ready"));
  await waitFor(() => expect(result.current.working.state).toBe("ready"));
  expect(result.current.atCommit.data).toEqual(blame);
  expect(setup.request.mock.calls.map(call => call[0])).toEqual([
    expect.objectContaining({ kind: "blame", repositoryRoot: root, oid: fix, path: "src/a.ts" }),
    expect.objectContaining({ kind: "blame", repositoryRoot: root, path: "src/b.ts" }),
  ]);
  // 工作区的那次不带提交号。
  expect("oid" in (setup.request.mock.calls[1]?.[0] ?? {})).toBe(false);
});

it("reports a desktop side that answers nothing as an older build", async () => {
  const setup = fixture(async () => undefined);
  vi.stubGlobal("ompStudioIdeaGit", setup.bridge);
  const { result } = renderHook(() => useIdeaGitBlame(root, "src/a.ts", fix, true));
  await waitFor(() => expect(result.current.state).toBe("failed"));
  // 是一个词典键：读取里不翻译，留给界面。
  expect(result.current.error).toBe("forkExt.ideaGit.readUnsupported");
});
