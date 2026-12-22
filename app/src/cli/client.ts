// Talks to the local daemon over its Unix socket.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { dataDir } from "../shared/paths.ts";
import type { StoredEvent } from "../shared/types.ts";

export function socketPath(): string {
  return process.env.AGFLOW_SOCKET ?? join(dataDir(), "agflow.sock");
}

export class DaemonError extends Error {}

export async function call<T>(method: "GET" | "POST" | "DELETE", path: string, body?: unknown): Promise<T> {
  const socket = socketPath();
  if (!existsSync(socket)) throw new DaemonError("the agflow service is not running; start it with: agflow serve");
  let response: Response;
  try {
    response = await fetch(`http://agflow${path}`, {
      method,
      unix: socket,
      ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
    });
  } catch {
    throw new DaemonError("the agflow service does not answer; start it with: agflow serve");
  }
  const data: unknown = await response.json();
  if (!response.ok) {
    const error = typeof data === "object" && data !== null && "error" in data ? String(data.error) : response.statusText;
    throw new DaemonError(error);
  }
  return data as T;
}

/** Streams a session's events. Stops when the session ends, or when `until` returns true. */
export async function follow(
  sessionId: string,
  onEvent: (event: StoredEvent) => void,
  options: { after?: number; until?: (event: StoredEvent) => boolean; signal?: AbortSignal } = {},
): Promise<void> {
  const response = await fetch(`http://agflow/sessions/${sessionId}/events?follow=1&after=${options.after ?? 0}`, {
    unix: socketPath(),
    ...(options.signal ? { signal: options.signal } : {}),
  });
  if (!response.ok || !response.body) throw new DaemonError(`cannot follow session ${sessionId}`);
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      buffer += value;
      let newline: number;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (!line) continue;
        const event = JSON.parse(line) as StoredEvent;
        onEvent(event);
        if (options.until?.(event)) return;
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}
