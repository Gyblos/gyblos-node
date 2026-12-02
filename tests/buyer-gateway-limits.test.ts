import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';

import {startBuyerGateway} from '@gyblos/buyer/gateway-startup';

import {syntheticBuyer} from './support/buyer-gateway-upstream';

void test('unverified keys share an address bucket and verified keys keep their own rate', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'gateway-limits-'));
  const upstream = await syntheticBuyer();
  const gateway = await startBuyerGateway({environment:{GYBLOS_HOME:directory}, port:0, upstreamPort:upstream.port});
  t.after(async () => {gateway.force(); await gateway.close(); await upstream.close(); await rm(directory,{recursive:true, force:true});});
  const key = 'gyb_' + 'A'.repeat(43);
  const call = async (token:string) => {
    const res = await fetch(gateway.url + '/v1/models', {headers:{'x-api-key':token}});
    await res.arrayBuffer();
    return res.status;
  };
  assert.equal(await call(key), 200);
  upstream.setHandler((req, res) => { res.writeHead(req.headers.authorization === 'Bearer ' + key ? 200 : 401).end(); });
  const other = 'gyb_' + 'B'.repeat(43);
  for(let i=0;i<9;i++) assert.equal(await call(other),401);
  assert.equal(await call(other),429);
  assert.equal(await call(key),200);
  assert.equal(upstream.forwarded().length,11);
});
