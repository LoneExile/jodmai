import type { PushSettings } from '@jodmai/core/api';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, BellOff, Info, Send } from 'lucide-react';
import { explain } from '../../api/errors.ts';
import { chooseNotify, fetchChosen, testPush } from '../../api/push.ts';
import { Alert } from '../../components/Alert.tsx';
import { Button } from '../../components/Button.tsx';
import { NotifyChoice } from '../../components/NotifyChoice.tsx';
import { choose, deviceState, turnOff, turnOn } from '../../pwa/push.ts';
import { Avatar } from '../desk/Avatar.tsx';

const PREVIEWS = [
  ['full', 'Sender and subject', 'A sign-in code is not shown unless you allow it below.'],
  [
    'minimal',
    'New mail only',
    'Only “New mail” or “New mail from a new sender”. No name, subject or code.',
  ],
] as const;

const RINGS = [
  'People, and replies in conversations you wrote in',
  'New senders, marked “new sender”',
  'Sign-in codes, security notices and deadline mail',
];

const STATUS = {
  on: 'On. Allowed by the browser.',
  off: 'Off',
  blocked: 'The browser blocks notifications from this site. Allow them in its site settings.',
  unsupported: 'This browser cannot show notifications.',
};

function ThisDevice() {
  const queryClient = useQueryClient();
  const device = useQuery({ queryKey: ['push'], queryFn: deviceState });
  const again = () => queryClient.invalidateQueries({ queryKey: ['push'] });
  const toggle = useMutation({
    mutationFn: (on: boolean) => (on ? turnOn() : turnOff()),
    onSettled: again,
  });
  const change = useMutation({
    mutationFn: ({ endpoint, ...settings }: Partial<PushSettings> & { endpoint: string }) =>
      choose(endpoint, settings),
    onSettled: again,
  });
  const test = useMutation({ mutationFn: testPush });

  const state = device.data?.state;
  const on = device.data?.state === 'on' ? device.data : null;
  const failed = device.error ?? toggle.error ?? change.error ?? test.error;
  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h2 className="font-semibold">Notifications on this device</h2>
          <p className="text-small text-text-muted">{state ? STATUS[state] : 'Loading…'}</p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={on !== null}
          aria-label="Notifications on this device"
          disabled={state !== 'on' && state !== 'off'}
          onClick={() => toggle.mutate(on === null)}
          className="group flex h-7 w-12 shrink-0 items-center rounded-full bg-line-strong p-0.5 aria-checked:bg-accent disabled:opacity-50"
        >
          <span className="size-6 rounded-full bg-bg-raised shadow-sm transition-transform group-aria-checked:translate-x-5" />
        </button>
      </div>
      {failed && <Alert>{why(failed)}</Alert>}
      {state === 'off' && (
        <div className="rounded-lg bg-warn-soft p-4">
          <h3 className="flex items-center gap-2 font-semibold text-warn">
            <Info className="size-4" aria-hidden="true" />
            Off on this device
          </h3>
          <p className="mb-3 text-small">
            New mail still arrives, but this device will not tell you. Your other devices are not
            affected.
          </p>
          <Button disabled={toggle.isPending} onClick={() => toggle.mutate(true)}>
            Turn on
          </Button>
        </div>
      )}
      <fieldset disabled={!on} className="flex flex-col gap-2 disabled:opacity-50">
        <legend className="mb-2 font-semibold">Lock screen shows, on this device</legend>
        {PREVIEWS.map(([preview, name, note]) => (
          <label
            key={preview}
            className="flex gap-3 rounded-lg border border-line p-3 has-checked:border-accent"
          >
            <input
              type="radio"
              name="preview"
              checked={(on?.settings.preview ?? 'full') === preview}
              onChange={() => on && change.mutate({ endpoint: on.endpoint, preview })}
              className="mt-1 size-4 accent-accent"
            />
            <span>
              <span className="block font-semibold">{name}</span>
              <span className="text-small text-text-muted">{note}</span>
            </span>
          </label>
        ))}
        <label className="flex gap-3 px-3 py-2">
          <input
            type="checkbox"
            checked={on?.settings.showCodes ?? false}
            disabled={on?.settings.preview === 'minimal'}
            onChange={(event) =>
              on && change.mutate({ endpoint: on.endpoint, showCodes: event.target.checked })
            }
            className="mt-1 size-4 accent-accent"
          />
          <span>
            <span className="block font-semibold">Show sign-in codes</span>
            <span className="text-small text-text-muted">
              Off: the alert says who sent a code, not the code itself.
            </span>
          </span>
        </label>
      </fieldset>
      <div className="flex flex-wrap items-center gap-3">
        <Button
          variant="secondary"
          disabled={!on || test.isPending}
          onClick={() => on && test.mutate(on.endpoint)}
        >
          <Send className="size-4" aria-hidden="true" />
          Send test notification
        </Button>
        {test.isSuccess && (
          <p role="status" className="text-small text-text-muted">
            Sent.
          </p>
        )}
      </div>
      <div className="flex gap-3 rounded-lg bg-accent-soft p-4">
        <Info className="size-5 shrink-0 text-accent" aria-hidden="true" />
        <div>
          <h3 className="font-semibold">On a phone, install Jodmai first</h3>
          <p className="text-small">
            Add it to the home screen, then allow notifications when asked.
          </p>
        </div>
      </div>
    </div>
  );
}

