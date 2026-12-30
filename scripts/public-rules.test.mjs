import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadPatterns } from './private-strings.mjs';
import { checkText, checkTree, tooOld } from './public-rules.mjs';

// Every string that must be refused is assembled here at run time, so that this
// file passes the checks it tests.
const at = '@';
const personalAddress = `someone${at}${['real-domain', 'tld'].join('.')}`;
const unlistedUrl = `https://${['unlisted-host', 'dev'].join('.')}/page`;
const privateWord = ['zebra', 'internal'].join('-');
const fakeKey = [
  `-----BEGIN ${'RSA'} PRIVATE KEY-----`,
  ...Array.from({ length: 6 }, () => randomBytes(48).toString('base64')),
  `-----END ${'RSA'} PRIVATE KEY-----`,
  '',
].join('\n');

// Assembled like the strings above.
const documentName = ['PLAN', 'md'].join('.');

const rules = (findings) => findings.map((f) => f.rule);
const thaiToneFirst = 'ก\u0E48\u0E38';
const thaiVowelFirst = 'ก\u0E38\u0E48';

describe('checkTree', () => {
  it('refuses documents, design files and unknown places', () => {
    const paths = [
      'docs/x.md',
      'notes.txt',
      `packages/a/${documentName}`,
      `packages/core/${documentName}`,
      'packages/core/src/notes/a.ts',
      'packages/core/design/a.ts',
      'packages/core/src/picture.png',
      'packages/web/src/screen.svg',
      'scripts/other.txt',
      'extra.yml',
      '.github/notes.yml',
      'docs/a.ts',
      'CHANGELOG.md',
      '.github/images/notes.md',
      '.github/images/screen.png',
      '.github/images/old/screen.webp',
    ];
    assert.deepEqual(
      checkTree(paths).map((f) => [f.path, f.rule]),
      paths.map((p) => [p, 'file']),
    );
  });

  it('passes the repository layout', () => {
    const paths = [
      'README.md',
      'LICENSE',
      '.gitignore',
      '.gitattributes',
      '.gitleaks.toml',
      'package.json',
      'pnpm-lock.yaml',
      'tsconfig.json',
      'vitest.config.ts',
      '.githooks/pre-push',
      '.github/workflows/ci.yml',
      'scripts/public-rules.mjs',
      'scripts/allowed-hosts.txt',
      'scripts/new-env.sh',
      'packages/core/src/mime.ts',
      'packages/server/package.json',
      'packages/web/index.html',
      'packages/web/src/views/SignIn.tsx',
      'packages/web/public/icons/app.png',
      'CONTRIBUTING.md',
      '.github/images/logo.svg',
      '.github/images/screen.webp',
      'test/corpus/a.eml',
      'test/corpus/expected.json',
      'test/corpus/large.ts',
      'test/e2e/read.spec.ts',
    ];
    assert.deepEqual(checkTree(paths), []);
  });
});

