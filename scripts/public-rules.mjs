#!/usr/bin/env node
/**
 * Refuses what must never be published. Run by the git hooks and by CI.
 *
 *   node scripts/public-rules.mjs [--staged|--all] [--message FILE] [--range REV...]
 *
 * `--range` takes the rest of the line as `git log` revisions. A finding names a place
 * and a rule, never the offending text. Whatever goes wrong, the answer is "refused".
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

/** @typedef {{ path: string, line: number, rule: 'file'|'email'|'host'|'private'|'author', pattern?: number }} Finding */

const MINIMUM_NODE = [26, 13];
const LIST_KEY = 'jodmai.privatePatterns';

/** An older Node may lack what the checks rely on, and pass what it did not look at. */
export function tooOld(version) {
  const [major = 0, minor = 0] = version.split('.').map(Number);
  return major < MINIMUM_NODE[0] || (major === MINIMUM_NODE[0] && minor < MINIMUM_NODE[1]);
}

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
/** Icons whose bytes are not text: only the readable runs in them are checked. */
const PICTURE = /\.(png|ico|webp)$/;
const PLACES = [
  /^packages\/(core|providers|worker|server|web)\/(.+\/)?[^/]+\.(ts|tsx|js|mjs|json|jsonc|css|html|sql|webmanifest)$/,
  ICON,
  /^test\/corpus\/(.+\/)?[^/]+\.(eml|json|ts)$/,
  /^test\/e2e\/(.+\/)?[^/]+\.(ts|json)$/,
];

const DOCUMENT_DIRS = /(^|\/)(docs|plans|specs|design|notes)\//i;

// The lookbehind starts a match only where a word starts: without it a long word is
// read again from each of its letters.
const ADDRESS =
  /(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]+@((?:[\p{L}\p{M}\p{N}-]+\.)+(?:xn--[a-z0-9-]+|[a-z]{2,}|[^\p{ASCII}\s]{2,}))/giu;
const URL_HOST =
  /\b(?:https?|wss?|ftp):\/\/(?:[\w.~%!$&*+,;=:{}-]*@)?(\[[\da-f:.]*\]|[\p{L}\p{M}\p{N}._-]*)/giu;
const RESERVED = /(^|\.)(example\.(com|net|org)|example|test|invalid|localhost)$/;
/** `logo@2x.png` names a picture, not a mailbox. */
const PICTURE_NAME = /\.(png|jpe?g|gif|svg|webp|ico)$/i;
/** Loopback, private, link-local and documentation addresses name nobody. */
const LOCAL_IPV4 =
  /^(0\.0\.0\.0$|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|192\.0\.2\.|198\.51\.100\.|203\.0\.113\.)/;
