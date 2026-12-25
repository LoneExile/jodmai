/**
 * Saves a draft while it is written. Each change is in the browser at once and on the server
 * when typing pauses; what changes the draft there runs one at a time, each on the version
 * the last one made. A change made elsewhere is never written over without his word.
 */
import type { DraftFile } from '@jodmai/core/api';
import { ApiError } from '../api/client.ts';
import type { Fields } from '../api/drafts.ts';

export type LocalDraft = {
  /** The server's id, or a name of the browser's own until the server has it. */
  key: string;
  id: string | null;
  /** The server's version these words were written on. */
  version: number;
  fields: Fields;
  /** Holds words the server has not. */
  changed: boolean;
  /** Words sent to the server whose answer had not come when this was kept. */
  sent?: Fields[];
};

export type Remote = {
  create(fields: Partial<Fields>): Promise<{ id: string; version: number; from?: string }>;
  update(id: string, version: number, fields: Fields): Promise<{ version: number }>;
};

export type Store = {
  put(draft: LocalDraft): Promise<void>;
  delete(key: string): Promise<void>;
};

export type SaveState =
  | 'saved'
  | 'unsaved'
  | 'saving'
  /** The server cannot be reached; it is tried again. */
  | 'offline'
  /** Changed elsewhere since these words were written: he says which stay. */
  | 'conflict'
  /** A send of it stands. */
  | 'locked'
  /** Sent or deleted elsewhere. */
  | 'gone'
  /** The server would not take it as it is. */
  | 'refused';

export type Theirs = Fields & { version: number; files?: DraftFile[] };

const line = (list: Fields['to']) =>
  JSON.stringify(list.map((one) => [one.address, one.name ?? '']));

/** Whether the server holds these words. Of formatted ones it writes the plain ones itself. */
export const holds = (server: Fields, words: Fields) =>
  server.subject === words.subject &&
  server.html === words.html &&
  (words.html !== null || server.text === words.text) &&
  (!words.from || server.from === words.from) &&
  line(server.to) === line(words.to) &&
  line(server.cc) === line(words.cc) &&
  line(server.bcc) === line(words.bcc);

/** Of the words whose answer never came, the first and the latest are remembered. */
const REMEMBERED = 4;

const only = ({ from, to, cc, bcc, subject, text, html }: Fields): Fields => ({
  from,
  to,
  cc,
  bcc,
  subject,
  text,
  html,
});

type Options = { delayMs?: number; retryMs?: number; onKey?: (key: string) => void };

export class DraftSaver {
  state: SaveState = 'saved';
  theirs: Theirs | null = null;
  /** How often the server has taken the words since it was opened. */
  saves = 0;
  /** The server's draft, when its version was taken over because it held this window's words. */
  rebased: Theirs | null = null;
  /** The words the server last took, and those sent since whose answer never came. */
  private ours: Fields[] = [];
  private record: LocalDraft;
  private readonly remote: Remote;
  private readonly store: Store;
  private readonly options: Options;
  private edits = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly listeners = new Set<() => void>();

  constructor(record: LocalDraft, remote: Remote, store: Store, options: Options = {}) {
    this.record = record;
    this.remote = remote;
    this.store = store;
    this.options = options;
    if (record.id !== null) this.ours = record.changed ? [...(record.sent ?? [])] : [record.fields];
    if (record.changed) {
      this.state = 'unsaved';
      this.schedule(0);
    }
  }

