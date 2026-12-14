import { constants } from 'node:fs';
import { access, lstat, unlink } from 'node:fs/promises';

import { createKeyPairSignerFromBytes } from '@solana/kit';

import {
  buyerApiKeyPathsIn,
  KEY_LIMITS,
  ROLE_FILES,
  ROLE_KEY_FILES,
  rolePathIn,
  type HomeEnvironment,
} from '@gyblos/config';
import {
  batchPoolPathsIn,
  batchSessionPathsIn,
} from '@gyblos/config/home-payments';
import {
  inspectBatchPool,
  inspectBatchSession,
} from '@gyblos/payments-upto/batch-session';
import { parseBuyerKeyScope } from '@gyblos/protocol/buyer-api-keys';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import { saveJson } from '@gyblos/runtime';
import {
  acquireProcessLock,
  readPrivateFile,
  writePrivateFile,
} from '@gyblos/runtime/private-file';

import { buyerKeyState } from './buyer-api-key-state';
import { PaidBuyerError } from './buyer-paid-error';
import { withStoppedBuyer } from './buyer-runtime';
import { configurationAddress } from './configuration';
import {
  BUYER_API_KEY_STORAGE,
  NODE_ERROR_CODES,
  PAID_BUYER_CODES,
} from './constants';
import { NodeError } from './errors';
import { privateBytes } from './role-key-file';
import { loadRole, type RoleConfig, type roleSigner } from './roles';

type BuyerSigner = Awaited<ReturnType<typeof roleSigner>>;
export type BuyerPayer = () => Promise<BuyerSigner>;

function keyFile(environment: HomeEnvironment) {
  return rolePathIn(environment, P2P_ROLES.BUYER, ROLE_KEY_FILES.buyer);
}
async function present(path: string) {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}
async function withBuyerLock<T>(
  environment: HomeEnvironment,
  work: () => Promise<T>,
) {
  const lock = await acquireProcessLock(
    rolePathIn(environment, P2P_ROLES.BUYER, ROLE_FILES.buyerInitLock),
  );
  try {
    return await work();
  } finally {
    await lock.release();
  }
}
async function channelRecords(environment: HomeEnvironment) {
  return (
    (await inspectBatchSession(
      batchSessionPathsIn(environment, P2P_ROLES.BUYER),
    )) !== undefined ||
    (await inspectBatchPool(batchPoolPathsIn(environment))).length > 0
  );
}
async function unusedKeyLedger(
  environment: HomeEnvironment,
  current: string,
  next: string,
) {
  const path = buyerApiKeyPathsIn(environment).state;
  const text = await readPrivateFile(path, BUYER_API_KEY_STORAGE.MAX_BYTES);
  if (text === undefined) return undefined;
  const value: unknown = JSON.parse(text);
  const scope = parseBuyerKeyScope(
    value && typeof value === 'object' && 'scope' in value
      ? value.scope
      : undefined,
  );
  if (scope.payer === next) return undefined;
  const state = buyerKeyState(text, scope);
  if (
    scope.payer !== current ||
    state.pending.length ||
    state.keys.some((key) => key.spentAtomic !== '0')
  )
    throw new NodeError(NODE_ERROR_CODES.BUYER_PAYMENT_KEY_INVALID);
  return {
    previous: text,
    next: JSON.stringify({ ...state, scope: { ...scope, payer: next } }),
  };
}
async function bindRole(
  environment: HomeEnvironment,
  role: Extract<RoleConfig, { role: typeof P2P_ROLES.BUYER }>,
  buyer: string,
) {
  const ledger = await unusedKeyLedger(environment, role.buyer, buyer);
  const paths = buyerApiKeyPathsIn(environment);
  const write = (text: string) =>
    writePrivateFile(paths.state, text, BUYER_API_KEY_STORAGE.MAX_BYTES);
  const lock = ledger ? await acquireProcessLock(paths.lock) : undefined;
  try {
    if (ledger) await write(ledger.next);
    try {
      await saveJson(
        rolePathIn(environment, P2P_ROLES.BUYER, ROLE_FILES.roleConfig),
        { ...role, buyer },
      );
    } catch (error) {
      if (ledger) await write(ledger.previous);
      throw error;
    }
  } finally {
    await lock?.release();
  }
}
function keyBytes(value: unknown) {
  if (
    !Array.isArray(value) ||
    value.length !== KEY_LIMITS.keyPairBytes ||
    value.some(
      (byte) =>
        !Number.isInteger(byte) || byte < 0 || byte > KEY_LIMITS.byteMax,
    )
  )
    return null;
  return Uint8Array.from(value);
}

