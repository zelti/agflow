import type { StoredEvent } from "./types.ts";

/** An error from the daemon, with its HTTP status. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
  }
}

let csrf = "";
/** Called when any request finds the login gone, so the app can show the login screen. */
let onLoggedOut: () => void = () => {};

export function setCsrf(token: string): void {
  csrf = token;
}
export function whenLoggedOut(handler: () => void): void {
  onLoggedOut = handler;
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (method !== "GET") headers["x-csrf-token"] = csrf;
  const response = await fetch(`/api${path}`, {
    method,
    headers,
    credentials: "same-origin",
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const data = (await response.json().catch(() => ({}))) as { error?: string; retryAfterSeconds?: number };
  if (!response.ok) {
    if (response.status === 401 && !path.startsWith("/auth")) onLoggedOut();
    throw new ApiError(data.error ?? response.statusText, response.status, data.retryAfterSeconds);
  }
  return data as T;
}

export const api = {
  get: <T>(path: string) => request<T>("GET", path),
  post: <T>(path: string, body: unknown = {}) => request<T>("POST", path, body),
  put: <T>(path: string, body: unknown = {}) => request<T>("PUT", path, body),
  delete: <T>(path: string) => request<T>("DELETE", path),
};

/**
 * Follows a session's events (NDJSON). Reconnects from the last sequence number when the connection drops,
 * until the session ends or `stop()` is called.
 */
export function followEvents(sessionId: string, onEvent: (event: StoredEvent) => void, onEnd: () => void): () => void {
  const controller = new AbortController();
  let last = 0;
  let stopped = false;

  const run = async () => {
    while (!stopped) {
      try {
        const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/events?follow=1&after=${last}`, {
          signal: controller.signal,
          credentials: "same-origin",
        });
        if (response.status === 401) return onLoggedOut();
        if (!response.ok || !response.body) throw new Error(String(response.status));
        const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
        let buffer = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += value;
          let newline: number;
          while ((newline = buffer.indexOf("\n")) >= 0) {
            const line = buffer.slice(0, newline).trim();
            buffer = buffer.slice(newline + 1);
            if (!line) continue; // heartbeat
            const event = JSON.parse(line) as StoredEvent;
            if (event.seq <= last) continue;
            last = event.seq;
            onEvent(event);
          }
        }
        // The server closes the stream when the session has ended; a dropped connection reconnects.
        const live = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}`, { credentials: "same-origin" });
        if (live.status === 404) {
          stopped = true;
          onEnd();
        }
      } catch {
        if (stopped) return;
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
    }
  };
  void run();
  return () => {
    stopped = true;
    controller.abort();
  };
}
