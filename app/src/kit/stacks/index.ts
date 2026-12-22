import type { KitConf } from "../conf.ts";
import { KitError } from "../session.ts";
import type { Stack } from "../stack.ts";
import { LaravelDevForgeStack } from "./laravel-phpdevforge.ts";
import { NodeStack } from "./node.ts";

export const STACKS: Record<string, (conf: KitConf, env: NodeJS.ProcessEnv) => Stack> = {
  "laravel-phpdevforge": (conf, env) => new LaravelDevForgeStack(conf, env),
  node: (conf, env) => new NodeStack(conf, env),
};

const STEPS = ["# INSTALL_CMD, BUILD_CMD, TEST_CMD, FORMAT_CHECK_CMD, FORMAT_FIX_CMD: replace a step's command (empty skips it)"];

/** Optional conf keys of each stack, as comments for a new .agflow.conf (defaults shown). */
export const STACK_CONF_KEYS: Record<string, string[]> = {
  "laravel-phpdevforge": [
    "# PG_CONTAINER=postgres18dev      # Postgres container (forge status lists the services)",
    "# FORGE_DOMAIN=phpforge.dev       # dev domain",
    '# TEST_CMD="php artisan test --compact"',
    ...STEPS,
  ],
  node: [
    "# NODE_BASE_PORT=3000",
    "# NODE_PM=pnpm          # force a package manager; detected from the lockfile otherwise",
    "# NODE_TEST_SCRIPT=test",
    "# NODE_BUILD_SCRIPT=build",
    ...STEPS,
  ],
};

/** The project's stack adapter (ADAPTER in .agflow.conf). */
export function stackFor(conf: KitConf, env: NodeJS.ProcessEnv = process.env): Stack {
  const name = conf.get("ADAPTER");
  const make = STACKS[name];
  if (!make) throw new KitError(`agflow: adapter '${name}' not found (adapters: ${Object.keys(STACKS).join(", ")}).`);
  const overrides = conf.functions.filter((f) => f.startsWith("af_"));
  if (overrides.length) {
    throw new KitError(
      `agflow: .agflow.conf redefines adapter functions (${overrides.join(", ")}). Since kit 2.7 the adapters are part of the agflow binary: set the step's command instead (INSTALL_CMD, BUILD_CMD, TEST_CMD, FORMAT_CHECK_CMD, FORMAT_FIX_CMD).`,
    );
  }
  return make(conf, env);
}
