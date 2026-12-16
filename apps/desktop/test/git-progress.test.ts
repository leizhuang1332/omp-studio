import assert from "node:assert/strict";
import test from "node:test";

import { createGitProgressParser, type GitProgressUpdate } from "../src/git-progress.js";

test("parses git clone progress written with carriage returns", () => {
  const updates: GitProgressUpdate[] = [];
  let now = 0;
  const push = createGitProgressParser(update => updates.push(update), () => (now += 1_000));
  push("remote: Enumerating objects: 300, done.\r");
  push("Receiving objects:  45% (135/300), 12.34 MiB | 1.20 MiB/s\rReceiving objects: 100% (300/300), 32.45 MiB | 1.20 MiB/s, done.\n");
  push("Resolving deltas: 100% (10/10), done.\n");
  push("Updating files: 100% (500/500), done.\n");

  assert.deepEqual(updates, [
    { phase: "receiving", percent: 45, receivedBytes: 12_939_428 },
    { phase: "receiving", percent: 100, receivedBytes: 34_026_291 },
    { phase: "resolving", percent: 100 },
    { phase: "checkout", percent: 100 },
  ]);
});

test("throttles sub-percent updates but always lets 100% through", () => {
  const updates: GitProgressUpdate[] = [];
  const now = () => 0;
  const push = createGitProgressParser(update => updates.push(update), now);
  push("Receiving objects:  10% (10/100)\r");
  push("Receiving objects:  20% (20/100)\r");
  push("Receiving objects: 100% (100/100), done.\r");
  push("Receiving objects: 100% (100/100), done.\r");
  assert.deepEqual(updates.map(update => update.percent), [10, 100]);
});
