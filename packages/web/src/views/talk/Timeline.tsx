/** A conversation's mails in the order they came, with its days and topics marked. */
import type { ChatMessage, ChatView } from '@jodmai/core/api';
import { normalizeSubject } from '@jodmai/core/subject';
import { Fragment, useEffect, useLayoutEffect, useRef } from 'react';
import { Button } from '../../components/Button.tsx';
import { dayLabel, hasThai } from '../desk/format.ts';
import { Bubble, type MessageActions } from './Bubble.tsx';
import { LetterCard } from './LetterCard.tsx';

/** Near enough the end that what arrives is scrolled to. */
const AT_END = 48;

export function Timeline({
  chat,
  messages,
  earlier,
  loading,
  onEarlier,
  actions,
  at,
  onEnd,
}: {
  chat: ChatView;
  messages: ChatMessage[];
  earlier: boolean;
  loading: boolean;
  onEarlier(): void;
  actions: MessageActions;
  /** A mail to scroll to in place of the end, once it is here. */
  at: string;
  /** The newest mail is on the screen. */
  onEnd(): void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  /** How far from the end the reader was as older mail was asked for. */
  const held = useRef<number | null>(null);
  const sought = useRef(at);
  // biome-ignore lint/correctness/useExhaustiveDependencies: as the mails on screen change
  useLayoutEffect(() => {
    const view = box.current;
    if (!view) return;
    const wanted =
      sought.current && view.querySelector(`[data-mail="${CSS.escape(sought.current)}"]`);
    if (wanted) {
      sought.current = '';
      held.current = null;
      atEnd.current = false;
      wanted.scrollIntoView({ block: 'center' });
      if (view.scrollHeight - view.scrollTop - view.clientHeight < AT_END) onEnd();
    } else if (held.current !== null) {
      view.scrollTop = view.scrollHeight - held.current;
      held.current = null;
    } else if (atEnd.current) view.scrollTop = view.scrollHeight;
  }, [messages]);
  useEffect(() => {
    const view = box.current;
    if (!view) return;
    const resized = new ResizeObserver(() => {
      if (atEnd.current) view.scrollTop = view.scrollHeight;
    });
    resized.observe(view);
    return () => resized.disconnect();
  }, []);

  const group = chat.members.length > 1 || chat.kind === 'list';
  let day = '';
  let topic = '';
  return (
    <div
      ref={box}
      onScroll={({ currentTarget: view }) => {
        atEnd.current = view.scrollHeight - view.scrollTop - view.clientHeight < AT_END;
        if (atEnd.current && !sought.current) onEnd();
      }}
      className="flex min-h-0 flex-1 flex-col overflow-y-auto px-3 md:px-6"
    >
      <div className="mt-auto flex flex-col gap-2 py-3">
        {earlier && (
          <div className="flex justify-center">
            <Button
              variant="link"
              disabled={loading}
              onClick={() => {
                const view = box.current;
                if (view) held.current = view.scrollHeight - view.scrollTop;
                onEarlier();
              }}
            >
              Show earlier
            </Button>
          </div>
        )}
        {messages.map((message) => {
          const onDay = dayLabel(message.at);
          const newDay = onDay !== day;
          day = onDay;
          const subject = normalizeSubject(message.subject);
          const newTopic = !!subject && subject.toLowerCase() !== topic;
          if (subject) topic = subject.toLowerCase();
          return (
            <Fragment key={message.id}>
              {newDay && (
                <p className="my-2 text-center text-caption font-semibold text-text-muted">
                  {onDay}
                </p>
              )}
              {newTopic && (
                <h3
                  lang={hasThai(subject) ? 'th' : undefined}
                  className="my-2 flex items-center gap-4 text-center text-caption font-bold before:h-px before:min-w-4 before:flex-1 before:bg-line after:h-px after:min-w-4 after:flex-1 after:bg-line"
                >
                  {subject}
                </h3>
              )}
              {message.letter ? (
                <LetterCard
                  message={message}
                  group={group}
                  onRead={() => actions.letter(message.id)}
                />
              ) : (
                <Bubble message={message} group={group} actions={actions} />
              )}
            </Fragment>
          );
        })}
      </div>
    </div>
  );
}
