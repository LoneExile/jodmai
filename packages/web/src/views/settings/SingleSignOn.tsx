/** The accounts at the sign-on provider that may sign in here: linked and unlinked by passkey. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { explain } from '../../api/errors.ts';
import { fetchSingleSignOn, linkSingleSignOn, unlinkSingleSignOn } from '../../api/sso.ts';
import { Alert } from '../../components/Alert.tsx';
import { Button } from '../../components/Button.tsx';
import { asksSignIn, SignInAgain } from '../../components/SignInAgain.tsx';
import { fullTime } from '../desk/format.ts';

/** What the way back from the provider said. */
const CAME_BACK: Record<string, string> = {
  linked: 'The account is linked. It can sign in from now on.',
  refused: 'That account lacks what this server asks of it, so it was not linked.',
  failed: 'The sign-on did not complete. Try again.',
};

export function SingleSignOn() {
  const queries = useQueryClient();
  const sso = useQuery({ queryKey: ['sso'], queryFn: fetchSingleSignOn });
  const link = useMutation({
    mutationFn: linkSingleSignOn,
    onSuccess: ({ url }) => window.location.assign(url),
  });
  const unlink = useMutation({
    mutationFn: unlinkSingleSignOn,
    onSettled: () => queries.invalidateQueries(),
  });
  if (!sso.data || (!sso.data.configured && sso.data.linked.length === 0)) return null;
  const came = CAME_BACK[new URLSearchParams(window.location.search).get('sso') ?? ''];
  const failed = [link.error, unlink.error].find((error) => error && !asksSignIn(error));
  return (
    <section aria-label="Single sign-on" className="mt-6 flex flex-col gap-2">
      <h2 className="font-semibold">Single sign-on</h2>
      <p className="text-small text-text-muted">
        A linked account can sign in to read and write. It cannot add a passkey, link another
        account, change where your mail goes or sign out your passkey devices.
        {!sso.data.configured && ' Single sign-on is switched off on this server.'}
      </p>
      {sso.data.linked.length > 0 && (
        <p className="text-small text-text-muted">
          Closing an account at your provider does not sign out what it let in here. Unlink does.
        </p>
      )}
      {came && (
        <p role="status" className="text-small">
          {came}
        </p>
      )}
      <ul>
        {sso.data.linked.map((one) => (
          <li
            key={one.id}
            className="flex items-center justify-between gap-4 border-b border-line py-3"
          >
            <div className="min-w-0">
              <p className="font-semibold break-words">{one.label}</p>
              <p className="text-small text-text-muted">
                {one.lastUsedAt ? `Last used ${fullTime(one.lastUsedAt)}` : 'Not used yet'}
              </p>
            </div>
            <Button
              variant="secondary"
              disabled={unlink.isPending}
              onClick={() => {
                if (window.confirm(`Unlink ${one.label}? What it signed in is signed out.`)) {
                  unlink.mutate(one.id);
                }
              }}
            >
              Unlink
            </Button>
          </li>
        ))}
      </ul>
      {sso.data.configured && (
        <Button
          variant="secondary"
          className="self-start"
          disabled={link.isPending}
          onClick={() => link.mutate()}
        >
          {sso.data.linked.length === 0 ? 'Link an account' : 'Link another account'}
        </Button>
      )}
      {asksSignIn(link.error) && (
        <SignInAgain
          why="linking an account takes your passkey from the last few minutes."
          onDone={() => link.mutate()}
        />
      )}
      {asksSignIn(unlink.error) && (
        <SignInAgain
          why="unlinking an account takes your passkey."
          onDone={() => unlink.mutate(unlink.variables as string)}
        />
      )}
      {failed && <Alert>{explain(failed)}</Alert>}
    </section>
  );
}
