/**
 * What setup has been told, so that it can be left for the mail and gone on with. All of it stays
 * while the page is open; what is no secret stays on this device too, and outlives a reload.
 */
import { useState } from 'react';
import type { MailState, Place } from '../../api/mail-setup.ts';
import type { Layout } from '../../layout.tsx';

type Told = {
  /** Setup was begun here and not finished: only then is anything written on the device. */
  open: boolean;
  /** The domain the server named when this was last fitted to it. */
  seen: string | null;
  step: number;
  typed: { domain: string; name: string };
  place: Place;
  byHand: boolean;
  sending: boolean;
  accountId: string;
  own: { accountId: string; bucket: string };
  receiving: string | null;
  layout: Layout;
  /** Secrets, pasted: in this page's memory only, never written anywhere. */
  token: string;
  keys: { sendToken: string; accessKeyId: string; secretAccessKey: string };
};

const NAME = 'jodmai.setup';
let told: Partial<Told> = stored();

/** Nothing, where what is kept cannot be read: the app must start all the same. */
function stored(): Partial<Told> {
  try {
    return JSON.parse(globalThis.localStorage?.getItem(NAME) ?? '{}');
  } catch {
    return {};
  }
}

function write(): void {
  if (!told.open) return;
  const { token: _, keys: __, ...plain } = told;
  localStorage.setItem(NAME, JSON.stringify(plain));
}

/** Like `useState`, for what must still be there after setup was left. */
export function useTold<K extends keyof Told>(name: K, initial: Told[K]) {
  const [value, set] = useState<Told[K]>(() => (told[name] as Told[K] | undefined) ?? initial);
  const keep = (next: Told[K]) => {
    told[name] = next;
    write();
    set(next);
  };
  return [value, keep] as const;
}

/** Fits what was kept to what the server says now; it may have been changed from elsewhere. */
export function fit(state: MailState): void {
  // Set up for another domain from somewhere else: what was told here is about the old one.
  const moved = state.domain !== null && state.domain !== told.seen;
  if (moved && told.place?.domain && told.place.domain !== state.domain) {
    told = { open: told.open, layout: told.layout };
  }
  told.seen = state.domain;
  const [first, last] = state.by === 'environment' ? [5, 7] : state.by ? [2, 7] : [2, 4];
  if (told.step !== undefined && (told.step < first || told.step > last)) delete told.step;
  if (state.made.length === 0) delete told.receiving;
  if (!state.by) told.open = true;
  write();
}

/** Whether a setup begun on this device is still to be finished. */
export const leftOpen = () => localStorage.getItem(NAME) !== null;

/** Signed out: what was pasted goes; the rest waits for the next sign-in. */
export function forgetSecrets(): void {
  delete told.token;
  delete told.keys;
}

/** Setup is finished, or he signed out: nothing of it is kept. */
export function forgetSetup(): void {
  told = {};
  localStorage.removeItem(NAME);
}
