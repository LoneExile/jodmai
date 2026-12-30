import type { Settings, SpamTally } from '@jodmai/core/api';
import { get, patch } from './client.ts';

export const fetchSettings = () => get<Settings>('/settings');
export const fetchSpamTally = () => get<SpamTally>('/spam');
export const saveSettings = (change: Partial<Settings>) => patch('/settings', change);
export const saveLayout = (layout: Settings['layout']) => saveSettings({ layout });
