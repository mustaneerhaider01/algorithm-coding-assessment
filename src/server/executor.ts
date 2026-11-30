/**
 * The executor: the ONLY code that mutates money or order state.
 *
 * It runs inside a caller-provided transaction and refuses to act unless:
 *   1. the proposed_actions row is `approved` (locked FOR UPDATE)  → approval is a DB fact, not a prompt
 *   2. the order row, locked FOR UPDATE, passes `guardrailViolation` → hard rules on current state
 *   3. the conditional UPDATE matches                              → belt and braces under the lock
 *   4. the DB CHECK / UNIQUE constraints accept the write           → last line of defense
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import type { Tx } from "@/db";
import { orders, proposedActions, refunds, replacements, tickets, type ProposedAction } from "@/db/schema";
import { recordAudit } from "./audit";
import { ConflictError, GuardrailError, NotFoundError } from "./errors";
import { guardrailViolation } from "./policy";

export async function executeAction(tx: Tx, actionId: number, actor: string): Promise<ProposedAction> {
  const [action] = await tx.select().from(proposedActions).where(eq(proposedActions.id, actionId)).for("update");
  if (!action) throw new NotFoundError(`Action #${actionId} not found`);
  if (action.status !== "approved") {
    throw new ConflictError(`Action #${actionId} is ${action.status}, not approved`, action);
  }

  // The customer comes from the ticket, never from the model or the caller.
  const [ticket] = await tx
    .select({ customerId: tickets.customerId })
    .from(tickets)
    .where(eq(tickets.id, action.ticketId));
  const [order] = await tx.select().from(orders).where(eq(orders.id, action.orderId)).for("update");

  const amountCents = action.params.amountCents;
  const violation = guardrailViolation(
    { type: action.type, orderId: action.orderId, amountCents },
    order ?? null,
    ticket.customerId,
  );
  if (violation) throw new GuardrailError(violation, order);

  switch (action.type) {
    case "refund":
      await applyRefund(tx, action.orderId, action.id, amountCents!);
      break;
    case "cancel":
      await applyCancel(tx, action.orderId);
      break;
    case "replacement":
      await tx.insert(replacements).values({ orderId: action.orderId, actionId: action.id });
      break;
  }

  const [executed] = await tx
    .update(proposedActions)
    .set({ status: "executed" })
    .where(and(eq(proposedActions.id, action.id), eq(proposedActions.status, "approved")))
    .returning();
  await recordAudit(tx, actor, "action_executed", "proposed_action", action.id, {
    type: action.type,
    orderId: action.orderId,
    params: action.params,
  });
  return executed;
}

async function applyRefund(tx: Tx, orderId: number, actionId: number, amountCents: number) {
  const updated = await tx
    .update(orders)
    .set({ refundedCents: sql`${orders.refundedCents} + ${amountCents}`, updatedAt: new Date() })
    .where(and(eq(orders.id, orderId), sql`${orders.refundedCents} + ${amountCents} <= ${orders.amountPaidCents}`))
    .returning({ id: orders.id });
  if (updated.length === 0) throw new ConflictError(`Refund would exceed the amount paid on order #${orderId}`);

  // UNIQUE(order_id), UNIQUE(action_id) and CHECK(amount > 0) back this up.
  await tx.insert(refunds).values({ orderId, actionId, amountCents });
}

async function applyCancel(tx: Tx, orderId: number) {
  const updated = await tx
    .update(orders)
    .set({ status: "cancelled", updatedAt: new Date() })
    .where(and(eq(orders.id, orderId), inArray(orders.status, ["pending", "processing"])))
    .returning({ id: orders.id });
  if (updated.length === 0) throw new ConflictError(`Order #${orderId} can no longer be cancelled`);
}
