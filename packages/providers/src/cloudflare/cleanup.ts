/**
 * What leaves the app's own bucket by itself: the copy kept of a mail that has been read, and old
 * notes of what was sent. Nothing ever deletes what still waits under `inbound/`.
 */
import type { Api } from './api.ts';
import { PREFIX } from './wire.ts';

const DAY_S = 24 * 60 * 60;

const RULES = [
  { id: 'jodmai-done', prefix: PREFIX.done, days: 30 },
  { id: 'jodmai-outbox', prefix: 'outbox/', days: 90 },
].map(({ id, prefix, days }) => ({
  id,
  enabled: true,
  conditions: { prefix },
  deleteObjectsTransition: { condition: { type: 'Age', maxAge: days * DAY_S } },
}));

/** The rules of the bucket as it has them, and those of ours it lacks. */
export async function cleanUp(api: Api, account: string, bucket: string) {
  const path = `${account}/r2/buckets/${bucket}/lifecycle`;
  const there = (await api.read<{ rules?: { id: string }[] }>(path)).rules ?? [];
  const lacking = RULES.filter((rule) => !there.some((one) => one.id === rule.id));
  return {
    lacking: lacking.length > 0,
    /** The provider takes the whole list, so what is there goes back with it, unchanged. */
    async add() {
      if (lacking.length > 0) await api.send('PUT', path, { rules: [...there, ...lacking] });
    },
  };
}
