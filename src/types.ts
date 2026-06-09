import type { SendOutcome } from './lib/client.ts';

export type Options = {
  url: string;
  concurrency: number;
  maxRetries: number;
  timeout: number;
  dryRun: boolean;
};

export const DEFAULT_OPTIONS: Options = {
  url: '',
  concurrency: 5,
  maxRetries: 4,
  timeout: 10_000,
  dryRun: false,
};

export type RowData = {
  id: number;
  storeId: string;
  coffeeType: string;
  price: string;
  currency: string;
  loyaltyCardId: string;
};

export type RowInput = Omit<RowData, 'id'>;

export type LineState =
  | { kind: 'idle' }
  | { kind: 'sending'; detail: string }
  | { kind: 'done'; outcome: SendOutcome };
