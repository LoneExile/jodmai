import { type Attachment, type MessageView, pictureLookup, type Summary } from '@jodmai/core/api';
import { htmlToText } from '@jodmai/core/html-text';
import { BREAK, unspacedBreaker } from '@jodmai/core/line-breaks';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, EyeOff, FileText, ImageIcon, TriangleAlert } from 'lucide-react';
import { Fragment, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { acceptPerson } from '../../api/chats.ts';
import { explain } from '../../api/errors.ts';
import { refresh } from '../../api/live.ts';
import { fetchMessage, unsubscribe } from '../../api/mail.ts';
import { allowPictures, fetchPictureLinks } from '../../api/pictures.ts';
import { Alert } from '../../components/Alert.tsx';
import { Button } from '../../components/Button.tsx';
import { useCompose } from '../../components/ComposeProvider.tsx';
import { Fallible } from '../../components/Fallible.tsx';
import { MessageFrame } from '../../components/MessageFrame.tsx';
import { NeedsServer, ServerLink } from '../../components/NeedsServer.tsx';
import { SendLine } from '../../components/SendState.tsx';
import { SpamNote } from '../../components/SpamNote.tsx';
import { type Cleaned, sanitizeMailHtml } from '../../components/sanitize.ts';
import { Avatar } from './Avatar.tsx';
import { fileSize, fullTime, hasThai, shortTime } from './format.ts';
import { useOpening } from './opening.ts';
import { Address, besideName, NotTheirs, personName } from './Sender.tsx';

const WEB_ADDRESS = /(https?:\/\/[^\s<>"'()[\]]+)/g;
/** As much text, and as many links, as a page lays out without keeping the reader waiting. */
const MOST_TEXT = 80_000;
const MOST_LINKS = 200;

/**
 * Plain text, with its web addresses as links that tell the other side nothing. Of a mail
 * that may be a trick they are only words.
 */
export function Words({ text, off }: { text: string; off: boolean }) {
  const broken = unspacedBreaker();
  // Where a long run may be broken; a copy of it stays whole.
  const words = (piece: string): ReactNode[] =>
    broken(piece)
      .split(BREAK)
      .flatMap((part, i) =>
        i === 0
          ? [part]
          : [
              // biome-ignore lint/suspicious/noArrayIndexKey: the pieces of one text never move
              <wbr key={i} />,
              part,
            ],
      );
  return (
    <div
      lang={hasThai(text) ? 'th' : undefined}
      className="font-mail text-body break-words whitespace-pre-wrap [font-kerning:none]"
    >
      {text.split(WEB_ADDRESS).map((piece, i) =>
        i % 2 === 0 || i > 2 * MOST_LINKS ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: the pieces of one text never move
          <Fragment key={i}>{words(piece)}</Fragment>
        ) : off ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: the pieces of one text never move
          <span key={i} className="text-text-muted line-through">
            {words(piece)}
          </span>
        ) : (
          <a
            // biome-ignore lint/suspicious/noArrayIndexKey: the pieces of one text never move
            key={i}
            href={piece}
            target="_blank"
            rel="noopener noreferrer"
            className="text-accent underline"
          >
            {words(piece)}
          </a>
        ),
      )}
    </div>
  );
}

function Original({ message }: { message: MessageView }) {
  return (
    <ServerLink
      href={`/api/messages/${message.id}/raw`}
      download
      className="font-semibold text-accent underline"
    >
      Download the original
    </ServerLink>
  );
}

function TextBody({ message }: { message: MessageView }) {
  const [quoted, setQuoted] = useState(false);
  const { quoteStart } = message;
  const text = message.text.slice(0, MOST_TEXT);
  const off = message.marks.suspicious;
  const rest = message.text.length > MOST_TEXT && (
    <p className="mt-3 text-small text-text-muted">
      Only the beginning is shown here. <Original message={message} />
    </p>
  );
  if (quoteStart === null || quoteStart === 0 || quoteStart >= text.length) {
    return (
      <>
        <Words text={text} off={off} />
        {rest}
      </>
    );
  }
  return (
    <>
      <Words text={text.slice(0, quoteStart).trimEnd()} off={off} />
      <button
        type="button"
        aria-expanded={quoted}
        onClick={() => setQuoted(!quoted)}
        className="mt-2 text-small font-semibold text-accent hover:underline"
      >
        {quoted ? 'Hide quoted text' : 'Show quoted text'}
      </button>
      {quoted && (
        <div className="mt-2 border-l-2 border-line pl-3 text-text-muted">
          <Words text={text.slice(quoteStart)} off={off} />
        </div>
      )}
      {rest}
    </>
  );
}

/** Where a link goes is for the app to say, outside anything the sender draws. */
function Elsewhere({ links }: { links: Cleaned['elsewhere'] }) {
  if (links.length === 0) return null;
  return (
    <ul
      aria-label="Links that go elsewhere"
      className="mb-3 rounded-md bg-warn-soft p-3 text-small"
    >
      {links.map(({ shown, real }) => (
        <li key={`${shown} ${real}`} className="break-all">
          A link here says <strong>{shown}</strong> but goes to{' '}
          <strong className="text-warn">{real}</strong>.
        </li>
      ))}
    </ul>
  );
}

/**
 * The HTML made fit to be shown, or null when the message has none that is shown: cleaned once
 * for the body and for the files beside it.
 */
function useCleaned(
  message: MessageView,
  links: Record<string, string> | undefined,
): Cleaned | null {
  const { attachments, picturesTooLarge, tooComplex } = message;
  const html = tooComplex || message.marks.attention ? null : message.html;
  return useMemo(() => {
    if (html === null) return null;
    const shown = pictureLookup(picturesTooLarge ? [] : attachments);
    return sanitizeMailHtml(html, {
      cidUrl: (source) => {
        const id = shown(source)?.id;
        return id ? `/api/attachments/${id}` : null;
      },
      remoteUrl: links && ((source) => links[source] ?? null),
    });
  }, [html, attachments, picturesTooLarge, links]);
}

/** The pictures from elsewhere: waiting to be asked for, unless he has said they may be shown. */
function usePictures(message: MessageView) {
  const [asked, setAsked] = useState(false);
  const shown = (asked || message.picturesAllowed) && !message.marks.suspicious;
  const found = useQuery({
    queryKey: ['pictures', message.id],
    queryFn: () => fetchPictureLinks(message.id),
    enabled: shown,
    // The links are good for a day.
    staleTime: 3_600_000,
  });
  return {
    links: shown ? found.data : undefined,
    shown,
    show: () => setAsked(true),
    failed: found.error,
  };
}

function PicturesBlocked({ message, onShow }: { message: MessageView; onShow: () => void }) {
  const queries = useQueryClient();
  const { sender, auth, marks } = message;
  const always = useMutation({
    mutationFn: (personId: string) => allowPictures(personId, true),
    onSuccess: () => refresh(queries),
  });
  return (
    <div className="mb-4 flex gap-3 rounded-md bg-bg-selected p-4 text-small">
      <EyeOff className="size-5 shrink-0 text-accent" aria-hidden="true" />
      <div>
        <p className="font-semibold">Remote images are blocked</p>
        <p className="text-text-muted">
          {marks.suspicious
            ? 'They stay blocked in a mail that may be a trick.'
            : 'Loading them tells the sender that you opened this mail.'}
        </p>
        {!marks.suspicious && (
          <div className="mt-2 flex flex-wrap gap-2">
            <Button variant="secondary" onClick={onShow}>
              Show images
            </Button>
            {sender && auth.verified && (
              <Button
                variant="link"
                disabled={always.isPending}
                onClick={() => always.mutate(sender.personId)}
              >
                Always for this sender
              </Button>
            )}
          </div>
        )}
        {always.isError && <Alert>{explain(always.error)}</Alert>}
      </div>
    </div>
  );
}

function HtmlBody({
  message,
  cleaned,
  onShown,
  pictures,
}: {
  message: MessageView;
  cleaned: Cleaned;
  onShown: () => void;
  pictures: ReturnType<typeof usePictures>;
}) {
  const { picturesTooLarge } = message;
  const [light, setLight] = useState(false);
  return (
    <>
      {!cleaned.coloured && (
        <button
          type="button"
          onClick={() => setLight(!light)}
          className="only-dark mb-2 text-small font-semibold text-accent hover:underline"
        >
          {light ? 'Dark background' : 'Light background'}
        </button>
      )}
      {cleaned.blockedRemote > 0 && !pictures.shown && (
        <NeedsServer>
          <PicturesBlocked message={message} onShow={pictures.show} />
        </NeedsServer>
      )}
      {pictures.failed && <Alert>{explain(pictures.failed)}</Alert>}
      {picturesTooLarge && (
        <p className="mb-2 text-small text-text-muted">
          The pictures in this message are too large to show here.{' '}
          <ServerLink
            href={`/api/messages/${message.id}/raw`}
            download
            className="font-semibold text-accent underline"
          >
            Download the original
          </ServerLink>
        </p>
      )}
      <Elsewhere links={cleaned.elsewhere} />
      <MessageFrame html={cleaned.html} themed={!cleaned.coloured && !light} onShown={onShown} />
    </>
  );
}

/** Where the links of a mail that may be a trick went, now that none of them goes anywhere. */
function LinksOff({ linksOff }: { linksOff: MessageView['linksOff'] }) {
  if (!linksOff || linksOff.links.length === 0) return null;
  return (
    <section
      aria-label="Links switched off"
      className="mb-4 rounded-md border border-line p-3 text-small"
    >
      <p className="mb-1 font-semibold">Links are switched off. They led to:</p>
      <ul className="text-text-muted">
        {linksOff.links.map(({ text, target }) => (
          <li key={target} className="break-all">
            {text && text !== target ? `“${text}”: ` : ''}
            <span className="text-text">{target}</span>
          </li>
        ))}
      </ul>
      {linksOff.more > 0 && <p className="text-text-muted">and {linksOff.more} more</p>}
    </section>
  );
}

function FileCards({ files }: { files: Attachment[] }) {
  return (
    <ul className="grid grid-cols-2 gap-2 lg:grid-cols-3">
      {files.map((file) => {
        const Icon = file.contentType.startsWith('image/') ? ImageIcon : FileText;
        return (
          <li key={file.id} className="min-w-0">
            <ServerLink
              href={`/api/attachments/${file.id}`}
              download={file.filename}
              className="flex items-center gap-3 rounded-md border border-line p-3 hover:bg-bg-hover"
            >
              <Icon className="size-5 shrink-0 text-accent" aria-hidden="true" />
              <span className="min-w-0">
                <span className="block truncate text-small font-semibold">{file.filename}</span>
                <span className="block text-caption text-text-muted">{fileSize(file.size)}</span>
              </span>
            </ServerLink>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Every file of the message. The pictures the body shows are folded away at the end; the rest
 * are what a list row counts.
 */
function Files({ message, bodyShown }: { message: MessageView; bodyShown: boolean }) {
  const apart = (a: Attachment) => a.inBody && bodyShown && !message.picturesTooLarge;
  const files = message.attachments.filter((a) => !apart(a));
  const pictures = message.attachments.filter(apart);
  if (message.attachments.length === 0) return null;
  const total = files.reduce((sum, file) => sum + file.size, 0);
  return (
    <section aria-label="Files" className="mt-4">
      {files.length > 0 && (
        <>
          <p className="mb-2 text-small text-text-muted">
            {files.length === 1 ? '1 file' : `${files.length} files`}, {fileSize(total)}
          </p>
          <FileCards files={files} />
        </>
      )}
      {pictures.length > 0 && (
        <details className="mt-2">
          <summary className="cursor-pointer py-1 text-small text-text-muted pointer-coarse:py-3">
            {pictures.length === 1 ? '1 picture' : `${pictures.length} pictures`} shown in the mail
          </summary>
          <FileCards files={pictures} />
        </details>
      )}
    </section>
  );
}

function Warnings({
  message,
  onSpam,
}: {
  message: MessageView;
  onSpam?: (() => void) | undefined;
}) {
  const { marks, from, acceptable } = message;
  const queries = useQueryClient();
  const known = useMutation({ mutationFn: acceptPerson, onSuccess: () => refresh(queries) });
  if (!marks.suspicious && !marks.unverified) return null;
  const address = from.address ?? 'nobody';
  const calls = from.claimed ? `It calls itself “${from.claimed}”, but it` : 'It';
  const said = from.looksLike
    ? `${calls} was sent from ${address}, which looks like ${from.looksLike} and is not it.`
    : from.claimed
      ? `${calls} was sent from ${address}.`
      : `It says it is from ${address}, and nothing shows that it is.`;
  return (
    <div role="note" className="mb-4 flex gap-3 rounded-md bg-warn-soft p-4 text-small">
      <TriangleAlert className="size-5 shrink-0 text-warn" aria-hidden="true" />
      <div>
        <p className="font-semibold text-warn">
          {marks.suspicious ? 'This message may be a trick.' : 'This sender could not be verified.'}
        </p>
        <p className="break-words">
          {said}
          {marks.unusualAddress && ' The address has letters that pass for others.'}
          {marks.suspicious && ' Do not type a password anywhere it sends you.'}
        </p>
        {marks.suspicious && (onSpam || acceptable) && (
          <div className="mt-2 flex flex-wrap gap-2">
            {onSpam && (
              <Button variant="warn" onClick={onSpam}>
                Move to spam
              </Button>
            )}
            {acceptable && (
              <Button
                variant="link"
                disabled={known.isPending}
                onClick={() => known.mutate(acceptable)}
              >
                I know this sender
              </Button>
            )}
          </div>
        )}
        {known.isError && <Alert>{explain(known.error)}</Alert>}
      </div>
    </div>
  );
}

/** What is worth knowing of a sender that is no sign of a trick. */
function Notes({ message }: { message: MessageView }) {
  const { firstContact, repliesElsewhere } = message;
  if (!firstContact && !repliesElsewhere) return null;
  return (
    <p className="mb-3 break-words text-caption text-text-muted">
      {firstContact && 'First mail from this address. '}
      {repliesElsewhere && `A reply goes to ${repliesElsewhere}, not to the sender.`}
    </p>
  );
}

function Body({
  message,
  cleaned,
  onShown,
  pictures,
}: {
  message: MessageView;
  cleaned: Cleaned | null;
  onShown: () => void;
  pictures: ReturnType<typeof usePictures>;
}) {
  if (message.marks.attention) {
    return (
      <p className="rounded-md bg-bg-subtle p-4">
        This message could not be taken in completely. It will be tried again.{' '}
        <Original message={message} />
      </p>
    );
  }
  if (message.tooComplex || cleaned?.tooCostly) {
    return (
      <AsWords message={message}>
        This message is too complex to show as it was sent, so here are its words.
      </AsWords>
    );
  }
  return cleaned ? (
    <HtmlBody message={message} cleaned={cleaned} onShown={onShown} pictures={pictures} />
  ) : (
    <TextBody message={message} />
  );
}

/** A mail read as its words because it could not be, or must not be, built as sent. */
function AsWords({ message, children }: { message: MessageView; children: ReactNode }) {
  // The words of what would have been shown: a plain part may be shorter, or only stand in.
  const words = useMemo(
    () => (message.html === null ? '' : htmlToText(message.html)),
    [message.html],
  );
  return (
    <>
      <p className="mb-3 rounded-md bg-bg-subtle p-3 text-small text-text-muted">
        {children} <Original message={message} />
      </p>
      <TextBody message={words ? { ...message, text: words, quoteStart: null } : message} />
    </>
  );
}

function Content({ message }: { message: MessageView }) {
  const opening = useOpening(message.id);
  if (opening.state === 'asking') return null;
  if (opening.state === 'held') {
    return (
      <>
        <AsWords message={message}>
          This message did not open cleanly last time, so here are its words.{' '}
          <button type="button" onClick={opening.retry} className="font-semibold text-accent">
            Show it as sent
          </button>
        </AsWords>
        <Files message={message} bodyShown={false} />
      </>
    );
  }
  // Whatever goes wrong while one mail is built stays with that mail.
  return (
    <Fallible
      fallback={
        <>
          <AsWords message={message}>
            This message could not be shown as it was sent, so here are its words.
          </AsWords>
          <Files message={message} bodyShown={false} />
        </>
      }
    >
      <Opened message={message} onShown={opening.shown} />
    </Fallible>
  );
}

function Opened({ message, onShown }: { message: MessageView; onShown: () => void }) {
  const pictures = usePictures(message);
  const cleaned = useCleaned(message, pictures.links);
  const framed = cleaned !== null && !cleaned.tooCostly;
  // Words alone are on the screen at once; a frame says for itself when it is.
  useEffect(() => {
    if (!framed) onShown();
  }, [framed, onShown]);
  return (
    <>
      <Body message={message} cleaned={cleaned} onShown={onShown} pictures={pictures} />
      <Files message={message} bodyShown={framed} />
    </>
  );
}

/** Asks a list to stop, on his click and his yes: by request, a mail of his, or its page. */
function Unsubscribe({ id, from }: { id: string; from: string }) {
  const queries = useQueryClient();
  const compose = useCompose();
  const leave = useMutation({
    mutationFn: () => unsubscribe(id),
    onSuccess: (left) => {
      if (left.done !== 'draft') return;
      refresh(queries);
      compose.open(left.draftId);
    },
  });
  const left = leave.data;
  if (left?.done === 'sent') {
    return <span className="shrink-0 text-small text-text-muted">Asked to unsubscribe</span>;
  }
  if (left?.done === 'page') {
    return (
      <a
        href={left.url}
        target="_blank"
        rel="noreferrer noopener"
        className="shrink-0 text-small font-semibold text-accent underline"
      >
        Open the list’s page
      </a>
    );
  }
  return (
    <span className="flex shrink-0 flex-col items-end gap-1">
      <Button
        variant="secondary"
        disabled={leave.isPending}
        onClick={() => {
          if (window.confirm(`Ask ${from} to stop writing to you?`)) leave.mutate();
        }}
      >
        Unsubscribe
      </Button>
      {leave.isError && <Alert>{explain(leave.error)}</Alert>}
    </span>
  );
}

export function Message({
  summary,
  first,
  sought,
  onSpam,
}: {
  summary: Summary;
  first: boolean;
  /** The mail a search came here for: opened, and brought into sight. */
  sought?: boolean;
  /** Takes the conversation to Spam, where that can be done from here. */
  onSpam?: () => void;
}) {
  const [open, setOpen] = useState(first || !summary.seen);
  const article = useRef<HTMLElement>(null);
  useEffect(() => {
    if (sought) setOpen(true);
  }, [sought]);
  useEffect(() => {
    if (sought && open) article.current?.scrollIntoView({ block: 'start' });
  }, [sought, open]);
  // The body of a mail that may be a trick comes without its targets: asked for anew as
  // soon as that judgement changes, never shown from what was kept.
  const message = useQuery({
    queryKey: ['message', summary.id, summary.marks.suspicious],
    queryFn: () => fetchMessage(summary.id),
    enabled: open,
  });
  const { from, marks } = summary;
  const name = marks.you ? 'You' : personName(from);
  const beside = marks.you
    ? null
    : (besideName(from) ?? (marks.unverified || marks.unusualAddress ? from.address : null));
  // An address standing for a name: cut short, the telling end would be lost.
  const address = !marks.you && !from.name ? from.address : null;
  const to = summary.to.map(personName).join(', ');

  if (!open) {
    return (
      <article ref={article} className="border-b border-line">
        <button
          type="button"
          aria-expanded="false"
          onClick={() => setOpen(true)}
          className="flex w-full items-center gap-3 py-2 text-left hover:bg-bg-hover"
        >
          <Avatar name={name} warn={summary.marks.suspicious} />
          <span className="w-40 shrink-0">
            {address ? (
              <Address address={address} className="font-semibold" />
            ) : (
              <span className="block truncate font-semibold">{name}</span>
            )}
            {beside && beside !== address && (
              <Address address={beside} className="text-caption text-text-muted" />
            )}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-small text-text-muted">{summary.preview}</span>
            <NotTheirs person={from} />
          </span>
          <span className="shrink-0 text-caption text-text-muted">{shortTime(summary.at)}</span>
        </button>
      </article>
    );
  }
  return (
    <article ref={article} className="border-b border-line py-4 last:border-0">
      <header className="mb-3 flex items-start gap-3">
        <Avatar name={name} warn={summary.marks.suspicious} />
        <div className="min-w-0 flex-1">
          {/* An address that does not fit beside the name takes its own line, whole. */}
          <p
            className={`flex flex-wrap items-baseline gap-x-2 font-semibold ${address ? 'break-all' : 'break-words'}`}
          >
            <span className="min-w-0">{name}</span>
            {beside && beside !== name && (
              <span className="min-w-0 text-small font-normal [overflow-wrap:anywhere] text-text-muted">
                {beside}
              </span>
            )}
            {summary.marks.newInThread && (
              <span className="rounded-sm bg-warn-soft px-1 text-caption font-normal text-warn">
                new in this conversation
              </span>
            )}
          </p>
          <NotTheirs person={from} />
          <p className="truncate text-small text-text-muted">
            to {to || 'nobody listed'}
            {summary.marks.unusualAddress && ' · unusual address'}
          </p>
        </div>
        <span className="shrink-0 text-caption text-text-muted">{fullTime(summary.at)}</span>
        {message.data?.unsubscribable && (
          <NeedsServer>
            <Unsubscribe id={summary.id} from={name} />
          </NeedsServer>
        )}
        <ServerLink
          href={`/api/messages/${summary.id}/raw`}
          download
          title="Download the original"
          className="rounded-sm p-1 text-text-muted hover:bg-bg-hover"
        >
          <Download className="size-4" aria-label="Download the original" />
        </ServerLink>
      </header>
      {summary.send && <SendLine send={summary.send} />}
      {message.isError && <Alert>{explain(message.error)}</Alert>}
      {message.isPending && <p className="text-text-muted">Loading…</p>}
      {message.data && (
        <>
          <NeedsServer>
            <Warnings message={message.data} onSpam={onSpam} />
          </NeedsServer>
          <SpamNote
            id={summary.id}
            reasons={message.data.spam}
            // The warning above offers the move already for a mail that may be a trick.
            onSpam={message.data.marks.suspicious ? undefined : onSpam}
          />
          <Notes message={message.data} />
          <LinksOff linksOff={message.data.linksOff} />
          <Content message={message.data} />
        </>
      )}
    </article>
  );
}
