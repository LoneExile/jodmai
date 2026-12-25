import { ArrowLeft, Bell, PanelLeft } from 'lucide-react';
import type { Me } from '../../api/auth.ts';
import { useLayout } from '../../layout.tsx';
import { navigate } from '../../navigate.ts';
import { Account } from '../desk/Rail.tsx';
import { Layout } from './Layout.tsx';
import { Notifications } from './Notifications.tsx';

const PAGES = [
  { path: '/settings/notifications', name: 'Notifications', Icon: Bell },
  { path: '/settings/layout', name: 'Layout', Icon: PanelLeft },
];

export function Settings({ me, path }: { me: Me; path: string }) {
  const { mail } = useLayout();
  const layout = path === '/settings/layout';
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
        <div className="flex gap-1 md:flex-col">
          {PAGES.map((page) => (
            <button
              key={page.path}
              type="button"
              aria-current={(page.path === '/settings/layout') === layout ? 'page' : undefined}
              onClick={() => navigate(page.path, { replace: true })}
              className="flex items-center gap-3 rounded-md px-3 py-2 hover:bg-bg-hover aria-[current=page]:bg-bg-selected aria-[current=page]:font-semibold aria-[current=page]:text-accent pointer-coarse:min-h-11"
            >
              <page.Icon className="size-5" aria-hidden="true" />
              {page.name}
            </button>
          ))}
        </div>
        <div className="md:mt-auto">
          <Account me={me} inSettings />
        </div>
      </nav>
      <main className="min-h-0 flex-1 overflow-y-auto">
        {layout ? <Layout /> : <Notifications />}
      </main>
    </div>
  );
}
