import { lstat } from 'node:fs/promises';

import { executeSelectedBuyerFree } from '@gyblos/buyer/free-execution';
import { buyerReceipts } from '@gyblos/buyer/free-receipt-runtime';
import {
  closeBuyerEndpoint,
  freeBuyerDependencies,
  selectWinner,
  type FreeSelectionOptions,
  type PreparedSelection,
} from '@gyblos/buyer/free-selection';
import { buyerNodeSecret, buyerSelection } from '@gyblos/buyer/free-startup';
import {
  BUYER_RELAY_ONLY_ENV,
  ROLE_KEY_FILES,
  rolePathIn,
} from '@gyblos/config';
import { withStoppedBuyer } from '@gyblos/node/buyer-runtime';
import { uploadObservationBuffer } from '@gyblos/node/receipt-uploader-startup';
import { loadRole } from '@gyblos/node/roles';
import { createLocalTelemetry } from '@gyblos/node/telemetry-startup';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import {
  createRequestTimer,
  runWithRequestTimer,
} from '@gyblos/runtime/request-timing';
import { bindEndpoint } from '@gyblos/transport-iroh/endpoint';

import {
  FREE_ATOMIC,
  SELLER_PROBE,
  SELLER_PROBE_CODES,
  SellerProbeError,
} from './constants';
import { readProbeQuestion } from './question';
import { runProbes, type ProbeSummary } from './run';
import { discoverTargets } from './targets';

const ZERO_PRICES = {
  inputAtomicPerMtok: FREE_ATOMIC,
  outputAtomicPerMtok: FREE_ATOMIC,
} as const;

async function refuseWallet() {
  try {
    await lstat(rolePathIn(process.env, P2P_ROLES.BUYER, ROLE_KEY_FILES.buyer));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  throw new SellerProbeError(SELLER_PROBE_CODES.WALLET_PRESENT);
}

async function probeSetup() {
  const role = await loadRole(P2P_ROLES.BUYER).catch(() => undefined);
  const prepared = await buyerSelection().catch(() => undefined);
  if (role?.role !== P2P_ROLES.BUYER || !prepared)
    throw new SellerProbeError(SELLER_PROBE_CODES.NOT_INITIALIZED);
  const { request, discovery } = prepared.config;
  if (
    request.maxAtomic !== FREE_ATOMIC ||
    request.priceCeilings.inputAtomicPerMtok !== FREE_ATOMIC ||
    request.priceCeilings.outputAtomicPerMtok !== FREE_ATOMIC ||
    discovery?.paidAuto ||
    !discovery
  )
    throw new SellerProbeError(SELLER_PROBE_CODES.NOT_FREE);
  return { role, prepared, baseUrl: discovery.baseUrl };
}

function probeRequest(prepared: PreparedSelection) {
  return {
    ...prepared.config.request,
    maxTokens: SELLER_PROBE.maxTokens,
    maxAtomic: FREE_ATOMIC,
    priceCeilings: ZERO_PRICES,
  };
}

async function probeAll(question: string, signal: AbortSignal) {
  const { role, prepared, baseUrl } = await probeSetup();
  const network = prepared.config.request.network;
  const observations = uploadObservationBuffer(process.env, network);
  if (!observations)
    throw new SellerProbeError(SELLER_PROBE_CODES.OBSERVATIONS_OFF);
  const relayOnly = process.env[BUYER_RELAY_ONLY_ENV] === '1';
  const endpoint = await bindEndpoint(await buyerNodeSecret(), {
    relayOnly,
    http: false,
  });
  const telemetry = createLocalTelemetry({
    enabled: false,
    environment: process.env,
    role: P2P_ROLES.BUYER,
    observers: [observations.sink],
  });
  let receipts: ReturnType<typeof buyerReceipts> | undefined;
  try {
    if (endpoint.id().toString() !== role.nodeId)
      throw new SellerProbeError(SELLER_PROBE_CODES.NODE_KEY);
    receipts = buyerReceipts(endpoint, role.nodeId, relayOnly, {
      caip2: network,
      observations,
    });
    const options: FreeSelectionOptions = {
      receipts,
      telemetry: telemetry.sink,
      endpoint,
      buyer: role.buyer,
      relayOnly,
    };
    const dependencies = freeBuyerDependencies(prepared, options);
    const targets = await discoverTargets(baseUrl, signal);
    const summary = await runProbes(
      targets,
      {
        select: (target, signal) =>
          selectWinner(
            prepared,
            options,
            new Set(),
            signal,
            { ...probeRequest(prepared), selection: target.selection },
            { pinnedNodeId: target.nodeId, open: true },
          ),
        execute: async (winner, _target, signal) =>
          (await runWithRequestTimer(createRequestTimer(), () =>
            executeSelectedBuyerFree(
              {
                messages: [{ role: 'user', content: question }],
                maxTokens: SELLER_PROBE.maxTokens,
              },
              dependencies,
              winner,
              AbortSignal.any([
                signal,
                AbortSignal.timeout(SELLER_PROBE.requestMs),
              ]),
              async () => {},
            ),
          )) !== undefined,
      },
      signal,
    );
    await receipts.settled();
    return { targets: targets.length, ...summary };
  } finally {
    try {
      await receipts?.close();
    } finally {
      try {
        await closeBuyerEndpoint(endpoint);
      } finally {
        await telemetry.close();
      }
    }
  }
}

export async function probeOnce(
  questionPath: string,
  signal: AbortSignal,
): Promise<{ targets: number } & ProbeSummary> {
  await refuseWallet();
  const question = await readProbeQuestion(questionPath);
  return withStoppedBuyer(process.env, () => probeAll(question, signal));
}
