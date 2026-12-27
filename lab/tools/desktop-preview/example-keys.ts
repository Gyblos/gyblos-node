// Browser-only API key summaries for the connection review.
import { PREVIEW } from './constants';

const KEY_ID = {
  CODING: '00000000-0000-4000-8000-000000000002',
  RESEARCH: '00000000-0000-4000-8000-000000000003',
  LAPTOP: '00000000-0000-4000-8000-000000000004',
} as const;

const KEY_MODEL = {
  CODING: 'DeepSeek V4.1 Flash 1214',
  LAPTOP: 'Qwen3 Coder 30B-A3B',
} as const;

const API_REQUESTS = [
  {
    keyId: KEY_ID.CODING,
    ageDays: 0,
    chargeAtomic: '620',
    tokens: 11_923,
    model: KEY_MODEL.CODING,
  },
  {
    keyId: KEY_ID.CODING,
    ageDays: 1,
    chargeAtomic: '480',
    tokens: 9_230,
    model: KEY_MODEL.CODING,
  },
  {
    keyId: KEY_ID.CODING,
    ageDays: 2,
    chargeAtomic: '510',
    tokens: 9_807,
    model: KEY_MODEL.CODING,
  },
  {
    keyId: KEY_ID.CODING,
    ageDays: 4,
    chargeAtomic: '390',
    tokens: 7_500,
    model: KEY_MODEL.CODING,
  },
  {
    keyId: KEY_ID.LAPTOP,
    ageDays: 9,
    chargeAtomic: '900',
    tokens: 15_000,
    model: KEY_MODEL.LAPTOP,
  },
  {
    keyId: KEY_ID.LAPTOP,
    ageDays: 10,
    chargeAtomic: '760',
    tokens: 12_667,
    model: KEY_MODEL.LAPTOP,
  },
  {
    keyId: KEY_ID.LAPTOP,
    ageDays: 10,
    chargeAtomic: '840',
    tokens: 14_000,
    model: KEY_MODEL.LAPTOP,
  },
  {
    keyId: KEY_ID.LAPTOP,
    ageDays: 11,
    chargeAtomic: '700',
    tokens: 11_667,
    model: KEY_MODEL.LAPTOP,
  },
  {
    keyId: KEY_ID.LAPTOP,
    ageDays: 13,
    chargeAtomic: '800',
    tokens: 13_333,
    model: KEY_MODEL.LAPTOP,
  },
] as const;

export function exampleApiRequests(now: number) {
  return API_REQUESTS.map(({ ageDays, ...request }, index) => ({
    ...request,
    id: 'api-request-' + index,
    at: now - ageDays * PREVIEW.dayMs - (index + 1) * PREVIEW.minuteMs,
  }));
}

export function exampleKeys(empty: boolean) {
  const key = (
    id: string,
    name: string,
    hint: string,
    limitAtomic: string,
    revoked = false,
  ) => {
    const spentAtomic = String(
      API_REQUESTS.filter((request) => request.keyId === id).reduce(
        (sum, request) => sum + BigInt(request.chargeAtomic),
        0n,
      ),
    );
    return {
      id,
      name,
      limitAtomic,
      spentAtomic,
      settledAtomic: spentAtomic,
      approvedAtomic: '0',
      reservedAtomic: '0',
      revoked,
      hint,
    };
  };
  return empty
    ? []
    : [
        key(KEY_ID.CODING, 'Coding tools', 'x7Qp', '10000'),
        key(KEY_ID.RESEARCH, 'Research', 'k2Ms', '50000'),
        key(KEY_ID.LAPTOP, 'Old laptop', 'Lw9d', '20000', true),
      ];
}
