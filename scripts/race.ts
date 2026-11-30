/**
 * Fire concurrent approvals for one action at any running instance and print what each got.
 *   npm run race -- http://localhost:3000 42 [count=2]
 * Expected: exactly one 200, the rest 409 (or 422 if a guardrail blocks it), and one refunds row.
 */
const [baseUrl, actionId, countArg = "2"] = process.argv.slice(2);
if (!baseUrl || !actionId) {
  console.error("Usage: npm run race -- <BASE_URL> <actionId> [count]");
  process.exit(1);
}

async function approve(reviewer: string) {
  const started = performance.now();
  const res = await fetch(`${baseUrl.replace(/\/$/, "")}/api/actions/${actionId}/approve`, {
    method: "POST",
    headers: { "x-reviewer": reviewer },
  });
  const body = await res.json().catch(() => null);
  return { reviewer, status: res.status, ms: Math.round(performance.now() - started), body };
}

async function main() {
  const reviewers = Array.from({ length: Number(countArg) }, (_, i) => `race-reviewer-${i + 1}`);
  const results = await Promise.all(reviewers.map(approve));
  for (const r of results) {
    const summary = r.body?.action
      ? `action ${r.body.action.status} by ${r.body.action.decidedBy}`
      : `${r.body?.error?.code}: ${r.body?.error?.message}`;
    console.log(`${r.reviewer}  HTTP ${r.status}  ${r.ms}ms  ${summary}`);
  }
  const ok = results.filter((r) => r.status === 200).length;
  console.log(`\n${ok} succeeded, ${results.length - ok} refused.`);
  process.exitCode = ok <= 1 ? 0 : 1;
}

main();
