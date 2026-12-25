import { LAYOUTS } from '../../components/LayoutButton.tsx';
import { type Layout as Name, useLayout } from '../../layout.tsx';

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

export function Layout() {
  const { layout, choose } = useLayout();
  return (
    <div className="mx-auto max-w-3xl p-4 md:p-12">
      <h1 className="text-title font-bold">Layout</h1>
      <p className="mt-1 text-text-muted max-md:hidden">
        Changes the moment you choose. Nothing is moved or deleted. From anywhere: press G then L,
        or use the Layout button.
      </p>
      <fieldset aria-label="Layout" className="mt-4 flex flex-col gap-3 md:flex-row">
        {(Object.entries(LAYOUTS) as [Name, (typeof LAYOUTS)[Name]][]).map(([to, one]) => (
          <label
            key={to}
            className="flex flex-1 cursor-pointer flex-col gap-3 rounded-lg border border-line p-3 has-checked:border-accent has-checked:ring-1 has-checked:ring-accent"
          >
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
        <h2 className="font-semibold">When you switch</h2>
        <dl className="mt-1 text-small">
          {WHEN_YOU_SWITCH.map(([what, how]) => (
            <div key={what} className="flex border-b border-line py-2">
              <dt className="w-56 shrink-0 font-semibold">{what}</dt>
              <dd className="text-text-muted">{how}</dd>
            </div>
          ))}
        </dl>
      </section>
    </div>
  );
}
