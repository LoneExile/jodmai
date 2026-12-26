/** Beside a conversation: whether it rings, who is in it, where it goes, and its files. */

import type { ChatMember, ChatView, NotifyChoice as Choice } from '@jodmai/core/api';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, Download, Eye, EyeOff, Paperclip, X } from 'lucide-react';
import { useState } from 'react';
import { acceptPerson, changeChat, fetchChatFiles, unblockPerson } from '../../api/chats.ts';
import { explain } from '../../api/errors.ts';
import { refresh } from '../../api/live.ts';
import { chooseNotify } from '../../api/push.ts';
import { Alert } from '../../components/Alert.tsx';
import { Button } from '../../components/Button.tsx';
import { NeedsServer, ServerLink } from '../../components/NeedsServer.tsx';
import { NotifyChoice } from '../../components/NotifyChoice.tsx';
import { why } from '../../components/why.ts';
import { Avatar } from '../desk/Avatar.tsx';
import { fileSize, shortTime } from '../desk/format.ts';
import { Address, NotTheirs, personName } from '../desk/Sender.tsx';
import type { Undoable } from '../desk/Undo.tsx';
import { block } from './block.ts';
import { FileCard } from './FileCard.tsx';
import { shortName } from './naming.ts';

export type Panel = 'about' | 'files';

const BY_DEFAULT = {
  people: 'Default: notifies, because you write to these people.',
  updates: 'Default: notifies only when something cannot wait.',
  new: 'Default: a first mail notifies, marked as a new sender.',
};
const named = (choice: Choice | null) =>
  choice === 'always' ? 'Always' : choice === 'never' ? 'Never' : 'Default';

function Files({ chat }: { chat: ChatView }) {
  const files = useQuery({
    queryKey: ['chatFiles', chat.id],
    queryFn: () => fetchChatFiles(chat.id),
  });
  const total = files.data?.reduce((sum, file) => sum + file.size, 0) ?? 0;
  const mine = new Set(chat.messages.filter((m) => m.outgoing).map((m) => m.id));
  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto px-4">
        {files.isError && <Alert>{explain(files.error)}</Alert>}
        {files.isPending && <p className="text-text-muted">Loading…</p>}
        {files.data?.length === 0 && <p className="text-text-muted">No files.</p>}
        <ul aria-label="Files of the conversation" className="flex flex-col gap-2 pb-4">
          {files.data?.map((file) => (
            <li key={file.id}>
              <FileCard
                file={file}
                note={`${mine.has(file.messageId) ? 'you, ' : ''}${shortTime(file.at)}`}
              />
            </li>
          ))}
        </ul>
      </div>
      {!!files.data?.length && (
        <div className="p-4">
          <ServerLink
            href={`/api/chats/${chat.id}/files.zip`}
            download="files.zip"
            className="flex h-11 items-center justify-center gap-2 rounded-md border border-line font-semibold hover:bg-bg-hover"
          >
            <Download className="size-4" aria-hidden="true" />
            Download all, {fileSize(total)}
          </ServerLink>
        </div>
      )}
    </>
  );
}

function Member({
  member,
  onDone,
  onBlock,
}: {
  member: ChatMember;
  onDone(what: () => Promise<unknown>): void;
  onBlock(id: string, name: string): void;
}) {
  const [open, setOpen] = useState(false);
  const Chevron = open ? ChevronDown : ChevronRight;
  const name = personName(member);
  return (
    <li>
      <button
        type="button"
        aria-expanded={open}
        disabled={!member.personId}
        onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-3 rounded-md py-2 text-left hover:bg-bg-hover"
      >
        <Avatar name={name} />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-semibold">{name}</span>
          {member.address && (
            <Address address={member.address} className="text-caption text-text-muted" />
          )}
          <NotTheirs person={member} />
        </span>
        <span className="text-small text-text-muted">{named(member.notify)}</span>
        <Chevron className="size-4 shrink-0 text-text-muted" aria-hidden="true" />
      </button>
      <NeedsServer>
        {open && member.personId && (
          <div className="flex flex-col items-start gap-2 pb-2">
            <p className="text-caption text-text-muted">Notify me about mail from {name}</p>
            <div className="w-full">
              <NotifyChoice
                label={`Notify me about mail from ${name}`}
                value={member.notify}
                onChoose={(choice) => onDone(() => chooseNotify(member.personId as string, choice))}
              />
            </div>
            {!member.known && (
              <Button
                variant="link"
                onClick={() => onDone(() => acceptPerson(member.personId as string))}
              >
                I know {shortName(member)}
              </Button>
            )}
            {member.blocked ? (
              <Button
                variant="link"
                onClick={() => onDone(() => unblockPerson(member.personId as string))}
              >
                <Eye className="size-4" aria-hidden="true" />
                Unblock sender
              </Button>
            ) : (
              <Button
                variant="link"
                onClick={() => {
                  const sure = `Block ${name}? Their mail then goes to spam.`;
                  if (window.confirm(sure)) onBlock(member.personId as string, name);
                }}
              >
                <EyeOff className="size-4" aria-hidden="true" />
                Block sender
              </Button>
            )}
          </div>
        )}
      </NeedsServer>
    </li>
  );
}

