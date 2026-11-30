import type { DbOrTx } from "@/db";
import { auditEvents } from "@/db/schema";

export type AuditEntity = "ticket" | "agent_run" | "proposed_action";

/** Append-only audit log. Always written in the same transaction as the change it describes. */
export async function recordAudit(
  tx: DbOrTx,
  actor: string,
  event: string,
  entityType: AuditEntity,
  entityId: number,
  payload: Record<string, unknown> = {},
) {
  await tx.insert(auditEvents).values({ actor, event, entityType, entityId, payload });
}
