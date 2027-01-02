import type { D1Database } from '@gyblos/worker/d1';
import type { RateLimiter } from '@gyblos/worker/rate-limit';

import type { Command } from '../constants';
import type { Account, Member } from '../contract';

export interface GatewayEnv {
  DB: D1Database;
  INFERENCE_METRICS?: string;
  REPORTS_ENABLED?: string;
  PRODUCT_ANALYTICS?: string;
  ANALYTICS_ACCOUNTS?: string;
  ANALYTICS_QUEUE?: { send: (message: string) => Promise<unknown> };
  ANALYTICS_MODELS?: string;
  ANALYTICS_SUPPLY?: string;
  CHANNEL_SNAPSHOT?: string;
  SETTLEMENT_AUDITS?: { get: (key: string) => Promise<string | null> };
  GRANT_ATTRIBUTION_FROM?: string;
  GRANT_ATTRIBUTION?: { measure: (request: string) => Promise<unknown> };
  ANALYTICS_LIMITER?: RateLimiter;
  ANALYTICS_EVENTS?: {
    submit: (
      body: string,
      origin: string,
      consent: boolean,
      visit: string,
    ) => Promise<boolean>;
  };
  ANALYTICS_FACTS?: {
    submitBatch: (body: string) => Promise<boolean>;
    forget: (reference: string) => Promise<boolean>;
  };
  ORIGIN: string;
  API_ORIGIN: string;
  ACCOUNTS: string;
  OPEN_SIGNUP?: string;
  SHARED_BUYERS?: string;
  PROMOTION_CREDITS?: { fetch(request: Request): Promise<Response> };
  PROMOTION_SIGNING_KEY?: string | CryptoKey;
  AUTH_SECRET: string;
  BYOK_MASTER: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  CREDITS_ENABLED?: string;
  TOPUPS_ENABLED?: string;
  MANAGED_BUYERS?: string;
  STRIPE_ENABLED?: string;
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  SOLANA_RPC_URL?: string;
  USDC_RECIPIENT?: string;
}
export interface GatewayPorts {
  waitUntil?: (task: Promise<unknown>) => void;
  metrics?: {
    now: () => number;
    arrived?: number;
    waitUntil: (task: Promise<unknown>) => void;
  };
  bridge: (
    account: Account,
    command: Command,
    body: unknown,
    signal: AbortSignal,
    maskScope?: string,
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
