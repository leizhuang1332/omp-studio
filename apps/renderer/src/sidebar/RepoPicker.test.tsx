import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useState, type ComponentProps } from "react";
import type { RepoPoolEntry } from "../../../desktop/src/repo-pool-shared";
import { I18nProvider } from "../i18n";
import { RepoPicker, type RepoPickerProps } from "./RepoPicker";

afterEach(cleanup);

const POOL: RepoPoolEntry[] = [
  { id: "a", name: "order-center", urlSsh: "ssh://git@git.example.invalid:2222/platform/order-center.git", urlHttp: "http://git.example.invalid/platform/order-center.git", description: "order domain service" },
  { id: "b", name: "settle-engine", urlSsh: "ssh://git@git.example.invalid:2222/platform/settle-engine.git", urlHttp: "http://git.example.invalid/platform/settle-engine.git" },
  { id: "c", name: "invoice-service", urlHttp: "http://git.example.invalid/platform/invoice-service.git", description: "invoice issuing and retry" },
];
const POOL_READY = { entries: POOL, error: undefined, available: true };

type Overrides = Partial<Omit<ComponentProps<typeof RepoPicker>, "value" | "text">>;

/** 受控的仓库字段，外面套一层对话框：`onKeyDown` 记录冒泡上来的按键，相当于对话框自己的 Esc / Tab 处理。 */
function Frame({ language, bubbled, overrides }: { language: "zh" | "en"; bubbled: string[]; overrides: Overrides }) {
  return <I18nProvider forcedLanguage={language}>
    <div role="dialog" onKeyDown={(event) => { bubbled.push(event.key); }}>
      <Harness overrides={overrides} />
    </div>
  </I18nProvider>;
}

function Harness({ overrides }: { overrides: Overrides }) {
  const [value, setValue] = useState<readonly RepoPoolEntry[]>([]);
  const [text, setText] = useState("");
  return <>
    <RepoPicker id="repo" pool={POOL_READY} value={value} onChange={setValue} text={text} onTextChange={setText}
      describedBy="repo-hint" {...overrides} />
    <span data-testid="value">{value.map((entry) => entry.name).join(",")}</span>
    <p id="repo-hint">提示</p>
  </>;
}

function mount(overrides: Overrides = {}) {
  const bubbled: string[] = [];
  const view = render(<Frame language="zh" bubbled={bubbled} overrides={overrides} />);
  return { ...view, bubbled, switchLanguage: (language: "zh" | "en") => view.rerender(<Frame language={language} bubbled={bubbled} overrides={overrides} />) };
}

const combobox = () => screen.getByRole("combobox") as HTMLInputElement;
const listbox = () => screen.getByRole("listbox");
const option = (name: string) => within(listbox()).getByRole("option", { name: new RegExp(name) });
const optionTexts = () => within(listbox()).getAllByRole("option").map((item) => item.textContent);
const picked = (count: number, language = "zh") => screen.getByRole("list", { name: language === "zh" ? `已选（${count}）` : `Selected (${count})` });
const names = (list: HTMLElement) => within(list).queryAllByRole("listitem").map((item) => item.textContent).join("|");
const toggle = () => document.querySelector(".repo-picker-toggle") as HTMLButtonElement;
const value = () => screen.getByTestId("value").textContent;

it("opens on focus and on the ▾ button, listing every repository inside the dialog", () => {
  mount();
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(combobox().getAttribute("aria-expanded")).toBe("false");

  fireEvent.focus(combobox());
  expect(combobox().getAttribute("aria-expanded")).toBe("true");
  const list = listbox();
  expect(list.id).toBe(combobox().getAttribute("aria-controls"));
  expect(list.getAttribute("aria-multiselectable")).toBe("true");
  expect(combobox().getAttribute("aria-autocomplete")).toBe("list");
  expect(list.closest("[role='dialog']")).not.toBeNull();
  const options = within(list).getAllByRole("option");
  expect(options.map((item) => item.textContent)).toEqual(["order-centerorder domain service", "settle-engine", "invoice-serviceinvoice issuing and retry"]);
  // 选项和 × 都不进 Tab 序列，列表里也没有按钮：对话框的 Tab 圈定（button:enabled, input:enabled）不受影响。
  expect(options.every((item) => item.tabIndex === -1)).toBe(true);
  expect(within(list).queryByRole("button")).toBeNull();

  fireEvent.keyDown(combobox(), { key: "Escape" });
  expect(screen.queryByRole("listbox")).toBeNull();
  fireEvent.click(toggle());
  expect(listbox()).not.toBeNull();
  fireEvent.click(toggle());
  expect(screen.queryByRole("listbox")).toBeNull();
});

