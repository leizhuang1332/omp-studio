import { fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import type { StudioClient } from "@omp-studio/client-contract";
import { MULTICA_LINK_EVENT, type MulticaLinkRequest } from "../../../multica/multicaNavigation";
import { __resetMulticaLinksForTests, multicaLinks } from "../../../multica/multicaLinksStore";
import { A } from "./fixture";
import { mountSidebar } from "./sidebarFixture";

afterEach(() => __resetMulticaLinksForTests());

/** A Host whose link table has one entry, for `workspaceId`, as `multica.links.list` returns it. */
function linkedHost(workspaceId: string): StudioClient {
  return {
    query: async (name: string) => {
      if (name === "multica.links.list") {
        return { links: [{ workspaceId, multicaWorkspaceId: "mw", projectId: "mp-1", via: "existing", resources: [], createdAt: "", updatedAt: "" }], bindings: [] };
      }
      throw new Error(`unexpected query ${name}`);
    },
  } as unknown as StudioClient;
}

const openProjectMenu = () => fireEvent.contextMenu(document.querySelector<HTMLElement>(".project-head")!, { clientX: 24, clientY: 43 });

it("a linked project shows the Multica badge, and its menu asks the shell for the link", async () => {
  await mountSidebar({ limit: 10 });
  multicaLinks().arm({ client: linkedHost(String(A)), preview: false });

  const badge = await screen.findByRole("img", { name: "已关联 Multica 项目" });
  expect(badge.textContent).toBe("M");
  expect(badge.closest(".project-head-row")).not.toBeNull();

  const asked: MulticaLinkRequest[] = [];
  const listen = (event: Event) => asked.push((event as CustomEvent<MulticaLinkRequest>).detail);
  window.addEventListener(MULTICA_LINK_EVENT, listen);
  openProjectMenu();
  fireEvent.click(screen.getByRole("menuitem", { name: "Multica 项目…" }));
  window.removeEventListener(MULTICA_LINK_EVENT, listen);

  // The menu has no callback into the shell, so it names the project and the row to anchor to.
  expect(asked).toHaveLength(1);
  expect(asked[0]).toMatchObject({ workspaceId: String(A), name: "omp-studio", unavailable: false });
  expect(typeof asked[0]!.anchor?.getBoundingClientRect).toBe("function");
});

it("a project without a link shows no badge and still offers the menu item", async () => {
  await mountSidebar({ limit: 10 });
  multicaLinks().arm({ client: linkedHost("another-workspace"), preview: false });
  await multicaLinks().refresh();

  expect(document.querySelector(".multica-link-badge")).toBeNull();
  openProjectMenu();
  expect(screen.getByRole("menuitem", { name: "Multica 项目…" })).toBeTruthy();
});
