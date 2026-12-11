export type DiffLineKind = "hunk" | "add" | "delete" | "context" | "note";

export interface DiffLine {
  readonly kind: DiffLineKind;
  /** 不带开头的 +、-、空格的内容；hunk 行是 `@@ -a,b +c,d @@ 小标题` 整行。 */
  readonly text: string;
  /** 旧文件里的行号；这一行在旧文件里没有就是 undefined。 */
  readonly oldNumber: number | undefined;
  /** 新文件里的行号。 */
  readonly newNumber: number | undefined;
}

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/u;
const NONE = undefined;

/** 把统一差异拆成行，给每一行配上旧、新行号。`@@ -a,b +c,d @@` 是一段（hunk）的起点，它后面第一行的行号就是 a 和 c。 */
export function parseDiff(text: string): readonly DiffLine[] {
  const lines: DiffLine[] = [];
  let oldNumber = 0;
  let newNumber = 0;
  for (const raw of text.split("\n")) {
    // 文本以换行结尾时最后多出一个空串；真正的空行在差异里是一个空格。
    if (raw === "") continue;
    const hunk = HUNK.exec(raw);
    if (hunk !== null) {
      oldNumber = Number(hunk[1]);
      newNumber = Number(hunk[2]);
      lines.push({ kind: "hunk", text: raw, oldNumber: NONE, newNumber: NONE });
      continue;
    }
    const mark = raw[0];
    const body = raw.slice(1);
    // `\ No newline at end of file` 这样的附注不属于任何一行。
    if (mark === "\\") {
      lines.push({ kind: "note", text: raw, oldNumber: NONE, newNumber: NONE });
      continue;
    }
    if (mark === "+") lines.push({ kind: "add", text: body, oldNumber: NONE, newNumber });
    else if (mark === "-") lines.push({ kind: "delete", text: body, oldNumber, newNumber: NONE });
    else lines.push({ kind: "context", text: body, oldNumber, newNumber });
    if (mark !== "+") oldNumber += 1;
    if (mark !== "-") newNumber += 1;
  }
  return lines;
}
