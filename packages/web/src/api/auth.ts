import {
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  startAuthentication,
  startRegistration,
} from '@simplewebauthn/browser';
import { get, post } from './client.ts';

export type Me = { id: string; name: string; role: 'owner' | 'member' };

export const fetchSetupState = () => get<{ claimed: boolean }>('/setup/state');
export const fetchMe = () => get<Me>('/me');
export const signOut = () => post('/auth/logout');
export const signOutOtherDevices = () => post('/sessions/end-others');

export async function signInWithPasskey(): Promise<void> {
  const optionsJSON = await post<PublicKeyCredentialRequestOptionsJSON>('/auth/passkey/options');
  const response = await startAuthentication({ optionsJSON });
  await post('/auth/passkey/verify', { response });
}

/** Fails when the setup code is not the server's. */
export const checkSetupCode = async (code: string): Promise<void> => {
  await post('/setup/register/options', { code });
};

export async function claimServer(code: string, name: string): Promise<void> {
  const optionsJSON = await post<PublicKeyCredentialCreationOptionsJSON>(
    '/setup/register/options',
    { code, name },
  );
  const response = await startRegistration({ optionsJSON });
  await post('/setup/register/verify', { code, name, response });
}

export async function addPasskey(): Promise<void> {
  const optionsJSON = await post<PublicKeyCredentialCreationOptionsJSON>(
    '/passkeys/register/options',
  );
  const response = await startRegistration({ optionsJSON });
  await post('/passkeys/register/verify', { response });
}

export const recoverWithToken = (token: string) => post('/auth/recover', { token });
