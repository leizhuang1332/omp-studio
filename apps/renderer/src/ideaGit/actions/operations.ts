import type { GitOperation, GitRepositoryReadModel } from "@omp-studio/client-contract";
import type { IdeaGitRefs } from "../../../../desktop/src/idea-git-shared";

export type ActionValues = Readonly<Record<string, string | boolean>>;

export type FieldSpec =
  | { readonly name: string; readonly label: string; readonly type: "text"; readonly value?: string; readonly required?: boolean }
  | { readonly name: string; readonly label: string; readonly type: "checkbox"; readonly value?: boolean }
  | { readonly name: string; readonly label: string; readonly type: "select"; readonly options: readonly (readonly [value: string, label: string])[]; readonly value: string };

/** 发起操作时仓库的样子。 */
export interface ActionContext {
  /** 当前分支；分离 HEAD 时是 undefined。 */
  readonly currentBranch: string | undefined;
  readonly headOid: string | undefined;
  /** 工作区的版本号。带它的破坏性操作在上游发现仓库变了的时候会被拒绝。 */
  readonly revision: string | undefined;
  /** 进行中的操作。 */
  readonly inProgress: "merge" | "rebase" | "cherry-pick" | "revert" | undefined;
  /** 远程分支现在指向的提交，按 `origin/main` 这样的名字查。强推拿它当「我以为的远程」。 */
  readonly remoteOids: Readonly<Record<string, string>>;
}

export interface ActionSpec {
  /** 也是词典里 `forkExt.ideaGit.actions` 下的一项。 */
  readonly id: string;
  /** 破坏性操作：对话框里要先勾选确认才给按。 */
  readonly danger: boolean;
  readonly fields: readonly FieldSpec[];
  /** 按不同目标给不同的初始值。 */
  readonly defaults?: (target: string) => ActionValues;
  /** `target` 是操作针对的分支、标签或提交。必填项没填返回 undefined；仓库的状态不够时抛 `ActionBlocked`。 */
  readonly build: (values: ActionValues, target: string, context: ActionContext) => GitOperation | undefined;
}

/** 操作做不了。`reason` 是词典 `forkExt.ideaGit` 里说明原因的那一项。 */
export class ActionBlocked extends Error {
  constructor(readonly reason: "noRevision" | "noRemoteOid") {
    super(reason);
  }
}

const text = (name: string, required = false): FieldSpec => ({ name, label: name, type: "text", required });
const check = (name: string, value = false): FieldSpec => ({ name, label: name, type: "checkbox", value });
const choose = (name: string, options: readonly (readonly [string, string])[], value: string): FieldSpec => ({ name, label: name, type: "select", options, value });

const read = (values: ActionValues, name: string): string => (typeof values[name] === "string" ? String(values[name]).trim() : "");
const on = (values: ActionValues, name: string): boolean => values[name] === true;
/** 空串、false 或 undefined 都表示「不指定」，不带这个字段。 */
const given = (key: string, value: string | boolean | undefined): Record<string, string | boolean> => (value === "" || value === undefined || value === false ? {} : { [key]: value });

/** 取远程分支对应的本地名字：`origin/main` → `main`。 */
export function localNameOf(remoteBranch: string): string {
  return remoteBranch.slice(remoteBranch.indexOf("/") + 1);
}

/**
 * 十组写操作，全部是上游写入口（actions/gitExecute.ts）支持的操作。暂存、取消暂存、丢弃、提交在 changes/ChangesPane.tsx 里。
 * `continue` 和 `abort` 针对 `context.inProgress` 那个进行中的操作。
 */
