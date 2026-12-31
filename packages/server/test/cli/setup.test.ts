/** `jodmai setup`: the settings file it writes on the reader's machine, and what it refuses. */
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setup } from '../../src/cli/setup.ts';
import { loadConfig } from '../../src/config.ts';

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'setup-'));
});
afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

/** Made here, so that no token is written down anywhere. */
const token = Buffer.from(
  JSON.stringify({ a: 'account', t: randomUUID(), s: randomBytes(24).toString('base64') }),
).toString('base64');

/** Runs it, typing `typed` when asked. `terminal` stands for a person at a keyboard. */
async function run(args: string[], typed = '', terminal = false) {
  const input = new PassThrough();
  let shown = '';
  const output = new Writable({
    write(chunk, _encoding, done) {
      shown += chunk.toString();
      done();
    },
  });
  if (terminal) Object.assign(input, { isTTY: true, setRawMode: () => input });
  const running = setup(folder, args, { input, output });
  if (terminal) {
    // What is pasted arrives once the question is there.
    await expect.poll(() => shown).toContain('token');
    input.write(`${typed}\r`);
  } else {
    input.end(typed && `${typed}\n`);
  }
  return { code: await running, shown };
}

const written = async () =>
  Object.fromEntries(
    (await readFile(join(folder, '.env'), 'utf8'))
      .split('\n')
      .filter((line) => line && !line.startsWith('#'))
      .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
  );
const there = () =>
  stat(join(folder, '.env')).then(
    () => true,
    () => false,
  );

