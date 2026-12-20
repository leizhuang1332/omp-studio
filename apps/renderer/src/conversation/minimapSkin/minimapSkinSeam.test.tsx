import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RuntimeEpoch, SessionId } from "@omp-studio/studio-protocol";
import { en } from "../../i18n/locales/en";
import { zh } from "../../i18n/locales/zh";
import { ConversationPane } from "../ConversationPane";
import type { ConversationSnapshot } from "../conversationEngine";
import { SWITCH_REVEAL_MS, SWITCH_SETTLE_FRAMES } from "../conversationSwitchPhase";
import { resetConversation, type HydrateStatus, type TimelineRow } from "../conversationViewModel";
import { readMinimapSkinEnabled } from "./minimapSkinPreference";

const ROWS: TimelineRow[] = [
  { type: "user", itemId: "seam-u1", createdAt: "t1", text: "帮我修一下登录页" },
  { type: "assistant", itemId: "seam-a1", createdAt: "t2", segments: [{ type: "text", key: "k1", text: "好的。" }], status: "completed" },
];

function snapshot(rows: readonly TimelineRow[]): ConversationSnapshot {
  const identity = { sessionId: "seam-session" as SessionId, runtimeEpoch: 1 as RuntimeEpoch };
  return { state: resetConversation(0, identity, "ready" as HydrateStatus), rows, demo: false, loadingOlder: false, identityKey: "seam-session:1:" };
}

/** 走完会话切换的 settling → revealing：小地图行要等正文可画之后才有。 */
function mountPane(): HTMLElement {
  const view = render(<ConversationPane snapshot={snapshot(ROWS)} onLoadOlder={() => undefined} />);
  act(() => { vi.advanceTimersByTime(SWITCH_SETTLE_FRAMES * 20); });
  act(() => { vi.advanceTimersByTime(SWITCH_REVEAL_MS); });
  return view.container;
}

function leafKeys(value: object, prefix = ""): string[] {
  return Object.entries(value).flatMap(([key, child]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    return typeof child === "object" && child !== null ? leafKeys(child, path) : [path];
  }).sort();
}

describe("对话小地图换皮接缝", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    window.localStorage.removeItem("omp.fork.minimapSkin");
  });

  it("ConversationPane 渲染的是上游小地图加皮肤标记，两者都在", () => {
    vi.useFakeTimers();
    const container = mountPane();
    expect(container.querySelector(".minimap")).not.toBeNull();
    expect(container.querySelector(".ms-scope")).not.toBeNull();
  });

  it("回退开关关闭时只剩上游小地图", () => {
    vi.useFakeTimers();
    window.localStorage.setItem("omp.fork.minimapSkin", "off");
    const container = mountPane();
    expect(container.querySelector(".minimap")).not.toBeNull();
    expect(container.querySelector(".ms-scope")).toBeNull();
  });

  it("forkExt.minimapSkin 在中英词典里键一致", () => {
    expect(leafKeys(en.forkExt.minimapSkin)).toEqual(leafKeys(zh.forkExt.minimapSkin));
  });

  it("回退开关默认开启，只有 off 关闭；读不到存储按开启处理", () => {
    expect(readMinimapSkinEnabled(undefined)).toBe(true);
    expect(readMinimapSkinEnabled({ getItem: () => null })).toBe(true);
    expect(readMinimapSkinEnabled({ getItem: () => "on" })).toBe(true);
    expect(readMinimapSkinEnabled({ getItem: () => "off" })).toBe(false);
    expect(readMinimapSkinEnabled({ getItem: () => { throw new Error("blocked"); } })).toBe(true);
  });
});
