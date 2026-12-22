// Installs or removes agflow's user-level skills and hooks in each agent's config (kit 2.3+).
// Replaces installer/global.sh (zero python3); driven by the single agent registry in shared/agents.ts.

import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { kitRoot } from "../../cli/kit.ts";
import { AGENTS, type AgentInfo } from "../../shared/agents.ts";
import { canonicalJson, formatJson } from "./files.ts";

export interface GlobalOptions {
  /** Override the agflow checkout directory (templates/global/*). */
  kitSrc?: string;
  /** Override environment variables (HOME, XDG_DATA_HOME, AGFLOW_KIT_HOME, CLAUDE_CONFIG_DIR, AGFLOW_GEMINI_CONFIG). */
  env?: NodeJS.ProcessEnv;
  /** Override clock for deterministic backup timestamps in tests. */
  now?: () => Date;
}

export interface GlobalResult {
  lines: string[];
  changed: boolean;
}

function resolveKitHome(env: NodeJS.ProcessEnv): string {
  if (env.AGFLOW_KIT_HOME) return env.AGFLOW_KIT_HOME;
  const home = env.HOME ?? homedir();
  const data = env.XDG_DATA_HOME ?? join(home, ".local", "share");
  return join(data, "agflow", "kit");
}

function resolveAgentConfigDir(agent: AgentInfo, env: NodeJS.ProcessEnv): string {
  const override = env[agent.kit.globalConfigEnv];
  if (override) return override;
  const home = env.HOME ?? homedir();
  return join(home, ...agent.kit.globalConfigRel);
}

function formatBackupTimestamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-` +
    `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isAgflowClaudeHookEntry(entry: unknown): boolean {
  if (!isPlainObject(entry) || !Array.isArray(entry.hooks)) return false;
  return entry.hooks.some(
    (h) => isPlainObject(h) && typeof h.command === "string" && h.command.includes("hooks/global.sh"),
  );
}

/**
 * Merges or removes agflow's hook entries in a user settings file.
 * Returns true if the file was modified (writing a timestamped backup first when it existed).
 */
export function syncGlobalHooksFile(
  style: "claude" | "keys",
  settingsPath: string,
  templatePath: string,
  action: "install" | "remove",
  now: () => Date = () => new Date(),
): boolean {
  let raw: string | undefined;
  let data: Record<string, unknown> = {};
  if (existsSync(settingsPath)) {
    raw = readFileSync(settingsPath, "utf8");
    const parsed: unknown = raw.trim() ? JSON.parse(raw) : {};
    data = isPlainObject(parsed) ? parsed : {};
  }

  const before = canonicalJson(data);
  const tplRaw: unknown = JSON.parse(readFileSync(templatePath, "utf8"));
  const tpl = isPlainObject(tplRaw) ? tplRaw : {};

  if (style === "claude") {
    const hooks: Record<string, unknown> = isPlainObject(data.hooks) ? { ...data.hooks } : {};
    for (const event of Object.keys(hooks)) {
      const list = Array.isArray(hooks[event]) ? hooks[event] : [];
      const filtered = list.filter((entry) => !isAgflowClaudeHookEntry(entry));
      if (filtered.length > 0) hooks[event] = filtered;
      else delete hooks[event];
    }
    if (action === "install" && isPlainObject(tpl.hooks)) {
      for (const [event, entries] of Object.entries(tpl.hooks)) {
        const current = Array.isArray(hooks[event]) ? [...hooks[event]] : [];
        if (Array.isArray(entries)) current.push(...entries);
        hooks[event] = current;
      }
    }
    if (Object.keys(hooks).length > 0) data.hooks = hooks;
    else delete data.hooks;
  } else {
    for (const key of Object.keys(data)) {
      if (key.startsWith("agflow-")) delete data[key];
    }
    if (action === "install") {
      Object.assign(data, tpl);
    }
  }

  if (canonicalJson(data) === before) return false;

  mkdirSync(dirname(settingsPath), { recursive: true });
  if (raw !== undefined) {
    copyFileSync(settingsPath, `${settingsPath}.agflow-backup-${formatBackupTimestamp(now())}`);
  }
  const tmpPath = `${settingsPath}.agflow-tmp`;
  writeFileSync(tmpPath, formatJson(data, 2), "utf8");
  renameSync(tmpPath, settingsPath);
  return true;
}

