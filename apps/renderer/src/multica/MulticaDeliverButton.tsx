import { useState } from "react";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import { issueBindingBySession, multicaLinks, useMulticaLinks } from "./multicaLinksStore";
import { MulticaDeliverDialog } from "./MulticaDeliverDialog";
import "./multicaLink.css";

/**
 * The conversation header's way to report a claimed issue back to Multica.
 *
 * It is there as soon as the conversation exists and until the issue is
 * delivered. While the conversation is still working the button waits: the
 * report describes a result.
 */
export function MulticaDeliverButton({ sessionId, running }: { sessionId: string | undefined; running: boolean }) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const binding = issueBindingBySession(useMulticaLinks(), sessionId);
  const [open, setOpen] = useState(false);
  const client = multicaLinks().client;
  if (!binding || binding.deliveredAt !== undefined) return null;
  const label = zh ? `交付 ${binding.issueKey} 到 Multica` : `Deliver ${binding.issueKey} to Multica`;
  return <>
    <button type="button" className="dock-icon-button mi-deliver-button" aria-label={label} data-tip={running
      ? (zh ? "回合结束后可以交付" : "Deliver once the turn has finished") : label}
      disabled={running} onClick={() => setOpen(true)}><Icon name="issue" extra="sm" /></button>
    {open && client ? <MulticaDeliverDialog client={client} binding={binding} onClose={() => setOpen(false)} /> : null}
  </>;
}
