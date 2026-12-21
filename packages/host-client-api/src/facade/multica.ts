import type { ClientCommandAccepted, ClientCommandRequest, ClientQueryRequest, ClientQueryResponse, CommandName, QueryName } from "@omp-studio/client-contract";
import { unavailableError, type FacadeContext } from "./shared.js";

const QUERY_NAMES: ReadonlySet<QueryName> = new Set([
  "multica.appUrl.get", "multica.status.get", "multica.workspaces.list",
  "multica.projects.list", "multica.issues.list", "multica.issues.get",
  "multica.issues.comments.list", "multica.agents.list", "multica.squads.list",
  "multica.members.list", "multica.runtimes.list", "multica.issues.runs",
  "multica.labels.list", "multica.issues.labels.list", "multica.issues.subscribers.list",
  "multica.issues.pullRequests.list", "multica.issues.runMessages.list",
  "multica.settings.get",
  "multica.links.list",
]);

const COMMAND_NAMES: ReadonlySet<CommandName> = new Set([
  "multica.execute", "multica.settings.set",
  "multica.links.set", "multica.links.remove",
]);

/** Host-owned Multica CLI reads and writes. Tokens and argv stay in the Host. */
export class MulticaFacade {

  readonly #context: FacadeContext;

  constructor(context: FacadeContext) {
    this.#context = context;
  }

  handlesQuery(name: QueryName): boolean {
    return QUERY_NAMES.has(name);
  }

  handlesCommand(name: CommandName): boolean {
    return COMMAND_NAMES.has(name);
  }

  bindEvents(): void {
    this.#context.subscriptions.multicaProgress = this.#context.options.multica?.onProgress?.((progress) => {
      this.#context.bus.emit({ kind: "operation.progress", progress });
    });
  }

  async query(request: ClientQueryRequest): Promise<ClientQueryResponse> {
    const service = this.#context.options.multica;
    if (!service) throw unavailableError("Multica is unavailable on this Host");
    let result: unknown;
    switch (request.queryName) {
      case "multica.appUrl.get": result = await service.appUrl(); break;
      case "multica.status.get": result = await service.status(request.input as never); break;
      case "multica.workspaces.list": result = await service.workspaces(); break;
      case "multica.projects.list": result = await service.projects(request.input as never); break;
      case "multica.issues.list": result = await service.issues(request.input as never); break;
      case "multica.issues.get": result = await service.issue(request.input as never); break;
      case "multica.issues.comments.list": result = await service.comments(request.input as never); break;
      case "multica.agents.list": result = await service.agents(request.input as never); break;
      case "multica.squads.list": result = await service.squads(request.input as never); break;
      case "multica.members.list": result = await service.members(request.input as never); break;
      case "multica.runtimes.list": result = await service.runtimes(request.input as never); break;
      case "multica.issues.runs": result = await service.runs(request.input as never); break;
      case "multica.labels.list": result = await service.labels(request.input as never); break;
      case "multica.issues.labels.list": result = await service.issueLabels(request.input as never); break;
      case "multica.issues.subscribers.list": result = await service.subscribers(request.input as never); break;
      case "multica.issues.pullRequests.list": result = await service.pullRequests(request.input as never); break;
      case "multica.issues.runMessages.list": result = await service.runMessages(request.input as never); break;
      case "multica.settings.get": result = await service.settings(); break;
      case "multica.links.list": result = await service.links(); break;
      default: throw unavailableError("Multica is unavailable on this Host");
    }
    return { ok: true, queryName: request.queryName, result } as ClientQueryResponse;
  }

  async command(request: ClientCommandRequest): Promise<ClientCommandAccepted> {
    const service = this.#context.options.multica;
    if (!service) throw unavailableError("Multica is unavailable on this Host");
    if (request.commandName === "multica.execute") {
      return this.#context.commandLocalTask(request as ClientCommandRequest<"multica.execute">,
        () => service.execute(request.input as never, request.requestId));
    }
    if (request.commandName === "multica.settings.set") {
      return this.#context.commandLocalTask(request as ClientCommandRequest<"multica.settings.set">,
        () => service.setSettings(request.input as never));
    }
    if (request.commandName === "multica.links.set") {
      return this.#context.commandLocalTask(request as ClientCommandRequest<"multica.links.set">,
        () => service.setLink(request.input as never));
    }
    if (request.commandName === "multica.links.remove") {
      return this.#context.commandLocalTask(request as ClientCommandRequest<"multica.links.remove">,
        () => service.removeLink(request.input as never));
    }
    throw unavailableError("Multica is unavailable on this Host");
  }
}
