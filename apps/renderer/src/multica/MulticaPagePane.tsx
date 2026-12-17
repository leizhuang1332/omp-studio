import { useCallback, useEffect, useRef, useState } from "react";
import type { QueryResult, StudioClient } from "@omp-studio/client-contract";
import { ManagedBrowserPane, useChatBrowser } from "../browser/ManagedBrowserPane";
import { useI18n } from "../i18n";
import { hostErrorMessage } from "../hostError";
import { Icon } from "../icons";
import { MulticaPagePreview } from "../preview/MulticaPagePreview";
import { usePreviewMode } from "../preview/PreviewContext";
import { MULTICA_OPEN_EVENT, consumePendingMulticaUrl } from "./multicaNavigation";
import "./multica.css";

/** Fixed identities: the panel always owns the same browser session and space. */
export const MULTICA_BROWSER_SESSION = "multica";
export const MULTICA_SPACE_ID = "multica";
export const MULTICA_SPACE_NAME = "Multica";

type AppUrlReadModel = QueryResult<"multica.appUrl.get">;

/** Multica web app in its own managed-browser page. */
export function MulticaPagePane({ client, visible }: { client: StudioClient; visible: boolean }) {
  const { preview, marks } = usePreviewMode();
  return preview ? <MulticaPagePreview marks={marks} /> : <MulticaBrowserPage client={client} visible={visible} />;
}

function MulticaBrowserPage({ client, visible }: { client: StudioClient; visible: boolean }) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const copy = (cn: string, en: string) => zh ? cn : en;
  const { session, snap } = useChatBrowser(MULTICA_BROWSER_SESSION);
  const [appUrl, setAppUrl] = useState<AppUrlReadModel | undefined>(undefined);
  const [spaceReady, setSpaceReady] = useState(false);
  const [targetUrl, setTargetUrl] = useState<string | null>(() => consumePendingMulticaUrl());
  const attempted = useRef<string | null>(null);

  useEffect(() => {
    const openIssue = (event: Event) => {
      consumePendingMulticaUrl();
      const url = (event as CustomEvent<{ url?: unknown }>).detail?.url;
      if (typeof url === "string" && url !== "") setTargetUrl(url);
    };
    window.addEventListener(MULTICA_OPEN_EVENT, openIssue);
    return () => window.removeEventListener(MULTICA_OPEN_EVENT, openIssue);
  }, []);

  useEffect(() => {
    let live = true;
    void client.query("multica.appUrl.get", {}).then(
      result => { if (live) setAppUrl(result); },
      cause => { if (live) setAppUrl({ url: null, source: null, error: hostErrorMessage(cause, copy("Multica 配置读取失败", "Could not read the Multica configuration")) }); },
    );
    return () => { live = false; };
  }, [client, zh]);

  const url = appUrl?.url ?? null;

  // Create the fixed space before the first page lands in it.
  useEffect(() => {
    if (!session || !url || spaceReady) return;
    let live = true;
    void session.execute({ action: "space-ensure", spaceId: MULTICA_SPACE_ID, name: MULTICA_SPACE_NAME })
      .then(state => { if (live && state) setSpaceReady(true); });
    return () => { live = false; };
  }, [session, url, spaceReady]);

  const page = snap.state?.pages.find(candidate => candidate.spaceId === MULTICA_SPACE_ID);
  const busy = snap.busy.includes("");

  const open = useCallback(async () => {
    if (!session || !url || snap.busy.includes("")) return;
    await session.create(url, { spaceId: MULTICA_SPACE_ID, app: "embedded" });
  }, [session, url, snap.busy]);

  // One automatic open per resolved URL; a page the user closed stays closed.
  useEffect(() => {
    if (!session || !url || !spaceReady || page || !snap.state || targetUrl !== null) return;
    if (attempted.current === url) return;
    attempted.current = url;
    void open();
  }, [session, url, spaceReady, page, snap.state, snap.busy, open, targetUrl]);

  // A request from the issue workbench lands on that issue in the same page.
  useEffect(() => {
    if (!session || !url || !spaceReady || targetUrl === null || snap.busy.length > 0) return;
    if (!page && !snap.state) return;
    const target = targetUrl;
    if (page?.url === target) {
      setTargetUrl(null);
      return;
    }
    setTargetUrl(null);
    attempted.current = url;
    if (page) void session.execute({ action: "navigate", pageId: page.id, url: target });
    else void session.create(target, { spaceId: MULTICA_SPACE_ID, app: "embedded" });
  }, [session, url, spaceReady, targetUrl, page, snap.state, snap.busy.length]);

  // Keep the Multica page as the active tab of its session.
  useEffect(() => {
    if (session && page && snap.state?.activePageId !== page.id) void session.select(page.id);
  }, [session, page?.id, snap.state?.activePageId]);

  if (appUrl === undefined) return <MulticaState icon="globe" title={copy("正在读取 Multica 配置…", "Reading the Multica configuration…")} />;
  if (url === null) {
    return <MulticaState icon="alert" title={copy("未配置 Multica 地址", "No Multica address configured")}
      detail={appUrl.error ?? copy("请先登录 Multica CLI 或桌面端。", "Sign in with the Multica CLI or desktop app first.")} />;
  }
  if (!session) return <MulticaState icon="globe" title={copy("当前连接不支持内置浏览器", "The built-in browser is unavailable on this connection")} />;
  if (!snap.state) {
    return snap.readFailed
      ? <MulticaState icon="alert" title={copy("无法读取浏览器状态", "Could not read the browser state")} detail={snap.error} action={{ label: copy("重试", "Retry"), run: () => void session.read() }} />
      : <MulticaState icon="globe" title={copy("正在加载…", "Loading…")} />;
  }
  if (page) return <ManagedBrowserPane client={client} sessionId={MULTICA_BROWSER_SESSION} pageId={page.id} visible={visible} toolbar={false} />;
  if (busy) return <MulticaState icon="globe" title={copy("正在打开 Multica…", "Opening Multica…")} />;
  return <MulticaState icon="globe" title={copy("Multica 页面已关闭", "The Multica page is closed")}
    detail={snap.error || copy("重新打开会在同一空间恢复这个站点。", "Reopening restores this site in the same space.")}
    action={{ label: copy("打开 Multica", "Open Multica"), run: () => void open() }} />;
}

function MulticaState({ icon, title, detail, action }: {
  icon: "globe" | "alert";
  title: string;
  detail?: string;
  action?: { label: string; run: () => void };
}) {
  return <section className="multica multica-state" role="status">
    <span className="multica-state-icon"><Icon name={icon} /></span>
    <strong>{title}</strong>
    {detail ? <p>{detail}</p> : null}
    {action ? <button type="button" className="btn small outline" onClick={action.run}>{action.label}</button> : null}
  </section>;
}
