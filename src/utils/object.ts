/**
 * Type guard to check if a value is a plain object (not null, not an array).
 */
export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
