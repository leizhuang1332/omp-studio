/**
 * [fork] 对话小地图换皮的回退开关。接缝与取舍见 doc/fork-seams.md「对话小地图换皮」。
 *
 * 本机 `localStorage` 的 `omp.fork.minimapSkin` 设为 `off` 时，对话左侧回到上游小地图的
 * 原样：不换皮，也没有新的悬停卡。它是同步上游出问题时的止损手段：不改代码、不重新构建
 * 就能先回到上游实现。这里只读不写；没有这个键、读不到存储、值不是 `off`，都按开启处理。
 */
export const MINIMAP_SKIN_STORAGE_KEY = "omp.fork.minimapSkin";

type Reader = { getItem(key: string): string | null };

export function readMinimapSkinEnabled(storage: Reader | null | undefined): boolean {
  try {
    return storage?.getItem(MINIMAP_SKIN_STORAGE_KEY) !== "off";
  } catch {
    return true;
  }
}

export function minimapSkinEnabled(): boolean {
  try {
    return typeof localStorage === "undefined" || readMinimapSkinEnabled(localStorage);
  } catch {
    return true;
  }
}
