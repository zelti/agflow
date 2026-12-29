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
      return send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: { image: true } } } });
    case "session/load":
      // Real agents replay the conversation as session/update notifications before answering.
      update(String(p.sessionId), { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "replayed history" } });
      return send({ id: m.id, result: {} });
    case "session/new":
      // FAKE_AGENT_ANY_MODEL: list no models, so agflow may set any (tests that start other models).
      if (process.env.FAKE_AGENT_ANY_MODEL) return send({ id: m.id, result: { sessionId: "fake-1" } });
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
      // agflow may put a note before the user's text: "[agflow: ...]\n\n<text>".
      const text = String((p.prompt as { text: string }[])[0]?.text ?? "").replace(/^\[agflow: [^\]]*\]\n\n/, "");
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
      if (text.startsWith("demo")) {
        // A realistic turn for looking at the web panel: reasoning, tool steps, streamed text and one permission.
        const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
        const say = async (chunk: string) => (update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: chunk } }), pause(40));
        update(sid, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "The ticket asks for a sum helper. I should read sum.js and the tests first." } });
        update(sid, { sessionUpdate: "tool_call", toolCallId: "r1", title: "Read sum.js", kind: "read", status: "completed" });
        update(sid, { sessionUpdate: "tool_call", toolCallId: "r2", title: "Read test/sum.test.js", kind: "read", status: "completed" });
        for (const chunk of ["I read ", "`sum.js`: it adds ", "two numbers but ", "ignores strings. ", "I'll change it like this:\n\n"]) await say(chunk);
        await say("```js\nexport function sum(a, b) {\n  return Number(a) + Number(b);\n}\n```\n\nNow I run the tests.");
        const title = "pnpm test -- --run test/sum.test.js";
        update(sid, { sessionUpdate: "tool_call", toolCallId: "x1", title, kind: "execute", status: "pending" });
        const answer = (await ask("session/request_permission", {
          sessionId: sid,
          toolCall: { toolCallId: "x1", title, kind: "execute" },
          options: [
            { optionId: "allow", name: "Allow", kind: "allow_once" },
            { optionId: "allow_always", name: "Always allow", kind: "allow_always" },
            { optionId: "reject", name: "Reject", kind: "reject_once" },
          ],
        })) as { outcome: { optionId?: string } };
        const ok = answer.outcome.optionId?.startsWith("allow");
        update(sid, { sessionUpdate: "tool_call_update", toolCallId: "x1", status: ok ? "completed" : "failed" });
        await say(ok ? "\n\nThe 4 tests pass. Ready for review." : "\n\nYou denied the test run, so I stopped here.");
        return send({ id: m.id, result: { stopReason: "end_turn" } });
      }
      if (text === "new ticket like claude" || text === "new ticket like agy") {
        // As each agent really reports it: Claude Code does not repeat the command when it ends.
        const command = '.agflow/crew ticket new --number "Clear errors" "Depends on #84\n\nWhat: x"';
        if (text.endsWith("claude")) {
          update(sid, { sessionUpdate: "tool_call", toolCallId: "n1", title: "Terminal", kind: "execute", status: "pending", rawInput: {} });
          update(sid, { sessionUpdate: "tool_call_update", toolCallId: "n1", title: command, rawInput: { command } });
          update(sid, { sessionUpdate: "tool_call_update", toolCallId: "n1", status: "completed", rawOutput: "85" });
        } else {
          const call = { toolCallId: "n1", title: command, kind: "execute", rawInput: { CommandLine: command } };
          update(sid, { sessionUpdate: "tool_call", ...call, status: "in_progress" });
          update(sid, { sessionUpdate: "tool_call_update", ...call, status: "completed", rawOutput: { output: "Command exited with code 0.\n\nCommand output:\n85\r\n", exit_code: 0 } });
        }
        return send({ id: m.id, result: { stopReason: "end_turn" } });
      }
      if (text === "env") {
        update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `RO=${process.env.AGFLOW_READ_ONLY ?? ""}` } });
        return send({ id: m.id, result: { stopReason: "end_turn" } });
      }
      const images = (p.prompt as { type: string; mimeType?: string }[]).filter((b) => b.type === "image");
      if (images.length) {
        update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `saw ${images.map((i) => i.mimeType).join(", ")}` } });
        return send({ id: m.id, result: { stopReason: "end_turn" } });
      }
      if (text === "plan-mode") {
        // Claude in plan mode: its answer comes as the plan to approve, and a refusal cancels the turn.
        update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Reading the PR." } });
        update(sid, { sessionUpdate: "tool_call", toolCallId: "p1", title: "Approve Plan", kind: "switch_mode", status: "pending" });
        await ask("session/request_permission", {
          sessionId: sid,
          toolCall: { toolCallId: "p1", title: "Approve Plan", kind: "switch_mode", rawInput: { plan: "Only nits.\n\nVERDICT: approve\n" } },
          options: [
            { optionId: "yes", name: "Yes", kind: "allow_once" },
            { optionId: "no", name: "No, keep planning", kind: "reject_once" },
          ],
        });
        return send({ id: m.id, result: { stopReason: "cancelled" } });
      }
      // A question for two models: "duet <n>" is answered by both, "duet slow-second" keeps the second one busy.
      if (text.includes("Review the answer.")) {
        const verdict = text.includes("fine already") ? "approve" : "changes";
        update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `Check the port.\nVERDICT: ${verdict}` } });
        return send({ id: m.id, result: { stopReason: "end_turn" } });
      }
      if (text === "duet slow-second" && !JSON.stringify(p.prompt).includes("[agflow:")) {
        await new Promise<void>((resolve) => (cancelTurn = resolve));
        return send({ id: m.id, result: { stopReason: "cancelled" } });
      }
      if (text === "duet no-second" && !JSON.stringify(p.prompt).includes("[agflow:")) {
        return send({ id: m.id, error: { code: -32000, message: "RESOURCE_EXHAUSTED: quota" } });
      }
      // A ticket's plan for two models: the ticket's number says how it goes (see duet.test.ts).
      const planSay = (said: string) => {
        update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: said } });
        return send({ id: m.id, result: { stopReason: "end_turn" } });
      };
      const block = "## Estimate\n\n```yaml\nsize: M\nrisk: low\nareas: [backend]\nfiles: 2\nsensitive: false\n```";
      if (process.env.FAKE_PLANS) {
        const raw = JSON.stringify(p.prompt);
        const asked = /Plan ticket #(\d+)/.exec(raw)?.[1];
        if (asked) return planSay(`Plan one of ${asked}.\n\n${block}`);
        const reviewed = /Another model wrote the plan of ticket #(\d+)/.exec(raw)?.[1];
        // Like Antigravity after a refused command: the turn ends with nothing said.
        if (reviewed === "24") return void send({ id: m.id, result: { stopReason: "end_turn" } });
        if (raw.includes("ended without an answer")) return planSay("Fix 24.\nVERDICT: changes");
        if (reviewed === "23") return void (cancelTurn = () => send({ id: m.id, result: { stopReason: "cancelled" } }));
        if (reviewed) return planSay(reviewed === "21" ? "Nothing.\nVERDICT: approve" : `Fix ${reviewed}.\nVERDICT: changes`);
        if (raw.includes("this is the user's decision")) return planSay(`Plan decided.\n\n${block}\n\n## Para ti\n\nListo.`);
        if (raw.includes("reviewed your plan")) return planSay(raw.includes("Fix 22.") ? "Plan two.\n\n## Para ti\n\nDECISIÓN: ¿A o B?" : "Plan two.\n\n## Para ti\n\nOne prefers X.");
      }
      if (text === "slow") {
        await new Promise<void>((resolve) => (cancelTurn = resolve));
        return send({ id: m.id, result: { stopReason: "cancelled" } });
      }
      // FAKE_VERDICTS="changes,approve": the n-th review prompt (counted in the log) gets the n-th verdict.
      if (process.env.FAKE_VERDICTS && process.env.FAKE_AGENT_LOG && text.includes("Review the pull request")) {
        const { readFileSync } = await import("node:fs");
        const seen = readFileSync(process.env.FAKE_AGENT_LOG, "utf8").split("\n").filter((l) => l.startsWith("session/prompt") && l.includes("Review the pull request")).length;
        const verdict = process.env.FAKE_VERDICTS.split(",")[seen - 1] ?? "approve";
        update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `src/a.ts:3 needs a guard.\nVERDICT: ${verdict}` } });
        return send({ id: m.id, result: { stopReason: "end_turn" } });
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
