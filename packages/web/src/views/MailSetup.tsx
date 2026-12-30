/**
 * The steps of setup after the passkey: the domain, what is made at Cloudflare, the keys the app
 * keeps, checks, test mail and the layout. It can be left at any step and gone on with.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Globe } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import type { Me } from '../api/auth.ts';
import {
  fetchChecks,
  fetchDomain,
  fetchMailState,
  fetchTest,
  type MailState,
  type Place,
  saveKeys,
  startTest,
} from '../api/mail-setup.ts';
import { saveLayout } from '../api/settings.ts';
import { Alert } from '../components/Alert.tsx';
import { Button } from '../components/Button.tsx';
import { Field } from '../components/Field.tsx';
import { LAYOUTS } from '../components/LayoutButton.tsx';
import { SetupFrame } from '../components/SetupFrame.tsx';
import { asksSignIn, SignInAgain } from '../components/SignInAgain.tsx';
import { navigate } from '../navigate.ts';
import { clock } from './desk/format.ts';
import { CloudflareStep } from './setup/Cloudflare.tsx';
import { Actions, DeleteToken, Head, Lines, Outside, ROUTING_PAGE, said } from './setup/Parts.tsx';
import { fit, forgetSetup, useTold } from './setup/progress.ts';
import { NewSignIn, WHY } from './setup/SignIn.tsx';

const NOTE = 'About ten minutes. You can stop and come back.';
const NOT_NOW = 'Not now, go to my mail';
const toMail = () => navigate('/');

function DomainStep({
  place,
  local,
  onDone,
}: {
  place: Place;
  local: string;
  onDone(place: Place): void;
}) {
  const [typed, setTyped] = useTold('typed', {
    domain: place.domain,
    name: place.address.split('@')[0] || local,
  });
  const { domain, name } = typed;
  const lookup = useMutation({ mutationFn: fetchDomain });
  const elsewhere = lookup.data?.elsewhere;
  const next = () => {
    const at = domain.trim().toLowerCase();
    onDone({ domain: at, address: `${name.trim().toLowerCase()}@${at}` });
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    lookup.mutate(domain.trim().toLowerCase(), {
      onSuccess: (seen) => {
        if (!seen.elsewhere) next();
      },
    });
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <Head title="Which domain is your mail on?">
        The domain must use Cloudflare DNS. A domain or subdomain that receives no mail yet is the
        easiest.
      </Head>
      <Field
        label="Domain"
        hint="Such as example.com, or a subdomain of yours."
        value={domain}
        onChange={(event) => {
          setTyped({ ...typed, domain: event.target.value });
          lookup.reset();
        }}
        autoCapitalize="none"
        spellCheck={false}
        required
      />
      <Field
        label="Name before the @"
        hint={`Your address: ${name || 'name'}@${domain || 'your domain'}`}
        value={name}
        onChange={(event) => setTyped({ ...typed, name: event.target.value })}
        autoCapitalize="none"
        spellCheck={false}
        required
      />
      {elsewhere && (
        <section className="flex flex-col gap-2 rounded-lg bg-accent-soft p-4">
          <p className="flex items-center gap-2 text-ui font-semibold">
            <Globe className="size-5 text-accent" aria-hidden="true" />
            This domain already receives mail
          </p>
          <p className="text-small">
            Mail for {domain} goes to {lookup.data?.mx.join(', ')} today. Setup does not move it.
            Choose a domain or subdomain that receives no mail yet, or go on to see the choices.
          </p>
          <Button variant="secondary" className="self-start" onClick={next}>
            See what is there
          </Button>
        </section>
      )}
      {lookup.isError && <Alert>{said(lookup.error)}</Alert>}
      <Actions>
        <Button type="submit" disabled={lookup.isPending || elsewhere}>
          Continue
        </Button>
      </Actions>
    </form>
  );
}

function KeysStep({
  place,
  accountId,
  bucket,
  byHand,
  sending,
  onDone,
  onBack,
}: {
  place: Place;
  /** Empty where setup did not say it. */
  accountId: string;
  bucket: string;
  byHand: boolean;
  /** By hand it is the owner's to say: an empty token only receives. */
  sending: boolean;
  onDone(sends: boolean): void;
  onBack(): void;
}) {
  const [keys, setKeys] = useTold('keys', {
    sendToken: '',
    accessKeyId: '',
    secretAccessKey: '',
  });
  // By hand, the account and the bucket are his to say.
  const [own, setOwn] = useTold('own', { accountId: '', bucket });
  const save = useMutation({
    mutationFn: saveKeys,
    onSuccess: () => {
      // The server has them now, sealed.
      setKeys({ sendToken: '', accessKeyId: '', secretAccessKey: '' });
      onDone(keys.sendToken !== '');
    },
    gcTime: 0,
  });
  const set = (name: keyof typeof keys) => (event: { target: { value: string } }) =>
    setKeys({ ...keys, [name]: event.target.value.trim() });
  const say = (name: keyof typeof own) => (event: { target: { value: string } }) =>
    setOwn({ ...own, [name]: event.target.value.trim() });
  const where = accountId ? { accountId, bucket } : own;
  const secret = { type: 'password', autoComplete: 'off', spellCheck: false, required: true };
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate({ ...place, ...keys, ...where });
      }}
      className="flex flex-col gap-4"
    >
      <Head title="The keys the app keeps">
        One bucket to read and write{sending || byHand ? ', and sending mail' : ''}: a key that
        reaches further is turned down. They are stored encrypted on your server.
      </Head>
      {byHand && (
        <ol className="list-decimal pl-5 text-small">
          <li>Create an R2 bucket named {bucket}.</li>
          <li>
            Give it two lifecycle rules: delete under done/ after 30 days and under outbox/ after
            90. Nothing may delete under inbound/.
          </li>
          <li>
            Deploy the Worker (dist/worker.js) as jodmai-door, bound to the bucket as BUCKET, run
            every 15 minutes.
          </li>
          <li>
            Turn on Email Routing for {place.domain}, and send {place.address} to the Worker.
          </li>
          <li>Turn on Email Sending for {place.domain}.</li>
        </ol>
      )}
      {!accountId && (
        <>
          <Field
            label="Account ID"
            hint="Shown on the overview page of your Cloudflare account."
            value={own.accountId}
            onChange={say('accountId')}
            spellCheck={false}
            required
          />
          <Field
            label="Bucket"
            hint="Where the Worker keeps arriving mail."
            value={own.bucket}
            onChange={say('bucket')}
            spellCheck={false}
            required
          />
        </>
      )}
      <NewSignIn pasted={keys.sendToken + keys.accessKeyId + keys.secretAccessKey !== ''}>
        <div className="flex flex-col gap-4">
          {(sending || byHand) && (
            <Field
              label="Email sending token"
              hint={
                byHand
                  ? 'Account permission Email Sending: Edit, alone. It can send as any domain of the account. Leave empty to only receive.'
                  : 'Account permission Email Sending: Edit, alone. It can send as any domain of the account.'
              }
              value={keys.sendToken}
              onChange={set('sendToken')}
              {...secret}
              required={!byHand}
            />
          )}
          <Field
            label="Storage access key"
            hint="Of an R2 token."
            value={keys.accessKeyId}
            onChange={set('accessKeyId')}
            {...secret}
          />
          <Field
            label="Storage secret"
            hint={`R2 token with Object Read and Write on the ${where.bucket} bucket.`}
            value={keys.secretAccessKey}
            onChange={set('secretAccessKey')}
            {...secret}
          />
        </div>
      </NewSignIn>
      {save.isError &&
        (asksSignIn(save.error) ? (
          <SignInAgain why={WHY} onDone={() => save.mutate(save.variables)} />
        ) : (
          <Alert>{said(save.error)}</Alert>
        ))}
      <Actions onBack={onBack}>
        <Button type="submit" disabled={save.isPending}>
          Continue
        </Button>
      </Actions>
    </form>
  );
}

