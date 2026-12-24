import type { Folder } from '@jodmai/core/api';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Archive,
  Inbox,
  type LucideIcon,
  Newspaper,
  Send,
  Settings as SettingsIcon,
  ShieldAlert,
  Star,
  Trash2,
} from 'lucide-react';
import { type Me, signOut, signOutOtherDevices } from '../../api/auth.ts';
import { explain } from '../../api/errors.ts';
import { Alert } from '../../components/Alert.tsx';
import { Button } from '../../components/Button.tsx';
import { Licences } from '../../components/Licences.tsx';
import { navigate } from '../../navigate.ts';
import { forgetDevice } from '../../pwa/push.ts';

export const NAMES: Record<Folder, string> = {
  inbox: 'Inbox',
  starred: 'Starred',
  sent: 'Sent',
  archive: 'Archive',
  updates: 'Updates',
  junk: 'Spam',
  trash: 'Bin',
};

const ICONS: Record<Folder, LucideIcon> = {
  inbox: Inbox,
  starred: Star,
  sent: Send,
  archive: Archive,
  updates: Newspaper,
  junk: ShieldAlert,
  trash: Trash2,
};

/** The design sets the folders in two groups. */
const GROUPS: Folder[][] = [
  ['inbox', 'starred', 'sent', 'archive'],
  ['updates', 'junk', 'trash'],
];

type Counts = Partial<Record<Folder, number>>;

export function Folders({
  current,
  counts,
  onSelect,
}: {
  current: Folder;
  counts: Counts;
  onSelect: (folder: Folder) => void;
}) {
  return (
    <nav aria-label="Folders" className="flex flex-col gap-4">
      {GROUPS.map((group) => (
        <ul key={group[0]} className="flex flex-col">
          {group.map((folder) => {
            const Icon = ICONS[folder];
            const here = folder === current;
            return (
              <li key={folder}>
                <button
                  type="button"
                  aria-current={here ? 'page' : undefined}
                  onClick={() => onSelect(folder)}
                  className={`flex h-10 w-full items-center gap-3 rounded-md px-3 pointer-coarse:h-11 ${here ? 'bg-bg-selected font-semibold text-accent' : 'hover:bg-bg-hover'}`}
                >
                  <Icon className="size-5 shrink-0" aria-hidden="true" />
                  <span>{NAMES[folder]}</span>
                  {!!counts[folder] && (
                    <span className="ml-auto text-caption">{counts[folder]}</span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      ))}
    </nav>
  );
}

export function Account({ me }: { me: Me }) {
  const queryClient = useQueryClient();
  const leave = useMutation({
    // This device stops being told of mail first; signing out goes on if that fails, as it
    // ends the subscription on the server either way.
    mutationFn: async () => {
      await forgetDevice().catch(() => {});
      await signOut();
    },
    onSuccess: () => queryClient.resetQueries(),
  });
  const others = useMutation({ mutationFn: signOutOtherDevices });
  return (
    <div className="flex flex-col items-start gap-1 text-small">
      <p className="px-3 text-text-muted">{me.name}</p>
      <Button variant="quiet" onClick={() => navigate('/settings/notifications')}>
        <SettingsIcon className="size-4" aria-hidden="true" />
        Settings
      </Button>
      <Button variant="quiet" onClick={() => leave.mutate()}>
        Sign out
      </Button>
      <Button variant="quiet" disabled={others.isPending} onClick={() => others.mutate()}>
        Sign out all other devices
      </Button>
      {others.isSuccess && (
        <p role="status" className="px-3 text-text-muted">
          Every other device is signed out.
        </p>
      )}
      {others.isError && <Alert>{explain(others.error)}</Alert>}
      <Licences className="px-3" />
    </div>
  );
}
