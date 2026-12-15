import assert from "node:assert/strict";
import { basename } from "node:path";
import { test } from "node:test";

import { resolveMulticaAppUrl } from "../src/multica-app-url.js";

const HOME = "C:\\Users\\me";

function files(entries: Record<string, string>, env: NodeJS.ProcessEnv = {}) {
  return {
    env,
    home: HOME,
    readText: async (path: string) => {
      const content = entries[basename(path)];
      if (content === undefined) throw new Error("ENOENT");
      return content;
    },
  };
}

test("an explicit env override wins over both config files", async () => {
  const result = await resolveMulticaAppUrl(files({
    "config.json": JSON.stringify({ app_url: "https://from-cli.example" }),
    "desktop.json": JSON.stringify({ appUrl: "https://from-desktop.example" }),
  }, { MULTICA_APP_URL: "https://from-env.example" }));
  assert.deepEqual(result, { url: "https://from-env.example", source: "env" });
});

test("the Multica CLI config is the first file fallback", async () => {
  const result = await resolveMulticaAppUrl(files({
    "config.json": JSON.stringify({ app_url: "https://from-cli.example", token: "mul_secret" }),
    "desktop.json": JSON.stringify({ appUrl: "https://from-desktop.example" }),
  }));
  assert.deepEqual(result, { url: "https://from-cli.example", source: "cli-config" });
});

test("the desktop app config is used when the CLI config is absent", async () => {
  const result = await resolveMulticaAppUrl(files({
    "desktop.json": JSON.stringify({ appUrl: "https://from-desktop.example" }),
  }));
  assert.deepEqual(result, { url: "https://from-desktop.example", source: "desktop-config" });
});

test("no config at all yields a readable error and no URL", async () => {
  const result = await resolveMulticaAppUrl(files({}));
  assert.equal(result.url, null);
  assert.equal(result.source, null);
  assert.ok(result.error && result.error.length > 0);
});

test("a corrupt CLI config does not throw and still reports the problem", async () => {
  const result = await resolveMulticaAppUrl(files({ "config.json": "{ not json" }));
  assert.equal(result.url, null);
  assert.match(result.error ?? "", /config\.json/u);
});

test("a non-http address is rejected", async () => {
  const fromEnv = await resolveMulticaAppUrl(files({}, { MULTICA_APP_URL: "file:///etc/passwd" }));
  assert.equal(fromEnv.url, null);
  const fromFile = await resolveMulticaAppUrl(files({ "config.json": JSON.stringify({ app_url: "ftp://example" }) }));
  assert.equal(fromFile.url, null);
});

test("the Multica token never appears in the result", async () => {
  const result = await resolveMulticaAppUrl(files({
    "config.json": JSON.stringify({ app_url: "https://from-cli.example", token: "mul_secret_value" }),
  }));
  assert.equal(JSON.stringify(result).includes("mul_secret_value"), false);
});
