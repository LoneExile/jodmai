/** One mail on a page of its own, as it was laid out. */

import type { ChatMessage } from '@jodmai/core/api';
import type { ReplyMode } from '@jodmai/core/reply';
import { Archive, ArrowLeft, Forward, Reply, ReplyAll } from 'lucide-react';
import { useEffect } from 'react';
import { Button } from '../../components/Button.tsx';
import { NeedsServer } from '../../components/NeedsServer.tsx';
import { hasThai } from '../desk/format.ts';
import { Message } from '../desk/Message.tsx';

export function LetterView({
  messageId,
  messages,
  earlier,
  onEarlier,
  onBack,
  onReply,
  onArchive,
}: {
  messageId: string;
  messages: ChatMessage[];
  /** There is older mail in the conversation still to be asked for. */
  earlier: boolean;
  onEarlier(): void;
  onBack(): void;
  onReply(mode: ReplyMode): void;
  onArchive(): void;
}) {
  const message = messages.find((one) => one.id === messageId);
  // A link to an old one, or a page loaded anew: it is looked for further back.
  useEffect(() => {
    if (!message && earlier) onEarlier();
  }, [message, earlier, onEarlier]);
  const several = !!message && message.to.length + message.cc.length + message.unlisted > 1;
  const icon = (label: string, Icon: typeof Reply, onClick: () => void) => (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="flex size-9 items-center justify-center rounded-md text-text-muted hover:bg-bg-hover hover:text-text pointer-coarse:size-11"
    >
      <Icon className="size-5" aria-hidden="true" />
    </button>
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-14 shrink-0 items-center gap-1 border-b border-line px-2 md:h-16 md:px-5">
        <Button variant="link" onClick={onBack}>
          <ArrowLeft className="size-4" aria-hidden="true" />
          Back to conversation
        </Button>
        <span className="ml-auto" />
        <NeedsServer>
          {message && (
            <>
              {icon('Reply', Reply, () => onReply('sender'))}
              {icon('Forward', Forward, () => onReply('forward'))}
              {icon('Archive', Archive, onArchive)}
            </>
          )}
        </NeedsServer>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[680px] px-4 py-6 md:py-8">
          {message ? (
            <>
              <h2
                lang={hasThai(message.subject) ? 'th' : undefined}
                className="mb-2 text-title font-bold"
              >
                {message.subject || '(no subject)'}
              </h2>
              <Message key={message.id} summary={message} first />
              <NeedsServer>
                <div className="mt-4 flex flex-wrap gap-2">
                  <Button onClick={() => onReply('sender')}>
                    <Reply className="size-4" aria-hidden="true" />
                    Write back
                  </Button>
                  {several && (
                    <Button variant="link" onClick={() => onReply('all')}>
                      <ReplyAll className="size-4" aria-hidden="true" />
                      Reply to everyone
                    </Button>
                  )}
                </div>
              </NeedsServer>
            </>
          ) : (
            <p className="text-text-muted">
              {earlier ? 'Loading…' : 'This mail is not in the conversation any more.'}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
