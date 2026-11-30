import { ChevronRight } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import type { TicketDetail } from "@/lib/api";

const time = (iso: string) =>
  new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const json = (v: unknown) => JSON.stringify(v, null, 2);

/** Everything the agent did, reconstructed from agent_runs + tool_calls. */
export function AgentTrace({ runs }: { runs: TicketDetail["runs"] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Agent trace</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {runs.length === 0 && <p className="text-muted-foreground">The agent has not run yet.</p>}
        {runs.map((run) => (
          <div key={run.id} className="space-y-2">
            <div className="text-xs text-muted-foreground">
              Run #{run.id} · {run.model} · {run.status}
              {run.stopReason && ` · stop: ${run.stopReason}`} · {run.inputTokens}/{run.outputTokens} tokens ·{" "}
              {time(run.startedAt)}
            </div>
            {run.error && <p className="rounded bg-red-50 px-2 py-1 text-red-800">{run.error}</p>}
            <ol className="space-y-1">
              {run.toolCalls.map((call) => (
                <li key={call.id}>
                  <Collapsible className="rounded border bg-white">
                    <CollapsibleTrigger className="group flex w-full items-center gap-2 px-2 py-1.5 text-left">
                      <ChevronRight className="size-4 transition-transform group-data-[panel-open]:rotate-90" />
                      <span className="font-mono">
                        {call.seq}. {call.name}
                      </span>
                      <span className="ml-auto text-xs text-muted-foreground">{call.durationMs}ms</span>
                      {call.isError && <span className="text-xs font-medium text-red-700">error</span>}
                    </CollapsibleTrigger>
                    <CollapsibleContent className="space-y-1 border-t px-2 py-2">
                      <div className="text-xs font-medium text-muted-foreground">Input</div>
                      <pre className="rounded bg-zinc-50 p-2 text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">
                        {json(call.input)}
                      </pre>
                      <div className="text-xs font-medium text-muted-foreground">Output</div>
                      <pre className="rounded bg-zinc-50 p-2 text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">
                        {json(call.output)}
                      </pre>
                    </CollapsibleContent>
                  </Collapsible>
                </li>
              ))}
            </ol>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

export function AuditLog({ events }: { events: TicketDetail["audit"] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Audit log</CardTitle>
      </CardHeader>
      <CardContent>
        <ol className="space-y-1.5 text-xs">
          {events.map((e) => (
            <li key={e.id} className="grid grid-cols-[4.5rem_1fr] gap-2">
              <span className="text-muted-foreground tabular-nums">{time(e.createdAt)}</span>
              <span>
                <span className="font-medium">{e.actor}</span> · {e.event.replaceAll("_", " ")} ({e.entityType} #
                {e.entityId})
              </span>
            </li>
          ))}
        </ol>
      </CardContent>
    </Card>
  );
}
