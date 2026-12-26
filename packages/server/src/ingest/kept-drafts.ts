/**
 * The drafts of an export, in a file of their own beside the mail: other programs do not read
 * it. A mail that was waiting to be sent, or was refused, is there as the draft it still is, and
 * comes back as one: nothing is sent by itself.
 */
import { type FileHandle, open } from 'node:fs/promises';
import { join } from 'node:path';
import type { Addr } from '@jodmai/core/types';
import { sql } from 'kysely';
import type { BlobStore } from '../blobs/index.ts';
import type { Db } from '../db/client.ts';
import type { Log } from '../log.ts';
import { keepFile } from '../outbox/drafts.ts';
import { lockOwner } from './derived.ts';
import { lines } from './state.ts';

export const DRAFTS_FILE = 'jodmai-drafts.jsonl';
const HEADER = '{"jodmai":"drafts","version":1}';
const MODES = ['new', 'all', 'sender', 'forward'] as const;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

type KeptFile = { name: string; type: string; contentId: string | null; base64: string };

type KeptDraft = {
  id: string;
  mode: (typeof MODES)[number];
  /** The hash of the mail it answers or sends on. */
  answers: string | null;
  from: string;
  to: Addr[];
  cc: Addr[];
  bcc: Addr[];
  subject: string;
  text: string;
  html: string | null;
  quotedText: string | null;
  quotedHtml: string | null;
  inReplyTo: string | null;
  refs: string[];
  leaving: string | null;
  /** A send of it stood: waiting to go, or with no answer whether it went. */
  unsure?: boolean;
  created: string;
  updated: string;
  files: KeptFile[];
};

/** Writes every draft of the owner into the directory, and returns how many, and how many not. */
export async function writeDrafts(
  { db, blobs, log }: { db: Db; blobs: BlobStore; log: Log },
  ownerId: string,
  directory: string,
): Promise<{ written: number; lost: number }> {
  const drafts = await db
    .selectFrom('drafts')
    .leftJoin('messages', 'messages.id', 'drafts.reply_to')
    .selectAll('drafts')
    .select('messages.blob as answers')
    .where('drafts.owner_id', '=', ownerId)
    .orderBy('drafts.created_at')
    .orderBy('id')
    .execute();
  let file: FileHandle | undefined;
  let written = 0;
  let lost = 0;
  try {
    for (const draft of drafts) {
      const attached = await db
        .selectFrom('draft_files')
        .select(['blob', 'filename', 'content_type', 'content_id'])
        .where('draft_id', '=', draft.id)
        .orderBy('created_at')
        .orderBy('id')
        .execute();
      let files: KeptFile[];
      try {
        files = [];
        for (const one of attached) {
          const bytes = Buffer.from(await blobs.get(one.blob));
          files.push({
            name: one.filename,
            type: one.content_type,
            contentId: one.content_id,
            base64: bytes.toString('base64'),
          });
        }
      } catch (error) {
        lost++;
        // No mail content in logs: the draft is named by its id.
        log.error(`a file of draft ${draft.id} could not be read: ${(error as Error).message}`);
        continue;
      }
      const kept: KeptDraft = {
        id: draft.id,
        mode: draft.mode,
        answers: draft.answers,
        from: draft.from_address,
        to: draft.to_list,
        cc: draft.cc_list,
        bcc: draft.bcc_list,
        subject: draft.subject,
        text: draft.body_text,
        html: draft.body_html,
        quotedText: draft.quoted_text,
        quotedHtml: draft.quoted_html,
        inReplyTo: draft.in_reply_to,
        refs: draft.refs,
        leaving: draft.leaving,
        ...((await db
          .selectFrom('outbox')
          .select('id')
          .where('draft_id', '=', draft.id)
          .where('state', 'in', ['queued', 'sending', 'unknown'])
          .executeTakeFirst()) && { unsure: true }),
        created: draft.created_at.toISOString(),
        updated: draft.updated_at.toISOString(),
        files,
      };
      if (!file) {
        file = await open(join(directory, DRAFTS_FILE), 'wx', 0o600);
        await file.writeFile(`${HEADER}\n`);
      }
      await file.writeFile(`${JSON.stringify(kept)}\n`);
      written++;
    }
  } finally {
    await file?.close();
  }
  return { written, lost };
}

