/** Route-handler helpers: input parsing and the one place domain errors become HTTP responses. */
import { z } from "zod";
import { reviewerNameError } from "@/lib/reviewer-name";
import { AppError, toAppError, ValidationError } from "./errors";

export type ApiError = { error: { code: string; message: string; current?: unknown } };

const STATUS_BY_CODE: Record<string, number> = {
  validation_error: 400,
  not_found: 404,
  conflict: 409,
  guardrail_violation: 422,
};

export function errorResponse(err: unknown): Response {
  const appErr = toAppError(err);
  if (appErr instanceof AppError) {
    const body: ApiError = { error: { code: appErr.code, message: appErr.message, current: appErr.current } };
    return Response.json(body, { status: STATUS_BY_CODE[appErr.code] ?? 400 });
  }
  console.error(err);
  const body: ApiError = { error: { code: "internal_error", message: "Something went wrong" } };
  return Response.json(body, { status: 500 });
}

export function parseId(raw: string): number {
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id <= 0) throw new ValidationError(`Invalid id: ${raw}`);
  return id;
}

export async function parseBody<S extends z.ZodType>(req: Request, schema: S): Promise<z.infer<S>> {
  const json = await req.json().catch(() => {
    throw new ValidationError("Request body must be JSON");
  });
  const parsed = schema.safeParse(json);
  if (!parsed.success) throw new ValidationError(z.prettifyError(parsed.error));
  return parsed.data;
}

/** Reviewer identity from the `x-reviewer` header (no auth in v1; see ARCHITECTURE.md). */
export function reviewerFrom(req: Request): string {
  const name = (req.headers.get("x-reviewer") ?? "").trim();
  if (!name) throw new ValidationError("Set your reviewer name first (x-reviewer header)");
  const error = reviewerNameError(name);
  if (error) throw new ValidationError(error);
  return name;
}
