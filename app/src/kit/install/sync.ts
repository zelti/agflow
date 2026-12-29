// Syncs agflow's managed files into a project. Replaces installer/sync.sh (zero python3).

import { CONF_JSON, renameAdapterKey, renderConfJson } from "../../shared/conf-json.ts";
import { STACKS, stackFor } from "../stacks/index.ts";
import { boardFor, BOARDS } from "../boards/index.ts";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { kitRoot } from "../../cli/kit.ts";
import { agentByKitName, AGENTS } from "../../shared/agents.ts";
import { loadConf, projectRoot } from "../conf.ts";
import {
  deepMergeJson,
  formatDryRunDiff,
  formatJson,
  renderTemplateFile,
  isBoostFile,
  updateAgentsMdBlock,
  updateBoostSection,
  updateGitignore,
  updateHashBlock,
} from "./files.ts";

export interface SyncOptions {
  /** Override the agflow checkout directory (templates/, VERSION, installer/KIT_MIN). */
  kitSrc?: string;
  /** Explicit conf file path (used by `kit init --dry-run` with a temporary conf). */
  confPath?: string;
  /** Print what would change without writing anything. */
  dryRun?: boolean;
  /** Implies dryRun, suppresses diffs, and returns exitCode 3 when changes > 0. */
  check?: boolean;
  /** Initial change count (e.g. 1 when `kit init --dry-run` already queued `.agflow.json`). */
  initialChanges?: number;
  /** Override environment variables for tests. */
  env?: NodeJS.ProcessEnv;
}

export interface SyncResult {
  changes: number;
  notes: string[];
  lines: string[];
  /** 0 when ok/up-to-date, 3 when `check: true` and changes > 0. */
  exitCode: number;
  version: string;
}


function cleanupEmptyParents(filePath: string, stopAt: string): void {
  const root = resolve(stopAt);
  let dir = dirname(resolve(filePath));
  while (dir !== root && dir.startsWith(`${root}/`)) {
    try {
      rmdirSync(dir);
    } catch {
      break;
    }
    dir = dirname(dir);
  }
}

function existingIssueTemplates(projectPath: string): string[] {
  const found: string[] = [];
  const tplDir = join(projectPath, ".github", "ISSUE_TEMPLATE");
  if (existsSync(tplDir)) {
    for (const name of readdirSync(tplDir).sort()) {
      if (name === "config.yml" || name === "config.yaml") continue;
      if (!/\.(yml|yaml|md)$/.test(name)) continue;
      const full = join(tplDir, name);
      if (statSync(full).isFile()) found.push(join(".github", "ISSUE_TEMPLATE", name));
    }
  }
  for (const rel of [".github/ISSUE_TEMPLATE.md", "docs/ISSUE_TEMPLATE.md", "ISSUE_TEMPLATE.md"]) {
    const full = join(projectPath, rel);
    if (existsSync(full) && statSync(full).isFile()) found.push(rel);
  }
  return found;
}