const CHECKS: Record<string, string> = {
  mx: 'MX records',
  spf: 'SPF',
  dkim: 'DKIM',
  dmarc: 'DMARC',
  bucket: 'Storage bucket',
  worker: 'Worker version',
};

function ChecksStep({ onDone, onBack }: { onDone(): void; onBack?: () => void }) {
  const checks = useQuery({
    queryKey: ['mail-checks'],
    queryFn: fetchChecks,
    refetchInterval: 30_000,
  });
  return (
    <>
      <Head title="Checking your domain">
        Each line is a real lookup. You can leave this open; it checks again every 30 seconds.
      </Head>
      {checks.data && (
        <Lines
          lines={checks.data.map((check) => ({
            name: CHECKS[check.id] ?? check.id,
            done: check.ok,
            detail: check.detail,
          }))}
        />
      )}
      {checks.isPending && <p className="text-small text-text-muted">Looking…</p>}
      {checks.isError && <Alert>{said(checks.error)}</Alert>}
      <Actions {...(onBack && { onBack })}>
        <Button onClick={onDone}>Continue</Button>
        <Button variant="link" onClick={() => checks.refetch()}>
          Check again
        </Button>
      </Actions>
    </>
  );
}

function TestStep({
  address,
  sending,
  onDone,
  onBack,
}: {
  address: string;
  sending: boolean;
  onDone(): void;
  onBack(): void;
}) {
  const start = useMutation({ mutationFn: startTest, onSuccess: () => test.refetch() });
  const test = useQuery({
    queryKey: ['mail-test'],
    queryFn: fetchTest,
    refetchInterval: 3000,
    gcTime: 0,
  });
  const { since, sent, arrived, elsewhere, problem, onlyVerified } = test.data ?? {};
  const seconds =
    sent && arrived
      ? Math.max(1, Math.round((Date.parse(arrived) - Date.parse(sent)) / 1000))
      : null;
  const passed = !!elsewhere && (!sending || !!arrived);
  const out = [
    {
      name: 'Sent from your server',
      done: !!sent,
      detail: sent
        ? `A test mail left at ${clock(sent)}`
        : (problem ?? (since ? 'On its way' : 'Not sent yet')),
    },
    {
      name: 'Arrived back',
      done: !!arrived,
      detail: arrived
        ? `Received through Cloudflare${seconds ? ` after ${seconds} ${seconds === 1 ? 'second' : 'seconds'}` : ''}`
        : 'Waiting for it',
    },
  ];
  return (
    <>
      <Head title={sending ? 'Test it both ways' : 'Test that mail arrives'}>
        {sending ? 'One mail out, one mail in.' : 'One mail in, from an account elsewhere.'}
      </Head>
      <Lines
        lines={[
          ...(sending ? out : []),
          {
            name: 'Send one from anywhere else',
            done: !!elsewhere,
            detail: elsewhere ? 'One has arrived' : `Write to ${address} from another account`,
          },
        ]}
      />
      {onlyVerified && (
        <p className="rounded-lg bg-warn-soft p-3 text-small">
          Cloudflare’s free plan sends only to addresses you have verified. Add {address} under{' '}
          <Outside href={ROUTING_PAGE}>Email Routing, Destination addresses</Outside>. Cloudflare
          mails it a link: <Outside href="/inbox">open your mail</Outside>, follow the link, then
          send the test again.
        </p>
      )}
      {start.isError && <Alert>{said(start.error)}</Alert>}
      {passed && <DeleteToken />}
      <Actions onBack={onBack}>
        {since ? (
          <>
            <Button onClick={onDone} disabled={!passed}>
              Continue
            </Button>
            <Button variant="link" onClick={() => start.mutate()} disabled={start.isPending}>
              {sending ? 'Send test again' : 'Wait again'}
            </Button>
          </>
        ) : (
          <Button onClick={() => start.mutate()} disabled={start.isPending}>
            {sending ? 'Send a test mail' : 'Start waiting'}
          </Button>
        )}
        {!passed && (
          <Button variant="link" onClick={onDone}>
            Finish later
          </Button>
        )}
      </Actions>
    </>
  );
}

