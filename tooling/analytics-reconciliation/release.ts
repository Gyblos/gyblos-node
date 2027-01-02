import {
  createUptoReceiptReader,
  hasUptoTransactionStatus,
  UPTO_FINAL_COMMITMENT,
} from 'x402-upto-metered';

import {
  CHANNEL_PROGRAM,
  MAINNET_GYBLOS_TREASURY,
  MAINNET_USDC,
} from '@gyblos/config/network';
import { TOKEN_PROGRAM_ADDRESS } from '@gyblos/config/solana-programs';
import { record } from '@gyblos/gateway/contract';
import type { ChainRpc } from '@gyblos/metrics-collector/chain/rpc';
import { CHAIN_ACCOUNTS } from '@gyblos/metrics-collector/constants';
import {
  controlAddress,
  controlArray,
  controlAtomic,
  controlFail,
  controlInteger,
} from '@gyblos/protocol/control-validation';

import { BOUNDS } from './constants';
import type { Pin } from './inputs';

interface Distribution {
  slot: number;
  signature: string;
  index: number;
  data: string;
}

const list = (value: unknown) => controlArray(value, BOUNDS.instructions);

function balances(input: unknown) {
  return list(input).map((row) => {
    if (!record(row) || !record(row.uiTokenAmount)) return controlFail();
    return {
      owner: controlAddress(row.owner),
      mint: controlAddress(row.mint),
      uiTokenAmount: { amount: controlAtomic(row.uiTokenAmount.amount) },
      ...(row.accountIndex !== undefined && {
        accountIndex: controlInteger(row.accountIndex),
      }),
    };
  });
}

function instructions(input: unknown, length: number) {
  const index = (value: unknown) => controlInteger(value, 0, length - 1);
  return list(input).map((ix) => {
    if (!record(ix) || typeof ix.data !== 'string') return controlFail();
    return {
      programIdIndex: index(ix.programIdIndex),
      accounts: list(ix.accounts).map(index),
      data: ix.data,
    };
  });
}

function distribution(raw: unknown, tx: Distribution, pin: Pin) {
  const { index } = tx;
  if (
    !record(raw) ||
    raw.slot !== tx.slot ||
    !record(raw.transaction) ||
    !record(raw.transaction.message) ||
    list(raw.transaction.signatures)[0] !== tx.signature ||
    !record(raw.meta) ||
    !hasUptoTransactionStatus(raw.meta, { err: null })
  )
    return controlFail();
  const meta: Record<string, unknown> = raw.meta;
  const message = raw.transaction.message;
  const keys = list(message.accountKeys).map(controlAddress);
  if (meta.loadedAddresses !== undefined) {
    if (!record(meta.loadedAddresses)) return controlFail();
    keys.push(
      ...list(meta.loadedAddresses.writable).map(controlAddress),
      ...list(meta.loadedAddresses.readonly).map(controlAddress),
    );
  }
  const outer = instructions(message.instructions, keys.length);
  const ix = outer[index];
  const channel = ix?.accounts[CHAIN_ACCOUNTS.distribute.channel];
  const group = list(meta.innerInstructions).filter(
    (entry) => record(entry) && entry.index === index,
  );
  const entry = group[0];
  if (
    !ix ||
    channel === undefined ||
    keys[channel] !== pin.channel ||
    keys[ix.programIdIndex] !== CHANNEL_PROGRAM ||
    ix.data !== tx.data ||
    group.length !== 1 ||
    !record(entry)
  )
    return controlFail();
  return {
    transaction: {
      signatures: [tx.signature],
      message: { accountKeys: keys, instructions: outer },
    },
    meta: {
      err: null,
      preTokenBalances: balances(meta.preTokenBalances),
      postTokenBalances: balances(meta.postTokenBalances),
      innerInstructions: [
        { instructions: instructions(entry.instructions, keys.length) },
      ],
    },
  };
}

export async function escrowPayout(rpc: ChainRpc, tx: Distribution, pin: Pin) {
  const reader = createUptoReceiptReader(
    {
      getTransaction(signature, options) {
        return {
          send: async () =>
            distribution(
              await rpc.transaction(signature, options.encoding),
              tx,
              pin,
            ),
        };
      },
    },
    UPTO_FINAL_COMMITMENT,
  );
  const result = await reader.transfer({
    transaction: tx.signature,
    expectedSuccess: true,
    channelId: pin.channel,
    mint: MAINNET_USDC,
    tokenProgram: TOKEN_PROGRAM_ADDRESS,
    payer: pin.payer,
    payTo: pin.payTo,
    treasury: MAINNET_GYBLOS_TREASURY,
  });
  return result.released ?? controlFail();
}