export function syncProject(projectInput: string, options: SyncOptions = {}): SyncResult {
  const env = options.env ?? process.env;
  const projectPath = resolve(projectInput);
  const kitSrc = resolve(options.kitSrc ?? env.AGFLOW_SRC ?? kitRoot());
  const check = options.check === true;
  const dryRun = options.dryRun === true || check;

  const version = readFileSync(join(kitSrc, "VERSION"), "utf8").trim();
  const kitMin = readFileSync(join(kitSrc, "installer", "KIT_MIN"), "utf8").trim();

  let changes = options.initialChanges ?? 0;
  const lines: string[] = [];
  const notes: string[] = [];
  const say = (msg: string) => lines.push(msg);
  const note = (msg: string) => notes.push(msg);

  const projectFile = (currentRel: string, legacyRel: string): string => {
    const cur = join(projectPath, currentRel);
    return existsSync(cur) ? cur : join(projectPath, legacyRel);
  };

  const put = (rel: string, content: string, opts: { mode?: number; generated?: boolean } = {}): void => {
    const dest = join(projectPath, rel);
    const exists = existsSync(dest) && statSync(dest).isFile();
    let oldContent: string | undefined;
    let status: "create" | "update" | "chmod" | undefined;

    if (exists) {
      oldContent = readFileSync(dest, "utf8");
      if (oldContent === content) {
        if (opts.mode !== undefined && (statSync(dest).mode & 0o777) !== opts.mode) {
          status = "chmod";
        } else {
          return;
        }
      } else {
        status = "update";
      }
    } else {
      status = "create";
    }

    changes += 1;
    if (dryRun) {
      say(`would ${status}  ${rel}`);
      if (opts.generated && !check && status !== "chmod") {
        lines.push(...formatDryRunDiff(rel, oldContent, content));
      }
      return;
    }

    mkdirSync(dirname(dest), { recursive: true });
    if (status !== "chmod") {
      writeFileSync(dest, content, "utf8");
    }
    if (opts.mode !== undefined) {
      chmodSync(dest, opts.mode);
    }
    say(`${status}  ${rel}`);
  };

  const putGenerated = (rel: string, content: string, mode?: number): void =>
    put(rel, content, { ...(mode !== undefined ? { mode } : {}), generated: true });

  const remove = (rel: string): void => {
    const dest = join(projectPath, rel);
    if (!existsSync(dest)) return;
    changes += 1;
    if (dryRun) {
      say(`would remove  ${rel}`);
      return;
    }
    rmSync(dest, { force: true });
    cleanupEmptyParents(dest, projectPath);
    say(`remove  ${rel}`);
  };

  const move = (fromRel: string, toRel: string): void => {
    const from = join(projectPath, fromRel);
    const to = join(projectPath, toRel);
    if (!existsSync(from) || existsSync(to)) return;
    changes += 1;
    if (dryRun) {
      say(`would move  ${fromRel} → ${toRel}`);
      return;
    }
    mkdirSync(dirname(to), { recursive: true });
    renameSync(from, to);
    say(`move  ${fromRel} → ${toRel}`);
  };

  // 0. 1.x → 2.x migration: move project-owned files before writing anything.
  if (
    existsSync(join(projectPath, ".agents-flow.conf")) ||
    existsSync(join(projectPath, ".agents-flow", "extra-claude-settings.json")) ||
    existsSync(join(projectPath, ".agents-flow", "extra-agents-hooks.json")) ||
    existsSync(join(projectPath, ".agents-flow", "board"))
  ) {
    move(".agents-flow.conf", ".agflow.conf");
    move(".agents-flow/extra-claude-settings.json", ".agflow/extra-claude-settings.json");
    move(".agents-flow/extra-agents-hooks.json", ".agflow/extra-agents-hooks.json");
    move(".agents-flow/board", ".agflow/board");
    move(".agents-flow/cache", ".agflow/cache");
    note(
      "agflow 2.0 moved the kit from .agents-flow/ to .agflow/ (flow is now .agflow/crew, the conf is .agflow.conf). Worktrees opened before this update still call the 1.x paths: finish or recreate them.",
    );
  }

  let confPath = options.confPath;
  if (!confPath) {
    if (existsSync(join(projectPath, CONF_JSON))) confPath = join(projectPath, CONF_JSON);
    else if (existsSync(join(projectPath, ".agflow.conf"))) confPath = join(projectPath, ".agflow.conf");
    else if (existsSync(join(projectPath, ".agents-flow.conf"))) confPath = join(projectPath, ".agents-flow.conf");
    else throw new Error(`No ${CONF_JSON} in ${projectPath}: run install.sh first.`);
  } else if (confPath === join(projectPath, ".agents-flow.conf") && existsSync(join(projectPath, ".agflow.conf"))) {
    confPath = join(projectPath, ".agflow.conf");
  }

  // Resolve main repo root so SITE_NAME defaults to the main folder even when syncing a worktree.
  let mainRoot = projectPath;
  try {
    mainRoot = projectRoot(projectPath, { ...env, AF_ROOT: undefined });
  } catch {
    mainRoot = projectPath;
  }

  const conf = loadConf(mainRoot, { ...env, AF_CONF: confPath });

  // 2.8: the bash-style .agflow.conf becomes .agflow.json, with the same values. (A conf that still
  // defines functions is refused below, by the board or the stack adapter, with what to do.)
  if (confPath === join(projectPath, ".agflow.conf") && !existsSync(join(projectPath, CONF_JSON)) && !conf.functions.length) {
    put(CONF_JSON, renderConfJson(conf.own), { generated: true });
    remove(".agflow.conf");
    if (!dryRun) confPath = join(projectPath, CONF_JSON);
    note(`agflow 2.8 keeps the project's conf as JSON: .agflow.conf is now ${CONF_JSON}, with the same values. Edit that file from now on.`);
  }
  // 2.14: "adapter" is now "stackAdapter" (there are board and repository adapters too).
  if (confPath === join(projectPath, CONF_JSON) && existsSync(confPath)) {
    const text = readFileSync(confPath, "utf8");
    const renamed = renameAdapterKey(text);
    if (renamed !== text) put(CONF_JSON, renamed);
  }
  const adapter = conf.get("STACK_ADAPTER");
  const board = conf.get("BOARD");
  const agentSetup = conf.get("AGENT_SETUP");
  const agentNames = conf
    .get("AGENTS")
    .split(/\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  if (!(adapter in STACKS)) {
    throw new Error(`Unknown stack adapter '${adapter}' (stack adapters: ${Object.keys(STACKS).join(", ")}).`);
  }
  if (!(board in BOARDS)) {
    throw new Error(`Unknown board '${board}' (boards: ${Object.keys(BOARDS).join(", ")}).`);
  }
  for (const name of agentNames) {
    if (!agentByKitName(name)) {
      throw new Error(`Unknown agent '${name}' in AGENTS (see ${kitSrc}/agents).`);
    }
  }
  if (agentSetup !== "global" && agentSetup !== "project") {
    throw new Error(`AGENT_SETUP must be global or project (it is '${agentSetup}').`);
  }

  const siteUrlPattern = stackFor(conf, env).siteUrl?.("<n>");
  const templateVars: Record<string, string> = {
    AF_VERSION: version,
    KIT_MIN: kitMin,
    INTEGRATION_BRANCH: conf.get("INTEGRATION_BRANCH"),
    RELEASE_BRANCH: conf.get("RELEASE_BRANCH"),
    LABEL_AGENT_PREFIX: conf.get("LABEL_AGENT_PREFIX"),
    LABEL_BLOCKED: conf.get("LABEL_BLOCKED"),
    LABEL_READY: conf.get("LABEL_READY"),
    BOARD_DESCRIPTION: boardFor(conf).describe(),
    SITE_URL_PATTERN: siteUrlPattern ?? "",
  };

  // 1. Entry point (.agflow/crew) and 2.1.x hook forwarders.
  const manifestEntries: string[] = [];
  const managed = (rel: string) => manifestEntries.push(rel);

  put(".agflow/crew", renderTemplateFile(join(kitSrc, "installer", "project", "crew"), templateVars), { mode: 0o755 });
  managed(".agflow/crew");
  for (const hookFile of ["hooks/on-stop.sh", "hooks/command-guard.sh"]) {
    put(`.agflow/${hookFile}`, readFileSync(join(kitSrc, "installer", "project", hookFile), "utf8"), { mode: 0o755 });
    managed(`.agflow/${hookFile}`);
  }

  // 2. Agent hook settings (driven by AGENTS in shared/agents.ts).
  for (const name of agentNames) {
    const info = agentByKitName(name)!;
    const settingsRel = info.kit.settingsFile;
    const settingsFull = join(projectPath, settingsRel);
    const extraPath = projectFile(info.kit.extraSettingsFile, info.kit.legacyExtraSettingsFile);

    if (info.kind === "claude") {
      const hasSettings = existsSync(settingsFull);
      const settingsText = hasSettings ? readFileSync(settingsFull, "utf8") : "";
      const isOurs = /hooks\/on-stop\.sh|git push origin/.test(settingsText);
      if (hasSettings && !isOurs && !existsSync(extraPath)) {
        put(info.kit.extraSettingsFile, settingsText);
        note(
          "Your previous .claude/settings.json goes to .agflow/extra-claude-settings.json and is merged into the managed one. Review it: drop anything the old flow put there.",
        );
      }

      let base: unknown = JSON.parse(renderTemplateFile(join(kitSrc, "templates", "claude-settings.json"), templateVars));
      if (agentSetup === "project") {
        const hooksTpl: unknown = JSON.parse(readFileSync(join(kitSrc, "templates", "claude-hooks.json"), "utf8"));
        base = deepMergeJson(base, hooksTpl);
      }

      let effectiveExtra = extraPath;
      if (dryRun && !existsSync(effectiveExtra) && hasSettings && !isOurs) {
        effectiveExtra = settingsFull;
      }
      const extra: unknown = existsSync(effectiveExtra) ? JSON.parse(readFileSync(effectiveExtra, "utf8")) : {};
      putGenerated(settingsRel, formatJson(deepMergeJson(base, extra), 4));
    } else if (info.kind === "agy") {
      const hasHooks = existsSync(settingsFull);
      const hooksText = hasHooks ? readFileSync(settingsFull, "utf8") : "";
      const isOurs = hooksText.includes("hooks/on-stop.sh");
      if (hasHooks && !isOurs && !existsSync(extraPath)) {
        put(info.kit.extraSettingsFile, hooksText);
        note(
          "Your previous .agents/hooks.json goes to .agflow/extra-agents-hooks.json and is merged into the managed one. Review it: drop anything the old flow put there.",
        );
      }

      if (agentSetup !== "project") {
        if (existsSync(extraPath)) {
          putGenerated(settingsRel, readFileSync(extraPath, "utf8"));
        } else if (hasHooks && isOurs) {
          remove(settingsRel);
        }
      } else {
        const base: unknown = JSON.parse(renderTemplateFile(join(kitSrc, "templates", "agents-hooks.json"), templateVars));
        let effectiveExtra = extraPath;
        if (dryRun && !existsSync(effectiveExtra) && hasHooks && !isOurs) {
          effectiveExtra = settingsFull;
        }
        const extra: unknown = existsSync(effectiveExtra) ? JSON.parse(readFileSync(effectiveExtra, "utf8")) : {};
        putGenerated(settingsRel, formatJson(deepMergeJson(base, extra), 4));
      }
    }
  }

  for (const info of Object.values(AGENTS)) {
    if (agentNames.includes(info.kit.name)) continue;
    const rel = info.kit.settingsFile;
    const full = join(projectPath, rel);
    if (existsSync(full) && /hooks\/on-stop\.sh|git push origin/.test(readFileSync(full, "utf8"))) {
      remove(rel);
      note(`AGENTS leaves out ${info.kit.name}: removed agflow's ${rel}.`);
    }
  }

  // 3. Skills (only in project when AGENT_SETUP=project).
  if (agentSetup === "project") {
    const skillsRoot = join(kitSrc, "templates", "skills");
    const skillDirs = readdirSync(skillsRoot)
      .filter((d) => d.startsWith("agflow-") && existsSync(join(skillsRoot, d, "SKILL.md")))
      .sort();
    for (const skill of skillDirs) {
      if (skill === "agflow-verify" && !siteUrlPattern) continue;
      const skillContent = readFileSync(join(skillsRoot, skill, "SKILL.md"), "utf8");
      for (const name of agentNames) {
        const info = agentByKitName(name)!;
        const rel = `${info.kit.skillsDir}/${skill}/SKILL.md`;
        put(rel, skillContent, { mode: 0o644 });
        managed(rel);
      }
    }
  }

  // Prune files managed by the previous manifest that this version no longer writes.
  managed(".agflow/MANIFEST");
  const manifestSet = new Set(manifestEntries);
  const manifestOldPath = projectFile(".agflow/MANIFEST", ".agents-flow/MANIFEST");
  if (existsSync(manifestOldPath)) {
    const oldLines = readFileSync(manifestOldPath, "utf8").split(/\r?\n/);
    for (const rel of oldLines) {
      if (rel && !manifestSet.has(rel)) remove(rel);
    }
  }
  put(".agflow/MANIFEST", `${manifestEntries.join("\n")}\n`);

  // 4. Rules.
  let rulesContent = renderTemplateFile(join(kitSrc, "templates", "rules", "flow.md"), templateVars);
  const adapterRulesPath = join(kitSrc, "templates", "rules", "adapters", `${adapter}.md`);
  if (existsSync(adapterRulesPath)) {
    rulesContent += `\n${renderTemplateFile(adapterRulesPath, templateVars)}`;
  }

  const hasBoost = existsSync(join(projectPath, "boost.json"));
  if (hasBoost) {
    const before = changes;
    putGenerated(".ai/guidelines/agflow.md", rulesContent);
    remove(".ai/guidelines/agents-flow.md");
    // Boost copies the rules into the files the agents read: agflow's section there is updated with them, so the
    // project does not need boost:update (and one more PR) after every kit update.
    const generated = ["AGENTS.md", "CLAUDE.md", "GEMINI.md"].flatMap((rel) => {
      const path = join(projectPath, rel);
      const text = existsSync(path) ? readFileSync(path, "utf8") : "";
      return isBoostFile(text) ? [{ rel, next: updateBoostSection(text, rulesContent) }] : [];
    });
    for (const { rel, next } of generated) if (next !== undefined) putGenerated(rel, next);
    if (changes > before && (!generated.length || generated.some((f) => f.next === undefined))) {
      note(
        "Laravel Boost project: agflow's rules are not in all its files yet. Regenerate AGENTS.md and CLAUDE.md with 'php artisan boost:update' (DevForge: forge run php artisan boost:update --no-interaction).",
      );
    }
  } else {
    const agentsMdPath = join(projectPath, "AGENTS.md");
    const existingAgentsMd = existsSync(agentsMdPath) ? readFileSync(agentsMdPath, "utf8") : undefined;
    putGenerated("AGENTS.md", updateAgentsMdBlock(existingAgentsMd, rulesContent, agentsMdPath));

    const claudeMdPath = join(projectPath, "CLAUDE.md");
    if (!existsSync(claudeMdPath)) {
      putGenerated("CLAUDE.md", "@AGENTS.md\n");
    } else {
      const claudeText = readFileSync(claudeMdPath, "utf8");
      if (claudeText.replace(/\s+/g, "") === "@AGENTS.md") {
        putGenerated("CLAUDE.md", "@AGENTS.md\n");
      } else if (!/^@AGENTS\.md$/m.test(claudeText)) {
        note(
          "CLAUDE.md has its own content and does not import AGENTS.md: add a line '@AGENTS.md' to it, or Claude Code won't see the flow rules.",
        );
      }
    }
  }

  // 5. .gitignore.
  const gitignorePath = join(projectPath, ".gitignore");
  const existingGitignore = existsSync(gitignorePath) ? readFileSync(gitignorePath, "utf8") : undefined;
  const updatedGitignore = updateGitignore(existingGitignore);
  if (updatedGitignore.changed) {
    putGenerated(".gitignore", updatedGitignore.content);
  }

  // 6. Keep agents' files out of Docker builds and git archive.
  const shipped = [".agflow", ".agflow.json", ".worktrees", ".agents", ".claude", "AGENTS.md", "CLAUDE.md", "GEMINI.md"];
  if (hasBoost) shipped.push(".ai/guidelines/agflow.md");

  const dockerignorePath = join(projectPath, ".dockerignore");
  if (existsSync(dockerignorePath)) {
    const updated = updateHashBlock(readFileSync(dockerignorePath, "utf8"), `${shipped.join("\n")}\n`, dockerignorePath);
    putGenerated(".dockerignore", updated);
  }
  const gitattributesPath = join(projectPath, ".gitattributes");
  if (existsSync(gitattributesPath)) {
    const blockLines = `${shipped.map((s) => `/${s} export-ignore`).join("\n")}\n`;
    const updated = updateHashBlock(readFileSync(gitattributesPath, "utf8"), blockLines, gitattributesPath);
    putGenerated(".gitattributes", updated);
  }

  // 7. GitHub issue template (project-owned, created once if the project has none).
  if (board.startsWith("github-") && !existsSync(join(projectPath, ".github", "ISSUE_TEMPLATE", "task.yml"))) {
    const own = existingIssueTemplates(projectPath);
    if (own.length > 0) {
      note(
        `The project already has issue templates (${own.join(" ")}), so agflow's task.yml was not added. Its fields are in ${kitSrc}/templates/github/ISSUE_TEMPLATE/task.yml if you want them.`,
      );
    } else {
      put(
        ".github/ISSUE_TEMPLATE/task.yml",
        readFileSync(join(kitSrc, "templates", "github", "ISSUE_TEMPLATE", "task.yml"), "utf8"),
      );
    }
  }

  // Summary line + notes.
  if (check) {
    say(changes === 0 ? "Up to date." : `${changes} change(s) pending.`);
  } else if (dryRun) {
    say(`Dry run: ${changes} change(s) would be made. Nothing was written.`);
  } else if (changes === 0) {
    say(`agflow ${version}: everything is up to date.`);
  } else {
    say(`agflow ${version}: ${changes} change(s) made. Review and commit them.`);
  }

  if (notes.length > 0) {
    lines.push("");
    for (const n of notes) lines.push(`Note: ${n}`);
  }

  return {
    changes,
    notes,
    lines,
    exitCode: check && changes > 0 ? 3 : 0,
    version,
  };
}
