import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConf } from "../src/kit/conf.ts";
import { confJsonFromValues, confValuesFromJson } from "../src/shared/conf-json.ts";

test("JSON keys map to the kit's KEY names, labels and commands grouped", () => {
  const values = confValuesFromJson(
    JSON.stringify({
      $schema: "x",
      repo: "o/r",
      boardProject: 4,
      siteName: "shop",
      boardStatusInProgress: "Doing",
      agents: ["claude"],
      labels: { agentPrefix: "agente:", inProgress: "wip" },
      commands: { test: "make test", formatCheck: "" },
    }),
  );
  expect(values).toEqual({
    REPO: "o/r",
    BOARD_PROJECT: "4",
    SITE_NAME: "shop",
    BOARD_STATUS_IN_PROGRESS: "Doing",
    AGENTS: "claude",
    LABEL_AGENT_PREFIX: "agente:",
    LABEL_IN_PROGRESS: "wip",
    TEST_CMD: "make test",
    FORMAT_CHECK_CMD: "",
  });
  expect(confValuesFromJson(JSON.stringify(confJsonFromValues(values)))).toEqual(values);
});

test("keys from before 2.7 become the step's command", () => {
  expect(confJsonFromValues({ LARAVEL_TEST_CMD: "php artisan test", AF_FORMAT_FIX: "pint" })).toEqual({
    commands: { test: "php artisan test", formatFix: "pint" },
  });
});

test("the kit prefers .agflow.json over .agflow.conf", () => {
  const root = mkdtempSync(join(tmpdir(), "agflow-json-"));
  writeFileSync(join(root, ".agflow.conf"), "BOARD=github-issues\n");
  writeFileSync(join(root, ".agflow.json"), JSON.stringify({ board: "local", commands: { build: "" } }));
  const conf = loadConf(root, {});
  expect(conf.get("BOARD")).toBe("local");
  expect(conf.own).toEqual({ BOARD: "local", BUILD_CMD: "" });
  expect(conf.get("INTEGRATION_BRANCH")).toBe("develop");
});
