import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

import { freeErrorView } from '@gyblos/buyer/chat-errors';
import type { OptionInput } from '@gyblos/buyer/option-needs';
import {
  sellerBusyNotice,
  type SellerBusyNotice,
} from '@gyblos/buyer/seller-busy-notice';
import { classifyPaidError } from '@gyblos/buyer/session-errors';
import type { prepareSellerChannel } from '@gyblos/buyer/session-prepare';
import { executeWelcome, welcomeRoute } from '@gyblos/buyer/welcome-execution';
import { MAINNET, MAINNET_USDC } from '@gyblos/config';
import { WELCOME_NODES } from '@gyblos/config/desktop-login';
import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import { setupRole } from '@gyblos/node/roles';
import {
  CONTROL_METERING_MODES,
  ENGINE_DONE_REASONS,
  FREE_CHAT_ROLES,
  FREE_EXECUTION,
  FREE_EXECUTION_CODES,
  P2P_ROLES,
  REQUEST_OPTIONS,
} from '@gyblos/protocol/constants';
import type { FreeExecutionRequest } from '@gyblos/protocol/free-execution';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import { catalogDigestV2, signPublicV2 } from '@gyblos/protocol/public-v2';
import {
  bytesHex,
  publicAddressBytes,
} from '@gyblos/protocol/public-validation';
import { FreeClientError } from '@gyblos/transport-iroh/free-client';

import { discoveryResponse } from './support/buyer-discovery';
import { buyer } from './support/free-credits-fixture';
import {
  BUDGET,
  claimedFixture,
  remaining,
} from './support/free-credits-usage-helpers';
import { memoryEndpoint } from './support/memory-endpoint';
import { empty, renewalRig } from './support/renewal-rig';
import { welcomeFixture } from './support/welcome-spending';

const ANSWER = {
  text: 'answered',
  usage: { inputTokens: 1, outputTokens: 1 },
  finishReason: ENGINE_DONE_REASONS.STOP,
};
const INPUT = {
  messages: [{ role: FREE_CHAT_ROLES.USER, content: 'hello' }],
  maxTokens: 5,
};
const CREDIT = WELCOME_NODES[0];
const refusedPlace = () =>
  new FreeClientError(FREE_EXECUTION_CODES.BUSY, true, true);

async function creditListing(t: TestContext) {
  const { run, home, config } = await renewalRig(t, () => [empty]);
  const { grant } = await claimedFixture();
  const buyerNodeId = bytesHex(publicAddressBytes(buyer.address));
  run.request.params.buyerNodeId = buyerNodeId;
  run.context.remoteNodeId = buyerNodeId;
  const { node } = CREDIT;
  Object.assign(CREDIT, { node: run.catalog.nodeId });
  t.after(() => Object.assign(CREDIT, { node }));
  const model = run.catalog.models[0]!;
  const catalog = {
    ...run.catalog,
    models: [
      {
        ...model,
        modelId: CREDIT.id,
        pricing: { ...model.pricing, network: MAINNET, asset: MAINNET_USDC },
      },
    ],
  };
  const selection = { ...run.request.params.selection, modelId: CREDIT.id };
  run.context.catalog = await signPublicV2(catalog, run.nodeSigner);
  run.context.models = [
    {
      ...run.context.models[0]!,
      selection,
      meteringMode: CONTROL_METERING_MODES.DECLARED,
    },
  ];
  const presence = await signPublicV2(
    {
      ...run.known.presence!,
      catalogDigest: await catalogDigestV2(catalog),
    },
    run.nodeSigner,
  );
  const entry = { catalog: run.context.catalog, presence };
  t.mock.method(globalThis, 'fetch', async () => discoveryResponse([entry]));
  const now = run.context.now();
  t.mock.method(Date, 'now', () => now);
  const request = {
    ...config.request,
    selection,
    network: MAINNET,
    asset: MAINNET_USDC,
    maxAtomic: '1000',
  };
  return { run, home, config: { ...config, request }, grant };
}

