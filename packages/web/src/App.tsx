import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { fetchMe, fetchSetupState, type Me } from './api/auth.ts';
import { ApiError } from './api/client.ts';
import { explain } from './api/errors.ts';
import { Alert } from './components/Alert.tsx';
import { ComposeProvider } from './components/ComposeProvider.tsx';
import { KeepChoice } from './components/KeepChoice.tsx';
import { Shortcuts } from './components/Shortcuts.tsx';
import { LayoutProvider, useLayout } from './layout.tsx';
import { navigate } from './navigate.ts';
import { reregister } from './pwa/push.ts';
import { Desk } from './views/desk/Desk.tsx';
import { MailSetup } from './views/MailSetup.tsx';
import { Recover } from './views/Recover.tsx';
import { Setup } from './views/Setup.tsx';
import { SignIn } from './views/SignIn.tsx';
import { Settings } from './views/settings/Settings.tsx';
import { Talk } from './views/talk/Talk.tsx';

/** The mail itself. What is being written stays open when the layout around it changes. */
function Mail({ me }: { me: Me }) {
  const { layout } = useLayout();
  return (
    <ComposeProvider>
      {layout === 'talk' ? <Talk me={me} /> : <Desk me={me} />}
      <Shortcuts />
    </ComposeProvider>
  );
}

/**
 * `firstRun`: the server was claimed just now, and mail setup is shown where he is, on the start
 * address: a reload there shows the mail, as any move does.
 */
function SignedIn({
  me,
  firstRun,
  setFirstRun,
}: {
  me: Me;
  firstRun: boolean;
  setFirstRun(first: boolean): void;
}) {
  const [path, setPath] = useState(() => window.location.pathname);
  useEffect(() => {
    const moved = () => {
      setFirstRun(false);
      setPath(window.location.pathname);
    };
    // A click on a notification opens its mail in the window already there.
    const clicked = (event: MessageEvent) => {
      if (typeof event.data?.open === 'string') navigate(event.data.open);
    };
    window.addEventListener('popstate', moved);
    navigator.serviceWorker?.addEventListener('message', clicked);
    // The server may have forgotten this device since it was last open. Settings shows why
    // when this fails.
    reregister().catch(() => {});
    return () => {
      window.removeEventListener('popstate', moved);
      navigator.serviceWorker?.removeEventListener('message', clicked);
    };
  }, [setFirstRun]);
  const settingUp = path === '/setup' || firstRun;
  return (
    <LayoutProvider path={path}>
      {settingUp ? (
        <MailSetup me={me} />
      ) : path.startsWith('/settings') ? (
        <Settings me={me} path={path} />
      ) : (
        <Mail me={me} />
      )}
      {/* Asked in the mail, not over setup: it would cover the way out of each step. */}
      {!settingUp && <KeepChoice />}
    </LayoutProvider>
  );
}

export function App() {
  const [recovering, setRecovering] = useState(() => window.location.pathname === '/recover');
  const [firstRun, setFirstRun] = useState(false);
  const setup = useQuery({ queryKey: ['setup'], queryFn: fetchSetupState });
  const me = useQuery({
    queryKey: ['me'],
    queryFn: fetchMe,
    enabled: setup.data?.claimed === true,
  });

  if (setup.data?.claimed === false) {
    const { guided, codeInLog } = setup.data;
    return <Setup guided={guided} codeInLog={codeInLog} onClaimed={() => setFirstRun(true)} />;
  }
  if (recovering) return <Recover onDone={() => setRecovering(false)} />;
  if (me.error instanceof ApiError && me.error.status === 401) return <SignIn />;
  if (me.data) return <SignedIn me={me.data} firstRun={firstRun} setFirstRun={setFirstRun} />;
  const failed = setup.error ?? me.error;
  return (
    <main className="flex min-h-full items-center justify-center p-4">
      {failed ? <Alert>{explain(failed)}</Alert> : <p className="text-text-muted">Loading…</p>}
    </main>
  );
}
