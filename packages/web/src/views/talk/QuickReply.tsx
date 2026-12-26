/**
 * The line under a conversation. It writes an ordinary reply draft, saved as the composer
 * saves one: his words apart from the signature and quote that go under them. Who it goes to,
 * and from which address, is shown before Send.
 */

import type { ChatView, Draft, DraftFile, Recipient, Replaced } from '@jodmai/core/api';
import type { ReplyMode } from '@jodmai/core/reply';
import { replySubject } from '@jodmai/core/subject';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, Image, Maximize2, Paperclip, Send, X } from 'lucide-react';
import { type KeyboardEvent, type RefObject, useEffect, useReducer, useRef, useState } from 'react';
import { fetchReplyAddress, startLine } from '../../api/chats.ts';
import { ApiError } from '../../api/client.ts';
import {
  createDraft,
  deleteDraft,
  fetchDraft,
  removeFile,
  sendDraft,
  uploadFile,
} from '../../api/drafts.ts';
import { useOffline } from '../../api/kept.ts';
import { refresh } from '../../api/live.ts';
import { removedSince } from '../../api/removed.ts';
import { Button } from '../../components/Button.tsx';
import { useCompose } from '../../components/ComposeProvider.tsx';
import { speaksOfAFile } from '../../components/Composer.tsx';
import { allNames, inWords } from '../../components/Recipients.tsx';
import { keepFocus, useDismiss } from '../../components/surfaces.ts';
import { notSent, why } from '../../components/why.ts';
import { openDraft } from '../../drafts/open.ts';
import type { DraftSaver } from '../../drafts/saver.ts';
import { localDrafts } from '../../drafts/store.ts';
import { hasThai } from '../desk/format.ts';
import { chatTitle, shortName } from './naming.ts';

export type Picked = { messageId: string; mode: ReplyMode };

/** Words typed before there is a draft to hold them stay in the browser under this. */
const kept = (chatId: string) => `jodmai.line.${chatId}`;

/** `answers` says what a draft made here was made for; one taken up again does not say. */
type Loaded = { saver: DraftSaver; files: DraftFile[]; answers?: string };

