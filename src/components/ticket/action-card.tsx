"use client";

import { useState } from "react";
import { toast } from "sonner";
import { ActionStatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { api, ApiRequestError, describeDecided, type ActionView } from "@/lib/api";
import { formatCents } from "@/lib/money";

export function actionTitle(a: Pick<ActionView, "type" | "orderId" | "params">): string {
  switch (a.type) {
    case "refund":
      return `Refund ${formatCents(a.params.amountCents ?? 0)} on order #${a.orderId}`;
    case "cancel":
      return `Cancel order #${a.orderId}`;
    case "replacement":
      return `Send a replacement for order #${a.orderId}`;
  }
}

const time = (iso: string) => new Date(iso).toLocaleString([], { dateStyle: "short", timeStyle: "short" });

export function ActionCard({
  action,
  reviewer,
  onChanged,
}: {
  action: ActionView;
  reviewer: string;
  onChanged: () => Promise<unknown>;
}) {
  const [busy, setBusy] = useState<"approve" | "reject" | null>(null);
  const [note, setNote] = useState("");
  const pending = action.status === "pending";
  const title = actionTitle(action);

  async function decide(kind: "approve" | "reject") {
    setBusy(kind);
    try {
      await api(`/api/actions/${action.id}/${kind}`, {
        method: "POST",
        reviewer,
        body: kind === "reject" ? { note } : undefined,
      });
      toast.success(kind === "approve" ? `Executed: ${title}` : `Rejected: ${title}`);
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 409) toast.warning(describeDecided(err));
      else if (err instanceof ApiRequestError && err.status === 422) toast.error(`Blocked: ${err.message}`);
      else toast.error(err instanceof Error ? err.message : "Request failed");
    } finally {
      // Always show what the server now says, whoever won.
      await onChanged();
      setBusy(null);
    }
  }

  return (
    <Card className={pending ? "border-amber-300 ring-1 ring-amber-200" : undefined}>
      <CardHeader className="flex flex-row items-start justify-between gap-2">
        <CardTitle className="text-base">{title}</CardTitle>
        <ActionStatusBadge status={action.status} />
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <div>
          <div className="text-xs font-medium uppercase text-muted-foreground">Agent&apos;s reason</div>
          <p>{action.agentReasoning}</p>
        </div>

        <div>
          <div className="text-xs font-medium uppercase text-muted-foreground">
            {action.status === "failed" && !action.decidedAt ? "Policy" : "Policy decision"}
          </div>
          <ul className="list-disc pl-5">
            {action.policyReasons.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        </div>

        {action.preview && (
          <div
            className={
              action.preview.ok
                ? "rounded-md bg-emerald-50 px-3 py-2 text-emerald-900"
                : "rounded-md bg-red-50 px-3 py-2 text-red-900"
            }
          >
            {action.preview.ok
              ? "Approving now will succeed: order checks pass"
              : `Approving now will fail: ${action.preview.reason}`}
          </div>
        )}

        {pending ? (
          <div className="space-y-2 border-t pt-3">
            <div className="flex gap-2">
              <Button onClick={() => decide("approve")} disabled={!reviewer.trim() || busy !== null}>
                {busy === "approve" ? "Approving…" : "Approve & execute"}
              </Button>
              <Button
                variant="destructive"
                onClick={() => decide("reject")}
                disabled={!reviewer.trim() || !note.trim() || busy !== null}
              >
                {busy === "reject" ? "Rejecting…" : "Reject"}
              </Button>
            </div>
            <Textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Rejection note (required to reject)"
              rows={2}
            />
            {!reviewer.trim() && <p className="text-amber-800">Enter your reviewer name in the header first.</p>}
          </div>
        ) : (
          <div className="space-y-1 border-t pt-3 text-muted-foreground">
            {action.decidedBy && action.decidedAt && (
              <p>
                Decided by <span className="font-medium text-foreground">{action.decidedBy}</span> at{" "}
                {time(action.decidedAt)}
              </p>
            )}
            {action.decisionNote && <p>Note: {action.decisionNote}</p>}
            {action.failureReason && <p className="text-red-700">Reason: {action.failureReason}</p>}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
