import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { notices, packages, refused } from './licences.mjs';

const listed = {
  MIT: [{ name: 'two-of', versions: ['2.0.0', '1.0.0'], paths: ['/b', '/a'] }],
  'GPL-3.0-only': [{ name: 'bound', versions: ['1.0.0'], paths: ['/c'] }],
  Unknown: [{ name: 'silent', versions: ['0.1.0'], paths: ['/d'] }],
};

describe('what is shipped', () => {
  it('is every version of every package, each with its own place', () => {
    assert.deepEqual(
      packages(listed).map((p) => `${p.name} ${p.version} ${p.licence} ${p.path}`),
      [
        'bound 1.0.0 GPL-3.0-only /c',
        'silent 0.1.0 Unknown /d',
        'two-of 1.0.0 MIT /a',
        'two-of 2.0.0 MIT /b',
      ],
    );
  });

  it('refuses a licence that is not on the list, and one that is not told', () => {
    assert.deepEqual(
      refused(packages(listed)).map((p) => p.name),
      ['bound', 'silent'],
    );
  });

  it('says where the source of a package under the Mozilla licence is', () => {
    const made = mkdtempSync(join(tmpdir(), 'licences-'));
    try {
      writeFileSync(join(made, 'LICENSE'), 'Mozilla Public License.\n');
      const shipped = [{ name: 'filed', version: '4.0.0', licence: 'MPL-2.0', path: made }];
      assert.deepEqual(refused(shipped), []);
      assert.match(
        notices(shipped, 'ours', ''),
        /filed 4\.0\.0 \(MPL-2\.0\)\n\nIts source is the package filed, version 4\.0\.0, in the npm registry\./,
      );
    } finally {
      rmSync(made, { recursive: true, force: true });
    }
  });

  it('carries each package’s own licence texts, or says it brought none', () => {
    const made = mkdtempSync(join(tmpdir(), 'licences-'));
    try {
      writeFileSync(join(made, 'LICENSE'), 'Copyright the makers of it.\n');
      writeFileSync(join(made, 'NOTICE.md'), 'With thanks.\n');
      writeFileSync(join(made, 'license.js'), 'export {};\n');
      const bare = mkdtempSync(join(made, 'bare-'));
      const readme = mkdtempSync(join(made, 'readme-'));
      writeFileSync(
        join(readme, 'README.md'),
        '# told\n\nUsage.\n\n## License\n\nCopyright its author.\n',
      );
      const text = notices(
        [
          { name: 'kept', version: '1.0.0', licence: 'MIT', path: made },
          { name: 'bare', version: '2.0.0', licence: 'ISC', path: bare },
          { name: 'told', version: '3.0.0', licence: 'MIT', path: readme },
          { name: 'named', version: '4.0.0', licence: 'Apache-2.0', path: bare },
        ],
        'Ours.',
        'The Apache terms.',
      );
      assert.match(text, /^Ours\.\n/);
      assert.match(text, /kept 1\.0\.0 \(MIT\)\n\nCopyright the makers of it\.\n\nWith thanks\./);
      assert.match(text, /bare 2\.0\.0 \(ISC\)\n\nThe package carries no licence text/);
      assert.match(text, /told 3\.0\.0 \(MIT\)\n\n## License\n\nCopyright its author\./);
      assert.match(text, /named 4\.0\.0 \(Apache-2\.0\)\n\nThe Apache terms\./);
      assert.doesNotMatch(text, /export|Usage/);
    } finally {
      rmSync(made, { recursive: true, force: true });
    }
  });
});
