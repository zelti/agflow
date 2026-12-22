// What each agent is, as data: name, quota pools, models, how to reopen a conversation in its own app.
// Pure (no Node or Bun imports), so the daemon, the CLI and the web app all use it. How the daemon drives each
// agent over ACP lives in daemon/agents/. A new agent is one entry here and one driver there.

import type { AgentKind, Pool } from "./types.ts";

export interface GuardDecision {
  decision: "allow" | "deny" | "force_ask";
  reason?: string;
}

/** How a Stop hook answers: let the agent stop, or keep it working with a reason. */
export interface StopReply {
  stdout?: string;
  stderr?: string;
  exitCode: number;
}

export type ModelLevel = "low" | "medium" | "high" | "xhigh";

export interface ModelOption {
  /** The id the agent expects (its default level, for a model with levels). */
  id: string;
  /** Short name for the panel, e.g. "Neon". */
  label: string;
  /** The levels (reasoning effort) it can run at, cheapest first. */
  levels?: readonly ModelLevel[];
  /** How the level is given: in the model id ("gemini-4-neon-high", Antigravity) or as the effort (Claude Code). */
  levelVia?: "id" | "effort";
}

/** The model id and effort for a model at a level. */
export function atLevel(model: ModelOption, level: ModelLevel): { model: string; effort?: string } {
  return model.levelVia === "effort" ? { model: model.id, effort: level } : { model: model.id.replace(/-(low|medium|high|xhigh)$/, `-${level}`) };
}

export interface AgentKitInfo {
  /** Name used in .agflow.conf AGENTS (e.g. "claude", "antigravity"). */
  name: string;
  /** Project-relative skills directory (e.g. ".claude/skills", ".agents/skills"). */
  skillsDir: string;
  /** Project-relative settings/hooks file (e.g. ".claude/settings.json", ".agents/hooks.json"). */
  settingsFile: string;
  /** Project-relative extra settings file (e.g. ".agflow/extra-claude-settings.json"). */
  extraSettingsFile: string;
  /** Legacy 1.x extra settings file (e.g. ".agents-flow/extra-claude-settings.json"). */
  legacyExtraSettingsFile: string;
  /** Env var overriding the user-level config directory. */
  globalConfigEnv: string;
  /** Default user-level config directory segments relative to HOME. */
  globalConfigRel: readonly string[];
  /** Skills subdirectory inside the user-level config directory. */
  globalSkillsSubdir: string;
  /** Settings/hooks filename inside the user-level config directory. */
  globalSettingsFilename: string;
  /** How agflow entries are merged/removed in globalSettingsFilename. */
  globalHooksStyle: "claude" | "keys";
  /** Template path relative to the agflow checkout for user-level hooks. */
  globalHooksTemplate: string;
}

export interface AgentInfo {
  kind: AgentKind;
  /** Full name, e.g. "Claude Code". */
  label: string;
  /** Short name for tight places, e.g. "Claude". */
  shortLabel: string;
  /** First part of a ticket session's name, as app/src/kit/session.ts builds it: <prefix>-<4 chars of the id>-t<ticket>. */
  sessionPrefix: string;
  /** Kit installation metadata (project and user-level paths, hook style). */
  kit: AgentKitInfo;
  /** The quota pools this agent can spend. */
  pools: readonly Pool[];
  /** Model used when the agent is picked without one. */
  defaultModel: string;
  /** Models offered when the user picks one, cheapest first. */
  models: readonly ModelOption[];
  /** The pool a model spends. */
  poolOf(model: string): Pool;
  /** The shell command that reopens a conversation in the agent's own app. */
  resumeCommand(cwd: string, acpSessionId: string): string;
  /** Formats a PreToolUse guard decision into the JSON protocol this agent expects on stdout. */
  formatGuardReply(result: GuardDecision): string;
  /** Answers the Stop hook: undefined lets the agent stop, a reason keeps it working. */
  formatStopReply(keepWorking?: string): StopReply;
}

