import type { OwnAddress } from '@jodmai/core/api';
import { del, get, patch, post } from './client.ts';

export const fetchAddresses = () => get<OwnAddress[]>('/addresses');
export const addAddress = (address: string, kind: 'alias' | 'external') =>
  post<OwnAddress>('/addresses', { address, kind });
export const changeAddress = (
  address: string,
  change: Partial<Pick<OwnAddress, 'displayName' | 'signature' | 'enabled'>>,
) => patch(`/addresses/${encodeURIComponent(address)}`, change);
export const removeAddress = (address: string) => del(`/addresses/${encodeURIComponent(address)}`);
