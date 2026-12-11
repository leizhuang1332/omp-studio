/**
 * [fork] IdeaGit 的磁盘索引（adrs/006）：每个仓库一份 JSON，放在 `stateRoot/idea-git/`，以仓库的公共目录为键。
 * 里面是每个提交的说明、作者、时间。
 * 提交内容不会变，所以按提交号存的说明一直有效；HEAD 和引用变了，就删掉已经不在历史里的提交。
 * 索引坏了或者写不进去都不影响读取：大不了再问一次 git。
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

export interface IndexedCommit {
  readonly subject: string;
  readonly author: string;
  /** ISO 8601。 */
  readonly authoredAt: string;
}

export interface IdeaGitIndexFile {
  readonly version: 1;
  /** 上次写入时 HEAD 和引用的摘要（IdeaGitRefs.fingerprint）。 */
  readonly fingerprint: string;
  readonly commits: Readonly<Record<string, IndexedCommit>>;
}

const EMPTY: IdeaGitIndexFile = { version: 1, fingerprint: "", commits: {} };

/** 同一个仓库永远得到同一个文件名：不分大小写，斜杠方向也算同一个。 */
export function indexKey(commonDir: string): string {
  const normalize = (path: string): string => path.replaceAll("\\", "/").replace(/\/+$/u, "").toLowerCase();
  return createHash("sha256").update(normalize(commonDir)).digest("hex");
}

/** 内存里最多留几份解析好的索引：大仓库的索引有十几 MB，单元多时不该都攥在手里。淘汰了的下次从磁盘读回来，写回磁盘总是先做。 */
const KEPT_FILES = 4;

/** 丢掉已经不在历史里的提交。 */
export function pruneIndex(index: IdeaGitIndexFile, live: ReadonlySet<string>): IdeaGitIndexFile {
  const commits = Object.fromEntries(Object.entries(index.commits).filter(([oid]) => live.has(oid)));
  return { version: 1, fingerprint: index.fingerprint, commits };
}

function isIndexedCommit(value: unknown): value is IndexedCommit {
  if (typeof value !== "object" || value === null) return false;
  const fields: unknown[] = [Reflect.get(value, "subject"), Reflect.get(value, "author"), Reflect.get(value, "authoredAt")];
  return fields.every(field => typeof field === "string");
}

function isIndexFile(value: unknown): value is IdeaGitIndexFile {
  if (typeof value !== "object" || value === null) return false;
  if (Reflect.get(value, "version") !== 1 || typeof Reflect.get(value, "fingerprint") !== "string") return false;
  const commits: unknown = Reflect.get(value, "commits");
  return typeof commits === "object" && commits !== null && Object.values(commits).every(isIndexedCommit);
}

export class IdeaGitIndex {
  readonly #directory: string;
  readonly #files = new Map<string, IdeaGitIndexFile>();
  #writing: Promise<unknown> = Promise.resolve();

  constructor(stateRoot: string) {
    this.#directory = join(stateRoot, "idea-git");
  }

  /** 这个仓库的索引。读不到或者读出来不是索引，就当空的。 */
  load(key: string): IdeaGitIndexFile {
    const cached = this.#files.get(key);
    // 刚用过的排到最后：要淘汰先淘汰最久没用的。
    if (cached) {
      this.#files.delete(key);
      this.#files.set(key, cached);
      return cached;
    }
    let loaded: IdeaGitIndexFile = EMPTY;
    try {
      const parsed: unknown = JSON.parse(readFileSync(join(this.#directory, `${key}.json`), "utf8"));
      // 只取认得的字段：早先的版本还存过路径过滤器的结果。
      if (isIndexFile(parsed)) loaded = { version: 1, fingerprint: parsed.fingerprint, commits: parsed.commits };
    } catch {
      // 还没有索引，或者文件坏了：当空的，下一次写入会把它覆盖掉。
    }
    this.#keep(key, loaded);
    return loaded;
  }

  #keep(key: string, file: IdeaGitIndexFile): void {
    this.#files.delete(key);
    this.#files.set(key, file);
    for (let oldest = this.#files.keys().next(); this.#files.size > KEPT_FILES && !oldest.done; oldest = this.#files.keys().next()) this.#files.delete(oldest.value);
  }

  /** 记住新的内容，并且写回磁盘（先写临时文件再改名，不会留下写了一半的索引）。写失败只意味着下次要再问一次 git。 */
  save(key: string, file: IdeaGitIndexFile): void {
    this.#keep(key, file);
    const target = join(this.#directory, `${key}.json`);
    const temporary = `${target}.${process.pid}.tmp`;
    // 一次写一个，后写的总是更新的内容。
    this.#writing = this.#writing
      .then(() => mkdir(this.#directory, { recursive: true }))
      .then(() => writeFile(temporary, JSON.stringify(file), "utf8"))
      .then(() => rename(temporary, target))
      .catch(() => undefined);
  }

  /** 等还没写完的索引落盘。平时不用等：读的时候用的是内存里的那一份。 */
  flush(): Promise<unknown> {
    return this.#writing;
  }
}
