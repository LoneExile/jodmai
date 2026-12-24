/** What can be done with the open conversation. Which of it is offered depends on the folder. */
import type { Action, Folder } from '@jodmai/core/api';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Archive,
  ArchiveRestore,
  Ellipsis,
  Inbox,
  type LucideIcon,
  Mail,
  Plus,
  ShieldAlert,
  ShieldCheck,
  Star,
  Trash2,
} from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { createLabel, fetchLabels } from '../../api/actions.ts';
import { explain } from '../../api/errors.ts';
import { fetchMessage } from '../../api/mail.ts';
import { chooseNotify } from '../../api/push.ts';
import { Alert } from '../../components/Alert.tsx';
import { NotifyChoice } from '../../components/NotifyChoice.tsx';

export type Doing = (action: Action, labelId?: string) => void;

function Icon({
  label,
  icon: Shown,
  onClick,
}: {
  label: string;
  icon: LucideIcon;
  onClick(): void;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={onClick}
      className="flex size-9 items-center justify-center rounded-md text-text-muted hover:bg-bg-hover hover:text-text pointer-coarse:size-11"
    >
      <Shown className="size-5" aria-hidden="true" />
    </button>
  );
}

const ITEM =
  'flex w-full items-center gap-3 rounded-md px-3 py-2 text-left hover:bg-bg-hover pointer-coarse:py-3';
/** Closes the menu it is pressed in. */
const SHUT = { popoverTarget: 'more', popoverTargetAction: 'hide' } as const;

function Labels({ carried, onDoing }: { carried: string[]; onDoing: Doing }) {
  const labels = useQuery({ queryKey: ['labels'], queryFn: fetchLabels });
  const [name, setName] = useState('');
  const [naming, setNaming] = useState(false);
  const [failed, setFailed] = useState('');

  async function make(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) return;
    try {
      const made = await createLabel(name);
      setName('');
      setNaming(false);
      setFailed('');
      onDoing('label', made.id);
    } catch (error) {
      setFailed(explain(error));
    }
  }

  return (
    <fieldset className="border-b border-line pb-1">
      <legend className="px-3 py-1 text-caption text-text-muted">Labels</legend>
      {labels.data?.map((label) => (
        <label key={label.id} className={ITEM}>
          <input
            type="checkbox"
            checked={carried.includes(label.id)}
            onChange={(event) => onDoing(event.target.checked ? 'label' : 'unlabel', label.id)}
            className="size-4 accent-accent"
          />
          <span className="truncate">{label.name}</span>
        </label>
      ))}
      {naming ? (
        <form onSubmit={make} className="px-2 py-1">
          <input
            // biome-ignore lint/a11y/noAutofocus: the field opens because he asked to type in it
            autoFocus
            aria-label="Name of the new label"
            placeholder="Name of the new label"
            maxLength={100}
            value={name}
            onChange={(event) => setName(event.target.value)}
            className="h-9 w-full rounded-md border border-line-strong bg-bg px-2"
          />
        </form>
      ) : (
        <button type="button" className={ITEM} onClick={() => setNaming(true)}>
          <Plus className="size-4" aria-hidden="true" />
          New label
        </button>
      )}
      {failed && <Alert>{failed}</Alert>}
    </fieldset>
  );
}

/** The choice for the sender of the newest mail that is not his own. */
function Notify({ from, suspicious }: { from: string; suspicious: boolean }) {
  const queryClient = useQueryClient();
  const message = useQuery({
    queryKey: ['message', from, suspicious],
    queryFn: () => fetchMessage(from),
  });
  const [failed, setFailed] = useState('');
  const { sender, from: person } = message.data ?? {};
  if (!sender) return null;
  // A name is the sender's own claim: it stands alone only for an address he knows.
  const who = (person?.known && person.name) || person?.address || 'this sender';
  return (
    <div className="border-t border-line px-2 pt-2 pb-1">
      <p className="pb-1 text-caption break-words text-text-muted">
        Notify me about mail from {who}
      </p>
      <NotifyChoice
        label={`Notify me about mail from ${who}`}
        value={sender.notify}
        onChoose={async (notify) => {
          try {
            await chooseNotify(sender.personId, notify);
            setFailed('');
            await Promise.all(
              ['message', 'people'].map((key) =>
                queryClient.invalidateQueries({ queryKey: [key] }),
              ),
            );
          } catch (error) {
            setFailed(explain(error));
          }
        }}
      />
      {failed && <Alert>{failed}</Alert>}
    </div>
  );
}

export function Toolbar({
  folder,
  starred,
  labels,
  latest,
  onDoing,
}: {
  folder: Folder;
  starred: boolean;
  labels: string[];
  /** The newest mail of the conversation that is not the owner's, if any. */
  latest: { id: string; suspicious: boolean } | null;
  onDoing: Doing;
}) {
  return (
    <div className="ml-auto flex items-center gap-1">
      {folder === 'trash' ? (
        <>
          <Icon label="Restore" icon={ArchiveRestore} onClick={() => onDoing('restore')} />
          <Icon
            label="Delete for good"
            icon={Trash2}
            onClick={() => {
              if (window.confirm('Delete this conversation for good?')) onDoing('purge');
            }}
          />
        </>
      ) : (
        <>
          {folder === 'junk' ? (
            <Icon label="Not spam" icon={ShieldCheck} onClick={() => onDoing('notJunk')} />
          ) : folder === 'archive' ? (
            <Icon label="Move to inbox" icon={Inbox} onClick={() => onDoing('inbox')} />
          ) : (
            <Icon label="Archive" icon={Archive} onClick={() => onDoing('archive')} />
          )}
          <Icon label="Move to bin" icon={Trash2} onClick={() => onDoing('trash')} />
        </>
      )}
      <button
        type="button"
        popoverTarget="more"
        title="More actions"
        aria-label="More actions"
        className="flex size-9 items-center justify-center rounded-md text-text-muted hover:bg-bg-hover hover:text-text pointer-coarse:size-11"
      >
        <Ellipsis className="size-5" aria-hidden="true" />
      </button>
      <div
        id="more"
        popover="auto"
        className="fixed top-14 right-3 bottom-auto left-auto m-0 max-h-[70vh] w-64 overflow-y-auto rounded-lg border border-line bg-bg-raised p-1 text-ui text-text shadow-lg"
      >
        <Labels carried={labels} onDoing={onDoing} />
        <button
          type="button"
          {...SHUT}
          className={ITEM}
          onClick={() => onDoing(starred ? 'unstar' : 'star')}
        >
          <Star className={`size-4 ${starred ? 'fill-current' : ''}`} aria-hidden="true" />
          {starred ? 'Remove star' : 'Star'}
        </button>
        <button type="button" {...SHUT} className={ITEM} onClick={() => onDoing('unread')}>
          <Mail className="size-4" aria-hidden="true" />
          Mark unread
        </button>
        {folder !== 'junk' && folder !== 'trash' && (
          <button type="button" {...SHUT} className={ITEM} onClick={() => onDoing('junk')}>
            <ShieldAlert className="size-4" aria-hidden="true" />
            Report spam
          </button>
        )}
        {latest && <Notify from={latest.id} suspicious={latest.suspicious} />}
      </div>
    </div>
  );
}
