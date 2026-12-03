/**
 * Type guard to check if a value is a non-null, non-array object.
 * Returns true for plain objects, Date, Map, class instances, etc.
 * Returns false for null, arrays, and primitives.
 */
export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
