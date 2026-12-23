import type { Db } from '../db/client.ts';
import type { Log } from '../log.ts';
import { addAddress } from '../mail/addresses.ts';

export async function addressAdd(
  db: Db,
  ownerId: string,
  input: string,
  external: boolean,
  log: Log,
): Promise<number> {
  const result = await addAddress(db, ownerId, input, external);
  if (result.status === 'added') {
    log.info(`added ${result.address.address} (${result.address.kind})`);
    return 0;
  }
  log.error(result.status === 'invalid' ? 'not an e-mail address' : 'the address is already there');
  return 1;
}
