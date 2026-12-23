// Persists scoped buyer identity floors before returning policy decisions, including denials.
// RPC reads happen outside this store; explicit manual overrides cannot bypass failed storage.
import { join } from 'node:path';

import {
  homeLayout,
  ROLE_FILES,
  type HomeEnvironment,
} from '@gyblos/config/home';
import {
  evaluateIdentityPolicy,
  IDENTITY_POLICY_CODES,
  type IdentityLookup,
  type IdentityPolicyDecision,
  type IdentityRegistryScope,
  type IdentityState,
} from '@gyblos/core/identity-policy';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import {
  acquireProcessLock,
  type ProcessLock,
} from '@gyblos/runtime/private-file';

import { assertRoleHome } from './home';
import {
  identityAdmission,
  type BuyerIdentityAdmission,
} from './identity-state-admission';
import {
  identityDirectory,
  readIdentityFile,
  syncIdentityDirectory,
  writeIdentityFile,
} from './identity-state-file';
import {
  assertIdentityMonotonic,
  checkedIdentityScope,
  encodeIdentityStates,
  identityStateUnavailable,
  parseIdentityStates,
  recordIdentityDecision,
} from './identity-state-schema';

export interface BuyerIdentityInput {
  nodeId: string;
  owner: string;
  manual?: { nodeId: string; owner: string };
  lookup?: IdentityLookup;
}
export async function openBuyerIdentityState(
  environment: HomeEnvironment,
  value: IdentityRegistryScope,
  admission?: BuyerIdentityAdmission,
) {
  try {
    const scope = checkedIdentityScope(value);
    const admit = identityAdmission(admission);
    await assertRoleHome(P2P_ROLES.BUYER, environment);
    const directory = await identityDirectory(
      homeLayout(environment).roles.buyer,
    );
    const path = join(directory, ROLE_FILES.identityState);
    const lock = join(directory, ROLE_FILES.identityStateLock);
    const initial = await readIdentityFile(path);
    let held =
      initial === undefined
        ? new Map<string, IdentityState>()
        : parseIdentityStates(initial, scope);
    let exists = initial !== undefined;
    let failed = false;
    let pending = Promise.resolve();
    const decide = async (
      input: BuyerIdentityInput,
      kept: boolean,
    ): Promise<IdentityPolicyDecision | undefined> => {
      const previous = pending;
      let release = () => {};
      pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      await previous;
      let owner: ProcessLock | undefined;
      try {
        if (failed) identityStateUnavailable();
        await identityDirectory(directory);
        owner = await acquireProcessLock(lock);
        const bytes = await readIdentityFile(path);
        if (exists && bytes === undefined) identityStateUnavailable();
        const current =
          bytes === undefined
            ? new Map<string, IdentityState>()
            : parseIdentityStates(bytes, scope);
        const baseline = encodeIdentityStates(current, scope);
        assertIdentityMonotonic(held, current, admit.evicted);
        if (kept && !current.has(input.nodeId)) {
          held = current;
          exists = bytes !== undefined;
          return undefined;
        }
        const decision = evaluateIdentityPolicy({
          ...input,
          scope,
          previous: current.get(input.nodeId),
        });
        if (
          !admit.admit(
            current,
            input.nodeId,
            decision.ok && decision.state !== undefined,
          )
        ) {
          // Preserve every observed floor even when this new identity is refused without writing.
          held = current;
          exists = bytes !== undefined;
          return { ok: false, code: IDENTITY_POLICY_CODES.LIMIT };
        }
        recordIdentityDecision(current, decision);
        const encoded = encodeIdentityStates(current, scope);
        if (bytes !== undefined && encoded === baseline)
          await syncIdentityDirectory(directory);
        else await writeIdentityFile(path, encoded);
        held = current;
        exists = true;
        return decision;
      } catch {
        failed = true;
        return identityStateUnavailable();
      } finally {
        try {
          await owner?.release();
        } catch {
          failed = true;
          identityStateUnavailable();
        } finally {
          release();
        }
      }
    };
    return {
      evaluateKept: (input: BuyerIdentityInput) => decide(input, true),
      async evaluate(
        input: BuyerIdentityInput,
      ): Promise<IdentityPolicyDecision> {
        return (await decide(input, false)) ?? identityStateUnavailable();
      },
    };
  } catch {
    return identityStateUnavailable();
  }
}
