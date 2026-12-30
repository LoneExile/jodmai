import { STILL_HELD } from '@jodmai/core/api';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Archive,
  FilePen,
  Inbox,
  type LucideIcon,
  Newspaper,
  Send,
  Settings as SettingsIcon,
  ShieldAlert,
  Star,
  Trash2,
} from 'lucide-react';
import { type Me, signOut } from '../../api/auth.ts';
import { signOutOtherDevices } from '../../api/devices.ts';
import { explain } from '../../api/errors.ts';
import { useOffline, wipe } from '../../api/kept.ts';
import { searchFor } from '../../api/search.ts';
import { Alert } from '../../components/Alert.tsx';
import { Button } from '../../components/Button.tsx';
import { LayoutButton } from '../../components/LayoutButton.tsx';
import { Licences } from '../../components/Licences.tsx';
import { asksSignIn, SignInAgain } from '../../components/SignInAgain.tsx';
import { isBlank, syncDrafts } from '../../drafts/open.ts';
import { localDrafts } from '../../drafts/store.ts';
import { navigate } from '../../navigate.ts';
import { forgetDevice } from '../../pwa/push.ts';
import { forgetSetup } from '../setup/progress.ts';
import type { View } from './route.ts';

export const NAMES: Record<View, string> = {
  drafts: 'Drafts',
  inbox: 'Inbox',
  starred: 'Starred',
  sent: 'Sent',
  archive: 'Archive',
  updates: 'Updates',
  junk: 'Spam',
  trash: 'Bin',
};

const ICONS: Record<View, LucideIcon> = {
  drafts: FilePen,
  inbox: Inbox,
  starred: Star,
  sent: Send,
  archive: Archive,
  updates: Newspaper,
  junk: ShieldAlert,
  trash: Trash2,
};

/** The design sets the folders in two groups. */
const GROUPS: View[][] = [
  ['inbox', 'starred', 'sent', 'drafts', 'archive'],
  ['updates', 'junk', 'trash'],
];

type Counts = Partial<Record<View, number>>;

export function Folders({
  current,
  counts,
  onSelect,
}: {
  current: View;
  counts: Counts;
  onSelect: (folder: View) => void;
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

export function Account({ me, inSettings = false }: { me: Me; inSettings?: boolean }) {
  const queryClient = useQueryClient();
  const leave = useMutation({
    // This device stops being told of mail first; signing out goes on if that fails, as it
    // ends the subscription on the server either way.
    mutationFn: async () => {
      await forgetDevice().catch(() => {});
      // What he wrote goes to the server, and none of it stays behind in this browser.
      await syncDrafts(new Set()).catch(() => {});
      const only = await localDrafts.all().catch(() => []);
      const lost = 'Some of what you wrote is only in this browser and would be lost. Sign out?';
      const kept = only.some((draft) => draft.changed || !isBlank(draft.fields));
      if (kept && !window.confirm(lost)) return false;
      try {
        await signOut();
      } finally {
        // Also with no network: the mail kept here goes when he says so.
        await wipe().catch(() => {});
        forgetSetup();
      }
      await localDrafts.clear().catch(() => {});
      searchFor('');
      return true;
    },
    onSuccess: (left) => (left ? queryClient.resetQueries() : undefined),
  });
  // What became of each is shown where the devices are.
  const others = useMutation({
    mutationFn: signOutOtherDevices,
    onSuccess: () => navigate('/settings/devices'),
  });
  const offline = useOffline();
  return (
    <div className="flex flex-col items-start gap-1 text-small">
      <p className="px-3 text-text-muted">{me.name}</p>
      {!inSettings && <LayoutButton place="top-auto right-auto bottom-52 left-3" />}
      {!inSettings && (
        <Button variant="quiet" onClick={() => navigate('/settings/notifications')}>
          <SettingsIcon className="size-4" aria-hidden="true" />
          Settings
        </Button>
      )}
      <Button variant="quiet" onClick={() => leave.mutate()}>
        Sign out
      </Button>
      {leave.isError && (
        <Alert>
          {`Still signed in. ${explain(leave.error)} The copy of your mail on this device is removed.`}
        </Alert>
      )}
      {/* In the settings it stands with the devices. */}
      {!inSettings && (
        <Button
          variant="quiet"
          disabled={offline || others.isPending}
          onClick={() => {
            if (window.confirm(`Sign out all other devices? ${STILL_HELD}`)) others.mutate();
          }}
        >
          Sign out all other devices
        </Button>
      )}
      {asksSignIn(others.error) ? (
        <SignInAgain
          why="signing out a device that did not use single sign-on takes your passkey."
          onDone={() => others.mutate()}
        />
      ) : (
        others.isError && <Alert>{explain(others.error)}</Alert>
      )}
      <Licences className="px-3" />
    </div>
  );
}
