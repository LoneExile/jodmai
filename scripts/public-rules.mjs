#!/usr/bin/env node
/**
 * Refuses what must never be published. Run by the git hooks and by CI.
 *
 *   node scripts/public-rules.mjs [--staged|--all] [--range A..B] [--message FILE]
 *
 * A finding names a place and a rule, never the offending text.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

/** @typedef {{ path: string, line: number, rule: 'file'|'email'|'host'|'private'|'author', pattern?: number }} Finding */

const LIST_KEY = 'jodmai.privatePatterns';

const FILES = new Set([
  'README.md',
  'LICENSE',
  '.gitignore',
  '.gitattributes',
  '.dockerignore',
  '.env.example',
  '.gitleaks.toml',
  'Dockerfile',
  'compose.yaml',
  'package.json',
  'pnpm-workspace.yaml',
  'pnpm-lock.yaml',
  'tsconfig.json',
  'tsconfig.base.json',
  'vitest.config.ts',
  'biome.json',
  '.githooks/pre-commit',
  '.githooks/commit-msg',
  '.githooks/pre-push',
  '.github/workflows/ci.yml',
  '.github/workflows/release.yml',
  'scripts/public-rules.mjs',
  'scripts/public-rules.test.mjs',
  'scripts/allowed-hosts.txt',
]);

const ICON = /^packages\/web\/public\/icons\/[^/]+\.(png|svg|ico|webp)$/;
const PLACES = [
  /^packages\/(core|providers|worker|server|web)\/(.+\/)?[^/]+\.(ts|tsx|js|mjs|json|jsonc|css|html|sql|webmanifest)$/,
  ICON,
  /^test\/corpus\/(.+\/)?[^/]+\.(eml|json|ts)$/,
  /^test\/e2e\/(.+\/)?[^/]+\.(ts|json)$/,
];

const DOCUMENT_DIRS = /(^|\/)(docs|plans|specs|design|notes)\//i;

const ADDRESS =
  /[\p{L}\p{N}._%+-]+@((?:[\p{L}\p{M}\p{N}-]+\.)+(?:xn--[a-z0-9-]+|[a-z]{2,}|[^\p{ASCII}\s]{2,}))/giu;
const URL_HOST =
  /\b(?:https?|wss?|ftp):\/\/(?:[\w.~%!$&*+,;=:{}-]*@)?(\[[\da-f:.]*\]|[\p{L}\p{M}\p{N}._-]*)/giu;
const RESERVED = /(^|\.)(example\.(com|net|org)|example|test|invalid|localhost)$/;
/** Loopback, private, link-local and documentation addresses name nobody. */
const LOCAL_IPV4 =
  /^(0\.0\.0\.0$|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|192\.0\.2\.|198\.51\.100\.|203\.0\.113\.)/;