function listAgflowEntries(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.startsWith("agflow-"))
    .sort();
}

function isSymlinkIntoKit(linkPath: string, kitHomeDir: string): boolean {
  try {
    if (!lstatSync(linkPath).isSymbolicLink()) return false;
    return readlinkSync(linkPath).startsWith(`${kitHomeDir}/`);
  } catch {
    return false;
  }
}

function syncGlobalSkills(
  skillsDir: string,
  action: "install" | "remove",
  kitDir: string | undefined,
  kitHomeDir: string,
): string[] {
  const out: string[] = [];

  if (action === "remove") {
    for (const name of listAgflowEntries(skillsDir)) {
      const link = join(skillsDir, name);
      if (isSymlinkIntoKit(link, kitHomeDir)) {
        rmSync(link, { force: true });
        out.push(`  removed skill ${name}`);
      }
    }
    return out;
  }

  mkdirSync(skillsDir, { recursive: true });
  const kitSkillsDir = join(kitDir!, "skills");
  const kitSkills = listAgflowEntries(kitSkillsDir);

  for (const name of kitSkills) {
    const link = join(skillsDir, name);
    const wantedTarget = join(kitHomeDir, "current", "skills", name);
    let stat: ReturnType<typeof lstatSync> | undefined;
    try {
      stat = lstatSync(link);
    } catch {
      stat = undefined;
    }

    if (stat && !stat.isSymbolicLink()) {
      out.push(`  ${link} is a folder of your own: left as it is (agflow's ${name} not installed there).`);
      continue;
    }
    if (stat?.isSymbolicLink()) {
      try {
        if (readlinkSync(link) === wantedTarget) continue;
      } catch {
        // Broken symlink: replace below.
      }
      rmSync(link, { force: true });
    }
    symlinkSync(wantedTarget, link);
    out.push(`  skill ${name}`);
  }

  // Remove stale agflow-* symlinks from older kit versions.
  const kitSkillSet = new Set(kitSkills);
  for (const name of listAgflowEntries(skillsDir)) {
    const link = join(skillsDir, name);
    if (!kitSkillSet.has(name) && isSymlinkIntoKit(link, kitHomeDir)) {
      rmSync(link, { force: true });
      out.push(`  removed skill ${name}`);
    }
  }

  return out;
}

export function runGlobalKit(
  action: "install" | "remove",
  kitDir?: string,
  options: GlobalOptions = {},
): GlobalResult {
  const env = options.env ?? process.env;
  const src = options.kitSrc ?? env.AGFLOW_SRC ?? kitRoot();
  const kitHomeDir = resolveKitHome(env);
  const now = options.now ?? (() => new Date());

  if (action === "install") {
    if (!kitDir || !existsSync(join(kitDir, "skills"))) {
      throw new Error(`global: no skills in '${kitDir ?? ""}'.`);
    }
  }

  const lines: string[] = [];
  let changed = false;

  for (const agent of Object.values(AGENTS)) {
    const configDir = resolveAgentConfigDir(agent, env);
    if (!existsSync(configDir)) continue; // Agent not installed for this user.

    const agentLines = syncGlobalSkills(
      join(configDir, agent.kit.globalSkillsSubdir),
      action,
      kitDir,
      kitHomeDir,
    );

    const settingsPath = join(configDir, agent.kit.globalSettingsFilename);
    const templatePath = join(src, agent.kit.globalHooksTemplate);
    if (syncGlobalHooksFile(agent.kit.globalHooksStyle, settingsPath, templatePath, action, now)) {
      agentLines.push(`  hooks in ${settingsPath} (previous copy: ${settingsPath}.agflow-backup-*)`);
    }

    if (agentLines.length > 0) {
      changed = true;
      lines.push(`${agent.kit.name} (${configDir}):`);
      lines.push(...agentLines);
    }
  }

  return { lines, changed };
}
