import type { Attachment, MessageView, Summary } from '@jodmai/core/api';
import { useQuery } from '@tanstack/react-query';
import { Download, FileText, ImageIcon, TriangleAlert } from 'lucide-react';
import { useMemo, useState } from 'react';
import { explain } from '../../api/errors.ts';
import { fetchMessage } from '../../api/mail.ts';
import { Alert } from '../../components/Alert.tsx';
import { MessageFrame } from '../../components/MessageFrame.tsx';
import { sanitizeMailHtml } from '../../components/sanitize.ts';
import { Avatar } from './Avatar.tsx';
import { fileSize, fullTime, hasThai, shortTime } from './format.ts';
import { personName } from './ThreadList.tsx';

const WEB_ADDRESS = /(https?:\/\/[^\s<>"'()[\]]+)/g;

/** Plain text, with its web addresses as links that tell the other side nothing. */
function Words({ text }: { text: string }) {
  return (
    <div
      lang={hasThai(text) ? 'th' : undefined}
      className="font-mail text-body break-words whitespace-pre-wrap"
    >
      {text.split(WEB_ADDRESS).map((piece, i) =>
        i % 2 ? (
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
  if (quoteStart === null || quoteStart === 0) return <Words text={text} />;
  return (
    <>
      <Words text={text.slice(0, quoteStart).trimEnd()} />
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
          <Words text={text.slice(quoteStart)} />
        </div>
      )}
    </>
  );
}

function HtmlBody({ html, attachments }: { html: string; attachments: Attachment[] }) {
  const cleaned = useMemo(() => {
    const parts = new Map(
      attachments.flatMap((a) => (a.contentId ? [[a.contentId, a.id] as const] : [])),
    );
    return sanitizeMailHtml(html, {
      cidUrl: (cid) => {
        const id = parts.get(cid);
        return id ? `/api/attachments/${id}` : null;
      },
    });
  }, [html, attachments]);
  return (
    <>
      {cleaned.blockedRemote > 0 && (
        <p className="mb-2 text-small text-text-muted">
          Pictures from elsewhere are not shown, so that the sender cannot see you reading.
        </p>
      )}
      <MessageFrame html={cleaned.html} />
    </>
  );
}

function Files({ files }: { files: Attachment[] }) {
  if (files.length === 0) return null;
  const total = files.reduce((sum, file) => sum + file.size, 0);
  return (
    <section aria-label="Files" className="mt-4">
      <p className="mb-2 text-small text-text-muted">
        {files.length === 1 ? '1 file' : `${files.length} files`}, {fileSize(total)}
      </p>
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
    </section>
  );
}

function Warnings({ message }: { message: MessageView }) {
  const { marks, from } = message;
  if (!marks.suspicious && !marks.unverified) return null;
  return (
    <div role="note" className="mb-4 flex gap-3 rounded-md bg-warn-soft p-4 text-small">
      <TriangleAlert className="size-5 shrink-0 text-warn" aria-hidden="true" />
      <div>
        <p className="font-semibold text-warn">
          {marks.suspicious ? 'This message may be a trick.' : 'This sender could not be verified.'}
        </p>
        <p>
          {marks.suspicious
            ? `It calls itself “${personName(from)}”, but it was sent from ${from.address}. Do not type a password anywhere it sends you.`
            : `It says it is from ${from.address ?? 'nobody'}, and nothing shows that it is.`}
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
          : 'This message could not be taken in completely. It will be tried again after an update.'}{' '}
        <a href={raw} download className="font-semibold text-accent underline">
          Download the original
        </a>
      </p>
    );
  }
  return message.html === null ? (
    <TextBody message={message} />
  ) : (
    <HtmlBody html={message.html} attachments={message.attachments} />
  );
}

export function Message({ summary, first }: { summary: Summary; first: boolean }) {
  const [open, setOpen] = useState(first || !summary.seen);
  const message = useQuery({
    queryKey: ['message', summary.id],
    queryFn: () => fetchMessage(summary.id),
    enabled: open,
  });
  const name = summary.marks.you ? 'You' : personName(summary.from);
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
          <span className="w-32 shrink-0 truncate font-semibold">{name}</span>
          <span className="min-w-0 flex-1 truncate text-small text-text-muted">
            {summary.preview}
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
          <p className="truncate font-semibold">
            {name}
            {summary.marks.newInThread && (
              <span className="ml-2 rounded-sm bg-warn-soft px-1 text-caption font-normal text-warn">
                new in this conversation
              </span>
            )}
          </p>
          <p className="truncate text-small text-text-muted">
            {summary.marks.unverified || summary.marks.unusualAddress
              ? summary.from.address
              : `to ${to || 'nobody listed'}`}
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
          <Body message={message.data} />
          <Files files={message.data.attachments.filter((a) => !a.inline)} />
        </>
      )}
    </article>
  );
}
