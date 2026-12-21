import { type HomeEnvironment } from '@gyblos/config';
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { BUYER_LOGIN_KEYS } from '@gyblos/config/buyer-auth';
import { solanaChain } from '@gyblos/config/chain';
import type { SolanaNetwork } from '@gyblos/config/network';
import { fetchSellers, type DiscoveryFetch } from '@gyblos/discovery-http';
import { buyerSolBalance, buyerUsdcBalance } from '@gyblos/node/buyer-funding';
import { checkBuyerInit } from '@gyblos/node/buyer-init';
import { readGenesis } from '@gyblos/node/chain-payments';
import { DOCTOR_STATUS, type DoctorStatus } from '@gyblos/node/constants';
import { atomicToUsdc } from '@gyblos/node/node-config-price';
import { loadRole, roleNetwork, type RoleConfig } from '@gyblos/node/roles';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { loadBuyerSelectionConfig } from './buyer-config-file';
import { BUYER_COMMANDS } from './command-constants';
import { BUYER_SETTINGS_MESSAGES, isFreeAtomic } from './constants';
import { BUYER_DOCTOR_CHECKS } from './doctor-constants';
import { buyerProfile } from './profile-session';
import type { BuyerSelectionConfig } from './selection-config';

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
  deposit: string,
  free: boolean,
  wallet: string,
) {
  const floor = BATCH_SESSION_DEFAULTS.minDepositAtomic;
  if (balance === null)
    add(
      BUYER_DOCTOR_CHECKS.USDC,
      DOCTOR_STATUS.FAIL,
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
      `${usdc(balance)} is below the ${usdc(floor)} a payment channel needs. Send USDC to ${wallet}.`,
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
) {
  const genesis = await probes.genesis(rpcUrl).catch(() => undefined);
  if (genesis === undefined)
    add(
      BUYER_DOCTOR_CHECKS.RPC,
      DOCTOR_STATUS.FAIL,
      'The buyer RPC did not answer.',
    );
  else if (genesis !== solanaChain(network).genesis)
    add(
      BUYER_DOCTOR_CHECKS.RPC,
      DOCTOR_STATUS.FAIL,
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
    model,
    fetch: probes.fetch,
    now: probes.now,
  }).catch(() => undefined);
  if (listed)
    add(
      BUYER_DOCTOR_CHECKS.DISCOVERY,
      DOCTOR_STATUS.OK,
      `The discovery index answers; ${listed.sellers.length} seller(s) list ${model} on its first page.`,
    );
  else
    add(
      BUYER_DOCTOR_CHECKS.DISCOVERY,
      DOCTOR_STATUS.FAIL,
      'The discovery index could not be read.',
    );
}

async function buyerHome(environment: HomeEnvironment) {
  const { exists } = await checkBuyerInit(environment);
  if (!exists) return undefined;
  const role = await loadRole(P2P_ROLES.BUYER, environment).catch(
    () => undefined,
  );
  if (role?.role !== P2P_ROLES.BUYER) return undefined;
  const network = await roleNetwork(P2P_ROLES.BUYER, environment).catch(
    () => undefined,
  );
  return network === undefined ? undefined : { role, network };
}

async function localChecks(
  add: Add,
  environment: HomeEnvironment,
  role: BuyerRole,
  config: BuyerSelectionConfig,
  deposit: string,
) {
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
  if (saved?.session)
    add(
      BUYER_DOCTOR_CHECKS.SIGN_IN,
      DOCTOR_STATUS.OK,
      'Signed in with GitHub.',
    );
  else
    add(
      BUYER_DOCTOR_CHECKS.SIGN_IN,
      DOCTOR_STATUS.WARN,
      'Not signed in: free daily answers at Gyblos sellers need `gyblos buyer login`.',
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
  if (!home) {
    add(
      BUYER_DOCTOR_CHECKS.HOME,
      DOCTOR_STATUS.FAIL,
      BUYER_SETTINGS_MESSAGES.INIT_REQUIRED,
    );
    return report(null, null);
  }
  const { role, network } = home;
  add(
    BUYER_DOCTOR_CHECKS.HOME,
    DOCTOR_STATUS.OK,
    `A buyer home on ${network}.`,
  );
  const config = await loadBuyerSelectionConfig(environment).catch(
    () => undefined,
  );
  if (!config) {
    add(
      BUYER_DOCTOR_CHECKS.CONFIG,
      DOCTOR_STATUS.FAIL,
      'The buyer config.toml is missing or invalid.',
    );
    return report(network, role.buyer);
  }
  const deposit =
    config.session?.depositAtomic ?? BATCH_SESSION_DEFAULTS.maxDepositAtomic;
  await localChecks(add, environment, role, config, deposit);
  if (!options.online) return report(network, role.buyer);
  await rpcCheck(add, probes, role.rpcUrl, network);
  const [usdcAtomic, solLamports] = await Promise.all([
    probes.usdc(role.buyer, role.rpcUrl, role.mint),
    probes.sol(role.buyer, role.rpcUrl, role.mint),
  ]);
  usdcCheck(
    add,
    usdcAtomic,
    deposit,
    isFreeAtomic(config.request.maxAtomic),
    role.buyer,
  );
  solCheck(add, solLamports);
  await discoveryCheck(add, probes, config);
  return report(network, role.buyer, usdcAtomic, solLamports);
}
