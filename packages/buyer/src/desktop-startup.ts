// Prepares the desktop's private buyer home and delegates startup on its stable loopback port.
// A confirmed maximum updates the managed profile before the listener opens.
import { PORTS, ROLE_FILES, rolePathIn } from '@gyblos/config';
import {
  BATCH_SESSION_DEFAULTS,
  BUYER_SESSION_DEFAULT_POLICY,
} from '@gyblos/config/batch-session';
import { SOLANA_NETWORKS, type SolanaNetwork } from '@gyblos/config/network';
import { readBuyerConfigFile } from '@gyblos/node/buyer-config-file';
import {
  buyerInitDefaults,
  checkBuyerInit,
  initializeBuyer,
  type BuyerInitOptions,
} from '@gyblos/node/buyer-init';
import { BUYER_SIDECAR } from '@gyblos/protocol/buyer-api';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import type { TokenPricesV2 } from '@gyblos/protocol/control-types';
import { controlAtomic } from '@gyblos/protocol/control-validation';
import { acquireProcessLock } from '@gyblos/runtime/private-file';

import { withAutoPrices } from './auto-settings';
import {
  readBuyerConfigDocument,
  writeBuyerConfigDocument,
} from './buyer-config-file';
import { parseBuyerSelectionConfig } from './selection-config';

export function desktopBuyerNetwork(
  environment: Readonly<Record<string, string | undefined>>,
): SolanaNetwork {
  const value = environment[BUYER_SIDECAR.NETWORK_ENVIRONMENT];
  if (value === SOLANA_NETWORKS.DEVNET) return SOLANA_NETWORKS.DEVNET;
  if (value === SOLANA_NETWORKS.MAINNET) return SOLANA_NETWORKS.MAINNET;
  throw new Error('Invalid buyer network');
}
function desktopSession(raw: object) {
  if (!('session' in raw)) return BUYER_SESSION_DEFAULT_POLICY;
  const session = raw.session;
  if (
    session &&
    typeof session === 'object' &&
    'depositAtomic' in session &&
    BigInt(controlAtomic(session.depositAtomic)) <
      BigInt(BATCH_SESSION_DEFAULTS.minDepositAtomic)
  ) {
    return {
      ...session,
      depositAtomic: BUYER_SESSION_DEFAULT_POLICY.depositAtomic,
    };
  }
  return session;
}
function desktopPolicy(
  raw: unknown,
  maximum: string,
  autoPrices: TokenPricesV2 | null | undefined,
) {
  if (
    !raw ||
    typeof raw !== 'object' ||
    !('request' in raw) ||
    !raw.request ||
    typeof raw.request !== 'object' ||
    !('maxAtomic' in raw.request)
  )
    throw new Error('Invalid buyer configuration');
  controlAtomic(raw.request.maxAtomic);
  const updated = {
    ...raw,
    request: { ...raw.request, maxAtomic: maximum },
    session: desktopSession(raw),
  };
  const next =
    autoPrices === undefined ? updated : withAutoPrices(updated, autoPrices);
  const config = parseBuyerSelectionConfig(next);
  if (
    autoPrices &&
    config.session &&
    BigInt(maximum) > BigInt(config.session.depositAtomic)
  )
    throw new Error('The maximum per response exceeds the channel deposit.');
  return next;
}
async function configureDesktopPolicy(
  options: BuyerInitOptions,
  maximum: string,
  autoPrices?: TokenPricesV2 | null,
) {
  const lock = await acquireProcessLock(
    rolePathIn(options.environment, P2P_ROLES.BUYER, ROLE_FILES.buyerInitLock),
  );
  try {
    const document = await readBuyerConfigDocument(options.environment, {
      removeRetired: true,
      repairLegacy: (value) =>
        value && typeof value === 'object' && !Array.isArray(value)
          ? { ...value, session: desktopSession(value) }
          : value,
      validate: (value) => desktopPolicy(value, maximum, autoPrices),
    });
    if (!document) throw new Error('Missing buyer configuration');
    const next = desktopPolicy(document.value, maximum, autoPrices);
    await lock.verify();
    options.signal?.throwIfAborted();
    await writeBuyerConfigDocument(document.path, next);
  } finally {
    await lock.release();
  }
}
async function removeRetiredSettings(options: BuyerInitOptions) {
  const current = await readBuyerConfigFile(options.environment, {
    removeRetired: true,
  }).catch(() => undefined);
  if (current?.removed.length === 0) return;
  const lock = await acquireProcessLock(
    rolePathIn(options.environment, P2P_ROLES.BUYER, ROLE_FILES.buyerInitLock),
  );
  try {
    const document = await readBuyerConfigDocument(options.environment, {
      removeRetired: true,
    }).catch(() => undefined);
    if (!document || document.removed.length === 0) return;
    await lock.verify();
    options.signal?.throwIfAborted();
    await writeBuyerConfigDocument(document.path, document.value);
  } finally {
    await lock.release();
  }
}
export async function prepareDesktopBuyer(
  options: BuyerInitOptions,
  maximum?: string,
  autoPrices?: TokenPricesV2 | null,
): Promise<void> {
  options.signal?.throwIfAborted();
  if (maximum !== undefined && controlAtomic(maximum) === '0')
    throw new Error('A positive maximum is required');
  const current = await checkBuyerInit(options.environment);
  if (!current.exists)
    await initializeBuyer(buyerInitDefaults(options.network), options);
  if (maximum !== undefined)
    await configureDesktopPolicy(options, maximum, autoPrices);
  else await removeRetiredSettings(options);
}

// The caller owns transport creation. Ordinary starts preserve existing settings.
export async function startDesktopBuyer<Host>(
  options: BuyerInitOptions,
  start: (options: { port: number }) => Promise<Host>,
  maximum?: string,
  autoPrices?: TokenPricesV2 | null,
): Promise<Host> {
  await prepareDesktopBuyer(options, maximum, autoPrices);
  options.signal?.throwIfAborted();
  return start({ port: PORTS.desktopBuyer });
}
