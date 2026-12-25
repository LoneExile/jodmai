import type { Cursor } from '../mail/queries.ts';

/** A row's id as it may come in a path or query; anything else never reaches the database. */
export const isId = (value: string): boolean =>
  /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(value);

const TIME = /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)(?:\.\d{1,6})?[+-](\d\d)(?::[0-5]\d)?$/;

/** The database's own way of writing a time, and a time that can have been. */
function isTime(at: string): boolean {
  const found = TIME.exec(at);
  if (!found) return false;
  const [year = 0, month = 0, day = 0, hour = 0, minute = 0, second = 0, offset = 0] = found
    .slice(1)
    .map(Number);
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  return (
    year >= 1970 &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day &&
    hour < 24 &&
    minute < 60 &&
    second < 60 &&
    offset <= 14
  );
}

/** Where a page starts, as a page before it said; null when it did not. */
export function readCursor(cursor: string): Cursor | null {
  const [at = '', id = ''] = Buffer.from(cursor, 'base64url').toString().split('|');
  return isTime(at) && isId(id) ? { at, id } : null;
}
