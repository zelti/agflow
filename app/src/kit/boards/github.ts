// GitHub boards: issues + labels (github-issues), and the same with a Project's Status field
// (github-projects).
//
// A ticket is an open issue of REPO. State comes from labels and open/closed:
//   Todo         open, no agent label
//   In Progress  open, labels <LABEL_AGENT_PREFIX><session> and <LABEL_IN_PROGRESS>
//   in-develop   open, label <LABEL_READY> (merged into the integration branch, not yet published)
//   Done         closed (GitHub closes it via "Closes #n" when the release PR is merged)
// <LABEL_BLOCKED> marks a ticket waiting for a user decision. Labels are created on demand.
// Open issues are listed and filtered here: GitHub search is slow to index new issues.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { KitConf } from "../conf.ts";
import { gh, ghInherit, ghQuiet } from "../host.ts";
import { KitError } from "../session.ts";
import type { Board, TicketLines } from "./board.ts";

interface Issue {
  number: number;
  title: string;
  labels: { name: string }[];
  updatedAt: string;
}

type State = "todo" | "in-progress" | "in-develop";

export class GitHubIssuesBoard implements Board {
  protected readonly repo: string;
  protected readonly prefix: string;
  protected readonly blocked: string;
  protected readonly ready: string;
  protected readonly inProgress: string;

  constructor(protected readonly conf: KitConf) {
    this.repo = conf.get("REPO");
    if (!this.repo) throw new KitError(`agflow: the ${conf.get("BOARD")} board needs REPO (owner/name) in the project's conf.`);
    this.prefix = conf.get("LABEL_AGENT_PREFIX");
    this.blocked = conf.get("LABEL_BLOCKED");
    this.ready = conf.get("LABEL_READY");
    this.inProgress = conf.get("LABEL_IN_PROGRESS");
  }

  describe(): string {
    return `GitHub issues of \`${this.repo}\` (labels mark state; no Project board)`;
  }

  // --- helpers ---------------------------------------------------------------------------

  protected edit(n: string, ...args: string[]): void {
    gh(["issue", "edit", n, "--repo", this.repo, ...args]);
  }

  protected ensureLabel(name: string, color: string, description: string): void {
    ghQuiet(["label", "create", name, "--repo", this.repo, "--color", color, "--description", description]);
  }

  /** Moves a ticket to todo | in-progress | in-develop. The Projects board overrides it. */
  protected setState(n: string, state: State): void {
    if (state === "in-progress") {
      this.ensureLabel(this.inProgress, "FBCA04", "Someone is working on it");
      this.edit(n, "--add-label", this.inProgress);
    } else {
      ghQuiet(["issue", "edit", n, "--repo", this.repo, "--remove-label", this.inProgress]);
    }
  }

  private openIssues(): Issue[] {
    const issues = JSON.parse(
      gh(["issue", "list", "--repo", this.repo, "--state", "open", "--limit", "500", "--json", "number,title,labels,updatedAt"]),
    ) as Issue[];
    return issues.sort((a, b) => a.number - b.number);
  }

  private names = (i: Issue) => i.labels.map((l) => l.name);
  private isAgent = (label: string) => label.startsWith(this.prefix);
  private ownerOf = (i: Issue) => this.names(i).filter(this.isAgent).map((l) => l.slice(this.prefix.length)).join(",");
  private isAvailable = (i: Issue) => !this.names(i).some((l) => this.isAgent(l) || l === this.blocked || l === this.ready);
  private static line = (i: { number: number; title: string }) => `#${i.number}\t${i.title}`;

  private listLabel(label: string): TicketLines {
    const rows = JSON.parse(
      gh(["issue", "list", "--repo", this.repo, "--state", "open", "--limit", "500", "--label", label, "--json", "number,title"]),
    ) as { number: number; title: string }[];
    return rows.sort((a, b) => a.number - b.number).map(GitHubIssuesBoard.line);
  }

  // --- the board ------------------------------------------------------------------------

  available(): TicketLines {
    return this.openIssues().filter(this.isAvailable).map(GitHubIssuesBoard.line);
  }

  mine(session: string): TicketLines {
    return this.listLabel(`${this.prefix}${session}`);
  }

