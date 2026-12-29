// The project's conf as JSON (.agflow.json, kit 2.8), and its mapping to the kit's KEY=value names.
// Pure (no Node imports): the daemon, the hooks and the kit all read it.
//
//   { "repo": "owner/name", "board": "github-projects", "boardProject": 4, "stackAdapter": "node",
//     "agents": ["claude", "antigravity"],
//     "labels": { "agentPrefix": "agent:", "blocked": "blocked", "ready": "in-develop", "inProgress": "in-progress" },
//     "commands": { "install": "…", "build": "…", "test": "…", "formatCheck": "…", "formatFix": "…" } }
//
// Every other key is the KEY in camelCase: siteName = SITE_NAME, pgContainer = PG_CONTAINER.

export const CONF_JSON = ".agflow.json";

const camelToKey = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toUpperCase();
const keyToCamel = (key: string) => key.toLowerCase().replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());

const COMMANDS = new Set(["INSTALL_CMD", "BUILD_CMD", "TEST_CMD", "FORMAT_CHECK_CMD", "FORMAT_FIX_CMD"]);
/** Keys from before 2.7 that are a step's command. */
const LEGACY_COMMANDS: Record<string, string> = { LARAVEL_TEST_CMD: "TEST_CMD", AF_FORMAT_FIX: "FORMAT_FIX_CMD" };
const NUMBERS = new Set(["BOARD_PROJECT", "NODE_BASE_PORT", "GO_BASE_PORT", "TAKE_RECHECK_SECONDS"]);

/** How a written conf is ordered: these first, then the rest as they come. */
const ORDER = [
  "REPO", "BOARD", "BOARD_PROJECT", "BOARD_OWNER", "STACK_ADAPTER", "SITE_NAME",
  "INTEGRATION_BRANCH", "RELEASE_BRANCH", "REMOTE", "AGENTS", "AGENT_SETUP",
];

/** Before 2.14 the stack adapter's key was plain ADAPTER ("adapter"): still read, under its name of today. */
export function withCurrentKeys(values: Record<string, string>): Record<string, string> {
  const { ADAPTER, ...rest } = values;
  return ADAPTER === undefined ? values : { STACK_ADAPTER: ADAPTER, ...rest };
}

/** The JSON conf's text with that key renamed and the rest as the user wrote it. */
export function renameAdapterKey(text: string): string {
  const data = JSON.parse(text) as Record<string, unknown>;
  return "adapter" in data && !("stackAdapter" in data) ? text.replace(/"adapter"(?=\s*:)/, '"stackAdapter"') : text;
}

const scalar = (value: unknown): string => (value === null || value === undefined ? "" : String(value));

/** KEY=value pairs from the JSON conf's text. Throws with the reason on bad JSON. */
export function confValuesFromJson(text: string): Record<string, string> {
  const data = JSON.parse(text) as unknown;
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("the conf must be a JSON object");
  const values: Record<string, string> = {};
  for (const [name, value] of Object.entries(data as Record<string, unknown>)) {
    if (name.startsWith("$")) continue; // $schema, $comment
    if (name === "labels" || name === "commands") {
      if (!value || typeof value !== "object") throw new Error(`"${name}" must be an object`);
      for (const [sub, v] of Object.entries(value as Record<string, unknown>)) {
        values[name === "labels" ? `LABEL_${camelToKey(sub)}` : `${camelToKey(sub)}_CMD`] = scalar(v);
      }
    } else if (name === "agents") {
      values.AGENTS = Array.isArray(value) ? value.map(scalar).join(" ") : scalar(value);
    } else {
      values[camelToKey(name)] = scalar(value);
    }
  }
  return withCurrentKeys(values);
}

/** The JSON conf for KEY=value pairs (what a .agflow.conf set), keys in a stable order. */
export function confJsonFromValues(values: Record<string, string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const labels: Record<string, string> = {};
  const commands: Record<string, string> = {};
  const rank = (key: string) => (ORDER.indexOf(key) + ORDER.length + 1) % (ORDER.length + 1);
  const entries = Object.entries(values).sort(([a], [b]) => rank(a) - rank(b));
  for (const [rawKey, value] of entries) {
    const key = LEGACY_COMMANDS[rawKey] ?? rawKey;
    if (key.startsWith("LABEL_")) labels[keyToCamel(key.slice(6))] = value;
    else if (COMMANDS.has(key)) commands[keyToCamel(key.slice(0, -4))] = value;
    else if (key === "AGENTS") out.agents = value.split(/\s+/).filter(Boolean);
    else if (NUMBERS.has(key) && /^\d+$/.test(value)) out[keyToCamel(key)] = Number(value);
    else out[keyToCamel(key)] = value;
  }
  if (Object.keys(labels).length) out.labels = labels;
  if (Object.keys(commands).length) out.commands = commands;
  return out;
}

export function renderConfJson(values: Record<string, string>): string {
  return `${JSON.stringify(confJsonFromValues(values), null, 2)}\n`;
}
