import { expect, it } from "vitest";
import { commitDateLabel } from "./commitDate";

// 不带时区的 ISO 时间按本地时间读，结果和机器的时区无关。
const now = new Date("2026-12-10T12:00:00");

it("shows only the time today, drops the year within this year, and writes the date out for older commits", () => {
  expect(commitDateLabel("2026-12-10T09:00:00", "zh-CN", now).label).toBe("09:00");
  expect(commitDateLabel("2026-12-09T23:00:00", "zh-CN", now).label).toBe("12月9日");
  expect(commitDateLabel("2025-12-09T23:00:00", "zh-CN", now).label).toBe("2025年12月9日");
  expect(commitDateLabel("2026-12-09T23:00:00", "en-US", now).label).toBe("Dec 9");
});

it("always puts the full date and time in the tooltip", () => {
  expect(commitDateLabel("2026-12-10T09:00:00", "en-US", now).title).toBe("Dec 10, 2026 09:00 AM");
  expect(commitDateLabel("not a date", "en-US", now)).toEqual({ label: "not a date", title: "not a date" });
});
