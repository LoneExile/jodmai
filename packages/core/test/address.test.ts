import { addressKey, parseAddress } from '@jodmai/core/address';
import { describe, expect, it } from 'vitest';

describe('parseAddress', () => {
  it('keeps the address as written and reads the display name', () => {
    expect(parseAddress('Noi Sukjai <Noi.S@Example.COM>')).toEqual({
      address: 'Noi.S@Example.COM',
      name: 'Noi Sukjai',
    });
    expect(parseAddress('  bob@example.org ')).toEqual({ address: 'bob@example.org' });
    expect(parseAddress('"Lee, Ann" <ann@example.net>')).toEqual({
      address: 'ann@example.net',
      name: 'Lee, Ann',
    });
    expect(parseAddress('สมชาย <chai@บริษัท.example>')).toEqual({
      address: 'chai@บริษัท.example',
      name: 'สมชาย',
    });
  });

  it.each([
    '',
    'just a name',
    '@example.com',
    'bob@',
    'a@b@example.com',
    'a b@example.com',
    'a@example.com, b@example.com',
    'friends: a@example.com, b@example.com;',
    'x@example.com\r\nBcc: y@example.com',
  ])('refuses %j', (input) => {
    expect(parseAddress(input)).toBeNull();
  });
});

describe('addressKey', () => {
  it('lowercases, writes the domain in punycode and drops the trailing dot', () => {
    expect(addressKey(' Bob@BÜCHER.example. ')).toBe('bob@xn--bcher-kva.example');
    expect(parseAddress(' Bob@BÜCHER.example. ')?.address).toBe('Bob@BÜCHER.example.');
  });

  it('gives both spellings of one domain the same key', () => {
    expect(addressKey('a@xn--bcher-kva.example')).toBe(addressKey('a@bücher.example'));
  });

  it('does not decode an ASCII domain into another one', () => {
    expect(addressKey('friend@%65xample.com')).toBe('friend@%65xample.com');
    expect(addressKey('friend@ü%2f.example.com')).toBe('friend@ü%2f.example.com');
    expect(addressKey('friend@0x7f.1')).toBe('friend@0x7f.1');
  });

  it('leaves text without a domain alone apart from case', () => {
    expect(addressKey(' MAILER-DAEMON ')).toBe('mailer-daemon');
  });
});
