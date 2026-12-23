import { CircleAlert } from 'lucide-react';

export function Alert({ children }: { children: string }) {
  return (
    <p role="alert" className="flex gap-2 rounded-md bg-danger-soft p-3 text-small text-danger">
      <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      {children}
    </p>
  );
}
