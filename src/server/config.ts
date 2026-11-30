import { z } from "zod";

const envSchema = z.object({
  ANTHROPIC_MODEL: z.string().min(1).default("claude-haiku-4-5"),
  AUTO_REFUND_LIMIT_CENTS: z.coerce.number().int().nonnegative().default(2500),
});

/** Read on each call so tests and scripts see the current environment. */
export function getConfig() {
  const env = envSchema.parse(process.env);
  return { model: env.ANTHROPIC_MODEL, autoRefundLimitCents: env.AUTO_REFUND_LIMIT_CENTS };
}
