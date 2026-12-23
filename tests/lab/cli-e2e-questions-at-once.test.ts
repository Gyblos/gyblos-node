import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { test } from 'node:test';

import { SELLER_FAILURES } from '@gyblos/buyer/constants';
import { FILE_MODES } from '@gyblos/config';
import { MODEL_IDS } from '@gyblos/protocol/constants';

import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  CLI_E2E_MODEL,
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';
import { contractCompletion, type Completion } from '../support/fake-openai';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

type Host = Awaited<ReturnType<typeof cliE2eHost>>;
type Buyer = Awaited<ReturnType<Host['buyer']>>;

const ANSWER_MS = 500;
const SET_ASIDE = new RegExp(`${SELLER_FAILURES.LINE} .* retry_in=`);
const MODELS = [
  CLI_E2E_MODEL,
  MODEL_IDS.GEMMA_4_26B,
  MODEL_IDS.KIMI_K3,
  MODEL_IDS.GLM_5_3_FLASH,
];

const slowAnswer: Completion = (response) =>
  void setTimeout(() => contractCompletion('ok')(response), ANSWER_MS);

async function sellerOf(host: Host, models: readonly string[]) {
  const seller = await host.seller(
    CLI_E2E_OFFERS.PAID,
    CLI_E2E_PRICES.LOW,
    undefined,
    slowAnswer,
  );
  await seller.current().stop();
  const path = seller.env['GYBLOS_CONFIG']!;
  const config = await readFile(path, 'utf8');
  const offers = config.indexOf('[[offers]]');
  const listed = models.map((model) =>
    config
      .slice(offers)
      .replace(`model = "${CLI_E2E_MODEL}"`, `model = "${model}"`),
  );
  await writeFile(path, config.slice(0, offers) + listed.join('\n'), {
    mode: FILE_MODES.privateFile,
  });
  await seller.start();
  return seller;
}

async function asker(buyer: Buyer) {
  const headers = {
    authorization: `Bearer ${await buyer.token()}`,
    'content-type': 'application/json',
  };
  return async (model: string) => {
    const started = performance.now();
    const response = await fetch(`${buyer.url}/v1/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        max_tokens: 32,
        messages: [{ role: 'user', content: 'synthetic question' }],
      }),
    });
    const body = await response.text();
    return {
      outcome: response.ok ? 'answered' : body,
      ms: Math.round(performance.now() - started),
    };
  };
}

for (const [name, models, questions] of [
  ['two questions at once, one model', 1, 2],
  ['four questions at once, one model', 1, 4],
  ['two questions at once, two models', 2, 2],
  ['four questions at once, four models', 4, 4],
] as const)
  void test(
    `${name} of one seller: all answered on one channel, before and after it is open`,
    { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
    async (t) => {
      const host = await cliE2eHost();
      try {
        const listed = MODELS.slice(0, models);
        const seller = await sellerOf(host, listed);
        const buyer = await host.buyer([seller], (config) => {
          const { selection, maxTokens } = config.request;
          config.models = listed.map((modelId) => ({
            id: modelId,
            aliases: [],
            selection: { ...selection, modelId },
            maxTokens,
          }));
        });
        await buyer.start();
        const ask = await asker(buyer);
        for (const channels of ['no channel yet', 'channel open']) {
          const replies = await Promise.all(
            Array.from({ length: questions }, (_, index) =>
              ask(listed[index % models]!),
            ),
          );
          t.diagnostic(
            `${channels}: ${replies.map(({ ms }) => `${ms} ms`).join(', ')}`,
          );
          assert.deepEqual(
            replies.map(({ outcome }) => outcome),
            replies.map(() => 'answered'),
          );
          assert.equal((await buyer.pool()).length, 1);
        }
        const alone = await ask(CLI_E2E_MODEL);
        t.diagnostic(`one question alone: ${alone.ms} ms`);
        assert.equal(alone.outcome, 'answered');
        assert.equal(seller.generations(), 2 * questions + 1);
        assert.deepEqual(host.chain.errors(), []);
        assert.equal(host.externalBlocked(), false);
        const stopped = await buyer.current().stop();
        assert.equal(stopped.code, 0);
        assert.doesNotMatch(stopped.stderr, new RegExp(SELLER_FAILURES.LINE));
      } finally {
        await host.close();
      }
    },
  );
