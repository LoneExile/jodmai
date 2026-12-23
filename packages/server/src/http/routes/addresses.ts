import { Hono } from 'hono';
import type { Deps } from '../../deps.ts';
import {
  type AddressChange,
  addAddress,
  listAddresses,
  removeAddress,
  updateAddress,
} from '../../mail/addresses.ts';
import { jsonBody } from '../body.ts';
import type { Env } from '../env.ts';

const text = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length <= max;

export function addressRoutes({ db }: Deps): Hono<Env> {
  const routes = new Hono<Env>();

  routes.get('/', async (c) => c.json(await listAddresses(db, c.var.user.id)));

  routes.post('/', async (c) => {
    const { address, kind = 'alias' } = await jsonBody(c);
    if (typeof address !== 'string' || (kind !== 'alias' && kind !== 'external')) {
      return c.json({ error: 'an address and a kind (alias or external) are needed' }, 400);
    }
    const result = await addAddress(db, c.var.user.id, address, kind === 'external');
    if (result.status === 'invalid') return c.json({ error: 'not an address' }, 400);
    if (result.status === 'exists') return c.json({ error: 'the address is already in use' }, 409);
    return c.json(result.address, 201);
  });

  routes.patch('/:address', async (c) => {
    const { displayName, signature, enabled } = await jsonBody(c);
    // A name goes into a header line later: no line ends or other control characters.
    if (typeof displayName === 'string' && /\p{Cc}/u.test(displayName)) {
      return c.json({ error: 'a display name is one line of text' }, 400);
    }
    const change: AddressChange = {
      ...(text(displayName, 200) && { display_name: displayName }),
      ...(text(signature, 10_000) && { signature }),
      ...(typeof enabled === 'boolean' && { enabled }),
    };
    if (Object.keys(change).length === 0) return c.json({ error: 'nothing to change' }, 400);
    const changed = await updateAddress(db, c.var.user.id, c.req.param('address'), change);
    return changed ? c.json(changed) : c.json({ error: 'not found' }, 404);
  });

  routes.delete('/:address', async (c) => {
    const removed = await removeAddress(db, c.var.user.id, c.req.param('address'));
    return removed ? c.body(null, 204) : c.json({ error: 'not found' }, 404);
  });

  return routes;
}
