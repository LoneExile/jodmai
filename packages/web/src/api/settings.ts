import type { Settings } from '@jodmai/core/api';
import { get, patch } from './client.ts';

export const fetchSettings = () => get<Settings>('/settings');
export const saveLayout = (layout: Settings['layout']) => patch('/settings', { layout });
