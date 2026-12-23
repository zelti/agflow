import { describe, expect, test } from "bun:test";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Herdr, ShellHistory, TerminalAccess } from "../src/daemon/terminal.ts";
import { ansiToHtml } from "../web/src/ansi.ts";

const ORIGIN = "https://pc.tail1.ts.net:8443";
const RP = "pc.tail1.ts.net";
const b64 = (b: Buffer | Uint8Array) => Buffer.from(b).toString("base64url");
const sha = (d: string | Buffer) => createHash("sha256").update(d).digest();

/** A phone's authenticator: one P-256 key, and the bytes WebAuthn would send. */
function phone(flags = 0x05) {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const spki = publicKey.export({ format: "der", type: "spki" });
  let count = 0;
  const authData = (rpId = RP, n = 0) => {
    const out = Buffer.alloc(37);
    sha(rpId).copy(out, 0);
    out[32] = flags;
    out.writeUInt32BE(n, 33);
    return out;
  };
  const client = (type: string, challenge: string, origin = ORIGIN) => b64(Buffer.from(JSON.stringify({ type, challenge, origin })));
  return {
    id: "cred-1",
    register: (challenge: string, origin = ORIGIN) => ({
      id: "cred-1", publicKey: b64(spki), algorithm: -7, authenticatorData: b64(authData()), clientDataJSON: client("webauthn.create", challenge, origin), label: "Pixel",
    }),
    assert: (challenge: string, opts: { origin?: string; rpId?: string; counter?: number } = {}) => {
      const data = authData(opts.rpId, opts.counter ?? count);
      const clientDataJSON = client("webauthn.get", challenge, opts.origin);
      const signature = sign("sha256", Buffer.concat([data, sha(Buffer.from(clientDataJSON, "base64url"))]), privateKey);
      return { id: "cred-1", authenticatorData: b64(data), clientDataJSON, signature: b64(signature) };
    },
    setCount: (n: number) => (count = n),
  };
}

const fresh = () => new TerminalAccess(join(mkdtempSync(join(tmpdir(), "agflow-term-")), "terminal.json"));

describe("terminal access", () => {
  test("off by default; a phone registers only in the PC's window, then unlocks with its passkey", () => {
    const access = fresh();
    expect(access.state("s1")).toEqual({ enabled: false, pairing: false, passkeys: 0, unlocked: false });
    expect(() => access.registerOptions("s1", RP)).toThrow(/off/);
    access.enable();
    const p = phone();
    const reg = access.registerOptions("s1", RP);
    access.register("s1", ORIGIN, p.register(reg.challenge));
    expect(access.state("s1")).toMatchObject({ enabled: true, pairing: false, passkeys: 1, unlocked: false });
    // The window closes after one phone.
    expect(() => access.registerOptions("s1", RP)).toThrow(/15 minutes/);

    const opts = access.unlockOptions("s1", RP);
    expect(opts.allow).toEqual(["cred-1"]);
    access.unlock("s1", ORIGIN, p.assert(opts.challenge));
    expect(access.unlocked("s1")).toBe(true);
    // The grant is the panel session's, not anyone else's.
    expect(access.unlocked("s2")).toBe(false);
    access.lock("s1");
    expect(access.unlocked("s1")).toBe(false);
  });

  test("a wrong origin, another site, a reused challenge, a bad signature or no fingerprint are refused", () => {
    const access = fresh();
    access.enable();
    const p = phone();
    access.register("s1", ORIGIN, p.register(access.registerOptions("s1", RP).challenge));

    let c = access.unlockOptions("s1", RP).challenge;
    expect(() => access.unlock("s1", ORIGIN, p.assert(c, { origin: "https://evil.ts.net" }))).toThrow(/another address/);
    c = access.unlockOptions("s1", RP).challenge;
    expect(() => access.unlock("s1", ORIGIN, p.assert(c, { rpId: "evil.ts.net" }))).toThrow(/another site/);
    c = access.unlockOptions("s1", RP).challenge;
    const good = p.assert(c);
    expect(() => access.unlock("s2", ORIGIN, good)).toThrow(/expired/); // another panel session's challenge
    expect(() => access.unlock("s1", ORIGIN, good)).toThrow(/expired/); // and it was used up
    c = access.unlockOptions("s1", RP).challenge;
    const forged = { ...p.assert(c), signature: phone().assert(c).signature };
    expect(() => access.unlock("s1", ORIGIN, forged)).toThrow(/signature/);

    const noUv = phone(0x01);
    const a2 = fresh();
    a2.enable();
    expect(() => a2.register("s1", ORIGIN, noUv.register(a2.registerOptions("s1", RP).challenge))).toThrow(/fingerprint/);
    expect(access.unlocked("s1")).toBe(false);
  });

  test("a counter that goes back is refused; synced passkeys that always say 0 are fine", () => {
    const access = fresh();
    access.enable();
    const p = phone();
    access.register("s1", ORIGIN, p.register(access.registerOptions("s1", RP).challenge));
    for (let i = 0; i < 2; i++) access.unlock("s1", ORIGIN, p.assert(access.unlockOptions("s1", RP).challenge));
    access.unlock("s1", ORIGIN, p.assert(access.unlockOptions("s1", RP).challenge, { counter: 5 }));
    expect(() => access.unlock("s1", ORIGIN, p.assert(access.unlockOptions("s1", RP).challenge, { counter: 3 }))).toThrow(/counter/);
  });

  test("disable drops the grants; --forget drops the passkeys too", () => {
    const access = fresh();
    access.enable();
    const p = phone();
    access.register("s1", ORIGIN, p.register(access.registerOptions("s1", RP).challenge));
    access.unlock("s1", ORIGIN, p.assert(access.unlockOptions("s1", RP).challenge));
    access.disable(false);
    expect(access.unlocked("s1")).toBe(false);
    expect(access.status().passkeys.length).toBe(1);
    access.disable(true);
    expect(access.status().passkeys.length).toBe(0);
  });
});

