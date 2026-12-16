import type { WorkspaceSearchResult } from "@omp-studio/client-contract";
import type { UnifiedProjectItem } from "../workspaces/unifiedProjects";

export type SearchProjectRow = {
  readonly kind: "project";
  readonly project: UnifiedProjectItem;
  readonly score: number;
};

export type SearchListRow = WorkspaceSearchResult | SearchProjectRow;

export type SearchGroupKind = "projects" | "directories" | "files" | "content";

export interface SearchGroup {
  readonly id: string;
  readonly kind: SearchGroupKind;
  /** Content groups are titled by workspace-relative file path. */
  readonly path?: string;
  readonly rows: readonly SearchListRow[];
}

const MAX_RESULTS = 2_000;

function rowKey(row: SearchListRow): string {
  if (row.kind === "project") return `project:${row.project.key}`;
  if (row.kind === "content") return `content:${row.path}:${row.line}:${row.column}`;
  return `${row.kind}:${row.path}`;
}

export function mergeSearchResults(
  current: readonly WorkspaceSearchResult[],
  incoming: readonly WorkspaceSearchResult[],
  limit = MAX_RESULTS,
): readonly WorkspaceSearchResult[] {
  if (incoming.length === 0) return current;
  const seen = new Set(current.map(rowKey));
  const next = [...current];
  for (const row of incoming) {
    const key = rowKey(row);
    if (seen.has(key)) continue;
    seen.add(key);
    next.push(row);
    if (next.length >= limit) break;
  }
  return next.length === current.length ? current : next;
}

function scoreText(value: string, query: string, matchCase: boolean): number {
  if (query === "") return -1;
  const text = matchCase ? value : value.toLowerCase();
  const needle = matchCase ? query : query.toLowerCase();
  if (text === needle) return 1_000;
  if (text.startsWith(needle)) return 900;
  const at = text.indexOf(needle);
  return at < 0 ? -1 : 700 - Math.min(at, 200);
}

export function matchProjects(
  projects: readonly UnifiedProjectItem[],
  query: string,
  matchCase: boolean,
  limit = 50,
): readonly SearchProjectRow[] {
  const trimmed = query.trim();
  if (trimmed === "") return [];
  const rows: SearchProjectRow[] = [];
  for (const project of projects) {
    const score = Math.max(
      scoreText(project.name, trimmed, matchCase),
      scoreText(project.root, trimmed, matchCase) - 100,
    );
    if (score >= 0) rows.push({ kind: "project", project, score });
  }
  return rows
    .sort((left, right) => right.score - left.score || left.project.name.localeCompare(right.project.name))
    .slice(0, limit);
}

export function buildSearchGroups(
  results: readonly WorkspaceSearchResult[],
  projects: readonly SearchProjectRow[],
): readonly SearchGroup[] {
  const groups: SearchGroup[] = [];
  if (projects.length > 0) {
    groups.push({ id: "projects", kind: "projects", rows: projects });
  }

  const directories = results.filter((row): row is Extract<WorkspaceSearchResult, { kind: "directory" }> => row.kind === "directory")
    .sort((left, right) => right.score - left.score || left.path.localeCompare(right.path));
  if (directories.length > 0) {
    groups.push({ id: "directories", kind: "directories", rows: directories });
  }

  const files = results.filter((row): row is Extract<WorkspaceSearchResult, { kind: "file" }> => row.kind === "file")
    .sort((left, right) => right.score - left.score || left.path.localeCompare(right.path));
  if (files.length > 0) {
    groups.push({ id: "files", kind: "files", rows: files });
  }

  const content = results.filter((row): row is Extract<WorkspaceSearchResult, { kind: "content" }> => row.kind === "content");
  const byPath = new Map<string, Extract<WorkspaceSearchResult, { kind: "content" }>[]>();
  for (const row of content) {
    const bucket = byPath.get(row.path);
    if (bucket === undefined) byPath.set(row.path, [row]);
    else bucket.push(row);
  }
  const contentGroups = [...byPath.entries()]
    .sort(([leftPath, leftRows], [rightPath, rightRows]) => {
      const leftScore = Math.max(...leftRows.map(row => row.score));
      const rightScore = Math.max(...rightRows.map(row => row.score));
      return rightScore - leftScore || leftPath.localeCompare(rightPath);
    })
    .map(([path, rows]): SearchGroup => ({
      id: `content:${path}`,
      kind: "content",
      path,
      rows: [...rows].sort((left, right) => left.line - right.line || left.column - right.column),
    }));
  groups.push(...contentGroups);
  return groups;
}

export function flattenSearchGroups(groups: readonly SearchGroup[]): readonly SearchListRow[] {
  return groups.flatMap(group => group.rows);
}
