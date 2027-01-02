import assert from 'node:assert/strict';
import test from 'node:test';

void test('a funded preview still enforces account and rate limits before fallback', async () => {
  const { offerRestriction } =
    await import('../../lab/tools/desktop-preview/market');
  const model = { free: false, input: 0.5, output: 1 };
  const rates = { input: '0.50', output: '1.00' };
  const account = { limited: true, remaining: 1n };
  assert.equal(offerRestriction(model, rates, account), '');
  assert.equal(
    offerRestriction(model, rates, { ...account, remaining: 0n }),
    'Chat spending limit reached.',
  );
  assert.equal(
    offerRestriction({ ...model, output: 1.5 }, rates, account),
    'This offer exceeds your rate limits.',
  );
  assert.equal(offerRestriction({ ...model, free: true }, rates, account), '');
});

void test('a pinned preview seller carries its own price and quantization to confirmation', async () => {
  const { selectedOffer } =
    await import('../../lab/tools/desktop-preview/market');
  const base = { id: 'sample', input: 0.1, output: 0.3 };
  const seller = { name: 'Demo', input: 0.16, output: 0.48, quant: 'Q8' };
  assert.deepEqual(selectedOffer(base, seller), {
    id: 'sample',
    input: 0.16,
    output: 0.48,
    quantization: 'Q8',
    sellerName: 'Demo',
  });
});

void test('switching tools restores only the matching verified key and revocation hides it', async () => {
  const { activeSetup } =
    await import('../../lab/tools/desktop-preview/market');
  const tools = new Map([['Codex', { keyId: 'a', check: 'verified' }]]);
  assert.equal(activeSetup(tools, 'Pi', [{ id: 'a' }]), undefined);
  assert.equal(activeSetup(tools, 'Codex', [{ id: 'a' }])?.check, 'verified');
  assert.equal(activeSetup(tools, 'Codex', [{ id: 'b' }]), undefined);
  assert.equal(activeSetup(tools, 'Codex', []), undefined);
});

void test('comparison caps the shortlist at three and allows removal and replacement', async () => {
  const { toggleComparison } =
    await import('../../lab/tools/desktop-preview/market');
  const full = ['one', 'two', 'three'];
  assert.deepEqual(toggleComparison(full, 'four'), full);
  const pair = toggleComparison(full, 'two');
  assert.deepEqual(pair, ['one', 'three']);
  assert.deepEqual(toggleComparison(pair, 'four'), ['one', 'three', 'four']);
});

void test('quick picks rank matching tasks and keep paid recommendations inside both limits', async () => {
  const { quickPicks } = await import('../../lab/tools/desktop-preview/market');
  const free = {
    id: 'a',
    free: true,
    input: 0,
    output: 0,
    categories: ['coding'],
  };
  const paid = {
    id: 'b',
    free: false,
    input: 1,
    output: 2,
    categories: ['reasoning'],
  };
  const offers = [paid, free, { ...paid, id: 'c', output: 4 }];
  const rates = { input: '2', output: '3' };
  const account = { limited: true, remaining: 1n };
  const picks = quickPicks(offers, rates, account, 1);
  assert.equal(picks.coding, free);
  assert.equal(picks.reasoning, paid);
  assert.equal(picks.cheapest, paid);
  assert.equal(picks.free, free);
  assert.equal(quickPicks(offers, rates, account, 0).reasoning, undefined);
  assert.equal(
    quickPicks(offers, rates, { ...account, remaining: 0n }, 1).cheapest,
    undefined,
  );
  assert.equal(quickPicks([paid], rates, account, 1).free, undefined);
});