async function creditQuestion(
  t: TestContext,
  {
    losses = 0,
    partial = false,
    asked,
    resendAfterSend = true,
  }: {
    losses?: number;
    partial?: boolean;
    asked?: Partial<OptionInput>;
    resendAfterSend?: boolean;
  } = {},
) {
  const { run, home, config, grant } = await creditListing(t);
  run.context.models = run.context.models.map((model) => ({
    ...model,
    options: Object.values(REQUEST_OPTIONS),
  }));
  await setupRole({ role: P2P_ROLES.BUYER, mint: MAINNET_USDC });
  const sent: string[] = [];
  const options: unknown[] = [];
  let balances = 0;
  const context = {
    prepared: {
      config,
      identity: { verify: async () => ({ ok: true }) },
      discovery: home.state,
      stats: { rows: new Map(), save: async () => {} },
    },
    endpoint: memoryEndpoint(run),
    relayOnly: false,
    sessionAccess: {
      check: async () => true,
      valid: () => true,
      welcome: {
        required: async () => true,
        balance: async () => {
          balances++;
          return { grant, valueUsdMicros: BUDGET };
        },
      },
    },
    dependencies: {
      resendAfterSend,
      execute: async (
        _winner: unknown,
        { quote, input }: FreeExecutionRequest,
        _signal: AbortSignal,
        onDelta?: (text: string) => Promise<void>,
      ) => {
        sent.push(quote.offer.requestId);
        options.push(input.options);
        if (input.options)
          throw new FreeClientError(
            FREE_EXECUTION_CODES.UNSUPPORTED,
            true,
            true,
          );
        if (sent.length > losses) return ANSWER;
        if (partial) await onDelta?.('Hel');
        throw refusedPlace();
      },
    },
  } as unknown as Parameters<typeof prepareSellerChannel>[0];
  let told = 0;
  const ask = welcomeRoute(
    context,
    {
      checkInterruptedQuestion: async () => {},
      checkBeforeExternalExecution: () => {},
    } as unknown as Parameters<typeof welcomeRoute>[1],
    run.request.params.buyer,
    { onSellerBusy: () => void told++ },
  );
  return {
    run,
    sent,
    options,
    notices: () => told,
    balances: () => balances,
    ask: (notice?: SellerBusyNotice) =>
      ask(
        { ...INPUT, ...asked },
        AbortSignal.timeout(20_000),
        async () => {},
        notice && {
          ...run.request.params,
          selection: config.request.selection,
          dispatch: { paid: false, dispatched: false, notice },
        },
      ),
  };
}

void test('a welcome credit question waits for a seller with no place when it asks the price', async (t) => {
  const question = await creditQuestion(t);
  question.run.setReadiness({ busy: true });
  const freed = setTimeout(
    () => question.run.setReadiness({ busy: false }),
    600,
  );
  t.after(() => clearTimeout(freed));
  const told: boolean[] = [];
  const { text } = await question.ask(
    sellerBusyNotice((busy) => told.push(busy)),
  );
  assert.equal(text, ANSWER.text);
  assert.equal(question.sent.length, 1);
  assert.equal(question.balances(), 1);
  assert.equal(question.notices(), 1);
  assert.deepEqual(told, [true]);
});

void test('a welcome credit question whose place was taken after its price asks for a new price', async (t) => {
  const question = await creditQuestion(t, { losses: 2 });
  const { text } = await question.ask();
  assert.equal(text, ANSWER.text);
  assert.equal(question.sent.length, 3);
  assert.equal(new Set(question.sent).size, 3);
  assert.equal(question.balances(), 1);
});

void test('a welcome credit question is never sent again when the buyer forbids it', async (t) => {
  const options = { temperature: 0 };
  const { ask, options: sent } = await creditQuestion(t, {
    asked: { options, preferred: [REQUEST_OPTIONS.TEMPERATURE] },
    resendAfterSend: false,
  });
  await assert.rejects(ask(), { code: FREE_EXECUTION_CODES.UNSUPPORTED });
  assert.deepEqual(sent, [options]);
});