describe('checkText', () => {
  const none = [];

  it('refuses an address outside the reserved domains, with its line', () => {
    const found = checkText('a.ts', `one\nmail ${personalAddress} now`, none);
    assert.deepEqual(found, [{ path: 'a.ts', line: 2, rule: 'email' }]);
  });

  it('passes reserved and no-reply addresses, versions and package names', () => {
    const text = [
      'a@example.com b@sub.example.org c@host.test d@x.invalid e@mail.example',
      '82561297+LoneExile@users.noreply.github.com noreply@github.com',
      'pnpm@12.30.1 @types/node@26.6.12 postgres:18@sha256:abc',
      'uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1',
      'to Thai text: a@example.comครับ',
    ].join('\n');
    assert.deepEqual(checkText('a.ts', text, none), []);
  });

  it('refuses a URL whose host is not reserved or listed', () => {
    assert.deepEqual(rules(checkText('a.ts', `see ${unlistedUrl}`, none)), ['host']);
    const withUser = unlistedUrl.replace('//', '//user:pw@');
    // The user part also reads as an address; the host behind it is still seen.
    assert.ok(rules(checkText('a.ts', withUser, none)).includes('host'));
  });

  it('passes reserved, listed, private-range and computed hosts', () => {
    const text = [
      'https://example.com/a http://localhost:8080 http://127.0.0.1:3000/x',
      'ws://app.test/live http://10.1.2.3 http://192.168.0.1 http://[::1]:80',
      'https://github.com/owner/repo https://www.example.net.',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the literal text is the case
      'https://${host}/x http://localhost:${port}',
    ].join('\n');
    assert.deepEqual(checkText('a.ts', text, none), []);
  });

  it('refuses a path into a home directory, but not those of images and runners', () => {
    const under = (root, name) => ['', root, name, 'code/x.ts'].join('/');
    for (const path of [
      under('home', 'somebody'),
      under('Users', 'Somebody'),
      'C:\\Users\\Ann\\x',
    ]) {
      assert.deepEqual(rules(checkText('a.ts', `see ${path}`, none)), ['path'], path);
    }
    const fine = `${under('home', 'node')} ${under('home', 'runner')} /home/\${name} /homepage`;
    assert.deepEqual(checkText('a.ts', fine, none), []);
  });

  it('refuses a private string, ignoring case, and says which pattern', () => {
    const patterns = loadPatterns('# comment\n\nzebra[- ]internal\n');
    const found = checkText('a.ts', `x\ny ZEBRA ${'Internal'} z`, patterns);
    assert.deepEqual(found, [{ path: 'a.ts', line: 2, rule: 'private', pattern: 3 }]);
  });

  it('does not look for addresses or hosts in the lockfile, but does for private strings', () => {
    const patterns = loadPatterns('zebra[- ]internal');
    const text = `${personalAddress} ${unlistedUrl} ${privateWord}`;
    assert.deepEqual(rules(checkText('pnpm-lock.yaml', text, patterns)), ['private']);
  });

  it('sees through look-alike spellings of a private string', () => {
    const patterns = loadPatterns(`zebra[- ]internal\n${thaiVowelFirst}\nทำงาน`);
    for (const line of [
      `zeb\u200bra-intern\u00adal`,
      `ｚｅｂｒａ－ｉｎｔｅｒｎａｌ`,
      `zebra\u00a0internal`,
      thaiToneFirst,
      'ทำงาน'.normalize('NFKC'),
      'ทำงาน',
    ]) {
      assert.deepEqual(rules(checkText('a.ts', line, patterns)), ['private'], JSON.stringify(line));
    }
  });

  it('passes the SVG namespace and names of pictures with a scale', () => {
    const text = '<svg xmlns="http://www.w3.org/2000/svg"><image href="logo@2x.png"/></svg>';
    assert.deepEqual(checkText('a.svg', text, []), []);
  });

  it('reads a very long line in a moment', () => {
    const started = performance.now();
    checkText('a.ts', `${'a'.repeat(200_000)} x@${'a.'.repeat(40_000)}`, []);
    assert.ok(performance.now() - started < 1000);
  });

  it('refuses a pattern with a trailing comment, which would never match', () => {
    assert.throws(() => loadPatterns('ok\nzebra # the animal'), /line 2/);
  });

  it('knows which Node versions are too old to be trusted', () => {
    for (const old of ['18.20.0', '20.20.2', '24.1.0', '26.12.1']) assert.ok(tooOld(old), old);
    for (const fine of ['26.13.0', '26.15.1', '28.0.0']) assert.ok(!tooOld(fine), fine);
  });

  it('names the line of an invalid pattern without repeating it', () => {
    assert.throws(
      () => loadPatterns('ok\n(broken-secret'),
      (error) => error.message.includes('line 2') && !error.message.includes('broken-secret'),
    );
  });
});

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const me = '1+tester@users.noreply.github.com';

function cleanEnv(extra = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('GIT_') || ['BRANCH_NAME', 'PR_TITLE', 'PR_BODY'].includes(key)) {
      delete env[key];
    }
  }
  return { ...env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', ...extra };
}