export const AGENTS: Record<AgentKind, AgentInfo> = {
  agy: {
    kind: "agy",
    label: "Antigravity",
    shortLabel: "Antigravity",
    sessionPrefix: "antigravity",
    kit: {
      name: "antigravity",
      skillsDir: ".agents/skills",
      settingsFile: ".agents/hooks.json",
      extraSettingsFile: ".agflow/extra-agents-hooks.json",
      legacyExtraSettingsFile: ".agents-flow/extra-agents-hooks.json",
      globalConfigEnv: "AGFLOW_GEMINI_CONFIG",
      globalConfigRel: [".gemini", "config"],
      globalSkillsSubdir: "skills",
      globalSettingsFilename: "hooks.json",
      globalHooksStyle: "keys",
      globalHooksTemplate: "templates/global/antigravity-hooks.json",
    },
    pools: ["agy:gemini", "agy:claude"],
    defaultModel: "gemini-4-hydrogen-medium",
    models: [
      { id: "gemini-4-hydrogen-medium", label: "Hydrogen", levels: ["low", "medium", "high", "xhigh"], levelVia: "id" },
      { id: "gemini-helium-medium", label: "Helium", levels: ["low", "medium", "high", "xhigh"], levelVia: "id" },
      { id: "gemini-4-neon-medium", label: "Neon", levels: ["low", "medium", "high", "xhigh"], levelVia: "id" },
      { id: "gemini-4-carbon-medium", label: "Carbon", levels: ["low", "medium", "high"], levelVia: "id" },
      // Plans with a big model (read-only) and builds with Hydrogen in one conversation; it decides the effort.
      { id: "gemini-pro-orchestrator-neon", label: "Orchestrator (Neon)" },
      { id: "gemini-pro-orchestrator", label: "Orchestrator (Carbon)" },
      { id: "claude-sonnet-5-5-medium", label: "Sonnet", levels: ["low", "medium", "high"], levelVia: "id" },
      { id: "claude-opus-5-5-medium", label: "Opus", levels: ["low", "medium", "high"], levelVia: "id" },
    ],
    // Claude models inside Antigravity spend Antigravity's own Claude quota.
    poolOf: (model) => (model.startsWith("claude-") ? "agy:claude" : "agy:gemini"),
    resumeCommand: (cwd, id) => `cd ${cwd} && agy --conversation ${id}`,
    formatGuardReply: (result) =>
      JSON.stringify(result.reason ? { decision: result.decision, reason: result.reason } : { decision: result.decision }),
    // Always exit 0; the decision goes in JSON on stdout.
    formatStopReply: (reason) => ({
      stdout: `${JSON.stringify(reason === undefined ? { decision: "stop" } : { decision: "continue", reason })}\n`,
      exitCode: 0,
    }),
  },
  claude: {
    kind: "claude",
    label: "Claude Code",
    shortLabel: "Claude",
    sessionPrefix: "claude",
    kit: {
      name: "claude",
      skillsDir: ".claude/skills",
      settingsFile: ".claude/settings.json",
      extraSettingsFile: ".agflow/extra-claude-settings.json",
      legacyExtraSettingsFile: ".agents-flow/extra-claude-settings.json",
      globalConfigEnv: "CLAUDE_CONFIG_DIR",
      globalConfigRel: [".claude"],
      globalSkillsSubdir: "skills",
      globalSettingsFilename: "settings.json",
      globalHooksStyle: "claude",
      globalHooksTemplate: "templates/global/claude-hooks.json",
    },
    pools: ["claude-code"],
    defaultModel: "sonnet",
    models: [
      { id: "haiku", label: "Haiku" },
      { id: "sonnet", label: "Sonnet", levels: ["low", "medium", "high"], levelVia: "effort" },
      { id: "opus", label: "Opus", levels: ["low", "medium", "high"], levelVia: "effort" },
    ],
    poolOf: () => "claude-code",
    resumeCommand: (cwd, id) => `cd ${cwd} && claude --resume ${id}`,
    formatGuardReply: (result) => {
      const permissionDecision = result.decision === "force_ask" ? "ask" : result.decision;
      return JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision,
          ...(result.reason ? { permissionDecisionReason: result.reason } : {}),
        },
      });
    },
    // exit 0 lets it stop; exit 2 with the reason on stderr keeps it working.
    formatStopReply: (reason) => (reason === undefined ? { exitCode: 0 } : { stderr: `${reason}\n`, exitCode: 2 }),
  },
};

/** Finds an agent by its `.agflow.conf` AGENTS name (e.g. "claude", "antigravity"). */
export function agentByKitName(name: string): AgentInfo | undefined {
  return Object.values(AGENTS).find((a) => a.kit.name === name);
}

/** A model id as people read it: "gemini-4-neon-medium" → "Neon medium", "claude-opus-5-5-high" → "Opus high". */
export function modelLabel(model: string): string {
  const orchestrator = /^gemini-pro-orchestrator(?:-([a-z]+))?$/.exec(model);
  if (orchestrator) return `Orchestrator ${orchestrator[1] ? orchestrator[1].charAt(0).toUpperCase() + orchestrator[1].slice(1) : "Carbon"}`;
  const named = /^(?:gemini-(?:\d+-)?)?([a-z]+)(?:-\d+(?:-\d+)?)?(?:-(low|medium|high|xhigh))?$/i.exec(model.replace(/^claude-/, ""));
  if (!named?.[1]) return model;
  const name = named[1].charAt(0).toUpperCase() + named[1].slice(1);
  return named[2] ? `${name} ${named[2]}` : name;
}

export function agentInfo(kind: AgentKind): AgentInfo {
  return AGENTS[kind];
}
