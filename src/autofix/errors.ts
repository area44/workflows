/**
 * Wraps an arbitrary thrown value as an `Error`, preserving `Error` instances as-is.
 */
export function toError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

/**
 * Returns true when any of the named `JS_SETUP_OUTCOME`-style env vars equals `"failure"`.
 */
export function anySetupFailed(vars: readonly string[]): boolean {
  return vars.some((name) => process.env[name] === "failure");
}
