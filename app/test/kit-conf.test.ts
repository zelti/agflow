import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConf } from "../src/kit/conf.ts";

describe("kit conf", () => {
  test("reads the conf as bash does: quotes, defaults, overrides", () => {
    const root = mkdtempSync(join(tmpdir(), "agflow-conf-"));
    writeFileSync(
      join(root, ".agflow.conf"),
      `# comment\nREPO=owner/repo\nBOARD=github-projects\nLABEL_AGENT_PREFIX="agente:"\nBOARD_STATUS_IN_PROGRESS="In Progress"\naf_test() { make test; }\nlocal_x=1\n`,
    );
    const conf = loadConf(root, { PATH: process.env.PATH, HOME: process.env.HOME });
    expect(conf.get("REPO")).toBe("owner/repo");
    expect(conf.get("BOARD")).toBe("github-projects");
    expect(conf.get("LABEL_AGENT_PREFIX")).toBe("agente:");
    expect(conf.get("BOARD_STATUS_IN_PROGRESS")).toBe("In Progress");
    expect(conf.get("INTEGRATION_BRANCH")).toBe("develop");
    expect(conf.get("SITE_NAME")).toBe(root.split("/").pop()!);
    expect(conf.functions).toEqual(["af_test"]);
    expect(conf.get("PATH")).toBe("");
  });

  test("a project without a conf gets the defaults", () => {
    const root = mkdtempSync(join(tmpdir(), "agflow-conf-"));
    const conf = loadConf(root, { PATH: process.env.PATH });
    expect(conf.path).toBeUndefined();
    expect(conf.get("BOARD")).toBe("local");
  });
});
