/** A line of addresses being written: each one a chip once it reads as an address. */
import { parseAddress } from '@jodmai/core/address';
import type { Recipient } from '@jodmai/core/api';
import type { Addr } from '@jodmai/core/types';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { X } from 'lucide-react';
import {
  type ClipboardEvent,
  type KeyboardEvent,
  type Ref,
  useDeferredValue,
  useId,
  useState,
} from 'react';
import { suggestPeople } from '../api/people.ts';
import { Avatar } from '../views/desk/Avatar.tsx';

/** At commas, semicolons and line ends that are not inside a quoted name. */
function between(input: string): string[] {
  const parts: string[] = [];
  let quoted = false;
  let from = 0;
  for (let i = 0; i < input.length; i++) {
    const at = input[i] as string;
    if (at === '"') quoted = !quoted;
    else if (!quoted && ',;\n'.includes(at)) {
      parts.push(input.slice(from, i));
      from = i + 1;
    }
  }
  return [...parts, input.slice(from)];
}

/** The addresses in what was typed or pasted, and what among it is none. */
export function readAddresses(input: string): { found: Addr[]; rest: string } {
  const found: Addr[] = [];
  const rest: string[] = [];
  for (const part of between(input)) {
    if (!part.trim()) continue;
    const one = parseAddress(part.trim());
    if (one) found.push(one);
    else rest.push(part.trim());
  }
  return { found, rest: rest.join(', ') };
}

/**
 * What a line of text calls a recipient: somebody the owner knows by name, anyone else by
 * address, for a name is whatever its bearer chose. A name that reads as an address (a
 * full-width @ reads as one too) never stands for one.
 */
export const called = (one: Recipient) =>
  one.known && one.name && !one.name.normalize('NFKC').includes('@') ? one.name : one.address;

/** Strangers come first, so that it is not they who are out of sight. */
const named = (list: Recipient[]) =>
  [...list.filter((one) => !one.known), ...list.filter((one) => one.known)].map(called);

/** Everyone a mail is for. */
export function allNames(list: Recipient[]): string {
  const names = named(list);
  const last = names.pop() ?? '';
  return names.length > 0 ? `${names.join(', ')} and ${last}` : last;
}

/** Who a mail is for, in a few words. */
export function inWords(list: Recipient[]): string {
  const names = named(list);
  return names.length > 2 ? `${names[0]} and ${names.length - 1} others` : names.join(' and ');
}

/** The list with those added that are not in it yet. */
export function addAddresses(list: Addr[], more: Addr[]): Addr[] {
  const seen = new Set(list.map((one) => one.address.toLowerCase()));
  return [
    ...list,
    ...more.filter((one) => {
      const key = one.address.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }),
  ];
}

/**
 * The people the typed text may mean, under the line. The first is marked, for Enter or Tab;
 * arrows move, Escape puts the list away. Typed out as an address, the text stands for itself.
 */
function useSuggestions(typed: string, chosen: Addr[]) {
  const asked = useDeferredValue(typed.trim());
  const [marked, setMarked] = useState(0);
  const [shut, setShut] = useState('');
  const found = useQuery({
    queryKey: ['suggest', asked],
    queryFn: () => suggestPeople(asked),
    enabled: asked !== '',
    placeholderData: keepPreviousData,
  });
  const taken = new Set(chosen.map((one) => one.address.toLowerCase()));
  const list =
    typed.trim() && typed !== shut
      ? (found.data ?? []).filter((one) => !taken.has(one.address.toLowerCase()))
      : [];
  const at = Math.min(marked, list.length - 1);
  return {
    list,
    at,
    /** The list answers what is typed now, and not what stood there a moment ago. */
    current: asked === typed.trim() && !found.isPlaceholderData,
    move: (by: number) => setMarked((at + by + list.length) % list.length),
    close: () => setShut(typed),
    reset: () => setMarked(0),
  };
}

type Props = {
  label: string;
  value: Addr[];
  /** What is typed and not yet a chip. */
  typed: string;
  disabled?: boolean;
  /** Keeps the line's end free for a button laid over it. */
  short?: boolean;
  onChange(value: Addr[], typed: string): void;
  ref?: Ref<HTMLInputElement>;
};