export async function buyerKeyFileReadable(environment: HomeEnvironment) {
  try {
    await access(keyFile(environment), constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

export async function readBuyerKeyFile(environment: HomeEnvironment) {
  const path = keyFile(environment);
  if (!(await present(path))) return null;
  const bytes = await privateBytes(path, KEY_LIMITS.keyPairBytes);
  try {
    const signer = await createKeyPairSignerFromBytes(bytes);
    return { address: signer.address, bytes: Uint8Array.from(bytes) };
  } catch {
    throw new NodeError(NODE_ERROR_CODES.BUYER_PAYMENT_KEY_INVALID);
  } finally {
    bytes.fill(0);
  }
}

async function discardKeyFile(environment: HomeEnvironment, address: string) {
  const current = await readBuyerKeyFile(environment);
  if (!current) return;
  current.bytes.fill(0);
  if (current.address !== address)
    throw new NodeError(NODE_ERROR_CODES.BUYER_PAYMENT_KEY_INVALID);
  await unlink(keyFile(environment));
}

export function removeBuyerKeyFile(
  environment: HomeEnvironment,
  address: string,
) {
  return withBuyerLock(environment, () => discardKeyFile(environment, address));
}

export function keylessBuyerRole(
  environment: HomeEnvironment,
  prepare: () => Promise<RoleConfig>,
) {
  return async () => {
    const existed = await present(keyFile(environment));
    const role = await prepare();
    if (!existed && (await present(keyFile(environment))))
      await unlink(keyFile(environment));
    return role;
  };
}

export function bindBuyerPayer(environment: HomeEnvironment, payer: string) {
  const code = NODE_ERROR_CODES.BUYER_PAYMENT_KEY_INVALID;
  return withStoppedBuyer(environment, () =>
    withBuyerLock(environment, async () => {
      const buyer = configurationAddress(payer, code);
      if (await present(keyFile(environment))) throw new NodeError(code);
      const role = await loadRole(P2P_ROLES.BUYER, environment);
      if (role.role !== P2P_ROLES.BUYER) throw new NodeError(code);
      if (role.buyer === buyer) return;
      if (await channelRecords(environment)) throw new NodeError(code);
      await bindRole(environment, role, buyer);
    }),
  );
}

export function memoryBuyerPayer(environment: HomeEnvironment) {
  let signer: BuyerSigner | undefined;
  let accepting = Promise.resolve();
  async function install(value: unknown) {
    const bytes = keyBytes(value);
    if (!bytes) return;
    try {
      const next = await createKeyPairSignerFromBytes(bytes);
      const role = await loadRole(P2P_ROLES.BUYER, environment);
      if (role.role === P2P_ROLES.BUYER && role.buyer === next.address)
        signer = next;
    } catch {
      return;
    } finally {
      bytes.fill(0);
      if (Array.isArray(value)) value.fill(0);
    }
  }
  return {
    accept(value: unknown) {
      accepting = accepting.then(() => install(value));
      return accepting;
    },
    async payer() {
      await accepting;
      if (!signer) throw new PaidBuyerError(PAID_BUYER_CODES.PAYER_LOCKED);
      return signer;
    },
  };
}
