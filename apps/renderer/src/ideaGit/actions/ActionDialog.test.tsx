/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { I18nProvider, useI18n } from "../../i18n";
import { ActionDialog } from "./ActionDialog";
import { ACTIONS } from "./operations";

afterEach(cleanup);

const button = (name: string | RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement;

const view = (id: keyof typeof ACTIONS, target: string, error: string | undefined = undefined, running = false) => {
  const onConfirm = vi.fn();
  const onCancel = vi.fn();
  const page = (
    <I18nProvider forcedLanguage="zh">
      <ActionDialog request={{ spec: ACTIONS[id], target }} running={running} error={error} onConfirm={onConfirm} onCancel={onCancel} />
    </I18nProvider>
  );
  return { onConfirm, onCancel, ...render(page) };
};

it("keeps a destructive operation unconfirmed until the box is ticked, and names what it aims at", () => {
  const { onConfirm } = view("reset", "c9abcdef");
  const dialog = screen.getByRole("dialog");
  expect(dialog.getAttribute("aria-describedby")).not.toBeNull();
  expect(dialog.textContent).toContain("c9abcdef");
  const confirm = () => button("把当前分支重置到这里");
  expect(confirm().disabled).toBe(true);
  fireEvent.click(confirm());
  expect(onConfirm).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("checkbox", { name: "我知道这个操作会丢东西，继续" }));
  expect(confirm().disabled).toBe(false);
  fireEvent.click(confirm());
  expect(onConfirm).toHaveBeenCalledWith({ mode: "mixed" });
});

it("explains a one-click operation and confirms it straight away", () => {
  const { onConfirm } = view("branchSwitch", "feat/zoom");
  expect(screen.getByRole("dialog").textContent).toContain("当前分支会换成它。");
  const confirm = () => button("切换到这个分支");
  expect(confirm().disabled).toBe(false);
  fireEvent.click(confirm());
  expect(onConfirm).toHaveBeenCalledWith({});
});

it("prefills from the branch that was clicked and waits for a required name", () => {
  const { onConfirm } = view("branchCheckoutRemote", "origin/feat/zoom");
  const name = screen.getByRole("textbox", { name: "名称" }) as HTMLInputElement;
  expect(name.value).toBe("feat/zoom");
  const confirm = () => button("检出为本地分支");
  fireEvent.change(name, { target: { value: "   " } });
  expect(confirm().disabled).toBe(true);
  fireEvent.change(name, { target: { value: "zoom" } });
  expect(confirm().disabled).toBe(false);
  fireEvent.click(confirm());
  expect(onConfirm).toHaveBeenCalledWith({ name: "zoom" });
});

it("starts on Cancel, keeps Tab inside, cancels on Escape and gives the focus back", () => {
  const opener = document.createElement("button");
  document.body.append(opener);
  opener.focus();
  const { onCancel, unmount } = view("branchCreate", "feat/zoom");
  const dialog = screen.getByRole("dialog");
  const controls = [...dialog.querySelectorAll<HTMLElement>("button:enabled, input:enabled")];
  expect(document.activeElement).toBe(button("取消"));

  controls.at(-1)!.focus();
  fireEvent.keyDown(dialog, { key: "Tab" });
  expect(document.activeElement).toBe(controls[0]);
  fireEvent.keyDown(dialog, { key: "Tab", shiftKey: true });
  expect(document.activeElement).toBe(controls.at(-1));

  fireEvent.keyDown(dialog, { key: "Escape" });
  expect(onCancel).toHaveBeenCalledTimes(1);
  unmount();
  expect(document.activeElement).toBe(opener);
  opener.remove();
});

it("shows the host's reason inside the dialog, and locks every control while it runs", () => {
  view("tagCreate", "", "标签已经存在", true);
  expect(screen.getByRole("alert").textContent).toBe("操作失败：标签已经存在");
  const locked = [...screen.getByRole("dialog").querySelectorAll<HTMLButtonElement | HTMLInputElement>("button, input")];
  expect(locked.length).toBeGreaterThan(0);
  for (const control of locked) expect(control.disabled).toBe(true);
  expect(button("正在执行…")).toBeDefined();
});

it("points to where a conflict shows up when a merge, rebase, cherry-pick or revert fails", () => {
  view("merge", "feat/zoom", "process exited with code 1");
  expect(screen.getByRole("alert").textContent).toBe("操作失败：process exited with code 1");
  expect(screen.getByText(/多半是有冲突/)).toBeDefined();
  cleanup();
  view("branchSwitch", "feat/zoom", "error: Your local changes would be overwritten by checkout");
  expect(screen.queryByText(/多半是有冲突/)).toBeNull();
});

/** 把 `t` 交给测试用的小探针。 */
function Probe({ report }: { readonly report: (t: ReturnType<typeof useI18n>["t"]) => void }) {
  report(useI18n().t);
  return null;
}

it("gives every action, field, hint and option a name in both languages", () => {
  for (const language of ["zh", "en"] as const) {
    const names: string[] = [];
    render(
      <I18nProvider forcedLanguage={language}>
        <Probe report={t => {
          for (const [id, spec] of Object.entries(ACTIONS)) {
            names.push(t(`forkExt.ideaGit.actions.${id}`));
            if (spec.fields.length === 0) names.push(t(`forkExt.ideaGit.actionHints.${id}`));
            for (const field of spec.fields) {
              names.push(t(`forkExt.ideaGit.fields.${field.label}`));
              if (field.type === "select") for (const [, option] of field.options) names.push(t(`forkExt.ideaGit.fields.${option}`));
            }
          }
        }} />
      </I18nProvider>,
    );
    // 缺的键会原样显示成键名。
    expect(names.filter(name => name.startsWith("forkExt.")), language).toEqual([]);
    cleanup();
  }
});
