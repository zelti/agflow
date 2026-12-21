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