describe("herdr", () => {
  test("lists workspaces with their panes, reads, sends and allows only known keys", async () => {
    const calls: string[][] = [];
    const herdr = new Herdr(async (args) => {
      calls.push(args);
      if (args.join(" ") === "workspace list") return JSON.stringify({ result: { workspaces: [{ workspace_id: "w5", label: "Dr Hidraulica", agent_status: "done" }] } });
      if (args.join(" ") === "pane list")
        return JSON.stringify({ result: { panes: [{ pane_id: "w5:p1", tab_id: "w5:t1", workspace_id: "w5", agent: "claude", agent_status: "done", cwd: "/x", terminal_title_stripped: "drhidraulica" }] } });
      if (args.join(" ") === "tab list") return JSON.stringify({ result: { tabs: [{ tab_id: "w5:t1", workspace_id: "w5", label: "drhidraulica · claude", number: 1, agent_status: "done" }] } });
      if (args[0] === "agent") throw new Error("agent_blocked");
      return "";
    });
    expect(await herdr.workspaces()).toEqual([
      {
        id: "w5", label: "Dr Hidraulica", status: "done", activeTab: "",
        tabs: [{ id: "w5:t1", label: "drhidraulica · claude", number: 1, status: "done" }],
        panes: [{ id: "w5:p1", tab: "w5:t1", title: "drhidraulica", cwd: "/x", agent: "claude", status: "done", focused: false }],
      },
    ]);
    await herdr.read("w5:p1", true);
    expect(calls.at(-1)).toEqual(["pane", "read", "w5:p1", "--source", "visible", "--lines", "200", "--format", "ansi"]);
    // An agent that refuses the prompt (waiting at a question) gets it typed.
    await herdr.send("w5:p1", "sí", true);
    expect(calls.slice(-3)).toEqual([["agent", "prompt", "w5:p1", "sí"], ["pane", "send-text", "w5:p1", "sí"], ["pane", "send-keys", "w5:p1", "enter"]]);
    await herdr.type("w5:p1", [{ text: "gi" }, { text: "t" }, { key: "backspace" }, { key: "backspace" }, { text: "t s" }, { key: "enter" }]);
    expect(calls.slice(-4)).toEqual([
      ["pane", "send-text", "w5:p1", "git"],
      ["pane", "send-keys", "w5:p1", "backspace", "backspace"],
      ["pane", "send-text", "w5:p1", "t s"],
      ["pane", "send-keys", "w5:p1", "enter"],
    ]);
    await expect(herdr.type("w5:p1", [{ key: "f13" }])).rejects.toThrow(/not allowed/);
    await herdr.type("w5:p1", [{ key: "ctrl+r" }, { key: "alt+b" }, { key: "home" }, { key: "end" }]);
    expect(calls.at(-1)).toEqual(["pane", "send-keys", "w5:p1", "ctrl+r", "alt+b", "home", "end"]);
    await herdr.keys("w5:p1", ["ctrl+c"]);
    await expect(herdr.keys("w5:p1", ["ctrl+alt+del"])).rejects.toThrow(/not allowed/);
    expect(() => herdr.read("w5:p1; rm -rf /", false)).toThrow(/bad pane/);
  });
});

