/**
 * Mail as shops, banks, airlines and newsletters write it, for reading on a narrow screen.
 * Every shape ends in words the test looks for, so that none of them can pass by being empty.
 */
export type Shape = { type?: 'text/plain'; body: string };

const TRACKED =
  'https://click.example.com/CL0/https:%2F%2Fshop.example%2Forders%2F48213%2Ftracking%3Futm_source=newsletter%26utm_medium=email/1/0101018f2a9c';
const HASH = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const WORDS = 'Thanks for your order. We will let you know as soon as it is on its way. ';
const THAI = 'คำสั่งซื้อของคุณได้รับการยืนยันแล้ว เราจะจัดส่งภายในสามวันทำการ ';

const times = (count: number, row: (i: number) => string) =>
  Array.from({ length: count }, (_, i) => row(i)).join('');
const picture = (width: number, height: number, more = '') =>
  `<img src="data:image/gif;base64,R0lGODlhAQABAIAAAP///////yH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==" width="${width}" height="${height}" alt="" ${more}>`;
const table = (rows: string, attributes = 'width="600"') =>
  `<table ${attributes} cellpadding="8" cellspacing="0" align="center">${rows}</table>`;
const row = (...cells: string[]) => `<tr>${cells.map((cell) => `<td>${cell}</td>`).join('')}</tr>`;
const link = (address = TRACKED, words = address) => `<a href="${address}">${words}</a>`;
const styled = (css: string, body: string) => `<style>${css}</style>${body}`;
const items = (count = 4) =>
  times(count, (i) => row(`Cotton shirt, size M, colour ${i}`, 'x 1', '฿1,290.00'));

