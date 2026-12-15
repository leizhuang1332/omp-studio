import type { StudioClient } from "@omp-studio/client-contract";
import { MulticaPagePane } from "./MulticaPagePane";
import "./multica.css";

/** Global Multica destination, reached from the left rail beside the workbench modes. */
export default function MulticaPage({ client }: { client: StudioClient }) {
  return <div className="multica-page"><MulticaPagePane client={client} visible /></div>;
}
