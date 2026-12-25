import type { Addr } from '@jodmai/core/types';
import { get } from './client.ts';

export const suggestPeople = (typed: string) =>
  get<Addr[]>(`/people/suggest?q=${encodeURIComponent(typed)}`);