const html: Record<string, string> = {
  'long-link': `<p>Read it at ${link()}</p>`,
  'long-link-unlinked': `<p>Paste this into your browser: ${TRACKED}</p>`,
  'many-long-links': table(times(60, (i) => row(link(`${TRACKED}?row=${i}`)))),
  'link-in-table': table(row('Your receipt:', link())),
  'reset-token': `<p>Reset your password:</p><p>${link(`https://id.example.com/reset?token=${HASH}${HASH}`)}</p>`,
  'receipt-attribute': table(items() + row('Total', '', '฿5,160.00')),
  'receipt-style': table(items(), 'style="width:600px"'),
  'receipt-min-width': table(items(), 'style="min-width:600px"'),
  'receipt-fixed-layout': table(items(), 'style="table-layout:fixed;width:600px"'),
  'nested-tables': table(
    row(table(row(picture(200, 60)), 'width="640"')) + row(table(row(WORDS, WORDS), 'width="640"')),
    'width="660"',
  ),
  'class-width': styled(
    '.container{width:600px;margin:0 auto}.col{width:300px}',
    `<table class="container">${row(`<div class="col">${WORDS}</div>`, `<div class="col">${WORDS}</div>`)}</table>`,
  ),
  'wrapper-min-width': `<div style="min-width:600px"><p>${WORDS}</p></div>`,
  'div-width': `<div style="width:600px;margin:0 auto"><h1>Summer sale</h1><p>${WORDS}</p></div>`,
  'centered-700': `<center>${table(row(WORDS), 'width="700"')}</center>`,
  responsive: styled(
    '@media (max-width:600px){.c{display:block!important;width:100%!important}}',
    table(
      `<tr><td class="c" width="300">${WORDS}</td><td class="c" width="300">${WORDS}</td></tr>`,
    ),
  ),
  'already-fluid': `<div style="max-width:600px;margin:0 auto"><p>${WORDS.repeat(4)}</p>${picture(600, 200, 'style="max-width:100%;height:auto"')}</div>`,
  'wide-picture': `<p>Our new shop</p>${picture(600, 200)}`,
  'very-wide-picture': picture(1200, 400),
  'picture-style-width': picture(800, 300, 'style="width:800px"'),
  'two-columns': table(row(WORDS, WORDS)),
  'three-products': table(
    `<tr>${times(3, (i) => `<td width="200">${picture(200, 200)}<br>Ceramic mug ${i}<br>฿390</td>`)}</tr>`,
  ),
  'button-nowrap': table(
    row(
      `<a href="https://shop.example/confirm" style="display:inline-block;padding:12px 24px;white-space:nowrap;background:#000;color:#fff">Confirm your email address to finish setting up your account</a>`,
    ),
    'width="250"',
  ),
  'nowrap-sentence': `<p style="white-space:nowrap">${WORDS.repeat(2)}</p>`,
  'nobr-line': `<p><nobr>${WORDS.repeat(2)}</nobr></p>`,
  'nowrap-important': styled(
    '.n{white-space:nowrap!important;width:620px!important}',
    `<div class="n">${WORDS}</div>`,
  ),
  'preformatted-log': `<pre>2026-12-01T10:00:00Z  ERROR  worker-7  request 48213 failed after 3 retries: connection reset by peer</pre>`,
  'preformatted-style': `<div style="white-space:pre">Item                          Qty    Price\nWireless keyboard, black        1   ฿1,590.00</div>`,
  'code-block': `<p>A new comment on your change:</p><pre style="white-space:pre;overflow:visible">const total = items.reduce((sum, item) => sum + item.price * item.quantity, 0);</pre>`,
  'label-value': table(
    row('Flight', 'XY 204') + row('Booking reference', 'QK7M2P') + row('Seat', '14C'),
  ),
  'tracking-number': table(row('Tracking number', 'TH0123456789012345678901234567')),
  'six-columns': table(
    row('Date', 'Description', 'Reference', 'Debit', 'Credit', 'Balance') +
      times(4, (i) =>
        row(`0${i + 1} Dec`, 'Card payment', `REF00${i}8812`, '1,200.00', '', '48,210.55'),
      ),
  ),
  'bank-nowrap': table(
    times(4, () =>
      row(
        '<span style="white-space:nowrap">01 December 2026</span>',
        '<span style="white-space:nowrap">Transfer to savings account</span>',
        '<span style="white-space:nowrap">฿12,000.00</span>',
      ),
    ),
  ),
  'footer-unsubscribe': `${table(row(WORDS))}<p style="font-size:11px">Unsubscribe: ${link()}</p>`,
  signature: `<p>Kind regards,</p><p>anongnat.wattanasirikul.accounting@regional-office.example.com</p>`,
  'big-heading': `<h1 style="font-size:44px">Congratulations, internationalisation!</h1>`,
  'big-code': `<p>Your sign-in code</p><p style="font-size:40px;letter-spacing:16px">482913</p>`,
  'thai-newsletter': table(row(`<h2>ข่าวประจำสัปดาห์</h2>${THAI.repeat(4)}`)),
  'thai-receipt': table(
    row('รายการสินค้า', 'จำนวน', 'ราคา') +
      times(3, () => row('เสื้อเชิ้ตผ้าฝ้ายสีขาวขนาดกลาง', '1', '฿1,290.00')),
  ),
  'chinese-newsletter': table(row('您的订单已经确认，我们将在三个工作日内发货。'.repeat(6))),
  'hebrew-newsletter': `<div dir="rtl">${table(row('ההזמנה שלך אושרה ונשלח אותה בקרוב. '.repeat(5)))}</div>`,
  'quoted-chain': `<p>Sounds good.</p>${'<blockquote style="margin:0 0 0 40px;border-left:1px solid #ccc;padding-left:8px">'.repeat(5)}<p>${WORDS}${link()}</p>${'</blockquote>'.repeat(5)}`,
  'office-mail': styled(
    'p.BodyText{margin:0;font-size:11pt}div.Section1{page:Section1}',
    `<div class="Section1"><p class="BodyText">${WORDS}</p><table class="BodyTable" border="1" style="width:468.0pt"><tr><td style="width:156.0pt">Quarter</td><td style="width:156.0pt">Target</td><td style="width:156.0pt">Result</td></tr></table></div>`,
  ),
  'card-share': `<div style="width:520px;border:1px solid #ddd;padding:24px"><p>Sam shared a document with you</p><p>${link('https://docs.example.com/d/1x9KqWm4bTzR7vYpL2nHcE8aJfD5sGuQ0iOk3lPm6rSt/edit?usp=sharing')}</p></div>`,
  'social-avatar': table(
    times(3, () =>
      row(
        picture(48, 48),
        'Priya commented on your photo: what a view!',
        '<a href="https://s.example/v">View</a>',
      ),
    ),
    'width="560"',
  ),
  'order-thumbnails': table(
    times(3, () =>
      row(
        picture(80, 80),
        'Stainless steel water bottle, 750 ml',
        '<span style="white-space:nowrap">฿ 690.00</span>',
      ),
    ),
  ),
  'flight-itinerary': table(
    times(2, () =>
      row('BKK 08:45', 'CNX 10:05', 'XY 108', 'Economy class', 'Confirmed').replaceAll(
        '<td>',
        '<td nowrap>',
      ),
    ),
  ),
  'hotel-booking': `<table width="100%" bgcolor="#eeeeee"><tr><td align="center">${table(row(picture(600, 240)) + row(WORDS), 'width="600" bgcolor="#ffffff"')}</td></tr></table>`,
  'rating-row': table(
    `<tr>${times(10, (i) => `<td width="48" style="border:1px solid #999;text-align:center">${i + 1}</td>`)}</tr>`,
    'width="500"',
  ),
  'file-paths': `<ul><li>/srv/releases/2026-12-01T10-00-00Z/application/node_modules/.cache/build-output.log</li></ul>`,
  checksum: `<dl><dt>sha256</dt><dd>${HASH}</dd></dl>`,
  'checksum-table': table(row('release.tar.gz', HASH)),
  'inline-blocks': `<div style="font-size:0">${times(2, () => `<div style="display:inline-block;width:300px;font-size:14px;vertical-align:top">${WORDS}</div>`)}</div>`,
  floats: `<div style="width:640px"><div style="float:left;width:320px">${WORDS}</div><div style="float:left;width:320px">${WORDS}</div></div><br style="clear:both">`,
  'offset-box': `<div style="position:relative;left:0;width:580px"><p>${WORDS}</p></div>`,
  'column-widths': `<table width="600"><colgroup><col width="400"><col width="200"></colgroup>${row('Plan', 'Monthly')}${row('Storage, 200 GB', '฿99')}</table>`,
  // One line at the sender's width, which fitting turns into several.
  'fixed-height-box': `<div style="width:600px;height:24px;overflow:hidden">${WORDS}</div>`,
  // The same without `overflow`: its lines would run over what follows.
  'fixed-height-open': `<div style="width:600px;height:30px">${WORDS}</div>`,
  'nbsp-sentence': `<p>${'Please check that the invoice we have sent you is correct. '.repeat(3).replaceAll(' ', '&nbsp;')}</p>`,
  'body-min-width': styled('body{min-width:640px}', `<p>${WORDS}</p>`),
  'deep-replies': `${'<blockquote>'.repeat(30)}<p>${WORDS}</p>${'</blockquote>'.repeat(30)}`,
  'short-note': '<p>See you at seven.</p>',
};

const plain: Record<string, string> = {
  'plain-long-link': `Your invoice is ready:\n${TRACKED}\n\nThank you.`,
  'plain-columns': `Item                          Qty    Price\nWireless keyboard, black        1   1,590.00\n${'-'.repeat(70)}`,
  'plain-hash': `sha256 ${HASH}`,
  'plain-thai': THAI.repeat(3),
};

export const SHAPES: Record<string, Shape> = Object.fromEntries([
  ...Object.entries(html).map(([name, body]) => [name, { body: `${body}<p>end of ${name}</p>` }]),
  ...Object.entries(plain).map(([name, body]) => [
    name,
    { type: 'text/plain' as const, body: `${body}\nend of ${name}` },
  ]),
]);
