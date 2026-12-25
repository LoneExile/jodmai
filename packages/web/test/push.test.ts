/** What was chosen for this device's notifications, when the server has forgotten the device. */
import { afterAll, describe, expect, it, vi } from 'vitest';
import { choose, reregister, turnOn } from '../src/pwa/push.ts';

const DEFAULTS = { preview: 'full', showCodes: false };
const subscription = {
  endpoint: 'https://push.example/1',
  options: {},
  toJSON: () => ({ endpoint: 'https://push.example/1' }),
  unsubscribe: async () => true,
};
const manager = {
  getSubscription: async () => subscription,
  subscribe: async () => subscription,
};
const kept = new Map<string, string>();
/** What the last registration was told. */
let registered: object = {};

vi.stubGlobal('localStorage', {
  getItem: (key: string) => kept.get(key) ?? null,
  setItem: (key: string, value: string) => kept.set(key, value),
});
vi.stubGlobal('window', { PushManager: true, Notification: true });
vi.stubGlobal('Notification', {
  permission: 'granted',
  requestPermission: async () => 'granted',
});
vi.stubGlobal('navigator', {
  serviceWorker: {
    register: async () => {},
    ready: Promise.resolve({ pushManager: manager }),
  },
});
// A server with no memory: a registration gets what it says, or else the defaults.
vi.stubGlobal('fetch', async (path: string, init?: { method: string; body: string }) => {
  if (path === '/api/push') return Response.json({ publicKey: 'key' });
  const { preview, showCodes } = JSON.parse(init?.body ?? '{}');
  if (init?.method === 'POST') registered = JSON.parse(init.body);
  return Response.json({
    ...DEFAULTS,
    ...(preview && { preview }),
    ...(showCodes && { showCodes }),
  });
});
afterAll(() => vi.unstubAllGlobals());

describe('the choices for a device', () => {
  it('go with each registration, so that a forgetful server shows no more than chosen', async () => {
    await turnOn();
    expect(registered).toEqual({ endpoint: subscription.endpoint });
    await choose(subscription.endpoint, { preview: 'minimal' });
    await reregister();
    expect(registered).toMatchObject({ preview: 'minimal', showCodes: false });
    await turnOn();
    expect(registered).toMatchObject({ preview: 'minimal' });
  });
});
