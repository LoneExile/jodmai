import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkText, checkTree, loadPatterns } from './public-rules.mjs';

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
      'packages/core/src/mime.ts',
      'packages/server/package.json',
      'packages/web/index.html',
      'packages/web/src/views/SignIn.tsx',
      'packages/web/public/icons/app.png',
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
    if (
      key.startsWith('GIT_') ||
      ['PRIVATE_PATTERNS', 'BRANCH_NAME', 'PR_TITLE', 'PR_BODY'].includes(key)
    ) {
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
  const ci = (env) =>
    r.run('node', ['scripts/public-rules.mjs', '--all', '--range', `${r.start}..HEAD`], env);
  const refused = (result, expected) => {
    assert.notEqual(result.status, 0, result.out);
    assert.match(result.out, expected);
    assert.ok(!result.out.toLowerCase().includes(privateWord), 'output repeats a private string');
  };

  it('pushes a clean history', () => {
    const result = push();
    assert.equal(result.status, 0, result.out);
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
    refused(ci(), /private/);
  });

  it('a private branch or tag name', () => {
    refused(r.run('git', ['push', 'origin', `HEAD:refs/heads/${privateWord}`]), /private/);
    r.git('tag', '-a', 'v0.0.1', '-m', `notes for ${privateWord}`);
    refused(r.run('git', ['push', 'origin', 'refs/tags/v0.0.1']), /private/);
    r.git('tag', '-d', 'v0.0.1');
  });

  it('a pull request title, body or branch name in CI', () => {
    sneak('packages/core/src/a.ts', 'export const a = 1;\n');
    refused(ci({ PR_TITLE: `about ${privateWord}` }), /pull request title:1 private/);
    refused(ci({ PR_BODY: `line\n${personalAddress}` }), /pull request body:2 email/);
    refused(ci({ BRANCH_NAME: privateWord }), /branch name:1 private/);
    const clean = ci({ PR_TITLE: 'feat: add', PR_BODY: '', BRANCH_NAME: 'feat/add' });
    assert.equal(clean.status, 0, clean.out);
  });

  it('CI reads the list from PRIVATE_PATTERNS', () => {
    sneak('packages/core/src/a.ts', `// ${['other', 'secret'].join(' ')}\n`);
    refused(ci({ PRIVATE_PATTERNS: 'other secret' }), /private/);
  });
});
