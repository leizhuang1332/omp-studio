import { useEffect, useState } from "react";
import type { RepoPoolEntry } from "../../../desktop/src/repo-pool-shared";
import { hostErrorMessage } from "../hostError";
import { usePreviewMode } from "../preview/PreviewContext";
import { getPreviewRepoPool } from "../preview/repoPoolPreview";

export interface RepoPoolRead {
  /** 仓库列表；还没读到，或读取失败时为 undefined。 */
  readonly entries: readonly RepoPoolEntry[] | undefined;
  /** Main 返回的读取错误（例如 repos.yaml 解析失败）。 */
  readonly error: string | undefined;
  /** 当前形态能否使用仓库池：预览模式，或桌面桥存在。 */
  readonly available: boolean;
}

/**
 * [fork] 仓库池的只读入口：预览读 fixture，真实读 Main 的私有桥，并在仓库池变更后重读。
 * 没有桥的形态（Web）`available` 为 false，调用方据此禁用入口并说明原因。
 */
export function useRepoPoolEntries(): RepoPoolRead {
  const { preview } = usePreviewMode();
  const bridge = preview ? undefined : globalThis.ompStudioRepoPool;
  const [entries, setEntries] = useState<readonly RepoPoolEntry[] | undefined>(() => (preview ? getPreviewRepoPool() : undefined));
  const [error, setError] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (preview) {
      setEntries(getPreviewRepoPool());
      setError(undefined);
      return;
    }
    if (bridge === undefined) return;
    let alive = true;
    const refresh = async () => {
      try {
        const listed = await bridge.list();
        if (alive) { setEntries(listed); setError(undefined); }
      } catch (cause) {
        if (alive) { setEntries(undefined); setError(hostErrorMessage(cause, String(cause))); }
      }
    };
    void refresh();
    const off = bridge.onChanged(() => { void refresh(); });
    return () => { alive = false; off(); };
  }, [bridge, preview]);
  return { entries, error, available: preview || bridge !== undefined };
}
