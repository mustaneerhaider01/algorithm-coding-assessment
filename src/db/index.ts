import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";

function createClient() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  // prepare: false is required by Supabase's transaction pooler and harmless locally.
  return postgres(url, { prepare: false, max: 10 });
}

// Reuse one pool across dev hot reloads.
const globalForDb = globalThis as unknown as { pgClient?: ReturnType<typeof postgres> };
export const pgClient = globalForDb.pgClient ?? createClient();
if (process.env.NODE_ENV !== "production") globalForDb.pgClient = pgClient;

export const db = drizzle(pgClient, { schema });

export type Db = typeof db;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
/** Either the root client or an open transaction. */
export type DbOrTx = Db | Tx;