/** A throwaway repository that uses the real hooks and an invented pattern list. */
function scratchRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'public-rules-'));
  const repo = join(dir, 'repo');
  const patterns = join(dir, 'patterns.txt');
  mkdirSync(repo);
  writeFileSync(patterns, '# invented for this test\n\nzebra[- ]internal\n');
  const copied = [
    'scripts/public-rules.mjs',
    'scripts/allowed-hosts.txt',
    'scripts/private-strings.mjs',
    '.githooks/pre-commit',
    '.githooks/commit-msg',
    '.githooks/pre-push',
    '.gitleaks.toml',
  ];
  for (const file of copied) cpSync(join(root, file), join(repo, file), { recursive: true });
  for (const hook of copied.filter((f) => f.startsWith('.githooks/')))
    chmodSync(join(repo, hook), 0o755);

  const run = (command, args, env) => {
    const result = spawnSync(command, args, { cwd: repo, env: cleanEnv(env), encoding: 'utf8' });
    return { status: result.status, out: `${result.stdout}${result.stderr}` };
  };
  const git = (...args) => {
    const result = run('git', args);
    assert.equal(result.status, 0, `git ${args.join(' ')}\n${result.out}`);
    return result.out.trim();
  };
  git('init', '-q', '-b', 'main');
  git('config', 'core.hooksPath', '.githooks');
  git('config', 'jodmai.privatePatterns', patterns);
  git('config', 'user.name', 'Tester');
  git('config', 'user.email', me);
  git('config', 'commit.gpgsign', 'false');
  git('add', '.');
  git('commit', '-q', '-m', 'chore: start');
  const start = git('rev-parse', 'HEAD');

  const write = (path, content) => {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), content);
    return path;
  };
  const stage = (path, content) => {
    write(path, content);
    git('add', '-f', '--', path);
  };
  const reset = () => {
    git('checkout', '-q', '-f', 'main');
    git('reset', '-q', '--hard', start);
    git('clean', '-q', '-fdx');
    git('config', 'jodmai.privatePatterns', patterns);
  };
  return { dir, repo, patterns, start, run, git, write, stage, reset };
}

