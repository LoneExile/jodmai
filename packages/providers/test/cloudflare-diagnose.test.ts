import { describe, expect, it } from 'vitest';
import { diagnose, type Lookup } from '../src/cloudflare/diagnose.ts';
import { memoryObjectStore } from '../src/object-store.ts';

const spf = 'v=spf1 include:_spf.mx.cloudflare.net ~all';
const good = {
  mx: { 'post.example.org': ['route1.mx.cloudflare.net'] },
  txt: {
    'cf-bounce.post.example.org': [spf],
    'cf-bounce._domainkey.post.example.org': ['v=DKIM1; k=rsa; p=MIIBIjANBg'],
    '_dmarc.example.org': ['v=DMARC1; p=none'],
  },
};

const lookup = ({ mx, txt }: typeof good): Lookup => ({
  mx: async (name) => (mx as Record<string, string[]>)[name] ?? [],
  txt: async (name) => (txt as Record<string, string[]>)[name] ?? [],
});

const run = (records: typeof good, more: Partial<Parameters<typeof diagnose>[0]> = {}) =>
  diagnose({
    domain: 'post.example.org',
    lookup: lookup(records),
    store: memoryObjectStore(),
    workerVersion: '1',
    ...more,
  });

describe('checking a domain', () => {
  it('finds all of it in order, DMARC of the parent domain included', async () => {
    const checks = await run(good);
    expect(checks.map((check) => [check.id, check.ok])).toEqual(
      ['mx', 'spf', 'dkim', 'dmarc', 'bucket', 'worker'].map((id) => [id, true]),
    );
  });

  it('says of every check that fails what to do about it', async () => {
    const store = memoryObjectStore();
    store.put = async () => {
      throw new Error('AccessDenied');
    };
    const checks = await run(
      { mx: { 'post.example.org': ['mx.other.example'] }, txt: {} } as never,
      {
        store,
        workerVersion: '0',
      },
    );
    expect(checks.map((check) => check.ok)).toEqual([false, false, false, false, false, false]);
    expect(checks.map((check) => check.detail)).toEqual([
      expect.stringContaining('Email Routing'),
      expect.stringContaining('include:_spf.mx.cloudflare.net'),
      expect.stringContaining('cf-bounce._domainkey.post.example.org'),
      expect.stringContaining('_dmarc.post.example.org'),
      expect.stringContaining('Object Read and Write'),
      expect.stringContaining('Run setup again'),
    ]);
  });

  it('looks for the signature key under the selector sending named', async () => {
    const records = structuredClone(good) as { mx: object; txt: Record<string, string[]> };
    records.txt['sel._domainkey.post.example.org'] = ['v=DKIM1; p=abc'];
    delete records.txt['cf-bounce._domainkey.post.example.org'];
    const [, , dkim] = await run(records as never, { selector: 'sel' });
    expect(dkim?.ok).toBe(true);
  });

  it('asks nothing of sending where the domain only receives', async () => {
    const checks = await run({ ...good, txt: {} } as never, { sending: false });
    expect(checks.map((check) => check.id)).toEqual(['mx', 'bucket', 'worker']);
  });

  it('does not call the Worker old before a mail has said which it is', async () => {
    const [worker] = (await run(good, { workerVersion: null })).slice(-1);
    expect(worker).toMatchObject({ ok: true, detail: 'Shown by the first mail that arrives' });
  });

  it('counts a name that cannot be looked up as not there yet', async () => {
    const failing: Lookup = {
      mx: async () => Promise.reject(Object.assign(new Error('timeout'), { code: 'ETIMEOUT' })),
      txt: async () => [],
    };
    const [mx] = await run(good, { lookup: failing });
    expect(mx).toMatchObject({ ok: false, detail: expect.stringContaining('DNS') });
  });
});
