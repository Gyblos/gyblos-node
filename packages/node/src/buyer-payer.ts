import { lstat, unlink } from 'node:fs/promises';

import { createKeyPairSignerFromBytes } from '@solana/kit';

import {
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
  batchSessionTerminal,
  inspectBatchPool,
  inspectBatchSession,
} from '@gyblos/payments-upto/batch-session';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import { saveJson } from '@gyblos/runtime';
import { acquireProcessLock } from '@gyblos/runtime/private-file';

import { PaidBuyerError } from './buyer-paid-error';
import { configurationAddress } from './configuration';
import { NODE_ERROR_CODES, PAID_BUYER_CODES } from './constants';
import { NodeError } from './errors';
import { privateBytes } from './role-key-file';
import { loadRole, type roleSigner } from './roles';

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
async function livePayments(environment: HomeEnvironment) {
  const single = await inspectBatchSession(
    batchSessionPathsIn(environment, P2P_ROLES.BUYER),
  );
  if (single && !batchSessionTerminal(single)) return true;
  return (await inspectBatchPool(batchPoolPathsIn(environment))).some(
    (entry) =>
      !entry.stored || entry.uncertain || !batchSessionTerminal(entry.stored),
  );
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

export function removeBuyerKeyFile(
  environment: HomeEnvironment,
  address: string,
) {
  return withBuyerLock(environment, async () => {
    const current = await readBuyerKeyFile(environment);
    if (!current) return;
    current.bytes.fill(0);
    if (current.address !== address)
      throw new NodeError(NODE_ERROR_CODES.BUYER_PAYMENT_KEY_INVALID);
    await unlink(keyFile(environment));
  });
}

export function bindBuyerPayer(environment: HomeEnvironment, payer: string) {
  const code = NODE_ERROR_CODES.BUYER_PAYMENT_KEY_INVALID;
  return withBuyerLock(environment, async () => {
    const buyer = configurationAddress(payer, code);
    if (await present(keyFile(environment))) throw new NodeError(code);
    const role = await loadRole(P2P_ROLES.BUYER, environment);
    if (role.role !== P2P_ROLES.BUYER) throw new NodeError(code);
    if (role.buyer === buyer) return;
    if (await livePayments(environment)) throw new NodeError(code);
    await saveJson(
      rolePathIn(environment, P2P_ROLES.BUYER, ROLE_FILES.roleConfig),
      { ...role, buyer },
    );
  });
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
