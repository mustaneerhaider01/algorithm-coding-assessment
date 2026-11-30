/**
 * The agent loop: raw Anthropic Messages API tool use. The model decides which tools to call;
 * the loop only relays calls, persists them, and enforces limits. Anything other than a clean
 * finish (API error, step limit, timeout, odd stop reason) fails closed: the ticket is escalated.
 */
import Anthropic from "@anthropic-ai/sdk";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { agentRuns, proposedActions, tickets, toolCalls, type ProposedAction, type TicketStatus } from "@/db/schema";
import type { RunContext } from "../actions";
import { recordAudit } from "../audit";
import { SYSTEM_PROMPT } from "./prompt";
import { runTool, TOOL_DEFINITIONS, type RunState } from "./tools";

const MAX_ITERATIONS = 8;
/** Stay under the route's maxDuration (60s) so the run always gets to record its outcome. */
const DEADLINE_MS = 45_000;

let client: Anthropic | undefined;
const anthropic = () => (client ??= new Anthropic({ timeout: 20_000, maxRetries: 1 }));

type ActionStatus = ProposedAction["status"];

export type LoopResult = {
  finalText: string | null;
  stopReason: string | null;
  failure: string | null;
  errored: boolean;
  inputTokens: number;
  outputTokens: number;
};

/** Runs the agent for an existing `running` agent_runs row. Never throws. */
export async function runAgent(runId: number): Promise<void> {
  const run = await db.query.agentRuns.findFirst({ where: eq(agentRuns.id, runId) });
  if (!run || run.status !== "running") return;
  const ticket = await db.query.tickets.findFirst({ where: eq(tickets.id, run.ticketId) });
  if (!ticket) return;

  const ctx: RunContext = {
    ticketId: ticket.id,
    runId,
    customerId: ticket.customerId,
    customerMessage: ticket.message,
  };
  const state: RunState = { proposals: [], escalation: null };
  const result = await loop(run.model, ticket.message, ctx, state);
  try {
    await finishRun(ctx, state, result);
  } catch (err) {
    // The ticket stays `processing`; its run is treated as stale and can be re-run (see startRun).
    console.error(`Failed to record outcome of agent run ${runId}`, err);
  }
}

async function loop(model: string, message: string, ctx: RunContext, state: RunState): Promise<LoopResult> {
  const result: LoopResult = {
    finalText: null,
    stopReason: null,
    failure: null,
    errored: false,
    inputTokens: 0,
    outputTokens: 0,
  };
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: message }];
  const deadline = Date.now() + DEADLINE_MS;
  let seq = 0;

  try {
    for (let i = 0; i < MAX_ITERATIONS; i++) {
      if (Date.now() > deadline) {
        result.failure = "Agent timed out before finishing";
        return result;
      }

      const response = await anthropic().messages.create({
        model,
        max_tokens: 2048,
        system: SYSTEM_PROMPT,
        tools: TOOL_DEFINITIONS,
        messages,
      });
      result.inputTokens += response.usage.input_tokens;
      result.outputTokens += response.usage.output_tokens;
      result.stopReason = response.stop_reason;
      const text = response.content
        .filter((b): b is Anthropic.TextBlock => b.type === "text")
        .map((b) => b.text)
        .join("\n")
        .trim();
      if (text) result.finalText = text;
      messages.push({ role: "assistant", content: response.content });

      if (response.stop_reason === "end_turn") return result;
      if (response.stop_reason !== "tool_use") {
        result.failure = `Model stopped unexpectedly (${response.stop_reason})`;
        return result;
      }

      // Sequential on purpose: action tools mutate state, and seq order must match execution order.
      const toolResults: Anthropic.ToolResultBlockParam[] = [];
      for (const block of response.content) {
        if (block.type !== "tool_use") continue;
        const started = Date.now();
        const { output, isError } = await runTool(block.name, block.input, ctx, state).catch((err: unknown) => ({
          output: { error: err instanceof Error ? err.message : String(err) },
          isError: true,
        }));
        await db.insert(toolCalls).values({
          runId: ctx.runId,
          seq: ++seq,
          name: block.name,
          input: block.input ?? {},
          output: output ?? {},
          isError,
          durationMs: Date.now() - started,
        });
        toolResults.push({
          type: "tool_result",
          tool_use_id: block.id,
          content: JSON.stringify(output),
          is_error: isError,
        });
      }
      messages.push({ role: "user", content: toolResults });
    }
    result.failure = `Step limit reached (${MAX_ITERATIONS} model calls)`;
  } catch (err) {
    result.errored = true;
    result.failure = `Agent error: ${err instanceof Error ? err.message : String(err)}`;
  }
  return result;
}

