/**
 * `compose.yaml` as a reader uses it: setup, up, backup and restore; what restore refuses; what a
 * restore cut off at each of its stages leaves and how the next run ends it; a full disk; and who
 * the app believes behind its own certificate: node test/e2e/hosting.ts <image>
 * Uses its own folders and compose projects, and removes them, volumes included.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { authenticator } from '../../packages/server/test/auth/authenticator.ts';

const [image = ''] = process.argv.slice(2);
if (!image) {
  console.error('usage: node test/e2e/hosting.ts <image>');
  process.exit(2);
}
const root = fileURLToPath(new URL('../..', import.meta.url));
const port = process.env.JODMAI_PORT ?? '3000';
const origin = `http://localhost:${port}`;
/** An `up` that is meant to fail: an app that exits is restarted for as long as one waits. */
const FAILING_UP = ['up', '-d', '--wait', '--wait-timeout', '40', '--no-build'];
const PARTS = ['SHA256SUMS', 'compose.yaml', 'data.tar', 'env', 'jodmai.dump', 'migration'];
// Nothing from a `.env` or the shell reaches the containers: no real bucket or account.
const env = Object.fromEntries(
  ['PATH', 'HOME', 'DOCKER_HOST', 'DOCKER_CONFIG', 'XDG_RUNTIME_DIR']
    .filter((name) => process.env[name])
    .map((name) => [name, process.env[name]]),
);

// One more file to lay over each project: memory limits for a small machine, say.
if (process.env.HOSTING_OVERLAY) {
  env.COMPOSE_FILE = `compose.yaml:compose.override.yaml:${process.env.HOSTING_OVERLAY}`;
}

function check(holds: unknown, what: string): asserts holds {
  if (!holds) throw new Error(what);
}
const step = (what: string) => console.log(`- ${what}`);