it("filters by name and by either address while the user types", () => {
  mount();
  fireEvent.change(combobox(), { target: { value: "INVOICE" } });
  expect(optionTexts()).toEqual(["invoice-serviceinvoice issuing and retry"]);
  fireEvent.change(combobox(), { target: { value: "settle-engine.git" } });
  expect(optionTexts()).toEqual(["settle-engine"]);
  fireEvent.change(combobox(), { target: { value: "no such repository" } });
  expect(within(listbox()).queryByRole("option")).toBeNull();
  expect(screen.getByText("没有匹配的仓库")).not.toBeNull();
});

it("links the two panes: checking adds to 已选, unchecking or × removes", () => {
  mount();
  fireEvent.focus(combobox());
  fireEvent.click(option("order-center"));
  expect(option("order-center").getAttribute("aria-selected")).toBe("true");
  expect(names(picked(1))).toBe("order-center");
  fireEvent.click(option("settle-engine"));
  expect(names(picked(2))).toBe("order-center|settle-engine");

  const remove = within(picked(2)).getByRole("button", { name: "移除 order-center" }) as HTMLButtonElement;
  expect(remove.tabIndex).toBe(-1);
  fireEvent.click(remove);
  expect(names(picked(1))).toBe("settle-engine");
  expect(option("order-center").getAttribute("aria-selected")).toBe("false");

  fireEvent.click(option("settle-engine"));
  expect(names(picked(0))).toBe("");
  expect(value()).toBe("");
});

it("closes on Esc or Tab, and Esc is kept away from the dialog while the panel is open", () => {
  const view = mount();
  fireEvent.focus(combobox());
  expect(fireEvent.keyDown(combobox(), { key: "Escape" })).toBe(false);
  expect(screen.queryByRole("listbox")).toBeNull();
  // Esc 被面板拦下：对话框自己的 Esc（关闭弹窗）没有收到。
  expect(view.bubbled).toEqual([]);
  fireEvent.keyDown(combobox(), { key: "Escape" });
  expect(view.bubbled).toEqual(["Escape"]);

  fireEvent.click(combobox());
  expect(listbox()).not.toBeNull();
  // Tab 收起面板但不拦截：对话框的 Tab 圈定照常接手。
  expect(fireEvent.keyDown(combobox(), { key: "Tab" })).toBe(true);
  expect(view.bubbled).toEqual(["Escape", "Tab"]);
  expect(screen.queryByRole("listbox")).toBeNull();
});

it("closes on a pointerdown outside the field and the panel, and stays open for one inside", () => {
  mount();
  fireEvent.focus(combobox());
  fireEvent.pointerDown(screen.getByRole("dialog"));
  expect(screen.queryByRole("listbox")).toBeNull();
  fireEvent.focus(combobox());
  fireEvent.pointerDown(option("order-center"));
  expect(listbox()).not.toBeNull();
  fireEvent.pointerDown(document.body);
  expect(screen.queryByRole("listbox")).toBeNull();
});

it("keeps focus in the input and stays open while a non-focusable part of the panel is pressed", () => {
  const { container } = mount();
  fireEvent.focus(combobox());
  const dialog = screen.getByRole("dialog");
  const panel = document.querySelector(".repo-picker-panel") as HTMLElement;
  // 按住滚动条或留白：mousedown 被拦下，焦点不会落到对话框表单上。
  expect(fireEvent.mouseDown(panel)).toBe(false);
  // 焦点即便被挪到对话框上（表单 tabIndex=-1 会接住焦点），也不算点到外面。
  fireEvent.focusIn(dialog);
  expect(listbox()).not.toBeNull();
  // 焦点落到面板外的控件上才收起。
  const other = document.createElement("input");
  container.appendChild(other);
  fireEvent.focusIn(other);
  expect(screen.queryByRole("listbox")).toBeNull();
});

it("scrolls the active option into view for ↑ ↓ but not for hovering", () => {
  const scrollIntoView = vi.fn();
  Object.defineProperty(Element.prototype, "scrollIntoView", { configurable: true, writable: true, value: scrollIntoView });
  try {
    mount();
    fireEvent.focus(combobox());
    expect(option("order-center").getAttribute("data-tip")).toBe("order-center");
    fireEvent.pointerMove(option("invoice-service"));
    expect(option("invoice-service").hasAttribute("data-active")).toBe(true);
    // 悬浮让活动项变化时不滚动，否则会和滚轮抢位置。
    expect(scrollIntoView).not.toHaveBeenCalled();
    fireEvent.keyDown(combobox(), { key: "ArrowDown" });
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
  } finally {
    // jsdom 本身没有 scrollIntoView，删掉测试桩即可。
    const proto = Element.prototype as { scrollIntoView?: unknown };
    delete proto.scrollIntoView;
  }
});

