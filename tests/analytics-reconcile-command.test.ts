import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import test from 'node:test';

import { uptoTokenAccount } from 'x402-upto-metered';

import {
  MAINNET_GENESIS,
  MAINNET_GYBLOS_TREASURY,
  MAINNET_RPC_URL,
  MAINNET_USDC,
} from '@gyblos/config/network';
import { TOKEN_PROGRAM_ADDRESS } from '@gyblos/config/solana-programs';
import { record } from '@gyblos/gateway/contract';
import {
  base58Decode,
  base58Encode,
} from '@gyblos/metrics-collector/chain/base58';
import { CHAIN_ACCOUNTS } from '@gyblos/metrics-collector/constants';
import {
  controlArray,
  controlInteger,
  controlObject,
} from '@gyblos/protocol/control-validation';

import { runAudit } from '../tooling/analytics-reconciliation/command';
import { BOUNDS } from '../tooling/analytics-reconciliation/constants';
import { reconcile } from '../tooling/analytics-reconciliation/verify';
import { chain, now, pilot, through } from './support/analytics-channel';

const input = (value: unknown) =>
  Readable.from([Buffer.from(JSON.stringify(value))]);
const offline = async (): Promise<Response> => assert.fail('unexpected RPC');
void test('the reconciliation command is offline by default, rejects unbounded input and keeps evidence off logs', async () => {
  const p = pilot();
  const bundle = { through, channels: [await p.direct()] };
  const result = await runAudit([], input(bundle), now, offline);
  assert.equal(result.code, 0);
  assert.match(result.output, /"settledAtomic":null/);
  for (const value of [
    p.pin.seller,
    p.pin.payer,
    bundle.channels[0]!.voucher.signature,
  ])
    assert.ok(!result.output.includes(value));
  for (const body of [
    input({ canary: 'private-canary' }),
    Readable.from(['private-canary']),
    Readable.from([Buffer.alloc(8 * 1024 * 1024), Buffer.of(0)]),
  ]) {
    const result = await runAudit([], body, now, offline);
    assert.equal(result.code, 1);
    assert.equal(result.output, 'Evidence rejected');
  }
  for (const options of [
    ['--statement'],
    ['--unknown'],
    ['--finalized', '--finalized'],
  ])
    assert.equal(
      (await runAudit(options, input(bundle), now, offline)).code,
      1,
    );
});

void test('finalized mode pins the network, performs read RPCs only and exports no individual lines in statement mode', async () => {
  const p = pilot();
  const channel = await p.merchant(10);
  const { events, rpc: history } = await chain(
    p.pin,
    Number(channel.voucher.maxClaimableAmount),
  );
  const seen: string[] = [];
  const rpc: typeof fetch = async (url, init) => {
    assert.equal(url, MAINNET_RPC_URL);
    assert.equal(init?.redirect, 'manual');
    const { method, id, params } = controlObject(
      JSON.parse(String(init?.body)),
      ['method', 'id', 'params', 'jsonrpc'],
    );
    assert.ok(typeof method === 'string' && Array.isArray(params));
    seen.push(method);
    function value() {
      if (method === 'getGenesisHash') return MAINNET_GENESIS;
      assert.match(JSON.stringify(params), /"commitment":"finalized"/);
      assert.ok(Array.isArray(params));
      if (method === 'getSignaturesForAddress')
        return events.map(({ listed }) => ({
          ...listed,
          err: null,
          blockTime: 1,
        }));
      if (method === 'getMultipleAccounts') return { value: [null] };
      if (method === 'getTransaction') {
        const config = params[1];
        assert.ok(
          typeof params[0] === 'string' &&
            config &&
            typeof config === 'object' &&
            'encoding' in config &&
            typeof config.encoding === 'string',
        );
        return history.transaction(params[0], config.encoding);
      }
      assert.fail('unexpected method');
    }
    return Response.json({ jsonrpc: '2.0', id, result: await value() });
  };
  const request = () => input({ through, channels: [channel] });
  const report = await runAudit(
    ['--finalized', '--statement'],
    request(),
    now,
    rpc,
  );
  assert.equal(report.code, 0, report.output);
  assert.match(report.output, /"distributed":true/);
  assert.doesNotMatch(
    report.output,
    /channels|ordinal|signature|seller|input|output/,
  );
  assert.equal(seen[0], 'getGenesisHash');
  assert.equal(seen.filter((name) => name === 'getTransaction').length, 4);
  const wrong = await runAudit(['--finalized'], request(), now, async () =>
    Response.json({ id: 1, jsonrpc: '2.0', result: 'wrong-network-canary' }),
  );
  assert.equal(wrong.code, 1);
  assert.equal(wrong.output, 'Finality unavailable');
  const small = await runAudit(
    ['--finalized', '--statement'],
    input({ through, channels: [await p.direct()] }),
    now,
    offline,
  );
  assert.equal(small.code, 1);
});

