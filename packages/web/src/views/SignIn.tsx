import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleAlert, Fingerprint, KeyRound } from 'lucide-react';
import { useEffect, useState } from 'react';
import { fetchSetupState, signInWithPasskey } from '../api/auth.ts';
import { explain } from '../api/errors.ts';
import { wipe } from '../api/kept.ts';
import { removedSince } from '../api/removed.ts';
import { Alert } from '../components/Alert.tsx';
import { Button } from '../components/Button.tsx';
import { Licences } from '../components/Licences.tsx';
import { Wordmark } from '../components/Logo.tsx';
import { forgetSecrets } from './setup/progress.ts';

/** Why single sign-on sent the browser back here without letting it in. */
const SENT_BACK: Record<string, [title: string, says: string]> = {
  refused: [
    'That account is not linked',
    'Single sign-on only lets in an identity you linked in Settings. No account was created.',
  ],
  lacks: [
    'That account may not sign in here',
    'It lacks what this server asks of an account. Your passkey works as before.',
  ],
  stale: [
    'Sign in at your provider again',
    'Devices were signed out since you last gave it your password. Sign out there, then try again, or use your passkey.',
  ],
  failed: ['Single sign-on did not complete', 'Try again, or use your passkey.'],
};

export function SignIn() {
  const queryClient = useQueryClient();
  // Once more, after the views that were open have gone: one of them keeps words as it goes.
  useEffect(() => {
    forgetSecrets();
    void wipe();
  }, []);
  const setup = useQuery({ queryKey: ['setup'], queryFn: fetchSetupState });
  const [back, setBack] = useState(
    () => SENT_BACK[new URLSearchParams(window.location.search).get('sso') ?? ''],
  );
  const close = () => {
    setBack(undefined);
    window.history.replaceState(null, '', window.location.pathname);
  };
  const signIn = useMutation({
    mutationFn: signInWithPasskey,
    // A page that was told it is signed out writes nothing any more: it starts afresh.
    onSuccess: () => (removedSince() ? window.location.reload() : queryClient.invalidateQueries()),
  });
  return (
    <main className="flex min-h-full flex-col items-center justify-center gap-4 bg-bg-subtle p-4">
      <div className="flex w-full max-w-100 flex-col items-center gap-4 rounded-lg border border-line bg-bg p-8 text-center">
        <Wordmark />
        <h1 className="text-title font-bold">Sign in</h1>
        <p className="text-small text-text-muted">{window.location.host}</p>
        <Button className="h-11 w-full" disabled={signIn.isPending} onClick={() => signIn.mutate()}>
          <Fingerprint className="size-5" aria-hidden="true" />
          Use a passkey
        </Button>
        {setup.data?.sso && (
          <Button
            variant="secondary"
            className="h-11 w-full"
            onClick={() => window.location.assign('/api/auth/oidc/start')}
          >
            <KeyRound className="size-5" aria-hidden="true" />
            Sign in with single sign-on
          </Button>
        )}
        <p className="text-caption text-text-muted">
          Lost your passkey? Run the recovery command on your server for a one-time link.
        </p>
      </div>
      {back && (
        <div role="alert" className="flex w-full max-w-100 gap-3 rounded-lg bg-danger-soft p-4">
          <CircleAlert className="size-5 shrink-0 text-danger" aria-hidden="true" />
          <div className="flex flex-col gap-2 text-small">
            <p className="font-semibold text-danger">{back[0]}</p>
            <p>{back[1]}</p>
            <div className="flex gap-3">
              <Button
                variant="secondary"
                disabled={signIn.isPending}
                onClick={() => signIn.mutate()}
              >
                Use a passkey
              </Button>
              <Button variant="link" onClick={close}>
                Close
              </Button>
            </div>
          </div>
        </div>
      )}
      {signIn.isError && (
        <div className="w-full max-w-100">
          <Alert>{explain(signIn.error)}</Alert>
        </div>
      )}
      <Licences />
    </main>
  );
}
