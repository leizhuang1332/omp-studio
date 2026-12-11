import { expect, it } from "vitest";
import { cleanFilters, EMPTY_FILTER_VALUES, filterKey } from "./filterState";

it("drops the fields that are blank and trims the others", () => {
  expect(cleanFilters(EMPTY_FILTER_VALUES)).toBeUndefined();
  expect(cleanFilters({ ...EMPTY_FILTER_VALUES, user: "  docs ", text: "x", from: " " })).toEqual({ user: "docs", text: "x" });
});

it("gives each set of filters its own key", () => {
  expect(filterKey(undefined)).toBe(filterKey(undefined));
  expect(filterKey({ text: "a" })).not.toBe(filterKey({ text: "b" }));
  expect(filterKey({ text: "a" })).not.toBe(filterKey(undefined));
});
