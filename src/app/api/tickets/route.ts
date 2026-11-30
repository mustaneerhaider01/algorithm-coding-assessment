import { after, connection, type NextRequest } from "next/server";
import { z } from "zod";
import { ticketStatus } from "@/db/schema";
import { runAgent } from "@/server/agent/run";
import { ValidationError } from "@/server/errors";
import { errorResponse, parseBody } from "@/server/http";
import { createTicket, listTickets } from "@/server/tickets";

// The agent runs in after(); this bounds the whole invocation.
export const maxDuration = 60;

const statusList = z.array(z.enum(ticketStatus.enumValues));

/** GET /api/tickets?status=needs_review or ?status=rejected,failed (omit for all). */
export async function GET(req: NextRequest) {
  await connection();
  try {
    const raw = req.nextUrl.searchParams.get("status");
    const parsed = statusList.safeParse(raw ? raw.split(",") : []);
    if (!parsed.success) throw new ValidationError(`Invalid status filter: ${raw}`);
    return Response.json(await listTickets(raw ? parsed.data : null));
  } catch (err) {
    return errorResponse(err);
  }
}

const createSchema = z.object({
  customerId: z.number().int().positive(),
  message: z.string().trim().min(1).max(2000),
});

export async function POST(req: Request) {
  try {
    const { customerId, message } = await parseBody(req, createSchema);
    const { ticket, runId } = await createTicket(customerId, message, "customer");
    after(() => runAgent(runId));
    return Response.json({ ticket }, { status: 201 });
  } catch (err) {
    return errorResponse(err);
  }
}
