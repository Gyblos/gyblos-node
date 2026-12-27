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
import { sessionRequest } from '@gyblos/buyer/profile-login';
import { buyerProfile } from '@gyblos/buyer/profile-session';
import type { SellerFailure } from '@gyblos/buyer/seller-failures';
import { sessionAccess } from '@gyblos/buyer/session-access';
import {
  BUYER_RELAY_ONLY_ENV,
  ROLE_KEY_FILES,
  rolePathIn,
} from '@gyblos/config';
import { BUYER_AUTH_KEYS, BUYER_AUTH_ORIGIN } from '@gyblos/config/buyer-auth';
import { RECEIPT_UPLOADER } from '@gyblos/config/collector';
import { withStoppedBuyer } from '@gyblos/node/buyer-runtime';
import { peerIdentity } from '@gyblos/node/peer';
import { uploadObservationBuffer } from '@gyblos/node/receipt-uploader-startup';
import { loadRole } from '@gyblos/node/roles';
import { createLocalTelemetry } from '@gyblos/node/telemetry-startup';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import {
  createRequestTimer,
  runWithRequestTimer,
} from '@gyblos/runtime/request-timing';
import { bindEndpoint } from '@gyblos/transport-iroh/endpoint';

import { authRefused } from './auth';
import { withProbeCleanup } from './cleanup';
import {
  FREE_ATOMIC,
  SELLER_PROBE,
  SELLER_PROBE_CODES,
  SellerProbeError,
} from './constants';
import { freeOnlyDiscovery } from './free-only';
import { probeRoute } from './plan';
import { readProbeQuestion } from './question';
import { runProbes, type ProbePorts, type ProbeSummary } from './run';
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
  return { role, prepared, baseUrl: freeOnlyDiscovery(prepared.config) };
}

function probeRequest(prepared: PreparedSelection) {
  return {
    ...prepared.config.request,
    maxTokens: SELLER_PROBE.maxTokens,
    maxAtomic: FREE_ATOMIC,
    priceCeilings: ZERO_PRICES,
  };
}

function probePorts(
  prepared: PreparedSelection,
  options: FreeSelectionOptions,
  dependencies: ReturnType<typeof freeBuyerDependencies>,
  question: string,
  sessionLapsed: () => boolean,
): ProbePorts<Awaited<ReturnType<typeof selectWinner>>> {
  return {
    measure: (run) => runWithRequestTimer(createRequestTimer(), run),
    select: async (target, signal) => {
      const failures: SellerFailure[] = [];
      try {
        return await selectWinner(
          prepared,
          {
            ...options,
            onSellerFailure: (failure) => {
              failures.push(failure);
            },
          },
          new Set(),
          signal,
          { ...probeRequest(prepared), selection: target.selection },
          probeRoute(target),
        );
      } catch (error) {
        if (authRefused(failures, target.nodeId, sessionLapsed()))
          throw new SellerProbeError(SELLER_PROBE_CODES.AUTH_REQUIRED);
        throw error;
      }
    },
    execute: async (winner, _target, signal) =>
      (await executeSelectedBuyerFree(
        {
          messages: [{ role: 'user', content: question }],
          maxTokens: SELLER_PROBE.maxTokens,
        },
        dependencies,
        winner,
        AbortSignal.any([signal, AbortSignal.timeout(SELLER_PROBE.requestMs)]),
        async () => {},
      )) !== undefined,
  };
}

async function probeAccess(nodeId: string) {
  if (!BUYER_AUTH_KEYS.length) return undefined;
  const access = sessionAccess(
    buyerProfile(process.env, nodeId, BUYER_AUTH_KEYS),
    sessionRequest(BUYER_AUTH_ORIGIN, nodeId),
  );
  if (!(await access.check())) await access.refresh();
  if (access.valid()) return access;
  access.close();
  throw new SellerProbeError(SELLER_PROBE_CODES.LOGIN_REQUIRED);
}

function observationsOff() {
  return (
    process.env[RECEIPT_UPLOADER.observationsEnvironment] ===
    RECEIPT_UPLOADER.observationsOff
  );
}

async function probeAll(question: string, signal: AbortSignal) {
  const { role, prepared, baseUrl } = await probeSetup();
  const network = prepared.config.request.network;
  const observations = uploadObservationBuffer(process.env, network);
  if (!observations)
    throw new SellerProbeError(SELLER_PROBE_CODES.COLLECTOR_MISSING);
  const relayOnly = process.env[BUYER_RELAY_ONLY_ENV] === '1';
  let access: Awaited<ReturnType<typeof probeAccess>>;
  let endpoint: Awaited<ReturnType<typeof bindEndpoint>> | undefined;
  let telemetry: ReturnType<typeof createLocalTelemetry> | undefined;
  let receipts: ReturnType<typeof buyerReceipts> | undefined;
  return withProbeCleanup(
    async () => {
      access = await probeAccess(role.nodeId);
      prepared.buyerAccessToken = access?.buyerAccessToken;
      const secret = await buyerNodeSecret();
      const identity = await peerIdentity(secret);
      endpoint = await bindEndpoint(secret, {
        relayOnly,
        http: false,
      });
      telemetry = createLocalTelemetry({
        enabled: false,
        environment: process.env,
        role: P2P_ROLES.BUYER,
        observers: [observations.sink],
      });
      if (
        identity.nodeId !== role.nodeId ||
        endpoint.id().toString() !== role.nodeId
      )
        throw new SellerProbeError(SELLER_PROBE_CODES.NODE_KEY);
      receipts = buyerReceipts(
        endpoint,
        role.nodeId,
        identity.signer,
        relayOnly,
        {
          caip2: network,
          observations,
        },
      );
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
        probePorts(
          prepared,
          options,
          dependencies,
          question,
          () => access?.valid() === false,
        ),
        signal,
      );
      await receipts.settled();
      return { targets: targets.length, summary };
    },
    [
      async () => access?.close(),
      async () => receipts?.close(),
      async () => endpoint && closeBuyerEndpoint(endpoint),
      async () => telemetry?.close(),
    ],
    (record) => console.error(JSON.stringify(record)),
  );
}

export async function probeOnce(
  questionPath: string,
  signal: AbortSignal,
): Promise<{ targets: number; summary: ProbeSummary }> {
  await refuseWallet();
  if (observationsOff())
    throw new SellerProbeError(SELLER_PROBE_CODES.OBSERVATIONS_OFF);
  const question = await readProbeQuestion(questionPath);
  return withStoppedBuyer(process.env, () => probeAll(question, signal));
}
