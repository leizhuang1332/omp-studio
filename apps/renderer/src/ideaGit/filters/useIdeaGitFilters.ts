import { useCallback, useEffect, useMemo, useState } from "react";
import { cleanFilters, EMPTY_FILTER_VALUES, type IdeaGitFilterField, type IdeaGitFilterValues } from "./filterState";

/** 输入停顿这么久再把过滤器交给引擎；每敲一个字就读一次，会起一串 git 进程。 */
export const FILTER_DEBOUNCE_MS = 250;

export interface IdeaGitFilterState {
  /** 过滤栏里正在输入的内容。 */
  readonly values: IdeaGitFilterValues;
  /** 实际生效的过滤器；五类都空时是 undefined。 */
  readonly filters: ReturnType<typeof cleanFilters>;
  readonly active: boolean;
  readonly set: (field: IdeaGitFilterField, value: string) => void;
  readonly clear: () => void;
}

/** [fork] 提交日志的过滤器。输入先留在 `values` 里，停顿一下才变成 `filters`；清除是立刻生效的。 */
export function useIdeaGitFilters(): IdeaGitFilterState {
  const [values, setValues] = useState<IdeaGitFilterValues>(EMPTY_FILTER_VALUES);
  const [applied, setApplied] = useState<IdeaGitFilterValues>(EMPTY_FILTER_VALUES);
  // 内容没变就是同一个对象：靠它判断要不要重读的 hook 不会每渲染一次重读一次。
  const filters = useMemo(() => cleanFilters(applied), [applied]);

  useEffect(() => {
    const timer = setTimeout(() => setApplied(values), FILTER_DEBOUNCE_MS);
    return () => { clearTimeout(timer); };
  }, [values]);

  const set = useCallback((field: IdeaGitFilterField, value: string) => {
    setValues(previous => ({ ...previous, [field]: value }));
  }, []);
  const clear = useCallback(() => {
    setValues(EMPTY_FILTER_VALUES);
    setApplied(EMPTY_FILTER_VALUES);
  }, []);

  return { values, filters, active: filters !== undefined, set, clear };
}
