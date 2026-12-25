import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { BATCH_METHODS } from '@gyblos/protocol/batch-channel';

import { cliE2eApiKey } from './cli-e2e-ask';
import { CLI_E2E_ENV, CLI_E2E_REPLY_LOST } from './cli-e2e-constants';
import { CLI_E2E_OFFERS, CLI_E2E_PRICES, cliE2eHost } from './cli-e2e-host';
import { cliE2eListed } from './cli-e2e-listed';
import { cliE2eMoney } from './cli-e2e-money';
import { paidReply } from './cli-e2e-seller-failures';
import { CLI_E2E_SLOW, cliE2eSlow } from './cli-e2e-slow';
import { cliE2eUntil } from './cli-e2e-wait';

const { deposit } = CLI_E2E_SLOW;
const COLLECTED = BigInt(BATCH_SESSION_DEFAULTS.minSettlementAtomic);
const ASLEEP_MS = 11 * 60_000;
const FINAL_MS = 90_000;
const RETRY_MS = 1_000;

export interface LastAnswer {
  caller: 'the owner' | 'an API key';
  ends: 'dies' | 'sleeps';
  collected: boolean;
}

export async function answersAfterUnconfirmed({
  caller,
  ends,
  collected,
}: LastAnswer) {
  const directory = await mkdtemp(join(tmpdir(), 'gyblos-cli-e2e-last-'));
  const refusing = join(directory, 'refusing');
  const host = await cliE2eHost({ [CLI_E2E_ENV.refusedMethod]: refusing });
  try {
    const seller = await host.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.HIGH);
    const buyer = await host.buyer([seller], (config) => {
      config.request.maxAtomic = '9000';
      config.request.priceCeilings = {
        inputAtomicPerMtok: '200000000',
        outputAtomicPerMtok: '400000000',
      };
    });
    const funded = await buyer.balance();
    await buyer.start();
    const key = await cliE2eApiKey(buyer, String(deposit));
    const from = caller === 'the owner' ? buyer : key;
    let asked = 0;
    let signed = 0n;
    const ask = () => from.ask(`synthetic question ${++asked}`);
    const paid = async () => {
      const reply = await ask();
      assert.equal(reply.execution, 'paid', paidReply(buyer, reply));
      return BigInt(reply.payment?.cumulativeAtomic ?? '0');
    };
    while (signed < COLLECTED) signed = await paid();
    cliE2eSlow(host);
    await writeFile(
      refusing,
      collected
        ? `${BATCH_METHODS.APPROVE} ${CLI_E2E_REPLY_LOST}`
        : BATCH_METHODS.APPROVE,
    );
    const last = (await paid()) - signed;
    const [row] = await buyer.pool();
    assert.equal(row?.uncertain, true);
    if (ends === 'dies') await buyer.current().stop('SIGKILL');
    else buyer.current().child.kill('SIGSTOP');
    await rm(refusing);
    const charged = signed + (collected ? last : 0n);
    const sent = host.chain.sent().length;
    await host.advance(ASLEEP_MS);
    await cliE2eUntil(
      async () => host.chain.sent().length > sent || undefined,
      () => seller.current().finished()?.stderr,
      'the seller closes the channel',
    );
    await cliE2eListed(host, seller);
    if (ends === 'dies') await buyer.start();
    else buyer.current().child.kill('SIGCONT');
    const deadline = Date.now() + FINAL_MS;
    let reply = await ask();
    while (reply.execution !== 'paid' && Date.now() < deadline) {
      assert.equal(reply.neverSent, true, paidReply(buyer, reply));
      await delay(RETRY_MS);
      reply = await ask();
    }
    assert.equal(reply.execution, 'paid', paidReply(buyer, reply));
    const next = BigInt(reply.payment?.cumulativeAtomic ?? '0');
    assert.ok(next > 0n && next < signed);
    const [renewed] = await buyer.pool();
    assert.equal(renewed?.priorSpentAtomic, String(charged));
    const { wallet, held } = await cliE2eMoney(host, buyer);
    assert.equal(wallet + held + charged, funded);
    const used = await key.listed();
    assert.equal(used?.reservedAtomic, '0');
    assert.equal(
      used?.spentAtomic,
      caller === 'the owner' ? '0' : String(signed + last + next),
    );
    assert.deepEqual(host.chain.errors(), []);
  } finally {
    await host.close();
    await rm(directory, { recursive: true });
  }
}
