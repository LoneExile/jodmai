import type { OwnAddress } from '@jodmai/core/api';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { addAddress, changeAddress, fetchAddresses, removeAddress } from '../../api/addresses.ts';
import { explain } from '../../api/errors.ts';
import { Alert } from '../../components/Alert.tsx';
import { Button } from '../../components/Button.tsx';
import { Field } from '../../components/Field.tsx';

const KINDS = { primary: 'Primary', alias: 'Alias', external: 'Also me, elsewhere' } as const;

const said = (one: OwnAddress) =>
  [KINDS[one.kind], one.displayName, one.canSend && one.enabled ? 'can send' : 'receive only']
    .filter(Boolean)
    .join(' · ');

function useChanging() {
  const queries = useQueryClient();
  return () => queries.invalidateQueries({ queryKey: ['addresses'] });
}

function Edit({ one, onDone }: { one: OwnAddress; onDone: () => void }) {
  const again = useChanging();
  const [name, setName] = useState(one.displayName);
  const [sends, setSends] = useState(one.enabled);
  const save = useMutation({
    mutationFn: () => changeAddress(one.address, { displayName: name.trim(), enabled: sends }),
    onSuccess: () => again().then(onDone),
  });
  const remove = useMutation({
    mutationFn: () => removeAddress(one.address),
    onSuccess: () => again().then(onDone),
  });
  return (
    <form
      className="flex flex-col gap-3 py-3"
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate();
      }}
    >
      <Field
        label="Name"
        hint="Shown to those you write to from this address."
        maxLength={200}
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
      {one.canSend && (
        <label className="flex items-center gap-3 text-ui">
          <input
            type="checkbox"
            checked={sends}
            onChange={(event) => setSends(event.target.checked)}
            className="size-4 accent-accent"
          />
          Send from this address
        </label>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={save.isPending}>
          Save
        </Button>
        <Button variant="secondary" onClick={onDone}>
          Cancel
        </Button>
        {one.kind !== 'primary' && (
          <Button
            variant="link"
            className="ml-auto"
            disabled={remove.isPending}
            onClick={() => {
              const sure = `Remove ${one.address}? Mail already here stays.`;
              if (window.confirm(sure)) remove.mutate();
            }}
          >
            Remove
          </Button>
        )}
      </div>
      {save.isError && <Alert>{explain(save.error)}</Alert>}
      {remove.isError && <Alert>{explain(remove.error)}</Alert>}
    </form>
  );
}

function Add({ onDone }: { onDone: () => void }) {
  const again = useChanging();
  const [address, setAddress] = useState('');
  const [elsewhere, setElsewhere] = useState(false);
  const add = useMutation({
    mutationFn: () => addAddress(address.trim(), elsewhere ? 'external' : 'alias'),
    onSuccess: () => again().then(onDone),
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    add.mutate();
  };
  return (
    <form className="mt-4 flex flex-col gap-3" onSubmit={submit}>
      <Field
        label="Address"
        hint="Mail to it has to be routed here for it to arrive."
        type="email"
        required
        value={address}
        onChange={(event) => setAddress(event.target.value)}
      />
      <label className="flex items-center gap-3 text-ui">
        <input
          type="checkbox"
          checked={elsewhere}
          onChange={(event) => setElsewhere(event.target.checked)}
          className="size-4 accent-accent"
        />
        It is mine elsewhere: nothing is sent from it
      </label>
      <div className="flex gap-2">
        <Button type="submit" disabled={add.isPending}>
          Add
        </Button>
        <Button variant="secondary" onClick={onDone}>
          Cancel
        </Button>
      </div>
      {add.isError && <Alert>{explain(add.error)}</Alert>}
    </form>
  );
}

export function Addresses() {
  const own = useQuery({ queryKey: ['addresses'], queryFn: fetchAddresses });
  const [editing, setEditing] = useState('');
  const [adding, setAdding] = useState(false);
  return (
    <div className="max-w-2xl p-4 md:p-10">
      <h1 className="text-title font-bold">Addresses</h1>
      <p className="mb-8 text-text-muted">
        Mail to any of these arrives in one inbox. Plus-addresses such as you+shop@ work without
        setup. A new address at Cloudflare also needs a routing rule that sends it to the
        jodmai-door Worker.
      </p>
      {own.isError && <Alert>{explain(own.error)}</Alert>}
      <ul aria-label="Your addresses">
        {own.data?.map((one) => (
          <li key={one.address} className="border-b border-line">
            <div className="flex items-center gap-3 py-3">
              <div className="min-w-0 flex-1">
                <p className="font-semibold break-all">{one.address}</p>
                <p className="text-small break-words text-text-muted">{said(one)}</p>
              </div>
              {editing !== one.address && (
                <Button
                  variant="secondary"
                  aria-label={`Edit ${one.address}`}
                  onClick={() => setEditing(one.address)}
                >
                  Edit
                </Button>
              )}
            </div>
            {editing === one.address && <Edit one={one} onDone={() => setEditing('')} />}
          </li>
        ))}
      </ul>
      {adding ? (
        <Add onDone={() => setAdding(false)} />
      ) : (
        <Button variant="secondary" className="mt-4" onClick={() => setAdding(true)}>
          <Plus className="size-4" aria-hidden="true" />
          Add address
        </Button>
      )}
    </div>
  );
}