const LOCAL_IPV6 = /^\[(::|f[cd]|fe[89ab]|2001:db8:)/;
const NOREPLY = /^(\d+\+)?[\w-]+(\[bot\])?@users\.noreply\.github\.com$/i;
const GITHUB_ITSELF = 'noreply@github.com';

const allowedHosts = new Set(
  readFileSync(new URL('./allowed-hosts.txt', import.meta.url), 'utf8')
    .split('\n')
    .map((line) => line.trim().toLowerCase())
    .filter((line) => line && !line.startsWith('#')),
);

function foreignAddress(line) {
  for (const [address, domain] of line.matchAll(ADDRESS)) {
    const lower = address.toLowerCase();
    if (lower !== GITHUB_ITSELF && !NOREPLY.test(lower) && !RESERVED.test(domain.toLowerCase())) {
      return true;
    }
  }
  return false;
}

function foreignHost(line) {
  for (const match of line.matchAll(URL_HOST)) {
    const host = match[1].toLowerCase().replace(/\.$/, '');
    const next = line[match.index + match[0].length];
    // `https://${host}` and `https://api.${domain}` are computed, not written.
    if (!host || ((next === '$' || next === '{') && /[.-]$/.test(match[1]))) continue;
    const local =
      RESERVED.test(host) ||
      (/^(\d+\.){3}\d+$/.test(host) && LOCAL_IPV4.test(host)) ||
      LOCAL_IPV6.test(host);
    if (!local && !allowedHosts.has(host)) return true;
  }
  return false;
}

/** @param {string[]} paths @returns {Finding[]} */
export function checkTree(paths) {
  return paths
    .filter(
      (path) =>
        DOCUMENT_DIRS.test(path) || !(FILES.has(path) || PLACES.some((place) => place.test(path))),
    )
    .map((path) => ({ path, line: 0, rule: 'file' }));
}

/** @param {string} path @param {string} text @param {RegExp[]} patterns @returns {Finding[]} */
export function checkText(path, text, patterns) {
  const found = [];
  const published = path !== 'pnpm-lock.yaml';
  for (const [index, line] of text.split('\n').entries()) {
    const at = { path, line: index + 1 };
    if (published && foreignAddress(line)) found.push({ ...at, rule: 'email' });
    if (published && foreignHost(line)) found.push({ ...at, rule: 'host' });
    const hit = patterns.findIndex((pattern) => pattern.test(line));
    if (hit >= 0) found.push({ ...at, rule: 'private', pattern: patterns[hit].line ?? hit + 1 });
  }
  return found;
}

/** One regular expression per line; `#` and blank lines are ignored. */
export function loadPatterns(text) {
  return text.split(/\r?\n/).flatMap((raw, index) => {
    const source = raw.trim();
    if (!source || source.startsWith('#')) return [];
    try {
      return [Object.assign(new RegExp(source, 'iu'), { line: index + 1 })];
    } catch {
      // The engine's message would repeat the private pattern.
      throw new Error(`invalid private pattern at line ${index + 1}`);
    }
  });
}

const git = (args, input) => execFileSync('git', args, { input, maxBuffer: 1 << 28 });
const gitText = (...args) => git(args).toString('utf8');
/** For commands whose failure only means "there is none". */
function optional(...args) {
  try {
    return execFileSync('git', args, { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString('utf8')
      .trim();
  } catch {
    return '';
  }
}

function privatePatterns() {
  const fromEnv = process.env.PRIVATE_PATTERNS;
  const file = optional('config', '--type=path', '--get', LIST_KEY);
  const fix = `run: git config ${LIST_KEY} <file with one pattern per line>\nor, if you keep no such list: git config ${LIST_KEY} none`;
  if (!fromEnv && !file) throw new Error(`the list of private strings is not set\n${fix}`);
  const patterns = fromEnv ? loadPatterns(fromEnv) : [];
  if (file && file !== 'none') {
    let text;
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      throw new Error(`the list of private strings named by ${LIST_KEY} cannot be read\n${fix}`);
    }
    patterns.push(...loadPatterns(text));
  }
  return patterns;
}

/** `:100644 100644 <old> <new> M\0path\0` records of `diff --raw -z`. */
function rawEntries(output) {
  const fields = output.split('\0');
  const entries = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [, mode, , sha] = fields[i].split(' ');
    entries.push({ mode, sha, path: fields[i + 1] });
  }
  return entries;
}

const RAW = ['-z', '--no-renames', '--no-abbrev', '--diff-filter=ACMT'];
const stagedEntries = () => rawEntries(gitText('diff', '--cached', '--raw', ...RAW));
const trackedEntries = () =>
  gitText('ls-files', '-s', '-z')
    .split('\0')
    .filter(Boolean)
    .map((record) => {
      const tab = record.indexOf('\t');
      const [mode, sha] = record.slice(0, tab).split(' ');
      return { mode, sha, path: record.slice(tab + 1) };
    });
const commitEntries = (commit) =>
  rawEntries(gitText('diff-tree', '-r', '--root', '-m', '--no-commit-id', ...RAW, commit));

function readBlobs(shas) {
  const blobs = new Map();
  if (shas.length === 0) return blobs;
  const output = git(['cat-file', '--batch'], `${shas.join('\n')}\n`);
  let offset = 0;
  for (const sha of shas) {
    const end = output.indexOf(10, offset);
    const size = Number(output.subarray(offset, end).toString('utf8').split(' ')[2]);
    blobs.set(sha, output.toString('utf8', end + 1, end + 1 + size));
    offset = end + 1 + size + 1;
  }
  return blobs;
}

function checkEntries(entries, patterns) {
  const unique = [...new Map(entries.map((e) => [`${e.sha} ${e.mode} ${e.path}`, e])).values()];
  const regular = unique.filter((e) => e.mode === '100644' || e.mode === '100755');
  const blobs = readBlobs([...new Set(regular.map((e) => e.sha))]);
  return unique.flatMap((entry) => {
    const inName = checkText('file name', entry.path, patterns);
    const content = regular.includes(entry) ? blobs.get(entry.sha) : null;
    const found = [
      ...checkTree([entry.path]),
      ...inName,
      ...(content === null ? [] : checkText(entry.path, content, patterns)),
    ];
    // Symbolic links, submodules and binary "text" hold what is not checked here.
    const opaque = content === null || (content.includes('\0') && !ICON.test(entry.path));
    if (opaque && !found.some((f) => f.rule === 'file')) {
      found.push({ path: entry.path, line: 0, rule: 'file' });
    }
    if (inName.length === 0) return found;
    // Naming the file would repeat what its name holds.
    return found.map((f) => ({ ...f, path: `<name hidden, blob ${entry.sha.slice(0, 8)}>` }));
  });
}

function checkIdentity(label, role, name, email, patterns) {
  const found = checkText(`${label} ${role}`, `${name} ${email}`, patterns).filter(
    (f) => f.rule === 'private',
  );
  const allowed = NOREPLY.test(email) || (role === 'committer' && email === GITHUB_ITSELF);
  if (!allowed) found.push({ path: `${label} ${role}`, line: 0, rule: 'author' });
  return found;
}

/** A push publishes history: every commit of the range is checked, not only the tip. */
function checkRange(range, patterns) {
  const fields = gitText(
    'log',
    '-z',
    '--format=%H%x00%an%x00%ae%x00%cn%x00%ce%x00%B',
    '--end-of-options',
    range,
  ).split('\0');
  const found = [];
  const entries = [];
  for (let i = 0; i + 5 < fields.length; i += 6) {
    const [commit, authorName, authorEmail, committerName, committerEmail, message] = fields.slice(
      i,
      i + 6,
    );
    const label = `commit ${commit.slice(0, 8)}`;
    found.push(
      ...checkIdentity(label, 'author', authorName, authorEmail, patterns),
      ...checkIdentity(label, 'committer', committerName, committerEmail, patterns),
      ...checkText(`${label} message`, message, patterns),
    );
    entries.push(...commitEntries(commit));
  }
  const tip = range.split('..').at(-1);
  if (optional('cat-file', '-t', tip) === 'tag') {
    const tag = gitText('cat-file', 'tag', tip);
    const [, name = '', email = ''] = /^tagger (.*) <(.*)> /m.exec(tag) ?? [];
    const label = `tag ${tip.slice(0, 8)}`;
    found.push(...checkIdentity(label, 'committer', name, email, patterns));
    found.push(...checkText(label, tag, patterns));
  }
  return found.concat(checkEntries(entries, patterns));
}

function checkMessage(file, patterns) {
  // Everything below the scissors line of `git commit -v` is dropped by git.
  const text = readFileSync(file, 'utf8').split(/^# -+ >8 -+$/m)[0];
  const found = checkText('commit message', text, patterns);
  for (const [role, variable] of [
    ['author', 'GIT_AUTHOR_IDENT'],
    ['committer', 'GIT_COMMITTER_IDENT'],
  ]) {
    const [, name, email] = /^(.*) <(.*)> /.exec(gitText('var', variable));
    found.push(...checkIdentity('commit', role, name, email, patterns));
  }
  return found;
}

function run(args) {
  const options = { entries: null, range: null, message: null };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--staged') options.entries = stagedEntries;
    else if (args[i] === '--all') options.entries = trackedEntries;
    else if (args[i] === '--range' && args[i + 1]) options.range = args[++i];
    else if (args[i] === '--message' && args[i + 1]) options.message = args[++i];
    else
      throw new Error('usage: public-rules.mjs [--staged|--all] [--range A..B] [--message FILE]');
  }
  const patterns = privatePatterns();
  const { BRANCH_NAME, PR_TITLE, PR_BODY } = process.env;
  const branch = BRANCH_NAME || optional('symbolic-ref', '--short', '-q', 'HEAD');
  const found = [
    ...checkText('branch name', branch, patterns),
    ...checkText('pull request title', PR_TITLE ?? '', patterns),
    ...checkText('pull request body', PR_BODY ?? '', patterns),
  ];
  if (options.entries) found.push(...checkEntries(options.entries(), patterns));
  if (options.range) found.push(...checkRange(options.range, patterns));
  if (options.message) found.push(...checkMessage(options.message, patterns));
  return found;
}

if (import.meta.main) {
  try {
    const lines = new Set(
      run(process.argv.slice(2)).map(
        (f) => `${f.path}:${f.line} ${f.rule}${f.pattern ? ` (pattern ${f.pattern})` : ''}`,
      ),
    );
    if (lines.size > 0) {
      console.error([...lines, `public rules: refused, ${lines.size} finding(s)`].join('\n'));
      process.exitCode = 1;
    }
  } catch (error) {
    console.error(`public rules: ${error.message}`);
    process.exitCode = 1;
  }
}
