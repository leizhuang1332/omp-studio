#!/usr/bin/env node
// IdeaGit 边界检查（fork 自有）。规则来自 architecture.md，只对比那里冻结的承诺，不评价好坏；
// 要放开某条，先改 architecture.md 和 adrs/，再改这里。上游其余边界仍由
// scripts/architecture.test.mjs 负责。本脚本挂在 scripts/check.mjs 的 arch 组之后，
// 登记见 doc/fork-seams.md 的「IdeaGit」一节。
//
//   node ci/arch-check.mjs             检查仓库
//   node ci/arch-check.mjs --self-test 用内置反例确认每条规则都会报错、合规样本不误报
//
// 接缝白名单和只读子命令两份名单直接从 architecture.md 读，文档和检查不会各说各话。
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const relativeName = file => relative(root, file).split(sep).join("/");

const SCAN_DIRS = ["apps", "packages", "scripts", "ci", "adrs", "doc", "docs", "dev-docs", "packaging", ".github", "omp-patch/overlay", "omp-patch/patches"];
const BINARY = /\.(?:png|jpe?g|gif|ico|icns|exe|dll|node|zip|gz|7z|pdf|ttf|otf|woff2?|webp|mp[34]|wav|bin|wasm)$/i;
const MAX_BYTES = 4 * 1024 * 1024;
const TEST = /\.test\.[cm]?[jt]sx?$/;
const IMPORT = /(?:^\s*import\s+(?:type\s+)?[^"']*?from\s*|^\s*export\s+(?:type\s+)?[^"']*?from\s*|^\s*import\s*|require\s*\(\s*|import\s*\(\s*)["']([^"']+)["']/gm;
const TYPE_IMPORT = /^\s*import\s+type\s+[^"']*?from\s*["']([^"']+)["']/gm;
const DYNAMIC_IMPORT = /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g;
const QUOTED = /["']([^"']+)["']/g;
const mentions = text => /idea-git|IdeaGit/.test(text);
const all = (text, pattern) => [...text.matchAll(pattern)].map(match => match[1]);
const under = (path, dir) => path === dir || path.startsWith(`${dir}/`);

const PROCESS_FILE = "apps/desktop/src/idea-git-process.ts";
const EXECUTE_FILE = "apps/renderer/src/ideaGit/actions/gitExecute.ts";
const isRendererFork = name => name.startsWith("apps/renderer/src/ideaGit/") || /^apps\/renderer\/src\/preview\/ideaGitPreview\.[cm]?[jt]s$/.test(name);
const isEngine = name => /^apps\/desktop\/src\/idea-git-[^/]+\.[cm]?[jt]s$/.test(name);
const isForkOwned = name => isRendererFork(name) || isEngine(name) || name.startsWith("apps/desktop/test/idea-git-")
  || name.startsWith("ci/") || name.startsWith("adrs/") || name === "architecture.md" || name === "constraints.md"
  || /^doc\/idea-git-[^/]*\.md$/.test(name);

/** 相对 import 解析成不带扩展名的仓库路径；非相对 import 返回 null。 */
function resolveImport(name, specifier) {
  if (!specifier.startsWith(".")) return null;
  return relativeName(resolve(root, dirname(name), specifier.split(/[?#]/)[0])).replace(/\.[cm]?[jt]sx?$/, "");
}

function frozenLists(markdown) {
  const ticks = text => [...text.matchAll(/`([^`]+)`/g)].map(match => match[1]);
  const whitelistSection = /\n接缝白名单[^\n]*\n([\s\S]*?)(?=\n## |$)/.exec(markdown)?.[1] ?? "";
  const readOnlySection = markdown.slice(markdown.indexOf("## 只读子命令") + "## 只读子命令".length);
  const readOnly = readOnlySection.split(/\n\s*\n/).filter(part => part.trim());
  const whitelist = [];
  // 「`目录/`：`文件`、`文件`」是目录加文件名；其余每个反引号里都是完整路径。
  for (const line of whitelistSection.split("\n").filter(line => line.startsWith("- "))) {
    const tokens = ticks(line);
    const prefix = tokens[0]?.endsWith("/") ? tokens.shift() : "";
    whitelist.push(...tokens.map(token => prefix + token));
  }
  const subcommands = ticks(readOnly[0] ?? "").filter(token => /^[a-z][a-z-]*$/.test(token));
  if (!whitelist.length || !subcommands.length) throw new Error("无法从 architecture.md 读出接缝白名单或只读子命令");
  return { whitelist, subcommands };
}

/** 禁止项 7：只登记在 workspace 分组，且不能出现在分组面板数组之外。 */
function toolGroupViolations(text) {
  const groups = [...text.matchAll(/\{\s*id:\s*"([a-z]+)"[\s\S]*?panels:\s*\[([^\]]*)\]/g)].map(match => ({ id: match[1], panels: match[2] }));
  const hits = groups.filter(group => /"idea-git"/.test(group.panels));
  const count = value => (value.match(/idea-git/g) ?? []).length;
  const details = [];
  for (const group of hits) if (group.id !== "workspace") details.push(`登记在「${group.id}」分组，只能登记在 workspace`);
  if (hits.length > 1 || hits.some(group => count(group.panels) > 1)) details.push("重复登记");
  if (count(text) !== hits.reduce((sum, group) => sum + count(group.panels), 0)) details.push("出现在分组面板数组之外");
  return details;
}

/** files：[{ name: 仓库相对路径, text: 内容 }]。返回 [{ rule, name, detail }]。 */
export function check(files, frozen) {
  const found = [];
  const fail = (rule, name, detail) => found.push({ rule, name, detail });
  const builtins = new Set(builtinModules.map(name => name.replace(/^node:/, "")));
  const rendererUi = files.filter(file => file.name.startsWith("apps/renderer/src/ideaGit/"));
  const engine = files.filter(file => isEngine(file.name));

  for (const file of rendererUi) {
    for (const specifier of all(file.text, IMPORT)) {
      const target = resolveImport(file.name, specifier);
      if (target && under(target, "apps/renderer/src/git")) fail("禁止项 1", file.name, `import 了上游 Git 面板：${specifier}`);
      if (specifier === "electron" || specifier.startsWith("electron/") || specifier.startsWith("node:") || builtins.has(specifier)) fail("禁止项 2", file.name, `import 了 Node 或 Electron：${specifier}`);
    }
  }
  for (const file of engine) {
    for (const specifier of all(file.text, IMPORT)) {
      const target = resolveImport(file.name, specifier);
      if (specifier === "electron" || specifier.startsWith("electron/")) fail("禁止项 3", file.name, "import 了 electron");
      if (target && ["apps/desktop/src/main", "apps/desktop/src/git-service", "apps/desktop/src/host-factory"].includes(target)) fail("禁止项 3", file.name, `import 了 ${target}`);
      const startsProcess = target === "apps/desktop/src/git-process" || /(?:^|\/)child_process$/.test(specifier);
      if (startsProcess && file.name !== PROCESS_FILE) fail("禁止项 4", file.name, `进程启动只能出现在 idea-git-process.ts：${specifier}`);
    }
  }
  const processFile = files.find(file => file.name === PROCESS_FILE);
  if (processFile) {
    const list = /export\s+(?:const|let)\s+READ_ONLY_SUBCOMMANDS\b[^=]*=\s*(?:new\s+Set\s*\()?\[([^\]]*)\]/.exec(processFile.text);
    if (!list) fail("禁止项 4", processFile.name, "没有导出 READ_ONLY_SUBCOMMANDS 数组");
    for (const command of list ? all(list[1], QUOTED) : []) {
      if (!frozen.subcommands.includes(command)) fail("禁止项 4", processFile.name, `READ_ONLY_SUBCOMMANDS 含非只读子命令：${command}`);
    }
  }
  for (const file of files) if (file.name.startsWith("packages/") && mentions(file.text)) fail("禁止项 5", file.name, "公共包里出现了 IdeaGit");
  for (const file of files) {
    if (mentions(file.text) && !isForkOwned(file.name) && !frozen.whitelist.includes(file.name)) fail("禁止项 6", file.name, "不在接缝白名单里却出现了 IdeaGit");
  }
  const groups = files.find(file => file.name === "apps/renderer/src/dock/toolGroups.ts");
  if (groups) for (const detail of toolGroupViolations(groups.text)) fail("禁止项 7", groups.name, detail);
  for (const file of files) {
    if (isRendererFork(file.name) && !TEST.test(file.name) && file.text.includes("git.execute") && file.name !== EXECUTE_FILE) fail("禁止项 8", file.name, `git.execute 只能出现在 ${EXECUTE_FILE}`);
  }

  // 第 9 到 12 条都在生效：字段、调用和文件都已经有了。
  const REPOSITORY_PATH_FILES = [
    "packages/client-contract/src/git.ts", "packages/client-contract/src/operations.ts",
    "packages/host-client-api/src/facade/workspace.ts", "apps/desktop/src/git-service.ts",
  ];
  const WATCH_FILE = "apps/desktop/src/idea-git-watch.ts";
  const DISCOVERY_FILE = "apps/desktop/src/idea-git-repositories.ts";
  for (const file of files) {
    if (!/\.[cm]?[jt]sx?$/u.test(file.name) || TEST.test(file.name) || !/\brepositoryPath\b/u.test(file.text)) continue;
    if (REPOSITORY_PATH_FILES.includes(file.name) || isForkOwned(file.name) || file.name.startsWith("apps/renderer/src/ideaGit/")) continue;
    fail("禁止项 9", file.name, "仓库目录字段只能出现在四个上游接缝文件里");
  }
  const executeFile = files.find(file => file.name === EXECUTE_FILE);
  if (executeFile?.text.includes("repositoryPath")) {
    for (const call of executeFile.text.matchAll(/client\.command\(\s*"git\.execute"\s*,\s*\{/g)) {
      // 从对象字面量的开花括号数到和它配对的闭花括号，中间的内容要带 repositoryPath。
      let depth = 0;
      let end = call.index + call[0].length - 1;
      for (; end < executeFile.text.length; end += 1) {
        const char = executeFile.text[end];
        if (char === "{") depth += 1;
        else if (char === "}" && (depth -= 1) === 0) break;
      }
      if (!/\brepositoryPath\b/u.test(executeFile.text.slice(call.index, end))) fail("禁止项 10", executeFile.name, "git.execute 的输入没有带 repositoryPath");
    }
  }
  const FS_IMPORT = /import\s+(?:type\s+)?([^;]*?)\s+from\s+["'](?:node:)?fs(?:\/promises)?["']/gu;
  for (const file of engine) {
    const watches = (file.text.match(/\bwatch\(/gu) ?? []).length;
    const unrefs = (file.text.match(/\.unref\(\)/gu) ?? []).length;
    if (watches > 0 && (file.name !== WATCH_FILE || unrefs < watches)) {
      fail("禁止项 11", file.name, file.name === WATCH_FILE ? "watch() 的句柄没有全部 unref()" : `磁盘监视只能出现在 ${WATCH_FILE}`);
    }
    if (/\b(?:readdir|readdirSync|opendir|opendirSync)\(/gu.test(file.text) && file.name !== DISCOVERY_FILE) {
      fail("禁止项 11", file.name, `目录读取只能出现在 ${DISCOVERY_FILE}`);
    }
    // 改名引入和整包引入也能绕过去，所以连 import 子句一起查。
    for (const match of file.text.matchAll(FS_IMPORT)) {
      const clause = match[1] ?? "";
      const namespace = /^\*\s+as\b/u.test(clause);
      const watching = /\b(?:watch|readdir|readdirSync|opendir|opendirSync)\b/u.test(clause);
      if (file.name !== WATCH_FILE && file.name !== DISCOVERY_FILE && (namespace || watching)) {
        fail("禁止项 11", file.name, `从 node:fs 引入了监视或读目录的能力：${clause.trim()}`);
      }
    }
  }
  const gitService = files.find(file => file.name === "apps/desktop/src/git-service.ts");
  const identity = gitService?.text.match(/^[ \t]+(?:async\s+)?#identity\([^)]*\)[^{]*\{[\s\S]*?^[ \t]{2}\}/mu);
  if (identity && /\brepositoryPath\b/u.test(identity[0])) fail("禁止项 12", gitService.name, "#identity 的定义里出现了 repositoryPath");

  const preload = files.find(file => file.name === "apps/desktop/src/preload.ts");
  if (preload) {
    for (const specifier of all(preload.text, IMPORT)) {
      if (specifier.includes("idea-git-") && !/idea-git-shared(?:\.js)?$/.test(specifier)) fail("依赖方向", preload.name, `preload 只能 import 桥契约：${specifier}`);
    }
  }
  const main = files.find(file => file.name === "apps/desktop/src/main.ts");
  if (main) {
    const dynamic = new Set(all(main.text, DYNAMIC_IMPORT));
    for (const specifier of all(main.text, IMPORT)) {
      if (!specifier.includes("idea-git-")) continue;
      if (!/idea-git-ipc(?:\.js)?$/.test(specifier)) fail("依赖方向", main.name, `main.ts 只能引用引导模块 idea-git-ipc：${specifier}`);
      if (!dynamic.has(specifier)) fail("依赖方向", main.name, `main.ts 只能动态加载 IdeaGit：${specifier}`);
    }
  }
  for (const file of rendererUi) {
    const typeOnly = new Set(all(file.text, TYPE_IMPORT));
    for (const specifier of all(file.text, IMPORT)) {
      if (specifier.includes("idea-git-shared") && !typeOnly.has(specifier)) fail("依赖方向", file.name, `界面只能以类型方式引用桥契约：${specifier}`);
    }
  }
  return found;
}

function selfTest(frozen) {
  const ui = (name, text) => ({ name: `apps/renderer/src/ideaGit/${name}`, text });
  const engine = (name, text) => ({ name: `apps/desktop/src/idea-git-${name}.ts`, text });
  const groups = id => ({ name: "apps/renderer/src/dock/toolGroups.ts", text: `[\n  { id: "common", panels: ["files"] },\n  { id: "${id}", panels: ["git", "idea-git"] },\n]` });
  const violations = [
    ["禁止项 1", [ui("a.ts", 'import { x } from "../git/x";')]],
    ["禁止项 2", [ui("a.ts", 'import { readFileSync } from "node:fs";')]],
    ["禁止项 3", [engine("a", 'import { app } from "electron";')]],
    ["禁止项 4", [engine("a", 'import { HostProcessRunner } from "./git-process.js";')]],
    ["禁止项 4", [engine("process", 'export const READ_ONLY_SUBCOMMANDS = ["log", "checkout"];')]],
    ["禁止项 5", [{ name: "packages/client-contract/src/x.ts", text: "// IdeaGit" }]],
    ["禁止项 6", [{ name: "apps/renderer/src/dock/store.ts", text: "// idea-git" }]],
    ["禁止项 7", [groups("common")]],
    ["禁止项 8", [ui("panel.tsx", 'client.command("git.execute", {})')]],
    ["依赖方向", [{ name: "apps/desktop/src/preload.ts", text: 'import { x } from "./idea-git-ipc.js";' }]],
    ["依赖方向", [{ name: "apps/desktop/src/main.ts", text: 'import { registerIdeaGitIpc } from "./idea-git-ipc.js";' }]],
    ["依赖方向", [ui("bridge.ts", 'import { IDEA_GIT_CHANNELS } from "../../../desktop/src/idea-git-shared";')]],
    ["禁止项 9", [{ name: "packages/studio-host/src/git.ts", text: "input.repositoryPath" }]],
    ["禁止项 10", [ui("actions/gitExecute.ts", 'async function gitExecute(client, workspaceId, repositoryPath, operation) {\n  await client.command("git.execute", { workspaceId, operation });\n}')]],
    ["禁止项 11", [engine("log", 'import { watch } from "node:fs";\nwatch(p, () => {});')]],
    ["禁止项 11", [engine("watch", 'import { watch } from "node:fs";\nconst a = watch(p, () => {});\na.unref();\nconst b = watch(q, () => {});')]],
    ["禁止项 11", [engine("log", 'import { readdir } from "node:fs/promises";\nawait readdir(p);')]],
    ["禁止项 11", [engine("log", 'import { watch as fsWatch } from "node:fs";\nfsWatch(p, () => {});')]],
    ["禁止项 11", [engine("log", 'import * as fs from "node:fs";\nfs.readFileSync(p);')]],
    ["禁止项 12", [{ name: "apps/desktop/src/git-service.ts", text: "class A {\n  async #identity(workspaceId, repositoryPath): Promise<X> {\n    return x;\n  }\n}" }]],
  ];
  const compliant = [
    ui("actions/gitExecute.ts", 'client.command("git.execute", {})'),
    ui("bridge.ts", 'import type { IdeaGitApi } from "../../../desktop/src/idea-git-shared";'),
    engine("process", 'import { HostProcessRunner } from "./git-process.js";\nexport const READ_ONLY_SUBCOMMANDS = ["log", "rev-list"] as const;'),
    engine("ipc", 'import { IDEA_GIT_CHANNELS } from "./idea-git-shared.js";'),
    groups("workspace"),
    { name: "apps/desktop/src/preload.ts", text: 'import { IDEA_GIT_CHANNELS } from "./idea-git-shared.js";' },
    { name: "apps/desktop/src/main.ts", text: 'ipcMain.handle("x", () => import("./idea-git-ipc.js"));' },
    { name: "apps/renderer/src/dock/types.ts", text: '"idea-git"' },
    ui("actions/gitExecute.ts", 'client.command("git.execute", { workspaceId, repositoryPath, operation })'),
    engine("watch", 'import { watch } from "node:fs";\nconst a = watch(p, () => {});\na.unref();'),
    engine("repositories", 'import { readdir } from "node:fs/promises";\nawait readdir(p);'),
    { name: "packages/client-contract/src/git.ts", text: "readonly repositoryPath?: string" },
    { name: "apps/desktop/src/git-service.ts", text: "input.repositoryPath" },
    { name: "apps/desktop/src/git-service.ts", text: "class A {\n  async #identity(workspaceId): Promise<X> {\n    return x;\n  }\n}" },
  ];
  let failed = 0;
  for (const [rule, files] of violations) {
    if (!check(files, frozen).some(violation => violation.rule === rule)) { failed++; console.error(`✗ 自检：${rule} 的反例没有报错`); }
  }
  const falsePositives = check(compliant, frozen);
  for (const violation of falsePositives) { failed++; console.error(`✗ 自检：合规样本被误报 ${violation.rule} ${violation.name} ${violation.detail}`); }
  return failed;
}

function collect() {
  const files = [];
  const add = path => { if (!BINARY.test(path) && statSync(path).size <= MAX_BYTES) files.push(path); };
  const walk = dir => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) { if (entry.name !== "node_modules" && entry.name !== "dist") walk(path); }
      else add(path);
    }
  };
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.isDirectory()) { if (SCAN_DIRS.includes(entry.name)) walk(join(root, entry.name)); }
    else if (/\.(?:md|json|[cm]?js|ts)$/i.test(entry.name)) add(join(root, entry.name));
  }
  return files.map(file => ({ name: relativeName(file), text: readFileSync(file, "utf8") }));
}

const frozen = frozenLists(readFileSync(join(root, "architecture.md"), "utf8"));
if (process.argv.includes("--self-test")) {
  const failed = selfTest(frozen);
  if (failed) process.exit(1);
  console.log("idea-git-arch 自检通过");
} else {
  const files = collect();
  const found = check(files, frozen);
  if (found.length) {
    console.error(`✗ idea-git-arch：${found.length} 处违反 architecture.md`);
    for (const { rule, name, detail } of found) console.error(`  ${rule}  ${name}  ${detail}`);
    process.exit(1);
  }
  console.log(`idea-git-arch 通过（${files.length} 个文件）`);
}
