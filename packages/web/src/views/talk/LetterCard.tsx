import type { ChatMessage } from '@jodmai/core/api';
import { BookOpen } from 'lucide-react';
import { Button } from '../../components/Button.tsx';
import { fullTime, hasThai } from '../desk/format.ts';
import { personName } from '../desk/Sender.tsx';

/** More than its three lines show. */
const BEGINNING = 400;
/** About two hundred words a minute; Thai puts no spaces between its words. */
const CHARS_A_MINUTE = 1000;

/** A long mail, or one its sender laid out: its beginning, and a page of its own to read it. */
export function LetterCard({ message, onRead }: { message: ChatMessage; onRead(): void }) {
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
      aria-label={`Letter from ${message.outgoing ? 'you' : personName(message.from)}`}
      className={`flex ${message.outgoing ? 'justify-end' : ''}`}
    >
      <div
        className={`flex w-full max-w-[520px] flex-col items-start gap-2 rounded-lg border border-line p-4 ${message.outgoing ? 'bg-accent-soft' : ''}`}
      >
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
      </div>
    </article>
  );
}
