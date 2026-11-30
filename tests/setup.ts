import { afterAll } from "vitest";

afterAll(async () => {
  const { pgClient } = await import("@/db");
  await pgClient.end();
});
