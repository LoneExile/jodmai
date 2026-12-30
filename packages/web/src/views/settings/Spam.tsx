/** What the spam filter does, and how it has done. */
import type { Settings, SpamTally } from '@jodmai/core/api';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { explain } from '../../api/errors.ts';
import { refresh } from '../../api/live.ts';
import { fetchSettings, fetchSpamTally, saveSettings } from '../../api/settings.ts';
import { Alert } from '../../components/Alert.tsx';

const CHOICES: [Settings['spam'], string, string][] = [
  ['off', 'Off', 'Only the senders you block go to Spam.'],
  ['mark', 'Mark only', 'Nothing moves. A mail that looks like spam says so, and why.'],
  ['file', 'File into Spam', 'A mail that looks like spam goes to Spam, and says why there.'],
];

const mails = (count: number) => (count === 1 ? '1 mail' : `${count} mails`);

function Tally({ tally }: { tally: SpamTally }) {
  const rows: [string, number][] = [
    ['You said spam too', tally.agreed],
    ['You said they are not', tally.disagreed],
    ['You read and left where they were', tally.kept],
  ];
  return (
    <section aria-label="How it has done" className="mt-8">
      <h2 className="font-semibold">The last {tally.days} days</h2>
      <p className="mt-1">
        {mails(tally.looked)} arrived, and {tally.marked} of them looked like spam.
      </p>
      <dl className="mt-2 text-small">
        {rows.map(([label, count]) => (
          <div key={label} className="flex justify-between gap-4 border-b border-line py-2">
            <dt className="text-text-muted">{label}</dt>
            <dd className="font-semibold">{count}</dd>
          </div>
        ))}
        <div className="flex justify-between gap-4 py-2">
          <dt className="text-text-muted">Spam you found that it had missed</dt>
          <dd className="font-semibold">{tally.missed}</dd>
        </div>
      </dl>
    </section>
  );
}

export function Spam() {
  const queries = useQueryClient();
  const settings = useQuery({ queryKey: ['settings'], queryFn: fetchSettings });
  const tally = useQuery({ queryKey: ['spam'], queryFn: fetchSpamTally });
  // The choice made shows at once; the server's answer follows.
  const [picked, setPicked] = useState<Settings['spam']>();
  const choose = useMutation({
    mutationFn: (spam: Settings['spam']) => saveSettings({ spam }),
    onSuccess: () => {
      refresh(queries);
      return queries.invalidateQueries({ queryKey: ['settings'] });
    },
    onSettled: () => setPicked(undefined),
  });
  const failed = settings.error ?? tally.error ?? choose.error;
  const chosen = picked ?? settings.data?.spam;

  return (
    <div className="max-w-2xl p-4 md:p-10">
      <h1 className="text-title font-bold">Spam</h1>
      <p className="mb-6 text-text-muted">
        Jodmai learns from what you call spam and what you do not, on your own server. It never
        deletes or refuses a mail, and never files anyone you have written to.
      </p>
      {failed && <Alert>{explain(failed)}</Alert>}
      <fieldset aria-label="Spam filter" className="flex flex-col gap-2">
        {CHOICES.map(([value, name, what]) => (
          <label
            key={value}
            className="flex cursor-pointer items-start gap-3 rounded-md border border-line p-3 has-checked:border-accent has-checked:bg-accent-soft"
          >
            <input
              type="radio"
              name="spam"
              className="mt-1"
              checked={chosen === value}
              onChange={() => {
                setPicked(value);
                choose.mutate(value);
              }}
            />
            <span>
              <span className="block font-semibold">{name}</span>
              <span className="block text-small text-text-muted">{what}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {tally.data && <Tally tally={tally.data} />}
    </div>
  );
}
