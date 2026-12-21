// Composes independent read-only registry observations with durable buyer trust policy.
// Manual pins are explicit; an outage never supplies fallback trust beyond the reuse of a binding read
// within BUYER_IDENTITY.freshLookupMs, and no payment SDK is called.
import type { SolanaChain } from '@gyblos/config/chain';
import type { HomeEnvironment } from '@gyblos/config/home';
import { IDENTITY_LOOKUP_KINDS } from '@gyblos/core/constants';
import type {
  IdentityLookup,
  IdentityPolicyDecision,
} from '@gyblos/core/identity-policy';
import {
  DEVNET_IDENTITY_REGISTRY,
  identityRegistry,
} from '@gyblos/identity/registry';
import {
  identityResolutionScope,
  readRegistryIdentity,
  type IdentityResolutionRpc,
} from '@gyblos/identity/resolution';
import { createIdentityResolutionRpc } from '@gyblos/identity/resolution-rpc';

import { BUYER_IDENTITY } from './constants';
import { identityReuse, type IdentityReuseOptions } from './identity-reuse';
import { openBuyerIdentityState } from './identity-state';
import type { BuyerIdentityAdmission } from './identity-state-admission';

export interface BuyerIdentitySubject {
  nodeId: string;
  owner: string;
  manualTrust?: boolean;
}
export interface BuyerIdentityVerifier {
  verify(
    subject: BuyerIdentitySubject,
    signal?: AbortSignal,
  ): Promise<IdentityPolicyDecision>;
  verifyBatch?(
    subjects: readonly BuyerIdentitySubject[],
    signal?: AbortSignal,
    onDecision?: (accepted: boolean) => Promise<void>,
  ): Promise<IdentityPolicyDecision[]>;
  refresh?(
    subject: BuyerIdentitySubject,
    signal?: AbortSignal,
  ): Promise<boolean>;
}
type BoundLookup = Extract<
  IdentityLookup,
  { kind: typeof IDENTITY_LOOKUP_KINDS.BOUND }
>;
const registryFor = (chain?: SolanaChain) =>
  chain ? identityRegistry(chain) : DEVNET_IDENTITY_REGISTRY;
