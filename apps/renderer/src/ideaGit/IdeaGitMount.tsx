import type { WorkspaceRecord } from "@omp-studio/client-contract";
import { lazyPanel } from "../DeferredPanel";
import { PanelRegistration } from "../dock/PanelRegistration";
import type { ClientStateSource } from "../workbench/types";

const IdeaGitPanel = lazyPanel(() => import("./IdeaGitPanel").then(module => ({ default: module.IdeaGitPanel })));

interface IdeaGitMountProps {
  readonly client: ClientStateSource;
  readonly activeWorkspace: WorkspaceRecord | undefined;
}

/** [fork] IdeaGit 停靠面板（id 为 `idea-git`）的内容注册。挂载接缝在 workbench/WorkbenchCanvas.tsx，见 doc/fork-seams.md。 */
export function IdeaGitMount({ client, activeWorkspace }: IdeaGitMountProps) {
  return <PanelRegistration panels={{ "idea-git": visibility => <IdeaGitPanel client={client} workspaceId={activeWorkspace?.workspaceId} repositoryRoot={activeWorkspace?.root} visible={visibility.visible} /> }} />;
}
