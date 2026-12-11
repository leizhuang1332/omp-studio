/**
 * [fork] IdeaGit 面板各栏拖过之后的大小（px），记在本机（`omp.ideaGit.layout`）：拖过一次，下次打开还是这样。纯函数。
 * 面板够宽时分支栏、右栏是宽度（`branches`、`details`）；窄到上下排时是高度（`stackedBranches`、`stackedDetails`）。
 * `changes` 是右栏里变更文件列表的高度。最小值也在这里：面板把它们写进各栏的样式，手柄拖到这里就停。
 */
const STORAGE_KEY = "omp.ideaGit.layout";
const LIMIT = 2400;

export const BRANCHES_DEFAULT = 220;
export const BRANCHES_MIN = 140;
/** 中间的提交日志不拖，跟着让地方：并排时最小这么宽，上下排时最小这么高。 */
export const LOG_MIN = 240;
export const STACKED_LOG_MIN = 96;
export const DETAILS_DEFAULT = 420;
export const DETAILS_MIN = 240;
/** 面板不够三栏并排、改成上下排时，分支栏和右栏各占多高，以及它们的最小高度。 */
export const STACKED_BRANCHES_DEFAULT = 160;
export const STACKED_DETAILS_DEFAULT = 220;
export const STACKED_MIN = 72;
/** 右栏里变更文件列表的高和最小高度；下面的文件视图至少留这么高。 */
export const CHANGES_DEFAULT = 220;
export const CHANGES_MIN = 72;
export const FILE_MIN = 96;

export interface IdeaGitLayout {
  readonly branches: number;
  readonly details: number;
  readonly stackedBranches: number;
  readonly stackedDetails: number;
  readonly changes: number;
}

const DEFAULTS: IdeaGitLayout = {
  branches: BRANCHES_DEFAULT, details: DETAILS_DEFAULT, stackedBranches: STACKED_BRANCHES_DEFAULT, stackedDetails: STACKED_DETAILS_DEFAULT, changes: CHANGES_DEFAULT,
};

const size = (value: unknown, fallback: number): number => (typeof value === "number" && Number.isFinite(value) ? Math.min(LIMIT, Math.max(0, Math.round(value))) : fallback);

export function readIdeaGitLayout(): IdeaGitLayout {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    const stored: unknown = raw ? JSON.parse(raw) : undefined;
    if (typeof stored !== "object" || stored === null) return DEFAULTS;
    return {
      branches: size(Reflect.get(stored, "branches"), BRANCHES_DEFAULT),
      details: size(Reflect.get(stored, "details"), DETAILS_DEFAULT),
      stackedBranches: size(Reflect.get(stored, "stackedBranches"), STACKED_BRANCHES_DEFAULT),
      stackedDetails: size(Reflect.get(stored, "stackedDetails"), STACKED_DETAILS_DEFAULT),
      changes: size(Reflect.get(stored, "changes"), CHANGES_DEFAULT),
    };
  } catch {
    return DEFAULTS;
  }
}

export function writeIdeaGitLayout(layout: IdeaGitLayout): void {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(layout));
  } catch {
    /* storage blocked */
  }
}
