import type { D1Database } from '@gyblos/worker/d1';

import type { Command } from '../constants';
import type { Account, Member } from '../contract';

export interface GatewayEnv {
  DB: D1Database;
  ORIGIN: string;
  API_ORIGIN: string;
  ACCOUNTS: string;
  OPEN_SIGNUP?: string;
  SHARED_BUYERS?: string;
  PROMOTION_CREDITS?: { fetch(request: Request): Promise<Response> };
  PROMOTION_SIGNING_KEY?: string;
  AUTH_SECRET: string;
  BYOK_MASTER: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  CREDITS_ENABLED?: string;
  MANAGED_BUYERS?: string;
  STRIPE_ENABLED?: string;
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  SOLANA_RPC_URL?: string;
  USDC_RECIPIENT?: string;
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
  account: Member;
  keyId: string;
  external: boolean;
  managed: boolean;
  daily: number;
}
