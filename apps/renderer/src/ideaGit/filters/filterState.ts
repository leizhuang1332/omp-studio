import type { IdeaGitFilters } from "../../../../desktop/src/idea-git-shared";

/** 过滤栏里五类过滤器的原始输入；空串表示这一类不过滤。 */
export interface IdeaGitFilterValues {
  readonly branch: string;
  readonly user: string;
  readonly from: string;
  readonly to: string;
  readonly text: string;
  readonly path: string;
}

export type IdeaGitFilterField = keyof IdeaGitFilterValues;

export const EMPTY_FILTER_VALUES: IdeaGitFilterValues = { branch: "", user: "", from: "", to: "", text: "", path: "" };

const FIELDS: readonly IdeaGitFilterField[] = ["branch", "user", "from", "to", "text", "path"];

/** 发给引擎的过滤器：去掉两头的空格，没有内容的类别不带；五类都空就是不过滤。 */
export function cleanFilters(values: IdeaGitFilterValues): IdeaGitFilters | undefined {
  const entries = FIELDS.flatMap(field => {
    const value = values[field].trim();
    return value === "" ? [] : [[field, value] as const];
  });
  return entries.length === 0 ? undefined : Object.fromEntries(entries);
}

/** 过滤器的内容变了没有；用它给提交列表换一个实例，滚动位置回到顶部。 */
export function filterKey(filters: IdeaGitFilters | undefined): string {
  return JSON.stringify(filters ?? null);
}
