import { useOptionalDock } from "../dock/DockContext";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import { isDeliveredBinding } from "./multicaDeliver";
import { issueBindingBySession, multicaLinks, useMulticaLinks } from "./multicaLinksStore";
import { openMulticaDeliver } from "./multicaDeliverWindow";
import "./multicaLink.css";

/**
 * The conversation header's way to report a claimed issue back to Multica.
 *
 * It is there as soon as the conversation exists and until the issue is
 * delivered. While the conversation is still working the button waits: the
 * report describes a result. The delivery itself opens the native dock window
 * `multica-deliver`, the same way claiming opens `multica-claim`.
 */
export function MulticaDeliverButton({ sessionId, running }: { sessionId: string | undefined; running: boolean }) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const binding = issueBindingBySession(useMulticaLinks(), sessionId);
  const dock = useOptionalDock();
  if (!binding || isDeliveredBinding(binding)) return null;
  const label = zh ? `交付 ${binding.issueKey} 到 Multica` : `Deliver ${binding.issueKey} to Multica`;
  const open = () => {
    const client = multicaLinks().client;
    if (!client) return;
    openMulticaDeliver(dock?.store, binding, client);
  };
  return <button type="button" className="dock-icon-button mi-deliver-button" aria-label={label} data-tip={running
    ? (zh ? "回合结束后可以交付" : "Deliver once the turn has finished") : label}
    disabled={running} onClick={open}><Icon name="issue" extra="sm" /></button>;
}
