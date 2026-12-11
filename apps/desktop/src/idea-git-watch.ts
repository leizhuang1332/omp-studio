/**
 * [fork] IdeaGit 变更通知（adrs/007）：worker 自己盯住每个日志单元的 git 目录，变了经专用通道 `changed` 通知面板。
 * 上游只监视工作区根目录那一个仓库，嵌套的仓库、别的 worktree 得自己盯。
 * IDEA 的对应物（plugins/vcs-git/lib/vcs-git.jar 的反编译）：GitRepositoryUpdater 把 GitRepositoryFiles.getRootDirs()
 * （工作树的 git 目录和公共目录）整个递归地交给 LocalFileSystem 盯着。这里只盯公共目录本身和它下面的 refs：objects 里的
 * 写入太多了，抓取一次会触发成百上千个事件。
 *
 * 盯的是目录而不是文件：git 改引用、改 HEAD 多数是整份换文件，盯文件本身会跟丢。
 * 每个目录只盯一份：几个单元共用同一个目录时去重。事件 400 毫秒防抖；一个目录盯不住不影响别的。
 * 句柄一律 unref，不拦着线程收尾（硬性要求 18）。被盯的目录整个删掉时 Node 会把这个句柄重新记上，
 * 所以单元没了要再发一次名单把它关掉，不能只等着收尾。
 */
import { watch, type FSWatcher } from "node:fs";
import { join } from "node:path";

import { pathKey } from "./idea-git-repositories.js";
import type { IdeaGitWatchUnit } from "./idea-git-shared.js";

/** 事件防抖：一次提交、一次抓取会连着触发好几个事件。 */
export const WATCH_DEBOUNCE_MS = 400;

interface Directory {
  readonly directory: string;
  readonly recursive: boolean;
  /** 这个目录一变，要通知哪些单元。 */
  readonly units: ReadonlySet<string>;
}

interface Watched extends Directory {
  readonly handle: FSWatcher;
}

/** 一个单元要盯的目录：公共目录（HEAD、packed-refs、FETCH_HEAD）、公共目录下的 refs、每个工作树自己的 git 目录（它自己的 HEAD）。 */
export function watchedDirectories(unit: IdeaGitWatchUnit): { readonly directory: string; readonly recursive: boolean }[] {
  return [
    { directory: unit.commonDir, recursive: false },
    { directory: join(unit.commonDir, "refs"), recursive: true },
    ...unit.gitDirs.map(gitDir => ({ directory: gitDir, recursive: false })),
  ];
}

/** 盯住一组日志单元。`sync` 之后多出来的监视会关掉；同一个目录只盯一份。 */
export class IdeaGitUnitWatchers {
  readonly #watched = new Map<string, Watched>();
  readonly #timers = new Map<string, NodeJS.Timeout>();
  readonly #changed: (unit: string) => void;

  constructor(changed: (unit: string) => void) {
    this.#changed = changed;
  }

  /** 现在盯着多少个目录。 */
  get size(): number {
    return this.#watched.size;
  }

  /** 盯住这些单元；之前盯着、现在不在名单里的目录关掉。 */
  sync(units: readonly IdeaGitWatchUnit[]): void {
    const wanted = new Map<string, Directory & { readonly units: Set<string> }>();
    for (const unit of units) {
      for (const { directory, recursive } of watchedDirectories(unit)) {
        const key = pathKey(directory);
        const entry = wanted.get(key);
        if (entry === undefined) wanted.set(key, { directory, recursive, units: new Set([unit.key]) });
        else entry.units.add(unit.key);
      }
    }
    for (const key of this.#watched.keys()) if (!wanted.has(key)) this.#close(key);
    for (const [key, entry] of wanted) {
      const existing = this.#watched.get(key);
      if (existing !== undefined) {
        // 目录已经在盯：只更新它要通知的单元。
        this.#watched.set(key, { ...entry, handle: existing.handle });
        continue;
      }
      try {
        const handle = watch(entry.directory, { recursive: entry.recursive }, () => this.#touched(key));
        handle.on("error", () => this.#close(key));
        handle.unref();
        this.#watched.set(key, { ...entry, handle });
      } catch {
        // 这个目录盯不住（不存在、没权限、网络盘）：跳过它，别的照常，面板还有手动刷新。
      }
    }
  }

  /** 全部松开。 */
  release(): void {
    for (const key of this.#watched.keys()) this.#close(key);
  }

  /** 这个目录变了：通知它此刻盯着的单元。名单在 sync 里会换，所以到事件来了才取。 */
  #touched(key: string): void {
    for (const unit of this.#watched.get(key)?.units ?? []) {
      const pending = this.#timers.get(unit);
      if (pending !== undefined) pending.refresh();
      else {
        const timer = setTimeout(() => {
          this.#timers.delete(unit);
          this.#changed(unit);
        }, WATCH_DEBOUNCE_MS);
        timer.unref();
        this.#timers.set(unit, timer);
      }
    }
  }

  #close(key: string): void {
    const entry = this.#watched.get(key);
    if (entry === undefined) return;
    this.#watched.delete(key);
    entry.handle.close();
  }
}
