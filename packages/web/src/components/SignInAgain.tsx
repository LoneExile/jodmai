/**
 * What changes who gets in, or where mail goes, takes a passkey used in the last minutes. This
 * renews the sign-in here in the page, so that nothing typed or pasted is lost.
 */
import { useMutation } from '@tanstack/react-query';
import { signInWithPasskey } from '../api/auth.ts';
import { ApiError } from '../api/client.ts';
import { tellKeeping } from '../api/devices.ts';
import { explain } from '../api/errors.ts';
import { keeping } from '../api/kept.ts';
import { reregister } from '../pwa/push.ts';
import { Alert } from './Alert.tsx';
import { Button } from './Button.tsx';

export const asksSignIn = (error: unknown) =>
  error instanceof ApiError && error.status === 403 && error.body.fresh === true;

/** A sign-in made inside the page is told what the one before it knew of this browser. */
async function renew() {
  await signInWithPasskey();
  reregister().catch(() => {});
  const keeps = keeping();
  if (keeps !== null) tellKeeping(keeps).catch(() => {});
}

export function SignInAgain({ why, onDone }: { why: string; onDone(): void }) {
  const again = useMutation({ mutationFn: renew, onSuccess: onDone });
  return (
    <section
      aria-label="Confirm it is you"
      className="flex flex-col gap-2 rounded-lg bg-warn-soft p-3"
    >
      <p className="text-small">Confirm it is you first: {why}</p>
      <Button className="self-start" onClick={() => again.mutate()} disabled={again.isPending}>
        Use your passkey
      </Button>
      {again.isError && <Alert>{explain(again.error)}</Alert>}
    </section>
  );
}
