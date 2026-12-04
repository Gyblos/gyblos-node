// Buyer-owned executable entry for a desktop utility process, built separately from the renderer.
import { setBuyerRenewalBudget } from '@gyblos/buyer/auto-settings';
import { startBuyer } from '@gyblos/buyer/buyer-startup';
import { runBuyerSidecar } from '@gyblos/buyer/desktop-service';
import { startDesktopBuyer } from '@gyblos/buyer/desktop-startup';
import { runGatewaySidecar } from '@gyblos/buyer/gateway-sidecar';
import { connectorWorker } from '@gyblos/buyer/gateway-tunnel-connector';
import { runTunnelGatewaySidecar } from '@gyblos/buyer/gateway-tunnel-sidecar';
import { endpointToken } from '@gyblos/buyer/session-requirements';
import { DEVNET_USDC } from '@gyblos/config';
import {
  bindBuyerPayer,
  keylessBuyerRole,
  memoryBuyerPayer,
} from '@gyblos/node/buyer-payer';
import { setupRole } from '@gyblos/node/roles';
import {
  BUYER_SIDECAR,
  buyerAtomic,
  GATEWAY_SIDECAR,
  GATEWAY_TUNNEL_SIDECAR,
  parseAutoPrices,
} from '@gyblos/protocol/buyer-api';
import { P2P_ROLES } from '@gyblos/protocol/constants';

export async function startBuyerWorker() {
  if (process.argv[2] === GATEWAY_TUNNEL_SIDECAR.CONNECTOR_MODE) {
    process.exitCode = await connectorWorker();
    return;
  }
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
  if (process.argv[2] === GATEWAY_SIDECAR.MODE) {
    await runGatewaySidecar(port, process.env, (code) => process.exit(code));
    return;
  }
  if (process.argv[2] === GATEWAY_TUNNEL_SIDECAR.MODE) {
    await runTunnelGatewaySidecar(
      port,
      process.env,
      process.argv[3] ?? '',
      (code) => process.exit(code),
    );
    return;
  }
  const payer = memoryBuyerPayer(process.env);
  await runBuyerSidecar(
    port,
    () =>
      startDesktopBuyer(
        {
          environment: process.env,
          prepareRole: keylessBuyerRole(process.env, () =>
            setupRole({ role: P2P_ROLES.BUYER, mint: DEVNET_USDC }),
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
