import { type InputHTMLAttributes, useId } from 'react';

type Props = InputHTMLAttributes<HTMLInputElement> & { label: string; hint: string };

export function Field({ label, hint, ...input }: Props) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-ui font-semibold">
        {label}
      </label>
      <input
        id={id}
        aria-describedby={`${id}-hint`}
        className="h-11 w-full rounded-md border border-line-strong bg-bg-raised px-3 text-body"
        {...input}
      />
      <p id={`${id}-hint`} className="text-small text-text-muted">
        {hint}
      </p>
    </div>
  );
}