const text = (value: unknown) => typeof value === 'string' && !value.includes('\0');
const optional = (value: unknown) => value === null || text(value);
const listed = (value: unknown, sound: (one: unknown) => boolean) =>
  Array.isArray(value) && value.every(sound);
const addresses = (value: unknown) =>
  listed(value, (one) => {
    const { address, name } = (one ?? {}) as Partial<Addr>;
    return text(address) && (name === undefined || text(name));
  });

function parse(line: string): KeptDraft | null {
  let said: Partial<Record<keyof KeptDraft, unknown>>;
  try {
    said = JSON.parse(line);
  } catch {
    return null;
  }
  const sound =
    typeof said?.id === 'string' &&
    UUID.test(said.id) &&
    MODES.includes(said.mode as KeptDraft['mode']) &&
    [said.from, said.subject, said.text].every(text) &&
    [said.answers, said.html, said.quotedText, said.quotedHtml, said.inReplyTo].every(optional) &&
    optional(said.leaving) &&
    [said.to, said.cc, said.bcc].every(addresses) &&
    listed(said.refs, text) &&
    [said.created, said.updated].every((at) => !Number.isNaN(Date.parse(at as string))) &&
    listed(said.files, (one) => {
      const file = (one ?? {}) as Partial<KeptFile>;
      return [file.name, file.type, file.base64].every(text) && optional(file.contentId);
    });
  if (!sound) return null;
  const draft = said as KeptDraft;
  // The two fields an address has, and no other: `known` is for this server to say.
  const bare = (list: Addr[]) =>
    list.map(({ address, name }) => ({ address, ...(name !== undefined && { name }) }));
  return { ...draft, to: bare(draft.to), cc: bare(draft.cc), bcc: bare(draft.bcc) };
}

/** Brings the drafts of an export back. One that is here already stays as it is. */
export async function takeDrafts(
  { db, blobs }: { db: Db; blobs: BlobStore },
  ownerId: string,
  file: string,
): Promise<{ brought: number; already: number; unreadable: number; unsure: number }> {
  const count = { brought: 0, already: 0, unreadable: 0, unsure: 0 };
  let ours: boolean | undefined;
  for await (const line of lines(file)) {
    if (ours === undefined) {
      ours = line === HEADER;
      if (ours) continue;
    }
    const draft = ours ? parse(line) : null;
    if (!draft) {
      count.unreadable++;
      continue;
    }
    const taken = db.transaction().execute(async (trx) => {
      await lockOwner(trx, ownerId);
      const answered = draft.answers
        ? await trx
            .selectFrom('messages')
            .select('id')
            .where('owner_id', '=', ownerId)
            .where('blob', '=', draft.answers)
            .executeTakeFirst()
        : undefined;
      const made = await trx
        .insertInto('drafts')
        .values({
          id: draft.id,
          owner_id: ownerId,
          mode: draft.mode,
          reply_to: answered?.id ?? null,
          from_address: draft.from,
          to_list: JSON.stringify(draft.to),
          cc_list: JSON.stringify(draft.cc),
          bcc_list: JSON.stringify(draft.bcc),
          subject: draft.subject,
          body_text: draft.text,
          body_html: draft.html,
          quoted_text: draft.quotedText,
          quoted_html: draft.quotedHtml,
          in_reply_to: draft.inReplyTo,
          refs: draft.refs,
          leaving: draft.leaving,
          created_at: new Date(draft.created),
          updated_at: new Date(draft.updated),
        })
        .onConflict((conflict) => conflict.column('id').doNothing())
        .returning('id')
        .executeTakeFirst();
      if (!made) return false;
      for (const [at, one] of draft.files.entries()) {
        const id = await keepFile(trx, blobs, ownerId, draft.id, {
          filename: one.name,
          contentType: one.type,
          contentId: one.contentId,
          bytes: Buffer.from(one.base64, 'base64'),
        });
        // One transaction has one `now()`: without this the files would lose their order.
        await sql`update draft_files set created_at = now() + ${at} * interval '1 millisecond'
          where id = ${id}`.execute(trx);
      }
      return true;
    });
    // A value the database will not hold spoils its own line, not the lines after it.
    const added = await taken.catch((error: { code?: string }) => {
      if (error.code?.startsWith('22')) return null;
      throw error;
    });
    if (added === null) count.unreadable++;
    else if (added) {
      count.brought++;
      if (draft.unsure === true) count.unsure++;
    } else count.already++;
  }
  return count;
}
