import type { KitConf } from "../conf.ts";
import { KitError } from "../session.ts";
import type { Stack } from "../stack.ts";
import { GoDevForgeStack } from "./go-phpdevforge.ts";
import { LaravelDevForgeStack } from "./laravel-phpdevforge.ts";
import { NodeStack } from "./node.ts";

export const STACKS: Record<string, (conf: KitConf, env: NodeJS.ProcessEnv) => Stack> = {
  "laravel-phpdevforge": (conf, env) => new LaravelDevForgeStack(conf, env),
  node: (conf, env) => new NodeStack(conf, env),
  "go-phpdevforge": (conf, env) => new GoDevForgeStack(conf, env),
};

/** Adapters that changed name, old → new. Only for the error message: the old name is not taken as the new one
 * (it may become an adapter of its own), so the project changes its conf. */
export const FORMER_ADAPTERS: Record<string, string> = { go: "go-phpdevforge" };

/** The error for an adapter name that does not exist. */
export function unknownAdapter(name: string): string {
  const now = FORMER_ADAPTERS[name];
  return now
    ? `agflow: the adapter '${name}' is now called '${now}': set "adapter": "${now}" in .agflow.json (ADAPTER=${now} in .agflow.conf).`
    : `agflow: adapter '${name}' not found (adapters: ${Object.keys(STACKS).join(", ")}).`;
}

/** The project's stack adapter (ADAPTER in .agflow.conf). */
export function stackFor(conf: KitConf, env: NodeJS.ProcessEnv = process.env): Stack {
  const name = conf.get("ADAPTER");
  const make = STACKS[name];
  if (!make) throw new KitError(unknownAdapter(name));
  const overrides = conf.functions.filter((f) => f.startsWith("af_"));
  if (overrides.length) {
    throw new KitError(
      `agflow: the project's conf redefines adapter functions (${overrides.join(", ")}). Since kit 2.7 the adapters are part of the agflow binary: set the step's command instead: "commands": { "install", "build", "test", "formatCheck", "formatFix" } in .agflow.json (INSTALL_CMD, BUILD_CMD, TEST_CMD, FORMAT_CHECK_CMD, FORMAT_FIX_CMD in .agflow.conf). See docs/adapters.md.`,
    );
  }
  return make(conf, env);
}
