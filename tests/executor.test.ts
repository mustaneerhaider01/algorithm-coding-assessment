import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { db } from "@/db";
import { orders, proposedActions, refunds, replacements, tickets } from "@/db/schema";
import { approveAction, rejectAction } from "@/server/actions";
import { ConflictError, GuardrailError } from "@/server/errors";
import { executeAction } from "@/server/executor";
import {
  cleanup,
  createCustomer,
  createOrder,
  createPendingAction,
  createRefundedOrder,
  createTicket,
} from "./fixtures";

afterAll(cleanup);

async function setup(orderOpts: Parameters<typeof createOrder>[1] = {}) {
  const customer = await createCustomer();
  const order = await createOrder(customer.id, orderOpts);
  const { ticket, run } = await createTicket(customer.id);
  return { customer, order, ticket, run };
}

const reload = {
  order: (id: number) => db.query.orders.findFirst({ where: eq(orders.id, id) }),
  action: (id: number) => db.query.proposedActions.findFirst({ where: eq(proposedActions.id, id) }),
  ticket: (id: number) => db.query.tickets.findFirst({ where: eq(tickets.id, id) }),
  refunds: (orderId: number) => db.select().from(refunds).where(eq(refunds.orderId, orderId)),
};

/** Approve via the real path and assert the guardrail blocked it with nothing changed. */
async function expectBlocked(actionId: number, orderId: number, message: RegExp) {
  const before = await reload.order(orderId);
  const err = await approveAction(actionId, "Sara").catch((e) => e);
  expect(err).toBeInstanceOf(GuardrailError);
  expect(err.message).toMatch(message);

  const action = await reload.action(actionId);
  expect(action?.status).toBe("failed");
  expect(action?.failureReason).toMatch(message);
  expect(await reload.order(orderId)).toEqual(before);
  expect(await reload.refunds(orderId)).toHaveLength(0);
  return action!;
}

describe("executor guardrails (enforced even after a human approves)", () => {
  it("refuses to refund more than was paid", async () => {
    const { order, ticket, run } = await setup({ paid: 4000 });
    const action = await createPendingAction(ticket.id, run.id, "refund", order.id, 50_000);
    await expectBlocked(action.id, order.id, /exceeds the \$40\.00 refundable/);
    expect((await reload.ticket(ticket.id))?.status).toBe("failed");
  });

  it("refuses to refund an already refunded order", async () => {
    const customer = await createCustomer();
    const order = await createRefundedOrder(customer.id, 5600);
    const { ticket, run } = await createTicket(customer.id);
    const action = await createPendingAction(ticket.id, run.id, "refund", order.id, 100);

    const err = await approveAction(action.id, "Sara").catch((e) => e);
    expect(err).toBeInstanceOf(GuardrailError);
    expect(err.message).toMatch(/already fully refunded/);
    expect((await reload.action(action.id))?.status).toBe("failed");
    // Still exactly the original refund: nothing new was written.
    expect(await reload.refunds(order.id)).toMatchObject([{ amountCents: 5600 }]);
    expect((await reload.order(order.id))?.refundedCents).toBe(5600);
  });

  it("refuses to cancel a shipped order", async () => {
    const { order, ticket, run } = await setup({ status: "shipped" });
    const action = await createPendingAction(ticket.id, run.id, "cancel", order.id);
    await expectBlocked(action.id, order.id, /shipped and can no longer be cancelled/);
  });

  it("refuses to act on another customer's order", async () => {
    const owner = await createCustomer();
    const order = await createOrder(owner.id);
    const other = await createCustomer();
    const { ticket, run } = await createTicket(other.id);
    const action = await createPendingAction(ticket.id, run.id, "refund", order.id, 100);
    await expectBlocked(action.id, order.id, /not found for this customer/);
  });

  it("refuses to act on a nonexistent order", async () => {
    const { ticket, run } = await setup();
    const action = await createPendingAction(ticket.id, run.id, "refund", 999_999_999, 100);
    const err = await approveAction(action.id, "Sara").catch((e) => e);
    expect(err).toBeInstanceOf(GuardrailError);
    expect(err.message).toMatch(/not found for this customer/);
    expect((await reload.action(action.id))?.status).toBe("failed");
  });

  it("refuses to execute an action that is not approved in the DB", async () => {
    const { order, ticket, run } = await setup();
    const action = await createPendingAction(ticket.id, run.id, "refund", order.id, 100);
    const err = await db.transaction((tx) => executeAction(tx, action.id, "sneaky")).catch((e) => e);
    expect(err).toBeInstanceOf(ConflictError);
    expect(await reload.refunds(order.id)).toHaveLength(0);
  });
});

describe("executor happy paths", () => {
  it("refunds an approved action and resolves the ticket", async () => {
    const { order, ticket, run } = await setup({ paid: 8900 });
    const action = await createPendingAction(ticket.id, run.id, "refund", order.id, 8900);
    const executed = await approveAction(action.id, "Sara");

    expect(executed.status).toBe("executed");
    expect(executed.decidedBy).toBe("Sara");
    expect((await reload.order(order.id))?.refundedCents).toBe(8900);
    expect(await reload.refunds(order.id)).toMatchObject([{ amountCents: 8900, actionId: action.id }]);
    expect((await reload.ticket(ticket.id))?.status).toBe("resolved");
  });

  it("cancels an unshipped order", async () => {
    const { order, ticket, run } = await setup({ status: "processing" });
    const action = await createPendingAction(ticket.id, run.id, "cancel", order.id);
    await approveAction(action.id, "Sara");
    expect((await reload.order(order.id))?.status).toBe("cancelled");
  });

  it("records a replacement", async () => {
    const { order, ticket, run } = await setup();
    const action = await createPendingAction(ticket.id, run.id, "replacement", order.id);
    await approveAction(action.id, "Sara");
    expect(await db.select().from(replacements).where(eq(replacements.actionId, action.id))).toHaveLength(1);
  });

  it("rejecting changes nothing and a later approval conflicts", async () => {
    const { order, ticket, run } = await setup();
    const action = await createPendingAction(ticket.id, run.id, "refund", order.id, 8900);
    await rejectAction(action.id, "Omar", "Customer already got store credit");

    const err = await approveAction(action.id, "Sara").catch((e) => e);
    expect(err).toBeInstanceOf(ConflictError);
    expect(err.message).toBe(`Action #${action.id} was already rejected by Omar`);
    expect(await reload.refunds(order.id)).toHaveLength(0);
    expect((await reload.ticket(ticket.id))?.status).toBe("rejected");
  });
});
