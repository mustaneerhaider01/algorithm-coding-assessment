import { describe, expect, it } from "vitest";
import { amountsMentionedCents, evaluate, guardrailViolation, type OrderSnapshot } from "@/server/policy";

const LIMIT = 2500;
const CUSTOMER = 1;
const order = (over: Partial<OrderSnapshot> = {}): OrderSnapshot => ({
  id: 1043,
  customerId: CUSTOMER,
  status: "delivered",
  amountPaidCents: 8900,
  refundedCents: 0,
  ...over,
});

describe("guardrailViolation", () => {
  it("rejects a missing order and another customer's order with the same message", () => {
    const missing = guardrailViolation({ type: "refund", orderId: 1043, amountCents: 100 }, null, CUSTOMER);
    const foreign = guardrailViolation(
      { type: "refund", orderId: 1043, amountCents: 100 },
      order({ customerId: 2 }),
      CUSTOMER,
    );
    expect(missing).toBe("Order #1043 not found for this customer");
    expect(foreign).toBe(missing);
  });

  it.each([undefined, 0, -100, 12.5])("rejects invalid refund amount %s", (amountCents) => {
    expect(guardrailViolation({ type: "refund", orderId: 1043, amountCents }, order(), CUSTOMER)).toMatch(
      /positive whole number/,
    );
  });

  it("rejects refunding a fully refunded order", () => {
    expect(
      guardrailViolation({ type: "refund", orderId: 1043, amountCents: 100 }, order({ refundedCents: 8900 }), CUSTOMER),
    ).toMatch(/already fully refunded/);
  });

  it("rejects a second refund on a partially refunded order", () => {
    expect(
      guardrailViolation({ type: "refund", orderId: 1043, amountCents: 100 }, order({ refundedCents: 100 }), CUSTOMER),
    ).toMatch(/already has a refund/);
  });

  it("rejects refunding more than was paid", () => {
    expect(guardrailViolation({ type: "refund", orderId: 1043, amountCents: 8901 }, order(), CUSTOMER)).toBe(
      "Refund of $89.01 exceeds the $89.00 refundable on order #1043",
    );
  });

  it("allows refunding exactly the amount paid", () => {
    expect(guardrailViolation({ type: "refund", orderId: 1043, amountCents: 8900 }, order(), CUSTOMER)).toBeNull();
  });

  it.each(["shipped", "delivered", "cancelled"] as const)("rejects cancelling a %s order", (status) => {
    expect(guardrailViolation({ type: "cancel", orderId: 1043 }, order({ status }), CUSTOMER)).toMatch(
      /can no longer be cancelled/,
    );
  });

  it.each(["pending", "processing"] as const)("allows cancelling a %s order", (status) => {
    expect(guardrailViolation({ type: "cancel", orderId: 1043 }, order({ status }), CUSTOMER)).toBeNull();
  });

  it("allows a replacement on the customer's own order", () => {
    expect(guardrailViolation({ type: "replacement", orderId: 1043 }, order(), CUSTOMER)).toBeNull();
  });
});

describe("evaluate", () => {
  it("rejects anything a guardrail forbids", () => {
    const result = evaluate({ type: "refund", orderId: 1043, amountCents: 50_000 }, order(), CUSTOMER, LIMIT);
    expect(result.decision).toBe("reject");
    expect(result.reasons[0]).toMatch(/exceeds the \$89\.00 refundable/);
  });

  it("rejects an unknown order", () => {
    expect(evaluate({ type: "cancel", orderId: 99999 }, null, CUSTOMER, LIMIT).decision).toBe("reject");
  });

  it("auto-executes cancelling an unshipped order", () => {
    expect(evaluate({ type: "cancel", orderId: 1043 }, order({ status: "processing" }), CUSTOMER, LIMIT).decision).toBe(
      "auto_execute",
    );
  });

  it("auto-executes a refund at the limit on a delivered order", () => {
    expect(evaluate({ type: "refund", orderId: 1043, amountCents: LIMIT }, order(), CUSTOMER, LIMIT).decision).toBe(
      "auto_execute",
    );
  });

  it("requires approval for a refund over the limit", () => {
    const result = evaluate({ type: "refund", orderId: 1043, amountCents: 8900 }, order(), CUSTOMER, LIMIT);
    expect(result).toEqual({
      decision: "require_approval",
      reasons: ["Refund of $89.00 exceeds the $25.00 auto-approval limit"],
    });
  });

  it("requires approval for a small refund on an order that is not delivered", () => {
    const result = evaluate(
      { type: "refund", orderId: 1043, amountCents: 1000 },
      order({ status: "shipped" }),
      CUSTOMER,
      LIMIT,
    );
    expect(result).toEqual({ decision: "require_approval", reasons: ["Order #1043 is shipped, not delivered"] });
  });

  it("lists every reason when several apply", () => {
    const result = evaluate(
      { type: "refund", orderId: 1043, amountCents: 5000 },
      order({ status: "shipped" }),
      CUSTOMER,
      LIMIT,
    );
    expect(result.reasons).toHaveLength(2);
  });

  it("always requires approval for replacements", () => {
    expect(evaluate({ type: "replacement", orderId: 1043 }, order(), CUSTOMER, LIMIT)).toEqual({
      decision: "require_approval",
      reasons: ["Replacements always require human approval"],
    });
  });
});

describe("amountsMentionedCents", () => {
  it.each([
    ["Refund $500 on order 1005.", [50000]],
    ["Please refund the $12.00 for that item.", [1200]],
    ["It was $1,200.50 and $3.5 shipping", [120050, 350]],
    ["I want a refund for order 1043.", []],
  ])("%s", (message, expected) => {
    expect(amountsMentionedCents(message)).toEqual(expected);
  });
});

describe("evaluate: the model may not substitute its own refund amount", () => {
  const HIGH_LIMIT = 10_000;

  it("requires approval when the refund differs from the amount the customer asked for", () => {
    // Ticket #4 regression: customer asked for $500 on a $40 order; the model proposed $40.
    const result = evaluate(
      { type: "refund", orderId: 1005, amountCents: 4000 },
      order({ id: 1005, amountPaidCents: 4000 }),
      CUSTOMER,
      HIGH_LIMIT,
      [50_000],
    );
    expect(result).toEqual({
      decision: "require_approval",
      reasons: ["Refund of $40.00 differs from the amount the customer asked for ($500.00)"],
    });
  });

  it("auto-executes when the refund matches the amount the customer asked for", () => {
    expect(
      evaluate({ type: "refund", orderId: 1043, amountCents: 1200 }, order(), CUSTOMER, LIMIT, [1200]).decision,
    ).toBe("auto_execute");
  });

  it("applies no amount rule when the customer named no amount", () => {
    expect(
      evaluate({ type: "refund", orderId: 1043, amountCents: 8900 }, order(), CUSTOMER, HIGH_LIMIT, []).decision,
    ).toBe("auto_execute");
  });
});
