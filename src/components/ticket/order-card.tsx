import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { TicketDetail } from "@/lib/api";
import { formatCents } from "@/lib/money";

/** Live order state (re-fetched on every poll), so reviewers decide on current numbers. */
export function OrderCard({ order, orderId }: { order: TicketDetail["order"]; orderId: number | null }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{orderId ? `Order #${orderId}` : "Order"}</CardTitle>
      </CardHeader>
      <CardContent className="text-sm">
        {!orderId && <p className="text-muted-foreground">The agent did not identify an order.</p>}
        {orderId && !order && <p className="text-red-700">Not found for this customer.</p>}
        {order && (
          <div className="space-y-3">
            <dl className="grid grid-cols-2 gap-y-1">
              <dt className="text-muted-foreground">Status</dt>
              <dd className="font-medium capitalize">{order.status}</dd>
              <dt className="text-muted-foreground">Paid</dt>
              <dd className="tabular-nums">{formatCents(order.amountPaidCents)}</dd>
              <dt className="text-muted-foreground">Refunded</dt>
              <dd className="tabular-nums">{formatCents(order.refundedCents)}</dd>
              <dt className="text-muted-foreground">Remaining</dt>
              <dd className="font-medium tabular-nums">{formatCents(order.amountPaidCents - order.refundedCents)}</dd>
            </dl>
            <ul className="border-t pt-2 text-muted-foreground">
              {order.items.map((i) => (
                <li key={i.sku}>
                  {i.qty} × {i.name} · {formatCents(i.unitPriceCents)}
                </li>
              ))}
            </ul>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
