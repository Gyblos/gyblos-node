import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  batchPoolChannelPaths,
  batchPoolPathsIn,
} from '@gyblos/config/home-payments';
import { BATCH_METHODS } from '@gyblos/protocol/batch-channel';
import { MODEL_IDS } from '@gyblos/protocol/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { cliE2eApiKey, cliE2eQuestions } from './cli-e2e-ask';
import { CLI_E2E, CLI_E2E_ENV, CLI_E2E_PART_LOST } from './cli-e2e-constants';
import { CLI_E2E_OFFERS, CLI_E2E_PRICES, cliE2eHost } from './cli-e2e-host';
import {
  answeredAfterClose,
  CLI_E2E_HIGH_CEILINGS,
  paidExactly,
  type UnconfirmedPayment,
} from './cli-e2e-last-answer';
import { paidReply } from './cli-e2e-seller-failures';
import { CLI_E2E_SLOW, cliE2eSlow } from './cli-e2e-slow';
import { cliE2eTokenizer } from './cli-e2e-tokenizer';
import { cliE2eUntil } from './cli-e2e-wait';
import { chunk, DONE, finish, HEADERS, usage } from './fake-openai';

const MODEL = MODEL_IDS.QWEN3_0_6B;
const WORDS = 200;
const MAX_TOKENS = 256;
const MAX_ATOMIC = 60_000n;

interface JournalPart {
  intent: { index: number; bill: { cumulativeAtomic: string } };
  voucher: unknown;
}

async function signedParts(state: string) {
  const { requests, blocks } = JSON.parse(await readFile(state, 'utf8'));
  const open = Object.values<{ requestId: string; accepted: boolean }>(
    requests,
  ).find((request) => !request.accepted);
  const parts: {
    accepted: JournalPart['intent'] | null;
    pending: JournalPart | null;
  } = blocks?.[open?.requestId ?? ''];
  return parts?.accepted && parts.pending?.voucher
    ? {
        paid: BigInt(parts.accepted.bill.cumulativeAtomic),
        signed: BigInt(parts.pending.intent.bill.cumulativeAtomic),
      }
    : undefined;
}

export async function answersAfterLostPart({
  caller,
  ends,
}: UnconfirmedPayment) {
  const directory = await mkdtemp(join(tmpdir(), 'gyblos-cli-e2e-part-'));
  const refusing = join(directory, 'refusing');
  const counter = await cliE2eTokenizer();
  const host = await cliE2eHost({
    ...counter.env,
    [CLI_E2E_ENV.refusedMethod]: refusing,
  });
  try {
    const seller = await host.seller(
      CLI_E2E_OFFERS.PAID,
      CLI_E2E_PRICES.HIGH,
      undefined,
      (response) =>
        response
          .writeHead(200, { ...HEADERS, 'content-type': 'text/event-stream' })
          .end(
            Array.from({ length: WORDS }, () => chunk('word ')).join('') +
              finish() +
              usage(3, WORDS) +
              DONE,
          ),
      { model: MODEL, beforeStart: ['tokenizer'] },
    );
    const buyer = await host.buyer([seller], (config) => {
      config.request.selection.modelId = MODEL;
      config.request.maxTokens = MAX_TOKENS;
      config.request.maxAtomic = String(MAX_ATOMIC);
      config.request.priceCeilings = CLI_E2E_HIGH_CEILINGS;
    });
    const counts = await buyer.run(['tokenizer']);
    assert.equal(counts.code, 0, counts.stderr);
    const funded = await buyer.balance();
    await buyer.start();
    const key = await cliE2eApiKey(
      buyer,
      String(CLI_E2E_SLOW.deposit),
      CLI_E2E.stepMs,
      MODEL,
    );
    const from =
      caller === 'the owner'
        ? cliE2eQuestions(buyer, CLI_E2E.stepMs, MODEL)
        : key;
    const ask = (content: string) => from.ask(content, undefined, MAX_TOKENS);
    const first = await ask('synthetic question 1');
    assert.equal(first.execution, 'paid', paidReply(buyer, first));
    cliE2eSlow(host);
    await writeFile(refusing, `${BATCH_METHODS.EXECUTE} ${CLI_E2E_PART_LOST}`);
    const cut = 'synthetic question that is cut';
    const asking = ask(cut).catch(() => undefined);
    const { state } = batchPoolChannelPaths(
      batchPoolPathsIn(buyer.home.environment),
      seller.role.nodeId,
    );
    const { paid, signed } = await cliE2eUntil(
      () => signedParts(state),
      () => buyer.current().finished()?.stderr,
      'the buyer signs a second part',
    );
    assert.ok(paid > BigInt(first.payment?.cumulativeAtomic ?? '0'));
    assert.ok(signed > paid);
    const next = await answeredAfterClose({
      host,
      seller,
      buyer,
      ends,
      ask: () => ask('synthetic question 2'),
      restore: () => rm(refusing),
      model: MODEL,
    });
    await asking;
    await paidExactly(host, buyer, funded, paid);
    const answered = seller.generations();
    const again = await ask(cut);
    assert.equal(again.error, SESSION_CODES.STATUS_UNKNOWN);
    assert.equal(again.neverSent, true);
    assert.equal(seller.generations(), answered);
    const used = await key.listed();
    assert.equal(used?.reservedAtomic, '0');
    assert.equal(
      used?.spentAtomic,
      caller === 'the owner' ? '0' : String(paid + next),
    );
    assert.deepEqual(host.chain.errors(), []);
  } finally {
    await host.close();
    await counter.close();
    await rm(directory, { recursive: true });
  }
}
