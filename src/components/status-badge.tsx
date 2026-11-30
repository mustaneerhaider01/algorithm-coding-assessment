import type { ProposedAction, TicketStatus } from "@/db/schema";
import { cn } from "@/lib/utils";

type ActionStatus = ProposedAction["status"];

// One color per meaning, used everywhere: amber = needs a human, green = done, red = blocked/failed.
const TONE = {
  amber: "bg-amber-100 text-amber-900 border-amber-300",
  green: "bg-emerald-100 text-emerald-900 border-emerald-300",
  red: "bg-red-100 text-red-900 border-red-300",
  blue: "bg-sky-100 text-sky-900 border-sky-300",
  gray: "bg-zinc-100 text-zinc-700 border-zinc-300",
} as const;

const TICKET: Record<TicketStatus, { label: string; tone: keyof typeof TONE }> = {
  needs_review: { label: "Escalated", tone: "amber" },
  auto_resolved: { label: "Executed automatically", tone: "green" },
  resolved: { label: "Resolved by reviewer", tone: "green" },
  rejected: { label: "Rejected", tone: "red" },
  failed: { label: "Failed", tone: "red" },
  processing: { label: "Processing", tone: "blue" },
};

const ACTION: Record<ActionStatus, { label: string; tone: keyof typeof TONE }> = {
  pending: { label: "Awaiting approval", tone: "amber" },
  approved: { label: "Approved", tone: "blue" },
  executed: { label: "Executed", tone: "green" },
  rejected: { label: "Rejected", tone: "red" },
  failed: { label: "Blocked", tone: "red" },
};

function Pill({ label, tone }: { label: string; tone: keyof typeof TONE }) {
  return (
    <span className={cn("inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-medium", TONE[tone])}>
      {label}
    </span>
  );
}

export function TicketStatusBadge({ status, notRun }: { status: TicketStatus; notRun?: boolean }) {
  if (status === "processing" && notRun) return <Pill label="Not run yet" tone="gray" />;
  return <Pill {...TICKET[status]} />;
}

export function ActionStatusBadge({ status }: { status: ActionStatus }) {
  return <Pill {...ACTION[status]} />;
}
