import type { AuthVerdicts, Verdict } from '@jodmai/core/types';

export type Inbound = {
  /** The object's base name: the same before and after it is acknowledged. */
  key: string;
  from: string;
  to: string;
  receivedAt: Date;
  workerVersion?: string;
  auth?: AuthVerdicts;
  spam?: Verdict;
  raw(): Promise<Uint8Array>;
};

export interface InboundSource {
  /** May repeat what it returned before. */
  pull(max: number): Promise<Inbound[]>;
  /** Only after the message is durably stored. */
  ack(m: Inbound): Promise<void>;
  /** What was acknowledged and is still held, for a mailbox put back from an older backup. */
  kept?(): Promise<KeptMessage[]>;
}

export type KeptMessage = { key: string; open(): Promise<Inbound> };

export type RecipientState = {
  address: string;
  state: 'delivered' | 'queued' | 'bounced' | 'suppressed';
};

export type SendResult =
  | { kind: 'accepted'; providerMessageId: string; recipients: RecipientState[] }
  | { kind: 'refused'; code: string; reason: string }
  /** Provably not sent. */
  | { kind: 'retry'; reason: string; afterMs?: number }
  /** May have been sent. */
  | { kind: 'unknown'; reason: string };

export interface OutboundSender {
  send(m: { from: string; recipients: string[]; mime: Uint8Array }): Promise<SendResult>;
}

export type DeliveryEvent = {
  id: string;
  providerMessageId: string;
  recipient: string;
  from?: string;
  subject?: string;
  at: Date;
  type: 'delivered' | 'deferred' | 'bounced' | 'failed' | 'rejected' | 'complained';
  detail?: string;
};

export interface EventSource {
  pull(max: number): Promise<DeliveryEvent[]>;
  ack(e: DeliveryEvent): Promise<void>;
}

export type Capabilities = {
  maxInboundBytes: number;
  maxOutboundBytes: number;
  maxRecipients: number;
  verifiedRecipientsOnly: boolean;
  events: boolean;
  trustedAuthServId?: string;
};

export type Check = { id: string; ok: boolean; detail: string };

export interface Provider {
  id: 'cloudflare' | 'ses' | 'fake';
  capabilities(): Promise<Capabilities>;
  inbound: InboundSource;
  outbound: OutboundSender;
  events?: EventSource;
  diagnose(domain: string): Promise<Check[]>;
}

export interface ObjectStore {
  list(prefix: string, max: number): Promise<{ key: string; size: number }[]>;
  get(key: string): Promise<{ bytes: Uint8Array; meta: Record<string, string> } | null>;
  /** What is written beside an object, without its bytes; null when there is none. */
  head(key: string): Promise<Record<string, string> | null>;
  put(key: string, bytes: Uint8Array, meta?: Record<string, string>): Promise<void>;
  move(from: string, to: string): Promise<void>;
  delete(key: string): Promise<void>;
}
