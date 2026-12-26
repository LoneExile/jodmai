/**
 * The passkey is asked for before a secret is pasted, not after: what was pasted stays where it
 * is, in this page's memory, and is kept nowhere else.
 */
import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { fetchSignIn } from '../../api/mail-setup.ts';
import { Alert } from '../../components/Alert.tsx';
import { SignInAgain } from '../../components/SignInAgain.tsx';
import { said } from './Parts.tsx';

/** Seconds a sign-in must still have when a secret is asked for. */
const ENOUGH = 5 * 60;

export const WHY = 'changing where mail goes takes your passkey from the last few minutes.';

/** The fields of a secret, offered only under a sign-in new enough to use it. */
export function NewSignIn({ pasted, children }: { pasted: boolean; children: ReactNode }) {
  const sign = useQuery({
    queryKey: ['mail-sign-in'],
    queryFn: fetchSignIn,
    enabled: !pasted,
    refetchInterval: 20_000,
    // He is often away to make the token, and the sign-in ages meanwhile.
    refetchOnWindowFocus: 'always',
    gcTime: 0,
  });
  // What has been pasted stays in sight, however old the sign-in gets.
  if (pasted || (sign.data?.left ?? 0) >= ENOUGH) return children;
  if (sign.isError) return <Alert>{said(sign.error)}</Alert>;
  return sign.data ? <SignInAgain why={WHY} onDone={() => void sign.refetch()} /> : null;
}
