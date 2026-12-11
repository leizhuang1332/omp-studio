const CLOCK: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit" };

/**
 * 日志里的日期和 IDEA 一样短：今天的提交只写时间，今年的不写年份，更早的写全。
 * 鼠标悬停的提示里始终是完整的日期和时间。
 */
export function commitDateLabel(iso: string, locale: string, now: Date = new Date()): { readonly label: string; readonly title: string } {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return { label: iso, title: iso };
  const clock = date.toLocaleTimeString(locale, CLOCK);
  const full = date.toLocaleDateString(locale, { year: "numeric", month: "short", day: "numeric" });
  const label = date.toDateString() === now.toDateString()
    ? clock
    : date.getFullYear() === now.getFullYear()
      ? date.toLocaleDateString(locale, { month: "short", day: "numeric" })
      : full;
  return { label, title: `${full} ${clock}` };
}