void test('a welcome credit question leaves out an optional option that the engine refuses', async (t) => {
  const options = { temperature: 0 };
  const optional = await creditQuestion(t, {
    asked: { options, preferred: [REQUEST_OPTIONS.TEMPERATURE] },
  });
  assert.equal((await optional.ask()).text, ANSWER.text);
  assert.deepEqual(optional.options, [options, undefined]);
});

void test('a welcome credit answer that already started is never asked again', async (t) => {
  const question = await creditQuestion(t, { losses: 1, partial: true });
  await assert.rejects(question.ask(), { code: FREE_EXECUTION_CODES.BUSY });
  assert.equal(question.sent.length, 1);
});

void test('a welcome credit question a seller already read is never called unsent', async () => {
  const { request } = await welcomeFixture();
  const { offer } = request.quote;
  let asked = 0;
  const error: unknown = await executeWelcome({
    signal: new AbortController().signal,
    input: INPUT,
    sign: buyer.signer,
    nodeId: offer.nodeId,
    modelId: offer.selection.modelId,
    balance: async () => ({
      grant: request.credit!.grant,
      valueUsdMicros: BUDGET,
    }),
    select: async () => {
      if (asked > 0)
        throw new UnsentSellerChoiceError(
          SESSION_CODES.UNVERIFIED,
          offer.nodeId,
        );
      return { nodeId: offer.nodeId, quote: request.quote };
    },
    beforeExecute() {},
    turn: async () => true,
    async execute() {
      asked++;
      throw refusedPlace();
    },
  }).catch((cause: unknown) => cause);
  assert.equal(asked, 1);
  const view = classifyPaidError(error) ?? freeErrorView(error);
  assert.equal(view.neverSent, false);
});

void test('a conversation welcome credit cannot carry is refused before asking a seller', async () => {
  const { request } = await welcomeFixture();
  const { offer } = request.quote;
  const unused = async () => assert.fail('no seller is asked');
  await assert.rejects(
    executeWelcome({
      signal: new AbortController().signal,
      input: {
        ...INPUT,
        messages: [
          { role: 'user', content: 'x'.repeat(FREE_EXECUTION.inputBytes + 1) },
        ],
      },
      sign: buyer.signer,
      nodeId: offer.nodeId,
      modelId: offer.selection.modelId,
      balance: async () => ({
        grant: request.credit!.grant,
        valueUsdMicros: BUDGET,
      }),
      select: unused,
      beforeExecute() {},
      turn: async () => true,
      execute: unused,
    }),
    { code: FREE_EXECUTION_CODES.LIMIT, sent: false },
  );
});

void test('a welcome credit question that finds the seller full spends its credit once', async () => {
  const fixture = await welcomeFixture();
  const { request, peer, live, credit, calls } = fixture;
  const { offer } = request.quote;
  const { signal } = new AbortController();
  let full = true;
  const { reserve } = live;
  live.reserve = () => (full ? undefined : reserve());
  const service = fixture.serve();
  let turns = 0;
  const answer = await executeWelcome({
    signal,
    input: {
      messages: request.input.messages,
      maxTokens: request.input.maxTokens,
    },
    sign: buyer.signer,
    nodeId: offer.nodeId,
    modelId: offer.selection.modelId,
    balance: async () => ({
      grant: request.credit!.grant,
      valueUsdMicros: remaining(credit),
    }),
    select: async () => ({ nodeId: offer.nodeId, quote: request.quote }),
    beforeExecute() {},
    async turn() {
      turns++;
      assert.deepEqual(calls, []);
      assert.equal(remaining(credit), BUDGET);
      full = false;
      return true;
    },
    async execute(_winner, body) {
      const { result, error } = await service.respond(body, peer, signal);
      if (error) throw new FreeClientError(error.code, true, true);
      assert.ok(result);
      return result;
    },
  });
  assert.equal(answer.text, 'answer');
  assert.equal(turns, 1);
  assert.equal(calls.filter((call) => call === 'generate').length, 1);
  assert.equal(remaining(credit), BUDGET - 18);
});
