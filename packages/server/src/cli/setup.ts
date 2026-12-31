/**
 * `jodmai setup`: writes `.env` in the folder of `compose.yaml`, once, with new secrets. It runs
 * before there are any settings, in a container of its own with no network.
 */
import { randomBytes } from 'node:crypto';
import { lstat, open, rm, stat } from 'node:fs/promises';
import { isIP } from 'node:net';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { parseArgs } from 'node:util';

/** Where the two proxies of `compose.yaml` connect from, and the header they set. */
const PROXY = { tunnel: '10.231.57.11', https: '10.231.57.10' } as const;
const HEADER = 'CF-Connecting-IP';
const USAGE = `usage:
  docker compose run --rm setup                             to try it on this computer
  docker compose run --rm setup <address>                   through a Cloudflare Tunnel
  docker compose run --rm setup <address> --https           with its own certificate
  docker compose run --rm setup <address> --proxy           behind your own proxy`;

type Io = {
  input: NodeJS.ReadableStream & { isTTY?: boolean };
  output: NodeJS.WritableStream;
};
type Way = 'local' | 'tunnel' | 'https' | 'proxy';
type Address = { url: string; port?: string };

/** The address a reader gave, as the app takes it, or why it cannot be. */
function address(given: string, way: Way | undefined): Address | string {
  // Nothing that could write a second line into the file.
  if (/[\s\p{Cc}]/u.test(given)) return 'The address has a space or a line break in it.';
  const local = /^(https?:\/\/)?localhost(:\d+)?\/?$/i.test(given);
  const url = URL.parse(given.includes('://') ? given : `${local ? 'http' : 'https'}://${given}`);
  if (!url || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    return 'Give the address as a name alone, such as mail.example.com.';
  }
  if (local) {
    if (way) return 'On this computer no proxy is needed: leave --https and --proxy out.';
    // Without a port: the one compose.yaml publishes, or the address leads nowhere.
    return { url: `http://localhost:${url.port || '3000'}`, ...(url.port && { port: url.port }) };
  }
  if (url.protocol !== 'https:') return 'Only localhost may use http: the address needs https.';
  if (isIP(url.hostname.replace(/^\[|\]$/g, '')) || !url.hostname.includes('.')) {
    return 'A passkey needs a name, such as mail.example.com, not a number or a single word.';
  }
  if (url.port && way !== 'proxy') return 'A port in the address works only with --proxy.';
  return { url: url.origin };
}

/** What a tunnel's token holds, whether it was pasted alone or in the command that uses it. */
function tunnelToken(pasted: string): string | null {
  for (const [candidate] of pasted.matchAll(/eyJ[A-Za-z0-9+/_-]+={0,2}/g)) {
    try {
      const held = JSON.parse(Buffer.from(candidate, 'base64').toString()) as Record<
        string,
        unknown
      >;
      if (['a', 't', 's'].every((name) => typeof held[name] === 'string')) return candidate;
    } catch {
      // Not this one.
    }
  }
  return null;
}

/** One line, typed or piped, of which nothing is shown. */
function secretLine({ input, output }: Io, question: string): Promise<string> {
  output.write(question);
  const silent = new Writable({ write: (_chunk, _encoding, done) => done() });
  const lines = createInterface({ input, output: silent, terminal: Boolean(input.isTTY) });
  return new Promise((resolve) => {
    let line = '';
    lines.once('line', (typed) => {
      line = typed;
      lines.close();
    });
    lines.once('close', () => {
      output.write('\n');
      resolve(line.trim());
    });
    // Ctrl-C at the question: nothing has been written yet.
    lines.once('SIGINT', () => process.exit(130));
  });
}

const secrets = () => ({
  APP_KEY: randomBytes(32).toString('base64'),
  POSTGRES_PASSWORD: randomBytes(24).toString('hex'),
  SETUP_CODE: randomBytes(6).toString('hex'),
});

