/** Shared constants and wire types for the Multica web page bridge. */
export const MULTICA_BRIDGE_CHANNELS = {
  pickDirectory: "omp-studio:multica-bridge:pick-directory",
  validateDirectory: "omp-studio:multica-bridge:validate-directory",
  daemonStatus: "omp-studio:multica-bridge:daemon-status",
} as const;

/** Fixed identities owned by the Multica global page (see apps/renderer/src/multica/MulticaPagePane.tsx). */
export const MULTICA_BROWSER_SESSION = "multica";
export const MULTICA_BROWSER_SPACE_ID = "multica";

export const MULTICA_BRIDGE_PRELOAD_FILE = "multica-bridge-preload.cjs";

export type MulticaDirectoryPickResult =
  | { readonly ok: true; readonly path: string; readonly basename: string }
  | { readonly ok: false; readonly reason: "cancelled" | "no_window" | "error"; readonly error?: string };

export type MulticaDirectoryValidationReason =
  | "not_absolute"
  | "not_a_directory"
  | "not_found"
  | "not_readable"
  | "not_writable"
  | "error";

export type MulticaDirectoryValidationResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: MulticaDirectoryValidationReason; readonly error?: string };

/** Shape consumed by the Multica web page's `useLocalDaemonStatus`. */
export interface MulticaDaemonStatus {
  readonly state: "running" | "starting" | "stopped";
  readonly daemonId: string | null;
  readonly deviceName: string | null;
}
