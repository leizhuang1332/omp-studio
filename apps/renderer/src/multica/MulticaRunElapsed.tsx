import { useEffect, useState } from "react";
import { formatDuration, timestamp } from "./multicaRunActivity";

/**
 * How long a run has been going. The one-second clock belongs to this leaf, so
 * the panel around it does not re-render every second. `frozenAt` pins the
 * reading to one moment instead of ticking.
 */
export function MulticaRunElapsed({ startedAt, frozenAt }: {
  readonly startedAt: string;
  readonly frozenAt?: string | undefined;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (frozenAt !== undefined) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [frozenAt]);
  const end = frozenAt === undefined ? now : timestamp(frozenAt);
  return <time className="mi-run-elapsed" dateTime={startedAt}>{formatDuration(end - timestamp(startedAt))}</time>;
}
