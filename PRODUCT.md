# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

The panel's web app lives in `app/web`: Vue 3 (`<script setup lang="ts">`), Vite, Pinia and Tailwind, built to static files that the agflow service serves, installable as a PWA. The service is Bun + TypeScript (Hono), compiled ahead of time. Chosen with the user (notes/diseno-panel.md, sections 3 and 9).

## Users

One person: the developer who owns the computer where the agents run. They use it from their phone, from another PC or notebook, and from a tablet, reaching their own machine over Tailscale (with a login). On the phone they use it as much for quick checks (see how the agents are doing, approve or deny a permission, leave) as for long working sessions (chat with an agent about a project, plan a ticket, launch workers).

## Product Purpose

agflow lets several AI coding agents (Claude Code and Antigravity) work on the same projects at once without stepping on each other. It has two parts: the project kit (rules, ticket board, one worktree per ticket, hooks that check work and block dangerous commands) and the panel (a local service, the `agflow` command and this web app). The web app is the panel away from the terminal: pick a project, ask free questions about it, plan and run tickets, watch what the agents do live, and answer their permission requests. Success: the user can direct and supervise their agents from anywhere without opening a terminal, and nothing happens on their machine that they did not allow.

## Positioning

It drives the official agent programs (Claude Code and Antigravity) on the user's own computer, with the user's own subscriptions, over the Agent Client Protocol; it is not a hosted agent. It balances work across three quota pools (Gemini in Antigravity, Claude in Antigravity, Claude Code) and shows how much is left in each. Read-only sessions (free chat, planning) are enforced by the service and the project kit's guard, not by asking the agent nicely.

## Operating Context

- The service runs on the user's Linux PC (as a systemd user service). The web app talks to it over HTTPS through Tailscale, or on 127.0.0.1.
- Work is organised by project (a folder with the kit installed) and by ticket (local board or GitHub). Each running agent is a session with a role: free chat, coordinator, planner or worker.
- Agents ask permission for some actions; a request waits for the user, never times out into an approval, and is shown again when the user reconnects. Notifications reach the phone through native Web Push.
- The terminal (`agflow status`, `ask`, `plan`, `run`, `attach`, `approve`) offers the same actions; the web must stay consistent with it.

## Capabilities and Constraints

- Projects: list and register.
- Tickets: list available tickets; plan one (read-only, plan saved as a ticket comment); run one (the service takes the ticket and starts a worker in its worktree).
- Sessions: live list; chat with streaming agent text, agent steps (tool calls with status) and permission requests; send a message, cancel a turn, release a session (to continue it in the agent's own app).
- Permissions: approve once, approve always (never "bypass permissions"), deny.
- Quota: remaining 5-hour and weekly share per pool, with reading time.
- Model choice per session (agent, model, effort), with defaults per role and excluded models.
- Login: one password, no user names; sessions expire after inactivity.
- Languages: Spanish and English, with a language switch. Agent text appears in whatever language the user writes to the agent.
- Not yet decided: the balancer's suggestion card (stage 3) and a complete history browser.

## Brand Commitments

Name: agflow (lowercase). The kit was formerly called agents-flow. The project's docs use a building-site analogy (rooms = worktrees, inspector = stop hook, guard = command guard). No logo or visual identity exists yet.

## Evidence on Hand

None: no screenshots, testimonials, users or metrics. Do not invent any.

## Product Principles

1. The user stays in control: nothing that changes their machine happens without an explicit, visible decision.
2. State at a glance: what is running, what waits for me, how much quota is left, before anything else.
3. Same product everywhere: the web, the phone and the terminal show the same things with the same words.
4. Honest about the agents: show what they actually did (steps, failures, refusals), not a cleaned-up story.
5. Light on the machine and on dependencies.
