import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import test from 'node:test';

import { MAINNET_GENESIS, MAINNET_RPC_URL } from '@gyblos/config/network';
import { controlObject } from '@gyblos/protocol/control-validation';

import { runAudit } from '../tooling/analytics-reconciliation/command';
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
  const { events } = chain(p.pin, Number(channel.voucher.maxClaimableAmount));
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
      if (method === 'getTransaction')
        return events.find((row) => row.signature === params[0])?.tx;
      assert.fail('unexpected method');
    }
    return Response.json({ jsonrpc: '2.0', id, result: value() });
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
  assert.equal(seen.filter((name) => name === 'getTransaction').length, 3);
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
