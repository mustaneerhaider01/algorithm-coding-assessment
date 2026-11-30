import { Suspense } from "react";
import { TicketView } from "@/components/ticket/ticket-view";

// The id comes from useParams() inside TicketView; Suspense lets the static shell prerender.
export default function TicketPage() {
  return (
    <Suspense fallback={<p className="text-muted-foreground">Loading…</p>}>
      <TicketView />
    </Suspense>
  );
}
