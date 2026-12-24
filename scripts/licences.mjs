#!/usr/bin/env node
/**
 * The work of others that Jodmai ships, and the terms it comes under.
 *
 *   node scripts/licences.mjs check           refuses a licence that is not on the list
 *   node scripts/licences.mjs write <file>    the notices those licences ask for, as one text
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** Terms that ask for no more than a notice, or that this project meets as it stands. */
const ALLOWED = new Set([
  '0BSD',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'ISC',
  'MIT',
  'MIT-0',
  // Copyleft of its own files only: they ship unchanged, and the notices say where they are.
  'MPL-2.0',
  'OFL-1.1',
  '(MPL-2.0 OR Apache-2.0)',
]);
/** Tools of the build whose own code ends up in what is served. */
const EMBEDDED = new Set(['tailwindcss', 'vite']);
/** A licence or notice, not a source file of that name. */
const TEXT = /^(licen[cs]e|copying|notice)(-[\w.]+)?(\.(md|txt))?$/i;

/** What `pnpm licenses` lists by licence, as one entry for each version. */
export function packages(listed) {
  return Object.entries(listed)
    .flatMap(([licence, entries]) =>
      entries.flatMap(({ name, versions, paths }) =>
        versions.map((version, i) => ({ name, version, licence, path: paths[i] })),
      ),
    )
    .sort((a, b) => `${a.name} ${a.version}`.localeCompare(`${b.name} ${b.version}`, 'en'));
}

export const refused = (shipped) => shipped.filter((one) => !ALLOWED.has(one.licence));

/** Some packages keep their licence in a section of the read-me alone. */
function fromReadme(path, files) {
  const readme = files.find((file) => /^readme(\.md)?$/i.test(file));
  if (!readme) return '';
  const text = readFileSync(join(path, readme), 'utf8');
  const section = text.slice(text.search(/^#+[ \t]*licen[cs]e\b/im));
  return /^#/.test(section) && /copyright/i.test(section) ? section.trim() : '';
}

/** @param apache the text of the Apache licence, for packages under it that bring none */
export function notices(shipped, ours, apache) {
  const parts = shipped.map(({ name, version, licence, path }) => {
    const files = readdirSync(path);
    const texts = files
      .filter((file) => TEXT.test(file))
      .sort()
      .map((file) => readFileSync(join(path, file), 'utf8').trim());
    const text =
      texts.join('\n\n') ||
      fromReadme(path, files) ||
      (licence === 'Apache-2.0' && apache) ||
      `The package carries no licence text; its terms are ${licence}.`;
    const source =
      licence === 'MPL-2.0'
        ? `Its source is the package ${name}, version ${version}, in the npm registry.\n\n`
        : '';
    return `${name} ${version} (${licence})\n\n${source}${text}`;
  });
  return `${[ours, ...parts].join(`\n\n${'-'.repeat(72)}\n\n`)}\n`;
}

function listed(kind) {
  const args = ['-r', '--filter', './packages/*', 'licenses', 'list', '--json', kind];
  return packages(
    JSON.parse(execFileSync('pnpm', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })),
  );
}

const shipped = () => [...listed('--prod'), ...listed('--dev').filter((p) => EMBEDDED.has(p.name))];

if (import.meta.main) {
  const [command, file] = process.argv.slice(2);
  if (command === 'check') {
    const wrong = refused(shipped());
    for (const { name, version, licence } of wrong)
      console.error(`licences: ${name} ${version} is under ${licence}, which is not on the list`);
    process.exitCode = wrong.length > 0 ? 1 : 0;
  } else if (command === 'write' && file) {
    const [notice, apache] = ['../NOTICE', '../LICENSE'].map((name) =>
      readFileSync(new URL(name, import.meta.url), 'utf8').trim(),
    );
    mkdirSync(dirname(file), { recursive: true });
    const ours = `${notice}\nLicensed under the Apache License, Version 2.0.`;
    writeFileSync(file, notices(shipped(), ours, apache));
  } else {
    console.error('usage: node scripts/licences.mjs check | write <file>');
    process.exitCode = 2;
  }
}
