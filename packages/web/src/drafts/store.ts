/**
 * What is written and not yet on the server, kept in the browser: a closed tab, a reload or a
 * lost network takes none of it.
 */
import { removedSince } from '../api/removed.ts';
import type { LocalDraft } from './saver.ts';

const NAME = 'jodmai-drafts';
const TABLE = 'drafts';

let opened: Promise<IDBDatabase> | undefined;

function database(): Promise<IDBDatabase> {
  opened ??= new Promise((resolve, reject) => {
    const asked = indexedDB.open(NAME, 1);
    asked.onupgradeneeded = () => asked.result.createObjectStore(TABLE, { keyPath: 'key' });
    asked.onsuccess = () => resolve(asked.result);
    asked.onerror = () => reject(asked.error);
  });
  return opened;
}

async function run<T>(
  mode: IDBTransactionMode,
  ask: (table: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await database();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(TABLE, mode);
    const asked = ask(transaction.objectStore(TABLE));
    transaction.oncomplete = () => resolve(asked.result);
    transaction.onabort = () => reject(transaction.error);
  });
}

export const localDrafts = {
  get: (key: string) => run<LocalDraft | undefined>('readonly', (table) => table.get(key)),
  all: () => run<LocalDraft[]>('readonly', (table) => table.getAll()),
  put: async (draft: LocalDraft) => {
    if (removedSince()) return;
    await run('readwrite', (table) => table.put(draft));
  },
  delete: async (key: string) => {
    await run('readwrite', (table) => table.delete(key));
  },
  /** At sign-out: nothing of his stays behind. */
  clear: async () => {
    await run('readwrite', (table) => table.clear());
  },
};
