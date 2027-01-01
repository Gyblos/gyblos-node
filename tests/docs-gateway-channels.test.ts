import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { MANAGED_POLICY } from '@gyblos/gateway/contract';
import { SELLER_LIMIT_CEILINGS } from '@gyblos/node/constants';

const read = (path: string) =>
  readFile(join(import.meta.dirname, '..', path), 'utf8');

const page = (slug: string, suffix: string) =>
  read('apps/docs/content/docs/' + slug + suffix + '.mdx');

async function channelCase(id: string) {
  const list = await read('docs/channel-acceptance.md');
  const item = list.split('**' + id + '**')[1]?.split('\n- [')[0];
  assert.ok(item, id);
  return item.replace(/\s+/g, ' ');
}

void test('docs: G01 checks the full upstream text and limits the UTC split to the controlled clock', async () => {
  const workload = await channelCase('G01');
  assert.match(workload, /full upstream text/i);
  assert.match(workload, /controlled clock[^.]*400[^.]*580/i);
  assert.doesNotMatch(workload, /in-memory digest/i);
});

void test('docs: G02 rejects a different expiry without claiming a clock expiry test', async () => {
  const recovery = await channelCase('G02');
  assert.match(recovery, /mismatched[^.]*digest[^.]*expiry/i);
  assert.doesNotMatch(recovery, /expired or mismatched proof/i);
});

void test('docs: G03 prices each campaign call from measured usage and the matching grant', async () => {
  const gateway = (await read('docs/gateway-free-acceptance.md'))
    .split('## Independent real-engine check')[1]!
    .split('## Checks before promotion')[0]!;
  for (const text of [await channelCase('G03'), gateway]) {
    const block = text.replace(/\s+/g, ' ');
    assert.doesNotMatch(block, /exactly 117 microdollars each/);
    assert.match(block, /input - cached input \+ 2 × output/i);
    assert.match(block, /match each charge to its grant/i);
  }
});

void test('docs: both release checklists distinguish the invited Worker from public signup and the two-tariff fixture', async () => {
  for (const name of ['gateway-free-acceptance', 'network-compatibility']) {
    const page = await read('docs/' + name + '.md');
    assert.ok(page.includes('../tests/lab/gateway-managed-workerd.ts'));
    assert.ok(page.includes('../tests/gateway-managed.test.ts'));
  }
  const lab = await read('docs/managed-channel-lab.md');
  assert.ok(lab.includes('lab_test tests/lab/gateway-managed-workerd.ts'));
  assert.match(lab, /invited accounts/i);
  assert.match(lab.replace(/\s+/g, ' '), /different input counts/);
  const steps = lab
    .split('### Invited Worker')[1]
    ?.split('## Verify a cancelled native request')[0]
    ?.replace(/\s+/g, ' ');
  assert.ok(steps);
  assert.match(steps, /read all four approvals/i);
  assert.match(steps, /four matching receipt pairs/i);
  assert.match(steps, /GYBLOS_LAB_GATEWAY_READERS=1 lab_test/);
  assert.match(steps, /before settlement/i);
  assert.match(steps, /after settlement/i);
  assert.match(steps, /allow the lower deposit/i);
  const network = await read('docs/network-compatibility.md');
  const invited = network.split('[invited Worker]')[1]?.split('- [')[0];
  assert.ok(invited);
  assert.match(invited.replace(/\s+/g, ' '), /buyer-signed cumulative amount/);
  assert.match(invited.replace(/\s+/g, ' '), /four captures/i);
  assert.match(invited.replace(/\s+/g, ' '), /bilateral receipts/i);
  assert.match(invited.replace(/\s+/g, ' '), /local validator/i);
  assert.doesNotMatch(invited, /signed seller usage/);
});

void test('docs: the live cache check separates free client routes and hosted Activity', async () => {
  const guide = await read('docs/network-compatibility-cache.md');
  const steps = guide.split('## Rollout')[1]?.replace(/\s+/g, ' ');
  assert.ok(steps);
  assert.ok(steps.includes('buyer free --seller'));
  assert.ok(steps.includes('--no-auto-channel'));
  assert.ok(steps.includes('/v1/chat/completions'));
  assert.ok(steps.includes('/v1/gyblos/status'));
  assert.ok(steps.includes('/v1/gyblos/channel-chat'));
  assert.ok(steps.includes('gyblos_free_only'));
  assert.ok(steps.includes('gyblos-explicit-free: free'));
  assert.ok(steps.includes('If-Match'));
  assert.ok(steps.includes('Keep direct and Gateway request IDs separate'));
  assert.ok(steps.includes('confirm HTTP 401'));
});

