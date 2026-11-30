/**
 * The policy: a pure function deciding what may happen to a proposed action.
 * No I/O. The executor re-runs `guardrailViolation` on the row-locked order, so
 * hard rules hold even after a human approves a stale proposal.
 */
import type { ActionType, OrderStatus } from "@/db/schema";
import { formatCents } from "@/lib/money";

export type OrderSnapshot = {
  id: number;
  customerId: number;
  status: OrderStatus;
  amountPaidCents: number;
  refundedCents: number;
};

export type ActionRequest = {
  type: ActionType;
  orderId: number;
  /** Required for refunds, ignored otherwise. */
  amountCents?: number;
};

export type PolicyDecision = {
  decision: "auto_execute" | "require_approval" | "reject";
  reasons: string[];
};

const CANCELLABLE: readonly OrderStatus[] = ["pending", "processing"];

/**
 * Hard guardrails. Returns why the action is forbidden, or null if it is allowed.
 * A missing order and another customer's order produce the same message (no existence leak).
 */
export function guardrailViolation(req: ActionRequest, order: OrderSnapshot | null, customerId: number): string | null {
  if (!order || order.customerId !== customerId) {
    return `Order #${req.orderId} not found for this customer`;
  }

  switch (req.type) {
    case "refund": {
      const amount = req.amountCents;
      if (amount === undefined || !Number.isInteger(amount) || amount <= 0) {
        return "Refund amount must be a positive whole number of cents";
      }
      if (order.refundedCents >= order.amountPaidCents) {
        return `Order #${order.id} is already fully refunded`;
      }
      if (order.refundedCents > 0) {
        return `Order #${order.id} already has a refund (one refund per order)`;
      }
      const refundable = order.amountPaidCents - order.refundedCents;
      if (amount > refundable) {
        return `Refund of ${formatCents(amount)} exceeds the ${formatCents(refundable)} refundable on order #${order.id}`;
      }
      return null;
    }
    case "cancel":
      if (!CANCELLABLE.includes(order.status)) {
        return `Order #${order.id} is ${order.status} and can no longer be cancelled`;
      }
      return null;
    case "replacement":
      return null;
  }
}

/**
 * Dollar amounts the customer wrote ("$12", "$12.50", "$1,200"), in cents. Parsed from the ticket
 * text in the DB, never from the model. Used only to escalate, so a missed format can never allow
 * anything; it just falls back to the other rules.
 */
export function amountsMentionedCents(message: string): number[] {
  return [...message.matchAll(/\$\s?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?/g)].map(
    ([, whole, cents = "0"]) => Number(whole.replaceAll(",", "")) * 100 + Number(cents.padEnd(2, "0")),
  );
}

/**
 * Decide whether an allowed action may run autonomously or needs a human.
 * `customerAmountsCents` are the amounts the customer asked for (see amountsMentionedCents).
 */
export function evaluate(
  req: ActionRequest,
  order: OrderSnapshot | null,
  customerId: number,
  autoRefundLimitCents: number,
  customerAmountsCents: number[] = [],
): PolicyDecision {
  const violation = guardrailViolation(req, order, customerId);
  if (violation || !order) {
    return { decision: "reject", reasons: [violation ?? "Order not found"] };
  }

  switch (req.type) {
    case "cancel":
      return {
        decision: "auto_execute",
        reasons: [`Order #${order.id} is ${order.status} (not shipped), so cancellation is safe`],
      };
    case "replacement":
      return { decision: "require_approval", reasons: ["Replacements always require human approval"] };
    case "refund": {
      const amount = req.amountCents!; // validated by guardrailViolation
      const reasons: string[] = [];
      if (amount > autoRefundLimitCents) {
        reasons.push(
          `Refund of ${formatCents(amount)} exceeds the ${formatCents(autoRefundLimitCents)} auto-approval limit`,
        );
      }
      if (order.status !== "delivered") {
        reasons.push(`Order #${order.id} is ${order.status}, not delivered`);
      }
      // The model may not substitute its own amount for the customer's and have it auto-executed.
      if (customerAmountsCents.length > 0 && !customerAmountsCents.includes(amount)) {
        const asked = customerAmountsCents.map(formatCents).join(" / ");
        reasons.push(`Refund of ${formatCents(amount)} differs from the amount the customer asked for (${asked})`);
      }
      if (reasons.length > 0) return { decision: "require_approval", reasons };
      return {
        decision: "auto_execute",
        reasons: [
          `Refund within the ${formatCents(autoRefundLimitCents)} limit on a delivered order with no prior refund`,
        ],
      };
    }
  }
}
