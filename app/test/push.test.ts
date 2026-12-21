import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encrypt, FilePush, fromBase64Url, toBase64Url } from "../src/daemon/push";
import type { PushSubscriptionJson } from "../src/shared/contracts";

// RFC 8291 Section 5 official test vector ("When I grow up, I want to be a watermelon").
const RFC8291_PLAINTEXT = "When I grow up, I want to be a watermelon";
const RFC8291_UA_PUBLIC =
  "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4";
const RFC8291_AUTH_SECRET = "BTBZMqHH6r4Tts7J_aSIgg";
const RFC8291_AS_PRIVATE = "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw";
const RFC8291_AS_PUBLIC =
  "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8";
const RFC8291_SALT = "DGv6ra1nlYgDCS1FRnbzlw";
const RFC8291_EXPECTED_BODY =
  "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN";

async function importFixedEcdhPair(publicB64Url: string, privateB64Url: string): Promise<CryptoKeyPair> {
  const pubRaw = fromBase64Url(publicB64Url);
  const x = toBase64Url(pubRaw.subarray(1, 33));
  const y = toBase64Url(pubRaw.subarray(33, 65));

  const publicKey = await crypto.subtle.importKey(
    "raw",
    pubRaw,
    { name: "ECDH", namedCurve: "P-256" },
    true,
    [],
  );
  const privateKey = await crypto.subtle.importKey(
    "jwk",
    { kty: "EC", crv: "P-256", x, y, d: privateB64Url },
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"],
  );
  return { publicKey, privateKey };
}

async function generateBrowserSubscription(endpoint: string): Promise<PushSubscriptionJson> {
  const pair = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveBits",
  ])) as CryptoKeyPair;
  const pubRaw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const auth = new Uint8Array(16);
  crypto.getRandomValues(auth);
  return {
    endpoint,
    keys: {
      p256dh: toBase64Url(pubRaw),
      auth: toBase64Url(auth),
    },
  };
}

describe("RFC 8291 aes128gcm encryption", () => {
  test("matches RFC 8291 Section 5 test vector byte-for-byte", async () => {
    const serverKeys = await importFixedEcdhPair(RFC8291_AS_PUBLIC, RFC8291_AS_PRIVATE);
    const salt = fromBase64Url(RFC8291_SALT);
    const subscription: PushSubscriptionJson = {
      endpoint: "https://push.example.net/push/JzLQ3raZJfFBR0aqvOMsLrt54w4rJUsV",
      keys: {
        p256dh: RFC8291_UA_PUBLIC,
        auth: RFC8291_AUTH_SECRET,
      },
    };

    const body = await encrypt(RFC8291_PLAINTEXT, subscription, { salt, serverKeys });
    expect(toBase64Url(body)).toBe(RFC8291_EXPECTED_BODY);
  });
});

describe("FilePush", () => {
  let workDir: string;
  let prevAgflowHome: string | undefined;

  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), "agflow-push-test-"));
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

  test("generates and persists VAPID keys with mode 0600", async () => {
    const push = new FilePush();
    const pub1 = await push.publicKey();
    const pubRaw = fromBase64Url(pub1);
    expect(pubRaw.byteLength).toBe(65);
    expect(pubRaw[0]).toBe(0x04);

    // Second instance reads the same key from disk.
    const push2 = new FilePush();
    expect(await push2.publicKey()).toBe(pub1);

    const pushFile = join(workDir, "agflow-home", "config", "push.json");
    expect(statSync(pushFile).mode & 0o777).toBe(0o600);
  });

  test("notifies local push servers (201 sent, 410 removed) with valid VAPID ES256 JWT and aes128gcm body", async () => {
    const received: {
      auth: string | null;
      encoding: string | null;
      ttl: string | null;
      bodyLen: number;
    }[] = [];

    const okServer = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const bytes = new Uint8Array(await req.arrayBuffer());
        received.push({
          auth: req.headers.get("authorization"),
          encoding: req.headers.get("content-encoding"),
          ttl: req.headers.get("ttl"),
          bodyLen: bytes.byteLength,
        });
        return new Response(null, { status: 201 });
      },
    });

    const goneServer = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch() {
        return new Response(null, { status: 410 });
      },
    });

    try {
      const fixedNow = Date.parse("2026-12-20T22:00:00.000Z");
      const push = new FilePush({ now: () => fixedNow });
      const vapidPubB64 = await push.publicKey();

      const okEndpoint = `http://127.0.0.1:${okServer.port}/sub-ok`;
      const goneEndpoint = `http://127.0.0.1:${goneServer.port}/sub-gone`;

      await push.subscribe(await generateBrowserSubscription(okEndpoint));
      await push.subscribe(await generateBrowserSubscription(goneEndpoint));

      const result = await push.notify({
        title: "Approval needed",
        body: "Ticket #12 wants to run a command",
        url: "/sessions/1",
        tag: "perm-1",
      });

      expect(result).toEqual({ sent: 1, removed: 1 });
      expect(received).toHaveLength(1);

      const req = received[0]!;
      expect(req.encoding).toBe("aes128gcm");
      expect(req.ttl).toBe("3600");
      expect(req.bodyLen).toBeGreaterThan(86);

      // Verify VAPID Authorization header format and ES256 signature.
      const authMatch = /^vapid t=([^,]+), k=(.+)$/.exec(req.auth ?? "");
      expect(authMatch).not.toBeNull();
      const jwt = authMatch![1]!;
      const k = authMatch![2]!;
      expect(k).toBe(vapidPubB64);

      const parts = jwt.split(".");
      expect(parts).toHaveLength(3);
      const header = JSON.parse(Buffer.from(parts[0]!, "base64url").toString("utf8")) as {
        typ: string;
        alg: string;
      };
      const claims = JSON.parse(Buffer.from(parts[1]!, "base64url").toString("utf8")) as {
        aud: string;
        exp: number;
        sub: string;
      };
      expect(header).toEqual({ typ: "JWT", alg: "ES256" });
      expect(claims.aud).toBe(`http://127.0.0.1:${okServer.port}`);
      expect(claims.sub).toBe("mailto:agflow@localhost");
      expect(claims.exp).toBe(Math.floor(fixedNow / 1000) + 12 * 3600);

      const verifyKey = await crypto.subtle.importKey(
        "raw",
        fromBase64Url(vapidPubB64),
        { name: "ECDSA", namedCurve: "P-256" },
        false,
        ["verify"],
      );
      const sigOk = await crypto.subtle.verify(
        { name: "ECDSA", hash: "SHA-256" },
        verifyKey,
        fromBase64Url(parts[2]!),
        new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
      );
      expect(sigOk).toBe(true);

      // Verify the 410 subscription was removed from push.json while 201 stayed.
      const pushFile = join(workDir, "agflow-home", "config", "push.json");
      const persisted = JSON.parse(readFileSync(pushFile, "utf8")) as {
        subscriptions: PushSubscriptionJson[];
      };
      expect(persisted.subscriptions.map((s) => s.endpoint)).toEqual([okEndpoint]);

      // Unsubscribe removes the remaining one.
      await push.unsubscribe(okEndpoint);
      const afterUnsub = JSON.parse(readFileSync(pushFile, "utf8")) as {
        subscriptions: PushSubscriptionJson[];
      };
      expect(afterUnsub.subscriptions).toEqual([]);
    } finally {
      okServer.stop(true);
      goneServer.stop(true);
    }
  });
});
