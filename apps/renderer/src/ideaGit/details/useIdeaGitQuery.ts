import { useEffect, useState } from "react";
import type { IdeaGitBlame, IdeaGitCommitDetails, IdeaGitDiff, IdeaGitRequest, IdeaGitResponseMap } from "../../../../desktop/src/idea-git-shared";
import { hostErrorMessage } from "../../hostError";
import type { useI18n } from "../../i18n";
import { getPreviewIdeaGitBlame, getPreviewIdeaGitDetails, getPreviewIdeaGitDiff } from "../../preview/ideaGitPreview";
import { usePreviewMode } from "../../preview/PreviewContext";

type ReadState = "idle" | "loading" | "ready" | "failed";

export interface IdeaGitQueryRead<T> {
  /** `idle`：没有要读的东西，或者这个形态没有桌面桥。 */
  readonly state: ReadState;
  /** 只有 `ready` 时有值。 */
  readonly data: T | undefined;
  /** 只有 `failed` 时有值：上游给的原因，或者一个说明情况的词典键。 */
  readonly error: string | undefined;
}

/** 这三种读取正常都不会没有结果；没有结果说明桌面端是不认识这种请求的旧版本。 */
const UNSUPPORTED = "forkExt.ideaGit.readUnsupported";

/** 把读取失败的原因翻成给人看的话：原因本身是词典键时直接翻它。 */
export function readFailure(t: ReturnType<typeof useI18n>["t"], error: string): string {
  return error.startsWith("forkExt.") ? t(error) : t("forkExt.ideaGit.readFailed", { message: error });
}

type Kind = "details" | "diff" | "blame";
type Result = IdeaGitResponseMap[Kind];
interface Snapshot {
  /** 这份结果是哪个查询的。 */
  readonly key: string;
  readonly state: ReadState;
  readonly data: Result | undefined;
  readonly error: string | undefined;
}
const INITIAL: Snapshot = { key: "", state: "idle", data: undefined, error: undefined };

let sequence = 0;

function useIdeaGitRead(repositoryRoot: string | undefined, kind: Kind, oid: string | undefined, path: string | undefined, oldPath: string | undefined, active: boolean): Snapshot {
  const { preview } = usePreviewMode();
  const bridge = preview ? undefined : globalThis.ompStudioIdeaGit;
  const key = `${kind}:${oid ?? ""}:${path ?? ""}:${oldPath ?? ""}`;
  const [snapshot, setSnapshot] = useState<Snapshot>(INITIAL);
  // 详情要提交号，差异要提交号和文件，归属只要文件。没有桥、没有要读的东西、面板没打开：不读。
  const missing = kind === "blame" ? path === undefined : oid === undefined || oid === "" || (kind === "diff" && path === undefined);
  const nothing = bridge === undefined || missing || !active;

  useEffect(() => {
    if (nothing || repositoryRoot === undefined) return;
    setSnapshot({ key, state: "loading", data: undefined, error: undefined });
    const requestId = `idea-git:${key}:${++sequence}`;
    const base = { requestId, repositoryRoot };
    const request: IdeaGitRequest = kind === "details"
      ? { kind: "details", ...base, oid: oid ?? "" }
      : kind === "diff"
        ? { kind: "diff", ...base, oid: oid ?? "", path: path ?? "", ...(oldPath === undefined ? {} : { oldPath }) }
        : { kind: "blame", ...base, path: path ?? "", ...(oid === undefined ? {} : { oid }) };
    let alive = true;
    void bridge.request(request).then(
      data => { if (alive) setSnapshot(data === undefined ? { key, state: "failed", data: undefined, error: UNSUPPORTED } : { key, state: "ready", data, error: undefined }); },
      cause => { if (alive) setSnapshot({ key, state: "failed", data: undefined, error: hostErrorMessage(cause, String(cause)) }); },
    );
    // 换了查询或者卸载：晚到的结果不生效，还在跑的 git 进程被取消。
    return () => { alive = false; void bridge.cancel(requestId); };
  }, [bridge, repositoryRoot, kind, key, oldPath, nothing]);

  // 查询换了、这一份还没发出去：先按加载中显示，不拿上一次的结果充数。
  if (snapshot.key === key) return snapshot;
  return { key, state: nothing ? "idle" : "loading", data: undefined, error: undefined };
}

/** [fork] 选中提交的详情：预览读演示数据，真实读 Main 私有桥。 */
export function useIdeaGitDetails(repositoryRoot: string | undefined, oid: string | undefined, active: boolean): IdeaGitQueryRead<IdeaGitCommitDetails> {
  const { preview } = usePreviewMode();
  // 请求的种类决定了结果的类型。
  const details = useIdeaGitRead(repositoryRoot, "details", oid ?? "", undefined, undefined, active) as IdeaGitQueryRead<IdeaGitCommitDetails>;
  return preview && oid !== undefined ? { state: "ready", data: getPreviewIdeaGitDetails(oid), error: undefined } : details;
}

/** [fork] 提交里一个文件的差异。改名的文件把原路径一起带上，git 才认得出这是改名。 */
export function useIdeaGitDiff(repositoryRoot: string | undefined, oid: string | undefined, path: string | undefined, oldPath: string | undefined, active: boolean): IdeaGitQueryRead<IdeaGitDiff> {
  const { preview } = usePreviewMode();
  const diff = useIdeaGitRead(repositoryRoot, "diff", oid ?? "", path, oldPath, active) as IdeaGitQueryRead<IdeaGitDiff>;
  return preview && oid !== undefined && path !== undefined ? { state: "ready", data: getPreviewIdeaGitDiff(oid, path), error: undefined } : diff;
}

/** [fork] 一个文件的逐行归属。带了提交号就是那个提交里的文件，不带就是工作区里的文件。 */
export function useIdeaGitBlame(repositoryRoot: string | undefined, path: string | undefined, oid: string | undefined, active: boolean): IdeaGitQueryRead<IdeaGitBlame> {
  const { preview } = usePreviewMode();
  const blame = useIdeaGitRead(repositoryRoot, "blame", oid, path, undefined, active) as IdeaGitQueryRead<IdeaGitBlame>;
  return preview && path !== undefined ? { state: "ready", data: getPreviewIdeaGitBlame(path, oid), error: undefined } : blame;
}
