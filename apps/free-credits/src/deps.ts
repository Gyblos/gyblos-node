import type { Signer } from '@gyblos/protocol/signing';
import type { RateLimiter } from '@gyblos/worker/rate-limit';

import type { CreditConfig } from './config';
import type { CreditsDatabase } from './d1-client';
import type { GithubFetch } from './github';

export interface CreditsDeps {
  config: CreditConfig | null;
  database: CreditsDatabase | null;
  signer: Signer | null;
  github: GithubFetch;
  limiters: { ip: RateLimiter | null; grant: RateLimiter | null };
  now: () => number;
  randomHex: (bytes: number) => string;
}

export interface CreditsReady {
  config: CreditConfig;
  database: CreditsDatabase;
  signer: Signer;
  github: GithubFetch;
  limiters: { ip: RateLimiter | null; grant: RateLimiter | null };
  now: () => number;
  randomHex: (bytes: number) => string;
}

export function readyDeps(deps: CreditsDeps): CreditsReady | null {
  if (!deps.config || !deps.database || !deps.signer) return null;
  return {
    config: deps.config,
    database: deps.database,
    signer: deps.signer,
    github: deps.github,
    limiters: deps.limiters,
    now: deps.now,
    randomHex: deps.randomHex,
  };
}
