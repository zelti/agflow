// Pictures the user sends in a conversation: checked, kept in agflow's own data folder (never in the project),
// and given to the agent with the message. The panel makes them smaller before it sends them.

import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { dataDir } from "../shared/paths.ts";

const EXTENSIONS = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" } as const;
type ImageType = keyof typeof EXTENSIONS;
const TYPES = Object.fromEntries(Object.entries(EXTENSIONS).map(([type, ext]) => [ext, type])) as Record<string, ImageType>;

export const MAX_IMAGES = 5;
/** Claude takes at most 5 MB per image, counted in base64. */
const MAX_BASE64 = 5_000_000;

/** Images of one message: base64, without the data: prefix. */
export const ImagesBody = z.array(z.object({ data: z.string().min(1).max(MAX_BASE64) })).max(MAX_IMAGES);

export interface SentImage {
  /** Its file name, in the session's folder. */
  name: string;
  mimeType: ImageType;
  data: string;
}

/** The picture's type by its first bytes: what the sender says is not trusted. */
export function imageType(bytes: Uint8Array): ImageType | undefined {
  const head = Buffer.from(bytes.subarray(0, 12));
  if (head.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return "image/jpeg";
  if (head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (head.toString("latin1", 0, 4) === "RIFF" && head.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  return undefined;
}

const folder = (sessionId: string) => join(dataDir(), "images", sessionId);

/** Checks every image first, so a bad one leaves nothing behind, and then keeps them. */
export function saveImages(sessionId: string, images: z.infer<typeof ImagesBody> = []): SentImage[] {
  const checked = images.map(({ data }) => {
    const bytes = Buffer.from(data, "base64");
    const mimeType = imageType(bytes);
    if (!mimeType) throw new Error("only PNG, JPEG and WebP images can be sent");
    return { name: `${randomUUID()}.${EXTENSIONS[mimeType]}`, mimeType, bytes };
  });
  if (checked.length) mkdirSync(folder(sessionId), { recursive: true, mode: 0o700 });
  return checked.map(({ name, mimeType, bytes }) => {
    writeFileSync(join(folder(sessionId), name), bytes, { mode: 0o600 });
    return { name, mimeType, data: bytes.toString("base64") };
  });
}

/** An image of a conversation, or undefined when there is none by that name. */
export function readImage(sessionId: string, name: string): { bytes: Buffer<ArrayBuffer>; mimeType: ImageType } | undefined {
  const ext = /^[0-9a-f-]{36}\.(jpg|png|webp)$/.exec(name)?.[1];
  if (!ext || !/^[\w-]+$/.test(sessionId)) return undefined;
  try {
    return { bytes: readFileSync(join(folder(sessionId), name)), mimeType: TYPES[ext]! };
  } catch {
    return undefined;
  }
}