export function PersonPanel({
  chat,
  panel,
  onShow,
  onClose,
  onBlocked,
}: {
  chat: ChatView;
  panel: Panel;
  onShow(panel: Panel): void;
  onClose(): void;
  onBlocked(done: Undoable): void;
}) {
  const queries = useQueryClient();
  const [problem, setProblem] = useState('');
  const does = (what: () => Promise<unknown>) => {
    setProblem('');
    what().then(
      () => refresh(queries),
      (error) => setProblem(why(error)),
    );
  };
  const heading =
    panel === 'files'
      ? chat.files === 1
        ? '1 file'
        : `${chat.files} files`
      : chat.members.length > 1 || chat.kind === 'list'
        ? 'This conversation'
        : 'About this conversation';
  const movable = chat.lane !== 'new';
  return (
    <aside
      aria-label={heading}
      className="fixed inset-0 z-20 flex flex-col bg-bg-subtle md:static md:w-75 md:shrink-0 md:border-l md:border-line"
    >
      <header className="flex h-14 shrink-0 items-center justify-between gap-2 px-4 md:h-16">
        <h2 className="font-semibold">{heading}</h2>
        <button
          type="button"
          aria-label="Close"
          onClick={onClose}
          className="flex size-9 items-center justify-center rounded-md hover:bg-bg-hover pointer-coarse:size-11"
        >
          <X className="size-5" aria-hidden="true" />
        </button>
      </header>
      {panel === 'files' ? (
        <Files chat={chat} />
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
          {problem && <Alert>{problem}</Alert>}
          <NeedsServer>
            <section className="border-t border-line py-4">
              <h3 className="mb-2 text-small font-semibold">Notify me</h3>
              <NotifyChoice
                label="Notify me about this conversation"
                value={chat.notify}
                onChoose={(notify) => does(() => changeChat(chat.id, { notify }))}
              />
              <p className="mt-2 text-caption text-text-muted">
                {chat.notify === null ? BY_DEFAULT[chat.lane] : ''} A person’s own setting wins.
              </p>
            </section>
          </NeedsServer>
          {chat.members.length > 0 && (
            <section className="border-t border-line py-4">
              <h3 className="mb-1 text-small font-semibold">People</h3>
              <ul>
                {chat.members.map((member) => (
                  <Member
                    key={member.personId ?? member.address}
                    member={member}
                    onDone={does}
                    onBlock={(id, name) => does(() => block(queries, id, name).then(onBlocked))}
                  />
                ))}
              </ul>
            </section>
          )}
          <NeedsServer>
            {movable && (
              <section className="border-t border-line py-4">
                <Button
                  variant="secondary"
                  className="w-full"
                  onClick={() =>
                    does(() =>
                      changeChat(chat.id, { lane: chat.lane === 'people' ? 'updates' : 'people' }),
                    )
                  }
                >
                  Move to {chat.lane === 'people' ? 'Updates' : 'People'}
                </Button>
              </section>
            )}
          </NeedsServer>
          <section className="border-t border-line py-4">
            <h3 className="mb-2 text-small font-semibold">Files</h3>
            <Button variant="secondary" className="w-full" onClick={() => onShow('files')}>
              <Paperclip className="size-4" aria-hidden="true" />
              {chat.files === 1 ? '1 file' : `${chat.files} files`}
            </Button>
          </section>
        </div>
      )}
    </aside>
  );
}
