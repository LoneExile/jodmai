import { ArrowLeft, Bell } from 'lucide-react';
import type { Me } from '../../api/auth.ts';
import { navigate } from '../../navigate.ts';
import { Account } from '../desk/Rail.tsx';
import { Notifications } from './Notifications.tsx';

export function Settings({ me }: { me: Me }) {
  return (
    <div className="flex h-full flex-col md:flex-row">
      <nav
        aria-label="Settings"
        className="flex shrink-0 flex-col gap-3 border-b border-line bg-bg-subtle p-3 md:w-60 md:border-r md:border-b-0"
      >
        <button
          type="button"
          onClick={() => navigate('/inbox')}
          className="flex h-9 items-center gap-2 px-3 font-semibold text-accent pointer-coarse:h-11"
        >
          <ArrowLeft className="size-4" aria-hidden="true" />
          Back to mail
        </button>
        <p className="px-3 text-heading font-bold">Settings</p>
        <p
          aria-current="page"
          className="flex items-center gap-3 rounded-md bg-bg-selected px-3 py-2 font-semibold text-accent"
        >
          <Bell className="size-5" aria-hidden="true" />
          Notifications
        </p>
        <div className="md:mt-auto">
          <Account me={me} inSettings />
        </div>
      </nav>
      <main className="min-h-0 flex-1 overflow-y-auto">
        <Notifications />
      </main>
    </div>
  );
}
