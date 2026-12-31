import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Fingerprint } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { checkSetupCode, claimServer } from '../api/auth.ts';
import { explain } from '../api/errors.ts';
import { Alert } from '../components/Alert.tsx';
import { Button } from '../components/Button.tsx';
import { Field } from '../components/Field.tsx';
import { SetupFrame, STEPS } from '../components/SetupFrame.tsx';

/**
 * `guided`: once claimed, setup goes on to the mail itself. `codeInLog`: the settings named no code,
 * so the one made at the start is in the server log, and nowhere else.
 */
export function Setup({
  guided,
  codeInLog,
  onClaimed,
}: {
  guided: boolean;
  codeInLog: boolean;
  onClaimed(): void;
}) {
  const queryClient = useQueryClient();
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const check = useMutation({ mutationFn: checkSetupCode });
  const claim = useMutation({
    mutationFn: () => claimServer(code, name),
    onSuccess: () => {
      if (guided) onClaimed();
      return queryClient.invalidateQueries();
    },
  });
  const step = check.isSuccess ? 1 : 0;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (step === 0) check.mutate(code);
    else claim.mutate();
  };

  return (
    <SetupFrame
      steps={guided ? STEPS : STEPS.slice(0, 2)}
      step={step}
      note="This server has no owner yet."
    >
      <form onSubmit={submit} className="flex flex-col gap-4">
        {step === 0 ? (
          <>
            <h1 className="text-display font-bold">Enter the setup code</h1>
            <p className="text-body text-text-muted">
              {codeInLog ? (
                <>
                  Only someone who can read your server log can set this up. The app printed a code
                  when it started.
                </>
              ) : (
                <>
                  Only someone who runs this server can set this up. Enter the code that{' '}
                  <code>setup</code> showed when it made your settings. Lost it? Run{' '}
                  <code>grep SETUP_CODE .env</code> beside <code>compose.yaml</code>.
                </>
              )}
            </p>
            <Field
              label="Setup code"
              hint={
                codeInLog
                  ? 'Or set SETUP_CODE before the first start.'
                  : 'The SETUP_CODE line in .env.'
              }
              value={code}
              onChange={(event) => setCode(event.target.value)}
              autoComplete="one-time-code"
              autoCapitalize="characters"
              spellCheck={false}
              required
            />
            {check.isError && <Alert>{explain(check.error)}</Alert>}
            <Button type="submit" className="self-start" disabled={check.isPending}>
              Continue
            </Button>
          </>
        ) : (
          <>
            <h1 className="text-display font-bold">Create your passkey</h1>
            <p className="text-body text-text-muted">
              This is how you sign in. There is no password. Your phone, computer or security key
              keeps it.
            </p>
            <Field
              label="Your name"
              hint="Shown on mail you send."
              value={name}
              onChange={(event) => setName(event.target.value)}
              autoComplete="name"
              maxLength={100}
              required
            />
            {claim.isPending && (
              <p role="status" className="border-b border-line pb-4 text-small text-text-muted">
                Waiting for your device. Follow the prompt from your browser.
              </p>
            )}
            {claim.isError && <Alert>{explain(claim.error)}</Alert>}
            <div className="flex items-center justify-between gap-4">
              <Button type="submit" disabled={claim.isPending}>
                <Fingerprint className="size-5" aria-hidden="true" />
                Create passkey
              </Button>
              <Button
                variant="link"
                onClick={() => {
                  check.reset();
                  claim.reset();
                }}
              >
                <ArrowLeft className="size-4" aria-hidden="true" />
                Back
              </Button>
            </div>
          </>
        )}
      </form>
    </SetupFrame>
  );
}
