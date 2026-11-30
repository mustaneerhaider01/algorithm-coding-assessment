import { relations, sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

export const orderStatus = pgEnum("order_status", ["pending", "processing", "shipped", "delivered", "cancelled"]);
export const ticketStatus = pgEnum("ticket_status", [
  "processing",
  "auto_resolved",
  "needs_review",
  "resolved",
  "rejected",
  "failed",
]);
export const runStatus = pgEnum("run_status", ["running", "completed", "errored"]);
export const actionType = pgEnum("action_type", ["refund", "cancel", "replacement"]);
export const actionStatus = pgEnum("action_status", ["pending", "approved", "rejected", "executed", "failed"]);

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

export const customers = pgTable("customers", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
});

export type OrderItem = { sku: string; name: string; qty: number; unitPriceCents: number };

export const orders = pgTable(
  "orders",
  {
    // Human-facing order numbers (e.g. 1043), assigned explicitly — not a sequence.
    id: integer("id").primaryKey(),
    customerId: integer("customer_id")
      .notNull()
      .references(() => customers.id),
    status: orderStatus("status").notNull(),
    items: jsonb("items").$type<OrderItem[]>().notNull(),
    amountPaidCents: integer("amount_paid_cents").notNull(),
    refundedCents: integer("refunded_cents").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("orders_refunded_within_paid", sql`${t.refundedCents} >= 0 AND ${t.refundedCents} <= ${t.amountPaidCents}`),
  ],
);

export const tickets = pgTable(
  "tickets",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    // The authenticated customer. Always taken from the ticket, never from the LLM.
    customerId: integer("customer_id")
      .notNull()
      .references(() => customers.id),
    message: text("message").notNull(),
    status: ticketStatus("status").notNull().default("processing"),
    escalationReason: text("escalation_reason"),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("tickets_status_idx").on(t.status)],
);

export const agentRuns = pgTable(
  "agent_runs",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    ticketId: integer("ticket_id")
      .notNull()
      .references(() => tickets.id),
    model: text("model").notNull(),
    status: runStatus("status").notNull().default("running"),
    finalSummary: text("final_summary"),
    stopReason: text("stop_reason"),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    error: text("error"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [
    // At most one live run per ticket, whichever code path inserts it.
    uniqueIndex("agent_runs_one_running_per_ticket")
      .on(t.ticketId)
      .where(sql`status = 'running'`),
  ],
);

export const toolCalls = pgTable("tool_calls", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  runId: integer("run_id")
    .notNull()
    .references(() => agentRuns.id),
  seq: integer("seq").notNull(),
  name: text("name").notNull(),
  input: jsonb("input").notNull(),
  output: jsonb("output").notNull(),
  isError: boolean("is_error").notNull().default(false),
  durationMs: integer("duration_ms").notNull(),
  createdAt: createdAt(),
});

export const proposedActions = pgTable(
  "proposed_actions",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    ticketId: integer("ticket_id")
      .notNull()
      .references(() => tickets.id),
    runId: integer("run_id")
      .notNull()
      .references(() => agentRuns.id),
    type: actionType("type").notNull(),
    // Deliberately no FK: attempts on hallucinated order ids are recorded (as failed) for traceability.
    orderId: integer("order_id").notNull(),
    params: jsonb("params").$type<{ amountCents?: number }>().notNull(),
    policyReasons: jsonb("policy_reasons").$type<string[]>().notNull(),
    agentReasoning: text("agent_reasoning").notNull(),
    status: actionStatus("status").notNull(),
    decidedBy: text("decided_by"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    decisionNote: text("decision_note"),
    failureReason: text("failure_reason"),
    createdAt: createdAt(),
  },
  (t) => [index("proposed_actions_ticket_idx").on(t.ticketId)],
);

export const refunds = pgTable(
  "refunds",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    // v1 simplification: at most one refund per order.
    orderId: integer("order_id")
      .notNull()
      .unique()
      .references(() => orders.id),
    // Idempotency: an action can produce at most one refund.
    actionId: integer("action_id")
      .notNull()
      .unique()
      .references(() => proposedActions.id),
    amountCents: integer("amount_cents").notNull(),
    createdAt: createdAt(),
  },
  (t) => [check("refunds_amount_positive", sql`${t.amountCents} > 0`)],
);

export const replacements = pgTable("replacements", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  orderId: integer("order_id")
    .notNull()
    .references(() => orders.id),
  actionId: integer("action_id")
    .notNull()
    .unique()
    .references(() => proposedActions.id),
  createdAt: createdAt(),
});

export const auditEvents = pgTable(
  "audit_events",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    actor: text("actor").notNull(),
    event: text("event").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: integer("entity_id").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [index("audit_events_entity_idx").on(t.entityType, t.entityId)],
);

export const agentRunsRelations = relations(agentRuns, ({ many }) => ({ toolCalls: many(toolCalls) }));
export const toolCallsRelations = relations(toolCalls, ({ one }) => ({
  run: one(agentRuns, { fields: [toolCalls.runId], references: [agentRuns.id] }),
}));

export type Customer = typeof customers.$inferSelect;
export type Order = typeof orders.$inferSelect;
export type Ticket = typeof tickets.$inferSelect;
export type AgentRun = typeof agentRuns.$inferSelect;
export type ToolCall = typeof toolCalls.$inferSelect;
export type ProposedAction = typeof proposedActions.$inferSelect;
export type AuditEvent = typeof auditEvents.$inferSelect;
export type ActionType = (typeof actionType.enumValues)[number];
export type OrderStatus = (typeof orderStatus.enumValues)[number];
export type TicketStatus = (typeof ticketStatus.enumValues)[number];
