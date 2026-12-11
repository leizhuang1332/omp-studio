import { expect, it } from "vitest";
import { parseDiff } from "./parseDiff";

it("splits a unified diff into numbered lines", () => {
  const lines = parseDiff([
    "@@ -12,7 +12,9 @@ render(source)",
    "   const cache = readCache();",
    "-  return cache.get(source);",
    "+  const entry = cache.get(source);",
    "+  return entry;",
    " }",
    "\\ No newline at end of file",
    "@@ -40,0 +43,3 @@",
    "+x",
    "",
  ].join("\n"));
  expect(lines).toEqual([
    { kind: "hunk", text: "@@ -12,7 +12,9 @@ render(source)", oldNumber: undefined, newNumber: undefined },
    // hunk 后面的第一行就是起始行号。
    { kind: "context", text: "  const cache = readCache();", oldNumber: 12, newNumber: 12 },
    { kind: "delete", text: "  return cache.get(source);", oldNumber: 13, newNumber: undefined },
    { kind: "add", text: "  const entry = cache.get(source);", oldNumber: undefined, newNumber: 13 },
    { kind: "add", text: "  return entry;", oldNumber: undefined, newNumber: 14 },
    { kind: "context", text: "}", oldNumber: 14, newNumber: 15 },
    { kind: "note", text: "\\ No newline at end of file", oldNumber: undefined, newNumber: undefined },
    { kind: "hunk", text: "@@ -40,0 +43,3 @@", oldNumber: undefined, newNumber: undefined },
    { kind: "add", text: "x", oldNumber: undefined, newNumber: 43 },
  ]);
});

it("reads an empty diff as no lines", () => {
  expect(parseDiff("")).toEqual([]);
});
