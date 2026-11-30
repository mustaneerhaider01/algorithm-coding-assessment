import { z } from "zod";
import { errorResponse, parseBody, parseId, reviewerFrom } from "@/server/http";
import { closeTicket } from "@/server/tickets";

const bodySchema = z.object({ note: z.string().trim().min(1, "A note is required") });

/** Close an escalation with nothing left to approve. 409 if it changed underneath the reviewer. */
export async function POST(req: Request, ctx: RouteContext<"/api/tickets/[id]/close">) {
  try {
    const { id } = await ctx.params;
    const reviewer = reviewerFrom(req);
    const { note } = await parseBody(req, bodySchema);
    return Response.json({ ticket: await closeTicket(parseId(id), reviewer, note) });
  } catch (err) {
    return errorResponse(err);
  }
}
