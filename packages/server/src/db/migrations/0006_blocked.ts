import { type Kysely, sql } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  // Marks the junk label a block put on a mail, so that unblocking takes off that one alone.
  await sql`alter table message_labels add column by_block boolean not null default false`.execute(
    db,
  );
}
