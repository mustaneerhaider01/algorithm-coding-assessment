import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db";
import { tickets } from "@/db/schema";
import { approveAction, proposeAction } from "@/server/actions";
import { finishRun, firstSentence, type LoopResult } from "@/server/agent/run";
import { cleanup, createCustomer, createOrder, createTicket } from "./fixtures";

afterAll(cleanup);

const cleanFinish: LoopResult = {
  finalText: "Proposed a refund for review.",
  stopReason: "end_turn",
  failure: null,
  errored: false,
  inputTokens: 0,
  outputTokens: 0,
};

/** A run that has proposed a refund needing approval, with the agent loop still "running". */
async function proposedButStillRunning() {
  const customer = await createCustomer();
  const order = await createOrder(customer.id, { paid: 8900 });
  const { ticket, run } = await createTicket(customer.id, "processing");
  const ctx = { ticketId: ticket.id, runId: run.id, customerId: customer.id, customerMessage: "Refund my order" };
  const outcome = await proposeAction(ctx, { type: "refund", orderId: order.id, amountCents: 8900 }, "test");
  expect(outcome.outcome).toBe("pending_approval");
  return { ctx, ticketId: ticket.id, state: { proposals: [outcome], escalation: null }, actionId: outcome.actionId };
}

const ticketStatus = async (id: number) => (await db.query.tickets.findFirst({ where: eq(tickets.id, id) }))?.status;

describe("approval while the agent is still finishing", () => {
  const previous = process.env.AUTO_REFUND_LIMIT_CENTS;
  beforeEach(() => void (process.env.AUTO_REFUND_LIMIT_CENTS = "2500"));
  afterEach(() => void (process.env.AUTO_REFUND_LIMIT_CENTS = previous));

  it("a reviewer approves before the run finishes: the ticket ends resolved, not stuck in review", async () => {
    const { ctx, ticketId, state, actionId } = await proposedButStillRunning();

    await approveAction(actionId, "Alice"); // ticket is still `processing`, so this cannot settle it
    expect(await ticketStatus(ticketId)).toBe("processing");

    await finishRun(ctx, state, cleanFinish);
    expect(await ticketStatus(ticketId)).toBe("resolved");
  });

  it("approval and run completion at the same moment: resolved either way", async () => {
    const { ctx, ticketId, state, actionId } = await proposedButStillRunning();

    await Promise.all([approveAction(actionId, "Alice"), finishRun(ctx, state, cleanFinish)]);
    expect(await ticketStatus(ticketId)).toBe("resolved");
  });

  it("no decision yet: the ticket waits for review", async () => {
    const { ctx, ticketId, state } = await proposedButStillRunning();
    await finishRun(ctx, state, cleanFinish);
    expect(await ticketStatus(ticketId)).toBe("needs_review");
  });
});

describe("firstSentence (agent's note in the escalation reason)", () => {
  it("strips markdown but keeps field names intact", () => {
    expect(
      firstSentence("**Note:** This order has already been fully refunded (refundable_cents: 0). More text."),
    ).toBe("Note: This order has already been fully refunded (refundable_cents: 0).");
  });
});
