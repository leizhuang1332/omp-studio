import type {
  MulticaComment,
  MulticaIssueBinding,
  MulticaIssueSummary,
  MulticaOperation,
} from "@omp-studio/client-contract";

/**
 * Delivering a claimed issue: the AI-written delivery content goes back to
 * Multica as one comment, plus a status and machine-readable metadata. The
 * writes are planned in order so a retry after a failure skips what is done.
 */

export const DELIVER_STATUSES = ["in_review", "blocked", "in_progress"] as const;
export type DeliverStatus = (typeof DELIVER_STATUSES)[number];

export function deliveryStatusLabel(status: string, zh: boolean): string {
  switch (status) {
    case "in_review": return zh ? "待评审" : "In review";
    case "blocked": return zh ? "阻塞" : "Blocked";
    case "in_progress": return zh ? "进行中" : "In progress";
    case "done": return zh ? "已完成" : "Done";
    case "todo": return zh ? "待办" : "Todo";
    case "backlog": return zh ? "Backlog" : "Backlog";
    case "cancelled": return zh ? "已取消" : "Cancelled";
    default: return status;
  }
}

export interface DeliverDraft {
  /** Markdown body: what changed, how it was verified, what remains. Editable after AI generation. */
  readonly content: string;
  readonly status: DeliverStatus;
  readonly blockReason: string;
}

export const deliveryMarker = (no: number): string => `[omp-studio-deliver #${no}]`;

/** A binding can be delivered once; the delivered record stays on the issue. */
export function isDeliveredBinding(binding: Pick<MulticaIssueBinding, "deliveredAt" | "deliveries">): boolean {
  return binding.deliveredAt !== undefined || (binding.deliveries?.length ?? 0) > 0;
}

/** The next delivery number for this binding. Local history is the source of truth for the conversation. */
export function nextDeliveryNo(binding: Pick<MulticaIssueBinding, "deliveries">): number {
  return (binding.deliveries?.length ?? 0) + 1;
}

/** Whether this member already left the delivery comment carrying `[omp-studio-deliver #N]`. */
export function hasDeliveryComment(comments: readonly MulticaComment[], authorId: string | undefined, no: number): boolean {
  const marker = deliveryMarker(no);
  return comments.some(comment => (authorId === undefined || comment.authorId === authorId) && comment.body.includes(marker));
}

/** One-line summary for the local delivery record and the issue card. */
export function deliverySummary(content: string): string {
  const line = content.split(/\r?\n/u).map(part => part.trim()).find(part => part.length > 0) ?? "";
  return line.replace(/^#+\s*/u, "").replace(/\*\*/gu, "").slice(0, 160);
}

export interface DeliverCommentInput {
  readonly no: number;
  readonly zh: boolean;
  readonly draft: DeliverDraft;
}

/** The comment written back to the issue: a heading, the delivery content, and the retry marker. */
export function deliverCommentBody(input: DeliverCommentInput): string {
  const content = input.draft.content.trim() || (input.zh ? "（未填写交付内容）" : "(no delivery content)");
  const heading = input.zh ? `【OMP Studio 交付 #${input.no}】` : `[OMP Studio delivery #${input.no}]`;
  const lines = [heading, "", content];
  if (input.draft.status === "blocked" && input.draft.blockReason.trim() !== "") {
    lines.push("", input.zh ? "**阻塞原因**" : "**Blocked reason**", input.draft.blockReason.trim());
  }
  lines.push("", deliveryMarker(input.no));
  return lines.join("\n");
}

export interface DeliverMetadataChange {
  readonly key: string;
  readonly value: string;
  readonly valueType?: "string" | "number" | "bool";
}

export interface DeliverMetadataPlan {
  readonly set: readonly DeliverMetadataChange[];
  readonly delete: readonly string[];
}

/** Metadata keys to write and delete for one delivery, skipping keys that already hold the value. */
export function deliverMetadataPlan(input: {
  readonly no: number;
  readonly deliveredAt: string;
  readonly draft: Pick<DeliverDraft, "status" | "blockReason">;
  readonly existing: Readonly<Record<string, unknown>>;
}): DeliverMetadataPlan {
  const desired: DeliverMetadataChange[] = [
    { key: "omp_studio_delivery_no", value: String(input.no), valueType: "number" },
    { key: "omp_studio_delivered_at", value: input.deliveredAt },
  ];
  if (input.draft.status === "blocked" && input.draft.blockReason.trim() !== "") {
    desired.push({ key: "blocked_reason", value: input.draft.blockReason.trim() });
  }
  const set = desired.filter(change => {
    const current = input.existing[change.key];
    return current === undefined || String(current) !== change.value;
  });
  const deleteKeys = input.existing.blocked_reason !== undefined && input.draft.status !== "blocked"
    ? ["blocked_reason"]
    : [];
  return { set, delete: deleteKeys };
}

export type DeliverStepKind = "comment" | "status" | "metadata";

export interface DeliverWriteStep {
  readonly kind: DeliverStepKind;
  readonly skipped: boolean;
  readonly operations: readonly MulticaOperation[];
}

/** Ordered writes for one delivery. A step whose effect is already present is skipped. */
export function deliverWriteSteps(input: {
  readonly issueId: string;
  readonly comments: readonly MulticaComment[];
  readonly authorId?: string;
  readonly issue: Pick<MulticaIssueSummary, "status" | "metadata">;
  readonly no: number;
  readonly commentBody: string;
  readonly status: DeliverStatus;
  readonly metadata: DeliverMetadataPlan;
}): DeliverWriteStep[] {
  const recorded = hasDeliveryComment(input.comments, input.authorId, input.no);
  const comment: DeliverWriteStep = {
    kind: "comment",
    skipped: recorded,
    operations: recorded ? [] : [{ kind: "issue.comment.add", issueId: input.issueId, body: input.commentBody }],
  };
  const status: DeliverWriteStep = {
    kind: "status",
    skipped: input.issue.status === input.status,
    operations: input.issue.status === input.status
      ? []
      : [{ kind: "issue.status", issueId: input.issueId, status: input.status, noStart: true }],
  };
  const metadataOperations: MulticaOperation[] = [
    ...input.metadata.set.map(change => ({
      kind: "issue.metadata.set" as const,
      issueId: input.issueId,
      key: change.key,
      value: change.value,
      ...(change.valueType === undefined ? {} : { valueType: change.valueType }),
    })),
    ...input.metadata.delete.map(key => ({ kind: "issue.metadata.delete" as const, issueId: input.issueId, key })),
  ];
  const metadata: DeliverWriteStep = {
    kind: "metadata",
    skipped: metadataOperations.length === 0,
    operations: metadataOperations,
  };
  return [comment, status, metadata];
}
