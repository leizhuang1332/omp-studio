import { describe, expect, it, vi } from "vitest";
import type { CommandRequestId, WorkspaceId } from "@omp-studio/client-contract";
import { gitClientDouble } from "../test/gitClientDouble";
import { cancelGitCommand, cloneIntoProject } from "./cloneIntoProject";

const workspaceId = "workspace-1" as WorkspaceId;

describe("cloneIntoProject", () => {
  it("clones into the selected folder and resolves the cloned path once the receipt lands", async () => {
    const { client, command, settle, listeners } = gitClientDouble();
    const onStarted = vi.fn();
    const pending = cloneIntoProject({
      client, workspaceId, url: "https://example.invalid/acme/widgets.git", parentPath: "libs", directoryName: undefined, fromBranch: undefined, toBranch: undefined, onStarted,
    });
    await vi.waitFor(() => expect(listeners.size).toBe(1));
    expect(command).toHaveBeenCalledWith("git.execute", {
      workspaceId, operation: { kind: "cloneInto", url: "https://example.invalid/acme/widgets.git", parentPath: "libs" },
    });
    expect(onStarted).toHaveBeenCalledWith("request-1");
    settle({ requestId: "request-1", status: "completed", result: { operation: "cloneInto", message: "Repository cloned", workspaceId, path: "libs/widgets" } });
    await expect(pending).resolves.toEqual({ path: "libs/widgets" });
  });

  it("sends the From and To branches only when they are given", async () => {
    const { client, command, settle, listeners } = gitClientDouble();
    const pending = cloneIntoProject({ client, workspaceId, url: "https://example.invalid/acme/widgets.git", parentPath: "libs", directoryName: undefined, fromBranch: "develop", toBranch: "feature/x" });
    await vi.waitFor(() => expect(listeners.size).toBe(1));
    expect(command).toHaveBeenCalledWith("git.execute", {
      workspaceId, operation: { kind: "cloneInto", url: "https://example.invalid/acme/widgets.git", parentPath: "libs", fromBranch: "develop", toBranch: "feature/x" },
    });
    settle({ requestId: "request-1", status: "completed", result: { operation: "cloneInto", message: "Repository cloned", path: "libs/widgets" } });
    await expect(pending).resolves.toEqual({ path: "libs/widgets" });
  });

  it("leaves the folder and the name to the Host when they are empty", async () => {
    const { client, command, settle, listeners } = gitClientDouble();
    const pending = cloneIntoProject({ client, workspaceId, url: "https://example.invalid/acme/widgets", parentPath: undefined, directoryName: undefined, fromBranch: undefined, toBranch: undefined });
    await vi.waitFor(() => expect(listeners.size).toBe(1));
    expect(command).toHaveBeenCalledWith("git.execute", { workspaceId, operation: { kind: "cloneInto", url: "https://example.invalid/acme/widgets" } });
    settle({ requestId: "request-1", status: "completed", result: { operation: "cloneInto", message: "Repository cloned", path: "widgets" } });
    await expect(pending).resolves.toEqual({ path: "widgets" });
  });

  it("sends a repository from the pool with its name and addresses instead of a typed URL", async () => {
    const { client, command, settle, listeners } = gitClientDouble();
    const onStarted = vi.fn();
    const repository = { name: "settle-engine", urlSsh: "ssh://git@git.example.invalid:2222/platform/settle-engine.git", urlHttp: "http://git.example.invalid/platform/settle-engine.git" };
    const pending = cloneIntoProject({ client, workspaceId, url: undefined, repository, parentPath: "libs", directoryName: undefined, fromBranch: "develop", toBranch: undefined, onStarted });
    await vi.waitFor(() => expect(listeners.size).toBe(1));
    expect(command).toHaveBeenCalledWith("git.execute", {
      workspaceId, operation: { kind: "cloneInto", repository, parentPath: "libs", fromBranch: "develop" },
    });
    expect(onStarted).toHaveBeenCalledWith("request-1");
    settle({ requestId: "request-1", status: "completed", result: { operation: "cloneInto", message: "Repository cloned", path: "libs/settle-engine", via: "http" } });
    await expect(pending).resolves.toEqual({ path: "libs/settle-engine", via: "http" });
  });

  it("omits empty repository addresses and sends skipSsh only when it is true", async () => {
    const { client, command, settle, listeners } = gitClientDouble();
    const skipped = cloneIntoProject({
      client, workspaceId, url: undefined, repository: { name: "order-center", urlSsh: "", urlHttp: "http://git.example.invalid/platform/order-center.git" },
      skipSsh: true, parentPath: undefined, directoryName: undefined, fromBranch: undefined, toBranch: undefined,
    });
    await vi.waitFor(() => expect(listeners.size).toBe(1));
    expect(command).toHaveBeenLastCalledWith("git.execute", {
      workspaceId, operation: { kind: "cloneInto", repository: { name: "order-center", urlHttp: "http://git.example.invalid/platform/order-center.git" }, skipSsh: true },
    });
    settle({ requestId: "request-1", status: "completed", result: { operation: "cloneInto", message: "Repository cloned", path: "order-center", via: "ssh" } });
    await expect(skipped).resolves.toEqual({ path: "order-center", via: "ssh" });

    const probed = cloneIntoProject({
      client, workspaceId, url: undefined, repository: { urlSsh: "ssh://git@git.example.invalid/platform/order-center.git" },
      skipSsh: false, parentPath: undefined, directoryName: undefined, fromBranch: undefined, toBranch: undefined,
    });
    await vi.waitFor(() => expect(listeners.size).toBe(1));
    expect(command).toHaveBeenLastCalledWith("git.execute", {
      workspaceId, operation: { kind: "cloneInto", repository: { urlSsh: "ssh://git@git.example.invalid/platform/order-center.git" } },
    });
    settle({ requestId: "request-2", status: "completed", result: { operation: "cloneInto", message: "Repository cloned", path: "order-center" } });
    await expect(probed).resolves.toEqual({ path: "order-center" });
  });

  it("rejects with the Host error when the clone fails", async () => {
    const { client, command, settle, listeners } = gitClientDouble();
    const pending = cloneIntoProject({ client, workspaceId, url: "https://example.invalid/acme/widgets", parentPath: "../outside", directoryName: undefined, fromBranch: undefined, toBranch: undefined });
    await vi.waitFor(() => expect(listeners.size).toBe(1));
    expect(command).toHaveBeenCalledTimes(1);
    const error = { code: "INVALID_ARGUMENT", message: "The clone destination is outside the project" };
    settle({ requestId: "request-1", status: "failed", error });
    await expect(pending).rejects.toEqual(error);
  });

  it("cancels a running clone by its request id", async () => {
    const { client, command, settle, listeners } = gitClientDouble();
    const pending = cancelGitCommand(client, workspaceId, "request-7" as CommandRequestId);
    await vi.waitFor(() => expect(listeners.size).toBe(1));
    expect(command).toHaveBeenCalledWith("git.execute", { workspaceId, operation: { kind: "cancel", requestId: "request-7" } });
    settle({ requestId: "request-1", status: "completed", result: { operation: "cancel", message: "Operation cancelled" } });
    await expect(pending).resolves.toBeUndefined();
  });
});
