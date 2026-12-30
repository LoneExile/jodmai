import type { ChatMessage } from '@jodmai/core/api';
import { BookOpen } from 'lucide-react';
import { Button } from '../../components/Button.tsx';
import { SpamNote } from '../../components/SpamNote.tsx';
import { Avatar } from '../desk/Avatar.tsx';
import { fullTime, hasThai } from '../desk/format.ts';
import { personName } from '../desk/Sender.tsx';
import { Whose } from './Bubble.tsx';

/** More than its three lines show. */
const BEGINNING = 400;
/** About two hundred words a minute; Thai puts no spaces between its words. */
const CHARS_A_MINUTE = 1000;

/** A long mail, or one its sender laid out: its beginning, and a page of its own to read it. */
export function LetterCard({
  message,
  group,
  onRead,
}: {
  message: ChatMessage;
  group: boolean;
  onRead(): void;
}) {
  const mine = message.outgoing;
  const { suspicious } = message.marks;
  const files = message.files.filter((file) => !file.inBody).length;
  const minutes = Math.max(1, Math.round(message.text.length / CHARS_A_MINUTE));
  const about = [
    'Letter',
    `${minutes} min read`,
    ...(files ? [files === 1 ? '1 file' : `${files} files`] : []),
  ];
  return (
    <article
      data-mail={message.id}
      aria-label={`Letter from ${mine ? 'you' : personName(message.from)}`}
      className={`flex items-end gap-2 ${mine ? 'justify-end' : ''}`}
    >
      {!mine && (
        <span className="origin-bottom-left scale-75 max-md:-mr-2">
          <Avatar name={personName(message.from)} warn={suspicious} />
        </span>
      )}
      <div
        className={`flex w-full max-w-[520px] min-w-0 flex-col items-start gap-2 rounded-lg border border-line p-4 ${mine ? 'bg-accent-soft' : ''}`}
      >
        {!mine && (
          <div>
            <Whose from={message.from} group={group} />
          </div>
        )}
        {suspicious && (
          <p className="w-full rounded-md bg-warn-soft p-2 text-small text-warn">
            This message may be a trick.
          </p>
        )}
        <p className="flex w-full items-center gap-2 text-caption text-text-muted">
          <BookOpen className="size-3.5" aria-hidden="true" />
          {about.join(' · ')}
          <span className="ml-auto">{fullTime(message.at)}</span>
        </p>
        <h3
          lang={hasThai(message.subject) ? 'th' : undefined}
          className="text-heading font-semibold break-words"
        >
          {message.subject || '(no subject)'}
        </h3>
        <p lang={hasThai(message.text) ? 'th' : undefined} className="line-clamp-3 text-text-muted">
          {message.text.slice(0, BEGINNING)}
        </p>
        <Button variant="secondary" onClick={onRead}>
          <BookOpen className="size-4" aria-hidden="true" />
          Read letter
        </Button>
        <SpamNote id={message.id} reasons={message.spam} />
      </div>
    </article>
  );
}
