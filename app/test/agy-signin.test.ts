import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agyDriver } from "../src/daemon/agents/agy.ts";

const saved = { PATH: process.env.PATH, ACP: process.env.AGFLOW_AGY_ACP };
afterEach(() => {
  process.env.PATH = saved.PATH;
  if (saved.ACP === undefined) delete process.env.AGFLOW_AGY_ACP;
  else process.env.AGFLOW_AGY_ACP = saved.ACP;
});

function fakeAgy(exitCode: number): void {
  const bin = mkdtempSync(join(tmpdir(), "agflow-agy-"));
  writeFileSync(join(bin, "agy"), `#!/bin/sh\n[ "$1 $2" = "login --status" ] && exit ${exitCode}\nexit 9\n`);
  chmodSync(join(bin, "agy"), 0o755);
  process.env.PATH = `${bin}:${saved.PATH}`;
  delete process.env.AGFLOW_AGY_ACP;
}

test("agy login --status decides whether Antigravity is signed in", async () => {
  fakeAgy(0);
  expect(await agyDriver.signedIn!()).toBe(true);
  fakeAgy(1);
  expect(await agyDriver.signedIn!()).toBe(false);
});
