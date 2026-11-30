import { and, eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { db } from "@/db";
import { agentRuns, auditEvents, orders, proposedActions, refunds } from "@/db/schema";
import { approveAction } from "@/server/actions";
import { AppError, ConflictError, PG_UNIQUE_VIOLATION, pgErrorCode } from "@/server/errors";
import { executeAction } from "@/server/executor";
import { startRun } from "@/server/tickets";
import { cleanup, createCustomer, createOrder, createPendingAction, createTicket } from "./fixtures";

afterAll(cleanup);

function split<T>(results: PromiseSettledResult<T>[]) {
  return {
    ok: results.filter((r): r is PromiseFulfilledResult<T> => r.status === "fulfilled"),
    failed: results.filter((r): r is PromiseRejectedResult => r.status === "rejected"),
  };
}

describe("concurrency is enforced by the database", () => {
  it("two simultaneous refunds on one order: exactly one refund row, one typed error", async () => {
    const customer = await createCustomer();
    const order = await createOrder(customer.id, { paid: 8900 });
    const { ticket, run } = await createTicket(customer.id);
    // Two separate approved refund actions for the same order (e.g. from two tickets).
    const a1 = await createPendingAction(ticket.id, run.id, "refund", order.id, 8900);
    const a2 = await createPendingAction(ticket.id, run.id, "refund", order.id, 8900);
    await db
      .update(proposedActions)
      .set({ status: "approved", decidedBy: "test" })
      .where(eq(proposedActions.ticketId, ticket.id));

    const results = await Promise.allSettled(
      [a1, a2].map((a) => db.transaction((tx) => executeAction(tx, a.id, "test"))),
    );

    const { ok, failed } = split(results);
    expect(ok).toHaveLength(1);
    expect(failed).toHaveLength(1);
    expect(failed[0].reason).toBeInstanceOf(AppError); // typed GuardrailError/ConflictError, never a raw DB error
    expect(await db.select().from(refunds).where(eq(refunds.orderId, order.id))).toHaveLength(1);
    expect((await db.query.orders.findFirst({ where: eq(orders.id, order.id) }))?.refundedCents).toBe(8900);
  });

  it("two reviewers approve the same action: one success, one conflict, one execution", async () => {
    const customer = await createCustomer();
    const order = await createOrder(customer.id, { paid: 8900 });
    const { ticket, run } = await createTicket(customer.id);
    const action = await createPendingAction(ticket.id, run.id, "refund", order.id, 8900);

    const results = await Promise.allSettled([approveAction(action.id, "Sara"), approveAction(action.id, "Omar")]);

    const { ok, failed } = split(results);
    expect(ok).toHaveLength(1);
    expect(failed).toHaveLength(1);

    const conflict = failed[0].reason;
    expect(conflict).toBeInstanceOf(ConflictError);
    // The loser gets the winner's committed state, not a stale one.
    expect(conflict.current).toMatchObject({ status: "executed", decidedBy: ok[0].value.decidedBy });

    expect(await db.select().from(refunds).where(eq(refunds.actionId, action.id))).toHaveLength(1);
    const executions = await db
      .select()
      .from(auditEvents)
      .where(and(eq(auditEvents.entityId, action.id), eq(auditEvents.event, "action_executed")));
    expect(executions).toHaveLength(1);
  });

  it("two simultaneous run requests for one ticket: one run starts, one conflict", async () => {
    const customer = await createCustomer();
    const { ticket } = await createTicket(customer.id, "processing");

    const results = await Promise.allSettled([startRun(ticket.id, "Sara"), startRun(ticket.id, "Omar")]);

    const { ok, failed } = split(results);
    expect(ok).toHaveLength(1);
    expect(failed).toHaveLength(1);
    expect(failed[0].reason).toBeInstanceOf(ConflictError);
    expect(await runningRuns(ticket.id)).toHaveLength(1);
  });

  it("the database itself allows only one running run per ticket, even without startRun's lock", async () => {
    const customer = await createCustomer();
    const { ticket } = await createTicket(customer.id, "processing");

    const insertRunning = () => db.insert(agentRuns).values({ ticketId: ticket.id, model: "test", status: "running" });
    const results = await Promise.allSettled([insertRunning(), insertRunning()]);

    const { ok, failed } = split(results);
    expect(ok).toHaveLength(1);
    expect(failed).toHaveLength(1);
    expect(pgErrorCode(failed[0].reason)).toBe(PG_UNIQUE_VIOLATION); // agent_runs_one_running_per_ticket
    expect(await runningRuns(ticket.id)).toHaveLength(1);
  });
});

const runningRuns = (ticketId: number) =>
  db
    .select()
    .from(agentRuns)
    .where(and(eq(agentRuns.ticketId, ticketId), eq(agentRuns.status, "running")));