export async function openBuyerIdentityVerifier(
  environment: HomeEnvironment,
  rpc: IdentityResolutionRpc | string,
  admission?: BuyerIdentityAdmission,
  options: IdentityReuseOptions & { chain?: SolanaChain } = {},
): Promise<BuyerIdentityVerifier> {
  const reuse = identityReuse(options);
  const source =
    typeof rpc === 'string' ? createIdentityResolutionRpc(rpc) : rpc;
  const state = await openBuyerIdentityState(
    environment,
    identityResolutionScope(registryFor(options.chain)),
    admission,
  );
  const read = async (
    subject: BuyerIdentitySubject,
    signal?: AbortSignal,
    force = false,
  ) => {
    if (subject.manualTrust === true) return undefined;
    const kept = force ? undefined : reuse.get(subject.nodeId);
    if (kept && (await state.known(subject.nodeId)))
      return { lookup: kept.lookup, fresh: false, at: kept.at };
    if (!force) reuse.drop(subject.nodeId);
    const lookup = await readRegistryIdentity(source, subject.nodeId, {
      signal,
      registry: registryFor(options.chain),
    });
    return { lookup, fresh: true, at: reuse.time() };
  };
  async function commit(
    subject: BuyerIdentitySubject,
    registry: Awaited<ReturnType<typeof read>>,
    signal?: AbortSignal,
  ): Promise<IdentityPolicyDecision> {
    const lookup = registry?.lookup;
    signal?.throwIfAborted();
    const decision = await state.evaluate({
      nodeId: subject.nodeId,
      owner: subject.owner,
      ...(subject.manualTrust === true
        ? { manual: { nodeId: subject.nodeId, owner: subject.owner } }
        : { lookup }),
    });
    signal?.throwIfAborted();
    if (registry && !registry.fresh && !reuse.fresh(registry.at)) {
      reuse.drop(subject.nodeId);
      return verify(subject, signal, true);
    }
    rememberRead(reuse, subject.nodeId, registry, decision);
    return decision;
  }
  async function verify(
    subject: BuyerIdentitySubject,
    signal?: AbortSignal,
    force = false,
  ): Promise<IdentityPolicyDecision> {
    signal?.throwIfAborted();
    return commit(subject, await read(subject, signal, force), signal);
  }
  async function verifyBatch(
    subjects: readonly BuyerIdentitySubject[],
    signal?: AbortSignal,
    onDecision?: (accepted: boolean) => Promise<void>,
  ): Promise<IdentityPolicyDecision[]> {
    signal?.throwIfAborted();
    return commitInOrder(
      subjects.map((subject) => read(subject, signal)),
      (index, registry) =>
        commitKept(state, subjects[index]!, registry, commit, verify, signal),
      onDecision,
    );
  }
  const refresh = keptRefresh(reuse, read, commit);
  return { verify, verifyBatch, refresh };
}
function rememberRead<Stamp>(
  reuse: {
    keep(nodeId: string, lookup: BoundLookup, at: Stamp): void;
    drop(nodeId: string): void;
  },
  nodeId: string,
  registry: { lookup: IdentityLookup; fresh: boolean; at: Stamp } | undefined,
  decision: IdentityPolicyDecision,
) {
  const lookup = registry?.lookup;
  if (
    registry?.fresh &&
    decision.ok &&
    lookup?.kind === IDENTITY_LOOKUP_KINDS.BOUND
  )
    reuse.keep(nodeId, lookup, registry.at);
  else if (registry?.fresh || (registry && !decision.ok)) reuse.drop(nodeId);
}
function keptRefresh<Registry extends { lookup: IdentityLookup } | undefined>(
  reuse: { due(nodeId: string, leadMs: number): boolean },
  read: (
    subject: BuyerIdentitySubject,
    signal?: AbortSignal,
    force?: boolean,
  ) => Promise<Registry>,
  commit: (
    subject: BuyerIdentitySubject,
    registry: Registry,
    signal?: AbortSignal,
  ) => Promise<IdentityPolicyDecision>,
) {
  return async (subject: BuyerIdentitySubject, signal?: AbortSignal) => {
    if (
      subject.manualTrust === true ||
      !reuse.due(subject.nodeId, BUYER_IDENTITY.refreshLeadMs)
    )
      return true;
    const registry = await read(subject, signal, true);
    if (registry?.lookup.kind === IDENTITY_LOOKUP_KINDS.UNAVAILABLE)
      return false;
    return (await commit(subject, registry, signal)).ok;
  };
}
async function commitKept<
  Subject extends { nodeId: string },
  Registry extends { fresh: boolean } | undefined,
>(
  state: { known(nodeId: string): Promise<boolean> },
  subject: Subject,
  registry: Registry,
  commit: (
    subject: Subject,
    registry: Registry,
    signal?: AbortSignal,
  ) => Promise<IdentityPolicyDecision>,
  verify: (
    subject: Subject,
    signal?: AbortSignal,
    force?: boolean,
  ) => Promise<IdentityPolicyDecision>,
  signal?: AbortSignal,
) {
  return !registry || registry.fresh || (await state.known(subject.nodeId))
    ? commit(subject, registry, signal)
    : verify(subject, signal, true);
}
async function commitInOrder<Read>(
  reads: Promise<Read>[],
  commit: (index: number, read: Read) => Promise<IdentityPolicyDecision>,
  onDecision?: (accepted: boolean) => Promise<void>,
) {
  for (const pending of reads) pending.catch(() => {});
  const decisions: IdentityPolicyDecision[] = [];
  for (const [index, pending] of reads.entries()) {
    const decision = await commit(index, await pending);
    decisions.push(decision);
    await onDecision?.(decision.ok);
  }
  return decisions;
}
