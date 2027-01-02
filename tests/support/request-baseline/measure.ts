import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { BUYER_HTTP_DIAGNOSTICS, PAID_BUYER } from '@gyblos/buyer/constants';
import { FILE_MODES, ROLE_FILES, rolePathIn, ROUTES } from '@gyblos/config';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { NODE_CONFIG_FILENAME } from '@gyblos/node/constants';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';
import {
  DIAGNOSTIC_FORMAT,
  DIAGNOSTIC_LEVELS,
} from '@gyblos/runtime/constants';
import { readDiagnostics } from '@gyblos/runtime/diagnostics';

import { chatQuestions } from '../cli-e2e-chat';
import { CLI_E2E_WRITE_METHODS } from '../cli-e2e-constants';
import { CLI_E2E_MODEL, type CliE2eHost } from '../cli-e2e-host';
import { cliE2eOutcome, cliE2eStart } from '../cli-e2e-process';
import { BASELINE, type BaselinePath } from './constants';
import { startBaselineEngine } from './engine';
import { observeAnswer } from './observe';
import { between, type BaselineSample } from './report';
import { steady } from './steady';

const DEBUG_CONFIG = `version = 1
[node]
network = "${SOLANA_NETWORKS.MAINNET}"
[diagnostics]
level = "${DIAGNOSTIC_LEVELS.DEBUG}"
`;
const { component, operation } = BUYER_HTTP_DIAGNOSTICS;

export type Buyer = Awaited<ReturnType<CliE2eHost['buyer']>>;
export type Seller = Awaited<ReturnType<CliE2eHost['seller']>>;
type Engine = Awaited<ReturnType<typeof startBaselineEngine>>;

export interface Rig {
  host: CliE2eHost;
  engine: Engine;
  sellers: readonly Seller[];
  channelName: (id: string) => string;
  nextTag: () => string;
  signal: AbortSignal;
  requestGapMs: number;
}

export const recordTimings = (buyer: Buyer) =>
  writeFile(join(buyer.home.root, NODE_CONFIG_FILENAME), DEBUG_CONFIG, {
    mode: FILE_MODES.privateFile,
  });

export async function ask(
  { signal }: Rig,
  buyer: Buyer,
  tag: string,
  tokens: number,
) {
  signal.throwIfAborted();
  const answer = await observeAnswer(
    buyer.url + ROUTES.inference,
    {
      method: 'POST',
      headers: {
        authorization: `${PAID_BUYER.authScheme} ${await buyer.token()}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: CLI_E2E_MODEL,
        messages: [{ role: 'user', content: `${tag} synthetic question` }],
        max_tokens: tokens,
        stream: true,
      }),
    },
    BASELINE.requestMs,
    signal,
  );
  signal.throwIfAborted();
  return answer;
}

async function within<T>(read: () => Promise<T | undefined>) {
  const limit = performance.now() + BASELINE.settleMs;
  while (performance.now() < limit) {
    const value = await read().catch(() => undefined);
    if (value !== undefined) return value;
    await delay(BASELINE.pollMs);
  }
  return null;
}

export const recordedTimings = async (directory: string) =>
  (
    await readDiagnostics(directory, {
      component,
      operation,
      level: DIAGNOSTIC_LEVELS.DEBUG,
      limit: DIAGNOSTIC_FORMAT.maxRecords,
    })
  ).flatMap((record) => record.timing ?? []);

const timings = (buyer: Buyer) =>
  recordedTimings(
    rolePathIn(buyer.home.environment, P2P_ROLES.BUYER, ROLE_FILES.diagnostics),
  );

const settledAt = (buyer: Buyer) =>
  within(async () => {
    const pool = await buyer.pool();
    const settled = pool.every(
      ({ requestId, stored }) =>
        requestId === null &&
        stored?.pending === false &&
        stored.snapshot.reservedAtomic === '0',
    );
    return settled ? performance.now() : undefined;
  });

export async function channelOf(buyer: Buyer, { channelName }: Rig) {
  const snapshots = (await buyer.pool()).flatMap(({ stored }) =>
    stored ? [stored.snapshot] : [],
  );
  const snapshot = snapshots.length === 1 ? snapshots[0] : undefined;
  return {
    id: snapshot?.channelId ? channelName(snapshot.channelId) : null,
    open: snapshot?.state === SESSION_STATES.OPEN,
  };
}

const linesOf = (text: string) =>
  text.split('\n').filter((line) => line !== '');

async function countsNow(rig: Rig, buyer: Buyer) {
  const buyerLines = linesOf(await buyer.chainLog());
  const sellerLines = await Promise.all(
    rig.sellers.map(async (seller) => linesOf(await seller.chainLog()).length),
  );
  return {
    chain: [...rig.host.chain.calls()].reduce(
      (sum, [method, count]) =>
        CLI_E2E_WRITE_METHODS.includes(method) ? sum : sum + count,
      0,
    ),
    buyer: buyerLines.length,
    timed: buyerLines.filter((line) => line.startsWith('timed ')).length,
    seller: sellerLines.reduce((sum, count) => sum + count, 0),
    sent: rig.host.chain.sent().length,
  };
}

export const readCounts = (rig: Rig, buyer: Buyer) =>
  steady(() => countsNow(rig, buyer), BASELINE.steadyMs, BASELINE.settleMs);

export async function measured(
  rig: Rig,
  buyer: Buyer,
  round: number,
  path: BaselinePath,
  tokens: number,
): Promise<BaselineSample> {
  const tag = rig.nextTag();
  const channelBefore = await channelOf(buyer, rig);
  const recorded = (await timings(buyer)).length;
  const before = await readCounts(rig, buyer);
  const answer = await ask(rig, buyer, tag, tokens);
  const settledMs =
    answer.approvedAtomic === null ? null : await settledAt(buyer);
  const added = await within(async () => {
    const found = (await timings(buyer)).slice(recorded);
    return found.length > 0 ? found : undefined;
  });
  await delay(rig.requestGapMs, undefined, { signal: rig.signal });
  const after = await readCounts(rig, buyer);
  const channelAfter = await channelOf(buyer, rig);
  return {
    round,
    path,
    answer,
    engine: rig.engine.callsFor(tag),
    timing: added?.length === 1 ? added[0]! : null,
    channel: {
      before: channelBefore.id,
      after: channelAfter.id,
      open: channelAfter.open,
      transactions: after.sent - before.sent,
    },
    chainReads: after.chain - before.chain,
    buyerReads: after.buyer - before.buyer,
    timedReads: after.timed - before.timed,
    sellerReads: after.seller - before.seller,
    settledMs,
  };
}

export async function visibleText(rig: Rig, buyer: Buyer, seller: Seller) {
  rig.signal.throwIfAborted();
  const tag = rig.nextTag();
  const from = performance.now();
  const chat = cliE2eStart(['buyer', 'chat', '--seller', seller.role.nodeId], {
    cwd: buyer.home.root,
    env: buyer.env,
    answers: chatQuestions(`${tag} synthetic question`),
  });
  let shown: number | null = null;
  chat.child.stdout.on('data', () => {
    if (chat.stdout().includes(BASELINE.firstWord)) shown ??= performance.now();
  });
  const outcome = await cliE2eOutcome(chat);
  const [call] = rig.engine.callsFor(tag);
  return {
    answered: outcome.code === 0,
    firstTextMs: between(from, shown),
    beforeEngineMs: between(from, call?.receivedMs ?? null),
  };
}
