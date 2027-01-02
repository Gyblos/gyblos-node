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
import worker from '@gyblos/gateway/worker';

import { asMap, setupConsole } from './support/gateway';
import {
  checkPath,
  creditsPath,
  order,
  topupPath,
  walletTransfer,
} from './support/gateway-credits';
import { proveCheckout } from './support/gateway-merchant-checkout';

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
    limited: false,
  };
  const called: string[] = [];
  const url = 'https://rpc.example.test/opaque';
  const upstream = async (req: Request) => {
    assert.equal(req.url, url);
    assert.equal(req.method, 'POST');
    const data: unknown = await req.json();
    assert.ok(
      record(data) &&
        Array.isArray(data.params) &&
        typeof data.method === 'string',
    );
    called.push(data.method);
    if (state.limited)
      return new Response('private-error-canary', { status: 429 });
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
  };
  const f = await setupConsole({ upstream });
  t.after(() => f.db.raw.close());
  Object.assign(f.env, {
    CREDITS_ENABLED: '1',
    TOPUPS_ENABLED: '1',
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
  return {
    f,
    state,
    keys,
    header,
    transfer,
    tx,
    make,
    check,
    credits,
    called,
    cookie,
    upstream,
  };
}

void test('native USDC is credited only from an independently finalized, referenced mainnet transfer', async (t) => {
  const { make, check, credits, called, keys } = await nativeFixture(t);
  const id = await make();
  const reference = keys[5];
  assert.equal(called.length, 0);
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

void test('native top-up, HTTPS inference, lost acknowledgement, scheduled receipt recovery and seller close share a single accounting trail', async (t) => {
  const { f, cookie, make, check, credits } = await nativeFixture(t);
  const id = await make();
  assert.equal((await check(id)).credited, true);
  assert.equal((await credits()).availableMicros, 5_010_000);
  await proveCheckout(t, f, cookie, credits);
  assert.equal((await check(id)).credited, true);
  assert.equal((await credits()).availableMicros, 5_009_917);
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

void test('USDC receipts require a plausible timestamp, valid indices, signatures and a writable destination', async (t) => {
  const checks = [];
  for (const variant of ['index', 'signer', 'readonly', 'timestamp']) {
    const { make, check, tx, transfer, header } = await nativeFixture(t);
    const id = await make();
    if (variant === 'index') transfer.accounts = [1, 3, 2, 30, 5];
    if (variant === 'signer') header.numRequiredSignatures = 0;
    if (variant === 'readonly') header.numReadonlyUnsignedAccounts = 4;
    if (variant === 'timestamp') tx.blockTime += 3600;
    checks.push((await check(id)).credited);
  }
  assert.deepEqual(checks, [false, false, false, false]);
});

void test('a native payment can be recovered after the first day even when no session is open', async (t) => {
  const { f, make, credits, called, upstream } = await nativeFixture(t);
  const id = await make();
  const old = Date.now() - 2 * 86_400_000;
  f.db.raw
    .prepare('UPDATE credit_orders SET created=?, checked=? WHERE id=?')
    .run(old, old, id);
  t.mock.method(globalThis, 'fetch', upstream);
  const bindings = {
    ...f.env,
    HOSTS: { getByName: () => assert.fail('unexpected buyer') },
    ASSETS: { fetch: () => assert.fail('unexpected asset') },
    LOGIN_LIMITER: { limit: () => assert.fail('unexpected login') },
  };
  await Promise.all([
    worker.scheduled({}, bindings),
    worker.scheduled({}, bindings),
  ]);
  assert.equal((await credits()).availableMicros, 5_010_000);
  await worker.scheduled({}, bindings);
  assert.equal(called.filter((x) => x === 'getTransaction').length, 1);
});

void test('many unpaid orders of one account never delay the automatic check of another', async (t) => {
  const { f, make, upstream } = await nativeFixture(t);
  await make();
  const copy = f.db.raw.prepare(
    "INSERT INTO credit_orders(id,owner,method,cents,created,reference) SELECT ?,coalesce(?,owner),method,cents,created+?,? FROM credit_orders WHERE id NOT LIKE 'copy-%'",
  );
  for (let n = 1; n <= 8; n++) copy.run('copy-' + n, null, n, randomKey());
  await f.session('guest');
  const guest = f.db.raw.prepare(
    'SELECT id FROM user WHERE id NOT IN (SELECT owner FROM credit_orders)',
  );
  copy.run('copy-other', String(guest.get()?.id), 9, randomKey());
  t.mock.method(globalThis, 'fetch', upstream);
  await worker.scheduled(
    {},
    {
      ...f.env,
      HOSTS: { getByName: () => assert.fail('unexpected buyer') },
      ASSETS: { fetch: () => assert.fail('unexpected asset') },
      LOGIN_LIMITER: { limit: () => assert.fail('unexpected login') },
    },
  );
  const checked = f.db.raw
    .prepare('SELECT id FROM credit_orders WHERE checked IS NOT NULL')
    .all();
  assert.equal(checked.length, 4);
  assert.ok(checked.some(({ id }) => id === 'copy-other'));
});

void test('rate-limited RPC checks allow a later retry without retaining or echoing failed request data', async (t) => {
  const { f, state, make, credits, cookie, check } = await nativeFixture(t);
  const id = await make();
  state.limited = true;
  const reply = await f.request(checkPath, { id }, cookie);
  assert.equal(reply.status, 429);
  assert.doesNotMatch(await reply.text(), /private-error-canary/);
  assert.equal((await credits()).availableMicros, 0);
  state.limited = false;
  assert.equal((await check(id)).credited, true);
  assert.equal((await credits()).availableMicros, 5_010_000);
});

void test('a payment reference survives a return visit but cannot cross accounts or reopen after credit', async (t) => {
  const { f, make, called, cookie, keys, check } = await nativeFixture(t);
  const id = await make();
  const guest = await f.session('guest');
  const body = { id, method: 'usdc', cents: 501, confirm: true };
  assert.equal((await f.request(checkPath, { id }, guest)).status, 404);
  assert.equal((await f.request(topupPath, body, guest)).status, 400);
  const same = await asMap(await f.request(topupPath, body, cookie));
  assert.equal(
    new URL(String(same.solanaUrl)).searchParams.get('reference'),
    keys[5],
  );
  assert.equal(called.length, 0);
  assert.equal((await check(id)).credited, true);
  assert.deepEqual(await asMap(await f.request(topupPath, body, cookie)), {
    id,
    credited: true,
  });
  const other = await asMap(await f.request(creditsPath, undefined, guest));
  assert.equal(other.availableMicros, 0);
  assert.deepEqual(other.orders, []);
});

void test('a pending native transfer is reconciled under a review hold without re-enabling new deposits', async (t) => {
  const { f, make, cookie, check, credits } = await nativeFixture(t);
  const id = await make();
  f.db.raw
    .prepare(
      'INSERT INTO credit_reviews (proof,owner,created) SELECT ?,owner,? FROM credit_orders WHERE id=?',
    )
    .run('simulated-review', Date.now(), id);
  const body = { ...order(501), method: 'usdc' };
  assert.equal((await f.request(topupPath, body, cookie)).status, 403);
  assert.equal(
    (await f.request(topupPath, { ...body, id }, cookie)).status,
    403,
  );
  assert.equal((await check(id)).credited, true);
  const account = await credits();
  assert.equal(account.frozen, true);
  assert.equal(account.availableMicros, 5_010_000);
  assert.equal((await f.request(topupPath, body, cookie)).status, 403);
});

void test('Solana Pay accepts standard SPL transfer and TransferChecked compiled by the actual SDK', async (t) => {
  for (const checked of [false, true]) {
    const { make, keys, tx, check, credits } = await nativeFixture(t);
    const id = await make();
    const to = keys[2];
    const reference = keys[5];
    assert.ok(to && reference);
    const message = walletTransfer(to, reference, checked);
    tx.transaction.message = message;
    for (const balance of [
      ...tx.meta.preTokenBalances,
      ...tx.meta.postTokenBalances,
    ]) {
      balance.accountIndex = message.accountKeys.indexOf(to);
    }
    if (checked) {
      tx.meta.preTokenBalances = [];
      const created = tx.meta.postTokenBalances[0];
      assert.ok(created);
      created.uiTokenAmount.amount = '5010000';
      const index = message.accountKeys.indexOf(reference);
      const transfer = message.instructions[0];
      assert.ok(transfer);
      message.accountKeys.splice(index, 1);
      message.header.numReadonlyUnsignedAccounts -= 1;
      const shift = (key: number) =>
        key === index
          ? message.accountKeys.length
          : key > index
            ? key - 1
            : key;
      transfer.accounts = transfer.accounts.map(shift);
      transfer.programIdIndex = shift(transfer.programIdIndex);
      Object.assign(tx.meta, {
        loadedAddresses: { readonly: [reference], writable: [] },
      });
    }
    assert.equal((await check(id)).credited, true);
    assert.equal((await credits()).availableMicros, 5_010_000);
  }
});
