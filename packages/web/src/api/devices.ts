import type { Device } from '@jodmai/core/api';
import { get, patch, post } from './client.ts';

export const fetchDevices = () => get<Device[]>('/sessions');
export const endDevice = (id: string) => post(`/sessions/${id}/end`);
export const signOutOtherDevices = () => post('/sessions/end-others');
/** For the list of devices: whether this one keeps mail. */
export const tellKeeping = (keeps: boolean) => patch('/sessions/current', { keeps });
