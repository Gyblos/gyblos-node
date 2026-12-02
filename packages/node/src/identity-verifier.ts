// Composes independent read-only registry observations with durable buyer trust policy.
// Manual pins are explicit; an outage never supplies fallback trust beyond the reuse of a binding read
// within BUYER_IDENTITY.freshLookupMs, and no payment SDK is called.
import type { HomeEnvironment } from '@gyblos/config/home';
import { IDENTITY_LOOKUP_KINDS } from '@gyblos/core/constants';
import type { IdentityPolicyDecision } from '@gyblos/core/identity-policy';
import type { SolanaChain } from '@gyblos/config/chain';
import { identityRegistry } from '@gyblos/identity/registry';
import {
  IDENTITY_RESOLUTION_SCOPE,
  identityResolutionScope,
  readRegistryIdentity,
  type IdentityResolutionRpc,
} from '@gyblos/identity/resolution';
import { createIdentityResolutionRpc } from '@gyblos/identity/resolution-rpc';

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
  ): Promise<IdentityPolicyDecision[]>;
}
export async function openBuyerIdentityVerifier(
  environment: HomeEnvironment,
  rpc: IdentityResolutionRpc | string,
  admission?: BuyerIdentityAdmission,
  options: IdentityReuseOptions & { chain?: SolanaChain } = {},
): Promise<BuyerIdentityVerifier> {
  const { chain, ...reuseOptions } = options;
  const registry = chain ? identityRegistry(chain) : undefined;
  const reuse = identityReuse(reuseOptions);
  const source =
    typeof rpc === 'string' ? createIdentityResolutionRpc(rpc) : rpc;
  const state = await openBuyerIdentityState(
    environment,
    registry ? identityResolutionScope(registry) : IDENTITY_RESOLUTION_SCOPE,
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
    reuse.drop(subject.nodeId);
    const lookup = await readRegistryIdentity(source, subject.nodeId, {
      signal,
      ...(registry ? { registry } : {}),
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
    if (registry?.fresh && lookup) {
      if (decision.ok && lookup.kind === IDENTITY_LOOKUP_KINDS.BOUND)
        reuse.keep(subject.nodeId, lookup, registry.at);
    } else if (registry && !decision.ok) reuse.drop(subject.nodeId);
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
  ): Promise<IdentityPolicyDecision[]> {
    signal?.throwIfAborted();
    const reads = subjects.map((subject) => {
      const pending = read(subject, signal);
      pending.catch(() => {});
      return pending;
    });
    const decisions: IdentityPolicyDecision[] = [];
    for (const [index, subject] of subjects.entries())
      decisions.push(await commit(subject, await reads[index]!, signal));
    return decisions;
  }
  return { verify, verifyBatch };
}
