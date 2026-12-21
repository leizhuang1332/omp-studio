import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MulticaComment, MulticaIssueSummary, MulticaOperation, MulticaRun, StudioClient } from "@omp-studio/client-contract";
import { buildTaskBrief, claimBlockReason, claimTitle, CLAIM_EXECUTOR, planClaimSteps, runClaim } from "./multicaClaim";

const receipts = new Map<string, unknown>();
vi.mock("../hostError", async () => ({
  hostErrorMessage: (cause: unknown, fallback: string) => cause instanceof Error && cause.message ? cause.message : fallback,
  waitReceipt: async (_client: unknown, requestId: string) => {
    const receipt = receipts.get(requestId);
    if (receipt instanceof Error) throw receipt;
    return receipt;
  },
}));

const ISSUE: MulticaIssueSummary = {
  id: "issue-1", identifier: "SPM-412", number: 412, title: "对账差异导出增加金额列", status: "todo", priority: "none",
  description: null, projectId: "mp-1", assigneeId: null, assigneeType: null, parentIssueId: null,
  createdAt: "", updatedAt: "", startDate: null, dueDate: null, labels: [], metadata: {},
  creatorId: null, creatorType: null, ownerId: null, position: 0, workspaceId: "mw",
};
const ME = "u-me";
const PROJECT = { unavailable: false };

/** A Host whose issue is `state`. Every write updates it the way Multica would and answers with it. */
function fakeHost(state: MulticaIssueSummary, options: { failsOnceOn?: MulticaOperation["kind"]; reRead?: MulticaIssueSummary } = {}) {
  let issue = state;
  let failed = false;
  const reads: unknown[] = [];
  const writes: MulticaOperation[] = [];
  let sequence = 0;
  const apply = (operation: MulticaOperation) => {
    if (operation.kind === "issue.assign") issue = { ...issue, assigneeId: operation.assigneeId ?? null, assigneeType: operation.assigneeId === undefined ? null : "member" };
    else if (operation.kind === "issue.status") issue = { ...issue, status: operation.status };
    else if (operation.kind === "issue.metadata.set") issue = { ...issue, metadata: { ...issue.metadata, [operation.key]: operation.value } };
  };
  const client = {
    async query(name: string, input: Record<string, unknown> = {}) {
      if (name !== "multica.issues.get") throw new Error(`unexpected query ${name}`);
      reads.push(input);
      if (options.reRead !== undefined && reads.length === 1) return { issue: options.reRead };
      return { issue };
    },
    async command(name: string, input: unknown) {
      if (name !== "multica.execute") throw new Error(`unexpected command ${name}`);
      const operation = input as MulticaOperation;
      writes.push(operation);
      const requestId = `req-${++sequence}`;
      if (operation.kind === options.failsOnceOn && !failed) { failed = true; receipts.set(requestId, new Error("The server is away")); }
      else { apply(operation); receipts.set(requestId, { operation: operation.kind, message: "ok", issue }); }
      return { requestId };
    },
  } as unknown as StudioClient;
  return { client, reads, writes, current: () => issue };
}

const kinds = (writes: readonly MulticaOperation[]) => writes.map(write => write.kind);

beforeEach(() => receipts.clear());

describe("claimBlockReason", () => {
  const base = { issue: ISSUE, me: ME, bound: false, project: PROJECT };

  it("lets an unassigned issue in backlog or todo through, and one already assigned to me", () => {
    expect(claimBlockReason(base)).toBeUndefined();
    expect(claimBlockReason({ ...base, issue: { ...ISSUE, status: "backlog" } })).toBeUndefined();
    expect(claimBlockReason({ ...base, issue: { ...ISSUE, assigneeId: ME, assigneeType: "member" } })).toBeUndefined();
    // Started under my name and left unfinished: a failed write or an unbind must not lock it.
    expect(claimBlockReason({ ...base, issue: { ...ISSUE, assigneeId: ME, assigneeType: "member", status: "in_progress" } })).toBeUndefined();
  });

  it("names one reason for everything that is not claimable here", () => {
    expect(claimBlockReason({ ...base, project: undefined })).toBe("unlinked");
    expect(claimBlockReason({ ...base, project: { unavailable: true } })).toBe("unavailable");
    expect(claimBlockReason({ ...base, bound: true })).toBe("bound");
    expect(claimBlockReason({ ...base, issue: { ...ISSUE, assigneeId: "a-1", assigneeType: "agent" } })).toBe("assigned-to-agent");
    expect(claimBlockReason({ ...base, issue: { ...ISSUE, assigneeId: "s-1", assigneeType: "squad" } })).toBe("assigned-to-agent");
    expect(claimBlockReason({ ...base, issue: { ...ISSUE, assigneeId: "u-other", assigneeType: "member" } })).toBe("assigned-to-other");
    expect(claimBlockReason({ ...base, issue: { ...ISSUE, status: "in_review" } })).toBe("status");
    expect(claimBlockReason({ ...base, issue: { ...ISSUE, status: "in_progress" } })).toBe("status");
    expect(claimBlockReason({ ...base, me: undefined })).toBe("no-user");
  });

  it("keeps a claim off while an agent run is executing, whoever the issue is assigned to", () => {
    const mine = { ...ISSUE, assigneeId: ME, assigneeType: "member", status: "in_progress" };
    expect(claimBlockReason({ ...base, issue: mine })).toBeUndefined();
    expect(claimBlockReason({ ...base, issue: mine, agentRunning: true })).toBe("agent-running");
    // Assigned to an agent, the assignment itself names the reason; the bar adds that it is running.
    expect(claimBlockReason({ ...base, issue: { ...ISSUE, assigneeId: "a-1", assigneeType: "agent" }, agentRunning: true })).toBe("assigned-to-agent");
  });
});

