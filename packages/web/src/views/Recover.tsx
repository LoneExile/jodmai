import { STILL_HELD } from '@jodmai/core/api';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Fingerprint } from 'lucide-react';
import { useState } from 'react';
import { addPasskey, recoverWithToken } from '../api/auth.ts';
import { explain } from '../api/errors.ts';
import { Alert } from '../components/Alert.tsx';
import { Button } from '../components/Button.tsx';
import { Wordmark } from '../components/Logo.tsx';

/** The page a recovery link opens: sign in with its token, then make a new passkey. */
export function Recover({ onDone }: { onDone: () => void }) {
  const queryClient = useQueryClient();
  // The token is in the fragment, which is never sent to a server or a log by itself.
  const [token] = useState(() => window.location.hash.slice(1));
  const signIn = useMutation({ mutationFn: () => recoverWithToken(token) });
  const passkey = useMutation({ mutationFn: addPasskey, onSuccess: () => finish() });

  const finish = () => {
    window.history.replaceState(null, '', '/');
    queryClient.invalidateQueries();
    onDone();
  };

  return (
    <main className="flex min-h-full flex-col items-center justify-center bg-bg-subtle p-4">
      <div className="flex w-full max-w-100 flex-col items-center gap-4 rounded-lg border border-line bg-bg p-8 text-center">
        <Wordmark />
        {signIn.isSuccess ? (
          <>
            <h1 className="text-title font-bold">Make a new passkey</h1>
            <p className="text-small text-text-muted">
              You are signed in. A passkey on this device lets you in next time.
            </p>
            {passkey.isError && <Alert>{explain(passkey.error)}</Alert>}
            <Button
              className="h-11 w-full"
              disabled={passkey.isPending}
              onClick={() => passkey.mutate()}
            >
              <Fingerprint className="size-5" aria-hidden="true" />
              Create passkey
            </Button>
            <Button variant="link" onClick={finish}>
              Not now
            </Button>
          </>
        ) : (
          <>
            <h1 className="text-title font-bold">Recovery sign-in</h1>
            {signIn.isError ? (
              <>
                <Alert>This link has been used or has expired. Run the command again.</Alert>
                <Button variant="link" onClick={finish}>
                  Back to sign in
                </Button>
              </>
            ) : (
              <>
                <p className="text-small text-text-muted">
                  Using this link signs out every other device. {STILL_HELD}
                </p>
                <Button
                  className="h-11 w-full"
                  disabled={signIn.isPending || !token}
                  onClick={() => signIn.mutate()}
                >
                  Sign in with this link
                </Button>
              </>
            )}
          </>
        )}
      </div>
    </main>
  );
}
