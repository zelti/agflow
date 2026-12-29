// Pure file and text transformations for the TypeScript kit installer (zero python3).

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Replaces `{{KEY}}` placeholders with values from `vars`. Throws if any key is missing. */
export function renderTemplateText(text: string, vars: Readonly<Record<string, string>>, templatePath: string): string {
  return text.replace(/\{\{([A-Z_]+)\}\}/g, (_match, key: string) => {
    if (!(key in vars)) {
      throw new Error(`agflow: no value for {{${key}}} in ${templatePath}`);
    }
    return vars[key]!;
  });
}

export function renderTemplateFile(templatePath: string, vars: Readonly<Record<string, string>>): string {
  return renderTemplateText(readFileSync(templatePath, "utf8"), vars, templatePath);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Canonical JSON representation with sorted object keys (for structural equality checks). */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** Deep merge where `extra` wins; arrays are concatenated without structural duplicates. */
export function deepMergeJson(base: unknown, extra: unknown): unknown {
  if (isPlainObject(base) && isPlainObject(extra)) {
    const out: Record<string, unknown> = { ...base };
    for (const [k, v] of Object.entries(extra)) {
      out[k] = k in base ? deepMergeJson(base[k], v) : v;
    }
    return out;
  }
  if (Array.isArray(base) && Array.isArray(extra)) {
    const seen = new Set(base.map((item) => canonicalJson(item)));
    const out = [...base];
    for (const item of extra) {
      const key = canonicalJson(item);
      if (!seen.has(key)) {
        seen.add(key);
        out.push(item);
      }
    }
    return out;
  }
  return extra;
}

export function formatJson(value: unknown, indent = 4): string {
  return `${JSON.stringify(value, null, indent)}\n`;
}

/**
 * Updates or appends the `# agflow:start ... # agflow:end` block (also replacing a 1.x
 * `# agents-flow:start ... # agents-flow:end` block) in files like `.dockerignore` and
 * `.gitattributes`. Preserves CRLF line endings and throws on unclosed or duplicated blocks.
 */
export function updateHashBlock(raw: string, lines: string, pathForError: string): string {
  const crlf = raw.includes("\r\n");
  let text = raw.replace(/\r\n/g, "\n");
  const normalizedLines = lines.endsWith("\n") ? lines : `${lines}\n`;
  const block = `# agflow:start (managed by agflow; write your own lines outside this block)\n${normalizedLines}# agflow:end\n`;

  const startRe = /^# (?:agents-flow|agflow):start\b/gm;
  const wholeRe = /^# (?:agents-flow|agflow):start\b[\s\S]*?^# (?:agents-flow|agflow):end[ \t]*(?:\n|$)/gm;
  const starts = text.match(startRe)?.length ?? 0;
  const blocks = text.match(wholeRe)?.length ?? 0;

  if (starts !== blocks || blocks > 1) {
    throw new Error(
      `agflow: ${pathForError} has a '# agflow:start' line without its '# agflow:end', or more than one agflow block. Fix it by hand (one start line, one end line) and run again.`,
    );
  }

  if (blocks === 1) {
    let replaced = false;
    text = text.replace(wholeRe, () => {
      if (replaced) return "";
      replaced = true;
      return block;
    });
  } else {
    text = (text.trim().length > 0 ? `${text.replace(/\n+$/, "")}\n\n` : "") + block;
  }

  return crlf ? text.replace(/\n/g, "\r\n") : text;
}

const DEFAULT_AGENTS_MD_HEADER =
  "# AGENTS.md\n\nWrite this project's own rules here: what it is, language of commits and UI, " +
  "business rules, hard-won technical details. The block below is managed by agflow.\n";

/**
 * Updates or appends the `<!-- agflow:start --> ... <!-- agflow:end -->` block in `AGENTS.md`
 * (also replacing 1.x `<!-- agents-flow:start ... -->` markers).
 */
export function updateAgentsMdBlock(raw: string | undefined, rules: string, pathForError: string): string {
  const block = `<!-- agflow:start -->\n${rules.replace(/\n+$/, "")}\n<!-- agflow:end -->\n`;
  let text = raw ?? DEFAULT_AGENTS_MD_HEADER;

  const startRe = /<!-- (?:agents-flow|agflow):start/g;
  const wholeRe = /<!-- (?:agents-flow|agflow):start[^>]*-->[\s\S]*?<!-- (?:agents-flow|agflow):end -->\n?/g;
  const starts = text.match(startRe)?.length ?? 0;
  const blocks = text.match(wholeRe)?.length ?? 0;

  if (starts !== blocks || blocks > 1) {
    throw new Error(
      `agflow: ${pathForError} has an agflow:start marker without its agflow:end, or more than one agflow block. Fix it by hand (one start, one end) and run again.`,
    );
  }

  if (blocks === 1) {
    let replaced = false;
    text = text.replace(wholeRe, () => {
      if (replaced) return "";
      replaced = true;
      return block;
    });
  } else {
    text = `${text.replace(/\n+$/, "")}\n\n${block}`;
  }

  return text;
}

const REQUIRED_GITIGNORE_ENTRIES = [".worktrees/", ".agflow/cache/", ".agflow/board/"] as const;

/** Ensures agflow's runtime directories are ignored in `.gitignore`. */
export function updateGitignore(raw: string | undefined): { content: string; changed: boolean } {
  const existing = raw ?? "";
  const normalized = new Set(
    existing
      .split(/\r?\n/)
      .map((line) => line.replace(/^\//, "").replace(/\/$/, "")),
  );
  const missing = REQUIRED_GITIGNORE_ENTRIES.filter((entry) => !normalized.has(entry.replace(/\/$/, "")));
  if (missing.length === 0) {
    return { content: existing, changed: false };
  }

  let out = existing;
  if (out.length > 0 && !out.endsWith("\n")) out += "\n";
  if (out.length > 0) out += "\n";
  out += `# agflow\n${missing.join("\n")}\n`;
  return { content: out, changed: true };
}

/** Formats a unified diff (or `+ ` preview for new files), indented by 4 spaces, capped at 400 lines. */
export function formatDryRunDiff(rel: string, oldContent: string | undefined, newContent: string): string[] {
  if (oldContent === undefined) {
    const lines = newContent.split("\n");
    if (lines.at(-1) === "") lines.pop();
    return lines.slice(0, 400).map((line) => `    + ${line}`);
  }

  const dir = mkdtempSync(join(tmpdir(), "agflow-diff-"));
  try {
    const aPath = join(dir, "a");
    const bPath = join(dir, "b");
    writeFileSync(aPath, oldContent, "utf8");
    writeFileSync(bPath, newContent, "utf8");
    const res = spawnSync("diff", ["-u", "--label", `a/${rel}`, "--label", `b/${rel}`, aPath, bPath], {
      encoding: "utf8",
    });
    const out = res.stdout ?? "";
    const lines = out.split("\n");
    if (lines.at(-1) === "") lines.pop();
    return lines.slice(0, 400).map((line) => `    ${line}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const BOOST_OPEN = "<laravel-boost-guidelines>";
const BOOST_CLOSE = "</laravel-boost-guidelines>";

/** Whether Laravel Boost writes this file (AGENTS.md, CLAUDE.md, GEMINI.md…). */
export const isBoostFile = (text: string): boolean => text.includes(BOOST_OPEN);

/** Blank lines as Boost leaves them (its MarkdownFormatter), so its next boost:update changes nothing here. */
function boostFormat(markdown: string): string {
  const fences: string[] = [];
  return markdown
    .replace(/\r\n?/g, "\n")
    .replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\1[`~]*[ \t]*$|(?![\s\S]))/gm, (fence) => `\0${fences.push(fence) - 1}\0`)
    .replace(/(?<!\n)\n(#{1,4} )/g, "\n\n$1")
    .replace(/^(#{1,4} .+)\n(?!\n)/gm, "$1\n\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/\0(\d+)\0/g, (_m, i: string) => fences[Number(i)]!);
}

/**
 * Puts agflow's rules in their section of a file Laravel Boost generated, as `php artisan boost:update` would.
 * Boost copies .ai/guidelines/agflow.md under "=== .ai/agflow rules ===". Undefined when that section is not
 * there exactly once (a first install, another format): then only Boost can write it.
 */
export function updateBoostSection(text: string, rules: string): string | undefined {
  const open = text.indexOf(BOOST_OPEN);
  const close = text.indexOf(BOOST_CLOSE, open);
  if (open < 0 || close < 0) return undefined;
  const heads = [...text.slice(0, close).matchAll(/^=== \.ai\/agflow rules ===\n/gm)];
  if (heads.length !== 1 || heads[0]!.index < open) return undefined;
  const from = heads[0]!.index + heads[0]![0].length;
  const next = /^=== .+ rules ===$/m.exec(text.slice(from, close));
  return `${text.slice(0, from)}\n${boostFormat(rules).trim()}\n\n${text.slice(next ? from + next.index : close)}`;
}
