import type { IdeaGitGraphRow } from "../../../../desktop/src/idea-git-shared";
import { graphColor, LANE_WIDTH, ROW_HEIGHT, rowPaths } from "./graphGeometry";

interface GraphCellProps {
  readonly row: IdeaGitGraphRow;
  /** 画几条泳道，决定这一格的宽度。再靠右的泳道和线不画。 */
  readonly width: number;
  /** 当前检出的提交画成空心圈。 */
  readonly current: boolean;
}

/** [fork] 提交图的一格：上半行是进来的线，下半行是出去的线，中间是节点。颜色是引擎按 IDEA 的规则给的编号，在这里变成颜色。 */
export function GraphCell({ row, width, current }: GraphCellProps) {
  return (
    <svg className="idea-git-graph" width={width * LANE_WIDTH} height={ROW_HEIGHT} viewBox={`0 0 ${width * LANE_WIDTH} ${ROW_HEIGHT}`} aria-hidden="true">
      {rowPaths(row, current).map(path => <path key={path.key} className="idea-git-line" d={path.d} style={{ color: path.color }} />)}
      <circle
        className={current ? "idea-git-node idea-git-node-current" : "idea-git-node"}
        style={{ color: graphColor(row.color) }}
        // 泳道画不下的提交，节点落在最右边那条泳道上：每个提交都看得见。
        cx={Math.min(row.lane, width - 1) * LANE_WIDTH + LANE_WIDTH / 2}
        cy={ROW_HEIGHT / 2}
        r={current ? 3.5 : 4.5}
      />
    </svg>
  );
}
