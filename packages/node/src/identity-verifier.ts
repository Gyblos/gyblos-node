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
  type IdentityResolutionRpc,
} from '@gyblos/identity/resolution';
import { createIdentityResolutionRpc } from '@gyblos/identity/resolution-rpc';

import { BUYER_IDENTITY } from './constants';
import {
  answeredLookup,
  identityRetries,
  type IdentityRetries,
} from './identity-retry';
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
    retries?: IdentityRetries,
  ): Promise<IdentityPolicyDecision>;
  verifyBatch?(
    subjects: readonly BuyerIdentitySubject[],
    signal?: AbortSignal,
    onDecision?: DecisionListener,
    retries?: IdentityRetries,
  ): Promise<IdentityPolicyDecision[]>;
  refresh?(
    subject: BuyerIdentitySubject,
    signal?: AbortSignal,
  ): Promise<boolean>;
}
type DecisionListener = (
  accepted: boolean,
  decision: IdentityPolicyDecision,
) => Promise<void>;
type BoundLookup = Extract<
  IdentityLookup,
  { kind: typeof IDENTITY_LOOKUP_KINDS.BOUND }
>;
const policyInput = (
  { nodeId, owner, manualTrust }: BuyerIdentitySubject,
  lookup: IdentityLookup | undefined,
) => ({
  nodeId,
  owner,
  ...(manualTrust === true ? { manual: { nodeId, owner } } : { lookup }),
});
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
    retries?: IdentityRetries,
  ) => {
    if (subject.manualTrust === true) return undefined;
    const kept = force ? undefined : reuse.get(subject.nodeId);
    if (kept) return { lookup: kept.lookup, fresh: false, at: kept.at };
    if (!force) reuse.drop(subject.nodeId);
    const registry = registryFor(options.chain);
    const lookup = await answeredLookup(
      source,
      subject.nodeId,
      { signal, registry },
      retries,
    );
    return { lookup, fresh: true, at: reuse.time() };
  };
  async function commit(
    subject: BuyerIdentitySubject,
    registry: Awaited<ReturnType<typeof read>>,
    signal?: AbortSignal,
    retries?: IdentityRetries,
  ): Promise<IdentityPolicyDecision> {
    const lookup = registry?.lookup;
    signal?.throwIfAborted();
    const input = policyInput(subject, lookup);
    const kept = registry !== undefined && !registry.fresh;
    const decision = kept
      ? await state.evaluateKept(input)
      : await state.evaluate(input);
    signal?.throwIfAborted();
    if (decision === undefined || (kept && !reuse.fresh(registry.at))) {
      reuse.drop(subject.nodeId);
      return verify(subject, signal, retries, true);
    }
    rememberRead(reuse, subject.nodeId, registry, decision);
    return decision;
  }
  async function verify(
    subject: BuyerIdentitySubject,
    signal?: AbortSignal,
    retries = identityRetries(),
    force = false,
  ): Promise<IdentityPolicyDecision> {
    signal?.throwIfAborted();
    const registry = await read(subject, signal, force, retries);
    return commit(subject, registry, signal, retries);
  }
  async function verifyBatch(
    subjects: readonly BuyerIdentitySubject[],
    signal?: AbortSignal,
    onDecision?: DecisionListener,
    retries = identityRetries(),
  ): Promise<IdentityPolicyDecision[]> {
    signal?.throwIfAborted();
    return commitInOrder(
      subjects.map((subject) => read(subject, signal, false, retries)),
      (index, registry) => commit(subjects[index]!, registry, signal, retries),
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
async function commitInOrder<Read>(
  reads: Promise<Read>[],
  commit: (index: number, read: Read) => Promise<IdentityPolicyDecision>,
  onDecision?: DecisionListener,
) {
  for (const pending of reads) pending.catch(() => {});
  const decisions: IdentityPolicyDecision[] = [];
  for (const [index, pending] of reads.entries()) {
    const decision = await commit(index, await pending);
    decisions.push(decision);
    await onDecision?.(decision.ok, decision);
  }
  return decisions;
}
