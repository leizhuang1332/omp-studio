import { useState } from "react";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import "../multica/multica.css";

/**
 * Stand-in Multica surface for preview mode. Static local markup: pressing
 * anything only changes this window's state, never the Host.
 */
export function MulticaPagePreview({ marks }: { marks: boolean }) {
  const zh = useI18n().resolvedLanguage === "zh";
  const [selected, setSelected] = useState(0);
  const issues = zh
    ? ["结算批次重跑失败", "导出对账单缺少签名", "对账差异原因归类", "回调重试策略调整"]
    : ["Settlement batch retry fails", "Exported statement is unsigned", "Classify reconciliation differences", "Tune callback retry policy"];
  return <section className="multica multica-preview" aria-label={zh ? "Multica 演示页" : "Multica demo page"}>
    <header className="multica-head">
      <span className="multica-mark" aria-hidden="true"><Icon name="globe" extra="sm" /></span>
      <strong>Multica</strong>
      <span className="multica-url">multica-inner.yunlu-tech.cn</span>
      {marks ? <span className="chip gray xs">{zh ? "演示" : "Demo"}</span> : null}
    </header>
    <div className="multica-body">
      <nav className="multica-nav" aria-label={zh ? "Multica 视图" : "Multica views"}>
        <span className="is-active">{zh ? "我的任务" : "My issues"}</span>
        <span>{zh ? "项目" : "Projects"}</span>
        <span>{zh ? "代理" : "Agents"}</span>
      </nav>
      <ul className="multica-list">
        {issues.map((title, index) => <li key={title}>
          <button type="button" className={`multica-issue${index === selected ? " is-active" : ""}`} aria-pressed={index === selected} onClick={() => setSelected(index)}>
            <span className={`multica-dot multica-dot-${index % 3}`} aria-hidden="true" />
            <span className="multica-issue-title">{title}</span>
            <span className="multica-issue-state">{index === selected ? (zh ? "进行中" : "In progress") : (zh ? "待处理" : "Todo")}</span>
          </button>
        </li>)}
      </ul>
    </div>
    {marks ? <p className="multica-hint">{zh ? "演示数据；真实页面在预览关闭后打开。" : "Demo data; the real page opens when preview is off."}</p> : null}
  </section>;
}
