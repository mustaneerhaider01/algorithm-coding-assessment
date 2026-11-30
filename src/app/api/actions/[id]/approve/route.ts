import { approveAction } from "@/server/actions";
import { errorResponse, parseId, reviewerFrom } from "@/server/http";

/** 200 executed · 409 already decided (body carries current state) · 422 guardrail blocked on current state. */
export async function POST(req: Request, ctx: RouteContext<"/api/actions/[id]/approve">) {
  try {
    const { id } = await ctx.params;
    const reviewer = reviewerFrom(req);
    return Response.json({ action: await approveAction(parseId(id), reviewer) });
  } catch (err) {
    return errorResponse(err);
  }
}
