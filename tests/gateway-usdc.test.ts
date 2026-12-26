import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test, type TestContext } from 'node:test';

import {
  findAssociatedTokenPda,
  TOKEN_PROGRAM_ADDRESS,
} from '@solana-program/token';
import { address, getBase58Decoder, isAddress } from '@solana/kit';

import { MAINNET_GENESIS, MAINNET_USDC } from '@gyblos/config/network';
import { record } from '@gyblos/gateway/contract';

import { asMap, setupConsole } from './support/gateway';
import {
  checkPath,
  creditsPath,
  order,
  topupPath,
} from './support/gateway-credits';

const randomKey = (size = 32) => getBase58Decoder().decode(randomBytes(size));
function instruction(amount: bigint, decimals = 6) {
  const data = Buffer.alloc(10);
  data[0] = 12;
  data.writeBigUInt64LE(amount, 1);
  data[9] = decimals;
  return getBase58Decoder().decode(data);
}
async function nativeFixture(t: TestContext) {
  const recipient = address(randomKey());
  const [ata] = await findAssociatedTokenPda({
    owner: recipient,
    mint: address(MAINNET_USDC),
    tokenProgram: TOKEN_PROGRAM_ADDRESS,
  });
  const signature = randomKey(64);
  const transfer = {
    programIdIndex: 4,
    accounts: [1, 3, 2, 0, 5],
    data: instruction(5_010_000n),
  };
  const keys = [
    randomKey(),
    randomKey(),
    ata,
    MAINNET_USDC,
    TOKEN_PROGRAM_ADDRESS,
    '',
  ];
  const header = {
    numRequiredSignatures: 1,
    numReadonlySignedAccounts: 0,
    numReadonlyUnsignedAccounts: 3,
  };
  const tokenBalance = (amount: string) => ({
    accountIndex: 2,
    mint: String(MAINNET_USDC),
    owner: String(recipient),
    programId: TOKEN_PROGRAM_ADDRESS,
    uiTokenAmount: { decimals: 6, amount },
  });
  const tx = {
    slot: 1234,
    blockTime: Math.floor(Date.now() / 1000),
    transaction: {
      signatures: [signature],
      message: { accountKeys: keys, header, instructions: [transfer] },
    },
    meta: {
      err: null as unknown,
      preTokenBalances: [tokenBalance('100')],
      postTokenBalances: [tokenBalance('5010100')],
    },
  };
  const state = {
    genesis: String(MAINNET_GENESIS),
    status: 'finalized',
    signature,
    tx,
  };
  const called: string[] = [];
  const url = 'https://rpc.example.test/opaque';
  const f = await setupConsole({
    upstream: async (req) => {
      assert.equal(req.url, url);
      assert.equal(req.method, 'POST');
      const data: unknown = await req.json();
      assert.ok(
        record(data) &&
          Array.isArray(data.params) &&
          typeof data.method === 'string',
      );
      called.push(data.method);
      const [target, options]: unknown[] = data.params;
      const result = (value: unknown) =>
        Response.json({ jsonrpc: '2.0', id: data.id, result: value });
      if (data.method === 'getGenesisHash') return result(state.genesis);
      assert.ok(record(options));
      assert.equal(options.commitment, 'finalized');
      if (data.method === 'getSignaturesForAddress') {
        assert.equal(target, keys[5]);
        return result([
          {
            signature: state.signature,
            slot: tx.slot,
            err: null,
            confirmationStatus: state.status,
          },
        ]);
      }
      assert.equal(data.method, 'getTransaction');
      assert.equal(target, signature);
      assert.equal(options.encoding, 'json');
      return result(state.tx);
    },
  });
  t.after(() => f.db.raw.close());
  Object.assign(f.env, {
    CREDITS_ENABLED: '1',
    SOLANA_RPC_URL: url,
    USDC_RECIPIENT: recipient,
  });
  const cookie = await f.session();
  const make = async () => {
    const body = { ...order(501), method: 'usdc' };
    const made = await f.request(topupPath, body, cookie);
    assert.equal(made.status, 200);
    const data = await asMap(made);
    assert.equal(typeof data.solanaUrl, 'string');
    const link = new URL(String(data.solanaUrl));
    assert.equal(link.protocol, 'solana:');
    assert.equal(link.pathname, recipient);
    assert.equal(link.searchParams.get('amount'), '5.01');
    assert.equal(link.searchParams.get('spl-token'), MAINNET_USDC);
    const reference = link.searchParams.get('reference');
    assert.ok(reference && isAddress(reference));
    keys[5] = reference;
    return body.id;
  };
  const check = async (id: string) =>
    asMap(await f.request(checkPath, { id }, cookie));
  const credits = async () =>
    asMap(await f.request(creditsPath, undefined, cookie));
  return { f, state, keys, header, transfer, tx, make, check, credits, called };
}

void test('native USDC is credited only from an independently finalized, referenced mainnet transfer', async (t) => {
  const { make, check, credits, called, keys } = await nativeFixture(t);
  const id = await make();
  const reference = keys[5];
  assert.deepEqual(called, []);
  assert.equal((await credits()).availableMicros, 0);
  const checks = await Promise.all([check(id), check(id)]);
  assert.ok(checks.every((value) => value.credited === true));
  assert.ok(
    called.includes('getGenesisHash') && called.includes('getTransaction'),
  );
  const other = await make();
  assert.notEqual(keys[5], reference);
  assert.notEqual((await check(other)).credited, true);
  assert.equal((await credits()).availableMicros, 5_010_000);
});

void test('USDC ignores incorrect networks, pending or failed transfers and unrelated token movements', async (t) => {
  const { make, check, credits, keys, state, header, transfer, tx } =
    await nativeFixture(t);
  const id = await make();
  const invalid = async <T extends object>(target: T, change: Partial<T>) => {
    const before = { ...target };
    Object.assign(target, change);
    await check(id);
    assert.equal((await credits()).availableMicros, 0);
    Object.assign(target, before);
  };
  await invalid(state, { genesis: randomKey() });
  await invalid(state, { status: 'confirmed' });
  await invalid(tx.meta, { err: { code: 1 } });
  await invalid(tx.transaction, { signatures: [randomKey(64)] });
  await invalid(transfer, { data: instruction(5_010_000n, 9) });
  await invalid(transfer, { data: instruction(5_010_001n) });
  await invalid(transfer, { accounts: [1, 3, 2, 0] });
  await invalid(transfer, { programIdIndex: 3 });
  await invalid(header, { numReadonlyUnsignedAccounts: 0 });
  await invalid(tx, { blockTime: 1 });
  const post = tx.meta.postTokenBalances[0];
  assert.ok(post);
  await invalid(post, { owner: randomKey() });
  await invalid(post, { mint: randomKey() });
  await invalid(post.uiTokenAmount, { amount: '5010101' });
  const destination = keys[2];
  assert.ok(destination);
  keys[2] = randomKey();
  await check(id);
  assert.equal((await credits()).availableMicros, 0);
  keys[2] = destination;
  assert.equal((await check(id)).credited, true);
});