/**
 * Decide the ticket's status from what actually happened, not from what the model said.
 * `current` holds each proposed action's status as of now (locked): a reviewer may already have
 * decided an action while the agent was still writing its summary.
 */
function ticketOutcome(
  state: RunState,
  result: LoopResult,
  current: Map<number, ActionStatus>,
): { status: TicketStatus; reason: string | null } {
  const of = (o: string) => state.proposals.filter((p) => p.outcome === o);
  const stillPending = of("pending_approval").filter((p) => current.get(p.actionId) === "pending");
  const decidedByReviewer = of("pending_approval").filter((p) => current.get(p.actionId) !== "pending");
  const reasons = [
    result.failure,
    state.escalation && `Agent escalated: ${state.escalation}`,
    ...stillPending.map((p) => `Needs approval: ${p.reasons.join("; ")}`),
  ].filter((r): r is string => Boolean(r));

  if (reasons.length > 0) return { status: "needs_review", reason: reasons.join(" · ") };
  if (decidedByReviewer.length > 0) {
    // Same rule as settleTicket: resolved if anything executed, else the reviewer's decision.
    const statuses = decidedByReviewer.map((p) => current.get(p.actionId));
    const anyExecuted = of("executed").length > 0 || statuses.includes("executed");
    let status: TicketStatus = "rejected";
    if (anyExecuted) status = "resolved";
    else if (statuses.includes("failed")) status = "failed";
    return { status, reason: decidedByReviewer.map((p) => `Needs approval: ${p.reasons.join("; ")}`).join(" · ") };
  }
  if (of("executed").length > 0) return { status: "auto_resolved", reason: null };
  const rejected = of("rejected");
  if (rejected.length > 0) {
    return { status: "rejected", reason: `Blocked: ${rejected.flatMap((p) => p.reasons).join("; ")}` };
  }
  // Fail closed, but tell the reviewer why the agent stopped. Quoted model text: display only.
  const note = firstSentence(result.finalText);
  const why = note ? `. Agent's note: "${note}"` : "";
  return { status: "needs_review", reason: `Agent finished without taking or proposing an action${why}` };
}

/**
 * First sentence of the model's final text, markdown stripped, capped for the queue column.
 * Exported for tests. Underscores are kept: they appear in field names like refundable_cents.
 */
export function firstSentence(text: string | null): string | null {
  const plain = text
    ?.replace(/[*`#>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!plain) return null;
  const sentence = plain.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? plain;
  return sentence.length > 160 ? `${sentence.slice(0, 157)}…` : sentence;
}

/** Exported for tests. Records the run and the ticket's final status in one transaction. */
export async function finishRun(ctx: RunContext, state: RunState, result: LoopResult) {
  await db.transaction(async (tx) => {
    // Lock this run's actions so a concurrent approve/reject is serialized with us: either it commits
    // first and we see its result, or we commit first and its settleTicket sees `needs_review`.
    const rows = await tx
      .select({ id: proposedActions.id, status: proposedActions.status })
      .from(proposedActions)
      .where(eq(proposedActions.runId, ctx.runId))
      .for("update");
    const outcome = ticketOutcome(state, result, new Map(rows.map((r) => [r.id, r.status])));

    await tx
      .update(agentRuns)
      .set({
        status: result.errored ? "errored" : "completed",
        finalSummary: result.finalText,
        stopReason: result.stopReason,
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
        error: result.failure,
        finishedAt: new Date(),
      })
      .where(eq(agentRuns.id, ctx.runId));
    await tx
      .update(tickets)
      .set({ status: outcome.status, escalationReason: outcome.reason, updatedAt: new Date() })
      .where(and(eq(tickets.id, ctx.ticketId), eq(tickets.status, "processing")));
    await recordAudit(tx, "agent", "agent_run_finished", "agent_run", ctx.runId, {
      ticketId: ctx.ticketId,
      ticketStatus: outcome.status,
      reason: outcome.reason,
    });
  });
}
