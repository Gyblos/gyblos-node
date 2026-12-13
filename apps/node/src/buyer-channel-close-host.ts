import { chainForMint } from '@gyblos/config/chain';
import type { HomeEnvironment } from '@gyblos/config/home';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { buyerChannelWithdraw } from '@gyblos/node/buyer-withdraw-channel';
import {
  createLocalDiagnostics,
  loadLocalDiagnostics,
} from '@gyblos/node/diagnostics-startup';
import { loadRole, roleSigner } from '@gyblos/node/roles';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import type { DiagnosticSink } from '@gyblos/runtime/diagnostics';

export async function buyerWallet(environment: HomeEnvironment) {
  const role = await loadRole(P2P_ROLES.BUYER, environment);
  return {
    mainnet:
      role.role === P2P_ROLES.BUYER &&
      chainForMint(role.mint).network === SOLANA_NETWORKS.MAINNET,
    buyer: role.role === P2P_ROLES.BUYER ? role.buyer : '',
  };
}

export async function localDiagnostics<T>(
  environment: HomeEnvironment,
  run: (sink: DiagnosticSink) => Promise<T>,
) {
  const diagnostics = createLocalDiagnostics(
    environment,
    P2P_ROLES.BUYER,
    await loadLocalDiagnostics(environment).catch(() => ({})),
  );
  try {
    return await run(diagnostics.write);
  } finally {
    await diagnostics.close().catch(() => {});
  }
}

export function withdrawOne(environment: HomeEnvironment, channelId: string) {
  return localDiagnostics(environment, (sink) =>
    buyerChannelWithdraw({ diagnostics: sink })(
      environment,
      () => roleSigner(P2P_ROLES.BUYER, P2P_ROLES.BUYER, environment),
      channelId,
    ),
  );
}
