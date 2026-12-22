// The registry: one driver per agent kind. Adding an agent: write its driver and add it here.

import type { AgentKind } from "../../shared/types.ts";
import { agyDriver } from "./agy.ts";
import { claudeDriver } from "./claude.ts";
import type { AgentDriver } from "./driver.ts";

export type { AgentDriver } from "./driver.ts";
export { claudeAcpPath } from "./claude.ts";

const DRIVERS: Record<AgentKind, AgentDriver> = {
  agy: agyDriver,
  claude: claudeDriver,
};

export function driverFor(kind: AgentKind): AgentDriver {
  return DRIVERS[kind];
}

export function allDrivers(): AgentDriver[] {
  return Object.values(DRIVERS);
}
