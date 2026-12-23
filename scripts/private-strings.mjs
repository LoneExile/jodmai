#!/usr/bin/env node
/**
 * A further step for whoever keeps a list of strings that must not be published: the
 * same places as the public rules, searched for those strings. The list lives outside
 * the repository, and this step runs only where the list is, in the git hooks.
 *
 *   git config jodmai.privatePatterns <file>   (or `none`, for those who keep no list)
 *   node scripts/private-strings.mjs [--staged|--all] [--message FILE] [--range REV...]
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { command, fold, scan } from './public-rules.mjs';

const LIST_KEY = 'jodmai.privatePatterns';

/** One regular expression per line; `#` lines and blank lines are ignored. */
export function loadPatterns(text) {
  return text.split(/\r?\n/).flatMap((raw, index) => {
    const source = raw.trim();
    if (!source || source.startsWith('#')) return [];
    const line = index + 1;
    // A comment after a pattern would be part of it, and it would never match.
    if (/\s#(\s|$)/.test(source)) throw new Error(`comment after a pattern at line ${line}`);
    try {
      const pattern = new RegExp(source, 'iu');
      return [Object.assign(pattern, { line, folded: new RegExp(fold(source), 'iu') })];
    } catch {
      // The engine's message would repeat the pattern.
      throw new Error(`invalid pattern at line ${line}`);
    }
  });
}

/** The configured list; null for an explicit `none`. Anything else unusable is refused. */
function configured() {
  const fix = `run: git config ${LIST_KEY} <file with one pattern per line>\nor, if you keep no such list: git config ${LIST_KEY} none`;
  let file;
  try {
    file = execFileSync('git', ['config', '--type=path', '--get', LIST_KEY], {
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .toString('utf8')
      .trim();
  } catch {
    // Exit 1: the key is not set.
    file = '';
  }
  if (file === 'none') return null;
  if (!file) throw new Error(`the list of private strings is not set\n${fix}`);
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    throw new Error(`the list of private strings named by ${LIST_KEY} cannot be read\n${fix}`);
  }
  const patterns = loadPatterns(text);
  if (patterns.length === 0) {
    throw new Error(`the list of private strings holds no pattern\n${fix}`);
  }
  return patterns;
}

if (import.meta.main !== false) {
  command('private strings', (args) => {
    const patterns = configured();
    return patterns ? scan(args, patterns).filter((finding) => finding.rule === 'private') : [];
  });
}
