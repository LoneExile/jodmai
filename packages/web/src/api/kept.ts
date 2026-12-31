/** What this device has kept of the server's answers, and whether the server answers now. */
import { useSyncExternalStore } from 'react';
import { localDrafts } from '../drafts/store.ts';
import { forgetSetup } from '../views/setup/progress.ts';
import { noteRemoval } from './removed.ts';
import { stored } from './stored.ts';

const STORE = 'jodmai-mail';
const SAVED_AT = 'jodmai.savedAt';
/** The owner's answer for this device, `yes` or `no`: whether mail stays here. */
const KEEP = 'jodmai.keep';
/** When the server last answered. */
const CONTACT = 'jodmai.contact';
/** Kept mail goes when the app is opened after the server was not reached for this long. */
const ALONE_MS = 14 * 24 * 60 * 60_000;

/** Null where the browser keeps nothing: an insecure address. */
export const openKept = () => ('caches' in globalThis ? caches.open(STORE) : null);

/** The answer kept for a question, or undefined. */
export async function kept(path: string): Promise<unknown> {
  if (isStale()) await wipe();
  const hit = await (await openKept())?.match(`/api${path}`, { ignoreVary: true });
  return hit?.json();
}

/** Nothing of his mail stays. Whoever is still writing into it writes into what is gone. */
export async function wipe(): Promise<void> {
  try {
    localStorage.removeItem(SAVED_AT);
    // Nor words typed under a conversation that no draft holds yet.
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith('jodmai.line.')) localStorage.removeItem(key);
    }
  } catch {
    // Blocked: nothing was ever kept there.
  }
  if ('caches' in globalThis) await caches.delete(STORE);
  // Drafts the server has too are copies of it. What is only here is his writing, and stays.
  if ('indexedDB' in globalThis) {
    for (const draft of await localDrafts.all()) {
      if (!draft.changed) await localDrafts.delete(draft.key);
    }
  }
}

export const contacted = () => {
  try {
    localStorage.setItem(CONTACT, String(Date.now()));
  } catch {
    // A browser that blocks its storage keeps no mail either: there is nothing to age.
  }
};

/** Whether the server has been out of reach too long for mail to stay here. */
export function isStale(): boolean {
  const last = Number(stored(CONTACT)) || Date.parse(stored(SAVED_AT) ?? '');
  return Date.now() - last > ALONE_MS;
}

/**
 * A device that is signed out. One signed out from elsewhere is left with nothing of his, what
 * was written and not sent included, and then tells the server so.
 */
export async function leaveBehind(ended: boolean): Promise<void> {
  // First: from here on nothing that is still open writes anything back.
  if (ended) noteRemoval();
  // Each on its own: one that fails leaves the other done, and nothing is said to be removed.
  const done = await Promise.allSettled([ended ? localDrafts.clear() : undefined, wipe()]);
  const failed = done.find((one) => one.status === 'rejected');
  if (failed) throw failed.reason;
  if (!ended) return;
  forgetSetup();
  // Signing in on it again, it asks again.
  localStorage.removeItem(KEEP);
  globalThis.sessionStorage?.clear();
  // A notification still on the screen names a sender and a subject.
  const registration = await globalThis.navigator?.serviceWorker?.getRegistration();
  for (const shown of (await registration?.getNotifications()) ?? []) shown.close();
  await fetch('/api/sessions/forgotten', { method: 'POST' });
}

/** Null until he has answered for this device. */
export function keeping(): boolean | null {
  const said = stored(KEEP);
  return said === null ? null : said === 'yes';
}

/** Said no, the copy goes at once. */
export async function setKeeping(keeps: boolean): Promise<void> {
  localStorage.setItem(KEEP, keeps ? 'yes' : 'no');
  for (const told of listeners) told();
  if (!keeps) await wipe();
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
  useSyncExternalStore(subscribe, () => (reachable ? null : (stored(SAVED_AT) ?? '')));

export const useOffline = () => useOfflineSince() !== null;
export const useKeeping = () => useSyncExternalStore(subscribe, keeping);
