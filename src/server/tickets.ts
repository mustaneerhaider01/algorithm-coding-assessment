import { and, asc, desc, eq, inArray, or, sql } from "drizzle-orm";
import { db, type Tx } from "@/db";
import {
  agentRuns,
  auditEvents,
  customers,
  orders,
  proposedActions,
  tickets,
  toolCalls,
  type TicketStatus,
} from "@/db/schema";
import { recordAudit } from "./audit";
import { getConfig } from "./config";
import { ConflictError, NotFoundError, PG_UNIQUE_VIOLATION, pgErrorCode } from "./errors";
import { guardrailViolation } from "./policy";

/**
 * The outer ticket's id for correlated subqueries below, always table-qualified. Interpolating
 * `${tickets.id}` is not safe here: in a single-table select Drizzle renders it as a bare "id", which
 * inside `FROM agent_runs r` silently resolves to agent_runs.id.
 */
const outerTicketId = sql.raw(`"tickets"."id"`);

/**
 * Whether the ticket has a live agent run. A `running` run older than 2 minutes is considered dead
 * (the route's maxDuration is 60s), so the ticket can be re-run. One definition for API and UI.
 */
const runActive = sql<boolean>`EXISTS (SELECT 1 FROM agent_runs r WHERE r.ticket_id = ${outerTicketId}
  AND r.status = 'running' AND r.started_at > now() - interval '2 minutes')`;

async function insertRun(tx: Tx, ticketId: number, requestedBy: string) {
  const [run] = await tx.insert(agentRuns).values({ ticketId, model: getConfig().model }).returning();
  await recordAudit(tx, requestedBy, "agent_run_started", "agent_run", run.id, { ticketId });
  return run.id;
}

/** Creates the ticket and its `running` agent run together. Returns the run to start. */
export async function createTicket(customerId: number, message: string, actor: string) {
  return db.transaction(async (tx) => {
    const customer = await tx.query.customers.findFirst({ where: eq(customers.id, customerId) });
    if (!customer) throw new NotFoundError(`Customer #${customerId} not found`);

    const [ticket] = await tx.insert(tickets).values({ customerId, message }).returning();
    await recordAudit(tx, actor, "ticket_created", "ticket", ticket.id, { customerId });
    const runId = await insertRun(tx, ticket.id, actor);
    return { ticket, runId };
  });
}

/**
 * (Re)starts the agent for a seeded (never run) or failed ticket. The ticket row lock serializes
 * concurrent clicks so the second caller gets a clear conflict; the partial unique index
 * `agent_runs_one_running_per_ticket` guarantees one live run even if a path skips the lock.
 */
export async function startRun(ticketId: number, actor: string) {
  try {
    return await claimRun(ticketId, actor);
  } catch (err) {
    if (pgErrorCode(err) === PG_UNIQUE_VIOLATION) {
      throw new ConflictError(`The agent is already running on ticket #${ticketId}`);
    }
    throw err;
  }
}

async function claimRun(ticketId: number, actor: string) {
  return db.transaction(async (tx) => {
    const [ticket] = await tx.select().from(tickets).where(eq(tickets.id, ticketId)).for("update");
    if (!ticket) throw new NotFoundError(`Ticket #${ticketId} not found`);
    if (ticket.status !== "processing" && ticket.status !== "failed") {
      throw new ConflictError(`Ticket #${ticketId} is ${ticket.status}; only new or failed tickets can be run`, ticket);
    }

    const [{ active }] = await tx.select({ active: runActive }).from(tickets).where(eq(tickets.id, ticketId));
    if (active) throw new ConflictError(`The agent is already running on ticket #${ticketId}`, ticket);

    await tx
      .update(agentRuns)
      .set({ status: "errored", error: "Abandoned (no result recorded)", finishedAt: new Date() })
      .where(and(eq(agentRuns.ticketId, ticketId), eq(agentRuns.status, "running")));
    await tx
      .update(tickets)
      .set({ status: "processing", escalationReason: null, updatedAt: new Date() })
      .where(eq(tickets.id, ticketId));
    return insertRun(tx, ticketId, actor);
  });
}

/** Closes an escalation that has nothing left to approve (e.g. the agent escalated without an action). */
export async function closeTicket(ticketId: number, reviewer: string, note: string) {
  return db.transaction(async (tx) => {
    const [closed] = await tx
      .update(tickets)
      .set({ status: "resolved", updatedAt: new Date() })
      .where(
        and(
          eq(tickets.id, ticketId),
          eq(tickets.status, "needs_review"),
          sql`NOT EXISTS (SELECT 1 FROM proposed_actions WHERE ticket_id = ${ticketId} AND status = 'pending')`,
        ),
      )
      .returning();
    if (!closed) {
      const current = await tx.query.tickets.findFirst({ where: eq(tickets.id, ticketId) });
      if (!current) throw new NotFoundError(`Ticket #${ticketId} not found`);
      const why =
        current.status === "needs_review" ? "it still has actions awaiting a decision" : `it is ${current.status}`;
      throw new ConflictError(`Ticket #${ticketId} cannot be closed: ${why}`, current);
    }
    await recordAudit(tx, reviewer, "ticket_closed", "ticket", ticketId, { note });
    return closed;
  });
}

