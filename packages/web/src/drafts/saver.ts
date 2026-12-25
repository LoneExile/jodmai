/**
 * Saves a draft while it is written. Each change is in the browser at once and on the server
 * when typing pauses; what changes the draft there runs one at a time, each on the version
 * the last one made. A change made elsewhere is never written over without his word.
 */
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

export type Theirs = Fields & { version: number };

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
        await this.store.delete(old);
        this.options.onKey?.(made.id);
      } else {
        const { version } = await this.remote.update(this.record.id, this.record.version, fields);
        this.record = { ...this.record, version };
      }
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

  /** Stops the timers; what is unsaved stays in the browser for the next time. */
  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    this.listeners.clear();
  }
}
