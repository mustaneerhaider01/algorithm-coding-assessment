import { z } from "zod";
import { rejectAction } from "@/server/actions";
import { errorResponse, parseBody, parseId, reviewerFrom } from "@/server/http";

const bodySchema = z.object({ note: z.string().trim().min(1, "A note is required") });

/** 200 rejected · 409 already decided (body carries current state). */
export async function POST(req: Request, ctx: RouteContext<"/api/actions/[id]/reject">) {
  try {
    const { id } = await ctx.params;
    const reviewer = reviewerFrom(req);
    const { note } = await parseBody(req, bodySchema);
    return Response.json({ action: await rejectAction(parseId(id), reviewer, note) });
  } catch (err) {
    return errorResponse(err);
  }
}