it("shows the selection as removable chips while the panel is closed", () => {
  mount();
  fireEvent.focus(combobox());
  fireEvent.click(option("order-center"));
  fireEvent.click(option("invoice-service"));
  // 展开时已选在右栏，不再重复报一遍标签。
  expect(screen.getAllByRole("list", { name: "已选（2）" })).toHaveLength(1);
  // 名字太长被省略时，悬浮提示里给全名。
  expect(within(screen.getByRole("list", { name: "已选（2）" })).getAllByRole("listitem")[0]?.getAttribute("data-tip")).toBe("order-center");

  fireEvent.keyDown(combobox(), { key: "Escape" });
  expect(screen.queryByRole("listbox")).toBeNull();
  const chips = picked(2);
  expect(names(chips)).toBe("order-center|invoice-service");
  expect(chips.querySelectorAll("[data-tip='invoice-service']")).toHaveLength(1);
  const remove = within(chips).getByRole("button", { name: "移除 invoice-service" }) as HTMLButtonElement;
  expect(remove.tabIndex).toBe(-1);
  fireEvent.click(remove);
  expect(names(picked(1))).toBe("order-center");
  expect(value()).toBe("order-center");
  expect(combobox().placeholder).toBe("已选 1 个仓库，输入关键字可继续筛选");
});

it("moves the active option with ↑ ↓ and toggles it with Enter and Space", () => {
  mount();
  fireEvent.keyDown(combobox(), { key: "ArrowDown" });
  expect(option("order-center").hasAttribute("data-active")).toBe(true);
  expect(combobox().getAttribute("aria-activedescendant")).toBe(option("order-center").id);
  fireEvent.keyDown(combobox(), { key: "ArrowDown" });
  expect(option("settle-engine").hasAttribute("data-active")).toBe(true);
  expect(combobox().getAttribute("aria-activedescendant")).toBe(option("settle-engine").id);
  expect(fireEvent.keyDown(combobox(), { key: "Enter" })).toBe(false);
  expect(option("settle-engine").getAttribute("aria-selected")).toBe("true");
  expect(value()).toBe("settle-engine");
  fireEvent.keyDown(combobox(), { key: " " });
  expect(option("settle-engine").getAttribute("aria-selected")).toBe("false");
  expect(value()).toBe("");
});

it("offers only the link to the repository pool settings when the pool is empty", () => {
  const view = mount({ pool: { entries: [], error: undefined, available: true } });
  fireEvent.focus(combobox());
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(combobox().getAttribute("aria-controls")).toBeNull();
  const manage = screen.getByRole("button", { name: "管理仓库池…" });
  expect(manage.closest(".repo-picker-panel")?.textContent).toBe("管理仓库池…");
  fireEvent.click(manage);
  expect(sessionStorage.getItem("omp.settingsIntent")).toBe('{"group":"repoPool"}');
  expect(screen.queryByRole("button", { name: "管理仓库池…" })).toBeNull();
  view.unmount();
  sessionStorage.removeItem("omp.settingsIntent");
});

it("states why the picker is unavailable and still takes a typed URL", () => {
  mount({ pool: { entries: undefined, error: undefined, available: false } });
  const input = combobox();
  expect(input.disabled).toBe(false);
  expect(toggle().disabled).toBe(true);
  const reason = screen.getByText("仓库池仅在桌面应用中可用，仍可直接输入仓库地址。");
  expect(input.getAttribute("aria-describedby")?.split(" ")).toEqual(["repo-hint", reason.id]);
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value: "https://example.invalid/acme/widgets.git" } });
  fireEvent.click(toggle());
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(input.value).toBe("https://example.invalid/acme/widgets.git");
  expect(input.placeholder).toBe("https://github.com/user/repo.git");
});

it("reports a pool that is still loading or failed to load instead of showing an empty list", () => {
  const loading = mount({ pool: { entries: undefined, error: undefined, available: true } });
  fireEvent.focus(combobox());
  expect(document.querySelector(".repo-picker-panel")?.textContent).toBe("正在读取仓库池…");
  loading.unmount();

  mount({ pool: { entries: undefined, error: "repos.yaml 第 3 行不是合法的仓库条目", available: true } });
  fireEvent.focus(combobox());
  expect(document.querySelector(".repo-picker-panel")?.textContent).toBe("repos.yaml 第 3 行不是合法的仓库条目管理仓库池…");
  expect(screen.queryByRole("listbox")).toBeNull();
});

it("reads its labels from the current language and keeps the selection across a language switch", () => {
  const view = mount();
  fireEvent.focus(combobox());
  fireEvent.click(option("order-center"));
  expect(screen.getByText("全部仓库（3）")).not.toBeNull();
  expect(document.querySelector(".repo-picker-pane + .repo-picker-pane")?.textContent).toContain("已选（1）");

  view.switchLanguage("en");
  expect(screen.getByText("All repositories (3)")).not.toBeNull();
  expect(document.querySelector(".repo-picker-pane + .repo-picker-pane")?.textContent).toContain("Selected (1)");
  expect(option("order-center").getAttribute("aria-selected")).toBe("true");
  expect(within(picked(1, "en")).getByRole("button", { name: "Remove order-center" })).not.toBeNull();
});
