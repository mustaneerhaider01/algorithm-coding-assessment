/**
 * Proposed-action lifecycle: propose (agent) → approve / reject (human or auto-policy) → execute.
 * Every execution, automatic or human, goes through `approveAction`, which claims the action with a
 * compare-and-set and executes it in the same transaction.
 */
import { and, eq, sql } from "drizzle-orm";
import { db, type Tx } from "@/db";
import { orders, proposedActions, tickets, type ProposedAction, type TicketStatus } from "@/db/schema";
import { recordAudit } from "./audit";
import { getConfig } from "./config";
import { ConflictError, GuardrailError, NotFoundError, toAppError } from "./errors";
import { executeAction } from "./executor";
import { amountsMentionedCents, evaluate, type ActionRequest } from "./policy";

/** decided_by value when the policy (not a human) approves an action. */
export const AUTO_APPROVER = "auto-policy";

/** Per-run facts taken from the ticket row; nothing here comes from the model. */
export type RunContext = { ticketId: number; runId: number; customerId: number; customerMessage: string };

export type ProposalOutcome =
  | { outcome: "executed"; actionId: number; reasons: string[] }
  | { outcome: "pending_approval"; actionId: number; reasons: string[] }
  | { outcome: "rejected"; actionId: number; reasons: string[] };

/** Called by the agent's action tools. The model only ever gets to *propose*. */
export async function proposeAction(
  ctx: RunContext,
  req: ActionRequest,
  agentReasoning: string,
): Promise<ProposalOutcome> {
  const order = await db.query.orders.findFirst({ where: eq(orders.id, req.orderId) });
  const { decision, reasons } = evaluate(
    req,
    order ?? null,
    ctx.customerId,
    getConfig().autoRefundLimitCents,
    amountsMentionedCents(ctx.customerMessage),
  );
  const rejected = decision === "reject";

  const action = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(proposedActions)
      .values({
        ticketId: ctx.ticketId,
        runId: ctx.runId,
        type: req.type,
        orderId: req.orderId,
        params: req.type === "refund" ? { amountCents: req.amountCents } : {},
        policyReasons: reasons,
        agentReasoning,
        // Blocked attempts are recorded too, so every attempt is reconstructable.
        status: rejected ? "failed" : "pending",
        failureReason: rejected ? reasons.join("; ") : null,
        decidedBy: rejected ? AUTO_APPROVER : null,
        decidedAt: rejected ? new Date() : null,
      })
      .returning();
    await recordAudit(tx, "agent", rejected ? "action_blocked" : "action_proposed", "proposed_action", row.id, {
      ticketId: ctx.ticketId,
      decision,
      reasons,
    });
    return row;
  });

  if (decision === "reject") return { outcome: "rejected", actionId: action.id, reasons };
  if (decision === "require_approval") return { outcome: "pending_approval", actionId: action.id, reasons };

  try {
    await approveAction(action.id, AUTO_APPROVER);
    return { outcome: "executed", actionId: action.id, reasons };
  } catch (err) {
    if (err instanceof GuardrailError || err instanceof ConflictError) {
      return { outcome: "rejected", actionId: action.id, reasons: [err.message] };
    }
    throw err;
  }
}

/**
 * Approve and execute exactly once.
 * - Two concurrent approvers: the CAS `WHERE status = 'pending'` lets one through; the other blocks on
 *   the row lock, then matches 0 rows and gets a ConflictError carrying the current state.
 * - Guardrail fails on current state: the transaction rolls back, then the action is marked failed.
 */
export async function approveAction(actionId: number, approver: string): Promise<ProposedAction> {
  try {
    return await db.transaction(async (tx) => {
      const [claimed] = await tx
        .update(proposedActions)
        .set({ status: "approved", decidedBy: approver, decidedAt: new Date() })
        .where(and(eq(proposedActions.id, actionId), eq(proposedActions.status, "pending")))
        .returning();
      if (!claimed) throw await alreadyDecided(tx, actionId);

      await recordAudit(tx, approver, "action_approved", "proposed_action", actionId, {});
      const executed = await executeAction(tx, actionId, approver);
      await settleTicket(tx, executed.ticketId, "resolved", approver);
      return executed;
    });
  } catch (err) {
    if (err instanceof GuardrailError) {
      const failed = await markFailed(actionId, approver, err.message);
      throw new GuardrailError(err.message, failed);
    }
    throw toAppError(err);
  }
}

export async function rejectAction(actionId: number, reviewer: string, note: string): Promise<ProposedAction> {
  return db.transaction(async (tx) => {
    const [rejected] = await tx
      .update(proposedActions)
      .set({ status: "rejected", decidedBy: reviewer, decidedAt: new Date(), decisionNote: note })
      .where(and(eq(proposedActions.id, actionId), eq(proposedActions.status, "pending")))
      .returning();
    if (!rejected) throw await alreadyDecided(tx, actionId);

    await recordAudit(tx, reviewer, "action_rejected", "proposed_action", actionId, { note });
    await settleTicket(tx, rejected.ticketId, "rejected", reviewer);
    return rejected;
  });
}

async function markFailed(actionId: number, actor: string, reason: string): Promise<ProposedAction | undefined> {
  return db.transaction(async (tx) => {
    const [failed] = await tx
      .update(proposedActions)
      .set({ status: "failed", failureReason: reason, decidedBy: actor, decidedAt: new Date() })
      .where(and(eq(proposedActions.id, actionId), eq(proposedActions.status, "pending")))
      .returning();
    if (!failed) return undefined;
    await recordAudit(tx, actor, "action_failed", "proposed_action", actionId, { reason });
    await settleTicket(tx, failed.ticketId, "failed", actor);
    return failed;
  });
}

async function alreadyDecided(tx: Tx, actionId: number) {
  const current = await tx.query.proposedActions.findFirst({ where: eq(proposedActions.id, actionId) });
  if (!current) return new NotFoundError(`Action #${actionId} not found`);
  const by = current.decidedBy ? ` by ${current.decidedBy}` : "";
  return new ConflictError(`Action #${actionId} was already ${current.status}${by}`, current);
}

/**
 * Close a ticket under review once it has no pending actions left. Tickets still `processing`
 * (agent running) are left alone; the agent loop sets their final status.
 */
async function settleTicket(tx: Tx, ticketId: number, status: TicketStatus, actor: string) {
  const [settled] = await tx
    .update(tickets)
    .set({
      status: sql`CASE WHEN EXISTS (
        SELECT 1 FROM proposed_actions WHERE ticket_id = ${ticketId} AND status = 'executed'
      ) THEN 'resolved'::ticket_status ELSE ${status}::ticket_status END`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(tickets.id, ticketId),
        eq(tickets.status, "needs_review"),
        sql`NOT EXISTS (SELECT 1 FROM proposed_actions WHERE ticket_id = ${ticketId} AND status = 'pending')`,
      ),
    )
    .returning({ status: tickets.status });
  if (settled) await recordAudit(tx, actor, "ticket_settled", "ticket", ticketId, { status: settled.status });
}
