import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MulticaComment, MulticaIssueSummary, MulticaOperation, MulticaRun, StudioClient } from "@omp-studio/client-contract";
import { buildInlineBrief, buildReferenceBrief, claimBlockReason, claimTitle, CLAIM_EXECUTOR, CLAIM_RECORD_MARKER, planClaimSteps, runClaim } from "./multicaClaim";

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
const COMMENT: MulticaComment = {
  id: "c-existing", parentId: null, authorId: "u-zs", authorType: "member", body: "账期字段沿用现有口径。",
  sourceTaskId: null, createdAt: "", updatedAt: "", replyCount: 0, type: "comment", resolved: false, resolvedAt: null, resolvedById: null, resolvedByType: null, reactions: [],
};

/** A Host whose issue is `state`. Every write updates it the way Multica would and answers with it. */
function fakeHost(state: MulticaIssueSummary, options: { failsOnceOn?: MulticaOperation["kind"]; reRead?: MulticaIssueSummary; comments?: readonly MulticaComment[] } = {}) {
  let issue = state;
  const comments: MulticaComment[] = [...(options.comments ?? [])];
  let failed = false;
  const reads: unknown[] = [];
  const writes: MulticaOperation[] = [];
  let sequence = 0;
  const apply = (operation: MulticaOperation) => {
    if (operation.kind === "issue.assign") issue = { ...issue, assigneeId: operation.assigneeId ?? null, assigneeType: operation.assigneeId === undefined ? null : "member" };
    else if (operation.kind === "issue.status") issue = { ...issue, status: operation.status };
    else if (operation.kind === "issue.metadata.set") issue = { ...issue, metadata: { ...issue.metadata, [operation.key]: operation.value } };
    else if (operation.kind === "issue.comment.add") {
      comments.push({
        id: `c-${comments.length + 1}`, parentId: operation.parentId ?? null, authorId: ME, authorType: "member", body: operation.body,
        sourceTaskId: null, createdAt: "", updatedAt: "", replyCount: 0, type: "comment", resolved: false, resolvedAt: null, resolvedById: null, resolvedByType: null, reactions: [],
      });
    }
  };
  const client = {
    async query(name: string, input: Record<string, unknown> = {}) {
      if (name === "multica.issues.comments.list") return { items: [...comments] };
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
  return { client, reads, writes, comments, current: () => issue };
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
  it("plans three state writes, the first two with --no-start, then the visible claim note", () => {
    const steps = planClaimSteps(ISSUE, ME);
    expect(steps.map(step => step.kind)).toEqual(["assign", "status", "executor", "record"]);
    expect(steps[0]!.operation).toMatchObject({ kind: "issue.assign", issueId: "issue-1", assigneeId: ME, noStart: true });
    expect(steps[1]!.operation).toMatchObject({ kind: "issue.status", status: "in_progress", noStart: true });
    expect(steps[2]!.operation).toMatchObject({ kind: "issue.metadata.set", key: "executor", value: CLAIM_EXECUTOR });
    expect(steps[3]!.operation).toMatchObject({ kind: "issue.comment.add", issueId: "issue-1" });
    const body = (steps[3]!.operation as Extract<MulticaOperation, { kind: "issue.comment.add" }>).body;
    expect(body).toContain("OMP Studio 认领");
    expect(body).toContain("executor=omp-studio");
    expect(body).toContain(CLAIM_RECORD_MARKER);
    expect(body).not.toContain("mention://");
  });

  it("records the claim in the operator's language with the linked project and member name", () => {
    const steps = planClaimSteps(ISSUE, ME, { record: { zh: false, memberName: "Ann", projectName: "Ops" } });
    const body = (steps[3]!.operation as Extract<MulticaOperation, { kind: "issue.comment.add" }>).body;
    expect(body).toContain("[OMP Studio claim]");
    expect(body).toContain("Ann");
    expect(body).toContain("Local project: Ops");
  });

  it("leaves out what the issue already shows", () => {
    const partly = { ...ISSUE, assigneeId: ME, assigneeType: "member", status: "in_progress" };
    expect(planClaimSteps(partly, ME).map(step => step.kind)).toEqual(["executor", "record"]);
    expect(planClaimSteps({ ...partly, metadata: { executor: CLAIM_EXECUTOR } }, ME).map(step => step.kind)).toEqual(["record"]);
  });

  it("skips the record when this member already left one", () => {
    const claimed = { ...ISSUE, assigneeId: ME, assigneeType: "member" as const, status: "in_progress", metadata: { executor: CLAIM_EXECUTOR } };
    const mine = { ...COMMENT, id: "c-me", authorId: ME, body: `【OMP Studio 认领】…\n\n${CLAIM_RECORD_MARKER}` };
    expect(planClaimSteps(claimed, ME, { comments: [mine] })).toEqual([]);
    // Another member's note or an unrelated comment does not count.
    expect(planClaimSteps(claimed, ME, { comments: [COMMENT, { ...mine, authorId: "u-other" }, { ...mine, body: "认领" }] }).map(step => step.kind)).toEqual(["record"]);
  });
});

describe("runClaim", () => {
  it("reads the issue again before the first write, then records the claim as a comment", async () => {
    const host = fakeHost(ISSUE);
    const outcome = await runClaim({ client: host.client, issue: ISSUE, me: ME, bound: false, project: PROJECT, readComments: async () => host.comments });
    expect(host.reads[0]).toEqual({ issueId: "issue-1", refresh: true });
    expect(outcome.ok).toBe(true);
    expect(kinds(host.writes)).toEqual(["issue.assign", "issue.status", "issue.metadata.set", "issue.comment.add"]);
    if (outcome.ok) expect(outcome.issue).toMatchObject({ assigneeId: ME, status: "in_progress", metadata: { executor: CLAIM_EXECUTOR } });
    expect(host.comments).toHaveLength(1);
    expect(host.comments[0]).toMatchObject({ authorId: ME });
    expect(host.comments[0]!.body).toContain(CLAIM_RECORD_MARKER);
    expect(host.comments[0]!.body).toContain("OMP Studio");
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
    const input = { client: host.client, issue: ISSUE, me: ME, bound: false, project: PROJECT, readComments: async () => host.comments };
    await expect(runClaim(input)).rejects.toThrow("The server is away");
    // The assignment before the failed step is finished and stays finished.
    expect(kinds(host.writes)).toEqual(["issue.assign", "issue.status"]);
    expect(host.current().assigneeId).toBe(ME);

    await runClaim(input);
    expect(kinds(host.writes.slice(2))).toEqual(["issue.status", "issue.metadata.set", "issue.comment.add"]);
  });

  it("a failed claim note is retried without repeating the state writes", async () => {
    const host = fakeHost(ISSUE, { failsOnceOn: "issue.comment.add" });
    const input = { client: host.client, issue: ISSUE, me: ME, bound: false, project: PROJECT, readComments: async () => host.comments };
    await expect(runClaim(input)).rejects.toThrow("The server is away");
    expect(kinds(host.writes)).toEqual(["issue.assign", "issue.status", "issue.metadata.set", "issue.comment.add"]);

    await runClaim(input);
    expect(kinds(host.writes.slice(4))).toEqual(["issue.comment.add"]);
    expect(host.comments).toHaveLength(1);
  });

  it("does not repeat the claim note when this member already left one", async () => {
    const claimed = { ...ISSUE, assigneeId: ME, assigneeType: "member" as const, status: "in_progress", metadata: { executor: CLAIM_EXECUTOR } };
    const existing: MulticaComment = { ...COMMENT, id: "c-mine", authorId: ME, body: `【OMP Studio 认领】…\n\n${CLAIM_RECORD_MARKER}` };
    const host = fakeHost(claimed, { comments: [existing] });
    const outcome = await runClaim({ client: host.client, issue: claimed, me: ME, bound: false, project: PROJECT, readComments: async () => host.comments });
    expect(outcome).toMatchObject({ ok: true });
    expect(host.writes).toEqual([]);
  });
});

describe("claim briefs", () => {
  const comments: readonly MulticaComment[] = [
    { id: "c1", parentId: null, authorId: "u-zs", authorType: "member", body: "账期字段沿用现有口径。Ping [@Agent One](mention://agent/a1)", sourceTaskId: null, createdAt: "", updatedAt: "", replyCount: 0, type: "comment", resolved: false, resolvedAt: null, resolvedById: null, resolvedByType: null, reactions: [] },
  ];
  const authorName = (id: string) => (id === "u-zs" ? "张三" : id);
  const base = { zh: true, authorName, issueUrl: "https://multica.example/ws/issues/issue-1", projectName: "结算", capturedAt: "2026-12-22T14:35:00.000Z" };

  it("direct reference points at the original through read-only CLI commands and copies no issue text", () => {
    const brief = buildReferenceBrief({ ...ISSUE, description: "新增「差额」列。", labels: [{ id: "l1", name: "性能" }], projectId: "mp-1" }, base);
    expect(brief.startsWith(`# ${claimTitle(ISSUE)}`)).toBe(true);
    expect(brief).toContain("issue-1");
    expect(brief).toContain("https://multica.example/ws/issues/issue-1");
    expect(brief).toContain("`multica issue get issue-1 --output json`");
    expect(brief).toContain("`multica issue comment list issue-1 --recent 50 --output json`");
    expect(brief).toContain("`multica attachment download <attachment-id>");
    expect(brief).toContain("`multica issue pull-requests issue-1 --output json`");
    expect(brief).toContain("`multica issue runs issue-1 --output json`");
    expect(brief).toContain("--project mp-1");
    expect(brief).not.toContain("新增「差额」列。");
    expect(brief).not.toContain("AGENTS.md");
    expect(brief).not.toContain("不要自行提交或推送");
    expect(brief).toContain("只执行只读命令");
  });

  it("respects section toggles, quotes a configured CLI path, and keeps the operator note separate", () => {
    const brief = buildReferenceBrief(ISSUE, {
      ...base, cliCommand: "/opt/multi ca/multica", note: "完成后用中文汇报",
      sections: { comments: false, attachments: false, prs: false, runs: false, relations: false, properties: false },
    });
    expect(brief).toContain("`\"/opt/multi ca/multica\" issue get issue-1 --output json`");
    expect(brief).not.toContain("issue comment list");
    expect(brief).not.toContain("attachment download");
    expect(brief).not.toContain("pull-requests");
    expect(brief).not.toContain("issue runs");
    expect(brief).not.toContain("properties` / `metadata");
    expect(brief).toContain("## 本地补充提示（非 Multica 原文）\n\n完成后用中文汇报");
    expect(brief.indexOf("本地补充提示")).toBeGreaterThan(brief.indexOf("以上为 Multica 引用指引"));
  });

  it("follows the operator's language", () => {
    const reference = buildReferenceBrief(ISSUE, { ...base, zh: false });
    expect(reference.split("\n")[0]).toBe(`# ${claimTitle(ISSUE)}`);
    expect(reference).toContain("## Read Multica (read-only)");
    const inline = buildInlineBrief(ISSUE, [], { ...base, zh: false });
    expect(inline).toContain("## Description");
    expect(inline).toContain("## Comments (roots and replies)");
  });

  it("inline includes replies under their root and lists explicit commands for the full source", () => {
    const reply: MulticaComment = {
      ...comments[0]!, id: "c2", parentId: "c1", authorId: "a1", authorType: "agent",
      body: "回复：先补空条件测试。Ping [@Agent One](mention://agent/a1)",
    };
    const brief = buildInlineBrief({ ...ISSUE, description: "新增「差额」列。" }, [comments[0]!, reply], base);
    expect(brief).toContain("### 张三\n\n账期字段沿用现有口径。Ping @Agent One");
    expect(brief).toContain("> **回复 · a1（Agent）**\n> 回复：先补空条件测试。Ping @Agent One");
    expect(brief.indexOf("账期字段沿用现有口径")).toBeLessThan(brief.indexOf("回复：先补空条件测试"));
    expect(brief).toContain("`multica issue comment list issue-1 --recent 100 --output json`");
    expect(brief).toContain("`multica issue get issue-1 --output json`");
    expect(brief).toContain("`multica attachment download <attachment-id>");
    expect(brief).not.toContain("mention://");
    expect(brief).not.toContain("AGENTS.md");
    expect(brief).not.toContain("不要自行提交或推送");
  });

  it("inline fallback marks truncation explicitly and adds no fixed requirements", () => {
    const long = "甲".repeat(1_600);
    const brief = buildInlineBrief({ ...ISSUE, description: "新增「差额」列。" }, [{ ...comments[0]!, body: long }], base);
    expect(brief).toContain("新增「差额」列。");
    expect(brief).toContain("### 张三");
    expect(brief).toContain("（已截断，完整原文：https://multica.example/ws/issues/issue-1）");
    expect(brief).toContain("附件、关联 PR、历史运行、父子工单与自定义字段请用「直接引用 Multica」或下方只读命令获取");
    expect(brief).not.toContain("AGENTS.md");
    expect(brief).not.toContain("不要自行提交或推送");
    expect(brief).not.toContain("mention://");
  });
});
