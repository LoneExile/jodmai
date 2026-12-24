/** Notifications on this device: asking for them, keeping the server told, forgetting. */
import type { PushSettings } from '@jodmai/core/api';
import { dropSubscription, fetchPushKey, saveSubscription } from '../api/push.ts';

export type DeviceState =
  | { state: 'unsupported' | 'blocked' | 'off' }
  | { state: 'on'; endpoint: string; settings: PushSettings };

const canPush = () =>
  'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

async function manager(): Promise<PushManager> {
  await navigator.serviceWorker.register('/sw.js');
  return (await navigator.serviceWorker.ready).pushManager;
}

const base64url = (bytes: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');

const subscribeWith = async (publicKey: string) =>
  (await manager()).subscribe({ userVisibleOnly: true, applicationServerKey: publicKey });

/** The browser's subscription for the server's present key, told to the server again. */
async function told(): Promise<{ endpoint: string; settings: PushSettings } | null> {
  if (!canPush() || Notification.permission !== 'granted') return null;
  let subscription = await (await manager()).getSubscription();
  if (!subscription) return null;
  const { publicKey } = await fetchPushKey();
  const used = subscription.options.applicationServerKey;
  if (used && base64url(used) !== publicKey) {
    await subscription.unsubscribe();
    subscription = await subscribeWith(publicKey);
  }
  const settings = await saveSubscription(subscription.toJSON());
  return { endpoint: subscription.endpoint, settings };
}

/** Each time the app opens: the server may have forgotten this device. */
export const reregister = async (): Promise<void> => {
  await told();
};

export async function deviceState(): Promise<DeviceState> {
  if (!canPush()) return { state: 'unsupported' };
  if (Notification.permission === 'denied') return { state: 'blocked' };
  const on = await told();
  return on ? { state: 'on', ...on } : { state: 'off' };
}

export async function turnOn(): Promise<void> {
  if ((await Notification.requestPermission()) !== 'granted') return;
  await (await (await manager()).getSubscription())?.unsubscribe();
  const { publicKey } = await fetchPushKey();
  await saveSubscription((await subscribeWith(publicKey)).toJSON());
}

export async function turnOff(): Promise<void> {
  if (!canPush()) return;
  const subscription = await (await manager()).getSubscription();
  if (!subscription) return;
  await dropSubscription(subscription.endpoint);
  await subscription.unsubscribe();
}

/** On signing out: no more pushes, nothing shown or kept of the mail on this device. */
export async function forgetDevice(): Promise<void> {
  await turnOff();
  const registration = await navigator.serviceWorker?.getRegistration();
  for (const shown of (await registration?.getNotifications()) ?? []) shown.close();
  for (const name of (await window.caches?.keys()) ?? []) await window.caches.delete(name);
}
