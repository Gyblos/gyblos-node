import type { D1Database } from '@gyblos/worker/d1';

import type { Command } from '../constants';
import type { Account } from '../contract';

export interface GatewayEnv {
  DB: D1Database;
  ORIGIN: string;
  API_ORIGIN: string;
  ACCOUNTS: string;
  AUTH_SECRET: string;
  BYOK_MASTER: string;
}
export interface GatewayPorts {
  bridge: (
    account: Account,
    command: Command,
    body: unknown,
    signal: AbortSignal,
  ) => Promise<Response>;
  upstream: (request: Request) => Promise<Response>;
}
export interface Principal {
  owner: string;
  account: Account;
  keyId: string;
  external: boolean;
  daily: number;
}
