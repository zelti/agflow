import { describe, expect, test } from "bun:test";
import type { Stack } from "../src/kit/stack.ts";
import { smoke } from "../src/kit/worktree.ts";

const stack = (start?: boolean): Stack =>
  ({
    name: "fake",
    siteUrl: (n: string) => `https://shop-t${n}.test`,
    ...(start === undefined ? {} : { start: () => start }),
  }) as unknown as Stack;
const noWait = () => "ok" as const;

describe("crew wt smoke", () => {
  test("passes when the started app answers below 500", () => {
    const asked: string[] = [];
    expect(smoke(stack(true), "3", "/w", (url) => (asked.push(url), 302), noWait)).toBe(0);
    expect(asked).toEqual(["https://shop-t3.test"]);
  });

  test("waits for a site that is still starting", () => {
    const codes = [0, 502, 200];
    expect(smoke(stack(true), "3", "/w", () => codes.shift() ?? 0, noWait)).toBe(0);
  });

  test("fails on a server error, or when the app does not start", () => {
    expect(smoke(stack(true), "3", "/w", () => 500, noWait)).toBe(1);
    let asked = false;
    expect(smoke(stack(false), "3", "/w", () => ((asked = true), 200), noWait)).toBe(1);
    expect(asked).toBe(false);
  });

  test("is skipped when the stack cannot start the app", () => {
    expect(smoke(stack(), "3", "/w", () => 500, noWait)).toBe(0);
  });
});
