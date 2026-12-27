import assert from 'node:assert/strict';
import { glob, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { cliE2eApiKey, cliE2eQuestions } from '../support/cli-e2e-ask';
import { cliE2eSlowHost } from '../support/cli-e2e-slow';
import { cliE2eUntil } from '../support/cli-e2e-wait';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const ANSWER_MS = 120_000;

async function ledgerFile(root: string) {
  for await (const file of glob('**/api-keys.json', { cwd: root }))
    return join(root, file);
  return assert.fail('no key ledger');
}

async function lastUnfinished(file: string, answer: Promise<unknown>) {
  let kept = '';
  let done = false;
  void answer.finally(() => (done = true)).catch(() => undefined);
  while (!done) {
    const text = await readFile(file, 'utf8');
    if (JSON.parse(text).pending[0]?.executionDigest) kept = text;
    await delay(2);
  }
  assert.notEqual(kept, '');
  return kept;
}

void test(
  'a buyer killed twice before it writes down what an API key paid counts it once and keeps answering on the same channel',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: 240_000 },
  async () => {
    const { host, buyer, deposits } = await cliE2eSlowHost();
    try {
      await buyer.start();
      const key = await cliE2eApiKey(buyer, '1000000', ANSWER_MS);
      const own = () => cliE2eQuestions(buyer, ANSWER_MS);
      const paid: bigint[] = [];
      const answered = async (reply: ReturnType<typeof key.ask>) => {
        const { status, payment } = await reply;
        assert.equal(status, 200);
        paid.push(BigInt(payment!.approvedAtomic));
        return payment!;
      };
      await answered(own().ask('first'));
      const sent = deposits();
      const file = await ledgerFile(buyer.home.root);
      const question = key.ask('second');
      const unfinished = await lastUnfinished(file, question);
      const { approvedAtomic } = await answered(question);
      await buyer.current().stop('SIGKILL');
      await writeFile(file, unfinished);
      await buyer.start();
      await buyer.current().stop('SIGKILL');
      await buyer.start();
      const counted = await cliE2eUntil(
        async () => {
          const row = await key.listed();
          return row?.reservedAtomic === '0' ? row : undefined;
        },
        () => buyer.current().finished()?.stderr,
        'the key to count its answer',
      );
      assert.equal(counted.spentAtomic, approvedAtomic);
      assert.equal(counted.approvedAtomic, approvedAtomic);
      await answered(own().ask('third'));
      const last = await answered(key.ask('fourth'));
      assert.equal(
        (await key.listed())?.spentAtomic,
        String(BigInt(approvedAtomic) + BigInt(last.approvedAtomic)),
      );
      assert.equal(
        last.cumulativeAtomic,
        String(paid.reduce((sum, charge) => sum + charge)),
      );
      assert.equal((await buyer.pool()).length, 1);
      assert.equal(deposits(), sent);
    } finally {
      await host.close();
    }
  },
);
