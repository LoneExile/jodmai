import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type Me, signOut, signOutOtherDevices } from '../api/auth.ts';
import { explain } from '../api/errors.ts';
import { Alert } from '../components/Alert.tsx';
import { Button } from '../components/Button.tsx';
import { Wordmark } from '../components/Logo.tsx';

export function Home({ me }: { me: Me }) {
  const queryClient = useQueryClient();
  const leave = useMutation({ mutationFn: signOut, onSuccess: () => queryClient.resetQueries() });
  const others = useMutation({ mutationFn: signOutOtherDevices });
  return (
    <main className="flex min-h-full flex-col items-center justify-center gap-4 p-4">
      <Wordmark />
      <p>Signed in as {me.name}</p>
      <Button variant="secondary" onClick={() => leave.mutate()}>
        Sign out
      </Button>
      <Button variant="link" disabled={others.isPending} onClick={() => others.mutate()}>
        Sign out all other devices
      </Button>
      {others.isSuccess && (
        <p role="status" className="text-small text-text-muted">
          Every other device is signed out.
        </p>
      )}
      {others.isError && <Alert>{explain(others.error)}</Alert>}
    </main>
  );
}
