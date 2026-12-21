import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { GitRepositoryReadModel, MulticaIssueBinding, StudioClient } from "@omp-studio/client-contract";
import { DockProvider } from "../dock/DockContext";
import { I18nProvider } from "../i18n";
import { WORKBENCH_PANELS } from "../panels/registry";
import { __resetMulticaLinksForTests, multicaLinks } from "./multicaLinksStore";
import { MulticaDeliverDialog } from "./MulticaDeliverDialog";
import { MulticaDeliverButton } from "./MulticaDeliverButton";
import { deliverChecks, deliverSteps, mergeRequestTitle, newMergeRequestUrl, remoteWebUrl } from "./multicaDeliver";

const receipts = new Map<string, unknown>();
vi.mock("../hostError", async () => ({
  hostErrorMessage: (cause: unknown, fallback: string) => cause instanceof Error && cause.message ? cause.message : fallback,
  waitReceipt: async (_client: unknown, requestId: string) => {
    const receipt = receipts.get(requestId);
    if (receipt instanceof Error) throw receipt;
    return receipt;
  },
}));

const BINDING: MulticaIssueBinding = {
  issueId: "issue-1", issueKey: "SPM-412", issueTitle: "对账差异导出增加金额列", multicaWorkspaceId: "mw",
  workspaceId: "local-1" as never, draftId: "draft-1", sessionId: "session-9", createdAt: "",
};

const REPOSITORY: GitRepositoryReadModel = {
  workspaceId: "local-1" as never, isRepository: true, branch: "feat/spm-412-export", headOid: "abc", detached: false, unborn: false,
  ahead: 2, behind: 0, stashCount: 0, changes: [{ path: "a.ts", status: "modified" } as never],
};

it("the checklist reads commit, push and merge request off what is known", () => {
  expect(deliverChecks({ repository: undefined, pullRequests: undefined })).toEqual({ committed: false, pushed: false, "merge-request": false });
  expect(deliverChecks({ repository: REPOSITORY, pullRequests: [] })).toEqual({ committed: false, pushed: false, "merge-request": false });
  expect(deliverChecks({ repository: { ...REPOSITORY, changes: [] }, pullRequests: [{ id: "pr" } as never] }))
    .toEqual({ committed: true, pushed: false, "merge-request": true });
  expect(deliverChecks({ repository: { ...REPOSITORY, changes: [], upstream: "origin/feat/x", ahead: 0 }, pullRequests: [] }))
    .toEqual({ committed: true, pushed: true, "merge-request": false });
});

it("turns a remote into a web address and names the forge's page for a new merge request", () => {
  expect(remoteWebUrl("http://code.example.invalid/a/b.git")).toBe("http://code.example.invalid/a/b");
  expect(remoteWebUrl("git@code.example.invalid:a/b.git")).toBe("https://code.example.invalid/a/b");
  expect(remoteWebUrl(undefined)).toBeUndefined();
  expect(newMergeRequestUrl("http://code.example.invalid/a/b", "feat/x")).toBe("http://code.example.invalid/a/b/-/merge_requests/new?merge_request[source_branch]=feat%2Fx");
  expect(newMergeRequestUrl("https://github.com/a/b/", "feat/x")).toBe("https://github.com/a/b/compare");
  expect(mergeRequestTitle({ identifier: "SPM-412", title: "标题" })).toBe("SPM-412: 标题");
});

it("the report is the comment when there is one, then the status with --no-start", () => {
  expect(deliverSteps("issue-1", { comment: "  ", status: "in_review" }))
    .toEqual([{ kind: "issue.status", issueId: "issue-1", status: "in_review", noStart: true }]);
  expect(deliverSteps("issue-1", { comment: " done ", status: "blocked" }).map(step => step.kind)).toEqual(["issue.comment.add", "issue.status"]);
});

/** A local Host whose repository is `repository` and whose issue has `pullRequests`. */
function fakeHost(repository: GitRepositoryReadModel, pullRequests: readonly unknown[]) {
  const commands: Array<{ name: string; input: unknown }> = [];
  let sequence = 0;
  let bindings: MulticaIssueBinding[] = [];
  const client = {
    async query(name: string) {
      if (name === "git.repository.get") return repository;
      if (name === "git.remotes.list") return { workspaceId: "local-1", remotes: [{ name: "origin", fetchUrl: "http://code.example.invalid/a/b.git", pushUrl: "" }] };
      if (name === "multica.issues.pullRequests.list") return { pullRequests };
      if (name === "multica.links.list") return { links: [], bindings: [...bindings] };
      throw new Error(`unexpected query ${name}`);
    },
    async command(name: string, input: unknown) {
      commands.push({ name, input });
      const requestId = `req-${++sequence}`;
      if (name === "multica.links.set") {
        const record = input as MulticaIssueBinding & { kind: "issue" };
        bindings = [record];
        receipts.set(requestId, { links: [], bindings });
      } else receipts.set(requestId, { operation: (input as { kind?: string }).kind, message: "ok" });
      return { requestId };
    },
  } as unknown as StudioClient;
  return { client, commands, bindings: () => bindings };
}

