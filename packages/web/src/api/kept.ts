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
  // Nor words typed under a conversation that no draft holds yet.
  for (const key of Object.keys(globalThis.localStorage ?? {})) {
    if (key.startsWith('jodmai.line.')) localStorage.removeItem(key);
  }
  if ('caches' in globalThis) await caches.delete(STORE);
}

export const savedNow = () => localStorage.setItem(SAVED_AT, new Date().toISOString());

/** How often a server that does not answer is asked again. */
const AGAIN_MS = 5_000;

let reachable = true;
let asking: ReturnType<typeof setInterval> | undefined;
const listeners = new Set<() => void>();

export const isReachable = () => reachable;

export function setReachable(now: boolean): void {
  if (now === reachable) return;
  reachable = now;
  clearInterval(asking);
  // Nothing else may be asking: what is unavailable would then stay so.
  if (!now) asking = setInterval(askAgain, AGAIN_MS);
  for (const told of listeners) told();
}

const askAgain = () =>
  fetch('/api/setup/state').then(
    (response) => response.ok && setReachable(true),
    () => {},
  );

globalThis.addEventListener?.('offline', () => setReachable(false));
globalThis.addEventListener?.('online', () => void askAgain());

export const subscribe = (told: () => void) => {
  listeners.add(told);
  return () => void listeners.delete(told);
};

/** When the kept mail was saved, while the server does not answer; else null. */
export const useOfflineSince = () =>
  useSyncExternalStore(subscribe, () =>
    reachable ? null : (localStorage.getItem(SAVED_AT) ?? ''),
  );

export const useOffline = () => useOfflineSince() !== null;
