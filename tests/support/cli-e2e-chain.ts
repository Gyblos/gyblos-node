import assert from 'node:assert/strict';

import { getTransferSolInstruction } from '@solana-program/system';
import {
  getCreateAssociatedTokenIdempotentInstructionAsync,
  getMintToInstruction,
  getTokenDecoder,
  getTokenSize,
  TOKEN_PROGRAM_ADDRESS,
} from '@solana-program/token';
import { address, lamports, signature, type Signature } from '@solana/kit';
import { SOLANA_MAINNET_CAIP2 } from '@x402/svm';
import { uptoTokenAccount } from 'x402-upto-metered';

import { MAINNET_GENESIS, MAINNET_GYBLOS_TREASURY } from '@gyblos/config';

import { cliE2eFinality } from './cli-e2e-finality';
import { cliE2eLanding } from './cli-e2e-landing';
import { cliE2eMatches, cliE2eSlice } from './cli-e2e-program-accounts';
import {
  cliE2eRpcServer,
  option,
  RpcFailure,
  text,
  type CliE2eRpcMethods,
} from './cli-e2e-rpc-server';
import { nativeVm } from './paid-native-vm';

const RENT_BYTES_OVERHEAD = 128;
const RENT_LAMPORTS_PER_BYTE_YEAR = 3480;
const RENT_EXEMPTION_YEARS = 2;
const SIGNATURE_FEE = 5000;

export async function cliE2eChain(now = Date.now) {
  const vm = await nativeVm(
    () => Math.floor(now() / 1000) * 1000,
    SOLANA_MAINNET_CAIP2,
    { treasury: MAINNET_GYBLOS_TREASURY, usdc: true },
  );
  const errors: string[] = [];
  let searchable = false;
  const context = (commitment?: unknown) => ({
    slot: finality.slot(commitment),
  });
  const sync = () => vm.time(Math.floor(now() / 1000));
  let beforeSend = async () => {};
  const finality = cliE2eFinality(vm);
  const landing = cliE2eLanding((wire) => {
    sync();
    return finality.land(wire, async () =>
      String(await vm.signer.sendTransaction(wire, vm.network)),
    );
  });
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
  const account = async (
    id: string,
    encoding: unknown,
    commitment: unknown,
  ) => {
    const found = await finality.account(id, commitment);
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
  const search = async (program: string, config: Map<string, unknown>) => {
    const filters = config.get('filters');
    assert.ok(Array.isArray(filters));
    const rows = [];
    for (const pubkey of landing.touched()) {
      const found = await finality.account(pubkey, config.get('commitment'));
      if (!found || String(found.owner) !== program) continue;
      const data = Buffer.from(found.data[0], 'base64');
      if (!filters.every((filter) => cliE2eMatches(data, filter))) continue;
      const slice = cliE2eSlice(data, config.get('dataSlice'));
      rows.push({
        pubkey,
        account: {
          ...found,
          owner: program,
          data: [slice.toString('base64'), 'base64'],
          rentEpoch: 0,
        },
      });
    }
    return rows;
  };
  const methods: CliE2eRpcMethods = {
    getGenesisHash: () => MAINNET_GENESIS,
    getHealth: () => 'ok',
    getVersion: () => ({ 'solana-core': '2.2.0', 'feature-set': 0 }),
    getSlot: (params) => finality.slot(option(params, 0).get('commitment')),
    getBlockHeight: () => vm.height(),
    getBlockTime: () => vm.blockTime(),
    minimumLedgerSlot: () => vm.history.oldestSlot,
    getFirstAvailableBlock: () => vm.history.oldestSlot,
    getEpochInfo: (params) => ({
      absoluteSlot: finality.slot(option(params, 0).get('commitment')),
      blockHeight: vm.height(),
      epoch: 0,
      slotIndex: 0,
      slotsInEpoch: 432000,
      transactionCount: landing.sent().length,
    }),
    getLatestBlockhash: (params) => ({
      context: context(option(params, 0).get('commitment')),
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
    getBalance: async (params) => {
      const commitment = option(params, 1).get('commitment');
      return {
        context: context(commitment),
        value:
          (await finality.account(text(params[0]), commitment))?.lamports ?? 0,
      };
    },
    getAccountInfo: async (params) => {
      const config = option(params, 1);
      const commitment = config.get('commitment');
      return {
        context: context(commitment),
        value: await account(
          text(params[0]),
          config.get('encoding'),
          commitment,
        ),
      };
    },
    getProgramAccounts: async (params) =>
      searchable ? search(text(params[0]), option(params, 1)) : [],
    getMultipleAccounts: async (params) => {
      assert.ok(Array.isArray(params[0]));
      const encoding = option(params, 1).get('encoding');
      const commitment = option(params, 1).get('commitment');
      const ids: unknown[] = params[0];
      return {
        context: context(commitment),
        value: await Promise.all(
          ids.map((id) => account(text(id), encoding, commitment)),
        ),
      };
    },
    getSignatureStatuses: (params) => {
      assert.ok(Array.isArray(params[0]));
      const ids: unknown[] = params[0];
      return {
        context: { slot: vm.slot() },
        value: ids.map((id) => {
          const status = vm.history.status(signature(text(id)));
          return status
            ? {
                slot: status.slot,
                confirmations: finality.final(text(id)) ? null : 1,
                err: status.err,
                status: status.err ? { Err: status.err } : { Ok: null },
                confirmationStatus: finality.final(text(id))
                  ? 'finalized'
                  : 'confirmed',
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
        .filter((entry) =>
          finality.visible(entry.signature, config.get('commitment')),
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
      const commitment = option(params, 1).get('commitment');
      if (
        !finality.visible(id, commitment) ||
        !finality.readable(id, commitment)
      )
        return null;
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
      const wire = text(params[0]);
      const preflight = option(params, 1).get('skipPreflight') !== true;
      const again = preflight ? undefined : landing.landed(wire);
      if (again) return again;
      try {
        if (landing.delayed() && preflight)
          await vm.signer.simulateTransaction(wire, vm.network, {
            sigVerify: true,
          });
        return await landing.send(wire);
      } catch {
        throw new RpcFailure(-32002, 'Transaction simulation failed');
      }
    },
  };
  const rpc = cliE2eRpcServer(methods, errors);
  const { server, url } = await rpc.listen();
  return {
    url,
    vm,
    calls: rpc.calls,
    log: rpc.log,
    sent: landing.sent,
    failures: landing.failures,
    landings: landing.landings,
    traveling: landing.traveling,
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
    searchable: () => (searchable = true),
    beforeSend: (hook: () => Promise<void>) => (beforeSend = hook),
    landAfter: landing.after,
    finalAfter: finality.after,
    readAfter: finality.readAfter,
    final: finality.final,
    sending: landing.sending,
    replyAfter: rpc.replyAfter,
    close: async () => {
      landing.clear();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
export type CliE2eChain = Awaited<ReturnType<typeof cliE2eChain>>;
