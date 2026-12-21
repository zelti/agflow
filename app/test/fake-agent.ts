#!/usr/bin/env bun
// A fake ACP agent for tests. Prompt "permission" asks for one edit permission; "slow" waits for session/cancel;
// anything else answers "echo: <text>". Records every method it receives in $FAKE_AGENT_LOG when set.

import { appendFileSync } from "node:fs";

type Msg = { id?: number; method?: string; params?: Record<string, unknown>; result?: unknown };
let nextId = 1000;
const waiting = new Map<number, (result: unknown) => void>();
let cancelTurn: (() => void) | undefined;
const send = (m: object): void => void process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
const ask = (method: string, params: object) =>
  new Promise<unknown>((resolve) => {
    const id = ++nextId;
    waiting.set(id, resolve);
    send({ id, method, params });
  });
const update = (sessionId: string, u: object) => send({ method: "session/update", params: { sessionId, update: u } });

async function handle(m: Msg): Promise<void> {
  if (m.method === undefined && m.id !== undefined) return void waiting.get(m.id)?.(m.result);
  if (process.env.FAKE_AGENT_LOG) appendFileSync(process.env.FAKE_AGENT_LOG, `${m.method} ${JSON.stringify(m.params ?? {})}\n`);
  const p = m.params ?? {};
  switch (m.method) {
    case "initialize":
      return send({ id: m.id, result: { protocolVersion: 1 } });
    case "session/new":
      return send({ id: m.id, result: { sessionId: "fake-1", models: { availableModels: [{ modelId: "gemini-4-hydrogen-medium" }] } } });
    case "session/set_mode":
    case "session/set_model":
    case "session/set_config_option":
    case "session/close":
      return send({ id: m.id, result: {} });
    case "session/cancel":
      return cancelTurn?.();
    case "session/prompt": {
      const sid = String(p.sessionId);
      const text = String((p.prompt as { text: string }[])[0]?.text ?? "");
      if (text === "permission") {
        update(sid, { sessionUpdate: "tool_call", toolCallId: "t1", title: "Write b.txt", kind: "edit", status: "pending" });
        const answer = (await ask("session/request_permission", {
          sessionId: sid,
          toolCall: { toolCallId: "t1", title: "Write b.txt", kind: "edit" },
          options: [
            { optionId: "yes", name: "Allow", kind: "allow_once" },
            { optionId: "no", name: "Reject", kind: "reject_once" },
          ],
        })) as { outcome: { outcome: string; optionId?: string } };
        update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `answer: ${answer.outcome.optionId ?? answer.outcome.outcome}` } });
        return send({ id: m.id, result: { stopReason: "end_turn" } });
      }
      if (text === "slow") {
        await new Promise<void>((resolve) => (cancelTurn = resolve));
        return send({ id: m.id, result: { stopReason: "cancelled" } });
      }
      update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `echo: ${text}` } });
      return send({ id: m.id, result: { stopReason: "end_turn" } });
    }
    default:
      if (m.id !== undefined) send({ id: m.id, error: { code: -32601, message: `no ${m.method}` } });
  }
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  buffer += chunk;
  let n: number;
  while ((n = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, n);
    buffer = buffer.slice(n + 1);
    if (line.trim()) void handle(JSON.parse(line) as Msg);
  }
});
process.stdin.on("end", () => process.exit(0));
