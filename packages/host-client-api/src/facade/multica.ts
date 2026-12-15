import type { ClientQueryRequest, ClientQueryResponse, QueryName } from "@omp-studio/client-contract";
import { unavailableError, type FacadeContext } from "./shared.js";

const QUERY_NAMES: ReadonlySet<QueryName> = new Set(["multica.appUrl.get"]);

/** Host-resolved Multica app URL. Reads local config only; no CLI subprocess. */
export class MulticaFacade {

  readonly #context: FacadeContext;

  constructor(context: FacadeContext) {
    this.#context = context;
  }

  handlesQuery(name: QueryName): boolean {
    return QUERY_NAMES.has(name);
  }

  async query(request: ClientQueryRequest): Promise<ClientQueryResponse> {
    const service = this.#context.options.multica;
    if (!service) throw unavailableError("Multica is unavailable on this Host");
    return { ok: true, queryName: request.queryName, result: await service.appUrl() } as ClientQueryResponse;
  }
}
