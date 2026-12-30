import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

import type { BuyerExecutionFactory } from '@gyblos/buyer/free-startup';
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { SELLER_BADGES } from '@gyblos/core/constants';
import { createControlQuote } from '@gyblos/core/control-quotes';
import type { BuyerApiKeyOperation } from '@gyblos/node/buyer-api-keys';
import type { PoolQuestion } from '@gyblos/node/idle-deposit-release';
import type { BuyerSellerChoice } from '@gyblos/protocol/buyer-api';
import { FREE_CHAT_ROLES, P2P_ROLES } from '@gyblos/protocol/constants';

import { controlFixture } from './control-fixture';

type Paid = (
  name: string,
  sending?: () => void,
  asked?: PoolQuestion,
) => Promise<string>;

let mocked = false;
function mockStartup() {
  if (mocked) return;
  mocked = true;
  const startup = import.meta.resolve('@gyblos/buyer/session-startup-ports');
  const ports = startup;
  const manager = import.meta.resolve('@gyblos/buyer/session-manager');
  const target = startup.replace(
    'session-startup-ports.ts',
    'session-startup.ts',
  );
  const sources: Record<string, string> = {
    './session-startup-ports': `export * from ${JSON.stringify(ports)};
      const probe=()=>globalThis.sellerChoiceProbe;
      export function sessionSelection(){return (excluded)=>probe().select(excluded)}
      export function sessionPorts(args){return {
        select:args.select,
        free:async()=>{throw new Error('priced quotes only')},
        paid:(winner,signal,sending)=>probe().paid(String(args.input.messages[0].content),sending,args.asked),
      }}`,
    './session-manager': `export * from ${JSON.stringify(manager)};
      export function makeManager(){return {
        returnExpired:async()=>{},
        unresolved:async()=>false,
        prepareChoice:async()=>{},
        previousSeller:()=>undefined,
        questionFor:()=>undefined,
        reconcile:async()=>({}),
        settle:async()=>({}),
        followDoubts:async()=>{},
        close:async()=>{},
      }}`,
  };
  registerHooks({
    resolve(name, context, next) {
      const source = context.parentURL === target ? sources[name] : undefined;
      return source
        ? {
            url: 'data:text/javascript,' + encodeURIComponent(source),
            shortCircuit: true,
          }
        : next(name, context);
    },
  });
}

export async function chosenSellerRuntime(
  t: TestContext,
  paid: Paid,
  pinned = false,
) {
  const previous = process.env.GYBLOS_HOME;
  const home = await mkdtemp(join(tmpdir(), 'gyb-choice-wait-'));
  process.env.GYBLOS_HOME = home;
  await mkdir(join(home, 'buyer'), { recursive: true, mode: 0o700 });
  mockStartup();
  const { quoteBuyerExecution } = await import('@gyblos/buyer/quote-startup');
  const { FreeSelectionFailure } = await import('@gyblos/buyer/free-execution');
  const { BUYER_SELECTION_CODES } = await import('@gyblos/buyer/constants');
  const source = await controlFixture();
  source.request.params.maxAtomic = '100';
  const quote = await createControlQuote(
    source.request,
    source.context,
    source.ownerSigner,
  );
  const { nodeId } = quote.offer;
  const probe = {
    select: async (excluded: ReadonlySet<string>) => {
      if (excluded.has(nodeId))
        throw new FreeSelectionFailure({
          ok: false,
          code: BUYER_SELECTION_CODES.NO_OFFER,
        });
      return { nodeId, quote };
    },
    paid: async (...asked: Parameters<typeof paid>) => ({
      text: await paid(...asked),
      usage: { inputTokens: 1, outputTokens: 1 },
      finishReason: 'stop',
    }),
  };
  Object.assign(globalThis, { sellerChoiceProbe: probe });
  const runtime = await quoteBuyerExecution({})({
    prepared: {
      config: {
        request: {
          ...source.request.params,
          lowestReasoning: null,
          minimumBadge: SELLER_BADGES.DECLARED_USAGE,
          retention: [source.catalog.dataPolicy.retention],
          priceCeilings: {
            inputAtomicPerMtok: '9000000',
            outputAtomicPerMtok: '9000000',
          },
        },
        sellers: [],
        ...(pinned && { pinnedNodeId: nodeId }),
        session: {
          depositAtomic: '100',
          lifetimeMs: 600000,
          withdrawDelaySeconds: BATCH_SESSION_DEFAULTS.withdrawDelaySeconds,
        },
      },
      stats: { rows: new Map() },
    },
    role: {
      role: P2P_ROLES.BUYER,
      buyer: quote.offer.buyer,
      mint: quote.offer.mint,
    },
    dependencies: {},
    endpoint: { id: () => ({ toString: () => quote.offer.buyerNodeId }) },
    relayOnly: false,
  } as unknown as Parameters<BuyerExecutionFactory>[0]);
  const selection = source.request.params.selection;
  const sellerChoice: BuyerSellerChoice = {
    ...selection,
    owner: quote.offer.owner,
    nodeId,
    contextTokens: 2048,
    inputAtomicPerMtok: quote.offer.prices.inputAtomicPerMtok,
    outputAtomicPerMtok: quote.offer.prices.outputAtomicPerMtok,
    expiresAt: quote.offer.expiresAt,
  };
  t.after(runtime.close);
  t.after(async () => {
    if (previous === undefined) delete process.env.GYBLOS_HOME;
    else process.env.GYBLOS_HOME = previous;
    await rm(home, { recursive: true, force: true });
  });
  const ask = (
    content: string,
    chosen: boolean,
    permission?: BuyerApiKeyOperation,
  ) =>
    runtime.execute(
      { messages: [{ role: FREE_CHAT_ROLES.USER, content }], maxTokens: 10 },
      AbortSignal.timeout(10_000),
      undefined,
      chosen ? { selection, maxTokens: 10, sellerChoice } : undefined,
      permission,
    );
  return ask;
}
