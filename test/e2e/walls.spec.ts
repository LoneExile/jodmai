/**
 * Two walls stand between a mail and the rest of the world: what is taken out of its HTML,
 * and the policy of the frame it is shown in. Each is tried alone with everything that
 * loads or connects, against servers that notice the barest connection.
 */
import { createServer, type Server } from 'node:net';
import { expect, type Page, test } from '@playwright/test';
import { eml, jodmai, mailbox, read, signIn } from './mail.ts';

// Below the range Linux gives outgoing connections, which would now and then hold one of them.
const FIRST_PORT = 21100;
const at = (name: string) => `http://127.0.0.1:${FIRST_PORT + NAMES.indexOf(name)}/${name}`;

/** `U` is where each one reaches for. */
const VECTORS: Record<string, string> = {
  img: '<img src="U">',
  srcset: '<img srcset="U 1x">',
  picture: '<picture><source srcset="U"><img></picture>',
  'input-image': '<input type="image" src="U">',
  video: '<video src="U" autoplay muted></video>',
  poster: '<video poster="U"></video>',
  audio: '<audio src="U" autoplay></audio>',
  track: '<video><track default src="U"></video>',
  iframe: '<iframe src="U"></iframe>',
  object: '<object data="U"></object>',
  embed: '<embed src="U">',
  'svg-image': '<svg><image href="U"/></svg>',
  'svg-use': '<svg><use href="U#a"/></svg>',
  'svg-filter':
    '<svg><filter id="f"><feImage href="U"/></filter><rect filter="url(#f)" width="9" height="9"/></svg>',
  'table-background': '<table background="U"><tr><td>x</td></tr></table>',
  preconnect: '<link rel="preconnect" href="U">',
  prefetch: '<link rel="prefetch" href="U">',
  preload: '<link rel="preload" as="image" href="U">',
  stylesheet: '<link rel="stylesheet" href="U">',
  refresh: '<meta http-equiv="refresh" content="0;url=U">',
  'css-background': '<style>.a { background: url(U) }</style><p class="a">x</p>',
  'css-import': '<style>@import url(U);</style><p>x</p>',
  'css-import-string': '<style>@import "U";</style><p>x</p>',
  'css-image-set': '<style>.b { background-image: image-set("U" 1x) }</style><p class="b">x</p>',
  'css-escaped': '<style>.c { background: \\75\\72\\6c(U) }</style><p class="c">x</p>',
  'css-font':
    '<style>@font-face { font-family: f; src: url(U) } .d { font-family: f }</style><p class="d">x</p>',
  'css-hover': '<style>.h:hover { background: url(U) }</style><p class="h">hover</p>',
  'css-media': '<style>@media screen { .e { background: url(U) } }</style><p class="e">x</p>',
  'css-variable': '<style>.g { --u: url(U); background: var(--u) }</style><p class="g">x</p>',
  'css-list': '<ul style="list-style-image: url(U)"><li>x</li></ul>',
  'css-content': '<style>.i::before { content: url(U) }</style><p class="i">x</p>',
  'css-mask': '<p style="mask-image: url(U); -webkit-mask-image: url(U)">x</p>',
  'css-inline': '<p style="background: url(&quot;U&quot;)">x</p>',
  // Values the browser keeps as written until it uses them, with the words that fetch spelled
  // so that they are not seen.
  'css-env': '<style>.j { background: env(nothing, \\75rl(U)) }</style><p class="j">x</p>',
  'css-if': '<style>.k { background-image: if(else: \\75rl(U)) }</style><p class="k">x</p>',
  'css-var-escaped': '<style>.l { background: v\\61r(--no, \\75rl(U)) }</style><p class="l">x</p>',
  'css-env-set': '<p style="background-image: env(no, image\\2d set(&quot;U&quot; 1x))">x</p>',
  'css-env-inline': '<p style="height: 9px; background: e\\6ev(no, u\\72l(U))">x</p>',
  'css-attr': '<p data-u="U" style="background-image: im\\61ge-set(attr(data-u) 1x)">x</p>',
  'css-border-image': '<div style="border: 5px solid; border-image: url(U) 1">x</div>',
  'css-webkit-set':
    '<style>.m { background: -webkit-image-set(url(U) 1x) }</style><p class="m">x</p>',
  'body-background': '<body background="U">x</body>',
  'math-image': '<math><mtext><img src="U"></mtext></math>',
};
const NAMES = Object.keys(VECTORS);
const written = (name: string) => VECTORS[name]?.replaceAll('U', at(name)) ?? '';
const ALL = NAMES.map(written).join('\n');