  get key() {
    return this.record.key;
  }
  get id() {
    return this.record.id;
  }
  get version() {
    return this.record.version;
  }
  get fields() {
    return this.record.fields;
  }
  /** Whether anything was written since it was opened. */
  get touched() {
    return this.edits > 0;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private say(state: SaveState) {
    this.state = state;
    for (const listener of this.listeners) listener();
  }

  edit(change: Partial<Fields>) {
    this.record = { ...this.record, fields: { ...this.record.fields, ...change }, changed: true };
    this.edits++;
    void this.store.put(this.record);
    // His to decide first; the words are kept meanwhile.
    if (this.state === 'conflict' || this.state === 'gone') return this.say(this.state);
    this.say('unsaved');
    this.schedule(this.options.delayMs ?? 800);
  }

  private schedule(ms: number) {
    clearTimeout(this.timer);
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      // What went wrong is in the state.
      this.next(() => this.save()).catch(() => {});
    }, ms);
  }

  private next<T>(job: () => Promise<T>): Promise<T> {
    const run = this.queue.then(job);
    this.queue = run.catch(() => {});
    return run;
  }

  private async save(): Promise<void> {
    if (!this.record.changed || this.state === 'conflict' || this.state === 'gone') return;
    const edits = this.edits;
    const { fields } = this.record;
    this.say('saving');
    try {
      await this.write(fields).catch((error) => {
        // An answer was lost and the server is ahead by this window's own write: go on.
        if (!this.ahead(error)) throw error;
        return this.write(fields);
      });
    } catch (error) {
      this.failed(error);
      throw error;
    }
    if (this.edits === edits) {
      this.record = { ...this.record, changed: false };
      await this.store.delete(this.record.key);
      this.saves++;
      this.say('saved');
    } else {
      await this.store.put(this.record);
      this.say('unsaved');
      this.schedule(this.options.delayMs ?? 800);
    }
  }

  private async write(fields: Fields): Promise<void> {
    if (this.record.id === null) {
      const { from, ...rest } = fields;
      const made = await this.remote.create(from ? fields : rest);
      const old = this.record.key;
      // Begun without the server, it takes the address the server picks.
      const named = this.record.fields.from || (made.from ?? '');
      this.record = {
        ...this.record,
        id: made.id,
        key: made.id,
        version: made.version,
        fields: { ...this.record.fields, from: named },
      };
      this.ours = [fields];
      await this.store.delete(old);
      this.options.onKey?.(made.id);
    } else {
      const { id } = this.record;
      // A try of the same words adds nothing: offline, one is made every few seconds.
      const last = this.ours.at(-1);
      if (!last || !holds(last, fields)) this.ours.push(fields);
      if (this.ours.length > 2 * REMEMBERED) this.ours.splice(REMEMBERED, 1);
      // Kept before it goes: after a reload a lost answer is still known for one.
      this.record = { ...this.record, sent: this.ours };
      await this.store.put(this.record);
      const { version } = await this.remote.update(id, this.record.version, fields);
      const { sent: _, ...rest } = this.record;
      this.record = { ...rest, version };
      this.ours = [fields];
    }
  }

  private ahead(error: unknown): boolean {
    if (!(error instanceof ApiError && error.status === 409 && error.message === 'stale')) {
      return false;
    }
    const server = error.body.draft as Theirs;
    if (!this.ours.some((words) => holds(server, words))) return false;
    this.record = { ...this.record, version: server.version };
    this.rebased = server;
    return true;
  }

  private failed(error: unknown) {
    const status = error instanceof ApiError ? error.status : 0;
    const words = error instanceof ApiError ? error.message : '';
    if (status === 409 && words === 'stale') {
      this.theirs = (error as ApiError).body.draft as Theirs;
      this.say('conflict');
    } else if (status === 409) this.say('locked');
    else if (status === 404) this.say('gone');
    else if (status >= 400 && status < 500 && status !== 401 && status !== 429) {
      this.say('refused');
    } else {
      this.say('offline');
      this.schedule(this.options.retryMs ?? 5000);
    }
  }

  /** Saves all of it now. */
  private async drain(): Promise<{ id: string; version: number }> {
    if (this.record.id === null) this.record = { ...this.record, changed: true };
    while (this.record.changed) {
      if (this.state === 'conflict' || this.state === 'gone') throw new Error(this.state);
      await this.save();
    }
    return { id: this.record.id as string, version: this.record.version };
  }

  flush(): Promise<{ id: string; version: number }> {
    clearTimeout(this.timer);
    return this.next(() => this.drain());
  }

  /** Something else that changes the draft on the server; it answers with the new version. */
  apart(job: (id: string, version: number) => Promise<number>): Promise<void> {
    return this.next(async () => {
      const { id, version } = await this.drain();
      this.record = { ...this.record, version: await job(id, version) };
      if (this.record.changed) await this.store.put(this.record);
    });
  }

  keepMine(): Promise<void> {
    if (!this.theirs) return Promise.resolve();
    this.record = { ...this.record, version: this.theirs.version, changed: true };
    this.theirs = null;
    this.say('unsaved');
    return this.next(() => this.save());
  }

  async takeTheirs(): Promise<void> {
    if (!this.theirs) return;
    const { version } = this.theirs;
    this.record = { ...this.record, fields: only(this.theirs), version, changed: false };
    this.theirs = null;
    await this.store.delete(this.record.key);
    this.say('saved');
  }

  /** The network is back. */
  retry() {
    if (this.state === 'offline') this.schedule(0);
  }

  /** No save of its own until the next change; resolves when the one under way is done. */
  hold(): Promise<unknown> {
    clearTimeout(this.timer);
    return this.queue;
  }

  /** Stops the timers; what is unsaved stays in the browser for the next time. */
  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    this.listeners.clear();
  }
}
