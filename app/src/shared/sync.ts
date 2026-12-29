// `crew sync`: brings the project's main folder up to date with <remote>/<integration branch>, then
// lets the stack adapter rebuild what the new code needs (and the develop site). Pure: the kit, the
// daemon and the web app read it.

/** Why a sync stopped. The panel words each one; the kit prints its own English line. */
export type SyncStop =
  /** The main folder is not on the integration branch. */
  | "branch"
  /** It has uncommitted changes (files lists them). */
  | "dirty"
  /** It has commits the remote does not (a fast-forward is impossible). */
  | "diverged"
  /** git fetch failed (no network, no remote…). */
  | "fetch"
  /** git merge --ff-only failed (e.g. an untracked file would be overwritten). */
  | "pull"
  /** A session may change files in the main folder right now (daemon only). */
  | "busy"
  /** The adapter's dependency install failed. */
  | "install"
  /** The adapter's build failed. */
  | "build"
  /** A migration failed. */
  | "migrate"
  /** A pending migration deletes data (files lists them): none ran, the user decides. */
  | "data"
  /** The develop site did not start. */
  | "site"
  /** crew sync gave no result: a kit before 2.11 (update it), or the command broke. */
  | "kit";

export interface SyncResult {
  ok: boolean;
  stop?: SyncStop;
  /** Commits brought in (0 when the folder was already up to date). */
  pulled: number;
  /** The folder's branch and the one it should be on (stop "branch"). */
  branch?: string;
  expected?: string;
  /** The first uncommitted files (stop "dirty"), or the migrations that delete data (stop "data"). */
  files?: string[];
  /** Migrations it ran on the local database. */
  migrated?: number;
  /** Migrations left pending because the database is not a local one. */
  migrations?: number;
  /** The develop site, when the adapter keeps one. */
  site?: string;
  /** The end of the failing step's output, for the panel. */
  detail?: string;
}

/** What the adapter's afterSync reports. */
export interface AfterSync {
  ok: boolean;
  stop?: "install" | "build" | "site";
  site?: string;
}

/** What the adapter's migrate reports. */
export interface Migrated {
  ok: boolean;
  /** "data": some pending ones delete data (risky) and none ran. */
  stop?: "migrate" | "data";
  ran?: number;
  risky?: string[];
  /** Pending ones it left alone: the database is not a local one. */
  left?: number;
}
