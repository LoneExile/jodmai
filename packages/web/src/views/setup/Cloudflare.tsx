/**
 * Step 4: what the token needs, what setup will make and what stays untouched, and undo. Nothing
 * is made before a button says so.
 */
import { useMutation, useQuery } from '@tanstack/react-query';
import { type FormEvent, type ReactNode, useState } from 'react';
import {
  applyMail,
  applyUndo,
  type Part,
  type Place,
  type Plan,
  planMail,
  planUndo,
  type Undo,
} from '../../api/mail-setup.ts';
import { Alert } from '../../components/Alert.tsx';
import { Button } from '../../components/Button.tsx';
import { Field } from '../../components/Field.tsx';
import { asksSignIn, SignInAgain } from '../../components/SignInAgain.tsx';
import { Actions, Head, Outside, said } from './Parts.tsx';
import { useTold } from './progress.ts';
import { NewSignIn, WHY } from './SignIn.tsx';

function Rights({ domain }: { domain: string }) {
  return (
    <div className="flex flex-col gap-1 text-small">
      <p className="font-semibold">Give the token these, and nothing more:</p>
      <ul className="list-disc pl-5">
        <li>On the zone of {domain} alone: Zone: Read, DNS: Read, Email Routing Rules: Edit.</li>
        <li>
          On your account alone: Workers R2 Storage: Edit, Workers Scripts: Edit; and to send,
          Queues: Edit, Email Sending: Edit.
        </li>
      </ul>
      <p className="text-text-muted">
        Email Sending is a right on the whole account: Cloudflare cannot limit it to one domain.
      </p>
      <p className="text-text-muted">
        Cloudflare has no list of a token’s own rights, so setup only tries to read things the token
        must not reach, and cannot check every right.
      </p>
    </div>
  );
}

function List({ title, lines }: { title: string; lines: string[] }) {
  return lines.length === 0 ? null : (
    <section aria-label={title} className="flex flex-col gap-1">
      <h2 className="text-ui font-semibold">{title}</h2>
      <ul className="list-disc pl-5 text-small break-words">
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </section>
  );
}

