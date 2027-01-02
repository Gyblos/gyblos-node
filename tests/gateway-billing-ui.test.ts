import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';

import { getBase58Decoder } from '@solana/kit';

import { MAINNET_USDC } from '@gyblos/config/network';
import * as view from '@gyblos/gateway/view';

void test('the credits form accepts only whole cents in the supported range', () => {
  assert.equal(view.topupCents('1'), 100);
  assert.equal(view.topupCents('10.05'), 1005);
  assert.equal(view.topupCents('2,3'), 230);
  assert.equal(view.topupCents('100.00'), 10_000);
  for (const amount of [
    '',
    '1e1',
    '0.99',
    '100.01',
    '5.005',
    '-50',
    'NaN',
    '10USD',
    '1,000',
    '1.2.3',
  ])
    assert.equal(view.topupCents(amount), null, amount);
});

void test('the balance and single-request price preserve micro-dollar charges', () => {
  assert.equal(view.creditAmount(0), '$0.00');
  assert.equal(view.creditAmount(1), '$0.000001');
  assert.equal(view.creditAmount(11_120_000), '$11.12');
  assert.equal(view.creditAmount(11_120_123), '$11.120123');
  assert.equal(view.creditAmount(3_825_000_000), '$3,825.00');
});

void test('a payment link is usable only for the matching order, amount, reference and official native USDC mint', () => {
  const order = { id: randomUUID(), method: 'usdc', cents: 501 } as const;
  const address = () => getBase58Decoder().decode(randomBytes(32));
  const recipient = address();
  const reference = address();
  const solanaUrl =
    'solana:' +
    recipient +
    '?amount=5.01&spl-token=' +
    MAINNET_USDC +
    '&reference=' +
    reference +
    '&label=Gyblos';
  const reply = { ...order, solanaUrl };
  assert.equal(view.paymentLink(order, reply), solanaUrl);
  assert.equal(view.paymentLink(order, { id: order.id, credited: true }), null);
  for (const variant of [
    { id: randomUUID() },
    { method: 'card' },
    { cents: 500 },
    { solanaUrl: solanaUrl.replace('5.01', '50.1') },
    { solanaUrl: solanaUrl.replace(MAINNET_USDC, address()) },
    { solanaUrl: solanaUrl.replace(reference, '') },
    { solanaUrl: solanaUrl + '&amount=50.1' },
    { solanaUrl: 'https://not-a-wallet.example' },
    { solanaUrl: 'solana://' + recipient + '?amount=5.01' },
    { solanaUrl: solanaUrl.replace(recipient, 'https://example.org') },
  ])
    assert.throws(() => view.paymentLink(order, { ...reply, ...variant }));
});
void test('a card checkout URL must stay on the configured provider origin', () => {
  const order = { id: randomUUID(), method: 'card', cents: 500 } as const;
  const url = 'https://checkout.stripe.com/c/pay/example';
  assert.equal(view.paymentLink(order, { ...order, checkoutUrl: url }), url);
  for (const checkoutUrl of [
    'https://checkout.stripe.com.evil.example/c/pay/example',
    'http://checkout.stripe.com/',
    'blob:https://checkout.stripe.com/example',
    'https://example.org@checkout.stripe.com/c/pay/example',
  ])
    assert.throws(() => view.paymentLink(order, { ...order, checkoutUrl }));
});

void test('disabled workspaces do not expose credits through a hash or key permissions', () => {
  assert.equal(view.workspacePage('#credits', false), 'overview');
  assert.equal(view.workspacePage('#credits', true), 'credits');
  assert.equal(view.workspacePage('#keys/new', false), 'keys');
  assert.equal(view.workspacePage('#__proto__', true), 'overview');
  assert.equal(view.keyAccess({ external: 1, revoked: null }), 'Gyblos + BYOK');
  assert.equal(
    view.keyAccess({ external: 0, revoked: null, managed: 1 }),
    'Credits',
  );
  assert.equal(
    view.keyAccess({ external: 1, revoked: null, managed: 1 }),
    'Credits + BYOK',
  );
  assert.equal(
    view.keyAccess({ external: 1, revoked: 1, managed: 1 }),
    'Revoked',
  );
});

