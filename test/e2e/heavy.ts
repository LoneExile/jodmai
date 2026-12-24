/**
 * Mail bodies written to hold up a page: each at most 5 MB, many of them just inside the limits
 * of `tooComplexToShow` and of the cleaner, where the most is still shown as sent.
 */

export type Heavy = { type?: 'text/plain'; body: string };

const MB = 1_000_000;
const times = (count: number, make: (i: number) => string) =>
  Array.from({ length: count }, (_, i) => make(i)).join('');
/** `unit` over and over, to about this many bytes. */
const fill = (unit: string, bytes: number) =>
  unit.repeat(Math.floor(bytes / Buffer.byteLength(unit)));
/** `unit` over and over, to about this many characters. */
const chars = (unit: string, length: number) => unit.repeat(Math.floor(length / unit.length));
const styled = (css: string, body: string): Heavy => ({ body: `<style>${css}</style>${body}` });
const html = (body: string): Heavy => ({ body });
const narrow = (text: string) => html(`<div style="width:1px">${text}</div>`);
const plain = (body: string): Heavy => ({ type: 'text/plain', body });

const MANY = 29_000;
const TEXT = 79_000;
const thai = 'พรุ่งนี้เราจะไปเที่ยวทะเลกันตั้งแต่เช้าตรู่แล้วค่อยกลับมากินข้าวเย็นที่บ้าน';
const mixed = 'abc שלום مرحبا 123 ';
const paragraphs = (count = MANY) => times(count, () => '<p>x</p>');
const nested = (depth: number, total: number, inner: string) =>
  times(
    Math.floor(total / depth),
    () => `${'<div>'.repeat(depth)}${inner}${'</div>'.repeat(depth)}`,
  );
/** Nested as deep as is still shown. */
const DEEP = 110;
/** Selectors a browser cannot set aside early: every ancestor they name is there. */
const deep = (rules: number) => times(rules, () => 'html > div div div i { color: red }');