/** A plan, with what stands in its way. `onMake` is offered only when nothing does. */
function Shown({
  plan,
  ticked,
  onTick,
  onAgain,
  busy,
  onMake,
}: {
  plan: Plan;
  ticked: ReadonlySet<string>;
  onTick(id: string, on: boolean): void;
  onAgain(): void;
  busy: boolean;
  onMake(): void;
}) {
  const { rights, stops, byHand, confirms, steps, untouched } = plan;
  const make = steps.filter((step) => step.action !== 'keep');
  const blocked =
    rights.missing.length > 0 ||
    rights.extra.length > 0 ||
    stops.length > 0 ||
    byHand !== null ||
    confirms.some((one) => !ticked.has(one.id));
  return (
    <div className="flex flex-col gap-4">
      {rights.missing.length > 0 && (
        <Alert>{`The token also needs: ${rights.missing.join(', ')}.`}</Alert>
      )}
      {rights.extra.length > 0 && (
        <Alert>
          {`This token reaches too far: ${rights.extra.join(', ')}. Make one with only what is listed above.`}
        </Alert>
      )}
      {stops.map((stop) => (
        <section key={stop.id} className="flex flex-col gap-2 rounded-lg bg-warn-soft p-4">
          <p className="text-ui font-semibold">{stop.title}</p>
          <ul className="list-disc pl-5 text-small">
            {stop.choices.map((choice) => (
              <li key={choice}>{choice}</li>
            ))}
          </ul>
        </section>
      ))}
      {byHand && (
        <section
          aria-label="To do by hand"
          className="flex flex-col gap-2 rounded-lg bg-accent-soft p-4"
        >
          <p className="text-ui font-semibold">{byHand.title}</p>
          <ul className="list-disc pl-5 text-small break-words">
            {byHand.how.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          <p className="text-small">
            <Outside href={byHand.link}>Open this page at Cloudflare</Outside>
          </p>
          <p role="status" className="text-small text-text-muted">
            Waiting; checked again every 15 seconds.
          </p>
        </section>
      )}
      <List title="Will be made" lines={make.map((step) => step.title)} />
      <List
        title="Made already"
        lines={steps.filter((step) => step.action === 'keep').map((step) => step.title)}
      />
      {untouched.length > 0 && (
        <details className="rounded-lg border border-line p-3">
          <summary className="cursor-pointer text-ui font-semibold">
            Stays untouched ({untouched.length})
          </summary>
          <ul className="mt-2 list-disc pl-5 text-small break-all">
            {untouched.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </details>
      )}
      {confirms.map((one) => (
        <div key={one.id} className="flex flex-col gap-2 rounded-lg bg-warn-soft p-4">
          <label className="flex gap-3 text-ui font-semibold">
            <input
              type="checkbox"
              className="mt-1 size-4 shrink-0 accent-accent"
              checked={ticked.has(one.id)}
              onChange={(event) => onTick(one.id, event.target.checked)}
            />
            {one.title}
          </label>
          <ul className="list-disc pl-8 text-small break-words">
            {one.detail.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      ))}
      <div className="flex flex-wrap items-center gap-4">
        {make.length > 0 && (
          <Button onClick={onMake} disabled={busy || blocked}>
            Make these
          </Button>
        )}
        <Button variant="link" onClick={onAgain} disabled={busy}>
          Check again
        </Button>
      </div>
    </div>
  );
}

/** One part: shows its plan, makes it, and calls `onDone` when nothing is left to make. */
function PartStep({
  place,
  part,
  token,
  onDone,
  children,
}: {
  place: Place;
  part: Part;
  token: string;
  onDone(accountId: string): void;
  /** Offered beside the plan. */
  children?: ReactNode;
}) {
  const [asked, setAsked] = useState(false);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const ask = { ...place, part, token, confirmed: [...ticked] };
  const plan = useQuery({
    queryKey: ['mail-plan', part, place.domain, place.address],
    queryFn: () => planMail({ ...ask, confirmed: [] }),
    enabled: asked && token !== '',
    // Routing switched on by hand is seen without a click, for as long as the sign-in lasts.
    refetchInterval: (query) =>
      query.state.data?.byHand && !asksSignIn(query.state.error) ? 15_000 : false,
    gcTime: 0,
  });
  const make = useMutation({
    mutationFn: applyMail,
    onSettled: () => plan.refetch(),
    gcTime: 0,
  });
  const done =
    plan.data &&
    plan.data.byHand === null &&
    plan.data.stops.length === 0 &&
    plan.data.steps.every((step) => step.action === 'keep') &&
    plan.data.rights.missing.length === 0;
  return (
    <div className="flex flex-col gap-4">
      {!asked && (
        <Button className="self-start" onClick={() => setAsked(true)} disabled={token === ''}>
          Show what it will do
        </Button>
      )}
      {plan.isFetching && !plan.data && (
        <p role="status" className="text-small text-text-muted">
          Looking at your account…
        </p>
      )}
      {plan.data && (
        <Shown
          plan={plan.data}
          ticked={ticked}
          onTick={(id, on) => {
            const next = new Set(ticked);
            if (on) next.add(id);
            else next.delete(id);
            setTicked(next);
          }}
          onAgain={() => plan.refetch()}
          busy={make.isPending}
          onMake={() => make.mutate(ask)}
        />
      )}
      {make.isPending && (
        <p role="status" className="text-small text-text-muted">
          Making it at Cloudflare…
        </p>
      )}
      {/* One question is enough: where making asks it, its answer goes on to make. */}
      {plan.isError &&
        !(asksSignIn(plan.error) && asksSignIn(make.error)) &&
        (asksSignIn(plan.error) ? (
          <SignInAgain why={WHY} onDone={() => void plan.refetch()} />
        ) : (
          <Alert>{said(plan.error)}</Alert>
        ))}
      {make.isError &&
        (asksSignIn(make.error) ? (
          // He has said yes to the list once: it goes on from there.
          <SignInAgain why={WHY} onDone={() => make.mutate(make.variables)} />
        ) : (
          <Alert>{`${said(make.error)} What is listed as made already is in place.`}</Alert>
        ))}
      <div className="flex flex-wrap items-center gap-4">
        {done && <Button onClick={() => onDone(plan.data?.accountId ?? '')}>Continue</Button>}
        {children}
      </div>
    </div>
  );
}

function UndoStep({ token, onClose }: { token: string; onClose(): void }) {
  const look = useMutation({ mutationFn: planUndo, gcTime: 0 });
  const remove = useMutation({ mutationFn: applyUndo, gcTime: 0 });
  const shown: Undo | undefined = remove.data ?? look.data;
  return (
    <section aria-label="Undo setup" className="flex flex-col gap-3 border-t border-line pt-4">
      <h2 className="text-heading font-bold">Undo setup</h2>
      <p className="text-small text-text-muted">
        Removes only what this app made and has on record. Nothing else.
      </p>
      {!shown && (
        <Button
          variant="secondary"
          className="self-start"
          disabled={token === '' || look.isPending}
          onClick={() => look.mutate(token)}
        >
          Show what undo removes
        </Button>
      )}
      {shown && (
        <>
          <List
            title={remove.data ? 'Removed' : 'Will be removed'}
            lines={shown.removals.filter((one) => one.remove).map((one) => one.title)}
          />
          <section aria-label="Stays" className="flex flex-col gap-1">
            <h3 className="text-ui font-semibold">Stays</h3>
            <ul className="list-disc pl-5 text-small break-words">
              {[...shown.removals.filter((one) => !one.remove), ...shown.stays].map((one) => (
                <li key={one.title}>
                  <span className="font-semibold">{one.title}.</span> {one.why}{' '}
                  {one.link && <Outside href={one.link}>By hand</Outside>}
                </li>
              ))}
            </ul>
          </section>
          <p className="text-small">
            The keys you made for the app are yours to delete at Cloudflare.
          </p>
        </>
      )}
      {look.isError &&
        (asksSignIn(look.error) ? (
          <SignInAgain why={WHY} onDone={() => look.mutate(token)} />
        ) : (
          <Alert>{said(look.error)}</Alert>
        ))}
      {remove.isError &&
        (asksSignIn(remove.error) ? (
          <SignInAgain why={WHY} onDone={() => remove.mutate(token)} />
        ) : (
          <Alert>{said(remove.error)}</Alert>
        ))}
      <div className="flex gap-4">
        {shown && !remove.data && shown.removals.some((one) => one.remove) && (
          <Button onClick={() => remove.mutate(token)} disabled={remove.isPending}>
            Remove these
          </Button>
        )}
        <Button variant="link" onClick={onClose}>
          Close
        </Button>
      </div>
    </section>
  );
}

export function CloudflareStep({
  place,
  token,
  onToken,
  made,
  onDone,
  onHand,
  onBack,
}: {
  place: Place;
  /** Kept here and in this page's memory only. */
  token: string;
  onToken(token: string): void;
  /** What setup has made already, by name. */
  made: string[];
  onDone(accountId: string, sending: boolean): void;
  onHand(): void;
  onBack(): void;
}) {
  const [receiving, setReceiving] = useTold('receiving', null);
  const [undo, setUndo] = useState(false);
  const submit = (event: FormEvent) => event.preventDefault();
  return (
    <>
      <Head title="Connect Cloudflare">
        Paste a one-time token. It is used for this and not kept. Nothing is made until you have
        seen the list.
      </Head>
      {made.length > 0 && receiving === null && (
        <p className="rounded-lg bg-warn-soft p-3 text-small">
          Setup has made part of this already: {made.join(', ')}. Paste the token to go on, or undo
          it.
        </p>
      )}
      <Rights domain={place.domain} />
      <NewSignIn pasted={token !== ''}>
        <form onSubmit={submit} className="flex flex-col gap-4">
          <Field
            label="API token"
            hint="Create it in Cloudflare, My Profile, API Tokens. Delete it there when you are done."
            type="password"
            value={token}
            onChange={(event) => onToken(event.target.value.trim())}
            autoComplete="off"
            spellCheck={false}
            required
          />
        </form>
      </NewSignIn>
      {receiving === null ? (
        <>
          <h2 className="text-heading font-bold">Receiving</h2>
          <PartStep
            key={`receiving ${token}`}
            place={place}
            part="receiving"
            token={token}
            onDone={setReceiving}
          />
        </>
      ) : (
        <>
          <h2 className="text-heading font-bold">Sending</h2>
          <p className="text-small text-text-muted">
            Receiving is set up. Sending is a part of its own: you can finish without it, and come
            back.
          </p>
          <PartStep
            key={`sending ${token}`}
            place={place}
            part="sending"
            token={token}
            onDone={() => onDone(receiving, true)}
          >
            <Button variant="link" onClick={() => onDone(receiving, false)}>
              Receive only
            </Button>
          </PartStep>
        </>
      )}
      <Actions onBack={onBack}>
        <Button variant="link" onClick={onHand}>
          Set it up by hand
        </Button>
        <Button variant="link" onClick={() => setUndo(true)}>
          Undo setup
        </Button>
      </Actions>
      {undo && <UndoStep token={token} onClose={() => setUndo(false)} />}
    </>
  );
}
