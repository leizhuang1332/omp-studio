import { useDock } from "../dock/DockContext";
import { MulticaDeliverDialog } from "./MulticaDeliverDialog";
import { useMulticaLinks } from "./multicaLinksStore";
import { multicaDeliverWindow, useMulticaDeliverTarget } from "./multicaDeliverWindow";

/** Content of the dock focus window `multica-deliver`, registered once by WorkbenchCanvas. */
export function MulticaDeliverHost() {
  const target = useMulticaDeliverTarget();
  const dock = useDock();
  const links = useMulticaLinks();
  if (target === undefined) return null;
  const live = links.bindings.find(entry => entry.issueId === target.binding.issueId) ?? target.binding;
  const close = () => {
    multicaDeliverWindow.close();
    dock.store.dispatch({ type: "hide", panels: ["multica-deliver"] });
  };
  return <MulticaDeliverDialog key={target.serial} client={target.client} binding={live} onClose={close}
    {...(target.onIssueChanged === undefined ? {} : { onIssueChanged: target.onIssueChanged })} />;
}
