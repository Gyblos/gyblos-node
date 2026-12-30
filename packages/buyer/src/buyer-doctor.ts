import { access } from 'node:fs/promises';

import { type HomeEnvironment } from '@gyblos/config';
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { BUYER_LOGIN_KEYS } from '@gyblos/config/buyer-auth';
import { solanaChain } from '@gyblos/config/chain';
import { discoveryFeed, type SolanaNetwork } from '@gyblos/config/network';
import {
  DISCOVERY_ERROR_CODES,
  DiscoveryError,
  fetchSellers,
  type DiscoveryFetch,
} from '@gyblos/discovery-http';
import {
  buyerConfigPaths,
  readBuyerConfigFile,
} from '@gyblos/node/buyer-config-file';
import { buyerSolBalance, buyerUsdcBalance } from '@gyblos/node/buyer-funding';
import { checkBuyerInit } from '@gyblos/node/buyer-init';
import { readGenesis } from '@gyblos/node/chain-payments';
import { DOCTOR_STATUS, type DoctorStatus } from '@gyblos/node/constants';
import { assertRoleHome } from '@gyblos/node/home';
import { atomicToUsdc } from '@gyblos/node/node-config-price';
import { loadRole, roleNetwork, type RoleConfig } from '@gyblos/node/roles';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { BUYER_COMMANDS } from './command-constants';
import { BUYER_SETTINGS_MESSAGES, isFreeAtomic } from './constants';
import { withBuyerTransport } from './discovery-config';
import {
  BUYER_DOCTOR_CHECKS,
  DAMAGED_BUYER_ROLE,
  MISSING_BUYER_ROLE,
  UNSAFE_BUYER_HOME,
} from './doctor-constants';
import { buyerProfile } from './profile-session';
import {
  parseBuyerSelectionConfig,
  type BuyerSelectionConfig,
} from './selection-config';

export type BuyerDoctorCheck =
  (typeof BUYER_DOCTOR_CHECKS)[keyof typeof BUYER_DOCTOR_CHECKS];

export interface BuyerDoctorResult {
  check: BuyerDoctorCheck;
  status: DoctorStatus;
  message: string;
}

export interface BuyerDoctorReport {
  command: typeof BUYER_COMMANDS.DOCTOR;
  online: boolean;
  network: SolanaNetwork | null;
  wallet: string | null;
  usdcAtomic: string | null;
  solLamports: string | null;
  checks: BuyerDoctorResult[];
}

type BuyerRole = Extract<RoleConfig, { role: typeof P2P_ROLES.BUYER }>;

export interface BuyerDoctorProbes {
  genesis: (rpcUrl: string) => Promise<string>;
  usdc: typeof buyerUsdcBalance;
  sol: typeof buyerSolBalance;
  fetch: DiscoveryFetch;
  now: () => number;
}

const LIVE_PROBES: BuyerDoctorProbes = {
  genesis: readGenesis,
  usdc: buyerUsdcBalance,
  sol: buyerSolBalance,
  fetch: (input, init) => fetch(input, init),
  now: Date.now,
};

type Add = (
  check: BuyerDoctorCheck,
  status: DoctorStatus,
  message: string,
) => void;

const usdc = (atomic: string) => `${atomicToUsdc(BigInt(atomic))} USDC`;

function usdcCheck(
  add: Add,
  balance: string | null,
  config: BuyerSelectionConfig,
  deposit: string,
  wallet: string,
) {
  const free = isFreeAtomic(config.request.maxAtomic);
  const minimum = BATCH_SESSION_DEFAULTS.minDepositAtomic;
  const floor =
    BigInt(config.request.maxAtomic) > BigInt(minimum)
      ? config.request.maxAtomic
      : minimum;
  if (balance === null)
    add(
      BUYER_DOCTOR_CHECKS.USDC,
      free ? DOCTOR_STATUS.WARN : DOCTOR_STATUS.FAIL,
      'The USDC balance could not be read from the buyer RPC.',
    );
  else if (BigInt(balance) >= BigInt(deposit))
    add(
      BUYER_DOCTOR_CHECKS.USDC,
      DOCTOR_STATUS.OK,
      `${usdc(balance)} covers a ${usdc(deposit)} channel deposit.`,
    );
  else if (BigInt(balance) >= BigInt(floor))
    add(
      BUYER_DOCTOR_CHECKS.USDC,
      DOCTOR_STATUS.WARN,
      `${usdc(balance)} is below the ${usdc(deposit)} deposit; a channel opens with what the wallet holds.`,
    );
  else
    add(
      BUYER_DOCTOR_CHECKS.USDC,
      free ? DOCTOR_STATUS.WARN : DOCTOR_STATUS.FAIL,
      `${usdc(balance)} is below the ${usdc(floor)} a payment channel may need to open (the larger of ${usdc(minimum)} and the maximum per answer). Send USDC to ${wallet}.`,
    );
}

