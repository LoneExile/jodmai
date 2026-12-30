/** The frame of first-run setup: the steps beside the one being done. */
import { Check } from 'lucide-react';
import type { ReactNode } from 'react';
import { Wordmark } from './Logo.tsx';

export const STEPS = [
  'Setup code',
  'Passkey',
  'Domain',
  'Connect Cloudflare',
  'Keys',
  'Checks',
  'Test mail',
  'Your layout',
];

export function SetupFrame({
  steps = STEPS,
  step,
  note,
  onLeave,
  leave = 'Back to your mail',
  children,
}: {
  steps?: string[];
  /** Counted from 0. */
  step: number;
  note: string;
  /** The way out to the mail, once there is an account to have any. */
  onLeave?: () => void;
  leave?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-full flex-col md:flex-row">
      <aside className="flex flex-col gap-6 bg-bg-subtle p-6 md:w-90 md:p-8">
        <Wordmark />
        <div>
          <h2 className="text-heading font-bold">Set up your mail</h2>
          <p className="text-small text-text-muted">{note}</p>
          {onLeave && (
            <button
              type="button"
              onClick={onLeave}
              className="mt-2 text-small font-semibold text-accent underline pointer-coarse:min-h-11"
            >
              {leave}
            </button>
          )}
        </div>
        <ol className="hidden flex-col gap-6 md:flex">
          {steps.map((name, index) => (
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
      </aside>
      <main className="flex flex-1 items-start justify-center overflow-y-auto p-6 md:items-center">
        <div className="flex w-full max-w-140 flex-col gap-4">
          <p className="text-caption font-semibold text-text-muted">
            Step {step + 1} of {steps.length}
          </p>
          {children}
        </div>
      </main>
    </div>
  );
}