const definitions = {
  branchCreate: {
    id: "branchCreate", danger: false, fields: [text("name", true), text("startPoint"), check("checkout", true)],
    build: (values, target, context) => {
      const name = read(values, "name");
      // 起点：先看输入框，再看是从哪个分支点出来的，都没有就是 HEAD（不带这个字段）。
      return name === "" ? undefined : { kind: "branch.create", name, ...given("startPoint", read(values, "startPoint") || target || context.headOid), checkout: on(values, "checkout") };
    },
  },
  branchSwitch: { id: "branchSwitch", danger: false, fields: [], build: (_values, target) => ({ kind: "branch.switch", name: target }) },
  branchRename: {
    id: "branchRename", danger: false, fields: [text("newName", true)],
    build: (values, target) => {
      const newName = read(values, "newName");
      return newName === "" ? undefined : { kind: "branch.rename", oldName: target, newName };
    },
  },
  branchDelete: {
    id: "branchDelete", danger: true, fields: [check("force")],
    // 强制删除必须带上版本号：上游靠它确认你看过的就是现在的仓库。
    build: (values, target, context) => {
      const force = on(values, "force");
      if (force && context.revision === undefined) throw new ActionBlocked("noRevision");
      return { kind: "branch.delete", name: target, force, ...given("expectedRevision", context.revision ?? "") };
    },
  },
  branchCheckoutRemote: {
    id: "branchCheckoutRemote", danger: false, fields: [text("name", true)],
    defaults: target => ({ name: localNameOf(target) }),
    build: (values, target) => {
      const name = read(values, "name");
      return name === "" ? undefined : { kind: "branch.create", name, startPoint: target, checkout: true };
    },
  },
  tagCreate: {
    id: "tagCreate", danger: false, fields: [text("name", true), text("target"), text("message")],
    build: (values, target, context) => {
      const name = read(values, "name");
      return name === "" ? undefined : { kind: "tag.create", name, ...given("target", (read(values, "target") || target || context.headOid) ?? ""), ...given("message", read(values, "message")) };
    },
  },
  tagDelete: { id: "tagDelete", danger: true, fields: [], build: (_values, target) => ({ kind: "tag.delete", name: target }) },
  remoteAdd: {
    id: "remoteAdd", danger: false, fields: [text("remote", true), text("url", true)],
    build: values => {
      const name = read(values, "remote");
      const url = read(values, "url");
      return name === "" || url === "" ? undefined : { kind: "remote.add", name, url };
    },
  },
  remoteSetUrl: {
    id: "remoteSetUrl", danger: false, fields: [text("remote", true), text("url", true), check("pushHere")],
    defaults: target => ({ remote: target }),
    build: values => {
      const name = read(values, "remote");
      const url = read(values, "url");
      return name === "" || url === "" ? undefined : { kind: "remote.setUrl", name, url, ...given("push", on(values, "pushHere")) };
    },
  },
  remoteRemove: { id: "remoteRemove", danger: true, fields: [text("remote", true)], defaults: target => ({ remote: target }), build: values => (read(values, "remote") === "" ? undefined : { kind: "remote.remove", name: read(values, "remote") }) },
  fetch: {
    id: "fetch", danger: false, fields: [text("remote"), check("prune", true)],
    build: values => ({ kind: "fetch", ...given("remote", read(values, "remote")), ...given("prune", on(values, "prune")) }),
  },
  pull: {
    id: "pull", danger: false, fields: [choose("strategy", [["ff-only", "ffOnly"], ["rebase", "rebase"], ["merge", "merge"]], "ff-only"), text("remote"), text("branch")],
    build: values => {
      const strategy = read(values, "strategy");
      if (strategy !== "ff-only" && strategy !== "rebase" && strategy !== "merge") return undefined;
      return { kind: "pull", strategy, ...given("remote", read(values, "remote")), ...given("branch", read(values, "branch")) };
    },
  },
  push: {
    id: "push", danger: false, fields: [text("remote"), text("branch"), check("setUpstream"), check("forceWithLease")],
    build: (values, _target, context) => {
      const remote = read(values, "remote");
      const branch = read(values, "branch");
      // 强推要指明远程和分支，并且带上我在分支树里看到的那个远程提交：远程已经不是它，上游就拒绝。
      const expectedRemoteOid = on(values, "forceWithLease") && remote !== "" && branch !== "" ? context.remoteOids[`${remote}/${branch}`] : undefined;
      if (on(values, "forceWithLease") && expectedRemoteOid === undefined) throw new ActionBlocked("noRemoteOid");
      return {
        kind: "push",
        ...given("remote", remote),
        ...given("branch", branch),
        ...given("setUpstream", on(values, "setUpstream")),
        ...(expectedRemoteOid === undefined ? {} : { forceWithLease: true, expectedRemoteOid }),
      };
    },
  },
  stashPush: {
    id: "stashPush", danger: false, fields: [text("message"), check("includeUntracked")],
    build: values => ({ kind: "stash.push", ...given("message", read(values, "message")), ...given("includeUntracked", on(values, "includeUntracked")) }),
  },
  stashApply: { id: "stashApply", danger: false, fields: [check("pop")], build: values => ({ kind: "stash.apply", ...given("pop", on(values, "pop")) }) },
  stashDrop: {
    id: "stashDrop", danger: true, fields: [],
    build: (_values, _target, context) => {
      if (context.revision === undefined) throw new ActionBlocked("noRevision");
      return { kind: "stash.drop", stash: "stash@{0}", expectedRevision: context.revision };
    },
  },
  merge: { id: "merge", danger: false, fields: [check("noFastForward")], build: (values, target) => (target === "" ? undefined : { kind: "merge", ref: target, ...given("noFastForward", on(values, "noFastForward")) }) },
  rebase: { id: "rebase", danger: false, fields: [], build: (_values, target) => (target === "" ? undefined : { kind: "rebase", ref: target }) },
  cherryPick: { id: "cherryPick", danger: false, fields: [], build: (_values, target) => (target === "" ? undefined : { kind: "cherry-pick", ref: target }) },
  revert: { id: "revert", danger: false, fields: [], build: (_values, target) => (target === "" ? undefined : { kind: "revert", ref: target }) },
  checkout: { id: "checkout", danger: false, fields: [], build: (_values, target) => (target === "" ? undefined : { kind: "checkout", ref: target }) },
  reset: {
    id: "reset", danger: true, fields: [choose("mode", [["soft", "soft"], ["mixed", "mixed"], ["hard", "hard"]], "mixed")],
    build: (values, target, context) => {
      const mode = read(values, "mode");
      if ((mode !== "soft" && mode !== "mixed" && mode !== "hard") || target === "") return undefined;
      if (context.revision === undefined) throw new ActionBlocked("noRevision");
      return { kind: "reset", mode, ref: target, expectedRevision: context.revision };
    },
  },
  continueOp: { id: "continueOp", danger: false, fields: [], build: (_values, _target, context) => (context.inProgress === undefined ? undefined : { kind: "continue", operation: context.inProgress }) },
  abortOp: { id: "abortOp", danger: true, fields: [], build: (_values, _target, context) => (context.inProgress === undefined ? undefined : { kind: "abort", operation: context.inProgress }) },
} satisfies Record<string, ActionSpec>;