describe("the phone's input line", () => {
  test("a shell is at its prompt when it holds the terminal; sending can first empty the terminal's line", async () => {
    const calls: string[][] = [];
    let fg = 100;
    const herdr = new Herdr(async (args) => {
      calls.push(args);
      if (args[1] === "process-info") return JSON.stringify({ result: { process_info: { shell_pid: 100, foreground_process_group_id: fg } } });
      return "";
    });
    expect(await herdr.atPrompt("w5:p2")).toBe(true);
    fg = 200; // vim, sudo, tests running
    expect(await herdr.atPrompt("w5:p2")).toBe(false);
    expect(calls.at(-1)).toEqual(["pane", "process-info", "--pane", "w5:p2"]);
    await herdr.send("w5:p2", "git status", false, true);
    expect(calls.slice(-3)).toEqual([["pane", "send-keys", "w5:p2", "ctrl+u"], ["pane", "send-text", "w5:p2", "git status"], ["pane", "send-keys", "w5:p2", "enter"]]);
  });

  test("fish history: newest first, once each, matches by start then anywhere, never a line with a secret", () => {
    const file = join(mkdtempSync(join(tmpdir(), "agflow-hist-")), "fish_history");
    const entries = [
      "git status",
      "export GITHUB_TOKEN=abc123",
      "git pull --rebase",
      "curl https://user:hunter2@example.com",
      "gh pr list",
      "echo ghp_abcdefghijklmnop",
      "git status",
      "mysql -u root --password=x",
      "echo a\\nb",
      "x".repeat(250),
      "lazygit",
    ];
    writeFileSync(file, entries.map((cmd, i) => `- cmd: ${cmd}\n  when: ${1000 + i}\n`).join(""));
    const history = new ShellHistory(file);
    expect(history.lines()).toEqual(["lazygit", "git status", "gh pr list", "git pull --rebase"]);
    expect(history.find("git", 8)).toEqual(["git status", "git pull --rebase", "lazygit"]);
    expect(history.find("git status", 8)).toEqual([]);
    expect(history.find("", 2)).toEqual(["lazygit", "git status"]);
    expect(new ShellHistory(join(tmpdir(), "no-such-history")).find("git", 8)).toEqual([]);
  });
});

describe("ansi to html", () => {
  test("escapes first, colours become spans, other escapes vanish", () => {
    expect(ansiToHtml("<b>&</b>")).toBe("&lt;b&gt;&amp;&lt;/b&gt;");
    expect(ansiToHtml("\x1b[31mred\x1b[0m plain")).toBe('<span style="color:#cc0000">red</span> plain');
    expect(ansiToHtml("\x1b[1;38;5;6mx\x1b[0m")).toBe('<span style="color:#06989a;font-weight:700">x</span>');
    expect(ansiToHtml("\x1b]0;title\x07a\x1b[2Kb\r\n")).toBe("ab\n");
    expect(ansiToHtml('\x1b[38;2;1;2;3m"<')).toBe('<span style="color:rgb(1,2,3)">&quot;&lt;</span>');
  });
});
