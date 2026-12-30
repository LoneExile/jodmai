import { get, post, put } from './client.ts';

export type MailState = {
  /** Who says where mail goes: nobody yet, the app, or the environment it runs in. */
  by: 'environment' | 'app' | null;
  domain: string | null;
  address: string | null;
  bucket: string;
  sending: boolean;
  /** What setup has made at Cloudflare so far, by name. */
  made: string[];
};
export type Domain = { mx: string[]; elsewhere: boolean };
export type Part = 'receiving' | 'sending';
export type Plan = {
  part: Part;
  zone: string;
  accountId: string;
  steps: { id: string; title: string; action: 'create' | 'update' | 'keep' }[];
  untouched: string[];
  stops: { id: string; title: string; choices: string[] }[];
  confirms: { id: string; title: string; detail: string[] }[];
  byHand: { title: string; how: string[]; link: string } | null;
  rights: { missing: string[]; extra: string[] };
};
export type Undo = {
  removals: {
    made: { step: string; domain: string };
    title: string;
    remove: boolean;
    why?: string;
    link?: string;
  }[];
  stays: { title: string; why: string; link: string }[];
};
export type Check = { id: string; ok: boolean; detail: string };
export type TestMail = {
  /** When the wait for test mail began. */
  since: string | null;
  sent: string | null;
  arrived: string | null;
  elsewhere: string | null;
  problem: string | null;
  onlyVerified: boolean;
};
export type Place = { domain: string; address: string };
export type Keys = {
  accountId: string;
  bucket: string;
  /** Empty where the app only receives. */
  sendToken: string;
  accessKeyId: string;
  secretAccessKey: string;
};
export type Ask = Place & { part: Part; token: string; confirmed: string[] };

export const fetchMailState = () => get<MailState>('/mail-setup/state');
export const fetchSignIn = () => get<{ left: number }>('/mail-setup/sign-in');
export const fetchDomain = (domain: string) =>
  get<Domain>(`/mail-setup/domain?domain=${encodeURIComponent(domain)}`);
export const planMail = (ask: Ask) => post<Plan>('/mail-setup/plan', ask);
export const applyMail = (ask: Ask) => post<Plan>('/mail-setup/apply', ask);
export const planUndo = (token: string) => post<Undo>('/mail-setup/undo/plan', { token });
export const applyUndo = (token: string) => post<Undo>('/mail-setup/undo', { token });
export const saveKeys = (body: Place & Keys) => put('/mail-setup/keys', body);
export const fetchChecks = () => get<Check[]>('/mail-setup/checks');
export const startTest = () => post('/mail-setup/test');
export const fetchTest = () => get<TestMail>('/mail-setup/test');
