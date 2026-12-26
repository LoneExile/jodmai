import { type Kysely, sql } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`create extension if not exists pg_trgm`.execute(db);
  await sql`create extension if not exists btree_gin`.execute(db);
  // Everything of a mail that is searched, folded as `searchable` folds what is typed.
  await sql`alter table messages add column search text not null default ''`.execute(db);
  await sql`
    update messages m set search = lower(regexp_replace(translate(normalize(concat_ws(E'\n',
      nullif(m.subject, ''), nullif(m.from_name, ''), nullif(m.from_addr, ''),
      (select string_agg(concat_ws(' ', nullif(p.name, ''), p.address), E'\n'
            order by array_position(array['to', 'cc', 'bcc'], p.role), p.position)
        from message_participants p where p.message_id = m.id and p.role in ('to', 'cc', 'bcc')),
      nullif(m.body_text, ''),
      (select string_agg(a.filename, E'\n') from attachments a
        where a.message_id = m.id and not a.placed)
    ), NFC), U&'\\2018\\2019\\201c\\201d\\0E50\\0E51\\0E52\\0E53\\0E54\\0E55\\0E56\\0E57\\0E58\\0E59\\00ad\\200b\\200c\\200d\\2060\\feff',
      '''''""0123456789'), U&'\\0E4D([\\0E48-\\0E4B]?)\\0E32', U&'\\\\1\\0E33', 'g'))
  `.execute(db);
  await sql`
    create index messages_search on messages using gin (owner_id, search gin_trgm_ops)
  `.execute(db);
}
