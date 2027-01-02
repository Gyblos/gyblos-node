// Normal seller/buyer startup with local Iroh, fake engine/finance and isolated temporary homes.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';

import { startBuyer } from '@gyblos/buyer/buyer-main';
import {
  parseBuyerSelectionConfig,
  type BuyerSelectionConfig,
} from '@gyblos/buyer/selection-config';
import { FILE_MODES, ROLE_FILES, rolePathIn } from '@gyblos/config';
import { signInAcceptanceBuyer } from '@gyblos/lab-harness/acceptance/buyer-session';
import { receiptNativeBinding } from '@gyblos/lab-harness/acceptance/receipt-native';
import { createAcceptanceWorkspace } from '@gyblos/lab-harness/acceptance/workspace';
import { createNode } from '@gyblos/node';
import { serializeBuyerConfigDocument } from '@gyblos/node/buyer-config-serialize';
import { parseBuyerConfigToml } from '@gyblos/node/buyer-config-toml';
import {
  OFFER_PRICING_KINDS,
  P2P_ROLES,
  type OfferPricingKind,
} from '@gyblos/protocol/constants';
import type { ChatTokenizer, EngineInput } from '@gyblos/protocol/engine';

import {
  paidAcceptanceRoles,
  paidBuyerConfiguration,
  paidSellerConfiguration,
} from './paid-acceptance-config';
import {
  paidAcceptanceEngine,
  paidAcceptanceMeter,
} from './paid-acceptance-engine';
import { sessionProductPayments } from './session-product-payments';

