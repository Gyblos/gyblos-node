import assert from 'node:assert/strict';

import {
  address,
  generateKeyPairSigner,
  getAddressEncoder,
  getCompiledTransactionMessageDecoder,
  getProgramDerivedAddress,
  getSignatureFromTransaction,
  getTransactionDecoder,
  getU64Encoder,
  getUtf8Encoder,
  type Address,
  type Blockhash,
  type Signature,
} from '@solana/kit';
import {
  COMPUTE_BUDGET_PROGRAM_ADDRESS,
  type FacilitatorSvmSigner,
} from '@x402/svm';
import { UPTO_CHANNEL_ACCOUNT, UPTO_PROGRAM } from 'x402-upto-metered';

import { type SellerRentRpc } from '@gyblos/payments-upto/batch-rent-reclaim';

const PROGRAM = UPTO_PROGRAM.id;
export const { DISTRIBUTED, OPEN, SEALED, CLOSING } =
  UPTO_CHANNEL_ACCOUNT.statuses;
export const RENT = 988_800n;
const FEE = 5_000n;
const FEE_PAYER_BALANCE = 1_000_000_000n;
const BLOCKHASH = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG' as Blockhash;
const CURRENT_SLOT = 1_601n;

const addressBytes = (value: Address) => getAddressEncoder().encode(value);
const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
export const newAddress = async () => (await generateKeyPairSigner()).address;

export interface ChannelFixture {
  status: number;
  openSlot: bigint;
  rentPayer?: Address;
}

export interface Row {
  pubkey: Address;
  account: { owner: Address; data: [string, string] };
}

export async function channelRow(
  feePayer: Address,
  fixture: ChannelFixture,
): Promise<Row> {
  const payer = await newAddress();
  const authorizedSigner = await newAddress();
  const mint = await newAddress();
  const salt = 7n;
  const [channelId] = await getProgramDerivedAddress({
    programAddress: address(PROGRAM),
    seeds: [
      getUtf8Encoder().encode('channel'),
      addressBytes(payer),
      addressBytes(feePayer),
      addressBytes(mint),
      addressBytes(authorizedSigner),
      getU64Encoder().encode(salt),
      getU64Encoder().encode(fixture.openSlot),
    ],
  });
  const bytes = new Uint8Array(256);
  bytes[0] = 1;
  bytes[1] = 1;
  bytes[2] = 255;
  bytes[3] = fixture.status;
  const view = new DataView(bytes.buffer);
  view.setBigUint64(4, salt, true);
  view.setBigUint64(12, 1_000_000n, true);
  bytes.set(addressBytes(payer), 88);
  bytes.set(addressBytes(feePayer), 120);
  bytes.set(addressBytes(authorizedSigner), 152);
  bytes.set(addressBytes(mint), 184);
  bytes.set(addressBytes(fixture.rentPayer ?? feePayer), 216);
  view.setBigUint64(248, fixture.openSlot, true);
  return {
    pubkey: channelId,
    account: { owner: address(PROGRAM), data: [base64(bytes), 'base64'] },
  };
}

const decode = (wire: string) =>
  getTransactionDecoder().decode(Buffer.from(wire, 'base64'));

function reclaimsIn(wire: string) {
  const message = getCompiledTransactionMessageDecoder().decode(
    decode(wire).messageBytes,
  );
  assert.ok(message.version !== 1);
  const channels = message.instructions
    .filter(
      (instruction) =>
        message.staticAccounts[instruction.programAddressIndex] === PROGRAM &&
        instruction.data?.[0] === UPTO_PROGRAM.discriminators.RECLAIM,
    )
    .map((instruction) =>
      String(message.staticAccounts[instruction.accountIndices![0]!]),
    );
  const computeUnits = message.instructions
    .filter(
      (instruction) =>
        message.staticAccounts[instruction.programAddressIndex] ===
          COMPUTE_BUDGET_PROGRAM_ADDRESS && instruction.data?.[0] === 2,
    )
    .map((instruction) =>
      new DataView(Uint8Array.from(instruction.data!).buffer).getUint32(
        1,
        true,
      ),
    );
  return {
    channels,
    instructions: message.instructions.length,
    computeUnits,
  };
}

