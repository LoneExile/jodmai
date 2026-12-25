import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { fetchBlocked, unblockPerson } from '../../api/chats.ts';
import { explain } from '../../api/errors.ts';
import { refresh } from '../../api/live.ts';
import { Alert } from '../../components/Alert.tsx';
import { Button } from '../../components/Button.tsx';
import { called } from '../../components/Recipients.tsx';
import { Avatar } from '../desk/Avatar.tsx';

export function Blocked() {
  const queries = useQueryClient();
  const blocked = useQuery({ queryKey: ['blocked'], queryFn: fetchBlocked });
  const unblock = useMutation({
    mutationFn: unblockPerson,
    onSuccess: async () => {
      refresh(queries);
      await queries.invalidateQueries({ queryKey: ['blocked'] });
    },
  });
  return (
    <div className="max-w-2xl p-4 md:p-10">
      <h1 className="text-title font-bold">Blocked senders</h1>
      <p className="mb-8 text-text-muted">
        Their mail is kept, in Spam. Unblocking puts back what blocking had moved there.
      </p>
      {blocked.isError && <Alert>{explain(blocked.error)}</Alert>}
      {unblock.isError && <Alert>{explain(unblock.error)}</Alert>}
      {blocked.data?.length === 0 && <p className="text-text-muted">Nobody is blocked.</p>}
      <ul aria-label="Blocked senders">
        {blocked.data?.map((person) => {
          const address = person.addresses[0] as string;
          // A name that reads as an address never stands for one.
          const name = called({ address, name: person.name, known: true });
          return (
            <li key={person.id} className="flex items-center gap-3 border-b border-line py-3">
              <Avatar name={name} />
              <div className="min-w-0 flex-1">
                <p className="font-semibold break-words">{name}</p>
                <p className="text-small break-all text-text-muted">
                  {person.addresses.join(', ')}
                </p>
              </div>
              <Button
                variant="secondary"
                aria-label={`Unblock ${name}`}
                disabled={unblock.isPending}
                onClick={() => unblock.mutate(person.id)}
              >
                Unblock
              </Button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
