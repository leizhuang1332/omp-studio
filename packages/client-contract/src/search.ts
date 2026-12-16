import type { CommandRequestId, WorkspaceId } from "./ids.js";

/** Options mirrored from IDEA's Find in Files model; all are optional booleans. */
export interface WorkspaceSearchOptions {
  readonly matchCase?: boolean;
  readonly wholeWord?: boolean;
  readonly regex?: boolean;
  /** Comma-separated masks; `!` excludes. Matches the file name only. */
  readonly fileMask?: string;
}

export interface WorkspaceSearchInput {
  readonly workspaceId: WorkspaceId;
  /** Non-empty literal or regular expression, depending on `options.regex`. */
  readonly query: string;
  /** Workspace-relative directory scope. Absent means the workspace root. */
  readonly directory?: string;
  readonly options?: WorkspaceSearchOptions;
  /** Total result cap. Clamped by the Host. */
  readonly limit?: number;
}

export interface WorkspaceSearchCancelInput {
  readonly requestId: CommandRequestId;
}

interface WorkspaceSearchResultBase {
  readonly workspaceId: WorkspaceId;
  /** Workspace-relative forward-slash path. */
  readonly path: string;
  readonly name: string;
  /** Higher is better. Hosts may use any scale; clients only compare. */
  readonly score: number;
}

export type WorkspaceSearchResult =
  | (WorkspaceSearchResultBase & { readonly kind: "directory" })
  | (WorkspaceSearchResultBase & { readonly kind: "file" })
  | (WorkspaceSearchResultBase & {
      readonly kind: "content";
      /** 1-based line number. */
      readonly line: number;
      /** 1-based column of the first match. */
      readonly column: number;
      /** 0-based UTF-16 offsets inside `preview`; at most five regions. */
      readonly ranges: readonly (readonly [number, number])[];
      /** The matching source line, capped by the Host. */
      readonly preview: string;
    });

/** One streamed batch for a running search command. */
export interface WorkspaceSearchBatch {
  readonly requestId: CommandRequestId;
  readonly results: readonly WorkspaceSearchResult[];
  readonly scannedFiles: number;
  readonly truncated: boolean;
}

/** Terminal receipt payload for `workspace.search`. */
export interface WorkspaceSearchSummary {
  readonly results: number;
  readonly scannedFiles: number;
  readonly truncated: boolean;
  readonly cancelled: boolean;
  readonly elapsedMs: number;
}

export interface WorkspaceSearchCancelResult {
  readonly cancelled: boolean;
}
