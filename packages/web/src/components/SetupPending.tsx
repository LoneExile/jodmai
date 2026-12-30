/** Where setup goes on, said for as long as it is left unfinished. */
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { fetchSetupState } from '../api/auth.ts';
import { fetchMailState } from '../api/mail-setup.ts';
import { navigate } from '../navigate.ts';
import { forgetSetup, leftOpen } from '../views/setup/progress.ts';

const LINK = 'font-semibold text-accent underline pointer-coarse:min-h-11';

export function SetupPending({ className = '' }: { className?: string }) {
  const setup = useQuery({ queryKey: ['setup'], queryFn: fetchSetupState });
  const mail = useQuery({
    queryKey: ['mail-pending'],
    queryFn: fetchMailState,
    enabled: setup.data?.guided === true,
    // Asked anew each time it is shown; only the owner is told.
    gcTime: 0,
    retry: false,
  });
  const [, setHidden] = useState(false);
  const hide = () => {
    forgetSetup();
    setHidden(true);
  };
  const state = mail.data;
  if (!state || (state.by && !leftOpen())) return null;
  return (
    <section
      aria-label="Mail setup"
      className={`flex flex-col items-start gap-1 rounded-lg bg-accent-soft p-3 text-small ${className}`}
    >
      <p className="font-semibold">Mail setup is not finished.</p>
      {state.made.length > 0 && <p>Made at Cloudflare so far: {state.made.join(', ')}.</p>}
      <div className="flex gap-4">
        <button type="button" onClick={() => navigate('/setup')} className={LINK}>
          Continue setup
        </button>
        {/* Mail arrives already, and setup may have been finished on another device. */}
        {state.by && (
          <button type="button" onClick={hide} className={LINK}>
            Hide
          </button>
        )}
      </div>
    </section>
  );
}