function Senders() {
  const queryClient = useQueryClient();
  const chosen = useQuery({ queryKey: ['people', 'notify'], queryFn: fetchChosen });
  const choose = useMutation({
    mutationFn: ({ id, notify }: { id: string; notify: 'always' | 'never' | null }) =>
      chooseNotify(id, notify),
    onSettled: () =>
      Promise.all(
        ['people', 'message'].map((key) => queryClient.invalidateQueries({ queryKey: [key] })),
      ),
  });
  return (
    <section aria-label="Senders you set">
      <h2 className="mb-2 font-semibold">Senders you set</h2>
      {choose.isError && <Alert>{explain(choose.error)}</Alert>}
      <ul>
        {chosen.data?.map((sender) => (
          <li
            key={sender.id}
            className="flex flex-wrap items-center gap-3 border-b border-line py-2"
          >
            <Avatar name={sender.name || sender.address} />
            <div className="min-w-0 flex-1">
              <p className="truncate font-semibold">{sender.name || sender.address}</p>
              <p className="truncate text-small text-text-muted">{sender.address}</p>
            </div>
            <NotifyChoice
              label={`Notify about ${sender.name || sender.address}`}
              value={sender.notify}
              onChoose={(notify) => choose.mutate({ id: sender.id, notify })}
            />
          </li>
        ))}
      </ul>
      <p className="mt-2 text-caption text-text-muted">
        {chosen.data?.length === 0 && 'None yet. '}Set this from the menu of a conversation.
        “Default” follows the rules above.
      </p>
    </section>
  );
}

/** `explain` words a browser's refusal for passkeys; here it is notifications it refused. */
const why = (error: unknown) =>
  error instanceof DOMException
    ? 'This browser would not turn notifications on. A private window cannot; else check what it allows for this site.'
    : explain(error);

export function Notifications() {
  return (
    <div className="max-w-5xl p-4 md:p-10">
      <h1 className="text-title font-bold">Notifications</h1>
      <p className="mb-8 text-text-muted">
        Missing a mail should never be a surprise. When it might matter, Jodmai notifies.
      </p>
      <div className="grid items-start gap-10 lg:grid-cols-2">
        <ThisDevice />
        <div className="flex flex-col gap-6">
          <section aria-label="What notifies you" className="rounded-lg bg-bg-subtle p-4">
            <h2 className="mb-3 font-semibold">What notifies you</h2>
            <ul className="flex flex-col gap-2 text-small">
              {RINGS.map((line) => (
                <li key={line} className="flex gap-3">
                  <Bell className="size-4 shrink-0 text-accent" aria-hidden="true" />
                  {line}
                </li>
              ))}
              <li className="flex gap-3">
                <BellOff className="size-4 shrink-0 text-text-muted" aria-hidden="true" />
                Quiet: newsletters, marketing, other automatic mail, and strangers that look like
                spam or a trick
              </li>
            </ul>
            <p className="mt-3 text-caption text-text-muted">
              When unsure, it notifies. A known sender that fails the sender check still notifies,
              marked “unverified sender”.
            </p>
          </section>
          <Senders />
        </div>
      </div>
    </div>
  );
}
