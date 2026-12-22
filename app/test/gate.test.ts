import { describe, expect, test } from "bun:test";
import { gate, readOnlyCommand } from "../src/daemon/gate.ts";

describe("read-only gate", () => {
  test("edits are refused and reads pass", () => {
    expect(gate("edit", undefined)).toBe("reject");
    expect(gate("delete", undefined)).toBe("reject");
    expect(gate("switch_mode", undefined)).toBe("reject");
    expect(gate("read", undefined)).toBe("allow");
    expect(gate("search", undefined)).toBe("allow");
  });
  test("read-only commands pass, others go to the user", () => {
    for (const c of ["ls -la", "git status", "git -C sub log --oneline", "grep -rn foo src", "git branch -a"]) {
      expect(gate("execute", c)).toBe("allow");
    }
    for (const c of ["touch x", "ls > out", "git commit -m x", "find . -delete", "ls; rm x", "git branch -D x", "cat $(echo x)"]) {
      expect(readOnlyCommand(c)).toBe(false);
      expect(gate("execute", c)).toBe("ask-user");
    }
    expect(gate("execute", undefined)).toBe("ask-user");
    expect(gate(undefined, undefined)).toBe("ask-user");
  });
});

describe("read-only gate with the project's guard", () => {
  const { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, chmodSync, rmSync } = require("node:fs") as typeof import("node:fs");
  const { join } = require("node:path") as typeof import("node:path");
  const { tmpdir } = require("node:os") as typeof import("node:os");

  test("chained reads pass through the guard; writes still go to the user", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agflow-gate-"));
    mkdirSync(join(dir, ".agflow", "hooks"), { recursive: true });
    copyFileSync(join(import.meta.dir, "..", "..", "core", "hooks", "command-guard.sh"), join(dir, ".agflow", "hooks", "command-guard.sh"));
    const fakeBin = join(dir, "agflow-bin");
    writeFileSync(fakeBin, `#!/usr/bin/env bash\nexec "${process.execPath}" "${join(import.meta.dir, "..", "src", "cli", "main.ts")}" "$@"\n`);
    chmodSync(fakeBin, 0o755);
    const prevBin = process.env.AGFLOW_BIN;
    process.env.AGFLOW_BIN = fakeBin;
    try {
      const { gateWithGuard } = await import("../src/daemon/gate.ts");
      expect(await gateWithGuard("execute", "git log --oneline -n 30; echo ---; ls -la .worktrees 2>&1 || true", dir)).toBe("allow");
      expect(await gateWithGuard("execute", ".agflow/crew ticket board", dir)).toBe("allow");
      expect(await gateWithGuard("execute", "ls; rm -rf x", dir)).toBe("ask-user");
      expect(await gateWithGuard("execute", "echo hi > out.txt", dir)).toBe("ask-user");
      expect(await gateWithGuard("edit", undefined, dir)).toBe("reject");
    } finally {
      if (prevBin === undefined) delete process.env.AGFLOW_BIN;
      else process.env.AGFLOW_BIN = prevBin;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("without a guard in the project, the plain gate decides", async () => {
    const { gateWithGuard } = await import("../src/daemon/gate.ts");
    expect(await gateWithGuard("execute", "ls; true", "/nonexistent")).toBe("ask-user");
    expect(await gateWithGuard("execute", "ls -la", "/nonexistent")).toBe("allow");
  });
});
