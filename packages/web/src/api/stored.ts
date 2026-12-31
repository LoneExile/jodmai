/**
 * What this browser has kept under a name, or null. Where the browser blocks its storage,
 * reading it throws: the start of the app reads it, and must not stop there.
 */
export function stored(key: string): string | null {
  try {
    return globalThis.localStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}