export type ActionId = keyof typeof definitions;

/** 每一项的定义都是同一个形状（`ActionSpec`），调用的时候不用区分是哪一项。 */
export const ACTIONS: Record<ActionId, ActionSpec> = definitions;

/**
 * 一项操作可能落在一个单元上（adrs/007：合成的分支节点先选目标仓库）。
 * `current`：它的 HEAD 正是在这个分支上，对话框里默认勾它。`oid`：目标是提交号，而同一个引用在这个单元里指向另一个提交时带上。
 */
export interface ActionTarget {
  readonly unit: string;
  readonly current?: boolean | undefined;
  readonly oid?: string | undefined;
}

/** 操作的候选仓库。切换、检出、暂存、贮藏落在它的操作目标 worktree 上：`root`，或者对话框里从 `worktrees` 里选中的那一个。 */
export interface ActionRepository {
  readonly key: string;
  /** 默认的操作目标：单元自己的 `root`。 */
  readonly root: string;
  readonly label: string;
  /** 默认勾它；都没有就勾第一个。 */
  readonly preferred: boolean;
  /** 目标是提交号而这个仓库里它是另一个提交：这个仓库自己的提交号。 */
  readonly target?: string | undefined;
  /** 这个单元里能写的 worktree（adrs/008），第一个就是 `root`。多于一个时对话框里选操作落在哪一个。 */
  readonly worktrees?: readonly string[] | undefined;
}

export interface ActionRequest {
  readonly spec: ActionSpec;
  readonly target: string;
  /** 这项操作可能落在哪些仓库，按顺序逐个执行；只有一个时对话框里不出现选择。 */
  readonly repositories: readonly ActionRepository[];
  /** 打开对话框时输入框里先填好的值，盖过 `defaults`（比如从一个分支上推送时，它的远程和分支）。 */
  readonly values?: ActionValues | undefined;
}

/** 一个仓库上一轮的结果：成功了，或者失败的原因。 */
export interface ActionResult {
  readonly key: string;
  readonly label: string;
  readonly succeeded: boolean;
  /** 只有失败时有值。 */
  readonly message: string | undefined;
}

/** 发起操作时某个仓库的样子：分支和远程提交从单元的引用算，版本号和进行中的操作来自上游的仓库读模型。 */
export function actionContext(refs: IdeaGitRefs | undefined, workTree: GitRepositoryReadModel | undefined): ActionContext {
  return {
    currentBranch: refs?.head.branch,
    headOid: refs?.head.oid,
    // 强推时拿它核对远程：每个远程分支现在指向的提交。
    remoteOids: Object.fromEntries((refs?.remote ?? []).map(branch => [branch.name, branch.oid])),
    revision: workTree?.revision,
    inProgress: workTree?.operation,
  };
}
