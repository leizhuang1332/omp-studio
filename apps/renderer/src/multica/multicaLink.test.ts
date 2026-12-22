import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GitRemoteRecord, MulticaLinkResource, MulticaLinksReadModel, MulticaLinkWriteInput, MulticaOperation, MulticaProjectLink, StudioClient } from "@omp-studio/client-contract";
import { detectLinkResource, findDuplicateProject, linkProject, multicaProjectUrl, MulticaLinkError, openIssueCount, retryLinkResources } from "./multicaLink";

// A fake Host: every command gets a receipt; a receipt that holds an Error is a failed write.
const receipts = new Map<string, unknown>();
vi.mock("../hostError", async () => ({
  hostErrorMessage: (cause: unknown, fallback: string) => cause instanceof Error && cause.message ? cause.message : fallback,
  waitReceipt: async (_client: unknown, requestId: string) => {
    const receipt = receipts.get(requestId);
    if (receipt instanceof Error) throw receipt;
    return receipt;
  },
}));

const PROJECT = { id: "mp-1", name: "ops-bill-api", status: "planned", priority: "none", issueCount: 5, doneCount: 2, updatedAt: "", workspaceId: "mw" };
const RESOURCE = { type: "github_repo" as const, url: "http://code.example.invalid/a/b.git", branchHint: "master" };
const LOCAL_DIRECTORY = { type: "local_directory" as const, localPath: "D:\\work\\ops-bill-api" };

function fakeHost(options: { attachFails?: boolean; createReturnsProject?: boolean } = {}) {
  const commands: Array<{ name: string; input: unknown }> = [];
  let sequence = 0;
  const client = {
    async command(name: string, input: unknown) {
      commands.push({ name, input });
      const requestId = `req-${++sequence}`;
      if (name === "multica.execute") {
        const operation = input as MulticaOperation;
        if (operation.kind === "project.create") {
          receipts.set(requestId, options.createReturnsProject === false
            ? { operation: operation.kind, message: "created" }
            : { operation: operation.kind, message: "created", project: { ...PROJECT, id: "mp-new", name: operation.title } });
        } else if (operation.kind === "project.resource.add" && options.attachFails) {
          receipts.set(requestId, new Error("Request conflict: the server is away"));
        } else receipts.set(requestId, { operation: operation.kind, message: "ok" });
      } else receipts.set(requestId, { links: [], bindings: [] });
      return { requestId };
    },
  } as unknown as StudioClient;
  return { client, commands, writes: () => commands.filter(command => command.name === "multica.execute").map(command => (command.input as MulticaOperation).kind) };
}

const input = (client: StudioClient, overrides: Partial<Parameters<typeof linkProject>[0]> = {}) => ({
  client,
  mode: "create" as const,
  workspaceId: "ws-1" as never,
  multicaWorkspaceId: "mw",
  title: "ops-bill-api",
  resource: RESOURCE,
  localPath: LOCAL_DIRECTORY.localPath,
  save: vi.fn(async (): Promise<MulticaLinksReadModel> => ({ links: [], bindings: [] })),
  ...overrides,
});

beforeEach(() => receipts.clear());

describe("multicaLink helpers", () => {
  it("detects origin first, then any remote with a URL, and nothing without remotes", () => {
    const remotes: GitRemoteRecord[] = [
      { name: "upstream", fetchUrl: "http://code.example.invalid/up.git", pushUrl: "" },
      { name: "origin", fetchUrl: "http://code.example.invalid/a/b.git", pushUrl: "" },
    ];
    expect(detectLinkResource(remotes, "master")).toEqual(RESOURCE);
    expect(detectLinkResource([remotes[0]!], undefined)).toEqual({ type: "github_repo", url: "http://code.example.invalid/up.git" });
    expect(detectLinkResource([], "main")).toBeUndefined();
    expect(detectLinkResource(undefined, "main")).toBeUndefined();
  });

  it("finds a project by title regardless of case and surrounding space, and never for a blank title", () => {
    expect(findDuplicateProject([PROJECT], "  OPS-Bill-API ")).toBe(PROJECT);
    expect(findDuplicateProject([PROJECT], "another name")).toBeUndefined();
    expect(findDuplicateProject([PROJECT], "   ")).toBeUndefined();
  });

  it("never reports a negative open count and builds the project page like the issue link", () => {
    expect(openIssueCount(PROJECT)).toBe(3);
    expect(openIssueCount({ issueCount: 1, doneCount: 4 })).toBe(0);
    expect(multicaProjectUrl("https://multica.example/", "finance", "mp 1")).toBe("https://multica.example/finance/projects/mp%201");
    expect(multicaProjectUrl(null, "finance", "mp-1")).toBeUndefined();
    expect(multicaProjectUrl("https://multica.example", undefined, "mp-1")).toBeUndefined();
  });
});

