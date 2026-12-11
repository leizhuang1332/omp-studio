import { expect, it } from "vitest";

import { ACTIONS, ActionBlocked, localNameOf } from "./operations";

/** 发起操作时仓库的样子。 */
const context = { currentBranch: "main", headOid: "c1", revision: "rev1", inProgress: undefined, remoteOids: { "origin/main": "r1" } } as const;
/** 跑一下，返回它被什么原因挡住了；没被挡住就返回「not blocked」。 */
const blockedReason = (run: () => unknown): string => {
  try {
    run();
  } catch (error) {
    return error instanceof ActionBlocked ? error.reason : `something else: ${String(error)}`;
  }
  return "not blocked";
};

it("creates a branch from the field, then from the branch that was clicked, then from HEAD", () => {
  const create = (values: Record<string, string | boolean>, target = "", headOid: string | undefined = "c1") =>
    ACTIONS.branchCreate.build(values, target, { ...context, headOid });
  expect(create({ name: "zoom" }, "feat/base")).toEqual({ kind: "branch.create", name: "zoom", startPoint: "feat/base", checkout: false });
  expect(create({ name: " zoom ", startPoint: "v1", checkout: true }, "feat/base")).toEqual({ kind: "branch.create", name: "zoom", startPoint: "v1", checkout: true });
  // 连 HEAD 都不知道时不带起点，由上游按 HEAD 建。
  expect(ACTIONS.branchCreate.build({ name: "zoom" }, "", { ...context, headOid: undefined })).toEqual({ kind: "branch.create", name: "zoom", checkout: false });
  expect(create({ name: "   " })).toBeUndefined();
});

it("force-deletes a branch only when the working tree revision is known", () => {
  const remove = (force: boolean, revision: string | undefined) => ACTIONS.branchDelete.build({ force }, "feat/zoom", { ...context, revision });
  // 版本号知道就带上：仓库和看到的不一样时上游会拒绝。
  expect(remove(false, "rev1")).toEqual({ kind: "branch.delete", name: "feat/zoom", force: false, expectedRevision: "rev1" });
  expect(remove(true, "rev1")).toEqual({ kind: "branch.delete", name: "feat/zoom", force: true, expectedRevision: "rev1" });
  expect(remove(false, undefined)).toEqual({ kind: "branch.delete", name: "feat/zoom", force: false });
  expect(blockedReason(() => remove(true, undefined))).toBe("noRevision");
});

it("checks a remote branch out as a local branch named after the part behind the remote", () => {
  expect(ACTIONS.branchCheckoutRemote.defaults?.("origin/feat/zoom")).toEqual({ name: "feat/zoom" });
  expect(ACTIONS.branchCheckoutRemote.build({ name: "zoom" }, "origin/feat/zoom", context)).toEqual({ kind: "branch.create", name: "zoom", startPoint: "origin/feat/zoom", checkout: true });
  expect(localNameOf("main")).toBe("main");
});

it("leaves optional fields out when they are empty or off", () => {
  expect(ACTIONS.fetch.build({}, "", context)).toEqual({ kind: "fetch" });
  expect(ACTIONS.fetch.build({ remote: "origin", prune: true }, "", context)).toEqual({ kind: "fetch", remote: "origin", prune: true });
  expect(ACTIONS.push.build({ setUpstream: false, forceWithLease: false, branch: "main" }, "", context)).toEqual({ kind: "push", branch: "main" });
  expect(ACTIONS.stashPush.build({ message: "", includeUntracked: true }, "", context)).toEqual({ kind: "stash.push", includeUntracked: true });
  expect(ACTIONS.remoteSetUrl.build({ remote: "origin", url: "git@host:app.git", pushHere: true }, "", context)).toEqual({ kind: "remote.setUrl", name: "origin", url: "git@host:app.git", push: true });
  expect(ACTIONS.remoteAdd.build({ remote: "origin", url: "" }, "", context)).toBeUndefined();
});

it("force-pushes with the remote commit that was seen in the branch tree, and only when it is known", () => {
  const push = (values: Record<string, string | boolean>) => ACTIONS.push.build(values, "", context);
  expect(push({ remote: "origin", branch: "main", forceWithLease: true })).toEqual({ kind: "push", remote: "origin", branch: "main", forceWithLease: true, expectedRemoteOid: "r1" });
  // 没指明远程和分支，或者没看到过那个远程分支：做不了，原因说清楚。
  expect(blockedReason(() => push({ forceWithLease: true }))).toBe("noRemoteOid");
  expect(blockedReason(() => push({ remote: "origin", branch: "feat/never-fetched", forceWithLease: true }))).toBe("noRemoteOid");
});

it("refuses the operations that need the working tree revision or an operation in progress when there is none", () => {
  const blind = { ...context, revision: undefined };
  expect(blockedReason(() => ACTIONS.reset.build({ mode: "hard" }, "c9", blind))).toBe("noRevision");
  expect(ACTIONS.reset.build({ mode: "hard" }, "c9", context)).toEqual({ kind: "reset", mode: "hard", ref: "c9", expectedRevision: "rev1" });
  expect(ACTIONS.reset.build({ mode: "nonsense" }, "c9", context)).toBeUndefined();
  expect(blockedReason(() => ACTIONS.stashDrop.build({}, "", blind))).toBe("noRevision");
  expect(ACTIONS.stashDrop.build({}, "", context)).toEqual({ kind: "stash.drop", stash: "stash@{0}", expectedRevision: "rev1" });
  expect(ACTIONS.continueOp.build({}, "", context)).toBeUndefined();
  expect(ACTIONS.abortOp.build({}, "", { ...context, inProgress: "rebase" })).toEqual({ kind: "abort", operation: "rebase" });
});

it("does nothing instead of aiming a merge, a rebase or a new tag at nothing", () => {
  expect(ACTIONS.merge.build({ noFastForward: true }, "", context)).toBeUndefined();
  expect(ACTIONS.merge.build({ noFastForward: true }, "feat", context)).toEqual({ kind: "merge", ref: "feat", noFastForward: true });
  expect(ACTIONS.rebase.build({}, "", context)).toBeUndefined();
  expect(ACTIONS.revert.build({}, "c9", context)).toEqual({ kind: "revert", ref: "c9" });
  // 新标签：先看输入框里的提交，再看是从哪个提交点出来的，最后是 HEAD。
  expect(ACTIONS.tagCreate.build({ name: "v2", message: "note" }, "", context)).toEqual({ kind: "tag.create", name: "v2", target: "c1", message: "note" });
  expect(ACTIONS.tagCreate.build({ name: "v2", target: "c9" }, "c8", { ...context, headOid: undefined })).toEqual({ kind: "tag.create", name: "v2", target: "c9" });
  expect(ACTIONS.tagCreate.build({ name: "" }, "c8", context)).toBeUndefined();
});

it("asks for confirmation exactly for the operations that lose work", () => {
  const dangerous = Object.entries(ACTIONS).filter(([, spec]) => spec.danger).map(([id]) => id).sort();
  expect(dangerous).toEqual(["abortOp", "branchDelete", "remoteRemove", "reset", "stashDrop", "tagDelete"]);
});
