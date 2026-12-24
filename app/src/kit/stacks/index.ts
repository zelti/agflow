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

/** Adapters that changed name, old → new: a conf with the old name still works, and the kit update rewrites it. */
export const RENAMED_ADAPTERS: Record<string, string> = { go: "go-phpdevforge" };

/** The project's stack adapter (ADAPTER in .agflow.conf). */
export function stackFor(conf: KitConf, env: NodeJS.ProcessEnv = process.env): Stack {
  const name = RENAMED_ADAPTERS[conf.get("ADAPTER")] ?? conf.get("ADAPTER");
  const make = STACKS[name];
  if (!make) throw new KitError(`agflow: adapter '${name}' not found (adapters: ${Object.keys(STACKS).join(", ")}).`);
  const overrides = conf.functions.filter((f) => f.startsWith("af_"));
  if (overrides.length) {
    throw new KitError(
      `agflow: the project's conf redefines adapter functions (${overrides.join(", ")}). Since kit 2.7 the adapters are part of the agflow binary: set the step's command instead: "commands": { "install", "build", "test", "formatCheck", "formatFix" } in .agflow.json (INSTALL_CMD, BUILD_CMD, TEST_CMD, FORMAT_CHECK_CMD, FORMAT_FIX_CMD in .agflow.conf). See docs/adapters.md.`,
    );
  }
  return make(conf, env);
}
