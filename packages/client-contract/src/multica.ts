/**
 * Multica app URL facts. The Host never returns credentials: `url` is the
 * browser-facing app origin only, and `source` names which local config
 * supplied it so the Renderer can explain where the address came from.
 */
export type MulticaAppUrlSource = "env" | "cli-config" | "desktop-config";

export interface MulticaAppUrlReadModel {
  readonly url: string | null;
  readonly source: MulticaAppUrlSource | null;
  /** Human-readable reason when no usable http(s) URL was found. */
  readonly error?: string;
}
