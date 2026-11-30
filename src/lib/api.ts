/** Browser-side API client. Types come from the server functions so UI and API cannot drift. */
import type { ProposedAction } from "@/db/schema";
import type { ApiError } from "@/server/http";
import type { getTicketDetail, listCustomers, listTickets } from "@/server/tickets";

/** What a value looks like after JSON serialization (Dates become strings). */
export type Json<T> = T extends Date
  ? string
  : T extends (infer U)[]
    ? Json<U>[]
    : T extends object
      ? { [K in keyof T]: Json<T[K]> }
      : T;

export type TicketList = Json<Awaited<ReturnType<typeof listTickets>>>;
export type TicketRow = TicketList["tickets"][number];
export type TicketDetail = Json<Awaited<ReturnType<typeof getTicketDetail>>>;
export type ActionView = TicketDetail["actions"][number];
export type Customers = Json<{ customers: Awaited<ReturnType<typeof listCustomers>> }>;

export class ApiRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly current?: unknown,
  ) {
    super(message);
  }
}

export async function api<T>(
  path: string,
  opts: { method?: "GET" | "POST"; body?: unknown; reviewer?: string } = {},
): Promise<T> {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  if (opts.reviewer) headers["x-reviewer"] = opts.reviewer;

  const res = await fetch(path, {
    method: opts.method ?? "GET",
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    cache: "no-store",
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    const err = (json as ApiError | null)?.error;
    throw new ApiRequestError(res.status, err?.code ?? "http_error", err?.message ?? res.statusText, err?.current);
  }
  return json as T;
}

export const fetcher = <T>(path: string) => api<T>(path);

/** Human text for a 409/422 that carries the action's current state, e.g. "Already executed by Sara at 22:41". */
export function describeDecided(err: ApiRequestError): string {
  const current = err.current as Partial<Json<ProposedAction>> | undefined;
  if (err.status === 409 && current?.status && current.decidedBy && current.decidedAt) {
    const at = new Date(current.decidedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    return `Already ${current.status} by ${current.decidedBy} at ${at}`;
  }
  return err.message;
}
