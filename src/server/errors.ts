/**
 * Typed domain errors. Route handlers map them to HTTP status codes in `src/server/http.ts`;
 * nothing here knows about HTTP.
 */
export class AppError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly current?: unknown,
  ) {
    super(message);
  }
}

/** A hard business rule (guardrail) forbids the action on the current state. */
export class GuardrailError extends AppError {
  constructor(message: string, current?: unknown) {
    super("guardrail_violation", message, current);
  }
}

/** State changed underneath us (lost compare-and-set, unique/check constraint). */
export class ConflictError extends AppError {
  constructor(message: string, current?: unknown) {
    super("conflict", message, current);
  }
}

export class NotFoundError extends AppError {
  constructor(message: string) {
    super("not_found", message);
  }
}

export class ValidationError extends AppError {
  constructor(message: string) {
    super("validation_error", message);
  }
}

export const PG_UNIQUE_VIOLATION = "23505";
const PG_CHECK_VIOLATION = "23514";

/** postgres-js errors carry `code`; Drizzle wraps them and keeps the original in `cause`. */
export function pgErrorCode(err: unknown): string | undefined {
  for (let e: unknown = err; e && typeof e === "object"; e = (e as { cause?: unknown }).cause) {
    const code = (e as { code?: unknown }).code;
    if (typeof code === "string" && /^\d{5}$/.test(code)) return code;
  }
  return undefined;
}

/** DB constraints are the last line of defense: their violations are conflicts, never 500s. */
export function toAppError(err: unknown): unknown {
  if (err instanceof AppError) return err;
  const code = pgErrorCode(err);
  if (code === PG_UNIQUE_VIOLATION) return new ConflictError("A conflicting record already exists");
  if (code === PG_CHECK_VIOLATION) return new ConflictError("The change violates a database constraint");
  return err;
}