void test('docs: private buyer history explains command refusals and conversation boundaries in both languages', async () => {
  for (const [suffix, refusal, history, boundary, reply] of [
    [
      '',
      'refused command',
      'system prompt',
      'last user message or tool result',
      'assistant text',
    ],
    [
      '.es',
      'comando rechazado',
      'mensaje del sistema',
      'último mensaje del usuario o resultado de una herramienta',
      'texto del asistente',
    ],
  ] as const) {
    const privacy = await page('reference/data-and-privacy', suffix);
    const gateway = privacy.split('[#gateway]')[1]?.split('\n## ')[0];
    assert.ok(gateway);
    assert.ok(gateway.includes(refusal));
    assert.ok(gateway.includes(history));
    assert.ok(gateway.includes(boundary));
    assert.ok(gateway.includes(reply));
  }
  for (const doc of [
    'docs/adr/0101-hide-recognized-keys.md',
    'docs/gateway.md',
  ]) {
    const text = (await read(doc)).replace(/\s+/g, ' ');
    assert.match(text, /last user message or tool result/);
    assert.doesNotMatch(
      text,
      /every message before it except the system prompt/,
    );
  }
});

void test('docs: a local benchmark must recover its own signed receipts within one spending limit', async () => {
  const lab = (await read('docs/managed-channel-lab.md')).replace(/\s+/g, ' ');
  assert.match(lab, /20,000 test units across all seven/);
  assert.match(lab, /reopen both payment journals/i);
  assert.match(lab, /seven matching pairs/);
  for (const name of ['network-compatibility', 'channel-acceptance']) {
    const checklist = await read('docs/' + name + '.md');
    assert.ok(
      checklist.includes('../tests/lab/multiplychain-recovery.test.ts'),
    );
  }
});

void test('docs: private reporting requires both complete D1 histories', async () => {
  const plan = await read('docs/gateway-analytics-plan.md');
  const rollout =
    plan
      .split('**Configuration for a later approved rollout**')[1]
      ?.split('2. ')[0] ?? '';
  const health = await read('docs/analytics-data-health.md');
  for (const app of ['analytics', 'gateway']) {
    const dir = 'apps/' + app + '/migrations';
    const files = await readdir(join(import.meta.dirname, '..', dir));
    const latest = files
      .filter((entry) => entry.endsWith('.sql'))
      .sort()
      .at(-1);
    assert.ok(latest);
    const path = dir + '/' + latest;
    if (app === 'analytics') assert.ok(rollout.includes(path), path);
    assert.ok(health.includes(path), path);
  }
});

void test('docs: source evidence is independent of optional Gateway Analytics', async () => {
  const health = await read('docs/analytics-data-health.md');
  assert.ok(health.includes('receipts.md#what-leaves-your-machine'));
  assert.doesNotMatch(
    health,
    /receipt ingestion separately if the buyer opted in/i,
  );
  const steps = await read('docs/running-a-node.md');
  assert.ok(steps.includes('payment-sessions.md#concurrent-block-sessions'));
  assert.doesNotMatch(
    steps,
    /payment-sessions.md#multiple-sellers-and-shared-authority/,
  );
});

