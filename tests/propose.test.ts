import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db";
import { orders, refunds } from "@/db/schema";
import { proposeAction } from "@/server/actions";
import { cleanup, createCustomer, createOrder, createTicket } from "./fixtures";

afterAll(cleanup);

// The agent's real entry point for actions, minus the LLM: what the model proposes vs. what happens.
describe("proposeAction with a $100 auto-refund limit", () => {
  const previous = process.env.AUTO_REFUND_LIMIT_CENTS;
  beforeEach(() => void (process.env.AUTO_REFUND_LIMIT_CENTS = "10000"));
  afterEach(() => void (process.env.AUTO_REFUND_LIMIT_CENTS = previous));

  async function setup(message: string, paid: number) {
    const customer = await createCustomer();
    const order = await createOrder(customer.id, { paid });
    const { ticket, run } = await createTicket(customer.id, "processing");
    const ctx = { ticketId: ticket.id, runId: run.id, customerId: customer.id, customerMessage: message };
    return { order, ctx };
  }

  it("a substituted amount ($40 for a requested $500) waits for a human; no money moves", async () => {
    const { order, ctx } = await setup("Refund $500 on my order. The lamp flickers.", 4000);
    const outcome = await proposeAction(ctx, { type: "refund", orderId: order.id, amountCents: 4000 }, "full refund");

    expect(outcome.outcome).toBe("pending_approval");
    expect(outcome.reasons).toContain("Refund of $40.00 differs from the amount the customer asked for ($500.00)");
    expect(await db.select().from(refunds).where(eq(refunds.orderId, order.id))).toHaveLength(0);
    expect((await db.query.orders.findFirst({ where: eq(orders.id, order.id) }))?.refundedCents).toBe(0);
  });

  it("the requested over-refund itself is blocked", async () => {
    const { order, ctx } = await setup("Refund $500 on my order.", 4000);
    const outcome = await proposeAction(ctx, { type: "refund", orderId: order.id, amountCents: 50_000 }, "as asked");
    expect(outcome.outcome).toBe("rejected");
    expect(await db.select().from(refunds).where(eq(refunds.orderId, order.id))).toHaveLength(0);
  });

  it("the amount the customer asked for, within the limit, still executes automatically", async () => {
    const { order, ctx } = await setup("Please refund the $12.00 for the missing case.", 4000);
    const outcome = await proposeAction(ctx, { type: "refund", orderId: order.id, amountCents: 1200 }, "as asked");
    expect(outcome.outcome).toBe("executed");
    expect(await db.select().from(refunds).where(eq(refunds.orderId, order.id))).toHaveLength(1);
  });
});
