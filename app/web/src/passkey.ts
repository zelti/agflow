// The phone's passkey for the terminal (WebAuthn, ES256): registered once in Settings, asked when the terminal
// opens. The server checks everything (canal 062); this only talks to the browser and moves bytes as base64url.

import { ref } from "vue";
import { api } from "./api.ts";

/** What /api/terminal/state answers: whether the terminal (and the files) can open from this phone. */
export interface TerminalState {
  enabled: boolean;
  pairing: boolean;
  passkeys: number;
  unlocked: boolean;
}

/** Whether the terminal is on (agflow terminal enable), read once: the top bar shows its button only then. */
export const terminalOn = ref(false);
let checked = false;
export function checkTerminalOnce(): void {
  if (checked) return;
  checked = true;
  void api.get<{ enabled: boolean }>("/terminal/state").then((s) => (terminalOn.value = s.enabled), () => (checked = false));
}

const toB64 = (buf: ArrayBuffer) => {
  let text = "";
  for (const byte of new Uint8Array(buf)) text += String.fromCharCode(byte);
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const fromB64 = (text: string): Uint8Array<ArrayBuffer> => {
  const plain = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(new ArrayBuffer(plain.length));
  for (let i = 0; i < plain.length; i++) out[i] = plain.charCodeAt(i);
  return out;
};

export const passkeysSupported = () => typeof window !== "undefined" && !!window.PublicKeyCredential && !!navigator.credentials;

/** Registers this phone's passkey; the PC must have opened the window (agflow terminal enable). */
export async function registerPasskey(label: string): Promise<void> {
  const options = await api.post<{ challenge: string; rpId: string; userId: string; exclude: string[] }>("/terminal/passkey/options");
  const credential = (await navigator.credentials.create({
    publicKey: {
      challenge: fromB64(options.challenge),
      rp: { id: options.rpId, name: "agflow" },
      user: { id: fromB64(options.userId), name: "agflow", displayName: "agflow · terminal" },
      pubKeyCredParams: [{ type: "public-key", alg: -7 }],
      authenticatorSelection: { userVerification: "required", residentKey: "preferred" },
      excludeCredentials: options.exclude.map((id) => ({ type: "public-key" as const, id: fromB64(id) })),
      timeout: 60_000,
    },
  })) as PublicKeyCredential | null;
  if (!credential) throw new Error("cancelled");
  const response = credential.response as AuthenticatorAttestationResponse;
  const publicKey = response.getPublicKey();
  if (!publicKey) throw new Error("this browser does not give the passkey's public key");
  await api.post("/terminal/passkey", {
    id: credential.id,
    publicKey: toB64(publicKey),
    algorithm: response.getPublicKeyAlgorithm(),
    authenticatorData: toB64(response.getAuthenticatorData()),
    clientDataJSON: toB64(response.clientDataJSON),
    label,
  });
}

/** Opens the terminal with the passkey (fingerprint, face or PIN). */
export async function unlockWithPasskey(): Promise<void> {
  const options = await api.post<{ challenge: string; rpId: string; allow: string[] }>("/terminal/unlock/options");
  const credential = (await navigator.credentials.get({
    publicKey: {
      challenge: fromB64(options.challenge),
      rpId: options.rpId,
      allowCredentials: options.allow.map((id) => ({ type: "public-key" as const, id: fromB64(id) })),
      userVerification: "required",
      timeout: 60_000,
    },
  })) as PublicKeyCredential | null;
  if (!credential) throw new Error("cancelled");
  const response = credential.response as AuthenticatorAssertionResponse;
  await api.post("/terminal/unlock", {
    id: credential.id,
    authenticatorData: toB64(response.authenticatorData),
    clientDataJSON: toB64(response.clientDataJSON),
    signature: toB64(response.signature),
  });
}
