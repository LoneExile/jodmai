import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type Me, signOut } from '../api/auth.ts';
import { Button } from '../components/Button.tsx';
import { Wordmark } from '../components/Logo.tsx';

export function Home({ me }: { me: Me }) {
  const queryClient = useQueryClient();
  const leave = useMutation({ mutationFn: signOut, onSuccess: () => queryClient.resetQueries() });
  return (
    <main className="flex min-h-full flex-col items-center justify-center gap-4 p-4">
      <Wordmark />
      <p>Signed in as {me.name}</p>
      <Button variant="secondary" onClick={() => leave.mutate()}>
        Sign out
      </Button>
    </main>
  );
}
