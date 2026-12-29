import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import {
  parseBuyerSelectionConfig,
  type BuyerSelectionConfig,
} from '@gyblos/buyer/selection-config';
import { FILE_MODES, ROUTES } from '@gyblos/config';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { X402Budget } from '@gyblos/desktop/x402-budget';
import { X402Client } from '@gyblos/desktop/x402-client';
import { serializeBuyerConfigDocument } from '@gyblos/node/buyer-config-serialize';
import { parseBuyerConfigToml } from '@gyblos/node/buyer-config-toml';
import { desktopOpening } from '@gyblos/node/desktop-opening';
import { BUYER_API } from '@gyblos/protocol/buyer-api';

import { batchDeferred } from '../support/batch-deferred';
import { chatAnswerCount } from '../support/cli-e2e-chat';
import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';
import { cliE2eAnySeller, cliE2eListed } from '../support/cli-e2e-listed';
import { cliE2eMoney } from '../support/cli-e2e-money';
import { cliE2eUntil } from '../support/cli-e2e-wait';
import { contractCompletion } from '../support/fake-openai';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const MODELS = [
  'llama-3.3-70b',
  'glm-5.3-flash',
  'gemma-4-26b',
  'kimi-k3',
] as const;
type Model = (typeof MODELS)[number];
const [FIRST, SECOND] = MODELS;
const DEPOSIT = 1_000_000n;
const CHARGE = 8n;
const MAX_TOKENS = 64;
const JOURNEY = {
  skip: NATIVE_CAPABILITY.transportSkip,
  timeout: 2 * CLI_E2E.caseMs,
};

const route = (modelId: Model) => ({
  id: modelId,
  aliases: [],
  selection: { modelId, variant: null, quantization: null },
  maxTokens: MAX_TOKENS,
});

async function market(
  models: readonly Model[],
  usdcAtomic: bigint,
  desktop: boolean,
) {
  const host = await cliE2eHost();
  let answer = Promise.resolve();
  const sellers: Awaited<ReturnType<typeof host.seller>>[] = [];
  for (const model of models)
    sellers.push(
      await host.seller(
        CLI_E2E_OFFERS.PAID,
        CLI_E2E_PRICES.LOW,
        undefined,
        (response) =>
          void answer.then(() => contractCompletion('ok')(response)),
        { model },
      ),
    );
  const buyer = await host.buyer(
    sellers,
    (config: BuyerSelectionConfig) => {
      cliE2eAnySeller(host)(config);
      config.request.maxAtomic = String(DEPOSIT);
      config.request.maxTokens = MAX_TOKENS;
      config.request.selection = route(models[0]!).selection;
      if (desktop) config.models = models.map(route);
      config.session = { ...config.session!, depositAtomic: String(DEPOSIT) };
    },
    { ...(desktop && { desktopChosenPrices: true }), usdcAtomic },
  );
  for (const [index, seller] of sellers.entries())
    await cliE2eListed(host, seller, models[index]!);
  const open = async () =>
    (await buyer.pool())
      .filter(({ stored }) => stored?.snapshot.state === 'open')
      .map(
        ({ terms }) =>
          models[
            sellers.findIndex(({ role }) => role.nodeId === terms.sellerNodeId)
          ],
      );
  const settled = async (answered: bigint) => {
    host.chain.sync();
    const money = await cliE2eMoney(host, buyer);
    const live = money.rows.filter(({ state }) => state === 'open');
    const unpaid = live.reduce((sum, row) => sum + BigInt(row.usedAtomic), 0n);
    assert.equal(
      money.wallet + money.held + answered * CHARGE - unpaid,
      usdcAtomic,
      'every atomic is in the wallet, in a channel or paid for an answer',
    );
    assert.deepEqual(host.chain.errors(), []);
    assert.equal(host.externalBlocked(), false);
  };
  const hold = (until: Promise<void>) => void (answer = until);
  return { host, sellers, buyer, open, settled, hold };
}

type Buyer = Awaited<ReturnType<typeof market>>['buyer'];

async function appOf(buyer: Buyer) {
  let saved: string | undefined;
  const budget = new X402Budget(
    {
      read: async () => saved,
      write: async (text) => void (saved = text),
    },
    desktopOpening(buyer.home.environment),
  );
  const client = new X402Client(budget, fetch, SOLANA_NETWORKS.MAINNET);
  const policy = await client.connect(
    buyer.url + ROUTES.inference,
    await buyer.token(),
    true,
  );
  await budget.authorize(policy, '100000000');
  return {
    auto: async (model: Model) =>
      client
        .send(
          randomUUID(),
          'synthetic question',
          undefined,
          BUYER_API.AUTO,
          policy.autoRoutes?.find(({ modelId }) => modelId === model),
        )
        .then(
          () => 'answered',
          (error: unknown) => {
            assert.ok(error instanceof Error && 'code' in error);
            assert.ok('neverSent' in error && error.neverSent === true);
            return error.code;
          },
        ),
    close: () => client.close(),
  };
}

void test(
  'with one deposit, Auto in the app switches between two models and closes one idle channel for each switch',
  JOURNEY,
  async () => {
    const made = await market([FIRST, SECOND], DEPOSIT, true);
    try {
      await made.buyer.start();
      const app = await appOf(made.buyer);
      let answered = 0n;
      for (const model of [FIRST, SECOND, FIRST, FIRST, SECOND]) {
        assert.equal(await app.auto(model), 'answered');
        answered++;
        assert.deepEqual(await made.open(), [model]);
        await made.settled(answered);
      }
      await app.close();
    } finally {
      await made.host.close();
    }
  },
);

