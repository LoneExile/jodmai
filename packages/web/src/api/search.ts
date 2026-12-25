import type { SearchPage } from '@jodmai/core/api';
import { useSyncExternalStore } from 'react';
import { get } from './client.ts';

/** What is searched for: the same in both layouts, and still there after a reload. */
const KEY = 'jodmai.search';
const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export function searchFor(q: string): void {
  if (q) sessionStorage.setItem(KEY, q);
  else sessionStorage.removeItem(KEY);
  for (const listener of listeners) listener();
}

export const useSearch = () =>
  useSyncExternalStore(subscribe, () => sessionStorage.getItem(KEY) ?? '');

export const searchMail = (q: string, cursor: string | null) => {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return get<SearchPage>(`/search?${new URLSearchParams({ q, tz, ...(cursor && { cursor }) })}`);
};