function solCheck(add: Add, balance: string | null) {
  if (balance === null)
    add(
      BUYER_DOCTOR_CHECKS.SOL,
      DOCTOR_STATUS.WARN,
      'The SOL balance could not be read from the buyer RPC.',
    );
  else if (balance === '0')
    add(
      BUYER_DOCTOR_CHECKS.SOL,
      DOCTOR_STATUS.WARN,
      'No SOL. Paid answers need none, but withdrawing a deposit, recovering a channel or closing one the seller does not settle needs a little.',
    );
  else
    add(
      BUYER_DOCTOR_CHECKS.SOL,
      DOCTOR_STATUS.OK,
      'The wallet holds SOL for withdrawals and recovery.',
    );
}

async function rpcCheck(
  add: Add,
  probes: BuyerDoctorProbes,
  rpcUrl: string,
  network: SolanaNetwork,
  free: boolean,
) {
  const failed = free ? DOCTOR_STATUS.WARN : DOCTOR_STATUS.FAIL;
  const genesis = await probes.genesis(rpcUrl).catch(() => undefined);
  if (genesis === undefined)
    add(
      BUYER_DOCTOR_CHECKS.RPC,
      failed,
      'The buyer RPC did not answer. Check rpcUrl in the buyer role.json; paid answers, withdrawals and recovery use it.',
    );
  else if (genesis !== solanaChain(network).genesis)
    add(
      BUYER_DOCTOR_CHECKS.RPC,
      failed,
      `The buyer RPC does not serve ${network}. Point rpcUrl in the buyer role.json at a ${network} RPC.`,
    );
  else
    add(
      BUYER_DOCTOR_CHECKS.RPC,
      DOCTOR_STATUS.OK,
      `The buyer RPC serves ${network}.`,
    );
}

async function discoveryCheck(
  add: Add,
  probes: BuyerDoctorProbes,
  config: BuyerSelectionConfig,
) {
  if (!config.discovery) {
    add(
      BUYER_DOCTOR_CHECKS.DISCOVERY,
      DOCTOR_STATUS.OK,
      'Discovery is off; the buyer uses its configured sellers.',
    );
    return;
  }
  const model = config.request.selection.modelId;
  const listed = await fetchSellers({
    baseUrl: config.discovery.baseUrl,
    ...discoveryFeed(config.discovery),
    model,
    fetch: probes.fetch,
    now: probes.now,
  }).catch((error: unknown) =>
    error instanceof DiscoveryError &&
    error.code === DISCOVERY_ERROR_CODES.INVALID_INPUT
      ? null
      : undefined,
  );
  if (listed?.sellers.length)
    add(
      BUYER_DOCTOR_CHECKS.DISCOVERY,
      DOCTOR_STATUS.OK,
      `The discovery index answers; ${listed.sellers.length} seller(s) list ${model} on its first page.`,
    );
  else if (listed)
    add(
      BUYER_DOCTOR_CHECKS.DISCOVERY,
      DOCTOR_STATUS.WARN,
      `The discovery index answers, but no seller lists ${model} on its first page. \`gyblos buyer sellers --model <id>\` checks another model.`,
    );
  else if (listed === null)
    add(
      BUYER_DOCTOR_CHECKS.DISCOVERY,
      DOCTOR_STATUS.FAIL,
      'The configured model ID is not one the discovery index can look up, so no request was sent. Choose a model ID a seller offers; `gyblos buyer sellers --model <id>` checks one.',
    );
  else
    add(
      BUYER_DOCTOR_CHECKS.DISCOVERY,
      DOCTOR_STATUS.FAIL,
      'The discovery index could not be read.',
    );
}

async function buyerHome(
  environment: HomeEnvironment,
): Promise<
  | { role: BuyerRole; network: SolanaNetwork; message?: undefined }
  | { message: string }
> {
  const missing = { message: BUYER_SETTINGS_MESSAGES.INIT_REQUIRED };
  const checked = await checkBuyerInit(environment).catch(() => undefined);
  if (!checked) return { message: UNSAFE_BUYER_HOME };
  try {
    const network = await roleNetwork(P2P_ROLES.BUYER, environment);
    if (!checked.exists) return missing;
    if (network === undefined) return { message: MISSING_BUYER_ROLE };
    const role = await loadRole(P2P_ROLES.BUYER, environment);
    return role.role === P2P_ROLES.BUYER
      ? { role, network }
      : { message: DAMAGED_BUYER_ROLE };
  } catch {
    return { message: DAMAGED_BUYER_ROLE };
  }
}

