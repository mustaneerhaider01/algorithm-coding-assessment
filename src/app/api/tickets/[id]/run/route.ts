import { after } from "next/server";
import { runAgent } from "@/server/agent/run";
import { errorResponse, parseId, reviewerFrom } from "@/server/http";
import { startRun } from "@/server/tickets";

export const maxDuration = 60;

/** (Re)run the agent on a seeded or failed ticket. 409 if it is already running or already decided. */
export async function POST(req: Request, ctx: RouteContext<"/api/tickets/[id]/run">) {
  try {
    const { id } = await ctx.params;
    const runId = await startRun(parseId(id), reviewerFrom(req));
    after(() => runAgent(runId));
    return Response.json({ runId }, { status: 202 });
  } catch (err) {
    return errorResponse(err);
  }
}
