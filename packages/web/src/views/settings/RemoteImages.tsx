import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { explain } from '../../api/errors.ts';
import { refresh } from '../../api/live.ts';
import { allowPictures, fetchAllowed } from '../../api/pictures.ts';
import { fetchSettings, saveSettings } from '../../api/settings.ts';
import { Alert } from '../../components/Alert.tsx';
import { Button } from '../../components/Button.tsx';
import { called } from '../../components/Recipients.tsx';

export function RemoteImages() {
  const queries = useQueryClient();
  const settings = useQuery({ queryKey: ['settings'], queryFn: fetchSettings });
  const allowed = useQuery({ queryKey: ['allowed-pictures'], queryFn: fetchAllowed });
  const block = useMutation({
    mutationFn: (blockImages: boolean) => saveSettings({ blockImages }),
    onSuccess: () => {
      refresh(queries);
      return queries.invalidateQueries({ queryKey: ['settings'] });
    },
  });
  const remove = useMutation({
    mutationFn: (personId: string) => allowPictures(personId, false),
    onSuccess: () => {
      refresh(queries);
      return queries.invalidateQueries({ queryKey: ['allowed-pictures'] });
    },
  });
  const on = settings.data?.blockImages ?? true;
  return (
    <div className="max-w-2xl p-4 md:p-10">
      <h1 className="text-title font-bold">Remote images</h1>
      <p className="mb-8 text-text-muted">
        Pictures loaded from the internet tell the sender when you opened a mail. When shown, they
        load through your server.
      </p>
      <div className="flex items-center justify-between gap-4 border-b border-line pb-4">
        <div>
          <p className="font-semibold">Block remote images</p>
          <p className="text-small text-text-muted">You can show them one mail at a time</p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-label="Block remote images"
          disabled={!settings.isSuccess || block.isPending}
          onClick={() => block.mutate(!on)}
          className="group flex h-7 w-12 shrink-0 items-center rounded-full bg-line-strong p-0.5 aria-checked:bg-accent disabled:opacity-50"
        >
          <span className="size-6 rounded-full bg-bg-raised shadow-sm transition-transform group-aria-checked:translate-x-5" />
        </button>
      </div>
      {block.isError && <Alert>{explain(block.error)}</Alert>}
      <h2 className="pt-4 font-semibold">Always shown for</h2>
      {allowed.isError && <Alert>{explain(allowed.error)}</Alert>}
      {remove.isError && <Alert>{explain(remove.error)}</Alert>}
      {allowed.data?.length === 0 && <p className="py-3 text-text-muted">Nobody.</p>}
      <ul aria-label="Always shown for">
        {allowed.data?.map((person) => {
          const address = person.addresses[0] as string;
          const name = called({ address, name: person.name, known: true });
          return (
            <li key={person.id} className="flex items-center gap-3 border-b border-line py-3">
              <div className="min-w-0 flex-1">
                <p className="font-semibold break-words">{name}</p>
                <p className="text-small break-all text-text-muted">
                  {person.addresses.join(', ')}
                </p>
              </div>
              <Button
                variant="secondary"
                aria-label={`Remove ${name}`}
                disabled={remove.isPending}
                onClick={() => remove.mutate(person.id)}
              >
                Remove
              </Button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
