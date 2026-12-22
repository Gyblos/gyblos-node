import assert from 'node:assert/strict';
import { createServer } from 'node:http';

import { getTransferSolInstruction } from '@solana-program/system';
import {
  getCreateAssociatedTokenIdempotentInstructionAsync,
  getMintToInstruction,
  getTokenDecoder,
  getTokenSize,
  TOKEN_PROGRAM_ADDRESS,
} from '@solana-program/token';
import {
  address,
  getSignatureFromTransaction,
  getTransactionDecoder,
  lamports,
  signature,
  type Signature,
} from '@solana/kit';
import { SOLANA_MAINNET_CAIP2 } from '@x402/svm';
import { uptoTokenAccount } from 'x402-upto-metered';

import {
  LOCALHOST,
  MAINNET_GENESIS,
  MAINNET_GYBLOS_TREASURY,
} from '@gyblos/config';

import { nativeVm } from './paid-native-vm';

const RENT_BYTES_OVERHEAD = 128;
const RENT_LAMPORTS_PER_BYTE_YEAR = 3480;
const RENT_EXEMPTION_YEARS = 2;
const SIGNATURE_FEE = 5000;
const MAX_BODY_BYTES = 1_048_576;

type JsonRpcParams = readonly unknown[];

interface JsonRpcRequest {
  id: unknown;
  method: string;
  params: JsonRpcParams;
}

class RpcFailure extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

function parseRequest(value: unknown): JsonRpcRequest {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('method' in value) ||
    typeof value.method !== 'string'
  )
    throw new RpcFailure(-32600, 'Invalid request');
  const params = 'params' in value ? value.params : [];
  return {
    id: 'id' in value ? value.id : null,
    method: value.method,
    params: Array.isArray(params) ? params : [],
  };
}

function option(params: JsonRpcParams, index: number) {
  const value = params[index];
  return typeof value === 'object' && value !== null
    ? new Map(Object.entries(value))
    : new Map<string, unknown>();
}

function text(value: unknown) {
  assert.equal(typeof value, 'string');
  return String(value);
}

function json(value: unknown) {
  return JSON.stringify(value, (_key, item: unknown) =>
    typeof item === 'bigint' ? Number(item) : item,
  );
}

