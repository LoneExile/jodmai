import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { changeAddress, fetchAddresses } from '../../api/addresses.ts';
import { explain } from '../../api/errors.ts';
import { fetchSettings, saveSettings } from '../../api/settings.ts';
import { Alert } from '../../components/Alert.tsx';
import { Button } from '../../components/Button.tsx';

export function Signature() {
  const queries = useQueryClient();
  const own = useQuery({ queryKey: ['addresses'], queryFn: fetchAddresses });
  const settings = useQuery({ queryKey: ['settings'], queryFn: fetchSettings });
  const senders = own.data?.filter((one) => one.canSend && one.enabled) ?? [];
  const [chosen, setChosen] = useState('');
  const current = senders.find((one) => one.address === chosen) ?? senders[0];
  /** What is written and not saved, by address. */
  const [typed, setTyped] = useState<Record<string, string>>({});
  const text = current ? (typed[current.address] ?? current.signature) : '';
  const save = useMutation({
    mutationFn: (one: { address: string; signature: string }) =>
      changeAddress(one.address, { signature: one.signature }),
    onSuccess: () => queries.invalidateQueries({ queryKey: ['addresses'] }),
  });
  const replies = useMutation({
    mutationFn: (signOnReplies: boolean) => saveSettings({ signOnReplies }),
    onSuccess: () => queries.invalidateQueries({ queryKey: ['settings'] }),
  });
  const on = settings.data?.signOnReplies ?? true;
  return (
    <div className="max-w-2xl p-4 md:p-10">
      <h1 className="text-title font-bold">Signature</h1>
      <p className="mb-5 text-text-muted">One signature per sending address.</p>
      {own.isError && <Alert>{explain(own.error)}</Alert>}
      <fieldset aria-label="Address" className="mb-3 flex flex-wrap gap-2">
        {senders.map((one) => (
          <button
            key={one.address}
            type="button"
            aria-pressed={one === current}
            onClick={() => setChosen(one.address)}
            className="h-8 rounded-full px-3 text-small break-all text-text-muted hover:bg-bg-hover aria-pressed:border aria-pressed:border-line aria-pressed:font-semibold aria-pressed:text-text pointer-coarse:h-11"
          >
            {one.address}
          </button>
        ))}
      </fieldset>
      {current && (
        <textarea
          aria-label={`Signature of ${current.address}`}
          rows={6}
          maxLength={10_000}
          value={text}
          onChange={(event) =>
            setTyped((now) => ({ ...now, [current.address]: event.target.value }))
          }
          className="w-full rounded-lg border border-line-strong bg-bg-raised p-4 text-body"
        />
      )}
      <div className="flex items-center justify-between gap-4 border-b border-line py-4">
        <div>
          <p className="font-semibold">Add to replies</p>
          <p className="text-small text-text-muted">Off: only on new mail</p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-label="Add to replies"
          disabled={!settings.isSuccess || replies.isPending}
          onClick={() => replies.mutate(!on)}
          className="group flex h-7 w-12 shrink-0 items-center rounded-full bg-line-strong p-0.5 aria-checked:bg-accent disabled:opacity-50"
        >
          <span className="size-6 rounded-full bg-bg-raised shadow-sm transition-transform group-aria-checked:translate-x-5" />
        </button>
      </div>
      <div className="mt-4 flex items-center gap-3">
        <Button
          disabled={!current || save.isPending}
          onClick={() => current && save.mutate({ address: current.address, signature: text })}
        >
          Save signature
        </Button>
        {save.isSuccess && (
          <span role="status" className="text-small text-text-muted">
            Saved
          </span>
        )}
      </div>
      {save.isError && <Alert>{explain(save.error)}</Alert>}
      {replies.isError && <Alert>{explain(replies.error)}</Alert>}
    </div>
  );
}
