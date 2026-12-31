/** How this device looks, and which of the two layouts shows the mail. */
import { useId } from 'react';
import { LAYOUTS } from '../../components/LayoutButton.tsx';
import { NeedsServer } from '../../components/NeedsServer.tsx';
import { type Layout as Name, useLayout } from '../../layout.tsx';
import { chooseTheme, THEMES, type Theme, useTheme } from '../../theme.ts';

const bar = (width: string, tone = 'bg-line') => (
  <span className={`h-1 rounded-full ${tone} ${width}`} />
);

/** A small drawing of each, in the colours of the app itself. */
const DRAWINGS: Record<Name, React.ReactNode> = {
  desk: (
    <>
      <span className="flex w-1/6 flex-col gap-1.5 bg-bg-subtle p-1">
        {bar('w-full', 'bg-accent')}
        {bar('w-3/4')}
        {bar('w-1/2')}
      </span>
      <span className="flex w-2/6 flex-col gap-2 border-x border-line p-1.5">
        {bar('w-3/4', 'bg-text-muted')}
        {bar('w-full')}
        {bar('w-2/3', 'bg-text-muted')}
        {bar('w-full')}
      </span>
      <span className="flex flex-1 flex-col gap-2 p-2">
        {bar('w-2/3', 'bg-text-muted')}
        {bar('w-full')}
        {bar('w-5/6')}
        {bar('w-1/2')}
      </span>
    </>
  ),
  talk: (
    <>
      <span className="flex w-1/3 flex-col gap-2 bg-bg-subtle p-1.5">
        {bar('w-3/4', 'bg-text-muted')}
        {bar('w-full')}
        {bar('w-2/3')}
        {bar('w-full')}
      </span>
      <span className="flex flex-1 flex-col gap-2 border-l border-line p-2">
        <span className="h-3 w-1/2 rounded-sm bg-bg-subtle" />
        <span className="h-3 w-2/5 self-end rounded-sm bg-bg-selected" />
        <span className="h-4 w-3/5 rounded-sm bg-bg-subtle" />
        <span className="mt-auto h-2 rounded-full border border-line" />
      </span>
    </>
  ),
};

const WHEN_YOU_SWITCH = [
  ['Open mail or chat', 'The same conversation stays open'],
  ['Unread', 'The same everywhere: reading in one reads in both'],
  ['Drafts', 'Kept, with recipients, files and topic'],
  ['Updates and New senders', 'Tabs in Talk; in Desk, the Updates folder and the inbox'],
];

/** A mail window drawn in one scheme, whatever the app is in. */
const pane = (scheme: string) => (
  <span className={`own-scheme flex flex-1 overflow-hidden bg-bg ${scheme}`}>
    <span className="flex w-1/3 flex-col gap-1.5 bg-bg-subtle p-1">
      {bar('w-full', 'bg-accent')}
      {bar('w-3/4')}
      {bar('w-1/2')}
    </span>
    <span className="flex flex-1 flex-col gap-1.5 border-l border-line p-1.5">
      {bar('w-3/4', 'bg-text-muted')}
      {bar('w-full')}
      {bar('w-2/3')}
    </span>
  </span>
);

const PREVIEWS: Record<Theme, React.ReactNode> = {
  system: (
    <>
      {pane('scheme-light')}
      {pane('scheme-dark')}
    </>
  ),
  light: pane('scheme-light'),
  dark: pane('scheme-dark'),
};

const CARD =
  'flex flex-1 cursor-pointer flex-col rounded-lg border border-line has-checked:border-accent has-checked:ring-1 has-checked:ring-accent';

function ThemeCard({ to }: { to: Theme }) {
  const theme = useTheme();
  const id = useId();
  return (
    <label className={`${CARD} min-w-0 gap-2 p-2 md:gap-3 md:p-3`}>
      <span
        aria-hidden="true"
        className="flex h-16 overflow-hidden rounded-md border border-line md:h-24"
      >
        {PREVIEWS[to]}
      </span>
      <span className="flex items-center gap-2 font-semibold">
        <input
          type="radio"
          name="theme"
          aria-labelledby={`${id}-name`}
          aria-describedby={`${id}-says`}
          checked={to === theme}
          onChange={() => chooseTheme(to)}
          className="size-4 accent-accent"
        />
        <span id={`${id}-name`}>{THEMES[to].name}</span>
      </span>
      <span id={`${id}-says`} className="text-small text-text-muted">
        {THEMES[to].says}
      </span>
    </label>
  );
}

function LayoutChoice() {
  const { layout, choose } = useLayout();
  return (
    <>
      <h2 className="mt-8 text-heading font-semibold">Layout</h2>
      <p className="mt-1 text-text-muted max-md:hidden">
        Changes the moment you choose. Nothing is moved or deleted. From anywhere: press G then L,
        or use the Layout button.
      </p>
      <fieldset aria-label="Layout" className="mt-3 flex flex-col gap-3 md:flex-row">
        {(Object.entries(LAYOUTS) as [Name, (typeof LAYOUTS)[Name]][]).map(([to, one]) => (
          <label key={to} className={`${CARD} gap-3 p-3`}>
            <span
              aria-hidden="true"
              className="flex h-28 overflow-hidden rounded-md border border-line bg-bg"
            >
              {DRAWINGS[to]}
            </span>
            <span className="flex items-center gap-2 font-semibold">
              <input
                type="radio"
                name="layout"
                checked={to === layout}
                onChange={() => choose(to)}
                className="size-4 accent-accent"
              />
              {one.name}
            </span>
            <span className="text-small text-text-muted">{one.says}</span>
          </label>
        ))}
      </fieldset>
      <p className="mt-3 text-small text-text-muted md:hidden">
        Changes at once. Your open conversation, drafts and unread mail stay as they are.
      </p>
      <section aria-label="When you switch" className="mt-6 max-md:hidden">
        <h3 className="font-semibold">When you switch</h3>
        <dl className="mt-1 text-small">
          {WHEN_YOU_SWITCH.map(([what, how]) => (
            <div key={what} className="flex border-b border-line py-2">
              <dt className="w-56 shrink-0 font-semibold">{what}</dt>
              <dd className="text-text-muted">{how}</dd>
            </div>
          ))}
        </dl>
      </section>
    </>
  );
}

export function Appearance() {
  return (
    <div className="mx-auto max-w-3xl p-4 md:p-12">
      <h1 className="text-title font-bold">Appearance</h1>
      {/* The theme is this device's own, so it can be chosen with no network. */}
      <fieldset className="mt-4">
        <legend className="text-heading font-semibold">Theme</legend>
        <p className="mt-1 text-text-muted">Kept on this device, so each can have its own.</p>
        <div className="mt-3 flex gap-2 md:gap-3">
          {(Object.keys(THEMES) as Theme[]).map((to) => (
            <ThemeCard key={to} to={to} />
          ))}
        </div>
      </fieldset>
      <NeedsServer>
        <LayoutChoice />
      </NeedsServer>
    </div>
  );
}
