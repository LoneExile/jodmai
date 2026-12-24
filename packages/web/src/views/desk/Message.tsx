import { type Attachment, type MessageView, pictureLookup, type Summary } from '@jodmai/core/api';
import { useQuery } from '@tanstack/react-query';
import { Download, FileText, ImageIcon, TriangleAlert } from 'lucide-react';
import { useMemo, useState } from 'react';
import { explain } from '../../api/errors.ts';
import { fetchMessage } from '../../api/mail.ts';
import { Alert } from '../../components/Alert.tsx';
import { MessageFrame } from '../../components/MessageFrame.tsx';
import { type Cleaned, sanitizeMailHtml } from '../../components/sanitize.ts';
import { Avatar } from './Avatar.tsx';
import { fileSize, fullTime, hasThai, shortTime } from './format.ts';
import { Address, besideName, NotTheirs, personName } from './Sender.tsx';

const WEB_ADDRESS = /(https?:\/\/[^\s<>"'()[\]]+)/g;

/**
 * Plain text, with its web addresses as links that tell the other side nothing. Of a mail
 * that may be a trick they are only words.
 */
function Words({ text, off }: { text: string; off: boolean }) {
  return (
    <div
      lang={hasThai(text) ? 'th' : undefined}
      className="font-mail text-body break-words whitespace-pre-wrap"
    >
      {text.split(WEB_ADDRESS).map((piece, i) =>
        i % 2 && off ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: the pieces of one text never move
          <span key={i} className="text-text-muted line-through">
            {piece}
          </span>
        ) : i % 2 ? (
          <a
            // biome-ignore lint/suspicious/noArrayIndexKey: the pieces of one text never move
            key={i}
            href={piece}
            target="_blank"
            rel="noopener noreferrer"
            className="text-accent underline"
          >
            {piece}
          </a>
        ) : (
          piece
        ),
      )}
    </div>
  );
}

function TextBody({ message }: { message: MessageView }) {
  const [quoted, setQuoted] = useState(false);
  const { text, quoteStart } = message;
  const off = message.marks.suspicious;
  if (quoteStart === null || quoteStart === 0) return <Words text={text} off={off} />;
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

function HtmlBody({ message, html }: { message: MessageView; html: string }) {
  const { attachments, picturesTooLarge } = message;
  const cleaned = useMemo(() => {
    const shown = pictureLookup(picturesTooLarge ? [] : attachments);
    return sanitizeMailHtml(html, {
      cidUrl: (source) => {
        const id = shown(source)?.id;
        return id ? `/api/attachments/${id}` : null;
      },
    });
  }, [html, attachments, picturesTooLarge]);
  return (
    <>
      {cleaned.blockedRemote > 0 && (
        <p className="mb-2 text-small text-text-muted">
          Pictures from elsewhere are not shown, so that the sender cannot see you reading.
        </p>
      )}
      {picturesTooLarge && (
        <p className="mb-2 text-small text-text-muted">
          The pictures in this message are too large to show here.{' '}
          <a
            href={`/api/messages/${message.id}/raw`}
            download
            className="font-semibold text-accent underline"
          >
            Download the original
          </a>
        </p>
      )}
      <Elsewhere links={cleaned.elsewhere} />
      <MessageFrame html={cleaned.html} />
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
            <a
              href={`/api/attachments/${file.id}`}
              download={file.filename}
              className="flex items-center gap-3 rounded-md border border-line p-3 hover:bg-bg-hover"
            >
              <Icon className="size-5 shrink-0 text-accent" aria-hidden="true" />
              <span className="min-w-0">
                <span className="block truncate text-small font-semibold">{file.filename}</span>
                <span className="block text-caption text-text-muted">{fileSize(file.size)}</span>
              </span>
            </a>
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
function Files({ message }: { message: MessageView }) {
  const bodyShown = message.html !== null && !message.tooComplex && !message.marks.attention;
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

function Warnings({ message }: { message: MessageView }) {
  const { marks, from } = message;
  if (!marks.suspicious && !marks.unverified) return null;
  const address = from.address ?? 'nobody';
  const said = from.claimed
    ? `It calls itself “${from.claimed}”, but it was sent from ${address}.`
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
      </div>
    </div>
  );
}

function Body({ message }: { message: MessageView }) {
  const raw = `/api/messages/${message.id}/raw`;
  if (message.marks.attention || message.tooComplex) {
    return (
      <p className="rounded-md bg-bg-subtle p-4">
        {message.tooComplex
          ? 'This message is too complex to show.'
          : 'This message could not be taken in completely. It will be tried again.'}{' '}
        <a href={raw} download className="font-semibold text-accent underline">
          Download the original
        </a>
      </p>
    );
  }
  return message.html === null ? (
    <TextBody message={message} />
  ) : (
    <HtmlBody message={message} html={message.html} />
  );
}

export function Message({ summary, first }: { summary: Summary; first: boolean }) {
  const [open, setOpen] = useState(first || !summary.seen);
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
      <article className="border-b border-line">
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
    <article className="border-b border-line py-4 last:border-0">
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
        <a
          href={`/api/messages/${summary.id}/raw`}
          download
          title="Download the original"
          className="rounded-sm p-1 text-text-muted hover:bg-bg-hover"
        >
          <Download className="size-4" aria-label="Download the original" />
        </a>
      </header>
      {message.isError && <Alert>{explain(message.error)}</Alert>}
      {message.isPending && <p className="text-text-muted">Loading…</p>}
      {message.data && (
        <>
          <Warnings message={message.data} />
          <LinksOff linksOff={message.data.linksOff} />
          <Body message={message.data} />
          <Files message={message.data} />
        </>
      )}
    </article>
  );
}