  owner(n: string): string {
    const issue = JSON.parse(gh(["issue", "view", n, "--repo", this.repo, "--json", "labels"])) as Pick<Issue, "labels">;
    return issue.labels.map((l) => l.name).filter(this.isAgent).map((l) => l.slice(this.prefix.length)).join(",");
  }

  show(n: string): void {
    // The issue, then its comments (the plan and its estimate live in a comment).
    ghInherit(["issue", "view", n, "--repo", this.repo]);
    let comments = "";
    try {
      comments = gh(["issue", "view", n, "--repo", this.repo, "--comments"]).replace(/\n+$/, "");
    } catch {}
    if (comments) console.log(`\n--- comments\n${comments}`);
  }

  take(n: string, session: string, branch: string): void {
    const label = `${this.prefix}${session}`;
    this.ensureLabel(label, session.startsWith("antigravity") ? "2563EB" : "7C3AED", `Ticket taken by session ${session}`);
    this.edit(n, "--add-label", label);
    // Second check: if another session took it at the same moment, the later one backs off.
    Bun.sleepSync(Number(this.conf.get("TAKE_RECHECK_SECONDS") || "2") * 1000);
    const owner = this.owner(n);
    if (owner !== session) {
      this.edit(n, "--remove-label", label);
      throw new KitError(`Another session took ticket #${n} at the same time (${owner}). Pick another one.`);
    }
    this.setState(n, "in-progress");
    this.comment(n, `Taken by **${session}**. Branch: \`${branch}\`.`);
  }

  release(n: string, session: string): void {
    this.edit(n, "--remove-label", `${this.prefix}${session}`);
    this.setState(n, "todo");
    this.comment(n, `**${session}** released it.`);
  }

  done(n: string, session: string): void {
    const branch = this.conf.get("INTEGRATION_BRANCH");
    this.ensureLabel(this.ready, "0E8A16", `Merged into ${branch}, not yet published`);
    this.edit(n, "--add-label", this.ready);
    this.setState(n, "in-develop");
    this.comment(n, `Merged into \`${branch}\` by **${session}**. Published when the user asks to deploy.`);
  }

  pending(): TicketLines {
    return this.listLabel(this.ready);
  }

  prRef(n: string): string {
    return `Closes #${n}`;
  }

  releaseRefs(numbers: string[]): string[] {
    return numbers.map((n) => {
      const { title } = JSON.parse(gh(["issue", "view", n, "--repo", this.repo, "--json", "title"])) as { title: string };
      return `Closes #${n} — ${title}`;
    });
  }

  released(numbers: string[]): void {
    // GitHub already closed them if the release branch is the default one; close any left open.
    const branch = this.conf.get("RELEASE_BRANCH");
    for (const n of numbers) {
      const { state } = JSON.parse(gh(["issue", "view", n, "--repo", this.repo, "--json", "state"])) as { state: string };
      if (state === "OPEN") gh(["issue", "close", n, "--repo", this.repo, "--comment", `Published to \`${branch}\`.`]);
    }
  }

  create(title: string, body: string): string {
    const url = gh(["issue", "create", "--repo", this.repo, "--title", title, "--body", body]).trim();
    const n = url.split("/").pop() ?? "";
    if (!/^\d+$/.test(n)) throw new KitError(`agflow: gh issue create gave no issue number (${url}).`);
    this.setState(n, "todo");
    return n;
  }

  rewrite(n: string, { title, body }: { title?: string; body?: string }): void {
    this.edit(n, ...(title ? ["--title", title] : []), ...(body ? ["--body", body] : []));
  }

  comment(n: string, text: string): void {
    gh(["issue", "comment", n, "--repo", this.repo, "--body", text]);
  }

  block(n: string, question: string): void {
    this.ensureLabel(this.blocked, "D93F0B", "Waiting for a user decision");
    this.edit(n, "--add-label", this.blocked);
    this.comment(n, `**Blocked, waiting for the user:** ${question}`);
  }

  unblock(n: string): void {
    this.edit(n, "--remove-label", this.blocked);
  }

