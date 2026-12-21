import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import type { Push, PushSubscriptionJson } from "../shared/contracts";
import { configDir } from "../shared/paths";

z.config({ jitless: true });

const VAPID_SUBJECT = "mailto:agflow@localhost";
const VAPID_EXP_SECONDS = 12 * 60 * 60;
const RECORD_SIZE = 4096;
const TTL_SECONDS = 3600;

const TEXT_ENCODER = new TextEncoder();
const KEY_INFO_PREFIX = TEXT_ENCODER.encode("WebPush: info\0");
const CEK_INFO = TEXT_ENCODER.encode("Content-Encoding: aes128gcm\0");
const NONCE_INFO = TEXT_ENCODER.encode("Content-Encoding: nonce\0");

const SubscriptionSchema = z.object({
  endpoint: z.string().url(),
  keys: z.object({
    p256dh: z.string().min(1),
    auth: z.string().min(1),
  }),
});

const VapidKeysSchema = z.object({
  publicKey: z.string().min(1),
  publicJwk: z.record(z.string(), z.unknown()),
  privateJwk: z.record(z.string(), z.unknown()),
});

const PushStoreSchema = z.object({
  vapid: VapidKeysSchema,
  subscriptions: z.array(SubscriptionSchema),
});

type PushStore = z.infer<typeof PushStoreSchema>;

function isErrnoException(err: unknown): err is NodeJS.ErrnoException {
  return err instanceof Error && "code" in err;
}

export function toBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

export function fromBase64Url(str: string): Uint8Array<ArrayBuffer> {
  const buf = Buffer.from(str, "base64url");
  const out = new Uint8Array(new ArrayBuffer(buf.byteLength));
  out.set(buf);
  return out;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const total = parts.reduce((sum, p) => sum + p.byteLength, 0);
  const out = new Uint8Array(new ArrayBuffer(total));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

async function hkdfBits(
  ikm: Uint8Array<ArrayBuffer>,
  salt: Uint8Array<ArrayBuffer>,
  info: Uint8Array<ArrayBuffer>,
  lengthBytes: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt, info },
    key,
    lengthBytes * 8,
  );
  return new Uint8Array(bits);
}

export interface EncryptOptions {
  /** Fixed 16-byte salt (for deterministic RFC 8291 vector tests). */
  salt?: Uint8Array;
  /** Fixed ephemeral P-256 ECDH key pair (for deterministic RFC 8291 vector tests). */
  serverKeys?: CryptoKeyPair;
}

/**
 * Encrypts a Web Push payload using `aes128gcm` content encoding (RFC 8291 + RFC 8188),
 * single record with `rs = 4096` and WebCrypto (ECDH P-256, HKDF-SHA-256, AES-128-GCM).
 */
export async function encrypt(
  payload: string | Uint8Array,
  subscription: PushSubscriptionJson,
  options: EncryptOptions = {},
): Promise<Uint8Array<ArrayBuffer>> {
  const plaintext = typeof payload === "string" ? TEXT_ENCODER.encode(payload) : payload;
  const uaPublicBytes = fromBase64Url(subscription.keys.p256dh);
  const authSecret = fromBase64Url(subscription.keys.auth);

  if (uaPublicBytes.byteLength !== 65 || uaPublicBytes[0] !== 0x04) {
    throw new Error("Invalid subscription p256dh key: expected 65-byte uncompressed P-256 point.");
  }
  if (authSecret.byteLength !== 16) {
    throw new Error("Invalid subscription auth secret: expected 16 bytes.");
  }

  let salt: Uint8Array<ArrayBuffer>;
  if (options.salt) {
    if (options.salt.byteLength !== 16) {
      throw new Error("Salt must be 16 bytes.");
    }
    salt = new Uint8Array(new ArrayBuffer(16));
    salt.set(options.salt);
  } else {
    salt = new Uint8Array(new ArrayBuffer(16));
    crypto.getRandomValues(salt);
  }

  const serverKeys =
    options.serverKeys ??
    ((await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
      "deriveBits",
    ])) as CryptoKeyPair);

  const uaPublicKey = await crypto.subtle.importKey(
    "raw",
    uaPublicBytes,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );

  const asPublicBytes = new Uint8Array(await crypto.subtle.exportKey("raw", serverKeys.publicKey));
  const ecdhSecret = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "ECDH", public: uaPublicKey },
      serverKeys.privateKey,
      256,
    ),
  );

  // RFC 8291 Section 3.3: IKM = HKDF(salt=auth_secret, ikm=ecdh_secret, info="WebPush: info\0" || ua_pub || as_pub, 32)
  const keyInfo = concatBytes(KEY_INFO_PREFIX, uaPublicBytes, asPublicBytes);
  const ikm = await hkdfBits(ecdhSecret, authSecret, keyInfo, 32);

  // RFC 8291 Section 3.4: CEK (16 bytes) and NONCE (12 bytes)
  const cek = await hkdfBits(ikm, salt, CEK_INFO, 16);
  const nonce = await hkdfBits(ikm, salt, NONCE_INFO, 12);

  // Single final record delimiter (0x02), no extra padding bytes.
  const paddedPlaintext = concatBytes(plaintext, new Uint8Array([0x02]));
  const aesKey = await crypto.subtle.importKey("raw", cek, { name: "AES-GCM" }, false, ["encrypt"]);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, tagLength: 128 }, aesKey, paddedPlaintext),
  );

  // RFC 8188 header: salt (16) || rs (4 BE) || idlen (1) || keyid (65)
  const rsAndLen = new Uint8Array(5);
  const view = new DataView(rsAndLen.buffer);
  view.setUint32(0, RECORD_SIZE, false);
  rsAndLen[4] = asPublicBytes.byteLength;

  return concatBytes(salt, rsAndLen, asPublicBytes, ciphertext);
}