function LayoutStep({ onBack }: { onBack(): void }) {
  const queries = useQueryClient();
  const [layout, setLayout] = useTold('layout', 'desk');
  const save = useMutation({
    mutationFn: saveLayout,
    onSuccess: async () => {
      await queries.invalidateQueries({ queryKey: ['settings'] });
      forgetSetup();
      navigate('/', { replace: true });
    },
  });
  return (
    <>
      <Head title="Choose your layout">The same mail either way. Settings changes it later.</Head>
      <DeleteToken />
      <fieldset className="grid gap-3 sm:grid-cols-2">
        <legend className="sr-only">Layout</legend>
        {(Object.keys(LAYOUTS) as (keyof typeof LAYOUTS)[]).map((name) => (
          <label
            key={name}
            className="flex cursor-pointer flex-col gap-1 rounded-lg border border-line-strong p-4 has-checked:border-accent has-checked:bg-accent-soft"
          >
            <span className="flex items-center gap-2 text-ui font-semibold">
              <input
                type="radio"
                name="layout"
                className="size-4 accent-accent"
                checked={layout === name}
                onChange={() => setLayout(name)}
              />
              {LAYOUTS[name].name}
            </span>
            <span className="text-small text-text-muted">{LAYOUTS[name].says}</span>
          </label>
        ))}
      </fieldset>
      {save.isError && <Alert>{said(save.error)}</Alert>}
      <Actions onBack={onBack}>
        <Button onClick={() => save.mutate(layout)} disabled={save.isPending}>
          Open your mail
        </Button>
      </Actions>
    </>
  );
}

