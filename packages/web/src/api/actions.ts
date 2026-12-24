import type { ActionRequest, Done, Label } from '@jodmai/core/api';
import { get, post } from './client.ts';

export const act = (request: ActionRequest) => post<Done>('/actions', request);
export const fetchLabels = () => get<Label[]>('/labels');
export const createLabel = (name: string) => post<Label>('/labels', { name });
