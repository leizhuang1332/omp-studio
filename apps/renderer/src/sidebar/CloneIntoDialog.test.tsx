import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import { I18nProvider } from "../i18n";
import { CloneIntoDialog } from "./CloneIntoDialog";

afterEach(cleanup);

function tree(language: "zh" | "en", overrides: Partial<ComponentProps<typeof CloneIntoDialog>> = {}) {
  return <I18nProvider forcedLanguage={language}>
    <CloneIntoDialog parentPath="libs" busy={false} onConfirm={() => {}} onCancelClone={() => {}} onClose={() => {}} {...overrides} />
  </I18nProvider>;
}

const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
const textbox = (name: string) => screen.getByRole("textbox", { name }) as HTMLInputElement;

it("states the destination, requires a repository and keeps typed values across a language switch", () => {
  const confirm = vi.fn();
  const view = render(tree("zh", { onConfirm: confirm }));
  expect(screen.getByRole("dialog").textContent).toContain("将克隆到：libs");
  expect(button("克隆").disabled).toBe(true);

  fireEvent.change(textbox("仓库地址"), { target: { value: " https://example.invalid/acme/widgets " } });
  fireEvent.change(textbox("目录名"), { target: { value: "shared widgets" } });
  fireEvent.change(textbox("From 分支名"), { target: { value: "develop" } });
  fireEvent.change(textbox("分支名"), { target: { value: " feature/x " } });
  view.rerender(tree("en", { onConfirm: confirm }));

  expect(textbox("Repository URL").value).toBe(" https://example.invalid/acme/widgets ");
  expect(textbox("Folder name").value).toBe("shared widgets");
  expect(textbox("From branch").value).toBe("develop");
  expect(textbox("Branch name").value).toBe(" feature/x ");
  expect(button("Clone").disabled).toBe(false);
  fireEvent.click(button("Clone"));
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(confirm).toHaveBeenCalledWith({ url: "https://example.invalid/acme/widgets", directoryName: "shared widgets", fromBranch: "develop", toBranch: "feature/x" });
});

it("names the project root when no folder is selected", () => {
  render(tree("en", { parentPath: undefined }));
  expect(screen.getByRole("dialog").textContent).toContain("Clones into: the project root");
});

it("reports a running clone and its failure, and lets the user cancel or close", () => {
  const cancelClone = vi.fn(), close = vi.fn(), confirm = vi.fn();
  const view = render(tree("zh", { busy: true, error: "目标目录不在当前项目内", onConfirm: confirm, onCancelClone: cancelClone, onClose: close }));
  expect(screen.getByRole("dialog").getAttribute("aria-busy")).toBe("true");
  expect(screen.getByRole("alert").textContent).toContain("目标目录不在当前项目内");
  expect(button("正在克隆…").disabled).toBe(true);
  expect(textbox("仓库地址").disabled).toBe(true);
  expect(textbox("From 分支名").disabled).toBe(true);
  expect(textbox("分支名").disabled).toBe(true);
  fireEvent.click(button("取消克隆"));
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  expect(cancelClone).toHaveBeenCalledTimes(2);
  expect(close).not.toHaveBeenCalled();

  view.rerender(tree("zh", { busy: false, onConfirm: confirm, onCancelClone: cancelClone, onClose: close }));
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  expect(close).toHaveBeenCalledTimes(1);
});