function mount(client: StudioClient, onClose: () => void) {
  return render(<I18nProvider forcedLanguage="zh"><DockProvider definitions={WORKBENCH_PANELS}>
    <MulticaDeliverDialog client={client} binding={BINDING} onClose={onClose} />
  </DockProvider></I18nProvider>);
}

let opened: string[] = [];
beforeEach(() => {
  receipts.clear();
  __resetMulticaLinksForTests();
  opened = [];
  vi.spyOn(window, "open").mockImplementation((url?: string | URL, target?: string) => { opened.push(`${String(url)} ${target}`); return null; });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it("shows what is missing with a way to do each thing from here", async () => {
  const host = fakeHost(REPOSITORY, []);
  multicaLinks().arm({ client: host.client, preview: false });
  mount(host.client, vi.fn());

  expect(await screen.findByRole("button", { name: "去提交" })).toBeTruthy();
  expect(screen.getByText(/1 处改动未提交/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "推送" })).toBeTruthy();
  expect(screen.getByText(/分支还没有推到远端/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "新建合并请求" }));
  expect(opened).toEqual(["http://code.example.invalid/a/b/-/merge_requests/new?merge_request[source_branch]=feat%2Fspm-412-export _blank"]);
  // Nothing went to Multica just by looking.
  expect(host.commands).toEqual([]);
});

it("delivering sends the comment, then the status, and marks the binding delivered", async () => {
  const host = fakeHost({ ...REPOSITORY, changes: [], upstream: "origin/feat/x", ahead: 0 }, [{ id: "pr-1" }]);
  multicaLinks().arm({ client: host.client, preview: false });
  const onClose = vi.fn();
  mount(host.client, onClose);
  await waitFor(() => expect(screen.queryByRole("button", { name: "去提交" })).toBeNull());

  fireEvent.change(await screen.findByRole("textbox", { name: "评论" }), { target: { value: "已加两列，单测通过。" } });
  fireEvent.click(screen.getByRole("button", { name: "提交到 Multica" }));

  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  expect(host.commands.map(command => `${command.name}:${(command.input as { kind?: string }).kind}`))
    .toEqual(["multica.execute:issue.comment.add", "multica.execute:issue.status", "multica.links.set:issue"]);
  expect(host.commands[0]!.input).toMatchObject({ issueId: "issue-1", body: "已加两列，单测通过。" });
  expect(host.commands[1]!.input).toMatchObject({ status: "in_review", noStart: true });
  expect(typeof host.bindings()[0]?.deliveredAt).toBe("string");
});

it("the conversation header offers the delivery once the binding knows the session, and waits while it is working", async () => {
  const host = fakeHost({ ...REPOSITORY, changes: [] }, []);
  multicaLinks().arm({ client: host.client, preview: false });
  // A claim whose draft has not been bound yet: the header has no conversation to point at.
  await multicaLinks().save({
    kind: "issue", issueId: "issue-1", issueKey: "SPM-412", issueTitle: "对账差异导出增加金额列",
    multicaWorkspaceId: "mw", workspaceId: "local-1" as never, draftId: "draft-1", createdAt: "",
  });
  const header = (running: boolean) => <I18nProvider forcedLanguage="zh"><MulticaDeliverButton sessionId="session-9" running={running} /></I18nProvider>;
  const view = render(header(false));
  await waitFor(() => expect(multicaLinks().getSnapshot().status).toBe("ready"));
  expect(screen.queryByRole("button", { name: /交付/ })).toBeNull();

  await multicaLinks().save({ kind: "issue", ...BINDING });
  expect(await screen.findByRole("button", { name: "交付 SPM-412 到 Multica" })).toHaveProperty("disabled", false);

  view.rerender(header(true));
  expect(screen.getByRole("button", { name: "交付 SPM-412 到 Multica" })).toHaveProperty("disabled", true);

  await multicaLinks().save({ kind: "issue", ...BINDING, deliveredAt: "2026-12-21T00:00:00.000Z" });
  await waitFor(() => expect(screen.queryByRole("button", { name: /交付/ })).toBeNull());
  view.unmount();
});
