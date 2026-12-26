import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Fingerprint } from 'lucide-react';
import { useEffect } from 'react';
import { signInWithPasskey } from '../api/auth.ts';
import { explain } from '../api/errors.ts';
import { wipe } from '../api/kept.ts';
import { removedSince } from '../api/removed.ts';
import { Alert } from '../components/Alert.tsx';
import { Button } from '../components/Button.tsx';
import { Licences } from '../components/Licences.tsx';
import { Wordmark } from '../components/Logo.tsx';

export function SignIn() {
  const queryClient = useQueryClient();
  // Once more, after the views that were open have gone: one of them keeps words as it goes.
  useEffect(() => void wipe(), []);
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
        <p className="text-caption text-text-muted">
          Lost your passkey? Run the recovery command on your server for a one-time link.
        </p>
      </div>
      {signIn.isError && (
        <div className="w-full max-w-100">
          <Alert>{explain(signIn.error)}</Alert>
        </div>
      )}
      <Licences />
    </main>
  );
}
