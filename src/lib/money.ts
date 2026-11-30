const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

/** All money is stored as integer cents; this is the only place it becomes a string. */
export function formatCents(cents: number): string {
  return usd.format(cents / 100);
}