function Steps({ me, state }: { me: Me; state: MailState }) {
  const managed = state.by === 'environment';
  useState(() => fit(state));
  const [step, setStep] = useTold('step', state.by ? 5 : state.made.length > 0 ? 3 : 2);
  const [place, setPlace] = useTold('place', {
    domain: state.domain ?? '',
    address: state.address ?? '',
  });
  const [token, setToken] = useTold('token', '');
  const [accountId, setAccountId] = useTold('accountId', '');
  const [byHand, setByHand] = useTold('byHand', false);
  const [sending, setSending] = useTold('sending', state.sending);
  const local =
    me.name
      .split(/\s+/)[0]
      ?.toLowerCase()
      .replace(/[^a-z\d._-]/g, '') || 'me';
  return (
    <SetupFrame step={step} note={NOTE} onLeave={toMail} {...(!state.by && { leave: NOT_NOW })}>
      {step === 2 && (
        <DomainStep
          place={place}
          local={local}
          onDone={(next) => {
            setPlace(next);
            setStep(3);
          }}
        />
      )}
      {step === 3 && (
        <CloudflareStep
          place={place}
          token={token}
          onToken={setToken}
          made={state.made}
          onDone={(account, sends) => {
            setAccountId(account);
            setSending(sends);
            setByHand(false);
            setStep(4);
          }}
          onHand={() => {
            setByHand(true);
            setStep(4);
          }}
          onBack={() => setStep(2)}
        />
      )}
      {step === 4 && (
        <KeysStep
          place={place}
          accountId={accountId}
          bucket={state.bucket}
          byHand={byHand}
          sending={sending}
          onDone={(sends) => {
            setSending(sends);
            setStep(5);
          }}
          onBack={() => setStep(3)}
        />
      )}
      {step === 5 && (
        <ChecksStep onDone={() => setStep(6)} {...(!managed && { onBack: () => setStep(3) })} />
      )}
      {step === 6 && (
        <TestStep
          address={place.address}
          sending={sending}
          onDone={() => setStep(7)}
          onBack={() => setStep(5)}
        />
      )}
      {step === 7 && <LayoutStep onBack={() => setStep(6)} />}
    </SetupFrame>
  );
}

export function MailSetup({ me }: { me: Me }) {
  const state = useQuery({
    queryKey: ['mail-setup'],
    queryFn: fetchMailState,
    staleTime: Infinity,
    // Asked anew each time setup is opened.
    gcTime: 0,
  });
  if (state.data) return <Steps me={me} state={state.data} />;
  return (
    <main className="flex min-h-full flex-col items-center justify-center gap-3 p-4">
      {state.isError ? (
        <Alert>{said(state.error)}</Alert>
      ) : (
        <p className="text-text-muted">Loading…</p>
      )}
      <Button variant="link" onClick={toMail}>
        {NOT_NOW}
      </Button>
    </main>
  );
}
