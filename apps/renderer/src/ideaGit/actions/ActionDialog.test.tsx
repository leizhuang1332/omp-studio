/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { I18nProvider, useI18n } from "../../i18n";
import { ActionDialog } from "./ActionDialog";
import { ACTIONS, type ActionRepository, type ActionResult } from "./operations";

afterEach(cleanup);

const app: ActionRepository = { key: "app", root: "C:/ws", label: "app", preferred: true };
const lib: ActionRepository = { key: "lib", root: "C:/ws/lib", label: "lib", preferred: false };
const button = (name: string | RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement;

const view = (id: keyof typeof ACTIONS, target: string, results: readonly ActionResult[] = [], running = false, repositories: readonly ActionRepository[] = [app]) => {
  const onConfirm = vi.fn();
  const onCancel = vi.fn();
  const page = (
    <I18nProvider forcedLanguage="zh">
      <ActionDialog request={{ spec: ACTIONS[id], target, repositories }} running={running} results={results} states={undefined} onConfirm={onConfirm} onCancel={onCancel} />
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
  // 只有一个候选仓库时不出选择，确认的就是它。
  expect(screen.queryByRole("group", { name: "选择要操作的仓库" })).toBeNull();
  expect(onConfirm).toHaveBeenCalledWith({ mode: "mixed" }, [app]);
});

it("explains a one-click operation and confirms it straight away", () => {
  const { onConfirm } = view("branchSwitch", "feat/zoom");
  expect(screen.getByRole("dialog").textContent).toContain("当前分支会换成它。");
  const confirm = () => button("切换到这个分支");
  expect(confirm().disabled).toBe(false);
  fireEvent.click(confirm());
  expect(onConfirm).toHaveBeenCalledWith({}, [app]);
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
  expect(onConfirm).toHaveBeenCalledWith({ name: "zoom" }, [app]);
});

it("prefills the fields with the values it was opened with", () => {
  const onConfirm = vi.fn();
  render(
    <I18nProvider forcedLanguage="zh">
      <ActionDialog
        request={{ spec: ACTIONS.push, target: "feat/zoom", repositories: [app], values: { remote: "origin", branch: "feat/zoom", setUpstream: true } }}
        running={false}
        results={[]}
        states={undefined}
        onConfirm={onConfirm}
        onCancel={vi.fn()}
      />
    </I18nProvider>,
  );
  expect((screen.getByRole("textbox", { name: "远程" }) as HTMLInputElement).value).toBe("origin");
  expect((screen.getByRole("textbox", { name: "分支" }) as HTMLInputElement).value).toBe("feat/zoom");
  expect((screen.getByRole("checkbox", { name: "设为上游" }) as HTMLInputElement).checked).toBe(true);
  fireEvent.click(button("推送"));
  expect(onConfirm).toHaveBeenCalledWith({ remote: "origin", branch: "feat/zoom", setUpstream: true, forceWithLease: false }, [app]);
});

it("offers the worktrees a repository can be written to as the target, and confirms with the one that was chosen", () => {
  const several: ActionRepository = { ...app, worktrees: ["C:/ws", "C:/wt/ui"] };
  const { onConfirm } = view("branchSwitch", "feat/zoom", [], false, [several]);
  // 只有一个候选仓库，不用选仓库；它能写的 worktree 有两个，选操作落在哪一个。
  expect(screen.queryByRole("checkbox")).toBeNull();
  const target = screen.getByRole("combobox", { name: "操作目标" });
  expect(target.textContent).toContain("ws");
  fireEvent.click(target);
  expect(screen.getAllByRole("option").map(option => option.textContent)).toEqual(["ws", "ui"]);
  fireEvent.click(screen.getByRole("option", { name: "ui" }));
  fireEvent.click(button("切换到这个分支"));
  expect(onConfirm).toHaveBeenCalledWith({}, [{ ...several, root: "C:/wt/ui" }]);
});

it("names the repository next to the worktree choice when the operation could land on several, and keeps its own root unless another worktree is picked", () => {
  const several: ActionRepository = { ...app, worktrees: ["C:/ws", "C:/wt/ui"] };
  const { onConfirm } = view("branchRename", "main", [], false, [several, lib]);
  expect(screen.getByRole("combobox", { name: "app · 操作目标" })).toBeTruthy();
  expect(screen.queryByRole("combobox", { name: "lib · 操作目标" })).toBeNull();
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "dev" } });
  fireEvent.click(button("重命名分支"));
  expect(onConfirm).toHaveBeenCalledWith({ newName: "dev" }, [several]);
});

it("makes the user pick the repositories first when the operation could land on several, and needs at least one", () => {
  const { onConfirm } = view("branchRename", "main", [], false, [app, lib]);
  const home = screen.getByRole("checkbox", { name: "app" }) as HTMLInputElement;
  const nested = screen.getByRole("checkbox", { name: "lib" }) as HTMLInputElement;
  // 默认只勾当前仓库。
  expect(home.checked).toBe(true);
  expect(nested.checked).toBe(false);
  fireEvent.click(home);
  expect(button("重命名分支").disabled).toBe(true);
  expect(screen.getByText("至少勾选一个仓库")).toBeDefined();
  fireEvent.click(nested);
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "dev" } });
  fireEvent.click(button("重命名分支"));
  expect(onConfirm).toHaveBeenCalledWith({ newName: "dev" }, [lib]);
});

it("keeps the dialog open after one repository failed, saying which one, and does not offer the ones that succeeded again", () => {
  view("branchCreate", "main", [
    { key: "app", label: "app", succeeded: true, message: undefined },
    { key: "lib", label: "lib", succeeded: false, message: "branch 'feat/zoom' already exists" },
  ], false, [app, lib]);
  expect(screen.getByRole("alert").textContent).toBe("lib：操作失败：branch 'feat/zoom' already exists");
  const home = screen.getByRole("checkbox", { name: /app/ }) as HTMLInputElement;
  expect(home.disabled).toBe(true);
  expect(home.checked).toBe(true);
  expect(screen.getByText("已完成")).toBeDefined();
  // 没做成的那个还能勾，能直接再试。
  fireEvent.click(screen.getByRole("checkbox", { name: "lib" }));
  const nested = screen.getByRole("checkbox", { name: /lib/ }) as HTMLInputElement;
  expect(nested.disabled).toBe(false);
  expect(nested.checked).toBe(true);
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
  view("tagCreate", "", [{ key: "app", label: "app", succeeded: false, message: "标签已经存在" }], true);
  expect(screen.getByRole("alert").textContent).toBe("操作失败：标签已经存在");
  const locked = [...screen.getByRole("dialog").querySelectorAll<HTMLButtonElement | HTMLInputElement>("button, input")];
  expect(locked.length).toBeGreaterThan(0);
  for (const control of locked) expect(control.disabled).toBe(true);
  expect(button("正在执行…")).toBeDefined();
});

it("points to where a conflict shows up when a merge, rebase, cherry-pick or revert fails", () => {
  view("merge", "feat/zoom", [{ key: "app", label: "app", succeeded: false, message: "process exited with code 1" }]);
  expect(screen.getByRole("alert").textContent).toBe("操作失败：process exited with code 1");
  expect(screen.getByText(/多半是有冲突/)).toBeDefined();
  cleanup();
  view("branchSwitch", "feat/zoom", [{ key: "app", label: "app", succeeded: false, message: "error: Your local changes would be overwritten by checkout" }]);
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
