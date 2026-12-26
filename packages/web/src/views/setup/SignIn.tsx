/**
 * What changes where mail goes takes a sign-in of the last minutes. It is asked for before a
 * secret is pasted, and renewed here in the page: what was pasted stays where it is, in this
 * page's memory, and is kept nowhere else.
 */
import { useMutation, useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { signInWithPasskey } from '../../api/auth.ts';
import { ApiError } from '../../api/client.ts';
import { tellKeeping } from '../../api/devices.ts';
import { explain } from '../../api/errors.ts';
import { keeping } from '../../api/kept.ts';
import { fetchSignIn } from '../../api/mail-setup.ts';
import { Alert } from '../../components/Alert.tsx';
import { Button } from '../../components/Button.tsx';
import { reregister } from '../../pwa/push.ts';
import { said } from './Parts.tsx';

/** Seconds a sign-in must still have when a secret is asked for. */
const ENOUGH = 5 * 60;

export const asksSignIn = (error: unknown) =>
  error instanceof ApiError && error.status === 403 && error.body.fresh === true;

/** A sign-in made inside the page is told what the one before it knew of this browser. */
async function renew() {
  await signInWithPasskey();
  reregister().catch(() => {});
  const keeps = keeping();
  if (keeps !== null) tellKeeping(keeps).catch(() => {});
}

export function SignInAgain({ onDone }: { onDone(): void }) {
  const again = useMutation({ mutationFn: renew, onSuccess: onDone });
  return (
    <section
      aria-label="Confirm it is you"
      className="flex flex-col gap-2 rounded-lg bg-warn-soft p-3"
    >
      <p className="text-small">
        Confirm it is you first: changing where mail goes takes your passkey from the last few
        minutes.
      </p>
      <Button className="self-start" onClick={() => again.mutate()} disabled={again.isPending}>
        Use your passkey
      </Button>
      {again.isError && <Alert>{explain(again.error)}</Alert>}
    </section>
  );
}

/** The fields of a secret, offered only under a sign-in new enough to use it. */
export function NewSignIn({ pasted, children }: { pasted: boolean; children: ReactNode }) {
  const sign = useQuery({
    queryKey: ['mail-sign-in'],
    queryFn: fetchSignIn,
    enabled: !pasted,
    refetchInterval: 20_000,
    // He is often away to make the token, and the sign-in ages meanwhile.
    refetchOnWindowFocus: 'always',
    gcTime: 0,
  });
  // What has been pasted stays in sight, however old the sign-in gets.
  if (pasted || (sign.data?.left ?? 0) >= ENOUGH) return children;
  if (sign.isError) return <Alert>{said(sign.error)}</Alert>;
  return sign.data ? <SignInAgain onDone={() => void sign.refetch()} /> : null;
}
