import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";

import { parseBlame, readBlame } from "../src/idea-git-blame.js";
import { IdeaGitGitError, IdeaGitProcess } from "../src/idea-git-process.js";
import type { IdeaGitBlame } from "../src/idea-git-shared.js";

const execFileAsync = promisify(execFile);

async function hasGit(): Promise<boolean> {
  try { await execFileAsync("git", ["--version"]); return true; } catch { return false; }
}

const ALICE = "a".repeat(40);
const BOB = "b".repeat(40);
const at = (seconds: number): string => new Date(seconds * 1000).toISOString();
/** `git blame --porcelain` 的样子：第一次出现的提交带全信息，后面的行只剩 filename；最后一行还没提交。 */
/** `git blame` 给还没提交的行的提交号。 */
const UNCOMMITTED = "0".repeat(40);
const PORCELAIN = [
  `${ALICE} 1 1 2`,
  "author Alice",
  "author-mail <alice@example.invalid>",
  "author-time 1700000000",
  "author-tz +0800",
  "committer Alice",
  "committer-mail <alice@example.invalid>",
  "committer-time 1700000000",
  "committer-tz +0800",
  "summary first: with spaces and 二汉字",
  "filename src/old.txt",
  "\tconst a = 1;",
  `${ALICE} 2 2`,
  "filename src/old.txt",
  "\tconst b = 2;\r",
  `${BOB} 3 3`,
  "author Bob",
  "author-mail <bob@example.invalid>",
  "author-time 1700086400",
  "author-tz +0000",
  "committer Bob",
  "committer-mail <bob@example.invalid>",
  "committer-time 1700086400",
  "committer-tz +0000",
  "summary second: change b",
  `previous ${ALICE} 3 src/old.txt`,
  "filename src/renamed.txt",
  "\tconst b = 3;",
  `${UNCOMMITTED} 0 4`,
  "author Not Committed Yet",
  "author-mail <idea-git@example.invalid>",
  "author-time 1700172800",
  "author-tz +0000",
  "committer Not Committed Yet",
  "committer-mail <idea-git@example.invalid>",
  "committer-time 1700172800",
  "committer-tz +0000",
  "summary Version of src/renamed.txt from src/renamed.txt",
  "filename src/renamed.txt",
  "\tconst c = 4;",
  "",
].join("\n");

test("parseBlame reads every line with the commit that wrote it", () => {
  const first = { oid: ALICE, author: "Alice", authoredAt: at(1700000000), summary: "first: with spaces and 二汉字", path: "src/old.txt" };
  assert.deepEqual(parseBlame(PORCELAIN), [
    { number: 1, text: "const a = 1;", ...first },
    // 同一次提交的第二行：作者和时间取自它第一次出现的地方；内容行末尾的 CR 去掉。
    { number: 2, text: "const b = 2;", ...first },
    { number: 3, text: "const b = 3;", oid: BOB, author: "Bob", authoredAt: at(1700086400), summary: "second: change b", path: "src/renamed.txt" },
    { number: 4, text: "const c = 4;", oid: UNCOMMITTED, author: "Not Committed Yet", authoredAt: at(1700172800), summary: "Version of src/renamed.txt from src/renamed.txt", path: "src/renamed.txt" },
  ]);
  assert.deepEqual(parseBlame(""), []);
});

test("readBlame blames the working tree and any commit, and refuses what it cannot read", async context => {
  if (!(await hasGit())) { context.skip("system Git is unavailable"); return; }
  const root = await mkdtemp(join(tmpdir(), "omp-idea-git-blame-"));
  const git = async (...args: string[]) => (await execFileAsync("git", args, { cwd: root })).stdout.trim();
  const as = (name: string, email: string): string[] => ["-c", `user.name=${name}`, "-c", `user.email=${email}`];
  try {
    await mkdir(join(root, "src"));
    await git("init", "-q", "-b", "main");
    await git("config", "commit.gpgsign", "false");
    await writeFile(join(root, "src", "app.ts"), "const one = 1;\nconst two = 2;\nconst three = 3;\n");
    await writeFile(join(root, "bin.dat"), new Uint8Array([0, 1, 2, 0]));
    await git("add", "-A");
    await git(...as("Alice", "alice@example.invalid"), "commit", "-q", "-m", "first");
    const first = await git("rev-parse", "HEAD");
    await writeFile(join(root, "src", "app.ts"), "const one = 1;\nconst two = 20;\nconst three = 3;\nconst four = 4;\n");
    await git("add", "-A");
    await git(...as("Bob", "bob@example.invalid"), "commit", "-q", "-m", "second");
    const second = await git("rev-parse", "HEAD");

    const engine = new IdeaGitProcess();
    const atHead: IdeaGitBlame = await readBlame(engine, root, "src/app.ts", second);
    assert.deepEqual(atHead.lines.map(line => [line.number, line.text, line.author, line.summary]), [
      [1, "const one = 1;", "Alice", "first"],
      [2, "const two = 20;", "Bob", "second"],
      [3, "const three = 3;", "Alice", "first"],
      [4, "const four = 4;", "Bob", "second"],
    ]);
    assert.equal(atHead.binary, false);
    assert.equal(atHead.truncated, false);
    // 时间和 `git log %aI` 是同一个时刻。
    assert.equal(Date.parse(atHead.lines[1]!.authoredAt), Date.parse(await git("log", "-1", "--format=%aI", second)));
    assert.equal(atHead.lines[1]!.oid, second);

    const atFirst: IdeaGitBlame = await readBlame(engine, root, "src/app.ts", first);
    assert.deepEqual(atFirst.lines.map(line => line.author), ["Alice", "Alice", "Alice"]);

    // 不带提交号：工作区里的文件，改过又没提交的行归到 40 个 0。
    await writeFile(join(root, "src", "app.ts"), "const one = 10;\nconst two = 20;\nconst three = 3;\nconst four = 4;\n");
    const working: IdeaGitBlame = await readBlame(engine, root, "src/app.ts", undefined);
    assert.deepEqual(working.lines.map(line => line.oid), [UNCOMMITTED, second, first, second]);
    assert.equal(working.lines[0]!.author, "Not Committed Yet");

    const binary: IdeaGitBlame = await readBlame(engine, root, "bin.dat", second);
    assert.equal(binary.binary, true);
    assert.deepEqual(binary.lines, []);

    // 打开的是仓库的子目录 src：路径还是相对仓库顶层的，仓库根下的和子目录里的文件都取得到。
    const inside = join(root, "src");
    assert.deepEqual((await readBlame(engine, inside, "src/app.ts", second)).lines.map(line => line.author), ["Alice", "Bob", "Alice", "Bob"]);
    assert.equal((await readBlame(engine, inside, "bin.dat", second)).binary, true);
    await assert.rejects(readBlame(engine, root, "no/such/file.ts", second), IdeaGitGitError);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("readBlame reports a file that is too large instead of failing", async () => {
  // 只实现 git() 的替身：readBlame 只用到它，对不上完整的 IdeaGitProcess，断言一次。
  const failing = (failure: IdeaGitGitError): IdeaGitProcess => ({ git: async () => { throw failure; } }) as unknown as IdeaGitProcess;
  assert.deepEqual(await readBlame(failing(new IdeaGitGitError("too large", "overflow", "")), "C:/repo", "big.log", "c".repeat(40)), { lines: [], binary: false, truncated: true });
  // 别的失败原样抛出。
  await assert.rejects(readBlame(failing(new IdeaGitGitError("fatal", "exit", "no such path")), "C:/repo", "a.txt", undefined), /fatal/u);
});
