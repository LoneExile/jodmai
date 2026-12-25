/** Autosave: nothing typed is lost, whatever the network or another device does. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../src/api/client.ts';
import type { Fields } from '../src/api/drafts.ts';
import { DraftSaver, type LocalDraft, type Remote } from '../src/drafts/saver.ts';

const fields = (text: string): Fields => ({
  from: 'me@example.org',
  to: [],
  cc: [],
  bcc: [],
  subject: '',
  text,
  html: null,
});

let kept: Map<string, LocalDraft>;
let saved: { id: string; version: number; text: string }[];
let fail: ((n: number) => Error | null) | null;
let calls: number;
let hold: Promise<void> | null;

const store = {
  put: async (draft: LocalDraft) => void kept.set(draft.key, structuredClone(draft)),
  delete: async (key: string) => void kept.delete(key),
};
const remote: Remote = {
  async create(written) {
    await server(1, written.text ?? '');
    return { id: 'made', version: 1 };
  },
  async update(id, version, written) {
    await server(version, written.text ?? '', id);
    return { version: version + 1 };
  },
};
async function server(version: number, text: string, id = 'made') {
  const error = fail?.(++calls);
  await hold;
  if (error) throw error;
  saved.push({ id, version, text });
}

const record = (over: Partial<LocalDraft> = {}): LocalDraft => ({
  key: 'd1',
  id: 'd1',
  version: 3,
  fields: fields(''),
  changed: false,
  ...over,
});
const saver = (over: Partial<LocalDraft> = {}, onKey = () => {}) =>
  new DraftSaver(record(over), remote, store, { delayMs: 100, retryMs: 1000, onKey });
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
  kept = new Map();
  saved = [];
  fail = null;
  calls = 0;
  hold = null;
});
afterEach(() => {
  vi.useRealTimers();
});

describe('DraftSaver', () => {
  it('keeps each change in the browser at once, and saves when typing pauses', async () => {
    const draft = saver();
    draft.edit({ text: 'a' });
    draft.edit({ text: 'ab' });
    await pass(0);
    expect(kept.get('d1')?.fields.text).toBe('ab');
    expect(saved).toEqual([]);
    await pass(100);
    expect(saved).toEqual([{ id: 'd1', version: 3, text: 'ab' }]);
    expect(draft.state).toBe('saved');
    expect(kept.has('d1')).toBe(false);
  });

  it('saves what was typed while a save ran, on the version that save made', async () => {
    let release = () => {};
    hold = new Promise((resolve) => {
      release = resolve;
    });
    const draft = saver();
    draft.edit({ text: 'first' });
    await pass(100);
    draft.edit({ text: 'first, then more' });
    release();
    hold = null;
    await pass(100);
    expect(saved.map((s) => [s.version, s.text])).toEqual([
      [3, 'first'],
      [4, 'first, then more'],
    ]);
    expect(kept.has('d1')).toBe(false);
  });

  it('offline, keeps it and tries again until it is through', async () => {
    fail = (n) => (n < 3 ? new TypeError('network') : null);
    const draft = saver();
    draft.edit({ text: 'typed offline' });
    await pass(100);
    expect(draft.state).toBe('offline');
    expect(kept.get('d1')?.fields.text).toBe('typed offline');
    await pass(2000);
    expect(draft.state).toBe('saved');
    expect(saved).toEqual([{ id: 'd1', version: 3, text: 'typed offline' }]);
  });

  it('makes a new one on the server, under its new name', async () => {
    const onKey = vi.fn();
    const draft = saver({ key: 'new-1', id: null, version: 0 }, onKey);
    draft.edit({ text: 'hello' });
    await pass(100);
    expect(onKey).toHaveBeenCalledWith('made');
    expect([draft.key, draft.id, draft.version]).toEqual(['made', 'made', 1]);
    expect(kept.size).toBe(0);
  });

  it('stops at another device’s change, and writes over it only when told to', async () => {
    const theirs = { ...fields('theirs'), id: 'd1', version: 7 };
    fail = (n) => (n === 1 ? new ApiError(409, 'stale', { draft: theirs }) : null);
    const draft = saver();
    draft.edit({ text: 'mine' });
    await pass(100);
    expect(draft.state).toBe('conflict');
    expect(draft.theirs).toEqual(theirs);
    draft.edit({ text: 'mine, more' });
    await pass(10_000);
    expect(saved).toEqual([]);
    expect(kept.get('d1')?.fields.text).toBe('mine, more');
    await draft.keepMine();
    expect(saved).toEqual([{ id: 'd1', version: 7, text: 'mine, more' }]);
    expect(draft.state).toBe('saved');
  });

  it('remembers a few of the words whose answer never came, however long it is offline', async () => {
    fail = () => new TypeError('offline');
    const draft = saver();
    draft.edit({ text: 'a' });
    await pass(60_000);
    // What the server last took, and these words once.
    expect(kept.get('d1')?.sent).toHaveLength(2);
    for (let n = 0; n < 50; n++) {
      draft.edit({ text: `a${n}` });
      await pass(1100);
    }
    expect(kept.get('d1')?.sent?.length).toBeLessThanOrEqual(8);
  });

  it('takes the other device’s words when told to', async () => {
    const theirs = { ...fields('theirs'), id: 'd1', version: 7 };
    fail = (n) => (n === 1 ? new ApiError(409, 'stale', { draft: theirs }) : null);
    const draft = saver();
    draft.edit({ text: 'mine' });
    await pass(100);
    await draft.takeTheirs();
    expect([draft.fields.text, draft.version, draft.state]).toEqual(['theirs', 7, 'saved']);
    expect(kept.size).toBe(0);
  });

  it('says when a send of it stands, or it is gone, and keeps the words', async () => {
    for (const [error, state] of [
      [new ApiError(409, 'locked'), 'locked'],
      [new ApiError(404, 'gone'), 'gone'],
    ] as const) {
      fail = () => error;
      const draft = saver();
      draft.edit({ text: 'late' });
      await pass(100);
      expect(draft.state).toBe(state);
      await pass(10_000);
      expect(kept.get('d1')?.fields.text).toBe('late');
    }
    expect(saved).toEqual([]);
  });

  it('flush saves at once and answers with the version that holds every change', async () => {
    const draft = saver();
    draft.edit({ text: 'now' });
    expect(await draft.flush()).toEqual({ id: 'd1', version: 4 });
    expect(await draft.flush()).toEqual({ id: 'd1', version: 4 });
    expect(saved).toHaveLength(1);
    fail = () => new TypeError('network');
    draft.edit({ text: 'again' });
    await expect(draft.flush()).rejects.toThrow('network');
  });

  it('runs what changes the draft on the server one at a time, on the latest version', async () => {
    const draft = saver();
    draft.edit({ text: 'with a file' });
    const upload = draft.apart(async (id, version) => {
      saved.push({ id, version, text: 'file' });
      return version + 1;
    });
    await upload;
    draft.edit({ text: 'after it' });
    await pass(100);
    expect(saved.map((s) => [s.version, s.text])).toEqual([
      [3, 'with a file'],
      [4, 'file'],
      [5, 'after it'],
    ]);
  });
});
