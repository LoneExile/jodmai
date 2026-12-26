/**
 * Writing a mail: a panel over the Desk, the whole screen on a phone. Every word is kept as
 * it is typed; closing keeps it too.
 */

import type { Draft, DraftFile } from '@jodmai/core/api';
import { htmlToText } from '@jodmai/core/html-text';
import { splitText } from '@jodmai/core/quote';
import { resign } from '@jodmai/core/reply';
import { useQuery } from '@tanstack/react-query';
import {
  Image as ImageIcon,
  Maximize2,
  Minimize2,
  Paperclip,
  Send,
  Trash2,
  Type,
  X,
} from 'lucide-react';
import {
  type DragEvent,
  type KeyboardEvent,
  type RefObject,
  useEffect,
  useReducer,
  useRef,
  useState,
} from 'react';
import { fetchAddresses } from '../api/addresses.ts';
import { ApiError } from '../api/client.ts';
import {
  actOnSend,
  deleteDraft,
  type Fields,
  fetchDraft,
  removeFile,
  sendDraft,
  uploadFile,
} from '../api/drafts.ts';
import { useOffline } from '../api/kept.ts';
import { fetchSettings } from '../api/settings.ts';
import { createFrom, isBlank, type Opened, openDraft } from '../drafts/open.ts';
import { resignHtml } from '../drafts/resign.ts';
import { localDrafts } from '../drafts/store.ts';
import { fileSize, hasThai } from '../views/desk/format.ts';
import { Alert } from './Alert.tsx';
import { Button } from './Button.tsx';
import { useCompose } from './ComposeProvider.tsx';
import { asHtml, isFormatted, RichText } from './Editor.tsx';
import { NeedsServer } from './NeedsServer.tsx';
import { addAddresses, inWords, Recipients, readAddresses } from './Recipients.tsx';
import { SendPanel } from './SendState.tsx';
import { keepFocus } from './surfaces.ts';
import type { Pending } from './UndoToast.tsx';
import { notSent, why } from './why.ts';

const MENTIONS_A_FILE = /\battach(?:ed|ment|ments|ing)?\b|แนบ/i;

/** Whether his own words speak of a file; what he quotes and signs with does not count. */
export function speaksOfAFile(text: string, subject: string): boolean {
  const split = splitText(text, subject);
  const end = Math.min(split.quoteStart ?? text.length, split.signatureStart ?? text.length);
  return MENTIONS_A_FILE.test(text.slice(0, end).replace(/^>.*$/gm, ''));
}

type Props = {
  draftKey: string;
  /** Made just now: closed with nothing written, it goes. */
  fresh: boolean;
  /** Saves before the composer goes; false when it cannot go now. */
  closer: RefObject<(() => Promise<boolean>) | null>;
  onKey(key: string): void;
  onClose(): void;
  onSent(sent: Pending): void;
};

const PANEL =
  'fixed inset-0 z-30 flex flex-col bg-bg md:inset-auto md:right-6 md:bottom-0 md:rounded-t-lg md:border md:border-line-strong md:shadow-2xl';

export function Composer(props: Props) {
  const [opened, setOpened] = useState<Opened | null | 'missing'>(null);
  const [failed, setFailed] = useState('');
  const first = useRef(props);
  useEffect(() => {
    let left = false;
    let made: Opened | null = null;
    openDraft(first.current.draftKey, (key) => first.current.onKey(key))
      .then((found) => {
        made = found;
        if (left) found?.saver.stop();
        else setOpened(found ?? 'missing');
      })
      .catch((error) => left || setFailed(why(error)));
    return () => {
      left = true;
      made?.saver.stop();
    };
  }, []);
  if (opened && opened !== 'missing') return <Writing {...props} opened={opened} />;
  return (
    <section role="dialog" aria-label="Draft" data-composer className={`${PANEL} md:w-[600px] p-4`}>
      {failed ? <Alert>{failed}</Alert> : null}
      <p className="text-text-muted">
        {opened === 'missing' ? 'This draft is not there any more.' : failed ? '' : 'Opening…'}
      </p>
      <Button variant="secondary" className="mt-3 self-start" onClick={props.onClose}>
        Close
      </Button>
    </section>
  );
}

type Upload = { id: number; name: string; part: number };