void test('docs: managed native admission has a matched host capacity and a separate receipt lookup', async () => {
  const guide = await read('docs/gateway.md');
  for (const key of [
    'MANAGED_BUYERS',
    'GATEWAY_MANAGED_CAPACITY',
    '0008_gateway_byok_operation.sql',
    '128 recent approvals',
    'gyblos-managed-receipt: 1',
  ])
    assert.ok(guide.includes(key), key);
  assert.ok(guide.includes('1 to ' + MANAGED_POLICY.maxNativeParallel));
  assert.doesNotMatch(
    guide,
    /Native\s+calls run sequentially|capacity` must be one/,
  );
});

void test('docs: both home pages lead to a first Playground response before creating a key', async () => {
  for (const [suffix, locale] of [
    ['', 'en'],
    ['.es', 'es'],
  ] as const) {
    const route = '/' + locale + '/buyers/gateway';
    const home = await page('index', suffix);
    assert.ok(home.includes('](' + route + ')'), route);
    const guide = await page('buyers/gateway', suffix);
    const start = guide.split('[#first-request]')[0]!;
    assert.ok(start.includes('](https://app.gyblos.tech)'));
    assert.ok(start.includes('**Continue with GitHub**'));
    const first = guide.split('[#first-request]')[1]?.split('\n## ')[0];
    assert.ok(first);
    for (const label of ['Open Playground', 'Free', 'Activity'])
      assert.ok(first.includes('**' + label + '**'), label);
    assert.ok(guide.indexOf('[#first-request]') < guide.indexOf('[#connect]'));
    const coding = await page('buyers/use-from-code', suffix);
    assert.ok(coding.includes('](' + route + '#connect)'), route + '#connect');
  }
});

void test('docs: gateway client examples cover the stateless routes and retry rules in both languages', async () => {
  for (const suffix of ['', '.es']) {
    const guide = await page('buyers/gateway', suffix);
    const clients = guide.split('[#agent-clients]')[1]?.split('\n## ')[0] ?? '';
    for (const term of [
      '/v1/messages',
      '/v1/responses',
      'x-api-key',
      'GYBLOS_API_KEY',
      'max_output_tokens',
      'max_tokens',
      'previous_response_id',
      'invalid_prompt',
      'x-request-id',
    ])
      assert.ok(clients.includes(term), term + suffix);
    assert.doesNotMatch(
      guide,
      /need a different endpoint|requieren otro endpoint/u,
    );
  }
  const operations = await read('docs/gateway.md');
  for (const route of [
    '/v1/messages',
    '/v1/responses',
    'GYBLOS_BUYER_TRANSPORT',
  ])
    assert.ok(operations.includes(route), route);
});

void test('docs: both languages distinguish provider deduplication, managed holds and private receipt lookup', async () => {
  for (const suffix of ['', '.es']) {
    const guide = await page('buyers/gateway', suffix);
    const byok = guide.split('[#byok]')[1]?.split('\n## ')[0] ?? '';
    assert.ok(byok.includes('Idempotency-Key'), suffix);
    for (const value of ['409', 'x-request-id', '30'])
      assert.ok(byok.includes(value), value);
    const privacy = await page('reference/data-and-privacy', suffix);
    assert.ok(privacy.includes('Idempotency-Key'), suffix);
    const local = await page('reference/local-buyer-api', suffix);
    for (const field of [
      'gyblos-managed-cached-input-per-mtok',
      'gyblos-managed-receipt: 1',
      'GET /v1/gyblos/managed-chat',
      'x-request-id',
    ])
      assert.ok(local.includes(field), field);
  }
});

void test('docs: both languages separate global slots, model capacity and final payment for provisional Qwen3.6 text', async () => {
  for (const suffix of ['', '.es']) {
    for (const slug of ['sellers/vllm', 'sellers/requests-at-once']) {
      const text = await page(slug, suffix);
      for (const limit of [
        SELLER_LIMIT_CEILINGS.maxConcurrentRequests,
        SELLER_LIMIT_CEILINGS.maxSessions,
      ])
        assert.ok(
          text.split(/\D+/u).includes(String(limit)),
          slug + suffix + limit,
        );
    }
    for (const slug of ['sellers/vllm', 'sellers/get-paid']) {
      const text = await page(slug, suffix);
      assert.ok(/Qwen3\.6[^.]{0,190}provisional/iu.test(text), slug + suffix);
    }
  }
});

void test('docs: opt-in telemetry, native release and signed interval audits stay aligned with the rollout order', async () => {
  const operations = await read('docs/gateway.md');
  const audit = await read('docs/analytics-data-health.md');
  const receipts = await read('docs/receipts.md');
  const ledger = await read('docs/adr/0107-managed-approval-recovery.md');
  const plan = await read('docs/gateway-analytics-plan.md');
  for (const key of [
    'cachedInputRate',
    'cachedInputTokens',
    'cachedInputAtomicPerMtok',
    'maxInFlight',
    'receipt/v3',
  ])
    assert.ok(audit.includes(key), key);
  for (const key of ['managedReleases', 'releaseUnsent'])
    assert.ok(ledger.includes(key), key);
  for (const key of ['128 proven releases', '422', 'non-dispatch'])
    assert.ok(operations.includes(key), key);
  assert.match(receipts, /archived v3/);
  for (const path of [
    'gateway/migrations/0009_gateway_analytics.sql',
    'free-credits/migrations/0004_credit_analytics.sql',
  ]) {
    assert.ok(plan.includes('../apps/' + path), path);
    assert.ok((await read('apps/' + path)).length > 0);
  }
  assert.match(plan, /ten distinct owners per nonempty funding\s+class/u);
});
