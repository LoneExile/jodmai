/**
 * One mail as a chat line: its own new words as plain text, never its HTML, with what it
 * quotes a press away.
 */

import type { ChatMessage, Person } from '@jodmai/core/api';
import type { ReplyMode } from '@jodmai/core/reply';
import { useQueryClient } from '@tanstack/react-query';
import { BookOpen, Ellipsis, Forward, Image, Paperclip, Reply, ReplyAll } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { refresh } from '../../api/live.ts';
import { chooseNotify } from '../../api/push.ts';
import { NeedsServer } from '../../components/NeedsServer.tsx';
import { NotifyChoice } from '../../components/NotifyChoice.tsx';
import { SendLine } from '../../components/SendState.tsx';
import { Avatar } from '../desk/Avatar.tsx';
import { clock } from '../desk/format.ts';
import { Words } from '../desk/Message.tsx';
import { besideName, NotTheirs, personName } from '../desk/Sender.tsx';
import { FileCard } from './FileCard.tsx';
import { shortName } from './naming.ts';

/** More of its files than these are looked at among the conversation's. */
const SHOWN = 2;

export type MessageActions = {
  reply(messageId: string, mode: ReplyMode): void;
  forward(messageId: string): void;
  letter(messageId: string): void;
  chat(chatId: string): void;
  files(): void;
};

function Item({
  icon,
  onClick,
  children,
}: {
  icon: ReactNode;
  onClick(): void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      className="flex h-10 w-full items-center gap-3 rounded-md px-3 text-left hover:bg-bg-hover pointer-coarse:h-11"
    >
      {icon}
      {children}
    </button>
  );
}

function Menu({ message, actions }: { message: ChatMessage; actions: MessageActions }) {
  const [open, setOpen] = useState(false);
  const queries = useQueryClient();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    const pressed = (event: KeyboardEvent) => event.key === 'Escape' && setOpen(false);
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', pressed);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', pressed);
    };
  }, [open]);
  const does = (what: () => void) => () => {
    setOpen(false);
    what();
  };
  const several = message.to.length + message.cc.length + message.unlisted > 1;
  const sender = message.sender;
  return (
    <div ref={box} className="relative self-center">
      <button
        type="button"
        aria-label="Message actions"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex size-8 items-center justify-center rounded-md text-text-muted opacity-0 group-hover:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100 hover:bg-bg-hover pointer-coarse:size-11 pointer-coarse:opacity-100"
      >
        <Ellipsis className="size-4" aria-hidden="true" />
      </button>
      {open && (
        <div
          role="menu"
          className={`absolute bottom-full z-20 w-70 rounded-lg border border-line bg-bg-raised p-2 text-ui shadow-xl ${message.outgoing ? 'right-0' : 'left-0 max-md:right-0 max-md:left-auto'}`}
        >
          <NeedsServer>
            <Item
              icon={<Reply className="size-4" aria-hidden="true" />}
              onClick={does(() => actions.reply(message.id, 'sender'))}
            >
              Reply
            </Item>
          </NeedsServer>
          {several && (
            <NeedsServer>
              <Item
                icon={<ReplyAll className="size-4" aria-hidden="true" />}
                onClick={does(() => actions.reply(message.id, 'all'))}
              >
                Reply to everyone
              </Item>
            </NeedsServer>
          )}
          <Item
            icon={<BookOpen className="size-4" aria-hidden="true" />}
            onClick={does(() => actions.letter(message.id))}
          >
            Open as letter
          </Item>
          <NeedsServer>
            <Item
              icon={<Forward className="size-4" aria-hidden="true" />}
              onClick={does(() => actions.forward(message.id))}
            >
              Forward
            </Item>
          </NeedsServer>
          <NeedsServer>
            {sender && (
              <div className="mt-2 border-t border-line pt-2">
                <p className="px-1 pb-1 text-caption text-text-muted">
                  Notify me about mail from {personName(message.from)}
                </p>
                <NotifyChoice
                  label={`Notify me about mail from ${personName(message.from)}`}
                  value={sender.notify}
                  onChoose={(choice) =>
                    void chooseNotify(sender.personId, choice).then(() => refresh(queries))
                  }
                />
              </div>
            )}
          </NeedsServer>
        </div>
      )}
    </div>
  );
}

const names = (people: Person[]) => people.map(shortName).join(', ');

