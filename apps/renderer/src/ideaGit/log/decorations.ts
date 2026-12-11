import type { IdeaGitRefs } from "../../../../desktop/src/idea-git-shared";

export type DecorationKind = "head" | "local" | "remote" | "tag";

export interface Decoration {
  readonly kind: DecorationKind;
  readonly name: string;
}

/**
 * 解析 `git log` 的 `%D`，例如 `HEAD -> main, origin/main, tag: v1.0`。
 * 本地分支和远程分支靠引用列表区分：`feature/x` 这样的本地分支名字里也有斜杠。
 * `origin/HEAD` 这样的远程默认分支指针不是分支，不显示，和 IDEA 一样。
 */
export function parseDecorations(text: string, refs: IdeaGitRefs | undefined): readonly Decoration[] {
  const locals = new Set(refs?.local.map(branch => branch.name));
  const remotes = new Set(refs?.remote.map(branch => branch.name));
  const remotePrefixes = (refs?.remotes ?? []).map(remote => `${remote}/`);
  return text.split(", ").map(part => part.trim()).filter(part => part !== "").flatMap((part): Decoration[] => {
    if (part.startsWith("tag: ")) return [{ kind: "tag", name: part.slice(5) }];
    if (part === "HEAD") return [{ kind: "head", name: "HEAD" }];
    const isHead = part.startsWith("HEAD -> ");
    const name = isHead ? part.slice(8) : part;
    if (remotePrefixes.some(prefix => name === `${prefix}HEAD`)) return [];
    const remote = remotes.has(name) || (!locals.has(name) && remotePrefixes.some(prefix => name.startsWith(prefix)));
    return [{ kind: isHead ? "head" : remote ? "remote" : "local", name }];
  });
}