async function readConfig(
  environment: HomeEnvironment,
): Promise<
  { value: BuyerSelectionConfig } | { value?: undefined; message: string }
> {
  const invalid = { message: 'The buyer config.toml is missing or invalid.' };
  try {
    await assertRoleHome(P2P_ROLES.BUYER, environment);
    const current = await readBuyerConfigFile(environment);
    if (current)
      return {
        value: withBuyerTransport(
          parseBuyerSelectionConfig(current.value),
          environment,
        ),
      };
  } catch {
    return invalid;
  }
  const legacy = await access(buyerConfigPaths(environment).legacy).then(
    () => true,
    () => false,
  );
  return legacy
    ? {
        message:
          'The buyer settings are still in the old selection.json. Sign in with `gyblos buyer login` if needed, then start the buyer once (`gyblos buyer start`) to move them to config.toml.',
      }
    : invalid;
}

async function localChecks(
  add: Add,
  environment: HomeEnvironment,
  role: BuyerRole,
  config: BuyerSelectionConfig,
  now: () => number,
) {
  const deposit =
    config.session?.depositAtomic ?? BATCH_SESSION_DEFAULTS.maxDepositAtomic;
  if (isFreeAtomic(config.request.maxAtomic))
    add(
      BUYER_DOCTOR_CHECKS.CONFIG,
      DOCTOR_STATUS.WARN,
      'Paid answers are off: the maximum per answer is 0 USDC. Set one with `gyblos buyer max <USDC>`.',
    );
  else
    add(
      BUYER_DOCTOR_CHECKS.CONFIG,
      DOCTOR_STATUS.OK,
      `Up to ${usdc(config.request.maxAtomic)} per answer; each payment channel opens with up to ${usdc(deposit)}.`,
    );
  const saved = await buyerProfile(environment, role.nodeId, BUYER_LOGIN_KEYS)
    .read()
    .catch(() => undefined);
  if (saved?.session && saved.session.refreshExpiresAt > now())
    add(
      BUYER_DOCTOR_CHECKS.SIGN_IN,
      DOCTOR_STATUS.OK,
      'Signed in with GitHub.',
    );
  else
    add(
      BUYER_DOCTOR_CHECKS.SIGN_IN,
      DOCTOR_STATUS.WARN,
      saved?.session
        ? 'The GitHub sign-in has expired: free daily answers at Gyblos sellers need `gyblos buyer login`.'
        : 'Not signed in: free daily answers at Gyblos sellers need `gyblos buyer login`.',
    );
}

export async function buyerDoctorReport(
  environment: HomeEnvironment,
  options: { online: boolean },
  probes: BuyerDoctorProbes = LIVE_PROBES,
): Promise<BuyerDoctorReport> {
  const checks: BuyerDoctorResult[] = [];
  const add: Add = (check, status, message) =>
    checks.push({ check, status, message });
  const report = (
    network: SolanaNetwork | null,
    wallet: string | null,
    usdcAtomic: string | null = null,
    solLamports: string | null = null,
  ): BuyerDoctorReport => ({
    command: BUYER_COMMANDS.DOCTOR,
    online: options.online,
    network,
    wallet,
    usdcAtomic,
    solLamports,
    checks,
  });
  const home = await buyerHome(environment);
  if (home.message !== undefined) {
    add(BUYER_DOCTOR_CHECKS.HOME, DOCTOR_STATUS.FAIL, home.message);
    return report(null, null);
  }
  const { role, network } = home;
  add(
    BUYER_DOCTOR_CHECKS.HOME,
    DOCTOR_STATUS.OK,
    `A buyer home on ${network}.`,
  );
  const config = await readConfig(environment);
  if (!config.value) {
    add(BUYER_DOCTOR_CHECKS.CONFIG, DOCTOR_STATUS.FAIL, config.message);
    return report(network, role.buyer);
  }
  await localChecks(add, environment, role, config.value, probes.now);
  const deposit =
    config.value.session?.depositAtomic ??
    BATCH_SESSION_DEFAULTS.maxDepositAtomic;
  if (!options.online) return report(network, role.buyer);
  await rpcCheck(
    add,
    probes,
    role.rpcUrl,
    network,
    isFreeAtomic(config.value.request.maxAtomic),
  );
  const [usdcAtomic, solLamports] = await Promise.all([
    probes.usdc(role.buyer, role.rpcUrl, role.mint),
    probes.sol(role.buyer, role.rpcUrl, role.mint),
  ]);
  usdcCheck(add, usdcAtomic, config.value, deposit, role.buyer);
  solCheck(add, solLamports);
  await discoveryCheck(add, probes, config.value);
  return report(network, role.buyer, usdcAtomic, solLamports);
}