/** Builds a VAPID (RFC 8292) ES256 JWT for the given endpoint origin. */
export async function createVapidJwt(
  endpoint: string,
  privateKey: CryptoKey,
  nowMs: number = Date.now(),
): Promise<string> {
  const aud = new URL(endpoint).origin;
  const exp = Math.floor(nowMs / 1000) + VAPID_EXP_SECONDS;

  const headerB64 = toBase64Url(TEXT_ENCODER.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const payloadB64 = toBase64Url(
    TEXT_ENCODER.encode(JSON.stringify({ aud, exp, sub: VAPID_SUBJECT })),
  );
  const signingInput = TEXT_ENCODER.encode(`${headerB64}.${payloadB64}`);

  const signature = new Uint8Array(
    await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, privateKey, signingInput),
  );

  return `${headerB64}.${payloadB64}.${toBase64Url(signature)}`;
}

async function generateVapidKeys(): Promise<z.infer<typeof VapidKeysSchema>> {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;

  const rawPublic = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const publicJwk = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as Record<string, unknown>;
  const privateJwk = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as Record<string, unknown>;

  return {
    publicKey: toBase64Url(rawPublic),
    publicJwk,
    privateJwk,
  };
}

export interface FilePushOptions {
  /** Override push.json location (defaults to configDir()/push.json). */
  filePath?: string;
  /** Injectable clock in epoch milliseconds (default: Date.now). */
  now?: () => number;
}

export class FilePush implements Push {
  private readonly customFilePath?: string;
  private readonly now: () => number;

  constructor(options: FilePushOptions = {}) {
    this.customFilePath = options.filePath;
    this.now = options.now ?? (() => Date.now());
  }

  private getFilePath(): string {
    return this.customFilePath ?? join(configDir(), "push.json");
  }

  private async loadOrCreate(): Promise<PushStore> {
    const filePath = this.getFilePath();
    try {
      const raw = await readFile(filePath, "utf8");
      const parsed: unknown = JSON.parse(raw);
      return PushStoreSchema.parse(parsed);
    } catch (err) {
      if (isErrnoException(err) && err.code === "ENOENT") {
        const store: PushStore = {
          vapid: await generateVapidKeys(),
          subscriptions: [],
        };
        await this.save(store);
        return store;
      }
      throw err;
    }
  }

  private async save(store: PushStore): Promise<void> {
    const filePath = this.getFilePath();
    const dir = dirname(filePath);
    await mkdir(dir, { recursive: true });

    const tmpPath = join(dir, `.push.${process.pid}.${randomUUID()}.tmp`);
    const body = `${JSON.stringify(store, null, 2)}\n`;
    try {
      await writeFile(tmpPath, body, { encoding: "utf8", mode: 0o600 });
      await chmod(tmpPath, 0o600);
      await rename(tmpPath, filePath);
    } catch (err) {
      await unlink(tmpPath).catch(() => {});
      throw err;
    }
  }

  async publicKey(): Promise<string> {
    const store = await this.loadOrCreate();
    return store.vapid.publicKey;
  }

  async subscribe(subscription: PushSubscriptionJson): Promise<void> {
    const valid = SubscriptionSchema.parse(subscription);
    const p256dh = fromBase64Url(valid.keys.p256dh);
    const auth = fromBase64Url(valid.keys.auth);
    if (p256dh.byteLength !== 65 || p256dh[0] !== 0x04) {
      throw new Error("Invalid subscription p256dh key.");
    }
    if (auth.byteLength !== 16) {
      throw new Error("Invalid subscription auth secret.");
    }

    const store = await this.loadOrCreate();
    const filtered = store.subscriptions.filter((s) => s.endpoint !== valid.endpoint);
    filtered.push(valid);
    await this.save({ ...store, subscriptions: filtered });
  }

  async unsubscribe(endpoint: string): Promise<void> {
    const store = await this.loadOrCreate();
    const filtered = store.subscriptions.filter((s) => s.endpoint !== endpoint);
    if (filtered.length !== store.subscriptions.length) {
      await this.save({ ...store, subscriptions: filtered });
    }
  }

  async notify(payload: {
    title: string;
    body: string;
    url?: string;
    tag?: string;
  }): Promise<{ sent: number; removed: number }> {
    const store = await this.loadOrCreate();
    if (store.subscriptions.length === 0) {
      return { sent: 0, removed: 0 };
    }

    const privateKey = await crypto.subtle.importKey(
      "jwk",
      store.vapid.privateJwk as JsonWebKey,
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["sign"],
    );

    const payloadJson = JSON.stringify(payload);
    const goneEndpoints = new Set<string>();
    let sent = 0;

    for (const sub of store.subscriptions) {
      try {
        const encryptedBody = await encrypt(payloadJson, sub);
        const jwt = await createVapidJwt(sub.endpoint, privateKey, this.now());

        const res = await fetch(sub.endpoint, {
          method: "POST",
          headers: {
            Authorization: `vapid t=${jwt}, k=${store.vapid.publicKey}`,
            "Content-Encoding": "aes128gcm",
            "Content-Type": "application/octet-stream",
            TTL: String(TTL_SECONDS),
          },
          body: encryptedBody,
        });

        if (res.status >= 200 && res.status < 300) {
          sent++;
        } else if (res.status === 404 || res.status === 410) {
          goneEndpoints.add(sub.endpoint);
        }
      } catch {
        // Network error for one subscription does not block notifying the rest.
      }
    }

    if (goneEndpoints.size > 0) {
      const remaining = store.subscriptions.filter((s) => !goneEndpoints.has(s.endpoint));
      await this.save({ ...store, subscriptions: remaining });
    }

    return { sent, removed: goneEndpoints.size };
  }
}
