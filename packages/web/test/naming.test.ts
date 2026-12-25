import type { ChatMember } from '@jodmai/core/api';
import { describe, expect, it } from 'vitest';
import { chatTitle, shortName } from '../src/views/talk/naming.ts';

const member = (name: string, address: string): ChatMember => ({
  personId: address,
  name,
  address,
  known: true,
  notify: null,
  blocked: false,
});

describe('names in a conversation', () => {
  it('keeps a comma of a name out of how several are listed', () => {
    const somchai = member('Somchai, Unit 4', 'somchai@example.com');
    expect(shortName(somchai)).toBe('Somchai');
    const both = {
      kind: 'group' as const,
      members: [somchai, member('Noi Srisai', 'noi@example.com')],
      list: undefined,
    };
    expect(chatTitle(both, true, ' and ')).toBe('Somchai and Noi');
    expect(chatTitle(both, true)).toBe('Somchai, Noi');
    // One person alone goes by the whole name.
    expect(chatTitle({ kind: 'direct', members: [somchai], list: undefined }, true)).toBe(
      'Somchai, Unit 4',
    );
  });
});
