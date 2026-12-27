import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

import { main as channelsMain } from '@gyblos/node-app/buyer-channels-cli';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import type { BatchRecoveryResult } from '@gyblos/payments-upto/batch-session';
import {
  OPENING_STATUS,
  type OpeningStatus,
} from '@gyblos/protocol/payment-session';
import type { DiagnosticRecord } from '@gyblos/runtime/diagnostics';

import { multisellerLoopback } from './multiseller-session';
import { until } from './rpc-route';

export const explain = (minutes: number) =>
  `The seller is asked to settle now and your refund arrives right away. If the seller doesn't answer, your wallet closes the channel on chain: the seller has ${minutes} minutes to claim what you already spent, then the rest comes back to your wallet. This needs a small SOL network fee.\n`;
export const DOCS =
  'Details: https://docs.gyblos.com/en/buyers/payment-channel-settings#close-a-channel\n';

type Fixture = Awaited<ReturnType<typeof multisellerLoopback>>;
type Pool = ReturnType<typeof createBuyerSessionPool>;

export async function opened(t: TestContext, second = '56'.repeat(32)) {
  const f = await multisellerLoopback(undefined, undefined, undefined, {
    buyerNodeId: '12'.repeat(32),
    sellers: ['34'.repeat(32), second],
  });
  t.after(f.close);
  const signal = new AbortController().signal;
  const pool = createBuyerSessionPool(f.options);
  await pool.execute(await f.offers[0]!.quote(1), f.offers[0]!.input, signal);
  await pool.execute(await f.offers[1]!.quote(2), f.offers[1]!.input, signal);
  await pool.close();
  return f;
}

export async function opening(t: TestContext) {
  const f = await multisellerLoopback(null);
  t.after(f.close);
  let shown: OpeningStatus = OPENING_STATUS.UNKNOWN;
  Object.assign(f.a.buyerOptions, { openingStatus: async () => shown });
  const pool = createBuyerSessionPool(f.options);
  const preparing = pool.prepare(await f.offers[0]!.quote(1), t.signal);
  preparing.catch(() => undefined);
  await until(async () => f.a.calls.includes('deposit'));
  await pool.close();
  await assert.rejects(preparing);
  return { ...f, show: () => (shown = OPENING_STATUS.PRESENT) };
}

export function run(
  f: Fixture,
  args: readonly string[],
  overrides: {
    pool?: () => Pool;
    closeChannel?: Pool['closeChannel'];
    close?: () => Promise<void>;
    start?: () => Promise<never>;
    withdraw?: (channelId: string) => Promise<BatchRecoveryResult | null>;
    mainnet?: boolean;
    confirm?: (question: string) => Promise<boolean>;
  } = {},
) {
  const out: string[] = [];
  const err: string[] = [];
  const withdrawn: string[] = [];
  const questions: string[] = [];
  const records: DiagnosticRecord[] = [];
  let started = 0;
  const code = channelsMain(['close', ...args], {
    environment: { GYBLOS_HOME: join(f.a.root, 'multi') },
    now: f.a.now,
    out: (text) => out.push(text),
    err: (text) => err.push(text),
    diagnostics: (record) => records.push(record),
    start: async () => {
      started++;
      if (overrides.start) return overrides.start();
      const pool = (
        overrides.pool ?? (() => createBuyerSessionPool(f.options))
      )();
      return {
        closeChannel: overrides.closeChannel ?? pool.closeChannel,
        close: async () => {
          await pool.close();
          await overrides.close?.();
        },
      };
    },
    withdraw: async (channelId) => {
      withdrawn.push(channelId);
      return (await overrides.withdraw?.(channelId)) ?? null;
    },
    wallet: async () => ({
      mainnet: overrides.mainnet ?? false,
      buyer: 'synthetic-buyer-wallet',
    }),
    confirm: async (question) => {
      questions.push(question);
      return (await overrides.confirm?.(question)) ?? false;
    },
  });
  return {
    code,
    out,
    err,
    withdrawn,
    questions,
    records,
    started: () => started,
  };
}

export function offline(f: Fixture) {
  return () =>
    createBuyerSessionPool({
      ...f.options,
      operationMs: 1000,
      endpoint: {
        ...f.options.endpoint,
        connect: async () => {
          throw new Error('synthetic seller offline');
        },
      },
    });
}
