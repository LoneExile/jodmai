/** A line of addresses being written: each one a chip once it reads as an address. */
import { parseAddress } from '@jodmai/core/address';
import type { Recipient } from '@jodmai/core/api';
import type { Addr } from '@jodmai/core/types';
import { X } from 'lucide-react';
import { type ClipboardEvent, type KeyboardEvent, type Ref, useId } from 'react';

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
  const commit = (input: string) => {
    const { found, rest } = readAddresses(input);
    onChange(addAddresses(value, found), rest);
  };
  const pressed = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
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
        <li className="min-w-12 flex-1">
          <input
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
        </li>
      </ul>
    </div>
  );
}
