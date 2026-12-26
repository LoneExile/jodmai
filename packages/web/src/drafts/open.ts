/** Where a draft's words are: in the browser, where newer ones may wait, or on the server. */

import type { Draft, DraftListed } from '@jodmai/core/api';
import { ApiError } from '../api/client.ts';
import { createDraft, type Fields, fetchDraft, fetchDrafts, updateDraft } from '../api/drafts.ts';
import { isReachable } from '../api/kept.ts';
import { DraftSaver, holds, type LocalDraft, type Remote } from './saver.ts';
import { localDrafts } from './store.ts';

const EMPTY: Fields = { from: '', to: [], cc: [], bcc: [], subject: '', text: '', html: null };

export const fieldsOf = ({ from, to, cc, bcc, subject, text, html }: Fields): Fields => ({
  from,
  to,
  cc,
  bcc,
  subject,
  text,
  html,
});

/**
 * What goes to the server: of formatted words the HTML, from which it writes the plain ones;
 * and no address while none is chosen, so that the server's choice stands.
 */
function written({ from, text, html, ...rest }: Partial<Fields>): Partial<Fields> {
  const plain = !html;
  return { ...rest, html, ...(from && { from }), ...(plain && { text }) };
}

/** A new draft on the server holding these words. */
export const createFrom = (fields: Fields) => createDraft(written(fields));

const remote: Remote = {
  create: (fields) => createDraft(written(fields)),
  update: (id, version, fields) => updateDraft(id, version, written(fields)),
};

/** A new mail: on the server if it can be reached, else in the browser until it can. */
export async function startDraft(): Promise<string> {
  try {
    return (await createDraft()).id;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    const key = `new-${crypto.randomUUID()}`;
    await localDrafts.put({ key, id: null, version: 0, fields: EMPTY, changed: false });
    return key;
  }
}

export type Opened = {
  saver: DraftSaver;
  /** As the server has it, when it could be asked. */
  server: Draft | null;
};

/** Null when there is no such draft here or there. */
export async function openDraft(key: string, onKey: (key: string) => void): Promise<Opened | null> {
  const local = await localDrafts.get(key);
  const id = local?.id ?? (key.startsWith('new-') ? null : key);
  let server: Draft | null = null;
  // With no server, what was written here stands: the copy kept of it may be older.
  if (id && (isReachable() || !local)) {
    server = await fetchDraft(id).catch((error) => {
      // Gone there, only what was written here and never saved is still worth showing.
      if (error instanceof ApiError && error.status === 404) return null;
      if (error instanceof ApiError || !local) throw error;
      return null;
    });
  }
  let record: LocalDraft;
  if (local?.changed) record = local;
  else if (server) {
    record = {
      key,
      id: server.id,
      version: server.version,
      fields: fieldsOf(server),
      changed: false,
    };
  } else if (local) record = local;
  else return null;
  let conflict: Draft | null = null;
  if (local?.changed && server && server.version !== local.version) {
    const there = server;
    // Ahead by words this browser sent, the server has nothing from anywhere else.
    if ([local.fields, ...(local.sent ?? [])].some((words) => holds(there, words))) {
      record = { ...record, version: there.version };
    } else conflict = there;
  }
  const saver = new DraftSaver(
    conflict ? { ...record, changed: false } : record,
    remote,
    localDrafts,
    { onKey },
  );
  if (conflict) {
    // His words are shown, the other device's are offered, and nothing is saved until he says.
    saver.theirs = { ...fieldsOf(conflict), version: conflict.version, files: conflict.files };
    saver.state = 'conflict';
  }
  return { saver, server };
}

/** What was written and never reached the server, sent there now that it can be. */
export async function syncDrafts(held: ReadonlySet<string | null>): Promise<void> {
  for (const draft of await localDrafts.all()) {
    if (!draft.changed || held.has(draft.key)) continue;
    const saver = new DraftSaver(draft, remote, localDrafts);
    // One changed elsewhere, or still out of reach, waits for him to open it.
    await saver.flush().catch(() => {});
    saver.stop();
  }
}

export type Listed = Omit<DraftListed, 'id' | 'updatedAt' | 'threadId'> & {
  key: string;
  /** Holds words that are only in this browser. */
  here: boolean;
  updatedAt: string | null;
};

/** The server's drafts and those only this browser has, so that none is out of sight. */
export async function listDrafts(): Promise<Listed[]> {
  const local = await localDrafts.all().catch(() => []);
  const unsaved = new Map(local.filter((d) => d.changed).map((d) => [d.id ?? d.key, d]));
  const server = await fetchDrafts().catch((error) => {
    if (error instanceof ApiError) throw error;
    return [];
  });
  const mine = (key: string, words: Fields, state: Listed['state']): Listed => ({
    key,
    subject: words.subject,
    to: words.to,
    preview: words.text.slice(0, 200),
    state,
    here: true,
    updatedAt: null,
  });
  const listed = server.map(({ id, threadId: _, ...draft }): Listed => {
    const words = unsaved.get(id);
    unsaved.delete(id);
    return words ? mine(words.key, words.fields, draft.state) : { ...draft, key: id, here: false };
  });
  return [...[...unsaved.values()].map((d) => mine(d.key, d.fields, null)), ...listed];
}

/** Whether nothing was written in it that would be missed. */
export const isBlank = (fields: Fields) =>
  fields.to.length + fields.cc.length + fields.bcc.length === 0 &&
  !fields.subject.trim() &&
  !fields.text.replace(/^-- \n[\s\S]*$/m, '').trim();