function title(mode: Draft['mode'], subject: string) {
  if (mode === 'new') return 'New message';
  if (mode === 'forward') return 'Forward';
  return `Reply to ${subject.replace(/^re:\s*/i, '')}`;
}

function Writing({ opened, fresh, closer, onClose, onSent }: Props & { opened: Opened }) {
  const { saver, server } = opened;
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  useEffect(() => saver.subscribe(rerender), [saver]);
  const fields = saver.fields;
  const mode = server?.mode ?? 'new';

  const [typed, setTyped] = useState({ to: '', cc: '', bcc: '' });
  const [asked, setMore] = useState(false);
  // Never out of sight while anyone is on them, wherever those came from.
  const more = asked || fields.cc.length + fields.bcc.length > 0;
  const offline = useOffline();
  const [formatting, setFormatting] = useState(false);
  const [generation, setGeneration] = useState(0);
  const [wide, setWide] = useState(false);
  const [files, setFiles] = useState<DraftFile[]>(server?.files ?? []);
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [send, setSend] = useState(server?.send ?? null);
  const [problem, setProblem] = useState('');
  const [askFile, setAskFile] = useState(false);
  const [busy, setBusy] = useState(false);
  /** Set at once when a send begins, before anything can close or change what is going. */
  const sending = useRef(false);
  /** Another window sent this draft as it stood there. */
  const [elsewhere, setElsewhere] = useState(false);
  const [dragging, setDragging] = useState(false);
  const to = useRef<HTMLInputElement>(null);
  const body = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const pictures = useRef<HTMLInputElement>(null);
  const uploadCount = useRef(0);
  const compose = useCompose();
  const rebased = saver.rebased;
  // The server moved on by itself (an answer was lost): its files are the ones that go.
  useEffect(() => {
    if (rebased?.files) setFiles(rebased.files);
  }, [rebased]);
  const savedAt = useRef('');
  if (saver.state === 'saved' && saver.saves > 0) {
    savedAt.current = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  const own = useQuery({ queryKey: ['addresses'], queryFn: fetchAddresses });
  const settings = useQuery({ queryKey: ['settings'], queryFn: fetchSettings });
  const senders = own.data?.filter((one) => one.canSend && one.enabled) ?? [];

  /** The signature goes with the address it is written from. */
  const sendFrom = (from: string) => {
    const signature = (address: string) =>
      senders.find((one) => one.address === address)?.signature.trim() ?? '';
    const old = signature(fields.from || (senders[0]?.address ?? ''));
    const next = signature(from);
    const add = mode === 'new' || mode === 'forward' || (settings.data?.signOnReplies ?? true);
    if (fields.html === null) {
      saver.edit({ from, text: resign(fields.text, old, next, add) });
    } else {
      const html = resignHtml(fields.html, old, next, add);
      saver.edit({ from, html, text: htmlToText(html) });
      setGeneration((n) => n + 1);
    }
  };

  const startIn = mode === 'new' || mode === 'forward' ? 'to' : 'body';
  // Where the writing starts, once, when it opens.
  useEffect(() => {
    if (startIn === 'to') to.current?.focus();
    else if (body.current) {
      body.current.focus();
      body.current.setSelectionRange(0, 0);
    }
  }, [startIn]);

  const attached = files.filter((file) => !file.inline);

  /** Removes it for good, here and on the server; refused when it has changed elsewhere. */
  const forget = async () => {
    await saver.hold();
    if (saver.id) {
      await deleteDraft(saver.id, saver.version).catch((error) => {
        if (!(error instanceof ApiError && error.status === 404)) throw error;
      });
    }
    saver.stop();
    await localDrafts.delete(saver.key);
  };

  /** What is typed in an address line counts as written; what is no address is told. */
  const settle = (): string => {
    const change: Partial<Fields> = {};
    const left = { ...typed };
    for (const line of ['to', 'cc', 'bcc'] as const) {
      if (!typed[line].trim()) continue;
      const { found, rest } = readAddresses(typed[line]);
      change[line] = addAddresses(saver.fields[line], found);
      left[line] = rest;
    }
    if (Object.keys(change).length) {
      saver.edit(change);
      setTyped(left);
    }
    return left.to || left.cc || left.bcc;
  };

  const close = async (): Promise<boolean> => {
    // While it is being sent it stays: nothing may delete or replace it under the send.
    if (sending.current) return false;
    settle();
    const empty = !files.length && !uploads.length && !send;
    const untouched = empty && fresh && !saver.touched;
    // Unsaved words stay in the browser and go when the server can be reached.
    if (!untouched) await saver.flush().catch(() => {});
    // Nothing of his in it: it does not clutter the drafts. Written elsewhere since, it stays.
    if (untouched || (empty && isBlank(saver.fields))) await forget().catch(() => {});
    return true;
  };
  const leave = () => void close().then((left) => left && onClose());
  // Only while it is open: a closed composer is never asked to close again.
  useEffect(() => {
    closer.current = close;
    return () => {
      closer.current = null;
    };
  });

  const discard = async () => {
    if (sending.current) return;
    if (!isBlank(saver.fields) && !window.confirm('Discard this draft?')) return;
    try {
      await forget();
      onClose();
    } catch (error) {
      setProblem(`Not discarded. ${why(error)}`);
      // Saving again shows what was written elsewhere.
      if (error instanceof ApiError && error.message === 'stale') saver.edit({});
    }
  };

  const submit = async (anyway = false) => {
    if (sending.current || uploads.length || elsewhere) return;
    setProblem('');
    const bad = settle();
    if (bad) return setProblem(`“${bad}” is not a whole address.`);
    const all = saver.fields;
    if (all.to.length + all.cc.length + all.bcc.length === 0) {
      to.current?.focus();
      return setProblem('Add someone to send to.');
    }
    // Formatted words are read as the mail will have them, quoted lines marked.
    const said = () => (all.html === null ? all.text : htmlToText(all.html));
    if (!anyway && !attached.length && speaksOfAFile(said(), all.subject)) {
      return setAskFile(true);
    }
    setAskFile(false);
    sending.current = true;
    setBusy(true);
    // Whether the request to send was made: only then can it have gone.
    let asked = false;
    try {
      const { id, version } = await saver.flush();
      asked = true;
      const queued = await sendDraft(id, version);
      saver.stop();
      await localDrafts.delete(id);
      const known = new Set(queued.known);
      onSent({
        outboxId: queued.outboxId,
        draftId: id,
        to: inWords(
          [...all.to, ...all.cc, ...all.bcc].map((one) =>
            known.has(one.address.toLowerCase()) ? { ...one, known: true } : one,
          ),
        ),
        until: Date.now() + queued.seconds * 1000,
      });
    } catch (error) {
      // The panels say what a conflict or a send from elsewhere is about.
      const code = error instanceof ApiError ? error.message : '';
      if (code === 'sent_elsewhere') setElsewhere(true);
      else if (saver.state !== 'conflict') setProblem(notSent(error, asked));
      if (code === 'stale' || code === 'gone') saver.edit({});
      if (error instanceof ApiError && saver.id) {
        setSend((await fetchDraft(saver.id).catch(() => null))?.send ?? send);
      }
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };

  /** The words of a draft that is gone elsewhere, kept as a new one. */
  const keepAsNew = async () => {
    try {
      const made = await createFrom(saver.fields);
      saver.stop();
      await localDrafts.delete(saver.key);
      onClose();
      compose.open(made.id);
    } catch (error) {
      setProblem(`Not kept yet. ${why(error)}`);
    }
  };

  /** "Send again" and "it arrived" for a send nobody can tell about, or giving up a failed one. */
  const act = async (action: 'resend' | 'confirm' | 'discard') => {
    if (!send) return;
    setBusy(true);
    setProblem('');
    try {
      await actOnSend(send.outboxId, action);
      if (action === 'discard') setSend(null);
      else {
        saver.stop();
        await localDrafts.delete(saver.key);
        onClose();
      }
    } catch (error) {
      setProblem(why(error));
    } finally {
      setBusy(false);
    }
  };

  const attach = (chosen: FileList | null) => {
    if (frozen) return;
    for (const file of chosen ?? []) {
      const upload = { id: ++uploadCount.current, name: file.name, part: 0 };
      setUploads((now) => [...now, upload]);
      const progress = (part: number) =>
        setUploads((now) => now.map((one) => (one.id === upload.id ? { ...one, part } : one)));
      saver
        .apart(async (id) => {
          const added = await uploadFile(id, file, progress);
          const row = { filename: file.name, contentType: file.type, size: file.size };
          setFiles((now) => [...now, { id: added.id, inline: false, ...row }]);
          return added.version;
        })
        .catch((error) => setProblem(`${file.name} was not attached. ${why(error)}`))
        .finally(() => setUploads((now) => now.filter((one) => one.id !== upload.id)));
    }
  };

  const detach = (file: DraftFile) => {
    saver
      .apart(async (id) => (await removeFile(id, file.id)).version)
      .then(() => setFiles((now) => now.filter((one) => one.id !== file.id)))
      .catch((error) => setProblem(`${file.filename} was not removed. ${why(error)}`));
  };

  const plain = () => {
    if (frozen) return;
    const html = fields.html ?? '';
    if (isFormatted(html) && !window.confirm('The formatting will be removed. Go on?')) return;
    saver.edit({ html: null, text: htmlToText(html) });
    setGeneration((n) => n + 1);
  };
  const rich = () => {
    if (frozen) return;
    saver.edit({ html: asHtml(fields.text), text: fields.text });
    setGeneration((n) => n + 1);
  };

  const pressed = (event: KeyboardEvent) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      // Before the editor, which would make a new line of it.
      event.preventDefault();
      event.stopPropagation();
      void submit();
    } else if (
      event.key === 'Escape' &&
      !event.defaultPrevented &&
      !event.nativeEvent.isComposing &&
      // A list of suggestions that is open is what Escape puts away.
      !(event.target as Element).matches('[aria-expanded="true"]')
    ) {
      event.stopPropagation();
      leave();
    }
  };
  const dragged = (event: DragEvent) => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    setDragging(event.type === 'dragover');
    if (event.type === 'drop') attach(event.dataTransfer.files);
  };

  // While a send of it stands it is not written in, and while one is being made nothing
  // changes: what is typed then would be in neither the mail nor the draft.
  const locked = send?.state === 'queued' || send?.state === 'sending' || send?.state === 'unknown';
  const frozen = locked || busy;
  const stands = send?.state === 'queued' || send?.state === 'sending';
  const kept = stands
    ? 'Being sent'
    : {
        saved: savedAt.current && `Draft saved ${savedAt.current}`,
        unsaved: 'Saving…',
        saving: 'Saving…',
        offline: 'Offline: kept on this device',
        conflict: 'Changed elsewhere',
        locked: 'Being sent',
        gone: 'No longer there',
        refused: 'Not saved',
      }[saver.state];
  const name = title(mode, fields.subject);
  const sendButton = (
    <Button
      disabled={offline || frozen || uploads.length > 0 || elsewhere}
      onClick={() => void submit()}
    >
      <Send className="size-4" aria-hidden="true" />
      Send
    </Button>
  );
  const icon = (label: string, Shown: typeof X, onClick: () => void, extra = '') => (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={`flex size-9 shrink-0 items-center justify-center rounded-md text-text-muted hover:bg-bg-hover pointer-coarse:size-11 ${extra}`}
    >
      <Shown className="size-5" aria-hidden="true" />
    </button>
  );

  return (
    <section
      role="dialog"
      aria-label={name}
      data-composer
      ref={keepFocus}
      tabIndex={-1}
      onKeyDownCapture={pressed}
      onDragOver={dragged}
      onDragLeave={dragged}
      onDrop={dragged}
      className={`${PANEL} ${wide ? 'md:h-[calc(100dvh-2rem)] md:w-[min(900px,calc(100vw-3rem))]' : 'md:h-[min(670px,calc(100dvh-2rem))] md:w-[600px]'} ${dragging ? 'outline-2 outline-accent' : ''}`}
    >
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-line px-2 md:h-12 md:px-4">
        {icon('Close', X, leave, 'md:hidden')}
        <h2 className="min-w-0 flex-1 truncate text-ui font-semibold">
          <span className="md:hidden">{mode === 'new' ? 'New message' : name.split(' ')[0]}</span>
          <span className="max-md:hidden">{name}</span>
        </h2>
        <p role="status" className="text-caption text-text-muted max-md:hidden">
          {kept}
        </p>
        <NeedsServer>
          {icon('Attach a file', Paperclip, () => picker.current?.click(), 'md:hidden')}
        </NeedsServer>
        <span className="md:hidden">{sendButton}</span>
        {icon(
          wide ? 'Smaller' : 'Larger',
          wide ? Minimize2 : Maximize2,
          () => setWide(!wide),
          'max-md:hidden',
        )}
        {icon('Close', X, leave, 'max-md:hidden')}
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="relative">
          <Recipients
            ref={to}
            label="To"
            value={fields.to}
            typed={typed.to}
            disabled={frozen}
            short={!more}
            onChange={(list, text) => {
              setTyped((now) => ({ ...now, to: text }));
              if (list !== fields.to) saver.edit({ to: list });
            }}
          />
          {!more && (
            <button
              type="button"
              onClick={() => setMore(true)}
              className="absolute top-2 right-3 h-8 px-1 text-small font-semibold text-accent"
            >
              Cc
            </button>
          )}
        </div>
        {more &&
          (['cc', 'bcc'] as const).map((line) => (
            <Recipients
              key={line}
              label={line === 'cc' ? 'Cc' : 'Bcc'}
              value={fields[line]}
              typed={typed[line]}
              disabled={frozen}
              onChange={(list, text) => {
                setTyped((now) => ({ ...now, [line]: text }));
                if (list !== fields[line]) saver.edit({ [line]: list });
              }}
            />
          ))}
        <div className="flex min-h-12 items-center gap-2 border-b border-line px-4 max-md:hidden">
          <span className="w-14 shrink-0 text-small text-text-muted">From</span>
          {senders.length > 1 ? (
            <select
              aria-label="From"
              value={fields.from}
              disabled={frozen}
              onChange={(event) => sendFrom(event.target.value)}
              className="h-9 min-w-0 bg-transparent text-body"
            >
              {senders.map((one) => (
                <option key={one.address} value={one.address}>
                  {one.address}
                </option>
              ))}
            </select>
          ) : (
            <span className="truncate text-body">{fields.from || senders[0]?.address}</span>
          )}
        </div>
        <label className="flex min-h-12 items-center gap-2 border-b border-line px-4">
          <span className="w-14 shrink-0 text-small text-text-muted">Subject</span>
          <input
            value={fields.subject}
            disabled={frozen}
            lang={hasThai(fields.subject) ? 'th' : undefined}
            onChange={(event) => saver.edit({ subject: event.target.value })}
            className="h-10 min-w-0 flex-1 bg-transparent text-body font-semibold outline-none"
          />
        </label>

        {fields.html === null ? (
          <textarea
            key={generation}
            ref={body}
            aria-label="Message"
            value={fields.text}
            disabled={frozen}
            onChange={(event) => saver.edit({ text: event.target.value, html: null })}
            className="field-sizing-content min-h-48 w-full resize-none bg-transparent px-4 py-3 font-mail text-body outline-none"
          />
        ) : (
          <RichText
            key={generation}
            html={fields.html}
            focus={startIn === 'body' ? 'start' : false}
            formatting={formatting}
            disabled={frozen}
            onChange={(html, text) => saver.edit({ html, text })}
          />
        )}

        {server?.quoted && (
          <pre className="mx-4 mb-3 max-h-40 overflow-y-auto border-l-2 border-line pl-3 font-mail text-small whitespace-pre-wrap text-text-muted">
            {server.quoted}
          </pre>
        )}
      </div>

      {(files.length > 0 || uploads.length > 0) && (
        <ul
          aria-label="Attached files"
          className="flex max-h-36 shrink-0 flex-wrap gap-2 overflow-y-auto px-4 py-2"
        >
          {attached.map((file) => (
            <li
              key={file.id}
              className="flex w-52 items-center gap-2 rounded-md border border-line p-3"
            >
              <Paperclip className="size-4 shrink-0 text-accent" aria-hidden="true" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-small font-semibold">{file.filename}</span>
                <span className="text-caption text-text-muted">{fileSize(file.size)}</span>
              </span>
              {!frozen && icon(`Remove ${file.filename}`, X, () => detach(file))}
            </li>
          ))}
          {uploads.map((upload) => (
            <li key={upload.id} className="w-52 rounded-md border border-line p-3">
              <span className="block truncate text-small font-semibold">{upload.name}</span>
              <span className="text-caption text-text-muted">
                Uploading {Math.round(upload.part * 100)}%
              </span>
              <progress
                value={upload.part}
                aria-label={`Uploading ${upload.name}`}
                className="block h-1 w-full accent-accent"
              />
            </li>
          ))}
        </ul>
      )}
      {saver.state === 'conflict' && (
        <div role="alert" className="mx-4 mb-3 rounded-lg bg-warn-soft p-4 text-small">
          <p className="font-semibold">This draft was changed on another device</p>
          <p className="mt-1">Nothing is saved until you say which words stay.</p>
          <div className="mt-2 flex gap-2">
            <Button
              variant="secondary"
              onClick={() => {
                setFiles(saver.theirs?.files ?? files);
                void saver.keepMine().catch(() => {});
              }}
            >
              Keep these
            </Button>
            <Button
              variant="link"
              onClick={() => {
                setFiles(saver.theirs?.files ?? files);
                void saver.takeTheirs().then(() => setGeneration((n) => n + 1));
              }}
            >
              Take the other
            </Button>
          </div>
        </div>
      )}
      {(saver.state === 'gone' || elsewhere) && (
        <div role="alert" className="mx-4 mb-3 rounded-lg bg-warn-soft p-4 text-small">
          <p>
            {elsewhere
              ? why(new ApiError(409, 'sent_elsewhere'))
              : 'This draft was sent or deleted elsewhere.'}
          </p>
          <Button variant="secondary" className="mt-2" onClick={() => void keepAsNew()}>
            Keep these words as a new draft
          </Button>
        </div>
      )}
      {askFile && (
        <div role="alert" className="mx-4 mb-3 rounded-lg bg-accent-soft p-4 text-small">
          <p className="flex items-center gap-2 font-semibold">
            <Paperclip className="size-4" aria-hidden="true" />
            Is a file missing?
          </p>
          <p className="mt-1">You wrote of an attachment, but no file is here.</p>
          <div className="mt-2 flex gap-2">
            <Button
              variant="secondary"
              onClick={() => {
                setAskFile(false);
                picker.current?.click();
              }}
            >
              Add a file
            </Button>
            <Button variant="link" disabled={offline} onClick={() => void submit(true)}>
              Send anyway
            </Button>
          </div>
        </div>
      )}
      {send && (
        <SendPanel
          send={send}
          busy={busy}
          // A failed send leaves the draft open: it goes like any other, as it now stands.
          onRetry={() => void (send.state === 'failed' ? submit(true) : act('resend'))}
          onArrived={() => void act('confirm')}
          onDiscard={() => void act('discard')}
        />
      )}
      {problem && (
        <div className="px-4 pb-3">
          <Alert>{problem}</Alert>
        </div>
      )}

      <footer className="flex shrink-0 items-center gap-1 border-t border-line px-2 py-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] md:px-4 md:py-3">
        <span className="mr-2 max-md:hidden">{sendButton}</span>
        {!locked && (
          <>
            <NeedsServer>
              {icon('Attach a file', Paperclip, () => picker.current?.click())}
              {icon('Add a picture', ImageIcon, () => pictures.current?.click())}
            </NeedsServer>
            {icon(
              'Formatting',
              Type,
              () => setFormatting(!formatting),
              formatting ? 'bg-accent-soft text-accent' : '',
            )}
          </>
        )}
        {formatting && !locked && (
          <Button variant="link" onClick={fields.html === null ? rich : plain}>
            {fields.html === null ? 'Use formatting' : 'Plain text'}
          </Button>
        )}
        <p role="status" className="ml-auto text-caption text-text-muted md:hidden">
          {kept}
        </p>
        <span className="md:ml-auto">{!locked && icon('Discard draft', Trash2, discard)}</span>
        {[picker, pictures].map((ref) => (
          <input
            key={ref === picker ? 'files' : 'pictures'}
            ref={ref}
            type="file"
            multiple
            hidden
            accept={ref === pictures ? 'image/*' : undefined}
            aria-label={ref === pictures ? 'Pictures to attach' : 'Files to attach'}
            onChange={(event) => {
              attach(event.target.files);
              event.target.value = '';
            }}
          />
        ))}
      </footer>
    </section>
  );
}