export interface Chain {
  slot: bigint;
  rows: Map<string, Row>;
  refused: Set<string>;
  unconfirmed: boolean;
  statusCacheExpired: boolean;
  statusFailures: number;
  statusLookups: number;
  lagPolls: number;
  sendFails: Set<string>;
  blockhashGate?: Promise<void>;
  blockhashCalls: number;
  blockhashFails: boolean;
  receiptFails: boolean;
  scanFails: boolean;
  scanHangs: boolean;
  sent: {
    signature: Signature;
    channels: string[];
    instructions: number;
    computeUnits: number[];
  }[];
  scans: unknown[][];
}

export function chainDouble(feePayer: Address, rows: Row[] = []) {
  const chain: Chain = {
    slot: CURRENT_SLOT,
    rows: new Map(rows.map((row) => [String(row.pubkey), row])),
    refused: new Set(),
    unconfirmed: false,
    statusCacheExpired: false,
    statusFailures: 0,
    statusLookups: 0,
    lagPolls: 0,
    sendFails: new Set(),
    blockhashCalls: 0,
    blockhashFails: false,
    receiptFails: false,
    scanFails: false,
    scanHangs: false,
    sent: [],
    scans: [],
  };
  const rpc: SellerRentRpc = {
    getSlot: () => ({ send: async () => chain.slot }),
    getLatestBlockhash: () => ({
      send: async () => {
        chain.blockhashCalls += 1;
        if (chain.blockhashFails) throw new Error('blockhash unavailable');
        await chain.blockhashGate;
        return {
          value: { blockhash: BLOCKHASH, lastValidBlockHeight: 1_000n },
        };
      },
    }),
    sendTransaction: (wire) => ({
      send: async () => {
        const reclaims = reclaimsIn(wire);
        if (reclaims.channels.some((channel) => chain.sendFails.has(channel)))
          throw new Error('send failed without a preflight answer');
        const signature = getSignatureFromTransaction(decode(wire));
        chain.sent.push({ signature, ...reclaims });
        return signature;
      },
    }),
    getSignatureStatuses: (signatures, config) => ({
      send: async () => {
        chain.statusLookups += 1;
        if (chain.statusFailures > 0) {
          chain.statusFailures -= 1;
          throw new Error('status unavailable');
        }
        const lagging = chain.lagPolls > 0;
        if (lagging) chain.lagPolls -= 1;
        const expired =
          chain.statusCacheExpired && !config?.searchTransactionHistory;
        return {
          value: signatures.map((signature) => {
            if (chain.unconfirmed || lagging || expired) return null;
            const entry = chain.sent.find(
              (sent) => sent.signature === signature,
            );
            if (entry === undefined) return null;
            const refused = entry.channels.some((channel) =>
              chain.refused.has(channel),
            );
            if (!refused)
              for (const channel of entry.channels) chain.rows.delete(channel);
            return {
              err: refused ? { InstructionError: [0, { Custom: 1 }] } : null,
              confirmationStatus: 'confirmed' as const,
              slot: chain.slot,
            };
          }),
        };
      },
    }),
    getTransaction: (signature) => ({
      send: async () => {
        if (chain.receiptFails) throw new Error('receipt unavailable');
        const entry = chain.sent.find((sent) => sent.signature === signature);
        const reclaimed = BigInt(entry?.channels.length ?? 0);
        return {
          meta: {
            fee: FEE,
            preBalances: [FEE_PAYER_BALANCE, 0n],
            postBalances: [FEE_PAYER_BALANCE + reclaimed * RENT - FEE, 0n],
          },
        };
      },
    }),
  };
  const facilitator: Pick<FacilitatorSvmSigner, 'getProgramAccounts'> = {
    getProgramAccounts: async (_network, _program, config) => {
      chain.scans.push([...config.filters!]);
      if (chain.scanHangs) return new Promise<never>(() => undefined);
      if (chain.scanFails) throw new Error('scan unavailable');
      return [...chain.rows.values()];
    },
  };
  return { chain, rpc, facilitator };
}
