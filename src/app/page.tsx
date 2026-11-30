"use client";

import { Loader2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import useSWR from "swr";
import { NewTicketDialog } from "@/components/new-ticket-dialog";
import { useReviewer } from "@/components/reviewer";
import { TicketStatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { TicketStatus } from "@/db/schema";
import { api, fetcher, type TicketList, type TicketRow } from "@/lib/api";

const TABS: { key: string; label: string; statuses: TicketStatus[] | null }[] = [
  { key: "review", label: "Needs review", statuses: ["needs_review"] },
  { key: "auto", label: "Auto-resolved", statuses: ["auto_resolved"] },
  { key: "rejected", label: "Rejected / Failed", statuses: ["rejected", "failed"] },
  { key: "processing", label: "Processing", statuses: ["processing"] },
  { key: "all", label: "All", statuses: null },
];

const canRun = (t: TicketRow) => (t.status === "processing" && !t.runActive) || t.status === "failed";

export default function QueuePage() {
  const router = useRouter();
  const reviewer = useReviewer();
  const [tab, setTab] = useState(TABS[0].key);
  const [starting, setStarting] = useState<number[]>([]); // tickets whose run request is in flight
  const statuses = TABS.find((t) => t.key === tab)?.statuses;
  const url = statuses ? `/api/tickets?status=${statuses.join(",")}` : "/api/tickets";
  const { data, error, isLoading, mutate } = useSWR<TicketList>(url, fetcher, { refreshInterval: 3000 });

  async function runAgent(ticketId: number) {
    setStarting((ids) => [...ids, ticketId]);
    try {
      await api(`/api/tickets/${ticketId}/run`, { method: "POST", reviewer });
      toast.success(`Agent started on ticket #${ticketId}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not start the agent");
    } finally {
      // Keep the button disabled until the refreshed list (which hides it) has arrived.
      await mutate();
      setStarting((ids) => ids.filter((id) => id !== ticketId));
    }
  }

  const count = (s: TicketStatus[] | null) =>
    s
      ? s.reduce((n, st) => n + (data?.counts[st] ?? 0), 0)
      : Object.values(data?.counts ?? {}).reduce((a, b) => a + b, 0);

  return (
    <div className="mx-auto max-w-7xl space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">Queue</h1>
        <NewTicketDialog />
      </div>

      <Tabs value={tab} onValueChange={(v) => setTab(String(v))}>
        <TabsList>
          {TABS.map((t) => (
            <TabsTrigger key={t.key} value={t.key}>
              {t.label} <span className="text-muted-foreground tabular-nums">({count(t.statuses)})</span>
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>

      {error && <p className="text-sm text-red-700">Could not load the queue: {error.message}</p>}

      <div className="rounded-lg border bg-white">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-16">Ticket</TableHead>
              <TableHead className="w-36">Time</TableHead>
              <TableHead className="w-36">Customer</TableHead>
              <TableHead>Message</TableHead>
              <TableHead className="w-20">Order</TableHead>
              <TableHead className="w-44">Decision</TableHead>
              <TableHead>Escalation reason</TableHead>
              <TableHead className="w-28" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading && (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={8} className="h-48">
                  <div className="flex flex-col items-center justify-center gap-2 text-muted-foreground">
                    <Loader2 className="size-6 animate-spin" aria-hidden />
                    <span className="text-sm">Loading…</span>
                  </div>
                </TableCell>
              </TableRow>
            )}
            {data?.tickets.length === 0 && (
              <TableRow>
                <TableCell colSpan={8} className="py-8 text-center text-muted-foreground">
                  Nothing here.
                </TableCell>
              </TableRow>
            )}
            {data?.tickets.map((t) => (
              <TableRow key={t.id} className="cursor-pointer" onClick={() => router.push(`/tickets/${t.id}`)}>
                <TableCell className="font-medium tabular-nums">#{t.id}</TableCell>
                <TableCell className="text-xs text-muted-foreground">
                  {new Date(t.createdAt).toLocaleString([], { dateStyle: "short", timeStyle: "short" })}
                </TableCell>
                <TableCell>{t.customerName}</TableCell>
                <TableCell className="max-w-xs truncate" title={t.message}>
                  <Link href={`/tickets/${t.id}`} className="hover:underline" onClick={(e) => e.stopPropagation()}>
                    {t.message}
                  </Link>
                </TableCell>
                <TableCell className="tabular-nums">{t.orderId ? `#${t.orderId}` : "—"}</TableCell>
                <TableCell>
                  <TicketStatusBadge status={t.status} notRun={t.runCount === 0} />
                </TableCell>
                <TableCell className="max-w-sm whitespace-normal text-sm text-muted-foreground">
                  {t.escalationReason ?? "—"}
                </TableCell>
                <TableCell onClick={(e) => e.stopPropagation()}>
                  {canRun(t) && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!reviewer.trim() || starting.includes(t.id)}
                      onClick={() => runAgent(t.id)}
                    >
                      {t.status === "failed" ? "Re-run agent" : "Run agent"}
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
