/**
 * What the keyboard reaches from anywhere in the mail: `?` lists the keys, Ctrl or Cmd with K
 * asks where to go or what to do.
 */
import { X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { useLayout } from '../layout.tsx';
import { navigate } from '../navigate.ts';
import { chooseTheme, THEMES, type Theme } from '../theme.ts';
import { held, TYPING, useKeys } from '../views/desk/keys.ts';
import { Button } from './Button.tsx';
import { useCompose } from './ComposeProvider.tsx';
import { focusSearch } from './SearchField.tsx';

const KEYS = [
  [
    'Move',
    [
      ['Next mail', 'J'],
      ['Previous mail', 'K'],
      ['Open', 'Enter'],
      ['Go to inbox', 'G', 'I'],
      ['Search', '/'],
      ['Commands', 'Ctrl', 'K'],
    ],
  ],
  [
    'Act',
    [
      ['Archive', 'E'],
      ['Move to bin', '#'],
      ['Star', 'S'],
      ['Mark unread', 'U'],
      ['Undo', 'Z'],
      ['Switch layout', 'G', 'L'],
    ],
  ],
  [
    'Write',
    [
      ['New mail', 'C'],
      ['Reply', 'R'],
      ['Reply to all', 'A'],
      ['Forward', 'F'],
      ['Send', 'Ctrl', 'Enter'],
      ['This help', '?'],
    ],
  ],
] as const;

type Command = { name: string; run: () => void };

/** A window over the page; Escape and its own button close it. */
function Window({
  label,
  onClose,
  children,
  className = '',
}: {
  label: string;
  onClose: () => void;
  children: React.ReactNode;
  className?: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog
      ref={dialog}
      aria-label={label}
      onClose={onClose}
      className={`m-auto max-h-[85dvh] w-[min(56rem,calc(100vw-1.5rem))] overflow-y-auto rounded-2xl border border-line bg-bg p-6 text-text shadow-2xl backdrop:bg-black/40 ${className}`}
    >
      {children}
    </dialog>
  );
}

function Help({ onClose }: { onClose: () => void }) {
  return (
    <Window label="Keyboard" onClose={onClose}>
      <div className="mb-4 flex items-center justify-between">
        <h2 className="text-title font-bold">Keyboard</h2>
        <Button variant="quiet" aria-label="Close" onClick={onClose}>
          <X className="size-5" aria-hidden="true" />
        </Button>
      </div>
      <div className="grid gap-6 md:grid-cols-3">
        {KEYS.map(([group, keys]) => (
          <section key={group} aria-label={group}>
            <h3 className="mb-2 font-semibold">{group}</h3>
            <dl>
              {keys.map(([name, ...pressed]) => (
                <div key={name} className="flex items-center justify-between gap-3 py-1.5">
                  <dt>{name}</dt>
                  <dd className="flex gap-2">
                    {pressed.map((key) => (
                      <kbd
                        key={key}
                        className="min-w-6 rounded-md border border-line-strong bg-bg-subtle px-1.5 text-center font-sans text-caption font-semibold"
                      >
                        {key}
                      </kbd>
                    ))}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </Window>
  );
}

function Palette({ commands, onClose }: { commands: Command[]; onClose: () => void }) {
  const id = useId();
  const [typed, setTyped] = useState('');
  const [marked, setMarked] = useState(0);
  const words = typed.toLowerCase().split(/\s+/).filter(Boolean);
  const found = commands.filter((one) =>
    words.every((word) => one.name.toLowerCase().includes(word)),
  );
  const at = Math.min(marked, found.length - 1);
  const run = (command: Command | undefined) => {
    if (!command) return;
    onClose();
    // After the window has given the focus back, so that what runs may take it.
    requestAnimationFrame(command.run);
  };
  return (
    <Window label="Commands" onClose={onClose} className="max-w-xl p-3">
      <input
        role="combobox"
        aria-expanded="true"
        aria-controls={id}
        aria-activedescendant={at >= 0 ? `${id}-${at}` : undefined}
        aria-label="Command"
        placeholder="Where to, or what to do"
        value={typed}
        onChange={(event) => {
          setTyped(event.target.value);
          setMarked(0);
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            const by = event.key === 'ArrowDown' ? 1 : -1;
            if (found.length > 0) setMarked((at + by + found.length) % found.length);
          } else if (event.key === 'Enter') {
            event.preventDefault();
            run(found[at]);
          }
        }}
        className="mb-2 h-11 w-full rounded-md border border-line-strong bg-bg-raised px-3 text-body"
      />
      <div id={id} role="listbox" aria-label="Commands">
        {found.map((one, i) => (
          <div
            key={one.name}
            id={`${id}-${i}`}
            role="option"
            tabIndex={-1}
            aria-selected={i === at}
            onClick={() => run(one)}
            onKeyDown={(event) => event.key === 'Enter' && run(one)}
            onMouseEnter={() => setMarked(i)}
            className="cursor-pointer rounded-md px-3 py-2 aria-selected:bg-bg-selected"
          >
            {one.name}
          </div>
        ))}
        {found.length === 0 && <p className="px-3 py-2 text-text-muted">Nothing by that name.</p>}
      </div>
    </Window>
  );
}

const DESK = [
  ['Inbox', '/inbox'],
  ['Starred', '/starred'],
  ['Sent', '/sent'],
  ['Drafts', '/drafts'],
  ['Archive', '/archive'],
  ['Updates', '/updates'],
  ['Spam', '/junk'],
  ['Bin', '/trash'],
] as const;
const TALK = [
  ['People', '/talk/people'],
  ['Updates', '/talk/updates'],
  ['New senders', '/talk/new'],
  ['Drafts', '/talk/drafts'],
  ['Sent', '/talk/sent'],
  ['Archive', '/talk/archive'],
  ['Spam', '/talk/junk'],
  ['Bin', '/talk/trash'],
] as const;

export function Shortcuts() {
  const compose = useCompose();
  const { layout, choose } = useLayout();
  const [open, setOpen] = useState<'help' | 'palette' | null>(null);
  useKeys({ '?': () => setOpen('help') });
  useEffect(() => {
    const pressed = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.key.toLowerCase() !== 'k') {
        return;
      }
      if ((event.target as Element).closest?.(TYPING) || held()) return;
      event.preventDefault();
      setOpen('palette');
    };
    window.addEventListener('keydown', pressed);
    return () => window.removeEventListener('keydown', pressed);
  }, []);
  if (open === 'help') return <Help onClose={() => setOpen(null)} />;
  if (open !== 'palette') return null;
  const commands: Command[] = [
    { name: 'Write a new mail', run: () => compose.write() },
    { name: 'Search', run: focusSearch },
    ...(layout === 'desk' ? DESK : TALK).map(([name, path]) => ({
      name: `Go to ${name}`,
      run: () => navigate(path),
    })),
    {
      name: layout === 'desk' ? 'Switch to Talk' : 'Switch to Desk',
      run: () => choose(layout === 'desk' ? 'talk' : 'desk'),
    },
    ...(Object.keys(THEMES) as Theme[]).map((theme) => ({
      name: `Theme: ${THEMES[theme].name}`,
      run: () => chooseTheme(theme),
    })),
    { name: 'Settings', run: () => navigate('/settings/notifications') },
    { name: 'Keyboard help', run: () => setOpen('help') },
  ];
  return <Palette commands={commands} onClose={() => setOpen(null)} />;
}
