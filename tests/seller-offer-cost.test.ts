import assert from 'node:assert/strict';
import test from 'node:test';

import { parseNodeConfig } from '@gyblos/node/node-config';
import { listedPrices } from '@gyblos/node/seller-offer';
import { sellerSettings } from '@gyblos/node/seller-settings';

import { BASE, offer } from './support/node-config-fixtures';

const full =
  'price = { input_per_mtok = "1", cached_input_per_mtok = "0", output_per_mtok = "5", currency = "USDC" }';
const ordinary =
  'price = { input_per_mtok = "1", output_per_mtok = "5", currency = "USDC" }';
const free = 'free = { daily_token_cap = 100, per_buyer_cap = 50 }';
const rates = 'input_per_mtok = "2.0"\noutput_per_mtok = "3.00"';

function file(cost: string, pricing = full, engine?: string) {
  return (
    BASE +
    offer({
      model: 'qwen3:0.6b',
      pricing,
      ...(engine && { engine }),
      extra: '[offers.cost]\n' + cost,
    })
  );
}

function configured(cost: string, pricing = full) {
  const result = parseNodeConfig(file(cost, pricing));
  assert.ok(result.ok);
  const settings = sellerSettings(result.config, {}, { paidSelling: true });
  const first = settings.offers[0];
  assert.ok(first);
  assert.deepEqual(first.cost, result.config.offers[0]?.cost);
  return first;
}

function paid(cost: string, pricing = full) {
  const { offer } = configured(cost, pricing);
  assert.equal(offer.kind, 'paid');
  return offer;
}

void test('private per-model costs default missing read and write rates to input without changing prices', () => {
  for (const kind of [full, free]) {
    const row = configured(rates, kind);
    assert.deepEqual(row.cost, {
      inputPerMtok: '2',
      outputPerMtok: '3',
      cachedInputPerMtok: '2',
      cacheWritePerMtok: '2',
    });
    assert.equal('cost' in row.offer, false);
    assert.equal('cost' in row.engine, false);
    assert.equal('cost' in row.engine.engine, false);
    if (row.offer.kind === 'paid')
      assert.deepEqual(row.offer.prices, {
        inputAtomicPerMtok: '1000000',
        cachedInputAtomicPerMtok: '0',
        outputAtomicPerMtok: '5000000',
      });
    else assert.equal(kind, free);
  }
});

void test('the seller target raises net floors to cover writes and reads, preserves higher rates, then applies the existing fee', () => {
  const item = paid(
    rates +
      '\ncached_input_per_mtok = "0.4"\ncache_write_per_mtok = "2.5"\ntarget_margin_bps = 2000',
  );
  assert.deepEqual(item.prices, {
    inputAtomicPerMtok: '3125000',
    cachedInputAtomicPerMtok: '500000',
    outputAtomicPerMtok: '5000000',
  });
  assert.deepEqual(listedPrices(item), {
    inputAtomicPerMtok: '3250000',
    cachedInputAtomicPerMtok: '520000',
    outputAtomicPerMtok: '5200000',
  });
});

void test('zero target protects the seller at cost and a missing read price stays absent', () => {
  const cost = rates + '\ncached_input_per_mtok = "4"\ntarget_margin_bps = 0';
  assert.deepEqual(paid(cost, ordinary).prices, {
    inputAtomicPerMtok: '4000000',
    outputAtomicPerMtok: '5000000',
  });
  assert.deepEqual(paid(cost).prices, {
    inputAtomicPerMtok: '4000000',
    cachedInputAtomicPerMtok: '4000000',
    outputAtomicPerMtok: '5000000',
  });
});

void test('target margin rounds up once per sell rate and allows zero costs', () => {
  assert.deepEqual(
    paid(
      'input_per_mtok = "1"\noutput_per_mtok = "5"\ncached_input_per_mtok = "0"\ntarget_margin_bps = 1',
    ).prices,
    {
      inputAtomicPerMtok: '1000101',
      outputAtomicPerMtok: '5000501',
      cachedInputAtomicPerMtok: '0',
    },
  );
  assert.deepEqual(
    paid(
      'input_per_mtok = "0.000001"\noutput_per_mtok = "0"\ntarget_margin_bps = 9999',
    ).prices,
    {
      inputAtomicPerMtok: '1000000',
      outputAtomicPerMtok: '5000000',
      cachedInputAtomicPerMtok: '10000',
    },
  );
});

function invalid(source: string, field: string) {
  const result = parseNodeConfig(source);
  assert.ok(!result.ok);
  assert.ok(
    result.issues.some(({ path }) => path === 'offers[0].cost.' + field),
    field,
  );
  assert.doesNotMatch(JSON.stringify(result), /private-value/);
}

void test('costs reject missing, out-of-range, noncanonical and secret values without disclosure', () => {
  for (const [value, field] of [
    ['input_per_mtok = "1"', 'output_per_mtok'],
    ['output_per_mtok = "1"', 'input_per_mtok'],
    [rates + '\ncached_input_per_mtok = "-1"', 'cached_input_per_mtok'],
    [rates + '\ncache_write_per_mtok = "0.0000001"', 'cache_write_per_mtok'],
    [rates + '\napi_key = "private-value"', 'api_key'],
    [rates + '\ncurrency = "private-value"', 'currency'],
  ] as const)
    invalid(file(value), field);
  for (const value of ['10000', '-1', '1.0', '"500"'])
    invalid(
      file(rates + '\ntarget_margin_bps = ' + value),
      'target_margin_bps',
    );
  invalid(file(rates + '\ntarget_margin_bps = 0', free), 'target_margin_bps');
  invalid(file(rates + '\ntarget_margin_bps = 9999'), 'target_margin_bps');
});

void test('a priced Anthropic cache must have an explicit private write rate when costs are tracked', () => {
  const engine =
    '{ kind = "anthropic", url = "https://api.example.com/v1", context_tokens = 8192, prompt_cache = true }';
  invalid(file(rates, full, engine), 'cache_write_per_mtok');
  const result = parseNodeConfig(
    file(rates + '\ncache_write_per_mtok = "2.5"', full, engine),
  );
  assert.ok(result.ok);
  assert.equal(result.config.offers[0]?.cost?.cacheWritePerMtok, '2.5');
});