void test('the same finalized distribution names the payer, escrow and ordered recipient accounts in both encodings', async () => {
  const { pin } = pilot();
  const { events, rpc } = await chain(pin, 140, true, true, {
    closure: 'immediate',
  });
  const signature = events[0]!.signature;
  async function last(encoding: string) {
    const tx = await rpc.transaction(signature, encoding);
    assert.ok(
      record(tx) && record(tx.transaction) && record(tx.transaction.message),
    );
    const message = tx.transaction.message;
    const ix = controlArray(message.instructions, BOUNDS.instructions).at(-1);
    assert.ok(record(ix));
    return { keys: controlArray(message.accountKeys, BOUNDS.instructions), ix };
  }
  const parsed = await last('jsonParsed');
  const raw = await last('json');
  const accounts = controlArray(raw.ix.accounts, BOUNDS.instructions).map(
    (index) => raw.keys[controlInteger(index)],
  );
  const layout = CHAIN_ACCOUNTS.distribute;
  assert.equal(accounts.length, layout.fixed + 2);
  assert.deepEqual(accounts, parsed.ix.accounts);
  assert.equal(raw.ix.data, parsed.ix.data);
  assert.equal(
    raw.keys[controlInteger(raw.ix.programIdIndex)],
    parsed.ix.programId,
  );
  assert.equal(accounts[layout.channel], pin.channel);
  assert.equal(accounts[layout.payer], pin.payer);
  assert.equal(accounts[layout.mint], MAINNET_USDC);
  const account = (owner: string) =>
    uptoTokenAccount(owner, MAINNET_USDC, TOKEN_PROGRAM_ADDRESS);
  assert.ok(accounts.includes(await account(pin.channel)));
  assert.deepEqual(accounts.slice(layout.fixed), [
    await account(pin.payTo),
    await account(MAINNET_GYBLOS_TREASURY),
  ]);
});

void test('two encodings of the finalized distribution must identify the same instruction and a complete escrow release', async () => {
  const p = pilot();
  const batch = { through, channels: [await p.direct()] };
  const { rpc } = await chain(p.pin);
  for (const defect of ['slot', 'closure', 'payload']) {
    let changed = false;
    await assert.rejects(
      reconcile(batch, now, {
        ...rpc,
        async transaction(id, encoding) {
          const data = await rpc.transaction(id, encoding);
          if (encoding !== 'json') return data;
          assert.ok(
            record(data) &&
              record(data.meta) &&
              record(data.transaction) &&
              record(data.transaction.message),
          );
          if (defect === 'slot') data.slot = 1;
          if (defect === 'closure') {
            const groups = data.meta.innerInstructions;
            assert.ok(
              Array.isArray(groups) &&
                record(groups[0]) &&
                Array.isArray(groups[0].instructions),
            );
            groups[0].instructions.pop();
          }
          if (defect === 'payload') {
            const instructions = data.transaction.message.instructions;
            assert.ok(Array.isArray(instructions));
            const last: unknown = instructions.at(-1);
            assert.ok(record(last) && typeof last.data === 'string');
            last.data = base58Encode(
              Uint8Array.from([...base58Decode(last.data), 0]),
            );
          }
          changed = true;
          return data;
        },
      }),
      /Finality unavailable/,
    );
    assert.equal(changed, true, defect);
  }
});
