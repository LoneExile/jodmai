import { useQuery } from '@tanstack/react-query';
import {
  ArrowLeft,
  AtSign,
  Bell,
  EyeOff,
  Globe,
  MonitorSmartphone,
  Signature as Pen,
  ShieldAlert,
  ShieldBan,
  SunMoon,
} from 'lucide-react';
import { fetchSetupState, type Me } from '../../api/auth.ts';
import { NeedsServer } from '../../components/NeedsServer.tsx';
import { SetupPending } from '../../components/SetupPending.tsx';
import { useLayout } from '../../layout.tsx';
import { navigate } from '../../navigate.ts';
import { Account } from '../desk/Rail.tsx';
import { Addresses } from './Addresses.tsx';
import { Appearance } from './Appearance.tsx';
import { Blocked } from './Blocked.tsx';
import { Devices } from './Devices.tsx';
import { Notifications } from './Notifications.tsx';
import { RemoteImages } from './RemoteImages.tsx';
import { Signature } from './Signature.tsx';
import { Spam } from './Spam.tsx';

const PAGES = [
  { path: '/settings/addresses', name: 'Addresses', Icon: AtSign, Page: Addresses },
  { path: '/settings/signature', name: 'Signature', Icon: Pen, Page: Signature },
  { path: '/settings/notifications', name: 'Notifications', Icon: Bell, Page: Notifications },
  { path: '/settings/images', name: 'Remote images', Icon: EyeOff, Page: RemoteImages },
  { path: '/settings/spam', name: 'Spam', Icon: ShieldAlert, Page: Spam },
  { path: '/settings/blocked', name: 'Blocked senders', Icon: ShieldBan, Page: Blocked },
  {
    path: '/settings/devices',
    name: 'Devices',
    Icon: MonitorSmartphone,
    Page: Devices,
    alone: true,
  },
  {
    path: '/settings/appearance',
    name: 'Appearance',
    Icon: SunMoon,
    Page: Appearance,
    alone: true,
  },
];

export function Settings({ me, path }: { me: Me; path: string }) {
  const { mail } = useLayout();
  // Where the app sets mail up itself, this is the way back to it: to check it, or undo it.
  const setup = useQuery({ queryKey: ['setup'], queryFn: fetchSetupState });
  // The page was called Layout: its old address still leads to it.
  const at = path === '/settings/layout' ? '/settings/appearance' : path;
  const shown = PAGES.find((page) => page.path === at) ?? (PAGES[0] as (typeof PAGES)[number]);
  return (
    <div className="flex h-full flex-col md:flex-row">
      <nav
        aria-label="Settings"
        className="flex shrink-0 flex-col gap-3 border-b border-line bg-bg-subtle p-3 md:w-60 md:border-r md:border-b-0"
      >
        <button
          type="button"
          onClick={() => navigate(mail)}
          className="flex h-9 items-center gap-2 px-3 font-semibold text-accent pointer-coarse:h-11"
        >
          <ArrowLeft className="size-4" aria-hidden="true" />
          Back to mail
        </button>
        <p className="px-3 text-heading font-bold">Settings</p>
        <div className="flex flex-wrap gap-1 md:flex-col">
          {PAGES.map((page) => (
            <button
              key={page.path}
              type="button"
              aria-current={page === shown ? 'page' : undefined}
              onClick={() => navigate(page.path, { replace: true })}
              className="flex items-center gap-3 rounded-md px-3 py-2 hover:bg-bg-hover aria-[current=page]:bg-bg-selected aria-[current=page]:font-semibold aria-[current=page]:text-accent pointer-coarse:min-h-11"
            >
              <page.Icon className="size-5" aria-hidden="true" />
              {page.name}
            </button>
          ))}
          {setup.data?.guided && (
            <button
              type="button"
              onClick={() => navigate('/setup')}
              className="flex items-center gap-3 rounded-md px-3 py-2 hover:bg-bg-hover pointer-coarse:min-h-11"
            >
              <Globe className="size-5" aria-hidden="true" />
              Mail setup
            </button>
          )}
        </div>
        <div className="md:mt-auto">
          <Account me={me} inSettings />
        </div>
      </nav>
      <main className="min-h-0 flex-1 overflow-y-auto">
        <SetupPending className="mx-4 mt-4 md:mx-10" />
        {'alone' in shown ? (
          // The page itself says what of it needs the server.
          <shown.Page />
        ) : (
          <NeedsServer>
            <shown.Page />
          </NeedsServer>
        )}
      </main>
    </div>
  );
}