export function QuickReply({
  chat,
  picked,
  input,
}: {
  chat: ChatView;
  /** A mail chosen to be answered, instead of the newest. */
  picked: Picked | null;
  input: RefObject<HTMLTextAreaElement | null>;
}) {
  const compose = useCompose();
  const offline = useOffline();
  const queries = useQueryClient();
  const [anyway, setAnyway] = useState(false);
  const [words, setWords] = useState(() => localStorage.getItem(kept(chat.id)) ?? '');
  const [topic, setTopic] = useState<{ fresh: boolean; subject: string }>({
    fresh: false,
    subject: '',
  });
  const [choosing, setChoosing] = useState(false);
  const chooser = useRef<HTMLDivElement>(null);
  useDismiss(choosing, chooser, () => setChoosing(false));
  const [draft, setDraft] = useState<Loaded | null>(null);
  /** A draft of this conversation left to the composer: formatted, or open in it. */
  const [left, setLeft] = useState(chat.draft?.formatted ? chat.draft.id : null);
  const [opening, setOpening] = useState(!!chat.draft && !chat.draft.formatted);
  const [problem, setProblem] = useState('');
  const [askFile, setAskFile] = useState(false);
  const [busy, setBusy] = useState(false);
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const latest = useRef(words);
  latest.current = words;
  const making = useRef<Promise<Loaded> | null>(null);
  const holding = useRef<Loaded | null>(null);
  holding.current = draft;
  /** Set once the line is off the screen. */
  const gone = useRef(false);
  const pictures = useRef<HTMLInputElement>(null);
  const picker = useRef<HTMLInputElement>(null);

  const newest = chat.messages.findLast((m) => !m.outgoing) ?? chat.messages.at(-1);
  const target: Picked | null = picked ?? (newest ? { messageId: newest.id, mode: 'all' } : null);
  const address = useQuery({
    queryKey: ['replyAddress', target?.messageId, target?.mode],
    queryFn: () => fetchReplyAddress(target?.messageId as string, target?.mode as ReplyMode),
    enabled: !!target,
  });

  /** Keeps a saver that is in use, and tells the composer's keeper to leave it alone. */
  const take = (loaded: Loaded | null) => {
    holding.current = loaded;
    setDraft(loaded);
    if (!gone.current) compose.hold(loaded?.saver.key ?? null);
    if (loaded) localStorage.removeItem(kept(chat.id));
  };

  /** Takes up a draft of this conversation; a formatted one stays the composer's. */
  const load = async (id: string) => {
    try {
      const opened = await openDraft(id, () => {});
      if (!opened) return setLeft(null);
      const { saver, server } = opened;
      if (saver.fields.html !== null || saver.state === 'conflict') {
        saver.stop();
        return setLeft(id);
      }
      setLeft(null);
      take({ saver, files: server?.files ?? [] });
      setWords(saver.fields.text);
    } catch (error) {
      setProblem(why(error));
    } finally {
      setOpening(false);
    }
  };

  // What he had begun is taken up again. The draft may be newer than what this conversation was
  // last asked, as one saved while he left it is; words typed here meanwhile come first.
  const looked = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only as the draft of the chat changes
  useEffect(() => {
    const late = looked.current;
    looked.current = true;
    const id = chat.draft?.id;
    if (!id || chat.draft?.formatted || compose.writing === id) return;
    if (late && (holding.current || making.current || latest.current.trim())) return;
    void load(id);
  }, [chat.draft?.id]);

  const saver = draft?.saver;
  useEffect(() => saver?.subscribe(rerender), [saver]);

  // The composer took the same draft: this line lets go of it, and looks again after.
  const writing = useRef(compose.writing);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only as the composer changes
  useEffect(() => {
    const before = writing.current;
    writing.current = compose.writing;
    if (saver && compose.writing === saver.key) {
      saver.stop();
      take(null);
      setWords('');
      setLeft(saver.key);
    } else if (before && before === left && compose.writing !== left) void load(before);
  }, [compose.writing]);

  /** Gives the draft up for good, as when nothing of his is left in it. */
  const forget = async () => {
    const held = holding.current;
    making.current = null;
    take(null);
    if (!held) return;
    await held.saver.hold();
    if (held.saver.id) {
      await deleteDraft(held.saver.id, held.saver.version).catch(() => {});
    }
    held.saver.stop();
    await localDrafts.delete(held.saver.key);
  };

  /** Saves what a line left behind holds, waiting for a draft that is still being made. */
  const leave = async () => {
    let held = holding.current ?? (await making.current);
    // Typed before the address was here: a line's draft needs none.
    if (!held && latest.current.trim() && target && !topic.fresh) held = await make();
    if (!held) return;
    if (!held.saver.fields.text.trim() && held.files.length === 0) await forget();
    else await held.saver.flush().finally(() => held.saver.stop());
    // Whatever lists the drafts by now, or names the chat's, was asked before this one had the words.
    await queries.invalidateQueries({ queryKey: ['drafts'] });
    await queries.invalidateQueries({ queryKey: ['chat', chat.id] });
  };

  const last = useRef(leave);
  last.current = leave;

  // Left behind, his words are saved; with nothing in it the draft does not stay.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, as the conversation closes
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      compose.hold(null);
      // What cannot reach the server stays in the browser, and goes to it later.
      void last.current().catch(() => {});
    };
  }, []);

  /** What the line would answer as things stand. */
  const answering = topic.fresh || !target ? 'new' : `${target.messageId} ${target.mode}`;
  /** What he chose himself; a mail that only arrives changes the target, not this. */
  const chosen = `${picked?.messageId} ${picked?.mode} ${topic.fresh}`;
  const choice = useRef({ chosen, answering, topic, target, address: address.data });
  choice.current = { chosen, answering, topic, target, address: address.data };

  /**
   * The draft, made with the first thing he does; for a new topic, one that answers nothing. It is
   * made for what stands chosen when it is done: one chosen otherwise on the way gives way.
   */
  const make = (replaces?: Replaced): Promise<Loaded> => {
    if (holding.current) return Promise.resolve(holding.current);
    making.current ??= (async () => {
      let old = replaces;
      let at = choice.current;
      for (;;) {
        // Only a choice of his moves it on: a mail that arrives meanwhile does not.
        if (choice.current.chosen !== at.chosen) at = choice.current;
        const { answering, topic, target, address } = at;
        let made: Draft;
        if (topic.fresh || !target) {
          const to =
            address ??
            (await fetchReplyAddress(target?.messageId as string, target?.mode as ReplyMode));
          const { from, cc, bcc } = to;
          made = await createDraft({
            from,
            to: to.to,
            cc,
            bcc,
            subject: topic.subject,
            apart: true,
            replaces: old,
          });
        } else {
          made = await startLine(target.messageId, target.mode, old);
        }
        const opened =
          choice.current.chosen === at.chosen ? await openDraft(made.id, () => {}) : null;
        // Chosen otherwise on the way, also while it was being opened.
        if (choice.current.chosen !== at.chosen) {
          opened?.saver.stop();
          old = { id: made.id, version: made.version };
          continue;
        }
        if (!opened) throw new Error('gone');
        const loaded = {
          saver: opened.saver,
          files: opened.server?.files ?? [],
          answers: answering,
        };
        if (latest.current) loaded.saver.edit({ text: latest.current });
        take(loaded);
        return loaded;
      }
    })().catch((error) => {
      making.current = null;
      throw error;
    });
    return making.current;
  };

  const type = (text: string) => {
    setWords(text);
    latest.current = text;
    setAskFile(false);
    if (holding.current) return holding.current.saver.edit({ text });
    // Until a draft holds them.
    if (text && !removedSince()) localStorage.setItem(kept(chat.id), text);
    else localStorage.removeItem(kept(chat.id));
    if (text.trim() && address.data) make().catch((error) => setProblem(why(error)));
  };

  /** Counts switches that lost the draft: a Send that waited on one does not go. */
  const lost = useRef(0);

  /**
   * Answered another way: the draft is made anew around the same words. One that holds files is
   * made at once, and takes them over.
   */
  const reanswer = async () => {
    const held = holding.current;
    // One still on its way looks at what is chosen when it gets here.
    if (!held || held.answers === choice.current.answering) return;
    // An upload under way is one of its files too.
    await held.saver.hold();
    const now = holding.current;
    if (now?.saver !== held.saver) return;
    if (now.files.length === 0 || !now.saver.id) {
      await forget();
      if (latest.current && !removedSince()) localStorage.setItem(kept(chat.id), latest.current);
      return;
    }
    take(null);
    making.current = null;
    try {
      await make({ id: now.saver.id, version: now.saver.version });
      now.saver.stop();
      await localDrafts.delete(now.saver.key);
    } catch (error) {
      setTopic({ fresh: false, subject: '' });
      // The answer may be lost after the server swapped the drafts: then the old one is gone.
      const gone = await fetchDraft(now.saver.id).then(
        () => false,
        (lost) => lost instanceof ApiError && lost.status === 404,
      );
      if (gone) {
        now.saver.stop();
        await localDrafts.delete(now.saver.key);
        if (latest.current && !removedSince()) localStorage.setItem(kept(chat.id), latest.current);
        lost.current++;
        return setProblem('No answer came, and the reply was made anew: its files are in Drafts.');
      }
      take(now);
      now.saver.edit({});
      setProblem(`The reply stays as it was, so that its files are kept. ${why(error)}`);
    }
  };

  // Another mail chosen, or another topic.
  const applied = useRef(chosen);
  const switching = useRef(Promise.resolve());
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when he chooses otherwise
  useEffect(() => {
    // While a send goes out, what was shown when Send was pressed is what goes.
    if (applied.current === chosen || busy) return;
    applied.current = chosen;
    switching.current = reanswer().catch((error) => setProblem(why(error)));
  }, [chosen, busy]);

  const fields = saver?.fields;
  const to = fields ?? address.data;
  const subject = topic.fresh ? topic.subject : (fields?.subject ?? address.data?.subject ?? '');
  const everyone = to ? [...to.to, ...to.cc, ...to.bcc] : [];
  const known = new Set(
    chat.members.flatMap((m) => (m.known && m.address ? [m.address.toLowerCase()] : [])),
  );
  const recipients: Recipient[] = everyone.map((one) =>
    known.has(one.address.toLowerCase()) ? { ...one, known: true as const } : one,
  );
  const blind = new Set(to?.bcc.map((one) => one.address));
  const files = draft?.files ?? [];
  const empty = !words.trim() && files.length === 0;
  const locked = saver?.state === 'locked' || saver?.state === 'gone';
  const conflict = saver?.state === 'conflict';

  const send = async (despite = false) => {
    if (busy || empty || everyone.length === 0) return;
    if (topic.fresh && !topic.subject.trim()) {
      setChoosing(true);
      return setProblem('Give the new topic a subject.');
    }
    if (!despite && files.length === 0 && speaksOfAFile(words, subject)) return setAskFile(true);
    setAskFile(false);
    setProblem('');
    setBusy(true);
    // Whether the request to send was made: only then can it have gone.
    let asked = false;
    const shown = new Set(everyone.map((one) => one.address.toLowerCase()));
    try {
      // A choice just made is the one that goes.
      const before = lost.current;
      await switching.current;
      // Its files stayed behind: he sees that first.
      if (lost.current !== before) return;
      const loaded = await make();
      // What the line shows is what goes.
      loaded.saver.edit({ text: latest.current, ...(topic.fresh && { subject: topic.subject }) });
      const { id, version } = await loaded.saver.flush();
      const going = loaded.saver.fields;
      if (
        [...going.to, ...going.cc, ...going.bcc].some((o) => !shown.has(o.address.toLowerCase()))
      ) {
        return setProblem(
          'Who this goes to has changed. Look at the names, then press Send again.',
        );
      }
      asked = true;
      const queued = await sendDraft(id, version);
      loaded.saver.stop();
      await localDrafts.delete(id);
      making.current = null;
      take(null);
      setWords('');
      latest.current = '';
      setTopic({ fresh: false, subject: '' });
      compose.sent({
        outboxId: queued.outboxId,
        draftId: id,
        to: inWords(recipients),
        until: Date.now() + queued.seconds * 1000,
      });
      refresh(queries);
    } catch (error) {
      setProblem(notSent(error, asked));
    } finally {
      setBusy(false);
    }
  };

  const attach = (chosen: FileList | null) => {
    for (const file of chosen ?? []) {
      make()
        .then((loaded) =>
          loaded.saver.apart(async (id) => {
            const added = await uploadFile(id, file, () => {});
            const row = { filename: file.name, contentType: file.type, size: file.size };
            const now = holding.current ?? loaded;
            take({ ...now, files: [...now.files, { id: added.id, inline: false, ...row }] });
            return added.version;
          }),
        )
        .catch((error) => setProblem(`${file.name} was not attached. ${why(error)}`));
    }
  };
  const detach = (file: DraftFile) => {
    const held = holding.current;
    held?.saver
      .apart(async (id) => (await removeFile(id, file.id)).version)
      .then(() => take({ ...held, files: held.files.filter((one) => one.id !== file.id) }))
      .catch((error) => setProblem(`${file.filename} was not removed. ${why(error)}`));
  };

  /** The same draft in the composer, with all it can do. */
  const widen = async () => {
    try {
      const { saver: held } = await make();
      await held.flush().catch(() => {});
      held.stop();
      take(null);
      setWords('');
      setLeft(held.key);
      compose.open(held.key);
    } catch (error) {
      setProblem(why(error));
    }
  };

  const pressed = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      void send();
    }
    if (event.key === 'Escape') event.currentTarget.blur();
  };

  if (left) {
    return (
      <div className="flex flex-wrap items-center gap-3 border-t border-line p-3 md:px-5">
        <p className="min-w-0 flex-1 text-small text-text-muted">
          You have begun an answer here in the editor.
        </p>
        <Button variant="secondary" onClick={() => compose.open(left)}>
          Continue in the editor
        </Button>
      </div>
    );
  }
  const distrusted = chat.kind === 'unverified' || newest?.marks.suspicious;
  if ((chat.noReply || distrusted) && !anyway && !draft && !words && !opening) {
    return (
      <div className="flex flex-wrap items-center gap-3 border-t border-line p-3 md:px-5">
        <p className="min-w-0 flex-1 text-small text-text-muted">
          {chat.noReply
            ? 'This sender takes no replies.'
            : 'This mail may not be from whom it says.'}
        </p>
        <Button variant="link" onClick={() => setAnyway(true)}>
          Write anyway
        </Button>
      </div>
    );
  }
  if (!target) return null;
  // One person is written to by their first name.
  const only = chat.kind === 'direct' && chat.members.length === 1 ? chat.members[0] : undefined;

  const saved = saver?.state === 'saved' && saver.saves > 0;
  const chip =
    'flex min-h-8 items-center gap-1.5 rounded-full border border-line px-3 text-caption';
  return (
    <div
      className="border-t border-line px-3 pt-2 pb-3 md:px-5"
      data-composer
      data-writing={!empty || undefined}
      ref={keepFocus}
      tabIndex={-1}
    >
      <div className="flex flex-wrap items-center gap-2 pb-2">
        {(
          [
            ['To', recipients.filter((one) => !blind.has(one.address))],
            ['Bcc', recipients.filter((one) => blind.has(one.address))],
          ] as const
        ).map(
          ([label, list]) =>
            list.length > 0 && (
              // Everyone it goes to, however many: nothing is sent to somebody not shown.
              <p key={label} className={`${chip} max-w-full rounded-2xl py-1`}>
                <span className="text-text-muted">{label}:</span>
                <span className="max-h-20 min-w-0 overflow-y-auto font-semibold wrap-anywhere">
                  {allNames(list)}
                </span>
              </p>
            ),
        )}
        {to && (
          <p className={`${chip} max-w-full`}>
            <span className="text-text-muted">From:</span>
            <span className="min-w-0 break-all">{to.from}</span>
          </p>
        )}
        <div className="relative min-w-0" ref={chooser}>
          <button
            type="button"
            aria-haspopup="dialog"
            aria-expanded={choosing}
            onClick={() => setChoosing(!choosing)}
            className={`${chip} max-w-full bg-bg-subtle pointer-coarse:min-h-11`}
          >
            <span className="text-text-muted">Topic:</span>
            <span
              lang={hasThai(subject) ? 'th' : undefined}
              className="min-w-0 truncate font-semibold"
            >
              {topic.fresh ? `New: ${subject || '…'}` : subject || '(no subject)'}
            </span>
            <ChevronDown className="size-3.5 shrink-0" aria-hidden="true" />
          </button>
          {choosing && (
            <div
              role="dialog"
              aria-label="Topic"
              className="absolute bottom-full left-0 z-20 mb-2 flex w-80 max-w-[85vw] flex-col gap-2 rounded-lg border border-line bg-bg-raised p-3 shadow-xl"
            >
              <label className="flex gap-2 text-small">
                <input
                  type="radio"
                  name="topic"
                  checked={!topic.fresh}
                  onChange={() => {
                    setTopic({ ...topic, fresh: false });
                    setChoosing(false);
                  }}
                />
                <span>
                  <span className="block font-semibold">Keep this topic</span>
                  <span className="block text-caption text-text-muted">
                    {replySubject(newest?.subject ?? '')}
                  </span>
                </span>
              </label>
              <label className="flex gap-2 text-small">
                <input
                  type="radio"
                  name="topic"
                  checked={topic.fresh}
                  onChange={() => setTopic({ ...topic, fresh: true })}
                />
                <span>
                  <span className="block font-semibold">Start a new topic</span>
                  <span className="block text-caption text-text-muted">
                    Sent as a new conversation with a new subject
                  </span>
                </span>
              </label>
              {topic.fresh && (
                <label className="flex flex-col gap-1 text-small font-semibold">
                  New subject
                  <input
                    value={topic.subject}
                    onChange={(event) => {
                      setTopic({ fresh: true, subject: event.target.value });
                      holding.current?.saver.edit({ subject: event.target.value });
                    }}
                    onKeyDown={(event) => event.key === 'Enter' && setChoosing(false)}
                    className="h-10 rounded-md border border-line-strong bg-bg px-3 font-normal"
                  />
                </label>
              )}
            </div>
          )}
        </div>
        {draft && (
          <p role="status" className="ml-auto text-caption text-text-muted">
            {saver?.state === 'offline'
              ? 'Offline: kept on this device'
              : saved
                ? 'Draft saved'
                : ''}
          </p>
        )}
      </div>
      {files.length > 0 && (
        <ul aria-label="Attached files" className="flex flex-wrap gap-2 pb-2">
          {files.map((file) => (
            <li
              key={file.id}
              className="flex items-center gap-2 rounded-md bg-bg-subtle pl-3 text-small"
            >
              <span className="max-w-40 truncate">{file.filename}</span>
              <button
                type="button"
                aria-label={`Remove ${file.filename}`}
                onClick={() => {
                  detach(file);
                  // The button goes with the file: the words are what comes next.
                  input.current?.focus();
                }}
                className="flex size-8 items-center justify-center pointer-coarse:size-11"
              >
                <X className="size-4" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {locked && (
        <p className="pb-2 text-small text-text-muted">
          This draft has been sent or changed elsewhere.
        </p>
      )}
      {conflict && (
        <p className="flex flex-wrap items-center gap-x-3 pb-2 text-small text-text-muted">
          This draft was changed on another device.
          <Button variant="link" onClick={() => void widen()}>
            Continue in the editor
          </Button>
        </p>
      )}
      <div className="flex items-end gap-1 rounded-lg border border-line-strong bg-bg px-1 py-1 focus-within:outline-2 focus-within:outline-accent">
        {(
          [
            ['Attach a file', Paperclip, picker],
            ['Attach a picture', Image, pictures],
          ] as const
        ).map(([label, Icon, ref]) => (
          <button
            key={label}
            type="button"
            aria-label={label}
            title={label}
            disabled={offline || !address.data || busy}
            onClick={() => ref.current?.click()}
            className={`flex size-9 shrink-0 items-center justify-center rounded-md text-text-muted hover:bg-bg-hover disabled:opacity-40 pointer-coarse:size-11 ${Icon === Image ? 'max-md:hidden' : ''}`}
          >
            <Icon className="size-5" aria-hidden="true" />
          </button>
        ))}
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          onChange={(event) => {
            attach(event.target.files);
            event.target.value = '';
          }}
        />
        <input
          ref={pictures}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(event) => {
            attach(event.target.files);
            event.target.value = '';
          }}
        />
        <textarea
          ref={input}
          aria-label="Message"
          lang={hasThai(words) ? 'th' : undefined}
          value={words}
          rows={Math.min(6, words.split('\n').length)}
          placeholder={`Write to ${only ? shortName(only) : chatTitle(chat, true, ' and ')}…`}
          disabled={opening || busy}
          onChange={(event) => type(event.target.value)}
          onKeyDown={pressed}
          className="max-h-40 min-h-9 min-w-0 flex-1 resize-none self-center bg-transparent px-2 py-1.5 font-mail text-body outline-none [field-sizing:content]"
        />
        <button
          type="button"
          aria-label="Open in the editor"
          title="Open in the editor"
          disabled={offline || !address.data || busy}
          onClick={() => void widen()}
          className="flex size-9 shrink-0 items-center justify-center rounded-md text-text-muted hover:bg-bg-hover disabled:opacity-40 max-md:hidden"
        >
          <Maximize2 className="size-4" aria-hidden="true" />
        </button>
        <Button
          aria-label="Send"
          disabled={offline || empty || busy || locked || conflict || !to}
          onClick={() => void send()}
          className="shrink-0 max-md:size-11 max-md:px-0"
        >
          <Send className="size-4" aria-hidden="true" />
          <span className="max-md:hidden">Send</span>
        </Button>
      </div>
      {askFile && (
        <p role="alert" className="flex flex-wrap items-center gap-3 pt-2 text-small">
          You wrote about a file, and none is attached.
          <Button variant="link" disabled={offline} onClick={() => void send(true)}>
            Send without one
          </Button>
        </p>
      )}
      {problem && (
        <p role="alert" className="pt-2 text-small text-danger">
          {problem}
        </p>
      )}
      {address.isError && !to && (
        <p role="alert" className="pt-2 text-small text-danger">
          {why(address.error)}
        </p>
      )}
    </div>
  );
}
