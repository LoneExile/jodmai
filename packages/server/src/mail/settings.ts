import type { Settings } from '@jodmai/core/api';
import type { Db } from '../db/client.ts';

/** What a new account has until it chooses otherwise. */
const DEFAULTS: Settings = {
  layout: 'desk',
  theme: 'system',
  signOnReplies: true,
  blockImages: true,
  spam: 'mark',
};

export async function readSettings(db: Db, ownerId: string): Promise<Settings> {
  const row = await db
    .selectFrom('settings')
    .select('data')
    .where('owner_id', '=', ownerId)
    .executeTakeFirst();
  return { ...DEFAULTS, ...(row?.data as Partial<Settings> | undefined) };
}