describe("planClaimSteps", () => {
  it("plans all three writes, the first two with --no-start", () => {
    const steps = planClaimSteps(ISSUE, ME);
    expect(steps.map(step => step.kind)).toEqual(["assign", "status", "executor"]);
    expect(steps[0]!.operation).toMatchObject({ kind: "issue.assign", issueId: "issue-1", assigneeId: ME, noStart: true });
    expect(steps[1]!.operation).toMatchObject({ kind: "issue.status", status: "in_progress", noStart: true });
    expect(steps[2]!.operation).toMatchObject({ kind: "issue.metadata.set", key: "executor", value: CLAIM_EXECUTOR });
  });

  it("leaves out what the issue already shows", () => {
    const partly = { ...ISSUE, assigneeId: ME, assigneeType: "member", status: "in_progress" };
    expect(planClaimSteps(partly, ME).map(step => step.kind)).toEqual(["executor"]);
    expect(planClaimSteps({ ...partly, metadata: { executor: CLAIM_EXECUTOR } }, ME)).toEqual([]);
  });
});

describe("runClaim", () => {
  it("reads the issue again before the first write", async () => {
    const host = fakeHost(ISSUE);
    const outcome = await runClaim({ client: host.client, issue: ISSUE, me: ME, bound: false, project: PROJECT });
    expect(host.reads[0]).toEqual({ issueId: "issue-1", refresh: true });
    expect(outcome.ok).toBe(true);
    expect(kinds(host.writes)).toEqual(["issue.assign", "issue.status", "issue.metadata.set"]);
    if (outcome.ok) expect(outcome.issue).toMatchObject({ assigneeId: ME, status: "in_progress", metadata: { executor: CLAIM_EXECUTOR } });
  });

  it("writes nothing when the second read shows someone else got there first", async () => {
    const host = fakeHost(ISSUE, { reRead: { ...ISSUE, assigneeId: "u-other", assigneeType: "member", status: "in_progress" } });
    const outcome = await runClaim({ client: host.client, issue: ISSUE, me: ME, bound: false, project: PROJECT });
    expect(outcome).toMatchObject({ ok: false, reason: "assigned-to-other" });
    expect(host.writes).toEqual([]);
  });

  it("writes nothing when a run started since the panel last read", async () => {
    const host = fakeHost(ISSUE);
    const running: MulticaRun = {
      id: "run-1", issueId: "issue-1", agentId: "a-1", status: "running", createdAt: "", dispatchedAt: null, startedAt: "", completedAt: null, error: null,
      attempt: 1, maxAttempts: 2, kind: "direct", executionMode: "normal", priority: 0, initiatorName: null, triggerCommentId: null, triggerSummary: null,
      runtimeId: null, relativeWorkDir: null, canSupplement: false, startClaimSupported: true, prepareLeaseSupported: true, workspaceId: "mw",
    };
    const outcome = await runClaim({ client: host.client, issue: ISSUE, me: ME, bound: false, project: PROJECT, readRuns: async () => [running] });
    expect(outcome).toMatchObject({ ok: false, reason: "agent-running" });
    expect(host.writes).toEqual([]);
  });

  it("after a failed step, a retry runs only what the issue still lacks", async () => {
    const host = fakeHost(ISSUE, { failsOnceOn: "issue.status" });
    const input = { client: host.client, issue: ISSUE, me: ME, bound: false, project: PROJECT };
    await expect(runClaim(input)).rejects.toThrow("The server is away");
    // The assignment before the failed step is finished and stays finished.
    expect(kinds(host.writes)).toEqual(["issue.assign", "issue.status"]);
    expect(host.current().assigneeId).toBe(ME);

    await runClaim(input);
    expect(kinds(host.writes.slice(2))).toEqual(["issue.status", "issue.metadata.set"]);
  });
});

describe("buildTaskBrief", () => {
  const comments: readonly MulticaComment[] = [
    { id: "c1", parentId: null, authorId: "u-zs", authorType: "member", body: "账期字段沿用现有口径。Ping [@Agent One](mention://agent/a1)", sourceTaskId: null, createdAt: "", updatedAt: "", replyCount: 0, type: "comment", resolved: false, resolvedAt: null, resolvedById: null, resolvedByType: null, reactions: [] },
  ];
  const authorName = (id: string) => (id === "u-zs" ? "张三" : id);

  it("carries the issue and its comments as text, says what that text is, and ends with the requirements", () => {
    const brief = buildTaskBrief({ ...ISSUE, description: "新增「差额」列。" }, comments, { zh: true, authorName });
    expect(brief.startsWith(`任务: ${claimTitle(ISSUE)}`)).toBe(true);
    expect(brief).toContain("新增「差额」列。");
    expect(brief).toContain("- 张三: 账期字段沿用现有口径。Ping @Agent One");
    // A mention never survives as a link: the brief is text to read, not something that enqueues an agent.
    expect(brief).not.toContain("mention://");
    expect(brief.indexOf("只是需求描述")).toBeLessThan(brief.indexOf("新增「差额」列。"));
    const lines = brief.split("\n");
    expect(lines.slice(-3).every(line => line.startsWith("- "))).toBe(true);
    expect(lines.at(-1)).toContain("不要自行提交或推送");
  });

  it("follows the operator's language", () => {
    expect(buildTaskBrief(ISSUE, [], { zh: false, authorName }).split("\n")[0]).toBe(`Task: ${claimTitle(ISSUE)}`);
  });
});