export async function cliE2eChain(now = Date.now) {
  const vm = await nativeVm(
    () => Math.floor(now() / 1000) * 1000,
    SOLANA_MAINNET_CAIP2,
    { treasury: MAINNET_GYBLOS_TREASURY, usdc: true },
  );
  const calls = new Map<string, number>();
  const sent: string[] = [];
  const failures: string[] = [];
  const errors: string[] = [];
  const context = () => ({ slot: vm.slot() });
  const sync = () => vm.time(Math.floor(now() / 1000));
  let beforeSend = async () => {};
  let landMs = 0;
  const landing = new Set<ReturnType<typeof setTimeout>>();
  const landLater = (wire: string) => {
    const id = getSignatureFromTransaction(
      getTransactionDecoder().decode(Buffer.from(wire, 'base64')),
    );
    const timer = setTimeout(() => {
      landing.delete(timer);
      sync();
      vm.signer.sendTransaction(wire, vm.network).then(
        (landed) => sent.push(String(landed)),
        () => failures.push(wire),
      );
    }, landMs);
    landing.add(timer);
    return String(id);
  };
  const tokenParsed = (
    owner: string,
    data: string,
  ): Record<string, unknown> | undefined => {
    const bytes = Buffer.from(data, 'base64');
    if (owner !== TOKEN_PROGRAM_ADDRESS || bytes.length !== getTokenSize())
      return undefined;
    const token = getTokenDecoder().decode(bytes);
    return {
      program: 'spl-token',
      parsed: {
        type: 'account',
        info: {
          mint: String(token.mint),
          owner: String(token.owner),
          state: 'initialized',
          isNative: false,
          tokenAmount: {
            amount: String(token.amount),
            decimals: 6,
            uiAmount: Number(token.amount) / 1_000_000,
            uiAmountString: String(Number(token.amount) / 1_000_000),
          },
        },
      },
      space: getTokenSize(),
    };
  };
  const account = async (id: string, encoding: unknown) => {
    const found = await vm.accountInfo(address(id), vm.network);
    if (!found) return null;
    const parsed =
      encoding === 'jsonParsed'
        ? tokenParsed(String(found.owner), found.data[0])
        : undefined;
    return {
      ...found,
      data: parsed ?? found.data,
      owner: String(found.owner),
      rentEpoch: 0,
    };
  };
  const methods: Record<
    string,
    (params: JsonRpcParams) => Promise<unknown> | unknown
  > = {
    getGenesisHash: () => MAINNET_GENESIS,
    getHealth: () => 'ok',
    getVersion: () => ({ 'solana-core': '2.2.0', 'feature-set': 0 }),
    getSlot: () => vm.slot(),
    getBlockHeight: () => vm.height(),
    getBlockTime: () => vm.blockTime(),
    minimumLedgerSlot: () => vm.history.oldestSlot,
    getFirstAvailableBlock: () => vm.history.oldestSlot,
    getEpochInfo: () => ({
      absoluteSlot: vm.slot(),
      blockHeight: vm.height(),
      epoch: 0,
      slotIndex: 0,
      slotsInEpoch: 432000,
      transactionCount: sent.length,
    }),
    getLatestBlockhash: () => ({
      context: context(),
      value: {
        blockhash: vm.hints().recentBlockhash,
        lastValidBlockHeight: Number(vm.hints().lastValidBlockHeight),
      },
    }),
    isBlockhashValid: (params) => ({
      context: context(),
      value: vm.blockhashValid(text(params[0])),
    }),
    getFeeForMessage: () => ({ context: context(), value: SIGNATURE_FEE }),
    getMinimumBalanceForRentExemption: (params) =>
      (Number(params[0]) + RENT_BYTES_OVERHEAD) *
      RENT_LAMPORTS_PER_BYTE_YEAR *
      RENT_EXEMPTION_YEARS,
    getBalance: async (params) => ({
      context: context(),
      value:
        (await vm.accountInfo(address(text(params[0])), vm.network))
          ?.lamports ?? 0,
    }),
    getAccountInfo: async (params) => ({
      context: context(),
      value: await account(text(params[0]), option(params, 1).get('encoding')),
    }),
    getProgramAccounts: () => [],
    getMultipleAccounts: async (params) => {
      assert.ok(Array.isArray(params[0]));
      const encoding = option(params, 1).get('encoding');
      const ids: unknown[] = params[0];
      return {
        context: context(),
        value: await Promise.all(ids.map((id) => account(text(id), encoding))),
      };
    },
    getSignatureStatuses: (params) => {
      assert.ok(Array.isArray(params[0]));
      const ids: unknown[] = params[0];
      return {
        context: context(),
        value: ids.map((id) => {
          const status = vm.history.status(signature(text(id)));
          return status
            ? {
                slot: status.slot,
                confirmations: null,
                err: status.err,
                status: status.err ? { Err: status.err } : { Ok: null },
                confirmationStatus: 'finalized',
              }
            : null;
        }),
      };
    },
    getSignaturesForAddress: (params) => {
      const config = option(params, 1);
      const before = config.get('before');
      const limit = config.get('limit');
      return vm.history
        .signatures(
          text(params[0]),
          typeof before === 'string' ? before : undefined,
          typeof limit === 'number' ? limit : 1000,
        )
        .map((entry) => ({
          signature: entry.signature,
          slot: vm.history.status(entry.signature)?.slot ?? vm.slot(),
          err: entry.err,
          memo: null,
          blockTime: vm.blockTime(),
          confirmationStatus: 'finalized',
        }));
    },
    getTransaction: (params) => {
      const id: Signature = signature(text(params[0]));
      const found = vm.history.transaction(id);
      const status = vm.history.status(id);
      if (!found || !status) return null;
      const base = {
        slot: status.slot,
        blockTime: vm.blockTime(),
        version: 0,
        meta: {
          ...found.meta,
          fee: SIGNATURE_FEE,
          preBalances: [],
          postBalances: [],
          innerInstructions: [],
          logMessages: [],
          rewards: [],
          loadedAddresses: { readonly: [], writable: [] },
        },
      };
      if (option(params, 1).get('encoding') === 'base64')
        return {
          ...base,
          transaction: [vm.history.encodedTransaction(id), 'base64'],
        };
      return { ...base, transaction: found.transaction };
    },
    simulateTransaction: async (params) => {
      sync();
      const config = option(params, 1);
      try {
        await vm.signer.simulateTransaction(text(params[0]), vm.network, {
          sigVerify: config.get('sigVerify') === true,
          replaceRecentBlockhash: config.get('replaceRecentBlockhash') === true,
        });
        return {
          context: context(),
          value: {
            err: null,
            logs: [],
            accounts: null,
            unitsConsumed: 0,
            returnData: null,
            innerInstructions: [],
          },
        };
      } catch (error) {
        errors.push(
          'simulateTransaction: ' +
            (error instanceof Error ? error.message : 'failed'),
        );
        return {
          context: context(),
          value: {
            err: { InstructionError: [0, { Custom: vm.failureCode() ?? 0 }] },
            logs: [error instanceof Error ? error.message : 'failed'],
            accounts: null,
            unitsConsumed: 0,
            returnData: null,
          },
        };
      }
    },
    sendTransaction: async (params) => {
      await beforeSend();
      sync();
      const wire = text(params[0]);
      if (landMs > 0) return landLater(wire);
      try {
        const id = await vm.signer.sendTransaction(wire, vm.network);
        sent.push(String(id));
        return String(id);
      } catch {
        failures.push(wire);
        throw new RpcFailure(-32002, 'Transaction simulation failed');
      }
    },
  };
  const handle = async (value: unknown) => {
    let id: unknown = null;
    try {
      const request = parseRequest(value);
      id = request.id;
      calls.set(request.method, (calls.get(request.method) ?? 0) + 1);
      const method = methods[request.method];
      if (!method) throw new RpcFailure(-32601, 'Method not found');
      return { jsonrpc: '2.0', id, result: await method(request.params) };
    } catch (error) {
      errors.push(
        (error instanceof Error ? error.message : 'failed').slice(0, 300),
      );
      return {
        jsonrpc: '2.0',
        id,
        error:
          error instanceof RpcFailure
            ? { code: error.code, message: error.message }
            : { code: -32603, message: 'Internal error' },
      };
    }
  };
  const server = createServer((incoming, outgoing) => {
    void (async () => {
      let size = 0;
      const parts: Buffer[] = [];
      for await (const part of incoming) {
        assert.ok(Buffer.isBuffer(part));
        size += part.length;
        if (size > MAX_BODY_BYTES) throw new Error('RPC body too large');
        parts.push(part);
      }
      const body: unknown = JSON.parse(Buffer.concat(parts).toString('utf8'));
      const reply = Array.isArray(body)
        ? await Promise.all(body.map(handle))
        : await handle(body);
      outgoing.writeHead(200, { 'content-type': 'application/json' });
      outgoing.end(json(reply));
    })().catch(() => {
      if (!outgoing.headersSent) outgoing.writeHead(400);
      outgoing.end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, LOCALHOST, resolve);
  });
  const location = server.address();
  assert.ok(location && typeof location !== 'string');
  return {
    url: `http://${LOCALHOST}:${location.port}`,
    vm,
    calls: () => new Map(calls),
    sent: () => [...sent],
    failures: () => [...failures],
    errors: () => [...errors],
    async fund(owner: string, solLamports: bigint, tokens: bigint) {
      await vm.send([
        getTransferSolInstruction({
          source: vm.feePayer,
          destination: address(owner),
          amount: lamports(solLamports),
        }),
      ]);
      if (tokens === 0n) return;
      await vm.send([
        await getCreateAssociatedTokenIdempotentInstructionAsync({
          payer: vm.feePayer,
          owner: address(owner),
          mint: vm.mint.address,
        }),
        getMintToInstruction({
          mint: vm.mint.address,
          token: await uptoTokenAccount(
            owner,
            vm.mint.address,
            TOKEN_PROGRAM_ADDRESS,
          ),
          mintAuthority: vm.feePayer,
          amount: tokens,
        }),
      ]);
    },
    balance: (owner: string) => vm.balance(owner),
    sync,
    beforeSend: (hook: () => Promise<void>) => (beforeSend = hook),
    landAfter: (ms: number) => (landMs = ms),
    close: async () => {
      for (const timer of landing) clearTimeout(timer);
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
export type CliE2eChain = Awaited<ReturnType<typeof cliE2eChain>>;
