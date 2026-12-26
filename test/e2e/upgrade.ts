/**
 * Starts an earlier image with a passkey and mail in it, puts the new one on the same data, and
 * checks that nothing was lost: node test/e2e/upgrade.ts <old image> <new image>
 * Uses its own compose project and removes it, volumes included.
 */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { authenticator } from '../../packages/server/test/auth/authenticator.ts';

const [from, to] = process.argv.slice(2);
if (!from || !to) {
  console.error('usage: node test/e2e/upgrade.ts <old image> <new image>');
  process.exit(2);
}

const root = fileURLToPath(new URL('../..', import.meta.url));
const port = process.env.JODMAI_PORT ?? '3000';
const origin = `http://localhost:${port}`;
const code = randomBytes(12).toString('hex');
const work = mkdtempSync(join(tmpdir(), 'jodmai-upgrade-'));
// Nothing from a `.env` or the shell: this run must never reach a real bucket or account.
const settings = {
  APP_KEY: randomBytes(32).toString('base64'),
  POSTGRES_PASSWORD: randomBytes(16).toString('hex'),
  SETUP_CODE: code,
  APP_URL: origin,
  JODMAI_PORT: port,
};
const env = Object.fromEntries(
  ['PATH', 'HOME', 'DOCKER_HOST', 'DOCKER_CONFIG', 'XDG_RUNTIME_DIR']
    .filter((name) => process.env[name])
    .map((name) => [name, process.env[name]]),
);
const envFile = join(work, 'env');
writeFileSync(
  envFile,
  Object.entries(settings)
    .map(([name, value]) => `${name}=${value}\n`)
    .join(''),
  { mode: 0o600 },
);

let image = from;
function compose(...args: string[]): string {
  const override = join(work, 'image.yaml');
  writeFileSync(override, `services:\n  app:\n    image: ${image}\n`);
  const files = ['-f', join(root, 'compose.yaml'), '-f', override];
  // One more file to lay over them: memory limits for a small machine, say.
  if (process.env.UPGRADE_OVERLAY) files.push('-f', process.env.UPGRADE_OVERLAY);
  return execFileSync(
    'docker',
    ['compose', '-p', 'jodmai-upgrade', '--env-file', envFile, ...files, ...args],
    { cwd: root, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] },
  );
}
const sql = (query: string) =>
  compose('exec', '-T', 'db', 'psql', '-U', 'jodmai', '-d', 'jodmai', '-Atc', query).trim();

let cookie = '';
async function api<T = { challenge: string }>(path: string, body?: object): Promise<T> {
  const response = await fetch(`${origin}/api${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { origin, 'content-type': 'application/json', ...(cookie && { cookie }) },
    body: body ? JSON.stringify(body) : null,
  });
  const set = response.headers.getSetCookie().find((one) => one.startsWith('__Host-session='));
  if (set) cookie = set.split(';')[0] as string;
  if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
  return (response.status === 204 ? null : await response.json()) as T;
}
const health = async () =>
  (await (await fetch(`${origin}/healthz`)).json()) as { version: string; waiting: number };

/** Waits until no mail is waiting to be read, or to be read again by a newer version. */
async function settled(version: number) {
  const behind = `select count(*) from messages where derived = 'waiting' or (derived = 'done' and index_version < ${version})`;
  for (let at = 0; at < 120; at++) {
    if ((await health()).waiting === 0 && sql(behind) === '0') return;
    await sleep(1000);
  }
  throw new Error('mail was still waiting to be read after two minutes');
}

const held = async () => ({
  messages: sql('select count(*) from messages'),
  attachments: sql('select count(*) from attachments'),
  conversations: String((await api<{ items: unknown[] }>('/threads?folder=inbox')).items.length),
  files: compose('exec', '-T', 'app', 'sh', '-c', 'cd /data && find . -type f -exec sha256sum {} +')
    .split('\n')
    .filter(Boolean),
});

try {
  compose('up', '-d', '--wait', '--no-build');
  const key = authenticator(origin);
  const options = await api('/setup/register/options', { code, name: 'Ann' });
  await api('/setup/register/verify', {
    code,
    name: 'Ann',
    response: key.register(options.challenge),
  });
  compose('exec', '-T', 'app', 'jodmai', 'address', 'add', 'me@example.org');
  const corpus = join(root, 'test/corpus');
  try {
    compose(
      'run',
      '--rm',
      '-T',
      '--no-deps',
      '-v',
      `${corpus}:/mail:ro`,
      'app',
      'jodmai',
      'import',
      '/mail',
    );
  } catch {
    // Some of these mails are broken on purpose, and the command says so by failing.
  }
  const prepare = readFileSync(join(root, 'packages/server/src/ingest/prepare.ts'), 'utf8');
  const version = Number(/INDEX_VERSION = (\d+)/.exec(prepare)?.[1]);
  await settled(version);
  const before = await held();
  const old = (await health()).version;
  if (Number(before.messages) < 30) throw new Error(`only ${before.messages} mails to carry over`);

  image = to;
  compose('up', '-d', '--wait', '--no-build');
  await settled(version);
  await api('/me');
  const after = await held();
  cookie = '';
  const again = await api('/auth/passkey/options', {});
  await api('/auth/passkey/verify', { response: key.signIn(again.challenge) });
  await api('/me');

  const lost = before.files.filter((file) => !after.files.includes(file));
  for (const what of ['messages', 'attachments', 'conversations'] as const) {
    if (after[what] !== before[what]) {
      throw new Error(`${what}: ${before[what]} before, ${after[what]} after`);
    }
  }
  if (lost.length > 0) throw new Error(`stored files lost or changed: ${lost.length}`);
  console.log(
    `${old} -> ${(await health()).version}: ${after.messages} mails, ${after.attachments} attachments, ` +
      `${before.files.length} stored files unchanged; the sign-in held and the passkey signs in`,
  );
} finally {
  compose('down', '-v', '--remove-orphans');
  rmSync(work, { recursive: true, force: true });
}