export async function sessionProductHost(
  pricing: OfferPricingKind = OFFER_PRICING_KINDS.PAID,
  continueLimitAtomic?: string,
  conversation?: {
    meter: ChatTokenizer;
    stopUnavailable?: boolean;
    maxTokens?: number;
    contextTokens?: number;
    observe: (input: EngineInput) => void;
    loadMeter?: () => Promise<ChatTokenizer>;
    generate?: (
      input: EngineInput,
    ) => Promise<import('@gyblos/protocol/engine').EngineResult>;
    telemetry?: import('@gyblos/protocol/telemetry').TelemetrySink;
  },
  capacity?: {
    maxSessions?: number;
    maxConcurrentRequests?: number;
    routing?: BuyerSelectionConfig['routing'];
  },
  budget?: {
    depositAtomic: string;
    renewalBudgetAtomic: string;
    beforeDeposit?: () => Promise<void>;
  },
  outputPerMtok?: string,
) {
  let clockOffset = 0;
  let servedMaxSessions: number | undefined;
  const workspace = await createAcceptanceWorkspace();
  const previous = new Map(
    [
      'GYBLOS_HOME',
      'GYBLOS_LAB_HOME',
      'GYBLOS_CONFIG',
      'GYBLOS_RPC_URL',
      'GYBLOS_BUYER_RELAY_ONLY',
      'GYBLOS_RELAY_ONLY',
    ].map((key) => [key, process.env[key]]),
  );
  const cwd = process.cwd();
  process.chdir(workspace.root);
  Object.assign(process.env, workspace.environment);
  delete process.env.GYBLOS_BUYER_RELAY_ONLY;
  process.env.GYBLOS_RELAY_ONLY = '0';
  const originalFetch = globalThis.fetch;
  let buyer: Awaited<ReturnType<typeof startBuyer>> | undefined;
  let seller: ReturnType<typeof createNode> | undefined;
  const engine = paidAcceptanceEngine();
  const binding = receiptNativeBinding({ calls: engine.attempts });
  globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : new URL(input).href;
    // Forward the caller's signal directly; a collected intermediate Request can sever abort propagation.
    if (buyer && url === buyer.url) return originalFetch(input, init);
    return assert.fail('External I/O forbidden in session acceptance');
  };
  const close = async () => {
    try {
      await buyer?.close();
    } finally {
      try {
        await seller?.stop();
      } finally {
        try {
          await binding.close();
        } finally {
          globalThis.fetch = originalFetch;
          process.chdir(cwd);
          for (const [key, value] of previous) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
          }
          await workspace.close();
        }
      }
    }
  };
  try {
    const roles = await paidAcceptanceRoles();
    await signInAcceptanceBuyer();
    const finance = await sessionProductPayments(roles, budget?.beforeDeposit);
    await paidSellerConfiguration(pricing, outputPerMtok);
    const configuration = process.env.GYBLOS_CONFIG!;
    const limits = [
      ['max_sessions', capacity?.maxSessions],
      ['max_concurrent_requests', capacity?.maxConcurrentRequests],
    ].flatMap(([key, value]) =>
      value === undefined ? [] : [`${key} = ${value}`],
    );
    if (limits.length)
      await writeFile(
        configuration,
        `${await readFile(configuration, 'utf8')}\n[limits]\n${limits.join('\n')}\n`,
        { mode: FILE_MODES.privateFile },
      );
    await writeFile(
      configuration,
      (await readFile(configuration, 'utf8')).replace(
        'publish = true',
        'publish = false',
      ),
      { mode: FILE_MODES.privateFile },
    );
    const startSeller = async () => {
      seller = createNode({
        bind: conversation?.stopUnavailable
          ? binding.bindWithoutStop
          : binding.bind,
        telemetry: conversation?.telemetry,
        createEngine: () => {
          const prepared = engine.create();
          if (!conversation) return prepared;
          const generate = prepared.engine.generate.bind(prepared.engine);
          return {
            ...prepared,
            metering: {
              ...prepared.metering,
              tokenizer: async () => conversation.meter,
            },
            engine: {
              ...prepared.engine,
              describe: async () => ({
                ...(await prepared.engine.describe()),
                ...(conversation.contextTokens && {
                  contextTokens: conversation.contextTokens,
                }),
              }),
              ...(conversation.generate ? { supportsTools: () => true } : {}),
              generate: (input: EngineInput) => {
                conversation.observe(input);
                return conversation.generate
                  ? conversation.generate(input)
                  : generate(input);
              },
            },
          };
        },
        payments: async (_role, limits) => {
          servedMaxSessions = limits?.maxSessions;
          return finance.seller();
        },
      });
      await seller.start();
    };
    await startSeller();
    await paidBuyerConfiguration(
      roles.seller.owner!,
      roles.seller.nodeId,
      binding.directAddresses(),
      'http://127.0.0.1:9',
    );
    const path = rolePathIn(
      process.env,
      P2P_ROLES.BUYER,
      ROLE_FILES.buyerConfig,
    );
    const selection = parseBuyerSelectionConfig(
      parseBuyerConfigToml(await readFile(path, 'utf8')),
    );
    if (capacity?.routing) selection.routing = capacity.routing;
    if (conversation?.maxTokens)
      selection.request.maxTokens = conversation.maxTokens;
    delete selection.discovery;
    delete selection.identity;
    selection.sellers[0]!.manualTrust = true;
    selection.session = {
      depositAtomic: budget?.depositAtomic ?? '100000',
      ...(continueLimitAtomic && { renewalBudgetAtomic: continueLimitAtomic }),
      ...(budget && { renewalBudgetAtomic: budget.renewalBudgetAtomic }),
      lifetimeMs: 3600000,
      withdrawDelaySeconds: 900,
    };
    await writeFile(path, serializeBuyerConfigDocument(selection), {
      mode: FILE_MODES.privateFile,
    });
    const start = async () => {
      buyer = await startBuyer({
        port: 0,
        bind: binding.bind,
        telemetry: conversation?.telemetry,
        meter:
          conversation?.loadMeter ??
          (async () => conversation?.meter ?? paidAcceptanceMeter),
        observeSettlement: finance.observeSettlement,
        observeChannel: finance.observeChannel,
        channelClock: () => Date.now() + clockOffset,
        pool: finance.pool,
      });
      return buyer;
    };
    await start();
    return {
      finance,
      advanceChannelClock(ms: number) {
        clockOffset += ms;
      },
      servedMaxSessions: () => servedMaxSessions,
      engine,
      binding,
      buyer: () => {
        assert.ok(buyer);
        return buyer;
      },
      async stopBuyer() {
        await buyer?.close();
        buyer = undefined;
      },
      async restartBuyer() {
        await buyer?.close();
        buyer = undefined;
        return start();
      },
      async restartBoth() {
        await buyer?.close();
        buyer = undefined;
        await seller?.stop();
        await startSeller();
        const current = parseBuyerSelectionConfig(
          parseBuyerConfigToml(await readFile(path, 'utf8')),
        );
        current.sellers[0]!.directAddresses = binding.directAddresses();
        await writeFile(path, serializeBuyerConfigDocument(current), {
          mode: FILE_MODES.privateFile,
        });
        return start();
      },
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