describe("linkProject", () => {
  it("creates the project with its title alone, attaches the remote and local directory, then saves the link", async () => {
    const host = fakeHost();
    const steps: string[] = [];
    const params = input(host.client, { onStep: step => { steps.push(step); } });
    const result = await linkProject(params);

    expect(host.writes()).toEqual(["project.create", "project.resource.add", "project.resource.add"]);
    expect(host.commands[0]!.input).toEqual({ kind: "project.create", title: "ops-bill-api" });
    expect(host.commands[1]!.input).toEqual({ kind: "project.resource.add", projectId: "mp-new", url: RESOURCE.url, defaultBranchHint: "master" });
    expect(host.commands[2]!.input).toEqual({ kind: "project.resource.add", projectId: "mp-new", type: "local_directory", localPath: LOCAL_DIRECTORY.localPath });
    expect(steps).toEqual(["creating", "attaching"]);

    // The link goes through the store, not the CLI: the Host has no command for it.
    const save = vi.mocked(params.save);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0]![0]).toMatchObject({
      kind: "project", workspaceId: "ws-1", projectId: "mp-new", via: "created", resources: [RESOURCE, LOCAL_DIRECTORY],
    });
    expect(save.mock.calls[0]![0]).not.toHaveProperty("warnings");
    expect(result.warnings).toBeUndefined();
  });

  it("saves the link with warnings when a resource does not attach", async () => {
    const host = fakeHost({ attachFails: true });
    const params = input(host.client);
    const result = await linkProject(params);

    expect(result.warnings).toEqual(["remote", "local_directory"]);
    const saved = vi.mocked(params.save).mock.calls[0]![0] as unknown as Record<string, unknown>;
    expect(saved.warnings).toEqual(["remote", "local_directory"]);
    expect(saved.projectId).toBe("mp-new");
  });

  it("links an existing project without creating anything, and attaches the local directory always", async () => {
    const host = fakeHost();
    const plain = input(host.client, { mode: "existing", project: PROJECT, attachRemote: false });
    await linkProject(plain);
    expect(host.writes()).toEqual(["project.resource.add"]);
    expect(host.commands[0]!.input).toEqual({ kind: "project.resource.add", projectId: "mp-1", type: "local_directory", localPath: LOCAL_DIRECTORY.localPath });
    expect(vi.mocked(plain.save).mock.calls[0]![0]).toMatchObject({ kind: "project", projectId: "mp-1", via: "existing" });

    const second = fakeHost();
    const withRemote = input(second.client, { mode: "existing", project: PROJECT, attachRemote: true });
    await linkProject(withRemote);
    expect(second.writes()).toEqual(["project.resource.add", "project.resource.add"]);
    expect(second.commands[0]!.input).toMatchObject({ projectId: "mp-1", defaultBranchHint: "master" });
  });

  it("stops without saving when Multica returns no project", async () => {
    const host = fakeHost({ createReturnsProject: false });
    const save = vi.fn();
    await expect(linkProject(input(host.client, { save }))).rejects.toBeInstanceOf(MulticaLinkError);
    expect(host.commands.map(command => command.name)).toEqual(["multica.execute"]);
    expect(save).not.toHaveBeenCalled();
  });
});

describe("retryLinkResources", () => {
  it("runs only the attach that failed and saves the link again without the warning", async () => {
    const host = fakeHost();
    const save = vi.fn(async (): Promise<MulticaLinksReadModel> => ({ links: [], bindings: [] }));
    const stale: MulticaProjectLink = {
      workspaceId: "ws-1" as never, multicaWorkspaceId: "mw", projectId: "mp-1", via: "created", resources: [RESOURCE, LOCAL_DIRECTORY],
      warnings: ["remote"], createdAt: "2026-12-20T00:00:00.000Z", updatedAt: "2026-12-20T00:00:00.000Z",
    };

    const next = await retryLinkResources(host.client, stale, save);

    expect(host.writes()).toEqual(["project.resource.add"]);
    expect(host.commands[0]!.input).toMatchObject({ projectId: "mp-1", url: RESOURCE.url, defaultBranchHint: "master" });
    expect(next).not.toHaveProperty("warnings");
    expect(save).toHaveBeenCalledWith({ kind: "project", ...next });
  });

  it("retries a local directory that failed without touching the remote", async () => {
    const host = fakeHost();
    const save = vi.fn(async (): Promise<MulticaLinksReadModel> => ({ links: [], bindings: [] }));
    const stale: MulticaProjectLink = {
      workspaceId: "ws-1" as never, multicaWorkspaceId: "mw", projectId: "mp-1", via: "existing", resources: [RESOURCE, LOCAL_DIRECTORY],
      warnings: ["local_directory"], createdAt: "", updatedAt: "",
    };

    const next = await retryLinkResources(host.client, stale, save);

    expect(host.writes()).toEqual(["project.resource.add"]);
    expect(host.commands[0]!.input).toEqual({ kind: "project.resource.add", projectId: "mp-1", type: "local_directory", localPath: LOCAL_DIRECTORY.localPath });
    expect(next).not.toHaveProperty("warnings");
  });

  it("refuses when the link has nothing to retry", async () => {
    const host = fakeHost();
    const link = { workspaceId: "ws-1" as never, multicaWorkspaceId: "mw", projectId: "mp-1", via: "existing" as const, resources: [] as readonly MulticaLinkResource[], createdAt: "", updatedAt: "" };
    await expect(retryLinkResources(host.client, link, vi.fn())).rejects.toBeInstanceOf(MulticaLinkError);
    expect(host.commands).toEqual([]);
  });
});