  summary(): string[] {
    const issues = this.openIssues();
    const ind = (i: Issue) => `  ${GitHubIssuesBoard.line(i)}`;
    const has = (i: Issue, label: string) => this.names(i).includes(label);
    return [
      "Available:",
      ...issues.filter(this.isAvailable).map(ind),
      "In progress:",
      ...issues
        .filter((i) => this.names(i).some(this.isAgent) && !has(i, this.ready))
        .map((i) => `${ind(i)}\t[${this.ownerOf(i)}] updated ${i.updatedAt.slice(0, 10)}`),
      "Blocked:",
      ...issues.filter((i) => has(i, this.blocked)).map(ind),
      `In ${this.conf.get("INTEGRATION_BRANCH")}, not published:`,
      ...issues.filter((i) => has(i, this.ready)).map(ind),
    ];
  }
}

interface ProjectIds {
  project: string;
  owner: string;
  project_id: string;
  field_id: string;
  options: Record<string, string>;
}

/**
 * github-issues, with the state in a GitHub Project's Status field: Todo → In Progress → Done (Done
 * is set by the Project's own workflow when the issue closes). The Project's internal IDs are
 * discovered with gh and cached in .agflow/cache/board.json (git-ignored); delete it if the
 * Project changes. Conf: BOARD_PROJECT (number), BOARD_OWNER (default: REPO's owner),
 * BOARD_STATUS_FIELD (Status), BOARD_STATUS_TODO (Todo), BOARD_STATUS_IN_PROGRESS (In Progress).
 */
export class GitHubProjectsBoard extends GitHubIssuesBoard {
  private readonly number: string;
  private readonly owner_: string;
  private ids?: ProjectIds;

  constructor(conf: KitConf) {
    super(conf);
    this.number = conf.get("BOARD_PROJECT");
    this.owner_ = conf.get("BOARD_OWNER") || this.repo.split("/")[0]!;
  }

  override describe(): string {
    return `GitHub Project #${this.number} of \`${this.owner_}\` (https://github.com/users/${this.owner_}/projects/${this.number} or the org equivalent), columns Todo → In Progress → Done; each ticket is an issue of \`${this.repo}\``;
  }

  private projectIds(): ProjectIds {
    if (this.ids) return this.ids;
    const dir = join(this.conf.root, ".agflow", "cache");
    const cache = join(dir, "board.json");
    if (existsSync(cache)) {
      try {
        const c = JSON.parse(readFileSync(cache, "utf8")) as ProjectIds;
        if (c.project === this.number && c.owner === this.owner_) return (this.ids = c);
      } catch {}
    }
    if (!this.number) throw new KitError("agflow: boardProject (BOARD_PROJECT) is not set in the project's conf");
    const project = JSON.parse(gh(["project", "view", this.number, "--owner", this.owner_, "--format", "json"])) as { id: string };
    const fields = JSON.parse(gh(["project", "field-list", this.number, "--owner", this.owner_, "--format", "json"])) as {
      fields: { id: string; name: string; options?: { id: string; name: string }[] }[];
    };
    const name = this.conf.get("BOARD_STATUS_FIELD") || "Status";
    const field = fields.fields.find((f) => f.name === name && f.options?.length);
    if (!field) throw new KitError(`agflow: the Project has no single-select field named ${name}`);
    const ids: ProjectIds = {
      project: this.number,
      owner: this.owner_,
      project_id: project.id,
      field_id: field.id,
      options: Object.fromEntries(field.options!.map((o) => [o.name, o.id])),
    };
    mkdirSync(dir, { recursive: true });
    writeFileSync(`${cache}.tmp`, JSON.stringify(ids, null, 2));
    renameSync(`${cache}.tmp`, cache);
    return (this.ids = ids);
  }

  protected override setState(n: string, state: State): void {
    if (state === "in-develop") return; // stays In Progress until the issue is closed
    const column = state === "todo" ? this.conf.get("BOARD_STATUS_TODO") || "Todo" : this.conf.get("BOARD_STATUS_IN_PROGRESS") || "In Progress";
    const ids = this.projectIds();
    const option = ids.options[column];
    if (!option) throw new KitError(`agflow: no option:${column} in the Project (.agflow/cache/board.json)`);
    const item = gh([
      "project", "item-add", this.number, "--owner", this.owner_,
      "--url", `https://github.com/${this.repo}/issues/${n}`, "--format", "json", "--jq", ".id",
    ]).trim();
    gh(["project", "item-edit", "--project-id", ids.project_id, "--id", item, "--field-id", ids.field_id, "--single-select-option-id", option]);
  }
}