/** The order a ticket is about: the latest proposed action's order, else the last order the agent looked up. */
const relevantOrderId = sql<number | null>`COALESCE(
  (SELECT pa.order_id FROM proposed_actions pa WHERE pa.ticket_id = ${outerTicketId} ORDER BY pa.id DESC LIMIT 1),
  (SELECT (tc.input->>'order_id')::int FROM tool_calls tc JOIN agent_runs r ON r.id = tc.run_id
    WHERE r.ticket_id = ${outerTicketId} AND tc.name = 'get_order' AND NOT tc.is_error ORDER BY tc.id DESC LIMIT 1)
)`;

export async function listTickets(statuses: TicketStatus[] | null) {
  const rows = await db
    .select({
      id: tickets.id,
      createdAt: tickets.createdAt,
      status: tickets.status,
      message: tickets.message,
      escalationReason: tickets.escalationReason,
      customerName: customers.name,
      orderId: relevantOrderId,
      runCount: sql<number>`(SELECT count(*)::int FROM agent_runs r WHERE r.ticket_id = ${outerTicketId})`,
      runActive,
    })
    .from(tickets)
    .innerJoin(customers, eq(customers.id, tickets.customerId))
    .where(statuses ? inArray(tickets.status, statuses) : undefined)
    .orderBy(desc(tickets.createdAt), desc(tickets.id))
    .limit(200);

  const counts = await db
    .select({ status: tickets.status, count: sql<number>`count(*)::int` })
    .from(tickets)
    .groupBy(tickets.status);

  return { tickets: rows, counts: Object.fromEntries(counts.map((c) => [c.status, c.count])) };
}

export async function getTicketDetail(ticketId: number) {
  const [ticket] = await db
    .select({ ticket: tickets, customer: customers, orderId: relevantOrderId, runActive })
    .from(tickets)
    .innerJoin(customers, eq(customers.id, tickets.customerId))
    .where(eq(tickets.id, ticketId));
  if (!ticket) throw new NotFoundError(`Ticket #${ticketId} not found`);

  const runs = await db.query.agentRuns.findMany({
    where: eq(agentRuns.ticketId, ticketId),
    orderBy: [asc(agentRuns.id)],
    with: { toolCalls: { orderBy: [asc(toolCalls.seq)] } },
  });
  const actions = await db.query.proposedActions.findMany({
    where: eq(proposedActions.ticketId, ticketId),
    orderBy: [asc(proposedActions.id)],
  });

  // Only show an order that belongs to this ticket's customer.
  const order = ticket.orderId
    ? ((await db.query.orders.findFirst({
        where: and(eq(orders.id, ticket.orderId), eq(orders.customerId, ticket.ticket.customerId)),
      })) ?? null)
    : null;

  // Guardrail preview for pending actions, computed against the *current* order state.
  const actionsWithPreview = await Promise.all(
    actions.map(async (a) => {
      if (a.status !== "pending") return { ...a, preview: null };
      const current = await db.query.orders.findFirst({ where: eq(orders.id, a.orderId) });
      const blocked = guardrailViolation(
        { type: a.type, orderId: a.orderId, amountCents: a.params.amountCents },
        current ?? null,
        ticket.ticket.customerId,
      );
      return { ...a, preview: blocked ? { ok: false, reason: blocked } : { ok: true, reason: null } };
    }),
  );

  const entity = (type: string, ids: number[]) =>
    ids.length ? and(eq(auditEvents.entityType, type), inArray(auditEvents.entityId, ids)) : undefined;
  const audit = await db
    .select()
    .from(auditEvents)
    .where(
      or(
        entity("ticket", [ticketId]),
        entity(
          "agent_run",
          runs.map((r) => r.id),
        ),
        entity(
          "proposed_action",
          actions.map((a) => a.id),
        ),
      ),
    )
    .orderBy(asc(auditEvents.createdAt), asc(auditEvents.id));

  return {
    ticket: ticket.ticket,
    customer: ticket.customer,
    orderId: ticket.orderId,
    runActive: ticket.runActive,
    order,
    runs,
    actions: actionsWithPreview,
    audit,
  };
}

export async function listCustomers() {
  return db.select().from(customers).orderBy(asc(customers.id));
}
