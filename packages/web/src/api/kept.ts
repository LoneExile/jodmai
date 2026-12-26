/** What this device has kept of the server's answers, and whether the server answers now. */
import { useSyncExternalStore } from 'react';

const STORE = 'jodmai-mail';
const SAVED_AT = 'jodmai.savedAt';

/** Null where the browser keeps nothing: an insecure address. */
export const openKept = () => ('caches' in globalThis ? caches.open(STORE) : null);

/** The answer kept for a question, or undefined. */
export async function kept(path: string): Promise<unknown> {
  const hit = await (await openKept())?.match(`/api${path}`, { ignoreVary: true });
  return hit?.json();
}

/** Nothing of his mail stays. Whoever is still writing into it writes into what is gone. */
export async function wipe(): Promise<void> {
  globalThis.localStorage?.removeItem(SAVED_AT);
  if ('caches' in globalThis) await caches.delete(STORE);
}

export const savedNow = () => localStorage.setItem(SAVED_AT, new Date().toISOString());

let reachable = true;
const listeners = new Set<() => void>();

export function setReachable(now: boolean): void {
  if (now === reachable) return;
  reachable = now;
  for (const told of listeners) told();
}

globalThis.addEventListener?.('offline', () => setReachable(false));

const subscribe = (told: () => void) => {
  listeners.add(told);
  return () => listeners.delete(told);
};

/** When the kept mail was saved, while the server does not answer; else null. */
export const useOfflineSince = () =>
  useSyncExternalStore(subscribe, () =>
    reachable ? null : (localStorage.getItem(SAVED_AT) ?? ''),
  );
