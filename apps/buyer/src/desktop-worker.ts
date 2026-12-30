// Buyer-owned executable entry for a desktop utility process, built separately from the renderer.
import { startBuyer } from '@gyblos/buyer/buyer-startup';
import {
  runBuyerRecovery,
  runBuyerSidecar,
} from '@gyblos/buyer/desktop-service';
import {
  desktopBuyerNetwork,
  startDesktopBuyer,
} from '@gyblos/buyer/desktop-startup';
import { promoTerms, setPromoCode } from '@gyblos/buyer/promo-settings';
import { endpointToken } from '@gyblos/buyer/session-requirements';
import {
  channelSettingsJson,
  writeChannelTermsJson,
  writeMaxChannelsJson,
  writeWhenExhaustedJson,
} from '@gyblos/buyer/sidecar-settings';
import { recordStartRefusal } from '@gyblos/buyer/start-refusal';
import { solanaChain } from '@gyblos/config/chain';
import { LOGIN_WORKER, RECOVERY_ENV } from '@gyblos/config/desktop-login';
import { checkBuyerInit } from '@gyblos/node/buyer-init';
import {
  bindBuyerPayer,
  keylessBuyerRole,
  memoryBuyerPayer,
} from '@gyblos/node/buyer-payer';
import { buyerChannelWithdraw } from '@gyblos/node/buyer-withdraw-channel';
import { openLocalDiagnostics } from '@gyblos/node/diagnostics-startup';
import { setupRole } from '@gyblos/node/roles';
import {
  BUYER_SIDECAR,
  BUYER_SIDECAR_EXIT,
  parseAutoPrices,
} from '@gyblos/protocol/buyer-api';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { desktopListingOptions } from './desktop-listing-options';
import { runDesktopLogin } from './desktop-login';

async function recoverChannel(
  port: Parameters<typeof runBuyerRecovery>[0],
  payer: ReturnType<typeof memoryBuyerPayer>,
  channelId: string,
) {
  const diagnostics = await openLocalDiagnostics(process.env, P2P_ROLES.BUYER);
  const withdraw = buyerChannelWithdraw({ diagnostics: diagnostics.write });
  await runBuyerRecovery(
    port,
    (key) =>
      withdraw(
        process.env,
        async () => {
          await payer.accept(key);
          return payer.payer();
        },
        channelId,
      ),
    (code) =>
      void diagnostics
        .close()
        .catch(() => {})
        .finally(() => process.exit(code)),
  );
}
export async function startBuyerWorker() {
  const port = process.parentPort;
  if (!port) {
    process.exitCode = 1;
    return;
  }
  if (process.argv[2] === LOGIN_WORKER) return runDesktopLogin(port);
  if (process.argv[2] === BUYER_SIDECAR.SET_WHEN_EXHAUSTED) {
    const success = await writeWhenExhaustedJson(process.env, process.argv[3]);
    process.exit(success ? 0 : 1);
  }
  if (process.argv[2] === BUYER_SIDECAR.CHANNEL_SETTINGS) {
    const settings = await channelSettingsJson(process.env);
    if (settings === undefined) process.exit(1);
    await new Promise<void>((done) =>
      process.stdout.write(settings, () => done()),
    );
    process.exit(0);
  }
  if (process.argv[2] === BUYER_SIDECAR.SET_MAX_CHANNELS) {
    const success = await writeMaxChannelsJson(process.env, process.argv[3]);
    process.exit(success ? 0 : 1);
  }
  if (process.argv[2] === BUYER_SIDECAR.SET_CHANNELS)
    process.exit(await writeChannelTermsJson(process.env, process.argv[3]));
  if (process.argv[2] === BUYER_SIDECAR.SET_PAYER) {
    let success = false;
    try {
      await bindBuyerPayer(process.env, process.argv[3] ?? '');
      success = true;
    } finally {
      process.exit(success ? 0 : 1);
    }
  }
  if (process.argv[2] === BUYER_SIDECAR.PROMO_STATUS) {
    const terms = await promoTerms(process.env).catch(() => null);
    await new Promise<void>((done) =>
      process.stdout.write(JSON.stringify({ terms }), () => done()),
    );
    process.exit(0);
  }
  if (process.argv[2] === BUYER_SIDECAR.SET_PROMO) {
    const port = process.parentPort;
    if (!port) {
      process.exit(1);
    } else {
      const usable = await checkBuyerInit(process.env).then(
        ({ exists }) => exists,
        () => false,
      );
      if (!usable) {
        process.exit(BUYER_SIDECAR_EXIT.PROMO_NOT_INITIALIZED);
      } else {
        port.once('message', (event: { data: unknown }) => {
          const input = event.data;
          const code =
            input !== null &&
            typeof input === 'object' &&
            'code' in input &&
            (input.code === null || typeof input.code === 'string')
              ? input.code
              : undefined;
          if (code === undefined) {
            process.exit(1);
            return;
          }
          void setPromoCode(process.env, code).then(
            () => process.exit(0),
            () => process.exit(1),
          );
        });
      }
    }
    return;
  }
  const payer = memoryBuyerPayer(process.env);
  if (process.argv[2] === BUYER_SIDECAR.RECOVER)
    return recoverChannel(port, payer, process.argv[3] ?? '');
  const recoveryOnly = process.env[RECOVERY_ENV] === RECOVERY_ENV;
  if (recoveryOnly && !(await checkBuyerInit(process.env)).exists)
    process.exit(1);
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
            recoveryOnly,
            desktopChosenPrices: true,
            preparePaidTokenizer: !recoveryOnly,
            onSellerWait: (id, busy) =>
              port.postMessage({ kind: BUYER_SIDECAR.SELLER_WAIT, id, busy }),
            payer: payer.payer,
            ...desktopListingOptions(process.env),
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
    (error) => recordStartRefusal(process.env, error),
  );
}
