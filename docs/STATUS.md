# Project Status

The current state of what is built. Read this first, then follow the links for depth. Update it in the same change as any work that alters what is listed here (see "Keeping this current").

**Last updated:** 2026-12-01 · **As of commit:** `64e4def` · **Phase:** v1 feature-complete, deployable to Vercel + Supabase

## Verification

| Check                              | State                                | Last checked |
| ---------------------------------- | ------------------------------------ | ------------ |
| `npm test`                         | ✅ 6 files, 52 tests pass            | 2026-12-01   |
| `npm run lint`, `npx tsc --noEmit` | ✅ clean                             | 2026-12-01   |
| `npm run build`                    | Not re-checked since the last commit | n/a          |
| Seeded tickets via the real agent  | Not re-checked since the last commit | n/a          |

## What exists

**Agent** (`src/server/agent/`): a raw Anthropic Messages API tool loop (`claude-haiku-4-5` by default). Limits: 8 tool calls, 45 s timeout. It runs in Next `after()` and has 6 tools: `list_my_orders`, `get_order`, `issue_refund`, `cancel_order`, `send_replacement`, `escalate_to_human`. Action tools only _propose_.

**Action types**

| Type        | Can auto-execute?                                                                                                                 | Effect                                            |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| refund      | Yes, if ≤ `AUTO_REFUND_LIMIT_CENTS` ($25) on a delivered, never-refunded order, and the amount matches any $ amount in the ticket | Ledger row in `refunds` + `orders.refunded_cents` |
| cancel      | Yes, for `pending`/`processing` orders                                                                                            | `orders.status = cancelled`                       |
| replacement | Never; always needs approval                                                                                                      | Ledger row in `replacements`                      |

No payment provider or warehouse is called. Refunds and replacements are DB rows only.

**Reviewer UI**

- Queue `/`: status tabs with counts, "Run agent", "New request". SWR polls every 3 s.
- Ticket `/tickets/[id]`: customer message, live order card, proposed action with policy reasons and a server-computed guardrail preview, Approve/Reject (reject needs a note), "Close escalation" when nothing is pending, tool-call trace, audit log.
- The reviewer name comes from a blocking first-visit dialog, is kept in localStorage and sent as `x-reviewer`.

**API:** the table in [README.md](../README.md#api). The error shape is `{ error: { code, message, current? } }`, with 409 for conflicts and 422 for guardrail blocks.

**Data model** (`src/db/schema.ts`, one migration `drizzle/0000_init.sql`):

- Tables: `customers`, `orders`, `tickets`, `agent_runs`, `tool_calls`, `proposed_actions`, `refunds`, `replacements`, `audit_events` (append-only).
- Ticket status: `processing` → `auto_resolved` | `needs_review` → `resolved` | `rejected` | `failed`.
- Action status: `pending` → `approved` → `executed` | `failed`. Other exits: `rejected`, or `failed` directly when the policy blocks the proposal.
- A ticket's order is derived from its latest action, or else the last order the agent looked up. It is not stored.

**Seed:** 6 customers, 21 orders, 10 unrun tickets. Each ticket targets one case (auto-refund, auto-cancel, over-refund, injection, someone else's order, …; list in PLAN.md §9), plus a resolved historical refund on order #1007.

**Tests** (`tests/`): policy (pure), executor guardrails, concurrency (double refund, double approval, double run start), `finishRun` racing approval, `proposeAction` amount rule, ledger integrity. They run against `DATABASE_URL` and never call the LLM.

**Deploy:** Vercel builds run `db:migrate && build`, including previews. Supabase uses the transaction pooler for the app and the session pooler for migrations.

## Not built / known limits

- No authentication. The reviewer name is self-declared and the customer is picked from a dropdown. The reserved names `agent` and `auto-policy` are refused.
- One refund per order (guardrail + `UNIQUE refunds.order_id`). No partial second refund.
- `after()` has no retries. A crashed run stays `processing` and can be re-run once it is 2 minutes old. There is no queue or worker.
- No production guard on migrations: preview deployments migrate whatever DB they are pointed at.
- No CI pipeline is configured in the repo.
- Production replacements are listed in ARCHITECTURE.md "Build vs Buy" (Inngest/SQS, Langfuse/OTel, pino, SSO, payment provider via an outbox).

## Where to look

| Need                                                   | Source                                                   |
| ------------------------------------------------------ | -------------------------------------------------------- |
| Original scope (build only what's listed)              | [PLAN.md](../PLAN.md) §1–15                              |
| Decisions that amended the plan                        | [PLAN.md](../PLAN.md) §16, numbered and tied to sections |
| Safety boundary, tool design, failure modes, rationale | [ARCHITECTURE.md](../ARCHITECTURE.md)                    |
| Setup, scripts, API, guardrail → code map              | [README.md](../README.md)                                |

## Keeping this current

When a change alters behaviour, the schema, the API, limits, or the verification state:

1. Update the affected section above, and "Last updated" / "As of commit".
2. If it departs from PLAN.md §1–15, also add a numbered entry to PLAN.md §16.
3. Keep this file short: describe the state and link to the detail instead of copying it.
