import type { IdeaGitChange } from "../../../../desktop/src/idea-git-shared";

/** 变更文件树里的一行：目录或文件。 */
export interface ChangeRow {
  /** 目录或文件的完整路径。 */
  readonly path: string;
  readonly name: string;
  readonly depth: number;
  /** 文件才有：它的变更。目录这里是 undefined。 */
  readonly change: IdeaGitChange | undefined;
  /** 目录才有：里面变更的文件数。 */
  readonly count: number;
}

interface Directory {
  readonly path: string;
  readonly name: string;
  readonly directories: Map<string, Directory>;
  readonly files: Array<{ readonly name: string; readonly change: IdeaGitChange }>;
  count: number;
}

const byName = (left: { readonly name: string }, right: { readonly name: string }): number => {
  const a = left.name.toLowerCase();
  const b = right.name.toLowerCase();
  return a < b ? -1 : a > b ? 1 : 0;
};

/** 把变更文件按目录归成树，再摊平成可以画的行：每个目录里子目录在前、文件在后，都按名字排。`collapsed` 里的目录不展开。 */
export function changeRows(changes: readonly IdeaGitChange[], collapsed: ReadonlySet<string>): readonly ChangeRow[] {
  const root: Directory = { path: "", name: "", directories: new Map(), files: [], count: 0 };
  for (const change of changes) {
    const parts = change.path.split("/");
    let directory = root;
    root.count += 1;
    for (const [index, name] of parts.slice(0, -1).entries()) {
      let child = directory.directories.get(name);
      if (child === undefined) {
        child = { path: parts.slice(0, index + 1).join("/"), name, directories: new Map(), files: [], count: 0 };
        directory.directories.set(name, child);
      }
      child.count += 1;
      directory = child;
    }
    directory.files.push({ name: parts[parts.length - 1] ?? change.path, change });
  }
  const rows: ChangeRow[] = [];
  const walk = (directory: Directory, depth: number): void => {
    for (const child of [...directory.directories.values()].sort(byName)) {
      rows.push({ path: child.path, name: child.name, depth, change: undefined, count: child.count });
      if (!collapsed.has(child.path)) walk(child, depth + 1);
    }
    for (const entry of [...directory.files].sort(byName)) rows.push({ path: entry.change.path, name: entry.name, depth, change: entry.change, count: 0 });
  };
  walk(root, 0);
  return rows;
}
