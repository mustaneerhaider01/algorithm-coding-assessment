# Support Operations Console

An AI agent processes e-commerce support requests ("refund order 1043", "cancel my order", "this arrived damaged"). It looks up the order and either **executes** a safe action automatically or **escalates** it to a human reviewer. Reviewers work from a queue: they see what the agent decided and why, then approve or reject.

The core rule: an incorrect refund or cancellation is worse than escalating too often. The model only _proposes_ actions. Policy, executor, and database code decide what actually happens. See [ARCHITECTURE.md](ARCHITECTURE.md).

**Stack:** Next.js 16 (App Router) · TypeScript · PostgreSQL · Drizzle ORM · Anthropic Messages API (`claude-haiku-4-5`) · zod · SWR · shadcn/ui · Vitest.

## Local setup

Requires **Node 24** (what it was built and tested on) and a **PostgreSQL** server you can reach. Any currently supported version works (developed on 19), installed any way you like:

- macOS: [Postgres.app](https://postgresapp.com/) or Homebrew (`brew install postgresql`)
- Windows: the [EDB installer](https://www.postgresql.org/download/windows/) (includes pgAdmin)
- Linux: your distribution's `postgresql` package
- Or a hosted database (e.g. Supabase): skip `createdb` and use its connection string

1. Create an empty database named `support`: `createdb support`, or `CREATE DATABASE support;` in psql, pgAdmin or DBeaver. On Windows, `createdb` needs a user, e.g. `createdb -U postgres support`.
2. Copy `.env.example` to `.env.local` (`copy` on Windows) and set `DATABASE_URL` for your server, plus `ANTHROPIC_API_KEY`:

   ```bash
   # Postgres.app / Homebrew: your OS user, no password
   DATABASE_URL=postgres://<your-username>@localhost:5432/support
   # Installer or Linux package: usually the "postgres" user with the password you set
   DATABASE_URL=postgres://postgres:<password>@localhost:5432/support
   ```

3. Install, migrate, seed and run:

```bash
npm install
npm run db:migrate                    # applies drizzle/*.sql
npm run db:seed                       # truncates and re-inserts: 6 customers, 21 orders, 10 tickets to process
                                      # (+1 resolved historical refund ticket behind order 1007)
npm run dev                           # http://localhost:3000
```

Then in the browser:

1. On first visit a dialog asks for your reviewer name (the page stays blurred until you enter one). It's stored in localStorage, sent as `x-reviewer`, and shown in the header.
2. Seeded tickets start as **Not run yet**. Click **Run agent** on each one, or use the curl loop below.
3. Open a ticket to review it. You get the customer message, the live order, the agent's summary, the proposed action with its policy reasons and a guardrail preview, Approve/Reject, and the full tool-call trace and audit log.
4. Use **New request** to submit your own message as any customer.

To process every seeded ticket from the terminal:

```bash
for id in $(seq 1 10); do curl -s -X POST -H 'x-reviewer: you' localhost:3000/api/tickets/$id/run; echo; done
```

Shell examples in this README are bash (macOS, Linux, Git Bash or WSL on Windows). The `psql support -c "…"` lines are plain SQL: run the quoted query in any SQL client (pgAdmin, DBeaver), or add `-U postgres` if your server needs a user.

To test two reviewers, open the app in two browsers (or a normal and a private window), set different names, and approve the same action. One executes. The other gets a toast like "Already executed by Sara at 22:41", and both screens converge on the same state.

## Scripts

| Script                                      | What it does                                                                       |
| ------------------------------------------- | ---------------------------------------------------------------------------------- |
| `npm run dev` / `build` / `start` / `lint`  | Next.js                                                                            |
| `npm run format` / `format:check`           | Prettier: rewrite files / fail if any file is unformatted (for CI)                 |
| `npm test`                                  | Vitest against `DATABASE_URL` (isolated fixtures, cleaned up; never calls the LLM) |
| `npm run db:generate`                       | Generate a migration from `src/db/schema.ts`                                       |
| `npm run db:migrate`                        | Apply migrations                                                                   |
| `npm run db:seed`                           | Reset to seed data (idempotent)                                                    |
| `npm run race -- <BASE_URL> <actionId> [n]` | Fire `n` (default 2) concurrent approvals at any running instance                  |

## Tests

```bash
npm test
```

- `tests/policy.test.ts`: every branch of the policy and guardrails (pure, no DB).
- `tests/executor.test.ts`: executor guardrails via the real approval path: over-refund, already refunded, cancel shipped, wrong customer, not found, and executing a non-approved action.
- `tests/concurrency.test.ts`:
  - `Promise.all` of two refunds on one order → exactly one `refunds` row and one typed error.
  - Two approvals of one action → one success, one `ConflictError` carrying the winner's state, one execution.
  - Two run requests for one ticket → one run starts, one `ConflictError`. Two raw concurrent inserts of a `running` run are also refused by the database (partial unique index).
- `tests/integrity.test.ts`: every order's `refunded_cents` equals the sum of its `refunds` rows, seed data included.

## Race script

Find a pending action (e.g. after running seeded ticket 1, which proposes "Refund $89.00 on order #1043"):

```bash
psql support -c "select id, ticket_id, type, order_id, status from proposed_actions where status = 'pending'"
npm run race -- http://localhost:3000 <actionId>
# race-reviewer-1  HTTP 200  28ms  action executed by race-reviewer-1
# race-reviewer-2  HTTP 409  16ms  conflict: Action #4 was already executed by race-reviewer-1
psql support -c "select * from refunds"
```

The same test by hand with curl:

```bash
curl -s -X POST -H 'x-reviewer: Sara' localhost:3000/api/actions/<id>/approve & \
curl -s -X POST -H 'x-reviewer: Omar' localhost:3000/api/actions/<id>/approve & wait
```

## API

| Route                                         | Notes                                                                                    |
| --------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `GET /api/tickets?status=needs_review`        | Queue. `status` takes a comma list; omit it for all. Includes per-status counts.         |
| `POST /api/tickets` `{ customerId, message }` | Creates the ticket and runs the agent in `after()`                                       |
| `GET /api/tickets/:id`                        | Ticket, customer, live order, runs + tool calls, actions (with guardrail preview), audit |
| `POST /api/tickets/:id/run`                   | (Re)run the agent on a new or failed ticket. 409 if it is already running.               |
| `POST /api/tickets/:id/close` `{ note }`      | Close an escalation that has nothing to approve                                          |
| `POST /api/actions/:id/approve`               | `x-reviewer` header. 200 executed · 409 already decided · 422 blocked by a guardrail     |
| `POST /api/actions/:id/reject` `{ note }`     | `x-reviewer` header. 200 · 409                                                           |
| `GET /api/customers`                          |                                                                                          |

Errors always use the shape `{ error: { code, message, current? } }`. `current` is the record's state after a conflict.

## Where each guardrail lives

| Rule                                              | Code                                                                                                                                                                                                                                                     |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Refund ≤ paid − already refunded                  | `src/server/policy.ts` → `guardrailViolation`; re-checked on the locked row in `src/server/executor.ts` → `executeAction`; conditional `UPDATE … WHERE refunded_cents + x <= amount_paid_cents` in `applyRefund`; DB `CHECK orders_refunded_within_paid` |
| No refund on an already-refunded order            | `guardrailViolation`; DB `UNIQUE refunds.order_id`                                                                                                                                                                                                       |
| No cancelling a shipped/delivered/cancelled order | `guardrailViolation`; conditional `UPDATE … WHERE status IN ('pending','processing')` in `applyCancel`                                                                                                                                                   |
| Unknown order / another customer's order          | `guardrailViolation` (customer taken from the ticket); `get_order` scoped by `customer_id` in `src/server/agent/tools.ts`                                                                                                                                |
| Only approved actions execute                     | `executeAction` locks the action and requires `status = 'approved'`; only `approveAction` (`src/server/actions.ts`) sets it, via compare-and-set                                                                                                         |
| Auto-execute vs. needs approval                   | `src/server/policy.ts` → `evaluate`                                                                                                                                                                                                                      |
| Two approvals → one execution                     | `approveAction`: `UPDATE proposed_actions … WHERE status = 'pending'` in the same transaction as execution                                                                                                                                               |
| Two refunds → one refund                          | `executeAction`: `SELECT … FROM orders … FOR UPDATE`; `UNIQUE refunds.order_id` / `action_id`                                                                                                                                                            |
| Agent errors fail closed                          | `src/server/agent/run.ts` → `ticketOutcome`                                                                                                                                                                                                              |

## Deployment (Vercel + Supabase)

1. Create a Supabase project. Under **Connect**, copy two connection strings:
   - **Transaction pooler** (port 6543) → `DATABASE_URL`, used by the app. The DB client already uses `prepare: false`, which this pooler requires.
   - **Session pooler** (port 5432) → `MIGRATION_DATABASE_URL`, used only by `npm run db:migrate` (DDL is safest on a session connection).

   If the password contains special characters (`@ # / ? %`), URL-encode them.

2. In Vercel, import the GitHub repo and set `DATABASE_URL` (Transaction pooler URL), `MIGRATION_DATABASE_URL` (Session pooler URL), `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL`, and `AUTO_REFUND_LIMIT_CENTS`. Deploy.

   **Migrations run on every Vercel build** (`vercel.json`: `npm run db:migrate && npm run build`). Drizzle records applied migrations in `__drizzle_migrations`, so a build with no new migrations changes nothing. This includes preview deployments: give Preview environments their own database, or scope the two database variables to Production only, if previews must not touch production.

3. Seed once, after the first deploy has created the tables (from your machine; command-line values take priority over `.env.local`):
   ```bash
   DATABASE_URL='postgres://…pooler.supabase.com:6543/postgres' npm run db:seed
   ```
   The seed wipes all data; never run it again on a database you care about.
4. Check it with `npm run race -- https://<your-app>.vercel.app <actionId>`.

## Known limits (v1)

- No authentication. The reviewer name is self-declared, and the customer is picked from a dropdown.
- One refund per order (`UNIQUE refunds.order_id`).
- Refunds and replacements are ledger rows; no payment provider or warehouse is called.
- The agent runs in `after()`, which has no retries. A crashed run can be re-run from the UI once it is 2 minutes old.