/** Whose a mail is, said where the conversation alone does not: in a group, or from a stranger. */
export function Whose({ from, group }: { from: Person; group: boolean }) {
  const address = besideName(from);
  return (
    <>
      {(group || address) && (
        <p className="mb-0.5 text-caption font-semibold break-all">
          {shortName(from)}
          {address && from.name && (
            <span className="ml-1 font-normal text-text-muted">{address}</span>
          )}
        </p>
      )}
      <NotTheirs person={from} />
    </>
  );
}

export function Bubble({
  message,
  group,
  actions,
}: {
  message: ChatMessage;
  /** Of several people: each line says whose it is. */
  group: boolean;
  actions: MessageActions;
}) {
  const [all, setAll] = useState(false);
  const mine = message.outgoing;
  const { suspicious } = message.marks;
  const text = all && message.full !== undefined ? message.full : message.text;
  const who = mine ? 'you' : personName(message.from);
  const files = message.files.filter((file) => !file.inBody);
  const pictures = message.files.length - files.length;
  return (
    <article
      data-mail={message.id}
      aria-label={`Message from ${who}`}
      className={`group flex items-end gap-2 ${mine ? 'justify-end' : ''}`}
    >
      {!mine && (
        <span className="origin-bottom-left scale-75 max-md:-mr-2">
          <Avatar name={personName(message.from)} warn={suspicious} />
        </span>
      )}
      {mine && <Menu message={message} actions={actions} />}
      <div
        className={`flex max-w-[min(560px,80%)] min-w-0 flex-col gap-1 ${mine ? 'items-end' : 'items-start'}`}
      >
        {(message.added || message.missing) && (
          <p className="text-caption text-text-muted">
            {message.added && `+ ${names(message.added)}`}
            {message.added && message.missing && ' · '}
            {message.missing && `without ${names(message.missing)}`}
          </p>
        )}
        <div
          className={`max-w-full min-w-32 rounded-lg px-4 py-2.5 ${mine ? 'bg-accent-soft' : 'bg-bg-subtle'}`}
        >
          {!mine && <Whose from={message.from} group={group} />}
          {suspicious && (
            <p className="mb-2 rounded-md bg-warn-soft p-2 text-small text-warn">
              This message may be a trick. Its links are switched off.
            </p>
          )}
          {message.blindCopied && (
            <p className="text-caption text-text-muted">You were blind-copied</p>
          )}
          {text ? (
            <Words text={text} off={suspicious} />
          ) : (
            <p className="text-text-muted">No text</p>
          )}
          {message.full !== undefined && (
            <button
              type="button"
              aria-expanded={all}
              onClick={() => setAll(!all)}
              className="text-small font-semibold text-accent hover:underline pointer-coarse:h-11"
            >
              {all ? 'Hide quoted text' : 'Show quoted text'}
            </button>
          )}
          <p className="text-right text-caption text-text-muted">{clock(message.at)}</p>
        </div>
        {files.length > 0 && (
          <ul aria-label="Files" className="flex max-w-full flex-wrap gap-2">
            {files.slice(0, SHOWN).map((file, i) => (
              // A phone has room for one.
              <li key={file.id} className={`w-50 max-w-full ${i > 0 ? 'max-md:hidden' : ''}`}>
                <FileCard file={file} />
              </li>
            ))}
            {files.length > 1 && (
              <li className={files.length > SHOWN ? '' : 'md:hidden'}>
                <button
                  type="button"
                  onClick={actions.files}
                  className="flex h-full min-h-11 items-center gap-2 rounded-md border border-line px-4 text-small font-semibold hover:bg-bg-hover"
                >
                  <Paperclip className="size-4" aria-hidden="true" />
                  All {files.length} files
                </button>
              </li>
            )}
          </ul>
        )}
        {pictures > 0 && (
          <button
            type="button"
            onClick={() => actions.letter(message.id)}
            className="flex items-center gap-1.5 text-small text-accent hover:underline pointer-coarse:h-11"
          >
            <Image className="size-4" aria-hidden="true" />
            {pictures === 1 ? '1 picture' : `${pictures} pictures`} in the mail
          </button>
        )}
        {message.send && <SendLine send={message.send} />}
        {message.privately && (
          <button
            type="button"
            onClick={() => actions.chat(message.privately?.chatId as string)}
            className="text-caption text-accent hover:underline pointer-coarse:h-11"
          >
            {message.privately.outgoing
              ? `You replied to ${shortName(message.privately.who)} only`
              : `${shortName(message.privately.who)} replied to you only`}
          </button>
        )}
      </div>
      {!mine && <Menu message={message} actions={actions} />}
    </article>
  );
}
