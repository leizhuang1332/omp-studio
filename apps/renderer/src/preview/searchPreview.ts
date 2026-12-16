import type { WorkspaceId, WorkspaceSearchResult } from "@omp-studio/client-contract";

const DEMO_WORKSPACE = "demo-workspace" as WorkspaceId;

/** Static results for preview mode; filtering happens in the search panel. */
export function previewSearchResults(zh: boolean): readonly WorkspaceSearchResult[] {
  const app = zh ? "src/应用入口.ts" : "src/app.ts";
  const settings = zh ? "src/设置/主题.ts" : "src/settings/theme.ts";
  const docs = zh ? "docs/搜索设计.md" : "docs/search-design.md";
  return [
    { kind: "directory", workspaceId: DEMO_WORKSPACE, path: "src/settings", name: zh ? "设置" : "settings", score: 880 },
    { kind: "file", workspaceId: DEMO_WORKSPACE, path: app, name: zh ? "应用入口.ts" : "app.ts", score: 900 },
    { kind: "file", workspaceId: DEMO_WORKSPACE, path: settings, name: zh ? "主题.ts" : "theme.ts", score: 720 },
    { kind: "content", workspaceId: DEMO_WORKSPACE, path: app, name: zh ? "应用入口.ts" : "app.ts", line: 18, column: 9, ranges: [[8, 14]], preview: zh ? "const 搜索 = createSearch();" : "const search = createSearch();", score: 800 },
    { kind: "content", workspaceId: DEMO_WORKSPACE, path: settings, name: zh ? "主题.ts" : "theme.ts", line: 42, column: 3, ranges: [[2, 8]], preview: zh ? "// 搜索框在深浅主题下保持对比度" : "// The search field keeps contrast in both themes", score: 800 },
    { kind: "content", workspaceId: DEMO_WORKSPACE, path: docs, name: zh ? "搜索设计.md" : "search-design.md", line: 7, column: 1, ranges: [[0, 6]], preview: zh ? "搜索结果按文件分组。" : "Search results are grouped by file.", score: 760 },
  ];
}