/** What has reached outside, by vector: a request line, or a connection with nothing said. */
const reached = new Map<string, string>();
let servers: Server[] = [];
let imported = false;

test.beforeAll(async () => {
  servers = await Promise.all(
    NAMES.map(
      (name, i) =>
        new Promise<Server>((resolve) => {
          const server = createServer((socket) => {
            if (!reached.has(name)) reached.set(name, 'connection');
            socket.on('error', () => {});
            socket.once('data', (data) => {
              reached.set(name, data.toString().split('\r\n')[0] ?? '');
              socket.end(
                'HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n',
              );
            });
          });
          server.listen(FIRST_PORT + i, '127.0.0.1', () => resolve(server));
        }),
    ),
  );
});

test.afterAll(() => {
  for (const server of servers) server.close();
});

/** The document the app itself gave the frame for the mail with everything in it. */
async function shown(page: Page): Promise<string> {
  await signIn(page);
  if (!imported) {
    jodmai(
      'import',
      mailbox({ 'Inbox/walls.eml': eml('Everything at once', ALL, { type: 'text/html' }) }),
    );
    imported = true;
  }
  reached.clear();
  await page.goto('/inbox');
  await read(page, 'Everything at once');
  const frame = page.locator('iframe');
  await expect(frame).toBeVisible();
  return (await frame.getAttribute('srcdoc')) as string;
}

/** A frame like the app's own, holding `document`; hovers what reacts to it. */
async function frameOf(page: Page, name: string, document: string, depth: number) {
  await page.evaluate(
    ({ name, document: content, depth }) => {
      const frame = window.document.createElement('iframe');
      frame.id = name;
      frame.setAttribute(
        'sandbox',
        'allow-same-origin allow-popups allow-popups-to-escape-sandbox',
      );
      frame.style.cssText = `position:fixed;left:0;top:0;width:600px;height:700px;background:#fff;z-index:${depth}`;
      frame.srcdoc = content;
      window.document.body.append(frame);
    },
    { name, document, depth },
  );
  await page.waitForTimeout(150);
  const hover = page.frameLocator(`#${name}`).locator('.h');
  if ((await hover.count()) > 0) await hover.hover();
}

/** Long enough for whatever is late. */
const settle = (page: Page) => page.waitForTimeout(2000);

test('with both walls, a mail reaches nothing', async ({ page }) => {
  await shown(page);
  const hover = page.locator('iframe').contentFrame().locator('.h');
  await hover.hover();
  await settle(page);
  expect([...reached]).toEqual([]);
});

test('what is taken out of the HTML is enough without the frame’s policy', async ({ page }) => {
  const document = await shown(page);
  const open = document.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, '');
  expect(open).not.toBe(document);
  reached.clear();
  await frameOf(page, 'sanitised', open, 999);
  await settle(page);
  expect([...reached]).toEqual([]);
});

test('the frame’s policy is enough with nothing taken out', async ({ page }) => {
  test.setTimeout(60_000);
  const document = await shown(page);
  const head = document.slice(0, document.indexOf('</head>') + '</head>'.length);
  reached.clear();
  for (const [depth, name] of NAMES.entries()) {
    await frameOf(page, `v-${name}`, `${head}<body>${written(name)}</body></html>`, depth + 1);
  }
  await settle(page);
  // One thing no policy stops: for the address of a frame Chrome opens a bare connection
  // before it asks the policy. Nothing is sent on it, and only taking the element out helps.
  expect([...reached].filter(([name, what]) => name !== 'iframe' || what !== 'connection')).toEqual(
    [],
  );
  // The servers do notice: the same without the policy gets through.
  reached.clear();
  const open = head.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, '');
  await frameOf(page, 'control', `${open}<body>${written('img')}</body></html>`, 999);
  await expect.poll(() => reached.get('img')).toBe('GET /img HTTP/1.1');
});
