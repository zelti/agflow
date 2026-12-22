// Where agflow keeps its own files. Never inside the projects.
import { homedir } from "node:os";
import { join } from "node:path";

const home = process.env.HOME ?? homedir();

/** Config: projects.json, config.json. Honors XDG_CONFIG_HOME; AGFLOW_HOME overrides both folders (tests). */
export function configDir(): string {
  if (process.env.AGFLOW_HOME) return join(process.env.AGFLOW_HOME, "config");
  return join(process.env.XDG_CONFIG_HOME ?? join(home, ".config"), "agflow");
}

/** Data: agflow.db, logs, the daemon socket. Honors XDG_DATA_HOME. */
export function dataDir(): string {
  if (process.env.AGFLOW_HOME) return join(process.env.AGFLOW_HOME, "data");
  return join(process.env.XDG_DATA_HOME ?? join(home, ".local", "share"), "agflow");
}
