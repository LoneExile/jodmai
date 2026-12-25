import { defuse, forwarded } from '@jodmai/core/defuse';
import { describe, expect, it } from 'vitest';

const T = 'https://evil.example/x';
/** Nothing left that a browser would follow or send to. */
const followable = /<area\b|<base\b|<meta\b|\b(href|action|formaction|ping|srcdoc)\s*=/i;

describe('defuse', () => {
  it.each([
    ['a link', `<a href="${T}">Verify</a>`],
    ['an upper-case one', `<A HREF="${T}">Verify</A>`],
    ['one spelled with entities', `<a href="&#x68;ttps://evil.example/x">Verify</a>`],
    [
      'a picture map',
      `<img usemap="#m" src="cid:a"><map name="m"><area href="${T}" shape="rect"></map>`,
    ],
    ['a form', `<form action="${T}"><button formaction="${T}">Send</button></form>`],
    ['one in a drawing', `<svg><a xlink:href="${T}"><text>go</text></a></svg>`],
    ['one in a formula', `<math><mtext href="${T}">go</mtext></math>`],
    ['one only a parser without scripts sees', `<noscript><a href="${T}">go</a></noscript>`],
    ['one in a template', `<template><a href="${T}">go</a></template>`],
    ['a refresh', `<meta http-equiv="refresh" content="0;url=${T}">`],
    ['a base address', `<head><base href="${T}/"></head><a href="y">go</a>`],
    ['a pinged one', `<a ping="${T}" href="${T}">go</a>`],
    ['one a foreign mix hides', `<svg></p><style><a href="${T}">`],
    ['one in a frame of its own', `<iframe srcdoc="&lt;a href=${T}&gt;go&lt;/a&gt;"></iframe>`],
  ])('takes the target out of %s', (_what, html) => {
    // What is left as the words of a style sheet is no tag to anybody.
    expect(defuse(html).html.replace(/<style>[\s\S]*?<\/style>/g, '')).not.toMatch(followable);
  });

  it('says where each link went, by its words', () => {
    const { links, html } = defuse(
      `<p><a href="${T}">Verify my <b>password</b></a> or <a href="mailto:a@evil.example">write</a></p>`,
    );
    expect(links).toEqual([
      { text: 'Verify my password', target: T },
      { text: 'write', target: 'mailto:a@evil.example' },
    ]);
    // Still there to read, and no longer a link.
    expect(html).toContain('Verify my <b>password</b>');
    expect(html).not.toContain('<a');
    expect(html).toContain('class="jm-off"');
  });

  it('keeps the rest of the mail', () => {
    const { html } = defuse(
      '<style>.x{color:red}</style><table><tr><td class="x"><img src="cid:a">Hi</td></tr></table>',
    );
    expect(html).toContain('<style>.x{color:red}</style>');
    expect(html).toContain('<td class="x"><img src="cid:a">Hi</td>');
  });

  it('lists a target once, and only so many', () => {
    const many = Array.from({ length: 200 }, (_, i) => `<a href="${T}/${i % 100}">go</a>`).join('');
    expect(defuse(many).links).toHaveLength(50);
    expect(defuse(many).more).toBe(50);
  });

  it('takes about as long as the mail is big', () => {
    const started = performance.now();
    defuse('<b><a href=x>'.repeat(20_000));
    expect(performance.now() - started).toBeLessThan(2000);
  });

  // Removed one at a time, each from a list of all its siblings, these would take the square.
  it('takes out hundreds of thousands of comments in one pass', () => {
    const started = performance.now();
    const { html } = defuse(`<p>words</p>${'<!---->'.repeat(200_000)}`);
    expect(performance.now() - started).toBeLessThan(2000);
    expect(html).toBe('<html><head></head><body><p>words</p></body></html>');
  });
});

describe('forwarded', () => {
  const mail =
    '<html style="display:none"><head><title>t</title><meta http-equiv="refresh" content="0"><style>p{}</style></head>' +
    '<body style="color:red" bgcolor="#eeeeee" dir="rtl" onload="x()">' +
    '<p style="margin:0" background="https://example.net/b.gif">Hello</p>' +
    '<img src="cid:one@x" srcset="https://example.net/2x.png 2x" alt="one">' +
    '<img src="https://example.net/px.gif"><video poster="https://example.net/p.jpg"></video>' +
    '<script>x()</script><!--<style>div{display:none}</style>--></body></html>';

  it('puts the body in a box of its own, without anything that speaks for the whole message', () => {
    const out = forwarded(mail, false);
    expect(out.startsWith('<div style="position:relative;overflow:hidden;contain:paint;')).toBe(
      true,
    );
    expect(out).toContain('<div style="background-color:#eeeeee;color:red" dir="rtl">');
    expect(out).toContain('<p style="margin:0" background="https://example.net/b.gif">Hello</p>');
    expect(out).toContain('https://example.net/px.gif');
    expect(out).not.toMatch(/<style|<script|<meta|<title|<html|<body|<!--|onload/);
  });

  it('of a suspicious one keeps no styling and nothing that is fetched', () => {
    const out = forwarded(mail, true);
    expect(out).toContain('<p>Hello</p><img src="cid:one@x" alt="one">');
    expect(out).not.toContain('example.net');
    expect(out).not.toContain('color:red');
  });
});
