import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileAuth, verifyCsrf } from "../src/daemon/auth";

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;

describe("verifyCsrf", () => {
  test("returns true for matching tokens and false for mismatches or empty strings", () => {
    expect(verifyCsrf("abc123", "abc123")).toBe(true);
    expect(verifyCsrf("abc123", "abc124")).toBe(false);
    expect(verifyCsrf("abc123", "abc")).toBe(false);
    expect(verifyCsrf("", "")).toBe(false);
  });
});

describe("FileAuth", () => {
  let workDir: string;
  let prevAgflowHome: string | undefined;

  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), "agflow-auth-test-"));
    prevAgflowHome = process.env.AGFLOW_HOME;
    process.env.AGFLOW_HOME = join(workDir, "agflow-home");
  });

  afterEach(() => {
    if (prevAgflowHome === undefined) {
      delete process.env.AGFLOW_HOME;
    } else {
      process.env.AGFLOW_HOME = prevAgflowHome;
    }
    rmSync(workDir, { recursive: true, force: true });
  });

  test("reports no-password before setPassword and enforces minimum length", async () => {
    const auth = new FileAuth();
    expect(auth.hasPassword()).toBe(false);
    expect(await auth.login("anything1234", "127.0.0.1")).toEqual({ ok: false, reason: "no-password" });
    await expect(auth.setPassword("short")).rejects.toThrow("at least 10 characters");
  });

  test("stores argon2id hash with mode 0600, logs in, checks CSRF, and logs out", async () => {
    let clock = Date.parse("2026-12-20T00:00:00.000Z");
    const auth = new FileAuth({ now: () => clock });

    await auth.setPassword("correct-horse-battery");
    expect(auth.hasPassword()).toBe(true);

    const authFile = join(workDir, "agflow-home", "config", "auth.json");
    expect(statSync(authFile).mode & 0o777).toBe(0o600);

    const res = await auth.login("correct-horse-battery", "local");
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error("expected ok");
    expect(res.token.length).toBe(43); // 32 bytes in base64url
    expect(res.csrf.length).toBe(43);
    expect(res.expiresAt).toBe("2026-12-27T00:00:00.000Z");

    const checked = auth.check(res.token);
    expect(checked).toEqual({ csrf: res.csrf });
    expect(verifyCsrf(checked!.csrf, res.csrf)).toBe(true);

    auth.logout(res.token);
    expect(auth.check(res.token)).toBeUndefined();
  });

  test("replacing password invalidates all existing sessions", async () => {
    const auth = new FileAuth();
    await auth.setPassword("first-password-123");
    const login = await auth.login("first-password-123", "local");
    expect(login.ok).toBe(true);
    if (!login.ok) throw new Error("expected ok");

    await auth.setPassword("second-password-456");
    expect(auth.check(login.token)).toBeUndefined();
    expect(await auth.login("first-password-123", "local")).toEqual({ ok: false, reason: "wrong-password" });
    expect((await auth.login("second-password-456", "local")).ok).toBe(true);
  });

  test("enforces idle timeout (refreshing on check) and 7-day absolute cap", async () => {
    let clock = Date.parse("2026-12-20T00:00:00.000Z");
    const auth = new FileAuth({ idleMinutes: 30, now: () => clock });
    await auth.setPassword("my-secret-password");

    const s1 = await auth.login("my-secret-password", "local");
    if (!s1.ok) throw new Error("expected ok");

    // Active every 20 minutes keeps session alive.
    clock += 20 * MINUTE;
    expect(auth.check(s1.token)).toBeDefined();
    clock += 20 * MINUTE;
    expect(auth.check(s1.token)).toBeDefined();

    // 30 minutes idle expires it.
    clock += 30 * MINUTE;
    expect(auth.check(s1.token)).toBeUndefined();

    // Absolute 7-day cap expires even if refreshed shortly before.
    const s2 = await auth.login("my-secret-password", "local");
    if (!s2.ok) throw new Error("expected ok");

    for (let i = 0; i < 7 * 24 * 3 - 1; i++) {
      clock += 20 * MINUTE;
      expect(auth.check(s2.token)).toBeDefined();
    }
    // Now at 6d 23h 40m; advance 20m to hit exactly 7 days.
    clock += 20 * MINUTE;
    expect(auth.check(s2.token)).toBeUndefined();
  });

  test("locks clientKey for 15 minutes after 5 failed attempts without affecting other keys", async () => {
    let clock = Date.parse("2026-12-20T00:00:00.000Z");
    const auth = new FileAuth({ now: () => clock });
    await auth.setPassword("valid-pass-12345");

    for (let i = 0; i < 4; i++) {
      expect(await auth.login("wrong-pass-0000", "10.0.0.1")).toEqual({
        ok: false,
        reason: "wrong-password",
      });
    }

    // 5th failure triggers 15-minute lockout.
    expect(await auth.login("wrong-pass-0000", "10.0.0.1")).toEqual({
      ok: false,
      reason: "locked",
      retryAfterSeconds: 900,
    });

    // Even the right password is rejected while locked.
    clock += 5 * MINUTE;
    expect(await auth.login("valid-pass-12345", "10.0.0.1")).toEqual({
      ok: false,
      reason: "locked",
      retryAfterSeconds: 600,
    });

    // Another clientKey is unaffected.
    expect((await auth.login("valid-pass-12345", "10.0.0.2")).ok).toBe(true);

    // After 15 minutes total, the lock expires and login works again.
    clock += 10 * MINUTE;
    expect((await auth.login("valid-pass-12345", "10.0.0.1")).ok).toBe(true);
  });
});