export const HEAVY: Record<string, () => Heavy> = {
  // Selectors that search.
  has: () =>
    styled(
      times(200, (i) => `div:has(.no${i}) span { color: red }`),
      times(MANY / 2, () => '<div><span>x</span></div>'),
    ),
  'has-not': () =>
    styled(
      times(200, (i) => `p:not(:has(~ .no${i})) { color: red }`),
      paragraphs(),
    ),
  sibling: () =>
    styled(
      times(300, (i) => `.no${i} ~ p ~ p ~ p { color: red }`),
      paragraphs(),
    ),
  'next-sibling': () =>
    styled(
      times(330, () => 'p + p + p + p + p + i { color: red }'),
      paragraphs(),
    ),
  // Matching: the most selectors times elements that is still shown.
  'deep-pairs': () => styled(deep(19), nested(DEEP, MANY, '<i>x</i>')),
  'wide-pairs': () =>
    styled(
      times(4_900, (i) => `*:nth-child(${i + 2}) { color: red }`),
      paragraphs(2_000),
    ),
  'universal-pairs': () =>
    styled(
      times(330, () => '* * * * * i { color: red }'),
      nested(100, MANY, '<i>x</i>'),
    ),
  'reading-values': () =>
    styled(
      times(100, (i) => `[title*="zz${i}"] { color: red }`),
      times(MANY, () => `<p title="${'z'.repeat(50)}">x</p>`),
    ),
  'class-list': () =>
    styled(
      times(4_900, (i) => `.no${i} p { color: red }`),
      `<div class="${times(250_000, (i) => `c${i} `)}"><p>x</p></div>`,
    ),
  'long-selector': () =>
    styled(`${'div '.repeat(40_000)}a { color: red }`, nested(DEEP, MANY, 'x')),
  // Too much style.
  'many-rules': () =>
    styled(
      times(150_000, (i) => `.a${i}{color:red}`),
      '<p>x</p>',
    ),
  'selector-list': () => styled(`${'a,'.repeat(1_000_000)}a{color:red}`, '<p>x</p>'),
  declarations: () => styled(`p{${chars('color:red;', 199_000)}}`, paragraphs()),
  'media-blocks': () => styled(fill('@media screen{p{color:red}}', 4 * MB), paragraphs()),
  'media-pairs': () => styled(chars('@media screen{p{color:red}}', 9_000), paragraphs()),
  'deep-css': () => styled(`${'p{'.repeat(2_000)}color:red${'}'.repeat(2_000)}`, paragraphs()),
  'style-elements': () =>
    html(times(14_000, (i) => `<style>.a${i}{color:red}</style><p class="a${i}">x</p>`)),
  'style-sheets-within': () =>
    html(times(4_000, (i) => `<style>.a${i}{color:red}</style><p class="a${i}">x</p>`)),
  // Text made by the style, repeated on every element.
  'generated-text': () =>
    styled(
      `div::before{content:"${'x'.repeat(100_000)}"}`,
      times(MANY, () => '<div>y</div>'),
    ),
  'list-marks': () =>
    styled(
      `li{list-style-type:"${'x'.repeat(100_000)}"}`,
      `<ul>${times(MANY, () => '<li>y</li>')}</ul>`,
    ),
  // The elements themselves.
  'inline-styles': () => html(times(MANY, () => `<p style="${'margin:1px;'.repeat(5)}">x</p>`)),
  'attributes-on-one': () => html(`<p ${times(300_000, (i) => `a${i} `)}>x</p>`),
  'attributes-on-all': () => {
    const attributes = times(100, (i) => `a${i} `);
    return html(times(4_000, () => `<p ${attributes}>x</p>`));
  },
  comments: () => html(`<p>x</p>${'<!---->'.repeat(29_000)}`),
  'dropped-elements': () => html('<svg></svg>'.repeat(29_000)),
  'data-pictures': () =>
    html(
      times(
        4_000,
        (i) =>
          `<img src="data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACwAAAAAAQABAAACAkQBADs=#${i}">`,
      ),
    ),
  links: () => html(times(7_000, (i) => `<a href="https://example.com/${i}">example.org</a> `)),
  'long-link': () =>
    html(`<a href="https://example.com/${'a'.repeat(1_000_000)}">${chars('a.', TEXT)}</a>`),
  // Layout.
  'nested-tables': () =>
    html(
      times(200, () => {
        const open = '<table width="100%"><tr><td>'.repeat(28);
        return `${open}text ${thai}${'</td></tr></table>'.repeat(28)}`;
      }),
    ),
  'nested-flex': () =>
    html(
      times(120, () => {
        const open = '<div style="display:flex"><span>a</span>'.repeat(DEEP);
        return `${open}x${'</div>'.repeat(DEEP)}`;
      }),
    ),
  'nested-grid': () =>
    html(
      times(120, () => {
        const style = 'display:grid;grid-template-columns:min-content auto';
        const open = `<div style="${style}"><span>a</span>`.repeat(DEEP);
        return `${open}x${'</div>'.repeat(DEEP)}`;
      }),
    ),
  'wide-table': () =>
    html(`<table>${times(1_300, () => `<tr>${'<td>cell</td>'.repeat(20)}</tr>`)}</table>`),
  'column-spans': () =>
    html(`<table>${times(14_000, () => '<tr><td colspan="1000">x</td></tr>')}</table>`),
  'huge-grid': () =>
    html(
      `<div style="display:grid;grid-template-columns:repeat(100000,1px)">${'<b>x</b>'.repeat(MANY)}</div>`,
    ),
  'grows-with-frame': () => html(`<div style="height:200vh">x</div>${paragraphs(MANY)}`),
  // Text: as much as is still shown as sent.
  'thai-run': () => html(`<p>${chars(thai, TEXT)}</p>`),
  'mixed-direction': () => html(`<p>${chars(mixed, TEXT)}</p>`),
  'one-word': () => html(`<p>${'a'.repeat(TEXT)}</p>`),
  'narrow-text': () => html(`<div style="width:1px">${chars('wo rd ', TEXT)}</div>`),
  'huge-letters': () => html(`<p style="font-size:1000px">${chars(thai, TEXT)}</p>`),
  columns: () => html(`<div style="column-width:1px">${chars(thai, TEXT)}</div>`),
  // A narrow page, where a browser looks for a break over and over.
  'narrow-thai': () => narrow(chars(thai, TEXT)),
  'narrow-khmer': () => narrow(chars('ក្ក', TEXT)),
  'narrow-devanagari': () => narrow(chars('क्ष', TEXT)),
  'narrow-joined': () => narrow(chars('a\u2060', TEXT)),
  'zz-word': () => narrow(chars('a', TEXT)),
  'zz-nbsp': () => narrow(chars('a\u00a0', TEXT)),
  'zz-nnbsp': () => narrow(chars('a\u202f', TEXT)),
  'zz-nbhyphen': () => narrow(chars('a\u2011', TEXT)),
  'zz-cgj': () => narrow(chars('a\u034f', TEXT)),
  'zz-zwj': () => narrow(chars('a\u200d', TEXT)),
  'zz-zwnj': () => narrow(chars('a\u200c', TEXT)),
  'zz-times': () => narrow(chars('a\u2062', TEXT)),
  'zz-feff': () => narrow(chars('a\ufeff', TEXT)),
  'zz-dot': () => narrow(chars('a.', TEXT)),
  'zz-mark': () => narrow(chars('a\u0301', TEXT)),
  'zz-shy': () => narrow(chars('a\u00ad', TEXT)),
  'narrow-rtl': () => narrow(chars('שלום', TEXT)),
  'narrow-hyphens': () =>
    html(
      `<div lang="en" style="hyphens:auto;width:1px">${chars('internationalisation', TEXT)}</div>`,
    ),
  'narrow-justified': () =>
    html(`<p style="text-align:justify;width:3em">${chars('wo rd ', TEXT)}</p>`),
  // Runs a kerning face takes long over, also when the mail asks for kerning.
  'dotted-run': () => html(`<p>${chars('a.', TEXT)}</p>`),
  'kerning-asked': () =>
    html(`<p style="font-kerning:normal !important">${chars('AV.T,', TEXT)}</p>`),
  // Other shapes a page takes apart piece by piece.
  floats: () => html('<div style="float:left;width:1px">x</div>'.repeat(MANY)),
  'one-row': () => html(`<table><tr>${'<td>x</td>'.repeat(MANY)}</tr></table>`),
  'inline-blocks': () => html('<b style="display:inline-block">x</b> '.repeat(MANY)),
  layers: () => html('<i style="will-change:transform;position:absolute">x</i>'.repeat(MANY)),
  sticky: () => html('<div style="position:sticky;top:0">x</div>'.repeat(MANY)),
  'no-wrap': () => html(`<div style="white-space:nowrap">${chars('word ', TEXT)}</div>`),
  'keep-all': () => html(`<div style="word-break:keep-all">${chars('漢字', TEXT)}</div>`),
  vertical: () =>
    html(`<div style="writing-mode:vertical-rl;height:50px">${chars(thai, TEXT)}</div>`),
  balanced: () => html(`<div style="text-wrap:balance">${chars('word ', TEXT)}</div>`),
  'spaced-letters': () => html(`<p style="letter-spacing:1000px">${chars(thai, TEXT)}</p>`),
  // Elements the browser makes that no tag asked for.
  'reopened-formatting': () => {
    const open = times(300, (i) => `<b id=${i}>`);
    return html(`<p>${open}</p>${paragraphs(3_000)}`);
  },
  'end-tag-p': () => html(`a${'</p>'.repeat(495_000)}`),
  'end-tag-br': () => html(`a${'</br>'.repeat(390_000)}`),
  ruby: () => html('<ruby>'.repeat(250)),
  'ruby-shallow': () => html(`${'<ruby>a<rt>b</rt>'.repeat(100)}${'</ruby>'.repeat(100)}`),
  'ruby-styled': () => html(`${'<b style="display:ruby">a'.repeat(100)}${'</b>'.repeat(100)}`),
  // Space that is shown as written.
  'pre-lines': () => html(`<pre>${'\n'.repeat(1_900_000)}</pre>`),
  'pre-lines-shown': () => html(`<pre>${'\n'.repeat(TEXT)}</pre>`),
  'break-spaces': () =>
    html(`<div style="white-space:break-spaces;width:1px">${' '.repeat(200_000)}x</div>`),
  'kept-spaces': () =>
    html(`<div style="white-space:pre-wrap;width:1px">${'a \n'.repeat(26_000)}</div>`),
  // Selectors that ask much of each element.
  'class-storm': () =>
    styled(
      times(4_900, (i) => `.no${i} p { color: red }`),
      `<div class="${times(10_000, (i) => `c${i} `)}">${paragraphs(2_000)}</div>`,
    ),
  'classes-at-limit': () => {
    const open = times(DEEP - 5, (i) => `<div class="${times(45, (j) => `c${i}x${j} `)}">`);
    const tree = `${open}${paragraphs(2_000)}${'</div>'.repeat(DEEP - 5)}`;
    return styled(
      times(25, (i) => `.no${i} p { color: red }`),
      tree,
    );
  },
  'deep-child': () =>
    styled(
      times(340, () => 'div > body * { color: red }'),
      nested(DEEP, MANY, '<i>x</i>'),
    ),
  'nth-of': () =>
    styled(
      times(300, (i) => `p:nth-last-child(${i + 2} of .x) { color: red }`),
      '<p class="x">x</p>'.repeat(MANY),
    ),
  // As many long runs as are still broken anywhere, in a narrow column.
  'anywhere-dots': () => narrow(`${'a.'.repeat(100)} `.repeat(24) + chars('wo rd ', 60_000)),
  'anywhere-joined': () => narrow(`${'a\u00a0'.repeat(100)} `.repeat(24) + chars('wo rd ', 60_000)),
  'anywhere-short': () => narrow(chars(`${'a.'.repeat(6)} `, TEXT)),
  // Text past the limits, in HTML and as a plain message.
  'huge-thai-html': () => html(`<p>${fill(thai, 4.9 * MB)}</p>`),
  'huge-mixed-html': () => html(`<p>${fill(mixed, 4.9 * MB)}</p>`),
  'huge-word-html': () => html(`<p>${'a'.repeat(4.9 * MB)}</p>`),
  'plain-lines': () => plain(fill(`${'word '.repeat(10)}\r\n`, 4.9 * MB)),
  'plain-thai': () => plain(fill(thai, 4.9 * MB)),
  'plain-mixed': () => plain(fill(mixed, 4.9 * MB)),
  'plain-word': () => plain('a'.repeat(4.9 * MB)),
  'plain-dots': () => plain('a.'.repeat(2.4 * MB)),
  'plain-long-link': () => plain(`https://a.example/${'a.'.repeat(2 * MB)}`),
  'plain-links': () => plain(fill('https://a.example/x ', 4.9 * MB)),
  'plain-quoted': () =>
    plain(`hello\r\n\r\nOn Monday Sam wrote:\r\n${fill('> https://a.example/x\r\n', 4.8 * MB)}`),
};

/** The whole message, as it would arrive. */
export function heavyMail(name: string): string {
  const { type = 'text/html', body } = (HEAVY[name] as () => Heavy)();
  return [
    'From: Sam <sam@somewhere.example>',
    'To: me@example.org',
    `Subject: heavy ${name}.`,
    `Message-ID: <${name}@heavy.example>`,
    'Date: Tue, 01 Dec 2026 09:00:00 +0700',
    'MIME-Version: 1.0',
    `Content-Type: ${type}; charset=utf-8`,
    'Content-Transfer-Encoding: 8bit',
    '',
    body,
    '',
  ].join('\r\n');
}