function envFile(at: Address, way: Way, token: string, made: ReturnType<typeof secrets>): string {
  // A tunnel with no token yet would only restart for ever: it stays off.
  const inFront = way === 'https' ? 'https' : token ? 'tunnel' : null;
  return [
    '# Written by `docker compose run --rm setup`. Keep it private, and keep a copy:',
    '# without APP_KEY what Jodmai stores sealed cannot be read.',
    `APP_KEY=${made.APP_KEY}`,
    `POSTGRES_PASSWORD=${made.POSTGRES_PASSWORD}`,
    '# The code that claims the new server.',
    `SETUP_CODE=${made.SETUP_CODE}`,
    '',
    '# The address you open.',
    `APP_URL=${at.url}`,
    ...(at.port ? ['# The port on this computer.', `JODMAI_PORT=${at.port}`] : []),
    '',
    '# `tunnel`, `https`, or empty: what of compose.yaml stands in front of the app.',
    `COMPOSE_PROFILES=${inFront ?? ''}`,
    ...(way === 'tunnel' ? [`TUNNEL_TOKEN=${token}`] : []),
    ...(inFront
      ? [
          '# Who the app believes about where a visitor comes from.',
          `TRUSTED_PROXY=${PROXY[inFront]}`,
          `TRUSTED_PROXY_HEADER=${HEADER}`,
        ]
      : []),
    '',
  ].join('\n');
}

/** New, readable by the folder's owner alone; never over anything, a link included. */
async function create(path: string, content: string, owner: { uid: number; gid: number }) {
  const file = await open(path, 'wx', 0o600);
  try {
    // The mode first: once it is the owner's file, this container may not change it any more.
    await file.chmod(0o600);
    await file.chown(owner.uid, owner.gid);
    await file.writeFile(content);
    await file.sync();
  } catch (error) {
    await rm(path, { force: true });
    throw error;
  } finally {
    await file.close();
  }
}

/** Why nothing may be written over what stands at `.env`. */
async function already(path: string): Promise<string | null> {
  const found = await lstat(path).catch(() => null);
  if (!found) return null;
  if (found.isDirectory()) {
    return '.env is a folder here (Docker makes one for a file that is missing). Remove it and run this again.';
  }
  if (found.isSymbolicLink()) return '.env is a link here and was left as it is.';
  return `.env is already there and was left as it is.
To start over, losing everything Jodmai holds: docker compose down --volumes && rm .env`;
}

export async function setup(folder: string, args: string[], io: Io): Promise<number> {
  const say = (line: string) => void io.output.write(`${line}\n`);
  const refuse = (why: string) => {
    say(why);
    say(USAGE);
    return 2;
  };
  let given: { positionals: string[]; values: { https?: boolean; proxy?: boolean } };
  try {
    given = parseArgs({
      args,
      allowPositionals: true,
      options: { https: { type: 'boolean' }, proxy: { type: 'boolean' } },
    });
  } catch (error) {
    return refuse((error as Error).message);
  }
  const { positionals, values } = given;
  if (positionals.length > 1) return refuse('Give one address.');
  if (values.https && values.proxy) return refuse('Choose --https or --proxy, not both.');
  const asked = values.https ? 'https' : values.proxy ? 'proxy' : undefined;
  const [typed] = positionals;
  if (asked && !typed) return refuse('Give your address too.');
  const at = typed ? address(typed, asked) : { url: 'http://localhost:3000' };
  if (typeof at === 'string') return refuse(at);
  const way: Way = at.url.startsWith('http:') ? 'local' : (asked ?? 'tunnel');

  const folderIs = await stat(folder).catch(() => null);
  if (!folderIs?.isDirectory()) {
    say('Run this as `docker compose run --rm setup`, beside compose.yaml.');
    return 1;
  }
  const path = join(folder, '.env');
  const there = await already(path);
  if (there) {
    say(there);
    return 1;
  }

  let token = '';
  if (way === 'tunnel') {
    const pasted = await secretLine(
      io,
      'Paste the tunnel token, or the whole command Cloudflare shows (nothing appears; Enter to do it later): ',
    );
    if (pasted) {
      const found = tunnelToken(pasted);
      if (!found) {
        say('That holds no tunnel token. Nothing was written: copy the command again and rerun.');
        return 1;
      }
      token = found;
    }
  }

  const made = secrets();
  try {
    await create(path, envFile(at, way, token, made), folderIs);
  } catch (error) {
    say(`.env could not be written: ${(error as NodeJS.ErrnoException).code ?? 'unknown error'}`);
    return 1;
  }
  say('Wrote .env in this folder.');
  say(`Your setup code: ${made.SETUP_CODE}`);
  if (way === 'tunnel' && !token) {
    say(`The tunnel is off. When you have its token, set in .env:
  COMPOSE_PROFILES=tunnel
  TUNNEL_TOKEN=<the token>
  TRUSTED_PROXY=${PROXY.tunnel}
  TRUSTED_PROXY_HEADER=${HEADER}`);
  }
  if (way === 'proxy') {
    say('Point your proxy at this computer’s port 3000. See "Other ways in" for TRUSTED_PROXY.');
  }
  say(`Next: docker compose up -d --wait, then open ${at.url}`);
  return 0;
}
