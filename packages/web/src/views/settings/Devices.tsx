/** The devices signed in, what each keeps, and what became of those signed out from here. */
import { type Device, STILL_HELD } from '@jodmai/core/api';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { endDevice, fetchDevices, signOutOtherDevices } from '../../api/devices.ts';
import { explain } from '../../api/errors.ts';
import { setKeeping, useKeeping } from '../../api/kept.ts';
import { Alert } from '../../components/Alert.tsx';
import { Button } from '../../components/Button.tsx';
import { NeedsServer } from '../../components/NeedsServer.tsx';
import { asksSignIn, SignInAgain } from '../../components/SignInAgain.tsx';
import { Switch } from '../../components/Switch.tsx';
import { fullTime } from '../desk/format.ts';
import { deviceName } from './deviceName.ts';
import { SingleSignOn } from './SingleSignOn.tsx';

/** How often the list is asked again while it is looked at. */
const AGAIN_MS = 10_000;

/** What became of the mail a signed-out device had. */
function became({ keeps, removed, lastSeen, ended }: Device): string {
  if (keeps === false) return `Signed out ${fullTime(ended as string)}. It kept no mail.`;
  return removed
    ? `Signed out, mail removed ${fullTime(removed)}`
    : `Signed out, not seen since ${fullTime(lastSeen)}`;
}

function Row({ name, says, children }: { name: string; says: string; children?: React.ReactNode }) {
  return (
    <li className="flex items-center justify-between gap-4 border-b border-line py-3">
      <div className="min-w-0">
        <p className="font-semibold">{name}</p>
        <p className="text-small text-text-muted">{says}</p>
      </div>
      {children}
    </li>
  );
}

export function Devices() {
  const queries = useQueryClient();
  const keeps = useKeeping();
  const devices = useQuery({
    queryKey: ['devices'],
    queryFn: fetchDevices,
    refetchInterval: AGAIN_MS,
  });
  const relisted = { onSettled: () => queries.invalidateQueries({ queryKey: ['devices'] }) };
  const one = useMutation({ mutationFn: endDevice, ...relisted });
  const all = useMutation({ mutationFn: signOutOtherDevices, ...relisted });
  const listed = devices.data ?? [];
  const here = listed.find((device) => device.current);
  const others = listed.filter((device) => !device.current && !device.ended);
  const gone = listed.filter((device) => device.ended);
  const failed = [devices.error, one.error, all.error].find((error) => error && !asksSignIn(error));
  const again = asksSignIn(one.error)
    ? () => one.mutate(one.variables as string)
    : asksSignIn(all.error)
      ? () => all.mutate()
      : null;
  return (
    <div className="max-w-2xl p-5 md:p-8">
      <h1 className="text-title font-bold">Devices</h1>
      <h2 className="mt-5 font-semibold">This device</h2>
      <ul>
        <Row
          name={here ? deviceName(here.agent) : 'This browser'}
          says="Keep mail on this device for offline reading"
        >
          <Switch
            label="Keep mail on this device for offline reading"
            checked={keeps === true}
            onChange={(yes) => void setKeeping(yes).catch(() => {})}
          />
        </Row>
      </ul>
      {failed && <Alert>{explain(failed)}</Alert>}
      <NeedsServer>
        {again && (
          <div className="mt-4">
            <SignInAgain
              why="signing out a device that did not use single sign-on takes your passkey."
              onDone={again}
            />
          </div>
        )}
        <h2 className="mt-6 font-semibold">Also signed in</h2>
        {others.length === 0 && <p className="py-2 text-small text-text-muted">No other device.</p>}
        <ul>
          {others.map((device) => (
            <Row
              key={device.id}
              name={deviceName(device.agent)}
              says={[
                `Active ${fullTime(device.lastSeen)}`,
                ...(device.keeps === null
                  ? []
                  : [device.keeps ? 'keeps mail for offline reading' : 'keeps no mail']),
              ].join(' · ')}
            >
              <Button
                variant="secondary"
                disabled={one.isPending}
                onClick={() => {
                  if (window.confirm(`Sign out ${deviceName(device.agent)}? ${STILL_HELD}`)) {
                    one.mutate(device.id);
                  }
                }}
              >
                Sign out
              </Button>
            </Row>
          ))}
        </ul>
        <Button
          variant="secondary"
          className="mt-3"
          disabled={all.isPending || others.length === 0}
          onClick={() => {
            if (window.confirm(`Sign out all other devices? ${STILL_HELD}`)) all.mutate();
          }}
        >
          Sign out all other devices
        </Button>
        <SingleSignOn />
      </NeedsServer>
      {gone.length > 0 && (
        <>
          <h2 className="mt-6 font-semibold">Signed out from elsewhere</h2>
          <ul>
            {gone.map((device) => (
              <Row key={device.id} name={deviceName(device.agent)} says={became(device)} />
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
