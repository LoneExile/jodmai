import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Check, Fingerprint } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { checkSetupCode, claimServer } from '../api/auth.ts';
import { explain } from '../api/errors.ts';
import { Alert } from '../components/Alert.tsx';
import { Button } from '../components/Button.tsx';
import { Field } from '../components/Field.tsx';
import { Wordmark } from '../components/Logo.tsx';

const STEPS = ['Setup code', 'Passkey'];

function Progress({ step }: { step: number }) {
  return (
    <ol className="flex gap-4 md:flex-col md:gap-6">
      {STEPS.map((name, index) => (
        <li
          key={name}
          aria-current={index === step ? 'step' : undefined}
          className="flex items-center gap-3 text-ui text-text-muted aria-[current=step]:font-semibold aria-[current=step]:text-text"
        >
          <span
            className={`flex size-6.5 items-center justify-center rounded-full text-caption font-semibold ${
              index < step
                ? 'bg-accent text-on-accent'
                : index === step
                  ? 'bg-accent-soft text-accent'
                  : ''
            }`}
          >
            {index < step ? <Check className="size-4" aria-label="done" /> : index + 1}
          </span>
          {name}
        </li>
      ))}
    </ol>
  );
}

export function Setup() {
  const queryClient = useQueryClient();
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const check = useMutation({ mutationFn: checkSetupCode });
  const claim = useMutation({
    mutationFn: () => claimServer(code, name),
    onSuccess: () => queryClient.invalidateQueries(),
  });
  const step = check.isSuccess ? 1 : 0;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (step === 0) check.mutate(code);
    else claim.mutate();
  };

  return (
    <div className="flex min-h-full flex-col md:flex-row">
      <aside className="flex flex-col gap-6 bg-bg-subtle p-6 md:w-90 md:p-8">
        <Wordmark />
        <div>
          <h2 className="text-heading font-bold">Set up your mail</h2>
          <p className="text-small text-text-muted">This server has no owner yet.</p>
        </div>
        <Progress step={step} />
      </aside>
      <main className="flex flex-1 items-start justify-center p-6 md:items-center">
        <form onSubmit={submit} className="flex w-full max-w-140 flex-col gap-4">
          <p className="text-caption font-semibold text-text-muted">
            Step {step + 1} of {STEPS.length}
          </p>
          {step === 0 ? (
            <>
              <h1 className="text-display font-bold">Enter the setup code</h1>
              <p className="text-body text-text-muted">
                Only someone who can read your server log can set this up. The app printed a code
                when it started.
              </p>
              <Field
                label="Setup code"
                hint="Or set SETUP_CODE before the first start."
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
      </main>
    </div>
  );
}