void test(
  'with two deposits, Auto in the app answers with four models and closes the least recently used channels',
  JOURNEY,
  async () => {
    const made = await market(MODELS, 2n * DEPOSIT, true);
    try {
      await made.buyer.start();
      const app = await appOf(made.buyer);
      for (const [index, model] of MODELS.entries()) {
        assert.equal(await app.auto(model), 'answered');
        assert.deepEqual(
          new Set(await made.open()),
          new Set(MODELS.slice(Math.max(0, index - 1), index + 1)),
        );
        await made.settled(BigInt(index + 1));
        await made.host.advance(1000);
      }
      await app.close();
    } finally {
      await made.host.close();
    }
  },
);

void test(
  'with one deposit, the terminal chat without a seller answers with a second model',
  JOURNEY,
  async () => {
    const made = await market([FIRST, SECOND], DEPOSIT, false);
    const { buyer } = made;
    try {
      const chat = () =>
        buyer.run(['buyer', 'chat'], ['synthetic question', '/exit']);
      const first = await chat();
      assert.equal(chatAnswerCount(first.stdout), 1, first.stderr);
      const config = parseBuyerSelectionConfig(
        parseBuyerConfigToml(await readFile(buyer.configPath, 'utf8')),
      );
      config.request.selection = route(SECOND).selection;
      await writeFile(buyer.configPath, serializeBuyerConfigDocument(config), {
        mode: FILE_MODES.privateFile,
      });
      const second = await chat();
      assert.equal(second.code, 0, second.stderr);
      assert.equal(chatAnswerCount(second.stdout), 1, second.stderr);
      assert.deepEqual(await made.open(), [SECOND]);
      await made.settled(2n);
    } finally {
      await made.host.close();
    }
  },
);

async function keyOf(buyer: Buyer, limitUsdc = '5') {
  const created = await buyer.run([
    'buyer',
    'keys',
    'create',
    `synthetic-tool-${limitUsdc}`,
    '--limit',
    limitUsdc,
    '--json',
  ]);
  assert.equal(created.code, 0, created.stderr || created.stdout);
  const { data }: { data: { secret: string } } = JSON.parse(created.stdout);
  return async (model: Model) => {
    const response = await fetch(buyer.url + ROUTES.inference, {
      method: 'POST',
      signal: AbortSignal.timeout(CLI_E2E.stepMs),
      headers: {
        authorization: `Bearer ${data.secret}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: 'synthetic question' }],
        max_tokens: 16,
      }),
    });
    await response.body?.cancel();
    return response.status;
  };
}

void test(
  'with one deposit, an API key that names only the model switches between two models',
  JOURNEY,
  async () => {
    const made = await market([FIRST, SECOND], DEPOSIT, true);
    try {
      await made.buyer.start();
      const ask = await keyOf(made.buyer);
      for (const [index, model] of [FIRST, SECOND, FIRST].entries()) {
        assert.equal(await ask(model), 200);
        assert.deepEqual(await made.open(), [model]);
        await made.settled(BigInt(index + 1));
      }
      const limited = await keyOf(made.buyer, '0.00001');
      assert.notEqual(await limited(SECOND), 200);
      assert.deepEqual(await made.open(), [FIRST]);
      await made.settled(3n);
    } finally {
      await made.host.close();
    }
  },
);

const OFFSETS_MS = [0, 400, 1200];
void test(
  'an API key and the app that want the channel of each other at once lose no money, and the next questions are answered',
  JOURNEY,
  async (t) => {
    const made = await market([FIRST, SECOND], DEPOSIT, true);
    try {
      await made.buyer.start();
      const app = await appOf(made.buyer);
      const key = await keyOf(made.buyer);
      let answered = 0n;
      for (const offset of OFFSETS_MS) {
        assert.equal(await key(FIRST), 200);
        const [second, first] = await Promise.all([
          app.auto(SECOND),
          delay(offset).then(() => key(FIRST)),
        ]);
        t.diagnostic(JSON.stringify({ offset, first, second }));
        const ends = [first === 200, second === 'answered'];
        assert.ok(ends.includes(true));
        answered += 1n + BigInt(ends.filter(Boolean).length);
        await made.settled(answered);
        assert.equal((await made.open()).length, 1);
      }
      await app.close();
    } finally {
      await made.host.close();
    }
  },
);

const BUSY_MS = 3000;
void test(
  'the idle channel of a seller that answers another buyer is closed once that seller has a free turn',
  JOURNEY,
  async () => {
    const made = await market([FIRST, SECOND], DEPOSIT, true);
    const { host, sellers, buyer, hold } = made;
    try {
      const other = await host.buyer([sellers[0]!], (config) => {
        config.request.selection = route(FIRST).selection;
      });
      await buyer.start();
      await other.start();
      const app = await appOf(buyer);
      assert.equal(await app.auto(FIRST), 'answered');
      const before = sellers[0]!.generations();
      const long = batchDeferred<void>();
      hold(long.promise);
      const answering = other.ask('long question').then(
        ({ status }) => status,
        () => undefined,
      );
      await cliE2eUntil(
        async () => sellers[0]!.generations() > before || undefined,
        () => other.current().stderr() || undefined,
        'the long answer has started',
      );
      hold(Promise.resolve());
      const free = setTimeout(() => long.resolve(), BUSY_MS);
      assert.equal(await app.auto(SECOND), 'answered');
      clearTimeout(free);
      long.resolve();
      assert.equal(await answering, 200);
      assert.deepEqual(await made.open(), [SECOND]);
      await made.settled(2n);
      await app.close();
    } finally {
      await host.close();
    }
  },
);
