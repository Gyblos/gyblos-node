import { readFile } from 'node:fs/promises';

import {
  address,
  createKeyPairSignerFromBytes,
  getBase64Encoder,
  getSignatureFromTransaction,
  getTransactionDecoder,
} from '@solana/kit';

import {
  ROLE_FILES,
  rolePathIn,
  type HomeEnvironment,
} from '@gyblos/config/home';
import { detachedSignerFromNodeSecret } from '@gyblos/identity';
import type { IdentityRegistry } from '@gyblos/identity/registry';
import { nodeSecret, type RoleConfig } from '@gyblos/node/roles';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { addClaimant } from './identity-accounts';
import { startFakeRpc } from './identity-rpc-fake';

export const CLI_E2E_REGISTRATION = {
  owned: 100_000_000,
  cost: 12_524_640,
  fee: 20_000,
} as const;

const EMPTY = { ownerBalance: 0, ownerAfterProbe: 0, fee: 0 };

function savedAssetSecret(text: string) {
  const saved: unknown = JSON.parse(text);
  if (
    typeof saved !== 'object' ||
    saved === null ||
    !('assetSecret' in saved) ||
    !Array.isArray(saved.assetSecret)
  )
    throw new Error('No saved registration attempt.');
  return Uint8Array.from(saved.assetSecret);
}

export async function cliE2eRegistrationChain(registry: IdentityRegistry) {
  const fake = await startFakeRpc(new Map(), { ...EMPTY });
  const readers = await startFakeRpc(fake.state.chain, { ...EMPTY });
  for (const { state } of [fake, readers]) state.genesisHash = registry.genesis;
  let sent = 0;
  const fund = (lamports: number = CLI_E2E_REGISTRATION.owned) => {
    fake.state.spend = {
      ownerBalance: lamports,
      ownerAfterProbe: Math.max(0, lamports - CLI_E2E_REGISTRATION.cost),
      fee: CLI_E2E_REGISTRATION.fee,
    };
  };
  fund(0);
  return {
    url: fake.url,
    indexUrl: readers.url,
    state: fake.state,
    indexState: readers.state,
    fund,
    sent: () => sent,
    confirms(
      role: Extract<RoleConfig, { role: typeof P2P_ROLES.SELLER }>,
      environment: HomeEnvironment,
    ) {
      fake.state.onSend = async (wire) => {
        sent++;
        const asset = await createKeyPairSignerFromBytes(
          savedAssetSecret(
            await readFile(
              rolePathIn(
                environment,
                P2P_ROLES.SELLER,
                ROLE_FILES.sellerRegistration,
              ),
              'utf8',
            ),
          ),
        );
        await addClaimant(fake.state.chain, {
          owner: address(role.owner),
          asset: asset.address,
          node: await detachedSignerFromNodeSecret(
            Uint8Array.from(await nodeSecret(P2P_ROLES.SELLER, environment)),
          ),
          agentWallet: address(role.owner),
          registry,
        });
        fake.state.sendSignature = getSignatureFromTransaction(
          getTransactionDecoder().decode(getBase64Encoder().encode(wire)),
        );
        fake.state.signatureStatus = {
          confirmationStatus: 'finalized',
          err: null,
        };
      };
    },
    async close() {
      await fake.close();
      await readers.close();
    },
  };
}