void test('managed requests require an explicit current quote and keep BYOK and free access separate', () => {
  const managed = {
    id: 'managed/qwen',
    owned_by: 'managed',
    funding: 'credits',
    inputMicrosPerMillion: 100_000,
    outputMicrosPerMillion: 250_000,
    maxChargeMicros: 101,
  } as const;
  const free = { id: 'qwen', owned_by: 'gyblos', funding: 'free' } as const;
  const external = {
    id: 'openai/example',
    owned_by: 'openai',
    funding: 'byok',
  } as const;
  assert.equal(view.spendAllowed(free), true);
  assert.equal(view.spendAllowed(external), false);
  assert.equal(view.spendAllowed(external, external), true);
  assert.equal(view.spendAllowed(managed), false);
  assert.equal(view.spendAllowed(managed, managed), true);
  assert.equal(view.spendAllowed(managed, external), false);
  for (const changed of [
    { id: 'managed/other' },
    { maxChargeMicros: 100 },
    { cachedInputMicrosPerMillion: 0 },
    { inputMicrosPerMillion: 100_001 },
    { outputMicrosPerMillion: 200_000 },
    { maxChargeMicros: undefined },
  ])
    assert.equal(view.spendAllowed({ ...managed, ...changed }, managed), false);
  for (const value of [
    0,
    null,
    undefined,
    -1,
    0.1,
    Number.MAX_SAFE_INTEGER + 1,
  ]) {
    const unsafe = { ...managed, maxChargeMicros: value ?? undefined };
    assert.equal(view.spendAllowed(unsafe, unsafe), false);
  }
  assert.equal(
    view.spendAllowed({ ...managed, funding: 'free' }, managed),
    false,
  );
  assert.equal(view.spendAllowed({ ...managed, owned_by: 'gyblos' }), false);
  assert.match(
    view.firstRequest('https://api.example.com', [managed]),
    /\/v1\/models /,
  );
});

void test('the dashboard never offers a managed model without credit permission and a matching route', () => {
  const free = { id: 'qwen', owned_by: 'gyblos', funding: 'free' } as const;
  const paid = {
    id: 'managed/qwen',
    owned_by: 'managed',
    funding: 'credits',
    inputMicrosPerMillion: 1,
    outputMicrosPerMillion: 7,
    maxChargeMicros: 1000,
  } as const;
  const catalog = {
    connected: true,
    loginRequired: false,
    data: [
      paid,
      free,
      { ...paid, outputMicrosPerMillion: undefined },
      { ...free, id: 'managed/other' },
      { ...paid, id: 'openai/other' },
    ],
  };
  assert.deepEqual(view.visibleCatalog(catalog, false).data, [free]);
  assert.deepEqual(view.visibleCatalog(catalog, true).data, [paid, free]);
});
void test('only the price explicitly reviewed in Playground can authorize a managed request', async (t) => {
  const request = t.mock.method(
    globalThis,
    'fetch',
    async (_path: string, _options: RequestInit) => Response.json({ ok: true }),
  );
  const paid = {
    id: 'managed/qwen',
    owned_by: 'managed',
    funding: 'credits',
    inputMicrosPerMillion: 200,
    cachedInputMicrosPerMillion: 0,
    outputMicrosPerMillion: 800,
    maxChargeMicros: 1250,
  } as const;
  const messages = [{ role: 'user', content: 'synthetic' }] as const;
  const signal = new AbortController().signal;
  await assert.rejects(view.playgroundRequest('7', messages, paid, signal));
  await assert.rejects(
    view.playgroundRequest('7', messages, paid, signal, {
      ...paid,
      maxChargeMicros: 1200,
    }),
  );
  assert.equal(request.mock.callCount(), 0);
  await view.playgroundRequest('7', messages, paid, signal, paid);
  const [path, options] = request.mock.calls[0]?.arguments ?? [];
  assert.equal(path, '/api/console/chat');
  const headers = new Headers(options?.headers);
  assert.equal(headers.get('x-gyblos-workspace'), '7');
  assert.equal(headers.get('x-gyblos-max-charge-micros'), '1250');
  assert.equal(headers.get('x-gyblos-reviewed-rates'), '[200,0,800]');
  assert.equal(headers.has('authorization'), false);
  assert.equal(String(options?.body).includes('maxChargeMicros'), false);
  request.mock.mockImplementationOnce(async () =>
    Response.json({ error: { code: 'spend_limit_exceeded' } }, { status: 403 }),
  );
  await assert.rejects(
    view.playgroundRequest('7', messages, paid, signal, paid),
    /price changed.*review/i,
  );
  const free = { id: 'qwen', owned_by: 'gyblos', funding: 'free' } as const;
  await view.playgroundRequest('7', messages, free, signal);
  assert.equal(
    new Headers(request.mock.calls[2]?.arguments[1]?.headers).has(
      'x-gyblos-max-charge-micros',
    ),
    false,
  );
});

