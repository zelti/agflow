// A minimal Agent Client Protocol (ACP) client: JSON-RPC 2.0, one JSON object per line, over a child's stdio.
// Written by hand instead of using @agentclientprotocol/sdk so it stays small, typed and ahead-of-time compilable.

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type JsonObject = { [key: string]: Json };

export class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: Json,
  ) {
    super(message);
  }
}

/** Handles a request the agent sends to us (e.g. session/request_permission). */
export type RequestHandler = (method: string, params: JsonObject) => Promise<Json>;
/** Receives a notification the agent sends to us (e.g. session/update). */
export type NotificationHandler = (method: string, params: JsonObject) => void;

export interface AgentProcessOptions {
  command: string;
  args: string[];
  cwd: string;
  env?: Record<string, string | undefined>;
  onRequest: RequestHandler;
  onNotification: NotificationHandler;
  /** Called once when the process ends, for any reason. */
  onExit: (code: number | null, signal: string | null, stderrTail: string) => void;
}

interface Pending {
  resolve: (value: Json) => void;
  reject: (error: Error) => void;
}

const STDERR_TAIL = 4000;

/** One agent process and the JSON-RPC connection to it. */
export class AgentConnection {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly pending = new Map<number, Pending>();
  private nextId = 0;
  private buffer = "";
  private stderrTail = "";
  private exited = false;

  constructor(private readonly options: AgentProcessOptions) {
    // detached: the agent gets its own process group, so close() can stop everything it started.
    this.child = spawn(options.command, options.args, {
      cwd: options.cwd,
      env: { ...process.env, ...options.env },
      detached: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child.stdout.setEncoding("utf8");
    this.child.stderr.setEncoding("utf8");
    this.child.stdout.on("data", (chunk: string) => this.onData(chunk));
    this.child.stderr.on("data", (chunk: string) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-STDERR_TAIL);
    });
    this.child.stdin.on("error", () => {
      // The process died while we were writing; the exit handler reports it.
    });
    this.child.on("error", (error: Error) => this.finish(null, null, error.message));
    this.child.on("exit", (code: number | null, signal: string | null) => this.finish(code, signal));
  }

  get pid(): number | undefined {
    return this.child.pid;
  }

  get alive(): boolean {
    return !this.exited;
  }

  request(method: string, params: JsonObject): Promise<Json> {
    if (this.exited) return Promise.reject(new Error(`agent process has exited; cannot send ${method}`));
    const id = ++this.nextId;
    return new Promise<Json>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.write({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method: string, params: JsonObject): void {
    if (!this.exited) this.write({ jsonrpc: "2.0", method, params });
  }

  /** Closes stdin, then stops the whole process group: SIGTERM, and SIGKILL after `graceMs`. */
  async close(graceMs = 5000): Promise<void> {
    if (this.exited) return;
    this.child.stdin.end();
    const done = new Promise<void>((resolve) => this.child.once("exit", () => resolve()));
    const timer = (ms: number) => new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), ms));
    if ((await Promise.race([done, timer(1000)])) !== "timeout") return;
    this.signalGroup("SIGTERM");
    if ((await Promise.race([done, timer(graceMs)])) !== "timeout") return;
    this.signalGroup("SIGKILL");
    await Promise.race([done, timer(1000)]);
  }

  private signalGroup(signal: NodeJS.Signals): void {
    const pid = this.child.pid;
    if (pid === undefined) return;
    try {
      process.kill(-pid, signal);
    } catch {
      // Already gone.
    }
  }

  private write(message: JsonObject): void {
    this.child.stdin.write(JSON.stringify(message) + "\n");
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let newline: number;
    while ((newline = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (line) this.onLine(line);
    }
  }

  private onLine(line: string): void {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      return; // Agents sometimes print stray lines; ACP messages are always JSON objects.
    }
    if (!isObject(message)) return;
    const id = message.id;
    const method = message.method;
    const params = isObject(message.params) ? message.params : {};

    if (typeof method === "string" && (typeof id === "number" || typeof id === "string")) {
      void this.answer(id, method, params);
    } else if (typeof method === "string") {
      try {
        this.options.onNotification(method, params);
      } catch {
        // A broken listener must not break the connection.
      }
    } else if (typeof id === "number") {
      const pending = this.pending.get(id);
      if (!pending) return;
      this.pending.delete(id);
      const error = message.error;
      if (isObject(error)) {
        const code = typeof error.code === "number" ? error.code : -32603;
        const text = typeof error.message === "string" ? error.message : "agent error";
        pending.reject(new RpcError(code, text, error.data));
      } else {
        pending.resolve(message.result ?? null);
      }
    }
  }

  private async answer(id: number | string, method: string, params: JsonObject): Promise<void> {
    try {
      const result = await this.options.onRequest(method, params);
      if (!this.exited) this.write({ jsonrpc: "2.0", id, result });
    } catch (error) {
      const code = error instanceof RpcError ? error.code : -32603;
      const text = error instanceof Error ? error.message : String(error);
      if (!this.exited) this.write({ jsonrpc: "2.0", id, error: { code, message: text } });
    }
  }

  private finish(code: number | null, signal: string | null, spawnError?: string): void {
    if (this.exited) return;
    this.exited = true;
    const reason = spawnError ?? `agent exited (code ${code}, signal ${signal})`;
    for (const pending of this.pending.values()) pending.reject(new Error(reason));
    this.pending.clear();
    this.options.onExit(code, signal, spawnError ?? this.stderrTail);
  }
}

export function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function str(value: Json | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}
