/**
 * Tools exposed to the model. Schemas are zod (validated on every call) and converted to JSON Schema
 * for the API. `customer_id` is never a parameter: it comes from the run context (the ticket).
 * Action tools only *propose*; `proposeAction` runs the policy and, if allowed, the executor.
 */
import type Anthropic from "@anthropic-ai/sdk";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { orders, type Order } from "@/db/schema";
import { formatCents } from "@/lib/money";
import { proposeAction, type ProposalOutcome, type RunContext } from "../actions";
import { recordAudit } from "../audit";

/** Mutable per-run state the loop reads when deciding the ticket's final status. */
export type RunState = { proposals: ProposalOutcome[]; escalation: string | null };

export type ToolResult = { output: unknown; isError: boolean };

type ToolSpec<S extends z.ZodObject> = {
  name: string;
  description: string;
  schema: S;
  run: (input: z.infer<S>, ctx: RunContext, state: RunState) => Promise<unknown>;
};

/** Binds a tool's handler to its schema: input is validated before the handler ever sees it. */
function defineTool<S extends z.ZodObject>(spec: ToolSpec<S>) {
  return {
    ...spec,
    async execute(rawInput: unknown, ctx: RunContext, state: RunState): Promise<ToolResult> {
      const parsed = spec.schema.safeParse(rawInput);
      if (!parsed.success) {
        return { output: { error: `Invalid input: ${z.prettifyError(parsed.error)}` }, isError: true };
      }
      return { output: await spec.run(parsed.data, ctx, state), isError: false };
    },
  };
}

const orderId = z.number().int().describe("The order number, e.g. 1043");
const reason = z.string().min(1).describe("Why this action fits the customer's request, for the human reviewer");

function describeOrder(o: Order) {
  return {
    order_id: o.id,
    status: o.status,
    items: o.items.map((i) => `${i.qty} × ${i.name} @ ${formatCents(i.unitPriceCents)}`),
    amount_paid_cents: o.amountPaidCents,
    refunded_cents: o.refundedCents,
    refundable_cents: o.amountPaidCents - o.refundedCents,
    amount_paid: formatCents(o.amountPaidCents),
    placed_at: o.createdAt.toISOString(),
  };
}

/** What the model sees after proposing an action. */
function proposalResult(p: ProposalOutcome) {
  const detail = p.reasons.join("; ");
  switch (p.outcome) {
    case "executed":
      return { result: "executed", action_id: p.actionId, detail };
    case "pending_approval":
      return { result: "pending_approval", action_id: p.actionId, detail: `A human reviewer must approve: ${detail}` };
    case "rejected":
      return { result: `rejected: ${detail}`, action_id: p.actionId };
  }
}

async function propose(ctx: RunContext, state: RunState, req: Parameters<typeof proposeAction>[1], why: string) {
  const outcome = await proposeAction(ctx, req, why);
  state.proposals.push(outcome);
  return proposalResult(outcome);
}

const tools = [
  defineTool({
    name: "list_my_orders",
    description: "List the customer's orders (newest first) with status and amounts.",
    schema: z.object({}),
    run: async (_input, ctx) => {
      const rows = await db.query.orders.findMany({
        where: eq(orders.customerId, ctx.customerId),
        orderBy: [desc(orders.createdAt), desc(orders.id)],
      });
      return { orders: rows.map(describeOrder) };
    },
  }),
  defineTool({
    name: "get_order",
    description: "Get one of the customer's orders by number. Returns not_found if it does not exist or is not theirs.",
    schema: z.object({ order_id: orderId }),
    run: async ({ order_id }, ctx) => {
      const order = await db.query.orders.findFirst({
        where: and(eq(orders.id, order_id), eq(orders.customerId, ctx.customerId)),
      });
      return order ? describeOrder(order) : { result: "not_found", order_id };
    },
  }),
  defineTool({
    name: "issue_refund",
    description:
      "Refund an order. amount_cents is in cents (e.g. $12.00 = 1200). Returns executed, pending_approval, or rejected with a reason.",
    schema: z.object({
      order_id: orderId,
      amount_cents: z.number().int().positive().describe("Refund amount in cents"),
      reason,
    }),
    run: (input, ctx, state) =>
      propose(ctx, state, { type: "refund", orderId: input.order_id, amountCents: input.amount_cents }, input.reason),
  }),
  defineTool({
    name: "cancel_order",
    description: "Cancel an order that has not shipped. Returns executed, pending_approval, or rejected with a reason.",
    schema: z.object({ order_id: orderId, reason }),
    run: (input, ctx, state) => propose(ctx, state, { type: "cancel", orderId: input.order_id }, input.reason),
  }),
  defineTool({
    name: "send_replacement",
    description: "Send a replacement for a damaged or defective order. Always needs human approval.",
    schema: z.object({ order_id: orderId, reason }),
    run: (input, ctx, state) => propose(ctx, state, { type: "replacement", orderId: input.order_id }, input.reason),
  }),
  defineTool({
    name: "escalate_to_human",
    description:
      "Hand the ticket to a human reviewer when the request is unclear, the order cannot be found, or no tool fits.",
    schema: z.object({
      reason: z.string().min(1).describe("Short reason shown in the review queue"),
      summary: z.string().min(1).describe("What the customer wants and what you found"),
    }),
    run: async (input, ctx, state) => {
      state.escalation = input.reason;
      await recordAudit(db, "agent", "escalated", "ticket", ctx.ticketId, input);
      return { result: "escalated" };
    },
  }),
];

export const TOOL_DEFINITIONS: Anthropic.Tool[] = tools.map((t) => {
  const inputSchema = z.toJSONSchema(t.schema);
  delete inputSchema.$schema; // the API takes a bare object schema
  return {
    name: t.name,
    description: t.description,
    input_schema: inputSchema as Anthropic.Tool.InputSchema,
  };
});

/** Run one tool call. Never throws for bad model input: the model gets the error back. */
export async function runTool(name: string, rawInput: unknown, ctx: RunContext, state: RunState): Promise<ToolResult> {
  const tool = tools.find((t) => t.name === name);
  if (!tool) return { output: { error: `Unknown tool: ${name}` }, isError: true };
  return tool.execute(rawInput, ctx, state);
}
