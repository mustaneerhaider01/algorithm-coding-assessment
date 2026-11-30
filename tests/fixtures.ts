/**
 * Test fixtures live alongside seed data in the DATABASE_URL database, using their own customer and
 * order ids (900000+), and are deleted afterwards — tests never truncate seeded data.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { approveAction } from "@/server/actions";
import {
  agentRuns,
  auditEvents,
  customers,
  orders,
  proposedActions,
  refunds,
  replacements,
  tickets,
  type ActionType,
  type OrderStatus,
} from "@/db/schema";

const created = { customers: [] as number[], orders: [] as number[], tickets: [] as number[] };

export async function createCustomer() {
  const [c] = await db
    .insert(customers)
    .values({ name: "Test Customer", email: `test-${crypto.randomUUID()}@example.test` })
    .returning();
  created.customers.push(c.id);
  return c;
}

export async function createOrder(customerId: number, opts: { status?: OrderStatus; paid?: number } = {}) {
  const [{ next }] = await db.execute<{ next: number }>(
    sql`SELECT GREATEST(COALESCE(MAX(id), 0), 900000) + 1 AS next FROM orders`,
  );
  const [o] = await db
    .insert(orders)
    .values({
      id: Number(next),
      customerId,
      status: opts.status ?? "delivered",
      items: [{ sku: "T-1", name: "Test item", qty: 1, unitPriceCents: opts.paid ?? 8900 }],
      amountPaidCents: opts.paid ?? 8900,
    })
    .returning();
  created.orders.push(o.id);
  return o;
}

/**
 * An order refunded in full through the real path (pending action → approveAction → executor), so
 * fixtures never break the refunded_cents = SUM(refunds) invariant.
 */
export async function createRefundedOrder(customerId: number, paid: number) {
  const order = await createOrder(customerId, { paid });
  const { ticket, run } = await createTicket(customerId);
  const action = await createPendingAction(ticket.id, run.id, "refund", order.id, paid);
  await approveAction(action.id, "fixture");
  return order;
}

/** A ticket as the agent would leave it (needs_review, one completed run), or a fresh one to run. */
export async function createTicket(customerId: number, status: "needs_review" | "processing" = "needs_review") {
  const [t] = await db.insert(tickets).values({ customerId, message: "test ticket", status }).returning();
  created.tickets.push(t.id);
  const [run] = await db.insert(agentRuns).values({ ticketId: t.id, model: "test", status: "completed" }).returning();
  return { ticket: t, run };
}

export async function createPendingAction(
  ticketId: number,
  runId: number,
  type: ActionType,
  orderId: number,
  amountCents?: number,
) {
  const [a] = await db
    .insert(proposedActions)
    .values({
      ticketId,
      runId,
      type,
      orderId,
      params: amountCents === undefined ? {} : { amountCents },
      policyReasons: ["test"],
      agentReasoning: "test",
      status: "pending",
    })
    .returning();
  return a;
}

export async function cleanup() {
  const ticketIds = created.tickets;
  if (ticketIds.length) {
    const actionIds = (
      await db
        .select({ id: proposedActions.id })
        .from(proposedActions)
        .where(inArray(proposedActions.ticketId, ticketIds))
    ).map((a) => a.id);
    if (actionIds.length) {
      await db.delete(refunds).where(inArray(refunds.actionId, actionIds));
      await db.delete(replacements).where(inArray(replacements.actionId, actionIds));
      await db
        .delete(auditEvents)
        .where(and(eq(auditEvents.entityType, "proposed_action"), inArray(auditEvents.entityId, actionIds)));
      await db.delete(proposedActions).where(inArray(proposedActions.id, actionIds));
    }
    await db
      .delete(auditEvents)
      .where(and(eq(auditEvents.entityType, "ticket"), inArray(auditEvents.entityId, ticketIds)));
    const runIds = (
      await db.select({ id: agentRuns.id }).from(agentRuns).where(inArray(agentRuns.ticketId, ticketIds))
    ).map((r) => r.id);
    if (runIds.length) {
      await db
        .delete(auditEvents)
        .where(and(eq(auditEvents.entityType, "agent_run"), inArray(auditEvents.entityId, runIds)));
    }
    await db.delete(agentRuns).where(inArray(agentRuns.ticketId, ticketIds));
    await db.delete(tickets).where(inArray(tickets.id, ticketIds));
  }
  if (created.orders.length) await db.delete(orders).where(inArray(orders.id, created.orders));
  for (const id of created.customers) await db.delete(customers).where(eq(customers.id, id));
  created.customers = [];
  created.orders = [];
  created.tickets = [];
}
