import type { Chosen, NotifyChoice, PushSettings } from '@jodmai/core/api';
import { del, get, patch, post } from './client.ts';

export const fetchPushKey = () => get<{ publicKey: string }>('/push');
export const saveSubscription = (subscription: PushSubscriptionJSON) =>
  post<PushSettings>('/push/subscriptions', subscription);
export const changeSubscription = (endpoint: string, settings: Partial<PushSettings>) =>
  patch<PushSettings>('/push/subscriptions', { endpoint, ...settings });
export const dropSubscription = (endpoint: string) => del('/push/subscriptions', { endpoint });
export const testPush = (endpoint: string) => post('/push/test', { endpoint });
export const fetchChosen = () => get<Chosen[]>('/people');
export const chooseNotify = (personId: string, notify: NotifyChoice | null) =>
  patch(`/people/${personId}`, { notify });