export function Recipients({ label, value, typed, disabled, short, onChange, ref }: Props) {
  const id = useId();
  const suggested = useSuggestions(typed, value);
  const commit = (input: string) => {
    const { found, rest } = readAddresses(input);
    onChange(addAddresses(value, found), rest);
  };
  const pick = (one: Addr) => {
    suggested.reset();
    onChange(addAddresses(value, [one]), '');
  };
  const pressed = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
    const marked = suggested.list[suggested.at];
    if (marked) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        return suggested.move(event.key === 'ArrowDown' ? 1 : -1);
      }
      // Marked as handled, so that the window being written in stays open.
      if (event.key === 'Escape') {
        event.preventDefault();
        return suggested.close();
      }
      const takes = event.key === 'Enter' || event.key === 'Tab';
      if (takes && suggested.current && !readAddresses(typed).found.length) {
        event.preventDefault();
        return pick(marked);
      }
    }
    if ((event.key === 'Enter' || event.key === ',' || event.key === ';') && typed.trim()) {
      event.preventDefault();
      commit(typed);
    } else if (event.key === 'Backspace' && !typed && value.length > 0) {
      onChange(value.slice(0, -1), '');
    }
  };
  const pasted = (event: ClipboardEvent<HTMLInputElement>) => {
    const text = event.clipboardData.getData('text');
    if (!readAddresses(text).found.length) return;
    event.preventDefault();
    commit(typed ? `${typed}, ${text}` : text);
  };
  return (
    <div
      className={`flex min-h-12 items-start gap-2 border-b border-line py-2 pl-4 ${short ? 'pr-12' : 'pr-4'}`}
    >
      <label htmlFor={id} className="w-14 shrink-0 pt-1.5 text-small text-text-muted">
        {label}
      </label>
      <ul className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
        {value.map((one) => (
          <li
            key={one.address}
            className="flex max-w-full items-center gap-1.5 rounded-2xl border border-line bg-bg-subtle py-0.5 pr-1 pl-3 text-small"
          >
            {/* The address is always whole and in sight: a name is whatever its sender chose,
                so it is the name that is cut short, and the address takes a line of its own
                where both do not fit. */}
            <span className="flex min-w-0 flex-wrap gap-x-1.5">
              {one.name && <span className="max-w-full truncate">{one.name}</span>}
              <span className={`min-w-0 break-all ${one.name ? 'text-text-muted' : ''}`}>
                {one.address}
              </span>
            </span>
            <button
              type="button"
              aria-label={`Remove ${one.address}`}
              disabled={disabled}
              onClick={() =>
                onChange(
                  value.filter((other) => other !== one),
                  typed,
                )
              }
              className="flex size-6 shrink-0 items-center justify-center rounded-full text-text-muted hover:bg-bg-hover pointer-coarse:size-8"
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          </li>
        ))}
        <li className="relative min-w-12 flex-1">
          <input
            role="combobox"
            aria-expanded={suggested.list.length > 0}
            aria-controls={`${id}-people`}
            aria-autocomplete="list"
            aria-activedescendant={
              suggested.list.length > 0 ? `${id}-person-${suggested.at}` : undefined
            }
            id={id}
            ref={ref}
            type="text"
            inputMode="email"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            disabled={disabled}
            value={typed}
            onChange={(event) => onChange(value, event.target.value)}
            onKeyDown={pressed}
            onPaste={pasted}
            onBlur={() => typed.trim() && commit(typed)}
            className="h-8 w-full bg-transparent text-body outline-none pointer-coarse:h-10"
          />
          <div
            id={`${id}-people`}
            role="listbox"
            aria-label="People"
            hidden={suggested.list.length === 0}
            className="absolute top-full left-0 z-10 mt-1 w-90 max-w-[80vw] rounded-lg border border-line bg-bg p-1 shadow-lg"
          >
            {suggested.list.map((one, i) => (
              <div
                key={one.address}
                id={`${id}-person-${i}`}
                role="option"
                tabIndex={-1}
                aria-selected={i === suggested.at}
                // Before the field loses the focus and takes the typed text as it is.
                onMouseDown={(event) => {
                  event.preventDefault();
                  pick(one);
                }}
                className="flex cursor-pointer items-center gap-3 rounded-md p-2 hover:bg-bg-hover aria-selected:bg-bg-subtle"
              >
                <Avatar name={one.name ?? one.address} />
                <span className="min-w-0">
                  {one.name && (
                    <span className="block truncate text-small font-semibold">{one.name}</span>
                  )}
                  <span className="block break-all text-caption text-text-muted">
                    {one.address}
                  </span>
                </span>
              </div>
            ))}
          </div>
        </li>
      </ul>
    </div>
  );
}
