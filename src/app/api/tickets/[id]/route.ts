import { connection } from "next/server";
import { errorResponse, parseId } from "@/server/http";
import { getTicketDetail } from "@/server/tickets";

export async function GET(_req: Request, ctx: RouteContext<"/api/tickets/[id]">) {
  await connection();
  try {
    const { id } = await ctx.params;
    return Response.json(await getTicketDetail(parseId(id)));
  } catch (err) {
    return errorResponse(err);
  }
}