void test('a payment QR code encodes the same validated Solana Pay request with an accessible title and a scanner margin', () => {
  const order = { id: randomUUID(), method: 'usdc', cents: 800 } as const;
  const key = () => getBase58Decoder().decode(randomBytes(32));
  const href =
    'solana:' +
    key() +
    '?amount=8.00&spl-token=' +
    MAINNET_USDC +
    '&reference=' +
    key() +
    '&label=Gyblos';
  const qr = view.paymentQr(order, href);
  assert.ok(qr);
  assert.equal(qr.value, href);
  assert.match(qr.title, /8\.00 USDC/);
  assert.ok(qr.marginSize >= 4);
  assert.equal(view.paymentQr({ ...order, method: 'card' }, href), null);
  assert.equal(view.paymentQr(order, href.replace('8.00', '7.00')), null);
});
void test('managed Playground keeps the output inside its displayed model cap and the gateway default', async (t) => {
  const request = t.mock.method(
    globalThis,
    'fetch',
    async (_path: string, _options: RequestInit) => Response.json({ ok: true }),
  );
  const base = {
    id: 'managed/qwen',
    owned_by: 'managed',
    funding: 'credits',
    inputMicrosPerMillion: 200,
    outputMicrosPerMillion: 800,
    maxChargeMicros: 1250,
  } as const;
  const messages = [{ role: 'user', content: 'synthetic' }] as const;
  for (const limit of [64, 512, 1000]) {
    const model = { ...base, maxOutputTokens: limit };
    await view.playgroundRequest(
      '7',
      messages,
      model,
      new AbortController().signal,
      model,
    );
    const options = request.mock.calls.at(-1)?.arguments[1];
    assert.equal(
      JSON.parse(String(options?.body)).max_tokens,
      Math.min(limit, 512),
    );
    assert.equal(
      view.spendAllowed(model, { ...model, maxOutputTokens: limit + 1 }),
      false,
    );
  }
});

void test('a top-up cannot select a method removed on a workspace refresh', () => {
  assert.equal(view.topupMethod(['card', 'usdc'], 'usdc'), 'usdc');
  assert.equal(view.topupMethod(['usdc'], 'card'), 'usdc');
  assert.equal(view.topupMethod([], 'usdc'), undefined);
});

void test('the card limit never stops the retry of an order that already uses it', () => {
  const sent = { id: randomUUID(), method: 'card', cents: 1500 } as const;
  assert.equal(view.orderCents('15', 'card', 500), null);
  assert.equal(view.orderCents('5', 'card', 500), 500);
  assert.equal(view.orderCents('15', 'card', 500, sent), 1500);
  assert.equal(view.orderCents('16', 'card', 500, sent), null);
  assert.equal(view.orderCents('15', 'usdc', 500), 1500);
  assert.equal(view.orderCents('15', 'card', null), 1500);
  assert.match(view.cardHint(500) ?? '', /\$5\.00 now/);
  assert.match(view.cardHint(99) ?? '', /reached/);
  assert.equal(view.cardHint(null), null);
});

void test('a card order can be reopened while its checkout is still open', () => {
  const now = Date.now();
  const hour = 3_600_000;
  assert.equal(view.reopenable('card', now - hour + 1, now), true);
  assert.equal(view.reopenable('card', now - hour, now), false);
  assert.equal(view.reopenable('usdc', now - 48 * hour, now), true);
});
