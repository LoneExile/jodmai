import { Check, type LucideIcon, MessagesSquare, PanelLeft } from 'lucide-react';
import { useId } from 'react';
import { useOffline } from '../api/kept.ts';
import { type Layout, useLayout } from '../layout.tsx';

export const LAYOUTS: Record<Layout, { name: string; Icon: LucideIcon; says: string }> = {
  desk: { name: 'Desk', Icon: PanelLeft, says: 'Folders, list and mail side by side' },
  talk: { name: 'Talk', Icon: MessagesSquare, says: 'Grouped by person, as a chat' },
};

const KEY = 'rounded-sm border border-line bg-bg px-2 text-caption font-semibold';

/** Opens the choice of layout. `place` says where the menu stands. */
export function LayoutButton({ compact = false, place }: { compact?: boolean; place: string }) {
  const { layout, choose } = useLayout();
  const menu = useId();
  // Only the mail of the layout in use is kept on the device.
  const offline = useOffline();
  const { name, Icon } = LAYOUTS[layout];
  return (
    <>
      <button
        type="button"
        popoverTarget={menu}
        disabled={offline}
        aria-label={compact ? 'Layout' : undefined}
        title={compact ? 'Layout' : undefined}
        className={
          compact
            ? 'flex size-9 items-center justify-center rounded-md text-text-muted hover:bg-bg-hover hover:text-text disabled:opacity-40 pointer-coarse:size-11'
            : 'inline-flex h-9 items-center gap-2 rounded-md px-3 text-ui hover:bg-bg-hover disabled:opacity-40 pointer-coarse:h-11'
        }
      >
        <Icon className={compact ? 'size-5' : 'size-4'} aria-hidden="true" />
        {!compact && `Layout: ${name}`}
      </button>
      <fieldset
        id={menu}
        popover="auto"
        aria-label="Layout"
        className={`fixed m-0 w-64 rounded-lg border border-line bg-bg-raised p-2 text-ui text-text shadow-lg ${place}`}
      >
        <p className="px-2 pb-1 text-caption font-semibold text-text-muted">Layout</p>
        {Object.entries(LAYOUTS).map(([to, one]) => (
          <button
            key={to}
            type="button"
            popoverTarget={menu}
            popoverTargetAction="hide"
            aria-pressed={to === layout}
            onClick={() => choose(to as Layout)}
            className="flex h-11 w-full items-center gap-3 rounded-md px-3 hover:bg-bg-hover aria-pressed:bg-bg-selected aria-pressed:font-semibold"
          >
            <one.Icon className="size-4" aria-hidden="true" />
            {one.name}
            {to === layout && <Check className="ml-auto size-4 text-accent" aria-hidden="true" />}
          </button>
        ))}
        <p className="mt-1 flex items-center gap-2 border-t border-line px-2 pt-2 text-small text-text-muted">
          <span className="mr-auto">Switch from anywhere</span>
          <kbd className={KEY}>G</kbd>
          <kbd className={KEY}>L</kbd>
        </p>
      </fieldset>
    </>
  );
}
