import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { db } from "@/db";
import { cleanup, createCustomer, createRefundedOrder } from "./fixtures";

afterAll(cleanup);

describe("ledger integrity", () => {
  it("every order's refunded_cents equals the sum of its refund rows (seed data included)", async () => {
    // Guarantees at least one refunded order exists, so the check is never vacuous.
    const customer = await createCustomer();
    await createRefundedOrder(customer.id, 4200);

    const mismatches = await db.execute<{ id: number; refunded_cents: number; refund_rows_cents: number }>(sql`
      SELECT o.id, o.refunded_cents, COALESCE(SUM(r.amount_cents), 0)::int AS refund_rows_cents
      FROM orders o LEFT JOIN refunds r ON r.order_id = o.id
      GROUP BY o.id
      HAVING o.refunded_cents <> COALESCE(SUM(r.amount_cents), 0)`);
    expect([...mismatches]).toEqual([]);

    const [{ refunded }] = await db.execute<{ refunded: number }>(
      sql`SELECT count(*)::int AS refunded FROM orders WHERE refunded_cents > 0`,
    );
    expect(refunded).toBeGreaterThan(0);
  });
});