describe('a fresh checkout', () => {
  const prepare = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts.prepare;
  const install = (cwd) => spawnSync('sh', ['-c', prepare], { cwd, env: cleanEnv() });

  it('gets the hooks when its dependencies are installed', () => {
    const dir = mkdtempSync(join(tmpdir(), 'prepare-'));
    spawnSync('git', ['init', '-q'], { cwd: dir, env: cleanEnv() });
    assert.equal(install(dir).status, 0);
    const path = spawnSync('git', ['config', 'core.hooksPath'], {
      cwd: dir,
      env: cleanEnv(),
      encoding: 'utf8',
    });
    assert.equal(path.stdout.trim(), '.githooks');
    rmSync(dir, { recursive: true, force: true });
  });

  it('installs outside a git checkout too', () => {
    const dir = mkdtempSync(join(tmpdir(), 'prepare-'));
    assert.equal(install(dir).status, 0);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('the hooks refuse a commit that breaks a rule', () => {
  let r;
  before(() => {
    r = scratchRepo();
  });
  after(() => rmSync(r.dir, { recursive: true, force: true }));
  afterEach(() => r.reset());

  const refused = (result, expected) => {
    assert.notEqual(result.status, 0, result.out);
    assert.match(result.out, expected);
    assert.equal(r.git('rev-parse', 'HEAD'), r.start, 'no commit may exist');
    assert.ok(!result.out.toLowerCase().includes(privateWord), 'output repeats a private string');
  };
  const commit = (message = 'feat: change', args = [], env = {}) =>
    r.run('git', ['commit', '-m', message, ...args], env);

  it('passes a clean commit', () => {
    r.stage('packages/core/src/a.ts', 'export const a = 1;\n');
    const result = commit();
    assert.equal(result.status, 0, result.out);
  });

  it('a file outside the layout', () => {
    r.stage('docs/x.md', '# x\n');
    refused(commit(), /docs\/x\.md:0 file/);
  });

  it('an e-mail address', () => {
    r.stage('packages/core/src/a.ts', `export const a = '${personalAddress}';\n`);
    refused(commit(), /a\.ts:1 email/);
  });

  it('a URL host', () => {
    r.stage('packages/core/src/a.ts', `// ${unlistedUrl}\n`);
    refused(commit(), /a\.ts:1 host/);
  });

  it('a private string, without printing it', () => {
    r.stage('packages/core/src/a.ts', `\n// ${privateWord}\n`);
    refused(commit(), /a\.ts:2 private \(pattern 3\)/);
  });

  it('what is staged, even when the working file is clean again', () => {
    r.stage('packages/core/src/a.ts', `// ${privateWord}\n`);
    r.write('packages/core/src/a.ts', 'export const a = 1;\n');
    refused(commit(), /private/);
  });

  it('a private string in a file name, without printing the name', () => {
    r.stage(`packages/core/src/${privateWord}.ts`, 'export const a = 1;\n');
    refused(commit(), /private/);
  });

  it('binary content where text belongs, which would hide from the other rules', () => {
    r.stage('packages/core/src/a.ts', Buffer.from(`// ${privateWord}\n`, 'utf16le'));
    refused(commit(), /a\.ts:0 file/);
  });

  it('but passes an icon', () => {
    r.stage('packages/web/public/icons/app.png', Buffer.from([0x89, 0x50, 0, 0, 1, 2]));
    const result = commit();
    assert.equal(result.status, 0, result.out);
  });

  it('a symbolic link', () => {
    mkdirSync(join(r.repo, 'packages/core/src'), { recursive: true });
    symlinkSync('/etc/hostname', join(r.repo, 'packages/core/src/link.ts'));
    r.git('add', 'packages/core/src/link.ts');
    refused(commit(), /link\.ts:0 file/);
  });

  it('a secret', () => {
    r.stage('packages/core/src/key.ts', `export const key = \`${fakeKey}\`;\n`);
    refused(commit(), /leaks found/);
  });

  it('a secret that an attribute would keep out of the diff', () => {
    r.stage('.gitattributes', 'packages/** -diff\n');
    r.stage('packages/core/src/key.ts', `export const key = \`${fakeKey}\`;\n`);
    refused(commit(), /leaks found/);
  });

  it('an author without a no-reply address', () => {
    r.stage('packages/core/src/a.ts', 'export const a = 1;\n');
    refused(commit('feat: change', ['--author', 'Someone <someone@example.com>']), /author/);
  });

  it('a committer without a no-reply address', () => {
    r.stage('packages/core/src/a.ts', 'export const a = 1;\n');
    refused(commit('feat: change', [], { GIT_COMMITTER_EMAIL: 'someone@example.com' }), /author/);
  });

  it('a private author name', () => {
    r.stage('packages/core/src/a.ts', 'export const a = 1;\n');
    refused(commit('feat: change', [], { GIT_AUTHOR_NAME: privateWord }), /private/);
  });

  it('a private string in the message', () => {
    r.stage('packages/core/src/a.ts', 'export const a = 1;\n');
    refused(commit(`feat: change\n\nfor ${privateWord}`), /private/);
  });

  it('an address in the message', () => {
    r.stage('packages/core/src/a.ts', 'export const a = 1;\n');
    refused(commit(`feat: change\n\nReported-by: ${personalAddress}`), /email/);
  });

  it('a private branch name', () => {
    r.git('checkout', '-q', '-b', `fix/${privateWord}`);
    r.stage('packages/core/src/a.ts', 'export const a = 1;\n');
    refused(commit(), /branch name:1 private/);
  });

  it('any commit while the private list is not configured', () => {
    r.stage('packages/core/src/a.ts', 'export const a = 1;\n');
    r.git('config', '--unset', 'jodmai.privatePatterns');
    refused(commit(), /git config jodmai\.privatePatterns/);
    r.git('config', 'jodmai.privatePatterns', join(r.dir, 'missing.txt'));
    refused(commit(), /git config jodmai\.privatePatterns/);
  });

  it('an address in the author name', () => {
    r.stage('packages/core/src/a.ts', 'export const a = 1;\n');
    refused(commit('feat: change', [], { GIT_AUTHOR_NAME: personalAddress }), /author:1 email/);
  });

  it('a secret in the commit message', () => {
    r.stage('packages/core/src/a.ts', 'export const a = 1;\n');
    refused(commit(`feat: change\n\n${fakeKey}`), /leaks found/);
  });

  it('a private string under a # line or a scissors line that git keeps', () => {
    const scissors = `# ${'-'.repeat(24)} >8 ${'-'.repeat(24)}`;
    for (const message of [
      `feat: change\n\n# notes\n${privateWord}`,
      `feat: change\n\n${scissors}\n${privateWord}`,
    ]) {
      r.stage('packages/core/src/a.ts', 'export const a = 1;\n');
      refused(commit(message), /private/);
      r.reset();
    }
  });

  it('but drops the diff git itself cuts from a verbose message', () => {
    r.stage('packages/core/src/a.ts', `// ${privateWord}\n`);
    r.git('commit', '-q', '--no-verify', '-m', 'feat: a');
    r.stage('packages/core/src/a.ts', 'export const a = 1;\n');
    r.git('config', 'core.editor', 'true');
    // The verbose diff below the scissors line shows the removed private line.
    const message = r.write('../message', 'fix: remove it\n');
    const result = r.run('git', ['commit', '-v', '-e', '-F', message]);
    assert.equal(result.status, 0, result.out);
  });

  it('a Thai string in a legacy charset', () => {
    writeFileSync(r.patterns, 'ลับ\n');
    const tis620 = Buffer.from([0x53, 0x75, 0x62, 0x3a, 0x20, 0xc5, 0xd1, 0xba, 0x0a]);
    r.stage('test/corpus/a.eml', tis620);
    refused(commit(), /a\.eml:1 private/);
    writeFileSync(r.patterns, '# invented for this test\n\nzebra[- ]internal\n');
  });

  it('a private string inside an icon, but not random picture bytes', () => {
    // Looks random and is the same every run: now and then random bytes do spell an address.
    const noise = Buffer.concat(
      Array.from({ length: 2048 }, (_, i) => createHash('sha256').update(`icon ${i}`).digest()),
    );
    r.stage('packages/web/public/icons/app.png', noise);
    const clean = commit();
    assert.equal(clean.status, 0, clean.out);
    r.reset();
    r.stage(
      'packages/web/public/icons/app.png',
      Buffer.concat([noise, Buffer.from(`\0tEXt ${privateWord}\0`)]),
    );
    refused(commit(), /app\.png:\d+ private/);
  });

  it('a private string inside a picture of the README', () => {
    const picture = Buffer.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0]);
    r.stage('.github/images/screen.webp', picture);
    const clean = commit();
    assert.equal(clean.status, 0, clean.out);
    r.reset();
    r.stage(
      '.github/images/screen.webp',
      Buffer.concat([picture, Buffer.from(`\0XMP  ${privateWord}\0`)]),
    );
    refused(commit(), /screen\.webp:\d+ private/);
  });

  it('any commit while the private list holds no pattern', () => {
    writeFileSync(r.patterns, '# nothing yet\n');
    r.stage('packages/core/src/a.ts', 'export const a = 1;\n');
    refused(commit(), /holds no pattern/);
    writeFileSync(r.patterns, '# invented for this test\n\nzebra[- ]internal\n');
  });

  it('any commit under a Node that is too old to run the check', () => {
    const fake =
      'data:text/javascript,Object.defineProperty(process.versions,"node",{value:"20.20.2"})';
    const result = r.run('node', ['--import', fake, 'scripts/public-rules.mjs', '--all']);
    assert.notEqual(result.status, 0, result.out);
    assert.match(result.out, /Node 26\.13 or newer/);
  });

  it('but not when a contributor without the list says none', () => {
    r.stage('packages/core/src/a.ts', `// ${privateWord}\n`);
    r.git('config', 'jodmai.privatePatterns', 'none');
    const result = commit();
    assert.equal(result.status, 0, result.out);
  });
});

describe('pre-push and CI refuse history that skipped the commit hooks', () => {
  let r;
  let remote;
  before(() => {
    r = scratchRepo();
    remote = join(r.dir, 'remote.git');
    r.git('init', '-q', '--bare', '-b', 'main', remote);
    r.git('remote', 'add', 'origin', remote);
  });
  after(() => rmSync(r.dir, { recursive: true, force: true }));
  afterEach(() => r.reset());

  const sneak = (path, content, args = []) => {
    r.stage(path, content);
    r.git('commit', '-q', '--no-verify', '-m', 'feat: add', ...args);
  };
  /** Adds something forbidden and removes it again: only the history holds it. */
  const sneakAndHide = (content, args) => {
    sneak('packages/core/src/a.ts', content, args);
    sneak('packages/core/src/a.ts', 'export const a = 1;\n');
  };
  const push = () => r.run('git', ['push', 'origin', 'HEAD:refs/heads/main', '--force']);
  const everything = () => ['--all', '--range', `${r.start}..HEAD`];
  const ci = (env) => r.run('node', ['scripts/public-rules.mjs', ...everything()], env);
  const listed = (env) => r.run('node', ['scripts/private-strings.mjs', ...everything()], env);
  const refused = (result, expected) => {
    assert.notEqual(result.status, 0, result.out);
    assert.match(result.out, expected);
    assert.ok(!result.out.toLowerCase().includes(privateWord), 'output repeats a private string');
  };

  it('pushes a clean history', () => {
    const result = push();
    assert.equal(result.status, 0, result.out);
  });

  it('a private string added by editing an existing file, then reverted', () => {
    r.stage('packages/core/src/a.ts', 'export const a = 1;\n');
    r.git('commit', '-q', '-m', 'feat: a');
    sneakAndHide(`export const a = 1; // ${privateWord}\n`);
    refused(push(), /private/);
  });

  it('a private string that only a merge commit holds', () => {
    r.git('checkout', '-q', '-b', 'side');
    sneak('packages/core/src/side.ts', 'export const side = 1;\n');
    r.git('checkout', '-q', 'main');
    sneak('packages/core/src/a.ts', 'export const a = 1;\n');
    r.git('merge', '-q', '--no-ff', '--no-commit', 'side');
    sneak('packages/core/src/a.ts', `// ${privateWord}\n`);
    sneak('packages/core/src/a.ts', 'export const a = 1;\n');
    refused(push(), /private/);
  });

  it('a secret that only a merge commit holds', () => {
    r.git('checkout', '-q', '-b', 'side2');
    sneak('packages/core/src/side.ts', 'export const side = 1;\n');
    r.git('checkout', '-q', 'main');
    sneak('packages/core/src/a.ts', 'export const a = 1;\n');
    r.git('merge', '-q', '--no-ff', '--no-commit', 'side2');
    sneak('packages/core/src/key.ts', `export const key = \`${fakeKey}\`;\n`);
    r.git('rm', '-q', 'packages/core/src/key.ts');
    r.git('commit', '-q', '--no-verify', '-m', 'chore: tidy');
    refused(push(), /leaks found/);
  });

  it('a private string in a first commit with no parent', () => {
    r.git('checkout', '-q', '--orphan', 'lonely');
    sneak('packages/core/src/a.ts', `// ${privateWord}\n`);
    sneak('packages/core/src/a.ts', 'export const a = 1;\n');
    refused(r.run('git', ['push', 'origin', 'lonely:refs/heads/lonely']), /private/);
  });

  it('a committer without a no-reply address, pushed with --no-verify history', () => {
    r.stage('packages/core/src/a.ts', 'export const a = 1;\n');
    const env = { GIT_COMMITTER_EMAIL: 'someone@example.com' };
    assert.equal(r.run('git', ['commit', '-q', '--no-verify', '-m', 'feat: a'], env).status, 0);
    refused(push(), /committer:0 author/);
  });

  it('the second of two branches pushed together', () => {
    r.git('branch', '-f', 'fine', r.start);
    r.git('checkout', '-q', '-b', 'worse');
    sneakAndHide(`// ${privateWord}\n`);
    refused(
      r.run('git', ['push', 'origin', 'fine:refs/heads/fine', 'worse:refs/heads/worse']),
      /private/,
    );
  });

  it('a tag on something that is not a commit, and a private tag inside a tag', () => {
    const blob = r.git('rev-parse', 'HEAD:scripts/allowed-hosts.txt');
    refused(r.run('git', ['push', 'origin', `${blob}:refs/tags/blob`]), /file/);
    r.git('tag', '-a', 'inner', '-m', `notes for ${privateWord}`);
    r.git('tag', '-a', 'outer', '-m', 'outer notes', 'inner');
    refused(r.run('git', ['push', 'origin', 'refs/tags/outer']), /private/);
    r.git('tag', '-d', 'inner', 'outer');
  });

  it('what a replace ref hides', () => {
    sneak('packages/core/src/a.ts', `// ${privateWord}\n`);
    const private_ = r.git('rev-parse', 'HEAD:packages/core/src/a.ts');
    r.write('clean.txt', 'export const a = 1;\n');
    const clean = r.git('hash-object', '-w', 'clean.txt');
    r.git('replace', private_, clean);
    const [pushed, checked] = [push(), listed()];
    r.git('replace', '-d', private_);
    refused(pushed, /private/);
    refused(checked, /private/);
  });

  it('a secret behind an attribute that hides its diff', () => {
    sneak('.gitattributes', '* binary\n');
    sneak('packages/core/src/key.ts', `export const key = \`${fakeKey}\`;\n`);
    refused(push(), /leaks found/);
  });

  it('a secret in a commit message', () => {
    r.stage('packages/core/src/a.ts', 'export const a = 1;\n');
    r.git('commit', '-q', '--no-verify', '-m', `feat: a\n\n${fakeKey}`);
    refused(push(), /leaks found/);
  });

  it('lets a new branch and tag go out although published history now breaks a rule', () => {
    r.git('checkout', '-q', '-b', 'published');
    sneak('packages/core/src/old.ts', 'export const old = 1;\n', ['--author', 'C <c@example.com>']);
    r.git('push', '-q', '--no-verify', 'origin', 'published');
    sneak('packages/core/src/new.ts', 'export const fresh = 1;\n');
    const branch = r.run('git', ['push', 'origin', 'HEAD:refs/heads/next']);
    assert.equal(branch.status, 0, branch.out);
    r.git('tag', '-a', 'v0.0.2', '-m', 'second');
    const tag = r.run('git', ['push', 'origin', 'refs/tags/v0.0.2']);
    assert.equal(tag.status, 0, tag.out);
    r.git('tag', '-d', 'v0.0.2');
  });

  it('a tree that still holds what the list now names, even if already published', () => {
    r.git('checkout', '-q', '-b', 'kept');
    sneak('packages/core/src/kept.ts', '// otter lodge\n');
    r.git('push', '-q', '--no-verify', 'origin', 'kept');
    writeFileSync(r.patterns, 'otter lodge\n');
    refused(r.run('git', ['push', 'origin', 'kept:refs/heads/kept-2']), /private/);
    r.git('rm', '-q', 'packages/core/src/kept.ts');
    r.git('commit', '-q', '--no-verify', '-m', 'chore: drop');
    const after = r.run('git', ['push', 'origin', 'HEAD:refs/heads/kept-3']);
    writeFileSync(r.patterns, '# invented for this test\n\nzebra[- ]internal\n');
    assert.equal(after.status, 0, after.out);
  });

  for (const [what, content, expected, args] of [
    ['a private string', `// ${privateWord}\n`, /private/],
    ['an address', `// ${personalAddress}\n`, /email/],
    ['a URL host', `// ${unlistedUrl}\n`, /host/],
    ['a secret', `export const key = \`${fakeKey}\`;\n`, /leaks found/],
    ['a foreign author', 'export const a = 2;\n', /author/, ['--author', 'S <s@example.com>']],
  ]) {
    it(`${what} removed again in a later commit`, () => {
      sneakAndHide(content, args);
      refused(push(), expected);
    });
  }

  it('a disallowed file that a later commit deleted', () => {
    sneak('docs/x.md', '# x\n');
    r.git('rm', '-q', 'docs/x.md');
    r.git('commit', '-q', '--no-verify', '-m', 'chore: tidy');
    refused(push(), /docs\/x\.md:0 file/);
  });

  it('a commit message', () => {
    r.stage('packages/core/src/a.ts', 'export const a = 1;\n');
    r.git('commit', '-q', '--no-verify', '-m', `feat: ${privateWord}`);
    refused(push(), /private/);
    refused(listed(), /private/);
  });

  it('a private branch or tag name', () => {
    refused(r.run('git', ['push', 'origin', `HEAD:refs/heads/${privateWord}`]), /private/);
    r.git('tag', '-a', 'v0.0.1', '-m', `notes for ${privateWord}`);
    refused(r.run('git', ['push', 'origin', 'refs/tags/v0.0.1']), /private/);
    r.git('tag', '-d', 'v0.0.1');
  });

  it('a pull request title, body or branch name', () => {
    sneak('packages/core/src/a.ts', 'export const a = 1;\n');
    refused(listed({ PR_TITLE: `about ${privateWord}` }), /pull request title:1 private/);
    refused(ci({ PR_BODY: `line\n${personalAddress}` }), /pull request body:2 email/);
    refused(listed({ BRANCH_NAME: privateWord }), /branch name:1 private/);
    const clean = { PR_TITLE: 'feat: add', PR_BODY: '', BRANCH_NAME: 'feat/add' };
    for (const step of [ci, listed]) assert.equal(step(clean).status, 0);
  });

  it('runs the public rules without any list, and the further step not without one', () => {
    sneak('packages/core/src/a.ts', `// ${privateWord}\n`);
    r.git('config', '--unset', 'jodmai.privatePatterns');
    // A fresh public clone, or a contributor's: nothing to configure.
    const open = ci();
    assert.equal(open.status, 0, open.out);
    refused(listed(), /not set/);
  });
});
