// Buyer-owned executable entry for a desktop utility process, built separately from the renderer.
import { setBuyerRenewalBudget } from '@gyblos/buyer/auto-settings';
import { startBuyer } from '@gyblos/buyer/buyer-startup';
import {
  runBuyerRecovery,
  runBuyerSidecar,
} from '@gyblos/buyer/desktop-service';
import {
  desktopBuyerNetwork,
  startDesktopBuyer,
} from '@gyblos/buyer/desktop-startup';
import { endpointToken } from '@gyblos/buyer/session-requirements';
import { solanaChain } from '@gyblos/config/chain';
import {
  bindBuyerPayer,
  keylessBuyerRole,
  memoryBuyerPayer,
} from '@gyblos/node/buyer-payer';
import { buyerChannelWithdraw } from '@gyblos/node/buyer-withdraw-channel';
import { setupRole } from '@gyblos/node/roles';
import {
  BUYER_SIDECAR,
  buyerAtomic,
  parseAutoPrices,
} from '@gyblos/protocol/buyer-api';
import { P2P_ROLES } from '@gyblos/protocol/constants';

export async function startBuyerWorker() {
  const port = process.parentPort;
  if (!port) {
    process.exitCode = 1;
    return;
  }
  if (process.argv[2] === BUYER_SIDECAR.SET_RENEWAL) {
    let success = false;
    try {
      const value: unknown = JSON.parse(process.argv[3] ?? '');
      if (value === null || buyerAtomic(value)) {
        await setBuyerRenewalBudget(process.env, value);
        success = true;
      }
    } finally {
      process.exit(success ? 0 : 1);
    }
  }
  if (process.argv[2] === BUYER_SIDECAR.SET_PAYER) {
    let success = false;
    try {
      await bindBuyerPayer(process.env, process.argv[3] ?? '');
      success = true;
    } finally {
      process.exit(success ? 0 : 1);
    }
  }
  const payer = memoryBuyerPayer(process.env);
  if (process.argv[2] === BUYER_SIDECAR.RECOVER) {
    const channelId = process.argv[3] ?? '';
    await runBuyerRecovery(
      port,
      payer.accept,
      async () =>
        buyerChannelWithdraw()(process.env, await payer.payer(), channelId),
      (code) => process.exit(code),
    );
    return;
  }
  const network = desktopBuyerNetwork(process.env);
  await runBuyerSidecar(
    port,
    () =>
      startDesktopBuyer(
        {
          environment: process.env,
          network,
          prepareRole: keylessBuyerRole(process.env, () =>
            setupRole({
              role: P2P_ROLES.BUYER,
              mint: solanaChain(network).usdc,
            }),
          ),
        },
        (options) =>
          startBuyer({
            ...options,
            desktopChosenPrices: true,
            preparePaidTokenizer: true,
            payer: payer.payer,
          }),
        process.argv[2],
        process.argv[3] === undefined
          ? undefined
          : process.argv[3] === 'null'
            ? null
            : parseAutoPrices(JSON.parse(process.argv[3])),
      ),
    endpointToken,
    (code) => process.exit(code),
    payer.accept,
  );
}