const LOCAL_IPV6 = /^\[(::|f[cd]|fe[89ab]|2001:db8:)/;
const NOREPLY = /^(\d+\+)?[\w-]+(\[bot\])?@users\.noreply\.github\.com$/i;
const GITHUB_ITSELF = 'noreply@github.com';
/** `git commit -v` cuts the message here; a line like the first alone is kept. */
const SCISSORS = /^# -+ >8 -+\r?\n# Do not modify or remove the line above\./m;

const allowedHosts = new Set(
  readFileSync(new URL('./allowed-hosts.txt', import.meta.url), 'utf8')
    .split('\n')
    .map((line) => line.trim().toLowerCase())
    .filter((line) => line && !line.startsWith('#')),
);

function foreignAddress(line) {
  for (const [address, domain] of line.matchAll(ADDRESS)) {
    const lower = address.toLowerCase();
    if (PICTURE_NAME.test(domain) || lower === GITHUB_ITSELF) continue;
    if (!NOREPLY.test(lower) && !RESERVED.test(domain.toLowerCase())) return true;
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

/** One spelling for text that only looks different: full width, joiners, mark order. */
const fold = (text) => text.normalize('NFKC').replace(/\p{Default_Ignorable_Code_Point}/gu, '');

/** @param {string} path @param {string} text @param {RegExp[]} patterns @returns {Finding[]} */
export function checkText(path, text, patterns) {
  const found = [];
  const published = path !== 'pnpm-lock.yaml';
  for (const [index, line] of text.split('\n').entries()) {
    const at = { path, line: index + 1 };
    const folded = fold(line);
    const lines = folded === line ? [line] : [line, folded];
    if (published && lines.some(foreignAddress)) found.push({ ...at, rule: 'email' });
    if (published && lines.some(foreignHost)) found.push({ ...at, rule: 'host' });
    const hit = patterns.findIndex(
      (pattern) => pattern.test(line) || (pattern.folded ?? pattern).test(folded),
    );
    if (hit >= 0) found.push({ ...at, rule: 'private', pattern: patterns[hit].line ?? hit + 1 });
  }
  return found;
}

/** One regular expression per line; `#` lines and blank lines are ignored. */
export function loadPatterns(text) {
  return text.split(/\r?\n/).flatMap((raw, index) => {
    const source = raw.trim();
    if (!source || source.startsWith('#')) return [];
    const line = index + 1;
    // A comment after a pattern would be part of it, and it would never match.
    if (/\s#(\s|$)/.test(source))
      throw new Error(`comment after a private pattern at line ${line}`);
    try {
      const pattern = new RegExp(source, 'iu');
      return [Object.assign(pattern, { line, folded: new RegExp(fold(source), 'iu') })];
    } catch {
      // The engine's message would repeat the private pattern.
      throw new Error(`invalid private pattern at line ${line}`);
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
  if (patterns.length === 0 && (fromEnv || file !== 'none')) {
    throw new Error(`the list of private strings holds no pattern\n${fix}`);
  }
  if (fromEnv) console.error(`public rules: ${patterns.length} private patterns loaded`);
  return patterns;
}

/** `:100644 100644 <old> <new> M\0path\0` records of `diff --raw -z`. */
function rawEntries(output) {
  const fields = output.split('\0');
  const entries = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [modes, mode, , sha] = fields[i].split(' ');
    if (!modes.startsWith(':') || !sha) throw new Error('git listed changes in an unknown form');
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
    const [name, type, size] = output.toString('utf8', offset, end).split(' ');
    const next = end + 1 + Number(size) + 1;
    if (name !== sha || type !== 'blob' || !(next <= output.length)) {
      throw new Error(`object ${sha.slice(0, 8)} cannot be read`);
    }
    blobs.set(sha, output.subarray(end + 1, next - 1));
    offset = next;
  }
  return blobs;
}

const isUtf8 = (bytes) => {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
};

function checkContent(path, bytes, patterns) {
  if (ICON.test(path) && PICTURE.test(path)) {
    // Random picture bytes look like anything; words in them come in runs.
    const readable = bytes.toString('latin1').match(/[\x20-\x7e]{8,}/g) ?? [];
    return checkText(path, readable.join('\n'), patterns);
  }
  const text = bytes.toString('utf8');
  const found = checkText(path, text, patterns);
  if (!isUtf8(bytes)) {
    // Text in a legacy charset reads as noise in UTF-8, so it is decoded as such as well.
    const thai = new TextDecoder('windows-874').decode(bytes);
    found.push(...checkText(path, thai, patterns).filter((f) => f.rule === 'private'));
  }
  // Binary "text" (UTF-16 for one) would hide from every other rule.
  if (text.includes('\0')) found.push({ path, line: 0, rule: 'file' });
  return found;
}

function checkEntries(entries, patterns) {
  const unique = [...new Map(entries.map((e) => [`${e.sha} ${e.mode} ${e.path}`, e])).values()];
  const isFile = (entry) => entry.mode === '100644' || entry.mode === '100755';
  const blobs = readBlobs([...new Set(unique.filter(isFile).map((e) => e.sha))]);
  return unique.flatMap((entry) => {
    const inName = checkText('file name', entry.path, patterns);
    const found = [...checkTree([entry.path]), ...inName];
    // Symbolic links and submodules point outside what is checked here.
    if (isFile(entry)) found.push(...checkContent(entry.path, blobs.get(entry.sha), patterns));
    else found.push({ path: entry.path, line: 0, rule: 'file' });
    if (inName.length === 0) return found;
    // Naming the file would repeat what its name holds.
    return found.map((f) => ({ ...f, path: `<name hidden, blob ${entry.sha.slice(0, 8)}>` }));
  });
}

function checkIdentity(label, role, name, email, patterns) {
  const path = `${label} ${role}`;
  const found = [
    ...checkText(path, name, patterns),
    ...checkText(path, email, patterns).filter((f) => f.rule === 'private'),
  ];
  const allowed = NOREPLY.test(email) || (role === 'committer' && email === GITHUB_ITSELF);
  if (!allowed) found.push({ path, line: 0, rule: 'author' });
  return found;
}

/**
 * Follows a pushed revision through any tags to what it names. Tags carry a message and
 * an author of their own; anything but a commit at the end has no history to check.
 */
function checkTip(rev, patterns) {
  let id = gitText('rev-parse', '--verify', '--end-of-options', rev).trim();
  const found = [];
  while (gitText('cat-file', '-t', id).trim() === 'tag') {
    const tag = gitText('cat-file', 'tag', id);
    const [, name = '', email = ''] = /^tagger (.*) <(.*)> /m.exec(tag) ?? [];
    const label = `tag ${id.slice(0, 8)}`;
    found.push(...checkIdentity(label, 'committer', name, email, patterns));
    found.push(...checkText(label, tag, patterns));
    id = /^object ([\da-f]+)$/m.exec(tag)[1];
  }
  const commit = gitText('cat-file', '-t', id).trim() === 'commit';
  if (!commit) found.push({ path: `object ${id.slice(0, 8)}`, line: 0, rule: 'file' });
  return { found, commit };
}

const REVISION = /^(--not|--remotes=\S*|\^?[\w./~^{}][\w./~^{}-]*)$/;

/** A push publishes history: every commit of the range is checked, not only the tip. */
function checkRange(revs, patterns) {
  if (!revs.every((rev) => REVISION.test(rev))) throw new Error('unexpected revision argument');
  const cut = revs.indexOf('--not');
  const tips = (cut < 0 ? revs : revs.slice(0, cut)).map((rev) => rev.split('..').at(-1));
  const found = [];
  let commits = true;
  for (const tip of tips) {
    const checked = checkTip(tip, patterns);
    found.push(...checked.found);
    commits &&= checked.commit;
  }
  if (!commits) return found;

  const format = '--format=%H%x00%an%x00%ae%x00%cn%x00%ce%x00%B';
  const fields = gitText('log', '-z', format, ...revs, '--').split('\0');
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
  return found.concat(checkEntries(entries, patterns));
}

function checkMessage(file, patterns) {
  const found = checkText(
    'commit message',
    readFileSync(file, 'utf8').split(SCISSORS)[0],
    patterns,
  );
  for (const [role, variable] of [
    ['author', 'GIT_AUTHOR_IDENT'],
    ['committer', 'GIT_COMMITTER_IDENT'],
  ]) {
    const [, name, email] = /^(.*) <(.*)> /.exec(gitText('var', variable));
    found.push(...checkIdentity('commit', role, name, email, patterns));
  }
  return found;
}

const USAGE = 'usage: public-rules.mjs [--staged|--all] [--message FILE] [--range REV...]';

function run(args) {
  // A replace ref shows the checker other bytes than the ones git pushes.
  process.env.GIT_NO_REPLACE_OBJECTS = '1';
  const options = { entries: null, range: null, message: null };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--staged') options.entries = stagedEntries;
    else if (args[i] === '--all') options.entries = trackedEntries;
    else if (args[i] === '--message' && args[i + 1]) options.message = args[++i];
    else if (args[i] === '--range' && args[i + 1]) {
      options.range = args.slice(i + 1);
      break;
    } else throw new Error(USAGE);
  }
  if (!options.entries && !options.range && !options.message) throw new Error(USAGE);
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

// `false` only when imported: where `import.meta.main` does not exist, check anyway.
if (import.meta.main !== false) {
  try {
    if (tooOld(process.versions.node)) {
      throw new Error(
        `Node ${MINIMUM_NODE.join('.')} or newer is required, this is ${process.versions.node}; refused`,
      );
    }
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