/** A folder with the compose file, as a reader's, under its own compose project. */
function folder(project: string, override = '') {
  const dir = mkdtempSync(join(tmpdir(), `${project}-`));
  cpSync(join(root, 'compose.yaml'), join(dir, 'compose.yaml'));
  writeFileSync(
    join(dir, 'compose.override.yaml'),
    `services:\n  app:\n    image: ${image}\n  setup:\n    image: ${image}\n${override}`,
  );
  const run = (args: string[]) => {
    const done = spawnSync('docker', ['compose', '-p', project, ...args], {
      cwd: dir,
      env,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
    return { status: done.status, out: `${done.stdout}${done.stderr}` };
  };
  const ok = (args: string[]) => {
    const { status, out } = run(args);
    check(status === 0, `docker compose ${args.join(' ')} failed:\n${out}`);
    return out;
  };
  const sql = (query: string, database = 'jodmai') =>
    execFileSync(
      'docker',
      [
        'compose',
        '-p',
        project,
        'exec',
        '-T',
        'db',
        'psql',
        '-U',
        'jodmai',
        '-d',
        database,
        '-Atc',
        query,
      ],
      { cwd: dir, env, encoding: 'utf8' },
    ).trim();
  /** A command in a container of its own on the data volume. */
  const onData = (command: string) =>
    execFileSync(
      'docker',
      [
        'run',
        '--rm',
        '--user',
        '0',
        '--network',
        'none',
        '-v',
        `${project}_data:/data`,
        image,
        'sh',
        '-c',
        command,
      ],
      { env, encoding: 'utf8' },
    ).trim();
  const restore = (...args: string[]) => run(['run', '--rm', '-T', 'restore', ...args]);
  const down = () => {
    run(['--profile', '*', 'down', '--volumes', '--remove-orphans']);
    // What the containers wrote belongs to the folder's owner, so it can be removed.
    rmSync(dir, { recursive: true, force: true });
  };
  return { dir, run, ok, sql, onData, restore, down };
}
type Folder = ReturnType<typeof folder>;

/** Everything a restore replaces: the database, the stored files and the compose file. */
function held(at: Folder) {
  return JSON.stringify({
    rows: at.sql(
      'select (select count(*) from messages), (select count(*) from people), (select count(*) from passkeys), (select max(name) from schema_migrations)',
    ),
    files: at.onData("cd /data && find . -type f ! -path './.*' -exec sha256sum {} + | sort"),
    compose: createHash('sha256')
      .update(readFileSync(join(at.dir, 'compose.yaml')))
      .digest('hex'),
  });
}

/** Nothing of an unfinished or kept restore is left anywhere. */
function clean(at: Folder, what: string) {
  const databases = at.sql("select string_agg(datname, ',') from pg_database", 'postgres');
  check(!/jodmai_(restoring|replaced|undone)/.test(databases), `${what}: databases ${databases}`);
  const data = at.onData('ls -a /data');
  check(!/\.restor|\.replaced|\.undone/.test(data), `${what}: left in /data:\n${data}`);
  const files = readdirSync(at.dir).filter((file) => /compose\.yaml\./.test(file));
  check(files.length === 0, `${what}: left beside compose.yaml: ${files}`);
}

/** A copy of a backup with something done to it, its sums made anew when asked. */
function variant(
  at: Folder,
  of: string,
  name: string,
  change: (dir: string) => void,
  sums = false,
) {
  const dir = join(at.dir, 'backups', name);
  cpSync(join(at.dir, 'backups', of), dir, { recursive: true });
  change(dir);
  if (sums) {
    const lines = PARTS.slice(1).map(
      (part) =>
        `${createHash('sha256')
          .update(readFileSync(join(dir, part)))
          .digest('hex')}  ${part}\n`,
    );
    writeFileSync(join(dir, 'SHA256SUMS'), lines.join(''));
  }
  return name;
}

let cookie = '';
async function api<T = { challenge: string }>(path: string, body?: object): Promise<T> {
  const response = await fetch(`${origin}/api${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { origin, 'content-type': 'application/json', ...(cookie && { cookie }) },
    body: body ? JSON.stringify(body) : null,
  });
  const set = response.headers.getSetCookie().find((one) => one.startsWith('__Host-session='));
  if (set) cookie = set.split(';')[0] as string;
  check(response.ok, `${path}: ${response.status}`);
  return (response.status === 204 ? null : await response.json()) as T;
}

/** Wrong setup codes through the file's own HTTPS proxy, from an address, claiming another. */
function guesses(project: string, from: string): number[] {
  const script = `
    const statuses = [];
    for (let i = 0; i < 12; i++) {
      const response = await fetch('https://jodmai.test/api/setup/register/options', {
        method: 'POST',
        headers: { origin: '${origin}', 'content-type': 'application/json',
          'cf-connecting-ip': '203.0.113.9', 'x-forwarded-for': '203.0.113.9' },
        body: JSON.stringify({ code: 'a-wrong-setup-code', name: 'x' }),
      });
      statuses.push(response.status);
    }
    console.log(JSON.stringify(statuses));`;
  return JSON.parse(
    execFileSync(
      'docker',
      [
        'run',
        '--rm',
        '--network',
        `${project}_front`,
        '--ip',
        from,
        '--add-host',
        'jodmai.test:10.231.57.10',
        '-e',
        'NODE_TLS_REJECT_UNAUTHORIZED=0',
        image as string,
        'node',
        '--input-type=module',
        '-e',
        script,
      ],
      { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    ),
  ) as number[];
}

const PROXY_OVERRIDE = `  https:
    command: [caddy, reverse-proxy, --from, 'https://jodmai.test', --to, 'app:3000', --internal-certs, --header-up, 'CF-Connecting-IP: {http.request.remote.host}']
    ports: !reset []
`;

const main = folder('jodmai-hosting', PROXY_OVERRIDE);
let full: Folder | undefined;
try {
  step('without .env, up stops and says what to run');
  const early = main.run(['up', '-d', '--wait', '--no-build']);
  check(
    early.status !== 0 && early.out.includes('run-setup-first'),
    `up without .env: ${early.out}`,
  );
  check(
    main.ok(['logs', 'run-setup-first']).includes('docker compose run --rm setup'),
    'run-setup-first does not say what to run',
  );
  main.run(['down', '--volumes']);

  step('setup writes .env once, for its owner alone, and keeps no log');
  const wrote = main.ok(['run', '--rm', '-T', 'setup', `localhost:${port}`]);
  const settings = readFileSync(join(main.dir, '.env'), 'utf8');
  const code = /SETUP_CODE=(\w+)/.exec(settings)?.[1] as string;
  check(wrote.includes(code), 'the code is not said');
  const file = statSync(join(main.dir, '.env'));
  check(
    (file.mode & 0o777) === 0o600 && file.uid === process.getuid?.(),
    `.env is ${file.mode.toString(8)} of ${file.uid}`,
  );
  const again = main.run(['run', '--rm', '-T', 'setup', 'other.example.com']);
  check(
    again.status !== 0 && readFileSync(join(main.dir, '.env'), 'utf8') === settings,
    'setup again',
  );
  check(
    !main.ok(['ps', '-a', '--format', '{{.Service}}']).includes('setup\n'),
    'a setup container stayed',
  );
  for (const profile of ['https', 'tunnel']) main.ok(['--profile', profile, 'config', '-q']);

  step('a tunnel without its token, or with one that gets nowhere, does not look started');
  // Nothing leaves this machine: the proxies' network gets no way out, and the token is made up.
  const override = readFileSync(join(main.dir, 'compose.override.yaml'), 'utf8');
  appendFileSync(
    join(main.dir, 'compose.override.yaml'),
    'networks:\n  front:\n    internal: true\n',
  );
  main.ok(['down']);
  const madeUp = { a: '0'.repeat(32), t: randomUUID(), s: randomBytes(32).toString('base64') };
  for (const [what, token] of [
    ['no token', ''],
    ['a token that gets nowhere', Buffer.from(JSON.stringify(madeUp)).toString('base64')],
  ] as const) {
    writeFileSync(
      join(main.dir, '.env'),
      `${settings}COMPOSE_PROFILES=tunnel\nTUNNEL_TOKEN=${token}\nTRUSTED_PROXY=10.231.57.11\nTRUSTED_PROXY_HEADER=CF-Connecting-IP\n`,
    );
    const up = main.run(['up', '-d', '--wait', '--no-build']);
    check(
      up.status !== 0 && /tunnel-1 is unhealthy/.test(up.out),
      `${what}: ${up.status}\n${up.out}`,
    );
    // What CONTRIBUTING tells him to look for.
    const said = main.ok(['logs', 'tunnel']);
    check(token !== '' || /requires the ID or name of the tunnel/.test(said), `${what}:\n${said}`);
  }
  // Connected cannot be had without Cloudflare: the health check itself is asked of a stand-in.
  const { healthcheck, image: connector } = (
    JSON.parse(main.ok(['--profile', 'tunnel', 'config', '--format', 'json'])) as {
      services: { tunnel: { image: string; healthcheck: { test: string[] } } };
    }
  ).services.tunnel;
  const [, command = '', ...args] = healthcheck.test;
  for (const [answer, healthy] of [
    [200, true],
    [503, false],
  ] as const) {
    const stub = 'jodmai-hosting-ready';
    const serve = `require('http').createServer((q,s)=>{s.statusCode=q.url==='/ready'?${answer}:404;s.end('{}')}).listen(2000,'127.0.0.1')`;
    execFileSync('docker', [
      'run',
      '-d',
      '--name',
      stub,
      '--network',
      'none',
      image,
      'node',
      '-e',
      serve,
    ]);
    try {
      execFileSync('sleep', ['1']);
      const asked = spawnSync('docker', [
        'run',
        '--rm',
        '--network',
        `container:${stub}`,
        '--entrypoint',
        command,
        connector,
        ...args,
      ]);
      check((asked.status === 0) === healthy, `the health check says ${asked.status} to ${answer}`);
    } finally {
      execFileSync('docker', ['rm', '-f', stub]);
    }
  }
  main.ok(['down']);
  writeFileSync(join(main.dir, 'compose.override.yaml'), override);
  writeFileSync(join(main.dir, '.env'), settings);
  main.ok(['up', '-d', '--wait', '--no-build']);

  step('behind its own certificate, a forged header counts for nothing');
  appendFileSync(
    join(main.dir, '.env'),
    'COMPOSE_PROFILES=https\nTRUSTED_PROXY=10.231.57.10\nTRUSTED_PROXY_HEADER=CF-Connecting-IP\n',
  );
  main.ok(['up', '-d', '--wait', '--no-build']);
  // The proxy makes its certificate on its first moments.
  execFileSync('sleep', ['3']);
  const first = guesses('jodmai-hosting', '10.231.57.201');
  check(
    first.slice(0, 10).every((status) => status === 403) && first[11] === 429,
    `first: ${first}`,
  );
  const second = guesses('jodmai-hosting', '10.231.57.202');
  check(second[0] === 403, `a second address is counted with the first: ${second}`);
  main.ok(['--profile', 'https', 'rm', '-sf', 'https']);
  writeFileSync(join(main.dir, '.env'), settings);
  main.ok(['up', '-d', '--wait', '--no-build']);

  step('claim it, with the made-up mail the image carries');
  const key = authenticator(origin);
  const options = await api('/setup/register/options', { code, name: 'Ann' });
  await api('/setup/register/verify', {
    code,
    name: 'Ann',
    response: key.register(options.challenge),
  });
  main.ok(['exec', '-T', 'app', 'jodmai', 'address', 'add', 'arin@arin.example']);
  main.ok(['exec', '-T', 'app', 'jodmai', 'import', '/app/demo']);
  // Several things at the top of the data folder, so that a move can be cut off between two.
  main.onData('cd /data && mkdir -p kept && echo one >kept/one && echo two >two');

  step('backup: whole, under its final name, for the folder’s owner alone');
  const said = main.ok(['run', '--rm', '-T', 'backup']);
  const backup = /backups\/([\d_-]+)\./.exec(said)?.[1] as string;
  check(backup, `no backup named: ${said}`);
  check(String(readdirSync(join(main.dir, 'backups'))) === backup, 'something beside the backup');
  check(String(readdirSync(join(main.dir, 'backups', backup)).sort()) === String(PARTS), 'parts');
  const kept = statSync(join(main.dir, 'backups', backup, 'env'));
  check((kept.mode & 0o777) === 0o600 && kept.uid === process.getuid?.(), 'backup owner or mode');
  const saved = held(main);

  step('change everything a restore brings back');
  main.sql('delete from messages');
  main.onData('rm -rf /data/blobs && echo three >/data/three');
  appendFileSync(join(main.dir, 'compose.yaml'), '# changed since\n');
  const changed = held(main);
  check(changed !== saved, 'nothing changed');

  const startAgain = 'start it again with: docker compose up -d --wait';
  const refused = (name: string, args: string[], why: RegExp) => {
    const before = held(main);
    const { status, out } = main.restore(...args);
    check(status !== 0 && why.test(out), `${name}: status ${status}\n${out}`);
    check(out.includes('Nothing was changed'), `${name} does not say nothing was changed:\n${out}`);
    const stopped = !main
      .ok(['ps', '--status', 'running', '--services'])
      .split('\n')
      .includes('app');
    check(out.includes(startAgain) === stopped, `${name}, how to start again:\n${out}`);
    check(held(main) === before, `${name}: something changed`);
    clean(main, name);
    return out;
  };

  step('restore refuses while the app runs');
  refused('running app', [backup], /stop it first/);
  main.ok(['stop', 'app']);

  step('restore refuses what is not a whole, sound backup of this app and key');
  const unnamed = main.restore();
  check(unnamed.status === 2 && unnamed.out.includes(startAgain), `no name given:\n${unnamed.out}`);
  const truncate = (part: string) => (dir: string) => {
    const bytes = readFileSync(join(dir, part));
    writeFileSync(join(dir, part), bytes.subarray(0, bytes.length - 100));
  };
  refused('a cut database', [variant(main, backup, 'cut-db', truncate('jodmai.dump'))], /damaged/);
  refused('a cut tar', [variant(main, backup, 'cut-files', truncate('data.tar'))], /damaged/);
  for (const part of PARTS) {
    const name = variant(main, backup, `without-${part}`, (dir) => rmSync(join(dir, part)));
    refused(`without ${part}`, [name], /not complete/);
  }
  refused(
    'sums that leave a part out',
    [variant(main, backup, 'thin', (dir) => writeFileSync(join(dir, 'SHA256SUMS'), ''))],
    /leaves compose.yaml out/,
  );
  refused('no such backup', ['nothing-here'], /no backup called/);
  refused('a path', ['../..'], /name a folder/);
  symlinkSync(backup, join(main.dir, 'backups', 'a-link'));
  refused('a linked folder', ['a-link'], /no backup called/);
  const newer = variant(
    main,
    backup,
    'newer',
    (dir) => writeFileSync(join(dir, 'migration'), '9999_from_the_future\n'),
    true,
  );
  refused('a newer version', [newer], /newer Jodmai/);
  const otherKey = variant(
    main,
    backup,
    'other-key',
    (dir) => {
      const text = readFileSync(join(dir, 'env'), 'utf8');
      writeFileSync(
        join(dir, 'env'),
        text.replace(/^APP_KEY=.*/m, `APP_KEY=${randomBytes(32).toString('base64')}`),
      );
    },
    true,
  );
  const about = refused('another APP_KEY', [otherKey], /APP_KEY/);
  check(!about.includes(/APP_KEY=(\S+)/.exec(settings)?.[1] as string), 'a key was printed');
  const linked = variant(
    main,
    backup,
    'linked',
    (dir) => {
      const stage = mkdtempSync(join(tmpdir(), 'link-'));
      symlinkSync('/here', join(stage, 'blobs'));
      execFileSync('tar', ['-C', stage, '-cf', join(dir, 'data.tar'), '.']);
      rmSync(stage, { recursive: true });
    },
    true,
  );
  refused('a tar with a link', [linked], /hold links/);
  main.onData('ln -s /here /data/.replaced');
  const link = main.restore(backup);
  check(link.status !== 0 && /is a link/.test(link.out), `a link in /data: ${link.out}`);
  main.onData('rm /data/.replaced');
  check(held(main) === changed, 'a link in /data: something changed');

  step('restore brings the database, the files and compose.yaml back');
  main.ok(['run', '--rm', '-T', 'restore', `backups/${backup}/`]);
  check(held(main) === saved, `restored differs:\n${held(main)}\n${saved}`);
  check(existsSync(join(main.dir, 'compose.yaml.replaced')), 'compose.yaml.replaced');
  const twice = main.restore(backup);
  check(twice.status !== 0 && /still kept/.test(twice.out), `restored twice: ${twice.out}`);
  const soon = main.restore('--forget');
  check(soon.status !== 0 && /kept/.test(soon.out), `forgot with the app stopped: ${soon.out}`);
  main.ok(['up', '-d', '--wait', '--no-build']);
  await api('/me');
  main.ok(['run', '--rm', '-T', 'restore', '--forget']);
  clean(main, 'after --forget');
  main.ok(['stop', 'app']);
  check(held(main) === saved, 'after --forget');

  // Back to the changed state, for the restores that follow.
  const later = /backups\/([\d_-]+)\./.exec(
    main.ok(['run', '--rm', '-T', 'backup']),
  )?.[1] as string;
  const change = () => {
    main.sql('delete from messages');
    main.onData('rm -rf /data/blobs && echo three >/data/three');
    appendFileSync(join(main.dir, 'compose.yaml'), '# changed since\n');
    return held(main);
  };
  let before = change();

  step('--undo goes back to what was replaced');
  main.ok(['run', '--rm', '-T', 'restore', later]);
  main.ok(['run', '--rm', '-T', 'restore', '--undo']);
  check(held(main) === before, 'undo');
  clean(main, 'after --undo');

  /** Restores with the script killed where it says `checkpoint <stage>`, the nth time. */
  const script = (() => {
    const config = JSON.parse(main.ok(['--profile', 'tools', 'config', '--format', 'json'])) as {
      services: { restore: { entrypoint: string[] } };
    };
    return (config.services.restore.entrypoint[2] as string).replaceAll('$$', '$');
  })();
  /** The restore with `hook` run first: what it defines as `checkpoint` is called at each stage. */
  const hooked = (hook: string, ...args: string[]) =>
    main.run([
      'run',
      '--rm',
      '-T',
      '-e',
      `SCRIPT=${hook}\n${script}`,
      '--entrypoint',
      'bash',
      'restore',
      // The outer shell waits, so that the script is not the container's first process, which
      // no signal from inside can kill.
      '-c',
      'bash -c "$SCRIPT" restore "$@"; exit $?',
      'outer',
      ...args,
    ]);
  const cutOff = (stage: string, nth: number, ...args: string[]) => {
    const kill = `seen=0; checkpoint() { [ "$1" != ${stage} ] || { seen=$((seen+1)); [ $seen -lt ${nth} ] || kill -KILL $$; }; }`;
    const { status, out } = hooked(kill, ...args);
    check(status === 137, `${stage} ${nth} was not cut off (status ${status}):\n${out}`);
  };

  for (const stage of ['db-created', 'db-loaded', 'data-unpacked']) {
    step(`cut off at ${stage}: what runs is untouched, and the next run starts over`);
    cutOff(stage, 1, later);
    check(held(main) === before, `${stage}: changed`);
    const out = main.ok(['run', '--rm', '-T', 'restore', later]);
    check(out.includes('cleared away') && held(main) === saved, `${stage}: not restored:\n${out}`);
    main.ok(['run', '--rm', '-T', 'restore', '--undo']);
    check(held(main) === before, `${stage}: undo`);
  }

  step('the app answering at the end of the load: nothing is swapped');
  const started = hooked(
    `checkpoint() { [ "$1" != data-unpacked ] || health() { echo 'HTTP/1.1 200 OK'; }; }`,
    later,
  );
  check(
    started.status !== 0 &&
      /started meanwhile/.test(started.out) &&
      /nothing was changed/.test(started.out),
    `app started: ${started.status}\n${started.out}`,
  );
  check(held(main) === before, 'app started: changed');
  clean(main, 'app started');

  // A database that stops answering is not one that is not there: nothing may be skipped for it.
  for (const [stage, args, done] of [
    ['db-aside', [later], saved],
    ['undo-db-aside', ['--undo'], before],
  ] as const) {
    step(`the database not answering after ${stage}: it stops, and the next run finishes`);
    if (args[0] === '--undo') main.ok(['run', '--rm', '-T', 'restore', later]);
    const stopped = hooked(
      `checkpoint() { [ "$1" != ${stage} ] || psql() { return 2; }; }`,
      ...args,
    );
    check(
      stopped.status !== 0 &&
        /does not answer/.test(stopped.out) &&
        !/Restored from|Back as it was/.test(stopped.out),
      `${stage}: ${stopped.status}\n${stopped.out}`,
    );
    main.ok(['run', '--rm', '-T', 'restore', '--resume']);
    check(held(main) === done, `${stage}: not finished:\n${held(main)}\n${done}`);
    if (args[0] !== '--undo') main.ok(['run', '--rm', '-T', 'restore', '--undo']);
    clean(main, stage);
  }

  const swaps: [string, number][] = [
    ['swapping', 1],
    ['db-aside', 1],
    ['db-in', 1],
    ['moving', 1],
    ['data-out', 1],
    ['moving', 5],
    ['data-in', 1],
    ['compose', 1],
  ];
  for (const [stage, nth] of swaps) {
    step(`cut off in the swap at ${stage} ${nth}: the next run finishes it`);
    cutOff(stage, nth, later);
    if (stage === 'db-in') {
      const up = main.run(FAILING_UP);
      check(
        up.status !== 0 && main.ok(['logs', 'app']).includes('restore --resume'),
        'the app started half restored',
      );
      main.ok(['stop', 'app']);
    }
    // Asked for another backup meanwhile, it finishes and says the other was not restored.
    const out =
      stage === 'data-out'
        ? main.restore(backup)
        : main.restore(...(stage === 'compose' ? [later] : ['--resume']));
    check(
      stage === 'data-out'
        ? out.status !== 0 && /was not restored/.test(out.out)
        : out.status === 0,
      `${stage}: ${out.status}\n${out.out}`,
    );
    check(held(main) === saved, `${stage}: not finished:\n${held(main)}\n${saved}`);
    main.ok(['run', '--rm', '-T', 'restore', '--undo']);
    check(held(main) === before, `${stage}: undo`);
    clean(main, stage);
  }

  const undos: [string, number][] = [
    ['undo-db-aside', 1],
    ['undo-db-in', 1],
    ['moving', 1],
    ['undo-data-out', 1],
    ['moving', 5],
    ['undo-data-in', 1],
    ['undo-compose', 1],
  ];
  for (const [stage, nth] of undos) {
    step(`cut off undoing at ${stage} ${nth}: the next run finishes it`);
    main.ok(['run', '--rm', '-T', 'restore', later]);
    cutOff(stage, nth, '--undo');
    main.ok(['run', '--rm', '-T', 'restore', '--resume']);
    check(held(main) === before, `${stage}: not undone`);
    clean(main, stage);
  }

  step('with --other-key, another APP_KEY is taken as asked');
  main.ok(['run', '--rm', '-T', 'restore', otherKey, '--other-key']);
  check(held(main) === saved, 'other key');
  main.ok(['run', '--rm', '-T', 'restore', '--undo']);

  step('a made-up newer migration stops the app, and restore brings it up');
  main.sql("insert into schema_migrations (name) values ('9999_from_the_future')");
  const stopped = main.run(FAILING_UP);
  check(stopped.status !== 0, 'an app older than its database started');
  main.ok(['stop', 'app']);
  main.ok(['run', '--rm', '-T', 'restore', later]);
  main.ok(['up', '-d', '--wait', '--no-build']);
  main.ok(['run', '--rm', '-T', 'restore', '--forget']);
  main.ok(['stop', 'app']);
  before = change();

  // A disk that fills: the data folder, then the database, on a volume of their own size. The
  // first project makes way, since one machine holds one of the file's proxy networks.
  const seed = mkdtempSync(join(tmpdir(), 'jodmai-seed-'));
  cpSync(join(main.dir, '.env'), join(seed, '.env'));
  cpSync(join(main.dir, 'backups'), join(seed, 'backups'), { recursive: true });
  main.down();
  const small = (volume: string, size: string) => `  ${volume}:
    driver_opts: { type: tmpfs, device: tmpfs, o: 'size=${size}' }
`;
  for (const [what, volume, path, size] of [
    ['the data folder', 'data', '/data', '64m'],
    ['the database', 'db', '/var/lib/postgresql', '400m'],
  ] as const) {
    step(`a full disk under ${what}: nothing is changed`);
    full = folder(
      'jodmai-hosting-full',
      `  holder:
    image: postgres:18
    entrypoint: [sleep, infinity]
    volumes: ['${volume}:${path}']
volumes:
${small(volume, size)}`,
    );
    cpSync(join(seed, '.env'), join(full.dir, '.env'));
    cpSync(join(seed, 'backups'), join(full.dir, 'backups'), { recursive: true });
    full.ok(['up', '-d', '--wait', '--no-build', 'holder', 'db']);
    full.ok(['up', '-d', '--wait', '--no-build']);
    full.ok(['stop', 'app']);
    // All but a little: less than what the restore has to write there.
    full.ok([
      'exec',
      '-T',
      'holder',
      'sh',
      '-c',
      `free=$(df -Pk ${path} | awk 'END { print $4 }'); dd if=/dev/zero of=${path}/filler bs=1024 count=$((free - ${volume === 'data' ? 12 : 4096})) status=none`,
    ]);
    const out = full.restore(backup);
    check(
      out.status !== 0 && /[Nn]othing was changed/.test(out.out) && out.out.includes(startAgain),
      `full ${what}: ${out.status}\n${out.out}`,
    );
    // Room again: the database is as it was, and the next run clears what was left and works.
    full.ok(['exec', '-T', 'holder', 'rm', `${path}/filler`]);
    full.ok(['up', '-d', '--wait', '--no-build', 'db']);
    check(full.sql('select count(*) from messages') === '0', `full ${what}: the database changed`);
    full.ok(['run', '--rm', '-T', 'restore', backup]);
    check(full.sql('select count(*) from messages') !== '0', `full ${what}: not restored after`);
    full.ok(['run', '--rm', '-T', 'restore', '--undo']);
    clean(full, `full ${what}`);
    full.down();
    full = undefined;
  }
  rmSync(seed, { recursive: true, force: true });
  console.log('setup, backup, restore, its refusals and cut-offs, and the proxy header: all held');
} finally {
  full?.down();
  main.down();
}
