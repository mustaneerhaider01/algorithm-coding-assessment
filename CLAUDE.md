# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

@AGENTS.md

## Project

Support Operations Console: an AI agent (Anthropic Messages API, raw tool-use loop) handles e-commerce support tickets (refund, cancel, replace) and either auto-executes a safe action or escalates it to a human reviewer queue. Core rule: **a wrong refund or cancellation is worse than escalating too often.**

Stack: Next.js 16 App Router (route `params` is a Promise), React 19, TypeScript, PostgreSQL via Drizzle ORM + `postgres` (postgres-js), zod v4, SWR polling, shadcn/ui on `@base-ui/react`, Vitest. Node 24.

Docs to read before non-trivial changes:

- `docs/STATUS.md`: **start here.** The current state of what is built, verification results and known limits. When your change alters anything it lists (behaviour, schema, API, limits, test results), update it in the same change, following its "Keeping this current" section.
- `PLAN.md`: the single source of truth for scope. Build only what it lists, with no extra features, libraries or pages. Section 16 records deviations made during implementation; add to it when you deviate.
- `ARCHITECTURE.md`: agent boundary, tool design, failure handling, design decisions.
- `README.md`: setup, API table, and a "Where each guardrail lives" table. Keep that table accurate when you move guardrail code.

## Commands

```bash
npm run dev                  # http://localhost:3000
npm run build / start
npm run lint                 # eslint
npm run format / format:check  # prettier (printWidth 120, double quotes, trailing commas)
npm test                     # vitest run, all tests
npx vitest run tests/policy.test.ts          # single file
npx vitest run tests/policy.test.ts -t "name" # single test
npm run db:generate          # create a migration in drizzle/ from src/db/schema.ts
npm run db:migrate           # apply migrations (uses MIGRATION_DATABASE_URL, falling back to DATABASE_URL)
npm run db:seed              # TRUNCATES all data, then re-seeds
npm run race -- <BASE_URL> <actionId> [n]   # fire n concurrent approvals at a running instance
```

Env comes from `.env.local` (see `.env.example`): `DATABASE_URL`, `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL` (default `claude-haiku-4-5`), `AUTO_REFUND_LIMIT_CENTS` (2500). Standalone scripts load it via the side-effect import `src/db/load-env.ts`.

Tests need a real Postgres at `DATABASE_URL` (the same DB as dev, loaded from `.env.local`). They never call the LLM. Fixtures (`tests/fixtures.ts`) create their own rows with ids 900000+ and delete them afterwards; tests must never truncate seeded data. Test files run serially (`fileParallelism: false`) because they share one database.

## Architecture: "the agent proposes, code disposes"

Every money- or order-changing action takes one path, and the model can never skip a step:

```
model tool call → proposeAction (server/actions.ts) → evaluate (server/policy.ts, pure)
  → approveAction: compare-and-set UPDATE proposed_actions … WHERE status='pending'
  → executeAction (server/executor.ts): row locks + guardrails re-checked + conditional UPDATE
  → DB CHECK / UNIQUE constraints as the last line
```

Invariants to keep when you edit this code:

- **The model has no executor tool.** The action tools in `server/agent/tools.ts` only call `proposeAction` and return `executed` / `pending_approval` / `rejected: <reason>`. Auto-execution goes through the same `approveAction` path with `decided_by = 'auto-policy'`.
- **`customer_id` is never a tool parameter.** It comes from the ticket, and the executor re-reads it. Read tools are scoped to the customer in SQL, and another customer's order returns the same `not_found` as a missing one.
- **Guardrails live in code, not the prompt.** `guardrailViolation` in `policy.ts` runs at proposal time and again in `executeAction` on the locked rows. `evaluate` decides `auto_execute` vs `require_approval`, and its amount check against the ticket text (`amountsMentionedCents`) may only escalate, never permit.
- **Concurrency uses Postgres, not app locks:** `SELECT … FOR UPDATE`, compare-and-set updates, and constraints (`UNIQUE refunds.order_id`/`action_id`, `CHECK refunded_cents BETWEEN 0 AND amount_paid_cents`, a partial unique index allowing one `running` agent run per ticket). Lock order is actions before ticket, in both `approveAction` and `finishRun`, to avoid deadlocks.
- **Fail closed.** In `agent/run.ts`, `ticketOutcome` sends any error, timeout (45 s), step limit (8 calls), `max_tokens`/`refusal`, or run that ends without acting to `needs_review`. The agent runs inside Next's `after()` with no retries. A `running` run older than 2 minutes counts as dead and can be re-run (`startRun` in `server/tickets.ts`).
- **Everything is persisted as it happens**: `agent_runs`, `tool_calls`, `proposed_actions` (blocked attempts included; `order_id` has no FK so hallucinated ids stay traceable), and append-only `audit_events` (`server/audit.ts`).
- **Errors**: domain errors are typed (`server/errors.ts`; `toAppError` maps constraint violations to 409, not 500). API responses use `{ error: { code, message, current? } }`, where `current` is the record's state after a conflict. Approve returns 200 when executed, 409 when already decided, 422 when a guardrail blocks it.

Layout: route handlers in `src/app/api/**` are thin and call into `src/server/*` (helpers in `server/http.ts`). The UI (`src/app`, `src/components/ticket/*`) polls with SWR every 3 s and relies on server-side 409/422 responses rather than fresh data. The reviewer name is self-declared (localStorage → `x-reviewer` header), and there is no auth.

## Deployment

Vercel + Supabase. `vercel.json` runs `npm run db:migrate && npm run build`, so migrations apply on every build, previews included. `DATABASE_URL` is the Supabase transaction pooler (port 6543); the client sets `prepare: false`, which that pooler needs. `MIGRATION_DATABASE_URL` is the session pooler (port 5432).
