/**
 * [fork] 仓库池：Main 进程里的私有 IPC。不依赖 Electron —— 对话框和文件读写由调用方注入。
 * 校验只在 store（repo-pool-store.ts）里做；这里只检查参数的基本形状。
 */

import { desktopText } from "./desktop-language-shared.js";
import { REPO_POOL_CHANNELS, type RepoPoolExportResult, type RepoPoolImportResult, type RepoPoolEntryInput } from "./repo-pool-shared.js";
import type { RepoPoolStore } from "./repo-pool-store.js";

interface Sender { getURL(): string; isDestroyed(): boolean; send(channel: string, payload: unknown): void; }
interface Ipc { handle(channel: string, listener: (event: { sender: Sender }, ...args: unknown[]) => unknown): void; removeHandler(channel: string): void; }

export interface RepoPoolDialogChoice {
  cancelled: boolean;
  filePath?: string | undefined;
}

export interface RepoPoolIpcOptions {
  ipc: Ipc;
  store: RepoPoolStore;
  isTrusted(sender: Sender): boolean;
  showOpenDialog(sender: Sender): Promise<RepoPoolDialogChoice>;
  showSaveDialog(sender: Sender): Promise<RepoPoolDialogChoice>;
  readFile(path: string): Promise<string>;
  writeFile(path: string, text: string): Promise<void>;
}

type DialogResult = RepoPoolImportResult | RepoPoolExportResult;

const failure = (error: unknown): DialogResult => ({ ok: false, message: error instanceof Error ? error.message : String(error) });

export function registerRepoPoolIpc(options: RepoPoolIpcOptions): { dispose(): void } {
  const { ipc, store } = options;
  let disposed = false;
  const senders = new Set<Sender>();
  const handle = (channel: string, action: (sender: Sender, ...args: unknown[]) => unknown): void => {
    ipc.handle(channel, (event, ...args) => {
      if (disposed || event.sender.isDestroyed() || !options.isTrusted(event.sender)) throw new Error("Untrusted repository pool client");
      senders.add(event.sender);
      return action(event.sender, ...args);
    });
  };
  const chosen = (picked: RepoPoolDialogChoice): string | undefined => (picked.cancelled || !picked.filePath ? undefined : picked.filePath);

  handle(REPO_POOL_CHANNELS.list, () => store.list());
  handle(REPO_POOL_CHANNELS.save, (_sender, entry) => {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) throw new Error(desktopText("仓库内容无效", "Repository content is invalid"));
    // Shape checked above; the store validates every field.
    const input = entry as RepoPoolEntryInput;
    return store.save(input);
  });
  handle(REPO_POOL_CHANNELS.remove, (_sender, id) => {
    if (typeof id !== "string" || !id) throw new Error(desktopText("仓库标识不能为空", "Repository identity is required"));
    return store.remove(id);
  });
  handle(REPO_POOL_CHANNELS.importYaml, async sender => {
    try {
      const filePath = chosen(await options.showOpenDialog(sender));
      if (!filePath) return { ok: false, cancelled: true } satisfies RepoPoolImportResult;
      return { ok: true, ...await store.importText(await options.readFile(filePath)) } satisfies RepoPoolImportResult;
    } catch (error) {
      return failure(error);
    }
  });
  handle(REPO_POOL_CHANNELS.exportYaml, async sender => {
    try {
      const filePath = chosen(await options.showSaveDialog(sender));
      if (!filePath) return { ok: false, cancelled: true } satisfies RepoPoolExportResult;
      await options.writeFile(filePath, await store.exportText());
      return { ok: true } satisfies RepoPoolExportResult;
    } catch (error) {
      return failure(error);
    }
  });

  const emit = (channel: string, payload: unknown): void => {
    for (const sender of senders) {
      if (sender.isDestroyed()) senders.delete(sender);
      else sender.send(channel, payload);
    }
  };
  const offChanged = store.onChanged(() => emit(REPO_POOL_CHANNELS.changed, {}));
  return {
    dispose(): void {
      disposed = true;
      offChanged();
      senders.clear();
      for (const channel of Object.values(REPO_POOL_CHANNELS)) if (channel !== REPO_POOL_CHANNELS.changed) ipc.removeHandler(channel);
    },
  };
}
