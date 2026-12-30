import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { type BuyerSelectionConfig } from '@gyblos/buyer/selection-config';
import { ROUTES } from '@gyblos/config';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { X402Budget } from '@gyblos/desktop/x402-budget';
import { X402Client } from '@gyblos/desktop/x402-client';
import { desktopOpening } from '@gyblos/node/desktop-opening';
import { BUYER_API } from '@gyblos/protocol/buyer-api';

import { CLI_E2E } from './cli-e2e-constants';
import { CLI_E2E_OFFERS, CLI_E2E_PRICES, cliE2eHost } from './cli-e2e-host';
import { cliE2eAnySeller, cliE2eListed } from './cli-e2e-listed';
import { cliE2eMoney } from './cli-e2e-money';
import { contractCompletion } from './fake-openai';

export const MODELS = [
  'llama-3.3-70b',
  'glm-5.3-flash',
  'gemma-4-26b',
  'kimi-k3',
] as const;
type Model = (typeof MODELS)[number];
export const [FIRST, SECOND] = MODELS;
export const DEPOSIT = 1_000_000n;
const CHARGE = 8n;
const MAX_TOKENS = 64;
export const route = (modelId: Model) => ({
  id: modelId,
  aliases: [],
  selection: { modelId, variant: null, quantization: null },
  maxTokens: MAX_TOKENS,
});

export async function market(
  models: readonly Model[],
  usdcAtomic: bigint,
  desktop: boolean,
  environment: Record<string, string> = {},
) {
  const host = await cliE2eHost(environment);
  const steps: string[] = [];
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
  const noted = async <T>(step: string, asked: Promise<T>) => {
    const at = steps.push(step) - 1;
    const end = await asked;
    steps[at] = `${step}: ${String(end)}`;
    return end;
  };
  const explained = async (error: unknown) => {
    const pool = await buyer.pool().then(
      (rows) =>
        rows.map(({ terms, stored, uncertain, requestId }) => ({
          seller: sellers.findIndex(
            ({ role }) => role.nodeId === terms.sellerNodeId,
          ),
          state: stored?.snapshot.state,
          uncertain,
          asking: requestId !== null,
          pending: Boolean(stored?.pending),
          openingPending: Boolean(stored?.openingPending),
          notCreated: Boolean(stored?.notCreated),
          empty: Boolean(stored?.empty),
          settled: Boolean(stored?.settled),
        })),
      () => 'unreadable',
    );
    return new Error(JSON.stringify({ steps, pool }), { cause: error });
  };
  return {
    host,
    sellers,
    buyer,
    open,
    settled,
    hold,
    noted,
    explained,
  };
}

type Market = Awaited<ReturnType<typeof market>>;

export async function appOf({ buyer, noted }: Market) {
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
      noted(
        `app ${model}`,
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
      ),
    close: () => client.close(),
  };
}

export async function keyOf({ buyer, noted }: Market, limitUsdc = '5') {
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
  const ask = async (model: Model) => {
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
  return (model: Model) => noted(`key ${model}`, ask(model));
}
