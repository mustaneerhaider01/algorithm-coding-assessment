"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import useSWR from "swr";
import { useReviewer } from "@/components/reviewer";
import { TicketStatusBadge } from "@/components/status-badge";
import { ActionCard } from "@/components/ticket/action-card";
import { AgentTrace, AuditLog } from "@/components/ticket/agent-trace";
import { OrderCard } from "@/components/ticket/order-card";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { api, ApiRequestError, fetcher, type TicketDetail } from "@/lib/api";

export function TicketView() {
  const { id } = useParams<{ id: string }>();
  const reviewer = useReviewer();
  const { data, error, mutate } = useSWR<TicketDetail>(`/api/tickets/${id}`, fetcher, { refreshInterval: 3000 });
  const [starting, setStarting] = useState(false);

  if (error)
    return (
      <p className="text-red-700">
        Could not load ticket #{id}: {error.message}
      </p>
    );
  if (!data) return <p className="text-muted-foreground">Loading…</p>;

  const { ticket, customer, runs, actions } = data;
  const latestRun = runs.at(-1);
  const agentWorking = data.runActive;
  const hasPending = actions.some((a) => a.status === "pending");
  const canRun = (ticket.status === "processing" && !agentWorking) || ticket.status === "failed";

  async function runAgent() {
    setStarting(true);
    try {
      await api(`/api/tickets/${ticket.id}/run`, { method: "POST", reviewer });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not start the agent");
    } finally {
      await mutate();
      setStarting(false);
    }
  }

  return (
    <div className="mx-auto max-w-7xl space-y-4">
      <div className="flex items-center gap-3">
        <Link href="/" className="text-sm text-muted-foreground hover:underline">
          ← Queue
        </Link>
        <h1 className="text-xl font-semibold">Ticket #{ticket.id}</h1>
        <TicketStatusBadge status={ticket.status} notRun={runs.length === 0} />
        {canRun && (
          <Button size="sm" variant="outline" onClick={runAgent} disabled={!reviewer.trim() || starting}>
            {ticket.status === "failed" ? "Re-run agent" : "Run agent"}
          </Button>
        )}
      </div>
      {ticket.escalationReason && (
        <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          {ticket.escalationReason}
        </p>
      )}

      {/* minmax(0, …): let columns shrink below their content, so long text wraps instead of widening a column */}
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_minmax(0,1.2fr)]">
        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>Customer message</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-sm">
              <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{ticket.message}</p>
              <p className="text-muted-foreground">
                {customer.name} · {customer.email} · customer #{customer.id}
              </p>
            </CardContent>
          </Card>
          <OrderCard order={data.order} orderId={data.orderId} />
        </div>

        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>Agent summary</CardTitle>
            </CardHeader>
            <CardContent className="text-sm">
              {agentWorking ? (
                <p className="text-muted-foreground">The agent is working on this ticket…</p>
              ) : latestRun?.finalSummary ? (
                <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{latestRun.finalSummary}</p>
              ) : (
                <p className="text-muted-foreground">No summary yet.</p>
              )}
            </CardContent>
          </Card>

          {actions.length === 0 && !agentWorking && runs.length > 0 && (
            <p className="text-sm text-muted-foreground">The agent did not propose any action.</p>
          )}
          {actions.map((a) => (
            <ActionCard key={a.id} action={a} reviewer={reviewer} onChanged={mutate} />
          ))}

          {ticket.status === "needs_review" && !hasPending && (
            <CloseEscalation ticketId={ticket.id} reviewer={reviewer} onChanged={mutate} />
          )}
        </div>

        <div className="space-y-4">
          <AgentTrace runs={runs} />
          <AuditLog events={data.audit} />
        </div>
      </div>
    </div>
  );
}

/** For escalations with nothing to approve: the reviewer handles it and records how. */
function CloseEscalation({
  ticketId,
  reviewer,
  onChanged,
}: {
  ticketId: number;
  reviewer: string;
  onChanged: () => Promise<unknown>;
}) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  async function close() {
    setBusy(true);
    try {
      await api(`/api/tickets/${ticketId}/close`, { method: "POST", reviewer, body: { note } });
      toast.success(`Ticket #${ticketId} closed`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not close the ticket";
      if (err instanceof ApiRequestError && err.status === 409) toast.warning(msg);
      else toast.error(msg);
    } finally {
      await onChanged();
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Close escalation</CardTitle>
      </CardHeader>
      <CardContent className="space-y-2 text-sm">
        <p className="text-muted-foreground">
          No action is awaiting approval. Handle the customer outside the console, then record what you did.
        </p>
        <Textarea
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Resolution note (required)"
          rows={2}
        />
        <Button onClick={close} disabled={!reviewer.trim() || !note.trim() || busy}>
          {busy ? "Closing…" : "Close ticket"}
        </Button>
      </CardContent>
    </Card>
  );
}
