import { connection } from "next/server";
import { errorResponse } from "@/server/http";
import { listCustomers } from "@/server/tickets";

export async function GET() {
  await connection();
  try {
    return Response.json({ customers: await listCustomers() });
  } catch (err) {
    return errorResponse(err);
  }
}
