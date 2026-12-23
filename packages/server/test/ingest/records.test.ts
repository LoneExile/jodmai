import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/db/client.ts';
import { migrate } from '../../src/db/migrate.ts';
import { ensurePeople, labelId } from '../../src/ingest/records.ts';
import { testDatabase } from '../database.ts';

let db: Db;
let drop: () => Promise<void>;
let owner: string;

beforeEach(async () => {
  const database = await testDatabase();
  drop = database.drop;
  db = createDb(database.url);
  await migrate(db);
  owner = (
    await db
      .insertInto('users')
      .values({ name: 'Ann', role: 'owner' })
      .returning('id')
      .executeTakeFirstOrThrow()
  ).id;
});

afterEach(async () => {
  await db.destroy();
  await drop();
});

const people = () =>
  db
    .selectFrom('people')
    .innerJoin('person_addresses', 'person_id', 'people.id')
    .select(['address_key', 'name', 'known'])
    .orderBy('address_key')
    .execute();

describe('ensurePeople', () => {
  it('makes one person for each new address, however it is written', async () => {
    await db
      .transaction()
      .execute((trx) =>
        ensurePeople(
          trx,
          owner,
          [
            { address: 'Bo@Example.com' },
            { address: 'bo@example.com', name: 'Bo' },
            { address: 'cy@example.com', name: 'Cy' },
          ],
          false,
        ),
      );
    expect(await people()).toEqual([
      { address_key: 'bo@example.com', name: 'Bo', known: false },
      { address_key: 'cy@example.com', name: 'Cy', known: false },
    ]);
  });

  it('keeps a name already there, fills an empty one, and marks whom he wrote to', async () => {
    const run = (name: string | undefined, known: boolean) =>
      db
        .transaction()
        .execute((trx) =>
          ensurePeople(trx, owner, [{ address: 'bo@example.com', ...(name && { name }) }], known),
        );
    await run(undefined, false);
    await run('Bo', true);
    await run('Robert', false);
    expect(await people()).toEqual([{ address_key: 'bo@example.com', name: 'Bo', known: true }]);
  });
});

describe('labelId', () => {
  it('makes each label once', async () => {
    const id = (label: Parameters<typeof labelId>[2]) =>
      db.transaction().execute((trx) => labelId(trx, owner, label));
    expect(await id({ system: 'inbox' })).toBe(await id({ system: 'inbox' }));
    expect(await id({ name: 'Trips' })).toBe(await id({ name: 'Trips' }));
    // A folder of the user's named like a system label is still his own label.
    expect(await id({ name: 'inbox' })).not.toBe(await id({ system: 'inbox' }));
  });
});