describe('setup', () => {
  it('writes new secrets for trying it here, readable by the folder’s owner alone', async () => {
    const { code, shown } = await run([]);
    expect(code).toBe(0);
    const env = await written();
    expect(env).toMatchObject({ APP_URL: 'http://localhost:3000', COMPOSE_PROFILES: '' });
    expect(Buffer.from(env.APP_KEY as string, 'base64')).toHaveLength(32);
    expect(env.POSTGRES_PASSWORD).toMatch(/^[0-9a-f]{48}$/);
    expect(env.TRUSTED_PROXY).toBeUndefined();
    const file = await stat(join(folder, '.env'));
    const owner = await stat(folder);
    expect([file.mode & 0o777, file.uid, file.gid]).toEqual([0o600, owner.uid, owner.gid]);
    // The code is said once, and is the one in the file.
    expect(shown.split(env.SETUP_CODE as string)).toHaveLength(2);
    expect(shown).not.toContain(env.APP_KEY as string);
    expect(shown).not.toContain(env.POSTGRES_PASSWORD as string);
    // What it writes is what the server takes.
    expect(() =>
      loadConfig({ ...env, DATABASE_URL: `postgres://jodmai:${env.POSTGRES_PASSWORD}@db/jodmai` }),
    ).not.toThrow();
  });

  it('makes other secrets each time', async () => {
    await run([]);
    const first = await written();
    await rm(join(folder, '.env'));
    await run([]);
    const second = await written();
    for (const name of ['APP_KEY', 'POSTGRES_PASSWORD', 'SETUP_CODE']) {
      expect(second[name], name).not.toBe(first[name]);
    }
  });

  it.each([
    ['a file', async () => writeFile(join(folder, '.env'), 'APP_KEY=mine\n')],
    [
      'a link to a file',
      async () => {
        await writeFile(join(folder, 'elsewhere'), 'APP_KEY=mine\n');
        await symlink('elsewhere', join(folder, '.env'));
      },
    ],
    ['a link to nothing', async () => symlink('nowhere', join(folder, '.env'))],
    ['a folder', async () => mkdir(join(folder, '.env'))],
  ])('leaves %s that is already there as it is, and asks nothing', async (_what, make) => {
    await make();
    const before = await readFile(join(folder, '.env'), 'utf8').catch(() => 'not readable');
    const { code, shown } = await run(['mail.example.com']);
    expect(code).toBe(1);
    expect(await readFile(join(folder, '.env'), 'utf8').catch(() => 'not readable')).toBe(before);
    expect(await stat(join(folder, 'nowhere')).catch(() => 'still nothing')).toBe('still nothing');
    expect(shown).toContain('.env');
    expect(shown).not.toContain('token');
  });

  it.each([
    ['mail.example.com', 'https://mail.example.com'],
    ['https://mail.example.com/', 'https://mail.example.com'],
    ['Mail.Example.COM', 'https://mail.example.com'],
  ])('takes %s as %s, through a tunnel', async (given, url) => {
    expect((await run([given])).code).toBe(0);
    expect(await written()).toMatchObject({ APP_URL: url });
  });

  it('gives the published port to localhost named without one', async () => {
    expect((await run(['localhost'])).code).toBe(0);
    const env = await written();
    expect(env.APP_URL).toBe('http://localhost:3000');
    expect(env.JODMAI_PORT).toBeUndefined();
  });

  it('takes another port on this computer', async () => {
    expect((await run(['localhost:3399'])).code).toBe(0);
    expect(await written()).toMatchObject({
      APP_URL: 'http://localhost:3399',
      JODMAI_PORT: '3399',
      COMPOSE_PROFILES: '',
    });
  });

  it.each([
    ['http://mail.example.com'],
    ['https://mail.example.com/mail'],
    ['https://user@mail.example.com'],
    ['mail.example.com:8443'],
    ['203.0.113.7'],
    ['https://[2001:db8::1]'],
    ['127.0.0.1'],
    ['mail'],
    ['mail example.com'],
    ['mail.example.com\nAPP_KEY=theirs'],
    ['ftp://mail.example.com'],
  ])('refuses %j and writes nothing', async (given) => {
    const { code } = await run([given]);
    expect(code).toBe(2);
    expect(await there()).toBe(false);
  });

  it.each([
    ['--https', '--proxy', 'mail.example.com'],
    ['--https'],
    ['--proxy'],
    ['mail.example.com', 'other.example.com'],
    ['--unknown', 'mail.example.com'],
  ])('refuses %s %s and writes nothing', async (...args) => {
    expect((await run(args.filter(Boolean))).code).toBe(2);
    expect(await there()).toBe(false);
  });

  it.each([
    ['the token', token],
    ['the command for a service', `sudo cloudflared service install ${token}`],
    [
      'the command for Docker',
      `docker run cloudflare/cloudflared:latest tunnel run --token ${token}`,
    ],
  ])('takes %s as pasted', async (_what, pasted) => {
    const { code } = await run(['mail.example.com'], pasted);
    expect(code).toBe(0);
    expect(await written()).toMatchObject({
      COMPOSE_PROFILES: 'tunnel',
      TUNNEL_TOKEN: token,
      TRUSTED_PROXY: '10.231.57.11',
      TRUSTED_PROXY_HEADER: 'CF-Connecting-IP',
    });
  });

  it('shows nothing of what is pasted at a keyboard', async () => {
    const { code, shown } = await run(
      ['mail.example.com'],
      `cloudflared service install ${token}`,
      true,
    );
    expect(code).toBe(0);
    expect(await written()).toMatchObject({ TUNNEL_TOKEN: token });
    expect(shown).not.toContain(token.slice(0, 12));
    expect(shown).not.toContain('service install');
  });

  it.each([
    ['words', 'not a token'],
    ['something that only starts like one', 'eyJub3QiOiJpdCJ9'],
    ['half of one', token.slice(0, 40)],
  ])('writes nothing when what is pasted is %s', async (_what, pasted) => {
    const { code, shown } = await run(['mail.example.com'], pasted);
    expect(code).toBe(1);
    expect(await there()).toBe(false);
    expect(shown).not.toContain(pasted);
  });

  it('keeps the tunnel on when nothing is pasted, so that a missing token cannot look healthy', async () => {
    const { code, shown } = await run(['mail.example.com']);
    expect(code).toBe(0);
    expect(await written()).toMatchObject({
      COMPOSE_PROFILES: 'tunnel',
      TUNNEL_TOKEN: '',
      TRUSTED_PROXY: '10.231.57.11',
      TRUSTED_PROXY_HEADER: 'CF-Connecting-IP',
    });
    expect(shown).toContain('TUNNEL_TOKEN=');
  });

  it('sets its own certificate up with --https, asking nothing', async () => {
    const { code, shown } = await run(['mail.example.com', '--https']);
    expect(code).toBe(0);
    expect(await written()).toMatchObject({
      COMPOSE_PROFILES: 'https',
      TRUSTED_PROXY: '10.231.57.10',
      TRUSTED_PROXY_HEADER: 'CF-Connecting-IP',
    });
    expect(shown).not.toContain('token');
  });

  it('trusts no proxy of the reader’s own by itself', async () => {
    expect((await run(['mail.example.com:8443', '--proxy'])).code).toBe(0);
    const env = await written();
    expect(env).toMatchObject({ APP_URL: 'https://mail.example.com:8443', COMPOSE_PROFILES: '' });
    expect(env.TRUSTED_PROXY).toBeUndefined();
  });
});
