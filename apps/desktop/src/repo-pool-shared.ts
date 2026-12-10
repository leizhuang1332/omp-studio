/**
 * [fork] 仓库池：渲染层与 Main 进程之间的私有桥契约。
 * 存储见 repo-pool-store.ts，通道注册见 repo-pool-ipc.ts，preload 暴露为 `window.ompStudioRepoPool`。
 * 不走 Host 的 client-contract；克隆时渲染层把仓库的名称和地址放进 `git.execute` 的 `cloneInto` 操作。
 * 接缝清单见 doc/fork-seams.md。
 */

export const REPO_POOL_CHANNELS = {
  list: "omp-studio:repo-pool:list",
  save: "omp-studio:repo-pool:save",
  remove: "omp-studio:repo-pool:remove",
  importYaml: "omp-studio:repo-pool:import-yaml",
  exportYaml: "omp-studio:repo-pool:export-yaml",
  changed: "omp-studio:repo-pool:changed",
} as const;

export interface RepoPoolEntry {
  id: string;
  name: string;
  urlSsh?: string | undefined;
  urlHttp?: string | undefined;
  description?: string | undefined;
}

/** 新增时不带 `id`，由 store 生成；编辑时带上。 */
export type RepoPoolEntryInput = Omit<RepoPoolEntry, "id"> & { id?: string | undefined };

export interface RepoPoolImportSkipped {
  name: string;
  reason: string;
}

export type RepoPoolImportResult =
  | { ok: true; added: number; updated: number; skipped: RepoPoolImportSkipped[] }
  | { ok: false; cancelled: true }
  | { ok: false; message: string };

export type RepoPoolExportResult =
  | { ok: true }
  | { ok: false; cancelled: true }
  | { ok: false; message: string };

/** `list`、`save`、`remove` 失败时 reject，错误信息已按界面语言给出。 */
export interface RepoPoolApi {
  list(): Promise<RepoPoolEntry[]>;
  save(entry: RepoPoolEntryInput): Promise<RepoPoolEntry>;
  remove(id: string): Promise<void>;
  /** Main 弹原生打开对话框，读取 YAML 并合并进仓库池。 */
  importYaml(): Promise<RepoPoolImportResult>;
  /** Main 弹原生另存为对话框，写出当前仓库池。 */
  exportYaml(): Promise<RepoPoolExportResult>;
  onChanged(listener: () => void): () => void;
}
