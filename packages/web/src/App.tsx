import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { fetchMe, fetchSetupState } from './api/auth.ts';
import { ApiError } from './api/client.ts';
import { explain } from './api/errors.ts';
import { Alert } from './components/Alert.tsx';
import { Desk } from './views/desk/Desk.tsx';
import { Recover } from './views/Recover.tsx';
import { Setup } from './views/Setup.tsx';
import { SignIn } from './views/SignIn.tsx';

export function App() {
  const [recovering, setRecovering] = useState(() => window.location.pathname === '/recover');
  const setup = useQuery({ queryKey: ['setup'], queryFn: fetchSetupState });
  const me = useQuery({
    queryKey: ['me'],
    queryFn: fetchMe,
    enabled: setup.data?.claimed === true,
  });

  if (setup.data?.claimed === false) return <Setup />;
  if (recovering) return <Recover onDone={() => setRecovering(false)} />;
  if (me.error instanceof ApiError && me.error.status === 401) return <SignIn />;
  if (me.data) return <Desk me={me.data} />;
  const failed = setup.error ?? me.error;
  return (
    <main className="flex min-h-full items-center justify-center p-4">
      {failed ? <Alert>{explain(failed)}</Alert> : <p className="text-text-muted">Loading…</p>}
    </main>
  );
}
