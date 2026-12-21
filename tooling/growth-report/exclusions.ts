import { readFileSync, statSync } from 'node:fs';
import { resolve, sep } from 'node:path';

import { IDENTITY_CLAIM } from '@gyblos/protocol/identity-claim';

import { GROWTH_ERRORS, GROWTH_REPORT } from './constants';
import { GrowthReportError } from './errors';
import type { Exclusions } from './metrics';

const NODE_ID = /^[0-9a-f]{64}$/;
const WALLET = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const ACCOUNT = /^[1-9][0-9]{0,18}$/;
const KEYS = ['githubAccounts', 'githubLogins', 'nodes', 'wallets'] as const;

const shapeError = () => new GrowthReportError(GROWTH_ERRORS.exclusionsShape);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const matching = (pattern: RegExp) => (item: string) => pattern.test(item);
const isLogin = (item: string) =>
  item.length <= IDENTITY_CLAIM.maxAccountCharacters &&
  IDENTITY_CLAIM.githubAccount.test(item);

function identities(
  value: unknown,
  valid: (item: string) => boolean,
): string[] {
  if (!Array.isArray(value)) throw shapeError();
  return value.map((item) => {
    if (typeof item !== 'string' || !valid(item)) throw shapeError();
    return item;
  });
}

export function parseExclusions(value: unknown): Exclusions {
  if (!isRecord(value)) throw shapeError();
  const keys = Object.keys(value).sort();
  if (keys.length !== KEYS.length || keys.some((key, i) => key !== KEYS[i]))
    throw shapeError();
  return {
    nodes: new Set(identities(value.nodes, matching(NODE_ID))),
    wallets: new Set(identities(value.wallets, matching(WALLET))),
    accounts: new Set(identities(value.githubAccounts, matching(ACCOUNT))),
    logins: new Set(identities(value.githubLogins, isLogin)),
  };
}

export function privatePath(
  value: string | undefined,
  repoRoot: string,
  unset: string,
): string {
  if (value === undefined || value.trim() === '')
    throw new GrowthReportError(unset);
  const path = resolve(value);
  const root = resolve(repoRoot);
  if (path === root || path.startsWith(`${root}${sep}`))
    throw new GrowthReportError(GROWTH_ERRORS.privateOutside);
  return path;
}

export function loadExclusions(
  env: NodeJS.ProcessEnv,
  repoRoot: string,
  read: (path: string) => string,
): Exclusions {
  const path = privatePath(
    env[GROWTH_REPORT.exclusionsEnv],
    repoRoot,
    GROWTH_ERRORS.exclusionsUnset,
  );
  let text: string;
  try {
    text = read(path);
  } catch {
    throw new GrowthReportError(GROWTH_ERRORS.exclusionsRead);
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw shapeError();
  }
  return parseExclusions(value);
}

export function readPrivateExclusions(path: string): string {
  if (statSync(path).size > GROWTH_REPORT.maxExclusionsBytes)
    throw new Error('too large');
  return readFileSync(path, 'utf8');
}
